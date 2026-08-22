# DSH StageWatch — Persistence Contract

```text
Status: FROZEN (P2.2)
Harness baseline: @deepseek-ai/dsh 0.1.1-rc.2
```

> 本文件记录 P2.2 冻结的持久化契约：domain model、storage layout、schema version、
> uniqueness invariants、task/suggestion separation、restart semantics、corrupt data
> behavior、credential exclusion。Phase 1 报告（`PHASE1-ARCHITECTURE-REPORT.md`）是
> 冻结记录，不做滚动修改。

---

## 1. Domain model

模型文件位于 `src/model/`，全部为 JSON-safe 纯数据：

| Model | 文件 | 说明 |
|---|---|---|
| `WatchTarget` | `target.ts` | `github_pull_request` \| `github_issue`；`{owner, repo, number}`；number 必须为 ≥1 整数；canonical identity = `github:<owner>/<repo>:<kind>:<number>`（URL 仅派生，不作身份） |
| `WatchCondition` | `condition.ts` | MVP condition universe = 7 个 category（`waiting_for_review / waiting_for_ci / waiting_for_merge / waiting_for_maintainer / competing_pr / blocked_by_external_change / waiting_for_issue_update`）。P2.5 语义 diff 需要更细的 transition condition 时扩展该 union 并按 §4 升级 schema version |
| `WatchSuggestion` | `suggestion.ts` | 仅 UI 建议；含 suggestedIntervalMinutes、originatingSessionId/TurnId、createdAt |
| `WatchTask` | `task.ts` | 含 conditions、intervalMinutes、enabled、lastCheckedAt、lastSuccessfulSnapshot、originating* |
| `WatchSnapshot` | `snapshot.ts` | 归一化 PR/Issue 快照（仅存 meaningful-diff 所需数据；不存原始 GitHub payload） |
| `WatchEvent` | `event.ts` | 一次 meaningful change；`dedupeKey` 稳定自然键 |
| `StageWatchNotification` | `notification.ts` | 持久通知记录；acknowledgedAt 可空 |

共享约束（`validation-shared.ts`）：
- `MIN_WATCH_INTERVAL_MINUTES = 15`（建议与任务 interval 都 ≥15）、`DEFAULT_WATCH_INTERVAL_MINUTES = 60`。
- 时间统一为 ISO-8601 UTC（`YYYY-MM-DDTHH:mm:ss.sssZ`，即 `toISOString()` 输出），读取时由 schema 校验。
- ID 为 branded string（`SuggestionId / WatchTaskId / WatchEventId / NotificationId / SessionId / TurnId`），
  生产用 `crypto.randomUUID()`，测试注入 deterministic generator；ID 仅在模型 adapter（`toX`）边界做 cast。

---

## 2. Storage layout（storage-domain sidecar，Constraint A）

- 单一 domain：`name: "stagewatch"`（`src/storage/domain-spec.ts`），表：
  - `suggestions`（key = SuggestionId）
  - `tasks`（key = WatchTaskId；snapshot **embedded** 在 task record 中）
  - `events`（key = WatchEventId）
  - `notifications`（key = NotificationId）
- 物理后端由 Harness 组合决定（默认 `json` → `$DSH_HOME/storages/stagewatch.json` 单文件原子写；
  测试用临时 root 的同一 stack）。**业务代码只依赖 `dsh-storage-domain` 抽象，不直接读写 JSON 文件**。
- 打开方式：`ctx.storageDomain.open(stagewatchDomainSpec)` → `openStageWatchStore(facility, {clock?, idGen?})`
  返回绑定的四个 repository（`src/storage/stagewatch-store.ts`）。

---

## 3. Schema version

- Domain spec `version = 1` 即 schema version（`STAGEWATCH_SCHEMA_VERSION`）。
- 行为：`known version → load`；`stored version ≠ 1 → open 时显式失败`（`version-mismatch` →
  `StageWatchSchemaVersionError`）。不实现 migration framework。
- 记录级：每个表用 **strict zod schema**（`z.strictObject`）校验——未知字段、缺失字段、
  非法枚举、非法 interval、非法 number 都在 open 时抛 `invalid-record`（→ `StageWatchStorageError`），
  绝不静默 coercion / drop / 重建默认。

---

## 4. Uniqueness invariants

| 不变式 | 实现 | 违反时 |
|---|---|---|
| Task id 唯一 | `create` 先查 id | `StageWatchConflictError`（绝不 silent overwrite） |
| **每 suggestion 至多一个 task** | `create` 先 `findBySuggestionId` | `StageWatchConflictError`（P2.3 防重复点击/刷新的持久层防线，不留给 UI） |
| Suggestion id 唯一 | `create` 先查 id | `StageWatchConflictError` |
| Event dedupeKey 唯一 | `append` 前 `existsByDedupeKey` + 写入时再查 | `StageWatchConflictError`；`existsByDedupeKey` 供 P2.5 diff 引擎跳过已记录 transition |
| Notification id 唯一 | `create` 先查 id | `StageWatchConflictError` |

---

## 5. Task / Suggestion separation（Constraint C）

- `SuggestionRepository` 只触碰 `suggestions` 表；`WatchTaskRepository` 只触碰 `tasks` 表。
- **保存 suggestion 绝不产生 task side effect**（测试 12 证明，且 reopen 后依然成立）。
- WatchTask 只能经显式用户授权路径创建（P2.3 RPC `createWatchTask`）。

---

## 6. Restart / reopen semantics

- `Repository A 写入 → close domain + dispose context → 新 context/facility B 打开同一 root → 数据恢复`。
- 恢复内容（测试覆盖）：suggestions、tasks、enabled/disabled 状态、lastSuccessfulSnapshot、
  events、notifications、acknowledgedAt。
- 删除是持久删除：deleted task reopen 后不复活。
- `listEnabled()` 是调度器恢复边界（P2.5 消费；P2.2 只证明其正确性，不实现轮询）。

---

## 7. Event dedupe / stable identity strategy

- `WatchEvent.id`：每次出现随机 UUID（每记录唯一）。
- `WatchEvent.dedupeKey`：稳定自然键，格式 `"<taskId>:<type>:<fingerprint>"`；
  `<fingerprint>` 由 P2.5 diff 引擎从 previous/current 归一化快照确定性推导。
- 去重保证：`restart → 观察到同一 transition → existsByDedupeKey 命中 → 不 append`，
  且 `append` 对重复 dedupeKey 显式拒绝——同一变化只产生一次事件/通知。

---

## 8. Corrupt data behavior

| 输入 | open 时行为 |
|---|---|
| 文件非合法 JSON | `StorageError('malformed-medium')` → `StageWatchStorageError('malformed-medium')` |
| 缺/错 unit header | 同上 |
| stored version ≠ 1 | `StorageError('version-mismatch')` → `StageWatchSchemaVersionError` |
| 记录形状非法（缺字段/未知枚举/额外字段/非法 interval 等） | `DomainError('invalid-record')` → `StageWatchStorageError('invalid-record')`（含 table/key 定位） |

原则：**在 repository/domain 边界显式失败**，绝不静默恢复——否则可能产生未经用户许可的监控行为。

---

## 9. Credential exclusion

- 模型 schema 中不存在 `githubToken / authorization / credential / secret / password` 等字段
  （strict schema 会拒绝任何此类多余字段）。
- token 读取（P2.4）只经 `ctx.credentials.resolve(credentialRef('GITHUB_TOKEN'))`，绝不落盘。
- 测试 38/39 断言：序列化 task/snapshot 与磁盘 unit 文件均无 credential 字样。

---

## 10. Error family（`src/errors.ts`）

- `StageWatchValidationError` — 非法输入（repository 边界由 `parseWith` 翻译 zod 失败）。
- `StageWatchConflictError` — 唯一性冲突。
- `StageWatchNotFoundError` — update/acknowledge 等命中缺失记录。
- `StageWatchStorageError(code)` — 底层存储失败（保留稳定 code）。
- `StageWatchSchemaVersionError` — 不支持的 schema version。

---

## 11. 测试基建

- `tests/helpers/storage.ts`：组合真实 Harness stack（`dsh-storage` hub → `dsh-storage-json`
  backend `json` → `dsh-storage-domain`），temp root 隔离，**不触碰 DSH_HOME**，测试后清理。
- 时钟与 ID 注入：`Clock = () => Date`、`IdGenerator = () => string`，测试用固定时钟与顺序 ID。
- 覆盖：P2.2 共 28 个 persistence 场景 + 22 个 model/validation 场景（合计 53 测试全绿）。
