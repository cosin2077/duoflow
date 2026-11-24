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
window.addEventListener("hashchange", () => showHashPanel(true));
showHashPanel();
for (const link of document.querySelectorAll<HTMLAnchorElement>('a[href*="#"]')) {
  link.addEventListener("click", () => {
    const destination = new URL(link.href);
    if (destination.pathname === location.pathname && destination.hash === location.hash)
      showHashPanel(true);
  });
}
const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
const scenarioTimers = new WeakMap<HTMLElement, number[]>();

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

function moveGhostTo(stage: HTMLElement, target: Element | null, lock = true): void {
  const cursor = stage.querySelector<HTMLElement>("[data-ai-cursor]");
  const finder = stage.querySelector<HTMLElement>("[data-ai-viewfinder]");
  if (!cursor || !finder || !target) return;
  const stageRect = stage.getBoundingClientRect();
  const rect = target.getBoundingClientRect();
  if (rect.width === 0 || rect.height === 0) return;
  const x = rect.left - stageRect.left + rect.width * 0.52;
  const y = rect.top - stageRect.top + rect.height * 0.58;
  cursor.style.setProperty("--cx", `${Math.round(x)}px`);
  cursor.style.setProperty("--cy", `${Math.round(y)}px`);
  cursor.classList.add("is-visible");
  if (lock) {
    finder.style.setProperty("--fx", `${Math.round(rect.left - stageRect.left - 3)}px`);
    finder.style.setProperty("--fy", `${Math.round(rect.top - stageRect.top - 3)}px`);
    finder.style.setProperty("--fw", `${Math.round(rect.width + 6)}px`);
    finder.style.setProperty("--fh", `${Math.round(rect.height + 6)}px`);
    finder.classList.add("is-locked");
  } else {
    finder.classList.remove("is-locked");
  }
}

function hideGhost(stage: HTMLElement): void {
  stage.querySelector<HTMLElement>("[data-ai-cursor]")?.classList.remove("is-visible");
  stage.querySelector<HTMLElement>("[data-ai-viewfinder]")?.classList.remove("is-locked");
}

function runScenarioChoreography(scenario: HTMLElement): void {
  clearScenarioTimers(scenario);
  const stage = scenario.querySelector<HTMLElement>("[data-magic-stage]");
  if (!stage || reducedMotion.matches) return;
  hideGhost(stage);
  const key = scenario.dataset.demoScenario;

  if (key === "teach") {
    const hoursEl = stage.querySelector<HTMLElement>("[data-live-hours]");
    const cells = [...stage.querySelectorAll<HTMLElement>("[data-day-cell]")];
    const submitBtn = stage.querySelector<HTMLElement>("[data-target-submit]");
    if (hoursEl) hoursEl.textContent = "0h";
    cells.forEach((cell, idx) => {
      schedule(scenario, 350 + idx * 520, () => {
        moveGhostTo(stage, cell, true);
        if (hoursEl) hoursEl.textContent = `${(idx + 1) * 8}h`;
      });
    });
    schedule(scenario, 350 + cells.length * 520 + 260, () => {
      moveGhostTo(stage, submitBtn, true);
    });
    schedule(scenario, 5600, () => hideGhost(stage));
  } else if (key === "overlay") {
    const injectedBtn = stage.querySelector<HTMLElement>("[data-injected-md-copy]");
    schedule(scenario, 450, () => moveGhostTo(stage, injectedBtn, true));
    schedule(scenario, 3400, () => hideGhost(stage));
  } else if (key === "extract") {
    const pager = [...stage.querySelectorAll<HTMLElement>("[data-live-pager] span")];
    const countEl = stage.querySelector<HTMLElement>("[data-live-row-count]");
    const labelEl = stage.querySelector<HTMLElement>("[data-live-page-label]");
    const counts = [3, 6, 8, 10, 12];
    pager.forEach((dot, idx) => {
      schedule(scenario, 300 + idx * 560, () => {
        for (const other of pager) other.classList.toggle("is-current", other === dot);
        moveGhostTo(stage, dot, true);
        if (countEl) {
          countEl.textContent = zh
            ? `${counts[idx]} 条已去重`
            : `${counts[idx]} deduplicated`;
        }
        if (labelEl) {
          labelEl.textContent = zh
            ? `自动翻页采集 · ${idx + 1} / 5 页`
            : `AUTO-PAGINATING · ${idx + 1} / 5 PAGES`;
        }
      });
    });
    schedule(scenario, 4300, () => hideGhost(stage));
  } else if (key === "compare") {
    const tabs = [...stage.querySelectorAll<HTMLElement>("[data-mock-tab]")];
    tabs.forEach((tab, idx) => {
      schedule(scenario, 320 + idx * 620, () => moveGhostTo(stage, tab, true));
    });
    schedule(scenario, 3500, () => hideGhost(stage));
  } else if (key === "research") {
    const bars = [...stage.querySelectorAll<HTMLElement>(".mock-bar")];
    bars.forEach((bar, idx) => {
      schedule(scenario, 380 + idx * 620, () => moveGhostTo(stage, bar, true));
    });
    schedule(scenario, 3700, () => hideGhost(stage));
  } else if (key === "xcollect") {
    const resultEl = scenario.querySelector<HTMLElement>("[data-demo-result]");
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
    const targetDot = scenario.querySelector<HTMLElement>("[data-target-dot]");
    const actBar = scenario.querySelector<HTMLElement>("[data-activity-bar]");
    const actPhase = scenario.querySelector<HTMLElement>("[data-act-phase]");
    const actDetail = scenario.querySelector<HTMLElement>("[data-act-detail]");
    const actTime = scenario.querySelector<HTMLElement>("[data-act-time]");
    const traceSummary = scenario.querySelector<HTMLElement>("[data-trace-summary]");
    const stepSearch = scenario.querySelector<HTMLElement>('[data-trace-step="search"]');
    const stepScroll = scenario.querySelector<HTMLElement>('[data-trace-step="scroll"]');
    const stepExport = scenario.querySelector<HTMLElement>('[data-trace-step="export"]');
    const navHome = stage.querySelector<HTMLElement>('[data-x-nav="home"]');
    const navProfile = stage.querySelector<HTMLElement>('[data-x-nav="profile"]');
    const posts = [...stage.querySelectorAll<HTMLElement>("[data-x-post]")];

    const setStep = (el: HTMLElement | null, state: "pending" | "running" | "done", time?: string) => {
      if (!el) return;
      el.dataset.stepState = state;
      const tEl = el.querySelector<HTMLElement>("[data-step-time]");
      if (tEl && time !== undefined) tEl.textContent = time;
    };

    // Always reset cleanly to x.com/home first
    if (homeView) homeView.hidden = false;
    if (profileView) profileView.hidden = true;
    if (dropdown) dropdown.hidden = true;
    if (caret) caret.hidden = true;
    if (searchText) searchText.textContent = zh ? "搜索" : "Search";
    if (addrText) addrText.textContent = "x.com / home";
    if (chipText) chipText.textContent = "x.com/home";
    navHome?.classList.add("is-active");
    navProfile?.classList.remove("is-active");
    if (track) track.style.transform = "translateY(0px)";
    hud?.classList.remove("is-done");
    for (const p of posts) p.classList.remove("is-captured");

    if (!resultEl || resultEl.hidden) return;

    // Live 38-second elapsed clock for long-horizon agent realism
    const startTs = Date.now();
    targetDot?.classList.add("is-spinning");
    if (actBar) actBar.dataset.phase = "running";
    if (actPhase) actPhase.textContent = zh ? "正在规划" : "Planning";
    if (actDetail) actDetail.textContent = zh ? "解析任务：定位 @elonmusk 并采集 100 推" : "Planning search & 100-post capture";
    if (actTime) actTime.textContent = "0s";
    if (traceSummary) traceSummary.textContent = zh ? "执行中 · 步骤 1 / 3" : "Running · Step 1 / 3";
    setStep(stepSearch, "running", "…");
    setStep(stepScroll, "pending", "—");
    setStep(stepExport, "pending", "—");

    for (let sec = 1; sec <= 38; sec += 1) {
      schedule(scenario, sec * 1000, () => {
        if (actTime) actTime.textContent = `${Math.min(38, Math.round((Date.now() - startTs) / 1000))}s`;
      });
    }

    // Stage 1 (1.2s → 6.8s): Move cursor to X Search box & type "@elonmusk" slowly
    schedule(scenario, 1200, () => {
      if (actPhase) actPhase.textContent = zh ? "执行工具" : "Running tool";
      if (actDetail) actDetail.textContent = zh ? "search_x · 输入 @elonmusk" : "search_x · Typing @elonmusk";
      moveGhostTo(stage, searchBox, true);
      if (caret) caret.hidden = false;
      if (searchText) searchText.textContent = "";
    });
    const query = "@elonmusk";
    for (let c = 1; c <= query.length; c += 1) {
      schedule(scenario, 1800 + c * 220, () => {
        if (searchText) searchText.textContent = query.slice(0, c);
      });
    }
    // Stage 2 (4.4s → 7.4s): Open dropdown & lock onto @elonmusk
    schedule(scenario, 4300, () => {
      if (dropdown) dropdown.hidden = false;
    });
    schedule(scenario, 5100, () => {
      moveGhostTo(stage, resultItem, true);
    });
    // Stage 3 (7.2s): Navigate to x.com/elonmusk profile & start scrolling capture
    schedule(scenario, 7200, () => {
      if (dropdown) dropdown.hidden = true;
      if (caret) caret.hidden = true;
      if (homeView) homeView.hidden = true;
      if (profileView) profileView.hidden = false;
      if (addrText) addrText.textContent = "x.com / elonmusk";
      if (chipText) chipText.textContent = "x.com/elonmusk";
      navHome?.classList.remove("is-active");
      navProfile?.classList.add("is-active");
      setStep(stepSearch, "done", "4.8s");
      setStep(stepScroll, "running", "…");
      if (traceSummary) traceSummary.textContent = zh ? "执行中 · 步骤 2 / 3" : "Running · Step 2 / 3";
      if (actDetail) actDetail.textContent = zh ? "scroll_collect · 自动滚动采集 (8 / 100)" : "scroll_collect · Scrolling (8 / 100)";
      if (hudText) hudText.textContent = zh ? "正在滚动采集 · 8 / 100 条" : "Scrolling & collecting · 8 / 100";
      if (hudPct) hudPct.textContent = "8%";
      hideGhost(stage);
    });

    // Stage 4 (9.2s → 35.5s): ~26s calm, continuous scroll through 8 detailed tweets up to 100/100
    const scrollSteps = [
      { y: -110, count: 14, postIdx: 0 },
      { y: -250, count: 28, postIdx: 1 },
      { y: -410, count: 43, postIdx: 2 },
      { y: -540, count: 58, postIdx: 3 },
      { y: -670, count: 72, postIdx: 4 },
      { y: -800, count: 86, postIdx: 5 },
      { y: -930, count: 94, postIdx: 6 },
      { y: -1040, count: 100, postIdx: 7 },
    ];
    scrollSteps.forEach((step, idx) => {
      schedule(scenario, 9200 + idx * 3400, () => {
        if (track) track.style.transform = `translateY(${step.y}px)`;
        const targetPost = posts[step.postIdx];
        if (targetPost) {
          targetPost.classList.add("is-captured");
          moveGhostTo(stage, targetPost, true);
        }
        const done = step.count >= 100;
        if (actDetail) {
          actDetail.textContent = done
            ? zh
              ? "export_csv · 去重并写入 UTF-8 BOM CSV"
              : "export_csv · Deduplicating & building CSV"
            : zh
              ? `scroll_collect · 自动滚动采集 (${step.count} / 100)`
              : `scroll_collect · Collecting (${step.count} / 100)`;
        }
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
          setStep(stepExport, "running", "…");
          if (traceSummary) traceSummary.textContent = zh ? "执行中 · 步骤 3 / 3" : "Running · Step 3 / 3";
        }
      });
    });

    // Stage 5 (37.5s): Finalize export & mark completed
    schedule(scenario, 37500, () => {
      setStep(stepExport, "done", "1.8s");
      targetDot?.classList.remove("is-spinning");
      if (actBar) actBar.dataset.phase = "completed";
      if (actPhase) actPhase.textContent = zh ? "已完成" : "Completed";
      if (actDetail) actDetail.textContent = zh ? "已采集 100 / 100 条并导出 CSV" : "Collected 100 / 100 posts & exported CSV";
      if (actTime) actTime.textContent = "38s";
      if (traceSummary) traceSummary.textContent = zh ? "已执行 3 步 · 38s" : "3 steps · 38s";
      hideGhost(stage);
    });
  }
}

function triggerDemoAnimation(scenario: HTMLElement): void {
  scenario.classList.remove("is-playing");
  void scenario.offsetWidth;
  scenario.classList.add("is-playing");
  runScenarioChoreography(scenario);
}
const zh = document.documentElement.lang.startsWith("zh");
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
