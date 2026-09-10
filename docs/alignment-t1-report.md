# T1 当前上游基线与审计修复

2026-09-10，基础工作已完成，非全部能力对齐完成。

- 上游路径改为../web-assist-server/userscript与独立Server src；Client 0.44.2，Server 0.12.0。
- 内置工具纳入AGENT_STATUS_DEF，共57项；设置53项。AST提取完整嵌套schema，规范化合同指纹。
- Server同一稳定文本用于hash与解析，两次完整快照含目录清单验证一致性，消除分别读取引起的TOCTOU。
- 重新生成surface index和源码ledger，变化区域保留unreviewed，不以mapped伪装行为已验证。
- Oracle支持GM_getResourceText。html2canvas资源仅是可执行canvas Promise fixture，用于桥接验证；不证明真实html2canvas截图等价。未知资源显式失败。

验证：主代理本轮运行 `rtk proxy pnpm test:scripts` 29/29通过；`audit:upstream:index`、`audit:source-ledger:progress`通过；调用auditUpstreamFiles并传当前UPSTREAM_BASELINE校验通过，无warnings。基线代理此前报告真实Chromium upstream-oracle 6/6通过。

完整严格ledger与工具完备性仍受T4/T5及全量差分约束。complete-tools已包含57工具断言，不删掉新工具或skip以掩盖待实现。

当前Client SHA-256：20111296124d447a0f237720446e0350de7183b6eb03906c9bedf2cb456d7842。
完整tool contract SHA-256：6871a488e11e0f1317092cf8071a863bf28f7e5dee132703ad2ca0b65e8faa33。
