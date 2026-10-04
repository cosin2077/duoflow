# 当前验证记录

本轮实现固定Git `c2c8c4798c513d6bd58f08a476cbc8f98bc539c8`：**Client0.77.1 / Server0.22.1**。候选工作区 `../worktrees/alignment-0771`；从main `c7b4392`复用并集成 `alignment-0768` 的已提交成果，再补本轮缺口。使用专属Chromium profile加载实际MV3与本机HTTP/脚本化Provider，没有调用真实账号、OAuth或生产服务。

## 已验证

| 检查 | 结果与范围 |
| --- | --- |
| Typecheck | 五包通过；没有关闭规则 |
| Build | Extension、Server、Companion通过；MV3 manifest0.77.1，约6.08MB；既有chunk warning保留 |
| Biome | 退出0；41 warnings、2 infos，主要为既有测试与候选旧代码提示 |
| Extension | 226文件、1,934项全通过；后续仅清理已失效等待表与发现终态资源，相关152项定向复验通过 |
| Contracts / Core | 64 / 200全通过；含Gemini终止/输出预算/唯一ID、SSE取消及真实目标capability/digest |
| Server / Companion / scripts | 224 / 26 / 45全通过；Server含7项新沙箱初始化/失败/readiness回归 |
| 固定upstream / surface / Server AST | 通过；实际71项工具注册表、74上游行为文件、38 Server源文件（36 AST相同、2原生差异） |
| source-ledger progress | 通过；39文件、92区域、82,271行范围覆盖；Client52mapped、1oracle-verified、1native-upgrade-verified |
| 严格source-ledger | 保持不通过：52mapped；不以入口/字段合同、行映射或单测数量替代完整区域行为等价 |
| repo credential / diff check | 通过；不输出真实凭据 |

单测最终累计 **2,493项**。Server最初在构建前启动，22个失败来自缺少dist及依赖dist的夹具；三应用构建完成后正确顺序重跑224/224。默认嵌套pnpm仍受签名联网限制，使用已安装`/usr/local/bin/pnpm`9.15.2与包内bin；未关闭签名验证、未修改包管理器/锁定依赖。本轮执行环境Node22.12.0。

## 浏览器证据

完整首轮 **115/117**，仅失败于新输出上限标签未对齐与Oracle仍断言旧Serverhash；已按固定0.77.1原始源码修正，保留原几何/像素阈值，两项定向严格复验通过。之后完整重跑 **117/117通过（5.5分钟）**。最后补齐“摘要已保存而请求未清除”的幂等断点，两个恢复回归通过；该小修重新构建后，实际发现/预算/super/Worker恢复/停止/连续重启5项再次复验。完整117项属于前一冻结产物，最终小修证据按新增定向范围记录，不冒称又跑一轮117项。

实际步骤覆盖：八类独立业务夹具、DOM/表单/原件/下载/跨源iframe/跨Tab/504只读核对/接管；Worker停止与恢复、持久monitor、callable同run管理与调用/嵌套审批/超时/取消、Memory五域与设置跨页CAS、归档、Side Panel/页内面板、Markdown、CDP输入、Remote短轮询、流提前关闭及严格共享视觉。

新增工具发现E2E：search→精确get→代理写Prompt，页面/Side Panel实际等待审批，批准前配置保持旧值，批准后记录真实目标并持久保存。新增预算/压缩E2E：在设置UI编辑单轮输出上限12345、失焦保存、刷新重读，观察实际请求预算12345；guarded工具真实批准后super摘要，再继续主请求。初次夹具选错控件名称，按当前aria-label修正；状态诊断还发现批准执行没有active-map入口，已补approvalExecutions路径，3.7秒业务复验通过。

## 两轴复核与修复

Standards未发现阻断；事务包装重复属低优先级维护提示。Spec发现并修复：Gemini跨请求工具ID复用、代理任意请求头诊断泄露、schema默认值树的敏感数组/对象遗漏、Worker在工具组已提交后重启未先兑现压缩。公共接口回归与独立内存夹具均通过。

安全自动审核曾拒绝最初工具发现入口，担心沿用低风险代理capability/digest；该操作未执行。改为解析后从真实冻结定义重建权限和digest再进入原审批，critical目标暂停、执行0次的回归通过；安全替代已获自动审批并实施。

## 完整性与集成边界

本机fixture中的模型文案/completed不等于业务成功，八类夹具以独立服务器状态/字节核验。尚未验真实Provider成功率、真实Google OAuth/Drive、生产Server、用户Chrome/OOPIF、Linux systemd/Bubblewrap及完整双向外部恢复。71工具入口与主要参数合同通过亦不是54区域全分支等价。

主目录另有网站任务的未提交修改，涉及依赖及qa/todo/upgrade；本轮没有暂存、提交或覆盖这些内容。alignment-0768/kimi-features保留其原工作；新分支在全部验收后提交，主目录协调完成后再合并。没有fetch/push/deploy/publish，未修改上游。临时资源在收尾清理；只保留最终构建和可审查提交。
