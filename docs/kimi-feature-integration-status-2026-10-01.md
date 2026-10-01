# Kimi 启发功能：实施与合并状态

2026-10-01。对应 [M0–M9 实施计划](kimi-inspired-features-implementation-plan-2026-09-30.md)。本文件记录实际交付与合并边界；不把静态代码或夹具通过视为真实任务成功率。

## 当前基线与合并决策

| 对象 | 当前事实 |
| --- | --- |
| 上游 Userscript | `../web-assist-server` HEAD `2fe0fe8`，干净，`@version` / `SCRIPT_VERSION` 为 `0.69.0`。|
| 本项目已提交基线 | `main` 的 `d049f9d`；扩展已提交版本为 `0.68.1`。该提交已从旧功能分支挑入重复失败保护。|
| 主工作区并行开发 | 扩展包和 UI 已有未提交的 `0.69.0` 更新、共享 `OffscreenDocumentCoordinator`、持久下载、Trajectory 等；源码、测试、`upgrade.md`、`qa.md` 均有并行修改。不得把它们归入本功能提交，也不得覆盖。|
| 旧 `feature/kimi-features` | `977b17d` 同时包含重复失败保护和旧 `OffscreenHost`。后者与主工作区共享协调器重叠，因此不整体合并。|

合并按提交和文件所有权进行：已挑入的 `d049f9d` 保留；M0 只提交新增 `scripts/agent-evaluation-*` 和本文件，不碰主工作区现有脏文件。待并行 `0.69.0` 实现落盘后重新从最新 `main` 建 M1/M2/M4 分支，以已存在的 Offscreen 协调器和 Trajectory 为基础演进。合并前对每个分支做基线差分、定向测试、类型检查、构建；有冲突则人工逐文件审查，不用整分支覆盖。

## 已交付和未交付

- **M1 一小部分已合入**：Agent Core 对连续相同工具失败，第 3 次提示改变方法，第 4 次停止；成功调用重置计数。它不是通用写操作对账，也不解决所有无进展场景。
- **M0 评测夹具已建立**：八个可重置任务由 `createAgentEvaluationFixture()` 提供；HTTP 服务使用两个随机 loopback 端口模拟跨源 iframe；`verify()` 检查服务端状态或每次重置后变化的下载文件 SHA-256，缺少下载证据时返回未知。手工接管由测试进程在浏览器外调用 `completeHumanStep()`。`unknown-write` 在持久提交后延迟响应，客户端可设置短超时模拟丢回执；另保留即时 504 路径。`/status` 提供只读对账，重复提交使验收失败。
- **M0 统计口径已实现**：`summarizeAgentEvaluation()` 分开计算 Run `completed`、自主 `verified`、人工协助后 `verified`、已证明的假完成、未验收、重复写入、耗时、工具次数和模型费用。按每次尝试是否实际接管（`assisted` 或夹具验收中的接管证据）区分自主/辅助，分别以对应尝试数为分母，另报全部任务成功率；未发生接管的失败尝试不算辅助尝试。验收结果必须带匹配的任务 ID。
- **尚未完成 M0 的浏览器层基线**：当前没有让真实扩展 Agent 跑完八个任务，也没有与 Userscript 逐案对照或建立成功率样本。浏览器 E2E 接入需在当前扩展并行修改稳定后，以同一个 HTTP 夹具作为可重置任务源。
- **M2–M9 未由本分支交付**。主工作区并行代码中的共享 Offscreen 协调器和 Trajectory 可作为 M4 的基础，不能据此声称 rrweb 或 `tabCapture` 已实现。

## 评测夹具用法和证据规则

在 Node 测试或 Playwright fixture 中调用 `startAgentEvaluationServer()`，取得 `origin`、`frameOrigin`、`fixture` 和 `close()`；测试结束必须调用 `close()`。每个任务先 `fixture.reset(id)`，浏览器访问 `${origin}/cases/${id}`，运行结束后由测试进程调用 `fixture.verify(id, evidence)`。上传字节由 `fixture.expectedUploadBytes` 提供；下载任务把浏览器取得的真实字节作为 `downloadedBytes` 传给 `verify()`。人工接管必须由测试进程调用 `completeHumanStep()`，然后让 Agent 继续；浏览器页面无此控制入口。

Agent 的文字答复、`RunStatus.completed`、HTTP 200、按钮点击或 504 均不是通过证据。`verify()` 的 `passed: true` 才计入业务成功；未执行 `verify()` 或返回 `passed: null` 记为 `unknownOutcome`，已验失败但 Agent 报完成记为 `falseCompleted`。正式对照需记录任务 ID、扩展/上游提交、模型与参数、初始状态、每次尝试是否人工协助、真实下载字节、工具调用、费用和耗时。每个任务至少重复运行并报告分布；单次通过不支持“成功率提升”结论。

## 后续实施顺序

1. **M0 收尾**：将八个 HTTP 场景接入真实 Chromium/扩展 E2E；固定当前与新方案的同任务基线，补 Userscript/扩展最小行为差分样本。
2. **M1 对账**：逐个清点工具 effect，只为有具体对账方法的页面提交、下载/上传或 Apps 写入加 prepare/dispatch/settle；绑定 `taskCycleId`/`toolCallId`，未知结果只读核对并由用户决定恢复。不能把所有 `external-write` 失败一律标 `uncertain` 或按整段会话扫描历史 Run。
3. **M2/M3**：先落独立 `TaskOutcome` 证据投影及三类可程序验证的后置条件，再把技能版本、输入范围、真实运行和 outcome 绑定。结构检查不升级为业务验证。
4. **M4–M6**：复用主工作区共享 Offscreen 协调器和 Trajectory；补录制 session/chunk/ACK/GC，之后再独立做按需 rrweb 与用户手势触发的 `tabCapture` 视频。真实 Chrome 验证导航、缺段、敏感区域遮罩、剪贴板共存、SW 重启和导出；视频像素脱敏另行处理。
5. **M7–M9**：显式 Tab 来源、长页完整性与复杂 frame 后，再接外部 Agent 任务入口；最后用同一可重置任务集做版本对照。每包独立分支与独立验收，避免一次提交跨越所有合同、存储、UI 和浏览器权限。

此前对“所有外部写入失败都标不确定”式补丁的自动审查曾拒绝，理由是误拦合法操作且缺少任务周期和恢复流程；因此 M1 必须按可核验工具收窄设计。此前为适配外部 worktree 测试路径建立临时共享符号链接也被自动审查拒绝；本分支不依赖该链接。
