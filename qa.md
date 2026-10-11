# 当前验证记录

2026-10-11。固定上游 **090e9cf41a5eb9161594d59307f532f6e4698b70，Client 0.79.6 / Server 0.23.0**；实施提交 `08e2839` 在 main。上游 Git replacement 已禁用，两次完整快照一致；本轮未 push、deploy 或修改上游。上一轮记录见 [0.79.3 历史快照](docs/validation/history-20261009-0793.md)。

## 本轮增量

- `record_reflection` 独立 IndexedDB 日志，主 Agent 在三种运行模式均可写，无额外模型请求或逐条审批；页面 UI、子 Agent、runtime 来源拒绝。200 条 / 1 MiB UTF-8 容量、事务串行、同站同会话重复报告去重；参数历史、写入和导出均脱敏，损坏数据保留，取消/失租约/写入失败不宣称已保存。不自动注入上下文、长期记忆或全量备份。
- Main/Inline 输入栏权限菜单及紧凑图标；首次发送前可创建绑定现有草稿 ID 的会话并保存权限。四选项持久化，显式策略关闭全局完全访问继承；新任务冻结 mode/fullAccess，运行、压缩和 Auto Steering 禁改，失败不改变已存配置，保存期间禁用发送。合成点击不能改变权限；Esc 恢复焦点。
- 输入可靠性收尾：只用浏览器原生 isContentEditable；mousePressed/keyDown 回执丢失立即视为 UNCERTAIN_SIDE_EFFECT。已有值替换、焦点转 password 拒绝、按 Tab 排队与取消、实际 OOPIF 精确 frame/nonce 验收见 [具体证据](docs/validation/reliability-input-oopif.md)。

## 验证

macOS、Node 23.11.1，复用现有依赖及仓库 runner，无依赖下载。单测/fixture不替代真实账号或生产验收。

| 检查 | 证据 |
| --- | --- |
| 新功能与输入定向 | 314 项通过；包含 Workflow、反思事务/容量/脱敏/策略、输入故障路径、消息保护、聊天菜单与 Inline。|
| 接线与存储回归 | 176 项中首次仅设置 section 清单漏新增项；修正后相应 Settings/Workflow/保护等 270 项中仅工具清单漏 record_reflection；该清单修正后 Runtime 21 项通过。非一次全量通过。|
| Contracts | 51 项通过。|
| Typecheck / Build | Extension tsc 和正式 MV3 0.79.6 构建通过，约 6.44 MB；已有 chunk 警告保留。|
| Scripts | 47 项通过；首次本机 HTTP 夹具 listen EPERM，授权本机重跑通过。|
| 固定上游 / Server AST / 账本 | 74 工具、78 行为文件；38 Server 源文件未变，36 AST 相同/2原生差异；39 文件/92区域/81,300行范围与hash检查通过。严格完成检查仍应失败。|
| 实际扩展 Chromium | 独立临时 profile 显式加载 0.79.6；本机 HTTP /脚本化 Provider。首轮8项7通过，反思工具已提交但Provider夹具未识别封装正文而重复规划；修正夹具后该项独立通过（4.6秒）。覆盖权限首次保存/刷新/隔离/禁改/合成拒绝/Esc，日志实际写入/脱敏/设置下载，可信输入5项与真实OOPIF1项。|

## 完整性边界

仍为内部试用基础，**不是全面行为对齐完成**：Client 41 unreviewed / 11 mapped / 1 oracle / 1 native，52 区域缺完整行为、失败恢复及适用视觉证据；Server 36 source / 2 native。mapped只是源码/路径映射。本轮没有继承旧全量浏览器/视觉结果为0.79.6通过。

Google/Drive按用户要求只检查逻辑，没有访问账号或资源。真实 Provider 长流/取消、多模型、用户 Chrome 登录态，以及 Linux/systemd/Bubblewrap、双向外部归档恢复仍未验收。本机 OrbStack 状态 Stopped，VM启动等待超时，没有据此声称 Linux 验证通过。

沿用 code-review 双轴固定提交复核；新增发现与收尾结果在本轮完成后补充。

## 资源与工作区

可靠性分支通过保留式提交/合并收拢到 main，没有恢复覆盖主工作区测试副本。旧 worktree 与其验证产物原地保留：自动审批拒绝 git restore、递归删除和整树复制，原因是不能证明全部内容归属/可能包含敏感状态，不换工具绕过。新的 runner 临时 profile、HTTP服务和页面随fixture关闭；不关闭用户浏览器或触碰用户数据。本轮输出目录被 .gitignore 排除，没有新产物入提交。
