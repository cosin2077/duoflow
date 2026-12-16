const themeStorageKey = "duoflow.website.theme";
const themeToggle = document.querySelector<HTMLButtonElement>("[data-theme-toggle]");
const themeColorMeta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');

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
const dismissKey = "duoflow.website.announcement-dismissed";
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
const zh = document.documentElement.lang.startsWith("zh");
const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
const scenarioTimers = new WeakMap<HTMLElement, number[]>();

window.addEventListener("hashchange", () => showHashPanel(true));
for (const link of document.querySelectorAll<HTMLAnchorElement>('a[href*="#"]')) {
  link.addEventListener("click", () => {
    const destination = new URL(link.href);
    if (destination.pathname === location.pathname && destination.hash === location.hash)
      showHashPanel(true);
  });
}

function clearScenarioTimers(scenario: HTMLElement): void {
  const timers = scenarioTimers.get(scenario);
  if (timers) {
    for (const id of timers) window.clearTimeout(id);
    timers.length = 0;
  }
}

function schedule(scenario: HTMLElement, delayMs: number, fn: () => void): void {
  const list = scenarioTimers.get(scenario) ?? [];
  list.push(window.setTimeout(fn, delayMs));
  scenarioTimers.set(scenario, list);
}

function moveGhostTo(
  stage: HTMLElement,
  target: Element | null,
  lock = true,
  clipContainer?: Element | null,
): void {
  const cursor = stage.querySelector<HTMLElement>("[data-ai-cursor]");
  const finder = stage.querySelector<HTMLElement>("[data-ai-viewfinder]");
  if (!cursor || !finder || !target) return;
  const stageRect = stage.getBoundingClientRect();
  const rect = target.getBoundingClientRect();
  if (rect.width === 0 || rect.height === 0) return;
  let left = rect.left;
  let top = rect.top;
  let right = rect.right;
  let bottom = rect.bottom;
  if (clipContainer) {
    const clip = clipContainer.getBoundingClientRect();
    if (clip.width > 0 && clip.height > 0) {
      left = Math.max(left, clip.left);
      top = Math.max(top, clip.top);
      right = Math.min(right, clip.right);
      bottom = Math.min(bottom, clip.bottom);
    }
  }
  const width = Math.max(0, right - left);
  const height = Math.max(0, bottom - top);
  if (width === 0 || height === 0) return;
  const x = left - stageRect.left + width * 0.56;
  const y = top - stageRect.top + height * 0.54;
  cursor.style.setProperty("--cx", `${Math.round(x)}px`);
  cursor.style.setProperty("--cy", `${Math.round(y)}px`);
  cursor.classList.add("is-visible");
  if (lock) {
    finder.style.setProperty("--fx", `${Math.round(left - stageRect.left + 2)}px`);
    finder.style.setProperty("--fy", `${Math.round(top - stageRect.top + 2)}px`);
    finder.style.setProperty("--fw", `${Math.round(Math.max(0, width - 4))}px`);
    finder.style.setProperty("--fh", `${Math.round(Math.max(0, height - 4))}px`);
    finder.classList.add("is-locked");
  } else {
    finder.classList.remove("is-locked");
  }
}

function hideGhost(stage: HTMLElement): void {
  stage.querySelector<HTMLElement>("[data-ai-cursor]")?.classList.remove("is-visible");
  stage.querySelector<HTMLElement>("[data-ai-viewfinder]")?.classList.remove("is-locked");
}

function launchXhsFlyGhost(stage: HTMLElement, card: HTMLElement, dock: HTMLElement | null): void {
  const layer = stage.querySelector<HTMLElement>("[data-xhs-fly-layer]");
  if (!layer || !dock) return;
  const stageRect = stage.getBoundingClientRect();
  const cardRect = card.getBoundingClientRect();
  const dockRect = dock.getBoundingClientRect();
  if (cardRect.width === 0 || dockRect.width === 0) return;

  const ghost = document.createElement("span");
  ghost.className = "xhs-fly-ghost";
  const accent = card.dataset.xhsColor || "#ff2442";
  const rank = card.dataset.xhsRank ? `#${String(card.dataset.xhsRank).padStart(2, "0")}` : "★";
  ghost.style.setProperty("--fly-accent", accent);
  ghost.textContent = rank;

  const startX = cardRect.left - stageRect.left + cardRect.width * 0.5 - 22;
  const startY = cardRect.top - stageRect.top + Math.min(cardRect.height * 0.35, 56) - 28;
  const endX = dockRect.left - stageRect.left + dockRect.width * 0.5 - 14;
  const endY = dockRect.top - stageRect.top + dockRect.height * 0.5 - 14;
  const midX = (startX + endX) * 0.5 + (endX > startX ? 28 : -28);
  const midY = Math.min(startY, endY) - 46;

  ghost.style.left = `${Math.round(startX)}px`;
  ghost.style.top = `${Math.round(startY)}px`;
  layer.append(ghost);

  const dxMid = midX - startX;
  const dyMid = midY - startY;
  const dxEnd = endX - startX;
  const dyEnd = endY - startY;

  if (typeof ghost.animate === "function") {
    const anim = ghost.animate(
      [
        { transform: "translate3d(0, 0, 0) scale(1.06) rotate(-4deg)", opacity: 0.96 },
        {
          transform: `translate3d(${Math.round(dxMid)}px, ${Math.round(dyMid)}px, 0) scale(0.84) rotate(8deg)`,
          opacity: 1,
          offset: 0.48,
        },
        {
          transform: `translate3d(${Math.round(dxEnd)}px, ${Math.round(dyEnd)}px, 0) scale(0.32) rotate(18deg)`,
          opacity: 0.15,
        },
      ],
      { duration: 640, easing: "cubic-bezier(0.22, 1, 0.36, 1)", fill: "forwards" },
    );
    anim.onfinish = () => {
      ghost.remove();
      dock.classList.remove("is-bump");
      void dock.offsetWidth;
      dock.classList.add("is-bump");
    };
  } else {
    ghost.remove();
  }
}

function setXhsMoodboardMode(stage: HTMLElement, enable: boolean, animate = true): void {
  const picks = [...stage.querySelectorAll<HTMLElement>('[data-xhs-kind="pick"]')];
  const viewport = stage.querySelector<HTMLElement>("[data-xhs-viewport]");
  const banner = stage.querySelector<HTMLElement>("[data-xhs-mood-banner]");
  const toggleBtn = stage.querySelector<HTMLButtonElement>("[data-xhs-toggle-mode]");
  const firstRects = new Map<HTMLElement, DOMRect>();
  if (animate) {
    for (const card of picks) {
      firstRects.set(card, card.getBoundingClientRect());
    }
  }

  stage.classList.toggle("is-moodboard", enable);
  if (banner) banner.hidden = !enable;
  if (viewport) viewport.scrollTop = 0;
  if (toggleBtn) {
    toggleBtn.hidden = false;
    toggleBtn.textContent = enable
      ? zh
        ? "看原瀑布流"
        : "Original feed"
      : zh
        ? "切回情绪板"
        : "Moodboard";
  }

  if (!animate) return;
  for (const card of picks) {
    const first = firstRects.get(card);
    const last = card.getBoundingClientRect();
    if (!first || first.width === 0 || last.width === 0) continue;
    const dx = first.left - last.left;
    const dy = first.top - last.top;
    const sx = first.width / last.width;
    const sy = first.height / last.height;
    if (Math.abs(dx) < 1 && Math.abs(dy) < 1 && Math.abs(sx - 1) < 0.02) continue;
    card.style.transition = "none";
    card.style.transformOrigin = "top left";
    card.style.transform = `translate3d(${dx}px, ${dy}px, 0) scale(${sx}, ${sy})`;
  }
  void stage.offsetWidth;
  requestAnimationFrame(() => {
    for (const card of picks) {
      card.style.transition =
        "transform 680ms cubic-bezier(0.22, 1, 0.36, 1), box-shadow 360ms ease, border-color 360ms ease";
      card.style.transform = "";
    }
  });
}

function scrollMessagesBottom(scenario: HTMLElement): void {
  const box = scenario.querySelector<HTMLElement>("[data-demo-messages]");
  if (box) box.scrollTop = box.scrollHeight;
}

function finishScenarioImmediately(scenario: HTMLElement): void {
  clearScenarioTimers(scenario);
  const stage = scenario.querySelector<HTMLElement>("[data-magic-stage]");
  const user = scenario.querySelector<HTMLElement>("[data-demo-user]");
  const result = scenario.querySelector<HTMLElement>("[data-demo-result]");
  const finalEl = scenario.querySelector<HTMLElement>("[data-demo-final]");
  const empty = scenario.querySelector<HTMLElement>("[data-demo-empty]");
  const actBar = scenario.querySelector<HTMLElement>("[data-activity-bar]");
  const actPhase = scenario.querySelector<HTMLElement>("[data-act-phase]");
  const targetDot = scenario.querySelector<HTMLElement>("[data-target-dot]");
  const runState = scenario.querySelector<HTMLElement>("[data-run-state]");
  const runStateText = scenario.querySelector<HTMLElement>("[data-run-state-text]");
  const traceEl = scenario.querySelector<HTMLElement>("[data-demo-trace]");
  const reasoningEl = scenario.querySelector<HTMLElement>("[data-trace-reasoning]");
  const reasoningTextEl = scenario.querySelector<HTMLElement>("[data-reasoning-text]");
  const progressRow = scenario.querySelector<HTMLElement>("[data-demo-progress]");
  const msgActions = scenario.querySelector<HTMLElement>("[data-demo-msg-actions]");
  const form = scenario.querySelector<HTMLFormElement>("[data-demo-form]");
  const composerInput = scenario.querySelector<HTMLElement>("[data-composer-input]");
  const sendBtn = scenario.querySelector<HTMLButtonElement>("[data-demo-send]");
  const pageBefore = scenario.querySelector<HTMLElement>("[data-demo-page-before]");
  const pageAfter = scenario.querySelector<HTMLElement>("[data-demo-page-after]");
  const approval = scenario.querySelector<HTMLElement>("[data-demo-approval]");
  const outcome = scenario.querySelector<HTMLElement>("[data-demo-decision-result]");
  const pageStatus = scenario.querySelector<HTMLElement>("[data-demo-page-status]");
  const hoursEl = scenario.querySelector<HTMLElement>("[data-live-hours]");

  if (stage) hideGhost(stage);
  if (form) form.dataset.running = "false";
  if (composerInput) {
    composerInput.textContent = composerInput.dataset.placeholder ?? "";
    composerInput.classList.remove("is-typing");
  }
  sendBtn?.classList.remove("is-has-text", "is-pressing");
  if (empty) empty.hidden = true;
  if (user) user.hidden = false;
  if (result) result.hidden = false;
  if (finalEl) finalEl.hidden = false;
  if (msgActions) msgActions.hidden = false;
  if (progressRow) progressRow.hidden = true;
  if (reasoningEl && reasoningTextEl) {
    reasoningTextEl.textContent = reasoningEl.dataset.fullText ?? reasoningTextEl.textContent ?? "";
  }
  if (traceEl) {
    traceEl.dataset.traceState = "done";
    const tBtn = traceEl.querySelector<HTMLButtonElement>("[data-trace-toggle]");
    const tBody = traceEl.querySelector<HTMLElement>("[data-trace-body]");
    if (tBtn) tBtn.setAttribute("aria-expanded", "false");
    if (tBody) tBody.hidden = true;
  }
  if (runState)
    runState.dataset.runState = scenario.dataset.demoScenario === "teach" ? "approval" : "ready";
  if (runStateText) {
    runStateText.textContent =
      scenario.dataset.demoScenario === "teach"
        ? zh
          ? "等待确认"
          : "Approval"
        : zh
          ? "就绪"
          : "Ready";
  }
  if (pageBefore && pageAfter) {
    pageBefore.hidden = true;
    pageAfter.hidden = false;
  }
  if (approval && outcome && pageStatus) {
    approval.hidden = false;
    outcome.hidden = true;
    pageStatus.textContent = zh ? "尚未提交" : "Not submitted";
    pageStatus.classList.remove("is-approved");
  }
  if (hoursEl) hoursEl.textContent = "40h";
  for (const li of scenario.querySelectorAll<HTMLElement>("[data-trace-step]")) {
    li.hidden = false;
    li.dataset.stepState = "done";
  }
  targetDot?.classList.remove("is-spinning");
  if (actBar) {
    actBar.hidden = false;
    actBar.dataset.phase = "completed";
  }
  if (actPhase && scenario.dataset.demoScenario !== "teach") {
    actPhase.textContent = zh ? "已完成" : "Completed";
  }
  if (scenario.dataset.demoScenario === "xhs" && stage) {
    const hud = stage.querySelector<HTMLElement>("[data-xhs-hud]");
    const hudText = stage.querySelector<HTMLElement>("[data-xhs-hud-text]");
    const hudFiltered = stage.querySelector<HTMLElement>("[data-xhs-hud-filtered]");
    const countEl = stage.querySelector<HTMLElement>("[data-xhs-count]");
    const beam = stage.querySelector<HTMLElement>("[data-xhs-beam]");
    const flyLayer = stage.querySelector<HTMLElement>("[data-xhs-fly-layer]");
    if (flyLayer) flyLayer.innerHTML = "";
    beam?.classList.remove("is-scanning");
    if (hud) {
      hud.hidden = false;
      hud.classList.add("is-done");
    }
    if (hudText)
      hudText.textContent = zh
        ? "✓ 已拼好情绪板 · 20 组高质感灵感"
        : "✓ Moodboard ready · 20 curated looks";
    if (hudFiltered) hudFiltered.textContent = zh ? "已过滤 14 条广告" : "14 ads hidden";
    if (countEl) countEl.textContent = "20";
    for (const card of stage.querySelectorAll<HTMLElement>("[data-xhs-card]")) {
      card.style.transition = "";
      card.style.transform = "";
      if (card.dataset.xhsKind === "pick") {
        card.classList.add("is-picked");
        card.classList.remove("is-rejected");
      } else {
        card.classList.add("is-rejected");
        card.classList.remove("is-picked");
      }
    }
    setXhsMoodboardMode(stage, true, false);
  }
  if (scenario.dataset.demoScenario === "xcollect" && stage) {
    const homeView = stage.querySelector<HTMLElement>('[data-x-view="home"]');
    const profileView = stage.querySelector<HTMLElement>('[data-x-view="profile"]');
    const dropdown = stage.querySelector<HTMLElement>("[data-x-dropdown]");
    const caret = stage.querySelector<HTMLElement>("[data-x-caret]");
    const track = stage.querySelector<HTMLElement>("[data-x-track]");
    const hud = stage.querySelector<HTMLElement>("[data-x-hud]");
    const hudText = stage.querySelector<HTMLElement>("[data-x-hud-text]");
    const hudPct = stage.querySelector<HTMLElement>("[data-x-hud-pct]");
    const addrText = scenario.querySelector<HTMLElement>("[data-demo-address-text]");
    const chipText = scenario.querySelector<HTMLElement>("[data-target-chip-text]");
    if (dropdown) dropdown.hidden = true;
    if (caret) caret.hidden = true;
    if (homeView) homeView.hidden = true;
    if (profileView) profileView.hidden = false;
    if (addrText) addrText.textContent = "x.com / novaorbit";
    if (chipText) chipText.textContent = "x.com/novaorbit";
    const viewport = stage.querySelector<HTMLElement>(".mock-x-scroll-viewport");
    if (track && viewport) {
      const maxScroll = Math.max(0, track.scrollHeight - viewport.clientHeight);
      track.style.transform = `translateY(${-maxScroll}px)`;
    }
    if (hudText)
      hudText.textContent = zh
        ? "✓ 已采集 100 / 100 条帖子（已去重）"
        : "✓ Collected 100 / 100 posts (deduplicated)";
    if (hudPct) hudPct.textContent = "100%";
    hud?.classList.add("is-done");
    for (const p of stage.querySelectorAll<HTMLElement>("[data-x-post]"))
      p.classList.add("is-captured");
  }
  scrollMessagesBottom(scenario);
}

function runScenarioChoreography(scenario: HTMLElement): void {
  clearScenarioTimers(scenario);
  const stage = scenario.querySelector<HTMLElement>("[data-magic-stage]");
  if (!stage) return;
  if (reducedMotion.matches) {
    finishScenarioImmediately(scenario);
    return;
  }

  hideGhost(stage);
  const key = scenario.dataset.demoScenario;
  const user = scenario.querySelector<HTMLElement>("[data-demo-user]");
  const result = scenario.querySelector<HTMLElement>("[data-demo-result]");
  const finalEl = scenario.querySelector<HTMLElement>("[data-demo-final]");
  const empty = scenario.querySelector<HTMLElement>("[data-demo-empty]");
  const actBar = scenario.querySelector<HTMLElement>("[data-activity-bar]");
  const actPhase = scenario.querySelector<HTMLElement>("[data-act-phase]");
  const actDetail = scenario.querySelector<HTMLElement>("[data-act-detail]");
  const actTime = scenario.querySelector<HTMLElement>("[data-act-time]");
  const targetDot = scenario.querySelector<HTMLElement>("[data-target-dot]");
  const runState = scenario.querySelector<HTMLElement>("[data-run-state]");
  const runStateText = scenario.querySelector<HTMLElement>("[data-run-state-text]");
  const traceEl = scenario.querySelector<HTMLElement>("[data-demo-trace]");
  const reasoningEl = scenario.querySelector<HTMLElement>("[data-trace-reasoning]");
  const reasoningTextEl = scenario.querySelector<HTMLElement>("[data-reasoning-text]");
  const reasoningTimeEl = scenario.querySelector<HTMLElement>("[data-reasoning-time]");
  const progressRow = scenario.querySelector<HTMLElement>("[data-demo-progress]");
  const progressText = scenario.querySelector<HTMLElement>("[data-progress-text]");
  const progressTime = scenario.querySelector<HTMLElement>("[data-progress-time]");
  const msgActions = scenario.querySelector<HTMLElement>("[data-demo-msg-actions]");
  const traceSummary = scenario.querySelector<HTMLElement>("[data-trace-summary]");
  const traceSteps = [...scenario.querySelectorAll<HTMLElement>("[data-trace-step]")];
  const form = scenario.querySelector<HTMLFormElement>("[data-demo-form]");
  const composerInput = scenario.querySelector<HTMLElement>("[data-composer-input]");
  const sendBtn = scenario.querySelector<HTMLButtonElement>("[data-demo-send]");
  const pageBefore = scenario.querySelector<HTMLElement>("[data-demo-page-before]");
  const pageAfter = scenario.querySelector<HTMLElement>("[data-demo-page-after]");
  const approval = scenario.querySelector<HTMLElement>("[data-demo-approval]");
  const outcome = scenario.querySelector<HTMLElement>("[data-demo-decision-result]");
  const pageStatus = scenario.querySelector<HTMLElement>("[data-demo-page-status]");

  const setRunState = (state: "ready" | "running" | "approval") => {
    if (runState) runState.dataset.runState = state;
    if (runStateText) {
      runStateText.textContent =
        state === "running"
          ? zh
            ? "执行中"
            : "Running"
          : state === "approval"
            ? zh
              ? "等待确认"
              : "Approval"
            : zh
              ? "就绪"
              : "Ready";
    }
  };
  const setProgress = (visible: boolean, text?: string, time?: string) => {
    if (progressRow) progressRow.hidden = !visible;
    if (progressText && text !== undefined) progressText.textContent = text;
    if (progressTime && time !== undefined) progressTime.textContent = time;
  };
  const completeRun = (
    summaryText: string,
    elapsedText: string,
    state: "ready" | "approval" = "ready",
  ) => {
    targetDot?.classList.remove("is-spinning");
    setRunState(state);
    if (form) form.dataset.running = "false";
    if (composerInput) composerInput.textContent = composerInput.dataset.placeholder ?? "";
    setProgress(false);
    if (traceEl) {
      traceEl.dataset.traceState = state === "approval" ? "running" : "done";
      const tBtn = traceEl.querySelector<HTMLButtonElement>("[data-trace-toggle]");
      const tBody = traceEl.querySelector<HTMLElement>("[data-trace-body]");
      if (state !== "approval") {
        if (tBtn) tBtn.setAttribute("aria-expanded", "false");
        if (tBody) tBody.hidden = true;
      }
    }
    if (traceSummary) traceSummary.textContent = summaryText;
    if (actBar) actBar.dataset.phase = "completed";
    if (actPhase) {
      actPhase.textContent =
        state === "approval"
          ? zh
            ? "等待确认"
            : "Awaiting approval"
          : zh
            ? "已完成"
            : "Completed";
    }
    if (actTime) actTime.textContent = elapsedText;
    if (finalEl) finalEl.hidden = false;
    if (msgActions) msgActions.hidden = false;
    hideGhost(stage);
    scrollMessagesBottom(scenario);
  };

  // 1) Reset EVERYTHING to a clean from-zero state!
  if (user) user.hidden = true;
  if (result) result.hidden = true;
  if (finalEl) finalEl.hidden = true;
  if (msgActions) msgActions.hidden = true;
  if (empty) empty.hidden = false;
  if (form) form.dataset.running = "false";
  setProgress(false);
  if (reasoningTextEl) reasoningTextEl.textContent = "";
  if (reasoningTimeEl) reasoningTimeEl.textContent = "0.0s";
  if (traceEl) {
    traceEl.dataset.traceState = "running";
    const tBtn = traceEl.querySelector<HTMLButtonElement>("[data-trace-toggle]");
    const tBody = traceEl.querySelector<HTMLElement>("[data-trace-body]");
    if (tBtn) tBtn.setAttribute("aria-expanded", "true");
    if (tBody) tBody.hidden = false;
  }
  setRunState("ready");
  sendBtn?.classList.remove("is-has-text", "is-pressing");
  if (actBar) {
    actBar.hidden = true;
    actBar.dataset.phase = "idle";
  }
  targetDot?.classList.remove("is-spinning");
  if (pageBefore && pageAfter) {
    pageBefore.hidden = false;
    pageAfter.hidden = true;
  }
  if (approval && outcome && pageStatus) {
    approval.hidden = false;
    outcome.hidden = true;
    pageStatus.textContent = zh ? "尚未提交" : "Not submitted";
    pageStatus.classList.remove("is-approved");
  }
  for (const li of traceSteps) {
    li.hidden = true;
    li.dataset.stepState = "pending";
  }

  if (key === "xhs") {
    const hud = stage.querySelector<HTMLElement>("[data-xhs-hud]");
    const hudText = stage.querySelector<HTMLElement>("[data-xhs-hud-text]");
    const hudFiltered = stage.querySelector<HTMLElement>("[data-xhs-hud-filtered]");
    const countEl = stage.querySelector<HTMLElement>("[data-xhs-count]");
    const toggleBtn = stage.querySelector<HTMLButtonElement>("[data-xhs-toggle-mode]");
    const banner = stage.querySelector<HTMLElement>("[data-xhs-mood-banner]");
    const beam = stage.querySelector<HTMLElement>("[data-xhs-beam]");
    const viewport = stage.querySelector<HTMLElement>("[data-xhs-viewport]");
    const flyLayer = stage.querySelector<HTMLElement>("[data-xhs-fly-layer]");
    stage.classList.remove("is-moodboard");
    if (hud) {
      hud.hidden = true;
      hud.classList.remove("is-done");
    }
    if (hudText) hudText.textContent = zh ? "正在扫描瀑布流 · 0 / 20 组" : "Scanning feed · 0 / 20";
    if (hudFiltered) hudFiltered.textContent = zh ? "过滤 0 条广告" : "0 ads hidden";
    if (countEl) countEl.textContent = "0";
    if (toggleBtn) toggleBtn.hidden = true;
    if (banner) banner.hidden = true;
    beam?.classList.remove("is-scanning");
    if (viewport) viewport.scrollTop = 0;
    if (flyLayer) flyLayer.innerHTML = "";
    for (const card of stage.querySelectorAll<HTMLElement>("[data-xhs-card]")) {
      card.classList.remove("is-picked", "is-rejected", "is-scanning-hit");
      card.style.transition = "";
      card.style.transform = "";
    }
  }

  if (key === "xcollect") {
    const homeView = stage.querySelector<HTMLElement>('[data-x-view="home"]');
    const profileView = stage.querySelector<HTMLElement>('[data-x-view="profile"]');
    const dropdown = stage.querySelector<HTMLElement>("[data-x-dropdown]");
    const caret = stage.querySelector<HTMLElement>("[data-x-caret]");
    const searchText = stage.querySelector<HTMLElement>("[data-x-search-text]");
    const addrText = scenario.querySelector<HTMLElement>("[data-demo-address-text]");
    const chipText = scenario.querySelector<HTMLElement>("[data-target-chip-text]");
    const track = stage.querySelector<HTMLElement>("[data-x-track]");
    const hud = stage.querySelector<HTMLElement>("[data-x-hud]");
    if (homeView) homeView.hidden = false;
    if (profileView) profileView.hidden = true;
    if (dropdown) dropdown.hidden = true;
    if (caret) caret.hidden = true;
    if (searchText) searchText.textContent = zh ? "搜索" : "Search";
    if (addrText) addrText.textContent = "x.com / home";
    if (chipText) chipText.textContent = "x.com/home";
    if (track) track.style.transform = "translateY(0px)";
    hud?.classList.remove("is-done");
    for (const p of stage.querySelectorAll<HTMLElement>("[data-x-post]"))
      p.classList.remove("is-captured");
  }

  // 2) Auto-type prompt into real DuoFlow Composer (200ms → 1150ms)
  const fullPrompt = form?.dataset.promptText ?? "";
  const previewLen = Math.min(fullPrompt.length, 28);
  if (composerInput) {
    composerInput.textContent = "";
    composerInput.classList.add("is-typing");
  }
  const chunks = 8;
  for (let i = 1; i <= chunks; i += 1) {
    schedule(scenario, 180 + i * 105, () => {
      if (composerInput) {
        const end = Math.round((fullPrompt.length * i) / chunks);
        composerInput.textContent = fullPrompt.slice(0, Math.max(previewLen * (i / chunks), end));
      }
      sendBtn?.classList.add("is-has-text");
    });
  }
  schedule(scenario, 1120, () => sendBtn?.classList.add("is-pressing"));

  // 3) Send user message & start Stage 2: Live Streaming LLM Thinking (1300ms → 2650ms)
  schedule(scenario, 1300, () => {
    sendBtn?.classList.remove("is-pressing", "is-has-text");
    if (form) form.dataset.running = "true";
    if (composerInput) {
      composerInput.textContent =
        composerInput.dataset.runningPlaceholder ?? composerInput.dataset.placeholder ?? "";
      composerInput.classList.remove("is-typing");
    }
    if (empty) empty.hidden = true;
    if (user) user.hidden = false;
    if (result) result.hidden = false;
    setRunState("running");
    if (traceSummary) traceSummary.textContent = zh ? "思考中…" : "Thinking…";
    setProgress(
      true,
      zh ? "模型正在思考并规划执行步骤…" : "Model is thinking and planning steps…",
      "0.2s",
    );
    if (actBar) {
      actBar.hidden = false;
      actBar.dataset.phase = "running";
    }
    targetDot?.classList.add("is-spinning");
    if (actPhase) actPhase.textContent = zh ? "正在思考" : "Thinking";
    if (actTime) actTime.textContent = "0s";
    scrollMessagesBottom(scenario);
  });

  // Stream LLM reasoning text word-by-word (1420ms → 2600ms)
  const fullReasoning = reasoningEl?.dataset.fullText ?? "";
  if (fullReasoning && reasoningTextEl) {
    const rSteps = 10;
    for (let r = 1; r <= rSteps; r += 1) {
      schedule(scenario, 1380 + r * 120, () => {
        reasoningTextEl.textContent = fullReasoning.slice(
          0,
          Math.round((fullReasoning.length * r) / rSteps),
        );
        const sec = (r * 0.14).toFixed(1);
        if (reasoningTimeEl) reasoningTimeEl.textContent = `${sec}s`;
        if (progressTime) progressTime.textContent = `${sec}s`;
        scrollMessagesBottom(scenario);
      });
    }
  }

  const setStep = (
    el: HTMLElement | undefined | null,
    state: "pending" | "running" | "done",
    time?: string,
  ) => {
    if (!el) return;
    el.hidden = state === "pending";
    el.dataset.stepState = state;
    const tEl = el.querySelector<HTMLElement>("[data-step-time]");
    if (tEl && time !== undefined) tEl.textContent = time;
    scrollMessagesBottom(scenario);
  };

  // 4) Scenario-specific live execution + reveal [data-demo-final] ONLY when tools complete!
  if (key === "xhs") {
    const hud = stage.querySelector<HTMLElement>("[data-xhs-hud]");
    const hudText = stage.querySelector<HTMLElement>("[data-xhs-hud-text]");
    const hudFiltered = stage.querySelector<HTMLElement>("[data-xhs-hud-filtered]");
    const countEl = stage.querySelector<HTMLElement>("[data-xhs-count]");
    const dock = stage.querySelector<HTMLElement>("[data-xhs-dock]");
    const beam = stage.querySelector<HTMLElement>("[data-xhs-beam]");
    const viewport = stage.querySelector<HTMLElement>("[data-xhs-viewport]");
    const cards = [...stage.querySelectorAll<HTMLElement>("[data-xhs-card]")];
    const [stepScan, stepCurate, stepArrange] = traceSteps;

    for (let sec = 2; sec <= 13; sec += 1) {
      schedule(scenario, 1300 + sec * 1000, () => {
        if (actTime) actTime.textContent = `${sec}s`;
        if (progressTime) progressTime.textContent = `${sec}s`;
      });
    }

    // Step 1: Visual scan takeover + laser scan beam
    schedule(scenario, 2650, () => {
      setStep(stepScan, "running", zh ? "执行中" : "Running");
      if (traceSummary)
        traceSummary.textContent = zh ? "调用工具 · 步骤 1 / 3" : "Calling tool · Step 1 / 3";
      setProgress(
        true,
        zh
          ? "正在执行 scan_feed · 视觉解析瀑布流封面与标签"
          : "Running scan_feed · Visual scanning feed",
      );
      if (actPhase) actPhase.textContent = zh ? "执行工具" : "Running tool";
      if (actDetail)
        actDetail.textContent = zh
          ? "scan_feed · 扫描瀑布流与广告特征"
          : "scan_feed · Scanning feed & ads";
      if (hud) hud.hidden = false;
      beam?.classList.add("is-scanning");
    });

    // Step 2: Rapid card triage — pick + parabolic fly-to-dock vs reject ad/noise
    const pickMilestones = [2, 5, 7, 10, 12, 14, 16, 18, 20];
    const filterMilestones = [3, 6, 9, 12, 14];
    let pickCursor = 0;
    let rejectCursor = 0;

    cards.forEach((card, idx) => {
      const atMs = 3450 + idx * 540;
      const isPick = card.dataset.xhsKind === "pick";
      const pickDisplay = isPick ? (pickMilestones[pickCursor] ?? 20) : null;
      const rejectDisplay = !isPick ? (filterMilestones[rejectCursor] ?? 14) : null;
      if (isPick) pickCursor += 1;
      else rejectCursor += 1;

      schedule(scenario, atMs, () => {
        if (idx === 3) {
          setStep(stepScan, "done", "4.6s");
          setStep(stepCurate, "running", zh ? "执行中" : "Running");
          if (traceSummary)
            traceSummary.textContent = zh ? "调用工具 · 步骤 2 / 3" : "Calling tool · Step 2 / 3";
        }
        if (viewport) {
          const desiredScroll = Math.max(0, card.offsetTop - 92);
          viewport.scrollTo({ top: desiredScroll, behavior: "smooth" });
        }
        moveGhostTo(stage, card, true, viewport);
        if (isPick && pickDisplay !== null) {
          card.classList.add("is-picked");
          launchXhsFlyGhost(stage, card, dock);
          if (countEl) countEl.textContent = String(pickDisplay);
          if (hudText)
            hudText.textContent = zh
              ? `正在精选收集 · ${pickDisplay} / 20 组`
              : `Curating looks · ${pickDisplay} / 20`;
          const msg = zh
            ? `curate_looks · 已收入 ${pickDisplay} / 20 组高质感灵感`
            : `curate_looks · Collected ${pickDisplay} / 20 editorial looks`;
          setProgress(true, msg);
          if (actDetail) actDetail.textContent = msg;
        } else if (rejectDisplay !== null) {
          card.classList.add("is-rejected");
          if (hudFiltered)
            hudFiltered.textContent = zh
              ? `过滤 ${rejectDisplay} 条广告`
              : `${rejectDisplay} ads hidden`;
        }
      });
    });

    // Step 3: FLIP rearrange in-place into curated editorial moodboard!
    schedule(scenario, 11350, () => {
      beam?.classList.remove("is-scanning");
      hideGhost(stage);
      setStep(stepCurate, "done", "5.8s");
      setStep(stepArrange, "running", zh ? "执行中" : "Running");
      if (traceSummary)
        traceSummary.textContent = zh ? "调用工具 · 步骤 3 / 3" : "Calling tool · Step 3 / 3";
      const msg = zh
        ? "arrange_moodboard · 折叠广告并原地 FLIP 重排精选墙"
        : "arrange_moodboard · Collapsing ads & FLIP-arranging moodboard";
      setProgress(true, msg);
      if (actDetail) actDetail.textContent = msg;
      setXhsMoodboardMode(stage, true, true);
    });

    schedule(scenario, 12650, () => {
      setStep(stepArrange, "done", "1.4s");
      if (hud) hud.classList.add("is-done");
      if (hudText)
        hudText.textContent = zh
          ? "✓ 已拼好情绪板 · 20 组高质感灵感"
          : "✓ Moodboard ready · 20 curated looks";
      if (actDetail)
        actDetail.textContent = zh
          ? "已精选 20 组灵感 · 过滤 14 条软广并重排情绪板"
          : "Curated 20 looks · Filtered 14 ads & arranged moodboard";
      completeRun(zh ? "已执行 3 步 · 13s" : "3 steps · 13s", "13s", "ready");
    });
  } else if (key === "xcollect") {
    const homeView = stage.querySelector<HTMLElement>('[data-x-view="home"]');
    const profileView = stage.querySelector<HTMLElement>('[data-x-view="profile"]');
    const searchBox = stage.querySelector<HTMLElement>("[data-x-search]");
    const searchText = stage.querySelector<HTMLElement>("[data-x-search-text]");
    const caret = stage.querySelector<HTMLElement>("[data-x-caret]");
    const dropdown = stage.querySelector<HTMLElement>("[data-x-dropdown]");
    const resultItem = stage.querySelector<HTMLElement>("[data-x-result-item]");
    const track = stage.querySelector<HTMLElement>("[data-x-track]");
    const hudText = stage.querySelector<HTMLElement>("[data-x-hud-text]");
    const hudPct = stage.querySelector<HTMLElement>("[data-x-hud-pct]");
    const hud = stage.querySelector<HTMLElement>("[data-x-hud]");
    const addrText = scenario.querySelector<HTMLElement>("[data-demo-address-text]");
    const chipText = scenario.querySelector<HTMLElement>("[data-target-chip-text]");
    const navHome = stage.querySelector<HTMLElement>('[data-x-nav="home"]');
    const navProfile = stage.querySelector<HTMLElement>('[data-x-nav="profile"]');
    const posts = [...stage.querySelectorAll<HTMLElement>("[data-x-post]")];
    const [stepSearch, stepScroll, stepExport] = traceSteps;

    for (let sec = 2; sec <= 38; sec += 1) {
      schedule(scenario, 1300 + sec * 1000, () => {
        if (actTime) actTime.textContent = `${sec}s`;
        if (progressTime) progressTime.textContent = `${sec}s`;
      });
    }

    schedule(scenario, 2750, () => {
      setStep(stepSearch, "running", zh ? "执行中" : "Running");
      if (traceSummary)
        traceSummary.textContent = zh ? "调用工具 · 步骤 1 / 3" : "Calling tool · Step 1 / 3";
      setProgress(
        true,
        zh ? "正在执行 search_x · 在搜索框输入 @novaorbit" : "Running search_x · Typing @novaorbit",
      );
      if (actPhase) actPhase.textContent = zh ? "执行工具" : "Running tool";
      if (actDetail)
        actDetail.textContent = zh ? "search_x · 输入 @novaorbit" : "search_x · Typing @novaorbit";
      moveGhostTo(stage, searchBox, true);
      if (caret) caret.hidden = false;
      if (searchText) searchText.textContent = "";
    });
    const query = "@novaorbit";
    for (let c = 1; c <= query.length; c += 1) {
      schedule(scenario, 3100 + c * 200, () => {
        if (searchText) searchText.textContent = query.slice(0, c);
      });
    }
    schedule(scenario, 5200, () => {
      if (dropdown) dropdown.hidden = false;
    });
    schedule(scenario, 5900, () => {
      moveGhostTo(stage, resultItem, true);
    });
    schedule(scenario, 7400, () => {
      if (dropdown) dropdown.hidden = true;
      if (caret) caret.hidden = true;
      if (homeView) homeView.hidden = true;
      if (profileView) profileView.hidden = false;
      if (addrText) addrText.textContent = "x.com / elonmusk";
      if (chipText) chipText.textContent = "x.com/elonmusk";
      navHome?.classList.remove("is-active");
      navProfile?.classList.add("is-active");
      setStep(stepSearch, "done", "4.8s");
      setStep(stepScroll, "running", zh ? "执行中" : "Running");
      if (traceSummary)
        traceSummary.textContent = zh ? "调用工具 · 步骤 2 / 3" : "Calling tool · Step 2 / 3";
      setProgress(
        true,
        zh
          ? "正在执行 scroll_collect · 自动滚动采集 (8 / 100)"
          : "Running scroll_collect · (8 / 100)",
      );
      if (actDetail)
        actDetail.textContent = zh
          ? "scroll_collect · 自动滚动采集 (8 / 100)"
          : "scroll_collect · Scrolling (8 / 100)";
      if (hudText)
        hudText.textContent = zh ? "正在滚动采集 · 8 / 100 条" : "Scrolling & collecting · 8 / 100";
      if (hudPct) hudPct.textContent = "8%";
      hideGhost(stage);
    });

    const viewport = stage.querySelector<HTMLElement>(".mock-x-scroll-viewport");
    const scrollSteps = [
      { count: 14, postIdx: 0 },
      { count: 28, postIdx: 1 },
      { count: 43, postIdx: 2 },
      { count: 58, postIdx: 3 },
      { count: 72, postIdx: 4 },
      { count: 86, postIdx: 5 },
      { count: 94, postIdx: 6 },
      { count: 100, postIdx: 7 },
    ];
    scrollSteps.forEach((step, idx) => {
      schedule(scenario, 9000 + idx * 3300, () => {
        const targetPost = posts[step.postIdx];
        if (track && viewport && targetPost) {
          hideGhost(stage);
          const maxScroll = Math.max(0, track.scrollHeight - viewport.clientHeight);
          const desired = Math.min(
            maxScroll,
            Math.max(
              0,
              targetPost.offsetTop -
                Math.round((viewport.clientHeight - targetPost.offsetHeight) * 0.42),
            ),
          );
          track.style.transform = `translateY(${-desired}px)`;
        }
        // Lock the viewfinder AFTER the 620ms scroll settles so it aligns pixel-perfectly with any post height!
        schedule(scenario, 680, () => {
          if (targetPost) {
            targetPost.classList.add("is-captured");
            moveGhostTo(stage, targetPost, true, viewport);
          }
          const done = step.count >= 100;
          const statusMsg = done
            ? zh
              ? "正在执行 export_csv · 去重并写入 UTF-8 BOM CSV"
              : "Running export_csv · Building UTF-8 BOM CSV"
            : zh
              ? `正在执行 scroll_collect · 已采集 ${step.count} / 100 条`
              : `Running scroll_collect · Collected ${step.count} / 100`;
          setProgress(true, statusMsg);
          if (actDetail) actDetail.textContent = statusMsg;
          if (hudText) {
            hudText.textContent = done
              ? zh
                ? "✓ 已采集 100 / 100 条帖子（已去重）"
                : "✓ Collected 100 / 100 posts (deduplicated)"
              : zh
                ? `正在滚动采集 · ${step.count} / 100 条`
                : `Scrolling & collecting · ${step.count} / 100`;
          }
          if (hudPct) hudPct.textContent = `${step.count}%`;
          if (done) {
            hud?.classList.add("is-done");
            setStep(stepScroll, "done", "27.8s");
            setStep(stepExport, "running", zh ? "执行中" : "Running");
            if (traceSummary)
              traceSummary.textContent = zh ? "调用工具 · 步骤 3 / 3" : "Calling tool · Step 3 / 3";
          }
        });
      });
    });

    schedule(scenario, 36800, () => {
      setStep(stepExport, "done", "1.8s");
      setProgress(true, zh ? "正在汇总话题并生成回答…" : "Synthesizing final answer…", "37s");
    });
    schedule(scenario, 37800, () => {
      if (actDetail)
        actDetail.textContent = zh
          ? "已采集 100 / 100 条并导出 CSV"
          : "Collected 100 / 100 posts & exported CSV";
      completeRun(zh ? "已执行 3 步 · 38s" : "3 steps · 38s", "38s", "ready");
    });
  } else if (key === "teach") {
    const hoursEl = stage.querySelector<HTMLElement>("[data-live-hours]");
    const cells = [...stage.querySelectorAll<HTMLElement>("[data-day-cell]")];
    const submitBtn = stage.querySelector<HTMLElement>("[data-target-submit]");
    if (hoursEl) hoursEl.textContent = "0h";
    schedule(scenario, 2700, () => {
      setStep(traceSteps[0], "running", zh ? "执行中" : "Running");
      if (traceSummary)
        traceSummary.textContent = zh ? "调用工具 · 步骤 1 / 3" : "Calling tool · Step 1 / 3";
      setProgress(
        true,
        zh ? "正在执行 skill_match · 匹配已录制技能…" : "Running skill_match…",
        "1.6s",
      );
    });
    schedule(scenario, 3300, () => {
      setStep(traceSteps[0], "done", "42ms");
      setStep(traceSteps[1], "running", zh ? "执行中" : "Running");
      if (traceSummary)
        traceSummary.textContent = zh ? "调用工具 · 步骤 2 / 3" : "Calling tool · Step 2 / 3";
      setProgress(
        true,
        zh ? "正在执行 fill_fields · 逐日填充 8h" : "Running fill_fields · Filling 8h/day",
        "2.1s",
      );
      if (actPhase) actPhase.textContent = zh ? "执行工具" : "Running tool";
    });
    cells.forEach((cell, idx) => {
      schedule(scenario, 3600 + idx * 480, () => {
        moveGhostTo(stage, cell, true);
        if (hoursEl) hoursEl.textContent = `${(idx + 1) * 8}h`;
        if (actTime) actTime.textContent = `${idx + 2}s`;
        if (progressTime) progressTime.textContent = `${(2.4 + idx * 0.5).toFixed(1)}s`;
      });
    });
    schedule(scenario, 6200, () => {
      setStep(traceSteps[1], "done", "185ms");
      setStep(traceSteps[2], "running", zh ? "等待授权" : "Approval");
      moveGhostTo(stage, submitBtn, true);
      if (actDetail)
        actDetail.textContent = zh
          ? "已填好工时，等待你确认提交"
          : "Timesheet filled, waiting for approval";
      completeRun(
        zh ? "已执行 2 步 · 等待确认" : "2 steps run · Awaiting approval",
        "5s",
        "approval",
      );
    });
    schedule(scenario, 7800, () => hideGhost(stage));
  } else if (key === "overlay") {
    schedule(scenario, 2700, () => {
      setStep(traceSteps[0], "running", zh ? "执行中" : "Running");
      if (traceSummary)
        traceSummary.textContent = zh ? "调用工具 · 步骤 1 / 2" : "Calling tool · Step 1 / 2";
      setProgress(
        true,
        zh ? "正在执行 page_snapshot · 扫描干扰区块" : "Running page_snapshot · Locating clutter",
        "1.6s",
      );
      if (actPhase) actPhase.textContent = zh ? "执行工具" : "Running tool";
    });
    schedule(scenario, 3700, () => {
      setStep(traceSteps[0], "done", "96ms");
      setStep(traceSteps[1], "running", zh ? "执行中" : "Running");
      if (traceSummary)
        traceSummary.textContent = zh ? "调用工具 · 步骤 2 / 2" : "Calling tool · Step 2 / 2";
      setProgress(
        true,
        zh ? "正在执行 inject_overlay · 隐藏广告并挂载按钮" : "Running inject_overlay…",
        "2.4s",
      );
      if (pageBefore && pageAfter) {
        pageBefore.hidden = true;
        pageAfter.hidden = false;
      }
      const injectedBtn = stage.querySelector<HTMLElement>("[data-injected-md-copy]");
      moveGhostTo(stage, injectedBtn, true);
    });
    schedule(scenario, 4900, () => {
      setStep(traceSteps[1], "done", "38ms");
      completeRun(zh ? "已执行 2 步 · 134ms" : "2 steps · 134ms", "3s", "ready");
    });
  } else if (key === "extract") {
    schedule(scenario, 2700, () => {
      setStep(traceSteps[0], "running", zh ? "执行中" : "Running");
      if (traceSummary)
        traceSummary.textContent = zh ? "调用工具 · 步骤 1 / 2" : "Calling tool · Step 1 / 2";
      setProgress(
        true,
        zh ? "正在执行 paginate_scan · 自动翻阅第 1 / 5 页" : "Running paginate_scan · Page 1 / 5",
        "1.6s",
      );
      if (pageBefore && pageAfter) {
        pageBefore.hidden = true;
        pageAfter.hidden = false;
      }
      if (actPhase) actPhase.textContent = zh ? "执行工具" : "Running tool";
    });
    const pager = [...stage.querySelectorAll<HTMLElement>("[data-live-pager] span")];
    const countEl = stage.querySelector<HTMLElement>("[data-live-row-count]");
    const labelEl = stage.querySelector<HTMLElement>("[data-live-page-label]");
    const counts = [3, 6, 8, 10, 12];
    pager.forEach((dot, idx) => {
      schedule(scenario, 3000 + idx * 520, () => {
        for (const other of pager) other.classList.toggle("is-current", other === dot);
        moveGhostTo(stage, dot, true);
        if (countEl)
          countEl.textContent = zh ? `${counts[idx]} 条已去重` : `${counts[idx]} deduplicated`;
        if (labelEl)
          labelEl.textContent = zh
            ? `自动翻页采集 · ${idx + 1} / 5 页`
            : `AUTO-PAGINATING · ${idx + 1} / 5 PAGES`;
        setProgress(
          true,
          zh
            ? `正在执行 paginate_scan · 第 ${idx + 1} / 5 页（${counts[idx]} 条）`
            : `Running paginate_scan · Page ${idx + 1} / 5`,
          `${(2.0 + idx * 0.5).toFixed(1)}s`,
        );
      });
    });
    schedule(scenario, 5600, () => {
      setStep(traceSteps[0], "done", "640ms");
      setStep(traceSteps[1], "running", zh ? "执行中" : "Running");
      if (traceSummary)
        traceSummary.textContent = zh ? "调用工具 · 步骤 2 / 2" : "Calling tool · Step 2 / 2";
      setProgress(
        true,
        zh ? "正在执行 export_csv · 去重并写入 UTF-8 BOM" : "Running export_csv…",
        "4.5s",
      );
    });
    schedule(scenario, 6400, () => {
      setStep(traceSteps[1], "done", "24ms");
      completeRun(zh ? "已执行 2 步 · 664ms" : "2 steps · 664ms", "5s", "ready");
    });
  } else if (key === "compare") {
    const tabs = [...stage.querySelectorAll<HTMLElement>("[data-mock-tab]")];
    schedule(scenario, 2700, () => {
      setStep(traceSteps[0], "running", zh ? "执行中" : "Running");
      if (traceSummary)
        traceSummary.textContent = zh ? "调用工具 · 步骤 1 / 2" : "Calling tool · Step 1 / 2";
      setProgress(
        true,
        zh ? "正在执行 read_tabs · 并发读取 3 个定价标签页" : "Running read_tabs · 3 tabs",
        "1.6s",
      );
      if (actPhase) actPhase.textContent = zh ? "执行工具" : "Running tool";
    });
    tabs.forEach((tab, idx) => {
      schedule(scenario, 2950 + idx * 550, () => {
        moveGhostTo(stage, tab, true);
        if (progressTime) progressTime.textContent = `${(1.9 + idx * 0.6).toFixed(1)}s`;
      });
    });
    schedule(scenario, 4650, () => {
      if (pageBefore && pageAfter) {
        pageBefore.hidden = true;
        pageAfter.hidden = false;
      }
      setStep(traceSteps[0], "done", "210ms");
      setStep(traceSteps[1], "running", zh ? "执行中" : "Running");
      if (traceSummary)
        traceSummary.textContent = zh ? "调用工具 · 步骤 2 / 2" : "Calling tool · Step 2 / 2";
      setProgress(
        true,
        zh ? "正在执行 normalize_schema · 生成可筛选看板" : "Running normalize_schema…",
        "3.4s",
      );
    });
    schedule(scenario, 5500, () => {
      setStep(traceSteps[1], "done", "85ms");
      completeRun(zh ? "已执行 2 步 · 295ms" : "2 steps · 295ms", "4s", "ready");
    });
  } else if (key === "research") {
    schedule(scenario, 2700, () => {
      setStep(traceSteps[0], "running", zh ? "执行中" : "Running");
      if (traceSummary)
        traceSummary.textContent = zh ? "调用工具 · 步骤 1 / 2" : "Calling tool · Step 1 / 2";
      setProgress(
        true,
        zh ? "正在执行 web_research · 交叉核验 12 份一手来源" : "Running web_research · 12 sources",
        "1.6s",
      );
      if (actPhase) actPhase.textContent = zh ? "执行工具" : "Running tool";
    });
    schedule(scenario, 3700, () => {
      if (pageBefore && pageAfter) {
        pageBefore.hidden = true;
        pageAfter.hidden = false;
      }
      setStep(traceSteps[0], "done", "1.4s");
      setStep(traceSteps[1], "running", zh ? "执行中" : "Running");
      if (traceSummary)
        traceSummary.textContent = zh ? "调用工具 · 步骤 2 / 2" : "Calling tool · Step 2 / 2";
      setProgress(
        true,
        zh ? "正在执行 cite_claims · 逐条绑定出处编号" : "Running cite_claims…",
        "2.8s",
      );
      const bars = [...stage.querySelectorAll<HTMLElement>(".mock-bar")];
      bars.forEach((bar, idx) => {
        schedule(scenario, 150 + idx * 480, () => moveGhostTo(stage, bar, true));
      });
    });
    schedule(scenario, 5600, () => {
      setStep(traceSteps[1], "done", "110ms");
      completeRun(zh ? "已执行 2 步 · 1.5s" : "2 steps · 1.5s", "5s", "ready");
    });
  }
}

function triggerDemoAnimation(scenario: HTMLElement): void {
  scenario.classList.remove("is-playing");
  void scenario.offsetWidth;
  scenario.classList.add("is-playing");
  runScenarioChoreography(scenario);
}
for (const scenario of document.querySelectorAll<HTMLElement>("[data-demo-scenario]")) {
  if (!scenario.hidden) triggerDemoAnimation(scenario);
  // Playable interactive multi-tab preview in Compare scenario
  const mockTabs = [...scenario.querySelectorAll<HTMLButtonElement>("[data-mock-tab]")];
  const mockPanels = [...scenario.querySelectorAll<HTMLElement>("[data-mock-tab-panel]")];
  for (const tabBtn of mockTabs) {
    tabBtn.addEventListener("click", () => {
      const target = tabBtn.dataset.mockTab;
      for (const other of mockTabs) other.classList.toggle("is-active", other === tabBtn);
      for (const panel of mockPanels) panel.hidden = panel.dataset.mockTabPanel !== target;
    });
  }
  // Playable injected 'Copy as Markdown' button in Overlay scenario
  const injectedMdBtn = scenario.querySelector<HTMLButtonElement>("[data-injected-md-copy]");
  const injectedToast = scenario.querySelector<HTMLElement>("[data-injected-toast]");
  if (injectedMdBtn) {
    injectedMdBtn.addEventListener("click", async () => {
      const md = injectedMdBtn.dataset.md ?? "";
      try {
        await navigator.clipboard.writeText(md);
      } catch {
        /* Fallback toast still shows in restricted contexts. */
      }
      flashButton(injectedMdBtn, zh ? "✓ 已复制 Markdown" : "✓ Markdown copied");
      if (injectedToast) {
        injectedToast.hidden = false;
        schedule(scenario, 2600, () => {
          injectedToast.hidden = true;
        });
      }
    });
  }
  // Collapsible inline execution trace (matches real DuoFlow Side Panel)
  const traceToggle = scenario.querySelector<HTMLButtonElement>("[data-trace-toggle]");
  const traceBody = scenario.querySelector<HTMLElement>("[data-trace-body]");
  if (traceToggle && traceBody) {
    traceToggle.addEventListener("click", () => {
      const open = traceToggle.getAttribute("aria-expanded") !== "true";
      traceToggle.setAttribute("aria-expanded", String(open));
      traceBody.hidden = !open;
    });
  }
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
      triggerDemoAnimation(scenario);
    });
  scenario.querySelector<HTMLButtonElement>("[data-demo-replay]")?.addEventListener("click", () => {
    triggerDemoAnimation(scenario);
  });
  scenario
    .querySelector<HTMLButtonElement>("[data-xhs-toggle-mode]")
    ?.addEventListener("click", () => {
      const stage = scenario.querySelector<HTMLElement>('[data-magic-stage="xhs"]');
      if (!stage) return;
      const next = !stage.classList.contains("is-moodboard");
      setXhsMoodboardMode(stage, next, !reducedMotion.matches);
    });
  scenario.querySelector<HTMLButtonElement>("[data-demo-skip]")?.addEventListener("click", () => {
    finishScenarioImmediately(scenario);
    if (approval && description) {
      description.textContent = zh
        ? "已按学会的技能填好本周工时。点击最终提交前，需要你的确认。"
        : "Timesheet filled using your learned skill. Submitting needs your approval.";
    }
    result?.focus({ preventScroll: true });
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
    const filename = button.dataset.filename || "duoflow-example-checklist.md";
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
showHashPanel();
