# DSH StageWatch

**GitHub 阶段监控插件（DeepSeek Harness 独立插件）**

> **English summary** — DSH StageWatch is an independent plugin for
> [DeepSeek Harness](https://github.com/deepseek-ai) that watches GitHub pull requests
> and issues on your behalf. The agent can only *suggest* monitoring; monitoring starts
> only after you explicitly click the watch button in the UI. All GitHub access is
> strictly read-only, and the plugin never modifies Harness Core.

---

## 这是什么 / 解决什么问题

在 DeepSeek Harness 中处理任务时，常常会遇到「正在等待某个 PR / Issue 发生变化」的状态：
等待 CI 通过、等待 review、等待维护者回复、等待合并。人工反复刷新 GitHub 页面既低效又容易遗漏。

DSH StageWatch 把这个闭环带进 Harness Web UI：

```
建议监控（Agent）→ 用户显式同意 → 持久 WatchTask → 只读轮询 GitHub
→ 语义 diff → 持久 WatchEvent → 持久 Notification → UI badge / 通知列表
```

它是**独立的 Harness 插件**：

- 不修改 Harness Core（Harness Core 改动 = 0）；
- 不改变 Harness 的 `schemaVersion`（保持 1）；
- 不引入自定义 Session 事件类型、不扩展 Harness 的 forwarded events 白名单；
- 只通过公开插件机制挂载：Loader 入口（host）+ client bundle（web）+ Typert RPC。

---

## 核心同意契约（不可绕过）

> **建议 ≠ 监控（suggestion ≠ monitoring）**

- Agent 只能通过 `stagewatch_suggest` 工具**提出监控建议**；
- 建议本身**不会**创建任何 WatchTask、**不会**启动任何后台轮询或定时器；
- 监控只有在你在 UI 中**显式点击**监控按钮之后才开始；
- 存在未消费的 suggestion 时，按钮只出现在产生该 suggestion 的那一条 assistant 回复下方；
- 该契约有回归测试保证：`stagewatch_suggest` 之后 `tasks` 数量必须仍为 0。

## 支持的监控目标（MVP）

- GitHub Pull Request
- GitHub Issue

不支持 GitLab / Gitee / Bitbucket / 任意网页监控。

## 有意义的变更（Meaningful Changes）

监控对归一化快照做**语义 diff**（不是简单比较 `updatedAt`）。当前实现的事件类型与
源码契约（`src/model/event.ts`、`src/watcher/diff.ts`）完全一致：

**Pull Request**

| 事件 | 含义 |
|---|---|
| `state-change` | open → merged / closed、closed → open（merged 比 closed 更具体） |
| `draft-change` | Draft ↔ Ready for review |
| `review-change` | 出现新的 Approved 或 Changes Requested（review 决策） |
| `ci-change` | CI 明确状态迁移（pending→success/failure、failure↔success、success→pending 等） |
| `comment` | 出现新的维护者评论（owner / member / collaborator） |

**Issue**

| 事件 | 含义 |
|---|---|
| `state-change` | open ↔ closed |
| `labels-change` | 标签增 / 删（聚合为一条事件） |
| `assignees-change` | 负责人增 / 删（聚合为一条事件） |
| `comment` | 出现新的维护者评论 |
| `linked-pr-change` | 新增关联 PR；或关联 PR 的 open / merged / closed 状态变化 |

不会产生事件：`updatedAt` 变化、评论正文内容本身的变化、非维护者评论、unknown 枚举的猜测性解释。

## 通知

- 每个有意义变更 → **持久化通知**（Notification 是 durable WatchEvent 的可视化投影，一个事件至多一条通知）；
- Harness Web UI 页头铃铛：未读数 badge + 通知列表（newest-first）；
- **打开面板不会自动已读**；必须显式点击每条通知的 `标记已读`；
- 已读状态持久化：刷新页面、重启 Harness 后保留；
- 列表由客户端本地 10 秒轮询刷新（与 GitHub 轮询节奏无关）；
- 无系统推送：没有 email / OS / Slack / Discord 通知。

## 持久化

- StageWatch 使用**独立的 storage-domain sidecar**（`stagewatch` domain），不使用自定义
  Session 事件类型（Harness 的 persistence read path 拒绝目录外事件）；
- WatchSuggestion / WatchTask / WatchSnapshot / WatchEvent / Notification 全部持久化；
- Harness 重启后恢复调度并做 startup reconciliation；同一变更不会产生重复事件或重复通知；
- 轮询失败、通知写入失败都不会伪造「变更」事件。

## 环境要求

- DeepSeek Harness：`@deepseek-ai/dsh 0.1.1-rc.2`（本 MVP 的验证基线，见 `docs/PHASE2-ACCEPTANCE.md`）
- ⚠️ **当前 Harness 生态依赖是 RC / pre-release 软件**（`@deepseek-ai/*@0.1.1-rc.2` 等）。
  本项目只声明对已验证版本（`0.1.1-rc.2`）的兼容性，不对任何未测试版本作兼容性承诺；
  `latest` tag 指向的旧 RC 版本并非本项目验证目标。
- 开发 / 构建环境：Node.js（本项目在 Node v24 上验证），npm ≥ 10。

## 安装（源码 / 本地安装）

1. 获取源码并安装依赖：

   ```bash
   git clone https://github.com/LH-kevin/dsh-stagewatch.git dsh-stagewatch
   cd dsh-stagewatch
   npm ci
   npm run build
   ```

2. 挂载到 profile，二选一：

   - **方式 A（bundle 列表）**：把 `dsh-stagewatch` 加入 profile 的 `dsh.profile.bundles`；
   - **方式 B（patch 层）**：在 profile 或 `$DSH_HOME/cordis.patch.yml` 追加（与包内
     `cordis.patch.yml` 相同的行）：

     ```yaml
     - insert:
         - id: stagewatch
           name: 'dsh-stagewatch'
     ```

3. 用 DSH CLI 把本地插件安装进 profile（需要 pnpm 可用，`dsh plugin` 会把参数转发给
   profile 目录内的 pnpm）：

   ```powershell
   dsh plugin --profile <profile> add <repo>
   ```

4. 验证挂载：

   ```powershell
   dsh --profile <profile> --dump-config
   ```

   预期输出包含 `id: stagewatch` / `name: 'dsh-stagewatch'`。

> 完整过程示例见 `docs/PHASE2-UI-ACCEPTANCE.md`（隔离 DSH_HOME 的人工验收步骤）。

## GitHub 凭证

- StageWatch 通过 Harness 的 **credential 抽象**解析 `GITHUB_TOKEN`
  （`ctx.credentials.resolve('GITHUB_TOKEN')`）；
- **token 可选**：未配置 token 时，以未认证方式访问**公开仓库**（接受较低的 rate limit）；
  配置了 token 时，请求携带 `Authorization: Bearer <token>`；
- 私有仓库或权限不足：返回明确的认证 / 授权错误，绝不解释成「仓库消失 / PR 关闭 / Issue 删除」；
- **不要把 token 写进源码或配置文件**；请在 Harness 的 credential 设置中配置名为
  `GITHUB_TOKEN` 的凭据（具体入口以你的 Harness 版本为准）；
- token 绝不进入 WatchTask / WatchSnapshot / WatchEvent / Notification / 日志 / 错误信息。

## 使用流程

```
Agent 进入 WAITING / OBSERVING 状态
        ↓ 调用 stagewatch_suggest（仅建议，不创建任务）
UI 在对应 assistant 回复下方出现监控建议按钮
        ↓ 用户显式点击
WatchTask 创建并持久化（幂等，无重复）
        ↓ 只读轮询 GitHub（GET only，间隔 ≥ 15 分钟）
归一化快照 → 语义 diff（确定性指纹，重启不重复）
        ↓ 有意义变更
持久化 WatchEvent → 持久化 Notification → UI badge / 通知列表
```

## 安全

- **GitHub 访问只读**：生产 provider 只执行 GET 请求（`get` / `getAllPages`），
  不存在任何 GitHub 写入 / 变更 API（MVP）；
- WatchSnapshot 只含冻结字段：无 raw payload、无 headers、无 rate-limit 元数据、
  无 credential、无完整 reviews/comments/check-runs 列表（strict schema 拒绝多余字段）；
- 请求超时 15 秒、分页上限 10 页、linked PR 上限 8 个——超限明确报错，绝不静默截断；
- 客户端 bundle 只含 UI 代码：构建后审计确认不含 storage / credentials / GitHub provider /
  服务端逻辑（`node:fs`/`node:crypto`、`GITHUB_TOKEN`、`Bearer` 等均不在 client 产物中）；
- 通知内容为 formatter 生成的摘要，无 token、无原始 payload、无完整评论正文。

## 限制（MVP）

- 仅 GitHub（PR / Issue）；不支持 GitLab / Gitee / Bitbucket
- 轮询制（间隔 ≥ 15 分钟，冻结下限），非 webhook，无即时事件推送
- 无自动恢复（auto-resume）能力
- 无自动编码 / 自动处理能力
- 无任何 GitHub 写入能力
- 无 email / OS / Slack / Discord 推送（仅 Harness UI 内通知）
- 无分布式调度（单实例 scheduler，重启后重新调度持久任务）
- 无通用网页监控
- 依赖 DeepSeek Harness RC（pre-release）包
- 无 mark-all-read、无通知删除、无 LLM 评论语义理解

## 开发

```bash
npm ci                  # 安装锁定依赖
npm run build           # = build:host（tsc）+ build:client（esbuild bundle）
npm test                # vitest run（Phase 2 冻结证据：284 tests / 20 files PASS）
npm run typecheck       # tsc --noEmit
npm run lint            # eslint src tests scripts
npm run check           # typecheck + lint + build + test
npm pack --dry-run      # 预演发布内容（prepack 会自动重新构建 lib/）
```

## 卸载

1. 从 profile 移除插件（`dsh plugin` 会把参数转发给 profile 内的 pnpm，并同步
   `dsh.profile.bundles`）：

   ```powershell
   dsh plugin --profile <profile> remove dsh-stagewatch
   ```

2. 若通过 patch 层挂载：删除 profile / `$DSH_HOME/cordis.patch.yml` 中的
   `stagewatch` insert 行；若通过 bundles 列表挂载：从 `dsh.profile.bundles` 移除
   `dsh-stagewatch`。
3. 重启该 profile 后生效；`dsh --profile <profile> --dump-config` 不再输出
   `id: stagewatch` 即卸载完成。

## Troubleshooting

- **Windows 本地路径含空格导致 `dsh plugin add` 失败**：`dsh plugin` 通过 pnpm 转发安装参数，
  含空格的本地路径可能被拆分；请把项目放在无空格路径（如 `C:\dev\dsh-stagewatch`）后重试。
- **`dsh plugin` 报 pnpm not found**：profile 插件管理依赖 pnpm，请先安装 pnpm 并加入 PATH。
- **端口冲突**：Harness Web UI 默认使用 3080；本地验证实例请换用其他端口（如 3081）。
- **`npm audit` 在默认 registry 下失败**：部分镜像 registry 未实现安全公告接口，请显式使用
  `npm audit --registry=https://registry.npmjs.org`。

## 文档

- `docs/MVP-SCOPE.md` — MVP 范围冻结
- `docs/CONSENT-FLOW.md`、`docs/GITHUB-PROVIDER-CONTRACT.md`、`docs/WATCH-EXECUTION-CONTRACT.md`、
  `docs/NOTIFICATION-CONTRACT.md`、`docs/PERSISTENCE-CONTRACT.md` — 行为契约
- `docs/PHASE1-ARCHITECTURE-REPORT.md`、`docs/PHASE2-ACCEPTANCE.md` — 架构与验收记录

## 反馈与贡献

- 问题与建议：<https://github.com/LH-kevin/dsh-stagewatch/issues>
- 贡献指南：[CONTRIBUTING.md](CONTRIBUTING.md)

## License

[MIT](LICENSE) — Copyright (c) 2026 LH-kevin
