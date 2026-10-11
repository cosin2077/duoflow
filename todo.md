# 待办

目标：全面对齐 `../web-assist-server`，完善 Chrome 扩展的独立可用性。当前固定 **Client 0.79.6 / Server 0.23.0，090e9cf**。实现合同见[对齐清单](docs/alignment.md)，原生差异见[upgrade](upgrade.md)，唯一当前验证记录见[qa](qa.md)。

## 本轮已实施

- [x] 修复 TaskOutcome 超时哈希误判、旧核验覆盖新核验、待核验 Run 归属；持久配置/核验代际 CAS，条件证据不足保持 unknown。
- [x] 文件内容与确切操作回执共事务；提交阶段只读租约检查与 revision CAS，失租约/取消回滚；恢复只读对账，不重放写入。
- [x] ZIP、分析报告和记录回放接入独立结果及最近20次核验历史，保留条件、证据来源与观察时间。
- [x] Skill 指南加载回执绑定版本/hash/参数名/Run，关联该 Run 的独立核验；不以模型 record_result 证明成功。
- [x] `/model` 查询/设置/清除，Main/Inline接线、持久模型覆盖、下一任务生效、当前Run/Worker恢复冻结；晚到命令回执不清新草稿。
- [x] 录制v3输入定义/有序引用、会话去重、hash校验、完整最新请求展开、透明gzip、原子写入及有限瞬态恢复；ZIP含离线展开脚本。
- [x] 注解卡/锚点 hover与focus保留、250ms延迟关闭，阅读结果字段类型校验。
- [x] Server即时pull、删除waitMs发送、当前OAuth token合同、metrics/config同步；固定74工具、78上游行为文件和38Server源文件。
- [x] 网络Proxy参数零反射、原生webRequest双来源、存储恢复与预算缺段；已合main，不再是候选P1。
- [x] 主Agent五管理域会话审批；已合main；可靠性旧worktree及其产物因清理审批拒绝保留。
- [x] 自有控件不进入业务DOM编号；修复审批预检失败终结、跨任务回执关联及缺内部ID的误投影；核验区布局与FAB共享视觉修正。

- [x] 0.79.3 ask_user/render_ui持久会话组件、字段确定性校验、卡片本地交互与草稿、同任务接续、密码本地填写；新任务/停止/恢复不继承旧请求。
- [x] 新版指针、3秒撤销、减少动态效果；录制BOM精确解码，原生事务/重试/删除边界补验。

- [x] 0.79.6反思日志、设置脱敏导出；会话权限持久化、Main/Inline紧凑图标、显式权限关闭全局完全访问继承、忙碌禁改及首次发送前保存。
- [x] 输入原生可编辑性、首个按下事件回执不确定分类，实际隔离扩展已有值替换/焦点安全/真实OOPIF回归。

## 尚需完成

- [ ] A04/A06：54个Client区域的完整可观察行为/失败恢复/适用视觉验收。最新源码改变的41区unreviewed，11区mapped，2区保留既有完整证据；不以路径或单测数量代替区域完成。
- [ ] A07真实环境：现有Provider真实SSE和工具规划已通过；长流/取消、多模型仍待验。Google/Drive按用户本轮要求仅做逻辑检查，真实账号测试暂缓；Linux尚未建立环境（OrbStack Stopped、启动超时），非生产Server目标未指定。
- [ ] 用户Chrome/真实登录态：实际隔离Chromium OOPIF定向已通过；Kevin桥接仍报 `Codex auth token is unavailable`，未接管或重新授权账号。
- [ ] Linux/systemd/Bubblewrap实际隔离及双向外部归档恢复：本机fixture不能替代目标环境。
- [ ] 定位本机Chromium回归中的偶发终态等待/Worker权限唤醒超时；新profile定向通过，尚不能据此确定根因。
- [ ] 0.79.6完整区域双运行时/适用视觉验收；旧基线全量与192项回归不继承为当前通过。

任意网站表单或远程业务写入不能靠通用回执自动判成功；当前可对账范围是本地FileSystem/create_file。视频、rrweb、外部Agent入口与成功率对照属于后续增强，依赖见[M0–M9](docs/research/kimi.md)。
