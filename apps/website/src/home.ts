import type { Locale } from "./html.ts";
import { arrow, check, chevron, footer, header, icon, logo, pathFor } from "./html.ts";
import { actionArtwork, productDemo, researchArtwork, writingArtwork } from "./product-demo.ts";

export function home(locale: Locale): string {
  const en = locale === "en";
  const t = (zh: string, english: string) => (en ? english : zh);
  const capabilities = [
    {
      id: "research",
      name: t("读懂网页", "Understand pages"),
      title: t("信息很多，重点很清楚。", "Find the signal."),
      description: t(
        "让 AI 带着页面、选区与资料回答问题。总结、追问、比对，理解始终有依据。",
        "Bring the page, your selection, and your sources into the conversation. Summarize, ask, and compare with the context in view.",
      ),
      art: researchArtwork(locale),
    },
    {
      id: "writing",
      name: t("写好内容", "Find your words"),
      title: t("从想法，到恰好的表达。", "Say it better."),
      description: t(
        "在原文旁翻译、改写和准备草稿。调整语气与篇幅，让表达更清晰，也更像你。",
        "Translate, refine, and draft beside the original text. Shape the tone and length until the words feel right.",
      ),
      art: writingArtwork(locale),
    },
    {
      id: "actions",
      name: t("推进任务", "Move work forward"),
      title: t("下一步，已经有方向。", "A plan you can follow."),
      description: t(
        "把页面操作、资料与文件串成一个流程。进展清楚可见，执行范围由你的权限设置决定。",
        "Connect page interaction, context, and files in one workflow. Follow the progress, with permissions that define the scope.",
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
          "No. Basic chat, page reading and page interaction run without a Web Assist server. A server or Native Companion adds optional capabilities; web search needs a configured search service.",
        ],
        [
          "Which models can I use?",
          "OpenAI-compatible APIs, Anthropic and Gemini are supported. You supply your endpoint, model and credentials. Model usage is billed by the provider you choose.",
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
          "不需要。基础聊天、网页读取和页面操作可独立使用。自托管服务和 Native Companion 提供可选能力；网页搜索需要单独配置搜索服务。",
        ],
        [
          "支持哪些模型？",
          "支持兼容 OpenAI 的 API、Anthropic 和 Gemini。你需要提供模型地址、模型名称与凭据；模型调用费用由所选服务商收取。",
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
    <section class="hero-section"><div class="hero-copy container"><a class="hero-pill" href="#demo"><span class="pill-orbit" aria-hidden="true">✧</span>${t("原生 Chrome 扩展 · 在当前网页使用", "A Chrome extension. Right on your page.")}<span aria-hidden="true">›</span></a><h1>${t('<span class="headline-clause">网页在眼前，</span><span class="headline-clause">助手在身边。</span>', "Your page. Your AI. Side by side.")}</h1><p>${t("在当前网页提问、改写或执行操作。<br>Web Assist 是住在页面旁的 AI 对话助手。", "Ask, rewrite, and act on the page you’re reading.<br>Your AI assistant works right beside you.")}</p><div class="hero-actions"><a class="button button-secondary" href="#demo">${t("试用示例", "Try the examples")}</a><a class="button" href="${pathFor(locale, "install")}">${t("安装 Chrome 扩展", "Install for Chrome")}</a></div><span class="hero-requirements">${t("Chrome 138+ · 开发版 · 需配置自己的模型服务", "Chrome 138+ · Development extension · Bring your own model provider")}</span></div>${productDemo(locale)}</section>
    <section class="provider-strip" aria-label="${t("支持的模型服务", "Supported model providers")}"><div class="container"><span>${t("连接你选择的模型。", "Your model. Your choice.")}</span><div class="provider-wordmarks"><span>OpenAI<span class="provider-compatible"> compatible</span></span><span class="anthropic-wordmark">ANTHROPIC</span><span class="gemini-wordmark">Gemini<span aria-hidden="true">✦</span></span><span class="custom-wordmark">${t("自定义服务", "Your endpoint")}${arrow}</span></div></div></section>
    <section class="platform-section" id="product" aria-labelledby="platform-title"><div class="section-heading container"><span class="eyebrow">${t("产品能力", "Platform")}</span><h2 id="platform-title">${t("把工作，连贯地完成。", "A better flow, from start to finish.")}<br><span>${t("从理解内容，到表达想法，再到下一步行动。", "From understanding the page to choosing your next move.")}</span></h2></div><div class="capability-showcase container"><div class="capability-rail" role="tablist" aria-label="${t("产品能力", "Product capabilities")}" aria-orientation="vertical" data-tab-group="capability">${capabilities.map((capability, i) => `<button type="button" role="tab" id="capability-tab-${i}" aria-controls="${capability.id}" aria-selected="${i === 0}" tabindex="${i === 0 ? 0 : -1}"><span class="capability-index">0${i + 1}</span>${capability.name}<span aria-hidden="true">↗</span></button>`).join("")}</div><div class="capability-panels">${capabilities.map((capability, i) => `<section class="capability-panel" role="tabpanel" id="${capability.id}" aria-labelledby="capability-tab-${i}" tabindex="0" ${i ? "hidden" : ""}><div class="capability-copy"><h3>${capability.title}<span> ${capability.description}</span></h3></div>${capability.art}</section>`).join("")}</div></div>
    <div class="platform-notes container"><div>${icon("read")}<span>${t("围绕当前内容工作", "Start with the page")}</span></div><div>${icon("write")}<span>${t("保留有用的上下文", "Keep useful context")}</span></div><div>${icon("act")}<span>${t("从想法推进到行动", "Turn thought into progress")}</span></div></div></section>
    <section class="context-section" id="workflow" aria-labelledby="context-title"><div class="container"><div class="context-heading"><span class="eyebrow">${t("连贯的上下文", "Connected context")}</span><h2 id="context-title">${t("从页面，到清楚的下一步。", "From context to your next step.")}</h2><p>${t("页面、选区、资料和会话。<br>你已经知道的，助手也跟得上。", "Pages, selections, sources, and conversations.<br>Keep the useful things connected.")}</p></div><div class="context-map" aria-label="${t("Web Assist 上下文连接示意", "Web Assist connected context illustration")}"><svg class="context-connectors" viewBox="0 0 1000 340" preserveAspectRatio="none" aria-hidden="true"><path d="M180 80H280Q330 80 330 130V145Q330 170 380 170H430M180 260H280Q330 260 330 210V195Q330 170 380 170H430M820 80H720Q670 80 670 130V145Q670 170 620 170H570M820 260H720Q670 260 670 210V195Q670 170 620 170H570"/></svg><div class="context-input context-input-top">${icon("read")}<span>${t("API 更新说明", "API update notice")}</span><small>${t("高亮的迁移段落", "Highlighted migration passage")}</small></div><div class="context-input context-input-bottom">${icon("write")}<span>${t("集成记录", "Integration notes")}</span><small>${t("需要更新的服务", "Services to update")}</small></div><div class="context-core">${logo}<strong>Web Assist</strong><span>${t("共享上下文", "Shared context")}</span></div><div class="context-output context-output-top">${icon("sliders")}<span>${t("你选择的模型", "Your chosen model")}</span><small>OpenAI · Anthropic · Gemini</small></div><div class="context-output context-output-bottom">${icon("act")}<span>${t("迁移清单.md", "Migration checklist.md")}</span><small>${t("截止时间与行动事项", "Deadline and action items")}</small></div></div><div class="context-principles"><div><strong>${t("从页面开始。", "Start where you are.")}</strong><p>${t("打开侧边栏，或选中一段文字。", "Open the side panel or select a passage.")}</p></div><div><strong>${t("在理解中推进。", "Stay in the flow.")}</strong><p>${t("继续追问，无需重复交代背景。", "Ask follow-ups without starting over.")}</p></div><div><strong>${t("由你决定下一步。", "Choose what’s next.")}</strong><p>${t("保留结果、继续任务，或随时停止。", "Keep the result, continue, or stop.")}</p></div></div></div></section>
    <section class="control-section" id="control" aria-labelledby="control-title"><div class="container"><div class="section-heading"><span class="eyebrow">${t("自主掌控", "Your control")}</span><h2 id="control-title">${t("能力更强，选择依然在你。", "Powerful by design. Yours by choice.")}<br><span>${t("模型、数据、权限，都有清楚的边界。", "Your models, your data, and a clear scope.")}</span></h2></div><div class="control-grid"><article class="control-card"><div class="model-picker-preview"><span class="settings-label">${t("模型服务", "Model provider")}</span><div class="provider-selection"><span class="record-avatar avatar-0">O</span><span>OpenAI-compatible</span>${chevron}</div><div class="provider-option"><span class="record-avatar avatar-1">A</span>Anthropic<span>${check}</span></div><div class="provider-option"><span class="record-avatar avatar-2">G</span>Gemini<span>${check}</span></div></div><div class="control-card-copy"><h3>${t("你的模型，你来选择。", "Choose the model that fits.")}</h3><p>${t("连接兼容 OpenAI 的 API、Anthropic 或 Gemini。使用你自己的服务地址与凭据。", "Connect an OpenAI-compatible API, Anthropic or Gemini with your own endpoint and credentials.")}</p></div></article><article class="control-card"><div class="data-preview"><span class="settings-label">${t("数据位置", "Data location")}</span><div class="local-storage-visual">${icon("server")}<span><strong>${t("当前浏览器", "This browser")}</strong><small>${t("会话、文件与偏好", "Conversations, files & preferences")}</small></span><span class="local-dot"></span></div><div class="data-destination">${icon("sliders")}<span>${t("配置的模型与服务", "Your connected services")}</span><span>${arrow}</span></div><p>${t("使用相关能力时，必要内容会发送到你配置的服务。", "Relevant content reaches the services you configure when a feature uses them.")}</p></div><div class="control-card-copy"><h3>${t("数据流，清楚可见。", "Know where your content goes.")}</h3><p>${t("本地保存日常工作，自托管服务按需连接。查看隐私说明，了解每条数据通道。", "Keep everyday work locally. Connect a server when needed, with clear information about each data flow.")}</p></div></article><article class="control-card"><div class="permission-preview"><span class="settings-label">${t("执行权限", "Execution permissions")}</span><div class="permission-row">${icon("read")}<span>${t("只读", "Read only")}</span><span class="permission-radio"></span></div><div class="permission-row permission-selected">${icon("lock")}<span>${t("按需确认", "Ask as needed")}</span><span class="permission-radio"></span></div><div class="permission-row">${icon("act")}<span>${t("自动执行", "Automatic")}</span><span class="permission-radio"></span></div></div><div class="control-card-copy"><h3>${t("范围，由你设定。", "Set the right boundaries.")}</h3><p>${t("在会话输入框旁选择权限模式。按需确认会审阅提交、写入和代码；普通浏览与交互直接执行。", "Choose permissions beside the conversation input. Ask as needed reviews submissions, writes and code while ordinary browsing proceeds directly.")}</p></div></article></div><a class="text-link privacy-link" href="${pathFor(locale, "privacy")}">${t("了解隐私与数据处理", "Read the privacy policy")}${arrow}</a></div></section>
    <section class="faq-section container" id="faq" aria-labelledby="faq-title"><div class="faq-heading"><span class="eyebrow">${t("常见问题", "Questions")}</span><h2 id="faq-title">${t("开始之前，\n你可能想了解。", "A few things\nto know.")}</h2><a class="text-link" href="mailto:swiftmatrixo2@example.test">${t("和我们聊聊", "Get in touch")}${arrow}</a></div><div class="faq-list">${questions.map((question) => `<details name="faq"><summary>${question[0]}<span class="details-icon" aria-hidden="true"></span></summary><p>${question[1]}</p></details>`).join("")}</div></section>
    <section class="closing-section"><div class="container"><span class="eyebrow">WEB ASSIST</span><h2>${t("你的下一步，就在浏览器里。", "Your next step starts here.")}</h2><p>${t("让 AI 进入你的工作流。", "Bring AI into the way you work.")}</p><div class="closing-actions"><a class="button button-secondary" href="#demo">${t("试用示例", "Try the examples")}</a><a class="button" href="${pathFor(locale, "install")}">${t("安装 Chrome 扩展", "Install for Chrome")}</a></div><span class="closing-note">${t("Chrome 138+ · 自选模型 · 开发版扩展", "Chrome 138+ · Your model · Development extension")}</span></div></section>
  </main>${footer(locale)}`;
}
