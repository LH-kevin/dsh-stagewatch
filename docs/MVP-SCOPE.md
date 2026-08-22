# DSH StageWatch — Phase 2 MVP Scope（Scope Freeze）

```text
PHASE 1: ACCEPT
ARCHITECTURE VERDICT: READY_FOR_MVP
```

> 本文件冻结 Phase 2（MVP 实现）范围。来源：项目主控的 Phase 2 授权指令。
> 任何超出本文件的内容都属于 Phase 3+，除非主控另行授权。

## 实现状态

| 子阶段 | 状态 | 说明 |
|---|---|---|
| P2.1 Project skeleton + docs | ✅ DONE (commit f6eb1bf) | package/plugin entry/bundle config/Phase 1 report/MVP scope/test harness |
| P2.2 Domain model + persistence | ✅ DONE (commit 111cb89) | 见 `docs/PERSISTENCE-CONTRACT.md` |
| P2.3 Suggestion + RPC + UI Button | ✅ DONE | 见 `docs/CONSENT-FLOW.md`（`P2.3-UI-RUNTIME-01` 保持 OPEN） |
| P2.4 GitHub provider + snapshot | ✅ DONE | 见 `docs/GITHUB-PROVIDER-CONTRACT.md` |
| P2.5 Scheduler + semantic diff | ✅ DONE | 见 `docs/WATCH-EXECUTION-CONTRACT.md` |
| P2.6 Notification UI | ✅ DONE | 见 `docs/NOTIFICATION-CONTRACT.md`（`P2.6-UI-RUNTIME-01` 保持 OPEN） |
| P2.7 Full MVP integration | ⏳ pending | 待授权 |

---

## 1. 阶段目标（完整最小闭环）

```text
WAITING / OBSERVING state
        ↓
stagewatch_suggest
        ↓
WatchSuggestion sidecar
        ↓
assistant-actions UI
        ↓
[监控 PR #xxx]
        ↓
explicit user click
        ↓
StageWatch RPC
        ↓
WatchTask persistence
        ↓
scheduler
        ↓
GitHub read-only polling
        ↓
snapshot
        ↓
semantic diff
        ↓
WatchEvent
        ↓
persistent notification
        ↓
UI badge / notification view
```

最终必须在真实 Harness 中演示此闭环。

---

## 2. 架构约束（来自 Phase 1，不可绕过）

- **Constraint A — Session event**：不使用自定义 durable session event。
  原因：`KNOWN_SESSION_EVENT_TYPES` 是生成目录；persistence read path 拒绝目录外事件；
  `Session.append` 无法由仓库外插件设置 `ignorable`。
  → `WatchSuggestion / WatchTask / WatchSnapshot / WatchEvent / Notification`
  统一使用 **storage-domain sidecar**。
- **Constraint B — host → client event**：不依赖新增第三方实时 host→client event。
  原因：`API_REMOTE_FORWARDED_EVENTS` 是编译期白名单。
  → MVP 通知 = **persistent notification + UI polling/refresh + badge/list**。
- **Constraint C — Explicit user consent**：Agent 只能 **suggest**，绝不能自动创建 WatchTask。
  唯一路径：`Agent suggestion → button rendered → user clicks → RPC → WatchTask created`。
  必须有测试证明：**Suggestion 本身不会创建后台任务**。

---

## 3. Data Model（冻结于 Phase 1，见 PHASE1-ARCHITECTURE-REPORT.md §5）

- `WatchSuggestion`：id、provider、owner、repo、target（github_pull_request | github_issue + number）、
  reason、suggestedConditions、suggestedIntervalMinutes、originating session/turn/message、createdAt。
- `WatchTask`：id、suggestionId、provider、target、conditions、intervalMinutes、enabled、createdAt、
  updatedAt、lastCheckedAt、lastSnapshot、originatingSessionId、originatingTurnId。
- `WatchSnapshot`：PR = state/merged/draft/updatedAt/review state/CI state/latest relevant comment metadata；
  Issue = state/updatedAt/labels/assignees/latest relevant comment metadata/linked PR info。
  只保存 meaningful diff 所需数据，不保存大量原始 payload。
- `WatchEvent`：id、taskId、type、previous、current、createdAt、acknowledged。

---

## 4. 检测 / Suggestion

- 使用 `stagewatch_suggest` 工具模式（dsh-schedule 模板）。
- 职责仅为创建 `WatchSuggestion`，**不**创建 WatchTask。
- 支持 stateLabel：`waiting_for_review / waiting_for_ci / waiting_for_merge /
  waiting_for_maintainer / competing_pr / blocked_by_external_change / waiting_for_issue_update`。
- Agent 仅在任务实际进入 WAITING/OBSERVING 时调用；不依赖粗糙关键词扫描用户消息。

---

## 5. UI

- 使用 `conversation.chat.assistant-actions` 等真实 UI extension seam。
- 存在未消费的 WatchSuggestion 时，渲染按钮：`监控 <owner> <repo> PR #<n>`。
- 点击前 WatchTask count = 0；点击后经 StageWatch 自身 RPC `createWatchTask(...)` 创建；
  成功后 UI 更新为 `监控中 · <owner> <repo> PR #<n>`。
- 防重复：连续点击 / 刷新页面 / suggestion 重复消费 / RPC retry 均不得创建重复任务；
  任务创建必须具备 **idempotency**。

---

## 6. RPC（复用 `ctx.remote.$mount`）

至少提供：`createWatchTask / listWatchTasks / getWatchTask / enableWatchTask /
disableWatchTask / deleteWatchTask / listNotifications / getUnreadNotificationCount /
acknowledgeNotification`。
其中 `create / disable / delete / list` 必须存在。
**不暴露任何 GitHub mutation RPC。**

---

## 7. Persistence（storage-domain）

- 使用 Harness `storage-domain` 模式；StageWatch 使用自己的 domain（`stagewatch`）。
- 必须保证：`Harness restart → StageWatch loads enabled WatchTasks → re-arm scheduler`。
- 至少覆盖：suggestions、tasks、snapshots、watch events、notifications。

---

## 8. Scheduler

- 复用 `ctx.interval` + persistent WatchTask + startup re-arm。
- 默认 interval：**60 分钟**；最低限制：**>= 15 分钟**（防 GitHub rate limit）。
- 不做每分钟轮询。

---

## 9. GitHub provider

- **READ ONLY**：禁止任何 POST/PATCH/PUT/DELETE。
- 优先标准 `fetch`；不引入大型 GitHub runtime dependency。

---

## 10. GitHub authentication

- 经 `ctx.credentials` 读 token。
- 禁止：plaintext token 文件、token 写入 WatchTask/日志/snapshot/sidecar notification。
- 有 token：authenticated API；无 token：公开仓库走 unauthenticated（受 rate limit 限制）；
  private 仓库返回明确 authentication-required 状态，不 silent fail。

---

## 11. GitHub API failure handling

正确处理：401 / 403 / 404 / 429 / 5xx / network timeout / invalid JSON / rate limit。
原则：**API failure ≠ meaningful repository change**（GitHub 503 绝不能被解释为 PR disappeared）。
失败时：retain previous snapshot、记录 check failure、不产生 repository-change notification。
连续失败可进入 StageWatch 自身 health/error 状态。

---

## 12. MeaningfulChangeDetector（确定性逻辑，第一版不调 LLM）

PR：`open → closed_without_merge`、`open → merged`、`closed → reopened`、`draft → ready`、
`ready → draft`、`review pending → approved`、`review pending → changes_requested`、
`CI pending → success`、`CI pending → failure`、`CI failure → success`。
Issue：`open → closed`、`closed → reopened`、`label materially changed`、
`assignee materially changed`、`new relevant maintainer comment`、`linked PR added`、`linked PR status changed`。

---

## 13. 去重

同一状态变化只产生一次 WatchEvent / Notification。
diff 基于 **last successful snapshot**（持久化），而非进程内状态；
Harness restart 后不得重复发送已持久化的事件。

---

## 14. Notification MVP（P2.6 已实现，见 docs/NOTIFICATION-CONTRACT.md）

- 定义为 StageWatch persistent notification：task、target、event type、human readable summary、
  createdAt、acknowledged、originating session。
- Web UI：10s polling 显示 badge、unread count、notification list、显式 acknowledge
  （`conversation.session.header.actions` slot，Constraint B：无自定义 forwarded event）。
- 示例文案：`litellm PR #37677 已合并。`
- Phase 2 不自动继续 Agent 工作。

---

## 15. Resume 暂不实现（Phase 3）

MVP 可保存 `originatingSessionId / originatingTurnId`，但不得实现自动 resume / inject / restart。

---

## 16. 测试要求（不依赖真实 GitHub API：mock fetch / fixtures / fake storage / fake scheduler-time）

| # | 测试 |
|---|---|
| 1 | suggestion 可持久化 |
| 2 | suggestion 本身不创建 WatchTask |
| 3 | 点击 RPC 后才创建 WatchTask |
| 4 | 重复 RPC 不创建重复 task |
| 5 | WatchTask restart 后恢复 |
| 6 | disabled task restart 后不 re-arm |
| 7 | deleted task 不 re-arm |
| 8 | PR snapshot 正确解析 |
| 9 | Issue snapshot 正确解析 |
| 10 | token 不进入 snapshot |
| 11 | unauthenticated public request 可工作 |
| 12 | authentication error 正确处理 |
| 13 | open → merged |
| 14 | open → closed_without_merge |
| 15 | closed → reopened |
| 16 | draft → ready |
| 17 | CI pending → failure |
| 18 | CI failure → success |
| 19 | no-change 不产生 event |
| 20 | API error 不产生 false event |
| 21 | meaningful change 产生 notification |
| 22 | same snapshot 不重复通知 |
| 23 | restart 后同一 event 不重复 |
| 24 | acknowledge 工作正常 |
| 25 | 无 GitHub mutation request |
| 26 | credential 不持久化 |
| 27 | credential 不进入日志 |

---

## 17. 实现顺序（每个子阶段完成后 Fix Loop：implement → tests → lint → typecheck → self-review）

- **P2.1** Project skeleton + docs（package、plugin entry、bundle config、Phase 1 report、MVP scope、test harness）
- **P2.2** Domain model + persistence（models、storage domain、repository、CRUD、restart restoration tests）
- **P2.3** Suggestion + RPC + UI button（完整 UI consent flow，暂不接 GitHub polling）
- **P2.4** GitHub provider + snapshot（PR、Issue、auth、errors、normalized snapshot）
- **P2.5** Scheduler + semantic diff（task → interval → fetch → snapshot → diff → event）
- **P2.6** Notification UI（event → persistent notification → unread badge → list → acknowledge）
- **P2.7** Full MVP integration（完整闭环演示）

---

## 18. Definition of Done（全部满足才能申请完成）

```text
[ ] standalone Cordis plugin
[ ] zero Harness Core modifications
[ ] Phase 1 report committed to docs
[ ] suggestion appears on eligible assistant response
[ ] no WatchTask before explicit click
[ ] button creates persistent WatchTask
[ ] task survives restart
[ ] scheduler restores task
[ ] PR monitoring works
[ ] Issue monitoring works
[ ] GitHub access read-only
[ ] meaningful diff deterministic
[ ] unchanged state produces no notification
[ ] API failure produces no false change
[ ] persistent notification works
[ ] unread badge/list works
[ ] credentials not persisted
[ ] tests pass
[ ] lint passes
[ ] typecheck passes
[ ] package build passes
```

---

## 19. 明确不属于 Phase 2（禁止 scope creep）

automatic resume / automatic coding / automatic PR comments / GitHub writes / webhook server /
email notification / OS push / Slack / Discord / GitLab / Gitee / Bitbucket /
LLM semantic comment classification / generic web monitoring / arbitrary conditions /
distributed workers / cloud scheduler。

---

## 20. STOP Conditions（出现任一即停止并报告 BLOCKED，不得修改 Harness Core）

1. Phase 1 某关键 API 实际不可用
2. UI slot 无法由第三方 bundle 使用
3. `$mount` 无法完成所需 RPC
4. storage domain 无法持久恢复
5. credentials API 无法安全读取 token
6. scheduler lifecycle 与 Phase 1 判断不一致
7. package bundle 无法加载 UI + host plugin
8. 必须修改 Harness Core 才能继续

报告格式：`Expected contract / Actual source-runtime behavior / Minimal reproduction /
Affected Phase 1 assumption / Possible options / Recommended next decision`。

---

## 21. Git 原则

- 独立 Git repository；开发分支 `feat/stagewatch-mvp`；baseline clean 后进入实现。
- 本阶段不 push / 不发布 npm package / 不创建 GitHub repository。
