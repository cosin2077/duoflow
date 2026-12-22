import { api } from "./api.js";
import { getLocale, t } from "./i18n.js";
import {
  copyText,
  downloadJson,
  esc,
  formatDuration,
  formatNumber,
  formatRelativeTime,
  formatTime,
  icon,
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
  detailTab: "timeline", // timeline | defs | raw
  loadingId: null,
  detailCache: new Map(),
  openDetails: new Set(),
  lastContainer: null,
  lastCtx: null,
};

export function selectTrajectoryId(id) {
  state.selectedId = id || null;
}

export function setTrajectoryFilters({ issuesOnly, outcome, search, signal } = {}) {
  if (typeof issuesOnly === "boolean") state.issuesOnly = issuesOnly;
  if (typeof outcome === "string") state.outcome = outcome;
  if (typeof search === "string") state.search = search;
  if (typeof signal === "string") state.signal = signal;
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
  renderListOnly(container, ctx);
  const activeRow = container.querySelector(`[data-traj-id="${CSS.escape(target.id)}"]`);
  activeRow?.scrollIntoView({ block: "nearest" });
  renderInspectorOnly(container, ctx);
  void loadDetail(target.id, () => renderInspectorOnly(container, ctx));
  return true;
}

async function loadDetail(id, onReady) {
  if (!id) return;
  if (state.detailCache.has(id)) {
    onReady();
    return;
  }
  state.loadingId = id;
  onReady();
  try {
    const res = await api.getTrajectory(id);
    state.detailCache.set(id, res.trajectory);
  } catch (err) {
    showToast(err.message || "Failed to load trajectory", "error");
  } finally {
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

function outcomeLabel(val) {
  if (val === "all") return t("traj.all");
  if (val === "completed") return t("traj.completed");
  if (val === "failed") return t("traj.failed");
  if (val === "aborted") return t("traj.aborted");
  return val;
}

export function renderTrajectoriesView(container, ctx, opts = {}) {
  state.lastContainer = container;
  state.lastCtx = ctx;

  const hasMounted = Boolean(container.querySelector("#tr-split-root"));
  if (opts.isPoll && hasMounted) {
    // Only patch signal dropdown options + list rows while preserving search input, focus, scroll & inspector!
    syncSignalSelect(container, ctx.trajectories || []);
    renderListOnly(container, ctx);
    return;
  }

  const allItems = ctx.trajectories || [];
  const allSignals = collectSignals(allItems);

  container.innerHTML = `
    <div class="df-split" id="tr-split-root">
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
              <button type="button" class="df-filter-chip ${state.outcome === val ? "is-active" : ""}" data-outcome="${val}">
                ${esc(outcomeLabel(val))}
              </button>`,
              )
              .join("")}
            <button type="button" class="df-filter-chip ${state.issuesOnly ? "is-active" : ""}" id="tr-issues-toggle">
              ${esc(t("traj.issuesOnly"))}
            </button>
          </div>
          <select class="df-select" id="tr-signal-select" aria-label="Filter by diagnostic signal" style="${allSignals.length > 0 ? "" : "display:none"}">
            ${buildSignalOptions(allSignals)}
          </select>
        </div>
        <div class="df-list-status" id="tr-list-status"></div>
        <div class="df-scroll-pane" id="tr-list-scroll"></div>
      </div>

      <div class="df-split-right" id="tr-inspector-pane"></div>
    </div>
  `;

  bindFilterChrome(container, ctx);
  renderListOnly(container, ctx);
  renderInspectorOnly(container, ctx);

  if (state.selectedId && !state.detailCache.has(state.selectedId)) {
    void loadDetail(state.selectedId, () => renderInspectorOnly(container, ctx));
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
  return `<option value="">All diagnostic signals (${signals.length})</option>${signals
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
        el.classList.toggle("is-active", el === btn);
      });
      renderListOnly(container, ctx);
    });
  });

  container.querySelector("#tr-issues-toggle")?.addEventListener("click", (e) => {
    state.issuesOnly = !state.issuesOnly;
    e.currentTarget.classList.toggle("is-active", state.issuesOnly);
    renderListOnly(container, ctx);
  });

  container.querySelector("#tr-signal-select")?.addEventListener("change", (e) => {
    state.signal = e.target.value;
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
    el.classList.toggle("is-active", el.getAttribute("data-outcome") === "all");
  });
  container.querySelector("#tr-issues-toggle")?.classList.remove("is-active");
  const sel = container.querySelector("#tr-signal-select");
  if (sel) sel.value = "";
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
          : `<span class="mono" style="font-size:10.5px">j / k</span>`
      }
    `;
    statusEl
      .querySelector("#tr-reset-inline")
      ?.addEventListener("click", () => resetFilters(container, ctx));
  }

  const prevScroll = listEl.scrollTop;

  if (allItems.length === 0) {
    listEl.innerHTML = renderEmptyState({
      iconName: "trajectories",
      title: t("traj.emptyTitle"),
      hint: t("traj.emptyHint"),
      compact: true,
    });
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
    <div class="df-row is-clickable ${item.id === state.selectedId ? "is-selected" : ""}" role="button" tabindex="0" data-traj-id="${esc(item.id)}">
      <div class="df-row-main">
        <div class="df-row-title">
          <span class="df-pill ${statusPillClass(item.outcome)}">${esc(outcomeLabel(String(item.outcome || "unknown").toLowerCase()))}</span>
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
        el.classList.toggle("is-selected", el === row);
      });
      renderInspectorOnly(container, ctx);
      void loadDetail(id, () => renderInspectorOnly(container, ctx));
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

  if (!state.selectedId) {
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

  if (state.loadingId === state.selectedId && !selectedDoc) {
    pane.innerHTML = renderSkeletonRows(5);
    return;
  }

  if (!selectedDoc) {
    pane.innerHTML = renderEmptyState({
      iconName: "alert",
      title: t("common.noData"),
    });
    return;
  }

  const prevScroll = pane.scrollTop;
  pane.innerHTML = renderDetailMarkup(selectedDoc, selectedItem);
  pane.scrollTop = prevScroll;
  bindInspectorEvents(container, pane, ctx, selectedDoc);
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
      <div style="min-width:0;flex:1">
        <h2 class="df-inspector-title">${esc(meta.title || indexItem?.title || state.selectedId)}</h2>
        <div class="df-row-meta">
          <span class="df-pill ${statusPillClass(outcome)}">${esc(outcomeLabel(String(outcome).toLowerCase()))}</span>
          <span class="mono">${esc(state.selectedId)}</span>
          ${meta.origin ? `<span>${esc(meta.origin)}</span>` : ""}
          ${meta.provider?.model ? `<span class="mono">${esc(meta.provider.model)}</span>` : ""}
          ${indexItem?.receivedAt ? `<span>${esc(formatTime(indexItem.receivedAt))}</span>` : ""}
        </div>
      </div>
      <div style="display:flex;gap:6px;flex-shrink:0;flex-wrap:wrap">
        <button type="button" class="df-btn df-btn-sm" id="tr-copy-id">${icon("copy")} ${esc(t("common.copyId"))}</button>
        <button type="button" class="df-btn df-btn-sm" id="tr-export">${icon("download")} ${esc(t("common.exportJson"))}</button>
        <button type="button" class="df-btn df-btn-danger df-btn-sm" id="tr-delete">${icon("trash")} ${esc(t("common.delete"))}</button>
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

    <div class="df-tabs">
      <button type="button" class="df-tab ${state.detailTab === "timeline" ? "is-active" : ""}" data-dtab="timeline">${esc(t("traj.tabTimeline"))}</button>
      <button type="button" class="df-tab ${state.detailTab === "defs" ? "is-active" : ""}" data-dtab="defs">${esc(t("traj.tabDefs"))}</button>
      <button type="button" class="df-tab ${state.detailTab === "raw" ? "is-active" : ""}" data-dtab="raw">${esc(t("traj.tabRaw"))}</button>
    </div>

    <div id="tr-detail-body" class="df-view-enter">
      ${
        state.detailTab === "timeline"
          ? renderTimelineTab(doc)
          : state.detailTab === "defs"
            ? renderDefsTab(doc)
            : renderRawTab(doc)
      }
    </div>
  `;
}

function bindInspectorEvents(_container, pane, ctx, selectedDoc) {
  pane.querySelectorAll("[data-dtab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const nextTab = btn.getAttribute("data-dtab");
      if (state.detailTab === nextTab) return;
      state.detailTab = nextTab;
      pane.querySelectorAll("[data-dtab]").forEach((el) => {
        el.classList.toggle("is-active", el === btn);
      });
      const bodyEl = pane.querySelector("#tr-detail-body");
      if (bodyEl) {
        bodyEl.classList.remove("df-view-enter");
        bodyEl.innerHTML =
          state.detailTab === "timeline"
            ? renderTimelineTab(selectedDoc)
            : state.detailTab === "defs"
              ? renderDefsTab(selectedDoc)
              : renderRawTab(selectedDoc);
        void bodyEl.offsetWidth;
        bodyEl.classList.add("df-view-enter");
        bindTabBodyEvents(pane, selectedDoc);
      }
    });
  });

  pane.querySelector("#tr-copy-id")?.addEventListener("click", async () => {
    await copyText(state.selectedId || "");
    showToast(t("common.copied"), "success");
  });

  pane.querySelector("#tr-export")?.addEventListener("click", () => {
    downloadJson(`${state.selectedId}.json`, selectedDoc);
  });

  pane.querySelector("#tr-delete")?.addEventListener("click", async () => {
    if (!window.confirm(t("traj.deleteConfirm"))) return;
    try {
      await api.deleteTrajectory(state.selectedId);
      state.detailCache.delete(state.selectedId);
      state.selectedId = null;
      ctx.onSelectTrajectory?.(null);
      showToast("Trajectory deleted", "success");
      await ctx.reloadTrajectories();
    } catch (err) {
      showToast(err.message || "Delete failed", "error");
    }
  });

  bindTabBodyEvents(pane, selectedDoc);
}

function bindTabBodyEvents(pane, selectedDoc) {
  pane.querySelectorAll("details[data-detail-key]").forEach((det) => {
    det.addEventListener("toggle", () => {
      const key = det.getAttribute("data-detail-key");
      if (!key) return;
      if (det.open) state.openDetails.add(key);
      else state.openDetails.delete(key);
    });
  });

  pane.querySelector("#tr-expand-all")?.addEventListener("click", () => {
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
  });

  pane.querySelector("#tr-copy-raw")?.addEventListener("click", async () => {
    await copyText(prettyJson(selectedDoc));
    showToast(t("common.copied"), "success");
  });
}

function renderTimelineTab(doc) {
  const parts = [];
  const messages = Array.isArray(doc.conversation?.messages) ? doc.conversation.messages : [];
  const runs = Array.isArray(doc.runs) ? doc.runs : [];
  const docKey = state.selectedId || "doc";

  if (messages.length > 0 || runs.length > 0) {
    parts.push(`
      <div style="display:flex;justify-content:flex-end">
        <button type="button" class="df-btn df-btn-ghost df-btn-sm" id="tr-expand-all">
          ${esc(t("common.expandAll"))} / ${esc(t("common.collapseAll"))}
        </button>
      </div>
    `);
  }

  if (messages.length > 0) {
    for (let i = 0; i < messages.length; i += 1) {
      const m = messages[i];
      const role = m.role || "message";
      const pillCls =
        role === "user"
          ? "df-pill-accent"
          : role === "assistant"
            ? "df-pill-green"
            : "df-pill-blue";
      const contentText =
        typeof m.content === "string" ? m.content : m.content ? prettyJson(m.content) : "";
      const reasonKey = `${docKey}:msg:${i}:reason`;
      parts.push(`
        <div class="df-msg-card">
          <div class="df-msg-head">
            <span class="df-pill ${pillCls}">${esc(role)}</span>
            <span class="muted mono">#${i + 1}</span>
            ${m.timestamp ? `<span class="muted" style="margin-left:auto">${esc(formatTime(m.timestamp))}</span>` : ""}
          </div>
          <div class="df-msg-body">${esc(contentText || "(empty)")}
            ${
              m.reasoning
                ? `<details class="df-details" data-detail-key="${esc(reasonKey)}" ${state.openDetails.has(reasonKey) ? "open" : ""}>
                    <summary>${icon("chevron")}<span>Reasoning (${String(m.reasoning).length} chars)</span></summary>
                    <div class="df-details-body"><pre class="df-pre">${esc(m.reasoning)}</pre></div>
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
    const tools = Array.isArray(run.tools) ? run.tools : [];
    const calls = Array.isArray(run.calls) ? run.calls : [];
    const runId = run.runId || `run-${rIdx + 1}`;
    parts.push(`
      <div class="df-msg-card">
        <div class="df-msg-head">
          <span class="df-pill ${statusPillClass(run.outcome)}">${esc(run.outcome || "run")}</span>
          <span class="mono" style="font-weight:600">Run #${rIdx + 1} · ${esc(runId)}</span>
          <span class="muted" style="margin-left:auto">
            ${calls.length} model calls · ${tools.length} tool calls · ${esc(formatDuration(run.durationMs))}
          </span>
        </div>
        <div class="df-msg-body">
          ${run.input?.prompt ? `<div style="margin-bottom:8px"><strong>Prompt:</strong> ${esc(run.input.prompt)}</div>` : ""}
          ${
            calls.length > 0
              ? calls
                  .map((c, cIdx) => {
                    const callKey = `${docKey}:run:${rIdx}:call:${cIdx}`;
                    const usage = c.response?.usage || c.usage || {};
                    const tok =
                      usage.total_tokens ??
                      (Number(usage.prompt_tokens || 0) + Number(usage.completion_tokens || 0) ||
                        null);
                    return `
                      <details class="df-details" data-detail-key="${esc(callKey)}" ${state.openDetails.has(callKey) ? "open" : ""}>
                        <summary>
                          ${icon("chevron")}
                          <span class="df-pill df-pill-blue">LLM #${c.ordinal ?? cIdx + 1}</span>
                          <span class="mono">${esc(c.model || "model")}</span>
                          <span class="muted" style="margin-left:auto">
                            ${tok ? `${formatNumber(tok)} tok · ` : ""}${esc(formatDuration(c.durationMs))}
                          </span>
                        </summary>
                        <div class="df-details-body">
                          <pre class="df-pre">${esc(prettyJson({ status: c.status, finishReason: c.response?.finishReason, usage, textPreview: typeof c.response?.text === "string" ? c.response.text.slice(0, 800) : undefined }))}</pre>
                        </div>
                      </details>
                    `;
                  })
                  .join("")
              : ""
          }
          ${
            tools.length === 0
              ? `<div class="muted" style="margin-top:6px">No tool calls recorded in this run.</div>`
              : tools
                  .map((tc, tIdx) => {
                    const toolKey = `${docKey}:run:${rIdx}:tool:${tIdx}`;
                    return `
                    <details class="df-details" data-detail-key="${esc(toolKey)}" ${state.openDetails.has(toolKey) ? "open" : ""}>
                      <summary>
                        ${icon("chevron")}
                        <span class="df-pill ${tc.ok === false || tc.error ? "df-pill-red" : "df-pill-green"}">${tc.ok === false || tc.error ? "ERR" : "OK"}</span>
                        <span class="mono">${esc(tc.name || tc.toolName || "tool")}</span>
                        <span class="muted" style="margin-left:auto">${esc(formatDuration(tc.durationMs))}</span>
                      </summary>
                      <div class="df-details-body">
                        <pre class="df-pre">${esc(prettyJson({ args: tc.args ?? tc.input, result: tc.result ?? tc.output, error: tc.error }))}</pre>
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
        <div class="df-msg-head"><strong>System Prompts</strong></div>
        <div class="df-msg-body"><pre class="df-pre">${esc(prettyJson(defs.systemPrompts || {}))}</pre></div>
      </div>
      <div class="df-msg-card">
        <div class="df-msg-head"><strong>Tool Sets</strong></div>
        <div class="df-msg-body"><pre class="df-pre">${esc(prettyJson(defs.toolSets || {}))}</pre></div>
      </div>
    </div>
  `;
}

function renderRawTab(doc) {
  return `
    <div class="df-timeline">
      <div style="display:flex;justify-content:flex-end">
        <button type="button" class="df-btn df-btn-sm" id="tr-copy-raw">${icon("copy")} ${esc(t("common.copy"))} JSON</button>
      </div>
      <pre class="df-pre" style="max-height:68vh">${esc(prettyJson(doc))}</pre>
    </div>
  `;
}
