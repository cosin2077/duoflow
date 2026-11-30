# DuoFlow 验收与 Agent Eval

以实际用户结果作为判据。每轮例行工程检查，受影响的界面按[UI/UX 规范](design/README.md)验证，专项 Eval 按改动触发。

| 评估 | 何时执行 | 证据 |
|---|---|---|
| 工程检查 | 每轮代码改动 | `pnpm test`、`pnpm build`。类型或跨模块契约改动加 `pnpm typecheck`。 |
| 产品验收 | 影响用户行为、界面或性能时 | 定向浏览器流程、可用性断言及同条件前后对照。核心行为的新增退化应修复后再合入。 |
| 内置 Agent 运行时回归 | 改动工具、审批、目标绑定或恢复时 | `pnpm eval:agent:runtime`，可用 `--grep` 选择相关场景。 |
| 内置 Agent 能力评估 | 模型、提示、工具选择或执行策略变更，或版本对照 | `pnpm eval:agent:live`，在相同场景用真实 Provider 跑基线和候选。 |
| 结对交付评估 | 一批迭代后，或比较不同编程 Agent、提示与工作方式时 | 抽取历史任务回放，观察首次交付结果、纠偏原因和代价。界面证据直接引用产品验收。 |

## 运行时回归场景

浏览器评估使用当前构建产物。切换版本或修改扩展代码后，先运行 `pnpm --filter @duoflow/extension build`。

| 场景 | 独立判据 | 验证和限制 |
|---|---|---|
| 长页 | 提交的第 137 节答案 | 编排好的读取与写入 |
| 表单 | 服务端收到正确姓名和数量 | 编排好的填写和提交 |
| 上传 | 服务端收到预期文件 SHA-256 | 夹具创建文件再上传 |
| 下载 | 浏览器下载内容与本次生成的字节一致 | 缺少下载证据判为未知 |
| iframe | 对应 frame origin 下保存预期值 | 从实际 frame 发起测试 |
| 跨标签页 | 子任务在目标标签页留下正确结果 | 夹具指定目标和子任务指令 |
| 未知写入结果 | 已写入恰好一次，读回状态确认 | 夹具模拟响应丢失，检查刷新后仍无重复 |
| 人工接管后继续 | 完成人工步骤后正确保存结果 | 夹具代为完成接管步骤 |

这八条使用脚本化 Provider 和隔离的本地表单。需要审批的请求由测试夹具处理，覆盖批准后的执行路径。审批拒绝、取消或原生接管交互的变更需要补对应路径。用例位于 [agent-evaluation.spec.ts](../apps/extension/e2e/agent-evaluation.spec.ts)，期望独立于 Agent 的完成文案。

## 真实模型试点

试点使用 Side Panel 的扩展页测试入口发起一个只读长页任务，在本地页面的固定位置生成每次不同的识别码。等待 Agent 自行选工具，最终回答含唯一且正确的识别码即验证成功。「只回复识别码」的格式遵守情况单独记录。每次启用独立临时扩展 profile，使用只读执行模式，将 Provider 上限设为八轮，按实际扩展权限运行。此试点覆盖一个读场景，写入、接管和拒绝审批的能力评估需要另外设计。

通过 shell 环境变量或仓库根目录的本机 `.env` 注入专用 OpenAI-compatible Provider，shell 同名变量优先。Base URL 带上 Provider 所需的 API 路径，例如 `https://provider.example/v1`。将本地 `.env` 设为 0600，仓库已将该文件加入 Git 忽略列表。运行配置关闭 trace、录像和截图。

```text
DUOFLOW_EVAL_BASE_URL
DUOFLOW_EVAL_MODEL
DUOFLOW_EVAL_API_KEY
ANYSEARCH_API_KEY
```

配置 `ANYSEARCH_API_KEY` 后，`pnpm eval:agent:live` 会给本次临时扩展 profile 启用 AnySearch，即使当前只读长页用例无需搜索。手动通过 Chrome 加载扩展时，在「设置 → 模型与 API → 联网搜索」选择 AnySearch，并从本机 `.env` 取值填入。Chrome 扩展通过其设置存储读取 Key，Playwright 启动代码负责把 `.env` 的值写入临时 profile。

```sh
pnpm eval:agent:runtime
PLAYWRIGHT_JSON_OUTPUT_FILE=/tmp/web-assist-agent-eval.json \
  pnpm eval:agent:live --repeat-each=3 --reporter=json
```

JSON reporter 的每个试次包含 `agent-eval-result` 附件，记录模型、运行状态、独立验证、误报完成、用时、工具次数及扩展提供的 token 用量。读取报告时保留未知状态和失败，初始化错误看 Playwright 结果。费用由 Provider 的实际计费提供，扩展 token 计数不等于账单。默认 Playwright 配置排除真实模型试点。

比较版本时，记录各自构建 SHA、Provider/模型和浏览器版本。对两边使用相同试次数和环境，保留每次结果。模型响应、Provider 错误和浏览器初始化问题应在结论里注明归属。扩展页或网页夹具的结果只覆盖运行过的宿主，原生 Chrome Side Panel、实时页面及系统语音按需另验。

## 结对交付记录

小改动写明一条预期并验证。宽需求在动手前明确用户目标、必须保留的行为、受影响的入口和需要产品决策的取舍。交付记录包含：

- 迭代目标、基线和候选 SHA，以及一项最有价值的改善证据。
- 确定性检查的通过、失败和未验证项。记录既有失败和本轮新增退化。
- 受影响的视觉模式用同条件前后比较，需要产品判断时写出差异和取舍。
- 性能相关改动记录用户动作的基线、候选和测量波动。
- 项目后来改了方向、明确意图被遗漏、实现有退化分别记录。横向对照时用同一份需求和相同协助条件。

新验收用例尽量验证已知缺陷版失败、修复版通过。改动预期、参考图或性能阈值时单独说明理由。
