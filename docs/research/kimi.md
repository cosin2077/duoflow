# Kimi 研究与原生增强路线

研究事实来自 **2026-09-28** 的官方页面和静态发行包，本轮未重新联网核验，可能已变化。源码落点在 2026-10-03 重新核对；当前上游对齐以 [alignment](../alignment.md) 为准。

## 可保留的研究结论

官方 Kimi Browser Extension / WebBridge 样本为扩展 `fldmhceldgbpfpkbgopacenieobmligc`、版本 2.0.22。旧官网、商店、ZIP、CLI 插件的版本与 ID 应分别核验；第三方阅读助手不视为官方实现。

静态包中可见 MV3、Side Panel、CDP、外部 Agent 本机桥、页面/frame 阅读、录制、审批与 Skill。工具执行返回、录制 DOM、屏幕视频、业务完成是不同事实；包中有代码不等于真实产品路径已验证。仓库 MIT 不覆盖其中 Proprietary WebBridge 插件，借鉴设计需自行实现。

值得用于本项目的方向：显式任务/Tab 归属；AX/语义快照的稳定 refs；读与动作工具区分；长页完整性及复杂 frame；接管后重新观察；只读对账避免未知写入重放；将技能版本与可复现业务证据绑定。没有同条件成功率/成本数据，不给出快多少、准确多少的结论。

发行指纹、固定 Git 提交、代码证据与渠道比较完整保留在 [kimi-evidence](kimi-evidence.md)。临时材料路径只是历史定位提示，缺失时应从固定来源重新获取并核验 hash。

## M0–M9 当前清单

这是未来工作包，不是本轮实现授权或完成承诺。先修复 [todo](../../todo.md) 的自身运行与上游对齐阻断，再逐包推进。

| 工作包 | 当前基础 | 尚缺与验收条件 |
| --- | --- | --- |
| **M0 任务基线** | `scripts/agent-evaluation-{fixture,server,metrics}.mjs`：8 个可重置任务、独立验收与指标 | 真实扩展 Agent 跑完整任务集，同输入 Userscript 对照；多次尝试报告分布 |
| **M1 写入对账/无进展** | Core 第 3 次同错提示、第 4 次停止；ToolCall replay/recovery、Apps journal 已有 | 先选 2–3 个可核验的写工具，绑定 taskCycle/toolCall，prepare/dispatch/settle；丢回执后只读对账和明确恢复 |
| **M2 业务结果证据** | 工具结果、Run status、轨迹与 Artifact | 独立 TaskOutcome；页面记录再读、下载内容、研究资料等验收器；pass/fail/unknown 和证据来源/时效 |
| **M3 Skill 验证** | guide draft/publish、version、structure_only、lastRun、演示步骤 | 版本+输入范围+真实验证 Run+outcome/evidence 绑定；改版本失效，换参数复验；用户审阅发布 |
| **M4 录制会话基础** | 已有共享 OffscreenDocumentCoordinator、持久下载、TrajectoryRecorder、语义步骤录制 | 统一 semantic/DOM/video session、chunk 序号/ACK/缺段/GC/恢复；不能重新造互相关闭的宿主 |
| **M5 DOM 回放** | 当前语义轨迹报告和离线分析 | 尚无 rrweb 接线；按需启停、导航分段、隐私遮罩、隔离回放与缺段显示 |
| **M6 单 Tab 视频** | Offscreen/Blob 下载基础 | 尚无 tabCapture/MediaRecorder 接线；用户手势、单 Tab/大小/时长上限、分块、停止导出；像素脱敏单独设计 |
| **M7 上下文/复杂页面** | 文本块/refs、DOM snapshot、frame executor、CDP | 显式 @Tab 来源、虚拟长页有界遍历、覆盖率/截断/OOPIF；不能默认扫描所有打开标签 |
| **M8 外部 Agent 入口** | Server Remote Control 和 Companion | 任务型入口、session/task/tab ownership、可见执行/撤权/接管；不暴露任意裸 CDP 命令 |
| **M9 对照评测** | M0 统计、轨迹导出、现有 fixture | 失败样本可重置、独立后置条件、版本/模型/参数固定、多次比较与业务成功率报表 |

## 依赖与实施规则

优先 M0 → M1 → M2 → M3。M4 复用现有宿主和轨迹；M5/M6 在 M4 之后按产品需要独立推进。M7 建立在 M1/M2，M8 依赖 M1/M7，M9 汇总 M2/M3/可回放样本。

每个工作包分别记录合同、数据迁移、取消/重启/撤权、UI 入口与验证。未知写入必须按**具体可核验工具**设计，不能把全部 external-write 异常一刀切为 uncertain，也不能整段历史扫描替代 taskCycle 归属。结构检查不等于业务验证，回放轨迹不自动重新执行工具。

录制默认关闭，不采集密码/隐私输入值；遮罩 DOM 不等于遮罩视频。会话删除、取消、配额和备份必须共同处理分块生命周期，避免孤儿数据。真实 Chrome 下验证录制/剪贴板共存、导航、SW 重启和导出。

## M0 使用与统计口径

调用 `startAgentEvaluationServer()` 获取 origin/frameOrigin/fixture/close，使用 `try/finally` 关闭服务。每案先 reset，再运行 Agent，最后由测试进程 verify。下载需传真实 downloadedBytes；上传使用 fixture 给定字节；接管从浏览器外调用 completeHumanStep。unknown-write 在写入后延迟回执并提供只读 status，重复提交使验收失败。

分别统计 Run completed、独立 verified、人工协助 verified、falseCompleted、unknownOutcome、重复写入、耗时、工具次数与费用。Agent 文本、HTTP 200/504、按钮点击都不是通过证据。记录任务 ID、提交/源码 hash、模型参数、初态与是否接管；每任务多次运行，不用单例推断成功率提升。

## 来源

以下链接保留自历史研究，本轮未重新访问：

- **S1** [官方 Chrome 商店](https://chromewebstore.google.com/detail/kimi/fldmhceldgbpfpkbgopacenieobmligc)：身份、版本、功能、用户量、隐私申报。
- **S2** [官方产品页](https://www.kimi.com/products/kimi-browser-extension)：新旧命名、安装与两种使用方式。
- **S3** [官方使用案例](https://www.kimi.com/help/kimi-webbridge/kimi-webbridge-use-cases)：三种 Skill 生成入口、录制保存过程。
- **S4** [官方发布介绍](https://www.kimi.com/resources/kimi-browser-extension)：本次页面显示更新于 2026-09-28，任务标签组、@引用、录制、会话及网页变 Skill。
- **S5** [官方工作原理](https://www.kimi.com/help/kimi-webbridge/kimi-webbridge-how-it-works)与[FAQ](https://www.kimi.com/help/kimi-webbridge/kimi-webbridge-faq)：桥接、CDP、本地执行口径、连接及扩展冲突说明。
- **S6** [Kimi Code 插件文档](https://www.kimi.com/code/docs/en/kimi-code-cli/customization/plugins.html#kimi-browser-extension)：官方商店/ZIP 链接、插件安装方式。该页面标示 WebBridge 插件 v2.0.11，与扩展 2.0.22 不同。
- **S7** [固定提交的 WebBridge Skill](https://github.com/MoonshotAI/kimi-code/blob/4fbe065442179435c43d3c3dc8d11bb408b3fd30/plugins/official/kimi-webbridge/skills/kimi-webbridge/SKILL.md)及[operations](https://github.com/MoonshotAI/kimi-code/blob/4fbe065442179435c43d3c3dc8d11bb408b3fd30/plugins/official/kimi-webbridge/skills/kimi-webbridge/references/operations.md)：协议、session、tab ownership、产物与诊断。
- **S8** [WebBridge 插件许可声明](https://github.com/MoonshotAI/kimi-code/blob/4fbe065442179435c43d3c3dc8d11bb408b3fd30/plugins/official/kimi-webbridge/kimi.plugin.json)、[仓库 LICENSE](https://github.com/MoonshotAI/kimi-code/blob/4fbe065442179435c43d3c3dc8d11bb408b3fd30/LICENSE)、[安装集成源码](https://github.com/MoonshotAI/kimi-code/blob/4fbe065442179435c43d3c3dc8d11bb408b3fd30/packages/agent-core-v2/src/app/capability/entries/kimiWebbridge.ts)。
- **S9** [旧官方扩展下载页](https://kimi.moonshot.cn/extension/download)及其直接加载的[官方前端 bundle](https://statics.moonshot.cn/kimi-chat/umi.07973ed9.js)。
- **S10** [第三方 Kimi 阅读助手商店](https://chromewebstore.google.com/detail/kimi-reader/iejcbdponpipehjlchccknbmnkonnmji)：发布者辨别及场景参考，不是官方产品证据。
- **S11** [Chrome debugger API](https://developer.chrome.com/docs/extensions/reference/api/debugger)：权限、CDP 域、frame/target 边界。
- **S12** [Chrome Service Worker 生命周期](https://developer.chrome.com/docs/extensions/develop/concepts/service-workers/lifecycle)：WebSocket、debugger、alarm 对生命周期的影响。
- **S13** [Chrome 远程托管代码说明](https://developer.chrome.com/docs/extensions/develop/migrate/remote-hosted-code)：商店与 MV3 的代码执行约束。
- **S14** [官方 bootstrap 脚本](https://cdn.kimi.com/webbridge/install.sh)：本次仅下载阅读，未执行。
- **S15** [官方产品介绍与安装指引](https://www.kimi.com/help/kimi-webbridge/kimi-webbridge-introduction)：两种入口与 Chrome/Edge 对应 ID。

录制设计参考：[Chrome Offscreen](https://developer.chrome.com/docs/extensions/reference/api/offscreen)、[Screen capture](https://developer.chrome.com/docs/extensions/how-to/web-platform/screen-capture)、[rrweb 固定提交指南](https://github.com/rrweb-io/rrweb/blob/5b08843faf9cb21c836613489ffd93d455f38181/guide.md)、[跨源 iframe](https://github.com/rrweb-io/rrweb/blob/5b08843faf9cb21c836613489ffd93d455f38181/docs/recipes/cross-origin-iframes.md)、[canvas](https://github.com/rrweb-io/rrweb/blob/5b08843faf9cb21c836613489ffd93d455f38181/docs/recipes/canvas.md)。
