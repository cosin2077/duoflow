# Web Assist 严格 Oracle 对齐实施计划

**目标：** 以当前 31,185 行 Client、3,527 行 TypeScript Server 和真实渲染为唯一 Oracle，完成 Chrome 扩展的 UI、行为、协议、持久化和异常分支对齐，并交付经验证的 Chrome 原生升级。

**技术栈：** pnpm workspace、TypeScript 5.9 strict、WXT/Chrome MV3、React、Zod、Dexie、Biome、Vitest/Node Test、Playwright Chromium、Node TypeScript Server、可选 Native Messaging Companion。

**设计：** `docs/superpowers/specs/2026-08-29-web-assist-strict-oracle-parity-design.md`

## 全局约束

- 上游只读取 `../wuji-bot/tampermonkey.web-assist.js`、`../wuji-bot/web-assist-server`、`../wuji-bot/tampermonkey.web-assist-ui.png` 及其现有测试，生产代码不得依赖 sibling 或 `archived/`。
- 默认 `<all_urls>` 常驻注入；不改成 `activeTab` 优先。
- 先产生正确失败的 Oracle 测试，再修改生产实现。
- 只使用隔离、可删除的 Chromium profile；不得启动或控制用户日常 Chrome。
- 每个阶段只在证据完成后更新状态；现有 `43/43` E2E 不作为全面对齐证据。
- 保留 `todo.md`。最终清理测试 profile、临时截图/报告、fixture Server、Native Host 和进程。

## 阶段 0：纠正完成声明

- [x] 将能力矩阵全部遗留 `verified/native-upgrade` 统一判定为失效并降级解释为 `implemented-awaiting-oracle`；首个 0.26.1 行已显式重建。
- [x] 修正 `upgrade.md` 中未经双运行时 Oracle 证明的“已实现/全部保留”措辞，区分候选实现与已验证升级。
- [x] 在 README/矩阵中明确当前构建不是全面对齐交付，防止旧测试再次被解释为完成。

## 阶段 1：逐行源码覆盖账本

**文件：** `scripts/audit-upstream-source-ledger.mjs`、对应测试、`docs/upstream-source-ledger.json`

- [x] RED：空账本、行号空洞、重叠、越界、区块哈希漂移、未审阅区块和缺少证据均必须失败。
- [x] GREEN：实现严格账本解析与审计，输出每文件总行数、覆盖率、状态计数和未完成区块。
- [x] 将当前 Client 31,185 行和 Server 3,527 行按语义控制流建立连续区块；上游漂移后受影响区块自动回退为 `unreviewed`。
- [x] 逐区块阅读源码，记录函数/状态/存储/RPC/UI/异常/依赖；当前 80/80 区块为 `mapped`，不得把 mapped 解释为 Oracle 等价。
- [ ] 生成工具、设置、存储键、路由、CSS/DOM selector、事件和错误文案索引，用于发现漏项，不用于直接标记完成。

## 阶段 2：真实上游运行 Harness

**文件：** `apps/extension/e2e/oracle/**`、`scripts/oracle/**`

- [ ] RED：没有加载最新上游哈希或 GM shim 调用未覆盖时，harness 必须失败。
- [ ] 建立隔离 fixture 页面、确定性 Provider、Server、时钟、随机源、文件和状态种子。
- [ ] 在浏览器中直接加载 sibling userscript；实现 `GM_getValue/setValue/deleteValue/listValues/addValueChangeListener/removeValueChangeListener/xmlhttpRequest/download/openInTab/notification/registerMenuCommand` 等实际被调用接口。
- [ ] 记录 GM 存储、网络、Server、下载、通知、Tab、DOM 事件和 console；未知 GM API fail-closed。
- [ ] 每次运行校验 Client/Server/UI 哈希，禁止静默使用缓存副本。

## 阶段 3：双运行时视觉 Oracle

- [ ] RED：故意改变一个关键 token/布局，确认像素差分和几何断言同时失败。
- [ ] 实现同状态种子下 `upstream`/`extension` 两套场景驱动和截图命名规则。
- [ ] 输出基线、实际、diff、差异比例、感知指标和关键节点 geometry JSON。
- [ ] 覆盖 FAB、Main、Conversation、Composer、Settings、Library、Selection、Annotation、Translation、Inline、Preview、Approval、Toast/Notification 全状态矩阵。
- [ ] 覆盖桌面、390px、明暗主题、reduced-motion、长/密集内容和错误态。
- [ ] 人工逐屏核查 diff；只允许记录充分理由的平台字体栅格差异，不允许给业务 UI 建宽松 mask。

## 阶段 4：逐域行为迁移

每个域执行同一闭环：阅读并更新账本 → 写行为差分 RED → 最小实现 → 单元/契约 GREEN → 真实双运行时 E2E → 视觉状态 GREEN → 更新矩阵与 `upgrade.md`。

- [ ] 配置、GM 存储、Drive、会话并行与运行状态。
- [ ] 长程变量、技能、记忆、跨页任务和恢复。
- [ ] DOM snapshot、页面事件、选择上下文、网络/DOM/console/mouse 观察。
- [ ] 页面编辑、create_ui、搜索、截图、预览、附件、自定义工具。
- [ ] Server tools、fetch/fs/config/state/conversations/TTS/Remote Control 全路由及错误。
- [ ] 标注、CSS Highlight、Anchor、翻译、Inline Agent。
- [ ] Provider/SSE、子代理、Agent Loop、压缩、Auto Steering、ReasoningBank、用量。
- [ ] Markdown、会话/消息/设置 UI、浮动布局、启动/恢复/清理。

## 阶段 5：Chrome 原生升级

- [ ] 用 `tabs/windows/tabGroups` 完善跨 Tab/窗口/分组操作和后台任务寻址。
- [ ] 用 `scripting/debugger` 完善 DOM、HTML、JS、CSS、Network/source map 工作区与可逆 Overlay。
- [ ] 完善可视区域、元素和全页截图及 Artifact/视觉模型链路。
- [ ] 用 `userScripts` 提供独立授权、可撤销的增强页面控制。
- [ ] 完善 Native Companion 文件、系统 TTS、加密备份、诊断和权限生命周期。
- [ ] 对每项升级建立撤权、超时、中止、晚到提交、重启恢复和受保护页测试，并把验证结果简洁记录到 `upgrade.md`。

## 阶段 6：最终验收、CR、清理与提交

- [ ] 复读上游版本、行数、SHA-256 和工作树；漂移则只使受影响区块失效并重验。
- [ ] 运行源码账本审计、行为差分、视觉矩阵、完整 unpacked E2E、Server/Companion 集成测试。
- [ ] 运行 `pnpm typecheck`、`pnpm check`、`pnpm test`、`pnpm build`、仓库审计及 `git diff --check`。
- [ ] 分别执行 Standards CR 与 Spec CR，修复全部 Critical/High 和与用户反馈直接相关的 Medium。
- [ ] 清理测试 Chromium/profile、Server/Provider/Companion 进程、临时 Host manifest、截图、trace、报告和 ad hoc 脚本；保留正式回归基线。
- [ ] 确认生产代码无 GM/迁移兼容/`archived` 依赖，`todo.md` 保留，目录只含必要资源。
- [ ] 仅在全部 gate 通过后更新完成状态并创建范围清晰的提交；不 push。
