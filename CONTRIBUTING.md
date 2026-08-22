# Contributing to DSH StageWatch

DSH StageWatch 是一个小型、聚焦的 DeepSeek Harness 插件。贡献请保持同样的克制。

## 本地开发

```bash
npm ci
npm run build     # host（tsc）+ client（esbuild bundle）
npm test          # vitest run
npm run check     # typecheck + lint + build + test（提交前必须通过）
```

## 分支与变更纪律

- 在独立分支上工作（从 `feat/stagewatch-mvp` 或当前 release-prep 分支切出），
  一个逻辑变更一个分支 / PR，提交信息遵循仓库既有风格（`feat:` / `fix:` / `test:` / `docs:` / `chore:`）。
- 不做与当前变更无关的「顺手」修改；不趁机升级依赖。
- 合并前必须：`npm run check` 全绿 + `npm pack --dry-run` 内容符合预期。

## 测试要求

- 任何行为变更都必须附带测试（`tests/`，vitest）；
- 回归测试优先复用现有 fixture / 契约测试模式（`tests/github-fixtures.ts`、
  `tests/fixtures.ts`、`tests/helpers/storage.ts`）；
- 测试禁止依赖真实 GitHub 网络或真实 token（全部 mock fetch）。

## 不可回归的不变量（承重墙）

- **显式同意契约**：`stagewatch_suggest` 绝不创建 WatchTask、绝不启动后台任务
  （suggestion ≠ monitoring）。任何改动不得让「建议」自动升级为「监控」。
- **GitHub provider 只读**：生产 provider 只允许 GET 请求；除非作为独立设计另行评审，
  不得引入任何 GitHub 写入能力。
- **无 Harness Core 改动**：不修改 Harness Core、不改变 `schemaVersion`、
  不扩展 forwarded events 白名单。
- **无 secrets**：测试与文档中禁止出现真实 secret；示例 token 必须明显为假
  （如 `STAGEWATCH_TEST_SECRET_DO_NOT_LEAK_123` 模式）；不提交 `.env` / `.npmrc` 等本地配置。

## Issue / PR 范围

- 本仓库只维护 DSH StageWatch（MVP 及其后续阶段）本身；
- 与 DeepSeek Harness Core 相关的能力缺口请走 Harness 上游，不要在本仓库内绕过；
- 功能扩展先对齐冻结契约（`docs/` 下的 scope / contract 文档），超出 MVP 范围的内容
  需项目主控授权。

## 许可证

贡献即表示同意以 [MIT](LICENSE)（Copyright (c) 2026 LH-kevin）授权你的贡献。
