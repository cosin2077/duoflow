# Chrome 原生增强

本表只记录当前已有实现及其设计差异，不作为全量验收证明。运行证据见 [qa](qa.md)，功能覆盖见 [alignment](docs/alignment.md)。

官网在 `apps/website` 独立维护：中英文页面、读写行动演示、实际扩展 ZIP 下载与校验、安装指南、准确的权限/数据说明，以及兼容 germany 现有 8790 入口的静态服务。构建与交付方案见 [官网 README](apps/website/README.md)。官网完成不代表扩展全量对齐验收完成。

| 能力 | 原生实现与收益 | 仍需验证的边界 |
| --- | --- | --- |
| 默认注入与样式隔离 | document_start + Shadow DOM；保留站点 Service Worker/Trusted Types 策略；host 被移除可重挂 | 特殊网站、真实用户浏览器生命周期 |
| 浏览器级任务 | Worker 中统一 Workflow/Supervisor；IndexedDB checkpoint、租约、队列、停止冻结、恢复分类 | 非安全写入的具体业务对账；浏览器退出不持续运行 |
| Main/Inline/Side Panel | 共享会话与草稿，多 UI 投影同一 Run；动作菜单利用 Shadow 根浮层和可组合模态栈，保持键盘焦点 | 已验关键 UI 状态，仍缺所有分支差分 |
| Tab/Frame 管理 | Chrome tabs/tabGroups、跨源 executor、Document 绑定与持久子任务回填 | OOPIF、后台页、用户接管 |
| 可信输入 | CDP Input 生成浏览器事件，校验目标几何和敏感字段 | 网站/设备交互，不保证普遍绕过限制 |
| 截图、日志与源码 | CDP 全页截图、持续 console、HTML/JS/CSS/source map 采集及可撤销 overlay | 多 target、Worker、资源截断与真实站点 |
| 受控用户代码 | chrome.userScripts、MAIN/USER_SCRIPT、代码/Origin/revision 授权、Hook broker | 真实 Chrome 权限和撤权竞态 |
| 共享 Offscreen | 剪贴板和持久 Blob 下载复用租约式宿主 | 目前不是视频录制服务 |
| 会话 FileSystem | IndexedDB 分块、hash 校验、不可变 fileRef 历史版本；分支复制引用文件与当时路径版本 | 与上游可变旧 fileRef 语义不同，已在 fork Oracle 中显式比较 |
| FileSystem 列表/搜索 | 直接子项/递归、目录、授权过滤、分页；保留可见 total 和更完整预览 | 管理 UI 仍为扁平文件列表；预算计量存在原生差异 |
| 共享资料与 memo | global/site/task namespace、revision、事务锁；脱离网页 GM 存储 | 真实跨标签竞争与双向归档 |
| 研究标记 | 持久 Annotation V3/翻译/Inline 锚点，刷新恢复与同组顺序重试 | 不沿用上游 20 条内存锚点投影限制；真实页面几何需复验 |
| 会话搜索 | debounce、可取消扫描、每批 100 行，保留全部命中 | 与上游 100 条正文命中上限有意不同 |
| 设置持久化 | Chrome storage 全局/站点配置、显示高级、跨 UI 同步、失败回滚；语义未变化的回执不重置编辑中的 Provider 草稿 | 归档/外部恢复仍有验收项 |
| 执行轨迹 | IndexedDB 事件/payload、详细 SSE opt-in、脱敏、配额、ZIP 与离线报告 | 报告回放不是 DOM/视频录制，也不是业务成功证明 |
| 可选本机与服务 | Native Companion 受控文件/工具/TTS；Server 租户、Archive、Remote/OAuth/VPS | 真实服务与账号；当前 Server 不提供 agent_home_v1 |

| Markdown 安全与可访问性 | 共用 React/GFM 表格呈现，CommonMark AST 只改表格码跨度；稳定组件保留流式更新时的滚动/焦点；列标题 scope 与键盘横向滚动 | 多 backtick、引用/列表代码容器保留 CommonMark 正确语义，不复制上游简化 parser 的缺陷 |

## 固定0.75.8新增实现

| 能力 | 原生收益 | 验证边界 |
| --- | --- | --- |
| 独立监控 | 持久runtimeTasks与Chrome alarms；主Agent结束后观察，Worker重启恢复；事务命中与一次通知 | 浏览器关闭不持续执行，归档恢复暂停，不重启终态 |
| 文件原件 | 完整字节/hash、不可变fileRef与上传；Hook/特权工具分块readBytes/stat/path、会话授权及撤权 | 与上游部分可变旧引用有意不同 |
| 输出恢复 | 主Agent最多两次临时恢复，steer/queue优先，截断参数不派发 | 子Agent不恢复，真实流异常不重放 |
| 视觉 | 主模型优先内联；显式分析或已知无视觉能力时使用辅助模型，要求完整输出 | 真实Provider未验 |
| Frame/导航 | 精确frame模拟动作标synthetic/untrusted；顶层CDP可信；DOM就绪与最新Run目标守卫 | 子frame坐标CDP拒绝，本机iframe不代表完整OOPIF |
| 独立业务核验 | 八类实际Chromium任务读取服务器状态/字节；504后只读核对与Worker重启单写 | 脚本化Provider验证runtime，不推定真实模型成功率 |

## 保留的产品约束

默认全站注入、内部用户优先、不以商店上架作为首阶段门槛；Chrome 保护页面和授权边界仍需遵守。原生增强允许改变实现机制和明确记录的语义，不自动放弃上游功能/UI 验收。

## 计划中的增强

独立业务 TaskOutcome、Skill 执行证据、通用写入对账、统一录制 session、rrweb、tabCapture 视频、显式 @Tab 来源、外部 Agent 入口和成功率对照都仍有缺口。详细依赖与验收见 [M0–M9](docs/research/kimi.md)，不在这里累计实现流水账。
