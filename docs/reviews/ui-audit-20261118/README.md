# 界面审查与修复（2026-11-18，0.88.5）

真实构建（`apps/extension/.output/chrome-mv3`）加载进隔离 Chromium，配合本地 OpenAI 兼容 fixture，逐界面截图审查后修复。

## 覆盖范围

| 界面 | 状态 |
| --- | --- |
| 页面面板 | 空态（浮窗 / 最大化）、对话、运行中、窄屏 420px、明暗 |
| 原生侧栏 | 空态、对话、运行中、停止确认、历史、四类设置、320/360/400px、明暗 |
| options | 四类设置、1440px、430px、暗色 |
| 欢迎页 | 1280px、400px、暗色 |

## 修复清单

| 编号 | 问题 | 处理 |
| --- | --- | --- |
| S1 | 执行目标行首孤立字符（`127.0.0.1` 取首字符得 `1`） | 仅真实域名取首字母，IP/localhost 用地球图标 |
| S3 | 运行态「等待模型响应」与「模型正在生成回复」并存 | 底部进度行不再重复执行摘要的措辞 |
| S5 | 设置页脚 `Sync: chrome.storage.local` | 改为「设置保存在本机浏览器」 |
| S6/S8 | 中文安全卡的 `Execution`/`Guardrails`/`Scope` 英文角标 | 连同样式删除 |
| S9 | 描述末字孤行（562 + 28） | `text-wrap: balance` → 296 + 294 |
| S10 | 深色模式关闭态开关对比约 1.05:1 | 补深色 `--wa-settings-switch-off`，轨道改用该 token |
| S11 | Max Tokens 滑块线性 1–1,000,000，默认值占 6% | 对数映射，默认值占 79.6% |
| S12 | 430px 分类导航被切在半句 | 窄屏换行，四项完整 |
| S13 | 欢迎页「开始使用」竖排 4 行 | 单行不换行（94px → 37px） |
| S14 | 行内「完整设置」是带边框方块 | 改为文字链接样式 |
| S15 | 欢迎页无深色模式 | 页面级 token + `prefers-color-scheme` + `color-scheme` |
| S16 | 页面面板头部 9 个同权重图标 | 窗口控件前加分隔线（DOM 不变） |

## 经复测判定为误报

- **S2 侧栏标题被裁切**：标题按 12 字上限生成（`CONVERSATION_TITLE_MAX_LENGTH`），`textOverflow` 已生效但从未触发，无缺陷。
- **S4 停止确认条标题被裁**：`elementFromPoint` 与放大原图均显示标题完整可见，此前为缩放截图误判。

## 验证

- `pnpm typecheck`：通过。
- 定向单测：`settings` + `ChatShell` + `entrypoints/welcome` 共 385 项，378 通过；7 项失败为改动前既有（`SettingsView` 的 OAuth / Prompt 迁移用例），基线 worktree 同样失败。
- e2e：`options-reference-redesign` 5/5 通过；`inpage-panel-style`、`page-welcome-design`、`panel-control-feedback`、`r9-sidepanel` 的失败项已在干净 HEAD 上逐一复现，与本次改动无关（如快捷卡图标 34px vs 断言 40px、`wa-r9-sub-header` 旧结构）。
- 未覆盖：真实站点、真实模型网关的流式长回复、附件预览层、Mini HUD、Inline Agent。

## 截图

修复前标注图见本目录 `marked-*.png`（红框 + 编号），修复后见 `after/`。
