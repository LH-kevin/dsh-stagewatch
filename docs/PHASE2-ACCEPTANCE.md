# DSH StageWatch — Phase 2 Final Acceptance

```text
PHASE 2: ACCEPTED
DSH STAGEWATCH MVP: ACCEPTED
Harness baseline: @deepseek-ai/dsh 0.1.1-rc.2
Branch: feat/stagewatch-mvp
```

> 本文档记录 Phase 2（MVP）最终验收状态。发布（push / npm publish / tag / release / merge）
> 属于 Phase 3 / Release Preparation，需另行授权；本阶段未执行任何发布动作。

## 1. 子阶段验收矩阵

```text
P2.1: PASS   (commit f6eb1bf  — project skeleton + docs)
P2.2: PASS   (commit 111cb89  — domain model + persistence)
P2.3: PASS   (commit 7b18104  — suggestion + RPC + UI button)
P2.4: PASS   (commit e845e83  — GitHub read-only provider + snapshot)
P2.5: PASS   (commit f18d67e  — scheduler + semantic diff)
P2.6: PASS   (commit d8f6881  — persistent notifications + notification UI)
P2.7A: PASS  (commit 2260649  — full MVP integration + final review)
P2.7 FIX: PASS (commit 88d87bb — client remote.stagewatch injection fix)
P2.7B: PASS  (manual real-Web-UI acceptance)

P2.3-UI-RUNTIME-01: CLOSED / PASS
P2.6-UI-RUNTIME-01: CLOSED / PASS

Independent Reviewer: ACCEPT (0 Blocker / 0 Major)
Independent Verifier: PASS
```

## 2. 真实浏览器缺陷记录（P2.7 FIX LOOP）

- **缺陷**：`Error: cannot get property "remote.stagewatch" without inject` ——
  `conversation.chat.assistant-actions` 与 `conversation.session.header.actions` 两个 StageWatch
  slot 条目在真实 Web UI 渲染时崩溃。
- **根因**：Cordis 服务解析契约要求消费 fiber 在其 `inject` 中声明 `remote.<namespace>`；
  StageWatch 客户端插件的 `inject = ['slots','remote']` 缺少 `'remote.stagewatch'`。
  自挂载 + 同 fiber 声明会死锁（fiber 需依赖满足才激活，而挂载发生在 apply 内），
  故修复把 UI 注册移入声明该依赖的嵌套 fiber `dsh-stagewatch.ui`。
- **修复 commit**：`88d87bb4df8b52eb79ca8538c8fb69c3b95f4a48` `fix: inject stagewatch remote in client slots`。
- **回归测试**：`tests/client-injection.test.ts`（3 个测试，真实 Cordis 服务机制复现契约并验证两个 slot 解析）。

## 3. 最终自动化证据

```text
full suite:               284 tests / 20 files  PASS
client-injection:         3/3  PASS
targeted UI/runtime:      25 passed
integration-mvp:          17/17  PASS
typecheck:                PASS
lint:                     PASS
build:                    PASS
npm run check:            PASS
npm pack --dry-run:       90 files（含 lib/**、cordis.patch.yml、package.json；排除 tests/docs/scripts/.acceptance/.git）
git diff --check:         clean
schemaVersion:            1（未改变）
remote surface:           10 methods（未改变）
GitHub provider:          read-only（仅 GET）
Harness Core changes:     0
```

## 4. Runtime / Package Smoke

- 真实 `@deepseek-ai/dsh 0.1.1-rc.2` 组合 runtime smoke（`tests/runtime-smoke.test.ts`，6 tests）：
  plugin host 加载、`stagewatch_suggest` 注册、RPC 挂载、client bundle 注册（loader 格式）、
  启动 re-arm、startup reconciliation、gateway list/count/ack、dispose 清理 —— 全部通过。
- 隔离 install/load smoke：`npm pack` → 临时目录安装 → `import('dsh-stagewatch')`（148 exports、
  schemaVersion=1）、`/typert`（10 invocations）、`/remote`（10 descriptors）成功；client 为浏览器 bundle。
- 客户端 bundle 审计：`lib/client.js` 无 dsh-storage-json/domain、GitHubCredentialProvider、
  GITHUB_TOKEN、GitHubWatchProvider、NotificationProjector、WatchTaskRepository、node:fs/crypto、
  API_REMOTE_FORWARDED_EVENTS、Bearer。

## 5. 最终 Git 状态

```text
branch:  feat/stagewatch-mvp
HEAD:    18681311aed15d64d5627dcd431a61da1551b69e  (docs: record phase 2 ui acceptance)
worktree: clean
commits: f6eb1bf → 111cb89 → 7b18104 → e845e83 → f18d67e → d8f6881 → 2260649 → 88d87bb → 1868131 (docs: record phase 2 ui acceptance)
未执行：push / merge / rebase / tag / npm publish / GitHub repository creation
```

## 6. MVP 能力与已知限制（Final Accept 不代表以下能力存在）

```text
具备：suggest → explicit consent → durable WatchTask → read-only GitHub polling (>= 15 min)
      → semantic diff → durable WatchEvent → persistent Notification → Web UI badge/list/ack
      → 重启恢复调度 → startup reconciliation → 10-method Typert RPC

限制（不实现）：
  automatic resume / OS push / webhook / instant GitHub event delivery / GitHub writes
  multi-provider / GitLab/Gitee / distributed scheduler / LLM comment understanding
  GitHub polling interval >= 15 分钟（冻结下限）
  Notification UI polling = 当前冻结节奏（10s 本地刷新）
  Harness restart 重新调度持久任务
  notifications 是 Harness UI 内通知（非系统推送）
```

## 7. 文档索引

- `docs/PHASE1-ARCHITECTURE-REPORT.md`（ACCEPTED）
- `docs/MVP-SCOPE.md`、`docs/PERSISTENCE-CONTRACT.md`、`docs/CONSENT-FLOW.md`
- `docs/GITHUB-PROVIDER-CONTRACT.md`、`docs/WATCH-EXECUTION-CONTRACT.md`、`docs/NOTIFICATION-CONTRACT.md`
- `docs/PHASE2-UI-ACCEPTANCE.md`（人工验收步骤 + 结果）

## 8. 未解决的 Reviewer Minor（非阻塞，已记录）

- `NotificationBellProps.sessionId` 声明但组件未解构（框架契约文档化声明，装饰性）。
- `tests/runtime-smoke.test.ts` bundle 冒烟的 `plugin` stub 为同步垫片（真实注入契约由
  `client-injection.test.ts` 用真实 Cordis 覆盖）。
- 嵌套 `dsh-stagewatch.ui` fiber 冗余声明 `slots`/`remote`（保持自包含，无害）。

---

**Phase 2 完成。** 进入 Phase 3 / Release Preparation 需项目主控另行授权。
