# T7 Server Shell 与 TTS

读 alignment.md 第10节与上游 src/http/routes/vps-routes.ts、src/http/contracts.ts、userscript的serverShell审批执行逻辑。仅实现客户端，不实现服务端命令执行器，不连接VPS或真实API。

- 接续 T2 协商。仅Server明确声明server_shell及合法metadata时暴露；CODE_EXEC映射critical、web不可信、replay never。借用现有授权和执行来源约束，不能凭模型confirmed批准。
- POST /vps/exec需解析成功/拒绝/需要审批。需要审批时 UI显示原命令预览/风险/理由/到期，明确用户选择后 POST approve 携commandHash；拒绝/取消/超时清理deny。两次审批身份必须绑定run/call/server连接代际/审批id/hash/expiry，过期或地址/用户切换禁止批准。不能把上次普通工具授权当成本次Server审批授权。
- 复用持久 tool approval 机制；若确需独立审批类型集中扩展contracts，不用另一个window.confirm。结束/刷新/worker中断如何处理明确记录，未知执行结果禁止重放，保留uncertain。
- 请求deadline适配120秒Shell，不沿用8秒探测超时；外部abort需保留reason，deny清理独立短deadline。绝不因响应丢失再发exec。
- Server工具和选区朗读复用受控Server TTS服务；当前选区Companion/browser路径保留为显式额外模式。不要把token发到content，后台请求音频，只发受控音频；取消切换停止播放，撤销清理，服务未配置错误如实呈现。
- 聚焦fixture测试：6/7工具、合法批准/拒绝/过期/hash错误/连接切换/取消/网络丢失与不重放，MP3/200JSON错误/401/TTS停止。T5/T6在改PageAgentApp时先完成独立模块再交接UI入口。
- 不提交、不派子代理、不读.env。报告docs/alignment-t7-report.md。
