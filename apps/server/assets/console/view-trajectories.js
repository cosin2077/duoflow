import { api } from "./api.js";
import { formatOutcomeLabel, getLocale, t } from "./i18n.js";
import {
  bindAnimatedDetails,
  bindRovingListbox,
  bindTablistKeys,
  cancelDetailsAnimations,
  captureError,
  downloadJson,
  esc,
  formatCapturedError,
  formatDuration,
  formatNumber,
  formatRelativeTime,
  formatTime,
  icon,
  openConfirmDialog,
  positionTabIndicator,
  prettyJson,
  renderEmptyState,
  renderSkeletonRows,
  safeCopy,
  setButtonBusy,
  showToast,
  statusPillClass,
} from "./utils.js";

const state = {
  search: "",
  outcome: "all",
  issuesOnly: false,
  signal: "",
  selectedId: null,
  lastRenderedDocId: null,
  detailTab: "timeline", // timeline | defs | raw
  timelineFilter: "all", // all | runs | errors
  loadingId: null,
  inFlight: new Set(),
  detailCache: new Map(),
  errorCache: new Map(), // id -> { message, isNotFound }
  openDetails: new Set(),
  expandedLargeBlocks: new Set(),
  largeTextRegistry: new Map(),
  copyTextRegistry: new Map(),
  copySeq: 0,
  skeletonTimer: null,
  mobilePane: "list", // list | detail (<=960px two-step view)
  lastContainer: null,
  lastCtx: null,
};

export function resetTrajectoriesState() {
  clearTimeout(state.skeletonTimer);
  state.skeletonTimer = null;
  state.search = "";
  state.outcome = "all";
  state.issuesOnly = false;
  state.signal = "";
  state.selectedId = null;
  state.lastRenderedDocId = null;
  state.detailTab = "timeline";
  state.timelineFilter = "all";
  state.loadingId = null;
  state.inFlight.clear();
  state.detailCache.clear();
  state.errorCache.clear();
  state.openDetails.clear();
  state.expandedLargeBlocks.clear();
  state.largeTextRegistry.clear();
  state.copyTextRegistry.clear();
  state.copySeq = 0;
  state.mobilePane = "list";
}

function registerCopyText(text) {
  const key = `cp_${++state.copySeq}`;
  state.copyTextRegistry.set(key, String(text ?? ""));
  return key;
}

function rerenderActiveInspector() {
  const liveContainer = state.lastContainer;
  const liveCtx = state.lastCtx;
  if (!liveContainer?.isConnected || liveContainer.dataset.view !== "trajectories" || !liveCtx) {
    return;
  }
  renderInspectorOnly(liveContainer, liveCtx);
}

export function selectTrajectoryId(id) {
  const next = id || null;
  if (state.selectedId !== next) {
    state.selectedId = next;
    state.timelineFilter = "all";
  }
  state.mobilePane = next ? "detail" : "list";
}

export function setTrajectoryFilters({ issuesOnly, outcome, search, signal } = {}) {
  if (typeof issuesOnly === "boolean") state.issuesOnly = issuesOnly;
  if (typeof outcome === "string") {
    state.outcome = ["all", "completed", "failed", "aborted"].includes(outcome) ? outcome : "all";
  }
  if (typeof search === "string") state.search = search;
  if (typeof signal === "string") state.signal = signal;
}

export function getTrajectoryFilters() {
  return {
    search: state.search,
    outcome: state.outcome,
    issuesOnly: state.issuesOnly,
    signal: state.signal,
  };
}

export function getSelectedTrajectoryId() {
  return state.selectedId;
}

export function focusTrajectorySearch() {
  if (state.mobilePane === "detail") {
    state.mobilePane = "list";
    syncMobilePaneClass(state.lastContainer);
  }
  const input = document.getElementById("tr-search");
  if (input) {
    input.focus();
    input.select();
    return true;
  }
  return false;
}

function syncMobilePaneClass(container) {
  const splitRoot = container?.querySelector("#tr-split-root");
  if (!splitRoot) return;
  const showDetail = Boolean(state.selectedId && state.mobilePane === "detail");
  splitRoot.classList.toggle("is-mobile-detail", showDetail);
}

export function stepTrajectorySelection(delta) {
  const container = state.lastContainer;
  const ctx = state.lastCtx;
  if (!container || !ctx) return false;
  const items = filterItems(ctx.trajectories || []);
  if (items.length === 0) return false;
  const curIdx = items.findIndex((it) => it.id === state.selectedId);
  const nextIdx =
    curIdx < 0
      ? delta > 0
        ? 0
        : items.length - 1
      : (curIdx + delta + items.length) % items.length;
  const target = items[nextIdx];
  if (!target) return false;
  if (target.id === state.selectedId) return true;
  state.selectedId = target.id;
  state.timelineFilter = "all";
  state.mobilePane = "detail";
  syncMobilePaneClass(container);
  ctx.onSelectTrajectory?.(target.id);
  const listEl = container.querySelector("#tr-list-scroll");
  if (listEl) {
    const focusInList = listEl.contains(document.activeElement);
    listEl.querySelectorAll("[data-traj-id]").forEach((el) => {
      const active = el.getAttribute("data-traj-id") === target.id;
      el.classList.toggle("is-selected", active);
      el.setAttribute("aria-selected", String(active));
      el.tabIndex = active ? 0 : -1;
      if (active) {
        el.scrollIntoView({ block: "nearest" });
        if (focusInList) el.focus({ preventScroll: true });
      }
    });
  }
  selectAndLoadDetail(target.id, container, ctx);
  return true;
}

function selectAndLoadDetail(id, container, ctx) {
  clearTimeout(state.skeletonTimer);
  state.skeletonTimer = null;
  if (!id) {
    state.loadingId = null;
    renderInspectorOnly(container, ctx);
    return;
  }
  if (state.detailCache.has(id) || state.errorCache.has(id)) {
    state.loadingId = null;
    renderInspectorOnly(container, ctx);
    return;
  }
  void loadDetail(id);
}

async function loadDetail(id, force = false) {
  if (!id) return;
  if (!force && (state.detailCache.has(id) || state.errorCache.has(id))) {
    rerenderActiveInspector();
    return;
  }
  if (force) state.errorCache.delete(id);
  state.loadingId = id;
  clearTimeout(state.skeletonTimer);
  // Delay skeleton 120ms so fast cached/LAN fetches never flash shimmer
  state.skeletonTimer = setTimeout(() => {
    if (state.loadingId === id && state.selectedId === id) rerenderActiveInspector();
  }, 120);
  if (!force && state.inFlight.has(id)) return;
  state.inFlight.add(id);
  try {
    const res = await api.getTrajectory(id);
    const doc =
      res && typeof res === "object" && !Array.isArray(res)
        ? res.trajectory && typeof res.trajectory === "object" && !Array.isArray(res.trajectory)
          ? res.trajectory
          : res.format === "duoflow-trajectory-report" || Array.isArray(res.runs)
            ? res
            : null
        : null;
    if (!doc) {
      state.errorCache.set(id, {
        i18nKey: "traj.invalidData",
        message: "",
        fallbackKey: "traj.invalidData",
        isNotFound: false,
      });
      return;
    }
    state.detailCache.set(id, doc);
    state.errorCache.delete(id);
  } catch (err) {
    const isNotFound = err.status === 400 || err.status === 404;
    if (isNotFound) {
      state.errorCache.set(id, {
        i18nKey: "traj.notFoundTitle",
        message: "",
        fallbackKey: "traj.notFoundTitle",
        isNotFound: true,
      });
    } else {
      state.errorCache.set(id, {
        ...captureError(err, "error.loadFailed"),
        isNotFound: false,
      });
    }
  } finally {
    state.inFlight.delete(id);
    if (state.loadingId === id) {
      clearTimeout(state.skeletonTimer);
      state.skeletonTimer = null;
      state.loadingId = null;
    }
    if (state.selectedId === id) rerenderActiveInspector();
  }
}

function filterItems(items) {
  const q = state.search.trim().toLowerCase();
  return (items || []).filter((item) => {
    if (!item || typeof item !== "object") return false;
    const outcome = String(item.outcome || "").toLowerCase();
    if (state.outcome !== "all" && outcome !== state.outcome) {
      return false;
    }
    if (state.issuesOnly && !item.hasIssues && outcome !== "failed" && outcome !== "aborted") {
      return false;
    }
    if (state.signal && !(Array.isArray(item.signals) && item.signals.includes(state.signal))) {
      return false;
    }
    if (!q) return true;
    const haystack = [
      item.id,
      item.title,
      item.origin,
      item.model,
      item.conversationId,
      item.runId,
      ...(Array.isArray(item.signals) ? item.signals : []),
    ]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();
    return haystack.includes(q);
  });
}

export function renderTrajectoriesView(container, ctx, opts = {}) {
  state.lastContainer = container;
  state.lastCtx = ctx;

  const allItems = ctx.trajectories || [];
  const splitRoot = container.querySelector("#tr-split-root");
  const hasMounted = Boolean(splitRoot);
  if (opts.isPoll && hasMounted) {
    const wasEmpty = splitRoot.classList.contains("is-empty-dataset");
    const isEmpty = allItems.length === 0;
    splitRoot.classList.toggle("is-empty-dataset", isEmpty);
    syncMobilePaneClass(container);
    syncSignalSelect(container, allItems);
    const listEl = container.querySelector("#tr-list-scroll");
    const focusedRowId = listEl?.contains(document.activeElement)
      ? document.activeElement?.getAttribute?.("data-traj-id") || null
      : null;
    renderListOnly(container, ctx);
    if (focusedRowId && listEl) {
      listEl
        .querySelector(`[data-traj-id="${CSS.escape(focusedRowId)}"]`)
        ?.focus({ preventScroll: true });
    }
    if (wasEmpty !== isEmpty || !state.selectedId) {
      renderInspectorOnly(container, ctx);
    }
    return;
  }

  const allSignals = collectSignals(allItems);

  container.innerHTML = `
    <div class="df-split ${allItems.length === 0 ? "is-empty-dataset" : ""} ${state.selectedId && state.mobilePane === "detail" ? "is-mobile-detail" : ""}" id="tr-split-root">
      <div class="df-split-left">
        <div class="df-filter-bar">
          <div class="df-search-wrap">
            <span class="df-search-icon">${icon("search")}</span>
            <input class="df-input" id="tr-search" placeholder="${esc(t("traj.searchPlaceholder"))}" value="${esc(state.search)}" aria-label="${esc(t("traj.searchPlaceholder"))}">
            <button type="button" class="df-search-clear" id="tr-search-clear" aria-label="${esc(t("common.close"))}" style="${state.search ? "" : "display:none"}">${icon("close")}</button>
          </div>
          <div class="df-filter-chips" id="tr-filter-chips">
            ${["all", "completed", "failed", "aborted"]
              .map(
                (val) => `
              <button type="button" class="df-filter-chip ${state.outcome === val ? "is-active" : ""}" aria-pressed="${state.outcome === val}" data-outcome="${val}">
                ${esc(formatOutcomeLabel(val))}
              </button>`,
              )
              .join("")}
            <button type="button" class="df-filter-chip ${state.issuesOnly ? "is-active" : ""}" aria-pressed="${state.issuesOnly}" id="tr-issues-toggle">
              ${esc(t("traj.issuesOnly"))}
            </button>
          </div>
          <select class="df-select" id="tr-signal-select" aria-label="${esc(t("traj.allSignals"))}" style="${allSignals.length > 0 || state.signal ? "" : "display:none"}">
            ${buildSignalOptions(allSignals)}
          </select>
        </div>
        <div class="df-list-status" id="tr-list-status"></div>
        <div class="df-scroll-pane" id="tr-list-scroll" role="listbox" aria-label="${esc(t("nav.trajectories"))}"></div>
      </div>

      <div class="df-split-right" id="tr-inspector-pane"></div>
    </div>
  `;

  bindFilterChrome(container, ctx);
  renderListOnly(container, ctx);
  renderInspectorOnly(container, ctx);

  if (
    state.selectedId &&
    !state.detailCache.has(state.selectedId) &&
    !state.errorCache.has(state.selectedId)
  ) {
    void loadDetail(state.selectedId);
  }
}

function collectSignals(items) {
  const set = new Set();
  for (const item of items) {
    for (const sig of Array.isArray(item?.signals) ? item.signals : []) set.add(sig);
  }
  return [...set].sort();
}

function buildSignalOptions(signals) {
  const opts = [...signals];
  if (state.signal && !opts.includes(state.signal)) {
    opts.unshift(state.signal);
  }
  return `<option value="">${esc(t("traj.allSignals"))} (${signals.length})</option>${opts
    .map(
      (s) => `<option value="${esc(s)}" ${state.signal === s ? "selected" : ""}>${esc(s)}</option>`,
    )
    .join("")}`;
}

function syncSignalSelect(container, items) {
  const sel = container.querySelector("#tr-signal-select");
  if (!sel || document.activeElement === sel) return;
  const signals = collectSignals(items);
  sel.style.display = signals.length > 0 || state.signal ? "" : "none";
  sel.innerHTML = buildSignalOptions(signals);
}

function syncInspectorSignalPills(container) {
  container?.querySelectorAll("[data-filter-signal]").forEach((btn) => {
    const active = btn.getAttribute("data-filter-signal") === state.signal && Boolean(state.signal);
    btn.classList.toggle("is-active", active);
    btn.setAttribute("aria-pressed", String(active));
  });
}

function bindFilterChrome(container, ctx) {
  const searchEl = container.querySelector("#tr-search");
  const clearEl = container.querySelector("#tr-search-clear");
  const getCtx = () => state.lastCtx || ctx;

  const applySearch = (val) => {
    const activeCtx = getCtx();
    state.search = val;
    if (clearEl) clearEl.style.display = val ? "" : "none";
    activeCtx.onFilterChange?.();
    renderListOnly(container, activeCtx);
  };

  let composing = false;
  searchEl?.addEventListener("compositionstart", () => {
    composing = true;
  });
  searchEl?.addEventListener("compositionend", (e) => {
    composing = false;
    applySearch(e.target.value);
  });
  searchEl?.addEventListener("input", (e) => {
    if (composing) return;
    applySearch(e.target.value);
  });
  searchEl?.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      if (searchEl.value) {
        searchEl.value = "";
        applySearch("");
      } else {
        searchEl.blur();
      }
    }
  });
  clearEl?.addEventListener("click", () => {
    if (searchEl) {
      searchEl.value = "";
      searchEl.focus();
    }
    applySearch("");
  });

  container.querySelectorAll("[data-outcome]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const activeCtx = getCtx();
      state.outcome = btn.getAttribute("data-outcome");
      container.querySelectorAll("[data-outcome]").forEach((el) => {
        const active = el === btn;
        el.classList.toggle("is-active", active);
        el.setAttribute("aria-pressed", String(active));
      });
      activeCtx.onFilterChange?.();
      renderListOnly(container, activeCtx);
    });
  });

  container.querySelector("#tr-issues-toggle")?.addEventListener("click", (e) => {
    const activeCtx = getCtx();
    state.issuesOnly = !state.issuesOnly;
    e.currentTarget.classList.toggle("is-active", state.issuesOnly);
    e.currentTarget.setAttribute("aria-pressed", String(state.issuesOnly));
    activeCtx.onFilterChange?.();
    renderListOnly(container, activeCtx);
  });

  container.querySelector("#tr-signal-select")?.addEventListener("change", (e) => {
    const activeCtx = getCtx();
    state.signal = e.target.value;
    syncInspectorSignalPills(container);
    activeCtx.onFilterChange?.();
    renderListOnly(container, activeCtx);
  });
}

function resetFilters(container, ctx) {
  const activeCtx = state.lastCtx || ctx;
  state.search = "";
  state.outcome = "all";
  state.issuesOnly = false;
  state.signal = "";
  const searchEl = container.querySelector("#tr-search");
  const clearEl = container.querySelector("#tr-search-clear");
  if (searchEl) searchEl.value = "";
  if (clearEl) clearEl.style.display = "none";
  container.querySelectorAll("[data-outcome]").forEach((el) => {
    const active = el.getAttribute("data-outcome") === "all";
    el.classList.toggle("is-active", active);
    el.setAttribute("aria-pressed", String(active));
  });
  const issuesBtn = container.querySelector("#tr-issues-toggle");
  issuesBtn?.classList.remove("is-active");
  issuesBtn?.setAttribute("aria-pressed", "false");
  syncSignalSelect(container, activeCtx.trajectories || []);
  const sel = container.querySelector("#tr-signal-select");
  if (sel) sel.value = "";
  syncInspectorSignalPills(container);
  activeCtx.onFilterChange?.();
  renderListOnly(container, activeCtx);
}

function renderListOnly(container, ctx) {
  const listEl = container.querySelector("#tr-list-scroll");
  const statusEl = container.querySelector("#tr-list-status");
  if (!listEl) return;

  const locale = getLocale();
  const allItems = ctx.trajectories || [];
  const totalServer = ctx.overview?.trajectories?.total ?? allItems.length;
  const filtered = filterItems(allItems);
  const hasActiveFilter = Boolean(
    state.search.trim() || state.outcome !== "all" || state.issuesOnly || state.signal,
  );
  const selectedHiddenByFilter = Boolean(
    state.selectedId &&
      hasActiveFilter &&
      allItems.some((it) => it.id === state.selectedId) &&
      !filtered.some((it) => it.id === state.selectedId),
  );

  if (statusEl) {
    statusEl.innerHTML = `
      <span>${filtered.length} / ${totalServer}</span>
      ${
        hasActiveFilter
          ? `<button type="button" class="df-btn df-btn-ghost df-btn-sm" id="tr-reset-inline" style="padding:1px 6px;font-size:11px">${esc(t("common.resetFilters"))}</button>`
          : `<span class="mono df-desktop-hint" style="font-size:10.5px">j / k</span>`
      }
    `;
    statusEl
      .querySelector("#tr-reset-inline")
      ?.addEventListener("click", () => resetFilters(container, ctx));
  }

  const prevScroll = listEl.scrollTop;

  if (allItems.length === 0) {
    listEl.innerHTML = `<div class="df-list-quiet-empty">${esc(t("traj.emptyShort"))}</div>`;
    return;
  }

  if (filtered.length === 0) {
    listEl.innerHTML = renderEmptyState({
      iconName: "search",
      title: selectedHiddenByFilter ? t("traj.hiddenByFilters") : t("traj.filteredEmptyTitle"),
      actionHtml: `<button type="button" class="df-btn df-btn-sm" id="tr-reset-empty">${esc(t("common.resetFilters"))}</button>`,
      compact: true,
    });
    listEl
      .querySelector("#tr-reset-empty")
      ?.addEventListener("click", () => resetFilters(container, ctx));
    return;
  }

  const bannerHtml = selectedHiddenByFilter
    ? `<div class="df-list-notice">
        <span>${esc(t("traj.hiddenByFilters"))}</span>
        <button type="button" class="df-btn df-btn-ghost df-btn-sm" id="tr-reset-notice" style="padding:1px 6px;font-size:11px">${esc(t("common.resetFilters"))}</button>
      </div>`
    : "";

  listEl.innerHTML =
    bannerHtml +
    filtered
      .map((item) => {
        const signals = Array.isArray(item.signals) ? item.signals : [];
        const visibleSignals = signals.slice(0, 2);
        const overflowCount = Math.max(0, signals.length - visibleSignals.length);
        return `
    <div class="df-row is-clickable ${item.id === state.selectedId ? "is-selected" : ""}" role="option" aria-selected="${item.id === state.selectedId}" tabindex="-1" data-traj-id="${esc(item.id)}">
      <div class="df-row-main">
        <div class="df-row-title">
          <span class="df-pill ${statusPillClass(item.outcome)}">${esc(formatOutcomeLabel(item.outcome))}</span>
          <span class="truncate" title="${esc(item.title || item.id)}">${esc(item.title || item.id)}</span>
        </div>
        <div class="df-row-meta">
          <span class="truncate" style="max-width:180px" title="${esc(item.origin || "")}">${esc(item.origin || "—")}</span>
          ${item.model ? `<span class="mono truncate" style="max-width:150px" title="${esc(item.model)}">${esc(item.model)}</span>` : ""}
          ${item.totalTokens ? `<span>${formatNumber(item.totalTokens)} ${esc(t("overview.tokUnit"))}</span>` : ""}
          <span>${esc(formatRelativeTime(item.receivedAt, locale))}</span>
        </div>
        ${
          signals.length > 0
            ? `<div class="df-signal-row" title="${esc(signals.join(", "))}">
                ${visibleSignals
                  .map((s) => `<span class="df-pill df-pill-amber df-pill-capped">${esc(s)}</span>`)
                  .join("")}
                ${overflowCount > 0 ? `<span class="df-pill df-pill-amber">+${overflowCount}</span>` : ""}
              </div>`
            : ""
        }
      </div>
    </div>`;
      })
      .join("");

  listEl.scrollTop = prevScroll;
  listEl
    .querySelector("#tr-reset-notice")
    ?.addEventListener("click", () => resetFilters(container, ctx));

  bindRovingListbox(listEl, "[data-traj-id]");

  listEl.querySelectorAll("[data-traj-id]").forEach((row) => {
    const activate = () => {
      const id = row.getAttribute("data-traj-id");
      if (!id) return;
      const changed = state.selectedId !== id;
      state.selectedId = id;
      if (changed) state.timelineFilter = "all";
      state.mobilePane = "detail";
      syncMobilePaneClass(container);
      ctx.onSelectTrajectory?.(id);
      listEl.querySelectorAll("[data-traj-id]").forEach((el) => {
        const active = el === row;
        el.classList.toggle("is-selected", active);
        el.setAttribute("aria-selected", String(active));
        el.tabIndex = active ? 0 : -1;
      });
      selectAndLoadDetail(id, container, ctx);
    };
    row.addEventListener("click", activate);
    row.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        activate();
      }
    });
  });
}

function renderInspectorSkeleton() {
  return `
    <div class="df-inspector-head">
      <div class="df-inspector-head-main" style="display:flex;flex-direction:column;gap:8px">
        <div class="df-skeleton-line is-wide" style="height:16px"></div>
        <div class="df-skeleton-line is-short" style="height:10px"></div>
      </div>
    </div>
    <div class="df-inspector-stats">
      ${Array.from({ length: 7 }, () => '<div class="df-mini-stat"><div class="df-skeleton-line is-short" style="margin-bottom:6px"></div><div class="df-skeleton-line is-wide"></div></div>').join("")}
    </div>
    ${renderSkeletonRows(3)}
  `;
}

function renderMobileBackBar(title) {
  return `
    <div class="df-mobile-back-bar">
      <button type="button" class="df-btn df-btn-ghost df-btn-sm" id="tr-mobile-back">
        ${icon("arrowLeft")}
        <span>${esc(t("traj.backToList"))}</span>
      </button>
      <span class="muted truncate" style="font-size:12px">${esc(title || "")}</span>
    </div>
  `;
}

function renderInspectorOnly(container, ctx) {
  const pane = container.querySelector("#tr-inspector-pane");
  if (!pane) return;

  const allItems = ctx.trajectories || [];
  const selectedId = state.selectedId;
  const selectedItem = allItems.find((i) => i.id === selectedId) || null;
  const selectedDoc = selectedId ? state.detailCache.get(selectedId) : null;
  const cachedErr = selectedId ? state.errorCache.get(selectedId) : null;

  const bindBackBtn = () => {
    pane.querySelector("#tr-mobile-back")?.addEventListener("click", () => {
      const activeCtx = state.lastCtx || ctx;
      const items = activeCtx.trajectories || [];
      if (items.length === 0) {
        state.selectedId = null;
        state.lastRenderedDocId = null;
        state.mobilePane = "list";
        syncMobilePaneClass(container);
        activeCtx.onSelectTrajectory?.(null);
        renderListOnly(container, activeCtx);
        renderInspectorOnly(container, activeCtx);
        const searchEl = container.querySelector("#tr-search");
        if (searchEl && searchEl.offsetParent !== null) searchEl.focus();
        else document.getElementById("df-main")?.focus();
        return;
      }
      state.mobilePane = "list";
      syncMobilePaneClass(container);
      const listEl = container.querySelector("#tr-list-scroll");
      const targetRow = state.selectedId
        ? listEl?.querySelector(`[data-traj-id="${CSS.escape(state.selectedId)}"]`)
        : null;
      (targetRow || container.querySelector("#tr-search"))?.focus();
    });
  };

  if (!selectedId) {
    state.lastRenderedDocId = null;
    pane.innerHTML =
      allItems.length === 0
        ? renderEmptyState({
            iconName: "trajectories",
            title: t("traj.emptyTitle"),
            hint: t("traj.emptyHint"),
          })
        : renderEmptyState({
            iconName: "trajectories",
            title: t("traj.selectPrompt"),
          });
    return;
  }

  if (state.loadingId === selectedId && !selectedDoc && !cachedErr) {
    pane.innerHTML =
      renderMobileBackBar(selectedItem?.title || selectedId) + renderInspectorSkeleton();
    bindBackBtn();
    return;
  }

  if (cachedErr && !selectedDoc) {
    state.lastRenderedDocId = null;
    const errMsg = formatCapturedError(cachedErr);
    const isNotFound = typeof cachedErr === "object" && Boolean(cachedErr.isNotFound);
    pane.innerHTML =
      renderMobileBackBar(selectedId) +
      renderEmptyState({
        iconName: "alert",
        title: errMsg,
        hint: isNotFound ? t("traj.notFoundHint") : "",
        actionHtml: `
          <button type="button" class="df-btn df-btn-sm" id="tr-err-clear">${esc(t("common.clearSelection"))}</button>
          <button type="button" class="df-btn df-btn-sm" id="tr-err-retry">${esc(t("common.retry"))}</button>
        `,
      });
    bindBackBtn();
    pane.querySelector("#tr-err-clear")?.addEventListener("click", () => {
      const activeCtx = state.lastCtx || ctx;
      state.selectedId = null;
      state.mobilePane = "list";
      syncMobilePaneClass(container);
      activeCtx.onSelectTrajectory?.(null);
      renderListOnly(container, activeCtx);
      renderInspectorOnly(container, activeCtx);
    });
    pane.querySelector("#tr-err-retry")?.addEventListener("click", () => {
      void loadDetail(selectedId, true);
    });
    return;
  }

  if (!selectedDoc) {
    pane.innerHTML =
      renderMobileBackBar(selectedId) +
      renderEmptyState({ iconName: "alert", title: t("common.noData") });
    bindBackBtn();
    return;
  }

  const sameDoc = state.lastRenderedDocId === selectedId;
  const prevScroll = sameDoc ? pane.scrollTop : 0;
  state.lastRenderedDocId = selectedId;
  state.largeTextRegistry.clear();
  state.copyTextRegistry.clear();

  pane.innerHTML = renderDetailMarkup(selectedDoc, selectedItem, selectedId);
  pane.scrollTop = prevScroll;

  const tabsBar = pane.querySelector(".df-tabs");
  bindTablistKeys(tabsBar);
  positionTabIndicator(tabsBar, false);
  bindBackBtn();
  bindInspectorEvents(pane, ctx, selectedDoc, selectedId);
}

function renderDetailMarkup(doc, indexItem, renderedId) {
  const meta = doc.meta || {};
  const diag = doc.diagnostics || {};
  const runs = Array.isArray(doc.runs) ? doc.runs.filter((r) => r && typeof r === "object") : [];
  const totalTokens =
    diag.totalTokens ??
    indexItem?.totalTokens ??
    runs.reduce((s, r) => s + Number(r.metrics?.totalTokens || 0), 0);
  const peakInput = diag.peakInputTokens ?? indexItem?.peakInputTokens ?? 0;
  const modelCalls = diag.modelCalls ?? indexItem?.modelCalls ?? 0;
  const toolCalls = diag.toolCalls ?? indexItem?.toolCalls ?? 0;
  const toolFailures =
    diag.toolFailureCount ?? indexItem?.toolFailures ?? indexItem?.toolFailureCount ?? 0;
  const durationMs =
    diag.totalDurationMs ??
    indexItem?.durationMs ??
    runs.reduce((s, r) => s + Number(r.durationMs || 0), 0);
  const rawCacheHitVal = diag.avgCacheHitRatio ?? diag.cacheHitRate;
  const rawCacheHit =
    rawCacheHitVal !== undefined && rawCacheHitVal !== null ? Number(rawCacheHitVal) : NaN;
  const cacheRate = Number.isFinite(rawCacheHit) ? `${Math.round(rawCacheHit * 100)}%` : "—";
  const lastRunOutcome = runs.length > 0 ? runs[runs.length - 1]?.outcome : undefined;
  const outcome =
    indexItem?.outcome ||
    (doc.taskOutcome && doc.taskOutcome !== "not_evaluated" ? doc.taskOutcome : lastRunOutcome) ||
    doc.taskOutcome ||
    "unknown";
  const signals =
    Array.isArray(diag.signals) && diag.signals.length > 0
      ? diag.signals
      : Array.isArray(indexItem?.signals)
        ? indexItem.signals
        : [];
  const titleText = meta.title || indexItem?.title || renderedId;

  return `
    ${renderMobileBackBar(titleText)}
    <div class="df-inspector-head">
      <div class="df-inspector-head-main">
        <h2 class="df-inspector-title" title="${esc(titleText)}">${esc(titleText)}</h2>
        <div class="df-row-meta">
          <span class="df-pill ${statusPillClass(outcome)}">${esc(formatOutcomeLabel(outcome))}</span>
          <span class="mono">${esc(renderedId)}</span>
          ${meta.origin ? `<span>${esc(meta.origin)}</span>` : ""}
          ${meta.provider?.model ? `<span class="mono">${esc(meta.provider.model)}</span>` : ""}
          ${indexItem?.receivedAt ? `<span>${esc(formatTime(indexItem.receivedAt))}</span>` : ""}
        </div>
        ${
          signals.length > 0
            ? `<div class="df-signal-row" style="margin-top:8px">
                ${signals
                  .map((s) => {
                    const active = state.signal === s;
                    return `<button type="button" class="df-pill df-pill-amber df-pill-action ${active ? "is-active" : ""}" aria-pressed="${active}" data-filter-signal="${esc(s)}">${esc(s)}</button>`;
                  })
                  .join("")}
              </div>`
            : ""
        }
      </div>
      <div style="display:flex;gap:6px;flex-shrink:0;flex-wrap:wrap">
        <button type="button" class="df-btn df-btn-sm" id="tr-copy-id">${icon("copy")}<span>${esc(t("common.copyId"))}</span></button>
        <button type="button" class="df-btn df-btn-sm" id="tr-export">${icon("download")}<span>${esc(t("common.exportJson"))}</span></button>
        <button type="button" class="df-btn df-btn-ghost-danger df-btn-sm" id="tr-delete">${icon("trash")}<span>${esc(t("common.delete"))}</span></button>
      </div>
    </div>

    <div class="df-inspector-stats">
      <div class="df-mini-stat">
        <div class="df-mini-stat-label">${esc(t("traj.totalTokens"))}</div>
        <div class="df-mini-stat-val">${formatNumber(totalTokens)}</div>
      </div>
      <div class="df-mini-stat">
        <div class="df-mini-stat-label">${esc(t("traj.peakInput"))}</div>
        <div class="df-mini-stat-val">${formatNumber(peakInput)}</div>
      </div>
      <div class="df-mini-stat">
        <div class="df-mini-stat-label">${esc(t("traj.cacheHit"))}</div>
        <div class="df-mini-stat-val">${esc(cacheRate)}</div>
      </div>
      <div class="df-mini-stat">
        <div class="df-mini-stat-label">${esc(t("traj.modelCalls"))}</div>
        <div class="df-mini-stat-val">${formatNumber(modelCalls)}</div>
      </div>
      <div class="df-mini-stat">
        <div class="df-mini-stat-label">${esc(t("traj.toolCalls"))}</div>
        <div class="df-mini-stat-val">${formatNumber(toolCalls)}</div>
      </div>
      <div class="df-mini-stat">
        <div class="df-mini-stat-label">${esc(t("traj.toolFailures"))}</div>
        <div class="df-mini-stat-val" style="${toolFailures > 0 ? "color:var(--red-text)" : ""}">${formatNumber(toolFailures)}</div>
      </div>
      <div class="df-mini-stat">
        <div class="df-mini-stat-label">${esc(t("traj.duration"))}</div>
        <div class="df-mini-stat-val">${esc(formatDuration(durationMs))}</div>
      </div>
    </div>

    <div class="df-tabs df-tabs-sticky" role="tablist">
      <button type="button" class="df-tab ${state.detailTab === "timeline" ? "is-active" : ""}" role="tab" id="tr-tab-timeline" aria-controls="tr-detail-body" aria-selected="${state.detailTab === "timeline"}" data-dtab="timeline">${esc(t("traj.tabTimeline"))}</button>
      <button type="button" class="df-tab ${state.detailTab === "defs" ? "is-active" : ""}" role="tab" id="tr-tab-defs" aria-controls="tr-detail-body" aria-selected="${state.detailTab === "defs"}" data-dtab="defs">${esc(t("traj.tabDefs"))}</button>
      <button type="button" class="df-tab ${state.detailTab === "raw" ? "is-active" : ""}" role="tab" id="tr-tab-raw" aria-controls="tr-detail-body" aria-selected="${state.detailTab === "raw"}" data-dtab="raw">${esc(t("traj.tabRaw"))}</button>
    </div>

    <div id="tr-detail-body" role="tabpanel" aria-labelledby="tr-tab-${esc(state.detailTab)}" class="df-view-enter">
      ${renderDetailTabBody(doc, renderedId)}
    </div>
  `;
}

function renderDetailTabBody(doc, renderedId) {
  if (state.detailTab === "timeline") return renderTimelineTab(doc, renderedId);
  if (state.detailTab === "defs") return renderDefsTab(doc, renderedId);
  return renderRawTab(doc, renderedId);
}

function bindInspectorEvents(pane, ctx, selectedDoc, renderedId) {
  const tabsBar = pane.querySelector(".df-tabs");

  pane.querySelectorAll("[data-filter-signal]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const activeCtx = state.lastCtx || ctx;
      const sig = btn.getAttribute("data-filter-signal") || "";
      state.signal = state.signal === sig ? "" : sig;
      const container = state.lastContainer;
      if (container) {
        syncSignalSelect(container, activeCtx.trajectories || []);
        const sel = container.querySelector("#tr-signal-select");
        if (sel) sel.value = state.signal;
        syncInspectorSignalPills(container);
        activeCtx.onFilterChange?.();
        renderListOnly(container, activeCtx);
      }
    });
  });

  pane.querySelectorAll("[data-dtab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const nextTab = btn.getAttribute("data-dtab");
      if (state.detailTab === nextTab) return;
      state.detailTab = nextTab;
      pane.querySelectorAll("[data-dtab]").forEach((el) => {
        const active = el === btn;
        el.classList.toggle("is-active", active);
        el.setAttribute("aria-selected", String(active));
        el.tabIndex = active ? 0 : -1;
      });
      const bodyEl = pane.querySelector("#tr-detail-body");
      if (bodyEl) bodyEl.setAttribute("aria-labelledby", `tr-tab-${nextTab}`);
      positionTabIndicator(tabsBar, true);
      swapDetailBody(pane, selectedDoc, renderedId);
    });
  });

  pane.querySelector("#tr-copy-id")?.addEventListener("click", async (e) => {
    await safeCopy(renderedId || "", e.currentTarget);
  });

  pane.querySelector("#tr-export")?.addEventListener("click", () => {
    downloadJson(`${renderedId}.json`, selectedDoc);
  });

  pane.querySelector("#tr-delete")?.addEventListener("click", async (e) => {
    const btn = e.currentTarget;
    const targetId = renderedId;
    if (!targetId || btn.disabled) return;
    const ok = await openConfirmDialog({
      title: t("traj.deleteTitle"),
      description: t("traj.deleteConfirm"),
      confirmLabel: t("common.delete"),
      destructive: true,
    });
    if (!ok) return;
    const preCtx = state.lastCtx || ctx;
    const preFiltered = filterItems(preCtx.trajectories || []);
    const prevIdx = Math.max(
      0,
      preFiltered.findIndex((item) => item.id === targetId),
    );
    setButtonBusy(btn, true, t("common.deleting"));
    try {
      await api.deleteTrajectory(targetId);
      const liveCtx = state.lastCtx || ctx;
      state.detailCache.delete(targetId);
      state.errorCache.delete(targetId);
      if (state.selectedId === targetId) {
        state.selectedId = null;
        state.lastRenderedDocId = null;
        state.mobilePane = "list";
        syncMobilePaneClass(state.lastContainer);
        liveCtx.onSelectTrajectory?.(null);
      }
      liveCtx.removeTrajectoryLocally?.(targetId);
      if (state.lastContainer?.isConnected && state.lastContainer.dataset.view === "trajectories") {
        const remaining = liveCtx.trajectories || [];
        const splitRoot = state.lastContainer.querySelector("#tr-split-root");
        if (splitRoot) {
          splitRoot.classList.toggle("is-empty-dataset", remaining.length === 0);
        }
        syncSignalSelect(state.lastContainer, remaining);
        renderListOnly(state.lastContainer, liveCtx);
        renderInspectorOnly(state.lastContainer, liveCtx);
        const rows = Array.from(state.lastContainer.querySelectorAll("[data-traj-id]"));
        const targetRow = rows.length > 0 ? rows[Math.min(prevIdx, rows.length - 1)] : null;
        const resetBtn = state.lastContainer.querySelector("#tr-reset-empty");
        const searchEl = state.lastContainer.querySelector("#tr-search");
        if (targetRow) {
          targetRow.focus();
        } else if (resetBtn && resetBtn.offsetParent !== null) {
          resetBtn.focus();
        } else if (searchEl && searchEl.offsetParent !== null) {
          searchEl.focus();
        } else {
          document.getElementById("df-main")?.focus();
        }
      }
      showToast(t("traj.toastDeleted"), "success");
      await liveCtx.reloadTrajectories();
    } catch (err) {
      if (btn.isConnected) setButtonBusy(btn, false);
      if (err?.status === 401) return;
      showToast(err.message || t("error.deleteFailed"), "error");
    }
  });

  bindTabBodyEvents(pane, selectedDoc, renderedId);
}

function swapDetailBody(pane, selectedDoc, renderedId, opts = {}) {
  const bodyEl = pane.querySelector("#tr-detail-body");
  if (!bodyEl) return;
  state.largeTextRegistry.clear();
  state.copyTextRegistry.clear();
  bodyEl.classList.remove("df-view-enter");
  bodyEl.innerHTML = renderDetailTabBody(selectedDoc, renderedId);
  void bodyEl.offsetWidth;
  bodyEl.classList.add("df-view-enter");
  bindTabBodyEvents(pane, selectedDoc, renderedId);
  const tabsBar = pane.querySelector(".df-tabs-sticky");
  const backBar = pane.querySelector(".df-mobile-back-bar");
  const stickyOffset =
    backBar && getComputedStyle(backBar).display !== "none" ? backBar.offsetHeight : 0;
  if (tabsBar && pane.scrollTop > tabsBar.offsetTop - stickyOffset) {
    pane.scrollTop = Math.max(0, tabsBar.offsetTop - stickyOffset);
  }
  if (opts.restoreFocusSel) {
    pane.querySelector(opts.restoreFocusSel)?.focus({ preventScroll: true });
  }
}

function bindTabBodyEvents(pane, selectedDoc, renderedId) {
  bindAnimatedDetails(pane);

  pane.querySelectorAll("details[data-detail-key]").forEach((det) => {
    det.addEventListener("toggle", () => {
      const key = det.getAttribute("data-detail-key");
      if (!key) return;
      if (det.open) state.openDetails.add(key);
      else state.openDetails.delete(key);
      syncExpandAllLabel(pane);
    });
  });

  pane.querySelectorAll("[data-tl-filter]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const next = btn.getAttribute("data-tl-filter");
      if (state.timelineFilter === next) return;
      state.timelineFilter = next;
      swapDetailBody(pane, selectedDoc, renderedId, {
        restoreFocusSel: `[data-tl-filter="${CSS.escape(next)}"]`,
      });
    });
  });

  pane.querySelector("#tr-tl-reset")?.addEventListener("click", () => {
    state.timelineFilter = "all";
    swapDetailBody(pane, selectedDoc, renderedId, {
      restoreFocusSel: '[data-tl-filter="all"]',
    });
  });

  pane.querySelector("#tr-expand-all")?.addEventListener("click", () => {
    cancelDetailsAnimations(pane);
    const details = pane.querySelectorAll("details[data-detail-key]");
    const anyClosed = Array.from(details).some((d) => !d.open);
    details.forEach((d) => {
      d.open = anyClosed;
      const key = d.getAttribute("data-detail-key");
      if (key) {
        if (anyClosed) state.openDetails.add(key);
        else state.openDetails.delete(key);
      }
    });
    syncExpandAllLabel(pane);
  });

  pane.querySelectorAll("[data-copy-key]").forEach((btn) => {
    btn.addEventListener("click", async (e) => {
      e.stopPropagation();
      const key = btn.getAttribute("data-copy-key") || "";
      const raw = state.copyTextRegistry.get(key) ?? "";
      await safeCopy(raw, btn);
    });
  });

  pane.querySelectorAll("[data-expand-large]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const key = btn.getAttribute("data-expand-large");
      if (!key) return;
      state.expandedLargeBlocks.add(key);
      const fullText = state.largeTextRegistry.get(key);
      state.largeTextRegistry.delete(key);
      const wrap = btn.closest("[data-large-wrap]");
      if (wrap && typeof fullText === "string") {
        const pre = document.createElement("pre");
        pre.className = wrap.dataset.preClass || "df-pre";
        pre.tabIndex = 0;
        pre.textContent = fullText;
        wrap.replaceChildren(pre);
        pre.focus({ preventScroll: true });
      } else {
        swapDetailBody(pane, selectedDoc, renderedId);
      }
    });
  });

  pane.querySelector("#tr-copy-raw")?.addEventListener("click", async (e) => {
    await safeCopy(prettyJson(selectedDoc), e.currentTarget);
  });

  pane.querySelector("#tr-download-raw")?.addEventListener("click", () => {
    downloadJson(`${renderedId}.json`, selectedDoc);
  });

  syncExpandAllLabel(pane);
}

function syncExpandAllLabel(pane) {
  const btn = pane.querySelector("#tr-expand-all");
  if (!btn) return;
  const details = pane.querySelectorAll("details[data-detail-key]");
  if (details.length === 0) {
    btn.style.display = "none";
    return;
  }
  btn.style.display = "";
  const anyClosed = Array.from(details).some((d) => !d.open);
  btn.textContent = anyClosed ? t("common.expandAll") : t("common.collapseAll");
}

function renderTruncatablePre(
  text,
  blockKey,
  limit = 4000,
  preClass = "df-pre",
  expandLabel = t("common.showFull"),
) {
  if (text.length <= limit || state.expandedLargeBlocks.has(blockKey)) {
    return `<pre class="${preClass}">${esc(text)}</pre>`;
  }
  state.largeTextRegistry.set(blockKey, text);
  const preview = `${text.slice(0, limit)}\n… (+${formatNumber(text.length - limit)} ${t("traj.charsUnit")})`;
  return `
    <div data-large-wrap="${esc(blockKey)}" data-pre-class="${esc(preClass)}">
      <pre class="${preClass}">${esc(preview)}</pre>
      <button type="button" class="df-btn df-btn-ghost df-btn-sm" data-expand-large="${esc(blockKey)}" style="margin-top:6px">
        ${esc(expandLabel)} (${formatNumber(text.length)} ${esc(t("traj.charsUnit"))})
      </button>
    </div>
  `;
}

function isToolCallError(tc) {
  const status = String(tc?.status || "").toLowerCase();
  const resultObj = tc?.result && typeof tc.result === "object" ? tc.result : null;
  return (
    tc?.ok === false ||
    status === "failed" ||
    status === "error" ||
    status === "uncertain" ||
    resultObj?.ok === false ||
    Boolean(tc?.error) ||
    (Array.isArray(tc?.errors) && tc.errors.length > 0)
  );
}

function getToolCallErrorValue(tc) {
  if (tc?.error) return tc.error;
  if (Array.isArray(tc?.errors) && tc.errors.length > 0) {
    return tc.errors.length === 1 ? tc.errors[0] : tc.errors;
  }
  if (tc?.result && typeof tc.result === "object" && tc.result.ok === false && tc.result.error) {
    return tc.result.error;
  }
  return null;
}

function isModelCallError(c) {
  const status = String(c?.status || "").toLowerCase();
  return (
    status === "error" || status === "failed" || (Array.isArray(c?.errors) && c.errors.length > 0)
  );
}

function resolveUsageTokens(usage) {
  if (!usage || typeof usage !== "object") return null;
  const total = usage.totalTokens ?? usage.total_tokens;
  if (typeof total === "number" && Number.isFinite(total)) return total;
  const input = Number(usage.inputTokens ?? usage.prompt_tokens ?? 0);
  const output = Number(usage.outputTokens ?? usage.completion_tokens ?? 0);
  const sum = input + output;
  return sum > 0 ? sum : null;
}

function renderTimelineTab(doc, renderedId) {
  const rawMessages = Array.isArray(doc.messages)
    ? doc.messages
    : Array.isArray(doc.conversation?.messages)
      ? doc.conversation.messages
      : [];
  const messages = rawMessages.filter((m) => m && typeof m === "object");
  const runs = Array.isArray(doc.runs) ? doc.runs.filter((r) => r && typeof r === "object") : [];
  const docKey = renderedId || "doc";

  const toolbarHtml =
    messages.length > 0 || runs.length > 0
      ? `
      <div class="df-timeline-toolbar">
        <div class="df-filter-chips">
          ${[
            ["all", t("traj.filterAll")],
            ["runs", t("traj.filterRuns")],
            ["errors", t("traj.filterErrors")],
          ]
            .map(
              ([val, label]) => `
            <button type="button" class="df-filter-chip ${state.timelineFilter === val ? "is-active" : ""}" aria-pressed="${state.timelineFilter === val}" data-tl-filter="${val}">
              ${esc(label)}
            </button>`,
            )
            .join("")}
        </div>
        <button type="button" class="df-btn df-btn-ghost df-btn-sm" id="tr-expand-all">
          ${esc(t("common.expandAll"))}
        </button>
      </div>`
      : "";

  const contentParts = [];

  if (state.timelineFilter === "all" && messages.length > 0) {
    if (runs.length > 0) {
      contentParts.push(
        `<div class="df-timeline-section-label"><span>${esc(t("traj.conversationSection"))}</span><span class="df-nav-badge">${messages.length}</span></div>`,
      );
    }
    for (let i = 0; i < messages.length; i += 1) {
      const m = messages[i];
      const role = m.role || "message";
      const pillCls =
        role === "user"
          ? "df-pill-accent"
          : role === "assistant"
            ? "df-pill-green"
            : "df-pill-blue";
      const contentText = (
        typeof m.content === "string" ? m.content : m.content ? prettyJson(m.content) : ""
      ).trim();
      const reasonKey = `${docKey}:msg:${i}:reason`;
      const emptyLabel =
        role === "assistant" && !contentText
          ? t("traj.emptyAssistantToolTurn")
          : t("traj.emptyContent");
      const msgCopyKey = contentText ? registerCopyText(contentText) : "";
      const msgTime = m.createdAt ?? m.timestamp;
      contentParts.push(`
        <div class="df-msg-card">
          <div class="df-msg-head">
            <span class="df-pill ${pillCls}">${esc(role)}</span>
            <span class="muted mono">#${i + 1}</span>
            ${m.runOutcome ? `<span class="df-pill ${statusPillClass(m.runOutcome)}">${esc(formatOutcomeLabel(m.runOutcome))}</span>` : ""}
            <div style="margin-left:auto;display:flex;align-items:center;gap:6px">
              ${msgTime ? `<span class="muted">${esc(formatTime(msgTime))}</span>` : ""}
              ${msgCopyKey ? `<button type="button" class="df-btn df-btn-ghost df-btn-sm df-btn-icon" data-copy-key="${esc(msgCopyKey)}" aria-label="${esc(t("common.copy"))}" title="${esc(t("common.copy"))}">${icon("copy")}</button>` : ""}
            </div>
          </div>
          <div class="df-msg-body">
            <div class="df-msg-text ${!contentText ? "muted" : ""}">${esc(contentText || emptyLabel)}</div>
            ${
              m.traceError
                ? `<div class="df-tool-section-head" style="color:var(--red-text);margin-top:6px"><span>${esc(t("traj.errorLabel"))}</span></div>
                   ${renderTruncatablePre(typeof m.traceError === "string" ? m.traceError : prettyJson(m.traceError), `${docKey}:msg:${i}:err`)}`
                : ""
            }
            ${
              m.reasoning
                ? `<details class="df-details" data-detail-key="${esc(reasonKey)}" ${state.openDetails.has(reasonKey) ? "open" : ""}>
                    <summary>${icon("chevron")}<span>${esc(t("traj.reasoning"))} (${formatNumber(String(m.reasoning).length)} ${esc(t("traj.charsUnit"))})</span></summary>
                    <div class="df-details-body">${renderTruncatablePre(String(m.reasoning).trim(), `${reasonKey}:pre`)}</div>
                  </details>`
                : ""
            }
          </div>
        </div>
      `);
    }
  }

  const runParts = [];
  for (let rIdx = 0; rIdx < runs.length; rIdx += 1) {
    const run = runs[rIdx];
    const allTools = Array.isArray(run.tools)
      ? run.tools
          .map((tc, origIdx) => ({ tc, origIdx }))
          .filter((entry) => entry.tc && typeof entry.tc === "object")
      : [];
    const allCalls = Array.isArray(run.calls)
      ? run.calls.filter((c) => c && typeof c === "object")
      : [];
    const runErrors = Array.isArray(run.errors) ? run.errors : [];
    const tools =
      state.timelineFilter === "errors"
        ? allTools.filter(({ tc }) => isToolCallError(tc))
        : allTools;
    const calls =
      state.timelineFilter === "errors" ? allCalls.filter((c) => isModelCallError(c)) : allCalls;
    const isRunErr =
      ["failed", "aborted"].includes(String(run.outcome || "").toLowerCase()) ||
      runErrors.length > 0;
    if (
      state.timelineFilter === "errors" &&
      tools.length === 0 &&
      calls.length === 0 &&
      !isRunErr
    ) {
      continue;
    }

    const runId = run.runId || `run-${rIdx + 1}`;
    const promptCopyKey = run.input?.prompt ? registerCopyText(String(run.input.prompt)) : "";
    const toolsMeta =
      state.timelineFilter === "errors"
        ? `${tools.length} ${esc(t("traj.errOfTools"))} ${allTools.length} ${esc(t("traj.toolsShort"))}`
        : `${allTools.length} ${esc(t("traj.toolsShort"))}`;
    runParts.push(`
      <div class="df-msg-card">
        <div class="df-msg-head">
          <span class="df-pill ${statusPillClass(run.outcome)}">${esc(formatOutcomeLabel(run.outcome || "run"))}</span>
          <span class="mono" style="font-weight:600">${esc(t("traj.runLabel"))} #${rIdx + 1} · ${esc(runId)}</span>
          <span class="muted" style="margin-left:auto">
            ${allCalls.length} ${esc(t("traj.modelShort"))} · ${toolsMeta} · ${esc(formatDuration(run.durationMs))}
          </span>
        </div>
        <div class="df-msg-body">
          ${
            run.input?.prompt
              ? `<div class="df-prompt-box">
                  <div class="df-msg-text"><strong>${esc(t("traj.promptLabel"))}:</strong> ${esc(String(run.input.prompt).trim())}</div>
                  <button type="button" class="df-btn df-btn-ghost df-btn-sm df-btn-icon" data-copy-key="${esc(promptCopyKey)}" aria-label="${esc(t("common.copy"))}" title="${esc(t("common.copy"))}">${icon("copy")}</button>
                </div>`
              : ""
          }
          ${
            runErrors.length > 0
              ? `<div class="df-tool-section-head" style="color:var(--red-text);margin-bottom:4px"><span>${esc(t("traj.errorLabel"))} (${runErrors.length})</span></div>
                 ${renderTruncatablePre(prettyJson(runErrors), `${docKey}:run:${rIdx}:errors`)}`
              : ""
          }
          ${
            calls.length > 0
              ? calls
                  .map((c, cIdx) => {
                    const callKey = `${docKey}:run:${rIdx}:call:${c.ordinal ?? cIdx}`;
                    const usage = c.response?.usage || c.usage || {};
                    const tok = resolveUsageTokens(usage);
                    const callErr = isModelCallError(c);
                    const callJson = prettyJson({
                      status: c.status,
                      finishReason: c.response?.finishReason || undefined,
                      usage: Object.keys(usage).length > 0 ? usage : undefined,
                      toolCalls:
                        Array.isArray(c.response?.toolCalls) && c.response.toolCalls.length > 0
                          ? c.response.toolCalls.map((tc) => tc.name || tc.function?.name || tc)
                          : undefined,
                      textPreview:
                        typeof c.response?.text === "string" && c.response.text
                          ? c.response.text.slice(0, 800)
                          : undefined,
                      reasoningPreview:
                        typeof c.response?.reasoning === "string" && c.response.reasoning
                          ? c.response.reasoning.slice(0, 800)
                          : undefined,
                      errors: Array.isArray(c.errors) && c.errors.length > 0 ? c.errors : undefined,
                    });
                    return `
                      <details class="df-details" data-detail-key="${esc(callKey)}" ${state.openDetails.has(callKey) ? "open" : ""}>
                        <summary>
                          ${icon("chevron")}
                          <span class="df-pill ${callErr ? "df-pill-red" : "df-pill-blue"}">LLM #${esc(c.ordinal ?? cIdx + 1)}</span>
                          <span class="mono truncate">${esc(c.model || "model")}</span>
                          <span class="muted" style="margin-left:auto;flex-shrink:0">
                            ${tok ? `${formatNumber(tok)} ${esc(t("overview.tokUnit"))} · ` : ""}${esc(formatDuration(c.durationMs))}
                          </span>
                        </summary>
                        <div class="df-details-body">
                          ${renderTruncatablePre(callJson, `${callKey}:pre`)}
                        </div>
                      </details>
                    `;
                  })
                  .join("")
              : ""
          }
          ${
            tools.length === 0
              ? state.timelineFilter === "errors"
                ? ""
                : `<div class="muted" style="font-size:12px;margin-top:4px">${esc(t("traj.noTools"))}</div>`
              : tools
                  .map(({ tc, origIdx }) => {
                    const toolKey = `${docKey}:run:${rIdx}:tool:${origIdx}`;
                    const isErr = isToolCallError(tc);
                    const argsVal = tc.arguments ?? tc.args ?? tc.input ?? {};
                    const argsStr = prettyJson(argsVal);
                    const resultVal = tc.result ?? tc.output;
                    const resultStr =
                      resultVal !== undefined && resultVal !== null ? prettyJson(resultVal) : "";
                    const errVal = getToolCallErrorValue(tc);
                    const errStr = errVal ? prettyJson(errVal) : "";
                    const fullCopy = prettyJson({
                      args: argsVal,
                      result: resultVal,
                      error: errVal || undefined,
                    });
                    const argsCopyKey = registerCopyText(argsStr);
                    const fullCopyKey = registerCopyText(fullCopy);
                    const errCopyKey = errStr ? registerCopyText(errStr) : "";
                    const resCopyKey = resultStr ? registerCopyText(resultStr) : "";
                    return `
                    <details class="df-details" data-detail-key="${esc(toolKey)}" ${state.openDetails.has(toolKey) ? "open" : ""}>
                      <summary>
                        ${icon("chevron")}
                        <span class="df-pill ${isErr ? "df-pill-red" : "df-pill-green"}">${isErr ? "ERR" : "OK"}</span>
                        <span class="mono truncate">${esc(tc.name || tc.toolName || "tool")}</span>
                        <span class="muted" style="margin-left:auto;flex-shrink:0">${esc(formatDuration(tc.durationMs))}</span>
                      </summary>
                      <div class="df-details-body">
                        <div class="df-tool-section-head">
                          <span>${esc(t("traj.argsLabel"))}</span>
                          <div style="display:flex;gap:4px">
                            <button type="button" class="df-btn df-btn-ghost df-btn-sm" data-copy-key="${esc(argsCopyKey)}" style="padding:2px 7px;font-size:11px">${icon("copy")}<span>${esc(t("common.copy"))}</span></button>
                            <button type="button" class="df-btn df-btn-ghost df-btn-sm" data-copy-key="${esc(fullCopyKey)}" style="padding:2px 7px;font-size:11px">${esc(t("traj.copyAll"))}</button>
                          </div>
                        </div>
                        ${renderTruncatablePre(argsStr, `${toolKey}:args`)}
                        ${
                          errStr
                            ? `<div class="df-tool-section-head" style="color:var(--red-text);margin-top:8px">
                                <span>${esc(t("traj.errorLabel"))}</span>
                                <button type="button" class="df-btn df-btn-ghost df-btn-sm" data-copy-key="${esc(errCopyKey)}" style="padding:2px 7px;font-size:11px">${icon("copy")}<span>${esc(t("common.copy"))}</span></button>
                              </div>
                              ${renderTruncatablePre(errStr, `${toolKey}:err`)}`
                            : ""
                        }
                        ${
                          resultStr
                            ? `<div class="df-tool-section-head" style="margin-top:8px">
                                <span>${esc(t("traj.resultLabel"))}</span>
                                <button type="button" class="df-btn df-btn-ghost df-btn-sm" data-copy-key="${esc(resCopyKey)}" style="padding:2px 7px;font-size:11px">${icon("copy")}<span>${esc(t("common.copy"))}</span></button>
                              </div>
                              ${renderTruncatablePre(resultStr, `${toolKey}:res`)}`
                            : ""
                        }
                      </div>
                    </details>`;
                  })
                  .join("")
          }
        </div>
      </div>
    `);
  }

  if (runParts.length > 0) {
    if (state.timelineFilter === "all" && messages.length > 0) {
      contentParts.push(
        `<div class="df-timeline-section-label"><span>${esc(t("traj.runsSection"))}</span><span class="df-nav-badge">${runParts.length}</span></div>`,
      );
    }
    contentParts.push(...runParts);
  }

  if (contentParts.length === 0) {
    const emptyTitle =
      state.timelineFilter === "errors"
        ? t("traj.emptyErrors")
        : state.timelineFilter === "runs"
          ? t("traj.emptyRuns")
          : t("traj.emptyTimeline");
    const resetAction =
      state.timelineFilter !== "all"
        ? `<button type="button" class="df-btn df-btn-sm" id="tr-tl-reset">${esc(t("traj.showAllEvents"))}</button>`
        : "";
    return `<div class="df-timeline">${toolbarHtml}${renderEmptyState({ title: emptyTitle, actionHtml: resetAction, compact: true })}</div>`;
  }

  return `<div class="df-timeline">${toolbarHtml}${contentParts.join("")}</div>`;
}

function renderDefsTab(doc, renderedId) {
  const defs = doc.contextDefinitions;
  if (!defs || typeof defs !== "object") {
    return renderEmptyState({
      iconName: "docs",
      title: t("traj.legacyDefsEmpty"),
      compact: true,
    });
  }
  const docKey = renderedId || "doc";
  const promptEntries = Object.entries(defs.systemPrompts || {});
  const toolSetEntries = Object.entries(defs.toolDefinitions || defs.toolSets || {});

  return `
    <div class="df-timeline">
      ${
        promptEntries.length + toolSetEntries.length > 0
          ? `<div style="display:flex;justify-content:flex-end">
              <button type="button" class="df-btn df-btn-ghost df-btn-sm" id="tr-expand-all">${esc(t("common.expandAll"))}</button>
            </div>`
          : ""
      }
      <div class="df-msg-card">
        <div class="df-msg-head">
          <strong>${esc(t("traj.systemPrompts"))}</strong>
          <span class="df-nav-badge">${promptEntries.length}</span>
        </div>
        <div class="df-msg-body">
          ${
            promptEntries.length === 0
              ? `<div class="muted" style="font-size:12px">${esc(t("common.noData"))}</div>`
              : promptEntries
                  .map(([key, val], idx) => {
                    const text = typeof val === "string" ? val : prettyJson(val);
                    const detKey = `${docKey}:defs:prompt:${idx}`;
                    return `
                      <details class="df-details" data-detail-key="${esc(detKey)}" ${state.openDetails.has(detKey) ? "open" : ""}>
                        <summary>
                          ${icon("chevron")}
                          <span class="mono truncate">${esc(key)}</span>
                          <span class="muted" style="margin-left:auto;flex-shrink:0">${formatNumber(text.length)} ${esc(t("traj.charsUnit"))}</span>
                        </summary>
                        <div class="df-details-body">
                          ${renderTruncatablePre(text, `${detKey}:pre`, 6000)}
                        </div>
                      </details>`;
                  })
                  .join("")
          }
        </div>
      </div>
      <div class="df-msg-card">
        <div class="df-msg-head">
          <strong>${esc(t("traj.toolSets"))}</strong>
          <span class="df-nav-badge">${toolSetEntries.length}</span>
        </div>
        <div class="df-msg-body">
          ${
            toolSetEntries.length === 0
              ? `<div class="muted" style="font-size:12px">${esc(t("common.noData"))}</div>`
              : toolSetEntries
                  .map(([key, val], idx) => {
                    const text = prettyJson(val);
                    const count = Array.isArray(val) ? val.length : null;
                    const detKey = `${docKey}:defs:toolset:${idx}`;
                    return `
                      <details class="df-details" data-detail-key="${esc(detKey)}" ${state.openDetails.has(detKey) ? "open" : ""}>
                        <summary>
                          ${icon("chevron")}
                          <span class="mono truncate">${esc(key)}</span>
                          <span class="muted" style="margin-left:auto;flex-shrink:0">${count !== null ? `${count} ${esc(t("traj.toolsCountUnit"))} · ` : ""}${formatNumber(text.length)} ${esc(t("traj.charsUnit"))}</span>
                        </summary>
                        <div class="df-details-body">
                          ${renderTruncatablePre(text, `${detKey}:pre`, 6000, "df-pre", t("traj.showFullRawJson"))}
                        </div>
                      </details>`;
                  })
                  .join("")
          }
        </div>
      </div>
    </div>
  `;
}

function renderRawTab(doc, renderedId) {
  const fullJson = prettyJson(doc);
  const rawKey = `${renderedId || "doc"}:raw:json`;
  return `
    <div class="df-timeline">
      <div style="display:flex;justify-content:flex-end;gap:6px;flex-wrap:wrap">
        <button type="button" class="df-btn df-btn-sm" id="tr-copy-raw">${icon("copy")}<span>${esc(t("common.copy"))} JSON</span></button>
        <button type="button" class="df-btn df-btn-sm" id="tr-download-raw">${icon("download")}<span>${esc(t("common.exportJson"))}</span></button>
      </div>
      ${renderTruncatablePre(fullJson, rawKey, 20000, "df-pre df-pre-unbounded", t("traj.showFullRawJson"))}
    </div>
  `;
}
