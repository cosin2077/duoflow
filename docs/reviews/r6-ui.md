# R6 UI 实现与验收

基线 `eb04ffcfe2b8`；分支 `fix/r6-ui-slash`。规格与六张批准稿来自 `/tmp/r6ui/`，本轮只在独立 worktree 修改、提交，未合并、推送或创建 PR。

实现范围：

- `features/chat/slash-commands.ts`、`use-slash-command-autocomplete.tsx`、`Composer.tsx`：固定顺序、别名前缀、参数提示、单一选中态、combobox、IME 与 Esc；ghost 位于真实文字下方，复制字体 longhand，并原生监听 Shadow DOM 内的光标选择。
- `features/chat/StopConfirmBar.tsx`：复用的非模态确认条，默认确认焦点、两按钮 Tab 循环、保留草稿、外点/Esc/任务结束恢复。确认点击是提交点，异步草稿写入期间不再显示可取消的确认条。ChatShell、Inline Agent、Mini HUD 同步接入，删除 `confirmStop` 分支。编辑权转交隐藏输入框时，在可见区域复用同一确认条；编辑面切换自动关闭旧条，避免隐藏对话框占用焦点。
- `features/chat/CompactionFeedback.tsx`、`MessageList.tsx`、`ChatShell.tsx`：压缩系统行、计时 activity、折叠摘要、结果行、失败重试、toast；按实际 toast 高度预留空间，防止遮住重试；同一 compaction key 原位更新成功/失败。`workflow.ts` 与 `packages/contracts/src/messages.ts` 写入可选的原始/摘要 token 估算，旧数据降级；手动与自动压缩活动文案区分。
- `styles/tokens.css`：按原型实现菜单、确认条、摘要卡、窄容器与 dark。除规格 token 外，把 11.5px 窄屏字号及确认焦点阴影也定义为语义 token，保持原有样式门禁阈值。
- `e2e/r6-ui.spec.ts`、`features/chat/r6-ui.test.tsx`、Inline 与 workflow 测试覆盖验收；旧用例仅同步实际变化的角色、文案与停止确认步骤，未修改快照或放宽容差。

## 与设计稿的差异及验证边界

菜单/ghost/确认条/压缩反馈复刻原型组件几何与配色；真实扩展的导航、消息样式、权限与运行工具条继续使用已有实现，截图中的对话内容由本地 provider fixture 产生。因此截图不是整页 mock 的像素快照基线。

截图位于 [r6-ui/](r6-ui/)，为本机构建扩展在隔离 Chromium profile 中的实际页面，2x；覆盖 360/320/600/dark。`*-metrics.json` 保存 ghost 测量。普通标签页模拟侧栏没有原生 Side Panel 的端口生命周期，本轮沿用 R4C 的 editor 握手隔离；Agent、IndexedDB、草稿和 provider HTTP 仍为真实实现。读取运行状态直接使用当前 panel，避免通用测试 helper 打开 options 改变活动标签页。未宣称验证用户持久 profile、真实模型服务或生产状态。

## 验收清单

| SPEC §7 | 结果与证据 |
| --- | --- |
| 1 文字可见、ghost 基线/宽度 | 通过；正文非透明，ghost 宽度最大误差 0.0067px，基线偏移 0px（阈值 0.5px） |
| 2 `/`、光标、IME | 通过；单测与浏览器覆盖 |
| 3 hover/键盘单一高亮 | 通过；单测与浏览器覆盖 |
| 4 行高、无分隔、mono、11/12 计数 | 通过；32px 行高、0px 行分隔、mono、11/12 计数 |
| 5 别名、无匹配普通发送 | 通过；单测与浏览器覆盖 |
| 6 Esc 不冒泡、保留输入 | 通过；单测与浏览器覆盖 |
| 7 各入口停止确认、草稿/焦点恢复 | 通过；主对话/编辑权转交经浏览器验证，Inline/Mini 经单测验证；普通草稿保留，/stop 确认后清理 |
| 8 确认条窄屏两行/宽屏一行 | 通过；320/360 两行，600 单行 |
| 9 压缩进度/成功/失败/重试/旧数据 | 通过；真实 HTTP 进度/失败/重试/成功；旧数据与 300 秒超时单测 |
| 10 dark | 通过；ghost #7c8196，正文与次要文字 AA 断言 |
| 11 旧用例同步 | 已同步角色/文案/选择器；广泛回归残留红灯单列，未改快照或容差 |

## 门禁

| 门禁 | 最终结果 |
| --- | --- |
| `pnpm install --frozen-lockfile` | 通过，锁文件未变 |
| `pnpm typecheck` | exit 0 |
| extension 全量单测 | 318 文件，3424/3424 通过（`--maxWorkers=2`） |
| agent-core / companion / server | 306 / 101 / 246 通过 |
| `pnpm build` | exit 0；本机构建 0.83.0，source hash `4745a24ad87151ce` |
| style tokens / button accessible names | 均 exit 0 |
| `pnpm test:scripts` | exit 0，68 项通过 |
| `pnpm audit` | exit 0，No known vulnerabilities found |
| 改动文件逐个 Biome | 77 个适用文件逐个检查，0 error，保留 warning/info，未关闭规则 |
| R6 + sidepanel-narrow + R4C Playwright | 最终 9/9 通过，截图覆盖 360/320/600/dark |
| 广泛 e2e | 首轮 201：169 通过、29 失败、3 跳过；20 项单线程复跑：4 通过、16 失败；sidepanel-narrow 停止交接修复后通过，剩余 24 项 |

广泛回归不是全绿。4 项在 `eb04ffc` 隔离基线明确复现（iframe、callable、旧 Mini HUD 设置定位、空页面 upstream 视觉对照）；其余残留未完全归因，详见 [失败与复跑清单](r6-ui/e2e-failures.md) 和 [结构化结果](r6-ui/e2e-results.json)。没有改快照、放宽容差或修改这些业务功能来压绿门禁。

并行浏览器负载下 Settings 单测曾超时；降到 2 workers 后完整 3424 项通过。server 的已知 security EPIPE 未复现。旧历史弹层几何用例曾在 140ms 缩放动画中途读到 1px 差异，现等待动画结束，原有像素断言不变，最终通过。

最终日志在 `/tmp/r6ui-build-delivery.log`、`/tmp/r6ui-typecheck-delivery.log`、`/tmp/r6ui-extension-unit-final-verification.log`、`/tmp/r6ui-playwright-final-delivery.log`；其余门禁及逐文件 Biome 为 `/tmp/r6ui-*.log`。

## 交叉审阅

实现：Codex / gpt-6.1-sol；独立只读复核：Paseo Claude Code / `aigate`（配置别名，未获取网关上游模型身份），agent `289aef6f-1115-4529-ab8c-33cde55f3fd0`。审阅基于 `eb04ffc` 上的本轮差异，覆盖 hook、停止草稿/焦点、Inline、压缩 UI 与 token 数据口径；复核结论无必修项。所有测试与浏览器证据由主 agent 执行，reviewer 未执行测试。
