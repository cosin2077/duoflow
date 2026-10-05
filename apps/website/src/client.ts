const menu = document.querySelector<HTMLButtonElement>(".menu-toggle");
const navigation = document.querySelector<HTMLElement>("#navigation");
const disclosures = [...document.querySelectorAll<HTMLButtonElement>("[data-menu]")];
const desktop = window.matchMedia("(min-width: 961px)");
const pointerHover = window.matchMedia("(hover: hover)");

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
  let closeTimer: ReturnType<typeof setTimeout> | undefined;
  trigger.addEventListener("click", () => {
    if (trigger.getAttribute("aria-expanded") === "true") closeDisclosures();
    else openDisclosure(trigger);
  });
  trigger.parentElement?.addEventListener("pointerenter", () => {
    if (closeTimer) clearTimeout(closeTimer);
    if (desktop.matches && pointerHover.matches) openDisclosure(trigger);
  });
  trigger.parentElement?.addEventListener("pointerleave", () => {
    if (desktop.matches && pointerHover.matches) {
      closeTimer = setTimeout(() => {
        const parent = trigger.parentElement;
        if (parent && !parent.contains(document.activeElement)) {
          trigger.setAttribute("aria-expanded", "false");
          const panel = document.getElementById(trigger.dataset.menu ?? "");
          if (panel) panel.hidden = true;
        }
      }, 160);
    }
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
    closeDisclosures();
    if (returnFocus) menu.focus();
  };
  menu.addEventListener("click", () => {
    if (menu.getAttribute("aria-expanded") === "true") closeMenu();
    else {
      menu.setAttribute("aria-expanded", "true");
      menu.setAttribute("aria-label", menu.dataset.closeLabel ?? "Close navigation");
      navigation.classList.add("is-open");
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
if (announcement && dismiss) {
  try {
    announcement.hidden = sessionStorage.getItem(dismissKey) === "true";
  } catch {
    /* The site works when browser storage is disabled. */
  }
  dismiss.hidden = false;
  dismiss.addEventListener("click", () => {
    announcement.hidden = true;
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
    if (panel) panel.hidden = !selected;
  }
  if (focus) tab.focus();
}
for (const group of document.querySelectorAll<HTMLElement>('[role="tablist"]')) {
  const tabs = [...group.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
  for (const tab of tabs) {
    tab.addEventListener("click", () => activateTab(tab));
    tab.addEventListener("keydown", (event) => {
      let index = tabs.indexOf(tab);
      if (event.key === "ArrowRight" || event.key === "ArrowDown")
        index = (index + 1) % tabs.length;
      else if (event.key === "ArrowLeft" || event.key === "ArrowUp")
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
for (const [groupName, breakpoint] of [
  ["workspace", 680],
  ["capability", 960],
] as const) {
  const group = document.querySelector<HTMLElement>(`[data-tab-group="${groupName}"]`);
  if (!group) continue;
  const query = window.matchMedia(`(max-width: ${breakpoint}px)`);
  const update = () =>
    group.setAttribute("aria-orientation", query.matches ? "horizontal" : "vertical");
  update();
  query.addEventListener("change", update);
}

function showHashPanel(scroll = true): void {
  const id = location.hash.slice(1);
  const panel = document.getElementById(id);
  if (panel?.getAttribute("role") !== "tabpanel") return;
  const tab = [...document.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(
    (candidate) => candidate.getAttribute("aria-controls") === id,
  );
  if (tab) activateTab(tab);
  if (scroll) panel.scrollIntoView({ block: "start" });
}
window.addEventListener("hashchange", () => showHashPanel());
showHashPanel();
for (const link of document.querySelectorAll<HTMLAnchorElement>('a[href*="#"]')) {
  link.addEventListener("click", () => {
    if (new URL(link.href).hash === location.hash) showHashPanel();
  });
}
for (const button of document.querySelectorAll<HTMLButtonElement>(
  "[data-demo-review], [data-demo-followup]",
)) {
  button.addEventListener("click", () => {
    const feedback = document.getElementById(button.getAttribute("aria-controls") ?? "");
    if (feedback) {
      feedback.hidden = !feedback.hidden;
      button.setAttribute("aria-expanded", String(!feedback.hidden));
    }
  });
}
for (const button of document.querySelectorAll<HTMLButtonElement>("[data-source-view]")) {
  button.addEventListener("click", () => {
    const panel = button.closest(".workspace-panel");
    const original = panel?.querySelector<HTMLElement>(".workspace-original");
    const records = document.getElementById(button.getAttribute("aria-controls") ?? "");
    const assistant = panel?.querySelector<HTMLElement>(".assistant-card");
    if (!original || !records || !assistant) return;
    const showRecords = button.getAttribute("aria-expanded") !== "true";
    records.hidden = !showRecords;
    original.hidden = showRecords;
    assistant.hidden = showRecords;
    button.setAttribute("aria-expanded", String(showRecords));
    button.textContent = showRecords
      ? (button.dataset.pageLabel ?? "Back to page")
      : (button.dataset.listLabel ?? "View sources");
  });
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
for (const button of document.querySelectorAll<HTMLButtonElement>("[data-export-demo]")) {
  button.addEventListener("click", () => {
    const content = button.dataset.csv;
    if (!content) return;
    downloadExample(content, "web-assist-demo-sources.csv", "text/csv;charset=utf-8");
    const feedback = document.querySelector<HTMLElement>("[data-export-feedback]");
    if (feedback)
      feedback.textContent = document.documentElement.lang.startsWith("zh")
        ? "示例资料已导出"
        : "Demo sources exported";
  });
}
for (const button of document.querySelectorAll<HTMLButtonElement>("[data-download-checklist]")) {
  button.addEventListener("click", () => {
    const content = button.dataset.content;
    if (!content) return;
    downloadExample(content, "web-assist-example-checklist.md", "text/markdown;charset=utf-8");
    const feedback = document.querySelector<HTMLElement>("[data-export-feedback]");
    if (feedback)
      feedback.textContent = document.documentElement.lang.startsWith("zh")
        ? "示例清单已下载"
        : "Example checklist downloaded";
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
