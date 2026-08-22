# DSH StageWatch — Phase 2 Manual UI Acceptance (P2.7B)

```text
Status: CLOSED / PASS (manual acceptance completed in the real Harness Web UI)
Harness baseline: @deepseek-ai/dsh 0.1.1-rc.2 (npx cache checkout used by this machine)
Deferred checks:
  P2.3-UI-RUNTIME-01 = CLOSED / PASS
  P2.6-UI-RUNTIME-01 = CLOSED / PASS
```

> 本文件给出**可复制执行的 Windows PowerShell 人工验收步骤**。所有命令都基于当前机器上
> **已安装的 dsh 0.1.1-rc.2 真实 CLI 契约**（`dsh --profile <name> [--patch]`、`dsh web` 别名、
> `dsh plugin --profile <name> add <pkg>`、web 子命令 `--host/--port/--trusted-host/--no-open`、
> storage-json 根 = `$DSH_HOME/storages`、web 默认 `127.0.0.1:3080`），不是猜测。
>
> **隔离原则**：验收使用项目内的 `.acceptance\home` 作为独立 `DSH_HOME`
> （已 gitignored）。绝不修改你的正式 `C:\Users\huan2\.dsh`、绝不触碰真实开发会话数据。

---

## 验收结果（已执行，2026-08-22）

### P2.3-UI-RUNTIME-01 — CLOSED / PASS

清理后的隔离基线：`suggestions = 0 / tasks = 0 / events = 0 / notifications = 0`。

1. 上一条普通 assistant turn：无 StageWatch 按钮。
2. Agent 真实调用 `stagewatch_suggest`（litellm PR #37677）。
3. 按钮 `监控 litellm PR #37677` 只出现在产生 suggestion 的 assistant turn。
4. 点击前 durable 状态：`suggestions = 1 / tasks = 0 / events = 0 / notifications = 0`。
5. 用户显式点击监控按钮。
6. UI 变为 `监控中 · litellm PR #37677`。
7. Durable 状态恰为：`suggestions = 1 / tasks = 1 / enabled = true / snapshotState = open / events = 0 / notifications = 0`。
8. 浏览器刷新保留 active UI 状态。
9. 刷新后 durable task 数仍为 1。

### P2.6-UI-RUNTIME-01 — CLOSED / PASS

隔离 acceptance 状态重置后 seed 验收 fixture（1 suggestion、1 disabled task、1 state-change event、1 未读 notification，
summary `litellm PR #37677 已合并。`，acknowledgedAt = null）。

1. 真实会话中 Notification 控件渲染于 `conversation.session.header.actions`。
2. 页头显示 `通知 · 1`。
3. DevTools Console 无 `remote.stagewatch` / slot 崩溃。
4. 打开面板：摘要与时间戳渲染，显式 `标记已读` 按钮渲染。
5. 仅打开面板**不** acknowledge（页头仍 `通知 · 1`，acknowledgedAt 仍 null）。
6. 显式点击 `标记已读`：页头 `通知 · 1` → `通知`。
7. Durable acknowledgedAt = `2026-08-22T15:48:12.793Z`。
8. 刷新保留已读状态（页头 `通知`、unread 不回归、acknowledgedAt 非空、task/event/notification 计数不重复）。

### 真实浏览器缺陷与修复（P2.7 FIX LOOP）

- 缺陷：`Error: cannot get property "remote.stagewatch" without inject`（两个 slot 条目渲染时崩溃）。
- 根因：客户端插件 `inject` 未声明 `'remote.stagewatch'`（Cordis 服务解析要求消费 fiber 在 inject 中声明
  `remote.<namespace>`；自挂载 + 同 fiber 声明会死锁，故 UI 注册移入声明依赖的嵌套 fiber）。
- 修复：commit `88d87bb` `fix: inject stagewatch remote in client slots`。
- 回归：`tests/client-injection.test.ts`（3 个测试，真实 cordis 契约复现+验证）。
- 修复后独立审查：Reviewer ACCEPT（0 Blocker / 0 Major）、Verifier PASS。

---

## 0. 一次性准备（PowerShell，项目根目录）

### 0.1 构建插件（每次代码变更后重跑）

```powershell
cd 'E:\Projects\DSH StageWatch'
npm run build
```

> 注意：必须使用完整的 `npm run build`（= build:host 然后 build:client）。
> `build:client` 负责生成 web shell 使用的 loader bundle（`lib/client.js`），
> 必须在 `build:host` 之后运行；单独运行 `build:host` 会暂时覆盖 `lib/client.js`。

### 0.2 创建隔离 acceptance profile（复制真实 web profile 骨架，不改原文件）

```powershell
$src = 'C:\Users\huan2\.dsh\profiles\web'
$dst = 'E:\Projects\DSH StageWatch\.acceptance\home\profiles\web'
New-Item -ItemType Directory -Force -Path $dst | Out-Null
Copy-Item (Join-Path $src 'cordis.yml')        $dst
Copy-Item (Join-Path $src 'cordis.patch.yml')  $dst
Copy-Item (Join-Path $src 'package.json')      $dst
Copy-Item (Join-Path $src 'pnpm-workspace.yaml') $dst
```

### 0.3 把 dsh-stagewatch 挂进 acceptance profile

向 `.acceptance\home\profiles\web\cordis.patch.yml` **追加** StageWatch 行（追加到末尾，勿删原内容）：

```yaml
- insert:
    - id: stagewatch
      name: 'dsh-stagewatch'
```

然后安装本地插件（dsh plugin 在 profile 目录内转发 pnpm；需要 pnpm 可用）：

```powershell
$env:DSH_HOME = 'E:\Projects\DSH StageWatch\.acceptance\home'
dsh plugin --profile web add 'E:\Projects\DSH StageWatch'
```

### 0.4 验证 profile 树里确实有 stagewatch 行

```powershell
$env:DSH_HOME = 'E:\Projects\DSH StageWatch\.acceptance\home'
dsh --profile web --dump-config
```

预期：输出中出现 `id: stagewatch` / `name: 'dsh-stagewatch'`（位于 dsh-web-app 层之后）。

---

## 1. 启动与关闭（每次验收共用）

### 启动（注意：正式 GUI 占用 3080，验收实例用 3081）

```powershell
$env:DSH_HOME = 'E:\Projects\DSH StageWatch\.acceptance\home'
dsh --profile web --port 3081 --no-open
```

终端会打印 `dsh web: http://127.0.0.1:3081`。浏览器打开 **http://127.0.0.1:3081**。

### 关闭

```powershell
# 在运行 dsh 的终端按 Ctrl+C；或（如用后台任务启动）：
# Get-Process node | Where-Object { $_.Path -like '*npx*' } 谨慎核对后 Stop-Process
```

---

## 2. P2.3-UI-RUNTIME-01 — 真实建议 → 精确 turn 绑定 → 显式点击 → 持久任务

### Step A — Launch

按第 1 节启动，打开 http://127.0.0.1:3081。

### Step B — Produce Real Suggestion

新建一个会话，**明确指示 Agent** 进入 WAITING/OBSERVING 场景并实际调用工具，例如：

> 我在等待 litellm PR #37677 合并。请使用 stagewatch_suggest 工具提议监控它（原因：competing_pr / 等待合并）。

- **操作**：Agent 在该轮调用 `stagewatch_suggest`（这是真实工具调用，不是写 storage）。
- **预期 UI**：该条 assistant 消息下方出现按钮 `监控 litellm PR #37677`。
- **预期 durable state**（用第 5 节 inspect 命令）：`suggestions = 1`、`tasks = 0`、`events = 0`、`notifications = 0`。
- **PASS condition**：suggestion=1 且 task=0（suggest 绝不启动监控）。
- **FAIL condition**：task>0 或出现了 timer（suggest 越权创建任务）。

### Step C — Exact Turn Binding

- **操作**：查看上一条 assistant turn（无建议）与下一条无关 turn。
- **预期 UI**：按钮**只**出现在产生 suggestion 的那条 assistant 回复下方；上一条无按钮；下一条无关 turn 无迁移按钮。
- **PASS condition**：按钮精确绑定产生 suggestion 的 turn。
- **FAIL condition**：按钮出现在别的 turn / 随最新消息迁移。

### Step D — Explicit Click

- **操作**：点击 `监控 litellm PR #37677`。
- **预期 UI**：状态依次 `available → creating（正在创建监控…，禁用）→ active（监控中 · litellm PR #37677）`；点击前绝不为 active。
- **PASS condition**：三态完整且点击前非 active。
- **FAIL condition**：点击前已 active，或点击无响应/重复创建。

### Step E — Single Durable Task

- **操作**：第 5 节 inspect 命令（只读，经真实 repository）。
- **预期 durable state**：`tasks = 1`、`enabled = true`。
- **PASS condition**：task count = 1（无重复）。
- **FAIL condition**：task > 1 或缺失。

### Step F — Refresh

- **操作**：浏览器刷新（可刷两次）。
- **预期 UI**：active 状态保留，按钮仍显示 `监控中 · litellm PR #37677`。
- **预期 durable state**：`tasks` 仍 = 1。
- **PASS condition**：刷新后 active 保留且 task 仍 = 1。
- **FAIL condition**：刷新后回到 available，或 task > 1。

### P2.3 PASS 条件汇总（全部满足才可 CLOSED）

```text
[ ] 按钮只出现在正确 assistant turn
[ ] 点击前无 task
[ ] 点击创建 task 且出现 active
[ ] 刷新保留 active
[ ] durable task count = 1，刷新后仍 = 1
```

---

## 3. P2.6-UI-RUNTIME-01 — 通知铃铛（真实 UI 交互）

后台 WatchEvent→Notification 正确性已由 automated integration 验证；此处只验证真实 UI 交互。
fixture 只写隔离 acceptance storage（见第 4 节），**不新增任何 production RPC**。

### Step A — Seed fixture（在启动 web 实例**之前**执行一次）

```powershell
cd 'E:\Projects\DSH StageWatch'
$env:DSH_HOME = 'E:\Projects\DSH StageWatch\.acceptance\home'
node scripts/seed-acceptance-notification.mjs
```

预期输出：`notification= notification:... unread summary="litellm PR #37677 已合并。"`。
（幂等：已存在 notification 时拒绝重复 seed。）

### Step B — Launch + Bell

- **操作**：按第 1 节启动 web（端口 3081），打开会话。
- **预期 UI**：会话页头出现通知铃铛 `通知 · 1`。
- **预期 durable state**：`notifications = 1` 且 `acknowledgedAt = null`（inspect 确认）。
- **PASS condition**：铃铛真实渲染且 badge=1。
- **FAIL condition**：铃铛不渲染 / badge=0 / 铃铛缺失。

### Step C — Open Panel

- **操作**：点击铃铛。
- **预期 UI**：列表打开，显示摘要 `litellm PR #37677 已合并。`、createdAt、未读状态与 `标记已读` 按钮。
- **PASS condition**：摘要/时间/未读态可见。
- **FAIL condition**：列表为空或摘要缺失。

### Step D — Opening Must NOT Acknowledge

- **操作**：只打开面板，不点任何按钮。
- **预期 UI**：badge 仍为 `通知 · 1`，行仍为未读。
- **PASS condition**：打开面板不自动已读。
- **FAIL condition**：打开面板后 badge 消失（auto-ack）。

### Step E — Explicit Acknowledge

- **操作**：点击该行的 `标记已读`。
- **预期 UI**：行变为已读、`标记已读` 按钮消失、badge 变为 `通知`（无计数）。
- **预期 durable state**（inspect）：`acknowledgedAt != null`。
- **PASS condition**：显式点击生效且 unread 减一。
- **FAIL condition**：点击无效果或 badge 未更新。

### Step F — Refresh Retains Acknowledged

- **操作**：刷新浏览器。
- **预期 UI**：badge 仍无计数（0 未读），已读状态保留。
- **预期 durable state**（inspect）：`acknowledgedAt != null` 且 notifications 仍 = 1。
- **PASS condition**：刷新后已读状态与 badge 正确。
- **FAIL condition**：刷新后回到未读或 badge 异常。

### P2.6 PASS 条件汇总（全部满足才可 CLOSED）

```text
[ ] 铃铛真实渲染
[ ] 未读 badge 真实渲染
[ ] 面板/列表真实打开
[ ] 摘要真实渲染
[ ] 打开不自动已读
[ ] 显式标记已读生效
[ ] unread 计数更新
[ ] 刷新保留已读状态
```

---

## 4. 说明

- `.acceptance\home` 是隔离 `DSH_HOME`（gitignored）：web 实例的存储根
  `$DSH_HOME/storages` = `E:\Projects\DSH StageWatch\.acceptance\home\storages`，
  seed/inspect 脚本与 web 实例读写**同一目录**，且绝不触碰 `C:\Users\huan2\.dsh`。
- P2.3 创建的 task 是 enabled：acceptance 实例会按冻结契约调度只读轮询
  （interval ≥ 15 分钟 + 初始 baseline 检查），这属于预期只读行为。
- P2.6 fixture 的任务是 **disabled**，因此通知 UI 验收不会触发任何 GitHub 请求。
- 如果你不想用 3081 端口，改 `--port <其他>` 即可，但**不要**用 3080（与当前 GUI 冲突）。
- 所有命令基于本机已安装 dsh 0.1.1-rc.2 的真实 CLI（`dsh` 位于
  `E:\DeepSeekharness\npm-cache\_npx\1e7f6d9597241db0\node_modules\.bin\dsh.ps1`）。

## 5. 只读状态检查（任意时刻）

```powershell
cd 'E:\Projects\DSH StageWatch'
node scripts/inspect-acceptance-state.mjs
```

输出 `suggestions / tasks / events / notifications` 的 durable 快照（经真实 repository，只读）。
