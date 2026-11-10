# T98-B：Composer 菜单、附件与 Mini HUD

范围：`fix/t98-composer-hud`，基于 `e9b54d7`（0.85.0）。仅在 `/root/worktrees/fix-t98-b` 实现；不推送、不合并、不改版本，不读取真实 LLM 配置或凭据。

## 改动

- **B**：`ActionMenu.tsx` 增加 `align="start" | "end"`（默认 end），限位于视口，并按上/下翻转设置 transform-origin；`ConversationPermission.tsx` 使用 start。`tokens.css` 改为约 13rem、34px 单行选项，16px 图标、标签、选中勾；完整后果说明保留于 `aria-description`。
- **C**：`AttachmentTray.tsx` 中缩略图和文件名成为独立预览按钮，移除按钮在 48px 芯片中垂直居中。`Composer.tsx` 将 `onPreviewAttachment` 接入 `ChatShell.tsx` 已有的附件预览回调，复用 `PageAgentApp.tsx` 与 `SidePanelChat.tsx` 的产物预览。`artifacts/preview.tsx` 复用 managed dialog 和 UI overlay，最高 z-index、Esc、焦点返回；支持图片、文本/Markdown/CSV/JSON/常见代码扩展名，其他类型显示 MIME、大小和下载。
- **PDF**：新增 `entrypoints/attachment-preview/{index.html,main.tsx}`。内容脚本弹窗通过后台既有的打开 URL RPC 创建扩展来源页，由该页读取附件并创建扩展来源 Blob URL，交给 Chrome 原生 PDF 查看器。没有增加 web-accessible resources 或放宽 CSP。
- **G**：`mini-hud.css` 移除 `.mini-answer` 背景/边框/阴影/模糊，内部为 8px 间距的纵向列表；沿用 `MiniHud.tsx` 已有角色属性，用户右对齐、右下尾角，Agent 左对齐、左下尾角并带边框。气泡填充和阴影保持不透明，通知、打字指示和审批靠左。全部复用现有主题 token，输入条未改。

## 相邻问题

- 合并附件托盘三处冲突样式；多附件仅在横向条内滚动，长文件名省略、完整名称仍可访问。
- 通用 `.wa-message-artifacts button` 曾把非图片附件预览压成 1.75rem；限制该规则后，已发送附件的图标、名字和预览提示可正常排布。
- 下载 Blob URL 延迟释放，给浏览器消费下载地址的时间；侧栏补齐已发送附件的预览和下载回调。
- 核对浅/深色以及侧栏 320/360/400、页内 400/1280；增加工具栏中心线与视口边界断言，未发现需要额外改写工具栏布局的问题。

## 测试与断言

- 新增 `e2e/t98-composer-hud.spec.ts` 四个真实 MV3 扩展用例：两种 surface 的菜单/芯片/预览；严格宿主 CSP 的 PDF；Mini HUD 气泡几何。包含 bounding box、computed style、shadow-root elementFromPoint、实际图片尺寸、下载事件、Esc/焦点返回、文本内容以及 Chrome 原生查看器解析页数断言。
- `ActionMenu.test.tsx` 新增三种起始/结束对齐、限位及翻转原点场景；`artifacts.test.tsx` 新增十种文本/非文本识别场景；`AttachmentTray.test.tsx` 验证预览与移除各自回调。
- 原权限测试要求每项显示长说明，现改为精确检查 `aria-description`、单行标签和选中勾；没有移除后果说明的检查。
- `sidepanel-layout.test.ts` 的夹具更新为实际的双按钮芯片结构，保持原有边界、缩略图、尺寸与溢出断言。
- 按钮审计数量 **365 → 367**，仅增加芯片预览与打开 PDF 两个有名称按钮；缺失名称数量仍必须为零。

## 验证结果

| 检查 | 退出码 | 结果 |
| --- | --- | --- |
| `pnpm install --frozen-lockfile` | 0 | 锁文件未改 |
| `pnpm typecheck` | 0 | 全工作区通过 |
| `pnpm test:scripts` | 0 | 68/68 |
| `node scripts/check-style-tokens.mjs` | 0 | 全部阈值通过 |
| `node scripts/check-button-accessible-names.mjs` | 0 | 367 按钮，0 缺失名称 |
| `pnpm --filter @web-assist/extension test` | 0 | 两次全量均为 334 文件、3878 测试通过 |
| `cd apps/extension && pnpm build` | 0 | 生产 MV3 构建，版本仍为 0.85.0 |
| `pnpm exec wxt build --mode development` | 0 | 最终开发 MV3 构建 |
| `playwright test e2e/t98-composer-hud.spec.ts`（见下方环境） | 0 | 4/4，通过；37 张截图 |

E2E 均通过 `WEB_ASSIST_E2E_EXTENSION_PATH=.output/chrome-mv3-dev xvfb-run -a pnpm exec playwright test ...` 执行。扩大回归运行 `inpage-panel-style`、`r10-mini-multiline`、`r8-mini-hud`、`t98-composer-hud` 共 33 项，首次 32 通过、1 个原有长回复测试触及 45 秒总超时（命令退出码 1，无滚动断言失败）；在不改代码、断言或 45 秒阈值的情况下原样重跑，该项 42.7 秒通过。最终四项新增回归独立运行 **4/4 通过、退出码 0**，包含补充的工具栏中心线、长文件名键盘访问和移除不误开预览检查。

初次 PDF 断言误查 blob embedder 内的 embed 节点，现跟随 Chromium 原生 PDF OOPIF，精确检查查看器实际解析的 `docLength === 1`。新增“移除不打开预览”断言限定为名称以“预览 ”开头的 dialog，避免把始终存在的页内主面板 dialog 也计入。没有放宽业务断言、快照或阈值。

## 证据与边界

截图目录：`/root/worktrees/t98-shots/fix-t98-composer-hud/`。`page-*` 覆盖页内 400/1280，`sidepanel-*` 覆盖 320/360/400，均含 light/dark、菜单、附件和图片预览；`mini-*` 覆盖 400/1280 的 light/dark；`pdf-extension-viewer.png` 展示已渲染的单页 PDF。

使用仓库隔离 Chromium profile、当前开发构建及本地 provider fixture；验证真实扩展和浏览器行为，未使用生产 LLM 或真实账号。Markdown 采用安全文本视图，没有增加富文本渲染；其余未知格式以文件信息及下载兜底。
