# Contributing / 贡献指南

Thank you for contributing to DuoFlow! DuoFlow is an open-source Chrome Manifest V3 extension with an optional Node.js Server, Native Companion, and static Website.

感谢你愿意参与 DuoFlow。这是一个 Chrome Manifest V3 扩展，配套可选的 Node.js Server、Native Companion 与官网静态站。

## Development Environment / 开发环境

- **Node.js 22.18+**
- **pnpm 9.15.9** (pinned via `packageManager`; Corepack recommended)
- **Chrome 138+** (for loading the extension and running Playwright E2E)

```bash
pnpm install --frozen-lockfile
pnpm dev            # Run extension in WXT dev mode / 扩展开发模式
```

## Pre-PR Verification / 提交前自检

```bash
pnpm audit:repo     # Credential & repository hygiene audit / 仓库凭据与卫生审计
pnpm branding:check # Branding consistency check / 品牌一致性校验
pnpm check          # Biome lint & format gate / 代码与格式检查
pnpm typecheck      # Monorepo TypeScript check / 全仓类型检查
pnpm test           # Unit tests (including scripts) / 全仓单元测试（含脚本单测）
pnpm build          # Production build / 全应用生产构建
```

Playwright E2E tests require Chromium:

```bash
pnpm --filter @duoflow/extension exec playwright install chromium
pnpm test:e2e
```

## Conventions / 代码约定

- **UI & Styling**: Reuse existing `--wa-*` design tokens and `docs/design/README.md` patterns; verify Light/Dark themes and narrow side-panel widths.
- **Branding**: Derive user-facing product names from `@duoflow/brand` (`PRODUCT_NAME`), rather than hardcoding strings.
- **Commits**: Keep each commit focused on one logical change with a clear "what and why" message.
- **Tests**: Add a regression test whenever fixing a bug.

## Pull Requests

1. Branch from `main` and keep changes focused.
2. Describe user-visible changes, affected surfaces (Side Panel / Page Overlay / Settings / Server), and the verification commands you ran.
3. Explicitly call out changes to storage schemas, wire protocols, or permission boundaries, and update the corresponding docs.

## Security / 安全

Do **not** open a public GitHub Issue for security or privacy vulnerabilities. Report privately per [SECURITY.md](SECURITY.md).

## License / 许可证

By contributing, you agree that your contributions will be licensed under the repository's [MIT License](LICENSE).
