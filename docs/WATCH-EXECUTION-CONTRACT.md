# DSH StageWatch — Watch Execution Contract

```text
Status: FROZEN (P2.5)
Harness baseline: @deepseek-ai/dsh 0.1.1-rc.2
```

> 本文件冻结 P2.5 的 watch 执行契约：scheduler lifecycle、startup re-arm、
> initial baseline policy、create/enable/disable/delete 集成、in-flight overlap 规则、
> generation invalidation、provider failure 行为、semantic diff matrix、event ordering、
> event fingerprint、event-before-snapshot crash rule、restart 行为、re-enable fresh-baseline、
> P2.5/P2.6 边界。Phase 1/P2.2/P2.3/P2.4 文档为冻结记录；`P2.3-UI-RUNTIME-01` 保持 OPEN。

---

## 1. Scheduler lifecycle

- **生产 adapter**：`cordisIntervalScheduler(ctx)` 包装真实 `ctx.interval(callback, delay)`（`@deepseek-ai/cordis-plugin-timer@1.1.3`），
  返回 fiber 绑定的 disposer；插件 dispose 时 effect 自动清理。回调异常不会被 timer 包含 → 每个 tick 由
  `WatchScheduler` 自守卫（`void tick().catch(contained log)`），绝不产生 unhandled rejection、绝不杀插件。
- **测试 adapter**：`FakeScheduler`（手动触发，无真实 timer）。
- **注册表**：`WatchScheduler` 维护 `taskId → {disposable, generation, inflight}`。
  - 不变量：one enabled WatchTask ⇒ at most one active interval（`arm` 幂等，先 cancel 再 arm）。
  - `cancel` 取消 timer 并使 generation 失效（-1）；`dispose` 清空全部。
  - 全局单调 generation（re-arm 必得新值）→ 旧捕获必然过期。

## 2. Startup re-arm（durable scheduling 的真正来源）

- 插件 apply：`store.tasks.listEnabled()` → 每个 enabled task `arm` 恰好一次。
- disabled / deleted 不 arm。`ctx.interval` 自身不 durable——durability 来自持久任务表 + 启动重派。
- 验证：real Harness smoke（预置 enabled+disabled task → 插件启动 → armedCount==1；disable RPC → 0；dispose → 0）。

## 3. Initial baseline policy

- `lastSuccessfulSnapshot == null` → arm 后 **enqueue 一次立即后台检查**（`void checkNow(...)`，绝不 await 于任何 RPC）。
- **createWatchTask RPC 不等待 GitHub**（授权与远端可用性独立；有测试证明 gated provider 下 RPC 立即返回）。
- 首次成功 snapshot → **persist as baseline，WatchEvent count += 0**（当前既有状态不是变化）。
- 重启时无 baseline 的任务同样 enqueue 初始检查；有 baseline 的任务仅 arm，不无条件立即 fetch。
- 初始检查失败：捕获、分类、sanitized 日志（taskId + error name）、保留 task、`lastSuccessfulSnapshot` 保持 null，下一 interval 重试。

## 4. create / enable / disable / delete 集成（Service ↔ Scheduler）

| 操作 | 持久化 | Scheduler |
|---|---|---|
| createWatchTask | 先持久化 task | `arm(task)`（+ 无 baseline → 初始检查，后台） |
| disableWatchTask | 先持久化 disabled | `cancel(taskId)`（timer + generation 失效） |
| enableWatchTask | 仅当此前 disabled：`{enabled: true, lastSuccessfulSnapshot: null}`（fresh baseline，不 backfill 禁用期变化） | `arm(updated)`（+ 初始检查） |
| deleteWatchTask | cancel → delete（cancel 是本地、delete 必须成功；generation guard 兜底旧写） | `cancel(taskId)` |

- disable/delete 后 in-flight 旧 check 即使成功返回，也不能写事件/推进 snapshot（generation guard + enabled/exists 复核）。
- re-enable 竞态：gen1 fetch 挂起 → disable → enable(gen2) → gen1 完成 → **discarded**（gen 不匹配）。

## 5. In-flight overlap rule

- 每 task 至多一个 in-flight check；第二 tick `skip`（`entry.inflight != null` → return）。
- 验证：gated provider + 双 tick → provider call 保持 1；完成后下一 tick 可为 2。

## 6. Provider failure behavior

- 任意 `GitHubProviderError`（401/403/404/429/5xx/timeout/network/malformed/protocol）：
  **NO WatchEvent、NO snapshot replacement、NO empty/fake state**；
  `lastSuccessfulSnapshot` 严格保持 previous 成功值；仅 `lastCheckedAt`（尝试时间戳）被记录（guarded）。
- P2.4 error taxonomy 原样利用，不 flatten 成 null。
- 具名回归：`github_failure_never_becomes_repository_change`。
- 日志 sanitized：`taskId` + `errorCode`（error class name）；无 credential/headers/raw payload。

## 7. Successful check algorithm（EVENTS FIRST, SNAPSHOT SECOND）

```
1. load durable task；ensure exists && enabled && generation current
2. provider.getSnapshot(target)
3. re-verify generation
4. previous == null → persist baseline（lastCheckedAt + lastSuccessfulSnapshot），0 events，return
5. changes = diff(previous, current)
6. for each change（按冻结顺序）：
     re-verify（exists && enabled && generation）→ 否则 discard 剩余
     dedupeKey = "<taskId>:<type>:<fingerprint>"
     existsByDedupeKey → skip；append（ConflictError → skip = already durable）
7. re-verify 后 tasks.update(lastSuccessfulSnapshot = current, lastCheckedAt)
```

- **crash rule**：事件先于 snapshot 推进。crash 在 event 后/snapshot 前 → 重启重试 → dedupe 命中 → 不丢事件、不重复。
- **partial multi-event**：任一 event append 失败 → 不推进 snapshot；重试时已存事件 dedupe、缺失补存、最后推进。
- fault-injection 回归：`exactly one MERGED event + snapshot advanced`；partial failure 后 retry 全部补齐。

## 8. Semantic diff matrix（`MeaningfulChangeDetector`，纯函数）

PR（冻结优先级）：`state-change → draft-change → review-change → ci-change → comment`
- lifecycle：`open→closed`、`open→merged`、`closed→open`（merged 是比 closed 更具体的语义，单事件）
- draft：`true→false` (ready)、`false→true` (draft)
- review：仅进入真实决策 `to ∈ {approved, changes_requested}` 且决策变化；`null ↔ REVIEW_REQUIRED` 不算变化
- CI 显式矩阵：`pending→success/failure`、`failure→success/pending`、`success→failure/pending`
- comment：`current.latestRelevantComment.id ≠ previous.id` 且 current 非空（identity=comment id，非 excerpt）
- **updatedAt-only 变化 = 无事件**（禁 JSON.stringify 全等判定）

Issue（冻结优先级）：`state-change → labels-change → assignees-change → comment → linked-pr-change`
- lifecycle：`open→closed`、`closed→open`
- labels/assignees：aggregate 单事件（`{added: sorted, removed: sorted}`）；仅重排/重复 = 无事件
- comment：同 PR
- linked PR added：per PR 一个事件（canonical key 排序）；状态变化 `open→merged/closed`、`closed→open` per PR；
  仅重排 = 无事件；removed 非 meaningful（MVP 不解释）

## 9. Event identity / fingerprint

- `fingerprint = sha256(JSON.stringify({type, ...canonicalPayload}))`（Node 标准 crypto，无新依赖）。
- canonical payload 只含 semantic identity（`{from, to}`、`{commentId}`、`{added, removed}`、`{repo, number, action|from, to}`）；
  **不含** credential / HTTP metadata / poll timestamp / random / unordered arrays。
- `dedupeKey = "<taskId>:<type>:<fingerprint>"`（复用 P2.2 唯一约束；`existsByDedupeKey` + append ConflictError 双保险）。
- `WatchEvent.createdAt` 用 P2.2 injected Clock（本地观察时间，≠ 远端 updatedAt）；event id 随机生成但去重依据是 fingerprint。

## 10. Re-enable fresh-baseline semantics（P2.5 冻结）

- disable = monitoring gap；re-enable → 清空 `lastSuccessfulSnapshot` → arm → 初始检查。
- 用户不会收到禁用期间发生的变化。dirty 字段仍在 P2.2 frozen schema 内（update patch 合法）。

## 11. Restart behavior

- 新 process/context B + 新 repository/domain 实例 → startup listEnabled → timer re-armed。
- 有 snapshot → 正常 interval；无 snapshot → interval + 初始检查（继续建立 baseline）。
- 已持久化事件不重发（dedupeKey 跨重启存在）。

## 12. P2.5 / P2.6 boundary

- P2.5 终点：`meaningful change → durable WatchEvent`。
- **禁止** `StageWatchNotificationRepository.create(...)`、badge、list、ack UI、resume、GitHub write、webhook。
- P2.6 才负责 `WatchEvent → Notification → unread UI`。

## 13. Security audit（P2.5）

- 无 suggestion 触发的 polling（suggestion → 无 task、无 timer、provider call=0，升级回归测试）。
- 无 disabled 轮询、无 deleted 复活、无 GitHub mutation、无 client 可控 scheduler、无新增绕过 consent 的公开 RPC
  （`checkNow` 是 host 侧测试缝，非 remote）。
- credential/raw headers 不进日志；structured log 字段仅 `taskId / errorCode / eventType / target canonical identity`。
