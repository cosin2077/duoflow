# UX 实机体验任务简报（2026-11-15）

协调者：Antigravity（总控）。你是体验评审员，**本阶段只体验和记录，不修改任何源码，不提交 git**。

## 背景
- 项目：`/root/web-assist`，Chrome MV3 扩展 Web Assist（0.86.4），在网页旁对话的浏览器 Agent。先快速读 `README.md`、`docs/architecture.md`、`docs/product-review.md`（历史评审，避免重复报告已修项）。
- 正式构建已在 `apps/extension/.output/chrome-mv3`（HEAD fe23255）。**不要重新 build、不要改动 .output**，先把它复制到你自己的目录再加载：
  `cp -r /root/web-assist/apps/extension/.output/chrome-mv3 /tmp/wa-ux-<你的名字>/ext`
- 真实 LLM 配置（OpenAI-compatible）：
  - API Base：`https://run-aigate.ioplus.tech/openai/v1`
  - API Key：见 `/root/web-assist/local-LLM-key.md`
  - 模型：`aigate-fast`（备用 `aigate`、`dsv4`）

## 启动独立 Chrome（每人用自己的 DISPLAY / 端口 / profile，互不干扰）
```bash
N=<分配给你的编号>   # 见下方分工
mkdir -p /tmp/wa-ux-$NAME
Xvfb :$((90+N)) -screen 0 1600x1000x24 &      # 需要常驻
DISPLAY=:$((90+N)) /root/.cache/ms-playwright/chromium-1247/chrome-linux64/chrome \
  --user-data-dir=/tmp/wa-ux-$NAME/profile --remote-debugging-port=$((9330+N)) \
  --no-first-run --no-default-browser-check --disable-component-update --no-sandbox \
  --disable-extensions-except=/tmp/wa-ux-$NAME/ext --load-extension=/tmp/wa-ux-$NAME/ext \
  --window-size=1600,1000 about:blank &
```
用 Playwright 连上：`require('/root/web-assist/apps/extension/node_modules/@playwright/test').chromium.connectOverCDP('http://127.0.0.1:<port>')`（只用 127.0.0.1，不要用 localhost）。扩展 ID 从 `/json/list` 或 service worker URL 中读。页面面板在宿主页 `<web-assist>` 元素的 shadowRoot 里；Side Panel 可直接用标签页打开 `chrome-extension://<id>/sidepanel.html`；设置页是 `options.html`。
用完关掉你自己的 Chrome 和 Xvfb，**不要碰** :91 / 9333（协调者在用）。

## 体验方法
- 像真实用户那样操作：点击、输入、拖动、缩放窗口（1440×900、1280×800、窄屏 390–480）、键盘（Tab/Esc/Enter）、长时间等待。每个关键状态都截图，并**亲自看截图**判断视觉问题（遮挡、溢出、错位、对比度、跳动、文案）。
- 用真实网站（如 news.ycombinator.com、en.wikipedia.org、github.com、httpbin.org/forms/post）和真实 LLM 完成真实任务。
- 关注：首次上手是否顺畅、信息层级、反馈是否及时清晰、错误是否可理解可恢复、文案（中英混杂/术语/啰嗦）、一致性、性能/等待感、可访问性、BUG（功能不工作、状态错乱、控制台错误）。
- 也可在 `chrome://extensions` 查看扩展错误；service worker 控制台错误也算发现。

## 产出
写到 `/root/web-assist/docs/reviews/ux-20261115/<你的区域>.md`，截图放 `/root/web-assist/docs/reviews/ux-20261115/<你的区域>/`（PNG，可适当压缩数量，挑关键的）。格式：

```
## [P0|P1|P2|P3] 简短标题
- 现象：…（截图：<相对路径>）
- 复现：1. … 2. …
- 期望：…
- 建议：…（如能定位到源码文件/组件，附上路径，只读查找即可）
```
P0=阻断/数据安全，P1=核心流程明显受损，P2=明显体验问题，P3=打磨。最后附「总体评价 + 前 5 优先建议」。
完成后在 paseo 中最后一条消息里给出报告路径与条目数。
