import { PRODUCT_NAME } from "@web-assist/brand";
import type { Locale } from "./html.ts";
import { arrow, check, escapeHtml, icon, logo } from "./html.ts";

// Scenario controls are website navigation. The preview follows the extension's
// ChatShell, Composer and ApprovalPrompt rather than inventing a workspace UI.
export function productDemo(locale: Locale): string {
  const en = locale === "en";
  const t = (zh: string, english: string) => (en ? english : zh);
  const csvRows = en
    ? [
        "Title,Price,Date,Status,URL",
        "75% Tri-mode Mechanical Keyboard,$59,2026-11-20,In stock,https://shop.example.com/item/101",
        "Ergonomic Standing Desk,$189,2026-11-19,In stock,https://shop.example.com/item/102",
        "27-inch 4K IPS Monitor,$269,2026-11-18,Pre-order,https://shop.example.com/item/103",
        "USB-C 140W GaN Charger,$45,2026-11-18,In stock,https://shop.example.com/item/104",
        "Thunderbolt 4 Dock 12-in-1,$139,2026-11-17,In stock,https://shop.example.com/item/105",
        "Wireless Vertical Mouse,$39,2026-11-17,In stock,https://shop.example.com/item/106",
        "Monitor Light Bar Pro,$49,2026-11-16,In stock,https://shop.example.com/item/107",
        "Low-Profile Desk Mat XL,$24,2026-11-16,In stock,https://shop.example.com/item/108",
        "Noise-Cancelling Headset,$159,2026-11-15,Low stock,https://shop.example.com/item/109",
        "Aluminum Laptop Stand,$32,2026-11-15,In stock,https://shop.example.com/item/110",
        "NVMe 2TB External SSD,$129,2026-11-14,In stock,https://shop.example.com/item/111",
        "1080p Autofocus Webcam,$64,2026-11-14,In stock,https://shop.example.com/item/112",
      ].join("\n")
    : [
        "标题,价格,发布时间,状态,详情链接",
        "机械键盘 75% 三模,¥399,2026-11-20,现货,https://shop.example.com/item/101",
        "人体工学升降桌,¥1299,2026-11-19,现货,https://shop.example.com/item/102",
        "4K 27寸 IPS 显示器,¥1899,2026-11-18,预售,https://shop.example.com/item/103",
        "140W 氮化镓多口充电器,¥299,2026-11-18,现货,https://shop.example.com/item/104",
        "雷电 4 十二合一扩展坞,¥899,2026-11-17,现货,https://shop.example.com/item/105",
        "无线垂直人体工学鼠标,¥249,2026-11-17,现货,https://shop.example.com/item/106",
        "屏幕挂灯 Pro 无频闪,¥329,2026-11-16,现货,https://shop.example.com/item/107",
        "超大号细面桌垫,¥129,2026-11-16,现货,https://shop.example.com/item/108",
        "主动降噪头戴耳机,¥1099,2026-11-15,库存紧张,https://shop.example.com/item/109",
        "铝合金散热笔记本支架,¥189,2026-11-15,现货,https://shop.example.com/item/110",
        "2TB 移动固态硬盘,¥859,2026-11-14,现货,https://shop.example.com/item/111",
        "1080p 自动对焦摄像头,¥399,2026-11-14,现货,https://shop.example.com/item/112",
      ].join("\n");
  const csvContent = `${csvRows}\n`;
  const researchReport = t(
    "# 本地 LLM 推理引擎对比报告（官网示例）\n\n- **vLLM**：高吞吐在线服务首选，PagedAttention 显存利用率高 [来源 1]\n- **SGLang**：复杂多轮与结构化输出加速明显，RadixAttention 复用前缀 [来源 2]\n- **llama.cpp / Ollama**：单机桌面与跨平台部署门槛最低，支持量化模型开箱即用 [来源 3]\n\n这是本地预设示例报告。\n",
    "# Local LLM Inference Engines Comparison (Website Example)\n\n- **vLLM**: Top choice for high-throughput serving with PagedAttention [Source 1]\n- **SGLang**: Strong prefix caching via RadixAttention for multi-turn & structured output [Source 2]\n- **llama.cpp / Ollama**: Lowest setup barrier for desktop & quantized local models [Source 3]\n\nThis is a local preset example report.\n",
  );
  const cssDiff = t(
    "/* 最小页面改造样式（官网示例） */\n.sidebar-ads, .sticky-banner { display: none !important; }\n.article-main { max-width: 820px; margin: 0 auto; }",
    "/* Minimal page restyle CSS (website example) */\n.sidebar-ads, .sticky-banner { display: none !important; }\n.article-main { max-width: 820px; margin: 0 auto; }",
  );
  const compareSummary = t(
    "跨页对比结论（官网示例）：方案 B 综合性价比最高（¥199/月，含团队协作与 API），方案 A 适合个人轻量试用，方案 C 仅在需要私有部署时考虑。",
    "Cross-tab comparison summary (website example): Plan B offers the best overall value ($29/mo with team sync & API), Plan A fits solo light usage, and Plan C is only needed for private hosting.",
  );
  const scenarios = [
    {
      key: "teach",
      label: t("教我做一遍", "Teach me once"),
      symbol: "act" as const,
      address: "oa.example.com / timesheet",
      permission: t("按需确认", "Ask as needed"),
      title: t("演示学技能 · 工时提报", "Teach a skill · Timesheet"),
      prompt: t(
        "用刚才学会的工时提报技能，帮我把这周工时填了：项目填 Web Assist，周一到周五每天 8 小时，填完先别点最终提交让我确认。",
        "Use the timesheet skill I just taught you: set project to Web Assist, 8h/day Mon–Fri, and ask before final submit.",
      ),
      page: `<article class="demo-document"><span class="demo-document-kicker">${t("已录制技能 · 4 个语义步骤", "LEARNED SKILL · 4 SEMANTIC STEPS")}</span><h3>${t("每周工时提报", "Weekly timesheet")}</h3><p>${t("演示一遍流程即可沉淀为可复用技能，支持参数替换，提交前自动交给你确认。", "Demonstrate a flow once to save a reusable parameterized skill with human confirmation before submit.")}</p><dl class="demo-page-fields"><div><dt>${t("项目", "Project")}</dt><dd>Web Assist</dd></div><div><dt>${t("本周工时", "Weekly hours")}</dt><dd data-demo-field-state>${t("周一至周五 · 40 小时", "Mon–Fri · 40h")}</dd></div></dl><p class="demo-page-state" data-demo-page-status>${t("尚未提交", "Not submitted")}</p><span class="demo-selection-label">${t("表单示例，不连接真实系统", "Example form, disconnected from real systems")}</span></article>`,
      answer: `<p data-demo-action-description>${t("已按学会的技能填好本周工时。点击最终提交前，需要你的确认。", "Timesheet filled using your learned skill. Submitting needs your approval.")}</p><section class="demo-approval" data-demo-approval aria-labelledby="demo-approval-title-teach"><h3 id="demo-approval-title-teach">${icon("lock")}${t("Agent 请求权限", "Agent requests permission")}</h3><strong>${t("提交本周工时表", "Submit weekly timesheet")}</strong><dl><div><dt>${t("目标元素", "Target")}</dt><dd>${t("“确认提交”按钮", "“Submit timesheet” button")}</dd></div><div><dt>${t("填写内容", "Values")}</dt><dd>${t("Web Assist · 40 小时", "Web Assist · 40h")}</dd></div></dl><p>${t("拒绝后不会提交。此处只改变官网示例状态。", "Rejecting leaves it unsubmitted. These controls only update this website example.")}</p><div class="demo-approval-actions"><button type="button" data-demo-decision="reject">${t("拒绝", "Reject")}</button><button type="button" data-demo-decision="approve">${t("批准并继续", "Approve and continue")}</button></div></section><p class="demo-decision-result" data-demo-decision-result tabindex="-1" hidden></p>`,
    },
    {
      key: "overlay",
      label: t("改造当前页面", "Restyle this page"),
      symbol: "sliders" as const,
      address: "docs.example.com / portal",
      permission: t("按需确认", "Ask as needed"),
      title: t("实时重构网页界面", "Live page restyle"),
      prompt: t(
        "帮我改造当前页面：隐藏右侧推荐栏和底部悬浮横幅，把正文区拉宽居中，并在表格右上角加一个「复制为 Markdown」按钮。",
        "Restyle this page: hide the right sidebar and sticky banner, widen and center the article, and add a 'Copy as Markdown' button to the table.",
      ),
      page: `<article class="demo-document"><span class="demo-document-kicker">${t("实时样式与功能注入 · 示例页面", "LIVE OVERLAY · EXAMPLE PAGE")}</span><h3>${t("老旧后台文档页", "Cluttered portal page")}</h3><div data-demo-page-before><p>${t("页面被右侧推荐栏和底部悬浮横幅挤压成窄条，且表格没有导出按钮。", "The main content is squeezed by a promo sidebar and sticky bottom banner, with no table export button.")}</p><div class="demo-mock-clutter"><span>${t("右侧推荐广告栏（待隐藏）", "Promo sidebar (clutter)")}</span><span>${t("底部悬浮横幅（待隐藏）", "Sticky bottom banner (clutter)")}</span></div><span class="demo-selection-label">${t("发送右侧示例指令，观察页面实时变化", "Send the preset prompt to watch the page transform")}</span></div><div data-demo-page-after hidden><p>${t("已清理 2 处干扰区块并将正文拉宽居中，同时为表格挂载了新功能按钮。", "Removed 2 distracting blocks, widened the reading column, and injected a new helper button.")}</p><mark>${t("实时生效：广告侧栏已隐藏 · 正文 820px 居中", "Applied live: clutter hidden · body widened to 820px")}</mark><span class="demo-mock-injected-btn">${t("已注入按钮：一键复制为 Markdown", "Injected button: Copy as Markdown")}</span><span class="demo-selection-label">${t("无需写油猴脚本，可随时撤销或保存", "No userscript coding required; revert or save anytime")}</span></div></article>`,
      answer: `<h3>${t("已完成页面改造并实时预览。", "Page restyle applied for live preview.")}</h3><ol><li>${t("隐藏右侧推荐栏与底部悬浮横幅。", "Hid right recommendation sidebar and sticky bottom banner.")}</li><li>${t("正文宽度扩展至 820px 并居中排版。", "Widened and centered the main reading column to 820px.")}</li><li>${t("在表格右上角注入「复制为 Markdown」按钮。", "Injected a 'Copy as Markdown' action button on the table.")}</li></ol><p class="demo-grounding">${t("仅在当前页面预览；如需刷新后自动生效可保存为站点脚本。", "Previewed on this page; optionally save as a site script to persist across reloads.")}</p><button type="button" class="demo-text-button" data-copy-demo data-content="${escapeHtml(cssDiff)}">${t("复制最小 CSS Diff", "Copy minimal CSS diff")}${icon("write")}</button>`,
    },
    {
      key: "compare",
      label: t("跨页对比看板", "Cross-tab board"),
      symbol: "write" as const,
      address: t("3 个关联标签页 · 竞品选型", "3 linked tabs · plan comparison"),
      permission: t("只读", "Read only"),
      title: t("交互式对比看板", "Interactive comparison board"),
      prompt: t(
        "读取我关联的这几个标签页，统一提取名称、价格、核心亮点和明显短板，生成一个可筛选、可排序的交互式对比看板。",
        "Read my linked tabs, extract name, price, highlights, and drawbacks, and generate a filterable comparison board.",
      ),
      page: `<article class="demo-document"><span class="demo-document-kicker">${t("跨标签页协同 · 3 个已关联页面", "MULTI-TAB · 3 LINKED TABS")}</span><h3>${t("云服务方案横评", "SaaS plan comparison")}</h3><div data-demo-page-before><p>${t("打开了 3 个定价标签页，信息分散在各自的长页面里，来回切换很难横向比对。", "3 pricing tabs are open across separate pages—hard to compare side by side.")}</p><dl class="demo-page-fields"><div><dt>Tab 1</dt><dd>${t("方案 A 定价页", "Plan A pricing")}</dd></div><div><dt>Tab 2</dt><dd>${t("方案 B 定价页", "Plan B pricing")}</dd></div><div><dt>Tab 3</dt><dd>${t("方案 C 定价页", "Plan C pricing")}</dd></div></dl><span class="demo-selection-label">${t("发送右侧示例指令，统一提取到交互看板", "Send the prompt to merge all 3 tabs into a filterable board")}</span></div><div data-demo-page-after hidden><p>${t("已从 3 个关联标签页提取统一字段，右侧可直接按特性筛选。", "Extracted structured fields from all 3 linked tabs—filter live on the right.")}</p><dl class="demo-page-fields"><div><dt>${t("方案 A", "Plan A")}</dt><dd>${t("¥99/月 · 个人轻量", "$15/mo · Solo")}</dd></div><div><dt>${t("方案 B（推荐）", "Plan B (Best value)")}</dt><dd>${t("¥199/月 · 团队 + API", "$29/mo · Team + API")}</dd></div><div><dt>${t("方案 C", "Plan C")}</dt><dd>${t("¥599/月 · 私有部署 + API", "$89/mo · Private + API")}</dd></div></dl><span class="demo-selection-label">${t("自动保留各方案原始链接，开箱即用", "Preserves original source links; works out of the box")}</span></div></article>`,
      answer: `<h3>${t("已生成交互式对比看板（点击标签实时筛选）。", "Interactive comparison board ready (click to filter).")}</h3><div class="demo-filter-bar" data-demo-filter-group role="group" aria-label="${t("筛选对比方案", "Filter compared plans")}"><button type="button" data-filter-value="all" aria-pressed="true">${t("全部 (3)", "All (3)")}</button><button type="button" data-filter-value="team" aria-pressed="false">${t("含团队协作", "Team sync")}</button><button type="button" data-filter-value="api" aria-pressed="false">${t("含 API", "Includes API")}</button></div><table class="demo-mini-table"><thead><tr><th>${t("方案", "Plan")}</th><th>${t("价格", "Price")}</th><th>${t("核心特性", "Highlights")}</th></tr></thead><tbody><tr data-plan-tags="all"><td>${t("方案 A", "Plan A")}</td><td>${t("¥99/月", "$15/mo")}</td><td>${t("个人轻量试用", "Solo light usage")}</td></tr><tr data-plan-tags="all team api"><td><strong>${t("方案 B · 推荐", "Plan B · Pick")}</strong></td><td>${t("¥199/月", "$29/mo")}</td><td>${t("团队协作 + API", "Team sync + API")}</td></tr><tr data-plan-tags="all team api"><td>${t("方案 C", "Plan C")}</td><td>${t("¥599/月", "$89/mo")}</td><td>${t("私有部署 + API", "Private host + API")}</td></tr></tbody></table><p class="demo-grounding">${t("依据：已关联的 3 个标签页内容。", "Based on the 3 linked browser tabs.")}</p><button type="button" class="demo-text-button" data-copy-demo data-content="${escapeHtml(compareSummary)}">${t("复制对比结论", "Copy comparison summary")}${icon("write")}</button>`,
    },
    {
      key: "extract",
      label: t("翻页导出 CSV", "Paginate to CSV"),
      symbol: "server" as const,
      address: "shop.example.com / list?page=1..5",
      permission: t("按需确认", "Ask as needed"),
      title: t("自动翻页流式采集", "Auto-paginate & export CSV"),
      prompt: t(
        "帮我自动翻阅当前列表的前 5 页，提取标题、价格、发布时间、状态和详情链接，自动去重后导出成 CSV 文件供我下载。",
        "Paginate through the first 5 pages of this list, extract title, price, date, status, and URL, deduplicate, and export a CSV.",
      ),
      page: `<article class="demo-document"><span class="demo-document-kicker">${t("无导出按钮列表 · 示例页面", "NO-EXPORT LIST · EXAMPLE PAGE")}</span><h3>${t("商品价格监控列表", "Product price catalog")}</h3><div data-demo-page-before><p>${t("当前位于第 1 页（共 5 页），页面不提供导出表格按钮，手工复制既慢又易错行。", "Currently on page 1 of 5 with no export button—manual copy-paste is slow and error-prone.")}</p><dl class="demo-page-fields"><div><dt>${t("当前页码", "Current page")}</dt><dd>${t("第 1 / 5 页", "Page 1 / 5")}</dd></div><div><dt>${t("导出状态", "Export status")}</dt><dd>${t("等待采集", "Waiting to capture")}</dd></div></dl><span class="demo-selection-label">${t("发送右侧示例指令，自动翻页并生成 CSV", "Send the prompt to auto-paginate and build the CSV")}</span></div><div data-demo-page-after hidden><p>${t("已自动翻阅 5 页并按详情链接去重，打包为带 UTF-8 BOM 的示例 CSV 文件。", "Auto-paginated 5 pages, deduplicated by URL, and packed a UTF-8 BOM CSV file.")}</p><dl class="demo-page-fields"><div><dt>${t("已采集页数", "Pages scanned")}</dt><dd>${t("5 / 5 页", "5 / 5 pages")}</dd></div><div><dt>${t("示例导出行数", "Sample CSV rows")}</dt><dd>${t("12 条示例记录（已去重）", "12 deduplicated sample rows")}</dd></div></dl><span class="demo-selection-label">${t("点击右侧按钮可直接下载 12 行真实 CSV", "Click on the right to download the 12-row sample CSV")}</span></div></article>`,
      answer: `<h3>${t("前 5 页采集完成（示例导出 12 条去重记录）。", "5 pages scanned (12 deduplicated sample rows).")}</h3><ol><li>${t("已按详情链接去重，并规范价格与日期列格式。", "Deduplicated by item URL with clean price and date columns.")}</li><li>${t("已添加 UTF-8 BOM，Excel 双击打开不乱码。", "Encoded with UTF-8 BOM so Excel opens cleanly.")}</li></ol><p class="demo-grounding">${t("点击下方按钮下载包含 12 条真实示例数据的 CSV 文件。", "Click below to download the 12-row sample CSV file.")}</p><button type="button" class="demo-file" data-download-checklist data-filename="web-assist-list-5pages.csv" data-mime="text/csv;charset=utf-8" data-content="${escapeHtml(csvContent)}">${icon("write")}<span>${t("下载 web-assist-list-5pages.csv", "Download web-assist-list-5pages.csv")}</span>${arrow}</button>`,
    },
    {
      key: "research",
      label: t("深度可溯源调研", "Cited research"),
      symbol: "read" as const,
      address: "research / local-llm-engines",
      permission: t("只读", "Read only"),
      title: t("/research 证据链报告", "/research evidence report"),
      prompt: t(
        "/research 对比当前主流本地 LLM 推理引擎（vLLM、SGLang、llama.cpp、Ollama）在吞吐量、显存占用和部署门槛上的差异，输出带可追溯来源的决策报告。",
        "/research Compare local LLM inference engines (vLLM, SGLang, llama.cpp, Ollama) on throughput, VRAM, and setup effort, with traceable citations.",
      ),
      page: `<article class="demo-document"><span class="demo-document-kicker">${t("深度调研 · 证据与论断分离核验", "DEEP RESEARCH · TRACEABLE CITATIONS")}</span><h3>${t("本地 LLM 推理引擎横评", "Local LLM inference engines")}</h3><div data-demo-page-before><p>${t("拒绝 AI 编造数据与张冠李戴——输入 /research 启动多源深挖核验，每条结论都绑定原始来源。", "Avoid hallucinated benchmarks—run /research for multi-source synthesis with traceable citations.")}</p><span class="demo-selection-label">${t("发送右侧示例指令，查看带来源编号的调研报告", "Send the prompt to view the cited research report")}</span></div><div data-demo-page-after hidden><p>${t("已交叉核验 12 篇一手文档与基准测试，每条结论均绑定可回溯的来源编号。", "Cross-checked 12 primary docs & benchmarks with traceable source references.")}</p><mark>${t("核验结论：vLLM（高并发吞吐）、SGLang（前缀复用与结构化输出）、llama.cpp / Ollama（个人设备零门槛）。", "Verified findings: vLLM (high throughput), SGLang (prefix reuse & structured output), llama.cpp / Ollama (easiest desktop setup).")}</mark><span class="demo-selection-label">${t("每条论断均绑定来源编号", "Every claim links back to a verified source")}</span></div></article>`,
      answer: `<h3>${t("已生成带证据链的对比决策报告。", "Evidence-backed comparison report ready.")}</h3><ol><li>${t("高并发在线服务优先 vLLM / SGLang，显存与前缀复用优势显著 [来源 1][来源 2]。", "Choose vLLM / SGLang for high-concurrency serving and prefix reuse [Source 1][Source 2].")}</li><li>${t("个人电脑与快速原型优先 Ollama / llama.cpp，部署门槛最低 [来源 3]。", "Choose Ollama / llama.cpp for local desktops and fastest setup [Source 3].")}</li></ol><p class="demo-grounding">${t("依据：12 份已核验公开文档与基准来源。", "Grounded in 12 verified public documentation & benchmark sources.")}</p><button type="button" class="demo-file" data-download-checklist data-filename="web-assist-research-report.md" data-content="${escapeHtml(researchReport)}">${icon("write")}<span>${t("下载 web-assist-research-report.md", "Download web-assist-research-report.md")}</span>${arrow}</button>`,
    },
  ] as const;
  return `<section class="browser-demo" id="demo" aria-labelledby="demo-heading" aria-describedby="demo-note">
    <div class="demo-intro"><h2 id="demo-heading">${t("5 个高光场景，装上扩展 1 分钟复现。", "Five flagship workflows—reproduce in 1 minute.")}</h2><p id="demo-note">${t("与扩展首屏「快速开始」场景同源，安装后点一下即可复现。内容为本地预设，不调用模型或操作真实网页。", "Built on the same flagship flows as the extension’s Quick Start. Preset content; no model calls or real page actions.")}</p></div>
    <div class="demo-scenarios" role="tablist" aria-label="${t("选择官网示例场景", "Choose a website example")}" aria-orientation="horizontal" data-tab-group="scenario">${scenarios.map((s, i) => `<button type="button" role="tab" id="demo-tab-${s.key}" aria-controls="demo-panel-${s.key}" aria-selected="${i === 0}" tabindex="${i === 0 ? 0 : -1}">${icon(s.symbol)}${s.label}</button>`).join("")}</div>
    ${scenarios
      .map(
        (
          s,
          i,
        ) => `<section class="demo-scenario" role="tabpanel" id="demo-panel-${s.key}" aria-labelledby="demo-tab-${s.key}" tabindex="0" data-demo-scenario="${s.key}" ${i ? "hidden" : ""}>
      <div class="demo-browser-bar"><span class="demo-browser-dots" aria-hidden="true"><i></i><i></i><i></i></span><span class="demo-address">${icon("lock")}${s.address}</span><span class="demo-browser-label">${t("示例网页", "Example page")}</span></div>
      <div class="demo-browser-body"><div class="demo-page">${s.page}<button type="button" class="demo-page-fab" data-demo-open aria-label="${t("重新打开示例对话", "Reopen example conversation")}" aria-controls="demo-chat-${s.key}" hidden>${logo}</button></div>
      <section class="demo-chat" id="demo-chat-${s.key}" aria-label="${t(`${PRODUCT_NAME} 对话示例`, `${PRODUCT_NAME} example conversation`)}"><header class="demo-chat-header">${logo}<strong>${s.title}</strong><button type="button" class="demo-close" data-demo-close aria-label="${t("关闭示例对话", "Close example conversation")}" aria-controls="demo-chat-${s.key}"><svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="m6 6 12 12M6 18 18 6"/></svg></button></header>
        <div class="demo-messages"><div class="demo-user-message" data-demo-user ${i ? "hidden" : ""}>${s.prompt}</div><div class="demo-assistant-message" tabindex="-1" data-demo-result ${i ? "hidden" : ""}><div class="demo-speaker">${logo}<strong>${PRODUCT_NAME}</strong></div>${s.answer}</div><p class="demo-empty" data-demo-empty ${i ? "" : "hidden"}>${t("发送下面的预设指令，看看助手如何回应。", "Send the preset prompt below to see the assistant’s response.")}</p></div>
        <div class="demo-composer-area"><p class="demo-run-status" data-demo-status role="status">${i ? t("等待发送示例", "Ready to send the example") : t("预设回答已展示，可以重播示例。", "Preset answer shown. You can replay the example.")}</p><form class="demo-composer" data-demo-form><span class="demo-composer-label" id="demo-prompt-label-${s.key}">${t("预设指令", "Preset prompt")}</span><p class="demo-preset" id="demo-prompt-${s.key}" aria-labelledby="demo-prompt-label-${s.key}">${s.prompt}</p><div class="demo-composer-tools"><span class="demo-permission">${icon("lock")}${s.permission}</span><button type="submit" class="demo-send"><span data-demo-send-label>${i ? t("发送示例", "Send example") : t("重播示例", "Replay example")}</span>${arrow}</button></div></form></div>
      </section></div>
    </section>`,
      )
      .join("")}
    <div class="demo-caption"><span>${t("安装后首屏「快速开始」已内置同款 5 个入口，点一下即可在你自己的网页里复现。", "All 5 workflows are built into Quick Start—click once to reproduce them on your own pages.")}</span><a href="${en ? "/en/install/" : "/install/"}">${t("查看安装指南", "View install guide")}${arrow}</a></div>
  </section>`;
}

export function migrationSource(locale: Locale): string {
  const en = locale === "en";
  return `<article class="demo-document"><span class="demo-document-kicker">${en ? "ENGINEERING NOTES · EXAMPLE PAGE" : "技术说明 · 示例页面"}</span><h3>${en ? "API migration notice" : "新版 API 迁移说明"}</h3><p>${en ? "The new API uses a separate service endpoint and project key. Existing integrations continue to work during the transition." : "新版 API 使用独立的服务地址和项目密钥。过渡期间，现有集成继续运行。"}</p><mark>${en ? "Update services using legacy keys before 28 October. After this date, legacy keys will no longer be accepted." : "请在 10 月 28 日前更新仍在使用旧版密钥的服务。此后，旧版密钥将不再被接受。"}</mark><span class="demo-selection-label">${en ? "Selected page content" : "已选中的页面内容"}</span></article>`;
}

export function researchArtwork(locale: Locale): string {
  const en = locale === "en";
  return `<div class="detail-preview"><span class="detail-label">${en ? "PAGE CONTEXT → CONVERSATION" : "网页选区 → 对话回答"}</span><blockquote>${en ? "Update services using legacy keys before 28 October." : "请在 10 月 28 日前更新仍在使用旧版密钥的服务。"}</blockquote><div class="detail-reply">${logo}<p>${en ? "The deadline is 28 October. Find services using legacy keys, then update their settings." : "截止时间是 10 月 28 日。先检查使用旧版密钥的服务，再更新接入配置。"}</p></div><a href="#demo-panel-research" class="text-link">${en ? "Try the reading example" : "试试网页问答示例"}${arrow}</a></div>`;
}

export function writingArtwork(locale: Locale): string {
  const en = locale === "en";
  return `<div class="detail-preview"><span class="detail-label">${en ? "YOUR INSTRUCTION → A DRAFT" : "你的指令 → 一份草稿"}</span><blockquote>${en ? "Make this announcement shorter and friendlier. Don’t send it." : "把这段通知改得更简短、友好。不要发送。"}</blockquote><div class="detail-reply">${logo}<p>${en ? "Hi team — our API is getting an upgrade. Please check your services and share an update by Friday. Reply here if you need a hand." : "大家好，团队 API 即将升级。请在周五前检查负责的服务并同步情况。需要帮助可以直接回复。"}</p></div><p class="detail-footnote">${check}${en ? "A reply in your conversation. Nothing sent." : "结果保留在对话中，尚未发送。"}</p><a href="#demo-panel-compare" class="text-link">${en ? "Try the cross-tab board example" : "试试跨页对比看板示例"}${arrow}</a></div>`;
}

export function actionArtwork(locale: Locale): string {
  const en = locale === "en";
  return `<div class="detail-preview"><span class="detail-label">${en ? "ASK AS NEEDED → REVIEW THE ACTION" : "按需确认 → 审阅具体操作"}</span><div class="detail-permission">${icon("lock")}<strong>${en ? "Agent requests permission" : "Agent 请求权限"}</strong><p>${en ? "Submit weekly timesheet" : "提交本周工时表"}</p><dl><div><dt>${en ? "Target" : "目标元素"}</dt><dd>${en ? "“Submit timesheet” button" : "“确认提交”按钮"}</dd></div><div><dt>${en ? "Values" : "填写内容"}</dt><dd>${en ? "Web Assist · 40h" : "Web Assist · 40 小时"}</dd></div></dl></div><p class="detail-footnote">${en ? "In this mode, ordinary browsing proceeds directly. Submissions, writes and code need approval." : "此模式下，浏览与普通交互直接执行；提交、写入和代码需确认。"}</p><a href="#demo-panel-teach" class="text-link">${en ? "Try teach & approval" : "试试教我做一遍与确认"}${arrow}</a></div>`;
}
