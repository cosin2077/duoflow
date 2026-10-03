# 当前验证记录

2026-10-03，在隔离分支 `feature/full-alignment` 实施固定上游 `0.74.0 / b0e4978` 的对齐与审查修复。测试使用本机 fixture 和独立 Chromium，不访问用户浏览器、Google 账号、VPS 或生产 Provider。

**已确认的实现问题已修复，本轮尚不能声明全面对齐完成。** Client 仍有 52 个 mapped 区域；严格账本检查如实失败。执行期间实际上游另提交 `0.74.1 / 317649d`，live audit 如实报告漂移，固定基线审计不受影响。功能/验收范围见 [alignment](docs/alignment.md)。

## 实际结果

| 检查 | 本轮结果 | 证据范围 |
| --- | --- | --- |
| Typecheck | 通过 | 全部 workspace 包，包含最终 Markdown 范围修正 |
| Build | 通过 | Extension MV3、Server、Companion；扩展 0.74.0，约 5.91 MB；保留既有大 chunk warning |
| Biome | 通过，36 warnings | vendor minified 精确排除；修复自有文件格式、导入和 hook 依赖；未关闭推荐规则 |
| Extension Vitest | 210 文件、1,790 项完整回归通过 | 对第二个实现提交执行；之后 Markdown 范围新增/修正另有 13 项针对性验证，不能将未重跑的总数冒充一次新全量结果 |
| Contracts / Agent Core / Companion | 64 / 184 / 26 项通过 | 固定 Git Provider/tool-output Oracle、普通单测；不证明外部模型 |
| Server | 217 项通过 | 本机 HTTP、Archive、Remote、鉴权等 fixture；未部署 |
| scripts | 44/44 通过 | 包含 2 项新增 Git replace/非法路径测试，临时共享对象仓库自动清理 |
| 完整 Chromium | 首次最终回归 **84/88 通过，4 失败** | 2 项旧设置截图已按严格上游视觉结果更新；2 项 Hook USER_SCRIPT 授权唤醒在 5s fixture 检查超时，未确认产品回归 |
| 最终受影响 Chromium | **6/6 通过** | 正常模式复查两项设置截图、两项 Hook、360/1280px 表格；不是更新截图模式的自证 |
| 关键严格视觉 Oracle | 通过 | 空态、完成消息、工具调用、流式、设置共享区、站点待保存范围、桌面暗色及移动明暗；保留原几何/像素阈值 |
| 新菜单浏览器验收 | 通过 | 两次工作台重开、菜单焦点/Escape、实际重命名，覆盖原 inert 问题 |
| 表格双运行时浏览器验收 | 360/1280px 通过 | 同模型 fixture 输入；单元格/对齐一致；键盘焦点、ArrowRight 横向滚动、页面不横向溢出 |
| 两轴复核 | 明确问题均修正 | 引用/列表围栏、表格前导正文、菜单动作焦点/inert/Tab、无效字段反馈与 Git replacement；独立 targeted 72 项通过，最终 Markdown 再复查 |
| audit:repo | 通过 | 既有仓库凭据模式扫描；不是全类别秘密检测保证 |
| 固定 upstream/index/server-parity | 通过 | b0e4978 输入；Server 36 AST 相同、2 原生增强 |
| source-ledger progress | 通过 | 39 文件、92 区域、80,697 行覆盖；Client 52 mapped、1 Oracle、1 原生增强 |
| 严格 source-ledger | **失败，52 mapped 未闭环** | 行覆盖、工具合同、关键链路和测试总数不替代全区完整行为差分 |
| live upstream | **失败，后续 0.74.1** | 317649d 的 busy/设置尺寸增量不属于本轮 0.74.0 验收 |

## 可复现入口

最终复核 Node `v22.12.0`，已有 pnpm `9.15.2`；合并后的复核结果见文末。沿用 pnpm；受限环境使用已有 `/usr/local/bin/pnpm`，不关闭身份验证、不迁移包管理器。

```bash
rtk proxy /usr/local/bin/pnpm --recursive --if-present run typecheck
rtk proxy /usr/local/bin/pnpm --recursive --if-present run build
rtk proxy ./node_modules/.bin/biome check .
rtk proxy node --test scripts/*.test.mjs
rtk proxy node scripts/audit-upstream-alignment.mjs
rtk proxy node scripts/audit-upstream-alignment.mjs --live
rtk proxy node scripts/generate-upstream-surface-index.mjs --check
rtk proxy node scripts/audit-upstream-server-parity.mjs
rtk proxy node scripts/audit-upstream-source-ledger.mjs --allow-incomplete

# apps/extension 目录
rtk proxy ./node_modules/.bin/vitest run --maxWorkers=1
rtk proxy ./node_modules/.bin/playwright test
```

源码 Oracle 从 sibling Git 对象读取固定提交，并禁用 `git replace`；工具注册自身回归读取仓库已存合同摘要。缺固定 Git 输入时报错，不静默跳过。后续 upstream 与当前固定证据分开维护。

## 验证边界与运维状态

1. 52 区域的所有可观察行为/失败恢复与全 UI 状态差分尚未完成；账本不抬高状态。
2. 外部真实 Provider、Google OAuth/Drive、生产 Server、完整 OOPIF/设备、实际用户 Chrome 生命周期和双向恢复未验；需先限定账号、目标和测试数据授权范围。
3. 两个 Hook 唤醒超时单独复跑通过；没有足够证据认定具体产品缺陷或确定其环境原因。
4. 自动审批拒绝 `git fetch origin`：未确认远端仓库归属与联网同步授权。只进行本地提交/合并，不宣称远端最新。
5. 本轮未 push、deploy、publish，未修改 sibling 工作区、生产配置或真实用户数据。

## 本地合并后复核

实现提交 `8d5a58a`、`e9b6b84`、`efb5f21` 已快进合入本地 main，保留原有 `b1dc8c3` 和所有祖先。主工作区重新从本机缓存安装锁定依赖，并通过全部包 typecheck/build、Biome、固定 upstream/Server AST 审计、44 项脚本测试及 16 项菜单/Markdown针对性测试。本机浏览器构建留在 `.output/chrome-mv3`，版本 0.74.0，可用于加载。

本轮 `full-alignment` worktree 和已合并功能分支已移除，既有 `kimi-features` worktree 保留。临时验证日志/本轮测试输出汇总后清理，没有执行远端写入。
