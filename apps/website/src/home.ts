import type { Locale } from "./html.ts";
import { arrow, check, footer, header, icon, logo, pathFor } from "./html.ts";

function demo(locale: Locale): string {
  const en = locale === "en";
  const scenarios = en
    ? [
        {
          key: "read",
          tab: "Understand",
          tag: "PRODUCT UPDATE",
          title: "A clearer path to your next release.",
          subtitle: "Platform migration · Engineering notes",
          paragraph:
            "Our next-generation API brings a simpler authentication flow and a unified workspace. Existing integrations will continue to work during the transition.",
          highlight:
            "Please migrate your integrations before 14 September. Legacy API keys will no longer be accepted after this date.",
          prompt: "What matters in this update?",
          status: "Read the current page",
          resultTitle: "The essentials, in a moment.",
          result:
            "<li><strong>14 September</strong> is the migration deadline.</li><li>Legacy API keys stop working after that date.</li><li>Review existing integrations before migrating.</li>",
          note: "Source: the highlighted paragraph on this page.",
          action: "",
        },
        {
          key: "write",
          tab: "Write",
          tag: "TEAM COMMUNICATION",
          title: "Good ideas deserve clear words.",
          subtitle: "Release announcement · Draft",
          paragraph:
            "We are rolling out the new API for our team. The migration is planned for next month. Some services still use legacy keys, and we need to update them in time.",
          highlight:
            "Please review the services you own and send us an update on your migration progress by Friday.",
          prompt: "Make this announcement clearer and friendlier.",
          status: "Prepared a new draft",
          resultTitle: "Ready for your review.",
          result:
            "<p>Hi team — our API is getting an upgrade. Please check whether your services still use legacy keys and share a short migration update by Friday.</p><p>Need a hand? Reply here and we’ll work through it together.</p>",
          note: "A draft for you to review. Nothing has been sent.",
          action: "",
        },
        {
          key: "act",
          tab: "Act",
          tag: "PROJECT WORKSPACE",
          title: "Turn the next step into a plan.",
          subtitle: "Migration checklist · Project notes",
          paragraph:
            "The team has confirmed the release timeline. We now need a practical checklist to track the migration and keep each service owner informed.",
          highlight:
            "Create a migration checklist from this page, with the deadline and the services we need to review.",
          prompt: "Prepare a migration checklist for this project.",
          status: "Prepared an action plan",
          resultTitle: "A clear next step.",
          result:
            "<li>Review the integrations listed on this page.</li><li>Create a checklist with the migration deadline.</li><li>Save the checklist to the conversation files.</li>",
          note: "Review actions and permissions before execution.",
          action: `<div class="demo-decision"><span>${icon("lock")}Action preview</span><button type="button" class="demo-approve" data-demo-review aria-controls="demo-feedback-act">Review the plan ${arrow}</button><p data-demo-feedback id="demo-feedback-act" role="status" hidden>This is a website demo. No file was created and no action was executed.</p></div>`,
        },
      ]
    : [
        {
          key: "read",
          tab: "读懂",
          tag: "产品更新",
          title: "下一次更新，<br>从更清晰的理解开始。",
          subtitle: "平台迁移 · 技术说明",
          paragraph:
            "新一代 API 带来更简洁的身份认证流程和统一的工作空间。过渡期间，现有集成将继续运行，你可以按团队节奏安排迁移。",
          highlight: "请在 9 月 14 日前完成集成迁移。该日期之后，旧版 API 密钥将不再被接受。",
          prompt: "帮我提炼这篇更新说明的重点。",
          status: "已读取当前页面",
          resultTitle: "重点，已经为你整理好了。",
          result:
            "<li><strong>9 月 14 日</strong>是迁移截止日期。</li><li>截止日期之后，旧版 API 密钥将失效。</li><li>迁移前需要检查现有服务的集成情况。</li>",
          note: "信息来源：当前页面高亮的段落。",
          action: "",
        },
        {
          key: "write",
          tab: "写好",
          tag: "团队沟通",
          title: "好的想法，<br>值得更好的表达。",
          subtitle: "发布公告 · 草稿",
          paragraph:
            "我们将为团队推出新的 API，下个月进行迁移。部分服务仍在使用旧版密钥，需要按时完成更新，以确保业务平稳运行。",
          highlight: "请检查你负责的服务，并在周五前向我们同步迁移进度。",
          prompt: "把这段通知改得更清晰、友好一些。",
          status: "已生成改写草稿",
          resultTitle: "表达更清晰，沟通更从容。",
          result:
            "<p>大家好，团队的 API 即将升级。请确认你负责的服务是否仍在使用旧版密钥，并在周五前简单同步一下迁移进度。</p><p>如果需要协助，直接在这里回复，我们一起解决。</p>",
          note: "这是一份待你审阅的草稿，尚未发送。",
          action: "",
        },
        {
          key: "act",
          tab: "办妥",
          tag: "项目工作台",
          title: "把下一步，<br>变成清楚的行动。",
          subtitle: "迁移清单 · 项目记录",
          paragraph:
            "团队已确认发布计划。接下来，需要一份可执行的迁移清单，帮助大家跟踪进度，并让每位服务负责人了解需要完成的工作。",
          highlight: "根据页面内容整理迁移清单，标明截止时间和需要检查的服务。",
          prompt: "帮我为这个项目准备一份迁移清单。",
          status: "已准备行动计划",
          resultTitle: "下一步，一目了然。",
          result:
            "<li>核对页面中列出的现有集成。</li><li>整理迁移任务与截止日期。</li><li>将清单保存到会话文件中。</li>",
          note: "执行前，检查操作内容与授权范围。",
          action: `<div class="demo-decision"><span>${icon("lock")}操作预览</span><button type="button" class="demo-approve" data-demo-review aria-controls="demo-feedback-act">查看计划 ${arrow}</button><p data-demo-feedback id="demo-feedback-act" role="status" hidden>这是官网演示，没有创建文件或执行真实操作。</p></div>`,
        },
      ];
  return `<section class="demo-section container" id="demo" aria-labelledby="demo-title">
    <div class="demo-toolbar"><div><span class="tiny-label" id="demo-title">${en ? "YOUR PAGE. YOUR WORKSPACE." : "你的页面，也是你的工作台。"}</span><span class="demo-toolbar-sub">${en ? "Explore three everyday workflows" : "体验三种日常工作方式"}</span></div>
    <div class="demo-tabs" role="tablist" aria-label="${en ? "Product demo" : "产品演示"}">${scenarios.map((s, i) => `<button type="button" role="tab" id="tab-${s.key}" aria-controls="panel-${s.key}" aria-selected="${i === 0}" tabindex="${i === 0 ? "0" : "-1"}">${icon(s.key as "read" | "write" | "act")}${s.tab}</button>`).join("")}</div></div>
    <div class="browser-frame"><div class="browser-chrome"><div class="window-dots" aria-hidden="true"><i></i><i></i><i></i></div><div class="browser-address">${icon("lock")}workspace.example / ${en ? "project-notes" : "project-notes"}</div><span class="browser-symbol" aria-hidden="true">⊞</span></div>
    ${scenarios
      .map(
        (
          s,
          i,
        ) => `<div class="demo-panel" role="tabpanel" id="panel-${s.key}" aria-labelledby="tab-${s.key}" tabindex="0" ${i ? "hidden" : ""}>
      <div class="example-page"><div class="example-nav"><span class="example-wordmark"><span aria-hidden="true">◈</span> workspace</span><span>${en ? "Journal" : "工作笔记"} <span aria-hidden="true">↗</span></span></div><article class="example-article"><span class="article-tag">${s.tag}</span><h2>${s.title}</h2><p class="article-meta">${s.subtitle}<span>—</span>${en ? "4 min read" : "4 分钟阅读"}</p><p>${s.paragraph}</p><blockquote>${s.highlight}<span class="annotation-pin" aria-hidden="true">${logo}</span></blockquote><div class="article-lines" aria-hidden="true"><span></span><span></span><span></span></div></article></div>
      <aside class="example-assistant" aria-label="Web Assist ${en ? "demo" : "演示"}"><div class="assistant-heading">${logo}<strong>Web Assist</strong><span aria-hidden="true">···</span></div><div class="assistant-body"><div class="context-chip"><span class="status-dot"></span>${en ? "Current page connected" : "已连接当前页面"}</div><p class="demo-prompt">${s.prompt}</p><div class="assistant-status">${check}${s.status}</div><div class="demo-result"><span class="assistant-avatar">${logo}</span><h3>${s.resultTitle}</h3>${s.key === "write" ? s.result : `<ul>${s.result}</ul>`}<p class="result-source">${s.note}</p>${s.action}</div></div><div class="assistant-composer"><span>${en ? "What’s next?" : "接下来，想做些什么？"}</span><span class="composer-send" aria-hidden="true">${arrow}</span></div></aside></div>`,
      )
      .join("")}</div>
    <div class="demo-caption"><span>${en ? "Illustrative interface · No live AI request or action" : "产品交互示意 · 不调用模型或执行真实任务"}</span><span>${en ? "Less context switching. More context." : "减少切换，保留上下文。"}</span></div>
  </section>`;
}

export function home(locale: Locale): string {
  const en = locale === "en";
  const features = en
    ? [
        {
          name: "read",
          label: "UNDERSTAND",
          title: "Find the signal.<br>Keep the context.",
          text: "Make sense of articles, documents and complex pages. Ask a question, compare sources, and keep useful insights connected to what you’re reading.",
          tags: ["Page summaries", "Contextual questions", "Research & annotations"],
        },
        {
          name: "write",
          label: "WRITE",
          title: "From a rough thought<br>to the right words.",
          text: "Translate a passage, refine a draft, or prepare a reply. Work beside the original text, so your ideas stay close to their source.",
          tags: ["Translation", "Rewriting & drafting", "Notes that stay with you"],
        },
        {
          name: "act",
          label: "ACT",
          title: "Make a plan.<br>Move work forward.",
          text: "Bring browsing, page interaction and conversation files into one workflow. Follow the agent’s progress and review actions according to your chosen permissions.",
          tags: ["Page interaction", "Multi-tab workflows", "Files & task progress"],
        },
      ]
    : [
        {
          name: "read",
          label: "读懂 · UNDERSTAND",
          title: "信息很多，<br>重点可以很清楚。",
          text: "从长文章、技术文档到复杂网页，提炼要点、追问细节、比对资料。把有价值的发现，留在它原本的上下文里。",
          tags: ["页面总结", "上下文问答", "研究与标注"],
        },
        {
          name: "write",
          label: "写好 · WRITE",
          title: "从一个想法，<br>到恰好的表达。",
          text: "翻译段落、打磨草稿、准备回复，在原文旁边完成思考与写作。让表达更清楚，也让沟通更轻松。",
          tags: ["翻译与改写", "内容起草", "持久笔记"],
        },
        {
          name: "act",
          label: "办妥 · ACT",
          title: "有了方向，<br>也有下一步。",
          text: "把浏览、页面操作与会话文件串成完整流程。查看任务进展，并按你选择的权限模式审阅和执行操作。",
          tags: ["页面操作", "跨标签任务", "文件与执行记录"],
        },
      ];
  const steps = en
    ? [
        [
          "Start where you are.",
          "Open the side panel or select a passage. Give the agent a clear task, right beside the page.",
        ],
        [
          "Work with the context.",
          "Review the answer, draft or plan. Ask follow-up questions without starting from scratch.",
        ],
        [
          "Choose the next step.",
          "Keep the result, continue the task, or stop. Your permissions define what the agent can do.",
        ],
      ]
    : [
        ["从当前页面开始", "打开侧边栏，或选中一段文字。就在内容旁边，告诉助手你想完成什么。"],
        ["在上下文里推进", "查看回答、草稿或行动计划。继续追问和调整，无需重复交代背景。"],
        ["由你决定下一步", "保留结果、继续任务，或随时停止。通过权限设置，明确助手能做什么。"],
      ];
  const controls = en
    ? [
        [
          "sliders",
          "Your model. Your choice.",
          "Connect OpenAI-compatible, Anthropic or Gemini providers. Choose where requests go and which model fits your work.",
        ],
        [
          "lock",
          "Local data, clear boundaries.",
          "Conversations and settings are stored in your browser. Relevant content is sent to services you configure when features use it.",
        ],
        [
          "server",
          "Extend on your own terms.",
          "Use the extension on its own. Add a self-hosted server or Native Companion when you need additional tools.",
        ],
      ]
    : [
        [
          "sliders",
          "模型，由你选择",
          "连接兼容 OpenAI 的服务、Anthropic 或 Gemini。按任务选择模型，也决定请求发送到哪里。",
        ],
        [
          "lock",
          "数据，有清楚的边界",
          "会话与设置保存在浏览器中。使用相关能力时，内容会发送到你配置的模型或服务。",
        ],
        [
          "server",
          "扩展，按你的需要",
          "扩展可以独立使用。需要更多工具时，再连接自托管服务或本机 Companion。",
        ],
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
          "Approval depends on the chosen permission mode and the action. Read-only mode blocks business writes; guarded mode reviews actions by risk; autonomous and full-access settings allow broader execution. Review your settings before running a task.",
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
          "确认行为取决于权限模式与操作风险。只读模式阻止业务写入；受保护模式按风险审阅；自主模式与 full-access 设置会允许更广泛的执行。开始任务前，请检查自己的权限设置。",
        ],
        [
          "所有页面都可以使用吗？",
          "支持普通 HTTP(S) 网页。Chrome 内部页面和扩展商店存在浏览器限制；本地文件页面需要另外开启访问权限。部分站点和高级控制能力也有额外限制。",
        ],
      ];
  return `${header(locale)}<main id="main">
    <section class="hero container"><div class="hero-eyebrow"><span class="status-dot"></span>${en ? "AN AI WORKSPACE, RIGHT IN YOUR BROWSER" : "为浏览器而生的 AI 工作伙伴"}</div>
    <div class="hero-grid"><h1>${en ? "Less switching.<br><span>More doing.</span>" : "少一点切换。<br><span>多一点完成。</span>"}</h1><div class="hero-intro"><p>${en ? 'Read with clarity. Write with confidence.<br>Turn the page in front of you into a place<br class="desktop-break"> to get things done.' : "读懂信息，写好内容，推进任务。<br>让 AI 就在当前页面，<br>陪你把手上的事情做完。"}</p><div class="hero-actions"><a class="button" href="${pathFor(locale, "install")}">${en ? "Get started" : "开始使用"}${arrow}</a><a class="text-link" href="#demo">${en ? "Explore the demo" : "看看它如何工作"}<span aria-hidden="true">↗</span></a></div><span class="hero-note">${en ? "Chrome extension · Bring your own model" : "Chrome 原生扩展 · 自选 AI 模型"}</span></div></div>
    </section>${demo(locale)}
    <div class="compatibility container"><span>${en ? "WORK WITH THE MODELS YOU CHOOSE" : "连接你信赖的模型"}</span><div><span class="provider">OpenAI<span class="provider-detail"> compatible</span></span><span class="provider provider-anthropic">ANTHROPIC</span><span class="provider provider-gemini">Gemini<span class="gemini-star" aria-hidden="true">✦</span></span><span class="provider provider-custom">${en ? "Your endpoint" : "自定义服务"}${arrow}</span></div></div>
    <section class="product-section container section-space" id="product" aria-labelledby="product-title"><div class="section-intro"><div><span class="eyebrow">${en ? "A NATURAL PART OF YOUR WORK" : "融入工作，不打断工作"}</span><h2 id="product-title">${en ? "One workspace.<br>Three ways forward." : "一个工作台。<br>三种向前的方式。"}</h2></div><p>${en ? "The page is already open.<br>Keep your attention where it matters." : "页面已经打开。<br>让注意力，留在真正重要的事情上。"}</p></div><div class="features">${features.map((f, i) => `<article class="feature"><div class="feature-top"><span class="feature-number">0${i + 1}</span>${icon(f.name as "read" | "write" | "act")}</div><span class="tiny-label">${f.label}</span><h3>${f.title}</h3><p>${f.text}</p><ul class="feature-tags">${f.tags.map((tag) => `<li>${check}${tag}</li>`).join("")}</ul></article>`).join("")}</div></section>
    <section class="workflow-section" id="workflow" aria-labelledby="workflow-title"><div class="container"><div class="workflow-heading"><div><span class="eyebrow">${en ? "LESS FRICTION, BY DESIGN" : "更少阻力，更顺手的工作"}</span><h2 id="workflow-title">${en ? "Right where you need it." : "就在你需要的地方。"}</h2></div><p>${en ? "A simple rhythm.<br>From the first question to the next step." : "简单的节奏。<br>从第一个问题，到下一步行动。"}</p></div><div class="workflow-steps">${steps.map((s, i) => `<div class="workflow-step"><span class="step-number">0${i + 1}</span><h3>${s[0]}</h3><p>${s[1]}</p></div>`).join("")}</div><div class="workflow-footnote"><span>${logo} Web Assist</span><span>${en ? "Page · Side panel · Shared context" : "页面 · 侧边栏 · 共享上下文"}</span></div></div></section>
    <section class="control-section container section-space" id="control" aria-labelledby="control-title"><div class="control-intro"><span class="eyebrow">${en ? "BUILT AROUND YOUR CHOICES" : "能力更强，掌控依旧在你"}</span><h2 id="control-title">${en ? "Your workspace.<br>Your way." : "你的工作。<br>你的方式。"}</h2><p>${en ? "Choose your models, manage your data,<br>and set the boundaries that fit your work." : "选择模型，管理数据，设定权限。<br>按你的习惯，构建自己的工作环境。"}</p><a class="text-link" href="${pathFor(locale, "privacy")}">${en ? "Read our privacy policy" : "了解隐私与数据处理"}${arrow}</a></div><div class="control-list">${controls.map((c) => `<article>${icon(c[0] as "sliders" | "lock" | "server")}<div><h3>${c[1]}</h3><p>${c[2]}</p></div></article>`).join("")}</div></section>
    <section class="faq-section container" id="faq" aria-labelledby="faq-title"><div><span class="eyebrow">${en ? "A FEW THINGS TO KNOW" : "开始之前，你可能想了解"}</span><h2 id="faq-title">${en ? "Good questions." : "一些好问题。"}</h2><p>${en ? "Still have a question?" : "还有其他问题？"}<br><a class="text-link" href="mailto:swiftmatrixo2@example.test">${en ? "Let’s talk" : "和我们聊聊"}${arrow}</a></p></div><div class="faq-list">${questions.map((q) => `<details name="faq"><summary>${q[0]}<span class="details-icon" aria-hidden="true"></span></summary><p>${q[1]}</p></details>`).join("")}</div></section>
    <section class="closing-section container"><div class="closing-mark" aria-hidden="true">${logo}</div><span class="eyebrow">${en ? "MAKE ROOM FOR BETTER WORK" : "给更好的工作，留一点空间"}</span><h2>${en ? "Your next step,<br>starts on this page." : "下一步，<br>从当前页面开始。"}</h2><a class="button" href="${pathFor(locale, "install")}">${en ? "Get started with Web Assist" : "开始使用 Web Assist"}${arrow}</a><p>${en ? "Bring your curiosity. Choose your model." : "带上你的好奇心，选择你的模型。"}</p></section>
  </main>${footer(locale)}`;
}
