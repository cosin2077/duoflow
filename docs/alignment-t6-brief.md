# T6 同页设置外壳

权威规格 alignment.md 第4节。实现同页 Shadow Root 普通设置 + 受信任秘密/权限编辑入口；复用既有组件，不把整个含秘密的 SettingsSnapshot 发到 content。

- 先读 SettingsView/source/routes/access、background-handler 与 router。页面普通设置采用独立严格 public projection 和 patch schema；只允许交互/显示/快捷键等不扩大权限的字段，agent授权/模型秘密/services/extensions代码仍受 trusted origin 限制。用既有 shared contracts，不平行重定义同一字段。
- PageAgentApp 设置按钮打开 root 内 SettingsShell，支持关闭/Escape/焦点/保存/失败/即时生效。普通字段复用原组件或提取共用组件；保留完整设置受信任入口。明确页面设置是完整设置入口的分层，不声称尚未内嵌秘密表单已视觉100%一致。
- 安全 RPC 根据 content sender 绑定站点/文档，不接受任意origin；不能放宽 settings.get/save 原 trusted 路由；public response无secret、脚本正文或身份数据。服务状态仅受控摘要。
- T5 若在改 PageAgentApp，先完成独立 SettingsShell/合同/route/tests，等其完成再接线；T4/T5可能改 shared index，避免覆盖。
- 测试：恶意patch未知/权限字段拒绝，普通更新不清除密钥与其他设置；UI开关保存、失败重试、root焦点/Escape；实际扩展本地测试打开同页设置。
- 每次检查共享工作区改动；不提交、不改上游、不读取.env、不联网真实API、不启动子代理。先失败测试再实现。记录 docs/alignment-t6-report.md，真实差异保留到矩阵。
