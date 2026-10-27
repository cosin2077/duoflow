------
- [x] 鼠标指针的关闭也有问题，目前关闭了之后，刷新页面会突然出现一会儿，然后等一下才消失。这个关闭应该是持久化的，关闭了之后，只有在设置页面重新打开，页面才展示。也再优化一下关闭的动画过渡和倒计时。
  - **修复状态**：已修复。移除设置加载前同步初始化指针的逻辑，仅在 `topDocument && enabled !== false` 时才挂载；增加 160ms 平滑渐隐过渡。
- [x] FAB的左右吸附任然有问题，没有过渡效果
  - **修复状态**：已修复。修复 CSS 特异性导致 `[data-snapping]` 的 `left/top` transition 被后置规则覆盖的缺陷，恢复 0.28s `cubic-bezier(0.2, 0.8, 0.2, 1)` 平滑吸附动效。
- [x] 发送信息后会显示这个“无法同步当前会话“
  - **修复状态**：已修复。在 Background 启动时赋予 `chrome.storage.session` `TRUSTED_AND_UNTRUSTED_CONTEXTS` 权限，并在 `active-run.ts` 中针对 Content Script 限制增加完整的 try-catch 与 background 消息代理兜底。
- [x] 点击停止按钮无效，并且没有二次确认
  - **修复状态**：已修复。修复 routes.ts 中 target 为空时的权限拦截；在 PageAgentApp 与 Mini HUD 停止流程中对齐 upstream 二次确认模态框，提供“确认停止”与“取消”。
- [x] 设置页面样式错乱
  - **修复状态**：已修复。补齐 Provider 单选（OpenAI/Anthropic/Gemini/DeepSeek 等）及 Search 搜索源的样式规则，转换为优雅整洁的 Segmented Choice Chips。
- [x] 单独的配置页面就没必要弄成弹框的样式了，简洁的居中配置即可。不需要弄成弹框这种形式：外部有点透明度，居中是配置
  - **修复状态**：已修复。针对 `options.html` 重写 `.wa-settings-options` 样式，移除外部黑色半透明遮罩与固定高度限制，改为 `#f7f8fc` 全局背景、900px 居中卡片与流畅页面级滚动。

------
所有 6 项问题已全部交叉核实并修复完成，全量单元测试与 monorepo 构建验证通过。
------


------


------


------


------


------

------


------


------

