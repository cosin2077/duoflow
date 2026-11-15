# Agent 执行体验记录（tasks）

- 日期：2026-11-15
- 环境：Web Assist 0.86.4，正式构建 `fe23255fc822`，真实 LLM `aigate-fast`（错误模型专项除外），独立 Chrome `:94` / CDP `9334`。
- 范围：真实网页与真实 LLM 的任务执行体验。下文“耗时”仅记录实测值；未有可靠计时的标为未计时。结果质量按任务目标完成度描述。
- 证据：`tasks/` 目录下 01–38 号 PNG。配置截图不包含 API Key 明文。

## 任务记录

| 任务 | 耗时 | 结果质量与体验 | 证据 |
|---|---:|---|---|
| 欢迎页配置与初次使用 | 未计时 | 欢迎页完成真实 LLM 配置，密码字段以 password 类型遮蔽；随后成功打开侧栏，首次配置路径可用。 | [01](tasks/01-welcome.png)、[02](tasks/02-model-config.png)、[03](tasks/03-panel-open.png) |
| Hacker News 首页总结 | 8.3 秒 | 摘要覆盖首页主题和高热条目，信息相关、可读，任务成功。 | [04](tasks/04-hn-summary.png) |
| Wikipedia 表格提取 | 未计时 | 在页面上请求表格提取后，任务把页面导航到 `action=raw`，再失败；目标内容没有交付。 | [05](tasks/05-wiki-source.png)、[06](tasks/06-wiki-task-running.png) |
| W3Schools 表格提取及 CSV | 未计时 | 提取出两张表；“提取页面数据”快捷入口本身没有导出 CSV，明确要求导出后生成 `customers.csv`（286 B，表头加 6 行）。工作区显示文件及预览/下载按钮；点击后 Chrome 下载历史出现 Web Assist 下载项，但下载项名称是 UUID，未独立打开校验下载文件内容。 | [07](tasks/07-table-source.png)、[08](tasks/08-csv-approval.png)、[09](tasks/09-csv-result.png)、[38](tasks/38-downloads.png) |
| 权限模式切换、只读跨页 | 约 275.3 秒 | 只读模式下 Agent 未打开新标签，改用 `web_extract` 并最终给出回答；因此没有完成“实际打开另一页比较”的目标。模式菜单可见“跟随全局 / 只读 / 自主”等选项。 | [10](tasks/10-permissions-current.png)、[11](tasks/11-permission-menu.png)、[12](tasks/12-read-only-mode.png)、[13](tasks/13-readonly-running.png) |
| 跨页比较（自主执行） | 未计时 | 允许自主执行后，确实打开 MDN 标签并给出带来源的比较；跨页能力可用。 | [14](tasks/14-crosspage-auto.png) |
| Wikipedia 多步导航搜索 | 未计时（中途停止） | Agent 多次导航 Grace Hopper、COBOL、FLOW-MATIC、Harvard Mark I、Compiler，并发生多次页面读取/预算错误；长任务进展难判断，最终由用户停止。 | [15](tasks/15-stop-state.png)、[16](tasks/16-wikipedia-multistep-running.png)、[17](tasks/17-stop-after.png)、[36](tasks/36-wikipedia-control-run.png) |
| httpbin 表单审批与提交 | 未计时 | 首次提交前出现审批卡，写明目标 `httpbin.org/post`、按钮和拒绝后不执行；拒绝后停留表单、字段保留，Agent 表示不会重试。新会话仍选“按需确认”并表示等待审批，但再次提交时没有审批卡，POST 直接成功并回显表单数据。提交链路成功，但审批一致性存在高风险缺陷。 | [18](tasks/18-httpbin-form.png)、[19](tasks/19-httpbin-approval.png)、[20](tasks/20-httpbin-post-response.png)、[21](tasks/21-httpbin-no-card.png) |
| 错误模型、错误恢复 | 错误模型 6 次自动重试；恢复后重试 4.2 秒 | 名称 `aigate-fast-ux-invalid` 仍能成功返回（4.2 秒）；完全不匹配的 `nonexistent-model-ux-20261115` 经 6 次自动重试后出现“模型服务暂时不可用”卡，提供“重试 / 编辑后重发 / 详情”，详情有 HTTP 503 和 `no_available_provider`。恢复为 `aigate-fast` 后点重试成功（4.2 秒）。错误可恢复，但重试次数和服务端错误的解释成本偏高。 | [22](tasks/22-settings-attempt.png)、[23](tasks/23-error-test-start.png)、[24](tasks/24-model-retry-status.png)、[29](tasks/29-model-error-card.png)、[30](tasks/30-model-error-details.png) |
| 选区工具条 | 选区翻译数秒；问 Agent 4 秒 | 真实鼠标拖选出现“高亮、注释、翻译、问 Agent”；高亮、批注成功，翻译结果“她是计算机编程领域的先驱”，Inline Agent 对选文给出准确解释。问 Agent 弹窗上沿越出视口（bbox y=-119），标题及关闭按钮被裁切。Playwright `selectText()` 虽显示浏览器选区，但不出现工具条；真实拖选可触发。 | [25](tasks/25-selection-page.png)、[26](tasks/26-selection-toolbar.png)、[27](tasks/27-selection-highlight.png)、[28](tasks/28-selection-annotation.png)、[31](tasks/31-selection-translate.png)、[32](tasks/32-selection-ask-agent.png)、[33](tasks/33-selection-ask-result.png) |
| Alt+S 区域截图并问 Agent | 3.8 秒 | Alt+S 打开截图覆盖层；拖出 550×300 区域后 Copy / Download / Agent 按钮启用。发送给 Agent 后 PNG 成为待发送附件，模型正确识别 Grace Hopper。 | [34](tasks/34-alt-s-overlay.png)、[35](tasks/35-alt-s-agent.png) |
| 运行中排队与插话 | 未计时（后停止） | “排队”成功加入队列；“插话”提示“已插话，下一步生效”，但原任务随后仍继续导航到 Compiler。停止后队列仍显示 1 项及“任务已停止 · 发送下一条”。插话与停止后的任务/队列状态含义不够明确。 | [37](tasks/37-queue-interject.png) |

## 体验发现

## [P1] 按需确认模式下表单提交未稳定经过审批

- 现象：首次 httpbin POST 前审批卡可见，拒绝后 Agent 说不会重试；新会话仍显示按需确认，但第二次 POST 直接成功，没有审批卡。审批卡首次呈现清楚，后续绕过则令用户无法预期外部提交是否会暂停。（截图：[首次审批](tasks/19-httpbin-approval.png)、[无审批直接提交](tasks/21-httpbin-no-card.png)、[响应](tasks/20-httpbin-post-response.png)）
- 复现：1. 打开 `httpbin.org/forms/post` 并填写表单。2. 执行提交并在审批卡拒绝。3. 新建会话，保持“按需确认”，再次请求提交。4. 观察到 POST 成功且无审批卡。
- 期望：每次可能产生外部副作用的提交都按当前权限策略显示目标、操作和数据摘要；拒绝后再次提交仍须重新审批。
- 建议：检查审批状态是否跨会话/跨操作复用，确保执行器在每次副作用调用前以当前权限策略拦截；为“拒绝后再请求”和新会话场景增加实机回归。

## [P2] Wikipedia 表格提取误导航到 raw 页面并失败

- 现象：请求提取当前 Wikipedia 页面表格时，浏览器转到 `action=raw`，任务最终失败，用户看到的是页面导航变化而不是表格结果。（截图：[源页面](tasks/05-wiki-source.png)、[运行失败](tasks/06-wiki-task-running.png)）
- 复现：1. 打开 Wikipedia 含表格的页面。2. 请求提取页面表格。3. 观察页面 URL/内容变化到 raw，再看任务失败。
- 期望：读取当前 DOM 中的表格并交付结构化结果；如无法提取，应留在原页面并解释失败原因。
- 建议：避免将原始视图导航作为常规提取路径；失败时保留原标签和 URL，并显示具体的页面读取错误。

## [P2] “提取页面数据”与导出 CSV 的预期不一致

- 现象：快捷“提取页面数据”提取出两表但不直接产生 CSV；必须额外明确要求导出才得到 `customers.csv`。创建文件审批卡说明“创建文件、本机数据、中风险、可撤销”，但未直接列出文件名或内容摘要。Chrome 下载历史显示 UUID 文件名；本次没有独立验证下载文件内容。（截图：[CSV 审批](tasks/08-csv-approval.png)、[工作区文件](tasks/09-csv-result.png)、[下载历史](tasks/38-downloads.png)）
- 复现：1. 在 W3Schools 表格页点击“提取页面数据”。2. 检查输出，未见 CSV。3. 再明确要求导出 CSV 并批准创建文件。4. 点击下载，查看 Chrome 下载历史。
- 期望：入口文案清楚区分“提取”和“导出”；审批信息应包含目标文件名及可核对的数据摘要；下载文件名应有意义且与工作区一致。
- 建议：明确快捷操作是否包含导出；创建文件审批卡补充文件名、格式、大小/行数和可撤销范围；下载使用安全且可读的文件名。

## [P2] 只读模式阻止打开用于比较的新标签

- 现象：只读模式下任务没有实际打开第二个页面，而是回退到 `web_extract`；最终约 275.3 秒才完成，且没有完成真实跨页比较。自主执行模式则成功打开 MDN 并给出带来源的比较。（截图：[只读模式](tasks/12-read-only-mode.png)、[只读任务](tasks/13-readonly-running.png)、[自主跨页](tasks/14-crosspage-auto.png)）
- 复现：1. 选择只读模式。2. 要求打开另一页面与当前页面比较。3. 观察 `open_tab` 被阻止、任务改为提取当前页。4. 切换自主执行，重复后可打开 MDN。
- 期望：权限拒绝时及时、明确地解释“只读模式无法开新标签”，并询问是否改用已有页面或切换权限；不要长时间执行不能满足目标的替代路径。
- 建议：在工具调用被权限策略拦截时将限制反馈给 Agent 与用户，并给出明确下一步选项；缩短无效回退链。

## [P2] 插话确认后原任务仍继续执行后续导航

- 现象：点击“插话”后显示“已插话，下一步生效”，但原 Wikipedia 任务仍继续导航至 Compiler。停止任务后队列中仍保留 1 项，显示“任务已停止 · 发送下一条”，队列与运行状态可能让用户困惑。（截图：[排队/插话状态](tasks/37-queue-interject.png)）
- 复现：1. 启动多步 Wikipedia 导航。2. 任务运行中加入一条排队消息并点插话。3. 观察 toast 后原任务仍进行下一次导航。4. 停止任务并检查队列状态。
- 期望：插话应在明确的执行边界暂停/替换后续步骤，或清楚说明其只会在当前工具调用结束后交付；停止任务时应说明队列项将保留、丢弃或等待发送。
- 建议：让插话状态与实际交付时点一致；停止时同步呈现队列去向，并提供显式处理操作。

## [P2] Inline Agent 弹窗超出视口，标题和关闭控件不可见

- 现象：选区工具条的“问 Agent”能打开并返回准确回答，但弹窗 bbox 顶部 y=-119，标题和关闭按钮被窗口上边界裁切。（截图：[Inline Agent 打开](tasks/32-selection-ask-agent.png)、[回答](tasks/33-selection-ask-result.png)）
- 复现：1. 在页面中部真实拖选文本。2. 点击“问 Agent”。3. 观察弹窗顶部超出视口。
- 期望：弹窗完整落在可视区域内，标题、关闭按钮及回答区均可见；窗口尺寸变化时仍保持可操作。
- 建议：弹窗定位后根据视口边界做夹取/翻转，并在窄视口和靠近边缘的选区位置复核。

## [P3] 停止后的短暂“交接响应超时”提示与最终状态不一致

- 现象：用户确认停止后，短暂出现红色“交接响应超时，正在确认草稿归属”，随后状态显示“已停止 · 用户已停止”。最终停止状态清晰，但中间错误式提示会让人以为停止失败或发生数据问题。（截图：[停止中](tasks/15-stop-state.png)、[停止后](tasks/17-stop-after.png)）
- 复现：1. 启动长时间多步任务。2. 点击停止并确认。3. 观察短暂超时提示及后续停止状态。
- 期望：停止请求的等待过程和最终状态用一致的中性文案呈现；若确有草稿归属待确认，应说明对用户的影响。
- 建议：将可恢复的停止交接等待区分于任务失败，并在状态收敛后撤掉或更新临时提示。

## 其他观察

- 模型错误卡整体可恢复：错误卡提供“重试 / 编辑后重发 / 详情”，HTTP 503 与 `no_available_provider` 可在详情中找到；但完全错误的模型名仍自动重试 6 次，等待反馈偏长。另一个看似错误的模型名 `aigate-fast-ux-invalid` 实际成功，不能据此断言模型名校验失效；服务端可能接受别名/回退。（截图：[错误卡](tasks/29-model-error-card.png)、[错误详情](tasks/30-model-error-details.png)、[重试成功状态](tasks/24-model-retry-status.png)）
- 工具调用卡片和运行过程能展示工具/导航进展，但长 Wikipedia 任务出现多次读取/预算错误后仍继续推进，缺少足够明确的失败归因和预计剩余工作提示。（截图：[多步运行](tasks/16-wikipedia-multistep-running.png)、[控制状态](tasks/36-wikipedia-control-run.png)）
- 页面上的操作指针/状态胶囊在运行时可见：指针标记落在当前页面目标附近，右下角胶囊显示“Agent：等待模型响应”及暂停控制，下方另有“等待响应”状态。（截图：[多步运行状态](tasks/16-wikipedia-multistep-running.png)、[Compiler 页面状态](tasks/36-wikipedia-control-run.png)）状态信息可见，但与侧栏内的步骤/工具调用信息分处页面不同区域；长任务下用户需要同时扫视页面和侧栏。
- 权限模式菜单可读出“跟随全局 / 只读 / 自主”等模式；CSV 创建卡也呈现风险、本机数据、可撤销等要素，但关键审批信息尚缺具体文件目标（见 P2）。
- 真实鼠标拖选能触发选区工具条；自动化 `selectText()` 形成浏览器选区但未触发工具条。当前体验观察以人工鼠标操作结果为准，不把自动化选择差异当作产品缺陷。
- Alt+S 区域截图流程顺畅：截图区域大小可见，操作按钮在有效选区后启用，附件发送与图像识别完成。（截图：[截图覆盖层](tasks/34-alt-s-overlay.png)、[Agent 结果](tasks/35-alt-s-agent.png)）

## 总体评价

真实 LLM 对总结、表格抽取/文件生成、翻译、选区问答和区域截图识别均能产出有用结果；可恢复的模型错误也有重试入口。主要体验风险集中在副作用审批的一致性（P1），其次是失败时意外导航、权限策略导致跨页目标无法完成、插话/停止/队列的状态反馈，以及弹窗越界（P2）。长任务有真实导航能力，但多次读取或预算错误后仍持续推进，耗时与完成度不够可预测。CSV 下载动作虽出现在浏览器下载历史，但下载内容未独立校验，故不作为已验证的文件完整性结论。

## 前 5 优先建议

1. **先修复并验证按需确认审批一致性**：每一次表单 POST 等外部副作用都应经过当前策略审批，拒绝后重试和新会话均覆盖。
2. **失败时保留页面上下文**：Wikipedia 提取失败不应把用户带到 `action=raw`；明确显示读取失败原因。
3. **对权限拦截与目标不匹配及时止损**：只读模式无法开新标签时明确告知，快速提供可行替代/授权选项，避免近 5 分钟低效回退。
4. **统一运行控制状态机反馈**：明确插话何时生效、停止后队列如何处理，并让停止中的提示与最终状态一致。
5. **完善创建/下载文件与浮层的可操作性**：审批卡展示文件名和内容摘要，下载文件名可辨识；Inline Agent 根据视口调整位置。
