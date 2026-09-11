# Web Assist 扩展版完整对齐审阅与实施规格

> 当前结论（2026-09-11）：尚未完成 100% 对齐。T8 已有本地归档与 Server fixture 证据；T9 的可信元素输入已通过真实 Chromium，带 Ctrl 的 `click_at` 已 fail-closed 但尚无修饰键页面效果；T10 受上游 `0.45.4` 脏工作树基线漂移、真实 UI Oracle 和双运行时差分阻塞。逐项证据与完成边界见 [alignment-execution.md](alignment-execution.md)。

审阅日期：2026-09-10。本文保留最初源码审阅结果、目标设计、差异清单和验收要求。后续已进入实现阶段，执行状态与新验证见 [alignment-execution.md](alignment-execution.md)；本文的原始审阅快照不代表当前实现状态，也不代表 UI 或功能已完成 100% 对齐。

## 1. 结论与对齐口径

扩展已经具备 WXT + React + TypeScript、MV3 后台、IndexedDB、页面 Shadow Root、Tab 管理、源码工作区及统一工具运行时。应在这些实现上补齐最新上游，而不是重新移植单文件脚本。

最初审阅发现以下差异；已修复部分由执行记录逐项更新，当前仍不能宣称完整对齐：

1. 初始审计曾绑定旧路径及 Client `0.37.2` / Server `0.8.2`；实施冻结基线现为 Client `0.44.2` / Server `0.12.0`，历史差异保留在第 2 节。
2. 上游实际注册 **57 个内置工具**，扩展旧基线为 55 个；缺少 `manage_reading_aids`、`update_agent_status`。旧审计器还漏扫了后者，不能只更新版本号。
3. 阅读辅助、Alt/Option 拖选释义、全量归档、跨站归档历史与真实浏览器 Oracle 仍存在明确缺口。
4. T2 已修复上游启用 VPS 后新增工具 metadata 导致的整组清单丢失；T7 已补 `server_shell` 的本地/远端两阶段审批，但真实 Server 执行仍待隔离验收。
5. 主 Agent、Inline 等已经在 open Shadow Root 中，但设置仍跳转扩展页面；焦点、浮层、尺寸单位和宿主样式边界仍需统一。
6. DOM fallback 仍使用合成事件；CDP 可信元素输入和基础坐标输入已接线，但 Ctrl 坐标 click 的页面效果仍有缺陷。

“100% 对齐”必须覆盖可见 UI、用户操作、工具输入输出、运行状态、数据、恢复、错误、服务端协议和开关行为。原生增强独立列账；它不能抵消旧能力缺失。平台限制也必须逐项说明，不能合并进“全部通过”的百分比。

状态定义：

| 状态 | 含义 |
| --- | --- |
| 已有实现，待差分 | 找到源码、调用入口或已有测试，但本轮未证明与当前上游等价 |
| 明确差异 | 源码可直接证明接口、数据或交互不同 |
| 缺失 | 在当前生产注册、合同和执行入口中未找到对应能力 |
| 原生增强候选 | 已有或计划采用 Chrome 能力，仍需独立验收 |
| 已验证 | 必须有当前基线下可追溯的行为、UI 和适用真实浏览器证据；本轮不授予整体状态 |

## 2. 源码基线与本轮证据

### 2.1 原始审阅快照与实际上游位置

用户提及的根目录脚本和嵌套 Server 路径已不对应当前布局。本轮实际读取：

| 对象 | 路径 | 本轮状态 |
| --- | --- | --- |
| 扩展工作区 | 本仓库，审阅开始 HEAD `fbc64204fede00aee84aa51e7777c2e376263564` | 扩展 package 为 `0.37.2`；开始时 `todo.md` 已修改，`docs/alignment.md` 是空的未跟踪文件 |
| 上游仓库 | `../web-assist-server`，HEAD `a3dfabf37702d46b54504ae5af308433cdf5a454` | Client 与两个测试文件有未提交修改，不能仅以 HEAD 作为基线 |
| Client | `../web-assist-server/userscript/tampermonkey.web-assist.js` | `@version` / `SCRIPT_VERSION` 均为 `0.44.1`；35,907 行 |
| Server | `../web-assist-server/src/**/*.ts` 与 `package.json` | `0.12.0`，审计入口枚举 36 个 TS 文件 |
| 上游测试 | `../web-assist-server/userscript/test/` | 现有行为测试哈希函数纳入 46 个文件；不是本轮测试通过数量 |
| UI 参考图 | `../web-assist-server/userscript/assets/tampermonkey.web-assist-ui.png` | 图像 hash 未变，不能代表新 UI 没变 |
| 本仓库 Server | `apps/server` | 独立实现，不能当成上述 Server 的同一代码或同一部署 |
| Native Companion | `apps/companion` | 浏览器外可选能力，与 HTTP Server 分开对齐 |

原始文档审阅期间外部新增文档整理提交，结束时 HEAD 为 `0c2bfb85e2b0ee8eacea1543c98cc33dcd0cc16f`（`docs: reorganize todo list and add empty alignment doc`）。该文档阶段未执行 Git 提交，未修改 `todo.md`，当时改动仅为本文与 `upgrade.md`；后续实现阶段已有运行时代码修改。

本轮快照指纹：

```text
Client SHA-256:
f343523e7a0fa03ebc44b06318ee2184327e75c8422ccbba969f877727ff3f5c
Server src 清单 SHA-256（沿用 auditUpstreamFiles 的相对路径+逐文件 hash 算法）:
51426ebdbf8056179ebba97cccf6c79195690e7231f260df89f044d378668d50
上游行为测试清单 SHA-256:
73c46338a1d8c37cc8f8bcb9951078ec34a5bd71e2e4789caebe3d06f101c433
UI 参考图 SHA-256:
7bf62b5d575fafc3e5c25bceae7b1d642277e728bc1176097d744d22363f58df
```

`auditUpstreamFiles` 对新路径执行成功，但它只提取了 56 个工具，其合同 hash `c4580f13cb1c1d3d106760703ef9b1e9ea0699070c86441d6777784d80c0a0b0` **不是完整 57 工具合同指纹**。另用 Acorn 静态解析 `rebuildToolRegistry()` 引用的定义，纳入 `AGENT_STATUS_DEF`，得到 57 个。没有执行上游脚本或读取凭据。

### 2.2 原始文档阶段的验证

| 检查 | 本轮结果 |
| --- | --- |
| `rtk proxy pnpm audit:upstream` | 失败：旧 `../wuji-bot/tampermonkey.web-assist.js` 路径 ENOENT |
| `rtk proxy pnpm audit:source-ledger:progress` | 失败：旧 `../wuji-bot/web-assist-server/src/config/config.ts` 路径 ENOENT |
| 以新路径调用只读 `auditUpstreamFiles` | 成功读取版本、hash、工具、设置、路由；其枚举局限见上文 |
| AST 核对实际内置注册集合 | 57 个定义，旧审计器漏 `AGENT_STATUS_DEF` |
| 最新 Server 工具定义 → 扩展实际 schema | T2 前基线：VPS 关闭时 6 工具解析通过；VPS 开启时 7 工具整体解析失败，错误位于 `risk` 和 `outputTrust`。T2 后逐项协商保留 6 个工具，并对 `server_shell` 返回受控诊断 |
| 源码账本状态统计 | 80 个区块：66 `mapped`、14 `unreviewed`；没有完成状态区块，且路径/hash 已过期 |
| Chrome/MDN 官方文档 | 已在线读取 Tabs、Scripting、Debugger、isTrusted、Shadow DOM 文档 |
| 完整测试、构建、UI 截图差分、真实模型、线上 Server | 本轮未执行；这是文档审阅，不把历史测试记录当成本轮结果 |

### 2.3 实现阶段冻结基线

T1 已修复路径与注册集提取，将实施基线重新冻结为 Client **0.44.2**、Server **0.12.0**。第 2.1/2.2 节保留为历史证据，后续变更及验收使用以下新指纹；不能混用旧行号或旧工具合同：

```text
Client SHA-256:
20111296124d447a0f237720446e0350de7183b6eb03906c9bedf2cb456d7842
完整 57 工具合同 SHA-256:
6871a488e11e0f1317092cf8071a863bf28f7e5dee132703ad2ca0b65e8faa33
Server src 清单 SHA-256:
51426ebdbf8056179ebba97cccf6c79195690e7231f260df89f044d378668d50
```

基线审计、源索引与账本进度检查已通过，脚本测试 29/29 通过；完整严格账本、工具行为及视觉等价尚未闭环。具体证据见 [执行记录](alignment-execution.md)。

## 3. Chrome 能力的准确边界

### 3.1 Tab、Window、Group 能做什么

`chrome.tabs` 支持查询、创建、导航、激活、关闭、刷新、复制、移动、固定、静音、丢弃、缩放、历史前进后退、分组/取消分组、截图，以及与 content script 通信。窗口的创建、聚焦、位置与状态使用 `chrome.windows`；组标题、颜色、折叠等使用 `chrome.tabGroups`。

`tabs` 权限主要开放 Tab 的 URL、pendingUrl、标题和 favicon 等敏感属性，并非获得所有 Tabs API 的总开关。页面注入另依赖 `scripting` 与 host permissions。保持本产品既定 `<all_urls>` 默认注入，不改成仅 `activeTab` 的产品模式。

当前 `BrowserController` 已接入多数基础动作，但：

- `activate()` 已在跨窗口场景先调用 `windows.update({focused:true})` 再激活 Tab；仍需补齐缩放、窗口/组高级管理和会话恢复的完整公开入口。
- 缩放、独立窗口管理、窗口状态、组折叠、会话恢复等尚未在该控制器完整公开。`sessions.restore` 需单独权限与能力检测。
- `discard` 是浏览器可拒绝的资源操作；不是可靠的冻结/暂停 Agent API。
- `tabId` 在浏览器会话内使用，重启后不可当永久身份；持久任务应重新发现并绑定 document。
- `captureVisibleTab` 捕获指定窗口的当前活动 Tab；不能拿它冒充任意后台 Tab 截图。
- 内部页可执行部分 Tab 管理，不代表可注入。官方允许某些敏感页在临时 `activeTab` 授权下截图；当前 manifest 未声明该权限，不能把普通 `<all_urls>` 推导成该能力。

源码入口：[manifest](../apps/extension/wxt.config.ts)、[控制器](../apps/extension/src/features/browser-control/controller.ts)、[Chrome adapter](../apps/extension/src/features/browser-control/source.ts)、[工具](../apps/extension/src/features/browser-control/tools.ts)。

### 3.2 页面 HTML、JS、CSS 能看和改到什么程度

| 对象 | 可用方式 | 必须保留的限制 |
| --- | --- | --- |
| 当前 DOM、属性、文本 | Content Script、`scripting.executeScript` | 这是运行后 DOM，不等于服务器原始 HTML；密码/凭据继续按采集边界处理 |
| 页面 JS 全局对象 | 小范围 MAIN world bridge | ISOLATED world 不能直接读取页面私有 JS 变量；MAIN 不等于获得任意闭包、源工程或扩展权限 |
| 已加载 JS、动态脚本 | CDP `Debugger.getScriptSource` 等 | 可能只有压缩代码；缺 source map 无法还原原 TS/构建工程 |
| CSS 文本、样式表 | CDP CSS、注入/移除 CSS | 跨源 `cssRules` 读取有限制；注入新 CSS 不等于改服务器文件 |
| 原始响应 HTML/网络 body | CDP Network/Page、获准后台请求 | body 可能已回收、未被观察到；重新 fetch 未必与原响应相同 |
| source map | 从资源清单发现、按策略读取 | 解析到 `sourceMappingURL` 只证明发现引用，不能宣称内容已抓取/映射 |
| 页面本地修改 | DOM 操作、CSS Overlay、User Script Overlay | DOM/CSS 可设计撤销；任意 JS 副作用无法通用回滚 |
| 受保护页面、其他扩展内部页面 | 通常只有允许的浏览器级动作 | 不承诺注入/CDP 绕过 Chrome 限制；文件 URL、无痕、企业策略均需运行时判断 |
| frame、Shadow DOM | 按 frame/document 派发，遍历可访问 open root；必要时 CDP | 顶层 host permission 不等于直接穿透所有跨源 frame；普通 DOM 访问不保证读取 closed root |

当前源码工作区确有 collector/indexer/Artifact/Overlay，采集上限为 200 个资源、单资源 1 MiB、总量 8 MiB。`collector.ts` 保存 source map 引用，但没有通用的引用下载和源码映射链；跨进程 iframe/Worker 目标也不能因 CDP 控制器有 `sendToTarget` 就视为 collector 已覆盖。

CSS 删除可移除注入样式；JS Overlay 删除只取消以后执行，**不会逆转已执行脚本的 DOM、网络和页面状态副作用**。现有文档“可回滚 Overlay”必须按类型细分。

源码入口：[collector](../apps/extension/src/features/page-source/collector.ts)、[overlay](../apps/extension/src/features/page-source/overlay.ts)、[CDP controller](../apps/extension/src/features/page-control/cdp/controller.ts)。

### 3.3 `event.isTrusted` 不是扩展可直接跳过的检查

`isTrusted` 是浏览器维护的只读事件属性。扩展中 `dispatchEvent(new MouseEvent(...))` 和 `HTMLElement.click()` 产生的 click 仍为 `false`，切到 MAIN world 不改变这一点。也不能把所有脚本触发的事件一概视为 false，例如浏览器处理 `focus()` 时产生的事件另有语义。

Chrome 原生增强方向是使用 `chrome.debugger` → CDP `Input.dispatchMouseEvent` / `Input.dispatchKeyEvent`，由浏览器输入管线生成事件；在适用 Chromium 场景中可以得到 trusted 输入。仍须实测实际 DOM 效果、默认行为和事件属性；它不保证满足所有用户激活、文件选择、系统弹窗、反自动化或网站业务校验。

当前事实：DOM fallback 仍使用合成 Pointer/Mouse/Keyboard/Input 事件；元素点击、文本输入、键盘和基础坐标点击已通过统一 Tool Runtime 接入 CDP Input。真实 Chromium 已验证元素路径的 `isTrusted=true`；带 Ctrl 的坐标输入目前在发送前 fail-closed，尚未宣称修饰键页面效果。

建议统一输入后端 `dom | cdp | auto`：

1. 复用 Tool Runtime 授权、目标 document 和快照 revision 校验，不新增旁路。
2. DOM 定位确定目标后，CDP 路径处理滚动、遮挡、viewport/截图坐标、缩放、frame 和键盘修饰键。
3. 输出记录实际后端、目标及效果证据；“API 返回成功”不作为点击生效判据。
4. 禁止因页面没有反馈就自动重复可能已提交的点击；需先判定副作用，无法判断时进入 uncertain。
5. debugger 被用户撤销、DevTools 冲突、导航或 Tab 关闭时中止，释放 lease，不伪装成可信输入成功。

## 4. Shadow DOM 统一方案

### 4.1 当前已实现与剩余问题

[content 入口](../apps/extension/entrypoints/content.content/index.ts) 调用 WXT `createShadowRootUi`，安装版本 `0.21.4` 默认 `mode: "open"`；[mount](../apps/extension/src/content/mount-page-shell.tsx) 标记 host，并挂载 React [PageAgentApp](../apps/extension/src/app/PageAgentApp.tsx)。主 Agent、Inline、翻译、选区浮条、截图框、批注管理及页面内部对话组件已有共享树。UI CSS 由 `tokens.css?inline` 写进该树；高亮样式单独走 Light DOM。

需要处理的差异：

| 问题 | 源码证据 | 调整要求 |
| --- | --- | --- |
| 页面设置入口离开当前浮层 | `PageAgentApp.openSettings` → `extension.open`；`SettingsView` 在 Options/Side Panel | 增加同 root 的设置外壳，复用 SettingsView 业务；不能只把跳转按钮保留当 UI 对齐 |
| 焦点查询跨错边界 | `use-managed-dialog.ts`、`inline-agent.tsx`、`ConversationMenu.tsx` 使用 `document.activeElement` | root 内元素聚焦时 document 通常返回 host；统一 deep active element、焦点恢复及 Tab/Shift+Tab |
| Lightbox portal 缺统一容器 | `SafeMarkdown.tsx` portal 到 ShadowRoot 本身，而不是 `.wa-root` 下 | root 内创建统一 overlay 容器，确保 token、重置规则、主题继承和焦点管理一致 |
| Lightbox 修改宿主滚动 | 同文件直接设置 `document.body.style.overflow` | 改为 overlay/页面锁管理，支持嵌套与卸载恢复；非模态卡片不锁宿主 |
| token 含 `rem` | `styles/tokens.css` | `rem` 仍依赖文档根字体，不能宣称完全隔离；关键几何使用明确 px 或 root 内 em，并测试极端根字号 |
| 非 React DOM 查询仍分散 | 核心 UI 不靠大量 ID 查找，但存在页面工具/标注查询 | 区分 UI 查询与宿主查询，避免全局机械替换 |

上游脚本有 285 处 `document.getElementById(`，扩展生产源码只在 Options/Side Panel 启动时各有一处。用户建议的 `$ui()` 对原版迁移有价值，但在 React 扩展中应优先 refs、组件 state 和 context；仅在必要的命令式边界使用有类型的 UI query adapter。

### 4.2 目标树与模块职责

```text
网页 document（每个顶层 document 一个 UI host）
├─ 原始内容、高亮 mark / CSS Highlight Range、TextQuote 锚点
└─ web-assist host
   └─ open ShadowRoot
      ├─ root 样式、主题、字体、基础 reset
      └─ .wa-root
         ├─ FAB / Main Agent / Inline / 阅读辅助 / 选区工具条
         ├─ SettingsShell
         └─ OverlayRoot：菜单、确认、资料库、预览、截图、toast

独立扩展页面：Side Panel / Options → 复用组件与状态，各自有自己的 document
后台：设置/凭据、Agent、Tool Runtime、持久存储、Chrome API
```

不可能让 Side Panel、Options 和网页共享同一个物理 ShadowRoot。目标是“每个页面内单 root，跨入口共享实现和数据”。

建议在现有 `platform/ui` 建立 `UiRootContext`，统一提供 `query/queryAll`、`overlayContainer`、`activeElement()`、`containsEvent(event)`、`ownerDocument`。若保留 `$ui()` 命名，应接受 UI selector 且默认限定当前 root；不能自动 fallback 到 document。页面快照、批注、站点工具仍明确使用页面上下文。

### 4.3 样式、事件与生命周期约束

- Shadow DOM 阻止宿主普通选择器直接匹配内部节点，但继承属性、CSS 自定义属性、`rem`、host 本身、页面 transform/zoom 与 top layer 仍影响显示。
- 在 host/root 定义自身 font、line-height、color、direction、color-scheme 与完整 `--wa-*` 默认值；`all: initial` 也不清除 CSS 自定义属性，不能当作万能隔离。
- `.wa-*` 可继续作为组件类名，不再承担隔离保证。`!important` 只保留有证据的边界用途，不全局依赖，也不盲删高亮样式规则。
- 使用 `composedPath()` 判定 UI 事件；不能只凭重定向后的 `event.target`。表单、IME、粘贴、拖拽、滚轮和快捷键按需要阻止传播，不吞掉全页面事件。
- Selection/Range 属于页面业务边界；保持原文选区，排除 UI 内容，覆盖跨文本节点、SPA、frame 和源文本变化。
- 焦点、modal inert、Escape、滚动锁和 pointer capture 由统一管理器协调；覆盖多层弹窗与 host 被移除后的清理。
- 页面高亮、锚点及用户要求 `create_ui` 插入的页面内容保留 Light DOM。它们不是 Web Assist 内部弹窗。
- 保留现有 host 重挂载机制；限制恢复频率，卸载清理 observer/listener/portal/样式，不能无限重建 React 或全页扫描。

### 4.4 设置进入 open root 的身份边界

open root 是样式边界，不是秘密容器：宿主 JS 能访问内部 DOM。当前设置 RPC 用 `isTrustedExtensionPage` 限定扩展 origin；直接让 Content Script 获取完整设置会改变现有凭据边界。

建议普通设置、配置状态和布局进入同 root；API Key、Server 凭据、OAuth、权限确认等继续由扩展 origin 的受信任编辑面板处理，页面只拿脱敏状态。如需嵌入，可把受限扩展 origin iframe 放在 SettingsShell 内，设计精确消息协议；它在视觉上属于同一弹窗，但内部 DOM 不是同一个 root。不得把受信任 RPC 改成接受所有 content sender。

这是必须显式评审的设计取舍：若要求秘密输入 DOM 也全部进入 open root，就无法同时保证宿主脚本读不到这些输入。不能把该冲突隐藏在“已统一 Shadow DOM”中。

## 5. UI 对齐矩阵

下表当前状态均为源码审阅，不代表已做像素验收。U 表示上游 `userscript/tampermonkey.web-assist.js`，行号绑定第 2 节指纹。

| UI 面 | 上游入口/范围 | 扩展入口 | 必须对齐的状态与缺口 |
| --- | --- | --- | --- |
| FAB、主面板 | U `mountChat` 34370；布局 28058 | `app/PageAgentApp.tsx`、`chat/panel-geometry.ts` | 图标、尺寸、默认位置、拖动、缩放、收起、视口夹取、持久化 |
| 设置弹窗 | U `openSettings` 32010、mountChat | `settings/SettingsView.tsx` | 当前是独立扩展入口；补同页弹窗，核对保存状态、搜索、分类、密度、站点继承、高级项 |
| 模型与连接测试 | U `fillSettingsForm` 31837、连接请求 | `ProviderForm`、`provider-connection.ts` | 主/翻译/视觉/Judge 模型、连接中/成功/失败、Secret 显隐、配置错误 |
| 主会话消息 | U 消息渲染 29907、流式渲染 30532 | `ChatShell`、`MessageList`、`Trace` | user/assistant、reasoning、文件卡片、工具展开、错误、空响应、历史分页 |
| Composer/附件 | U 附件 15817、会话操作 32432 | `Composer`、`AttachmentTray`、Draft | 发送、粘贴、拖拽、上传、移除、计数、超限、运行中附件保留、失败恢复 |
| 队列/steer/停止 | U Agent Core、会话操作 | `MessageQueue`、workflow | 排队、编辑、删除、排序、立即转向、停止中、用户停止后不自动接管 |
| 会话列表/正文搜索 | U 列表 28718 | `ConversationMenu`、chat source | 并行会话、标题/正文、状态筛选、定位命中、删除与新建 |
| 全部历史/归档预览 | U `renderArchiveConvList` 28935、`loadArchiveHistory` 28983 | 当前会话/Clip 列表 | 缺归档来源、跨站只读预览、分批加载、搜索、返回、失效来源和错误态 |
| 任务中心/活动栏 | U activity、task center | `ActivityBar`、`RunList`、`RuntimeTasksView` | 所有阶段、失败详情、恢复、只重试保存、普通重试、取消定时任务 |
| 状态记事本 | U `AGENT_STATUS_DEF` 14726 | 无对应结构化 notebook | 对齐 model 投影与持久事实；不把现有 ActivityBar 当成此能力 |
| Inline Agent | U Inline Shell 21168 | `research/inline-agent.tsx` | 输入/运行/回答/错误/授权、附件、压缩、队列、恢复、关闭重开与主 Agent 并存 |
| 阅读辅助卡片 | U 19555–21167 | 当前 TranslationCard | 新增 translation/explanation、来源、重试/更新/删除、复用、取消、持久化 |
| Alt/Option 拖选理解 | U `createHoldToExplainController` 20083、`bindHoldToExplain` 28388 | 无对应控制器 | 按住修饰键拖选后触发、取消/失焦/按键释放、FAB 状态、延迟开卡、防误点击 |
| 选区浮条 | U 19247 | `selection-toolbar.tsx` | 翻译/理解、问 Agent、高亮、注释、朗读、位置避让、站点快捷键让位 |
| 批注/高亮/锚点 | U 17652、18039、18315、19487 | annotations、research-anchors | Light DOM 恢复、hover、编辑、删除、颜色、失效定位、mark/CSS Highlight 两引擎 |
| 摘录库 | U 会话/摘录视图 | `ClipLibrary`、`clips.ts` | 当前页/当前站、类型筛选、卡片来源、关联主会话、删除与刷新一致 |
| 截图/框选 | U 14779、15250 | `RegionCapture`、capture source | 页面/屏幕、拖动/八向缩放、复制/下载/附加、主/Inline 路由、隐藏自身 UI |
| 图片 Lightbox/HTML 预览 | U iframe 渲染 16317、Markdown 25919 | `SafeMarkdown`、artifacts/preview | root 内 portal、缩放、Esc、焦点恢复、sandbox、脚本开关及禁止网络策略 |
| 工具确认/Server Shell 确认 | U approval、13394 | `ApprovalPrompt`、grants、Server Shell approval context | pending/approved/denied/expired/cancelled；本地 fixture 已覆盖命令 hash、连接代际、有效期与远端 deny，真实 Server 待验 |
| Drive/Server 全量备份 | U archive UI 2772、设置 | `DriveView`、`ServerView`、`DataSettingsView` | 当前不是上游全量归档协议；补 snapshot 选择、缺失站点、变更待备份、恢复锁、恢复前快照 |
| 自定义工具/记忆/Skill | U 16575、33155 | `ExtensionsView`、PageExtensionsView | 作用域、JSON 错误、工具详情、编辑/更新/删除、能力与权限说明 |
| 通知/标题/favicon | U tab-status 27475 起 | notifications | 运行/完成/失败/停止、前后台切换、去重、动画降级、原始站点标题恢复 |
| 原生额外入口 | 上游无同等界面 | BrowserControlView、PageSourceView、CompanionView | 保持原 UI 核心操作完整；增强不占用或替换原有按钮语义 |

验收至少覆盖桌面明/暗主题、窄屏 360/480px、设置 600/805/1280px、浮层碰撞、长内容、无数据、禁用、加载、失败、权限拒绝、触控目标和 reduced-motion。桌面 Chrome 的窄视口测试不等于 Android Chrome 扩展支持。

## 6. 运行时与数据对齐矩阵

| 域 | 当前扩展入口 | 对齐要求/差异 |
| --- | --- | --- |
| Provider/SSE | `packages/agent-core/src/providers` | OpenAI-compatible、Anthropic、Gemini；reasoning、工具增量、finish reason、网络中断、空响应；扩展已有缺 finish 检测，需与当前上游故障分类/重试逐项差分 |
| Prompt/上下文 | agent-core context、prompt-envelope；agent customization | 系统 Prompt、站点/全局记忆、工具结果预算、附件剥离、稳定 JSON、近期完整与历史压缩；新增状态 notebook 不能伪装为 system 权限 |
| 主/Inline 运行权威 | `agent/workflow.ts`、Supervisor、lease | 并行会话，单会话唯一写入者；租约丢失、旧结果、保存异常、finalize deadline；不照搬页面内全局状态 |
| 自动继续/反思 | `auto-steering-context.ts`、failure-reflection | 独立 Judge、结构化决策、最大次数、成功后可续、用户优先、中止与超时、失败记忆作用域 |
| 用户队列 | run-queue、Draft、repositories | durable claim、顺序、编辑/删除、steer 中断、失败归还、附件与会话隔离 |
| 工具策略 | registry、dispatcher、grants、tool-call-protection | 每次调用身份、参数、输出 trust、风险、surface、超时、中止、撤权与迟到写入；核对 fullAccess 差异 |
| 状态 notebook | 当前缺失 | `merge/replace/clear`、focus、todo、recent、counters、expected_revision；与活动事实分层，持久 revision 防并发覆盖 |
| 运行恢复/导航 | supervisor/navigation、runtime-recovery | 同文档 hash、SPA、整页、跨源、Tab 关闭、Worker 重启；未知外部副作用不危险重放 |
| 后台 Tab | background-tab-task、cross-tab-agent | `open_tab(wait)` 的 pending/完成/失败/取消、close_on_done、父任务已结束、结果仅提交一次；不能重试派发仍在执行的任务 |
| Runtime 任务/插件 | scheduler、plugins、event-bus | page capability、事件订阅、alarm、重启 reconciliation、撤权、单次/周期调度、终态持久化 |
| DOM 引擎 | content/dom-snapshot、executor、dom-actions | 编号与 revision、遮挡/隐藏/disabled/inert、文本/ARIA、frame、open shadow、导航失效；新增可信输入后端 |
| 网络/控制台 | network-observer、CDP controller | resource/fetch/XHR/ws/sse、click/DOM 摘要、limit/type/mask/clear；区分注入前缺失和确实无请求 |
| 阅读辅助 | research + 新合同 | 结构化记录、当前页批处理、预览后写入、配额、去重/合并、取消/回滚、来源校验；不能用临时 create_ui 替代 |
| 会话/摘录/跨站历史 | repositories、research/clips | 消息、Inline 关联、页/站点范围；增加全局归档历史只读投影，不把预览自动变成当前站可执行 Run |
| 记忆/Skill/变量 | memory-tools、state-tools、runtime-customization | scope 默认 site、list all/delete both、名称冲突优先级、容量、版本/权限、持久化与恢复 |
| 附件/产物 | artifacts、drafts、backup | 文本与二进制分流、asset envelope、视觉失败降级、引用回收；历史 data URL 不进入模型正文 |
| TTS | `audio/tts.ts`、server-tools | 上游选区朗读和工具共用 Server Edge TTS；当前选区走 Companion/browser，而工具走 Server，需统一服务选择与状态 |
| 备份/恢复 | backup、drive、companion | 已有加密 v2 PortableBackup；尚无上游 chunk/snapshot 归档协议与设置，不等价于全量归档 |
| Server Remote Control | remote-control/client/coordinator | 三个 action、client identity、claim fencing、accept、seq、cancel、终态 Outbox、切换 Server 失效 |
| 设置与站点覆盖 | contracts/settings、platform/storage/settings | 默认值、全局/站点继承、重置、立即保存、失败回滚、秘密备份选择、恢复后权限不自动扩大 |

上述现有模块的存在只能证明有对应实现。涉及协议、工具返回或数据转换的项目需配上当前上游 fixture，不能只检查名称或 UI 文案。

## 7. 57 个内置工具的覆盖范围

以下分组完整覆盖本次 AST 得到的 57 个名字。除两项明确缺失外，其余 55 项沿用既有注册实现，状态为“已有实现，待逐工具合同及行为差分”，不据此宣称参数完全一致。

| 组 | 工具名称 | 主要扩展落点与验收 |
| --- | --- | --- |
| 快照/读取（4） | `page_snapshot`、`get_element_text`、`get_page_text`、`get_page_html` | page-tools + executor；过滤自身 UI、敏感字段、selector、maxLength、frame 与失效编号 |
| 输入（8） | `click_element`、`click_at`、`input_text`、`press_key`、`select_option`、`hover_element`、`check_element`、`drag_element` | page-tools + dom-actions；button/clickCount/modifiers、dx/dy、选项/检查状态、取消及默认行为 |
| 上传/视口/导航（6） | `upload_files`、`scroll`、`wait`、`wait_for`、`navigate`、`go_back` | 文件 metadata/字节、direction、ms、selector/state/timeout/poll、导航重绑定 |
| 跨页/子代理（3） | `open_tab`、`spawn_sub_agent`、`cross_page` | runtime/research/state tools；wait、close_on_done、轮次/超时、信箱/目标会话与终态 |
| 页面编辑（6） | `add_element`、`remove_element`、`set_style`、`inject_css`、`create_ui`、`run_js` | page-modification、enhanced-control；开关影响暴露列表，授权、消毒、DOM 位置和 JS world |
| 阅读（3） | `annotate`、`manage_annotations`、`manage_reading_aids` | 前两项已有；最后一项缺失，见第 8 节 |
| 联网（4） | `web_search`、`web_extract`、`fetch_url`、`search_magnet` | AnySearch/server transport；参数、限额、HTTP/协议错误、取消、多 Key、正文提取失败 |
| 浏览器/观测（6） | `download_file`、`manage_cookies`、`notify_user`、`copy_text`、`console_logs`、`network_log` | 原生 Downloads/Cookies/Notifications/Offscreen/CDP；真实失败、权限、敏感值与幂等 |
| 截图/文件/校验（4） | `take_screenshot`、`create_file`、`verify_html`、`verify_js` | capture/artifacts/sandbox；area/idx/maxWidth/question、文件上限、视觉验证与脚本隔离 |
| 记忆/扩展（4） | `save_skill`、`manage_skills`、`memorize`、`manage_memory` | scope、connect_origins、更新字段、授权失效、全局与站点合并 |
| 状态/变量（5） | `global_store`、`memo`、`var_save`、`var_load`、`var_clear` | IndexedDB；action、名称、列表/详情、删除范围和跨站隔离 |
| 运行辅助（4） | `get_mouse_activity`、`compact_history`、`storage`、`update_agent_status` | 最后一项缺失；其余核对 limit、活动隐私、压缩预算和页面 Storage action |

每项工具的验收记录需含：定义完整 JSON Schema、默认值、required/enum/嵌套约束、暴露 surface、风险决策、输入样本、结果与错误结构、可见副作用、权限拒绝、中止、超时、重试/恢复策略。现有审计器只抽 properties/required/部分 enum，需扩展才能验证上述要求。

扩展额外的 `browser_*`、`page_source_*`、`conversation_*`、AnySearch 批量/领域等工具单独统计，不能计入 57 项分母补足缺失。

## 8. 新增核心能力的目标规格

### 8.1 Reading Aid 与 Alt/Option 拖选理解

上游入口：U `manage_reading_aids` 定义 9033、执行 11335 附近，数据/生成/手势 19555–21167。

- 扩充现有 Research 合同，统一 translation/explanation、原文、上下文、译文、释义、来源、触发来源、TextQuote、时间和 ID；不要平行定义另一套 Anchor。
- `manage_reading_aids` 支持 `preview_batch/apply_batch/list/update/delete`；单批最多 30 条，来源最多 5 项，字段限制逐项沿用定义。上游当前持久限制为 200 条/512 KiB；扩展若提升容量，列为独立增强并测试。
- preview 返回可写/跳过/错误与实际计划；apply 在当前 document 和锚点重新核验后提交。普通策略下写入需要一次批量确认，避免每条弹窗；fullAccess 特例按第 9 节显式设计。
- 同一页同一文本定位的重复请求共享在途任务，保存成功再投影 DOM；批量写入使用事务，失败时页面与数据库一致。
- Alt/Option + 拖选理解默认开启，可按站点覆盖；覆盖 pointercancel、blur、按键变化、可编辑区、UI 内选区、无效 Range、SPA、快速重复与取消。
- 卡片区分生成中、可取消、成功、失败、已保存/保存失败；刷新可恢复，点击已有标记复用记录。不要只渲染普通翻译字符串。

### 8.2 Agent 状态记事本

上游入口：U `normalizeAgentStatusNotebook` / `buildAgentStatusSnapshot` 约 900–1058、`update_agent_status` 12365、定义 14726。

- 使用当前 conversation 的可持久结构，支持 `merge/replace/clear`、focus（最多 220 字符）、todo（最多 8 项）、recent（最多 3 项）、counters、expected_revision。
- revision 比较和写入在同一个事务，冲突返回明确结果；不把工具执行计数、队列长度和活动阶段存成可被模型任意覆盖的事实。
- 每轮按当前活动事实与 notebook 生成有预算的临时上下文；转义外部文本，保持不可信属性，不当作用户授权，不反复写入永久消息。
- 与压缩、重新生成、分支、备份、恢复、Inline 与跨 Tab 并行写入共同验证。

### 8.3 全量归档与跨站历史

上游的 `web-assist-archive` v1 是 globals/sites/coverage manifest + 不可变 chunk，恢复通过 generation 切换；扩展已有 AES-GCM PortableBackup v2，二者格式不兼容。

目标保留原生 IndexedDB 单一主库，并增加明确的归档适配层：

1. 从一致性快照生成全局设置、按 origin 的会话/Inline/批注/阅读辅助/附件/任务数据，记录真实 counts 与 coverage。
2. 实现 Server chunks/check、chunk upload/get、snapshot create/list/get；Drive 使用相同逻辑快照和对应存储 adapter。不要仅把现有密文文件换名。
3. 恢复先验证全部 chunk hash、字节数、manifest、引用和配额，再进入独占恢复门禁，生成恢复前快照并提交；失败回滚并报告实际状态。
4. Worker/Tab 多入口不能在恢复期间写入旧 generation；恢复后任务暂停，危险权限/Remote 授权不自动恢复为开启。
5. 支持自动备份状态、失败重试、并发去重、待同步变更、缺失来源和 snapshot 选择。
6. 将全局已有会话与归档导入数据投影到“全部历史”，提供搜索、分页、来源和只读预览；预览不运行工具，继续需显式新建/绑定目标。
7. 如需导入用户旧归档，使用边界上的版本化解码与转换；不在生产 UI/Agent 保留 GM API 模拟层。未知或无法映射字段列出并拒绝无提示丢失。

现有加密导出继续作为单独格式。上游 archive v1 对 manifest 和 chunk 内容有严格约束；不能声称任意加密后的新格式可被旧 Client 直接读取。加密块互操作需版本协商或新增明确格式，不替换原协议而称完全兼容。

## 9. 设置字段与执行模式对齐

当前上游默认设置共 53 项。按域映射全部如下；对应数据继续集中在 `packages/contracts/src/settings.ts` 与现有设置服务。

| 域 | 上游字段 | 扩展对齐要求 |
| --- | --- | --- |
| Provider（7） | apiBase、apiKey、model、xlateModel、visionModel、contextWindow、maxTurns | 全局/站点继承、测试模型、运行预算；秘密只在受信任域 |
| 搜索（1） | searchApiKey | 多 Key、错误脱敏与连接状态 |
| Prompt/记忆/工具（6） | customSystemPrompt、siteCustomSystemPrompt、memoryRaw、siteMemoryRaw、globalToolsRaw、siteToolsRaw | 不丢作用域/优先级/编辑体验，使用既有 customization 服务 |
| 策略/恢复（7） | executionMode、fullAccessEnabled、domToolsEnabled、runJsEnabled、resumePending、crossTabAutoRun、reasoningBankEnabled | fullAccess 缺失；其余核对当前实际决策，不以开关同名判等 |
| 自动继续（4） | autoSteering、autoSteerOnComplete、autoSteerModel、autoSteerMax | 上限、模型 fallback、成功继续、用户抢占 |
| 历史/UI（5） | maxConversations、historyDisplayMode、settingsDensity、showUsageStats、compactTimeoutSec | 默认值、分页、保留上限、全局/站点设置适用范围 |
| 布局（3） | fabPos、panelPos、panelSize | 坐标/尺寸恢复和当前视口约束 |
| 快捷键/阅读（9） | shortcutKey、selTranslateKey、selHighlightKey、selNoteKey、shotKey、shotMode、hlColor、noteColor、hlEngine | 宿主冲突、IME、mark/Highlight、截图 source；长按开关见下一行 |
| 站点/长按（2） | siteOverrides、holdToExplainEnabled | holdToExplainEnabled 缺失；站点覆盖增加该字段，区分显式覆盖与继承 |
| 网络通道（1） | llmRequestMode | 扩展采用后台 fetch 是已知语义替代；不提供假 GM 选项，也不把页面 fetch 风险提示复制为真实状态 |
| Server（5） | serverUrl、serverAuthMode、serverUsername、serverPassword、serverToken | Bearer/UTF-8 Basic、连接代际、鉴权失败、设置内状态 |
| 备份（3） | driveAutoBackup、serverAutoBackup、driveBackupSecrets | 后两项尚无相应上游完整行为；核对秘密是否备份、恢复时怎样处理 |

`fullAccessEnabled` 的上游语义不是普通 autonomous 别名：只有 `surface=main`、`source=user`、非 read_only 时生效，并在后续部分确认策略之前直接允许。其恢复逻辑又会关闭 full access 与自动恢复等开关。

扩展应明确记录：哪些普通工具确认被替代，哪些 Chrome 权限/独立能力开关仍必须满足，Inline、子代理、翻译、Remote 是否适用。不得把新开关简单接到 `allowAll`，也不得悄悄保留不同确认行为却声称 100% 等价。建议保留运行来源约束，新增可撤销的主 Agent 执行授权；平台原生授权和 Server 自身审批仍独立。最终差异需形成具体验收行。

## 10. Server 与 Companion 对齐

### 10.1 `/tools` 基线复现与 T2 修复

最新 [上游 tools](../../web-assist-server/src/tools.ts) 的 `server_shell` metadata 为 `risk: CODE_EXEC`、`outputTrust: web`。T2 前扩展 [ServerToolRuntimeMetadataSchema](../apps/extension/src/features/server/types.ts) 不接受这两个值。

本轮基线用真实定义做只读 schema 校验：关闭 VPS 通过，开启 VPS 失败。[ServerClient.tools](../apps/extension/src/features/server/client.ts) 对非 401 异常返回 `[]`，所以 UI 可能显示 health 已连接，Agent 却失去整组 Server 工具。T2 已改为逐项解析，保留 6 个已支持工具，并把 `CODE_EXEC/web` 映射到本地 metadata；T7 再将 `server_shell` 接入受控 allowlist 和两阶段审批。详细实现与当前验证见 [alignment-execution.md](alignment-execution.md)。

要求：按工具解析/显式报告不支持的能力，保留已支持工具；将已知新类型映射进本地风险系统。Shell 接入后绑定审批 ID、commandHash、用户、连接代际、deadline，停止/超时用独立清理请求 deny；不得在响应丢失时自动重跑命令。此处仅制定适配方案，本轮不连接或执行任何 VPS 命令。

### 10.2 路由族与消费方

以下均相对配置的 `apiMount = basePath + /api`，不能硬编码部署前缀。

| 协议族 | 当前上游端点 | 扩展状态与目标 |
| --- | --- | --- |
| 健康/能力 | GET `/health`、`/health/live`、`/health/ready`、`/tools` | health/tools 已接；新增 liveness/readiness 区分与工具解析诊断 |
| 抓取 | POST `/fetch`、`/fetch-batch` | 已接；核对字节限制、批量部分失败、DNS/重定向、截断及取消 |
| 文件 | POST `/fs/read`、`/fs/write` | 已接；核对 path、编码、大小、根目录与错误结构 |
| TTS | POST `/tts/edge` | Agent 已接，选区朗读未共享该路径；覆盖音频/JSON 错误、超时和播放失败 |
| 配置 | POST `/config/dump`、`/config/load` | 已接；配置字段、秘密处理、站点覆盖和恢复权限重新核对 |
| 站点状态 | POST `/state/dump`、`/state/load` | 扩展未自动消费；需要用户可用的兼容导入/导出适配，不用“本地有数据库”略过 |
| 会话 | POST `/conversations/dump`、`/conversations/get`、`/conversations/search` | 扩展本地会话功能不等于这些服务行为；明确远端入口与本地投影、同步范围 |
| 归档块 | POST `/backups/chunks/check`、POST/GET `/backups/chunks/:hash` | 缺失；实现 hash/字节校验、缺块检查、重传与取消 |
| 归档快照 | POST/GET `/backups/snapshots`、GET `/backups/snapshots/:id` | 缺失；覆盖分页 cursor、限额、coverage、创建原子性与恢复 |
| VPS | POST `/vps/exec`、`/vps/approvals/:approvalId/approve`、`/vps/approvals/:approvalId/deny` | 缺失；遵守 Server capability 开关，完整审批生命周期 |
| Remote 客户端 | GET `/remote-control/clients`、POST `/remote-control/clients/disconnect`、POST `/remote-control/pull` | 既有 long-poll 实现；与最新身份/fingerprint、断开和重新授权协议差分 |
| Remote 任务 | POST `/remote-control/tasks`；GET `/remote-control/tasks/:taskId`；POST 同任务 `/accept`、`/event`、`/cancel` | 三 action：agent.run/agent.steer/tab.open_run；校验 claim、seq、终态、重连、取消竞态 |
| 运维/文档 | GET `/metrics`、`/openapi.json`、Scalar `/docs` | 无须每项暴露为 Agent 工具；Server 管理/诊断入口应正确区分鉴权与业务健康 |

静态路由提取器得到 35 条 GET/POST 路由；Scalar `/docs` 由插件注册，不能因未被正则提取就遗漏。最新上游没有 Remote Control WebSocket 路由；`apps/server/src/remote-control/socket.ts` 的 socket 是本仓库另一套实现，不能称上游现有能力。

### 10.3 Server 归属建议

推荐以 `../web-assist-server` 为 HTTP 协议与服务行为权威，扩展作为客户端完成对齐。`apps/server` 暂保留为现有独立实现并标记能力差异；是否后续同步升级或退出交付应单独决定，不在本轮删除。

另一方案是继续维护两套 Server 完整等价实现，但必须为每个路由运行同一契约与错误 fixture，长期成本更高。不能只测试 `apps/server` 后宣称已兼容最新独立 Server。

Companion 继续负责独立声明的本机文件、TTS、备份与动态工具；不能用它代替用户配置的远端 Server Shell、Server 备份或 Remote Control。

## 11. Chrome 原生增强清单

同步到 [upgrade.md](../upgrade.md)。优先复用现有模块：

| ID | 增强 | 当前状态 | 验收重点 |
| --- | --- | --- | --- |
| N01 | 完整 Tab/Window/Group 控制 | 基础已实现，跨窗口聚焦等待补 | 多窗口、消失 Tab、被浏览器拒绝、批量部分成功、任务重绑定 |
| N02 | 页面资源工作区 | 已有，待补 source map/目标覆盖与缺失原因 | DOM/响应区分，JS/CSS、frame/Worker、过期 body、体积上限、按片段读取 |
| N03 | 浏览器可信输入后端 | 元素路径已验证；Ctrl 坐标输入 fail-closed，能力待实现 | trusted 属性、实际效果、缩放/遮挡/frame、撤权、中断与禁止盲重试 |
| N04 | UI 单 root 完整收口 | 部分已有 | Settings/Overlay/焦点/继承、宿主压力 CSS、事件与选区互不干扰 |
| N05 | 全局持久 Agent 与恢复 | 已有 | 页面关闭/刷新、Worker 回收、租约失效、Outbox、未知副作用 |
| N06 | 原生截图/下载/通知/剪贴板/Cookie | 已有 | 真 Chrome API 行为、后台来源、权限限制、隐私和生命周期 |
| N07 | `userScripts` 自定义工具/Overlay | 已有 | 用户启用状态、异步完成消息、精确 document、撤销与 JS 不可通用撤销 |
| N08 | 统一归档与全局历史 | 新方案 | 跨站完整覆盖、事务恢复、附件去重、Server/Drive 互操作与权限恢复 |
| N09 | 朗读生命周期 | 多条既有路径待统一 | Server 与选区共用，停止/切换/失败；必要时使用合适 Offscreen 音频生命周期 |
| N10 | 书签/历史/恢复会话 | 可选后续增强 | 现有 bookmarks/history 是 optional，sessions 尚未声明；先能力协商，不阻塞基本对齐 |

不将“远程 JS 全权限”“任意页面永久修改”“后台永不终止”“所有源码可读”作为产品承诺。内部功能优先不等于 Chrome 平台限制消失。

## 12. 分阶段实施顺序

| 阶段 | 修改落点 | 完成条件 |
| --- | --- | --- |
| P0 基线与接入阻断 | audit/index/ledger、Oracle reader、server schema/client | 新路径统一；实际注册集合纳入 AGENT_STATUS；新 schema 不让一个工具拖垮全部；上游双次 hash 稳定 |
| P1 UI root 与身份 | content entry、PageAgentApp、platform/ui、SettingsShell、SafeMarkdown | 同页设置与内部浮层闭环，root-aware 焦点与事件、Secret 受信任编辑设计落地；共享场景浏览器差分通过 |
| P2 阅读与状态功能 | contracts/research/settings、research、agent-core、repositories | Reading Aid、Alt/Option 手势、两新增工具、状态 notebook、相关 UI 与持久化全部可用 |
| P3 Server 与归档 | server adapters、backup/drive、ServerView、全历史 UI | 七工具完整协商与 Shell fixture 审批已实现；chunk/snapshot 与 Server fixture 基础已验证，仍需 Server state/conversation、Drive/恢复锁与真实 TTS/Server 验证 |
| P4 原生交互增强 | browser-control、page-control、page-source | CDP 元素可信输入与跨窗口聚焦已有真实证据；Ctrl 坐标 click、源码覆盖/缺失状态、Overlay 准确撤销语义仍待收敛 |
| P5 当前上游逐项收敛 | 全部矩阵与 ledger、behavior/visual oracle | 57 工具、53 设置、全部 UI/Server/恢复项有证据；旧 verified 标签重新核定 |

P0 不应只修改 hash 使测试变绿。每次冻结基线同步 Client、Server、资产、测试与未提交变动；受影响区块回到未审阅，并保留差异说明。

## 13. 验收设计与完成门槛

### 13.1 行为 Oracle

在独立 Chromium profile 上分别运行冻结的上游与真实扩展，同一页面、Provider fixture、Server fixture、操作序列与时间控制。GM 适配只存在测试 harness；新增 `GM_getResourceText` 等声明需实现或准确模拟，不能依赖旧 supportedGmApis 清单通过。

比对模型请求、工具定义/调用/结果、消息与队列、活动/终态、页面副作用、存储和错误。对架构不同但用户效果等价的结果使用明确投影规则，禁止把无法解释的差异统一忽略。真实模型只做必要 smoke；确定性故障路径由 fixture 覆盖。

### 13.2 视觉 Oracle

同一 Chromium 版本、字体、DPR、viewport、主题和业务数据下采集上游/扩展对应 UI 状态。共享区域核对几何、computed style、交互与像素差；新增 Chrome 功能单独截图。原生文案差异仅通过显式白名单解释，不修改 Oracle 结构来掩盖控件缺失。

建议几何误差不超过 1 CSS px，像素变化比例不超过现有严格目标 0.1%，并明确 pixelmatch 色差阈值、抗锯齿处理和允许 mask。数值阈值不是业务豁免：少一个按钮、行为不同或错误状态缺失均失败。

### 13.3 必须有的异常场景

- 宿主 `*` / button/input reset、根字号 10/24/32px、RTL、dark、CSS 变量、transform/zoom、host 移除/重插。
- Shadow 内外焦点、Tab 循环、Escape、多层 modal、输入法、Selection、点击透传与宿主快捷键。
- stale snapshot、跨源 frame、页面刷新/关闭、Worker 被回收、重复消息、旧 lease 与迟到回调。
- Provider SSE EOF、错误 finish、空响应、401/429/5xx、取消、Judge 超时、最终保存失败。
- Server 关闭/开启 VPS、未知工具 metadata、旧版本 Server、账号/地址切换、Shell 过期/拒绝/响应丢失。
- 归档缺块、损坏 hash、超额、部分上传、并发恢复、存储失败、恢复前快照、旧写入者与暂停任务。
- debugger attach 失败/被撤销/DevTools 打开、输入部分执行、坐标变化、效果不确定。

### 13.4 最终检查与交付记录

实现阶段先做相应聚焦测试，最终完整对齐验收再运行：

```sh
rtk proxy pnpm audit:upstream
rtk proxy pnpm audit:upstream:index
rtk proxy pnpm audit:source-ledger
rtk proxy pnpm audit:repo
rtk proxy pnpm check
rtk proxy pnpm typecheck
rtk proxy pnpm test
rtk proxy pnpm build
rtk proxy pnpm test:e2e
```

针对最新独立 Server 另做客户端契约和真实本地实例验证，不能只跑本仓库 Server 测试。线上验证、部署和远程副作用不包含在本轮文档任务中。

每个验收项记录 ID、基线 hash、上游 symbol/行段、扩展路径、测试命令/结果、截图/trace（适用时）、已接受差异和日期。57 工具与 53 设置必须零漏项；UI 状态和服务路由使用各自分母。只有所有必需项闭环后，才可宣称该冻结基线下 100% 对齐。

测试结束清理临时 profile、服务进程、CDP lease、Offscreen document、临时下载与测试数据；保留正式验收证据和用户已有修改，不自动提交/推送。

## 14. 官方资料

以下页面本轮通过 AnySearch 在线提取核对；不将搜索摘要代替规范内容：

- [Chrome Tabs API](https://developer.chrome.com/docs/extensions/reference/api/tabs)：动作、权限、活动页截图与敏感页条件。
- [Chrome Scripting API](https://developer.chrome.com/docs/extensions/reference/api/scripting)：注入目标、frame/document、ISOLATED/MAIN、CSS。
- [Chrome Debugger API](https://developer.chrome.com/docs/extensions/reference/api/debugger)：受限 CDP 域、Input、target session、detach 生命周期。
- [MDN Event.isTrusted](https://developer.mozilla.org/en-US/docs/Web/API/Event/isTrusted)：浏览器产生事件、dispatchEvent、click 的区别。
- [MDN Using Shadow DOM](https://developer.mozilla.org/en-US/docs/Web/API/Web_components/Using_shadow_DOM)：样式封装、继承与 open root 可访问性。

本文优先于旧对齐文档中的版本、路径及整体完成声明；旧文件中的局部历史测试记录仍可作为线索，但不作为当前等价证明。
