# R9 P1 实际截图与设计稿差异

对照 `/tmp/r9-design/A-chat-empty.png`、`B-chat-running.png`、`F-more-menu.png`、`F2-history.png`、`G-dark-360.png`；下图均为本轮 Chromium e2e 实际截图，400×820（G 为 360×820）。

## A · 空状态

![A 空状态](A-chat-empty.png)

- 48px 单行头部、页面域名、建议卡、编辑入口及输入卡结构按稿实现。说明文案使用更浅次级色，快捷键提示缩小变淡，卡片间距收紧。真实模板目前只有 3 项；设计图画了 4 项，其中“表单填写、翻译、页面数据提取”并非当前默认模板，未伪造。
- 状态显示真实的“就绪”，设计图静态展示“已暂停”；编辑复用设置中的现有模板编辑器。
- 工具栏显示真实“深度调研”和当前会话权限；没有真实联网搜索开关，因此不显示“联网”。

## B · 运行中

![B 运行中](B-chat-running.png)

- 实测展示真实流式进度、运行状态、队列/插话和停止按钮。进度卡与消息流对齐，执行详情用底色区分且移除虚线；暗色进度底色仍比设计稿更偏蓝。画面没有审批卡，因为该测试请求未产生审批；只有出现真实待确认动作时才会显示审批内容。

## F · 更多菜单

![F 更多菜单](F-more-menu.png)

- 六个主入口按稿保留；低频的在页面输入、Markdown/JSON 导出、文件工作区和压缩上下文由分隔线归入次级操作区，入口及原可访问名称均保留。所有菜单行已统一字号、字重和图标尺寸；菜单仍比设计稿高，以容纳这些原有操作。

## F2 · 历史面板

![F2 历史面板](F2-history.png)

- 使用真实会话搜索、按天分组与选择；测试数据只有当前这一条会话，设计稿展示了六条历史。焦点环改为主色描边加淡色外圈；操作按钮只在 hover、聚焦或当前会话时出现，行内不再同时堆叠勾选标记与更多按钮。

## G · 暗色 360

![G 暗色 360](G-dark-360.png)

- 暗色使用稿定 token；360px 下头部持续显示“运行中”文字。截图保留当前运行会话的真实消息与队列/停止状态，未复刻静态稿中的固定文案；运行状态卡暗色蓝紫色块仍略深于设计稿，消息内容也因真实任务不同而有差异。

## C · 设置页（P2）

以下为 Chromium/Playwright 真实扩展页完整截图。模型与 Agent/安全覆盖 320、360、400 CSS px；交互、扩展、备份、任务和模板编辑覆盖 360、400；暗色覆盖模型、Agent/安全、交互和扩展 360。

R9 第三轮重新拍摄了四页的 360px 亮/暗完整页，并提供首屏 0–900px 裁切：

| 页面 | 亮色完整页 | 亮色首屏 | 暗色完整页 | 暗色首屏 |
| --- | --- | --- | --- | --- |
| 模型 | [360](C-settings-model-360-full.png) | [0–900](C-settings-model-360-top-900.png) | [360](C-settings-model-dark-360-full.png) | [0–900](C-settings-model-dark-360-top-900.png) |
| Agent 与安全 | [360](C-settings-agent-security-360-full.png) | [0–900](C-settings-agent-security-360-top-900.png) | [360](C-settings-agent-security-dark-360-full.png) | [0–900](C-settings-agent-security-dark-360-top-900.png) |
| 交互 | [360](C-settings-interaction-360-full.png) | [0–900](C-settings-interaction-360-top-900.png) | [360](C-settings-interaction-dark-360-full.png) | [0–900](C-settings-interaction-dark-360-top-900.png) |
| 扩展 | [360](C-settings-extensions-360-full.png) | [0–900](C-settings-extensions-360-top-900.png) | [360](C-settings-extensions-dark-360-full.png) | [0–900](C-settings-extensions-dark-360-top-900.png) |

![C 模型 320](C-settings-model-320-full.png)
![C 模型 360](C-settings-model-360-full.png)
![C 模型 400](C-settings-model-400-full.png)
![C Agent 与安全 320](C-settings-agent-security-320-full.png)
![C Agent 与安全 360](C-settings-agent-security-360-full.png)
![C Agent 与安全 400](C-settings-agent-security-400-full.png)
![C 交互 360](C-settings-interaction-360-full.png)
![C 交互 400](C-settings-interaction-400-full.png)
![C 扩展 360](C-settings-extensions-360-full.png)
![C 扩展 400](C-settings-extensions-400-full.png)
![C 备份 360](C-settings-backup-360-full.png)
![C 备份 400](C-settings-backup-400-full.png)
![C 任务 360](C-settings-tasks-360-full.png)
![C 任务 400](C-settings-tasks-400-full.png)
![C 模板编辑 360](C-settings-template-edit-360-full.png)
![C 模板编辑 400](C-settings-template-edit-400-full.png)
![C 模型暗色 360](C-settings-model-dark-360-full.png)
![C Agent/安全暗色 360](C-settings-agent-security-dark-360-full.png)
![C 交互暗色 360](C-settings-interaction-dark-360-full.png)

### 已观察到的对应关系

- Agent 与安全长说明完整换行；“执行与权限 / 自动运行 / 请求与显示”置于卡外，子卡与页面卡片共用边线，开关 40×24。增强页面控制禁用行展示原因，暗色首屏中禁用控件可辨、说明仍可读。
- 协议控件三项等分且文本不重叠；320/360 使用可横向滚动的分类导航与渐隐提示，400 可同时看到六项。
- Provider 协议、API Base、API Key、主模型、翻译/视觉模型和测试连接共用同一张连续卡片；API Key 状态/清除位于输入行尾。联网搜索仍是实际服务商/API Key/测试配置，不能替换成稿里的虚构开关。
- 交互页三项快捷键已重排为左侧名称、右侧键位 chip；文本、代码/JSON 输入和备份选择文件均使用轻底、细边框的共用控件。原保存、测试、连接、导入导出行为保留。
- 首屏预设模板和添加/恢复默认入口都在模型完整页截图内；点击模板仍使用现有编辑器与保存行为。

### 残余差异

- 分类激活态在亮色下实现为深色实心胶囊、浅色文字，与 C 稿相同；暗色主题按 token 反转为浅色胶囊、深色文字，C 稿未提供设置页暗色对应稿。
- 真实 Provider/联网搜索字段比静态示意多，模型页因此更长；测试连接状态和服务商数据来自当前 fixture。
- 截图中的模板是当前 fixture 的“总结当前页 / 提取要点 / 解释页面”，与设计稿示例名称不同；模板本身仍可编辑和直接发送。
- 当前设置源码没有独立的“危险操作”分组或全局清除操作；模板删除仍只在模板编辑页出现并保留确认/保存逻辑。
- 任务页使用当前 fixture，列表为空，与设计稿中有任务的列表内容不同。
- 快捷键 chip 编辑并保存快捷键字符串，没有独立的按键组合捕获模式。
