# T98-B：Composer 菜单、附件与 Mini HUD

范围：`fix/t98-composer-hud`，基于 `e9b54d7`（0.85.0）。仅在 `/root/worktrees/fix-t98-b` 实现；不推送、不合并、不改版本，不读取真实 LLM 配置或凭据。

## Coordinator 复审修正（基于 06eeede）

1. `.mini-answer` 和内部列表保持透明；气泡改用紧凑 `--wa-shadow-sm`，避免大范围 popover 阴影被滚动容器裁成矩形边。新增显示/隐藏 HUD 的 PNG 像素对照，气泡外 8px、输入条阴影外 48px 的列表区域采样，要求 RGB 差精确为 0；使用旧阴影作为负对照，确保检查能检出原问题。宿主页 fixture 同时采用真实浅/深色背景。
2. 附件芯片改为按内容宽度、最大 180px；整张换行，最多三行后纵向滚动。检查每张芯片及 × 的四边都在托盘内，滚动到任意行后 × 可命中，禁止横向溢出。
3. 侧栏工具组内保留 4px、组间 8px；验证 320/360/400 的中心线、各按钮间距和权限焦点环不会进入深度调研按钮。
4. 两端统一显示“跟随全局”及设置图标，菜单仍选中“跟随全局设置”；当前生效模式放在自定义 tooltip 和 aria-description。页内面板也从 readiness / run 补齐生效模式信息。
5. 权限菜单移除 13rem 最小宽度；以最长文本 + 图标、勾选位、内边距计算准确内在宽度。只在实际放不下时限位；320px 可放下时精确验证 trigger/menu 左边一致。

回归断言同步修正：旧“单行 + 横向滚动 / 65px 高度”断言改为换行、三行 173px 上限、每个删除按钮可见；旧 192px 最小菜单宽度断言改为内在宽度精确公式。没有放宽功能断言或超时阈值。

## 改动

- **B**：`ActionMenu.tsx` 增加 `align="start" | "end"`（默认 end），限位于视口，并按上/下翻转设置 transform-origin；`ConversationPermission.tsx` 使用 start。`tokens.css` 改为按最长标签 max-content 定宽、34px 单行选项，16px 图标、标签、选中勾；完整后果说明保留于 `aria-description`。
- **C**：`AttachmentTray.tsx` 中缩略图和文件名成为独立预览按钮，移除按钮在 48px 芯片中垂直居中。`Composer.tsx` 将 `onPreviewAttachment` 接入 `ChatShell.tsx` 已有的附件预览回调，复用 `PageAgentApp.tsx` 与 `SidePanelChat.tsx` 的产物预览。`artifacts/preview.tsx` 复用 managed dialog 和 UI overlay，最高 z-index、Esc、焦点返回；支持图片、文本/Markdown/CSV/JSON/常见代码扩展名，其他类型显示 MIME、大小和下载。
- **PDF**：新增 `entrypoints/attachment-preview/{index.html,main.tsx}`。内容脚本弹窗通过后台既有的打开 URL RPC 创建扩展来源页，由该页读取附件并创建扩展来源 Blob URL，交给 Chrome 原生 PDF 查看器。没有增加 web-accessible resources 或放宽 CSP。
- **G**：`mini-hud.css` 移除 `.mini-answer` 背景/边框/阴影/模糊，内部为 8px 间距的纵向列表；沿用 `MiniHud.tsx` 已有角色属性，用户右对齐、右下尾角，Agent 左对齐、左下尾角并带边框。气泡填充和阴影保持不透明，通知、打字指示和审批靠左。全部复用现有主题 token，输入条未改。

## 相邻问题

- 合并附件托盘三处冲突样式；多附件换行，最多三行后纵向滚动，长文件名省略、完整名称仍可访问。
- 通用 `.wa-message-artifacts button` 曾把非图片附件预览压成 1.75rem；限制该规则后，已发送附件的图标、名字和预览提示可正常排布。
- 下载 Blob URL 延迟释放，给浏览器消费下载地址的时间；侧栏补齐已发送附件的预览和下载回调。
- 核对浅/深色以及侧栏 320/360/400、页内 400/1280；增加工具栏中心线与视口边界断言，未发现需要额外改写工具栏布局的问题。

## 测试与断言

- 新增 `e2e/t98-composer-hud.spec.ts` 四个真实 MV3 扩展用例：两种 surface 的菜单/芯片/预览；严格宿主 CSP 的 PDF；Mini HUD 气泡几何。包含 bounding box、computed style、shadow-root elementFromPoint、实际图片尺寸、下载事件、Esc/焦点返回、文本内容以及 Chrome 原生查看器解析页数断言。
- `ActionMenu.test.tsx` 新增三种起始/结束对齐、限位及翻转原点场景；`artifacts.test.tsx` 新增十种文本/非文本识别场景；`AttachmentTray.test.tsx` 验证预览与移除各自回调。
- 原权限测试要求每项显示长说明，现改为精确检查 `aria-description`、单行标签和选中勾；没有移除后果说明的检查。
- `sidepanel-layout.test.ts` 的夹具更新为实际的双按钮芯片结构，保持原有边界、缩略图、尺寸与溢出断言。
- 按钮审计数量 **365 → 367**，仅增加芯片预览与打开 PDF 两个有名称按钮；缺失名称数量仍必须为零。

## 初版验证结果（06eeede）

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

E2E 均通过 `WEB_ASSIST_E2E_EXTENSION_PATH=.output/chrome-mv3-dev xvfb-run -a pnpm exec playwright test ...` 执行。扩大回归运行 `inpage-panel-style`、`r10-mini-multiline`、`r8-mini-hud`、`t98-composer-hud` 共 33 项，首次 32 通过、1 个原有长回复测试触及 45 秒总超时（命令退出码 1，无滚动断言失败）；在不改代码、断言或 45 秒阈值的情况下原样重跑，该项 42.7 秒通过。初版四项回归独立运行 **4/4 通过、退出码 0**。复审后新增像素负对照、换行、全部删除按钮边界、focus ring 和 max-content 断言，最终结果见下方复审门禁。

初版 PDF 断言误查 blob embedder 内的 embed 节点，现跟随 Chromium 原生 PDF OOPIF，精确检查查看器实际解析的 `docLength === 1`。新增“移除不打开预览”断言限定为名称以“预览 ”开头的 dialog，避免把始终存在的页内主面板 dialog 也计入。没有放宽业务断言、快照或阈值。

## 证据与边界

截图目录：[`apps/extension/output/t98-composer-hud/`](../../apps/extension/output/t98-composer-hud/)。`page-*` 覆盖页内 400/1280，`sidepanel-*` 覆盖 320/360/400，均含 light/dark、菜单、附件和图片预览；`mini-*` 覆盖 400/1280 的 light/dark；`pdf-extension-viewer.png` 展示已渲染的单页 PDF。

使用仓库隔离 Chromium profile、当前开发构建及本地 provider fixture；验证真实扩展和浏览器行为，未使用生产 LLM 或真实账号。Markdown 采用安全文本视图，没有增加富文本渲染；其余未知格式以文件信息及下载兜底。

## 复审门禁

最终门禁均退出码 **0**：

| 检查 | 结果 |
| --- | --- |
| frozen install | 锁文件未改 |
| 全工作区 typecheck | 通过 |
| scripts | 68/68 |
| style tokens / button names | 通过；367 按钮、0 缺名，数量与阈值未改 |
| 全量 extension Vitest | 334 文件、3881/3881 |
| production / development WXT build | 均通过，版本仍为 0.85.0 |
| `t98-composer-hud.spec.ts` | 4/4；两端、浅/深色、320/360/400 及页内 400/1280 |

高负载时的两轮初跑出现超时或布局时序失败，均中断（退出码 130），没有修改测试断言或超时。两个布局文件独立 32/32、SettingsView 独立 72/72 通过后，使用 `nice -n -5 pnpm --filter @web-assist/extension run test --maxWorkers=1` 完整重跑全部 334 文件通过（594.84 秒）。nice 仅作用于本次临时测试进程，没有修改其他进程或持久配置。

PNG 抽样结果（RGB 差要求精确为 0；旧气泡阴影为负对照）：

| 场景 | 采样点 | 修复后不同点 / 最大差 | 旧阴影不同点 |
| --- | ---: | --- | ---: |
| mini-400-light | 3851 | 0 / 0 | 718 |
| mini-400-dark | 3851 | 0 / 0 | 1118 |
| mini-1280-light | 6359 | 0 / 0 | 718 |
| mini-1280-dark | 6359 | 0 / 0 | 1118 |

原 37 张截图已在原路径覆盖；附加 4 张 `mini-*-hidden.png` 和 4 份 `mini-*-pixels.json`。抽样排除气泡及紧凑阴影的 8px 范围，以及保持原样的输入条阴影 48px 范围，覆盖列表边缘与气泡间的页面背景。原始日志与最终退出码见同目录 `validation/review-*`、`validation/gate-results.json`。

## Tooltip 复审修正（基于 fc8a60f）

- 共享 `data-tip` tooltip 在 `aria-haspopup` + `aria-expanded="true"` 时不绘制；保留顶栏 `aria-label` tooltip 的同类规则。普通折叠/展开按钮不受菜单规则影响。
- Composer 的共享 tooltip 改为控件上方，保留顶栏原有下置方式。关闭权限菜单后，hover/键盘焦点 tooltip 的真实计算边界必须在控件上方且不与发送 hint 行相交。
- E2E 覆盖两端、浅/深色和指定宽度：打开菜单并再次 hover 触发器时 `::after` 为 `display:none`；关闭后有提示且不遮挡 hint。顶栏更多菜单补同类断言，Mini HUD 折叠按钮保留操作提示。
- 原权限菜单截图在同目录覆盖，新增 `*-permission-tooltip.png` 展示关闭时向上显示的提示。保留既有像素零差及负对照断言；普通折叠按钮 hover 检查在像素采样之后执行，避免交互扰动绘制基线。

本轮最终门禁均退出码 **0**：全量 Vitest 334 文件、3881/3881，typecheck，scripts 68/68，style tokens，button names（367 按钮、0 缺名），production / development build，相关 E2E 6/6（`t98-composer-hud` + `inpage-panel-style`）。版本仍为 0.85.0。

全量首跑在汇总前被终止，退出码 143；随后以 `nice -n -5 pnpm --filter @web-assist/extension run test --maxWorkers=2` 完整重跑通过，312.15 秒。初轮 E2E 新增的折叠按钮 hover 检查位于像素采样前，出现 62 个像素差；将独立交互检查移到采样后，保留原有零差与负对照断言，最终 6/6 通过。没有修改测试超时或降低阈值。

同目录原图已覆盖，另有 10 张 `*-permission-tooltip.png` 展示关闭时的上置提示；目前共 51 张 PNG。原始日志与退出码见 `validation/tooltip-*`、`validation/gate-results.json`。
