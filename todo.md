# 待办

目标：全面对齐 `../web-assist-server`，利用Chrome原生能力改善可靠性和扩展能力。当前固定 **Client0.77.1 / Server0.22.1，c2c8c47**。功能与原生差异只维护在 [对齐清单](docs/alignment.md) / [upgrade](upgrade.md)，实际验证见 [qa](qa.md)。

## 本轮已实施

- [x] 官网以 Attio 当前页面重写为1.1.0；中英文、工作台/功能演示、菜单、实际扩展与CSV下载、安装/法律页及本地浏览器验证通过，见[调研记录](docs/research/website-attio.md)。

- [x] 审阅并集成alignment-0768已提交的资源五域、callable、Memory、任务用量、Remote短轮询、通知与设置/Esc/折叠成果。
- [x] Gemini输出预算、跨帧结束、MAX_TOKENS/SAFETY不派发、跨请求工具ID；流提前结束取消实际HTTP body。
- [x] 单轮输出上限设置、管理工具、导入导出与请求/上下文预算冻结。
- [x] 工具组后的compact/super、批准继续、Worker恢复首请求前压缩；完整原文及用户锚点保留。
- [x] search_tools/call_tool的run/document/digest绑定及真实目标审批；代理源码/任意请求头和schema敏感集合脱敏。
- [x] 内部结果隐藏/计数、分页进度与文件预览栈顶Esc。
- [x] Server0.22.1沙箱初始化/readiness/systemd同步；固定71工具合同、surface和源码账本。

## 尚需完成

- [x] 分支收拢：官网/Kimi未提交内容已保存、全部功能分支纳入main；2,494单测、122项Chromium及官网511条检查通过。3个worktree及4个功能分支已删除，Git仅剩main。
- [x] germany 官网已发布1.2.0审美优化版；远端617项、公网内容/下载与浏览器交互通过，旧站和回滚点保留，见[部署记录](docs/deployments/website-20261005.md)。
- [ ] A01最新增量：固定Client0.78.13/8dcf9ee；verify_js普通script/错误桥/CSP与资源失败、Script/Tool共享schema与审批前预检已补齐；会话JSONL/浏览器轨迹、实际请求JSON下载/沙箱预览与原图资产已随3e0d142合入main0ed8e21，复核及本机MV3通过；请求记录默认手动开启是登记差异，完整区域和真实环境仍待验；Main/Inline指针状态、显式暂停、隐藏撤销与离线Logo已实施，本机MV3六项通过；其余新版差异及完整区域继续逐项验收。整体账本继续0.77.1，详见alignment最新增量表。
- [ ] 被动网络参数消费：普通getter/XHR/iterator候选206定向、6实际MV3通过；Proxy反射可中断请求仍P1，暂不合main。原生webRequest测试变体1项验证可行，需产品接线及全合同恢复/类别/响应预览验收。
- [ ] Client0.78.14/b49f939：注解卡片/锚点hover和focus保留、阅读结果类型边界增量；网络367行哈希未变，整体仍未冻结为新基线。
- [ ] A04/A06：51个Client mapped区域的全部可观察行为/失败恢复/适用视觉差分；单测和映射数量不能替代区域完成证据。
- [x] A06上下文主链：自动持久摘要、完整输入预算复检、摘要中Worker恢复与已存摘要幂等复用通过；全分支差分仍属于A06未完成范围。
- [x] console-capture完整30行固定差分、页面500条历史/真实Worker恢复/clear/导航及文档水位防护通过；该区域提升native-upgrade-verified，见qa。
- [x] 网络观察固定330行的Fetch/XHR/WS/SSE/DOM/点击差分补强，复核缺陷已修；真实MV3网络、Worker和BFCache9项通过。已追加部分安装失败/八类getter恢复/同步ready重入、Fetch headers/clone/read/无body固定源差分及最新编辑区过滤；本机MV315项通过，同源iframe仅top接收为登记原生差异。完整区域仍为mapped；最新响应概要时序、UTF-8请求量/声明响应长度、耗时/安全错误名与WS/SSE连接归属已补，严格落盘和实际MV324项通过；重复内容脚本注入保持单指针/入口已有现场证据。完整367行全部可观察分支及源码区域验收继续待完成。
- [ ] A07：明确目标账号/数据后验真实Provider、OAuth/Drive、生产Server、用户Chrome/OOPIF和双向恢复；本轮本机fixture不代表外部验收。
- [ ] 真实Linux/systemd/Bubblewrap隔离与沙箱可用性；本轮launcher握手测试不代替目标部署。
- [ ] A09：大入口和历史内部兼容模块的独立维护评估，不删除旧用户数据。

Chrome后续增强按 [M0–M9](docs/research/kimi.md) 继续：任务基线/具体写入对账已有局部证据，独立TaskOutcome、Skill执行证据与录制/评测仍按实际依赖推进。

- [x] 经用户明确授权完成主 Agent 五管理域的会话审批接线；浏览器验证及合入状态见 qa。

- [ ] 第1项网络参数P1：零Proxy反射与正式只读webRequest已在隔离候选实施；API/HTTP来源明确分开、实际Run/call固定归属和预算缺段，定向/本机MV3已验；最终冻结复核和main集成待完成。
