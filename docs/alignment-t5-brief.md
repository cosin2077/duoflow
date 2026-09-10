# T5 Reading Aid 完整功能

规格：alignment.md 第 8.1 节与 UI/设置矩阵。上游只读 `../web-assist-server/userscript/tampermonkey.web-assist.js` 中 `manage_reading_aids`、19555–21167、`bindHoldToExplain`。

先读现有 research/research-anchors.ts、text-quote.ts、source.ts、routes.ts、completion.ts、clips.ts、PageAgentApp 的翻译路径及 ResearchAnchorRecordSchema。复用 researchAnchors 表与 TextQuote，不添加平行的翻译表。

## 接口和落点

- contracts/research.ts 统一结构化 reading aid 字段，保持既有 translation/agent 记录能读取；新增 explanation 与来源、context。存储数据应有稳定ID、pageKey、anchor、创建/修改时间；保留旧content作为边界转换后统一渲染，禁止双份权威状态。
- 后台 ReadingAidService 负责列表/校验/配额/去重/合并/事务；页面 executor 负责精准且不歧义的定位和渲染，模型不能指定别的document作为写入目标。
- 新 manage_reading_aids 工具按上游 action/schema，实际进入 createBrowserToolRegistry；Tool Runtime 按 action 强制写操作批量确认，不信任模型 confirmed 参数。read_only不能写页面阅读辅助。
- preview/apply 中上下文和锚点通过现有 sender/target/document校验。丢失、歧义、重叠、批内重复返回明确分类；写入后再投影DOM，render失败如实报告而不虚称已显示。
- Research completion 结构化 prompt与解析、来源URL http(s)校验、可取消/超时/限额；需要搜索时仅通过已允许只读研究工具，不开放任意页面代码。
- PageAgentApp 接通 translation/explanation 卡片、复用在途任务/已存记录、重试/删除/取消/刷新恢复。组件调用T3的root/focus helpers。
- holdToExplainEnabled默认true，可按站点覆盖；Alt/Option pointer拖选控制器，排除可编辑/敏感/UI区域、阻塞modal；失焦、pointercancel、修饰键释放、中止和导航清理。
- 摘录列表与schema union消费者全部处理新kind；现有备份使用该schema自然保存新数据，覆盖恢复测试。

## 必须验证

单批30、来源5、200记录/512KiB边界；before/after歧义、重复/交叠、来源拒绝、保存失败不渲染、取消/旧document不写、并发事务、防原型污染；手势触发/取消/禁用；真实扩展本地页面批注恢复与卡片交互。

此任务不得同时与T4改tools.ts或共享index；如果T4在运行，先完成research自包含模块，接线由主代理协调。所有shell用rtk/pnpm；不写上游、不读真实凭据、不联网调用真实模型、不提交、不派子代理。报告 docs/alignment-t5-report.md。
