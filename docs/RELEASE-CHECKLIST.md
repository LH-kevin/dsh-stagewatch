# DSH StageWatch — Release Preparation Checklist (P3.11)

> 本文件是发布准备清单与 Phase 3 完成记录，**不是**「已发布 / 已上架」的证据。
> 任何未授权动作一律保持 `NOT AUTHORIZED / PENDING`，绝不标记为完成。

## 阶段状态

| 项 | 状态 |
|---|---|
| Phase 2 FINAL ACCEPT（基线 `1868131`） | DONE |
| P3.1 Release Readiness Audit | ACCEPT（P3.1 READY_FOR_RELEASE_PREP） |
| P3.2 Public Repository Preparation | ACCEPT（task commit `bf19893`） |
| P3.3 GitHub Identity & Metadata Freeze | ACCEPT（task commit `cfb1753`） |
| P3.4 GitHub Repository Creation | ACCEPT |
| P3.5 Remote Configuration | ACCEPT |
| P3.6 Initial Public Push | ACCEPT |
| P3.7 Post-Push Verification | ACCEPT（TECHNICAL_VERIFICATION_PASS） |
| P3.8 Future Author Identity | ACCEPT |
| P3.9 Local Main Alignment | ACCEPT |
| P3.10 Local Branch Cleanup | ACCEPT |
| P3.11 Phase 3 Closeout | 候选完成（待 Reviewer / Verifier 独立确认） |

## 发布准备项（P3.2 / P3.3 记录，保持有效）

| 项 | 状态 | 备注 |
|---|---|---|
| README.md | DONE | 中文为主 + 英文摘要；显式同意契约、只读保证、RC 依赖披露齐全 |
| LICENSE | DONE | MIT，`Copyright (c) 2026 LH-kevin`（与 package.json `license: MIT` 一致） |
| 机器路径脱敏（当前树） | DONE | tracked 扫描 0 命中（历史提交见下方「隐私决策」） |
| prepack clean-room 契约 | DONE | `"prepack": "npm run build"`；空 lib/ 下 pack 自动重建 |
| package 元数据 | DONE | `keywords` + `repository` / `homepage` / `bugs` 指向 `https://github.com/LH-kevin/dsh-stagewatch` |
| package-lock 规范 registry | DONE | `resolved` 全部为 `https://registry.npmjs.org`，零版本 / 零 integrity 漂移 |
| rc 依赖披露 | DONE | 仅声明验证 `@deepseek-ai/dsh 0.1.1-rc.2`；peer 依赖保持 RC 版本 |
| CI（.github/workflows/ci.yml） | DONE | npm ci + npm run check + npm pack --dry-run + npm audit（npmjs）；无发布 / 无 secrets |
| CONTRIBUTING.md | DONE | 最小化；显式同意 + 只读 provider 不变量 |
| secret 扫描 | DONE | tracked 文件 0 命中（token 模式 / 机器路径） |
| npm run check | DONE | typecheck + lint + build + test 全绿（284 tests / 20 files） |
| npm pack --dry-run | DONE | 92 files（含 README/LICENSE）；约 146 kB packed（P3.2: 146.1 kB / P3.3: 146.3 kB，README 元数据变更导致的微小差异） |
| client bundle 审计 | DONE | lib/client.js 无 storage / credentials / GitHub provider / server 符号（0 命中） |
| clean-checkout 验证 | DONE | 独立 Verifier + 主控按委托执行：clone → npm ci → npm run check（284/20 PASS）→ npm pack --dry-run（92 files）全部 PASS |
| `engines` 元数据 | DEFERRED | 未建立可辩护的 Node 下限 → Minor，留待后续门 |
| `author` 元数据 | DEFERRED | 未单独授权 |
| SECURITY.md / 私有漏洞报告 | DEFERRED | 安全报告渠道尚未建立；指向不存在的渠道比暂缺更糟 |

## 执行状态（Phase 3 实际完成项）

| 项 | 状态 | 备注 |
|---|---|---|
| GitHub repository identity | **FROZEN** | Owner `LH-kevin` / Repository `dsh-stagewatch` / Visibility `public` / URL `https://github.com/LH-kevin/dsh-stagewatch` |
| repository / homepage / bugs 元数据 | DONE（P3.3） | 与冻结身份一致 |
| GitHub public repository creation | DONE（P3.4，2026-08-22） | `auto_init=false` 空仓库创建，无 GitHub 生成内容 |
| origin remote configuration | DONE（P3.5） | `origin` = `https://github.com/LH-kevin/dsh-stagewatch.git` |
| initial public push | DONE（P3.6） | `cfb1753 → refs/heads/main`，origin/main 建立 |
| first GitHub Actions CI | DONE（P3.7） | PASS（run `32591414938`，head `cfb1753`） |
| post-push public verification | DONE（P3.7） | TECHNICAL_VERIFICATION_PASS |
| public README / LICENSE / package 验证 | DONE（P3.7） | 公开树与元数据逐项核对通过 |
| future Git author noreply | DONE（P3.8） | repository-local 仅；见「隐私决策」 |
| local main alignment | DONE（P3.9） | `main` 跟踪 `origin/main`，0/0 无分歧 |
| completed Phase branch cleanup | DONE（P3.10） | 3 个 Phase 分支安全删除，仅剩 `main` |

## 隐私决策（P3.7 Master resolution）

| 项 | 状态 |
|---|---|
| 历史提交作者/提交者 email（11 个公开提交） | **ACCEPT EXISTING PUBLIC HISTORY AS-IS**（不做重写；本文件不重现该地址） |
| 历史提交中的机器路径（`2260649` / `88d87bb` / `1868131`） | **ACCEPT EXISTING PUBLIC HISTORY AS-IS**（本文件不重现具体路径） |
| 当前公开 main 树 | SANITIZED / CLEAN |
| 暴露的凭证 | NONE FOUND |
| 历史重写 | NOT AUTHORIZED |
| 强制推送 | NOT AUTHORIZED |
| 未来提交 email | `186923068+LH-kevin@users.noreply.github.com`（repository-local 配置完成） |

## 仍待授权 / 未完成

| 项 | 状态 |
|---|---|
| Git tag | NOT AUTHORIZED / PENDING |
| GitHub Release | NOT AUTHORIZED / PENDING |
| npm publish | NOT AUTHORIZED / PENDING |
| SECURITY.md / 漏洞报告渠道 | DEFERRED |

未将 StageWatch 标记为已发布；未声称存在 GitHub Release；未发明版本 tag。

## GitHub Actions（首次公开推送 CI）

- Workflow：`CI`；触发：`push`；head SHA：`cfb175308a5551632b7e436411bb8b18d6288fcf`；结论：**PASS / success**
- 已验证阶段：`npm ci` · `npm run check`（284 tests / 20 files）· `npm pack --dry-run`（92 files）· `npm audit --registry=https://registry.npmjs.org`（0 vulnerabilities）

## 最终规范身份（Phase 3 完成时）

- Owner：`LH-kevin`
- Repository：`dsh-stagewatch`
- Visibility：`public`
- Canonical URL：`https://github.com/LH-kevin/dsh-stagewatch`
- 已验收的公开 main：`cfb175308a5551632b7e436411bb8b18d6288fcf`
