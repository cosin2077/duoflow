import type { Locale } from "./html.ts";
import { arrow, check, chevron, escapeHtml, icon, logo } from "./html.ts";

export function productDemo(locale: Locale): string {
  const en = locale === "en";
  const t = (zh: string, english: string) => (en ? english : zh);
  const modes = [
    ["research", "read", t("研究资料", "Research")],
    ["writing", "write", t("内容草稿", "Drafts")],
    ["actions", "act", t("任务计划", "Tasks")],
  ] as const;
  const sources = [
    ["O", "OpenAI", "platform.openai.com", t("接口文档", "API docs"), "api"],
    ["A", "Anthropic", "docs.anthropic.com", t("开发指南", "Developer guide"), "guide"],
    ["G", "Gemini", "ai.google.dev", t("模型说明", "Model guide"), "model"],
    [
      "W",
      t("团队工作流", "Team workflow"),
      "workspace / notes",
      t("项目笔记", "Project notes"),
      "note",
    ],
    [
      "D",
      t("接入清单", "Integration checklist"),
      "workspace / files",
      t("会话文件", "Conversation file"),
      "file",
    ],
    [
      "P",
      t("权限与边界", "Permission boundaries"),
      "workspace / settings",
      t("配置记录", "Settings"),
      "config",
    ],
  ];
  const table = `<div class="records-scroll" role="region" aria-label="${t("研究资料示意", "Illustrative research records")}" tabindex="0"><table class="records-table"><thead><tr><th scope="col"><span class="record-checkbox" aria-hidden="true"></span>${t("资料", "Source")}</th><th scope="col">${t("来源", "Location")}</th><th scope="col">${t("类型", "Type")}</th><th scope="col">${t("状态", "Status")}</th></tr></thead><tbody>${sources.map((s, i) => `<tr><td><span class="record-checkbox" aria-hidden="true"></span><span class="record-avatar avatar-${i}">${s[0]}</span><span>${s[1]}</span></td><td><span class="record-location">${s[2]}</span></td><td><span class="tag tag-${s[4]}">${s[3]}</span></td><td><span class="status-complete">${check}${t("已整理", "Reviewed")}</span></td></tr>`).join("")}</tbody></table></div>`;
  const csv = [
    ["Source", "Location", "Type", "Status"],
    ...sources.map((source) => [source[1], source[2], source[3], "Reviewed"]),
  ]
    .map((row) => row.map((field) => `"${field?.replaceAll('"', '""') ?? ""}"`).join(","))
    .join("\r\n");
  return `<div class="product-stage" id="demo" aria-label="${t("Web Assist 交互演示", "Web Assist interactive demo")}"><div class="stage-lines" aria-hidden="true"></div><div class="workspace-window">
    <div class="window-chrome"><div class="window-dots" aria-hidden="true"><i></i><i></i><i></i></div><span>${t("我的工作台", "My workspace")}</span><span class="preview-badge">${t("交互演示", "Interactive preview")}</span></div>
    <div class="workspace-layout"><aside class="workspace-sidebar"><div class="workspace-name">${logo}<strong>${t("我的工作空间", "My workspace")}</strong>${chevron}</div><span class="workspace-caption">${t("工作台", "WORKSPACE")}</span><div class="workspace-tabs" role="tablist" aria-label="${t("演示场景", "Demo scenarios")}" aria-orientation="vertical" data-tab-group="workspace">${modes.map(([key, symbol, text], i) => `<button type="button" role="tab" id="workspace-tab-${key}" aria-controls="workspace-panel-${key}" aria-selected="${i === 0}" tabindex="${i === 0 ? 0 : -1}" data-demo-mode="${key}">${icon(symbol)}<span>${text}</span><span class="workspace-count">${[6, 2, 3][i]}</span></button>`).join("")}</div><div class="workspace-divider"></div><span class="workspace-caption">${t("当前上下文", "CURRENT CONTEXT")}</span><div class="workspace-context">${icon("read")}<span>${t("模型接入研究", "Model integration")}</span></div><div class="workspace-context">${icon("write")}<span>${t("团队沟通", "Team communication")}</span></div><div class="workspace-sidebar-bottom"><span class="personal-avatar">J</span><span>${t("个人工作空间", "Personal workspace")}</span></div></aside>
    <div class="workspace-main"><div class="workspace-topbar"><span>${icon("read")}<strong>${t("浏览器工作台", "Browser workspace")}</strong><span class="breadcrumb-divider">/</span><span>${t("产品研究", "Product research")}</span></span><div><span class="workspace-live"><i></i>${t("上下文已连接", "Context connected")}</span></div></div>
    <section class="workspace-panel" role="tabpanel" id="workspace-panel-research" aria-labelledby="workspace-tab-research" tabindex="0"><div class="workspace-page-title"><h2>${t("模型接入研究", "Model integration research")}</h2><span class="tiny-neutral-tag">${t("6 条资料", "6 sources")}</span></div><div class="workspace-toolbar"><span class="view-label">${icon("read")}${t("全部资料", "All sources")}${chevron}</span><button type="button" class="mini-button" data-export-demo data-csv="${escapeHtml(csv)}">${t("导出 CSV", "Export CSV")}${arrow}</button></div><div class="mobile-sources">${sources
      .slice(0, 3)
      .map(
        (source, i) =>
          `<span><span class="record-avatar avatar-${i}">${source[0]}</span>${source[1]}</span>`,
      )
      .join(
        "",
      )}</div>${table}<div class="workspace-footer"><span>${t("已保存到会话资料", "Saved in conversation context")}</span><span data-export-feedback role="status"></span></div>
      <div class="assistant-card"><div class="assistant-card-top">${logo}<strong>Web Assist</strong><span class="assistant-spark" aria-hidden="true">✧</span></div><p class="assistant-question">${t("比较这三个模型的接入方式，帮我整理成一份清单。", "Compare these three providers and prepare an integration checklist.")}</p><div class="assistant-progress">${check}${t("已整理页面与选区内容", "Page and selection organized")}</div><h3>${t("先看关键差异。", "Here are the essentials.")}</h3><ul class="assistant-points"><li>${t("三个服务均可独立配置。", "Each provider can be configured separately.")}</li><li>${t("使用各自的地址、模型与凭据。", "Use each provider’s endpoint, model and credentials.")}</li><li>${t("调用费用与数据政策由服务商决定。", "Pricing and data policies depend on your provider.")}</li></ul><div class="assistant-file">${icon("write")}<span>${t("模型接入清单.md", "integration-checklist.md")}</span><span class="file-status">${t("示例", "Sample")}</span></div><div class="assistant-composer"><span>${t("继续问点什么…", "Ask a follow-up…")}</span><span aria-hidden="true">↑</span></div></div>
    </section>
    <section class="workspace-panel writing-workspace" role="tabpanel" id="workspace-panel-writing" aria-labelledby="workspace-tab-writing" tabindex="0" hidden><div class="workspace-page-title"><h2>${t("把想法，表达清楚。", "A clearer way to say it.")}</h2><span class="tiny-neutral-tag">${t("草稿", "Draft")}</span></div><div class="draft-workspace-grid"><div class="source-excerpt"><span class="workspace-caption">${t("原始内容", "ORIGINAL TEXT")}</span><h3>${t("API 更新通知", "API update announcement")}</h3><p>${t("我们准备更新 API，团队需要检查正在使用的接口。部分服务可能需要调整设置，请各位同事在这周五前同步情况。", "We are updating our API and need the team to review existing integrations. Some services may need new settings. Please share an update by Friday.")}</p><span class="source-highlight">${t("让通知更清晰，也更友好。", "Make this clearer and more approachable.")}</span></div><div class="draft-document"><div class="draft-titlebar">${icon("write")}${t("团队通知 · 草稿", "Team announcement · Draft")}<span>${t("自动保存示意", "Autosave preview")}</span></div><div class="draft-format" aria-hidden="true"><span>H₁</span><b>B</b><i>I</i><span>↗</span><span>≡</span></div><div class="draft-prose"><h3>${t("API 升级，准备好下一步。", "Our API is getting an upgrade.")}</h3><p>${t("大家好，我们即将升级团队使用的 API。请检查你负责的服务，并在周五前简单同步目前的接入情况。", "Hi team — our API is getting an upgrade. Please check the services you own and share a short integration update by Friday.")}</p><p>${t("如果需要协助，直接在这里回复。我们一起把这次更新顺利完成。", "Need a hand? Reply here and we’ll work through the update together.")}</p><div class="draft-note">${check}${t("表达已调整。草稿尚未发送。", "Draft refined. Nothing has been sent.")}</div></div></div></div></section>
    <section class="workspace-panel actions-workspace" role="tabpanel" id="workspace-panel-actions" aria-labelledby="workspace-tab-actions" tabindex="0" hidden><div class="workspace-page-title"><h2>${t("迁移任务计划", "Migration task plan")}</h2><span class="tag tag-guide">${t("受保护模式", "Guarded mode")}</span></div><div class="task-board">${[t("准备", "To do"), t("进行中", "In progress"), t("待审阅", "Review")].map((heading, i) => `<div class="task-column"><span><i class="task-dot task-dot-${i}"></i>${heading}<small>1</small></span><article class="task-card"><span class="task-id">WA-${104 + i}</span><h3>${[t("检查现有集成", "Review existing integrations"), t("整理迁移清单", "Prepare migration checklist"), t("保存到会话文件", "Save to conversation files")][i]}</h3><p>${[t("汇总相关页面与项目资料。", "Gather the relevant pages and project context."), t("列出操作步骤与截止时间。", "List the steps and migration deadline."), t("检查计划与权限，再决定下一步。", "Review the plan and permissions before continuing.")][i]}</p><span class="task-assignee">${logo} Web Assist</span></article></div>`).join("")}</div><div class="review-request"><div>${icon("lock")}<span><strong>${t("你来决定下一步。", "You choose the next step.")}</strong><small>${t("这份示例计划处于等待审阅状态。", "This example plan is waiting for review.")}</small></span></div><button type="button" class="button button-secondary" data-demo-review aria-controls="demo-feedback-act" aria-expanded="false">${t("查看计划", "Review plan")}${arrow}</button><p id="demo-feedback-act" data-demo-feedback role="status" hidden>${t("示例范围：整理页面资料、生成清单、保存会话文件。官网演示不会执行这些操作。", "Example scope: organize page context, prepare a checklist, and save conversation files. This website demo does not execute those actions.")}</p></div></section>
    </div></div></div><div class="stage-caption"><span>${t("页面、资料和任务，在同一个上下文里。", "Pages, ideas, and tasks. One shared context.")}</span><span>${t("产品交互示意", "Illustrative product preview")}</span></div></div>`;
}

export function researchArtwork(locale: Locale): string {
  const en = locale === "en";
  return `<div class="feature-art research-art"><div class="art-browser-bar"><span class="art-domain">${icon("lock")}docs.example.com / product-update</span><span aria-hidden="true">···</span></div><div class="research-art-layout"><article class="reading-document"><span class="document-kicker">${en ? "ENGINEERING NOTES" : "技术说明"}</span><h4>${en ? "A clearer path to your next release." : "下一次更新，\n从清楚的理解开始。"}</h4><p>${en ? "The new API simplifies authentication and keeps existing integrations running during the transition." : "新的 API 简化了身份认证流程。过渡期间，现有集成仍可运行，团队可以按计划完成迁移。"}</p><mark>${en ? "Migrate before 14 September. Legacy API keys stop working after this date." : "请在 9 月 14 日前完成迁移。该日期之后，旧版 API 密钥将失效。"}</mark><div class="document-lines" aria-hidden="true"><i></i><i></i><i></i></div></article><div class="reading-insight"><div>${logo}<strong>Web Assist</strong></div><span class="insight-status">${check}${en ? "Context understood" : "已理解当前内容"}</span><h4>${en ? "One deadline. A clear next step." : "一个截止日期。\n一个清楚的下一步。"}</h4><p>${en ? "14 September is the hard deadline. Check existing integrations before moving to the new API." : "9 月 14 日是明确的截止日期。迁移前，先检查仍在使用旧版密钥的集成。"}</p><span class="insight-source">${en ? "From the selected paragraph" : "来自当前选中的段落"}</span></div></div></div>`;
}

export function writingArtwork(locale: Locale): string {
  const en = locale === "en";
  const options = en ? ["Clearer", "Shorter", "Chinese"] : ["更清晰", "更简短", "英文版"];
  const paragraphs = en
    ? [
        "Hi team — our API is getting an upgrade. Please check the services you own and share a short update by Friday. Need a hand? Reply here and we’ll work through it together.",
        "Our API is being upgraded. Please check your services and share an update by Friday. Reply here if you need help.",
        "大家好，团队的 API 即将升级。请检查负责的服务，并在周五前同步情况。需要帮助可以直接回复。",
      ]
    : [
        "大家好，我们即将升级团队使用的 API。请检查你负责的服务，并在周五前简单同步目前的接入情况。如果需要协助，直接在这里回复，我们一起解决。",
        "团队 API 即将升级。请在周五前检查负责的服务并同步情况，需要帮助可以直接回复。",
        "Hi team — our API is getting an upgrade. Please check the services you own and share a short update by Friday. Need a hand? Reply here and we’ll work through it together.",
      ];
  return `<div class="feature-art writing-art"><div class="writing-art-sheet"><div class="art-document-label">${icon("write")}${en ? "Team announcement" : "团队公告"}<span>${en ? "Draft" : "草稿"}</span></div><div class="writing-options" role="tablist" aria-label="${en ? "Writing style" : "改写风格"}" data-tab-group="tone">${options.map((option, i) => `<button type="button" role="tab" id="tone-tab-${i}" aria-controls="tone-panel-${i}" aria-selected="${i === 0}" tabindex="${i === 0 ? 0 : -1}">${option}</button>`).join("")}</div>${paragraphs.map((paragraph, i) => `<div class="tone-panel" role="tabpanel" id="tone-panel-${i}" aria-labelledby="tone-tab-${i}" tabindex="0" ${i ? "hidden" : ""}><h4>${en ? "Good ideas. Better words." : "好的想法，值得清楚的表达。"}</h4><p>${paragraph}</p><span class="writing-caret" aria-hidden="true"></span></div>`).join("")}<div class="writing-art-status">${check}${en ? "Ready for your review. Nothing sent." : "已生成草稿，尚未发送。"}</div></div><div class="writing-prompt-float">${logo}<span>${en ? "Make this clearer and friendlier." : "帮我把这段通知改得更清晰、友好。"}</span></div></div>`;
}

export function actionArtwork(locale: Locale): string {
  const en = locale === "en";
  const steps = en
    ? [
        ["read", "Read the page", "Relevant context"],
        ["act", "Prepare a plan", "Steps & boundaries"],
        ["lock", "Review permissions", "Guarded mode"],
        ["write", "Save the result", "Conversation files"],
      ]
    : [
        ["read", "读取页面", "当前内容与选区"],
        ["act", "整理行动计划", "步骤与操作范围"],
        ["lock", "审阅与授权", "受保护模式"],
        ["write", "保存结果", "会话文件与记录"],
      ];
  return `<div class="feature-art action-art"><div class="workflow-canvas">${steps.map((step, i) => `<div class="flow-node flow-node-${i}"><div class="flow-symbol">${icon(step[0] as "read" | "act" | "lock" | "write")}</div><div><span>${step[1]}</span><small>${step[2]}</small></div><span class="flow-state">${i < 2 ? check : i === 2 ? "◷" : ""}</span></div>${i < 3 ? '<div class="flow-connector" aria-hidden="true"><i></i><span>↓</span></div>' : ""}`).join("")}</div><div class="workflow-run-badge"><span class="live-dot"></span>${en ? "A clear, visible next step" : "每一步，都看得见"}</div></div>`;
}
