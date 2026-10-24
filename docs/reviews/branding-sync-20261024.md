# 全部品牌同步与交叉评审

> 2026-10-24 更正：本轮误选旧机器人为品牌源，下面的“通过”仅能证明资源副本一致，不能证明 Logo 符合用户要求。正确品牌是 FAB 已实现的蓝底、白色取景角、中央黄点；新修复与独立复核见 [纠错记录](viewfinder-logo-20261024.md)。

需求与范围见 [spec](branding-sync-spec.md)。固定评审起点是 `e8f2e73acf4cc3f68bcd187f0d797cf1c3b18624`，以三点 diff 检查本轮官网、扩展/服务资源、宣传片及生成链的变更。

采用三人分工：媒体 Agent 在独立 worktree 修改并重新渲染；主 Agent 统一官网、构建、发布及交付；另两位独立审查员分别执行 Standards 与 Spec，未相互合并判断。

## Standards

最终代码规范剩余问题 **0 项**。发现并修复了渲染协调中的目标生命周期风险：不能依赖 Remotion 4.0.538 会关闭的初始化页面；`d9fa2c1` 改为显式创建独立控制目标，等待并绑定实际 targetId，保留至 `finally` 关闭本次浏览器。此前等待本已在 `try/finally` 内，不把误判的“try 外泄漏”计为发现。

修复后开启 guard 实际渲染第 1490 帧，通过后核对没有本次 Chromium 残留，重新打包可编辑工程。审查员只读确认了代码、固定库行为与现有运行记录，没有把静态审查说成自己重跑的测试。

PNG 副本字节、冻结 CSS 的完整展开、发布检查、favicon 兼容重定向、API 文档 PNG 解码断言和锚点可见等待均无剩余规范阻塞；Fowler heuristic 未发现值得单列的剩余 smell。

## Spec

最终 **0 个阻塞发现**，未发现需求遗漏、范围扩张或实现错误。

- canonical 蓝色机器人、官网、扩展、两个 Server 源图、油猴内嵌图和宣传片一致。旧 favicon、分享图版本、下载 ZIP 与当前网页旁对话 demo 的链路完整。
- 宣传片的当前 demo、CSS、三张纹理及各镜头同步；没有把资料库、富文本编辑器或 Kanban 当作真实产品导航。画面持续标明预设示意，50 秒时序和音轨未变。
- [部署证据](../deployments/website-20261024.md)覆盖候选/正式检查、公网正文与图片字节、浏览器交互、下载和回滚点。独立 API 的运行路径、品牌文件和进程边界也有单独记录。
- 三份 MP4 实际大小及 SHA 与[最终记录](branding-sync-20261024/media-brand-validation.json)一致；两版 50 秒成片均 1500 帧，视频流相同，无检出的黑帧段；[流检查](branding-sync-20261024/media-verification.json)包含时长、编码、峰值。
- 主目录可编辑 ZIP 的 **59 个文件**与最终媒体源码逐文件同字节，没有缺失或多余文件。原成片已保留在 `media/promo-video/out/previous-20261024-brand-sync/`。

## 实现与交付

`pnpm branding:sync` / `branding:check` 统一检查 PNG 与 SVG 静态源资产；网站打包校验扩展与官网的图标字节；分享图地址按内容版本生成。宣传片的 `prepare`、`snapshot`、`capture` 入口都同步处理 canonical 图和新 demo，修正样式导入及路径；派生纹理、影片和工程包分别重建与验收。

官网 **1.3.0** 已发布到 <https://wa.example.test/>，下载扩展 **0.81.0**。本地/候选/正式服务均通过 702 项严格检查，本地 Chrome 254 项回归、公网 Chrome 14 项交互通过，16 个公网资源与构建正文逐字节一致。官网控制台 0 error / 0 warning。API OpenAPI 针对测试 2 项通过。主分支合并后的品牌检查、网站 build/typecheck、媒体 lint 再次通过。

媒体成品位于主目录 `media/promo-video/out/`：

- `web-assist-promo.mp4`：配乐版，50.005 秒。
- `web-assist-promo-no-music.mp4`：无配乐版，50.000 秒，复用同一视频流。
- `web-assist-style-12s.mp4`：12 秒小样。
- `web-assist-editable-project.zip`：最终可编辑工程，9,355,765 字节。
- `watch.html`、`poster.png`、`storyboard.jpg` 与 `qa/`：预览及检查记录。

[分镜图](branding-sync-20261024/storyboard.jpg) · [线上桌面](../deployments/website-20261024/desktop.png) · [线上 demo](../deployments/website-20261024/demo.png) · [线上手机](../deployments/website-20261024/mobile.png)

代码已合回本地 main，用户既有 `AGENTS.md` 修改保留；未 push，未发送外部消息。线上旧发布和旧视频都保留回滚/查阅副本。

Standards：1 项有效发现已修复，剩余 0，当前最严重问题无；Spec：0 项发现，剩余 0，当前最严重问题无。
