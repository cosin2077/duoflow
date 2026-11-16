# UI 复验截图（2026-11-16）

使用 Playwright 隔离 Chrome profile 加载本轮 `.output/chrome-mv3`，网页为本地 Provider fixture。`sidepanel.html` 作为扩展标签页验证；这不能证明 Chrome 原生侧栏窗口的宿主边框行为。所有截图均来自实际渲染的扩展构建。

- [短窗口首页，滚动到底部](page-welcome-720x520-scrolled.png)：内容区可滚动，输入框保留。
- [网页对话，320×520](page-conversation-320x520.png) 与 [720×520](page-conversation-720x520.png)。
- [侧栏，320×320](sidepanel-320x320.png)、[320×480](sidepanel-320x480.png)、[360×600](sidepanel-360x600.png)、[400×820](sidepanel-400x820.png)。
- [停止后重新生成](page-regenerated-after-stop.png)。
- [运行中的网页输入区，320px](page-running-320.png) 与 [400px](page-running-400.png)；[侧栏顶栏，320px 暗色](sidepanel-header-dark-320.png)。
- 设置布局：[紧凑](options-compact-1280.png)、[适当](options-medium-1280.png)、[宽松](options-spacious-1280.png)；[展开的通知](notifications-expanded-1280.png)。
