import { PRODUCT_NAME } from "@duoflow/brand";
import type { Locale } from "./html.ts";
import {
  arrow,
  BLOG_ESSAY_URL,
  check,
  chevron,
  footer,
  GITHUB_REPO_URL,
  githubIcon,
  header,
  icon,
  pathFor,
  SITE_CONTACT,
} from "./html.ts";
import { actionArtwork, productDemo, researchArtwork, writingArtwork } from "./product-demo.ts";

export function home(locale: Locale): string {
  const en = locale === "en";
  const t = (zh: string, english: string) => (en ? english : zh);
  const capabilities = [
    {
      id: "research",
      name: t("深度调研与溯源", "Cited research"),
      title: t("每句结论，都能点回原文。", "Every claim, traceable."),
      description: t(
        "带着当前页面与多源资料交叉核验。证据与论断分离，直接输出可复核的决策报告。",
        "Synthesize the current page and multi-source evidence with traceable citations ready for real decisions.",
      ),
      art: researchArtwork(locale),
    },
    {
      id: "writing",
      name: t("改造页面与跨页整合", "Restyle & compare"),
      title: t("重塑网页，聚合多个标签页。", "Reshape pages. Merge tabs."),
      description: t(
        "一句话隐藏干扰元素、给网页注入实用按钮，或把一排比价/选型标签页聚合成可筛选看板。",
        "Clean up cluttered pages live, inject helper buttons, or merge open tabs into a filterable board.",
      ),
      art: writingArtwork(locale),
    },
    {
      id: "actions",
      name: t("演示学技能与采集", "Teach & automate"),
      title: t("教一遍就会，关键操作先确认。", "Show it once. Confirm what matters."),
      description: t(
        "亲自演示一遍即可沉淀可复用技能，或自动翻页抓取去重导出 CSV；提交与写入始终由你拍板。",
        "Demonstrate a repetitive flow once to save a reusable skill, or paginate lists to CSV—with approval on sensitive actions.",
      ),
      art: actionArtwork(locale),
    },
  ];
  const questions = en
    ? [
        [
          "How do I get started?",
          "Use Chrome 138 or newer, install the development extension, then configure a model provider. The installation guide walks through each step. The extension is not currently listed in extension stores.",
        ],
        [
          "Do I need a server?",
          `No. Basic chat, page reading, local semantic memory, Live voice/visual stream (Gemini Live), and page interaction all run without a ${PRODUCT_NAME} server. Self-hosted Server (Web Admin Console, Evals, A2A 1.0, and duoflow-mcp) or Native Companion are optional add-ons; web search uses your configured search providers with optional fallback routing.`,
        ],
        [
          "Which models can I use?",
          "OpenAI-compatible APIs, Anthropic, and Gemini (including Gemini Live duplex visual/voice stream) are supported. You supply your endpoint, model and credentials. Model usage is billed directly by the provider you choose.",
        ],
        [
          "What can the extension access?",
          "The extension declares access to supported web pages and browser capabilities. It injects page components on those pages; page, screenshot, tab or history data may be used by features you invoke or enable. History, bookmarks and Native Companion access use optional permissions. See the privacy policy for details.",
        ],
        [
          "Does every action ask for approval?",
          "Approval depends on the chosen permission mode and the action. Conversation permissions offer Read only, Ask as needed, Automatic, or Follow global settings. Ask as needed permits ordinary browsing and reviews submissions, writes and code. Automatic still retains mandatory confirmations.",
        ],
        [
          "Can I use it on every page?",
          "It works on supported HTTP and HTTPS pages. Chrome internal pages and the extension store restrict access; local file pages need a separate browser setting. Some sites and advanced controls have additional limitations.",
        ],
      ]
    : [
        [
          "如何开始使用？",
          "使用 Chrome 138 或更新版本，安装开发版扩展，然后在设置中配置模型。安装指南提供完整步骤。目前扩展尚未上架扩展商店。",
        ],
        [
          "必须部署服务端吗？",
          "不需要。基础聊天、网页读取、本地语义记忆、Live 实时语音/视觉流（Gemini Live）与页面操作均可独立运行。自托管 Server（含 Web 管理控制台、Evals 看板、A2A 1.0 与 duoflow-mcp）和 Native Companion 均为可选组件；联网搜索支持配置多搜索源与可选故障回退。",
        ],
        [
          "支持哪些模型？",
          "支持兼容 OpenAI 的 API、Anthropic 和 Gemini（含 Gemini Live 实时语音与视觉流双工通道）。你需要提供模型地址、模型名称与凭据；模型调用费用由所选服务商直接收取。",
        ],
        [
          "扩展能访问哪些内容？",
          "扩展声明了受支持网页的访问权限，并会注入页面组件。你调用或启用的能力可能使用页面、截图、标签页或历史数据。历史记录、书签和本机 Companion 使用可选权限，具体数据流见隐私政策。",
        ],
        [
          "每个操作都会要求确认吗？",
          "确认行为取决于权限模式与操作风险。会话权限可选“只读”“按需确认”或“自动执行”，也可以跟随全局设置。“按需确认”下，浏览与普通交互直接执行，提交、写入和代码需确认；“自动执行”仍保留强制确认项。",
        ],
        [
          "所有页面都可以使用吗？",
          "支持普通 HTTP(S) 网页。Chrome 内部页面和扩展商店存在浏览器限制；本地文件页面需要另外开启访问权限。部分站点和高级控制能力也有额外限制。",
        ],
      ];

  return `${header(locale)}<main id="main">
    <section class="hero-section">
      <div class="hero-backdrop" aria-hidden="true"></div>
      <div class="hero-copy container">
        <a class="hero-pill" href="#demo"><span class="pill-dot" aria-hidden="true"></span>${t("Human + AI 的双人搭档工作流 · Chrome 原生 MV3", "Human + AI browser workflow · Native Chrome MV3")}<span class="pill-chevron" aria-hidden="true">›</span></a>
        <h1>${t('<span class="headline-clause">你掌舵，</span><span class="headline-clause">AI 动手。</span>', '<span class="headline-clause">You steer.</span> <span class="headline-clause">AI executes.</span>')}</h1>
        <p>${t(`${PRODUCT_NAME} 是住在浏览器侧栏的开源 AI Agent。<br>学技能、改网页、跨页建看板、翻页导 CSV 与可溯源深研，与你并肩完成。`, `${PRODUCT_NAME} is an open-source Chrome side-panel AI Agent.<br>Teach skills, restyle pages, compare tabs, export CSV, and run cited research.`)}</p>
        <div class="hero-actions">
          <a class="button" href="${pathFor(locale, "install")}">${t("下载开发预览版", "Download the developer preview")}</a>
          <a class="button button-secondary" href="${GITHUB_REPO_URL}" target="_blank" rel="noopener noreferrer">${githubIcon}<span>${t("GitHub 开源 (MIT)", "GitHub (MIT)")}</span></a>
        </div>
        <span class="hero-requirements">${t("Chrome 138+ · 开发预览 · 需自备模型 · 基础使用不需要 Server", "Chrome 138+ · Developer preview · Bring your own model · No Server needed for basic use")}</span>
      </div>
      ${productDemo(locale)}
    </section>
    <section class="provider-strip" aria-label="${t("支持的模型服务", "Supported model providers")}"><div class="container"><span>${t("BYOK · 直连你信任的模型接口，无中间抽成", "BYOK · Connect directly to the model providers you trust")}</span><div class="provider-wordmarks"><span>OpenAI<span class="provider-compatible"> compatible</span></span><span class="anthropic-wordmark">ANTHROPIC</span><span class="gemini-wordmark">Gemini<span aria-hidden="true">✦</span></span><span class="custom-wordmark">${t("自定义兼容接口", "Custom endpoint")}</span></div></div></section>
    <section class="platform-section" id="product" aria-labelledby="platform-title"><div class="section-heading container"><span class="eyebrow">${t("产品能力", "CAPABILITIES")}</span><h2 id="platform-title">${t("把浏览器里的工作，连贯地做完。", "A better flow, from start to finish.")}<br><span>${t("深度溯源调研、重塑与整合页面、自动化执行。", "Cited research, live page restyling, and reusable automation.")}</span></h2></div><div class="capability-showcase container"><div class="capability-rail" role="tablist" aria-label="${t("产品能力", "Product capabilities")}" aria-orientation="vertical" data-tab-group="capability">${capabilities.map((capability, i) => `<button type="button" role="tab" id="capability-tab-${i}" aria-controls="${capability.id}" aria-selected="${i === 0}" tabindex="${i === 0 ? 0 : -1}"><span class="capability-index" aria-hidden="true">0${i + 1}</span>${capability.name}<span aria-hidden="true">↗</span></button>`).join("")}</div><div class="capability-panels">${capabilities.map((capability, i) => `<section class="capability-panel" role="tabpanel" id="${capability.id}" aria-labelledby="capability-tab-${i}" tabindex="0" ${i ? "hidden" : ""}><div class="capability-copy"><h3>${capability.title}</h3><p>${capability.description}</p></div>${capability.art}</section>`).join("")}</div></div>
    <div class="platform-notes container"><div>${icon("read")}<span>${t("围绕当前网页 + 本地记忆协作", "Active page + local memory")}</span></div><div>${icon("write")}<span>${t("支持多会话并行与 Gemini Live 实时流", "Parallel runs & Gemini Live stream")}</span></div><div>${icon("act")}<span>${t("敏感写入始终由你确认", "Human approval on sensitive actions")}</span></div></div></section>
    <section class="setup-section" id="workflow" aria-labelledby="setup-title"><div class="container"><span class="eyebrow">${t("三步上手", "QUICK START")}</span><h2 id="setup-title">${t("从加载扩展，到第一次协作。", "Three steps to your first duo run.")}</h2><ol class="setup-steps"><li><span>01</span><h3>${t("加载扩展", "Load the extension")}</h3><p>${t("下载 ZIP 并解压，在 Chrome 开发者模式中一键加载。", "Download, extract, then load it in Chrome’s developer mode.")}</p><a href="${pathFor(locale, "install")}#load">${t("查看加载步骤", "See loading steps")}${arrow}</a></li><li><span>02</span><h3>${t("配置自己的模型", "Connect your model")}</h3><p>${t("设置 → 模型，填入 API Base、Key 与模型名，直连你的服务商。", "Open Settings → Models. Enter your endpoint, key and model, then test the connection.")}</p><a href="${pathFor(locale, "install")}#configure">${t("查看模型配置", "See model setup")}${arrow}</a></li><li><span>03</span><h3>${t("从常见场景开始探索", "Explore common use cases")}</h3><p>${t("打开任意网页唤出侧栏，从「快速开始」选一个场景试手，或直接告诉它你想做什么。", "Open any webpage and side panel—try a Quick Start use case, or describe what you need.")}</p><a href="${pathFor(locale, "install")}#start">${t("开始第一段对话", "Start your first conversation")}${arrow}</a></li></ol></div></section>
    <section class="control-section" id="control" aria-labelledby="control-title"><div class="container"><div class="section-heading"><span class="eyebrow">${t("自主掌控", "YOUR CONTROL")}</span><h2 id="control-title">${t("能力更强，边界依然清晰。", "Powerful by design. Yours by choice.")}<br><span>${t("模型、数据、权限，全都掌握在你手里。", "Your models, your data, and a clear scope.")}</span></h2></div><div class="control-grid"><article class="control-card"><div class="model-picker-preview" aria-hidden="true"><span class="settings-label">${t("模型服务", "Model provider")}</span><div class="provider-selection"><span class="record-avatar avatar-0">O</span><span>OpenAI-compatible</span>${chevron}</div><div class="provider-option"><span class="record-avatar avatar-1">A</span>Anthropic<span>${check}</span></div><div class="provider-option"><span class="record-avatar avatar-2">G</span>Gemini<span>${check}</span></div></div><div class="control-card-copy"><h3>${t("你的模型，你来选择。", "Choose the model that fits.")}</h3><p>${t("连接兼容 OpenAI 的 API、Anthropic 或 Gemini。使用你自己的服务地址与凭据。", "Connect an OpenAI-compatible API, Anthropic or Gemini with your own endpoint and credentials.")}</p></div></article><article class="control-card"><div class="data-preview" aria-hidden="true"><span class="settings-label">${t("数据位置", "Data location")}</span><div class="local-storage-visual">${icon("server")}<span><strong>${t("当前浏览器", "This browser")}</strong><small>${t("会话、文件与偏好", "Conversations, files & preferences")}</small></span><span class="local-dot"></span></div><div class="data-destination">${icon("sliders")}<span>${t("配置的模型与服务", "Your connected services")}</span><span>${arrow}</span></div><p>${t("使用相关能力时，必要内容会发送到你配置的服务。", "Relevant content reaches the services you configure when a feature uses them.")}</p></div><div class="control-card-copy"><h3>${t("数据流，清楚可见。", "Know where your content goes.")}</h3><p>${t("本地保存日常工作，自托管服务按需连接。查看隐私说明，了解每条数据通道。", "Keep everyday work locally. Connect a server when needed, with clear information about each data flow.")}</p></div></article><article class="control-card"><div class="permission-preview" aria-hidden="true"><span class="settings-label">${t("执行权限", "Execution permissions")}</span><div class="permission-row">${icon("read")}<span>${t("只读", "Read only")}</span><span class="permission-radio"></span></div><div class="permission-row permission-selected">${icon("lock")}<span>${t("按需确认", "Ask as needed")}</span><span class="permission-radio"></span></div><div class="permission-row">${icon("act")}<span>${t("自动执行", "Automatic")}</span><span class="permission-radio"></span></div></div><div class="control-card-copy"><h3>${t("范围，由你设定。", "Set the right boundaries.")}</h3><p>${t("在会话输入框旁选择权限模式。按需确认会审阅提交、写入和代码；普通浏览与交互直接执行。", "Choose permissions beside the conversation input. Ask as needed reviews submissions, writes and code while ordinary browsing proceeds directly.")}</p></div></article></div><a class="text-link privacy-link" href="${pathFor(locale, "privacy")}">${t("了解隐私与数据处理", "Read the privacy policy")}${arrow}</a></div></section>
    <section class="benchmarks-section" id="benchmarks" aria-labelledby="benchmarks-title"><div class="container"><div class="section-heading"><span class="eyebrow">${t("公开基准实测 · v0.101.11", "BENCHMARKS · v0.101.11")}</span><h2 id="benchmarks-title">${t("真实网页里，拿数据说话。", "Verified on real websites.")}<br><span>${t("确定性后台与实时公网双基准逼近 90%。", "Up to 90% verified across deterministic sandboxes and the live web.")}</span></h2></div><div class="benchmark-grid"><article class="benchmark-card"><div class="benchmark-card-head"><div><h3>WebArena-Verified</h3><span class="benchmark-sub">${t("Hard 分层 30 题 · 自托管确定性沙盒（0 WAF）", "Hard stratified 30 · Self-hosted sandbox (0 WAF)")}</span></div><span class="benchmark-badge">${t("+43.3 pp 较基线", "+43.3 pp vs base")}</span></div><div class="benchmark-metric"><strong>90.0%</strong><span>${t("27 / 30 确定性通过（pass@2 · 首轮 80.0%）", "27 / 30 deterministic pass (pass@2 · 80.0% pass@1)")}</span></div><div class="benchmark-bars"><div class="benchmark-bar-row"><span class="benchmark-bar-label benchmark-bar-label-strong">${PRODUCT_NAME} v0.101.11</span><div class="benchmark-bar-track"><div class="benchmark-bar-fill benchmark-bar-fill-primary" style="width:90%"></div></div><span class="benchmark-bar-val">90.0%</span></div><div class="benchmark-bar-row"><span class="benchmark-bar-label">v0.98.9 ${t("基线", "baseline")}</span><div class="benchmark-bar-track"><div class="benchmark-bar-fill benchmark-bar-fill-muted" style="width:46.7%"></div></div><span class="benchmark-bar-val">46.7%</span></div><div class="benchmark-bar-row"><span class="benchmark-bar-label">Retrieve / Navigate</span><div class="benchmark-bar-track"><div class="benchmark-bar-fill benchmark-bar-fill-accent" style="width:100%"></div></div><span class="benchmark-bar-val">100%</span></div><div class="benchmark-bar-row"><span class="benchmark-bar-label">Shopping / Admin</span><div class="benchmark-bar-track"><div class="benchmark-bar-fill benchmark-bar-fill-accent" style="width:90.9%"></div></div><span class="benchmark-bar-val">90.9% / 90.0%</span></div></div><div class="benchmark-meta"><span>${t("均耗 179.5s (-18.8%)", "Avg 179.5s (-18.8%)")}</span><span>${t("KV Cache 92.35%", "KV Cache 92.35%")}</span><span>${t("0 超时", "0 timeouts")}</span></div></article><article class="benchmark-card"><div class="benchmark-card-head"><div><h3>Online-Mind2Web</h3><span class="benchmark-sub">${t("136 个实时公网站点 · 分层 100 题（WebJudge）", "136 live websites · Stratified 100 (WebJudge)")}</span></div><span class="benchmark-badge benchmark-badge-green">${t("KV Cache 93.27%", "KV Cache 93.27%")}</span></div><div class="benchmark-metric"><strong>88.3%</strong><span>${t("68 / 77 有效可执行任务通过（pass@2 · 首轮 76.6%）", "68 / 77 executable tasks passed (pass@2 · 76.6% pass@1)")}</span></div><div class="benchmark-bars"><div class="benchmark-bar-row"><span class="benchmark-bar-label benchmark-bar-label-strong">${PRODUCT_NAME} v0.101.11</span><div class="benchmark-bar-track"><div class="benchmark-bar-fill benchmark-bar-fill-green" style="width:88.3%"></div></div><span class="benchmark-bar-val">88.3%</span></div><div class="benchmark-bar-row"><span class="benchmark-bar-label">Claude 3.7 CUA</span><div class="benchmark-bar-track"><div class="benchmark-bar-fill benchmark-bar-fill-muted" style="width:59%"></div></div><span class="benchmark-bar-val">59.0%</span></div><div class="benchmark-bar-row"><span class="benchmark-bar-label">Operator</span><div class="benchmark-bar-track"><div class="benchmark-bar-fill benchmark-bar-fill-muted" style="width:55%"></div></div><span class="benchmark-bar-val">55.0%</span></div><div class="benchmark-bar-row"><span class="benchmark-bar-label">Browser Use</span><div class="benchmark-bar-track"><div class="benchmark-bar-fill benchmark-bar-fill-muted" style="width:31%"></div></div><span class="benchmark-bar-val">31.0%</span></div></div><div class="benchmark-meta"><span>Easy 96.0%</span><span>Medium 91.4% / Hard 70.6%</span><span>${t("全量 68/100", "Raw 68/100")}</span></div></article></div><div class="benchmark-footnote"><p>${t("原生 Chrome MV3 扩展实测（seed=42，零站点特化规则，严禁绕过人机验证）。WebArena-Verified 首轮 pass@1 80.0%（24/30）、含独立复跑 pass@2 90.0%（27/30）；Online-Mind2Web 排除 23/100 题机房 IP 风控/CAPTCHA/DRM/地区封禁后首轮 pass@1 76.6%（59/77）、pass@2 88.3%（68/77，原始全量 68/100 归档于基线 JSON）；对照基线为同题官方公开成绩。", "Evaluated as a pure Chrome MV3 extension (seed=42, zero site-specific hacks, no CAPTCHA bypass). WebArena-Verified achieved 80.0% pass@1 (24/30) and 90.0% pass@2 (27/30); Online-Mind2Web (excluding 23/100 external WAF/CAPTCHA/DRM/geo blocks) achieved 76.6% pass@1 (59/77) and 88.3% pass@2 (68/77; 68/100 raw archived in baseline JSON); baselines reflect published same-sample scores.")}</p><a class="text-link" href="${GITHUB_REPO_URL}/blob/main/docs/evals/reports/public-benchmarks-0.101.11.md" target="_blank" rel="noopener noreferrer">${t("查看完整评测报告与基线 JSON", "Read full report & baseline JSON")}${arrow}</a> · <a class="text-link" href="${BLOG_ESSAY_URL}" target="_blank" rel="noopener noreferrer">${t("阅读架构演进万字长文", "Read the engineering essay (ZH)")}${arrow}</a></div></div></section>
    <section class="faq-section container" id="faq" aria-labelledby="faq-title"><div class="faq-heading"><span class="eyebrow">${t("常见问题", "QUESTIONS")}</span><h2 id="faq-title">${t("开始之前，\n你可能想了解。", "A few things\nto know.")}</h2><a class="text-link" href="${GITHUB_REPO_URL}/issues" target="_blank" rel="noopener noreferrer">${t("前往 GitHub 讨论", "Ask on GitHub")}${arrow}</a>${SITE_CONTACT !== "hello@example.com" ? `<a class="text-link faq-secondary-link" href="mailto:${SITE_CONTACT}">${t("或邮件联系", "Or email us")}${arrow}</a>` : ""}</div><div class="faq-list">${questions.map((question) => `<details name="faq"><summary>${question[0]}<span class="details-icon" aria-hidden="true"></span></summary><p>${question[1]}</p></details>`).join("")}</div></section>
    <section class="closing-section"><div class="container"><span class="eyebrow">${PRODUCT_NAME.toUpperCase()} · OPEN SOURCE</span><h2>${t("打开侧栏，进入双人工作流。", "Open the side panel. Enter the flow.")}</h2><p>${t("你定方向，AI 跑腿——一切就发生在你正在看的网页里。", "Human intent meets AI execution—right inside the browser you already use.")}</p><div class="closing-actions"><a class="button" href="${pathFor(locale, "install")}">${t("下载开发预览版", "Download the developer preview")}</a><a class="button button-secondary" href="${GITHUB_REPO_URL}" target="_blank" rel="noopener noreferrer">${githubIcon}<span>${t("查看 GitHub 源码", "View on GitHub")}</span></a></div><span class="closing-note">${t("Chrome 138+ · 自选模型 · MIT 开源扩展", "Chrome 138+ · Bring your own model · MIT open source")}</span></div></section>
  </main>${footer(locale)}`;
}
