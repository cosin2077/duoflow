# 侧栏、配置保存与统一控件修复（2026-10-26）

本轮六项修复已进入本地 main。产品修复基线为 `188a1ba`，两轮独立审阅的最终代码提交为 `3ee33d6`；随后 `4a11a59` 仅澄清浏览器测试覆盖边界。合并提交为 `8a0f237`，与同期主线 `817cf82` 合并后的重复关闭按钮由 `5018225` 修正。未推送、未发布、未替换用户正在运行的扩展。

## 逐项结果

| 用户问题 | 确认的问题与修复 |
| --- | --- |
| 测试连接 payload | 源码基线是 16 tokens，用户抓包为 1 token，两者均过小。现在使用 1024 tokens，不强制 temperature 或厂商专有 thinking 参数；OpenAI 兼容适配器省略空 tools 数组。仍消费真实流的 finish，保留旧网关输出预算参数兼容和错误脱敏。连接成功只证明端点、鉴权及模型请求可用，不证明回答质量。未核验用户已安装构建为何仍发 1 token。 |
| AnySearch Key | 两处 AnySearch 表单均移除删除按钮，密码字段绑定当前保存值，眼睛按钮切换明文/遮罩；可直接编辑、清空，失焦或防抖保存。实机点击发现眼睛被输入框拦截，已改为独立 flex 布局；保留其它密钥既有的清除流程。 |
| 所有 select | 源码原有 17 个原生 select 全部替换为同一个自绘 combobox。实现方向键、Home/End、输入检索、Enter、Esc、Tab、外点关闭、禁用选项跳过、选中态和焦点恢复；弹层在所属 ShadowRoot/document 内按视口定位和翻转。无效已存值显示其真实值。option JSX 只作选项声明，不生成原生菜单。 |
| 全局保存失败 | 普通 Agent 配置保存不再依赖会话清理；仅调低会话上限时清理。数字字段在本地提示越界，Provider 防抖/连接测试/站点覆盖均先通过表单范围校验，避免导入 schema 的夹紧行为代替用户编辑。若配置已写入但清理失败，RPC 明确标记部分提交，UI 重取并保留已保存值、展示警告，避免假回滚；创建新会话时沿用既有清理逻辑。 |
| 控件设计语言 | 下拉、复选、单选、数字框和恢复按钮使用统一的颜色、圆角、边框、焦点和禁用样式。语义 input/textarea/button 保留输入法、键盘和无障碍能力；下拉弹层与控件外观自定义。 |
| 输入框缺失 | 原草稿读取拒绝没有 catch，导致 Composer 一直不渲染。现在保留读取中的输入区域，失败时显示明确提示与重新读取按钮；切换会话时不借用旧草稿。公开 React 回归覆盖失败后恢复，Chromium 检查桌面/窄屏输入区和侧栏页面切换后草稿保留。 |

扩展版本仍为 0.81.2；图标、品牌资产与上游油猴文件没有改动。上游参考文件是 `/root/web-assist-server/userscript/tampermonkey.web-assist.js`，未宣称本轮完成全部功能的差分验收。

## 交叉审阅与发现闭环

| 审阅方 | 配置与会话 | 固定范围与执行边界 | 结论 |
| --- | --- | --- | --- |
| Claude | provider `claude`，配置模型别名 `aigate`；`74030ece-cde9-4025-b8cf-030ca4e13907` | 只读树 `55400cc`，对象库核对至 `916fb02`；Round 2 固定树 `3ee33d6`；再核对 `8a0f237..5018225`。执行 git/源码检查，未跑测试、typecheck 或浏览器。 | Round 2 无 P1/P2；合并补丁正确。 |
| Grok | provider `grok`，默认配置模型别名 `cpa-grok-4.7`；`ffbd7703-45ba-491b-8dab-556423bdec64` | 与 Claude 相同固定提交及范围；独立源码审阅，未读其它审阅报告，未跑测试或浏览器。 | 发现两项保存边界，Round 2 确认均关闭，无新 P1/P2；合并补丁正确。 |
| 主会话 Codex | 负责唯一产品写入、复现、测试与本地合并 | 全部下列执行证据由主会话产生，不能归给独立审阅者。 | 公开交互回归及实际构建验证；剩余本轮 P1/P2 阻断 0。 |

实际复现并修复的审阅发现：Provider 数字 autosave 绕过 blur 校验；调低会话上限后 cleanup 失败导致已保存值被回滚；关闭的下拉按 Home 定位不正确。均保留修改前失败与修改后通过记录。

两项误报已撤回：`editorStatus` ref 每次 render 均由 state 导出，不会单独造成 busy 卡死；旧 `::after` 规则未声明 display，不能覆盖共享控件的 display:none，真实 Chromium 计算样式也确认无双箭头。已删除这两条死规则。

合并额外发现：同期主线新增 SettingsHeader 后，正文返回按钮与顶部关闭按钮重名。原有 `surfaces.test.tsx` 稳定报 multiple buttons；`5018225` 只移除重复正文按钮，保留顶部按钮的原 onClose 行为。两方均再次静态核对这一补丁。

## 验证记录

- 修复分支全量扩展：284 文件、2941 测试通过，`pnpm exec vitest run --maxWorkers=4`，日志 `/tmp/sidepanel-final-verified.log`。
- Provider 适配器：72/72，通过原 providers 与输出预算兼容套件；连接探测新增真实 adapter 请求体断言。日志 `/tmp/sidepanel-probe-minimal-red.log` 保留最后一次移除专有参数前的失败。
- 修复边界：3 文件 80/80；修正数字后恢复保存、部分提交保留值、Home 键均有回归。日志 `/tmp/sidepanel-review-boundaries-red.log`、`/tmp/sidepanel-review-fix-regression.log`。
- Chromium：加载实际构建的独立测试扩展，配置保存/重载、密钥实际点击、805/400 宽度全部可见下拉的定位和 Esc、1280/360 页面输入区、侧栏页面草稿与批注编辑共 5/5。分支及合并主线均通过，日志 `/tmp/sidepanel-r2-browser.log`、`/tmp/sidepanel-main-browser.log`。
- 扩展、agent-core typecheck、扩展 build、修改的 TS/TSX Biome 与 diff 检查通过。构建目录为 `apps/extension/.output/chrome-mv3`。
- 主线首次全量的重复关闭按钮失败已修复；并行运行构建、浏览器和多个测试进程时，还出现两处既有 5 秒测试时限超时。单独执行鉴权模式用例通过；最终主线复验结果见补充记录。

最终主线验收（产品代码 `5018225`）：

- `pnpm exec vitest run --maxWorkers=2`：**284 文件、2941/2941 通过**，175.76 秒，日志 `/tmp/sidepanel-main-final-all.log`。未放宽断言或测试时限。
- `pnpm exec playwright test e2e/settings-controls.spec.ts e2e/research.spec.ts -g 'composer inside|saves global|every visible settings|side-panel page|persists annotations' --reporter=line`：**5/5 通过**，24.2 秒。补充实际点击唯一的“关闭设置”后回到原草稿，日志 `/tmp/sidepanel-main-accepted-browser.log`。
- `pnpm --filter @web-assist/extension typecheck` 通过，日志 `/tmp/sidepanel-main-accepted-typecheck.log`；最终 build 通过，日志 `/tmp/sidepanel-main-final-build.log`。
- 本轮创建的修复、原版对照与三棵固定审阅 worktree 均已清理，已合并的 `fix/sidepanel-settings` 本地分支已删除；原有其它 worktree 保留。

截图保存在 `/tmp/sidepanel-settings-20261026/`：`composer-1280.png`、`composer-360.png`、`select-805.png`、`select-400.png`、`settings-controls.png`、`sidepanel-composer.png`。

## 已知边界

- `task-outcome.spec.ts` 的任务完成文本用例在本轮与原始 `188a1ba` 的独立全新构建上均失败，日志 `/tmp/sidepanel-baseline-outcome.log`、`/tmp/sidepanel-task-outcome-recheck.log`；单列为既有 E2E 失败，没有将其计入通过。
- 浏览器 runner 用标签页承载 `sidepanel.html`，该项证明渲染、布局与草稿切换，不证明 Chrome 原生侧栏窗口的 sender/RPC 全链路。该夹具会出现原生 sender 身份不匹配的会话读取提示，不能据此认定真实原生侧栏也有相同问题。
- 未替换用户当前加载的扩展，未用真实模型密钥调用生产网关，未做全部真实网站或全部上游功能验收。
- 主目录既有 `AGENTS.md` 未提交内容逐字保留；已有未跟踪的评审文档未纳入本轮提交。
