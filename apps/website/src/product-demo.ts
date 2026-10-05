import type { Locale } from "./html.ts";
import { arrow, check, chevron, escapeHtml, icon, logo } from "./html.ts";

export function productDemo(locale: Locale): string {
  const en = locale === "en";
  const t = (zh: string, english: string) => (en ? english : zh);
  const modes = [
    ["research", "read", t("读懂网页", "Read pages")],
    ["writing", "write", t("内容草稿", "Drafts")],
    ["actions", "act", t("任务计划", "Tasks")],
  ] as const;
  const sources = [
    [
      "D",
      t("接口更新说明", "API update notice"),
      "docs.example.com / api-update",
      t("原始页面", "Page"),
      "api",
    ],
    [
      "S",
      t("选中段落", "Selected passage"),
      t("当前网页 / 发布公告", "Current page / release notes"),
      t("页面选区", "Selection"),
      "guide",
    ],
    ["C", t("迁移清单", "Migration checklist"), "workspace / files", t("会话文件", "File"), "file"],
    ["I", t("集成记录", "Integration notes"), "workspace / notes", t("项目笔记", "Note"), "note"],
    [
      "W",
      t("团队通知", "Team announcement"),
      "workspace / drafts",
      t("内容草稿", "Draft"),
      "model",
    ],
    [
      "P",
      t("权限设置", "Permission settings"),
      "workspace / settings",
      t("配置记录", "Settings"),
      "config",
    ],
  ];
  const checklist = t(
    "# API 迁移清单（官网示例）\n\n截止日期：10 月 28 日\n\n- [ ] 检查并列出仍在使用旧版密钥的服务。\n- [ ] 更新密钥与接入配置，验证服务运行正常。\n\n来源：官网演示中的 API 更新说明。该文件在浏览器本地生成，不执行真实迁移操作。\n",
    "# API migration checklist (website example)\n\nDeadline: 28 October\n\n- [ ] List services that still use legacy keys.\n- [ ] Update keys and integration settings, then check that each service works.\n\nSource: the illustrative API update notice on this website. This file is generated locally and does not execute a migration.\n",
  );
  const table = `<div class="records-scroll" role="region" aria-label="${t("研究资料示意", "Illustrative research records")}" tabindex="0"><table class="records-table"><thead><tr><th scope="col"><span class="record-checkbox" aria-hidden="true"></span>${t("资料", "Source")}</th><th scope="col">${t("来源", "Location")}</th><th scope="col">${t("类型", "Type")}</th><th scope="col">${t("状态", "Status")}</th></tr></thead><tbody>${sources.map((s, i) => `<tr><td><span class="record-checkbox" aria-hidden="true"></span><span class="record-avatar avatar-${i}">${s[0]}</span><span>${s[1]}</span></td><td><span class="record-location">${s[2]}</span></td><td><span class="tag tag-${s[4]}">${s[3]}</span></td><td><span class="status-complete">${check}${t("已整理", "Reviewed")}</span></td></tr>`).join("")}</tbody></table></div>`;
  const csv = [
    ["Source", "Location", "Type", "Status"],
    ...sources.map((source) => [source[1], source[2], source[3], "Reviewed"]),
  ]
    .map((row) => row.map((field) => `"${field?.replaceAll('"', '""') ?? ""}"`).join(","))
    .join("\r\n");
  return `<div class="product-stage" id="demo" aria-label="${t("Web Assist 交互演示", "Web Assist interactive demo")}"><div class="stage-lines" aria-hidden="true"></div><div class="workspace-window">
    <div class="window-chrome"><div class="window-dots" aria-hidden="true"><i></i><i></i><i></i></div><span>${t("我的工作台", "My workspace")}</span><span class="preview-badge">${t("交互演示", "Interactive preview")}</span></div>
    <div class="workspace-layout"><aside class="workspace-sidebar"><div class="workspace-name">${logo}<strong>${t("我的工作空间", "My workspace")}</strong>${chevron}</div><span class="workspace-caption">${t("工作台", "WORKSPACE")}</span><div class="workspace-tabs" role="tablist" aria-label="${t("演示场景", "Demo scenarios")}" aria-orientation="vertical" data-tab-group="workspace">${modes.map(([key, symbol, text], i) => `<button type="button" role="tab" id="workspace-tab-${key}" aria-controls="workspace-panel-${key}" aria-selected="${i === 0}" tabindex="${i === 0 ? 0 : -1}" data-demo-mode="${key}">${icon(symbol)}<span>${text}</span><span class="workspace-count">${[6, 2, 3][i]}</span></button>`).join("")}</div><div class="workspace-divider"></div><span class="workspace-caption">${t("当前上下文", "CURRENT CONTEXT")}</span><div class="workspace-context">${icon("read")}<span>${t("API 迁移", "API migration")}</span></div><div class="workspace-context">${icon("write")}<span>${t("团队沟通", "Team communication")}</span></div><div class="workspace-sidebar-bottom"><span class="personal-avatar">J</span><span>${t("个人工作空间", "Personal workspace")}</span></div></aside>
    <div class="workspace-main"><div class="workspace-topbar"><span>${icon("read")}<strong>${t("浏览器工作台", "Browser workspace")}</strong><span class="breadcrumb-divider">/</span><span>${t("接口更新", "API update")}</span></span><div><span class="workspace-live"><i></i>${t("上下文已连接", "Context connected")}</span></div></div>
    <section class="workspace-panel" role="tabpanel" id="workspace-panel-research" aria-labelledby="workspace-tab-research" tabindex="0"><div class="workspace-research-heading"><span>${icon("read")}${t("API 更新说明", "API update notice")}</span></div><div class="workspace-original" id="workspace-original">${migrationSource(locale)}</div><div id="workspace-records" hidden>${table}<div class="workspace-footer"><span>${t("6 条示例资料", "6 example sources")}</span></div></div>
      <div class="assistant-card"><div class="assistant-card-top">${logo}<strong>Web Assist</strong><span class="assistant-spark" aria-hidden="true">✧</span></div><p class="assistant-question"><span class="desktop-question">${t("这次更新需要做什么？给我截止时间和行动清单。", "What should I do for this update? Give me the deadline and action items.")}</span><span class="mobile-question">${t("截止时间和行动清单？", "Deadline and action items?")}</span></p><div class="assistant-progress">${check}${t("已核对原文与选区", "Checked the page and selection")}</div><h3>${t("10 月 28 日前，完成两件事。", "Two things to do by 28 October.")}</h3><ul class="assistant-points"><li>${t("检查仍在使用旧版密钥的服务。", "Find services that still use legacy keys.")}</li><li>${t("更新密钥与接入配置，并验证运行。", "Update keys and settings, then verify each service.")}</li></ul><p class="assistant-grounding">${t("依据：页面高亮的迁移说明。", "Source: the highlighted migration notice.")}</p><div class="assistant-file">${icon("write")}<span>${t("迁移清单.md", "migration-checklist.md")}</span><button type="button" data-download-checklist data-content="${escapeHtml(checklist)}" aria-label="${t("下载示例清单", "Download example checklist")}">${t("下载示例", "Download example")}${arrow}</button></div><button type="button" class="assistant-followup" data-demo-followup aria-controls="demo-followup-answer" aria-expanded="false">${t("如果来不及迁移，会发生什么？", "What if I miss the deadline?")}${arrow}</button><p id="demo-followup-answer" class="assistant-followup-answer" hidden>${t("原文说明：10 月 28 日之后，旧版密钥将失效。你可以先确认受影响的服务，再安排迁移；这份示例没有提供延期方案。", "The notice says legacy keys stop working after 28 October. Identify the affected services and schedule their migration. This example does not specify an extension.")}</p><span class="demo-sample-note">${t("预设演示，不调用模型", "Preset example. No model request.")}</span></div><div class="workspace-source-controls"><button type="button" class="mini-button" data-source-view aria-expanded="false" aria-controls="workspace-records" data-list-label="${t("查看资料", "View sources")}" data-page-label="${t("回到原文", "Back to page")}">${t("查看资料", "View sources")}</button><button type="button" class="mini-button" data-export-demo data-csv="${escapeHtml(csv)}">${t("导出 CSV", "Export CSV")}${arrow}</button></div><span class="workspace-export-feedback" data-export-feedback role="status"></span>
    </section>
    <section class="workspace-panel writing-workspace" role="tabpanel" id="workspace-panel-writing" aria-labelledby="workspace-tab-writing" tabindex="0" hidden><div class="workspace-page-title"><h2>${t("把想法，表达清楚。", "A clearer way to say it.")}</h2><span class="tiny-neutral-tag">${t("草稿", "Draft")}</span></div><div class="draft-workspace-grid"><div class="source-excerpt"><span class="workspace-caption">${t("原始内容", "ORIGINAL TEXT")}</span><h3>${t("API 更新通知", "API update announcement")}</h3><p>${t("我们准备更新 API，团队需要检查正在使用的接口。部分服务可能需要调整设置，请各位同事在这周五前同步情况。", "We are updating our API and need the team to review existing integrations. Some services may need new settings. Please share an update by Friday.")}</p><span class="source-highlight">${t("让通知更清晰，也更友好。", "Make this clearer and more approachable.")}</span></div><div class="draft-document"><div class="draft-titlebar">${icon("write")}${t("团队通知 · 草稿", "Team announcement · Draft")}<span>${t("自动保存示意", "Autosave preview")}</span></div><div class="draft-format" aria-hidden="true"><span>H₁</span><b>B</b><i>I</i><span>↗</span><span>≡</span></div><div class="draft-prose"><h3>${t("API 升级，准备好下一步。", "Our API is getting an upgrade.")}</h3><p>${t("大家好，我们即将升级团队使用的 API。请检查你负责的服务，并在周五前简单同步目前的接入情况。", "Hi team — our API is getting an upgrade. Please check the services you own and share a short integration update by Friday.")}</p><p>${t("如果需要协助，直接在这里回复。我们一起把这次更新顺利完成。", "Need a hand? Reply here and we’ll work through the update together.")}</p><div class="draft-note">${check}${t("表达已调整。草稿尚未发送。", "Draft refined. Nothing has been sent.")}</div></div></div></div></section>
    <section class="workspace-panel actions-workspace" role="tabpanel" id="workspace-panel-actions" aria-labelledby="workspace-tab-actions" tabindex="0" hidden><div class="workspace-page-title"><h2>${t("迁移任务计划", "Migration task plan")}</h2><span class="tag tag-guide">${t("受保护模式", "Guarded mode")}</span></div><div class="task-board">${[t("准备", "To do"), t("进行中", "In progress"), t("待审阅", "Review")].map((heading, i) => `<div class="task-column"><span><i class="task-dot task-dot-${i}"></i>${heading}<small>1</small></span><article class="task-card"><span class="task-id">WA-${104 + i}</span><h3>${[t("检查现有集成", "Review existing integrations"), t("整理迁移清单", "Prepare migration checklist"), t("保存到会话文件", "Save to conversation files")][i]}</h3><p>${[t("汇总相关页面与项目资料。", "Gather the relevant pages and project context."), t("列出操作步骤与截止时间。", "List the steps and migration deadline."), t("检查计划与权限，再决定下一步。", "Review the plan and permissions before continuing.")][i]}</p><span class="task-assignee">${logo} Web Assist</span></article></div>`).join("")}</div><div class="review-request"><div>${icon("lock")}<span><strong>${t("你来决定下一步。", "You choose the next step.")}</strong><small>${t("这份示例计划处于等待审阅状态。", "This example plan is waiting for review.")}</small></span></div><button type="button" class="button button-secondary" data-demo-review aria-controls="demo-feedback-act" aria-expanded="false">${t("查看计划", "Review plan")}${arrow}</button><p id="demo-feedback-act" data-demo-feedback role="status" hidden>${t("示例范围：整理页面资料、生成清单、保存会话文件。官网演示不会执行这些操作。", "Example scope: organize page context, prepare a checklist, and save conversation files. This website demo does not execute those actions.")}</p></div></section>
    </div></div></div><div class="stage-caption"><span>${t("页面、资料和任务，在同一个上下文里。", "Pages, ideas, and tasks. One shared context.")}</span><span>${t("产品交互示意", "Illustrative product preview")}</span></div></div>`;
}

export function migrationSource(locale: Locale): string {
  const en = locale === "en";
  return `<article class="reading-document"><span class="document-kicker">${en ? "ENGINEERING NOTES" : "技术说明"}</span><h4>${en ? "API migration notice" : "新版 API 迁移说明"}</h4><p>${en ? "The new API uses a separate service endpoint and project key. Existing integrations continue to work during the transition." : "新版 API 使用独立的服务地址和项目密钥。过渡期间，现有集成继续运行。"}</p><mark>${en ? "Update services using legacy keys before 28 October. After this date, legacy keys will no longer be accepted." : "请在 10 月 28 日前更新仍在使用旧版密钥的服务。此后，旧版密钥将不再被接受。"}</mark><div class="document-lines" aria-hidden="true"><i></i><i></i><i></i></div><span class="source-selection-label">${en ? "Selected passage" : "已选中的页面内容"}</span></article>`;
}

export function researchArtwork(locale: Locale): string {
  const en = locale === "en";
  return `<div class="feature-art research-art"><div class="art-browser-bar"><span class="art-domain">${icon("lock")}docs.example.com / api-update</span><span aria-hidden="true">···</span></div><div class="research-art-layout">${migrationSource(locale)}<div class="reading-insight"><div>${logo}<strong>Web Assist</strong></div><span class="insight-status">${check}${en ? "Checked the context" : "已核对当前内容"}</span><h4>${en ? "28 October. Two clear steps." : "10 月 28 日。\n两件事，清楚完成。"}</h4><p>${en ? "Find services using legacy keys, then update their keys and integration settings before the deadline." : "先找到仍使用旧版密钥的服务，再更新密钥与接入配置，并验证运行。"}</p><span class="insight-source">${en ? "From the selected migration notice" : "来自当前选中的迁移说明"}</span></div></div></div>`;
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
