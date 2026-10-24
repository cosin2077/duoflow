# Web Assist 官网

在当前 pnpm 工作区内独立维护的官网应用。以中性色和细边框呈现真实的“网页旁对话”结构，提供中文与英文首页、三场景交互演示、安装与下载、隐私政策、服务条款及 404 页面。

页面在构建时生成完整 HTML，交互使用 TypeScript，Vite 打包；没有 React 运行时、外部字体请求、广告、分析脚本或跟踪 Cookie。字体自托管并附 OFL 许可证。演示是示意界面，不调用模型或执行真实任务。服务条款沿用旧官网正文；隐私政策根据当前 Chrome 扩展权限与数据流重新整理，部署前应审阅。

1.2.0经过gpt-6-astra审美审核与截图复审，核心回答字号/对比度、手机首屏、默认阅读场景和示例操作已优化，见[审核与验证](../../docs/research/website-astra-polish.md)。

早期设计参考见 [Attio 风格调研](../../docs/research/website-attio.md)。2026-10-24 完成[三轮多 Agent 交叉评审](../../docs/reviews/website-demo-3rounds.md)：移除与真实扩展不符的工作台、富文本编辑器、资料数据库和看板。当前示例支持发送/重播预设指令、复制草稿、下载示例清单、具体提交的批准/拒绝，以及关闭/重新打开对话。权限名称与当前扩展一致；示例不调用模型或操作真实网页。图标和分享图同步当前品牌。

## 本地运行

要求 Node.js 22.18+、pnpm 9.15.9。以下命令在仓库根目录执行。

```bash
pnpm install --frozen-lockfile
pnpm website:dev
```

访问 `http://127.0.0.1:4321/`。生成器在启动时运行，开发服务监听 `src/` 的修改，自动重新生成并刷新页面。`.pages` 是临时生成目录，不直接编辑。

```bash
pnpm website:build
pnpm website:preview
pnpm --filter @web-assist/website typecheck
```

品牌源是 `apps/extension/src/features/notifications/PageAgentFab.tsx` 的 idle SVG：蓝色渐变圆角底、四个白色取景角和中央黄点。根目录执行 `pnpm branding:sync`，用固定 Resvg 2.6.2 导出 `assets/branding/web-assist-logo.svg`、各尺寸 PNG、官网 favicon/分享图、服务端及宣传片静态图。`pnpm branding:check` 从组件重新渲染并比较实际资源，同时检查黄心、白角、蓝底和透明外角。根命令 `website:release` 会先执行检查。页面使用新 SVG URL，旧 `/favicon.svg` 重定向到它；兼容 PNG 也更新为取景框。生成分享图需系统可用 DejaVu Sans 字体。

普通构建不依赖扩展构建：没有下载元数据时，安装页展示源码构建和联系入口。正式交付使用以下命令，先构建扩展、打包 ZIP、计算校验信息，再生成官网和发布包：

```bash
pnpm website:release
```

产物：

- `dist/`：可直接托管的静态站点，含扩展 ZIP。
- `release/web-assist-website-1.3.1.tar.gz`：静态文件、零依赖 Node 静态服务器及版本信息。
- 同名 `.sha256`：发布包校验文件。

打包依赖本机 `zip` 与 `tar`。扩展 ZIP、发布包与 `.pages` 均不纳入 Git。每次发布重新构建；扩展压缩包根目录直接包含 `manifest.json`，解压后可在 Chrome 加载。

## 正式服务与验证

```bash
pnpm --filter @web-assist/website start
# 另一个终端
pnpm --filter @web-assist/website verify
```

正式服务默认绑定 `127.0.0.1:8790`，使用 `dist/`，不需要安装生产依赖。可传 `--port` 或设置 `WA_SITE_PORT`；`WA_SITE_ROOT` 可指定静态目录。仅允许绑定回环地址，由现有代理负责公网入口。它提供 CSP、ETag、内容类型、下载附件头、404、405、HEAD，以及 `/health` 和 `/healthz`。

验证脚本检查被测本地服务的页面、内部锚点与资源、缓存、安全头、旧法律 URL 重定向和错误路径。存在下载元数据时，校验安装链接、实际下载字节和 hash；无包构建必须展示源码与联系入口。正式发布使用 `--require-download` 强制检查下载包。可传入本地服务地址：

```bash
pnpm --filter @web-assist/website verify http://127.0.0.1:4322
pnpm --filter @web-assist/website verify http://127.0.0.1:4322 --require-download
pnpm --filter @web-assist/website verify http://127.0.0.1:4322 --require-download --logo-sha256=e27db103b7a4119205c2d40e685b5b7d84538eeaa391a2f0b339939e6b186860
```

`--logo-sha256` 可由待发布的 canonical PNG 计算，验收时核对实际响应字节；分享图 URL 按文件内容附加版本，正文与图片更新可使用新的缓存键。扩展打包还会核对包中图标与官网是否一致，并清除旧版下载 ZIP。`branding:check` 包含需要 Python 3 的退休素材指纹审计，检查内嵌图和归档成员，拒绝旧品牌回流。

`scripts/verify-browser.mjs` 导出 `verifyBrowser(page, baseURL)`，接收调用方已取得控制权的 Playwright Page，不创建浏览器。覆盖双语、6 种宽度、三场景、批准/拒绝/重播、关闭/重开、键盘、深链接和平板导航。文件下载内容、剪贴板、控制台、对比度和截图须另外核验，不能由该脚本的状态断言代替。

## 路径与内容维护

| 路径 | 内容 |
| --- | --- |
| `/`、`/en/` | 中文、英文首页 |
| `/install/`、`/en/install/` | 安装指南与扩展下载 |
| `/privacy/`、`/en/privacy/` | 隐私与数据处理 |
| `/tos/` | 原有英文服务条款 |
| `/privacy`、`/tos`、旧 `.html` 路径 | 重定向到对应页面 |

`src/home.ts` 维护首页，`src/product-demo.ts` 维护工作台与产品展示；`src/html.ts` 维护公共导航、页脚和 SEO；`src/legal/terms.html` 保留旧官网服务条款；`src/generate.ts` 校验下载元数据并生成页面；`src/client.ts` 管理菜单、键盘标签切换、演示回执和复制反馈。

新增页面时同步更新 Vite 构建入口、静态服务器路由、sitemap 和验证脚本。构建时校验 ZIP 的存在、字节数与 SHA-256，不会让已存在但损坏的下载元数据退化为正常页面。

## germany 部署

2026-10-24 的 **1.3.0** 发布误把旧机器人当作品牌源；其“字节一致”检查不能证明 Logo 正确。[历史记录](../../docs/deployments/website-20261024.md)保留并已标记更正。**1.3.1** / 扩展 **0.81.1** 已上线真正取景框，见[发布与回滚记录](../../docs/deployments/viewfinder-20261024.md)及[三轮纠错复核](../../docs/reviews/viewfinder-logo-20261024.md)。

此前只读核对的旧站基线：

- 单元：`web-assist-site.service`；用户：`web-assist`。
- 工作目录：`/opt/web-assist-site`；旧文件：`public/` 与 `server.js`。
- 启动命令：`/usr/bin/node /opt/web-assist-site/server.js --host 127.0.0.1 --port 8790`。
- Node：22.23.2，满足官网运行要求。
- 扩展 API 的 `/web-assist/*` 由现有 ingress 转到独立服务的 8787 端口。

新服务器支持现有 8790 入口，并增加新页面、Vite 哈希资源和 ZIP 下载路由。旧服务器的明确路由表无法直接提供这些新路径，因此替换时需要同时切换官网服务入口。部署配置模板位于 [web-assist-site.override.conf](deploy/web-assist-site.override.conf)。已通过该 drop-in 将官网切换到独立 release 目录，保留旧站和原单元；tunnel 沿用。响应增加 `no-transform`，防止 Cloudflare 自动插入统计脚本，CSP 不变。

实际替换按以下顺序执行：

1. 本地运行 `website:release`，类型检查、正式服务验证和浏览器检查通过。
2. 保存当前单元及现有 drop-in 配置的副本，记录原启动命令和主页/API 健康状态；保留 `/opt/web-assist-site`。
3. 上传发布包和校验文件，在 germany 核验 SHA-256，解压到新的 `/opt/web-assist-website/releases/<release-id>/`，设置为 `web-assist` 可读。
4. 用一个临时文件名创建 `current` 符号链接，再原子替换到该 release。将模板安装到 `/etc/systemd/system/web-assist-site.service.d/website.conf`。若存在同名文件，先备份并确认覆盖范围。
5. `systemctl daemon-reload` 后只重启 `web-assist-site.service`。确认本机 `http://127.0.0.1:8790/health` 和公网主页、英文、安装、法律页、字体、分享图、ZIP 下载正常，并复核 `/web-assist/api/health`。
6. 如果验收失败：首次迁移移除本次新增的 drop-in 或恢复同名旧文件，恢复原单元配置后 reload/restart；后续发布则将 `current` 原子切回上一 release 并重启官网服务。核验旧官网及 API 恢复。

发布包不含 `.env`、凭据、模型设置、用户数据或生产 API 配置。现有独立 API 服务与 tunnel 路由沿用。普通静态托管也可使用 `dist/`；需自行配置这里列出的页面重定向、缓存和真正的 404 响应。
