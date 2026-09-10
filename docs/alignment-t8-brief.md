# T8 全量归档与跨站历史

读alignment.md第8.3节、上游 archive-contracts.ts/archive-repository.ts和userscript归档模块，以及现有backup/export/import、Drive、database。独占backup/drive与archive模块；公共contracts/repositories待T4/T5交接。

目标实际对齐上游 archive v1 chunk/snapshot 路由。不要仅保存自定义PortableBackup字段后声称上游能还原。显式定义转换和未能映射信息；当前PortableBackup v2加密导出继续独立支持。

- 统一globals/sites/coverage manifest及hash chunk校验，验证上游schema，分块上限、缺失/损坏/多余/重复/字节限制与断点重传。
- 从IndexedDB一致性快照生成包含所有站点会话/Inline/消息/阅读辅助/附件/任务的数据，保留准确counts/known/missing origins。所有原生额外数据必须可往返或明确扩展格式，不能静默丢失。
- Server adapter 与 Drive adapter 复用同一归档服务，提供snapshot list/create/restore/delete（仅协议支持动作）、进度/失败/重试；不要擅自invent服务端路由。
- 恢复前完整验证、创建恢复前快照、独占恢复门禁，事务写入与失败回滚；其他运行/队列/插件写入必须与门禁协调，恢复权限不自动放大。未实现全局门禁不能宣称原子全量恢复。
- serverAutoBackup/driveBackupSecrets与自动备份状态、时序去重、恢复时暂停自动运行；秘密备份选择必须显式，默认不泄露。
- 全站历史只读搜索/分页/来源预览，不能直接把另一origin旧Run带入当前页执行；继续需创建当前目标绑定。
- 真正接线后台RPC、设置UI/历史入口，而非只新增库。T5/T6共享UI需顺序协调。
- 单测/本地Server fixture验证schema互操作、hash破损、缺块、并发、取消、存储失败、恢复前快照与关联引用、全站历史。不得连接真实Drive/Server或读取凭据，不提交，不派子代理。报告docs/alignment-t8-report.md，未完成准确写明。
