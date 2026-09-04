# Web Assist 严格 Oracle 对齐设计

## 状态与基线

- 用户已于 2026-08-29 要求废止“工具名存在、扩展自身测试通过即可视为完成”的验收方式。
- Client 唯一业务基线：`../wuji-bot/tampermonkey.web-assist.js` 当前工作树，31,185 行，版本 `0.37.2`，SHA-256 `e56389592735e4c816e40196d5bc5bc9f2990bbad4449140384ab0b689bf31dd`。任意继续漂移都会使账本审计失败。
- Server 唯一业务基线：`../wuji-bot/web-assist-server` TypeScript 项目，27 个源文件、3,527 行，版本 `0.8.2`，源文件清单 SHA-256 `dadf2368e0cf658fcb0144015ec2097118fb3b6e2925a06d4a85f6e4f778cc39`。
- UI 参考：`../wuji-bot/tampermonkey.web-assist-ui.png`，805×1954，SHA-256 `7bf62b5d575fafc3e5c25bceae7b1d642277e728bc1176097d744d22363f58df`；窄屏设置参考保留在 `archived/web-assist-settings.jpg`。
- 必须审阅并映射的 Client/Server 源码共 34,712 行。现有扩展实现和测试只能作为候选实现，不能作为上游等价的 Oracle。

## 目标

在 Chrome MV3 中实现与当前上游 Web Assist 相同的产品：相同 UI、交互、功能、参数、分支、异常、持久化及 Client/Server 协议；油猴受限而 Chrome 原生 API 可提供更完整语义的能力，采用原生实现并在 `upgrade.md` 记录可验证的升级。

“完成”必须同时满足：源码逐行审阅无空洞、功能域逐分支契约通过、上游和扩展在相同状态下真实运行、视觉与几何验收通过、真实扩展 E2E 通过、最终 CR 无 Critical/High、测试资源全部清理。缺少任一项都只能标为待复验。

## 非目标与硬边界

- 不把 Chrome Web Store 审核作为第一阶段约束；先保证内部实际可用。
- 不操作用户日常 Chrome，不复用其 profile、登录态或扩展状态。
- 不以旧截图、组件快照、字符串 marker、工具同名或扩展内部 golden 代替上游实时 Oracle。
- 不通过复制 userscript 到生产扩展来伪装迁移；上游代码只在隔离测试 harness 中直接加载。
- Chrome 受保护页面的平台限制保持明确：可以执行浏览器级 Tab 操作，但不能注入或读取其 DOM/源码。

## 三层 Oracle

### 1. 源码 Oracle

建立机器可审计的连续行号账本。每个区块包含：文件、起止行、源码哈希、语义域、入口/函数、状态、扩展实现路径、测试路径、视觉状态、Server/RPC 依赖、原生升级以及人工复核备注。

审计采用 fail-closed 规则：

1. `1..EOF` 每一行必须且只能由一个区块覆盖；重叠、空洞、越界、零长度均失败。
2. 去除空白后的区块内容哈希必须匹配，防止上游同版本漂移后错误沿用结论。
3. `pending`、缺少实现路径、缺少测试、缺少需要的视觉状态或 Server 对应关系，都阻止“全面对齐”结论。
4. 工具、设置、存储键、GM API、路由、CSS selector、DOM ID/class、事件监听和错误文案只是账本索引，不能单独证明行为等价。

### 2. 行为 Oracle

直接在隔离 Chromium 中运行最新上游源码，注入最小 GM shim、确定性 Provider、确定性 Server、固定时间/随机源与状态种子。对同一 fixture 页面分别运行上游与扩展，记录：

- 用户动作、DOM 事件序列、网络请求和 Server RPC；
- 存储前后快照、对话/运行/草稿/附件/标注状态；
- 工具参数、返回值、错误代码、取消、超时与恢复；
- 刷新、导航、新 Tab 和后台重建后的状态。

每个功能域使用差分契约测试。Chrome 原生升级允许底层实现不同，但上游可观察语义不得退化；新增能力单独测试，不能掩盖上游行为缺失。

### 3. 视觉 Oracle

在相同页面、内容、viewport、DPR、字体、主题、状态种子和交互步骤下生成 `upstream` 与 `extension` 截图。验收同时使用：

- 像素差分：输出 diff 图、差异像素比例和感知差异；
- DOM 几何：关键节点边界、间距、字体、颜色、层级、溢出、可触控尺寸；
- 人工逐屏检查：确认动画帧、阴影、文本抗锯齿等不会掩盖结构错误。

目标是可解释的像素级一致，而不是用宽松阈值隐藏差异。只有字体栅格化或平台原生控件造成且已记录的差异可以建立局部 mask；业务组件不得 mask。

## UI 状态矩阵

至少覆盖以下状态，并为桌面、390px 窄屏、明/暗主题和 reduced-motion 提供适用组合：

- FAB：空闲、运行、刷新中断、自定义工具徽标、拖动位置；
- 主面板：空态、历史消息、流式思考/内容、工具展开、错误、停止、压缩、队列/转向、回到底部；
- 会话：列表、搜索、重命名、删除确认、并行运行状态；
- Composer：文本、附件、粘贴、拖放、20 附件、发送/停止、失焦和失败恢复；
- 设置：全部分组、密度、密码显隐、连接/保存成功与失败、Drive、Server、快捷键、工具配置；
- 资料：会话/摘录、搜索、空态、失效绑定、原文变化、保存失败；
- 页面研究：选区工具条、高亮、注释编辑/气泡、翻译卡、Anchor、Inline Agent；
- 浮层：确认、预览、lightbox、截图选区、附件预览、审批、Toast、通知；
- 边界：长文本、密集内容、viewport resize、宿主样式污染、无效选区、离线和 Provider/Server 失败。

## 功能域拆分

逐行审阅按依赖顺序拆分，而不是按工具名抽样：

1. 常量、共享状态、多会话运行状态、配置、存储和 Drive；
2. 长程变量、技能、记忆、跨页与恢复；
3. DOM 快照、输入事件、选中上下文、网络/DOM/console/mouse 观察；
4. 页面编辑、结构化 UI、搜索、截图、预览、附件与自定义工具；
5. Server 动态工具、fetch/fs/config/state/conversation/TTS/Remote Control；
6. 标注、Highlight、Anchor、翻译、Inline Agent；
7. Provider SSE、子代理、Agent Loop、压缩、Auto Steering、ReasoningBank、用量；
8. Markdown、完整 CSS、浮动布局、会话 UI、消息流、设置和启动生命周期。

每个域先记录上游控制流和不变量，再写失败差分测试，最后修改扩展。跨域共享类型、状态或错误必须在 canonical 模块中定义，不得为通过单一测试重复实现。

## Chrome 原生升级原则

- 默认 `<all_urls>` 常驻注入；风险和权限在设置中明确展示。
- Service Worker 不是常驻进程。跨刷新/新建/导航“存活”由 IndexedDB 事实、Port、Alarm、Document identity 和幂等恢复实现。
- 页面工具用 Content Script/`chrome.scripting`，浏览器工具用 `tabs/windows/tabGroups`，源码与全页截图按需使用 `chrome.debugger`，动态用户脚本使用 `chrome.userScripts`。
- 文件系统、系统 TTS、加密备份等浏览器外能力通过独立授权的 Native Companion。
- 权限撤销必须中止在途操作、阻止晚到提交并回滚可逆副作用；不可逆副作用须事前告知。
- 原生升级只有在行为与 E2E 证据完成后才能写为“已实现”，否则写入候选计划。

## 验收与完成声明

能力矩阵的合法状态改为：`unreviewed`、`mapped`、`implemented`、`oracle-verified`、`native-upgrade-verified`、`platform-limited`。在全部适用行达到后三种状态前，文档顶部必须显示“未完成，待 Oracle 复验”。

最终验收顺序：上游哈希复读 → 账本无空洞 → 差分契约 → 双运行时视觉矩阵 → 独立 unpacked E2E → 类型/格式/构建/仓库审计 → Standards/Spec CR → 资源清理 → 合理提交。任何后续上游哈希变化都会使既有 Oracle 结论失效并重新开始受影响域审阅。
