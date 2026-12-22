import { api } from "./api.js";
import { formatOutcomeLabel, getLocale, t } from "./i18n.js";
import {
  bindAnimatedDetails,
  cancelDetailsAnimations,
  copyText,
  downloadJson,
  esc,
  flashCopied,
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
  detailCache: new Map(),
  errorCache: new Map(),
  openDetails: new Set(),
  expandedLargeBlocks: new Set(),
  skeletonTimer: null,
  lastContainer: null,
  lastCtx: null,
};

export function selectTrajectoryId(id) {
  state.selectedId = id || null;
}

export function setTrajectoryFilters({ issuesOnly, outcome, search, signal } = {}) {
  if (typeof issuesOnly === "boolean") state.issuesOnly = issuesOnly;
  if (typeof outcome === "string" && ["all", "completed", "failed", "aborted"].includes(outcome)) {
    state.outcome = outcome;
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
  const input = document.getElementById("tr-search");
  if (input) {
    input.focus();
    input.select();
    return true;
  }
  return false;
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
  state.selectedId = target.id;
  ctx.onSelectTrajectory?.(target.id);
  // In-place selection toggle (no full list DOM rebuild!)
  const listEl = container.querySelector("#tr-list-scroll");
  if (listEl) {
    listEl.querySelectorAll("[data-traj-id]").forEach((el) => {
      const active = el.getAttribute("data-traj-id") === target.id;
      el.classList.toggle("is-selected", active);
      el.setAttribute("aria-selected", String(active));
      if (active) el.scrollIntoView({ block: "nearest" });
    });
  }
  selectAndLoadDetail(target.id, container, ctx);
  return true;
}

function selectAndLoadDetail(id, container, ctx) {
  if (!id) {
    renderInspectorOnly(container, ctx);
    return;
  }
  if (state.detailCache.has(id) || state.errorCache.has(id)) {
    renderInspectorOnly(container, ctx);
    return;
  }
  void loadDetail(id, () => {
    if (state.lastContainer === container && container.isConnected) {
      renderInspectorOnly(container, ctx);
    }
  });
}

async function loadDetail(id, onReady, force = false) {
  if (!id) return;
  if (!force && (state.detailCache.has(id) || state.errorCache.has(id))) {
    onReady();
    return;
  }
  if (force) state.errorCache.delete(id);
  state.loadingId = id;
  clearTimeout(state.skeletonTimer);
  // Delay skeleton 120ms so fast cached/LAN fetches never flash shimmer
  state.skeletonTimer = setTimeout(() => {
    if (state.loadingId === id) onReady();
  }, 120);
  try {
    const res = await api.getTrajectory(id);
    state.detailCache.set(id, res.trajectory);
    state.errorCache.delete(id);
  } catch (err) {
    const friendly =
      err.status === 400 || err.status === 404
        ? t("traj.notFoundTitle")
        : err.message || "Failed to load trajectory";
    state.errorCache.set(id, friendly);
  } finally {
    clearTimeout(state.skeletonTimer);
    if (state.loadingId === id) state.loadingId = null;
    onReady();
  }
}

function filterItems(items) {
  const q = state.search.trim().toLowerCase();
  return (items || []).filter((item) => {
    if (state.outcome !== "all" && String(item.outcome || "").toLowerCase() !== state.outcome) {
      return false;
    }
    if (state.issuesOnly && !item.hasIssues && item.outcome !== "failed") {
      return false;
    }
    if (state.signal && !(item.signals || []).includes(state.signal)) {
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
      ...(item.signals || []),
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

  const hasMounted = Boolean(container.querySelector("#tr-split-root"));
  if (opts.isPoll && hasMounted) {
    syncSignalSelect(container, ctx.trajectories || []);
    const listEl = container.querySelector("#tr-list-scroll");
    // Preserve keyboard focus if user is currently focused on a list row
    if (!listEl?.contains(document.activeElement)) {
      renderListOnly(container, ctx);
    }
    return;
  }

  const allItems = ctx.trajectories || [];
  const allSignals = collectSignals(allItems);

  container.innerHTML = `
    <div class="df-split ${allItems.length === 0 ? "is-empty-dataset" : ""}" id="tr-split-root">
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
          <select class="df-select" id="tr-signal-select" aria-label="Filter by diagnostic signal" style="${allSignals.length > 0 ? "" : "display:none"}">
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
    void loadDetail(state.selectedId, () => {
      if (state.lastContainer === container && container.isConnected) {
        renderInspectorOnly(container, ctx);
      }
    });
  }
}

function collectSignals(items) {
  const set = new Set();
  for (const item of items) {
    for (const sig of item.signals || []) set.add(sig);
  }
  return [...set].sort();
}

function buildSignalOptions(signals) {
  return `<option value="">${esc(t("traj.allSignals"))} (${signals.length})</option>${signals
    .map(
      (s) => `<option value="${esc(s)}" ${state.signal === s ? "selected" : ""}>${esc(s)}</option>`,
    )
    .join("")}`;
}

function syncSignalSelect(container, items) {
  const sel = container.querySelector("#tr-signal-select");
  if (!sel || document.activeElement === sel) return;
  const signals = collectSignals(items);
  sel.style.display = signals.length > 0 ? "" : "none";
  sel.innerHTML = buildSignalOptions(signals);
}

function bindFilterChrome(container, ctx) {
  const searchEl = container.querySelector("#tr-search");
  const clearEl = container.querySelector("#tr-search-clear");

  const applySearch = (val) => {
    state.search = val;
    if (clearEl) clearEl.style.display = val ? "" : "none";
    ctx.onFilterChange?.();
    renderListOnly(container, ctx);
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
      state.outcome = btn.getAttribute("data-outcome");
      container.querySelectorAll("[data-outcome]").forEach((el) => {
        const active = el === btn;
        el.classList.toggle("is-active", active);
        el.setAttribute("aria-pressed", String(active));
      });
      ctx.onFilterChange?.();
      renderListOnly(container, ctx);
    });
  });

  container.querySelector("#tr-issues-toggle")?.addEventListener("click", (e) => {
    state.issuesOnly = !state.issuesOnly;
    e.currentTarget.classList.toggle("is-active", state.issuesOnly);
    e.currentTarget.setAttribute("aria-pressed", String(state.issuesOnly));
    ctx.onFilterChange?.();
    renderListOnly(container, ctx);
  });

  container.querySelector("#tr-signal-select")?.addEventListener("change", (e) => {
    state.signal = e.target.value;
    ctx.onFilterChange?.();
    renderListOnly(container, ctx);
  });
}

function resetFilters(container, ctx) {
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
  const sel = container.querySelector("#tr-signal-select");
  if (sel) sel.value = "";
  ctx.onFilterChange?.();
  renderListOnly(container, ctx);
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
    // Quiet single-line placeholder so right-pane onboarding card is not duplicated!
    listEl.innerHTML = `<div class="df-list-quiet-empty">${esc(t("traj.emptyShort"))}</div>`;
    return;
  }

  if (filtered.length === 0) {
    listEl.innerHTML = renderEmptyState({
      iconName: "search",
      title: t("traj.filteredEmptyTitle"),
      actionHtml: `<button type="button" class="df-btn df-btn-sm" id="tr-reset-empty">${esc(t("common.resetFilters"))}</button>`,
      compact: true,
    });
    listEl
      .querySelector("#tr-reset-empty")
      ?.addEventListener("click", () => resetFilters(container, ctx));
    return;
  }

  listEl.innerHTML = filtered
    .map(
      (item) => `
    <div class="df-row is-clickable ${item.id === state.selectedId ? "is-selected" : ""}" role="option" aria-selected="${item.id === state.selectedId}" tabindex="0" data-traj-id="${esc(item.id)}">
      <div class="df-row-main">
        <div class="df-row-title">
          <span class="df-pill ${statusPillClass(item.outcome)}">${esc(formatOutcomeLabel(item.outcome))}</span>
          <span class="truncate">${esc(item.title || item.id)}</span>
        </div>
        <div class="df-row-meta">
          <span class="truncate" style="max-width:140px">${esc(item.origin || "—")}</span>
          ${item.model ? `<span class="mono">${esc(item.model)}</span>` : ""}
          ${item.totalTokens ? `<span>${formatNumber(item.totalTokens)} tok</span>` : ""}
          <span>${esc(formatRelativeTime(item.receivedAt, locale))}</span>
        </div>
        ${
          (item.signals || []).length > 0
            ? `<div style="display:flex;flex-wrap:wrap;gap:4px;margin-top:5px">
                ${item.signals
                  .slice(0, 4)
                  .map((s) => `<span class="df-pill df-pill-amber">${esc(s)}</span>`)
                  .join("")}
              </div>`
            : ""
        }
      </div>
    </div>`,
    )
    .join("");

  listEl.scrollTop = prevScroll;

  listEl.querySelectorAll("[data-traj-id]").forEach((row) => {
    const activate = () => {
      const id = row.getAttribute("data-traj-id");
      if (!id) return;
      state.selectedId = id;
      ctx.onSelectTrajectory?.(id);
      listEl.querySelectorAll("[data-traj-id]").forEach((el) => {
        const active = el === row;
        el.classList.toggle("is-selected", active);
        el.setAttribute("aria-selected", String(active));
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

function renderInspectorOnly(container, ctx) {
  const pane = container.querySelector("#tr-inspector-pane");
  if (!pane) return;

  const allItems = ctx.trajectories || [];
  const selectedItem = allItems.find((i) => i.id === state.selectedId) || null;
  const selectedDoc = state.selectedId ? state.detailCache.get(state.selectedId) : null;
  const cachedErr = state.selectedId ? state.errorCache.get(state.selectedId) : null;

  if (!state.selectedId) {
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

  if (state.loadingId === state.selectedId && !selectedDoc && !cachedErr) {
    pane.innerHTML = renderSkeletonRows(5);
    return;
  }

  if (cachedErr && !selectedDoc) {
    state.lastRenderedDocId = null;
    pane.innerHTML = renderEmptyState({
      iconName: "alert",
      title: cachedErr,
      hint: t("traj.notFoundHint"),
      actionHtml: `
        <button type="button" class="df-btn df-btn-sm" id="tr-err-clear">${esc(t("common.clearSelection"))}</button>
        <button type="button" class="df-btn df-btn-sm" id="tr-err-retry">${esc(t("common.retry"))}</button>
      `,
    });
    pane.querySelector("#tr-err-clear")?.addEventListener("click", () => {
      state.selectedId = null;
      ctx.onSelectTrajectory?.(null);
      renderListOnly(container, ctx);
      renderInspectorOnly(container, ctx);
    });
    pane.querySelector("#tr-err-retry")?.addEventListener("click", () => {
      void loadDetail(state.selectedId, () => renderInspectorOnly(container, ctx), true);
    });
    return;
  }

  if (!selectedDoc) {
    pane.innerHTML = renderEmptyState({ iconName: "alert", title: t("common.noData") });
    return;
  }

  const sameDoc = state.lastRenderedDocId === state.selectedId;
  const prevScroll = sameDoc ? pane.scrollTop : 0;
  state.lastRenderedDocId = state.selectedId;

  pane.innerHTML = renderDetailMarkup(selectedDoc, selectedItem);
  pane.scrollTop = prevScroll;

  const tabsBar = pane.querySelector(".df-tabs");
  positionTabIndicator(tabsBar, false);
  bindInspectorEvents(pane, ctx, selectedDoc);
}

function renderDetailMarkup(doc, indexItem) {
  const meta = doc.meta || {};
  const diag = doc.diagnostics || {};
  const runs = Array.isArray(doc.runs) ? doc.runs : [];
  const totalTokens =
    diag.totalTokens ??
    indexItem?.totalTokens ??
    runs.reduce((s, r) => s + Number(r.metrics?.totalTokens || 0), 0);
  const peakInput = diag.peakInputTokens ?? indexItem?.peakInputTokens ?? 0;
  const modelCalls = diag.modelCalls ?? indexItem?.modelCalls ?? 0;
  const toolCalls = diag.toolCalls ?? indexItem?.toolCalls ?? 0;
  const toolFailures = diag.toolFailureCount ?? indexItem?.toolFailureCount ?? 0;
  const durationMs =
    diag.totalDurationMs ?? runs.reduce((s, r) => s + Number(r.durationMs || 0), 0);
  const cacheRate =
    diag.cacheHitRate !== undefined && diag.cacheHitRate !== null
      ? `${Math.round(Number(diag.cacheHitRate) * 100)}%`
      : "—";
  const outcome = doc.taskOutcome || indexItem?.outcome || "unknown";

  return `
    <div class="df-inspector-head">
      <div class="df-inspector-head-main">
        <h2 class="df-inspector-title">${esc(meta.title || indexItem?.title || state.selectedId)}</h2>
        <div class="df-row-meta">
          <span class="df-pill ${statusPillClass(outcome)}">${esc(formatOutcomeLabel(outcome))}</span>
          <span class="mono">${esc(state.selectedId)}</span>
          ${meta.origin ? `<span>${esc(meta.origin)}</span>` : ""}
          ${meta.provider?.model ? `<span class="mono">${esc(meta.provider.model)}</span>` : ""}
          ${indexItem?.receivedAt ? `<span>${esc(formatTime(indexItem.receivedAt))}</span>` : ""}
        </div>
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

    <div class="df-tabs" role="tablist">
      <button type="button" class="df-tab ${state.detailTab === "timeline" ? "is-active" : ""}" role="tab" aria-selected="${state.detailTab === "timeline"}" data-dtab="timeline">${esc(t("traj.tabTimeline"))}</button>
      <button type="button" class="df-tab ${state.detailTab === "defs" ? "is-active" : ""}" role="tab" aria-selected="${state.detailTab === "defs"}" data-dtab="defs">${esc(t("traj.tabDefs"))}</button>
      <button type="button" class="df-tab ${state.detailTab === "raw" ? "is-active" : ""}" role="tab" aria-selected="${state.detailTab === "raw"}" data-dtab="raw">${esc(t("traj.tabRaw"))}</button>
    </div>

    <div id="tr-detail-body" class="df-view-enter">
      ${renderDetailTabBody(doc)}
    </div>
  `;
}

function renderDetailTabBody(doc) {
  if (state.detailTab === "timeline") return renderTimelineTab(doc);
  if (state.detailTab === "defs") return renderDefsTab(doc);
  return renderRawTab(doc);
}

function bindInspectorEvents(pane, ctx, selectedDoc) {
  const tabsBar = pane.querySelector(".df-tabs");

  pane.querySelectorAll("[data-dtab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const nextTab = btn.getAttribute("data-dtab");
      if (state.detailTab === nextTab) return;
      state.detailTab = nextTab;
      pane.querySelectorAll("[data-dtab]").forEach((el) => {
        const active = el === btn;
        el.classList.toggle("is-active", active);
        el.setAttribute("aria-selected", String(active));
      });
      positionTabIndicator(tabsBar, true);
      swapDetailBody(pane, selectedDoc);
    });
  });

  pane.querySelector("#tr-copy-id")?.addEventListener("click", async (e) => {
    const btn = e.currentTarget;
    await copyText(state.selectedId || "");
    flashCopied(btn);
    showToast(t("common.copied"), "success");
  });

  pane.querySelector("#tr-export")?.addEventListener("click", () => {
    downloadJson(`${state.selectedId}.json`, selectedDoc);
  });

  pane.querySelector("#tr-delete")?.addEventListener("click", async () => {
    const targetId = state.selectedId;
    if (!targetId) return;
    const ok = await openConfirmDialog({
      title: t("traj.deleteTitle"),
      description: t("traj.deleteConfirm"),
      confirmLabel: t("common.delete"),
      destructive: true,
    });
    if (!ok) return;
    try {
      await api.deleteTrajectory(targetId);
      state.detailCache.delete(targetId);
      state.errorCache.delete(targetId);
      if (state.selectedId === targetId) {
        state.selectedId = null;
        state.lastRenderedDocId = null;
        ctx.onSelectTrajectory?.(null);
      }
      showToast(t("traj.toastDeleted"), "success");
      await ctx.reloadTrajectories();
    } catch (err) {
      showToast(err.message || "Delete failed", "error");
    }
  });

  bindTabBodyEvents(pane, selectedDoc);
}

function swapDetailBody(pane, selectedDoc) {
  const bodyEl = pane.querySelector("#tr-detail-body");
  if (!bodyEl) return;
  bodyEl.classList.remove("df-view-enter");
  bodyEl.innerHTML = renderDetailTabBody(selectedDoc);
  void bodyEl.offsetWidth;
  bodyEl.classList.add("df-view-enter");
  bindTabBodyEvents(pane, selectedDoc);
}

function bindTabBodyEvents(pane, selectedDoc) {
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
      swapDetailBody(pane, selectedDoc);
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

  pane.querySelectorAll("[data-copy-text]").forEach((btn) => {
    btn.addEventListener("click", async (e) => {
      e.stopPropagation();
      const raw = btn.getAttribute("data-copy-text") || "";
      await copyText(raw);
      flashCopied(btn);
      showToast(t("common.copied"), "success");
    });
  });

  pane.querySelectorAll("[data-expand-large]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const key = btn.getAttribute("data-expand-large");
      if (!key) return;
      state.expandedLargeBlocks.add(key);
      const fullText = state.largeTextRegistry?.get(key);
      const wrap = btn.closest("[data-large-wrap]");
      if (wrap && typeof fullText === "string") {
        const pre = document.createElement("pre");
        pre.className = "df-pre";
        pre.textContent = fullText;
        wrap.replaceChildren(pre);
      } else {
        swapDetailBody(pane, selectedDoc);
      }
    });
  });

  pane.querySelector("#tr-copy-raw")?.addEventListener("click", async (e) => {
    const btn = e.currentTarget;
    await copyText(prettyJson(selectedDoc));
    flashCopied(btn);
    showToast(t("common.copied"), "success");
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

function renderTruncatablePre(text, blockKey) {
  const LIMIT = 4000;
  if (text.length <= LIMIT || state.expandedLargeBlocks.has(blockKey)) {
    return `<pre class="df-pre">${esc(text)}</pre>`;
  }
  if (!state.largeTextRegistry) state.largeTextRegistry = new Map();
  state.largeTextRegistry.set(blockKey, text);
  const preview = `${text.slice(0, LIMIT)}\n… (+${formatNumber(text.length - LIMIT)} ${t("traj.charsUnit")})`;
  return `
    <div data-large-wrap="${esc(blockKey)}">
      <pre class="df-pre">${esc(preview)}</pre>
      <button type="button" class="df-btn df-btn-ghost df-btn-sm" data-expand-large="${esc(blockKey)}" style="margin-top:6px">
        ${esc(t("common.showFull"))} (${formatNumber(text.length)} ${esc(t("traj.charsUnit"))})
      </button>
    </div>
  `;
}

function renderTimelineTab(doc) {
  const parts = [];
  const messages = Array.isArray(doc.conversation?.messages) ? doc.conversation.messages : [];
  const runs = Array.isArray(doc.runs) ? doc.runs : [];
  const docKey = state.selectedId || "doc";

  if (messages.length > 0 || runs.length > 0) {
    parts.push(`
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
      </div>
    `);
  }

  if (state.timelineFilter === "all" && messages.length > 0) {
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
      parts.push(`
        <div class="df-msg-card">
          <div class="df-msg-head">
            <span class="df-pill ${pillCls}">${esc(role)}</span>
            <span class="muted mono">#${i + 1}</span>
            <div style="margin-left:auto;display:flex;align-items:center;gap:6px">
              ${m.timestamp ? `<span class="muted">${esc(formatTime(m.timestamp))}</span>` : ""}
              ${contentText ? `<button type="button" class="df-btn df-btn-ghost df-btn-sm df-btn-icon" data-copy-text="${esc(contentText)}" aria-label="${esc(t("common.copy"))}" title="${esc(t("common.copy"))}">${icon("copy")}</button>` : ""}
            </div>
          </div>
          <div class="df-msg-body">
            <div class="df-msg-text">${esc(contentText || "(empty)")}</div>
            ${
              m.reasoning
                ? `<details class="df-details" data-detail-key="${esc(reasonKey)}" ${state.openDetails.has(reasonKey) ? "open" : ""}>
                    <summary>${icon("chevron")}<span>${esc(t("traj.reasoning"))} (${formatNumber(String(m.reasoning).length)} ${esc(t("traj.charsUnit"))})</span></summary>
                    <div class="df-details-body"><pre class="df-pre">${esc(String(m.reasoning).trim())}</pre></div>
                  </details>`
                : ""
            }
          </div>
        </div>
      `);
    }
  }

  for (let rIdx = 0; rIdx < runs.length; rIdx += 1) {
    const run = runs[rIdx];
    const allTools = Array.isArray(run.tools) ? run.tools : [];
    const calls = Array.isArray(run.calls) ? run.calls : [];
    const tools =
      state.timelineFilter === "errors"
        ? allTools.filter((tc) => tc.ok === false || Boolean(tc.error))
        : allTools;
    const isRunFailed = String(run.outcome || "").toLowerCase() === "failed";
    if (state.timelineFilter === "errors" && tools.length === 0 && !isRunFailed) {
      continue;
    }

    const runId = run.runId || `run-${rIdx + 1}`;
    parts.push(`
      <div class="df-msg-card">
        <div class="df-msg-head">
          <span class="df-pill ${statusPillClass(run.outcome)}">${esc(formatOutcomeLabel(run.outcome || "run"))}</span>
          <span class="mono" style="font-weight:600">Run #${rIdx + 1} · ${esc(runId)}</span>
          <span class="muted" style="margin-left:auto">
            ${calls.length} ${esc(t("traj.modelShort"))} · ${allTools.length} ${esc(t("traj.toolsShort"))} · ${esc(formatDuration(run.durationMs))}
          </span>
        </div>
        <div class="df-msg-body">
          ${
            run.input?.prompt
              ? `<div class="df-prompt-box">
                  <div class="df-msg-text"><strong>Prompt:</strong> ${esc(String(run.input.prompt).trim())}</div>
                  <button type="button" class="df-btn df-btn-ghost df-btn-sm df-btn-icon" data-copy-text="${esc(String(run.input.prompt))}" aria-label="${esc(t("common.copy"))}" title="${esc(t("common.copy"))}">${icon("copy")}</button>
                </div>`
              : ""
          }
          ${
            state.timelineFilter !== "errors" && calls.length > 0
              ? calls
                  .map((c, cIdx) => {
                    const callKey = `${docKey}:run:${rIdx}:call:${cIdx}`;
                    const usage = c.response?.usage || c.usage || {};
                    const tok =
                      usage.total_tokens ??
                      (Number(usage.prompt_tokens || 0) + Number(usage.completion_tokens || 0) ||
                        null);
                    const callJson = prettyJson({
                      status: c.status,
                      finishReason: c.response?.finishReason,
                      usage,
                      textPreview:
                        typeof c.response?.text === "string"
                          ? c.response.text.slice(0, 800)
                          : undefined,
                    });
                    return `
                      <details class="df-details" data-detail-key="${esc(callKey)}" ${state.openDetails.has(callKey) ? "open" : ""}>
                        <summary>
                          ${icon("chevron")}
                          <span class="df-pill df-pill-blue">LLM #${c.ordinal ?? cIdx + 1}</span>
                          <span class="mono truncate">${esc(c.model || "model")}</span>
                          <span class="muted" style="margin-left:auto;flex-shrink:0">
                            ${tok ? `${formatNumber(tok)} tok · ` : ""}${esc(formatDuration(c.durationMs))}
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
              ? `<div class="muted" style="font-size:12px;margin-top:4px">${esc(t("traj.noTools"))}</div>`
              : tools
                  .map((tc, tIdx) => {
                    const toolKey = `${docKey}:run:${rIdx}:tool:${tIdx}`;
                    const isErr = tc.ok === false || Boolean(tc.error);
                    const argsStr = prettyJson(tc.args ?? tc.input ?? {});
                    const resultVal = tc.result ?? tc.output;
                    const resultStr = resultVal !== undefined ? prettyJson(resultVal) : "";
                    const errStr = tc.error ? prettyJson(tc.error) : "";
                    const fullCopy = prettyJson({
                      args: tc.args ?? tc.input,
                      result: resultVal,
                      error: tc.error,
                    });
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
                          <span>Args</span>
                          <button type="button" class="df-btn df-btn-ghost df-btn-sm" data-copy-text="${esc(fullCopy)}" style="padding:2px 7px;font-size:11px">${icon("copy")}<span>${esc(t("common.copy"))}</span></button>
                        </div>
                        ${renderTruncatablePre(argsStr, `${toolKey}:args`)}
                        ${
                          errStr
                            ? `<div class="df-tool-section-head" style="color:var(--red-text);margin-top:8px"><span>Error</span></div>
                               ${renderTruncatablePre(errStr, `${toolKey}:err`)}`
                            : ""
                        }
                        ${
                          resultStr
                            ? `<div class="df-tool-section-head" style="margin-top:8px"><span>Result</span></div>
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

  return `<div class="df-timeline">${parts.join("") || renderEmptyState({ title: t("common.noData"), compact: true })}</div>`;
}

function renderDefsTab(doc) {
  const defs = doc.contextDefinitions;
  if (!defs) {
    return renderEmptyState({
      iconName: "docs",
      title: "No deduplicated contextDefinitions in this trajectory (legacy schema v1).",
      compact: true,
    });
  }
  return `
    <div class="df-timeline">
      <div class="df-msg-card">
        <div class="df-msg-head"><strong>${esc(t("traj.systemPrompts"))}</strong></div>
        <pre class="df-pre df-pre-flush">${esc(prettyJson(defs.systemPrompts || {}))}</pre>
      </div>
      <div class="df-msg-card">
        <div class="df-msg-head"><strong>${esc(t("traj.toolSets"))}</strong></div>
        <pre class="df-pre df-pre-flush">${esc(prettyJson(defs.toolSets || {}))}</pre>
      </div>
    </div>
  `;
}

function renderRawTab(doc) {
  return `
    <div class="df-timeline">
      <div style="display:flex;justify-content:flex-end">
        <button type="button" class="df-btn df-btn-sm" id="tr-copy-raw">${icon("copy")}<span>${esc(t("common.copy"))} JSON</span></button>
      </div>
      <pre class="df-pre df-pre-unbounded">${esc(prettyJson(doc))}</pre>
    </div>
  `;
}
