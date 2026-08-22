# DSH StageWatch — Notification Contract

```text
Status: FROZEN (P2.6)
Harness baseline: @deepseek-ai/dsh 0.1.1-rc.2
```

> 本文件冻结 P2.6 的通知契约：durable WatchEvent → deterministic Notification projection →
> commit ordering（EVENTS → NOTIFICATIONS → SNAPSHOT）→ startup reconciliation →
> formatter 规则 → Typert read/ack RPC → client polling UI（badge/list/ack）→ 信任边界。
> Phase 1/P2.2–P2.5 文档为冻结记录；`P2.3-UI-RUNTIME-01` 保持 OPEN，P2.6 新增
> `P2.6-UI-RUNTIME-01`（浏览器实机点击通过，环境无浏览器自动化 → OPEN）。

---

## 1. 数据流（frozen）

```
WatchEvent (durable, P2.5)
        ↓ materializeNotification(store, task, event, change)
StageWatchNotification (durable, sidecar `stagewatch` domain)
        ↓ Typert RPC (listNotifications / getUnreadNotificationCount / acknowledgeNotification)
client polling (10s) → unread badge → list → explicit acknowledge
```

- **Notification 是事件的可视化投影，不是第二事件源**：identity、summary、时间戳全部由
  已持久化的 WatchEvent + WatchTask 派生；projector 绝不调用 GitHub、绝不独立重新 diff、
  绝不引用失败候选的随机 id。
- 一个 durable WatchEvent ⇒ **至多一个** Notification。

## 2. Notification identity（deterministic）

- `notificationIdForEvent(eventId) = 'notification:' + sha256(eventId)`。
- 仓库层 `createOrGet(id, input)` 三重收敛：id 已存在 → 返回现有；`findByEventId` 命中 →
  返回现有；否则 put（确定性 id，重试/并发收敛到同一逻辑记录）。
- **绝不** `randomUUID`-only；事件重试（crash 窗口）必须引用真实 durable event id。

## 3. Commit ordering（EVENTS → NOTIFICATIONS → SNAPSHOT）

```
1. load durable task；verify exists && enabled && generation
2. provider.getSnapshot(target)
3. previous == null → baseline（0 events / 0 notifications），return
4. changes = diff(previous, current)
5. for each change（冻结顺序）：
     re-verify（exists && enabled && generation）→ 否则 discard 剩余
     durable = events.getByDedupeKey(dedupeKey) ?? events.append(...)
       （ConflictError → getByDedupeKey 解析真实事件）
     re-verify
     materializeNotification(store, task, durable, change)   ← 失败即抛 → 阻塞 snapshot
6. re-verify → tasks.update(lastSuccessfulSnapshot = current, lastCheckedAt)
```

- **notification 失败 ⇒ snapshot 不推进**（fault-injection 回归：createOrGet 抛错 →
  事件已存、通知未存、snapshot 保持旧值；重试收敛：dedupe 复用事件 → 通知落盘 → snapshot 推进）。
- crash 窗口（通知已存、snapshot 未推进）→ 重启重试 → createOrGet 幂等 → 无重复通知。

## 4. Startup reconciliation

- 插件 apply：re-arm 循环之后执行 `reconcileNotifications(store, log)`。
- 范围（frozen）：
  - 历史 durable WatchEvent（P2.5 时代）→ 补 materialize。
  - **disabled task 的历史事件仍 reconcile**（事件是已确认的 durable 事实）。
  - **deleted task 的孤儿事件跳过、不复活**（无 task 则不可达，绝不伪造 origin）。
  - 已存在 notification 的事件绝不触碰（restart 不重复）。
  - 无法重建的 change（`reconstructChange` 返回 undefined）→ 跳过 + sanitized 日志
    （`taskId` + `eventId`，不泄露 payload）。
- `reconstructChange(event)`：对 `diff(event.previous, event.current)` 按
  `type === event.type && "<taskId>:<type>:<fingerprint>" === event.dedupeKey` 匹配。

## 5. Formatter（纯函数，无 LLM、无 GitHub、无凭据、无全文）

| 类型 | 文案 |
|---|---|
| state-change (PR merged) | `{repo} PR #{n} 已合并。` |
| state-change (PR closed-unmerged) | `{repo} PR #{n} 已关闭且未合并。` |
| state-change (PR reopened) | `{repo} PR #{n} 已重新打开。` |
| state-change (Issue closed/reopened) | `{repo} Issue #{n} 已关闭。` / `已重新打开。` |
| draft-change | `已准备就绪（Draft → Ready for review）。` / `已转为草稿。` |
| review-change | `已获得批准（Approved）。` / `收到 Changes Requested。` |
| ci-change | `的 CI 已通过。` / `的 CI 失败。` / `的 CI 重新运行中。` |
| comment | `有新的维护者评论。` |
| labels-change / assignees-change | `的标签已变更。` / `的负责人已变更。` |
| linked-pr-change | `新关联了 PR #{n}。` / `关联的 PR #{n} 状态变为{已合并/已打开/已关闭}。` |

- 无法生成已知句子的 type/组合 → 抛 `NotificationProjectionError`（**显式失败**，
  绝不给通用 "something changed"）。

## 6. RPC surface（10 methods，`ctx.remote.stagewatch`）

| 方法 | 请求 | 结果 | 语义 |
|---|---|---|---|
| listNotifications | `{limit?}` (1..100, 默认 50) | `WatchNotificationView[]` | newest-first：`createdAt DESC, id DESC` |
| getUnreadNotificationCount | `{}` | `{count}` | 服务端权威：全部 durable 未读数 |
| acknowledgeNotification | `{notificationId}` | `WatchNotificationView` | 幂等；服务端 Clock 盖 `acknowledgedAt` |

- 信任边界：client 只能提交 `{notificationId}`；summary/createdAt/acknowledgedAt/eventId/
  taskId/originating* 一概不接受（strict schema 拒绝 → `invalid-request`）。
- 未知 id → 封闭错误码 `notification-not-found`（新增 wire 枚举，非 durable schema）。
- 错误映射：storage 异常 → `storage-failure`（safe message），绝不泄漏原始异常。

## 7. Client UI（NotificationBell，`conversation.session.header.actions` order 20）

- **只读轮询**：mount 立即一次 + 每 10s 一次（本地 UI 刷新，与 ≥15min GitHub interval 无关）；
  重叠保护（in-flight 跳过）；失败保留最后已知状态（**绝不清零 badge**）；unmount 清 timer。
- badge：`未读数 > 0` 时显示；无任何通知前渲染 null（组件保持挂载继续轮询）。
- 面板：newest-first 列表 + 未读高亮 + 每条显式 `标记已读` 按钮。
- **render/open 零自动 acknowledge**；summary 以 React 文本节点渲染（无 innerHTML）。
- Constraint B 回归：`notification_ui_uses_polling_not_custom_forwarded_events`
  （轮询驱动 badge，无自定义 forwarded event）。
- client bundle 零 server code：构建产物不含 storage-json/domain、credentials、
  GitHub provider、NotificationProjector、node:crypto/fs（构建后 grep 验证）。

## 8. 不实现（scope 冻结）

resume / continue-original-task / OS push / email / Slack / Discord / GitHub write /
webhook / mark-all-read / notification deletion / LLM summarization / 自定义 forwarded event。

## 9. Security audit（P2.6）

- 无 suggestion 触发的通知；`initial_baseline_never_creates_notification`、
  `github_failure_never_creates_notification`（具名回归）。
- 通知内容 = formatter 摘要（含 target 规范身份），无 token、无原始 payload、无完整评论。
- acknowledgedAt 只由服务端 Clock 写入；client 无法伪造任何通知字段。
- 日志 sanitized：`taskId / eventId / eventType / materialized / skipped`。
