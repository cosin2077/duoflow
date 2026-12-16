# DuoFlow 官网

在当前 pnpm 工作区内独立维护的官网应用（`apps/website`）。采用零前端框架运行时、构建时全量静态 HTML 生成与 TypeScript 轻量交互，提供中英双语首页、常见使用场景（Use Cases）交互演示、安装与下载指南、隐私政策、服务条款及 404 页面。

官网不包含外部字体请求、广告、分析脚本或跟踪 Cookie；字体自托管并附 OFL 许可证。演示区的操作均为本地预设交互，不调用真实模型或修改真实网页。

## 本地运行与构建

要求 Node.js 22.18+、pnpm 9.15.9，在仓库根目录执行：

```bash
pnpm install --frozen-lockfile
pnpm website:dev
```

访问 `http://127.0.0.1:4321/`（如容器环境触发 `inotify` 上限，可使用 `CHOKIDAR_USEPOLLING=1 pnpm website:dev` 或先构建再运行 `pnpm --filter @duoflow/website start`）。

常用命令：

```bash
pnpm --filter @duoflow/website typecheck
pnpm --filter @duoflow/website test
pnpm website:build
pnpm website:preview
```

## 正式发布包与静态服务

正式发布时通过环境变量注入公网域名与联系邮箱，生成静态站与可独立运行的 `.tar.gz` 发布包（下载默认直链 GitHub Releases；如需在站点本地同时托管镜像 ZIP，先执行 `pnpm --filter @duoflow/website package:extension` 并设置 `WA_INCLUDE_LOCAL_DOWNLOAD=1`）：

```bash
WA_SITE_ORIGIN=https://duoflow.baserun.link \
WA_SITE_CONTACT=cosinco2077@gmail.com \
pnpm website:release
```

产物输出在 `apps/website/dist/` 与 `apps/website/release/duoflow-website-<version>.tar.gz`（附 `.sha256`）。

启动内置零依赖静态服务（支持 Brotli / Gzip、`Vary: Accept-Encoding`、CSP、ETag、308 重定向与 `/health`）并运行自动化验收：

```bash
pnpm --filter @duoflow/website start
# 另一终端
pnpm --filter @duoflow/website verify http://127.0.0.1:8790 --require-download
```

`scripts/verify-browser.mjs` 提供基于 Playwright 的双语多视口浏览器交互回归。

## 页面路径与源码结构

| 路径 | 内容 |
| --- | --- |
| `/`、`/en/` | 中文、英文首页（含常见使用场景交互演示） |
| `/install/`、`/en/install/` | 安装指南、SHA-256 核对与扩展 ZIP 下载 |
| `/privacy/`、`/en/privacy/` | 隐私与数据处理说明 |
| `/tos/` | 英文服务条款 |
| `/404/` | 自定义 404 页面 |

核心文件：`src/home.ts`（首页结构）、`src/product-demo.ts`（7 场景交互演示）、`src/html.ts`（导航/页脚/SEO）、`src/install.ts`（安装与下载）、`src/generate.ts`（静态页与 `robots.txt`/`sitemap.xml` 生成）、`src/client.ts`（前端交互）、`scripts/serve.mjs`（静态服务）。
