# DSH StageWatch — GitHub Provider Contract

```text
Status: FROZEN (P2.4)
Harness baseline: @deepseek-ai/dsh 0.1.1-rc.2
```

> 本文件冻结 P2.4 的 GitHub provider 契约：read-only 边界、credential 流程、未认证行为、
> endpoints、timeouts、pagination、HTTP error taxonomy、PR/Issue 归一化规则、
> relevant comment 策略、linked PR 限制、unknown enum 行为、raw payload / credential 排除。
> Phase 1 / P2.2 / P2.3 文档为冻结记录；`P2.3-UI-RUNTIME-01` 保持 OPEN。

---

## 1. Read-only boundary（承重墙）

- `GitHubHttpClient` 只暴露 `get` / `getAllPages`；每个请求都是 `GET`。**没有**通用 `request(method, …)`，
  mutation verb 无法通过该 client 表达。
- 回归测试：`github_provider_is_read_only`（PR + Issue 全路径，记录的所有调用 method === 'GET'）。

## 2. Credential flow

- `GitHubCredentialProvider` 适配器（`src/github/credential.ts`）是唯一触碰 `ctx.credentials` 的地方：
  `resolve(credentialRef('GITHUB_TOKEN'))` → `string | null`。
- token **可选**：null → 未认证 public access（接受较低 rate limit）。
- 禁止：token 进入 WatchSuggestion / WatchTask / WatchSnapshot / WatchEvent / Notification /
  storage domain / UI 错误 / tool result / 日志 / URL query / fixture。
- 回归测试：`github_credentials_are_never_logged_or_serialized`（`STAGEWATCH_TEST_SECRET_DO_NOT_LEAK_123`
  不出现在 snapshot、public error、请求 URL）。

## 3. Unauthenticated behavior

- 无 token → 请求无 `Authorization` 头，正常 GET 工作（mock public response 验证）。
- 有 token → `Authorization: Bearer <token>`。
- private repo / 无权限 → 明确的 auth/authorization 错误，绝不解释为 "repository disappeared / PR closed / Issue deleted"。

## 4. Endpoints（全部 GET，正式 REST API，无网页 scraping）

| 用途 | endpoint | DTO |
|---|---|---|
| PR | `/repos/{o}/{r}/pulls/{n}` | pulls |
| Reviews | `/repos/{o}/{r}/pulls/{n}/reviews` | reviews |
| Check runs | `/repos/{o}/{r}/commits/{head.sha}/check-runs` | check_runs |
| Legacy combined status | `/repos/{o}/{r}/commits/{head.sha}/status` | status |
| Comments（PR/Issue 共用） | `/repos/{o}/{r}/issues/{n}/comments` | comments |
| Issue | `/repos/{o}/{r}/issues/{n}` | issues |
| Linked PR 发现 | `/repos/{o}/{r}/issues/{n}/timeline`（cross-referenced 事件） | timeline |

## 5. Headers / Timeout

- `Accept: application/vnd.github+json`、`X-GitHub-Api-Version: 2022-11-28`、
  `User-Agent: dsh-stagewatch/0.1.0-mvp.0`、可选 `Authorization: Bearer <token>`。
- 超时：`AbortSignal.timeout(15_000 ms)`（默认，可注入）；超时 → `GitHubTimeoutError`。

## 6. Pagination

- `per_page=100`，遵循 `Link: rel="next"`，上限 `MAX_PAGES = 10`；溢出 → `GitHubProtocolError`（不把截断当完整）。
- Reviews/comments/check-runs/timeline 全部翻页取全；check-runs 的 items 提取器取 `check_runs` 数组。

## 7. HTTP Error Taxonomy（冻结映射）

| 条件 | 错误 |
|---|---|
| 200 | 解析（JSON 失败/空 body → `GitHubInvalidPayloadError`） |
| 401 | `GitHubAuthenticationError` |
| 403 且 `X-RateLimit-Remaining: 0` 或 `Retry-After` | `GitHubRateLimitError`（携带 limit/remaining/resetAt/retryAfterSeconds） |
| 403 其它 | `GitHubAuthorizationError` |
| 404 | `GitHubNotFoundError` —— **只表示本次无法取得目标**，绝不解释为 PR closed / Issue deleted |
| 429 | `GitHubRateLimitError` |
| 5xx | `GitHubServerError`（含 status） |
| 其它状态 | `GitHubProtocolError` |
| fetch 拒绝（网络） | `GitHubNetworkError` |
| 超时 abort | `GitHubTimeoutError` |
| DTO zod 校验失败 | `GitHubInvalidPayloadError` |
| issue target 实为 PR | `GitHubTargetKindMismatchError` |

Rate-limit metadata 只存在于 provider error 上，**绝不写入 WatchSnapshot**。

## 8. PR Normalization

- `state`：GitHub `state`（open/closed）直接保留；`merged` 独立布尔——`closed + merged:true` 保留 merged 语义（P2.5 据此产生 open → merged）。
- `draft`：GitHub `draft`（缺省 false）。
- `updatedAt`：远端 `updated_at` → ISO-8601 UTC（`normalizeTimestamp`，非法 → `GitHubInvalidPayloadError`）；不用本地 `new Date()`。

### Review aggregation（确定性）

1. DISMISSED 排除。
2. 每 reviewer 保留最新一条（`submitted_at`，null 视为最早；平手按更高 `id`）。
3. 任一最新 CHANGES_REQUESTED → `CHANGES_REQUESTED`。
4. 否则任一最新 APPROVED → `APPROVED`。
5. 否则有 requested reviewers/teams → `REVIEW_REQUIRED`。
6. 否则 → null。
未知 review state → `GitHubInvalidPayloadError`（fail explicit，绝不静默 approved）。
`approved` 不代表 mergeable（不是 branch protection evaluator）。

### CI aggregation（确定性，冻结优先级）

1. 任一 failing conclusion（failure/timed_out/cancelled/action_required/stale/startup_failure）
   或 legacy combined failure/error → `failure`。
2. 否则任一未 completed / legacy pending → `pending`。
3. 否则任一 success / legacy success（仅当 legacy `total_count > 0`）→ `success`。
4. 否则全为 skipped/neutral → `skipped`。
5. 否则存在未知 conclusion → `unknown`（**绝不 success**）。
6. 否则无任何 checks/statuses → null。
combined endpoint 在零 legacy statuses 时返回 `state: success`，故以 `total_count > 0` 判断参与。

### Relevant comment（确定性）

- relevant = `author_association ∈ {OWNER, MEMBER, COLLABORATOR}`（maintainer-class）；
  CONTRIBUTOR / FIRST_TIMER / NONE 等一律忽略。
- 最新一条（`created_at`，平手更高 `id`）→ `CommentMetadata{id, author, authorRole(maintainer|bot), body, createdAt}`。
- body = ≤500 字符纯文本 excerpt（空白折叠）。
- 不做 LLM semantic classification。

## 9. Issue Normalization

- `state` / `updatedAt` 同上；labels/assignees：canonical 值、去重、localeCompare 排序（确定性）。
- relevant comment 同上。
- **kind mismatch**：issue target 若 GitHub 返回含 `pull_request` 字段 → `GitHubTargetKindMismatchError`（不静默当 Issue）。
- linked PR：`/issues/{n}/timeline` cross-referenced 事件中带 `pull_request` 的 source issue；
  `merged_at` 存在 → merged（无需额外请求）；否则逐个 GET `/pulls/{n}` 解析 open/closed。
  **限制**：发现上限 `MAX_LINKED_PRS = 8`（超过的 cross-reference 不进入 snapshot，文档化 limitation）；
  确定性：按 owner/repo#number 去重 + 排序（`sortedUniqueLinkedPullRequests`）。

## 10. Unknown enum behavior

| 字段 | 行为 |
|---|---|
| PR/Issue state 未知 | `GitHubInvalidPayloadError` |
| review state 未知 | `GitHubInvalidPayloadError`（高风险，fail explicit） |
| check conclusion 未知 | `checkState: 'unknown'`（保守，绝不 success） |
| author_association 未知 | 不相关（非 maintainer-class） |

## 11. Raw payload / transport exclusion

WatchSnapshot 只含 P2.2 冻结字段：无 raw GitHub payload、无 headers、无 rate-limit 元数据、
无 ETag、无 credential、无 URL/Response/Error 对象、无完整 reviews/comments/check-runs 列表。
（snapshot schema 为 `z.strictObject`，多余字段直接拒绝。）

## 12. Provider 边界（P2.4）

- `GitHubWatchProvider.getSnapshot(target)` 纯 remote-read + normalization：
  不写 persistence、不创建 WatchEvent/Notification、不启动 scheduler、不知道 repository 层。
- HTTP failure → 类型化错误（绝不返回空 snapshot）；404/5xx 保持 provider error。
- 错误消息不含 credential；不记录完整 request headers。

## 13. Fixtures / determinism

- 测试全部 mock fetch + 精简 fixture；不依赖 github.com 网络；不做真实 token smoke。
- determinism：labels/assignees/reviews/checks/comments/linked PR 重排、重复数组、分页边界
  → 相同 snapshot（决定 P2.5 不产生 false notification）。
