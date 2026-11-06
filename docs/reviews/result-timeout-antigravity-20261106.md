# result-timeout 独立复核：2026-11-06

复核者：Paseo Antigravity，默认模型 Gemini 3.8 Flash High；agent `0e6acc47-d9b3-4772-95bb-81c6a95a70b4`。复核目标是 `/root/worktrees/acceptance-sequential` 的未提交改动，禁止写文件、Git 操作、测试、浏览器和网络。复核者未运行测试或 E2E；运行证据归主线程。

## 首轮发现与处理

1. `browser-runtime-tools.ts` 在工具回执交付后仍将 Run signal 绑定到 `chrome.downloads.cancel`，用户之后停止同一 Run 会误取消已被 Chrome 接管的下载。主线程移除了交付后的监听，只在 Chrome 返回下载 ID 时同步复查在途取消；回归分别验证下载 ID 等待期间取消会撤销任务，以及 accepted 回执交付后取消 Run 不撤销下载。
2. `tool-result.ts` 用 `TextDecoder` 解码二进制图片头，再按字符偏移识别 WebP/AVIF。合法 WebP 文件长度字节可能组成 UTF-8 多字节字符，导致偏移错误并拒绝图片。主线程改为按字节检查 RIFF/WEBP 和 ftyp/AVIF 标记，新增带高位长度字节的 WebP 与 AVIF 用例。
3. 截图同时含高清预览和成功视觉总结时，基础截图 Artifact 未被引用或清理。主线程在 HD Artifact 和总结均可用时丢弃冗余基础图，并新增 IndexedDB 行数/HD 名称断言。
4. `recoveredToolMessage` 对失败结果只写 `error.message`，会丢弃 dispatcher 的 `tool_result_delivery_interrupted`、`toolReturned`、`retryRecommended`。主线程让恢复记录优先保留 `result.observation`，并新增恢复流程断言工具消息和 ToolCall 都保留原始结构化回执。

## 首轮复核时尚未关闭的行为差异（后续状态见下文）

`download_file` 有意采用 Chrome 异步交接合同：Agent 收到 `accepted_by_chrome`、`accepted: true`、`completionUnknown: true`，Chrome Downloads API/下载管理器负责后续完成或中断。当前 Agent 不收到 `complete`/`interrupted` 终态，也没有上游 5 分钟无进度和 30 分钟最大运行时限。主线程的 dev E2E 已确认 Chrome 实际落盘、Worker 重启后同一下载仍完成且未重放，以及 HTTP 503 不产生下载项；该证据不证明 Agent 能在 Worker 重启后恢复下载终态。主线程继续评估这项原生差异，不据此关闭整区。

## 第二轮增量复核结论

Paseo Antigravity 对同一固定 worktree 再次只读复核；仍未写文件、运行 Git、测试、浏览器或网络。复核确认首轮四项缺陷均已修复，且当前消息锚点会在尾随 runtime user context 存在时保留本轮截图输入；新增 dev E2E 的断言与截图/文件/下载交付合同一致，未发现新增阻塞性问题。第二轮没有运行测试或 E2E，测试结果仍归主线程。

该复核截止于其检查时的 worktree 状态。随后主线程继续补充了普通与 brokered UserScript 结果上限、模型期限默认/最大值及高清截图无视觉/解读失败矩阵；这些增量由主线程定向测试和 dev E2E 验证，不属于 Antigravity 独立复核范围。

## 当前记录的原生差异

`download_file` 采用 Chrome 异步交接合同：Agent 收到 `accepted_by_chrome`、`accepted: true`、`completionUnknown: true`，Chrome Downloads API/下载管理器负责后续完成或中断。Agent 不收到 `complete`/`interrupted` 终态，也没有上游 5 分钟无进度和 30 分钟最大运行时限。最新主线程 dev E2E 已用慢速本地 HTTP 流验证：下载暂停后重载 MV3 Worker，Chrome 管理器仍能查询同一 `downloadId` 和 `in_progress/paused` 状态；随后取消变为 `interrupted`，Agent 回执仍保持 `completionUnknown`。同一 E2E 还验证成功落盘和 HTTP 503 在 Chrome 接管前失败且无下载项。Chrome 管理器状态有行为证据；Agent 不接收终态是明确记录的产品合同差异。

Antigravity 第二轮只读复核未运行测试或浏览器，且早于主线程后来补充的 UserScript broker 结果上限、timeout 常量和慢速下载 E2E；这些后续增量由主线程定向测试和dev E2E验证，最终独立复核见下文。

## 最终增量独立复核

Paseo Antigravity 默认模型 Gemini 3.8 Flash High（agent `3ddd4420-6118-40bd-9343-eaf23c84a4d3`）以 `64654e5` 为基点审查整个 worktree 增量，包含 UserScript direct/brokered 结果边界、20 MiB 图片验证、llm_process deadline、HD 截图矩阵、Server 元数据差异和最新慢速下载 E2E fixture。审查仅使用只读 Git diff/status 和源码分析；未写文件、未运行测试、浏览器或网络。结论：未发现可复现的代码缺陷或安全绕过；确认慢速下载拦截仅是 fixture 注入，用来验证真实 Chrome Downloads API 的暂停/重启/中断状态，不伪装成产品实现。主线程的所有测试与 E2E 证据仍归主线程。

Paseo 最终将该 agent 标记为 `errored`（stream interrupted），但 `get_agent_activity` 保存了完整的审查结论，其中明确给出无缺陷结论；本报告按保存的完整 activity 记录。
