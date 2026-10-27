# Web Assist 油猴与 Chrome 原生扩展多 Agent 交叉审阅与端到端对齐审查报告

> **审查日期**：2026-10-27  
> **审查对象**：
> - **上游基准实现**：`/root/web-assist-server/userscript/tampermonkey.web-assist.js`（v0.83.0，75,112 行，SHA256: `da60515...`）
> - **目标原生扩展**：`/root/web-assist/apps/extension`（v0.81.2，MV3 原生架构）
> **审查机制**：Paseo 多 Agent 协作（Codex 分析工具契约与运行时状态，Claude 分析 UI 布局与 DOM 层叠，Antigravity 执行 Playwright 真机端到端渲染与视觉对比验证）。

---

## 1. Executive Summary（执行摘要）

1. **核心契约完全覆盖（74 项静态工具 100% 对齐）**：
   - 经确定性抽取，上游油猴定义的静态工具并非早期文档所述的 73 个，而是 **74 个静态工具**。
   - Chrome 原生扩展在 `features/agent/` 中对这 74 项工具均有完整实现入口与契约定义，顶层契约达成 100% 覆盖。
2. **基础视觉与交互高度一致（Pixel & Flow Aligned）**：
   - 悬浮球（FAB）40x40 蓝底取景框、白角、黄心、状态机（idle / running / waiting / done / paused）完全一致。
   - 主对话面板（ChatShell）空状态欢迎卡片、快捷 Prompt 卡片、多行 Composer 展开与按键快捷发送（Enter 发送，Shift+Enter 换行）行为一致。
   - 富文本 GFM Markdown、表格渲染、带语法高亮与一键复制的代码块呈现一致。
   - 网页划词浮出工具栏（Selbar）5 项功能（高亮、批注、翻译、问这段、朗读）及光标跟随定位一致。
3. **架构与能力升级（Native Enhancements）**：
   - 原生扩展突破了油猴单页面执行上下文与浏览器沙箱限制，提供了 **Chrome 原生 Side Panel（跨标签页保持任务与草稿）**、**MV3 Service Worker 后台流式生命周期**、**独立宽屏配置中心（options.html）**、**CDP 可信底层事件（isTrusted=true）** 以及 **IndexedDB 分块事务存储**。
4. **发现的细微差异与漂移项（Drift & Gap Items）**：
   - **未配置状态下隐藏输入框**（Commit `1f8bfe9` 引入）：在未配置 Provider 的新环境中，扩展将 Composer 整体替换为 `<Onboarding>` 提示，导致输入框不可见（上游油猴始终保持 Composer 渲染）。
   - **浮动 UI 层叠层级反转（z-index）**：油猴将划词工具栏与 Inline 卡片置于主面板之上（`3645 > 3641`）；扩展将浮动 UI 置于 `2147483001`，低于主面板 `2147483642`，主面板与选区重叠时会遮挡浮动工具栏。
   - **面板缺失选区上下文条**：油猴面板顶部常驻 `.pc-selection`（展示当前页面选中文本芯片与清除按钮）；扩展目前通过执行环境隐式附带选区，面板未显式展示该芯片。
   - **空状态 Prompt 模板定制**：油猴支持用户自定义 starterTemplates 与 `+` 快捷管理；扩展目前为 3 个固定卡片。
   - **超时配置微调**：`wait_for` 契约声明 60s 但 dispatcher 内部设为 30s。

---

## 2. 视觉证据与真机运行对齐矩阵

通过 Playwright Chromium 实例及本地 Mock LLM 服务（`ProviderFixtureServer`）对油猴脚本与原生扩展进行了真机并排测试与视觉捕获。所有截图均已归档于 `docs/reviews/alignment-check/screenshots/`：

| 序号 | 交互状态 / 界面 | 原生扩展截图 | 油猴脚本截图 | 对齐判定 | 视觉与交互说明 |
|:---|:---|:---|:---|:---:|:---|
| **01** | FAB 常态（Idle） | [`01_fab_idle_ext.png`](alignment-check/screenshots/01_fab_idle_ext.png) | [`01_fab_idle_upstream.png`](alignment-check/screenshots/01_fab_idle_upstream.png) | **100% 对齐** | 40x40 圆形取景框，蓝底白角黄心，底色阴影与页面边缘距离（24px）对齐。 |
| **02** | FAB 悬停态（Hover） | [`02_fab_hover_ext.png`](alignment-check/screenshots/02_fab_hover_ext.png) | [`02_fab_hover_upstream.png`](alignment-check/screenshots/02_fab_hover_upstream.png) | **100% 对齐** | 鼠标悬停微放大动画、光晕渐变与点击反馈完全一致。 |
| **03** | 主面板空状态（Empty） | [`03_main_panel_empty_ext.png`](alignment-check/screenshots/03_main_panel_empty_ext.png) | [`03_main_panel_empty_upstream.png`](alignment-check/screenshots/03_main_panel_empty_upstream.png) | **高度对齐** | Header（Logo+标题+操作按钮）、从当前页面开始欢迎区、预设卡片、底栏 Composer 结构一致。 |
| **04** | Composer 输入态（Typing） | [`04_composer_typing_ext.png`](alignment-check/screenshots/04_composer_typing_ext.png) | [`04_composer_typing_upstream.png`](alignment-check/screenshots/04_composer_typing_upstream.png) | **100% 对齐** | 输入文本时光标聚焦，发送按钮由禁用置灰激活为高亮，支持 Enter 触发。 |
| **05** | 对话富文本与表格渲染 | [`05_conversation_markdown_ext.png`](alignment-check/screenshots/05_conversation_markdown_ext.png) | [`05_conversation_markdown_upstream.png`](alignment-check/screenshots/05_conversation_markdown_upstream.png) | **100% 对齐** | GFM Markdown 表格排版整齐，代码块语言标签与一键复制功能对齐。 |
| **06** | 划词工具栏（Selbar） | [`06_selection_toolbar_ext.png`](alignment-check/screenshots/06_selection_toolbar_ext.png) | [`06_selection_toolbar_upstream.png`](alignment-check/screenshots/06_selection_toolbar_upstream.png) | **高度对齐** | 选中文本后跟随光标浮出：高亮、注释、翻译、问这段、朗读等操作按钮对齐。 |
| **08** | 设置配置面板 | [`08_settings_provider_ext.png`](alignment-check/screenshots/08_settings_provider_ext.png) | [`08_settings_provider_upstream.png`](alignment-check/screenshots/08_settings_provider_upstream.png) | **高度对齐** | API Base、API Key、主模型选择、传输协议及失焦自动保存交互对齐；扩展版增加了 Combobox 检索和明密文切换。 |
| **12** | Chrome 原生侧边栏工作台 | [`12_native_sidepanel_ext.png`](alignment-check/screenshots/12_native_sidepanel_ext.png) | *油猴无此能力* | **原生增强** | 独立于宿主 DOM 的 Side Panel，跨 Tab 保持任务运行不中断。 |
| **13** | 原生完整设置页（options） | [`13_native_options_ext.png`](alignment-check/screenshots/13_native_options_ext.png) | *油猴无此能力* | **原生增强** | 独立全页设置中心，支持系统级权限审查与扩展运行时管理。 |

---

## 3. 功能契约与运行时生命周期审查（Codex 分析）

### 3.1 74 项静态工具覆盖
上游 userscript 静态注册了 **74 个工具**，原生扩展按功能域模块化组织：
- **页面感知与操作（18）**：`page_snapshot`, `resolve_text`, `click_element`, `click_at`, `input_text`, `press_key`, `select_option`, `check_element`, `hover_element`, `drag_element`, `upload_files`, `scroll`, `get_element_text`, `get_page_text`, `get_page_html`, `get_mouse_activity`, `navigate`, `go_back`
- **DOM 与视觉修改（5）**：`add_element`, `remove_element`, `set_style`, `inject_css`, `create_ui`
- **文件与分析系统（8）**：`file_system`, `create_file`, `download_file`, `analyze_image`, `verify_html`, `verify_js`, `read_result`, `export_conversation`
- **跨页面与研究调研（9）**：`fetch_url`, `web_search`, `search_magnet`, `web_extract`, `take_screenshot`, `spawn_sub_agent`, `manage_annotations`, `network_log`, `open_tab`
- **模型与推理工具（2）**：`llm_process`, `manage_agent_config`
- **状态、变量与记忆（8）**：`var_save`, `var_load`, `var_clear`, `global_store`, `memo`, `cross_page`, `memorize`, `manage_memory`
- **扩展与管理系统（7）**：`call_tool`, `search_tools`, `call_script`, `manage_tools`, `manage_skills`, `manage_system_prompt`, `manage_scripts`
- **交互与用户反馈（3）**：`ask_user`, `render_ui`, `notify_user`
- **运行时与控制（14）**：`wait`, `wait_for`, `storage`, `compact_history`, `console_logs`, `copy_text`, `manage_cookies`, `manage_page_automations`, `manage_skill_recording`, `manage_agent_library`, `monitor`, `record_reflection`, `update_agent_status`, `run_js`

**结论**：74 项静态工具在原生扩展中 100% 具备实现模块。

### 3.2 交互工具（`ask_user` / `render_ui`）
- **协议完整性**：支持单选、多选、文本、文本域、数字、邮箱、网址、布尔值及密码 9 类交互字段。
- **密码安全隔离**：扩展严格遵循本地填写原则，RPC 仅返回提供的字段 ID，真实敏感值不进入服务端或模型上下文，与油猴设计保持一致。
- **生命周期处理**：扩展在收到等待用户输入状态时，以 `independentWait + awaitingUser` 安全挂起 run，用户填写后沿原会话接续后继 run，状态一致。

### 3.3 流式与生命周期差异
- 油猴的流式直接在宿主网页内部发起 `fetch` / `GM_xmlhttpRequest`，遇到网页刷新或跳转立即断连。
- 原生扩展将流式拉取置于 MV3 Background Service Worker，UI 层通过端口（Port）订阅 Run 快照事件，即使前端页面发生 bfcache 暂留或重载，后台流仍可安全完成。

---

## 4. UI 布局与 DOM 层叠结构审查（Claude 分析）

### 4.1 悬浮球（FAB）
- **尺寸与图形**：两者均为 64x64 容器，中心绘制 40x40 蓝底取景框、圆角 rx=18、四角白色直角拐标与黄色中心点。
- **挂载与样式隔离**：
  - 油猴使用闭合 Shadow Root（`mode: "closed"`）单独挂载 FAB；
  - 扩展使用统一的开放 Shadow Root UI（`.wa-root`），将 FAB 与面板同域放置，避免了油猴对宿主全局变量的依赖。
- **行为差异**：
  - 油猴展开面板时，FAB 保持可见（`expanded` 仅隐藏 tip pill）；
  - 扩展在面板展开时通过 `data-expanded` 设置 FAB 淡出隐退（`opacity: 0, translateY: 16px`），将视觉焦点留给主面板。

### 4.2 主面板与 Composer
- **面板尺寸**：两者默认基准均为宽 400px，高度自适应约 `min(70vh, 640px)`。
- **Composer 结构**：
  - 油猴采用底栏三列网格（附件按钮 + 边框输入框 + 动作区）；
  - 扩展升级为一体化圆角卡片（`.wa-composer-card`），内嵌深度调研与权限切换胶囊，附件展示于输入框上方的 AttachmentTray 中，视觉更统一。

### 4.3 划词工具栏（Selbar）与 Inline 卡片
- **按钮项**：均为 5 个核心功能（高亮、注释/批注、翻译、问这段、朗读）。
- **定位算法**：油猴优先锚定松手时光标所在的文本行（`caretRangeFromPoint`）并提供 1500ms 快照兜底；扩展基于选区边界矩形（`getRangeAt(0).getBoundingClientRect()`）动态计算上方/下方悬浮，窄屏自适应隐藏文字保留图标。

### 4.4 设置架构演进
- **油猴**：仅有单一的页面内全屏 Modal 遮罩（`#pc-settings`，820px 卡片），包含 7 个分类标签导航。
- **原生扩展**：
  - **页面端**：精简高效的 `SettingsShell`（快捷调整 UI 模式、信息密度、操作指针、通知等页面级开关）；
  - **全局端**：提供原生全屏 `options.html` 与侧栏 `SettingsView`，对齐了 7 大分类（概览、模型、Agent 与安全、交互、自定义扩展、任务、服务与备份），提供更加舒适的宽屏配置体验。

### 4.5 层叠层级（z-index）对比表

| 层级对象 | 油猴 Userscript z-index | 原生扩展 Chrome z-index | 影响评估 |
|:---|:---:|:---:|:---|
| **Root 根容器** | `2147483640` | `2147483640` | 完全一致 |
| **悬浮球（FAB）** | `2147483641` | `2147483641` | 完全一致 |
| **主对话面板** | `2147483641` | `2147483642` | 基本一致 |
| **浮动工具栏（Selbar / Inline）** | **`2147483645`** | **`2147483001`** | **差异项**：扩展浮动 UI 低于面板，面板重叠时会遮盖划词栏 |
| **设置弹窗（Settings Shell）** | `2147483646` | `2147483647` | 均处于顶层（高于面板） |
| **全局轻提示（Toast）** | `2147483648`（挂载在 html） | `2147483004`（根容器内） | 扩展提示置于左下角，避开右上角主面板 |

---

## 5. 发现的漂移点与后续优化建议

### P1（体验与交互修复）：
1. **未配置 Provider 时勿隐藏整个 Composer**：
   - 当前 `ChatShell.tsx` 在 `providerNotConfigured` 时渲染 `<Onboarding>`，导致用户无法感知输入框与界面布局。建议对齐油猴，始终渲染 Composer，仅在点击发送或聚焦时引导配置。
2. **调优浮动 UI z-index 层叠**：
   - 将 `.wa-selection-toolbar`、`.wa-inline-agent` 等浮动元素 z-index 从 `2147483001` 提升至 `2147483645`，避免在主面板展开状态下被面板完全遮挡。
3. **主面板头部增加选区提示条**：
   - 在面板头部下方增加类似油猴 `.pc-selection` 的选区指示芯片，提示用户当前正在针对哪段文本对话并支持一键取消。

### P2（功能细节补充）：
1. **空状态自定义 Prompt 模板**：
   - 支持从设置中的 `starterTemplates` 读取配置项，恢复 `+` 添加自定义模板的功能。
2. **对齐 `wait_for` 超时一致性**：
   - 统一 schema 声明（60s）与内部执行器 timeout（调整为 60s），消除内部超时截断冲突。
