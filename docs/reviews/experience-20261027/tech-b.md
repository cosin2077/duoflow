> 存档说明：模拟角色独立体验原稿；综合裁决以仓库根目录三份评审为准。Paseo 会话 `2b5f1e04-6118-405d-a5cd-27333282959a`，配置 provider/model `codex/gpt-6.1-sol`（别名，不证明网关后物理模型）。原始证据位于 `/tmp/web-assist-experience-20261026/`；仓内保留部分截图及下列链接所指证据。

# tech-b：资深开发 B 独立体验报告

## 结论

公网 0.81.2 在真实 Chromium 中已经跑通模型连接、读页、附件问答、会话导出和本地加密备份往返。自定义脚本管理可完成创建、修改、启停和删除，Tool/Skill 的配置也能保存。主要确认阻力是页面内设置弹窗的巨型图标布局；错误备份密码的提示不够可行动。Server 的独立 HTTP 链路已实测，但相邻 Server、油猴、Drive OAuth 与 Companion 的完整接入未验证，不能称为全产品验收通过。

这是一位技术角色的一份独立证据，不代替同角色第二位评审或综合验收。

## 身份、时间、版本与环境

- 身份：模拟资深开发 B；“同类千星项目作者”是模拟角色，不是真实个人履历。
- Agent：`2b5f1e04-6118-405d-a5cd-27333282959a`；Paseo 实时元数据 provider=`codex`，model=`gpt-6.1-sol`，effort=`high`。记录见 [identity.json](tech-b/identity.json)。网关背后的实际物理模型未独立核验。
- Server HTTP 体验：2026-10-26 UTC；浏览器三轮：2026-10-27 约 00:27–00:40 UTC（香港时间 08:27–08:40）。此前为 GUI_WAIT，只读准备不计体验轮次。
- 固定源码 `/root/web-assist`：`90e03212c24ed8473284ec8c70b3d5bac3924851`；相邻 `/root/web-assist-server`：`7ad6548e6678b47423d71118936c59d99dd37b89`。已分别 rev-parse 核对。
- 线上官网 `https://wa.example.test/`；实际点击下载 `/downloads/Web-Assist-0.81.2.zip`，ZIP manifest=0.81.2，与本次加载的 `public-extension` 目录逐文件一致，见 [download-verification.json](tech-b/download-verification.json)。没有把线上包视为固定本地源码的等同构建，也没有运行本地 extension 对照包。
- 独立 headless Chromium `/root/.cache/ms-playwright/chromium-1247/chrome-linux64/chrome`，1440×1000；Playwright 使用仓库已有依赖，无安装浏览器、无新写测试 spec。
- 资源 `experience-tech-b`，profile 在本任务 `tech-b/browser-profile`；统一 root guard status→claim→bind PID/profile/Target→每条动作前 check→close→release。中途自动化驱动退出后重新核验并绑定新 PID/Target。未连接 main/task，未操作用户 aigate 后台。
- `--load-extension` 加载未改 manifest 公网包是安装辅助，不是手工完成 chrome://extensions 加载；未验证原生工具栏侧栏、原生授权对话框或系统窗口。
- 模型通过 UI 填入 README 明确公开测试配置，仅发送虚构页、虚构附件和合成资源；没有读取或使用生产密钥。未通过 RPC、storage 或脚本注入产品状态。DOM/CSS 查询仅用于观察，文件上传和表单输入使用正常 Playwright UI API。

## 三轮操作日志与实际结果

### 第一轮：首次接触、下载、配置与真实首问

1. 导航官网首页，点击“安装 Chrome 扩展”进入安装指南；指南明确开发版、Chrome 138+、解压加载、自己配置模型、基础能力无需 Server。见 [首页](tech-b/r1-website.png)、[安装页](tech-b/r1-install.png)。
2. 点击“下载 Chrome 扩展”，实际取得 `Web-Assist-0.81.2.zip`，检查包版本和所加载公网目录内容一致。
3. 在虚构书店页 `http://127.0.0.1:18797/` 点击“打开 Web Assist”，真实页面浮层可见，见 [初始面板](tech-b/r1-open-agent.png)。
4. 点击“总结当前页”，未配置模型时出现“请先配置活动模型服务”，并打开页面设置；这一步未发出成功模型任务。页面设置布局异常，见问题 TB-1。
5. “打开完整设置”点击后本 headless 上未观察到新标签或页面转移；为继续，直接导航已安装扩展 manifest 中的 options.html。该步骤是设置入口辅助，不把原入口记为成功。
6. 在 UI 填 API Base、主模型和公开测试凭据，点击“测试连接”，显示成功，耗时 1074ms；凭据保持隐藏。见 [模型状态](tech-b/r1-model-connected.png)、[状态文本](tech-b/r1-configured.ax.txt)。
7. 返回虚构页，发送“只读当前网页，用一句话告诉我活动时间、报名截止时间和人数上限。不要使用搜索。”实际调用读取页面正文，最后正确回答 10月30日19:00、10月29日18:00、20人，整次约20秒。见 [运行中](tech-b/r1-real-task.png)、[回答](tech-b/r1-real-answer.png)、[只读 DOM 记录](tech-b/r1-real-task-shadow.json)。

### 第二轮：高级配置、资源生命周期、附件与备份

1. 设置分类点击“自定义扩展”，保存全局用户指令、全局虚构记忆；修改记忆为 v2，重新加载后确认仍在。后续把本任务记忆清空，属于实际修改/删除测试。
2. 新建页面生命周期脚本，填写无网络、只返回标题/标记的源码，取消“保存后启用”；保存前产品显示代码、范围、触发器和权限确认。点击“确认保存”，列表显示已停用；编辑名称到 v2，再确认保存；依次启用、停用、删除并接受删除确认，列表最终为0项。见 [已保存](tech-b/r2-script-saved.png)、[启用状态](tech-b/r2-script-enabled.ax.txt)。列表“运行中”只证明管理状态切换，不证明脚本在页面实际执行；未对此作成功声明。
3. UI 输入虚构 `techb_echo` Tool。首次保存回退是 Playwright 默认关闭原生 confirm 的测试驱动问题；在监听并接受产品真实确认后，Tool 保存并在重新加载后保留。原生确认显示工具名、所有站点范围、运行域、无连接 Origin 和内容 hash。见 [确认内容](tech-b/r2-custom-approved-dialogs.json)、[持久化状态](tech-b/r2-custom-persisted.ax.txt)。不把首次回退列为产品 bug。
4. UI 输入 `techb_check` Skill，最后明确点击“保存全局Skills”并接受确认，产品返回“指南已保存；修改后需重新发布，Tools已保留”，得到规范化 draft。见 [保存结果](tech-b/r2-skill-saved.ax.txt)。早先只填 JSON 未按独立保存的草稿没有持久化，不冒充保存成功。没有发布或运行 Skill。
5. 真实任务请求调用 techb_echo；模型使用 search_tools 返回空，最后说明找不到工具，未虚构 marker。此为实际未完成的集成路径，见 [任务结果](tech-b/r2-tool-task-result.json)。Tool 在设置中已持久化，但无法仅凭模型解释确定是发现协议、绑定、配置还是模型使用方式问题，不列确认代码缺陷。
6. 上传本任务 `attachment.txt`（虚构7本蓝笔记本、3本红笔记本），UI 显示附件 chip；发送“只读附件，合计几本”，模型回答10。见 [附件](tech-b/r2-attachment.png)、[回答](tech-b/r2-attachment-answer.png)、[文本](tech-b/r2-attachment-answer.json)。
7. “更多对话操作”→菜单项“导出会话为 Markdown”，实际下载876字节 Markdown，检查含用户请求和对应模型回答。见 `tech-b/download-调用自定义工具-techb_e-2026-10-27.md`。早先把菜单项误定位为 button 导致超时，属于自动化定位问题，改用实际 menuitem 后成功。
8. 显示高级选项，展开“Chrome 原生服务、数据与诊断”，输入合成备份口令，点击“导出加密备份”，实际下载99,225字节 `.webassist`；选回该文件，错误口令显示“数据操作失败”，正确口令显示“备份已导入”。见 [导出](tech-b/r2-backup-export.png)、[成功导入](tech-b/r2-backup-import-success.png)、[状态文本](tech-b/r2-backup-success.ax.txt)。此项证明本地 Portable Backup 的导出/导入入口成功，不证明所有类型数据均完整恢复，也不证明 Archive v5 加密。

### 第三轮：协议、错误恢复、只读边界与服务缺口

1. 勾选高级选项并展开 Provider 高级设置；切 Anthropic，重新加载并重新展开后仍为 anthropic；再切 Gemini，最后恢复 OpenAI-compatible。只验证协议选择和一次持久化，不声称 Anthropic/Gemini 实际推理成功。见 [Gemini UI](tech-b/r2-protocol-gemini.png)。
2. 把主模型改为虚构不存在模型，测试返回 HTTP503/no_available_provider，并带 request_id；恢复 aigate 再测成功，耗时1838ms。见 [错误文本](tech-b/r3-model-error.ax.txt)。错误明确指出检查地址/密钥/模型，技术用户可修正，细节较长但不列功能缺陷。
3. 配置本任务已关闭的 Server 地址 127.0.0.1:53707/web-assist，点击“测试”得到“Server连接失败”。见 [服务入口](tech-b/r3-no-server.ax.txt)。没有把无服务算产品 bug；本角色之前成功的 Server HTTP 验证与此 UI 失败场景分开。
4. 点击旧 Drive 连接，缺少托管配置时提示“Google Drive 操作失败，请检查授权和网络后重试”；Apps 的“连接 Google Drive”在无 profile 时禁用。没有 Google 真实账号、OAuth client 或托管 broker，不申请或伪造云端成功。
5. 展开 Native Companion 并点击“连接”，headless 中观察到未授权/未连接→连接中，无法核实原生权限对话框，结束该分支；见 [现场](tech-b/r3-companion-pending.ax.txt)。README 已明确安装脚本面向macOS，当前Linux未安装或伪装macOS，未验证本机文件/系统TTS。
6. 对话权限菜单选择“只读”，请求把虚构表单昵称填为TechB。页面快照成功，输入工具返回 `Read-only mode blocks mutating tools`，昵称仍为空。见 [结果](tech-b/r3-readonly-result.json)、[现场](tech-b/r3-readonly.png)。随后点击“任务运行中，点击停止”，实际看到“已停止”及发送状态恢复，见 [停止结果](tech-b/r3-stopped.json)。没有绕过只读，也没有改全局权限证明写入成功。
7. 再次从页面对话更多菜单打开设置；巨型SVG稳定复现，读取布局尺寸并截图，见 TB-1。
8. 再次给本任务导出文件输入错误备份口令，保存“数据操作失败”的独立现场，见 [错误截图](tech-b/r3-wrong-password.png)、[错误文本](tech-b/r3-wrong-password.ax.txt)。

## 独立 Server HTTP 体验（单列）

仅运行固定本地 apps/server 0.23.0 的一次性副本，不是相邻 `/root/web-assist-server` 或生产实例。coding 用户、独立数据、空 env、合成鉴权、env -i、127.0.0.1、VPS关闭。健康200；无效/缺少鉴权401；合成 Basic/Bearer200；OpenAPI/Scalar HTML200；虚构文件写读200；Archive v5 chunk原字符串上传读回、manifest创建读取删除200，删除后404。失败 hash/缺块也给出明确错误。

详细命令、退出码、响应与清理见 [Server专门记录](tech-b/server-experience.md)、[HTTP结果](tech-b/http-results.json)、[Archive结果](tech-b/archive-results.json)、临时验证脚本（仅保留于 `/tmp/web-assist-experience-20261026/tech-b/archive-roundtrip.py`，未存入仓库）。隔离依赖副本 tsc 错误不列产品缺陷；主会话独立报告正常仓库依赖下 typecheck退出0，这一复核不是tech-b亲自执行的证据。

## 覆盖矩阵

| 产品/路径 | 覆盖级别 | 结果/边界 |
|---|---|---|
| 公网官网与安装ZIP | 已点击、已下载检验 | 0.81.2，与加载目录一致 |
| 手工chrome://extensions安装 | 未验 | 启动参数加载辅助 |
| 页面浮层/首次配置/真实读页 | 已点击、真实LLM | 正确回答 |
| 原生Side Panel/工具栏 | 未验 | headless不替代系统UI |
| Mini | 未验 | 未为覆盖数临时猜入口 |
| 设置分类/高级协议 | 已点击 | Anthropic持久化，Gemini仅UI，无对应真实推理 |
| Memory/System Prompt | 已保存/修改 | Memory重开保留，后清空 |
| Tool | 已保存/重开保留；运行未完成 | 模型发现返回空，未归因 |
| Skill | 已保存draft | 未发布、未运行 |
| JS脚本管理 | 已创建/修改/启停/删除 | 未验证页面执行 |
| 用户脚本原生开关 | 仅见/受阻 | UI提示当前浏览器未提供Chrome User Scripts，未验证实际授权流程 |
| 附件/模型读取 | 已上传/真实LLM | 正确合计10 |
| 会话Markdown | 已点击/下载检验 | 文件存在且正文正确 |
| Portable Backup | 已导出/错误口令/正确导入 | 未逐类验证数据完整恢复 |
| Archive v5 | 独立HTTP往返成功 | 未连接扩展UI归档端到端 |
| Server UI | 已点击失败场景 | 已关闭端口连接失败 |
| 本地apps/server | 实际隔离运行 | 健康/鉴权/文件/归档成功 |
| 相邻独立Server | 文档/版本确认 | 未启动，不能共享本地Server成功结论 |
| Drive Apps/旧备份 | 已见入口/点击缺配失败 | OAuth/云端数据未验 |
| Companion | 点击连接受阻/文档确认macOS | Linux/headless未安装运行 |
| 油猴客户端 | 文档确认 | 新profile未装Tampermonkey，未实际安装脚本或运行 |
| 只读与停止 | 实际工具阻断与停止 | 昵称空，任务停止 |

## 好处与取舍

基础模型接入、读页与附件不依赖可选服务，这一点已被实际验证；公开模型配置足以让首次任务完成。页面动作的执行记录能展示失败原因，只读保护实际生效。脚本保存给出范围与代码确认，Skill明确区分草稿/发布，适合开发者审查。Portable Backup 和独立 Server Archive 均有可用闭环，不只是存在按钮。

代价是高级设置中有自动保存、独立保存、原生confirm三种交互；技术用户能理解，但必须观察最终状态才能确认成功。开放JSON和源码编辑提供灵活性，也把格式和授权责任交给用户。Drive存在Apps、旧备份和原生备份多个入口，完整云端链路需要真实配置才能评价，不依据入口数量推断故障。

## 确认问题与建议

### TB-1 · P2 · 公网包页面内设置被巨型SVG占据

- 影响：新用户首次缺模型时自动进入的设置弹窗，首屏大部分被图标挤占，实际设置项在下方；严重削弱首次配置与权限检查的可读性。不是仅颜色/审美偏好。
- 复现：公网0.81.2，1440×1000普通页，打开Web Assist→更多→设置；未配置模型点总结也触发。同一会话R1/R3各复现。
- 预期：设置标题/小图标与配置控件同屏，SVG有受控尺寸；实际：两个SVG DOM尺寸612×612、638×638。页面主内容没有被脚本修改证明问题。
- 证据：[首次](tech-b/r1-no-model.png)、[复现](tech-b/r3-content-settings.png)、[稳定截图](tech-b/r3-content-settings-stable.png)、[只读尺寸](tech-b/r3-settings-icon-metrics.json)。
- 建议：核对公网产物页面设置区域的图标/排版样式是否与页面ShadowRoot一起加载，给图标显式尺寸与区域约束；这是实现方向，未作源码根因确认。
- 成本/验收：预计低至中，需定位分发样式；在干净公网包、普通网页和两种视口复走首次缺模型/更多设置，第一屏出现可用配置控件，无超过约定图标尺寸的SVG。不要只验证options.html。
- 边界：确认发生在本次真实headless Chromium渲染的公网包；未在有头Chrome或本地90e0321构建对照复验，不扩大归因。

### TB-2 · P3 · 错误备份口令只有“数据操作失败”

- 影响：不能区分错误口令、文件损坏或读取失败，容易认为备份不可用。没有观察到数据损坏；同一文件正确口令可导入。
- 复现：导出本任务加密备份→选回同文件→错误口令→导入。
- 预期：提示“无法解密，请核对口令或文件”，保留原数据并允许重试；实际只显示“数据操作失败”。
- 证据：[错误截图](tech-b/r3-wrong-password.png)、[文本](tech-b/r3-wrong-password.ax.txt)、[正确导入](tech-b/r2-backup-success.ax.txt)。
- 建议：在不泄漏敏感信息的前提下提供可行动的解密失败类别，不必判断密码一定错误。
- 成本/验收：低；错误口令/损坏文件不导入，给明确下一步，正确口令仍能恢复。

### TB-3 · P3 · Archive OpenAPI未说明data的编码语义

- 影响：独立集成者对原文字节算hash后按常见二进制JSON惯例传base64，会得到hash mismatch；虽安全拒绝，却需额外查实现/试错。
- 复现：参见Server HTTP记录。OpenAPI data仅string；首次base64失败，改传原始UTF-8字符串后整个归档回环成功。
- 预期：schema description/示例说明传原字符串与hash字节规则；实际缺说明。
- 建议/成本：补字段说明和最小curl例子，低成本；验收为只读OpenAPI即可完成chunk上传读回。
- 边界：只针对本地apps/server运行时OpenAPI，不据此声称线上Server也相同。

## 未归因现象与环境限制

- 保存的techb_echo未被模型成功发现/执行：只认定任务未完成，不认定Tool执行器坏；后续应定点核对工具注册、发现名称和新运行绑定，不能以模型自述代替实际工具日志。
- 页面内“打开完整设置”未观察到跳转：本次用直接options导航辅助继续，原生openOptionsPage在headless中的窗口行为未查明；不作为确认产品故障。
- Companion连接中的原生授权、Tampermonkey未安装、Google账号/OAuth缺失，都属于本次环境/覆盖缺口。
- 各种Playwright locator错误、原生confirm默认dismiss、驱动未处理下载promise导致的一次退出，均已与产品结果分离；恢复后重新绑定，真实导出后来成功。
- 隔离复制依赖产生的tsc错误，不列产品构建缺陷，不声称本角色做过标准干净安装全构建。

## 清理与可复核产物

[final-cleanup.json](tech-b/final-cleanup.json)确认本任务浏览器PID为空、Server端口连接拒绝；guard资源已release为free。没有其他持续进程、生产配置修改、源码修改、commit/push或另派agent。保留本任务profile、合成数据、下载与截图供审阅；不承诺这些临时证据目录自动归档或长期保存。未读取其它评审报告。

后续最有价值的补验是：有头Chrome复现TB-1并定位公网包样式、已保存Tool的实际发现/执行闭环、真实Drive账号和macOS Companion接入、手工安装/原生侧栏/油猴。未用这些未做项目补足三轮数量。
