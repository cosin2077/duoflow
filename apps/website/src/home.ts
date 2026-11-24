import { PRODUCT_NAME } from "@web-assist/brand";
import type { Locale } from "./html.ts";
import { arrow, check, chevron, footer, header, icon, pathFor, SITE_CONTACT } from "./html.ts";
import { actionArtwork, productDemo, researchArtwork, writingArtwork } from "./product-demo.ts";

export function home(locale: Locale): string {
  const en = locale === "en";
  const t = (zh: string, english: string) => (en ? english : zh);
  const capabilities = [
    {
      id: "research",
      name: t("深度调研与溯源", "Cited research"),
      title: t("每句话，都能点回原文。", "Every claim, traceable."),
      description: t(
        "带着当前页面与多源资料深度调研。证据与结论分离核验，直接输出可复核的决策报告。",
        "Synthesize the current page and multi-source evidence with traceable citations ready for real decisions.",
      ),
      art: researchArtwork(locale),
    },
    {
      id: "writing",
      name: t("改造页面与跨页整合", "Restyle & compare"),
      title: t("重塑网页，聚合多个标签页。", "Reshape pages. Merge tabs."),
      description: t(
        "一句话隐藏干扰元素、给网页加实用按钮，或把一排比价/选型标签页变成交互式对比看板。",
        "Clean up cluttered pages live, add helper buttons, or turn a row of open tabs into a filterable board.",
      ),
      art: writingArtwork(locale),
    },
    {
      id: "actions",
      name: t("演示学技能与采集", "Teach & automate"),
      title: t("教一遍就会，关键操作先确认。", "Show it once. Confirm what matters."),
      description: t(
        "亲自操作一遍即可沉淀可复用技能，或自动翻页抓取去重导出 CSV；提交与写入始终由你确认。",
        "Demonstrate a repetitive flow to save a reusable skill, or paginate lists to CSV—with approval on sensitive actions.",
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
          `No. Basic chat, page reading and page interaction run without a ${PRODUCT_NAME} server. A server or Native Companion adds optional capabilities; web search needs a configured search service.`,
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
    <section class="hero-section"><div class="hero-copy container"><a class="hero-pill" href="#demo"><span class="pill-orbit" aria-hidden="true">✧</span>${t("Human + AI 的双人搭档工作流 · Chrome 原生扩展", "Human + AI browser workflow duo · Native Chrome extension")}<span aria-hidden="true">›</span></a><h1>${t('<span class="headline-clause">网页在眼前，</span><span class="headline-clause">搭档在身边。</span>', "Your browser workflow, as a duo.")}</h1><p>${t(`演示一遍学技能、实时改造网页、跨页生成看板、翻页导出 CSV 与可溯源深研。<br>${PRODUCT_NAME} 是住在浏览器里的 Human + AI 双人工作流搭档。`, "Teach skills by showing, restyle pages live, compare tabs, paginate to CSV, and run cited research.<br>Human + AI working side by side right in Chrome.")}</p><div class="hero-actions"><a class="button button-secondary" href="#demo">${t("试用示例", "Try demo")}</a><a class="button" href="${pathFor(locale, "install")}">${t("下载开发预览版", "Download the developer preview")}</a></div><span class="hero-requirements">${t("Chrome 138+ · 开发预览 · 需自备模型 · 基础使用不需要 Server", "Chrome 138+ · Developer preview · Bring your own model · No Server needed for basic use")}</span></div>${productDemo(locale)}</section>
    <section class="provider-strip" aria-label="${t("支持的模型服务", "Supported model providers")}"><div class="container"><span>${t("连接你选择的模型。", "Your model. Your choice.")}</span><div class="provider-wordmarks"><span>OpenAI<span class="provider-compatible"> compatible</span></span><span class="anthropic-wordmark">ANTHROPIC</span><span class="gemini-wordmark">Gemini<span aria-hidden="true">✦</span></span><span class="custom-wordmark">${t("自定义兼容接口", "Custom endpoint")}</span></div></div></section>
    <section class="platform-section" id="product" aria-labelledby="platform-title"><div class="section-heading container"><span class="eyebrow">${t("产品能力", "Platform")}</span><h2 id="platform-title">${t("把工作，连贯地完成。", "A better flow, from start to finish.")}<br><span>${t("从深度溯源调研，到重塑页面与跨页整合，再到自动化执行。", "From cited research to live page restyling and reusable automation.")}</span></h2></div><div class="capability-showcase container"><div class="capability-rail" role="tablist" aria-label="${t("产品能力", "Product capabilities")}" aria-orientation="vertical" data-tab-group="capability">${capabilities.map((capability, i) => `<button type="button" role="tab" id="capability-tab-${i}" aria-controls="${capability.id}" aria-selected="${i === 0}" tabindex="${i === 0 ? 0 : -1}"><span class="capability-index" aria-hidden="true">0${i + 1}</span>${capability.name}<span aria-hidden="true">↗</span></button>`).join("")}</div><div class="capability-panels">${capabilities.map((capability, i) => `<section class="capability-panel" role="tabpanel" id="${capability.id}" aria-labelledby="capability-tab-${i}" tabindex="0" ${i ? "hidden" : ""}><div class="capability-copy"><h3>${capability.title}</h3><p>${capability.description}</p></div>${capability.art}</section>`).join("")}</div></div>
    <div class="platform-notes container"><div>${icon("read")}<span>${t("围绕当前内容工作", "Start with the page")}</span></div><div>${icon("write")}<span>${t("保留有用的上下文", "Keep useful context")}</span></div><div>${icon("act")}<span>${t("从想法推进到行动", "Turn thought into progress")}</span></div></div></section>
    <section class="setup-section" id="workflow" aria-labelledby="setup-title"><div class="container"><span class="eyebrow">${t("如何开始", "YOUR FIRST CONVERSATION")}</span><h2 id="setup-title">${t("从安装，到第一次回答。", "Three steps to your first answer.")}</h2><ol class="setup-steps"><li><span>01</span><h3>${t("加载扩展", "Load the extension")}</h3><p>${t("下载并解压，在 Chrome 开发者模式中加载。", "Download, extract, then load it in Chrome’s developer mode.")}</p><a href="${pathFor(locale, "install")}#load">${t("查看加载步骤", "See loading steps")}${arrow}</a></li><li><span>02</span><h3>${t("配置自己的模型", "Connect your model")}</h3><p>${t("设置 → 模型，填写地址、密钥和模型名称，核对协议。", "Open Settings → Models. Enter your endpoint, key and model, then check the protocol.")}</p><a href="${pathFor(locale, "install")}#configure">${t("查看模型配置", "See model setup")}${arrow}</a></li><li><span>03</span><h3>${t("一键试玩 5 大场景", "Try 5 flagship flows")}</h3><p>${t("打开任意网页并打开侧栏，点击「快速开始」里的任意玩法卡片即可体验。", "Open any webpage and side panel, then click any flagship card in Quick Start.")}</p><a href="${pathFor(locale, "install")}#start">${t("开始第一段对话", "Start your first conversation")}${arrow}</a></li></ol></div></section>
    <section class="control-section" id="control" aria-labelledby="control-title"><div class="container"><div class="section-heading"><span class="eyebrow">${t("自主掌控", "Your control")}</span><h2 id="control-title">${t("能力更强，选择依然在你。", "Powerful by design. Yours by choice.")}<br><span>${t("模型、数据、权限，都有清楚的边界。", "Your models, your data, and a clear scope.")}</span></h2></div><div class="control-grid"><article class="control-card"><div class="model-picker-preview" aria-hidden="true"><span class="settings-label">${t("模型服务", "Model provider")}</span><div class="provider-selection"><span class="record-avatar avatar-0">O</span><span>OpenAI-compatible</span>${chevron}</div><div class="provider-option"><span class="record-avatar avatar-1">A</span>Anthropic<span>${check}</span></div><div class="provider-option"><span class="record-avatar avatar-2">G</span>Gemini<span>${check}</span></div></div><div class="control-card-copy"><h3>${t("你的模型，你来选择。", "Choose the model that fits.")}</h3><p>${t("连接兼容 OpenAI 的 API、Anthropic 或 Gemini。使用你自己的服务地址与凭据。", "Connect an OpenAI-compatible API, Anthropic or Gemini with your own endpoint and credentials.")}</p></div></article><article class="control-card"><div class="data-preview" aria-hidden="true"><span class="settings-label">${t("数据位置", "Data location")}</span><div class="local-storage-visual">${icon("server")}<span><strong>${t("当前浏览器", "This browser")}</strong><small>${t("会话、文件与偏好", "Conversations, files & preferences")}</small></span><span class="local-dot"></span></div><div class="data-destination">${icon("sliders")}<span>${t("配置的模型与服务", "Your connected services")}</span><span>${arrow}</span></div><p>${t("使用相关能力时，必要内容会发送到你配置的服务。", "Relevant content reaches the services you configure when a feature uses them.")}</p></div><div class="control-card-copy"><h3>${t("数据流，清楚可见。", "Know where your content goes.")}</h3><p>${t("本地保存日常工作，自托管服务按需连接。查看隐私说明，了解每条数据通道。", "Keep everyday work locally. Connect a server when needed, with clear information about each data flow.")}</p></div></article><article class="control-card"><div class="permission-preview" aria-hidden="true"><span class="settings-label">${t("执行权限", "Execution permissions")}</span><div class="permission-row">${icon("read")}<span>${t("只读", "Read only")}</span><span class="permission-radio"></span></div><div class="permission-row permission-selected">${icon("lock")}<span>${t("按需确认", "Ask as needed")}</span><span class="permission-radio"></span></div><div class="permission-row">${icon("act")}<span>${t("自动执行", "Automatic")}</span><span class="permission-radio"></span></div></div><div class="control-card-copy"><h3>${t("范围，由你设定。", "Set the right boundaries.")}</h3><p>${t("在会话输入框旁选择权限模式。按需确认会审阅提交、写入和代码；普通浏览与交互直接执行。", "Choose permissions beside the conversation input. Ask as needed reviews submissions, writes and code while ordinary browsing proceeds directly.")}</p></div></article></div><a class="text-link privacy-link" href="${pathFor(locale, "privacy")}">${t("了解隐私与数据处理", "Read the privacy policy")}${arrow}</a></div></section>
    <section class="faq-section container" id="faq" aria-labelledby="faq-title"><div class="faq-heading"><span class="eyebrow">${t("常见问题", "Questions")}</span><h2 id="faq-title">${t("开始之前，\n你可能想了解。", "A few things\nto know.")}</h2><a class="text-link" href="mailto:${SITE_CONTACT}">${t("和我们聊聊", "Get in touch")}${arrow}</a></div><div class="faq-list">${questions.map((question) => `<details name="faq"><summary>${question[0]}<span class="details-icon" aria-hidden="true"></span></summary><p>${question[1]}</p></details>`).join("")}</div></section>
    <section class="closing-section"><div class="container"><span class="eyebrow">DUOFLOW</span><h2>${t("Human + AI 的下一步，就在浏览器里。", "Your browser workflow, as a duo.")}</h2><p>${t("让 AI 搭档融入你的每一次网页操作。", "Bring your AI duo into the way you work.")}</p><div class="closing-actions"><a class="button button-secondary" href="#demo">${t("试用示例", "Try demo")}</a><a class="button" href="${pathFor(locale, "install")}">${t("下载开发预览版", "Download the developer preview")}</a></div><span class="closing-note">${t("Chrome 138+ · 自选模型 · 开发版扩展", "Chrome 138+ · Your model · Development extension")}</span></div></section>
  </main>${footer(locale)}`;
}
