# DSH StageWatch — Release Preparation Checklist (P3.3)

> 本文件是**发布准备清单**，不是「已经发布」的证据。
> 任何未授权动作一律保持 `NOT AUTHORIZED / PENDING`，绝不标记为完成。

## 阶段状态

| 项 | 状态 |
|---|---|
| Phase 2 FINAL ACCEPT（基线 `1868131`） | DONE |
| P3.1 Release Readiness Audit | ACCEPT（P3.1 READY_FOR_RELEASE_PREP） |
| P3.2 Public Repository Preparation | ACCEPT（commit `bf19893`） |
| P3.3 GitHub Identity & Metadata Freeze | DONE（待 Reviewer / Verifier 独立确认） |

## 发布准备项

| 项 | 状态 | 备注 |
|---|---|---|
| README.md | DONE | 中文为主 + 英文摘要；显式同意契约、只读保证、RC 依赖披露齐全 |
| LICENSE | DONE | MIT，`Copyright (c) 2026 LH-kevin`（与 package.json `license: MIT` 一致） |
| 机器路径脱敏 | DONE | `docs/PHASE2-UI-ACCEPTANCE.md` 已替换为 `<DSH_HOME>` / `<repo>` / `<dsh-cli-path>`；tracked 扫描 0 命中 |
| prepack clean-room 契约 | DONE | `"prepack": "npm run build"`；已删除本地 `lib/` 验证 pack 自动重建 |
| package 元数据 | DONE | `keywords`（P3.2）；`repository` / `homepage` / `bugs`（P3.3）全部指向 `https://github.com/LH-kevin/dsh-stagewatch` |
| package-lock 规范 registry | DONE | `resolved` 全部重写为 `https://registry.npmjs.org`，零版本 / 零 integrity 漂移 |
| rc 依赖披露 | DONE | README 声明仅验证 `@deepseek-ai/dsh 0.1.1-rc.2`；peer 依赖保持 RC 版本不升级 |
| CI（.github/workflows/ci.yml） | DONE | npm ci + npm run check + npm pack --dry-run + npm audit（npmjs）；无发布 / 无 secrets |
| CONTRIBUTING.md | DONE | 最小化；显式同意 + 只读 provider 不变量 |
| secret 扫描 | DONE | tracked 文件 0 命中（token 模式 / 机器路径） |
| npm run check | DONE | typecheck + lint + build + test 全绿（284 tests / 20 files） |
| npm pack --dry-run | DONE | 92 files（90 + README/LICENSE 自动包含）；146.1 kB packed / 849.4 kB unpacked；prepack 从空 lib/ 自动重建，lib/client.js 在包内 |
| client bundle 审计 | DONE | lib/client.js 无 storage / credentials / GitHub provider / server 符号（0 命中，沿用 Phase 2 审计） |
| clean-checkout 验证 | DONE | 独立 Verifier（沙箱受限）+ 主控按委托以 danger-full-access 完成：clone → npm ci → npm run check（284/20 PASS）→ npm pack --dry-run（92 files）全部 PASS |
| `engines` 元数据 | DEFERRED | 未建立可辩护的 Node 下限（DSH 包未声明 engines；仅 Node v24 验证过）→ 记为 Minor，留待后续门 |
| `author` 元数据 | DEFERRED | 未单独授权，不从版权持有人推断 |
| SECURITY.md / 私有漏洞报告 | DEFERRED UNTIL GITHUB REPOSITORY IDENTITY AND SECURITY CHANNEL EXIST | 身份已 FROZEN，但安全报告渠道尚未建立；指向不存在的渠道比暂缺更糟 |
| GitHub repository identity | **FROZEN** | Owner: `LH-kevin`; Repository: `dsh-stagewatch`; Visibility: `public`; Canonical URL: `https://github.com/LH-kevin/dsh-stagewatch` —— **仓库创建本身 NOT AUTHORIZED / PENDING** |
| repository / homepage / bugs 元数据 | DONE（P3.3） | 与冻结身份一致 |
| remote 创建 | NOT AUTHORIZED / PENDING | |
| push | NOT AUTHORIZED / PENDING | |
| tag | NOT AUTHORIZED / PENDING | |
| GitHub Release | NOT AUTHORIZED / PENDING | |
| npm publish | NOT AUTHORIZED / PENDING | 未授权；OPTION B 需另行决策 |
