import { PRODUCT_NAME } from "@web-assist/brand";
import type { Locale } from "./html.ts";
import { arrow, check, escapeHtml, icon, logo } from "./html.ts";

// Scenario controls are website navigation. The preview follows the extension's
// ChatShell, Composer and ApprovalPrompt rather than inventing a workspace UI.
export function productDemo(locale: Locale): string {
  const en = locale === "en";
  const t = (zh: string, english: string) => (en ? english : zh);
  const checklist = t(
    "# 文章阅读笔记（官网示例）\n\n主题：用短暂休息恢复注意力。\n\n- 连续工作后安排短暂休息。\n- 休息时离开屏幕，走动片刻。\n\n这是本地预设阅读示例。\n",
    "# Article notes (website example)\n\nTopic: restore attention with short breaks.\n\n- Take short breaks between work sessions.\n- Step away from the screen and move around.\n\nThis is a local preset reading example.\n",
  );
  const draft = t(
    "大家好，团队 API 即将升级。请在周五前检查负责的服务，并同步接入情况。需要帮助可以直接回复，我们一起解决。",
    "Hi team — our API is getting an upgrade. Please check your services and share an integration update by Friday. Reply here if you need a hand.",
  );
  const scenarios = [
    {
      key: "research",
      label: t("读一篇文章", "Read an article"),
      symbol: "read",
      title: t("短暂休息与注意力", "Short breaks and attention"),
      prompt: t(
        "总结这篇文章的观点，给我两条可实践的建议。",
        "Summarize this article and give me two practical suggestions.",
      ),
      page: `<article class="demo-document"><span class="demo-document-kicker">${t("阅读笔记 · 示例文章", "READING · EXAMPLE ARTICLE")}</span><h3>${t("短暂休息，让注意力回来", "Restore attention with short breaks")}</h3><p>${t("连续工作容易让人分心。适时暂停，有助于重新整理思路。", "Long work sessions can scatter attention. A pause helps you gather your thoughts.")}</p><mark>${t("在工作间隙安排短暂休息，离开屏幕走动片刻，再回到手头的任务。", "Take short breaks between work sessions. Step away from the screen and move before returning to your task.")}</mark><span class="demo-selection-label">${t("已选中的文章段落", "Selected article passage")}</span></article>`,
      answer: `<h3>${t("短暂休息，帮助恢复注意力。", "Short breaks help restore attention.")}</h3><ol><li>${t("连续工作后，安排一次短暂休息。", "Take a short break after a work session.")}</li><li>${t("离开屏幕，走动片刻再继续。", "Step away from the screen and move before continuing.")}</li></ol><p class="demo-grounding">${t("依据：文章中选中的段落。", "Based on the selected article passage.")}</p><button type="button" class="demo-file" data-download-checklist data-content="${escapeHtml(checklist)}">${icon("write")}<span>${t("下载阅读笔记.md", "Download article notes.md")}</span>${arrow}</button>`,
    },
    {
      key: "writing",
      label: t("改一段工作通知", "Rewrite a work notice"),
      symbol: "write",
      title: t("团队通知", "Team announcement"),
      prompt: t(
        "把选中的通知改得更简短、友好。只生成草稿，不发送。",
        "Make the selected announcement shorter and friendlier. Draft it without sending.",
      ),
      page: `<article class="demo-document"><span class="demo-document-kicker">${t("团队协作 · 示例页面", "TEAM NOTES · EXAMPLE PAGE")}</span><h3>${t("关于本周 API 升级", "This week’s API upgrade")}</h3><p>${t("发给项目组的一段通知，还可以说得更清楚。", "A note for the project team, ready for a clearer version.")}</p><mark>${t("我们准备更新 API，团队需要检查正在使用的接口。部分服务可能需要调整设置，请各位同事在这周五前同步情况。如果有问题可以讨论。", "We are updating our API and need the team to review existing integrations. Some services may need new settings. Please share an update by Friday. We can discuss any issues.")}</mark><span class="demo-selection-label">${t("已选中的页面内容", "Selected page content")}</span></article>`,
      answer: `<p>${draft}</p><p class="demo-grounding">${t("草稿已生成，尚未发送或写入原网页。", "Draft ready. Nothing has been sent or inserted into the page.")}</p><button type="button" class="demo-text-button" data-copy-demo data-content="${escapeHtml(draft)}">${t("复制示例草稿", "Copy example draft")}${icon("write")}</button>`,
    },
    {
      key: "actions",
      label: t("操作与确认", "Act with approval"),
      symbol: "act",
      title: t("迁移登记", "Migration registration"),
      prompt: t(
        "把迁移状态改为“已完成”，然后提交登记。",
        "Set the migration status to “Complete”, then submit the registration.",
      ),
      page: `<article class="demo-document"><span class="demo-document-kicker">${t("项目登记 · 示例页面", "PROJECT RECORD · EXAMPLE PAGE")}</span><h3>${t("API 迁移登记", "API migration registration")}</h3><p>${t("将旧版密钥迁移情况同步给项目组。", "Share the legacy-key migration status with the project team.")}</p><dl class="demo-page-fields"><div><dt>${t("项目", "Project")}</dt><dd>Web API</dd></div><div><dt>${t("迁移状态", "Migration status")}</dt><dd data-demo-field-state>${t("待更新", "To update")}</dd></div></dl><p class="demo-page-state" data-demo-page-status>${t("尚未提交", "Not submitted")}</p><span class="demo-selection-label">${t("表单示例，不连接真实项目", "Example form, disconnected from real projects")}</span></article>`,
      answer: `<p data-demo-action-description>${t("页面已填写。提交登记前，需要你的确认。", "The example form is filled in. Submitting it needs your approval.")}</p><section class="demo-approval" data-demo-approval aria-labelledby="demo-approval-title"><h3 id="demo-approval-title">${icon("lock")}${t("Agent 请求权限", "Agent requests permission")}</h3><strong>${t("提交迁移登记", "Submit migration registration")}</strong><dl><div><dt>${t("目标元素", "Target")}</dt><dd>${t("“提交登记”按钮", "“Submit registration” button")}</dd></div><div><dt>${t("迁移状态", "Migration status")}</dt><dd>${t("已完成", "Complete")}</dd></div></dl><p>${t("拒绝后不会提交。此处只改变官网示例状态。", "Rejecting leaves it unsubmitted. These controls only update this website example.")}</p><div class="demo-approval-actions"><button type="button" data-demo-decision="reject">${t("拒绝", "Reject")}</button><button type="button" data-demo-decision="approve">${t("批准并继续", "Approve and continue")}</button></div></section><p class="demo-decision-result" data-demo-decision-result tabindex="-1" hidden></p>`,
    },
  ] as const;
  return `<section class="browser-demo" id="demo" aria-labelledby="demo-heading" aria-describedby="demo-note">
    <div class="demo-intro"><h2 id="demo-heading">${t("就在网页旁，试着做一件事。", "Try a task, right beside the page.")}</h2><p id="demo-note">${t("按当前扩展的对话结构制作。内容为本地预设，不调用模型或操作真实网页。", "Based on the current extension’s chat layout. Preset content; no model calls or real page actions.")}</p></div>
    <div class="demo-scenarios" role="tablist" aria-label="${t("选择官网示例场景", "Choose a website example")}" aria-orientation="horizontal" data-tab-group="scenario">${scenarios.map((s, i) => `<button type="button" role="tab" id="demo-tab-${s.key}" aria-controls="demo-panel-${s.key}" aria-selected="${i === 0}" tabindex="${i === 0 ? 0 : -1}">${icon(s.symbol)}${s.label}</button>`).join("")}</div>
    ${scenarios
      .map(
        (
          s,
          i,
        ) => `<section class="demo-scenario" role="tabpanel" id="demo-panel-${s.key}" aria-labelledby="demo-tab-${s.key}" tabindex="0" data-demo-scenario="${s.key}" ${i ? "hidden" : ""}>
      <div class="demo-browser-bar"><span class="demo-browser-dots" aria-hidden="true"><i></i><i></i><i></i></span><span class="demo-address">${icon("lock")}docs.example.com / ${s.key === "actions" ? "migration" : s.key === "writing" ? "team-notes" : "article"}</span><span class="demo-browser-label">${t("示例网页", "Example page")}</span></div>
      <div class="demo-browser-body"><div class="demo-page">${s.page}<button type="button" class="demo-page-fab" data-demo-open aria-label="${t("重新打开示例对话", "Reopen example conversation")}" aria-controls="demo-chat-${s.key}" hidden>${logo}</button></div>
      <section class="demo-chat" id="demo-chat-${s.key}" aria-label="${t(PRODUCT_NAME + " 对话示例", PRODUCT_NAME + " example conversation")}"><header class="demo-chat-header">${logo}<strong>${s.title}</strong><button type="button" class="demo-close" data-demo-close aria-label="${t("关闭示例对话", "Close example conversation")}" aria-controls="demo-chat-${s.key}"><svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="m6 6 12 12M6 18 18 6"/></svg></button></header>
        <div class="demo-messages"><div class="demo-user-message" data-demo-user ${i ? "hidden" : ""}>${s.prompt}</div><div class="demo-assistant-message" tabindex="-1" data-demo-result ${i ? "hidden" : ""}><div class="demo-speaker">${logo}<strong>${PRODUCT_NAME}</strong></div>${s.answer}</div><p class="demo-empty" data-demo-empty ${i ? "" : "hidden"}>${t("发送下面的预设指令，看看助手如何回应。", "Send the preset prompt below to see the assistant’s response.")}</p></div>
        <div class="demo-composer-area"><p class="demo-run-status" data-demo-status role="status">${i ? t("等待发送示例", "Ready to send the example") : t("预设回答已展示，可以重播示例。", "Preset answer shown. You can replay the example.")}</p><form class="demo-composer" data-demo-form><span class="demo-composer-label" id="demo-prompt-label-${s.key}">${t("预设指令", "Preset prompt")}</span><p class="demo-preset" id="demo-prompt-${s.key}" aria-labelledby="demo-prompt-label-${s.key}">${s.prompt}</p><div class="demo-composer-tools"><span class="demo-permission">${icon("lock")}${t(s.key === "actions" ? "按需确认" : "只读", s.key === "actions" ? "Ask as needed" : "Read only")}</span><button type="submit" class="demo-send"><span data-demo-send-label>${i ? t("发送示例", "Send example") : t("重播示例", "Replay example")}</span>${arrow}</button></div></form></div>
      </section></div>
    </section>`,
      )
      .join("")}
    <div class="demo-caption"><span>${t("真实扩展还提供会话、摘录、任务记录与文件工作区。", "The extension also includes conversations, clips, task records and a file workspace.")}</span><a href="${en ? "/en/install/" : "/install/"}">${t("安装后体验完整功能", "Install for the full experience")}${arrow}</a></div>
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
  return `<div class="detail-preview"><span class="detail-label">${en ? "YOUR INSTRUCTION → A DRAFT" : "你的指令 → 一份草稿"}</span><blockquote>${en ? "Make this announcement shorter and friendlier. Don’t send it." : "把这段通知改得更简短、友好。不要发送。"}</blockquote><div class="detail-reply">${logo}<p>${en ? "Hi team — our API is getting an upgrade. Please check your services and share an update by Friday. Reply here if you need a hand." : "大家好，团队 API 即将升级。请在周五前检查负责的服务并同步情况。需要帮助可以直接回复。"}</p></div><p class="detail-footnote">${check}${en ? "A reply in your conversation. Nothing sent." : "结果保留在对话中，尚未发送。"}</p><a href="#demo-panel-writing" class="text-link">${en ? "Try the rewriting example" : "试试对话改写示例"}${arrow}</a></div>`;
}

export function actionArtwork(locale: Locale): string {
  const en = locale === "en";
  return `<div class="detail-preview"><span class="detail-label">${en ? "ASK AS NEEDED → REVIEW THE ACTION" : "按需确认 → 审阅具体操作"}</span><div class="detail-permission">${icon("lock")}<strong>${en ? "Agent requests permission" : "Agent 请求权限"}</strong><p>${en ? "Submit migration registration" : "提交迁移登记"}</p><dl><div><dt>${en ? "Target" : "目标元素"}</dt><dd>${en ? "“Submit registration” button" : "“提交登记”按钮"}</dd></div><div><dt>${en ? "Field" : "提交字段"}</dt><dd>${en ? "Migration status: Complete" : "迁移状态：已完成"}</dd></div></dl></div><p class="detail-footnote">${en ? "In this mode, ordinary browsing proceeds directly. Submissions, writes and code need approval." : "此模式下，浏览与普通交互直接执行；提交、写入和代码需确认。"}</p><a href="#demo-panel-actions" class="text-link">${en ? "Try approve and reject" : "试试批准与拒绝"}${arrow}</a></div>`;
}
