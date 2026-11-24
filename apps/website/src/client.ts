const themeStorageKey = "duoflow.website.theme";
const themeToggle = document.querySelector<HTMLButtonElement>("[data-theme-toggle]");
const themeColorMeta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
const prefersLight = window.matchMedia("(prefers-color-scheme: light)");

function resolveInitialTheme(): "dark" | "light" {
  try {
    const stored = localStorage.getItem(themeStorageKey);
    if (stored === "light" || stored === "dark") return stored;
  } catch {
    /* Storage unavailable; fall back to default dark. */
  }
  return "dark";
}
function applyTheme(theme: "dark" | "light", persist = false): void {
  document.documentElement.dataset.theme = theme;
  if (themeColorMeta) themeColorMeta.content = theme === "light" ? "#ffffff" : "#08090a";
  if (themeToggle) {
    themeToggle.setAttribute(
      "aria-label",
      theme === "light"
        ? (themeToggle.dataset.lightLabel ?? "Switch to dark mode")
        : (themeToggle.dataset.darkLabel ?? "Switch to light mode"),
    );
    themeToggle.setAttribute("aria-pressed", String(theme === "light"));
  }
  if (persist) {
    try {
      localStorage.setItem(themeStorageKey, theme);
    } catch {
      /* Optional preference. */
    }
  }
}
applyTheme(resolveInitialTheme());
themeToggle?.addEventListener("click", () => {
  const next = document.documentElement.dataset.theme === "light" ? "dark" : "light";
  applyTheme(next, true);
});
prefersLight.addEventListener("change", (event) => {
  try {
    if (localStorage.getItem(themeStorageKey)) return;
  } catch {
    /* Ignore storage errors. */
  }
  applyTheme(event.matches ? "light" : "dark");
});

const menu = document.querySelector<HTMLButtonElement>(".menu-toggle");
const navigation = document.querySelector<HTMLElement>("#navigation");
const disclosures = [...document.querySelectorAll<HTMLButtonElement>("[data-menu]")];
const desktop = window.matchMedia("(min-width: 961px)");

function closeDisclosures(except?: HTMLButtonElement): void {
  for (const trigger of disclosures) {
    if (trigger === except) continue;
    trigger.setAttribute("aria-expanded", "false");
    const panel = document.getElementById(trigger.dataset.menu ?? "");
    if (panel) panel.hidden = true;
  }
}
function openDisclosure(trigger: HTMLButtonElement): void {
  closeDisclosures(trigger);
  const panel = document.getElementById(trigger.dataset.menu ?? "");
  if (panel) {
    trigger.setAttribute("aria-expanded", "true");
    panel.hidden = false;
  }
}
for (const trigger of disclosures) {
  trigger.addEventListener("click", () => {
    if (trigger.getAttribute("aria-expanded") === "true") closeDisclosures();
    else openDisclosure(trigger);
  });
  trigger.addEventListener("keydown", (event) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      openDisclosure(trigger);
      document
        .getElementById(trigger.dataset.menu ?? "")
        ?.querySelector<HTMLAnchorElement>("a")
        ?.focus();
    }
  });
}
if (menu && navigation) {
  menu.hidden = false;
  document.documentElement.classList.add("js");
  const closeMenu = (returnFocus = false) => {
    menu.setAttribute("aria-expanded", "false");
    menu.setAttribute("aria-label", menu.dataset.openLabel ?? "Open navigation");
    navigation.classList.remove("is-open");
    document.documentElement.classList.remove("menu-open");
    closeDisclosures();
    if (returnFocus) menu.focus();
  };
  menu.addEventListener("click", () => {
    if (menu.getAttribute("aria-expanded") === "true") closeMenu();
    else {
      menu.setAttribute("aria-expanded", "true");
      menu.setAttribute("aria-label", menu.dataset.closeLabel ?? "Close navigation");
      navigation.classList.add("is-open");
      document.documentElement.classList.add("menu-open");
    }
  });
  navigation.addEventListener("click", (event) => {
    if (event.target instanceof Element && event.target.closest("a")) closeMenu();
  });
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    const expanded = disclosures.find(
      (trigger) => trigger.getAttribute("aria-expanded") === "true",
    );
    if (expanded) {
      closeDisclosures();
      expanded.focus();
    } else if (menu.getAttribute("aria-expanded") === "true") closeMenu(true);
  });
  for (const name of ["click", "focusin"] as const) {
    document.addEventListener(name, (event) => {
      if (!(event.target instanceof Node)) return;
      if (!navigation.contains(event.target) && !menu.contains(event.target)) closeMenu();
      else {
        const parent =
          event.target instanceof Element ? event.target.closest(".nav-disclosure") : null;
        if (!parent) closeDisclosures();
      }
    });
  }
  desktop.addEventListener("change", () => closeMenu());
}

const announcement = document.querySelector<HTMLElement>(".announcement");
const dismiss = document.querySelector<HTMLButtonElement>("[data-dismiss-announcement]");
const dismissKey = "web-assist.website.announcement-dismissed";
const syncScrollOffset = () => {
  const hidden = !announcement || announcement.hidden;
  document.documentElement.style.setProperty("--scroll-offset", hidden ? "88px" : "136px");
};
if (announcement && dismiss) {
  try {
    announcement.hidden = sessionStorage.getItem(dismissKey) === "true";
  } catch {
    /* The site works when browser storage is disabled. */
  }
  syncScrollOffset();
  dismiss.hidden = false;
  dismiss.addEventListener("click", () => {
    announcement.hidden = true;
    syncScrollOffset();
    document.querySelector<HTMLAnchorElement>(".site-header .brand")?.focus();
    try {
      sessionStorage.setItem(dismissKey, "true");
    } catch {
      /* Optional preference. */
    }
  });
}

function activateTab(tab: HTMLButtonElement, focus = false): void {
  const group = tab.closest('[role="tablist"]');
  if (!group) return;
  for (const candidate of group.querySelectorAll<HTMLButtonElement>('[role="tab"]')) {
    const selected = candidate === tab;
    candidate.setAttribute("aria-selected", String(selected));
    candidate.tabIndex = selected ? 0 : -1;
    const panel = document.getElementById(candidate.getAttribute("aria-controls") ?? "");
    if (panel) {
      panel.hidden = !selected;
      if (selected && panel.hasAttribute("data-demo-scenario")) {
        triggerDemoAnimation(panel);
      }
    }
  }
  if (focus) tab.focus();
}
for (const group of document.querySelectorAll<HTMLElement>('[role="tablist"]')) {
  const tabs = [...group.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
  for (const tab of tabs) {
    tab.addEventListener("click", () => activateTab(tab));
    tab.addEventListener("keydown", (event) => {
      let index = tabs.indexOf(tab);
      const vertical = group.getAttribute("aria-orientation") === "vertical";
      if (event.key === (vertical ? "ArrowDown" : "ArrowRight")) index = (index + 1) % tabs.length;
      else if (event.key === (vertical ? "ArrowUp" : "ArrowLeft"))
        index = (index - 1 + tabs.length) % tabs.length;
      else if (event.key === "Home") index = 0;
      else if (event.key === "End") index = tabs.length - 1;
      else return;
      event.preventDefault();
      const next = tabs[index];
      if (next) activateTab(next, true);
    });
  }
}
for (const [groupName, breakpoint] of [["capability", 960]] as const) {
  const group = document.querySelector<HTMLElement>(`[data-tab-group="${groupName}"]`);
  if (!group) continue;
  const query = window.matchMedia(`(max-width: ${breakpoint}px)`);
  const update = () =>
    group.setAttribute("aria-orientation", query.matches ? "horizontal" : "vertical");
  update();
  query.addEventListener("change", update);
}

function showHashPanel(focus = false): void {
  const id = location.hash.slice(1);
  const panel = document.getElementById(id);
  if (panel?.getAttribute("role") !== "tabpanel") return;
  const tab = [...document.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(
    (candidate) => candidate.getAttribute("aria-controls") === id,
  );
  if (tab) activateTab(tab);
  if (focus) panel.focus({ preventScroll: true });
  panel.scrollIntoView({ block: "start" });
}
window.addEventListener("hashchange", () => showHashPanel(true));
showHashPanel();
for (const link of document.querySelectorAll<HTMLAnchorElement>('a[href*="#"]')) {
  link.addEventListener("click", () => {
    const destination = new URL(link.href);
    if (destination.pathname === location.pathname && destination.hash === location.hash)
      showHashPanel(true);
  });
}
function triggerDemoAnimation(scenario: HTMLElement): void {
  scenario.classList.remove("is-playing");
  void scenario.offsetWidth;
  scenario.classList.add("is-playing");
}
const zh = document.documentElement.lang.startsWith("zh");
for (const scenario of document.querySelectorAll<HTMLElement>("[data-demo-scenario]")) {
  if (!scenario.hidden) triggerDemoAnimation(scenario);
  const chat = scenario.querySelector<HTMLElement>(".demo-chat");
  const open = scenario.querySelector<HTMLButtonElement>("[data-demo-open]");
  const close = scenario.querySelector<HTMLButtonElement>("[data-demo-close]");
  if (chat && open && close) {
    close.addEventListener("click", () => {
      chat.hidden = true;
      open.hidden = false;
      scenario.setAttribute("data-chat-collapsed", "");
      open.focus({ preventScroll: true });
    });
    open.addEventListener("click", () => {
      chat.hidden = false;
      open.hidden = true;
      scenario.removeAttribute("data-chat-collapsed");
      close.focus({ preventScroll: true });
    });
  }
  const result = scenario.querySelector<HTMLElement>("[data-demo-result]");
  const empty = scenario.querySelector<HTMLElement>("[data-demo-empty]");
  const status = scenario.querySelector<HTMLElement>("[data-demo-status]");
  const approval = scenario.querySelector<HTMLElement>("[data-demo-approval]");
  const outcome = scenario.querySelector<HTMLElement>("[data-demo-decision-result]");
  const pageStatus = scenario.querySelector<HTMLElement>("[data-demo-page-status]");
  const pageField = scenario.querySelector<HTMLElement>("[data-demo-field-state]");
  const description = scenario.querySelector<HTMLElement>("[data-demo-action-description]");
  const user = scenario.querySelector<HTMLElement>("[data-demo-user]");
  const sendLabel = scenario.querySelector<HTMLElement>("[data-demo-send-label]");
  const pageBefore = scenario.querySelector<HTMLElement>("[data-demo-page-before]");
  const pageAfter = scenario.querySelector<HTMLElement>("[data-demo-page-after]");
  scenario
    .querySelector<HTMLFormElement>("[data-demo-form]")
    ?.addEventListener("submit", (event) => {
      event.preventDefault();
      if (!result || !empty || !status) return;
      result.hidden = false;
      empty.hidden = true;
      if (pageBefore && pageAfter) {
        pageBefore.hidden = true;
        pageAfter.hidden = false;
      }
      if (user) user.hidden = false;
      if (sendLabel) sendLabel.textContent = zh ? "重播示例" : "Replay example";
      pageStatus?.classList.remove("is-approved");
      triggerDemoAnimation(scenario);
      if (approval && outcome && pageStatus) {
        approval.hidden = false;
        outcome.hidden = true;
        pageStatus.textContent = zh ? "尚未提交" : "Not submitted";
        if (pageField) pageField.textContent = zh ? "周一至周五 · 40 小时" : "Mon–Fri · 40h";
        if (description)
          description.textContent = zh
            ? "已按学会的技能填好本周工时。点击最终提交前，需要你的确认。"
            : "Timesheet filled using your learned skill. Submitting needs your approval.";
        status.textContent = zh
          ? "等待你确认示例提交。"
          : "Waiting for your approval of the example submission.";
      } else {
        status.textContent = zh
          ? "示例回答已生成，未调用模型。"
          : "Preset answer ready. No model was called.";
      }
      result.focus({ preventScroll: true });
      result.scrollIntoView({ block: "nearest", behavior: "instant" });
    });
  for (const button of scenario.querySelectorAll<HTMLButtonElement>("[data-demo-decision]")) {
    button.addEventListener("click", () => {
      if (!approval || !outcome || !pageStatus || !status) return;
      const approved = button.dataset.demoDecision === "approve";
      approval.hidden = true;
      outcome.hidden = false;
      outcome.textContent = approved
        ? zh
          ? "已批准：示例工时表已提交。没有操作真实网页。"
          : "Approved: the example timesheet is submitted. No real page was changed."
        : zh
          ? "已拒绝：工时表未提交。可以重新发送示例再试。"
          : "Rejected: nothing was submitted. Send the example again to retry.";
      pageStatus.textContent = approved
        ? zh
          ? "示例已提交"
          : "Example submitted"
        : zh
          ? "尚未提交"
          : "Not submitted";
      pageStatus.classList.toggle("is-approved", approved);
      if (description)
        description.textContent = approved
          ? zh
            ? "示例操作已获批准。"
            : "The example action was approved."
          : zh
            ? "示例操作已被拒绝。"
            : "The example action was rejected.";
      status.textContent = zh
        ? "示例已结束。重播会重置这个本地示例。"
        : "Example finished. Replaying resets this local example.";
      outcome.focus({ preventScroll: true });
    });
  }
  for (const group of scenario.querySelectorAll<HTMLElement>("[data-demo-filter-group]")) {
    const buttons = [...group.querySelectorAll<HTMLButtonElement>("[data-filter-value]")];
    const rows = [...scenario.querySelectorAll<HTMLTableRowElement>("tr[data-plan-tags]")];
    for (const btn of buttons) {
      btn.addEventListener("click", () => {
        const value = btn.dataset.filterValue ?? "all";
        for (const other of buttons) {
          other.setAttribute("aria-pressed", String(other === btn));
        }
        for (const row of rows) {
          const tags = (row.dataset.planTags ?? "").split(/\s+/);
          const shouldHide = value !== "all" && !tags.includes(value);
          row.hidden = shouldHide;
          if (!shouldHide) {
            row.classList.remove("is-row-enter");
            void row.offsetWidth;
            row.classList.add("is-row-enter");
          }
        }
      });
    }
  }
}
function downloadExample(content: string, filename: string, contentType: string): void {
  const url = URL.createObjectURL(new Blob(["\ufeff", content], { type: contentType }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function flashButton(button: HTMLButtonElement, message: string): void {
  if (button.dataset.originalHtml === undefined) {
    button.dataset.originalHtml = button.innerHTML;
  }
  const existingTimer = Number(button.dataset.flashTimer ?? "0");
  if (existingTimer) window.clearTimeout(existingTimer);
  button.dataset.feedbackActive = "true";
  button.textContent = message;
  const timer = window.setTimeout(() => {
    if (button.dataset.originalHtml !== undefined) {
      button.innerHTML = button.dataset.originalHtml;
    }
    delete button.dataset.feedbackActive;
    delete button.dataset.flashTimer;
  }, 1600);
  button.dataset.flashTimer = String(timer);
}
for (const button of document.querySelectorAll<HTMLButtonElement>("[data-download-checklist]")) {
  button.addEventListener("click", () => {
    const content = button.dataset.content;
    if (!content) return;
    const filename = button.dataset.filename || "web-assist-example-checklist.md";
    const mime = button.dataset.mime || "text/markdown;charset=utf-8";
    downloadExample(content, filename, mime);
    flashButton(button, zh ? "✓ 已开始下载示例文件" : "✓ Example download started");
    const feedback = button
      .closest("[data-demo-scenario]")
      ?.querySelector<HTMLElement>("[data-demo-status]");
    if (feedback)
      feedback.textContent = document.documentElement.lang.startsWith("zh")
        ? "已发起示例文件下载，请查看浏览器下载列表。"
        : "Example download started. Check your browser’s downloads.";
  });
}
for (const button of document.querySelectorAll<HTMLButtonElement>("[data-copy-demo]")) {
  button.addEventListener("click", async () => {
    const feedback = button
      .closest("[data-demo-scenario]")
      ?.querySelector<HTMLElement>("[data-demo-status]");
    if (!feedback || !button.dataset.content) return;
    try {
      await navigator.clipboard.writeText(button.dataset.content);
      flashButton(button, zh ? "✓ 已复制" : "✓ Copied");
      feedback.textContent = zh ? "示例草稿已复制。" : "Example draft copied.";
    } catch {
      feedback.textContent = zh
        ? "无法自动复制，请选中上方草稿手动复制。"
        : "Select the draft above and copy it manually.";
    }
  });
}
for (const button of document.querySelectorAll<HTMLButtonElement>("[data-copy]")) {
  button.hidden = false;
  button.addEventListener("click", async () => {
    const content = button.parentElement?.querySelector("code")?.textContent;
    const feedback = button.parentElement?.querySelector<HTMLElement>("[data-copy-feedback]");
    if (!content || !feedback) return;
    try {
      await navigator.clipboard.writeText(content);
      feedback.textContent = document.documentElement.lang.startsWith("zh") ? "已复制" : "Copied";
    } catch {
      feedback.textContent = document.documentElement.lang.startsWith("zh")
        ? "无法自动复制，请选中命令手动复制。"
        : "Select the command and copy it manually.";
    }
  });
}
