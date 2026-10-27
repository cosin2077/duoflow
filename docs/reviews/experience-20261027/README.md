# 六位独立角色体验：方法与证据索引

这是2026-10-26—27的评审快照，按固定本地代码和当时公网分发物记录。三份综合报告位于仓库根：[普通用户](../../../user-review.md)、[技术开发者](../../../tech-review.md)、[创业者/产品经理](../../../product-review.md)。本轮不修改产品、不部署。

## 身份、独立性和环境

每种角色两位不同provider，先独立体验，不读取其他稿；完成后允许主会话进行事实复核与勘误。所有角色是模拟，不是实际千星作者、创业经历或用户样本统计。provider/model是Paseo配置别名，不能证明网关背后物理模型。

| 角色 | A | B |
| --- | --- | --- |
| 普通用户 | Claude/aigate，03d23645-5cbd-4b4e-8fad-3d4503e834ea | Grok/cpa-grok-4.7，82bfb914-f6c9-42d7-b15e-f81a0691a1c4 |
| 技术开发者 | Grok/cpa-grok-4.7，73e49d46-821e-45bc-a6d9-0e6862371c68 | Codex/gpt-6.1-sol，2b5f1e04-6118-405d-a5cd-27333282959a |
| 产品经理 | Codex/gpt-6.1-sol，4f2e747b-0ab6-442f-b00c-a89cc8f69d5e | Claude/aigate，bbcdd2e0-61e6-4ae1-9a1f-7cf56ccbd021 |

普通用户两次使用managed-task有头Chrome154，各自新profile并正常加载官网包；原生文件选择操作有主会话提供的键盘recipe辅助。其余四位使用独立headless Chromium155，启动参数加载是安装辅助。六位均通过实际UI输入配置、用README公开测试模型做虚构网页任务；不使用生产凭据。普通Tab承载sidepanel.html不当作原生侧栏验收。

A用户实际做两轮，R3未做；其他五位各做三轮。准备HTTP清单不计为完整体验，主会话补验也不冒充独立角色轮次。每位具体日志、实际点击/仅见/受阻/未验见原稿：[user-a](user-a.md)、[user-b](user-b.md)、[tech-a](tech-a.md)、[tech-b](tech-b.md)、[product-a](product-a.md)、[product-b](product-b.md)。

原稿中的个别内部agent token或协调agent ID不作为身份依据，以本表和agents.json为准；原稿是角色观察，综合报告包含已复核的最终归因。

## 版本与证据 ownership

- 源码90e03212c24ed8473284ec8c70b3d5bac3924851；相邻油猴/Server 7ad6548e6678b47423d71118936c59d99dd37b89。
- 公网0.81.2 ZIP 1927990字节，SHA256 14b2b90bf8c7bb55a03345524ecee30ffb37efc907b94060d8d4ef65e8be5011；和本地同版本有13文件不同。
- 真实模型任务归执行者；Server HTTP归tech-b；正常依赖Server typecheck、高亮两构建反例、油猴安装归主会话。不能互相借成功。
- 高亮反例：真实鼠标拖选前11字并点击按钮，纯只读DOM/几何观察；公网与本地都出现段落1→4→5、正文不变、高度约31→79px。JSON在highlight-recheck/和highlight-recheck-local/。
- 油猴仅主会话安装/注入/面板/菜单实做，见[root记录](root-tampermonkey.md)，不是油猴全功能通过。
- 隔离Server用coding、空env、合成凭据、独立数据目录、回环地址、VPS关闭；完整证据见tech-b/server-experience.md。临时依赖类型错误不算正常仓库失败。

## 勘误记录

- 技术A“401泄漏Key”撤回：alert不含Key，值来自工具读取密码输入框。
- 产品B“演示审批必须预先出现”撤回：分步演示符合正常设计；费用未见不等于无用量能力；错误Key的401不归因模型名。
- 用户B“同Tab换页保留会话与按Tab保存矛盾”撤回；拒绝提交可保留填写；中文释义为语义/命名建议。
- 高亮最初只看到空行，主会话补验后确认排版/段落结构损伤；不称字符损坏，不将标记持久化本身当错。
- 全量设置未见跳转、部分按钮时序与Tool执行未完成均保留待复核，不作为已归因代码故障。

## 53区域覆盖台账

“实际操作”不表示整区所有分支通过。该台账索引6条产品线，没有通过率或全功能验收结论。

| 产品线/区域 | 证据边界 |
| --- | --- |
| website · 首页定位与主CTA | 实际首页/CTA，多位复验 |
| website · 导航与移动菜单 | 桌面菜单与390px导航实际操作 |
| website · 研究示例 | 实际示例操作（预设，非模型） |
| website · 写作示例 | 实际示例操作（预设，非模型） |
| website · 批准/拒绝与重播 | 用户B执行拒绝/批准/重播；产品A执行拒绝 |
| website · 安装下载与SHA | 六位均实际下载；哈希与公示一致 |
| website · 中英文切换 | 双语HTTP；浏览器完整切换未验 |
| website · 隐私与条款 | HTTP读取；法律语言提示公网/本地有差别 |
| website · FAQ与联系 | FAQ菜单/锚点实点；未发邮件 |
| website · 深链接与键盘 | 安装与FAQ锚点；全键盘路径未验 |
| extension · 加载/权限与版本 | 两次有头正常加载；其余独立headless启动辅助 |
| extension · FAB打开/移动/关闭 | 实际打开；拖动/吸边/关闭全流程未验 |
| extension · 首次模型配置与测试 | 六位真实UI配置与连接成功 |
| extension · 页面摘要/改写 | 六位有真实摘要；用户B/产品A有改写 |
| extension · 流式回复/停止/重试 | 有流式、停止、错误修正；重试分支不完整 |
| extension · 主会话/新建/历史/导出 | 会话/工作台/刷新与Markdown导出；JSON组合未验 |
| extension · 侧栏实际原生窗口 | 未验Chrome原生侧栏窗口 |
| extension · 主面板与侧栏草稿交接 | 未验 |
| extension · Mini切换与审批 | Mini模式完整切换未验；普通面板实际审批拒绝/批准 |
| extension · 选区翻译/询问/高亮/批注/朗读 | 翻译/高亮真实；批注/朗读/Inline只见入口 |
| extension · 文件附加/文件区/下载 | 真实附件上传、模型读附件、MD下载；文件管理未完整验 |
| extension · 只读/按需确认/自动执行 | 只读真实拒写；按需真实审批；自动执行未验 |
| extension · 模型协议/站点覆盖/数值边界 | 协议UI切换与持久化；原生协议请求/边界未验 |
| extension · 搜索Key与失败提示 | Key入口仅见；真实网页搜索未验 |
| extension · Tools/Skills/Memory/Prompt/Scripts | 脚本管理、Memory、Tool保存、Skill draft；Tool实际执行未完成 |
| extension · 页面源码与样式修改 | 未验 |
| extension · 增强页面控制/浏览器能力 | 开关/说明仅见；CDP业务能力未独立完整验 |
| extension · 监控/任务/结果核验 | 任务入口/过程仅见；监控、独立结果核验未完整验 |
| extension · 轨迹录制/回放/导出 | 只见入口；未真实录制回放 |
| extension · 归档/备份/恢复 | Portable导出/错误口令/正确导入；恢复逐类完整性未验 |
| extension · Drive Apps连接与范围 | 仅见/缺配禁用；真实账号OAuth未验 |
| extension · Server连接/鉴权/状态 | GUI无服务失败；独立Server HTTP另记，非同一端到端 |
| extension · Companion连接/受控本地能力 | 点击连接受原生授权环境限制；未装宿主 |
| extension · 设置搜索/高级项/快捷键/主题 | 搜索/高级项/部分快捷键；主题及全键盘未验 |
| extension · 关闭/刷新/跨页恢复 | 刷新恢复、高亮结构异常、同Tab换页；浏览器退出恢复未全面验 |
| userscript · 公开入口/安装指导 | 官网关系说明仅文档核对；本任务提供原版副本属辅助入口 |
| userscript · Tampermonkey真实安装与权限 | 主会话真实Tampermonkey安装确认、Allow User Scripts；商店一键安装未验 |
| userscript · 首次配置/基础对话 | 脚本注入/主面板出现；模型首配/首问未完成 |
| userscript · 选区/脚本管理/本地文件 | 主会话仅菜单可见；实际业务未验 |
| userscript · 设置/备份/跨站差异 | 未验 |
| server · 公开说明与部署入口 | README/公开鉴权边界；未做生产部署 |
| server · 独立安装/健康/鉴权 | coding账号隔离本地apps/server健康/鉴权实测；非相邻/生产Server |
| server · OpenAPI/文档 | OpenAPI/Scalar HTML HTTP200；文档浏览器交互未验 |
| server · 远程任务/文件/Archive/TTS | 虚构文件与Archive回环；远程任务/TTS/VPS未验 |
| server · 普通用户运行与可选能力边界 | coding、空env、合成鉴权、回环、VPS关闭实测 |
| companion · 平台支持/安装/卸载 | README确认macOS安装说明；支持平台实装未验 |
| companion · 注册宿主/扩展ID/受控目录 | 仅文档核对 |
| companion · 连接状态与失败恢复 | 连接尝试受原生权限限制，未成功连接 |
| companion · 本地文件/TTS/动态工具 | 未验 |
| drive · 连接可发现性 | 实际入口/禁用态/缺配错误 |
| drive · 权限解释与OAuth | 未用真实Google账号，未验OAuth |
| drive · 文件操作/备份/恢复 | 未验云端文件或恢复 |
| drive · 断开/失败/账号切换 | 缺配失败见到；真实断开/换账号未验 |

## 存档与清理

目录保存六份独立稿、关键运行JSON和精选截图；evidence-index.json列路径、大小与SHA256。不是把整套浏览器profile或密钥文件提交到仓库。原始操作驱动和其余日志保存在/tmp/web-assist-experience-20261026，临时路径不保证永久可用。

全部独立浏览器与隔离Server由各自操作者关闭/释放；主会话的油猴和高亮浏览器也已关闭、profile已删除。练习页在最终收尾停止；用户持久浏览器、无关工作区和AGENTS.md未纳入提交。没有部署或改现有服务。

角色文档提交与push只交付评审，不表示上述产品缺陷已修复。

## 交付前只读交叉核对

产品A与技术B在独立体验结束后，只读核对三份综合稿与本索引，不起浏览器、不重跑测试。产品A未发现实质问题；技术B发现一处未归档临时脚本链接，已改为明确的临时目录说明；其余技术结论与边界无异议。此核对不等于重新独立执行所有功能。

文档检查：12份Markdown相对链接无缺失，21份JSON可解析，证据哈希一致，文本中无README公开测试凭据原文。原有AGENTS.md的SHA256保持22522e2396647271d75d52dea9d0114f65a84b0f816fb737013d2598d743cb41。

## 主线并发变化

体验按90e0321与当时公网包冻结；报告提交时，其他任务已将main/origin推进到2af85da（合并fix/repo-level-checks、feat/followup-copy等）。本轮文档基于该主线提交，未覆盖这些新增提交的全量行为。高亮本地反例明确针对冻结90e0321，不冒称对2af85da重跑。
