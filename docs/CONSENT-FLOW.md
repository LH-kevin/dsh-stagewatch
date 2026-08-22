# DSH StageWatch — Consent Flow（用户授权闭环）

```text
Status: FROZEN (P2.3)
Harness baseline: @deepseek-ai/dsh 0.1.1-rc.2
```

> 本文件冻结 P2.3 的用户授权契约：WatchSuggestion ≠ WatchTask、显式点击契约、
> origin binding、RPC trust boundary、createWatchTask 幂等、UI 状态机、refresh 恢复、
> P2.3 vs P2.5 边界。Phase 1 报告与 P2.2 persistence contract 是冻结记录，不做滚动修改。

---

## 1. 核心不变量

```text
WatchSuggestion != WatchTask
NO USER CLICK == NO WatchTask
```

唯一合法创建路径：

```text
Agent suggestion → button rendered → USER EXPLICIT CLICK → RPC(suggestionId) → WatchTask
```

以下任何行为都是 P2.3 Blocker：
- Agent 调用 `stagewatch_suggest` 自动创建 WatchTask
- UI 仅渲染就创建 WatchTask
- 页面加载/刷新自动创建 WatchTask

回归测试（强制）：`tests/consent.test.ts` — `suggesting_monitoring_does_not_start_monitoring`
（suggest → persist → render → NO click → reopen persistence → WatchTask count == 0）。

---

## 2. stagewatch_suggest 工具契约

- 输入（wire）：`{ target: {kind, owner, repo, number}, reason, explanation, suggestedConditions?, suggestedIntervalMinutes? }`。
- **服务端派生元数据**（模型不可伪造）：`originatingSessionId`（来自 `exec.agent.session.id`）、
  `originatingTurnId`（来自 `session.events` 折叠出的当前未闭合 turn）、`createdAt`（Clock）、`suggestionId`（IdGenerator）。
- 重复策略：同一 (session, turn, target canonical key, reason category) 重复调用 → 返回已存在 suggestion（`created: false`），不重复创建。
- 工具结果明确区分 suggested 与 watching：
  `"Monitoring suggestion recorded. The user has NOT started monitoring — no watch is active until the user clicks the button."`
- 描述文本仅允许在 WAITING / OBSERVING / BLOCKED_BY_EXTERNAL_STATE 时使用；不做关键词扫描 detector。

---

## 3. Origin Binding（承重墙）

- 建议绑定键：`originatingSessionId + originatingTurnId`（durable，来自运行时上下文与 session log）。
- UI 侧：`conversation.chat.assistant-actions` 槽组件对每个 finalized assistant message
  收到 `{ messageId }` + 框架 `sessionId`；通过 `useSession` 在组装好的 conversation snapshot
  （由 log 派生，非用户输入）中按 `messageId` 找到 `AssistantMessageNode.turn` → 查询
  `listWatchSuggestions({sessionId, turn})`。
- **禁止**："最近一条消息"启发式；错绑会显示在错误的 turn/session。
- 运行时证据：`tests/runtime-smoke.test.ts` 通过真实 gateway 验证 (session, turn) 查询契约；
  `tests/turn-binding.test.ts` 验证 turn 9/10/11 与 session A/B 的隔离。

---

## 4. RPC Trust Boundary（`ctx.stagewatch`）

| 方法 | 请求 | 说明 |
|---|---|---|
| `listWatchSuggestions` | `{sessionId, turn}` | turn 查询契约（UI 消费） |
| `getWatchTask` / `listWatchTasks` | `{taskId}` / `{sessionId?}` | 读 |
| `createWatchTask` | `{suggestionId}` | **唯一创建入口**；服务端从持久化 suggestion 派生 target/conditions/interval/origin/session/turn/enabled/timestamps/id |
| `enableWatchTask` / `disableWatchTask` / `deleteWatchTask` | `{taskId}` | 管理 |

- 客户端不能指定：taskId、owner/repo/number、conditions、sessionId/turnId、createdAt、enabled。
- RPC 输入在 server boundary 用 strict zod 校验（`invalid-request`）；未知 suggestion → `suggestion-not-found`；
  存储异常映射为 `storage-failure`（不泄漏 raw exception）。
- 无绕过 consent 的入口（不存在 `createWatchTaskFromTarget` 之类 RPC）。
- 挂载：宿主侧 `exports["./typert"]`（TYPERT host manifest，typert-loader 注册）；
  浏览器侧 `ctx.remote.$mount(STAGEWATCH_REMOTE)` 自挂载，不改 api-remotes 装配。

---

## 5. createWatchTask 幂等

- 契约：`same suggestionId → exactly one WatchTask`。
- 算法：validate → suggestion exists → `findBySuggestionId`（命中即返回已有）→ create →
  持久层唯一性冲突（race）时 load existing 返回。
- 并发：per-suggestionId 进程内队列串行化 check+create；`Promise.all([create×4])` → 1 task、同一 task id。
- 防重不依赖 UI disable（UI 防抖不是 persistence correctness）。

---

## 6. UI 状态机（assistant-actions 条目，order 20）

| 状态 | 文案 | 行为 |
|---|---|---|
| available | `监控 <repo> PR/Issue #<n>` | 可点击 |
| creating | `正在创建监控…` | disabled |
| active | `监控中 · <repo> PR/Issue #<n>` | disabled（不可重复创建） |
| error | `创建监控失败 · 重试` | 可重试；失败绝不切换为 active |

- 一个 turn 可有多个 suggestion → 独立渲染多个 action；同一逻辑 suggestion 不重复（工具去重）。
- 渲染/挂载零 mutation 副作用（RPC 只在 useEffect 数据加载与 onClick 中发起）。
- 多个 suggestion 中若某个已删除（stale）→ 查询返回空 → 不渲染；绝不凭客户端缓存重建 task。

---

## 7. Refresh Recovery

- UI 真相来源 = server persistence。组件挂载时查询 `listWatchSuggestions` + `listWatchTasks`，
  已存在 task 的 suggestion 直接渲染 active；刷新/重挂载不会回到 available、不会重复创建。
- 证据：`tests/ui.test.tsx`（remount 恢复 active、active 渲染零 create 调用）。

---

## 8. P2.3 vs P2.5 边界

- P2.3 中 `WatchTask exists && enabled=true` 只表示 **user has authorized monitoring**。
- 不 arm timer、不轮询、无 GitHub 访问、无 diff、无 notification——全部属于 P2.5/P2.6。
- 文档与 UI 的「监控中」在 P2.5 之前仅指 monitoring task created，不得宣称后台轮询已运行。

---

## 9. 安全审计结论（P2.3）

- 无 GitHub credential/token 处理；无任意 task 创建；无 client 可控 session/turn/target；
- reason/explanation 仅作 React 文本渲染（无 HTML injection）；RPC 错误不携带 raw stack 到 UI。
