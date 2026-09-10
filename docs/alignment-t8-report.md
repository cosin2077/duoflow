# T8 全量归档实施记录

## 当前状态

部分完成：修复 PortableBackup v2 的 IndexedDB 跨表一致性导出。archive v1 的转换、Server/Drive 接线、全局恢复门禁、跨站只读历史尚未实现，不能据此认定全量归档对齐。

## 一致性导出（2026-09-10）

`features/backup/export.ts` 的 21 张导出表此前分别读取。新增一个第二连接在会话读取后、消息读取前删除关联消息的回归；旧实现得到有 messageIds 的会话，但消息集合为空。现在全部读取处于同一个 IndexedDB readonly 事务，导出保留完整原消息，并发删除在事务后仍正常完成。Blob 转码在事务外进行。

验证：

- `rtk proxy pnpm --filter @web-assist/extension exec vitest run src/features/backup/backup.test.ts`：先复现 1 failed / 6 passed，修复后 7/7 通过。
- `rtk proxy pnpm exec biome check --write apps/extension/src/features/backup/export.ts apps/extension/src/features/backup/backup.test.ts`：通过。

范围限制：设置仍在调用方读取，未与 IndexedDB 形成原子快照；未解决全局恢复锁、存储配额、恢复期间的其他运行写入或 archive v1 互操作。

## 上游协议核对

上游 `src/http/archive-contracts.ts` 使用 `web-assist-archive` version 1，UTF-8 字符串 chunk 上限 512 KiB、裸 64 位十六进制 SHA-256、严格 snapshot/device/revision 标识；提供 chunks check/put/get、snapshot create/list/get，没有 snapshot 删除路由。

上游 Client 还验证 globals.settings/siteData、站点 origin/convData/inlineConversations/runtimeTasks、辅助字段 JSON 字符串、真实 counts 和 coverage。仅让 manifest 通过 Server schema 不代表 Client 可以无损恢复；必须显式转换原生额外数据并记录格式边界。

## 新增 archive v1 适配层（进行中）

`features/backup/archive.ts` 提供严格 manifest/part、UTF-8 分块、SHA-256、来源覆盖、内容数量和取消校验；`archive-transfer.ts` 提供先校验本地块、增量上传缺块、最后发布 manifest、下载后全量复验与分页列表；`server-archive.ts` 将其接到现有 ServerClient 的 `/backups/chunks/*` 和 `/backups/snapshots*` 路由，并复用鉴权、超时和取消。

相关测试当前覆盖本地与冻结上游 Client 校验、Server 路由响应身份、缺块/损坏/重复、断点重传和取消；`archive.test.ts` 当前 16/16 通过。尚未接入设置页面、自动备份调度、Drive adapter 或 IndexedDB 全量转换，因此仍不构成完整 T8 交付。
