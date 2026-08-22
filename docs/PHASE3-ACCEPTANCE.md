# Phase 3 — Release Preparation and Public Repository Acceptance

**Date:** 2026-08-23

> 本文档是 Phase 3 的正式验收记录（候选 closeout 版本，待 P3.11 评审 / 独立确认后生效）。
> 本文档**明确区分**：`PUBLIC REPOSITORY AVAILABLE`（公开源码仓库可用）与
> `FORMAL RELEASE / PACKAGE PUBLICATION`（正式发布 / 包发布）。
> **公开 GitHub 仓库 ≠ GitHub Release，也不等于 npm 发布。**

---

## 1. Final decision

```text
PHASE 3 FINAL ACCEPT

StageWatch public repository preparation: COMPLETED

Public repository:  https://github.com/LH-kevin/dsh-stagewatch
Visibility:         public

Formal GitHub Release:  NOT CREATED
npm publication:        NOT PERFORMED
Tag:                    NOT CREATED
```

## 2. Starting baseline

Phase 3 began from the frozen Phase 2 accepted baseline:

```text
feat/stagewatch-mvp @ 18681311aed15d64d5627dcd431a61da1551b69e
Phase 2 status: FINAL ACCEPT
```

## 3. Phase 3 gate summary

```text
P3.1  Release Readiness Audit            → ACCEPT
P3.2  Public Repository Preparation      → ACCEPT  (task commit bf19893f7af51fee08a7d09daf82d2522bd9c731)
P3.3  GitHub Identity & Metadata Freeze  → ACCEPT  (task commit cfb175308a5551632b7e436411bb8b18d6288fcf)
P3.4  Public repository creation         → ACCEPT
P3.5  origin configuration               → ACCEPT
P3.6  initial public push                → ACCEPT
P3.7  post-push verification             → ACCEPT  (TECHNICAL_VERIFICATION_PASS)
P3.8  future author identity             → ACCEPT
P3.9  local main alignment               → ACCEPT
P3.10 local branch cleanup               → ACCEPT
P3.11 Phase 3 closeout                   → candidate (under review)
```

## 4. Public repository identity

```text
Owner:          LH-kevin
Repository:     dsh-stagewatch
Visibility:     public
Canonical URL:  https://github.com/LH-kevin/dsh-stagewatch
Default branch: main
Accepted public SHA at Phase 3 closeout preparation:
                cfb175308a5551632b7e436411bb8b18d6288fcf
```

P3.11 本身位于新的本地文档分支 `docs/p3.11-phase3-closeout`，截至本候选记录创建时**尚未**集成 / 推送，不属于公开内容。

## 5. Release-readiness work completed

- 公开 README（中文为主 + 英文摘要；显式同意契约、只读保证、RC 依赖披露）
- MIT LICENSE（`Copyright (c) 2026 LH-kevin`）
- 公开文档清理（当前树机器路径脱敏；历史提交见第 9 节决策）
- package `prepack` 自构建契约（clean-room pack）
- package-lock 规范 registry（`registry.npmjs.org`）+ 零版本 / 零 integrity 漂移
- CONTRIBUTING.md
- 最小 CI（`.github/workflows/ci.yml`）
- package 元数据（keywords、repository/homepage/bugs）
- 公开 GitHub 身份冻结（LH-kevin/dsh-stagewatch）
- clean-room 包验证、secret/path 扫描、npm audit、公开 post-push 验证

## 6. Technical validation

```text
Full suite:       284 tests / 20 files PASS
npm run check:    PASS
npm audit:        0 vulnerabilities / 373 dependencies
npm pack --dry-run: 92 files
Packed size:      approx. 146 kB
                  (P3.2: 146.1 kB; P3.3 after README metadata change: 146.3 kB —
                   accepted range / last verified value)

Package includes: README.md, LICENSE, lib/client.js, cordis.patch.yml, package.json
Package excludes: tests/, docs/, scripts/, .acceptance/, .github/
```

## 7. Public CI

```text
Initial public GitHub Actions workflow:  CI
Trigger:          push
Head SHA:         cfb175308a5551632b7e436411bb8b18d6288fcf
Final conclusion: success
Workflow run ID:  32591414938 (recorded from P3.7 live API evidence)
```

## 8. Consent/security invariants retained

Phase 3 **没有**改变任何运行时 / src / test 行为。保留的不变量：

- suggestion ≠ monitoring；WatchTask 仅在用户显式操作后开始
- GitHub provider 只读；生产 provider 仅 GET
- 未新增 GitHub mutation API
- 凭证不进入 WatchTask / WatchSnapshot / WatchEvent / Notification
- Harness Core 改动 = 0；schemaVersion 保持 1；StageWatch remote surface 保持 10 个方法

## 9. Privacy findings and Master decisions

```text
历史提交作者/提交者 email:
  direct personal address exposed in existing 11 public commits
  决策: ACCEPT EXISTING PUBLIC HISTORY AS-IS
  （本文件不重现该地址；未做历史重写）

历史验收文档机器路径:
  present in old public commits 2260649 / 88d87bb / 1868131
  决策: ACCEPT EXISTING PUBLIC HISTORY AS-IS
  （本文件不重现具体路径）

当前 main 树:     sanitized
凭证/密钥:        none exposed
历史重写:         not authorized
强制推送:         not authorized

未来作者身份:
  Kevin <186923068+LH-kevin@users.noreply.github.com>
  配置范围: repository-local only
```

## 10. Final Git topology before P3.11 integration

```text
Local branch:    main
Local main:      cfb175308a5551632b7e436411bb8b18d6288fcf
Upstream:        origin/main
origin/main:     cfb175308a5551632b7e436411bb8b18d6288fcf
Ahead/behind:    0 / 0
Local Phase branches: cleaned up (P3.10)
Remote branches: main only
Tags:            none
Worktree before P3.11: clean
```

P3.11 使用新的本地文档分支 `docs/p3.11-phase3-closeout`，本候选记录创建时尚未集成到 main、尚未推送。

## 11. Explicitly NOT completed

```text
Git tag:           NOT CREATED / NOT AUTHORIZED
GitHub Release:    NOT CREATED / NOT AUTHORIZED
npm publication:   NOT PERFORMED / NOT AUTHORIZED
SECURITY.md / vulnerability channel: DEFERRED
```

Phase 3 不是包发布阶段。

## 12. Final boundary

**Phase 3 建立的是经过验证的公开源码仓库（public-source repository）。**

它**不授权**：打 tag、创建 GitHub Release、npm 发布。这些动作需要未来单独授权。
