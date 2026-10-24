# 官网与真实扩展对齐：三轮交叉评审

日期：2026-10-24。范围：`apps/website`，不修改扩展业务、不部署。

评审分工：product_parity（产品源码一致性）、site_experience（内容与体验）、interaction_quality（交互与可访问性）；主 Agent 统一实现及独占浏览器验证。各轮分别复审另外两个方向，避免仅验证自己的建议。

## 第一轮：纠正产品形态

三位评审共同确认旧官网常驻工作空间、富文本编辑器、资料数据库及 Kanban 均不对应当前扩展界面。依据：`PageAgentApp.tsx` 挂载的 `ChatShell`、`Composer.tsx`、`ConversationPermission.tsx`、`ApprovalPrompt.tsx`、`ConversationMenu.tsx` 和 `SidePanelApp.tsx` 的运行列表。

修复：演示改成示例网页旁的对话；场景选择放在产品外；加入预设指令、回复、草稿复制、示例清单及具体提交的批准/拒绝。权限名称对齐“只读 / 按需确认 / 自动执行”。移除模拟资料 CSV、富文本工具条和任务看板。采用当前扩展图标，首屏说明开发版、Chrome 138+、自备模型要求。

验证：网站类型检查与生产构建通过；managed-task 的 Chrome 154 实测中英文改写、批准、拒绝、重复发送后的状态均通过。这里只验证官网交互；产品一致性依据当前扩展源码，未运行真实模型任务。下载动作尚需第二轮继续核验（页面有提示，但 CDP 未捕获下载事件）。

## 第二轮

交叉复审发现并修复：未发送即出现的用户消息和已完成字段；审批完成后的陈旧说明；不明确的重播语义；固定两行指令在手机上的截断；移动端错误的“左侧”来源提示；正式服务器漏放行新图标；安装指引的自动保存与 Provider 协议步骤。提交后焦点进入回复，键盘可直接到达审批按钮；深链接揭示隐藏场景并转移焦点。将重复的上下文连线图改成真实安装三步，补齐平板导航滚动限制与说明文字对比度。

清理旧演示的 370 个失效 CSS 选择器，保留共享头像、能力切换和动态导航类。第一轮后的 CSS 产物 58.39 kB，第二轮后 34.78 kB。

验证：生产构建、类型检查、Biome 通过；正式静态服务器通过 679 项 HTTP/资源/锚点/缓存/CSP/错误页检查。新增 `scripts/verify-browser.mjs`，使用已有并已占用的 Chrome 页面执行 246 项断言，覆盖中英两种语言、320/390/681/768/960/1440px、三种场景、拒绝/批准/重播、审批焦点、Tab 方向键、深链接、768×600 导航及横向溢出。生产页面控制台无错误或警告。下载已在 Chrome 下载记录与 `/home/coding/Downloads/web-assist-example-checklist.md` 的内容中核验；页面提示改为“已发起下载”。普通无下载包构建可验证，但 `--require-download` 会按预期拒绝缺包，避免误当发布验收通过。

截图：`website-round2-desktop.png`、`website-round2-demo.png`、`website-round2-mobile.png`，位于本任务 managed-task 的 artifacts；最终截图随第三轮归档。

## 第三轮

最终交叉复审未发现新的业务流程阻塞项。修复三位评审剩余问题：旧品牌分享图（SVG/PNG）与当前机器人图标、定位同步；键盘焦点线换成深色；安装/隐私正文、行内命令、复制按钮及提示加深。补充核对真实 `PageAgentFab` 的展开状态，演示现支持关闭/重开对话，面板与页面悬浮入口互斥，重开保留已显示的回复。

最终验证：

- 网站类型检查、生产构建、Biome 和 `git diff --check` 通过；仅覆盖本次官网改动。
- `verify-browser.mjs` 在同一受管理 Chrome 环境、正式静态服务器上通过 **254 项断言**，结果见[机器记录](website-demo-20261024/browser-verification.json)。较第二轮增加关闭/重开、焦点归还和回复保留断言。
- `verify-site.mjs` 通过 **679 项检查**；本次普通构建未附扩展 ZIP，下载回退已验证，严格发布模式按预期拒绝缺包。
- 另外实测 7 个正常页面在 390px、1280px 无横向溢出；草稿复制得到成功反馈，未读取系统剪贴板内容；下载在 Chrome 下载列表和实际中英文 Markdown 文件中核验，未将 CDP 事件超时误认为产品失败。
- 浏览器实测安装/隐私页 8 类修复文字的对比度为 **5.13–5.60:1**，白底焦点线 **5.93:1**；这是定点检查，不是全站 WCAG 合规认证。正式网站正常页面控制台无错误或警告。
- 使用独立 `managed-task`，没有接管 `managed-main`、真实用户登录态或生产服务。产品一致性依据当前扩展源码；未调用真实模型任务或将示例称为真实扩展运行结果。

## 截图与重现

[修改前](website-demo-20261024/before.png) · [最终桌面首屏](website-demo-20261024/desktop.png) · [网页旁对话](website-demo-20261024/demo.png) · [具体操作确认](website-demo-20261024/approval.png) · [移动端英文](website-demo-20261024/mobile.png) · [键盘焦点](website-demo-20261024/focus.png)

本地重现：在仓库根目录运行 `pnpm website:build`，用 `node apps/website/scripts/serve.mjs --port 4328` 启动本次构建，再运行 `node apps/website/scripts/verify-site.mjs http://127.0.0.1:4328`。浏览器回归函数用法见[官网 README](../../apps/website/README.md)。发布验收另加 `--require-download`。

三轮分别提交，未 push 或部署；保留用户原有 `AGENTS.md` 修改。评审与截图反映本地构建，线上官网须另行发布后才会更新。
