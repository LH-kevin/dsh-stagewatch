# DSH StageWatch — Phase 1 Architecture Report

```text
Status: ACCEPTED
Verdict: READY_FOR_MVP
Harness baseline: @deepseek-ai/dsh 0.1.1-rc.2
```

> Phase 1 只读源码核验的最终交付物（由项目主控验收）。内容来自已完成的 Phase 1 报告，
> 未经重新设计。核验对象为已安装 npm 包（`E:\…\node_modules\@deepseek-ai\`），
> 声明以 `lib/types/*.d.ts` 为准，`lib/*.js` 为打包实现，各包 README 为权威文档。

---

## 1. Repository Reconnaissance（真实源码与关键 symbol）

| 领域 | 真实文件路径（相对 `node_modules\@deepseek-ai\`） | 关键 symbol |
|---|---|---|
| 插件加载 / Cordis 树 | `cordis-plugin-loader\lib\types\config\entry.d.ts`；`dsh-app-boot\lib\index.js`（`boot()`）；`dsh-base\cordis.patch.yml`、`dsh-web-app\cordis.patch.yml` | `EntryOptions{id,name,config,disabled,inject}`；`boot()` = `loader.await()` → 树 settled → 插件 apply()；patch `- insert: - id/name/config`；profile bundle `"dsh":{"bundle":{"patch":"…"}}` + `dsh.profile.bundles` |
| 生命周期事件 / turn 结束 | `dsh-agent\lib\types\runtime-types.d.ts`；`dsh-agent-loop\lib\index.js` | `'agent/turn-stopping'`（serial，`{agent,turn,signal}`，被 loop await）；loop 在 step/end append 之后（`lib\index.js:565`）、`session.append("turn/end")` 之前（`:592`）dispatch；`agent/pre-step`、`agent/created`、`agent/session-start`、`agent/request-error`；`agent.steer()/followup()/inject()` |
| 会话事件词汇 | `dsh-session\lib\types\types.d.ts` | `SessionEventMap`（interface declaration merging 扩展）；`TurnEndReasonMap`；`Session.append(type,data,…opts)`（`lib\index.js:1444`，opts 仅 `sourceEventSeqs/surfaceOp`） |
| **事件目录硬约束** | `dsh-session\lib\types\known-event-types.d.ts:18`；`dsh-session-persistence\lib\index.js:1117-1120` | `KNOWN_SESSION_EVENT_TYPES`（仓库生成）；`assertEventsSupported`：目录外且非 `ignorable` 的事件**拒绝整个 log 重放**；append 无法设置 `ignorable` |
| Web UI 扩展（slot） | `dsh-client-runtime\lib\types\client\slots.d.ts`；`dsh-client-ui-conversation\lib\types\client\contract\slots.d.ts`；`dsh-client-ui-message-feedback\lib\client.js` | `ctx.slots.inject(key, cb)` / `slots.register(options, Component)`；`'conversation.chat.assistant-actions'`（list 槽，owner=`{messageId}`，渲染点 `lib\client.js:9732`）；先例 feedback 条目（`:695-718`）；`'conversation.chat.node'`（keyed）、`'conversation.session.header.actions'`、`'conversation.input.dock'` 等 |
| 会话节点（业务 Definition） | `dsh-client-runtime\lib\types\client\contract\conversation.d.ts:151`；`dsh-client-ui-workflow-run\lib\client.js:571-641` | `ConversationNodeDefinition{kind,target,match,start,update,buildViewNode}`；`ctx.conversationEvents.register(def)`；`ctx.slots.inject("conversation.chat.node", …register({key}))` |
| UI action RPC（client→host） | `dsh-typert-protocol\lib\types\types.d.ts:187`；`dsh-api-gateway\lib\client.js:35`；`dsh-api-remotes\lib\client.js:6049-6068` | `ctx.remote.$mount(contribution)`（**公开通用 API**，调用方 fiber 装载）；`$on/$dispatch`；宿主侧 `./typert` 由 `dsh-typert-loader` 自动发现注册 |
| Scheduler | `cordis-plugin-timer\lib\types\index.d.ts`；`dsh-jobs\lib\types\index.d.ts`；`dsh-schedule\lib\index.js` | `ctx.interval/timeout/throttle/debounce`（进程内）；`ctx.jobs`（内存态，不跨重启）；`schedule/*` 工具（session 作用域、仅 session 存活时投递）——**无 host 级持久定时器** |
| Storage | `dsh-storage\lib\types\backend.d.ts`；`dsh-storage-domain\lib\types\index.d.ts`、`domain.d.ts`；`dsh-storage-json` | `ctx.storage` hub（backend `json`）；`defineDomain(spec)`（zod record schema）；`ctx.storageDomain.open(spec)` → `table.put/get/delete/update/entries` + `domain/changed`；`$DSH_HOME/storages/<unit>.json`（web-app patch :54-62） |
| Session | `dsh-session\lib\types\index.d.ts` | `ctx.sessions.create/fork/get/list/flush`；`session.append`；`session/event`、`session/flush` 事件 |
| Notification 通道 | `dsh-host-apiproxy\lib\types\api\events.d.ts`；`dsh-session-projection\lib\types\index.d.ts`；`dsh-api-remotes\lib\types\remote-events.d.ts:16` | MuxFrame `session/event` / `session/projection`；HostFrame `host/remote-event`；api-proxy 订阅 `sessionProjections.onChanged` **自动推送**（`lib\index.js:1784`）；`API_REMOTE_FORWARDED_EVENTS`（11 项，**编译期白名单**，第三方不可扩展；已含 `credentials/reference-updated`） |
| Credentials | `dsh-credentials\lib\types\index.d.ts`、`types.d.ts`；`dsh-credentials-local` | `credentialRef/credentialKey`；`resolve/describe/set/unset/readRecord/modifyRecord/deleteRecord`；`$DSH_HOME/.credentials.yaml`（0700/0600 明文，无钥匙串） |
| 恢复 session（Phase 3） | `dsh-agent\lib\types\index.d.ts:288`；`dsh-agent-loop\lib\types\index.d.ts` | `ctx.agents.resume({resumeSessionId, agentOptions, setup})` |
| 设置 UI | `dsh-settings\lib\types\index.d.ts:225`；`dsh-client-ui-settings-plugins\lib\client.js:1276-1319` | `ctx.settings.register(ns, schema)` → `settings.plugin.item` 卡片按 namespace key 注册 |

---

## 2. 两条承重墙级约束（Phase 1 最重要的发现）

1. **仓库外插件不能追加自定义 durable session 事件。**
   `KNOWN_SESSION_EVENT_TYPES` 是仓库生成的目录（含 `schedule/change`、`goal/change` 等全部 in-repo 事件）；
   持久化读路径（`dsh-session-persistence\lib\index.js:1117-1120 assertEventsSupported`）拒绝目录外事件，
   除非 `ignorable: true`；而 `Session.append` 不接受 `ignorable`。官方注释明言
   *"Downstream (out-of-repo) plugin events are outside this list by construction; a registration surface for them is deferred until such a consumer exists."*
   → **后果**：`WatchSuggestion / WatchTask / WatchSnapshot / WatchEvent / Notification` 等 StageWatch 自有状态
   统一使用 **storage-domain sidecar**，不侵入 Harness session event schema（Constraint A）。

2. **`host/remote-event` 转发是应用级白名单。**
   `API_REMOTE_FORWARDED_EVENTS`（`dsh-api-remotes\lib\types\remote-events.d.ts:16`，11 项）是编译期常量，
   第三方自定义宿主事件名无法推送。但 `credentials/reference-updated`、`settings/document-updated` 已在白名单内可免费使用。
   → MVP 通知采用 **persistent notification + UI polling/refresh + badge/list**（Constraint B），不为实时 push 修改 Harness Core。

---

## 3. Capability Matrix

| Requirement | Harness 现有能力 | 精确 API / symbol | 可复用? | Gap |
| --- | --- | --- | --- | --- |
| 检测 turn 结束 | `agent/turn-stopping`（serial、被 await、turn 提交前） | `ctx.on("agent/turn-stopping", ({agent,turn,signal}) => …)`（`dsh-agent\lib\types\runtime-types.d.ts:301`；loop `dsh-agent-loop\lib\index.js:565`） | ✅ | 无；无已安装插件消费它 |
| 结构化 suggestion 数据 | 无"事件目录外自定义事件"能力 → storage-domain sidecar | `defineDomain({name:'stagewatch', tables:{…}})` + `table.put/get`（模板 `dsh-message-feedback\lib\index.js:70-74`） | ✅（换通道） | 自定义 session 事件不可行（§2-1） |
| 建议按钮（UI） | `conversation.chat.assistant-actions` list 槽（owner 带 `messageId`） | `ctx.slots.inject("conversation.chat.assistant-actions", () => ctx.slots.register({id:'stagewatch', order:20, inject:(sessionId)=>…}, WatchButton))`（模板 `dsh-client-ui-message-feedback\lib\client.js:695-718`） | ✅ | 需在 turn-stopping 把建议绑定到该 turn 收尾消息的 messageId |
| 按钮 RPC | Typert Remote（宿主 `./typert` 自动发现；client `$mount` 自挂载） | 包 `exports["./typert"]`（TYPERT manifest）+ `exports["./remote"]`（生成物）；client `await ctx.remote.$mount(contribution)`（`dsh-api-gateway\lib\client.js:35`） | ✅ | 无需改 `dsh-api-remotes` 装配 |
| 持久化（跨重启） | storage-domain KV（json backend） | `ctx.storageDomain.open(spec)` → `table.get/put/update/delete/entries`；`$DSH_HOME/storages/stagewatch.json` 原子写 | ✅ | 非 web profile 需自行 insert `storage/storage-json/storage-domain` 三行 |
| Scheduler | 无 host 级持久定时器 | `ctx.interval(cb, ms)`（`cordis-plugin-timer`）+ 持久任务注册表 + `apply()` 重载重 arm | ⚠️ 组合 | 无现成 durable recurring scheduler（`dsh-jobs` 内存态、`dsh-schedule` session 作用域且仅 session 存活时投递）——组合责任，非阻塞 |
| GitHub API | 无内置 GitHub 客户端 | —（全库无 github 包） | ✗ | StageWatch 自实现**只读** REST 客户端（Node 22 全局 fetch）；token 经 `ctx.credentials` |
| 通知（持久 + 可见） | storage-domain sidecar + 客户端刷新 | `stagewatch` domain `notifications` 表 + `listNotifications` RPC；UI 用 jobs/goal 式 dock/header 徽章，open/重连/定时刷新 | ✅（MVP） | 实时 push 需上游扩展（见 §7） |
| 通知（实时 push） | `session/projection` 帧自动推送 | `ctx.sessionProjections.register({key:'stagewatch', …})`（`dsh-session-projection\lib\types\index.d.ts:143`；api-proxy 桥 `dsh-host-apiproxy\lib\index.js:1784`） | ⚠️ | 投影由 **session 事件**驱动；仓库外插件无自定义事件可驱动 → 无法直接用（上游扩展项） |
| resume session（Phase 3） | AgentRegistry.resume | `ctx.agents.resume({resumeSessionId, …})` | ✅ | Phase 3 |
| GitHub token | credentials seam | `ctx.credentials.resolve(credentialRef('GITHUB_TOKEN'))`；env 来源不落盘；`credentials/reference-updated` 已在转发白名单 | ✅ | 无 token 时 GitHub 公开 API 兜底（60 req/h） |
| 插件配置 UI | settings sections | `ctx.settings.register('stagewatch', schema)` → 配置页自动出卡片 | ✅ | MVP 可选 |
| 插件挂载 | profile bundle / patch insert | `"dsh":{"bundle":{"patch":"./cordis.patch.yml"}}` 加入 `dsh.profile.bundles`；或 profile/home `cordis.patch.yml` `- insert:` 一行（双面：宿主 + `dsh.client` 浏览器） | ✅ | 用户配置步骤，非代码改动 |

---

## 4. Architecture Proposal（按真实 API 调整后）

```
dsh-stagewatch  （npm 包；Cordis 双面插件；宿主面 + 浏览器面 + cordis.patch.yml）
├─ 宿主面 (Host)
│  ├─ StageWatchService  (ctx.stagewatch)
│  │    └─ Typert Remote 端点：createWatchTask/listWatchTasks/getWatchTask/
│  │       enableWatchTask/disableWatchTask/deleteWatchTask/
│  │       listNotifications/acknowledgeNotification
│  │       （包 exports["./typert"] → typert-loader 自动注册；client 自挂载 ./remote 产物）
│  ├─ WatchTaskRepository / NotificationRepository
│  │    └─ defineDomain({name:'stagewatch', tables:{tasks, suggestions, notifications}}) + open
│  │       （写链：backend durable → 内存 → domain/changed；重启后 entries() 重载）
│  ├─ SuggestionDetector
│  │    ├─ [主] stagewatch_suggest agent 工具（dsh-schedule 模板：
│  │    │     ctx.on('agent/created') → agent.ctx.effect → agent.ctx.tools.register(defineTool({…})))
│  │    │     —— 模型明确判断 WAITING/OBSERVING 时调用，写 suggestions sidecar（含 turn）
│  │    └─ [辅] agent/turn-stopping 监听器：把该 turn 收尾 assistant message 的 messageId
│  │          绑定到 pending suggestion（UI 按钮定位用）
│  ├─ WatchScheduler（host 平面）
│  │    └─ apply() 时从 tasks 表重载 enabled 任务 → ctx.interval(intervalMinutes) 轮询；
│  │       任务变更（domain/changed）时重 arm
│  ├─ GitHubWatchProvider（READ-ONLY）
│  │    └─ 全局 fetch 调 GitHub REST；token 经 ctx.credentials.resolve(credentialRef('GITHUB_TOKEN'))
│  ├─ MeaningfulChangeDetector
│  │    └─ previousSnapshot vs currentSnapshot 语义 diff（state/merged/draft/review/CI/comments）
│  └─ NotificationAdapter
│       └─ 有变化 → notifications 表写记录（durable）→ UI 徽章/dock 显示
├─ 浏览器面 (Client)
│  ├─ WatchSuggestionButton（conversation.chat.assistant-actions strip，owner.messageId 定位）
│  │    └─ slots.inject + slots.register({id:'stagewatch', order:20}) → 渲染 [监控 owner/repo PR #N]
│  ├─ StageWatchBadge / Dock（conversation.session.header.actions / conversation.input.dock）
│  │    └─ 经 ctx.remote.stagewatch.* 读取；session open / connection/reset / 定时刷新
│  └─ WatchStatusCard（创建成功后的「正在监控 · PR #N」状态）
└─ cordis.patch.yml（bundle patch）
     └─ - insert: - id: stagewatch / name: 'dsh-stagewatch'（双面单行）
```

关键设计决策（均有源码依据）：
- **建议/通知数据走 storage-domain sidecar，不走 session log**（`KNOWN_SESSION_EVENT_TYPES` 硬约束）。
- **检测主路径 = agent 工具**（`dsh-schedule` 模板）：结构化、由模型显式判断；turn-stopping 仅做 messageId 绑定收尾。
- **RPC 自挂载**：client 端 `ctx.remote.$mount(自产 ./remote contribution)`，零上游改动。
- **调度 = 组合**：`ctx.interval` + 持久任务表 + 重启重 arm。
- **通知可见性 MVP**：sidecar 记录 + UI 徽章/dock + open/重连/定时刷新。

---

## 5. Data Model（冻结）

```ts
// WatchSuggestion —— 仅 UI 建议，不建后台任务
interface WatchSuggestion {
  kind: 'github-watch'; provider: 'github';
  owner: string; repo: string;
  target: { type: 'pull_request'; number: number } | { type: 'issue'; number: number };
  reason: string;
  stateLabel: WatchStateLabel;
  suggestedConditions: WatchCondition[];
  suggestedIntervalMinutes?: number;   // 默认 60
}
type WatchStateLabel = 'waiting_for_review'|'waiting_for_ci'|'waiting_for_merge'|'waiting_for_maintainer'|'competing_pr'|'blocked_by_external_change'|'waiting_for_issue_update';
type WatchCondition =
  | { kind: 'state-change'; from?: string; to?: string }
  | { kind: 'review'; event: 'review-submitted'|'changes-requested'|'approved'|'draft-to-ready' }
  | { kind: 'ci'; from: 'pending'|'queued'; to: 'success'|'failure' }
  | { kind: 'comment'; authorRole: 'maintainer'|'reviewer'|'author'|'bot' }
  | { kind: 'issue'; event: 'closed'|'reopened'|'labeled'|'assignee-changed' }
  | { kind: 'competing-pr'; event: 'merged'|'closed' };

// WatchTask —— 用户点击后持久化
interface WatchTask {
  id: string;
  suggestion: WatchSuggestion;
  targetUrl: string;
  intervalMinutes: number;             // ≥15；默认 60
  enabled: boolean;
  lastObserved: WatchSnapshot | null;
  createdAt: number;                   // epoch ms
  lastNotifiedAt?: number;
  originating: { sessionId: string; turn: number; messageId?: string };
}

// WatchSnapshot —— 每次 poll 的完整状态（prev vs cur 语义 diff）
interface WatchSnapshot {
  fetchedAt: number;
  state: 'open'|'closed'|'merged'; draft: boolean;
  reviewDecision?: 'APPROVED'|'CHANGES_REQUESTED'|'REVIEW_REQUIRED'|null;
  checks?: Record<string, 'pending'|'success'|'failure'|'skipped'>;
  commentCount: number;
  issueState: 'open'|'closed'; labels: string[]; assignees: string[];
  raw?: unknown;                       // 原始 JSON 仅本地调试，不参与 diff
}

// WatchEvent —— meaningful change 通知记录（sidecar）
interface WatchEvent {
  id: string; taskId: string; createdAt: number;
  changes: MeaningfulChange[];
  summary: string;
  snapshot: WatchSnapshot;
}
```

---

## 6. Lifecycle（每步 → 实现它的 service / extension point）

```
① Agent turn 收尾：模型在 WAITING/OBSERVING 时调用 stagewatch_suggest
   → dsh-schedule 模板工具注册（agent/created + agent.ctx.tools.register(defineTool)）
② 结构化建议落库：工具写 stagewatch 域 suggestions 表（sessionId + turn）
   → ctx.storageDomain（durable 写链）
③ turn 关闭：agent/turn-stopping（serial、被 loop await）
   → 绑定该 turn 收尾 assistant message 的 messageId 到 suggestion（UI 定位）
④ 按钮渲染：strip 组件读 stagewatch.suggestions(sessionId)
   → conversation.chat.assistant-actions 槽（owner.messageId 匹配）+ ctx.remote.stagewatch.*
⑤ 用户点击 → ctx.remote.stagewatch.createWatchTask({...})
   → Typert Remote（宿主 ./typert 自动注册；client 自挂载 ./remote）
⑥ WatchTask 持久化 → StageWatchService 写 tasks 表（跨重启存活）
⑦ 调度 → WatchScheduler：apply() 重载 enabled 任务 → ctx.interval(intervalMinutes)
⑧ 检查 → GitHubWatchProvider（只读 fetch；token 经 ctx.credentials.resolve(credentialRef('GITHUB_TOKEN'))）
⑨ diff → MeaningfulChangeDetector（prev/cur snapshot 语义 diff；无变化不通知）
⑩ 通知 → 有变化：写 notifications 表 + UI 徽章/dock（open/重连/定时刷新）
   [Phase 3] 恢复原任务 → ctx.agents.resume({resumeSessionId, …})
```

---

## 7. Risk / Blocker

| 检查项 | 结论 |
|---|---|
| 缺公开 UI 扩展 API？ | **无**。slots + conversationEvents + settings 卡片全部公开，均有 in-repo 先例 |
| scheduler 支持 durable recurring jobs？ | **无现成**。StageWatch 组合 `ctx.interval` + 持久任务表 + 重启重 arm（组合责任，非阻塞） |
| notification abstraction 存在？ | **无独立 `ctx.notifications` 服务**。MVP 用 sidecar 记录 + RPC + 客户端刷新；实时 push 需上游扩展 |
| 插件跨重启恢复任务？ | **可以**。任务存 storage-domain，`apply()` 重载重 arm |
| GitHub auth 挂哪个抽象？ | `ctx.credentials`（`credentialRef('GITHUB_TOKEN')`；env 来源零落盘；无 token 走公开 API） |
| 自定义 session 事件？ | **仓库外插件不可行** → 用 sidecar（Constraint A），不触碰 Core |
| 自定义 host→client 推送？ | **白名单锁死** → MVP 用客户端刷新（Constraint B） |

**上游扩展机会（Phase 3+，非 MVP 阻塞）**：
1. 给 `KNOWN_SESSION_EVENT_TYPES` 增加仓库外事件的注册面 → `stagewatch/*` 可成为 durable session 事件，通知进会话转录。
2. 在 `API_REMOTE_FORWARDED_EVENTS` 增加 `stagewatch/notification`（或通用 push API）→ 实时推送。

---

## 8. 最终判定

### ✅ READY_FOR_MVP

MVP 全部关键环节（turn 结束检测 → 结构化建议 → UI 按钮 → 按钮 RPC → 持久化 → 轮询调度 →
语义 diff → 通知可见）都存在**公开、稳定、有 in-repo 先例**的 Harness API，且均不需要修改 Harness 源码。

**组合责任清单（Phase 2 实施时配置，非代码改动）**：
1. 包发布为 bundle（`"dsh":{"bundle":{"patch":"./cordis.patch.yml"}}`），加入 profile `dsh.profile.bundles`；或 profile/home `cordis.patch.yml` insert 一行。
2. 浏览器行需 `dsh.client.platform:'web'` + `exports["./client"]`（照 `dsh-client-ui-message-feedback` 模板）；bundle 由 `dsh-client-modules` 自动服务，前端零改动。
3. 非 web profile 需自行 insert `storage/storage-json/storage-domain` 三行。
4. 构建边界：`@deepseek-ai/dsh-client-ui-slots` 类型未随本安装独立发布（已内联），第三方 TS 工程需补充类型来源。
5. GitHub token 可选；`GITHUB_TOKEN` 环境变量或 `credentials.set` 皆可，resolve 失败自动降级公开 API。
