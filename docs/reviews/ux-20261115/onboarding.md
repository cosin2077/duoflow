# 首次上手与设置体验记录

## 范围与环境

- 体验对象：`0.86.4`，构建 `2b0b0418e888723b`，源码提交 `fe23255`；加载的是简报指定正式构建的临时副本。
- 浏览器：独立 Chrome for Testing 155，`:92` / CDP `9332`，独立 profile；屏幕 1600×1000。窄宽度检查使用 390×844。
- 走查包括欢迎页配置与三张任务卡、Options 六类设置、Side Panel 设置、错误配置、备份导出/导入，以及 news.ycombinator.com 上的真实模型任务。
- 未重新构建、未改源码、未提交；LLM Key 只用于临时浏览器配置，没有写入报告或截图。

## 发现

### [P1] 欢迎页“保存并测试”没有呈现测试结果

- 现象：填写有效配置后点击“保存并测试”，表单收起并显示“模型已配置”，页面没有成功/失败状态或耗时；进入完整设置后，模型状态仍为“尚未测试”。因此首次配置无法确认连接是否可用。（截图：[配置完成后的欢迎页](onboarding/03-welcome-result.png)、[Options 模型页](onboarding/101-options-1.png)）
- 复现：1. 在欢迎页填入有效 API Base、Key 和模型。2. 点击“保存并测试”。3. 打开完整设置 → 模型，查看测试状态。
- 期望：保留配置表单附近的测试中状态，并展示成功/失败原因及耗时；保存和测试结果应能明确区分。
- 建议：测试结束前不要把页面状态简化为“模型已配置”；将结果放在“保存并测试”按钮附近。

### [P1] 欢迎页示例卡片提示侧栏已打开，实际新开设置页标签

- 现象：点击“总结此页”“填表示例”或“比较两页”后，卡片变为“已复制，侧栏已打开”，剪贴板动作成功；但浏览器实际新增并切到 `options.html` 设置标签，没有进入 Side Panel。用户还需自行找回页面、打开侧栏并粘贴指令。（截图：[卡片反馈](onboarding/04-example-1.png)、[点击后打开的设置页标签](onboarding/46-example-tab.png)）
- 复现：1. 打开欢迎页。2. 逐一点击三张卡片的“复制指令并打开侧栏”。3. 观察浏览器标签和当前页面。
- 期望：在当前网页打开 Side Panel，并让用户能直接粘贴已复制的指令；若当前环境无法打开侧栏，应给出真实且可恢复的提示。
- 建议：将卡片成功态绑定到 Side Panel 实际打开结果；在无法打开时不要显示“侧栏已打开”。

### [P2] 设置搜索与扩展类型列表里没有 Lifecycle Hooks 入口

- 现象：Options 搜索 `Hook` / `Lifecycle` 返回“没有匹配的设置”；Side Panel 设置 → 扩展的扩展类型仅列出 Tools、Skills、System Prompt、JS 脚本、记忆，未见 Lifecycle Hooks。按本轮可见设置路径无法找到或调整 Hook。（截图：[Hook 搜索无结果](onboarding/24-search-hook.png)、[扩展类型菜单](onboarding/33-extension-types.png)）
- 复现：1. 打开完整设置并搜索 `Hook`。2. 打开 Side Panel 设置 → 扩展 → 扩展类型，查看所有选项。
- 期望：Lifecycle Hooks 有明确入口，或在搜索结果/扩展设置中给出对应位置与适用条件。
- 建议：将 Lifecycle Hooks 加入设置导航或扩展类型菜单，并让设置搜索可定位到它。

### [P2] 高级 Provider 设置未呈现多配置管理方式

- 现象：模型页显示协议切换、单一主模型字段；展开“Chrome Provider 高级设置”后只看到“配置名称”输入，没有新增、切换或管理多个 Provider 配置的可见入口。Side Panel 的模型设置也显示单一当前配置。本轮未找到多 Provider 配置管理路径。（截图：[模型高级 Provider 区域](onboarding/45-provider-end.png)、[Side Panel 模型设置](onboarding/27-sidepanel-settings.png)）
- 复现：1. Options → 模型。2. 展开 Chrome Provider 高级设置并滚至末尾。3. 查看是否有添加/切换配置的操作。
- 期望：若产品支持多 Provider 配置，应能直接看到配置列表、当前配置及新增/切换入口；若不支持，应避免用“Provider 高级设置”造成可管理多配置的预期。
- 建议：明确此处配置名称的用途，并补充多配置入口或能力说明。

## 其他关键流程结果

- **有效配置连接测试**：在 Options 模型页点击“测试连接”，按钮显示“测试中…”，随后绿色提示“连接成功（耗时 2077ms）”。欢迎页本身没有这一反馈。真实 HN 首页“总结当前页”完成，界面显示页面快照工具 1.6 秒、回答用时 11.8 秒；回答约 45 行，先折叠并提供“展开全文”。截图：[真实网页任务](onboarding/43-hn-summary.png)。
- **错误 Key**：显示“API 密钥无效或已过期，请检查密钥”；可直接改回 Key 后重试。截图：[错误 Key](onboarding/20-error-key.png)。
- **不存在的模型**：显示“网关没有该模型的可用服务，请检查模型名称或网关配置”；可改模型后重试。截图：[不存在的模型](onboarding/21-error-model.png)。
- **错误 API Base**：显示“无法连接模型服务，请检查网络、代理或 API 地址”，有方向性建议但不提供具体网络/HTTP 线索。截图：[错误 API Base](onboarding/19-error-base.png)。
- **备份**：在隔离 profile 导出 6.2 KiB 加密备份，用同一文件导入后显示“备份已导入”。截图：[已选备份文件](onboarding/37-backup-selected.png)、[导入状态](onboarding/42-backup-import-success.png)。
- **分类覆盖**：逐一打开概览、模型、Agent 与安全、交互、自定义扩展、任务、服务与备份；记录截图：[概览](onboarding/05-options-initial.png)、[模型](onboarding/101-options-1.png)、[Agent 与安全](onboarding/102-options-2.png)、[交互](onboarding/103-options-3.png)、[自定义扩展与工具](onboarding/104-options-4.png)、[任务](onboarding/105-options-5.png)、[服务与备份](onboarding/106-options-6.png)。交互页包含外观、快捷键与会话记录；自定义扩展页包含工具、Skills、提示词、JS 脚本和记忆编辑区。
- **窄宽度**：390px 下 Options 概览没有横向溢出；分类导航变为横向滚动，并提示“左右滑动查看更多分类”。Side Panel 设置页的六个分类仍可见，内容纵向滚动。截图：[Options 窄宽度](onboarding/31-options-narrow.png)、[Side Panel 设置窄宽度](onboarding/30-sidepanel-settings-narrow.png)。

## 总体评价 + 前 5 优先建议

设置内容覆盖面广，模型错误和备份导入反馈较易理解；Options 的测试连接能给出清楚耗时。首次上手的主要断点在欢迎页：配置测试结果不可见，示例任务声称已打开侧栏却把用户带到设置页。高级能力的入口也不够完整，特别是 Lifecycle Hooks 与多 Provider 配置。

1. 让欢迎页的“保存并测试”明确呈现真实测试状态、原因和耗时。
2. 修正三个示例任务卡片的打开目标与成功提示，使其实际进入 Side Panel。
3. 为 Lifecycle Hooks 提供可搜索、可从扩展设置进入的入口。
4. 明确多 Provider 配置是否受支持，并提供可发现的配置管理方式。
5. 对无法连接的 API Base 提供可操作的诊断细节，同时保留现有 Key/模型错误分类提示。
