> 存档说明：模拟角色独立体验原稿；综合裁决以仓库根目录三份评审为准。Paseo 会话 `73e49d46-821e-45bc-a6d9-0e6862371c68`，配置 provider/model `grok/cpa-grok-4.7`（别名，不证明网关后物理模型）。原始证据位于 `/tmp/web-assist-experience-20261026/`；仓内保留部分截图及下列链接所指证据。

# tech-a 体验报告

模拟角色：做过同类开源浏览器 Agent、按约 1000 star 维护者标准看安装、权限、模型、工具和恢复。不是现实履历，也不是整体验收。

## 身份与环境

| 项 | 值 |
| --- | --- |
| 代号 | tech-a |
| 日期 | 2026-10-26，记录时间约 2026-10-27 00:17–00:25 UTC |
| Provider / 模型 | Paseo grok / `cpa-grok-4.7`（别名，不是已核验的上游模型 ID） |
| Agent ID | `ag1.f733eba5082b435daa44b3489db88d63`（session `01a1787d-b656-7e73-88b7-3bb51e26480e`） |
| 源码（只读） | `/root/web-assist` `90e03212c24ed8473284ec8c70b3d5bac3924851`；`/root/web-assist-server` `7ad6548e6678b47423d71118936c59d99dd37b89` |
| 公网包 | 浏览器点击 `https://wa.example.test/install/` 的「下载 Chrome 扩展」，得到 `Web-Assist-0.81.2.zip`，1927990 字节，SHA256 `14b2b90bf8c7bb55a03345524ecee30ffb37efc907b94060d8d4ef65e8be5011`，与主 agent 事先记录一致 |
| 实际加载 | `--load-extension=/tmp/web-assist-experience-20261026/public-extension`，未改 manifest。扩展 ID `kleijicfmplgmlhegnnmbnhhajphknoe`，详情页版本 0.81.2、体积 6.4 MB |
| 运行时 | 单个 headless Chrome for Testing 155.0.8059.12，Playwright 1.61.0，独立 profile `/tmp/web-assist-experience-20261026/tech-a/browser-profile`。资源 `experience-tech-a`，session `s-16c5b0ec99a44ccaa7b6407a3cb8bf57`。未碰 main / managed-task |
| 安装辅助 | 命令行加载解压目录，不是用户在 `chrome://extensions` 点「加载已解压的扩展程序」。Headless 不证明原生 Side Panel 窗口 |

本地 `90e0321` 构建与公网包有 13 个文件不同（见 `public-package-comparison.json`）。本报告行为全部来自公网包。

推文原文未提供，不引用任何营销口号。官网安装页实际标题是「开始使用 — Web Assist」，首屏是「读网页、改文字、做任务。就在你正在看的页面旁。」并标明「开发版 · Chrome 138+ · 尚未上架扩展商店」。

## 三轮

### 第 1 轮：首次接触

1. 打开安装页，读到下载、SHA-256、解压后加载、`设置 → 模型`、以及「基础能力不附带模型订阅」。
2. 点击下载，校验字节与 SHA256 通过。
3. 打开 `chrome://extensions`：卡片名 Web Assist，描述 “Browser-level AI agent for informed users.”。详情页权限英文列表包括 debugger、所有网站读写、通知、剪贴板、下载、标签组。站点访问默认 “On all sites”。Allow User Scripts 默认关，说明 “may be unsafe”。开发者模式开关在 headless 截图里是关的，但扩展已由启动参数加载；这是安装辅助，不能写成用户手工打开了开发者模式。
4. 打开 `http://127.0.0.1:18797/`。FAB「打开 Web Assist」可点。面板出现空对话「新对话」、快捷项「总结当前页 / 提取要点 / 解释页面」、输入框和「Agent · 待机」。

证据：`tech-a/round-1/`。

### 第 2 轮：模型与一次真实任务

1. 选项页 `chrome-extension://kleijicfmplgmlhegnnmbnhhajphknoe/options.html` 无障碍树可读：v0.81.2，分类为概览、模型、Agent 与安全、交互、自定义扩展、任务、服务与备份。初始状态「模型 未配置 / 服务 未连接（可选）/ Google Drive 需连接」。
2. 在「API Base / API Key / 主模型」填入 README 公开的 OpenAI-compatible 测试配置。失焦后状态变为「所有更改已保存」「已配置 · 主模型」。API Key 框回读长度为 0（显示为已配置占位，不明文回显）。
3. 点「测试连接」。结果「连接成功（耗时 1020ms）」。
4. 回到练习页，发送：「只用三句话概括这个虚构活动的时间、地点和费用。不要调用会修改页面的工具。」约 20 秒内出现「成功 读取页面正文 · 1 次调用 · 8.7s」和三句摘要：10 月 30 日 19:00、二楼阅读室、免费且 10 月 29 日 18:00 截止。页面正文未被改写。

工具限制：`page.locator("body").ariaSnapshot()` 几乎只含宿主页面，不含 Shadow UI。按钮名能用 `getByRole` 点到。判断面板内容以截图为准，不以 body 文本为空当作未渲染。

证据：`tech-a/round-2/10-options.png` 至 `22-later.png` 及对应 aria。

### 第 3 轮：错误 key、停止、设置面

1. 把 API Key 改成公开前缀加无效后缀，再测连接。Alert 原文只有：「连接测试失败，请检查 API 地址、密钥和模型（HTTP 401 unauthorized（request_id req_adfaa8c3-3d74-4025-a695-ecf95a6256a6））」。该字符串不在 alert 里。它出现在「API Key」textbox 的当前值；旁边按钮是「显示 API Key」，对应密码框隐藏态。Playwright `ariaSnapshot` 会读出 password 的 value，这是工具快照，不是错误文案泄漏。详见下方撤回说明。
2. 随即把 key 填回公开测试值。
3. 打开「自定义扩展」：可见 Tools / Skills / 记忆等页签和空 JSON 占位，文案写明保存只替换对应类。底部文案：「当前浏览器未提供 Chrome User Scripts」。定时任务区：「暂无定时任务」。
4. 打开「服务与备份」：Server 地址、Server Token、Archive v5 目标（Google Drive / Web Assist Server）、Remote Control 开关、Drive OAuth 码、「连接 Google Drive」为 disabled、「立即备份」disabled。未填 Server，未点 OAuth。
5. 练习页另起一句长解释并点「停止当前任务」。刷新后面板显示同一句用户消息和「已停止」，状态点为「Agent · 已停止」，没有自动继续生成。

证据：`tech-a/round-3/`。

## 覆盖矩阵

| 区域 | 状态 |
| --- | --- |
| 官网安装、下载、SHA | 已点击 |
| 中文首页其余区块、英文、FAQ、隐私、条款、演示三场景 | 未验（只见安装页） |
| 扩展加载、版本、权限详情、User Scripts 开关 | 已点击（headless + 启动参数加载） |
| FAB、页面面板、快捷项、发送 | 已点击 |
| 模型配置、自动保存、连接成功、401 | 已点击 |
| 页面读正文并摘要 | 已点击 |
| 停止与刷新后保持停止 | 已点击 |
| Tools/Skills/记忆空表单 | 仅见，未保存 |
| Server / Drive / Archive 控件 | 仅见，未连接 |
| 原生 Side Panel 窗口、Mini HUD、选区翻译、CDP 点击、轨迹、监控 | 未验 |
| 油猴 0.83.0 | 未验。脚本 URL 可访问，但没有真实装入 Tampermonkey |
| Companion | 未验。设置滚动区没有单独的 Companion 连接按钮；安装脚本源码只写 macOS 路径。未在 Linux 上执行安装 |
| 真实 Google 账号、生产 Server、VPS | 未验，无权限 |

## 好处

- 安装页把版本、体积、SHA-256、解压加载和「自备模型」写在同一条路径上，下载文件与页面哈希一致。
- 公网包在 headless 下能注入练习页，空状态、读页面、三句摘要和停止都走得通。
- 连接成功与 HTTP 401 都有明确状态，不是静默失败。
- Key 正常保存后输入框不回显；Drive 连接和立即备份在未就绪时禁用。
- 用户停止后刷新仍显示「已停止」，这次没有自动重放。

## 问题

### 撤回：401 错误文案并未带上 API Key

原先把「无障碍树里出现 key」写成错误展示泄密。复核 `round-3/01-bad-key.aria.txt` 后撤回。

- alert 节点只有：`连接测试失败，请检查 API 地址、密钥和模型（HTTP 401 unauthorized（request_id req_adfaa8c3-3d74-4025-a695-ecf95a6256a6））`。不含 key。
- key 只在 `textbox "API Key"` 的 `text` 下，也就是用户刚输入、框里还留着的值。同一节点有按钮「显示 API Key」。`SecretInput` 在未按显示时使用 `type="password"`，按下后按钮会变成「隐藏 API Key」。因此当时是密码框。
- Playwright `ariaSnapshot` 会把 password value 读出来。工具快照应自行遮蔽，不能把这次读取当成产品把 key 写进错误文本。

### 1. 首次页面面板没有把「连接模型」放在可发现的下一步

- 严重度：低。空面板可以直接输入，官网却写「设置 → 模型」。第 1 轮截图没有「连接模型」按钮；第 2 轮打开后直接是输入框。选项页本身有完整表单。
- 复现：未配置时点 FAB。可见快捷项和输入框，工作台打开的是会话/摘录/任务，不是模型设置。
- 预期：未配置时主按钮进入模型表单。实际：模型表单在扩展选项页，页面工作台不承载它。
- 建议：空状态放一个「打开模型设置」。这是发现性，不是功能缺失。
- 成本：小。

### 2. 详情页权限清单短于 manifest

- 严重度：低，且可能是 Chrome 详情页的展示取舍，不单独当成分发包缺权限。
- 复现：扩展详情只列出 debugger、全站数据、通知、剪贴板、下载、标签组。manifest 还有 cookies、tabs、storage、userScripts、webRequest 等。User Scripts 另有独立开关且默认关闭。
- 预期：安装前能读到与 manifest 同范围的说明。实际：Chrome UI 压缩了列表；官网安装页有进一步说明，但本轮未逐条对照。
- 建议：在安装页用中文列全固定权限和可选权限。不要为了「对齐 Chrome 卡片」改 manifest。
- 成本：小。

## 取舍

Headless 和 `--load-extension` 能验证公网包、权限页和页面内 UI，不能代替用户手工加载或原生侧栏。因此侧栏、应用菜单固定、快捷键冲突都标未验，不记成缺陷。

Companion 只在源码里确认安装器是 macOS 路径。Linux 上没看到连接失败对话框，不能写成「Linux 安装崩溃」。

401 文案本身是好的诊断，且不包含 key。密码框里仍留着刚输入的值，这是输入框状态；`ariaSnapshot` 读出该值不能算错误文案泄密。

## 未验证

油猴真实安装、Server 健康检查、Archive 导入导出、Drive OAuth、Companion、CDP 操作、Mini HUD、原生 Side Panel、搜索 key、三种协议切换、英文官网、隐私页。没有把这些写成通过或失败。

## 收尾

体验结束时关闭了本任务的 headless context，并 release `experience-tech-a`。profile 目录保留给证据，不删除截图。
