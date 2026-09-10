# T9 可信输入实际接线

这是 alignment-t9-brief.md 的可信输入子任务，不包含已完成的跨窗口聚焦与源码采集修复。目标是让现有 `click_element`、`click_at`、`input_text`、`press_key` 实际可选 CDP 后端，并以真实本地 Chrome 证明事件属性和页面效果。

## 入口设计与约束

- 四个既有工具新增可选 `backend: dom | cdp`，默认 dom。沿用既有能力分类、页面提交识别、目标快照和审批绑定；选择 cdp 不得降低现有风险分类。
- cdp 必须满足 enhancedControl 已启用、debugger 权限可用。显式选择 cdp 失败时不自动回退 DOM 或再次发送动作；模型不能通过 confirmed 扩大授权。
- 注册层接入受控 native input executor，后台复用现有 CdpPageController lease；最终连接到生产 createBrowserToolRegistry 的同一实例。不得只新增孤立服务或白名单。
- 复用 PageCommandSender/RPC 与现有 PageExecutor 的快照映射，新增必要的 prepare/validate/cleanup 协议。准备阶段仅定位、滚动、聚焦、选择文本，返回临时不可猜测 token 与 viewport 坐标；输入发生前校验 token、DOM 节点、revision、文档、遮挡和聚焦仍有效。
- 区分本项目 documentId 与 Chrome documentId：前者校验内容运行时身份，后者用于 Chrome 精确目标绑定。原始输入及敏感值不进入错误详情、日志或额外持久化记录。

## 最小覆盖

- click_element：定位索引，滚动到可见位置，使用 CSS viewport 坐标发送 mousePressed/mouseReleased；左右中键、1–3 次点击、shift/ctrl/alt/meta 修饰键必须正确。
- click_at：复用现有坐标空间转换和 approvalContext.targetToken；不能使用 DOM 路径“跳过扩展浮层”的命中结果直接向 CDP 点击，因为浏览器实际会点中浮层。遮挡或 Web Assist 自身 UI 在最上层时明确拒绝。
- input_text：只支持经过既有敏感/disabled/readonly 检查的可编辑元素，聚焦并替换预期范围后使用浏览器输入管线。若采用 Input.insertText，加入受控 CDP 方法表并实测 beforeinput/input 属性及实际内容。
- press_key：明确支持的常用控制键和可打印键，正确处理 key/code/virtual key/text、修饰位和 keyup。未能正确映射的键返回明确不支持，不能表面成功。
- 初始版本只覆盖顶层 document 与可准确定位的 open Shadow DOM；跨 frame 目标、未知 iframe 映射、不可验证命中均拒绝并报告范围。不可误把子 frame 坐标直接当顶层坐标。

## 生命周期与验证

- 每个 tab 输入串行化，避免两个操作互相改变焦点/选择/修饰键；等待中的操作仍可取消。
- 授权撤销、导航、detach、取消时释放 lease 与内容准备 token。acquire 晚到也必须释放。发送后结果未知返回 UNCERTAIN_SIDE_EFFECT，不能靠重放判断是否成功。
- 鼠标/键盘按下后失败需要清理按下状态；清理也可能产生默认行为，必须准确报告不确定，不能承诺通用回滚。
- 先加入失败测试，再实现：权限关、stale revision/document、未知 frame、遮挡、取消、晚到 acquire、部分输入失败不重放、修饰键/点击次数/文本替换。
- 真实 Chrome 本地 fixture 从 Agent 工具调用路径触发四类输入，断言 click/key/input 的 isTrusted 与实际值/次数；不得仅从测试直接调用 CDP 冒充工具接线。
- 改共享 tools/background/types/content runtime 前与 T5 协调；PageAgentApp 由 T5/T6 顺序修改，本任务通常不需触碰它。
- 所有 shell 使用 rtk，测试/typecheck 使用 rtk proxy pnpm；不改上游、不读.env、不提交、不连真实模型/网站服务、不派子代理。更新 alignment-t9-report.md，明确已验证范围与未支持场景。
