# Contributing

感谢你愿意参与 Web Assist。这是一个 Chrome Manifest V3 扩展，配套可选的 Node.js Server 与 Native Companion。

## 开发环境

- Node.js 22+（CI 使用 22，本地 24 亦可）
- pnpm 9.15.9（`packageManager` 已锁定，建议用 Corepack）
- Chrome 138+（加载扩展与运行 e2e）

```bash
pnpm install --frozen-lockfile
pnpm dev            # 扩展开发模式（WXT）
```

## 提交前自检

```bash
pnpm check          # Biome：lint + format 门禁
pnpm typecheck      # 全仓 TypeScript
pnpm test:scripts   # 仓库自带的门禁脚本单测
pnpm test           # 各包单测
pnpm build          # 生产构建
```

端到端测试需要完整 Chromium：

```bash
pnpm --filter @web-assist/extension exec playwright install chromium
pnpm test:e2e
```

CI 会对上述检查（除 e2e）逐项运行，提交 PR 前请先本地跑通。

## 代码约定

- **样式**：先复用 `docs/design/README.md` 与既有 `--wa-*` 设计 token，不要另造数值；新增 UI 需覆盖明暗两种主题与实际入口。
- **UI 文案**：用户可见的产品名统一从 `packages/brand` 的 `PRODUCT_NAME` 派生，不要在组件里手写品牌名。
- **提交**：一个逻辑改动一个提交，提交信息说明「改了什么、为什么」。不要把一个功能拆成无意义的碎片，也不要把无关的重构混进同一个提交。
- **测试**：修复 bug 请尽量补一条能复现该 bug 的回归测试。

## Pull Request

1. 从 `main` 拉分支，提交时保持范围聚焦。
2. 描述里写清：用户可见的变化、影响的入口（Side Panel / 页内浮层 / 设置 / Server）、以及你实际跑过哪些检查。
3. 如果改动了持久化格式、消息协议或权限边界，请在描述里显式说明，并更新对应文档。

## 安全

发现安全或隐私问题请**不要**开公开 issue，按 [SECURITY.md](SECURITY.md) 的渠道私下报告。

## 许可证

提交代码即表示你同意以本仓库的 [MIT License](LICENSE) 授权你的贡献。
