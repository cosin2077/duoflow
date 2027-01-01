import { api } from "./api.js";
import {
  formatExecutionMode,
  formatOutcomeLabel,
  formatSignalLabel,
  formatTriageStatus,
  getLocale,
  t,
} from "./i18n.js";
import { renderSafeMarkdown } from "./markdown.js";
import {
  renderAnalyticsDashboard,
  renderCompareView,
  renderDiffLinesHtml,
} from "./traj-analytics.js";
import {
  buildContextTrendData,
  buildEvalFixtureExport,
  buildRunCausalSteps,
  buildToolLookup,
  buildTrajectoryInsights,
  buildWaterfallData,
  collectSupplementalFailedToolRecords,
  computeEffectiveToolCounts,
  computeLineDiff,
  detectRepeatedToolCalls,
  extractDialogueMessages,
  extractSystemPromptEntry,
  extractToolDefinitionItems,
  extractToolSetEntry,
  getToolCallErrorValue,
  isGhostModelCall,
  isModelCallError,
  isToolCallError,
  isToolMessageError,
  makeScopedToolLookupKey,
  normalizeUsage,
  projectLatestPayloadForDisplay,
  resolveToolLookupForMessage,
  TRIAGE_TAG_PRESETS,
} from "./traj-diagnostics.js";
import {
  bindRovingListbox,
  bindTablistKeys,
  captureError,
  downloadJson,
  esc,
  formatBytes,
  formatCapturedError,
  formatCompactNumber,
  formatDuration,
  formatNumber,
  formatRelativeTime,
  formatTime,
  icon,
  openConfirmDialog,
  positionTabIndicator,
  prefersReducedMotion,
  prettyJson,
  renderEmptyState,
  renderErrorBanner,
  renderSkeletonRows,
  safeCopy,
  setButtonBusy,
  showToast,
  statusPillClass,
} from "./utils.js";
import { consoleWs } from "./ws-client.js";

const MAX_DETAIL_CACHE_ENTRIES = 8;
const TIMELINE_INITIAL_ITEMS = 36;
const TIMELINE_PAGE_SIZE = 50;
const LARGE_TRAJECTORY_THRESHOLD_BYTES = 1_500_000;
const PROJECTED_EVENTS_PAGE_SIZE = 40;
const PRE_CHUNK_CHARS = 65_536;
const LARGE_BLOCK_STEP_CHARS = 80_000;
const SEARCH_DEBOUNCE_MS = 160;
const MAX_INLINE_JSON_PARSE_CHARS = 120_000;

const utf8Encoder = new TextEncoder();
const formattedJsonCache = new WeakMap();

function getCachedFormattedJson(doc, cacheKey, computeObj) {
  let docMap = doc && typeof doc === "object" ? formattedJsonCache.get(doc) : null;
  if (!docMap && doc && typeof doc === "object") {
    docMap = new Map();
    formattedJsonCache.set(doc, docMap);
  }
  const existing = docMap?.get(cacheKey);
  if (existing) return existing;

  const text = prettyJson(typeof computeObj === "function" ? computeObj() : computeObj);
  let cachedLines = null;
  let cachedBytes = null;
  const entry = {
    text,
    getByteLength() {
      if (cachedBytes === null) {
        cachedBytes = utf8Encoder.encode(text).byteLength;
      }
      return cachedBytes;
    },
    getLines() {
      if (cachedLines === null) {
        cachedLines = text.split("\n");
      }
      return cachedLines;
    },
  };
  docMap?.set(cacheKey, entry);
  return entry;
}

const state = {
  search: "",
  outcome: "all",
  issuesOnly: false,
  client: "",
  signal: "",
  model: "",
  origin: "",
  version: "",
  triageStatus: "",
  sortBy: "newest", // newest | duration | tokens | failures | cacheAsc
  filtersExpanded: false,
  // Right-pane mode: "analytics" | "inspector" | "compare" | "live"
  rightMode: "analytics",
  selectedLiveRunId: null,
  liveRunDetail: null,
  liveRunLoading: false,
  liveRunError: "",
  liveRunFinalizedId: null,
  liveRunUnsub: null,
  liveRunClock: null,
  liveRunLoadSeq: 0,
  analyticsDays: 0,
  analyticsData: null,
  analyticsLoading: false,
  analyticsError: null,
  analyticsReqSeq: 0,
  // Compare mode
  compareIds: [],
  // Inspector state
  selectedId: null,
  lastRenderedDocId: null,
  detailTab: "timeline", // timeline | diag | defs | payload | triage | raw
  timelineFilter: "all", // all | conv | runs | errors
  timelineLimit: TIMELINE_INITIAL_ITEMS,
  timelineItems: [],
  timelineRenderedCount: 0,
  rawSearch: "",
  payloadSearch: "",
  payloadHideSystem: true,
  payloadHideTools: true,
  searchDebounceTimer: null,
  loadingId: null,
  skeletonTimer: null,
  mobilePane: "list", // list | detail
  mobileKpiExpanded: false,
  detailCache: new Map(),
  errorCache: new Map(),
  inFlight: new Map(),
  revisions: new Map(),
  projectedEventsCache: new Map(),
  projectedSectionsLoading: new Set(),
  projectedSectionsError: new Map(),
  projectedLoadedSections: new Set(),
  fullDocLoadingId: null,
  openDetails: new Set(),
  closedDetails: new Set(),
  expandedLargeBlocks: new Map(),
  largeTextRegistry: new Map(),
  lazyDetailRenderers: new Map(),
  copyTextRegistry: new Map(),
  toolSetRegistry: new Map(),
  copySeq: 0,
  lastContainer: null,
  lastCtx: null,
};

function clearProjectedStateForId(id) {
  if (!id) return;
  const prefix = `${id}:`;
  for (const key of state.projectedEventsCache.keys()) {
    if (key.startsWith(prefix)) state.projectedEventsCache.delete(key);
  }
  for (const key of state.projectedSectionsLoading) {
    if (key.startsWith(prefix)) state.projectedSectionsLoading.delete(key);
  }
  for (const key of state.projectedSectionsError.keys()) {
    if (key.startsWith(prefix)) state.projectedSectionsError.delete(key);
  }
  for (const key of state.projectedLoadedSections) {
    if (key.startsWith(prefix)) state.projectedLoadedSections.delete(key);
  }
  if (state.fullDocLoadingId === id) {
    state.fullDocLoadingId = null;
  }
}

function triggerNativeTrajectoryDownload(id) {
  if (!id) return;
  const a = document.createElement("a");
  a.href = api.getTrajectoryDownloadUrl(id);
  a.download = `${id}.json`;
  a.rel = "noopener";
  document.body.appendChild(a);
  a.click();
  a.remove();
}

function putDetailCache(id, doc) {
  state.detailCache.delete(id);
  state.detailCache.set(id, doc);
  if (state.detailCache.size <= MAX_DETAIL_CACHE_ENTRIES) return;
  for (const cachedId of state.detailCache.keys()) {
    if (state.detailCache.size <= MAX_DETAIL_CACHE_ENTRIES) break;
    if (cachedId === id || cachedId === state.selectedId || state.compareIds.includes(cachedId)) {
      continue;
    }
    state.detailCache.delete(cachedId);
    clearProjectedStateForId(cachedId);
  }
}

function registerCopyText(textOrFn) {
  const key = `cp-${++state.copySeq}`;
  state.copyTextRegistry.set(
    key,
    typeof textOrFn === "function" ? textOrFn : String(textOrFn ?? ""),
  );
  return key;
}

function resolveCopyText(key) {
  const entry = state.copyTextRegistry.get(key);
  if (typeof entry === "function") return String(entry() ?? "");
  return String(entry ?? "");
}

function clearInspectorRegistries() {
  clearTimeout(state.searchDebounceTimer);
  state.searchDebounceTimer = null;
  state.largeTextRegistry.clear();
  state.lazyDetailRenderers.clear();
  state.copyTextRegistry.clear();
  state.toolSetRegistry.clear();
  state.timelineItems = [];
  state.timelineRenderedCount = 0;
}

export function closeLiveRunSubscription() {
  state.liveRunLoadSeq += 1;
  if (state.liveRunUnsub) {
    try {
      state.liveRunUnsub();
    } catch {
      // ignore
    }
    state.liveRunUnsub = null;
  }
  if (state.liveRunClock) {
    clearInterval(state.liveRunClock);
    state.liveRunClock = null;
  }
}

export function resetTrajectoriesState() {
  closeLiveRunSubscription();
  clearTimeout(state.skeletonTimer);
  state.skeletonTimer = null;
  clearTimeout(state.searchDebounceTimer);
  state.searchDebounceTimer = null;
  state.search = "";
  state.outcome = "all";
  state.issuesOnly = false;
  state.client = "";
  state.signal = "";
  state.model = "";
  state.origin = "";
  state.version = "";
  state.triageStatus = "";
  state.sortBy = "newest";
  state.filtersExpanded = false;
  state.rightMode = "analytics";
  state.selectedLiveRunId = null;
  state.liveRunDetail = null;
  state.liveRunLoading = false;
  state.liveRunError = "";
  state.liveRunFinalizedId = null;
  state.liveRunLoadSeq += 1;
  state.analyticsDays = 0;
  state.analyticsData = null;
  state.analyticsLoading = false;
  state.analyticsError = null;
  state.analyticsReqSeq += 1;
  state.compareIds = [];
  state.selectedId = null;
  state.lastRenderedDocId = null;
  state.detailTab = "timeline";
  state.timelineFilter = "all";
  state.timelineLimit = TIMELINE_INITIAL_ITEMS;
  state.timelineItems = [];
  state.timelineRenderedCount = 0;
  state.rawSearch = "";
  state.payloadSearch = "";
  state.payloadHideSystem = true;
  state.payloadHideTools = true;
  state.loadingId = null;
  state.mobilePane = "list";
  state.mobileKpiExpanded = false;
  state.detailCache.clear();
  state.errorCache.clear();
  state.inFlight.clear();
  state.revisions.clear();
  state.projectedEventsCache.clear();
  state.projectedSectionsLoading.clear();
  state.projectedSectionsError.clear();
  state.projectedLoadedSections.clear();
  state.fullDocLoadingId = null;
  state.openDetails.clear();
  state.closedDetails.clear();
  state.expandedLargeBlocks.clear();
  state.largeTextRegistry.clear();
  state.lazyDetailRenderers.clear();
  state.copyTextRegistry.clear();
  state.copySeq = 0;
}

export function selectTrajectoryId(id) {
  const next = id || null;
  if (next) {
    closeLiveRunSubscription();
    state.selectedLiveRunId = null;
    state.liveRunDetail = null;
    state.liveRunFinalizedId = null;
  }
  if (state.selectedId !== next) {
    state.selectedId = next;
    state.timelineFilter = "all";
    state.timelineLimit = TIMELINE_INITIAL_ITEMS;
    state.rawSearch = "";
    state.payloadSearch = "";
    state.openDetails.clear();
    state.closedDetails.clear();
    state.expandedLargeBlocks.clear();
  }
  if (next) {
    state.rightMode = "inspector";
    state.mobilePane = "detail";
  } else {
    state.rightMode = "analytics";
    state.mobilePane = "list";
  }
}

export function getSelectedTrajectoryId() {
  return state.selectedId;
}

export function getTrajectoryFilters() {
  return {
    client: state.client,
    model: state.model,
    origin: state.origin,
    version: state.version,
    triageStatus: state.triageStatus,
    sortBy: state.sortBy,
    search: state.search,
    outcome: state.outcome,
    issuesOnly: state.issuesOnly,
    signal: state.signal,
  };
}

export function setTrajectoryFilters(partial) {
  if (!partial) return;
  if ("sortBy" in partial)
    state.sortBy = ["duration", "tokens", "failures", "cacheAsc"].includes(partial.sortBy)
      ? partial.sortBy
      : "newest";
  if ("search" in partial) state.search = partial.search || "";
  if ("outcome" in partial) state.outcome = partial.outcome || "all";
  if ("issuesOnly" in partial) state.issuesOnly = Boolean(partial.issuesOnly);
  if ("client" in partial) state.client = partial.client || "";
  if ("signal" in partial) state.signal = partial.signal || "";
  if ("model" in partial) state.model = partial.model || "";
  if ("origin" in partial) state.origin = partial.origin || "";
  if ("version" in partial) state.version = partial.version || "";
  if ("triageStatus" in partial) state.triageStatus = partial.triageStatus || "";
}

export function focusTrajectorySearch() {
  const el = document.getElementById("tr-search");
  if (el) {
    el.focus();
    el.select();
  }
}

let mobileSplitMediaBound = false;

function isMobileSplitViewport() {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(max-width: 960px)").matches
  );
}

function ensureMobileViewportListener() {
  if (
    mobileSplitMediaBound ||
    typeof window === "undefined" ||
    typeof window.matchMedia !== "function"
  ) {
    return;
  }
  mobileSplitMediaBound = true;
  const mq = window.matchMedia("(max-width: 960px)");
  const onChange = () => {
    const container = state.lastContainer;
    if (!container?.isConnected || container.dataset.view !== "trajectories") return;
    syncMobilePaneClass(container);
  };
  if (typeof mq.addEventListener === "function") {
    mq.addEventListener("change", onChange);
  } else if (typeof mq.addListener === "function") {
    mq.addListener(onChange);
  }
}

function syncMobilePaneClass(container) {
  ensureMobileViewportListener();
  const splitRoot = container?.querySelector("#tr-split-root");
  if (!splitRoot) return;
  const showDetail =
    state.mobilePane === "detail" &&
    (state.rightMode === "analytics" ||
      state.rightMode === "compare" ||
      (state.rightMode === "live" && Boolean(state.selectedLiveRunId)) ||
      Boolean(state.selectedId));
  splitRoot.classList.toggle("is-mobile-detail", showDetail);
  updateModeButtons(container);
}

function rerenderActiveInspector(previous) {
  const container = state.lastContainer;
  const ctx = state.lastCtx;
  if (!container?.isConnected || container.dataset.view !== "trajectories" || !ctx) return;
  renderRightPane(container, ctx, previous);
}

async function loadAnalytics(force = false) {
  if (state.analyticsLoading && !force) return;
  const reqId = ++state.analyticsReqSeq;
  state.analyticsLoading = true;
  state.analyticsError = null;
  if (!state.analyticsData && state.rightMode === "analytics") {
    rerenderActiveInspector();
  }
  try {
    const res = await api.trajectoryAnalytics({
      days: state.analyticsDays,
      ...(state.client ? { client: state.client } : {}),
    });
    if (reqId !== state.analyticsReqSeq) return;
    state.analyticsData = res;
  } catch (err) {
    if (reqId !== state.analyticsReqSeq) return;
    state.analyticsError = captureError(err, "error.loadFailed");
  } finally {
    if (reqId === state.analyticsReqSeq) {
      state.analyticsLoading = false;
      if (state.rightMode === "analytics") rerenderActiveInspector();
    }
  }
}

export function isSelectedTrajectoryHiddenByFilter({
  rightMode,
  selectedId,
  activeFilter,
  allItems,
  filtered,
}) {
  return Boolean(
    rightMode === "inspector" &&
      selectedId &&
      activeFilter &&
      allItems.some((it) => it.id === selectedId) &&
      !filtered.some((it) => it.id === selectedId),
  );
}

export function stepTrajectorySelection(delta) {
  const container = state.lastContainer;
  const ctx = state.lastCtx;
  if (!container?.isConnected || !ctx) return false;
  const filtered = sortItems(filterItems(ctx.trajectories || []));
  if (filtered.length === 0) return false;
  const activeSelectedId = state.rightMode === "inspector" ? state.selectedId : null;
  const idx = activeSelectedId ? filtered.findIndex((it) => it.id === activeSelectedId) : -1;
  const nextIdx =
    idx < 0
      ? delta > 0
        ? 0
        : filtered.length - 1
      : Math.max(0, Math.min(filtered.length - 1, idx + delta));
  const target = filtered[nextIdx];
  if (!target || target.id === activeSelectedId) return false;

  const listEl = container.querySelector("#tr-list-scroll");
  const focusInList = Boolean(listEl?.contains(document.activeElement));

  state.selectedId = target.id;
  state.rightMode = "inspector";
  state.timelineFilter = "all";
  state.timelineLimit = TIMELINE_INITIAL_ITEMS;
  state.rawSearch = "";
  state.payloadSearch = "";
  state.openDetails.clear();
  state.closedDetails.clear();
  state.expandedLargeBlocks.clear();
  state.mobilePane = "detail";
  syncMobilePaneClass(container);
  updateModeButtons(container);
  ctx.onSelectTrajectory?.(target.id);

  if (listEl) {
    listEl.querySelector(".df-list-notice")?.remove();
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
    renderRightPane(container, ctx);
    return;
  }
  if (state.detailCache.has(id) || state.errorCache.has(id)) {
    state.loadingId = null;
    renderRightPane(container, ctx);
    return;
  }
  void loadDetail(id);
}

function revision(item) {
  return (
    item &&
    JSON.stringify([item.receivedAt, item.runId, item.runCount, item.turnCount, item.sizeBytes])
  );
}

export async function refreshTrajectoryDetails(items, manual, visible) {
  const active = new Set(
    !visible
      ? []
      : state.rightMode === "compare"
        ? state.compareIds
        : state.rightMode === "inspector" && state.selectedId
          ? [state.selectedId]
          : [],
  );
  const requests = [];
  for (const item of items) {
    const id = item.id;
    const cached = state.detailCache.get(id);
    const pending = state.inFlight.get(id);
    const stale = (pending?.revision ?? state.revisions.get(id)) !== revision(item);
    if (!active.has(id)) {
      if (stale) {
        state.detailCache.delete(id);
        clearProjectedStateForId(id);
        state.errorCache.delete(id);
        state.revisions.delete(id);
        state.inFlight.delete(id);
      }
      continue;
    }
    if (
      manual ||
      (stale && (cached || pending || state.errorCache.has(id))) ||
      (cached && state.errorCache.has(id))
    ) {
      requests.push(loadDetail(id, true, item));
    }
    active.delete(id);
  }
  if (manual) for (const id of active) requests.push(loadDetail(id, true));
  return (await Promise.all(requests)).filter(Boolean);
}

function buildProjectedDocFromOverview(ov, fallbackSizeBytes = 0) {
  const base = ov?.trajectory && typeof ov.trajectory === "object" ? ov.trajectory : {};
  return {
    ...base,
    _projected: true,
    _sizeBytes: Number(ov?.sizeBytes || fallbackSizeBytes || 0),
    _sections: ov?.sections || {},
    _timelineCounts: ov?.timelineCounts || {},
  };
}

function rerenderActiveProjectedTabBody(id, opts = {}) {
  const container = state.lastContainer;
  const ctx = state.lastCtx;
  if (
    !container?.isConnected ||
    container.dataset.view !== "trajectories" ||
    !ctx ||
    state.rightMode !== "inspector" ||
    state.selectedId !== id
  ) {
    return null;
  }
  const pane = container.querySelector("#tr-inspector-pane");
  const doc = state.detailCache.get(id);
  if (!pane || !doc) return null;
  const item = (ctx.trajectories || []).find((row) => row.id === id) || null;
  swapDetailBody(pane, doc, item, id, { skipScrollClamp: true, ...opts });
  return pane;
}

async function loadProjectedEventsPage(
  id,
  filter = "all",
  { offset = 0, limit = PROJECTED_EVENTS_PAGE_SIZE, tail = false, mode = "replace" } = {},
) {
  if (!id) return;
  const cacheKey = `${id}:${filter}`;
  const prev = state.projectedEventsCache.get(cacheKey);
  if (prev?.loading && mode === "replace" && !tail && offset === prev.offset) {
    return;
  }
  const seq = (prev?.seq || 0) + 1;
  const nextEntry = {
    items: prev?.items || [],
    offset: prev?.offset ?? 0,
    total: prev?.total ?? 0,
    hasMore: Boolean(prev?.hasMore),
    hasPrev: Boolean(prev?.hasPrev),
    toolMetaById: prev?.toolMetaById || {},
    loading: true,
    error: null,
    seq,
  };
  state.projectedEventsCache.set(cacheKey, nextEntry);
  if (state.detailTab === "timeline" && state.timelineFilter === filter) {
    rerenderActiveProjectedTabBody(id);
  }

  try {
    const res = await api.getTrajectoryEvents(id, { filter, offset, limit, tail });
    const latest = state.projectedEventsCache.get(cacheKey);
    if (!latest || latest.seq !== seq) return;
    const incoming = Array.isArray(res?.items) ? res.items : [];
    const incomingMeta =
      res?.toolMetaById && typeof res.toolMetaById === "object" ? res.toolMetaById : {};
    const resOffset = Number(res?.offset || 0);
    const total = Number(res?.total || 0);

    let mergedItems = incoming;
    let mergedOffset = resOffset;
    let mergedHasMore = Boolean(res?.hasMore);
    let mergedHasPrev = Boolean(res?.hasPrev);
    let mergedMeta = { ...incomingMeta };

    if (mode === "append" && prev && resOffset === prev.offset + prev.items.length) {
      mergedItems = [...prev.items, ...incoming];
      mergedOffset = prev.offset;
      mergedHasPrev = prev.offset > 0;
      mergedHasMore = mergedOffset + mergedItems.length < total;
      mergedMeta = { ...(prev.toolMetaById || {}), ...incomingMeta };
    } else if (mode === "prepend" && prev && resOffset + incoming.length === prev.offset) {
      mergedItems = [...incoming, ...prev.items];
      mergedOffset = resOffset;
      mergedHasPrev = mergedOffset > 0;
      mergedHasMore = mergedOffset + mergedItems.length < total;
      mergedMeta = { ...(prev.toolMetaById || {}), ...incomingMeta };
    }

    state.projectedEventsCache.set(cacheKey, {
      items: mergedItems,
      offset: mergedOffset,
      total,
      hasMore: mergedHasMore,
      hasPrev: mergedHasPrev,
      toolMetaById: mergedMeta,
      loading: false,
      error: null,
      seq,
    });
    const doc = state.detailCache.get(id);
    if (doc?._projected) {
      doc._timelineCounts = { ...(doc._timelineCounts || {}), [filter]: total };
    }
    if (state.detailTab === "timeline" && state.timelineFilter === filter) {
      const pane = rerenderActiveProjectedTabBody(id);
      if (tail && pane) {
        const timeline = pane.querySelector("#tr-detail-body .df-timeline");
        const cards = timeline?.querySelectorAll(".df-msg-card, .df-details, .df-subagent-card");
        const lastCard = cards && cards.length > 0 ? cards[cards.length - 1] : null;
        lastCard?.scrollIntoView({
          block: "end",
          behavior: prefersReducedMotion() ? "auto" : "smooth",
        });
      }
    }
  } catch (err) {
    const latest = state.projectedEventsCache.get(cacheKey);
    if (!latest || latest.seq !== seq) return;
    state.projectedEventsCache.set(cacheKey, {
      ...latest,
      loading: false,
      error: captureError(err, "error.loadFailed"),
    });
    if (state.detailTab === "timeline" && state.timelineFilter === filter) {
      rerenderActiveProjectedTabBody(id);
    }
  }
}

async function loadProjectedSection(id, section) {
  if (!id || !section) return;
  const key = `${id}:${section}`;
  if (state.projectedLoadedSections.has(key) || state.projectedSectionsLoading.has(key)) return;
  state.projectedSectionsLoading.add(key);
  state.projectedSectionsError.delete(key);
  try {
    const res = await api.getTrajectorySection(id, section);
    const doc = state.detailCache.get(id);
    if (!doc) return;
    if (section === "defs") {
      doc.contextDefinitions = res?.contextDefinitions ?? {};
    } else if (section === "payload") {
      doc.latestRequestPayload = res?.latestRequestPayload ?? null;
    } else if (section === "diagnostics") {
      doc.runRecords = Array.isArray(res?.runRecords) ? res.runRecords : [];
    }
    state.projectedLoadedSections.add(key);
  } catch (err) {
    state.projectedSectionsError.set(key, captureError(err, "error.loadFailed"));
  } finally {
    state.projectedSectionsLoading.delete(key);
    const tabMatches =
      (section === "defs" && state.detailTab === "defs") ||
      (section === "payload" && state.detailTab === "payload") ||
      (section === "diagnostics" && state.detailTab === "diag");
    if (tabMatches) {
      rerenderActiveProjectedTabBody(id);
    }
  }
}

async function loadFullRawDocument(id) {
  if (!id || state.fullDocLoadingId === id) return;
  state.fullDocLoadingId = id;
  if (state.detailTab === "raw") {
    rerenderActiveProjectedTabBody(id);
  }
  try {
    const res = await api.getTrajectory(id, { timeoutMs: 180_000 });
    const fullDoc = res?.trajectory ?? res;
    if (!Array.isArray(fullDoc?.runs)) throw new Error(t("traj.invalidData"));
    clearProjectedStateForId(id);
    putDetailCache(id, fullDoc);
    rerenderActiveInspector();
  } catch (err) {
    if (state.fullDocLoadingId === id) {
      state.fullDocLoadingId = null;
    }
    if (err?.status !== 401) {
      showToast(err?.message || t("error.loadFailed"), "error");
    }
    if (state.detailTab === "raw") {
      rerenderActiveProjectedTabBody(id);
    }
  }
}

function hydrateProjectedToolLookup(doc, toolMetaById) {
  const base = buildToolLookup(doc);
  if (!toolMetaById || typeof toolMetaById !== "object") return base;
  const merged = new Map(base);
  for (const [key, meta] of Object.entries(toolMetaById)) {
    if (!key || !meta || typeof meta !== "object") continue;
    const prev = merged.get(key);
    merged.set(key, {
      ...(prev || {}),
      name: meta.name || prev?.name || "",
      status: meta.status || (meta.isError ? "failed" : prev?.status || ""),
      ok: meta.isError ? false : prev?.ok,
      durationMs: meta.durationMs ?? prev?.durationMs ?? null,
    });
  }
  return merged;
}

async function loadDetail(id, force = false, summary) {
  if (!id || (!force && state.inFlight.has(id))) return;
  if (!force && (state.detailCache.has(id) || state.errorCache.has(id))) {
    rerenderActiveInspector();
    return;
  }
  if (force) {
    clearProjectedStateForId(id);
  }
  const previous = state.detailCache.get(id);
  const item = summary ?? state.lastCtx?.trajectories?.find((row) => row.id === id);
  const request = { revision: revision(item) };
  state.inFlight.set(id, request);
  if (!previous) {
    state.errorCache.delete(id);
    state.loadingId = id;
    clearTimeout(state.skeletonTimer);
    state.skeletonTimer = setTimeout(() => {
      if (state.loadingId === id && (state.selectedId === id || state.compareIds.includes(id)))
        rerenderActiveInspector();
    }, 120);
  }
  let updated = false;
  try {
    const knownSizeBytes = Number(item?.sizeBytes || 0);
    const preferProjected = !item || knownSizeBytes > LARGE_TRAJECTORY_THRESHOLD_BYTES;
    let doc = null;

    if (preferProjected) {
      const ov = await api.getTrajectoryOverview(id);
      if (state.inFlight.get(id) !== request) return;
      const actualSize = Number(ov?.sizeBytes || knownSizeBytes || 0);
      if (ov?.projected && actualSize > LARGE_TRAJECTORY_THRESHOLD_BYTES) {
        doc = buildProjectedDocFromOverview(ov, actualSize);
      } else {
        try {
          const fullRes = await api.getTrajectory(id);
          if (state.inFlight.get(id) !== request) return;
          doc = fullRes?.trajectory ?? fullRes;
        } catch (fullErr) {
          if (fullErr?.code === "TIMEOUT" && ov?.projected) {
            doc = buildProjectedDocFromOverview(ov, actualSize);
          } else {
            throw fullErr;
          }
        }
      }
    } else {
      try {
        const res = await api.getTrajectory(id);
        if (state.inFlight.get(id) !== request) return;
        doc = res?.trajectory ?? res;
      } catch (fullErr) {
        if (fullErr?.code === "TIMEOUT") {
          const ov = await api.getTrajectoryOverview(id);
          if (state.inFlight.get(id) !== request) return;
          doc = buildProjectedDocFromOverview(ov, knownSizeBytes);
        } else {
          throw fullErr;
        }
      }
    }

    if (!Array.isArray(doc?.runs)) throw new Error(t("traj.invalidData"));
    if (
      Number(doc.meta?.receivedAt) <
      Math.max(item?.receivedAt ?? 0, previous?.meta?.receivedAt ?? 0)
    )
      throw new Error(t("error.loadFailed"));
    putDetailCache(id, doc);
    if (!item?.runSources && state.lastContainer?.dataset.view === "trajectories") {
      const badge = state.lastContainer.querySelector(
        `[data-traj-id="${CSS.escape(id)}"] .df-run-count`,
      );
      if (badge && item) badge.outerHTML = runBadge(item);
    }
    state.revisions.set(id, request.revision);
    state.errorCache.delete(id);
    updated = true;

    if (doc._projected && state.rightMode === "inspector" && state.selectedId === id) {
      if (state.detailTab === "timeline") {
        void loadProjectedEventsPage(id, state.timelineFilter, {
          offset: 0,
          limit: PROJECTED_EVENTS_PAGE_SIZE,
          mode: "replace",
        });
      } else if (state.detailTab === "defs" && doc._sections?.hasContextDefinitions) {
        void loadProjectedSection(id, "defs");
      } else if (state.detailTab === "payload" && doc._sections?.hasLatestRequestPayload) {
        void loadProjectedSection(id, "payload");
      } else if (state.detailTab === "diag" && (doc._sections?.runRecordCount || 0) > 0) {
        void loadProjectedSection(id, "diagnostics");
      }
    }
  } catch (err) {
    if (state.inFlight.get(id) !== request) return;
    const missing = err.status === 400 || err.status === 404;
    if (missing) {
      state.detailCache.delete(id);
      clearProjectedStateForId(id);
    }
    if (!previous) state.revisions.set(id, request.revision);
    const error = missing
      ? {
          i18nKey: "traj.notFoundTitle",
          message: "",
          fallbackKey: "traj.notFoundTitle",
          isNotFound: true,
        }
      : { ...captureError(err, "error.loadFailed"), isNotFound: false };
    state.errorCache.set(id, error);
    return error;
  } finally {
    if (state.inFlight.get(id) === request) {
      state.inFlight.delete(id);
      if (state.loadingId === id) {
        clearTimeout(state.skeletonTimer);
        state.skeletonTimer = null;
        state.loadingId = null;
      }
      if (
        (updated || !state.detailCache.has(id)) &&
        ((state.rightMode === "inspector" && state.selectedId === id) ||
          (state.rightMode === "compare" && state.compareIds.includes(id)))
      ) {
        rerenderActiveInspector(previous);
      }
    }
  }
}

function runBadge(item) {
  const doc = state.detailCache.get(item.id);
  const sources = item.runSources ?? doc?.runs?.map((run) => run.source) ?? [];
  const count = item.runCount ?? doc?.runs?.length;
  const turns =
    typeof item.turnCount === "number" && Number.isFinite(item.turnCount) && item.turnCount > 0
      ? item.turnCount
      : typeof doc?.summary?.turnCount === "number" && doc.summary.turnCount > 0
        ? doc.summary.turnCount
        : null;
  if (count == null && turns == null) return "";
  const zh = getLocale() === "zh-CN";
  const labels = new Set(
    sources
      .map(
        (source) =>
          ({
            "server-remote": zh ? "远控" : "Remote",
            user: zh ? "手动" : "Manual",
            a2a: "A2A",
            runtime: zh ? "运行时" : "Runtime",
            system: zh ? "系统" : "System",
          })[source],
      )
      .filter((v) => typeof v === "string"),
  );
  const source = labels.size > 1 ? (zh ? "混合" : "Mixed") : [...labels][0];
  const runNum = count ?? 0;
  const hasMultiTurns = turns !== null && turns > runNum;
  const isLarge = (turns !== null && turns >= 50) || (item.toolCalls || 0) >= 100;
  const parts = [];
  if (source) parts.push(source);
  if (hasMultiTurns) {
    if (runNum > 1) {
      parts.push(zh ? `${formatNumber(runNum)} 次` : `${formatNumber(runNum)} runs`);
    }
    parts.push(zh ? `${formatNumber(turns)} 轮` : `${formatNumber(turns)} turns`);
  } else if (count != null) {
    parts.push(
      zh
        ? `${formatNumber(runNum)} 次`
        : `${formatNumber(runNum)} ${runNum === 1 ? "run" : "runs"}`,
    );
  }
  const tooltipParts = [];
  if (count != null) {
    tooltipParts.push(
      zh
        ? `${formatNumber(runNum)} 次执行`
        : `${formatNumber(runNum)} ${runNum === 1 ? "run" : "runs"}`,
    );
  }
  if (turns !== null) {
    tooltipParts.push(zh ? `${formatNumber(turns)} 个回合` : `${formatNumber(turns)} turns`);
  }
  if (typeof item.toolCalls === "number" && item.toolCalls > 0) {
    tooltipParts.push(`${formatNumber(item.toolCalls)} ${t("traj.toolsShort")}`);
  }
  const pillCls = isLarge ? "df-pill df-pill-accent df-run-count" : "df-pill df-run-count";
  return `<span class="${pillCls}" title="${esc(tooltipParts.join(" · "))}">${esc(parts.join(" · "))}</span>`;
}

function showNewRuns(pane, added, doc, item, id) {
  const zh = getLocale() === "zh-CN";
  const notice = document.createElement("div");
  notice.className = "df-new-runs";
  notice.unread = new Set(added.map((run) => run.runId));
  notice.setAttribute("role", "status");
  notice.innerHTML = `<button type="button" class="df-btn df-btn-sm df-btn-accent-subtle" data-jump-new>${zh ? `已更新 ${added.length} 轮 · 查看新增` : `${added.length} new run(s) · View updates`} ↓</button><button type="button" class="df-btn df-btn-sm df-btn-ghost" aria-label="${esc(t("common.close"))}">×</button>`;
  notice.lastElementChild.onclick = () => notice.remove();
  notice.firstElementChild.onclick = () => {
    notice.remove();
    const resetFilter = !["all", "runs"].includes(state.timelineFilter);
    if (resetFilter) {
      state.timelineFilter = "all";
      state.timelineLimit = TIMELINE_INITIAL_ITEMS;
    }
    if (state.detailTab !== "timeline") switchDetailTab(pane, doc, item, id, "timeline");
    else if (resetFilter) swapDetailBody(pane, doc, item, id);
    ensureTimelineRenderedUpTo(pane, (entry) => entry.runId === added[0].runId);
    const target = pane.querySelector(`[data-run-id="${CSS.escape(added[0].runId)}"]`);
    if (target) {
      target.tabIndex = -1;
      target.focus({ preventScroll: true });
      target.scrollIntoView({ block: "start" });
    }
  };
  pane.append(notice);
}

function trajectoryClientKey(item) {
  if (item?.clientId) return item.clientId;
  if (item?.clientName) return `name:${item.clientName}`;
  return "";
}

function resolveClientForTrajectory(item, clients) {
  if (!item) return null;
  const list = Array.isArray(clients) ? clients : [];
  if (item.clientId) {
    return list.find((c) => c.clientId === item.clientId) || null;
  }
  if (item.clientName) {
    const exactSynth = list.find((c) => c.clientId === `name:${item.clientName}`);
    if (exactSynth) return exactSynth;
    const byName = list.filter((c) => c.clientName === item.clientName);
    if (byName.length === 1) return byName[0];
  }
  return null;
}

export function resolveTrajectoryContinueTarget(doc, indexItem, renderedId, clients) {
  const meta = doc?.meta && typeof doc.meta === "object" ? doc.meta : {};
  const rawConvId =
    meta.conversationId ||
    indexItem?.conversationId ||
    (typeof renderedId === "string" && renderedId.startsWith("conv-") ? renderedId.slice(5) : "");
  const conversationId = String(rawConvId || "").trim();
  const rawClientId = String(meta.clientId || indexItem?.clientId || "").trim();
  const rawClientName = String(meta.clientName || indexItem?.clientName || "").trim();
  const matchedClient = resolveClientForTrajectory(
    { clientId: rawClientId, clientName: rawClientName },
    clients,
  );
  const resolvedClientId = String(
    (!matchedClient?.synthetic ? matchedClient?.clientId : "") || rawClientId || "",
  ).trim();
  const isSynthetic =
    Boolean(matchedClient?.synthetic) || !resolvedClientId || resolvedClientId.startsWith("name:");
  const canContinue = Boolean(conversationId && !isSynthetic);
  return {
    canContinue,
    conversationId,
    clientId: isSynthetic ? "" : resolvedClientId,
    online: Boolean(matchedClient && !matchedClient.synthetic && matchedClient.online),
    title: String(meta.title || indexItem?.title || "").trim(),
  };
}

function matchesClientFilter(item, filterKey, clients) {
  if (!filterKey) return true;
  if (filterKey.startsWith("name:")) {
    return item.clientName === filterKey.slice(5);
  }
  if (item.clientId === filterKey || item.clientName === filterKey) return true;
  if (!item.clientId && item.clientName) {
    const targetClient = (clients || []).find((c) => c.clientId === filterKey);
    if (targetClient?.clientName && targetClient.clientName === item.clientName) {
      const sameNameReal = (clients || []).filter(
        (c) => !c.synthetic && c.clientName === targetClient.clientName,
      );
      if (sameNameReal.length === 1) return true;
    }
  }
  return false;
}

function buildClientFilterOptions(items, clients) {
  const byKey = new Map();
  const knownList = Array.isArray(clients) ? clients : [];
  for (const c of knownList) {
    if (!c?.clientId) continue;
    if ((c.trajectoryCount || 0) <= 0 && !c.online && c.clientId !== state.client) continue;
    byKey.set(c.clientId, {
      key: c.clientId,
      label: c.clientName || c.clientId,
      online: Boolean(c.online),
      count: 0,
    });
  }
  for (const item of items || []) {
    if (!item || typeof item !== "object") continue;
    const matched = resolveClientForTrajectory(item, knownList);
    const key = matched?.clientId || trajectoryClientKey(item);
    if (!key) continue;
    const existing = byKey.get(key) ?? {
      key,
      label: matched?.clientName || item.clientName || item.clientId || key,
      online: Boolean(matched?.online),
      count: 0,
    };
    existing.count += 1;
    byKey.set(key, existing);
  }
  if (state.client && !byKey.has(state.client)) {
    byKey.set(state.client, {
      key: state.client,
      label: state.client.startsWith("name:") ? state.client.slice(5) : state.client,
      online: false,
      count: 0,
    });
  }
  const entries = [...byKey.values()].sort(
    (a, b) =>
      Number(b.online) - Number(a.online) || b.count - a.count || a.label.localeCompare(b.label),
  );
  return `<option value="">${esc(t("traj.allClients"))} (${entries.length})</option>${entries
    .map(
      (entry) =>
        `<option value="${esc(entry.key)}" ${state.client === entry.key ? "selected" : ""}>${entry.online ? "● " : "○ "}${esc(entry.label)} (${entry.count})</option>`,
    )
    .join("")}`;
}

function filterItems(items) {
  const q = state.search.trim().toLowerCase();
  const clients = state.lastCtx?.allClients || state.lastCtx?.clients || [];
  return (items || []).filter((item) => {
    if (!item || typeof item !== "object") return false;
    const outcome = String(item.outcome || "").toLowerCase();
    if (state.outcome !== "all" && outcome !== state.outcome) return false;
    if (state.issuesOnly && !item.hasIssues && outcome !== "failed" && outcome !== "aborted") {
      return false;
    }
    if (state.client && !matchesClientFilter(item, state.client, clients)) return false;
    if (state.signal && !(Array.isArray(item.signals) && item.signals.includes(state.signal))) {
      return false;
    }
    if (state.model && item.model !== state.model) return false;
    if (state.origin && item.origin !== state.origin) return false;
    if (state.version && item.extensionVersion !== state.version) return false;
    if (state.triageStatus) {
      const currentTriage = item.triageStatus || "untriaged";
      if (currentTriage !== state.triageStatus) return false;
      if (
        state.triageStatus === "untriaged" &&
        !item.hasIssues &&
        outcome !== "failed" &&
        outcome !== "aborted"
      ) {
        return false;
      }
    }
    if (!q) return true;
    const haystack = [
      item.id,
      item.title,
      item.origin,
      item.model,
      item.extensionVersion,
      item.clientId,
      item.clientName,
      item.conversationId,
      item.runId,
      item.triageNote,
      ...(Array.isArray(item.signals) ? item.signals : []),
      ...(Array.isArray(item.triageTags) ? item.triageTags : []),
    ]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();
    return haystack.includes(q);
  });
}

function sortItems(items) {
  const list = [...items];
  if (state.sortBy === "duration") {
    list.sort((a, b) => Number(b.durationMs || 0) - Number(a.durationMs || 0));
  } else if (state.sortBy === "tokens") {
    list.sort((a, b) => Number(b.totalTokens || 0) - Number(a.totalTokens || 0));
  } else if (state.sortBy === "failures") {
    list.sort(
      (a, b) =>
        Number(b.toolFailures || 0) - Number(a.toolFailures || 0) ||
        Number(b.receivedAt || 0) - Number(a.receivedAt || 0),
    );
  } else if (state.sortBy === "cacheAsc") {
    list.sort((a, b) => {
      const ca = typeof a.avgCacheHitRatio === "number" ? a.avgCacheHitRatio : 2;
      const cb = typeof b.avgCacheHitRatio === "number" ? b.avgCacheHitRatio : 2;
      return ca - cb;
    });
  } else {
    list.sort((a, b) => Number(b.receivedAt || 0) - Number(a.receivedAt || 0));
  }
  return list;
}

function collectFacets(items) {
  const signals = new Set();
  const models = new Set();
  const origins = new Set();
  const versions = new Set();
  for (const item of items || []) {
    if (!item || typeof item !== "object") continue;
    for (const s of Array.isArray(item.signals) ? item.signals : []) signals.add(s);
    if (item.model) models.add(item.model);
    if (item.origin) origins.add(item.origin);
    if (item.extensionVersion) versions.add(item.extensionVersion);
  }
  return {
    signals: [...signals].sort(),
    models: [...models].sort(),
    origins: [...origins].sort(),
    versions: [...versions].sort((a, b) => b.localeCompare(a, undefined, { numeric: true })),
  };
}

function buildSelectOptions(values, selected, allLabel, formatter = null) {
  const opts = [...values];
  if (selected && !opts.includes(selected)) opts.unshift(selected);
  return `<option value="">${esc(allLabel)} (${values.length})</option>${opts
    .map(
      (v) =>
        `<option value="${esc(v)}" ${selected === v ? "selected" : ""}>${esc(formatter ? formatter(v) : v)}</option>`,
    )
    .join("")}`;
}

function syncFacetSelects(container, items) {
  const f = collectFacets(items);
  const clients = state.lastCtx?.allClients || state.lastCtx?.clients || [];
  const clientEl = container.querySelector("#tr-client-select");
  if (clientEl && document.activeElement !== clientEl) {
    clientEl.innerHTML = buildClientFilterOptions(items, clients);
  }
  const patch = (selId, values, current, label, formatter) => {
    const el = container.querySelector(selId);
    if (!el || document.activeElement === el) return;
    el.innerHTML = buildSelectOptions(values, current, label, formatter);
  };
  patch("#tr-signal-select", f.signals, state.signal, t("traj.allSignals"), formatSignalLabel);
  patch("#tr-model-select", f.models, state.model, t("traj.allModels"));
  patch("#tr-origin-select", f.origins, state.origin, t("traj.allOrigins"));
  patch("#tr-version-select", f.versions, state.version, t("traj.allVersions"));
}

function syncInspectorSignalPills(container) {
  container?.querySelectorAll("[data-filter-signal]").forEach((btn) => {
    const active = btn.getAttribute("data-filter-signal") === state.signal && Boolean(state.signal);
    btn.classList.toggle("is-active", active);
    btn.setAttribute("aria-pressed", String(active));
  });
}

function hasAnyActiveFilter() {
  return Boolean(
    state.search.trim() ||
      state.outcome !== "all" ||
      state.issuesOnly ||
      state.client ||
      state.signal ||
      state.model ||
      state.origin ||
      state.version ||
      state.triageStatus,
  );
}

export function invalidateTrajectoryDetailCache(id, overwritten = false) {
  if (!id) return;
  if (overwritten) {
    state.detailCache.delete(id);
    clearProjectedStateForId(id);
    state.errorCache.delete(id);
    state.revisions.delete(id);
    if (
      state.rightMode === "inspector" &&
      state.selectedId === id &&
      state.lastContainer?.isConnected
    ) {
      void loadDetail(id, true);
    }
  }
}

function hasAnyRunningLiveRun(ctx = state.lastCtx) {
  if (
    state.rightMode === "live" &&
    state.selectedLiveRunId &&
    state.liveRunDetail?.runId === state.selectedLiveRunId &&
    state.liveRunDetail.status === "running" &&
    !state.liveRunDetail._removed
  ) {
    return true;
  }
  const liveRuns = Array.isArray(ctx?.liveRuns) ? ctx.liveRuns : [];
  return liveRuns.some((r) => r && r.status === "running");
}

function syncLiveRunClock(ctx = state.lastCtx) {
  const container = state.lastContainer;
  const shouldRun =
    Boolean(container?.isConnected) &&
    container.dataset.view === "trajectories" &&
    hasAnyRunningLiveRun(ctx);
  if (!shouldRun) {
    if (state.liveRunClock) {
      clearInterval(state.liveRunClock);
      state.liveRunClock = null;
    }
    return;
  }
  if (state.liveRunClock) return;
  state.liveRunClock = setInterval(() => {
    const activeContainer = state.lastContainer;
    if (
      !activeContainer?.isConnected ||
      activeContainer.dataset.view !== "trajectories" ||
      !hasAnyRunningLiveRun(state.lastCtx)
    ) {
      if (state.liveRunClock) {
        clearInterval(state.liveRunClock);
        state.liveRunClock = null;
      }
      return;
    }
    const nowMs = Date.now();
    for (const el of activeContainer.querySelectorAll("[data-live-elapsed-start]")) {
      const startedAt = Number(el.getAttribute("data-live-elapsed-start"));
      if (!Number.isFinite(startedAt) || startedAt <= 0) continue;
      el.textContent = formatDuration(Math.max(0, nowMs - startedAt));
    }
  }, 1000);
}

function resolveArchivedLiveStatus(finalizedTrajectoryId, prevStatus) {
  const archived = finalizedTrajectoryId
    ? (state.lastCtx?.trajectories || []).find((it) => it?.id === finalizedTrajectoryId)
    : null;
  const outcome = String(archived?.outcome || "").toLowerCase();
  if (outcome === "failed" || outcome === "aborted" || outcome === "completed") {
    return outcome;
  }
  if (prevStatus === "running" || prevStatus === "disconnected") return "completed";
  return prevStatus || "completed";
}

function markSelectedLiveRunRemoved(finalizedTrajectoryId, reason = null) {
  // Invalidate any in-flight HTTP getLiveRun fetch so a late response cannot overwrite terminal/lost state.
  state.liveRunLoadSeq += 1;
  state.liveRunLoading = false;
  const prevFinalizedId = state.liveRunFinalizedId;
  if (finalizedTrajectoryId) {
    state.liveRunFinalizedId = finalizedTrajectoryId;
  }
  const effectiveFinalizedId = finalizedTrajectoryId || state.liveRunFinalizedId || null;
  const detail = state.liveRunDetail;
  if (!detail) {
    syncLiveRunClock();
    return Boolean(finalizedTrajectoryId && finalizedTrajectoryId !== prevFinalizedId);
  }
  if (effectiveFinalizedId) {
    const nextStatus = resolveArchivedLiveStatus(effectiveFinalizedId, detail.status);
    if (
      detail._removed &&
      detail.finalizedTrajectoryId === effectiveFinalizedId &&
      !detail._lostReason &&
      detail.status === nextStatus
    ) {
      syncLiveRunClock();
      return false;
    }
    const endedAt = detail.endedAt || Date.now();
    const durationMs =
      detail.status === "running"
        ? Math.max(0, endedAt - Number(detail.startedAt || endedAt))
        : Number(detail.durationMs || Math.max(0, endedAt - Number(detail.startedAt || endedAt)));
    state.liveRunDetail = {
      ...detail,
      _removed: true,
      _lostReason: null,
      _awaitingAuthoritativeSteps: false,
      revision: Number(detail.revision ?? 0) + 1,
      status: nextStatus,
      endedAt,
      durationMs,
      finalizedTrajectoryId: effectiveFinalizedId,
    };
    syncLiveRunClock();
    return true;
  }
  const lostReason = reason || "expired";
  const nextStatus = detail.status === "running" ? "disconnected" : detail.status;
  if (
    detail._removed &&
    !detail.finalizedTrajectoryId &&
    detail._lostReason === lostReason &&
    detail.status === nextStatus
  ) {
    syncLiveRunClock();
    return false;
  }
  const endedAt = detail.endedAt || Date.now();
  const durationMs =
    detail.status === "running"
      ? Math.max(0, endedAt - Number(detail.startedAt || endedAt))
      : Number(detail.durationMs || Math.max(0, endedAt - Number(detail.startedAt || endedAt)));
  state.liveRunDetail = {
    ...detail,
    _removed: true,
    _lostReason: lostReason,
    _awaitingAuthoritativeSteps: false,
    revision: Number(detail.revision ?? 0) + 1,
    status: nextStatus,
    endedAt,
    durationMs,
  };
  syncLiveRunClock();
  return true;
}

function reconcileSelectedLiveRun(ctx) {
  if (state.rightMode !== "live" || !state.selectedLiveRunId) return "none";
  const runId = state.selectedLiveRunId;
  const activeSummary = (ctx?.liveRuns || []).find((r) => r.runId === runId) || null;
  if (activeSummary) {
    const existing = state.liveRunDetail;
    const isLost = Boolean(existing?._removed && !state.liveRunFinalizedId);
    const epochReset = Boolean(
      existing &&
        !state.liveRunFinalizedId &&
        ((Number(existing.startedAt || 0) > 0 &&
          Number(activeSummary.startedAt || 0) > 0 &&
          Number(activeSummary.startedAt) !== Number(existing.startedAt)) ||
          (Number(activeSummary.revision ?? 0) > 0 &&
            Number(existing.revision ?? 0) > 0 &&
            Number(activeSummary.revision) < Number(existing.revision))),
    );
    if (isLost || epochReset) {
      const recovered = applyLiveRunUpdateToState(activeSummary, null);
      if (recovered) return "recovered";
    }
    return "active";
  }
  const archived = (ctx?.trajectories || []).find((it) => it?.runId === runId);
  if (archived?.id) {
    return markSelectedLiveRunRemoved(archived.id, "archived") ? "archived" : "none";
  }
  if (state.liveRunFinalizedId) {
    return markSelectedLiveRunRemoved(state.liveRunFinalizedId, "archived") ? "archived" : "none";
  }
  if (state.liveRunDetail) {
    return markSelectedLiveRunRemoved(null, "expired") ? "lost" : "none";
  }
  closeLiveRunSubscription();
  state.selectedLiveRunId = null;
  state.liveRunDetail = null;
  state.liveRunFinalizedId = null;
  state.rightMode = state.selectedId ? "inspector" : "analytics";
  return "cleared";
}

export function handleLiveRunEventFromWs(ev, ctx) {
  if (ctx) state.lastCtx = ctx;
  const activeCtx = state.lastCtx || ctx;
  const container = state.lastContainer;
  if (ev?.kind === "snapshot") {
    const outcome = reconcileSelectedLiveRun(activeCtx);
    if (outcome === "recovered" && state.selectedLiveRunId && container) {
      if (!state.liveRunUnsub) {
        attachLiveRunSubscription(state.selectedLiveRunId, container, activeCtx);
      } else if (state.liveRunDetail?._awaitingAuthoritativeSteps) {
        fetchLiveRunAuthoritativeSnapshot(state.selectedLiveRunId, container, activeCtx);
      }
    }
    if (container?.isConnected && container.dataset.view === "trajectories") {
      renderListOnly(container, activeCtx);
      if (outcome !== "none" && outcome !== "active") {
        syncMobilePaneClass(container);
        renderRightPane(container, activeCtx);
      }
    }
    return;
  }
  if (
    ev?.kind === "removed" &&
    state.rightMode === "live" &&
    state.selectedLiveRunId === ev.runId
  ) {
    const changed = markSelectedLiveRunRemoved(ev.finalizedTrajectoryId || null, ev.reason || null);
    if (container?.isConnected && container.dataset.view === "trajectories") {
      renderListOnly(container, activeCtx);
      if (changed) {
        renderRightPane(container, activeCtx);
      }
    }
    return;
  }
  if (
    ev?.kind === "updated" &&
    state.rightMode === "live" &&
    state.selectedLiveRunId === ev.run?.runId
  ) {
    // When live-run:<runId> detail subscription is active, summary events on "live-runs"
    // only refresh the left list; the detail pane updates once from the canonical detail
    // frame (which carries `step`) to avoid duplicate summary+detail redraws per step.
    const shouldUpdateDetailFromSummary = !state.liveRunUnsub || Boolean(ev.step);
    const detailChanged = shouldUpdateDetailFromSummary
      ? applyLiveRunUpdateToState(ev.run, ev.step)
      : false;
    if (detailChanged && state.liveRunDetail?._awaitingAuthoritativeSteps && container) {
      fetchLiveRunAuthoritativeSnapshot(ev.run.runId, container, activeCtx);
    }
    if (container?.isConnected && container.dataset.view === "trajectories") {
      renderListOnly(container, activeCtx);
      if (detailChanged) {
        renderRightPane(container, activeCtx);
      }
    }
    return;
  }
  if (container?.isConnected && container.dataset.view === "trajectories") {
    const splitRoot = container.querySelector("#tr-split-root");
    if (splitRoot) {
      const hasAny =
        (activeCtx?.trajectories?.length || 0) > 0 || (activeCtx?.liveRuns?.length || 0) > 0;
      splitRoot.classList.toggle("is-empty-dataset", !hasAny);
    }
    renderListOnly(container, activeCtx);
  }
}

function stepSeqFromId(id) {
  if (typeof id !== "string") return Number.POSITIVE_INFINITY;
  const idx = id.lastIndexOf(":");
  if (idx < 0) return Number.POSITIVE_INFINITY;
  const n = Number(id.slice(idx + 1));
  return Number.isFinite(n) ? n : Number.POSITIVE_INFINITY;
}

function stepSignature(step) {
  if (!step || typeof step !== "object") return "";
  return JSON.stringify([
    step.id ?? "",
    step.eventType ?? "",
    Number(step.ts || 0),
    step.callId ?? "",
    step.name ?? "",
    step.model ?? "",
    step.status ?? "",
    step.durationMs ?? null,
    step.prompt ?? "",
    step.argsPreview ?? "",
    step.resultPreview ?? "",
    step.error ?? "",
    step.tokens ?? null,
  ]);
}

function mergeLiveRunSnapshotToState(incomingRun) {
  if (!incomingRun?.runId) return false;
  const existing = state.liveRunDetail;
  if (existing && existing.runId === incomingRun.runId) {
    if (existing._removed && (existing.finalizedTrajectoryId || state.liveRunFinalizedId)) {
      return false;
    }
    const recoveringFromLost = Boolean(
      (existing._removed || existing._awaitingAuthoritativeSteps) &&
        !existing.finalizedTrajectoryId &&
        !state.liveRunFinalizedId,
    );
    const existingSteps = Array.isArray(existing.steps) ? existing.steps : [];
    const incomingSteps = Array.isArray(incomingRun.steps) ? incomingRun.steps : [];
    const existingById = new Map();
    for (const s of existingSteps) {
      if (s?.id) existingById.set(s.id, s);
    }
    const hasStepCollision = incomingSteps.some((s) => {
      if (!s?.id) return false;
      const prev = existingById.get(s.id);
      return Boolean(prev && stepSignature(prev) !== stepSignature(s));
    });
    const startedAtChanged =
      Number(existing.startedAt || 0) > 0 &&
      Number(incomingRun.startedAt || 0) > 0 &&
      Number(incomingRun.startedAt) !== Number(existing.startedAt);
    const existingRev = Number(existing.revision ?? 0);
    const incomingRev = Number(incomingRun.revision ?? 0);
    if (
      !recoveringFromLost &&
      !hasStepCollision &&
      !startedAtChanged &&
      incomingRev > 0 &&
      existingRev > 0 &&
      incomingRev < existingRev
    ) {
      return false;
    }
    const isAuthoritativeReplace =
      recoveringFromLost ||
      hasStepCollision ||
      startedAtChanged ||
      (incomingRev > 0 && existingRev > 0 && incomingRev < existingRev);
    let mergedSteps;
    if (isAuthoritativeReplace) {
      mergedSteps = incomingSteps.length > 120 ? incomingSteps.slice(-120) : [...incomingSteps];
    } else {
      const mergedById = new Map();
      for (const s of incomingSteps) {
        if (s?.id) mergedById.set(s.id, s);
      }
      for (const s of existingSteps) {
        if (s?.id && !mergedById.has(s.id)) mergedById.set(s.id, s);
      }
      mergedSteps = [...mergedById.values()].sort((a, b) => {
        const seqDiff = stepSeqFromId(a.id) - stepSeqFromId(b.id);
        if (seqDiff !== 0 && Number.isFinite(seqDiff)) return seqDiff;
        return Number(a.ts || 0) - Number(b.ts || 0);
      });
      if (mergedSteps.length > 120) {
        mergedSteps.splice(0, mergedSteps.length - 120);
      }
    }
    const stepsChanged =
      mergedSteps.length !== existingSteps.length ||
      mergedSteps.some((s, i) => stepSignature(s) !== stepSignature(existingSteps[i]));
    const summaryChanged =
      Boolean(existing._removed) ||
      startedAtChanged ||
      incomingRev !== existingRev ||
      incomingRun.status !== existing.status ||
      (incomingRun.finalizedTrajectoryId || null) !== (existing.finalizedTrajectoryId || null) ||
      Number(incomingRun.stepCount ?? 0) !== Number(existing.stepCount ?? 0) ||
      (incomingRun.lastStepSummary || "") !== (existing.lastStepSummary || "") ||
      Number(incomingRun.modelCalls ?? 0) !== Number(existing.modelCalls ?? 0) ||
      Number(incomingRun.toolCalls ?? 0) !== Number(existing.toolCalls ?? 0) ||
      Number(incomingRun.totalTokens ?? 0) !== Number(existing.totalTokens ?? 0);
    if (!stepsChanged && !summaryChanged) {
      if (existing._awaitingAuthoritativeSteps) {
        state.liveRunDetail = { ...existing, _awaitingAuthoritativeSteps: false };
      }
      syncLiveRunClock();
      return false;
    }
    state.liveRunDetail = {
      ...existing,
      ...incomingRun,
      _removed: false,
      _lostReason: null,
      _awaitingAuthoritativeSteps: false,
      steps: mergedSteps,
    };
  } else {
    state.liveRunDetail = {
      ...incomingRun,
      _removed: false,
      _lostReason: null,
      _awaitingAuthoritativeSteps: false,
      steps: Array.isArray(incomingRun.steps) ? [...incomingRun.steps] : [],
    };
  }
  if (incomingRun.finalizedTrajectoryId) {
    state.liveRunFinalizedId = incomingRun.finalizedTrajectoryId;
  }
  syncLiveRunClock();
  return true;
}

function applyLiveRunUpdateToState(runSummary, step) {
  if (!runSummary) return false;
  const existing = state.liveRunDetail;
  let recoveringFromLost = false;
  let awaitingAuthoritative = false;
  let startedAtChanged = false;
  if (existing && existing.runId === runSummary.runId) {
    if (existing._removed && (existing.finalizedTrajectoryId || state.liveRunFinalizedId)) {
      return false;
    }
    recoveringFromLost = Boolean(
      existing._removed && !existing.finalizedTrajectoryId && !state.liveRunFinalizedId,
    );
    awaitingAuthoritative = Boolean(existing._awaitingAuthoritativeSteps);
    startedAtChanged =
      Number(existing.startedAt || 0) > 0 &&
      Number(runSummary.startedAt || 0) > 0 &&
      Number(runSummary.startedAt) !== Number(existing.startedAt);
    const existingRev = Number(existing.revision ?? 0);
    const incomingRev = Number(runSummary.revision ?? 0);
    const prevStepsForCheck = Array.isArray(existing.steps) ? existing.steps : [];
    const stepCollidesWithDifferent = Boolean(
      step?.id &&
        prevStepsForCheck.some(
          (s) => s?.id === step.id && stepSignature(s) !== stepSignature(step),
        ),
    );
    if (
      !recoveringFromLost &&
      !awaitingAuthoritative &&
      !startedAtChanged &&
      !stepCollidesWithDifferent &&
      incomingRev > 0 &&
      existingRev > 0 &&
      incomingRev < existingRev
    ) {
      return false;
    }
  }
  const prevSteps =
    existing && existing.runId === runSummary.runId && Array.isArray(existing.steps)
      ? existing.steps
      : [];
  let nextSteps = prevSteps;
  let stepsChanged = false;
  let nextAwaitingAuthoritative = awaitingAuthoritative;
  if (step && step.id) {
    const existingIdx = prevSteps.findIndex((s) => s?.id === step.id);
    const maxPrevSeq = prevSteps.reduce((max, s) => {
      const seq = stepSeqFromId(s?.id);
      return Number.isFinite(seq) && seq > max ? seq : max;
    }, 0);
    const incomingSeq = stepSeqFromId(step.id);
    if (existingIdx >= 0) {
      if (stepSignature(prevSteps[existingIdx]) !== stepSignature(step)) {
        // Same step.id with different payload indicates a fresh server cache epoch.
        nextSteps = [step];
        stepsChanged = true;
        nextAwaitingAuthoritative = Number(runSummary.stepCount ?? 1) > 1;
      }
    } else if (
      startedAtChanged ||
      ((recoveringFromLost || awaitingAuthoritative) &&
        Number(runSummary.stepCount ?? 0) === 1 &&
        Number.isFinite(incomingSeq) &&
        incomingSeq <= maxPrevSeq)
    ) {
      nextSteps = [step];
      stepsChanged = true;
      nextAwaitingAuthoritative = false;
    } else {
      nextSteps = [...prevSteps, step];
      if (nextSteps.length > 120) {
        nextSteps = nextSteps.slice(nextSteps.length - 120);
      }
      stepsChanged = true;
      if (recoveringFromLost || awaitingAuthoritative) {
        nextAwaitingAuthoritative = Number(runSummary.stepCount ?? 0) > nextSteps.length;
      }
    }
  } else if (recoveringFromLost || startedAtChanged) {
    // Summary arrived without authoritative steps: mark awaiting authoritative steps so a
    // subsequent detail snapshot/GET replaces any pre-disconnect steps cleanly.
    nextAwaitingAuthoritative = true;
    if (startedAtChanged && prevSteps.length > 0) {
      nextSteps = [];
      stepsChanged = true;
    }
  }
  const summaryChanged =
    !existing ||
    existing.runId !== runSummary.runId ||
    recoveringFromLost ||
    startedAtChanged ||
    Number(existing.revision ?? 0) !== Number(runSummary.revision ?? 0) ||
    existing.status !== runSummary.status ||
    (existing.finalizedTrajectoryId || null) !== (runSummary.finalizedTrajectoryId || null) ||
    Number(existing.stepCount ?? 0) !== Number(runSummary.stepCount ?? 0) ||
    (existing.lastStepSummary || "") !== (runSummary.lastStepSummary || "") ||
    Number(existing.modelCalls ?? 0) !== Number(runSummary.modelCalls ?? 0) ||
    Number(existing.toolCalls ?? 0) !== Number(runSummary.toolCalls ?? 0) ||
    Number(existing.totalTokens ?? 0) !== Number(runSummary.totalTokens ?? 0);
  if (!stepsChanged && !summaryChanged) {
    syncLiveRunClock();
    return false;
  }
  state.liveRunDetail = {
    ...runSummary,
    _removed: false,
    _lostReason: null,
    _awaitingAuthoritativeSteps: nextAwaitingAuthoritative,
    steps: nextSteps,
  };
  if (runSummary.finalizedTrajectoryId) {
    state.liveRunFinalizedId = runSummary.finalizedTrajectoryId;
  }
  syncLiveRunClock();
  return true;
}

function formatLiveStatusLabel(status) {
  if (status === "running") return t("traj.liveStatusRunning");
  if (status === "completed") return t("traj.liveStatusCompleted");
  if (status === "failed") return t("traj.liveStatusFailed");
  if (status === "aborted") return t("traj.liveStatusAborted");
  if (status === "disconnected") return t("traj.liveStatusDisconnected");
  return String(status || "");
}

function liveStatusPillClass(status) {
  if (status === "running") return "df-pill-green";
  if (status === "completed") return "df-pill-blue";
  if (status === "failed") return "df-pill-red";
  if (status === "aborted" || status === "disconnected") return "df-pill-amber";
  return "";
}

function fetchLiveRunAuthoritativeSnapshot(runId, container, ctx) {
  if (!runId) return;
  const seq = ++state.liveRunLoadSeq;
  void api
    .getLiveRun(runId)
    .then((res) => {
      if (seq !== state.liveRunLoadSeq || state.selectedLiveRunId !== runId) return;
      const wasLoading = state.liveRunLoading;
      state.liveRunLoading = false;
      const changed = res?.run ? mergeLiveRunSnapshotToState(res.run) : false;
      if (
        (changed || wasLoading) &&
        state.lastContainer?.isConnected &&
        state.rightMode === "live"
      ) {
        renderRightPane(state.lastContainer, state.lastCtx || ctx);
      }
    })
    .catch((err) => {
      if (seq !== state.liveRunLoadSeq || state.selectedLiveRunId !== runId) return;
      state.liveRunLoading = false;
      if (!state.liveRunDetail) {
        state.liveRunError =
          err?.status === 404 ? t("traj.liveNotFound") : err?.message || t("error.loadFailed");
      }
      if (state.lastContainer?.isConnected && state.rightMode === "live") {
        renderRightPane(state.lastContainer, state.lastCtx || ctx);
      }
    });
}

function attachLiveRunSubscription(runId, container, ctx) {
  if (!runId) return;
  closeLiveRunSubscription();
  state.liveRunUnsub = consoleWs.subscribe(`live-run:${runId}`, (ev) => {
    if (state.rightMode !== "live" || state.selectedLiveRunId !== runId) return;
    if (ev?.kind === "snapshot" && ev.run) {
      const wasLoading = state.liveRunLoading;
      const changed = mergeLiveRunSnapshotToState(ev.run);
      state.liveRunLoading = false;
      state.liveRunError = "";
      if (
        (changed || wasLoading) &&
        state.lastContainer?.isConnected &&
        state.rightMode === "live"
      ) {
        renderRightPane(state.lastContainer, state.lastCtx || ctx);
      }
    } else if (ev?.kind === "updated" && ev.run) {
      const wasLoading = state.liveRunLoading;
      const changed = applyLiveRunUpdateToState(ev.run, ev.step);
      state.liveRunLoading = false;
      if (changed && state.liveRunDetail?._awaitingAuthoritativeSteps) {
        fetchLiveRunAuthoritativeSnapshot(
          runId,
          state.lastContainer || container,
          state.lastCtx || ctx,
        );
      }
      if (
        (changed || wasLoading) &&
        state.lastContainer?.isConnected &&
        state.rightMode === "live"
      ) {
        renderRightPane(state.lastContainer, state.lastCtx || ctx);
      }
    } else if (ev?.kind === "removed") {
      const changed = markSelectedLiveRunRemoved(
        ev.finalizedTrajectoryId || null,
        ev.reason || null,
      );
      if (changed && state.lastContainer?.isConnected && state.rightMode === "live") {
        renderRightPane(state.lastContainer, state.lastCtx || ctx);
      }
    }
  });

  syncLiveRunClock(ctx);
  fetchLiveRunAuthoritativeSnapshot(runId, container, ctx);
}

async function recheckLostLiveRun(runId, container, ctx) {
  if (!runId || state.rightMode !== "live" || state.selectedLiveRunId !== runId) return;
  const activeCtx = state.lastCtx || ctx;
  const archivedLocal = (activeCtx?.trajectories || []).find((it) => it?.runId === runId);
  if (archivedLocal?.id) {
    if (markSelectedLiveRunRemoved(archivedLocal.id, "archived") && container?.isConnected) {
      renderRightPane(container, activeCtx);
    }
    return;
  }
  try {
    const res = await api.getLiveRun(runId);
    if (state.rightMode !== "live" || state.selectedLiveRunId !== runId) return;
    if (res?.run) {
      mergeLiveRunSnapshotToState(res.run);
      if (!state.liveRunUnsub) {
        attachLiveRunSubscription(runId, container, activeCtx);
      }
      if (container?.isConnected) {
        renderRightPane(container, state.lastCtx || activeCtx);
      }
      showToast(t("traj.liveRecoveredToast"), "success");
      return;
    }
  } catch (err) {
    if (err?.status && err.status !== 404) {
      showToast(err?.message || t("error.loadFailed"), "error");
      return;
    }
  }
  try {
    const listRes = await api.listTrajectories({ limit: 50 });
    if (state.rightMode !== "live" || state.selectedLiveRunId !== runId) return;
    const archived = (listRes?.items || []).find((it) => it?.runId === runId);
    if (archived?.id) {
      markSelectedLiveRunRemoved(archived.id, "archived");
      if (container?.isConnected) {
        renderRightPane(container, state.lastCtx || activeCtx);
      }
      return;
    }
  } catch {
    // ignore fallback list error
  }
  if (!state.liveRunUnsub) {
    attachLiveRunSubscription(runId, container, activeCtx);
  }
  showToast(t("traj.liveStillLostToast"), "info");
}

function openLiveRun(runId, container, ctx) {
  if (!runId) return;
  state.selectedLiveRunId = runId;
  state.selectedId = null;
  state.rightMode = "live";
  state.liveRunError = "";
  const listSummary = (ctx?.liveRuns || []).find((r) => r.runId === runId) || null;
  state.liveRunDetail = listSummary ? { ...listSummary, steps: [] } : null;
  state.liveRunFinalizedId = listSummary?.finalizedTrajectoryId || null;
  state.liveRunLoading = true;
  state.mobilePane = "detail";
  syncMobilePaneClass(container);
  updateModeButtons(container);
  renderListOnly(container, ctx);
  renderRightPane(container, ctx);
  attachLiveRunSubscription(runId, container, ctx);
}

function renderLiveRunsSectionHtml(ctx) {
  const liveRuns = Array.isArray(ctx?.liveRuns) ? ctx.liveRuns : [];
  if (liveRuns.length === 0) return "";
  const locale = getLocale();
  const runningCount = liveRuns.filter((r) => r.status === "running").length;
  return `
    <div class="df-live-runs-section" id="tr-live-runs-section">
      <div class="df-live-runs-head">
        <span class="df-ws-dot" aria-hidden="true"></span>
        <span>${esc(t("traj.liveSectionTitle"))}</span>
        <span class="df-nav-badge is-live" style="margin-left:auto">${runningCount || liveRuns.length}</span>
      </div>
      ${liveRuns
        .map((run) => {
          const isSelected = state.rightMode === "live" && state.selectedLiveRunId === run.runId;
          const isRunning = run.status === "running";
          const elapsed = isRunning
            ? Math.max(0, Date.now() - Number(run.startedAt || Date.now()))
            : Number(run.durationMs || 0);
          return `
            <div class="df-row is-clickable df-live-run-row ${isRunning ? "" : "is-terminal"} ${isSelected ? "is-selected" : ""}" role="option" aria-selected="${isSelected}" tabindex="0" data-live-run-id="${esc(run.runId)}">
              <div class="df-row-main">
                <div class="df-row-title">
                  <span class="df-pill ${liveStatusPillClass(run.status)}">${esc(formatLiveStatusLabel(run.status))}</span>
                  <span class="truncate" title="${esc(run.title || run.runId)}">${esc(run.title || run.runId)}</span>
                </div>
                <div class="df-row-meta">
                  ${run.clientName ? `<span class="df-client-badge-inline"><span class="df-live-dot ${isRunning ? "" : "is-off"}"></span><span class="truncate">${esc(run.clientName)}</span></span>` : ""}
                  ${run.model ? `<span class="mono truncate" style="max-width:120px">${esc(run.model)}</span>` : ""}
                  <span class="mono"${isRunning && Number(run.startedAt || 0) > 0 ? ` data-live-elapsed-start="${Number(run.startedAt)}"` : ""}>${esc(formatDuration(elapsed))}</span>
                  <span>${esc(t("traj.liveRowModelsTools", { m: Number(run.modelCalls || 0), t: Number(run.toolCalls || 0) }))}</span>
                  <span>${esc(formatRelativeTime(run.updatedAt || run.startedAt, locale))}</span>
                </div>
                ${
                  run.lastStepSummary
                    ? `<div class="df-live-run-step-preview" title="${esc(run.lastStepSummary)}">${isRunning ? `<span class="df-live-mini-pulse" aria-hidden="true"></span>` : ""}<span class="truncate">${esc(run.lastStepSummary)}</span></div>`
                    : ""
                }
              </div>
            </div>
          `;
        })
        .join("")}
    </div>
  `;
}

function formatLiveSourceLabel(source) {
  if (!source) return "";
  const zh = getLocale() === "zh-CN";
  const map = {
    "server-remote": zh ? "远控" : "Remote",
    user: zh ? "手动" : "Manual",
    a2a: "A2A",
    runtime: zh ? "运行时" : "Runtime",
    system: zh ? "系统" : "System",
  };
  return map[source] || String(source);
}

function formatLiveEventLabel(eventType) {
  switch (eventType) {
    case "run.start":
      return t("traj.liveEventStart");
    case "model.request":
      return t("traj.liveEventModelReq");
    case "model.response":
      return t("traj.liveEventModelRes");
    case "model.failure":
      return t("traj.liveEventModelErr");
    case "tool.call":
      return t("traj.liveEventToolCall");
    case "tool.result":
      return t("traj.liveEventToolRes");
    case "tool.failure":
      return t("traj.liveEventToolErr");
    case "run.end":
      return t("traj.liveEventEnd");
    default:
      return String(eventType || "");
  }
}

function formatLiveStepStatus(status, isPending = false) {
  if (isPending) return t("traj.liveStepRunning");
  const s = String(status || "").toLowerCase();
  if (!s) return "";
  if (s === "completed" || s === "complete" || s === "ok" || s === "stop" || s === "end_turn") {
    return t("traj.liveStepCompleted");
  }
  if (s === "failed" || s === "error") return t("traj.liveStepFailed");
  if (s === "aborted" || s === "cancelled" || s === "canceled") return t("traj.liveStepAborted");
  if (s === "planned") return t("traj.liveStepPlanned");
  if (s === "tool_calls" || s === "tool_use") return t("traj.livePlanTools");
  return String(status);
}

function liveStepStatusPillClass(status, isPending = false, isError = false) {
  if (isError) return "df-pill-red";
  if (isPending) return "df-pill-blue";
  const s = String(status || "").toLowerCase();
  if (s === "completed" || s === "complete" || s === "ok" || s === "stop" || s === "end_turn") {
    return "df-pill-green";
  }
  if (s === "failed" || s === "error") return "df-pill-red";
  if (s === "aborted" || s === "cancelled" || s === "canceled") return "df-pill-amber";
  return "";
}

function renderLiveKvChips(rawStr, kind = "args") {
  const str = String(rawStr || "").trim();
  if (!str) return "";
  if (str.startsWith("{") && str.endsWith("}")) {
    try {
      const parsed = JSON.parse(str);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        const chips = [];
        let omittedCount = 0;
        for (const [k, v] of Object.entries(parsed)) {
          if (k === "_omittedFields" && typeof v === "number" && v > 0) {
            omittedCount = v;
            continue;
          }
          if (v === "[REDACTED]" || v === "[REDACTED_URL]") {
            chips.push(
              `<span class="df-live-kv-chip is-muted"><span class="df-live-kv-k mono">${esc(k)}</span><span class="df-live-kv-v">${esc(t("traj.liveRedacted"))}</span></span>`,
            );
            continue;
          }
          const valStr = typeof v === "string" ? v : JSON.stringify(v);
          chips.push(
            `<span class="df-live-kv-chip" title="${esc(`${k}: ${valStr}`)}"><span class="df-live-kv-k mono">${esc(k)}</span><span class="df-live-kv-v mono">${esc(valStr)}</span></span>`,
          );
        }
        if (omittedCount > 0) {
          chips.push(
            `<span class="df-live-kv-chip is-muted"><span class="df-live-kv-v">+${formatNumber(omittedCount)} ${esc(t("traj.liveOmittedFields"))}</span></span>`,
          );
        }
        if (chips.length > 0) {
          return `<div class="df-live-kv-row"><span class="df-live-field-label">${esc(kind === "result" ? t("traj.liveResultLabel") : t("traj.liveArgsLabel"))}</span><div class="df-live-kv-list">${chips.join("")}</div></div>`;
        }
      }
    } catch {
      // fall through to pre
    }
  }
  return `<div class="df-live-kv-row is-block"><span class="df-live-field-label">${esc(kind === "result" ? t("traj.liveResultLabel") : t("traj.liveArgsLabel"))}</span><pre class="df-live-step-pre">${esc(str)}</pre></div>`;
}

function renderLiveToolObservation(rawStr) {
  const str = String(rawStr || "").trim();
  if (!str) return "";
  const obsChars = str.match(/^\[observation:\s*(\d+)\s*chars\]$/i);
  if (obsChars) {
    return `<div class="df-live-kv-row"><span class="df-live-field-label">${esc(t("traj.liveResultLabel"))}</span><span class="df-live-obs-pill">${esc(t("traj.liveObsChars", { n: formatNumber(Number(obsChars[1])) }))}</span></div>`;
  }
  const obsFields = str.match(/^\[observation:\s*(\d+)\s*fields\]$/i);
  if (obsFields) {
    return `<div class="df-live-kv-row"><span class="df-live-field-label">${esc(t("traj.liveResultLabel"))}</span><span class="df-live-obs-pill">${esc(t("traj.liveObsFields", { n: formatNumber(Number(obsFields[1])) }))}</span></div>`;
  }
  const obsItems = str.match(/^\[items:\s*(\d+)\]$/i);
  if (obsItems) {
    return `<div class="df-live-kv-row"><span class="df-live-field-label">${esc(t("traj.liveResultLabel"))}</span><span class="df-live-obs-pill">${esc(t("traj.liveObsItems", { n: formatNumber(Number(obsItems[1])) }))}</span></div>`;
  }
  if (/^\[redacted(?:\s+tool\s+observation)?\]$/i.test(str)) {
    return `<div class="df-live-kv-row"><span class="df-live-field-label">${esc(t("traj.liveResultLabel"))}</span><span class="df-live-obs-pill is-muted">${esc(t("traj.liveObsRedacted"))}</span></div>`;
  }
  return renderLiveKvChips(str, "result");
}

function renderLiveModelOutput(resultPreview) {
  const str = String(resultPreview || "").trim();
  if (!str) return "";
  if (str.startsWith("→ ")) {
    const tools = str
      .slice(2)
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (tools.length > 0) {
      return `
        <div class="df-live-kv-row">
          <span class="df-live-field-label">${esc(t("traj.livePlanTools"))}</span>
          <div class="df-live-kv-list">${tools.map((name) => `<span class="df-pill df-pill-accent mono">${esc(name)}</span>`).join("")}</div>
        </div>
      `;
    }
  }
  return `<div class="df-live-step-md df-chat-bubble-md">${renderSafeMarkdown(str)}</div>`;
}

function buildLiveTimelineItems(steps, isRunning) {
  const items = [];
  const pendingToolsByCallId = new Map();
  const pendingToolsByName = new Map();
  let openModelItem = null;

  for (let i = 0; i < steps.length; i += 1) {
    const step = steps[i];
    if (!step || typeof step !== "object") continue;

    if (step.eventType === "model.request") {
      openModelItem = {
        kind: "model",
        eventTypes: ["model.request"],
        requestStep: step,
        responseStep: null,
        ts: step.ts,
        model: step.model || "",
        pending: true,
        isError: false,
      };
      items.push(openModelItem);
      continue;
    }

    if (step.eventType === "model.response" || step.eventType === "model.failure") {
      const isErr = step.eventType === "model.failure" || step.status === "failed";
      if (openModelItem && !openModelItem.responseStep) {
        openModelItem.eventTypes.push(step.eventType);
        openModelItem.responseStep = step;
        openModelItem.ts = step.ts;
        openModelItem.model = step.model || openModelItem.model;
        openModelItem.pending = false;
        openModelItem.isError = isErr;
        openModelItem = null;
      } else {
        items.push({
          kind: "model",
          eventTypes: [step.eventType],
          requestStep: null,
          responseStep: step,
          ts: step.ts,
          model: step.model || "",
          pending: false,
          isError: isErr,
        });
      }
      continue;
    }

    // Any non-model step closes an unmatched model.request so it won't falsely pair later
    openModelItem = null;

    if (step.eventType === "tool.call") {
      const item = {
        kind: "tool",
        eventTypes: ["tool.call"],
        callStep: step,
        resultStep: null,
        ts: step.ts,
        name: step.name || "",
        callId: step.callId || "",
        model: step.model || "",
        pending: true,
        isError: step.status === "failed",
      };
      items.push(item);
      if (item.callId) {
        pendingToolsByCallId.set(item.callId, item);
      }
      if (item.name) {
        const list = pendingToolsByName.get(item.name) || [];
        list.push(item);
        pendingToolsByName.set(item.name, list);
      }
      continue;
    }

    if (step.eventType === "tool.result" || step.eventType === "tool.failure") {
      const isErr = step.eventType === "tool.failure" || step.status === "failed";
      let matched = null;
      if (step.callId && pendingToolsByCallId.has(step.callId)) {
        matched = pendingToolsByCallId.get(step.callId);
        pendingToolsByCallId.delete(step.callId);
        if (matched?.name && pendingToolsByName.has(matched.name)) {
          const arr = pendingToolsByName.get(matched.name).filter((x) => x !== matched);
          if (arr.length > 0) pendingToolsByName.set(matched.name, arr);
          else pendingToolsByName.delete(matched.name);
        }
      } else if (step.name && pendingToolsByName.has(step.name)) {
        const arr = pendingToolsByName.get(step.name);
        matched = arr.shift() || null;
        if (arr.length === 0) pendingToolsByName.delete(step.name);
        if (matched?.callId) pendingToolsByCallId.delete(matched.callId);
      }
      if (matched) {
        matched.eventTypes.push(step.eventType);
        matched.resultStep = step;
        matched.ts = step.ts;
        matched.pending = false;
        matched.isError = isErr;
      } else {
        items.push({
          kind: "tool",
          eventTypes: [step.eventType],
          callStep: null,
          resultStep: step,
          ts: step.ts,
          name: step.name || "",
          callId: step.callId || "",
          model: step.model || "",
          pending: false,
          isError: isErr,
        });
      }
      continue;
    }

    items.push({
      kind: step.eventType === "run.start" ? "start" : step.eventType === "run.end" ? "end" : "raw",
      eventTypes: [step.eventType],
      step,
      ts: step.ts,
      pending: false,
      isError: step.status === "failed",
    });
  }

  // Only the very last pending item is actively running when the run itself is still live
  for (let i = 0; i < items.length; i += 1) {
    items[i].isActive = Boolean(isRunning && items[i].pending && i === items.length - 1);
  }
  return items;
}

function renderLiveTimelineItem(item, index, detailTitle) {
  const eventTypesAttr = item.eventTypes.join(" ");

  if (item.kind === "start") {
    const step = item.step;
    const promptText = String(step.prompt || "").trim();
    const sameAsTitle =
      promptText &&
      detailTitle &&
      (promptText === detailTitle.trim() || detailTitle.trim().startsWith(promptText.slice(0, 60)));
    return `
      <div class="df-live-timeline-item is-start" data-event-type="${esc(eventTypesAttr)}">
        <div class="df-live-rail-col"><span class="df-live-rail-dot is-green" aria-hidden="true"></span></div>
        <div class="df-live-step-card">
          <div class="df-live-step-head">
            <span class="df-live-step-idx mono">#${index + 1}</span>
            <span class="df-pill df-pill-green">${esc(formatLiveEventLabel("run.start"))}</span>
            ${step.model ? `<span class="df-pill mono">${esc(step.model)}</span>` : ""}
            <span class="muted mono" style="margin-left:auto">${esc(formatTime(step.ts))}</span>
          </div>
          ${
            promptText && !sameAsTitle
              ? `<div class="df-live-step-body"><div class="df-live-step-prompt">${esc(promptText)}</div></div>`
              : promptText
                ? `<div class="df-live-step-body is-compact"><div class="df-live-step-prompt is-muted">${esc(promptText)}</div></div>`
                : ""
          }
        </div>
      </div>
    `;
  }

  if (item.kind === "end") {
    const step = item.step;
    const isErr = step.status === "failed";
    const isAborted = step.status === "aborted" || step.status === "cancelled";
    const dotCls = isErr ? "is-red" : isAborted ? "is-amber" : "is-green";
    const pillCls = isErr ? "df-pill-red" : isAborted ? "df-pill-amber" : "df-pill-green";
    return `
      <div class="df-live-timeline-item is-end" data-event-type="${esc(eventTypesAttr)}">
        <div class="df-live-rail-col"><span class="df-live-rail-dot ${dotCls}" aria-hidden="true"></span></div>
        <div class="df-live-step-card ${isErr ? "is-error" : ""}">
          <div class="df-live-step-head">
            <span class="df-live-step-idx mono">#${index + 1}</span>
            <span class="df-pill ${pillCls}">${esc(formatLiveEventLabel("run.end"))}</span>
            ${step.status ? `<span class="df-pill ${pillCls}">${esc(formatLiveStepStatus(step.status))}</span>` : ""}
            ${typeof step.durationMs === "number" ? `<span class="muted mono">${esc(formatDuration(step.durationMs))}</span>` : ""}
            <span class="muted mono" style="margin-left:auto">${esc(formatTime(step.ts))}</span>
          </div>
          ${step.error ? `<div class="df-live-step-body"><div class="df-live-step-error">${esc(step.error)}</div></div>` : ""}
        </div>
      </div>
    `;
  }

  if (item.kind === "model") {
    const res = item.responseStep;
    const req = item.requestStep;
    const primaryType = res ? res.eventType : "model.request";
    const isErr = item.isError;
    const isPending = item.pending;
    const dotCls = isErr ? "is-red" : isPending ? "is-blue is-pulse" : "is-blue";
    const badgeCls = isErr ? "df-pill-red" : "df-pill-blue";
    const statusLabel = isPending
      ? item.isActive
        ? t("traj.liveStepWaitingModel")
        : t("traj.liveStepAborted")
      : formatLiveStepStatus(res?.status);
    const statusCls = liveStepStatusPillClass(res?.status, isPending && item.isActive, isErr);
    const tokTotal = typeof res?.tokens === "number" && res.tokens > 0 ? res.tokens : 0;
    const tokIn = typeof res?.inputTokens === "number" && res.inputTokens > 0 ? res.inputTokens : 0;
    const tokOut =
      typeof res?.outputTokens === "number" && res.outputTokens > 0 ? res.outputTokens : 0;
    const tokBreakdown =
      tokIn > 0 || tokOut > 0
        ? ` (${t("traj.liveTokIn")} ${formatCompactNumber(tokIn)} · ${t("traj.liveTokOut")} ${formatCompactNumber(tokOut)})`
        : "";
    const durationMs =
      typeof res?.durationMs === "number"
        ? res.durationMs
        : req && res && res.ts >= req.ts
          ? res.ts - req.ts
          : null;
    const bodyParts = [];
    if (isPending && item.isActive) {
      bodyParts.push(
        `<div class="df-live-waiting-hint"><span class="df-live-mini-pulse is-blue" aria-hidden="true"></span><span>${esc(t("traj.liveWaitingModelHint"))}</span></div>`,
      );
    }
    if (res?.resultPreview) {
      bodyParts.push(renderLiveModelOutput(res.resultPreview));
    }
    if (res?.error) {
      bodyParts.push(`<div class="df-live-step-error">${esc(res.error)}</div>`);
    }
    return `
      <div class="df-live-timeline-item is-model ${item.isActive ? "is-active" : ""}" data-event-type="${esc(eventTypesAttr)}">
        <div class="df-live-rail-col"><span class="df-live-rail-dot ${dotCls}" aria-hidden="true"></span></div>
        <div class="df-live-step-card ${isErr ? "is-error" : ""} ${item.isActive ? "is-active" : ""}">
          <div class="df-live-step-head">
            <span class="df-live-step-idx mono">#${index + 1}</span>
            <span class="df-pill ${badgeCls}">${esc(formatLiveEventLabel(primaryType))}</span>
            ${item.model ? `<span class="df-pill mono">${esc(item.model)}</span>` : ""}
            ${statusLabel ? `<span class="df-pill ${statusCls}">${esc(statusLabel)}</span>` : ""}
            ${durationMs !== null && durationMs >= 0 ? `<span class="muted mono">${esc(formatDuration(durationMs))}</span>` : ""}
            ${tokTotal > 0 ? `<span class="muted mono" title="${esc(`${formatNumber(tokTotal)} tokens${tokBreakdown}`)}">${formatCompactNumber(tokTotal)} tok${tokBreakdown ? `<span class="df-desktop-hint">${esc(tokBreakdown)}</span>` : ""}</span>` : ""}
            <span class="muted mono" style="margin-left:auto">${esc(formatTime(item.ts))}</span>
          </div>
          ${bodyParts.length > 0 ? `<div class="df-live-step-body">${bodyParts.join("")}</div>` : ""}
        </div>
      </div>
    `;
  }

  if (item.kind === "tool") {
    const call = item.callStep;
    const res = item.resultStep;
    const isErr = item.isError;
    const isPending = item.pending;
    const dotCls = isErr ? "is-red" : isPending ? "is-accent is-pulse" : "is-accent";
    const statusLabel = isPending
      ? item.isActive
        ? t("traj.liveStepRunning")
        : formatLiveStepStatus(call?.status || "planned")
      : formatLiveStepStatus(res?.status || (isErr ? "failed" : "completed"));
    const statusCls = liveStepStatusPillClass(
      res?.status || call?.status,
      isPending && item.isActive,
      isErr,
    );
    const durationMs =
      typeof res?.durationMs === "number"
        ? res.durationMs
        : call && res && res.ts >= call.ts
          ? res.ts - call.ts
          : null;
    const bodyParts = [];
    if (call?.argsPreview) {
      bodyParts.push(renderLiveKvChips(call.argsPreview, "args"));
    }
    if (isPending && item.isActive) {
      bodyParts.push(
        `<div class="df-live-waiting-hint"><span class="df-live-mini-pulse" aria-hidden="true"></span><span>${esc(t("traj.liveRunningToolHint"))}</span></div>`,
      );
    }
    if (res?.resultPreview) {
      bodyParts.push(renderLiveToolObservation(res.resultPreview));
    }
    if (res?.error || call?.error) {
      bodyParts.push(`<div class="df-live-step-error">${esc(res?.error || call?.error)}</div>`);
    }
    return `
      <div class="df-live-timeline-item is-tool ${item.isActive ? "is-active" : ""}" data-event-type="${esc(eventTypesAttr)}">
        <div class="df-live-rail-col"><span class="df-live-rail-dot ${dotCls}" aria-hidden="true"></span></div>
        <div class="df-live-step-card ${isErr ? "is-error" : ""} ${item.isActive ? "is-active" : ""}">
          <div class="df-live-step-head">
            <span class="df-live-step-idx mono">#${index + 1}</span>
            <span class="df-pill ${isErr ? "df-pill-red" : "df-pill-accent"}">${esc(formatLiveEventLabel(call ? "tool.call" : res?.eventType || "tool.result"))}</span>
            ${item.name ? `<strong class="mono df-live-tool-name">${esc(item.name)}</strong>` : ""}
            ${statusLabel ? `<span class="df-pill ${statusCls}">${esc(statusLabel)}</span>` : ""}
            ${durationMs !== null && durationMs >= 0 ? `<span class="muted mono">${esc(formatDuration(durationMs))}</span>` : ""}
            <span class="muted mono" style="margin-left:auto">${esc(formatTime(item.ts))}</span>
          </div>
          ${bodyParts.length > 0 ? `<div class="df-live-step-body">${bodyParts.join("")}</div>` : ""}
        </div>
      </div>
    `;
  }

  // Fallback for unknown step types
  const step = item.step;
  return `
    <div class="df-live-timeline-item" data-event-type="${esc(eventTypesAttr)}">
      <div class="df-live-rail-col"><span class="df-live-rail-dot" aria-hidden="true"></span></div>
      <div class="df-live-step-card ${item.isError ? "is-error" : ""}">
        <div class="df-live-step-head">
          <span class="df-live-step-idx mono">#${index + 1}</span>
          <span class="df-pill mono">${esc(step.eventType)}</span>
          <span class="muted mono" style="margin-left:auto">${esc(formatTime(step.ts))}</span>
        </div>
      </div>
    </div>
  `;
}

export function renderTrajectoriesView(container, ctx, opts = {}) {
  state.lastContainer = container;
  state.lastCtx = ctx;
  const allItems = ctx.trajectories || [];

  // Default to analytics overview when no trajectory is selected and not comparing
  if (state.rightMode === "inspector" && !state.selectedId) {
    state.rightMode = "analytics";
  }

  // Re-attach or reconcile live run detail subscription when returning to the trajectories view.
  if (state.rightMode === "live" && state.selectedLiveRunId && !state.liveRunUnsub) {
    const outcome = reconcileSelectedLiveRun(ctx);
    if (outcome === "active" || outcome === "recovered") {
      attachLiveRunSubscription(state.selectedLiveRunId, container, ctx);
    }
  }

  const splitRoot = container.querySelector("#tr-split-root");
  const hasMounted = Boolean(splitRoot);
  const liveCount = Array.isArray(ctx.liveRuns) ? ctx.liveRuns.length : 0;
  if (opts.isPoll && hasMounted) {
    const wasEmpty = splitRoot.classList.contains("is-empty-dataset");
    const isEmpty = allItems.length === 0 && liveCount === 0;
    splitRoot.classList.toggle("is-empty-dataset", isEmpty);
    syncMobilePaneClass(container);
    syncFacetSelects(container, allItems);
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
    if (state.rightMode === "analytics") {
      void loadAnalytics(true);
    } else if (state.rightMode === "live") {
      const outcome = reconcileSelectedLiveRun(ctx);
      if (outcome !== "none" && outcome !== "active") {
        renderRightPane(container, ctx);
      }
    } else if (wasEmpty !== isEmpty || !state.selectedId) {
      renderRightPane(container, ctx);
    }
    return;
  }

  const facets = collectFacets(allItems);
  const extraFilterCount = [
    state.signal,
    state.model,
    state.origin,
    state.version,
    state.triageStatus,
  ].filter(Boolean).length;

  const initialModeActive = !isMobileSplitViewport() || state.mobilePane === "detail";
  const initialAnalyticsActive = initialModeActive && state.rightMode === "analytics";
  const initialCompareActive = initialModeActive && state.rightMode === "compare";
  const initialShowMobileDetail =
    state.mobilePane === "detail" &&
    (state.rightMode === "analytics" ||
      state.rightMode === "compare" ||
      (state.rightMode === "live" && Boolean(state.selectedLiveRunId)) ||
      Boolean(state.selectedId));

  container.innerHTML = `
    <div class="df-split ${allItems.length === 0 && liveCount === 0 ? "is-empty-dataset" : ""} ${initialShowMobileDetail ? "is-mobile-detail" : ""}" id="tr-split-root">
      <div class="df-split-left">
        <div class="df-filter-bar">
          <div class="df-traj-mode-row">
            <button type="button" class="df-btn df-btn-sm ${initialAnalyticsActive ? "df-btn-accent-subtle" : "df-btn-ghost"}" id="tr-open-analytics" aria-pressed="${initialAnalyticsActive}">
              ${icon("overview")}<span>${esc(t("traj.analyticsBtn"))}</span>
            </button>
            <button type="button" class="df-btn df-btn-sm ${initialCompareActive ? "df-btn-accent-subtle" : "df-btn-ghost"}" id="tr-toggle-compare" aria-pressed="${initialCompareActive}">
              <span>${esc(t("traj.compareBtn"))}${state.compareIds.length > 0 ? ` (${state.compareIds.length}/2)` : ""}</span>
            </button>
            <select class="df-select df-sort-select" id="tr-sort-select" aria-label="Sort trajectories">
              <option value="newest" ${state.sortBy === "newest" ? "selected" : ""}>${esc(t("traj.sortNewest"))}</option>
              <option value="duration" ${state.sortBy === "duration" ? "selected" : ""}>${esc(t("traj.sortDuration"))}</option>
              <option value="tokens" ${state.sortBy === "tokens" ? "selected" : ""}>${esc(t("traj.sortTokens"))}</option>
              <option value="failures" ${state.sortBy === "failures" ? "selected" : ""}>${esc(t("traj.sortFailures"))}</option>
              <option value="cacheAsc" ${state.sortBy === "cacheAsc" ? "selected" : ""}>${esc(t("traj.sortCacheAsc"))}</option>
            </select>
          </div>

          <div class="df-search-wrap">
            <span class="df-search-icon">${icon("search")}</span>
            <input class="df-input" id="tr-search" placeholder="${esc(t("traj.searchPlaceholder"))}" value="${esc(state.search)}" aria-label="${esc(t("traj.searchPlaceholder"))}">
            <button type="button" class="df-search-clear" id="tr-search-clear" aria-label="${esc(t("common.close"))}" style="${state.search ? "" : "display:none"}">${icon("close")}</button>
          </div>

          <div class="df-client-filter-row">
            <select class="df-select" id="tr-client-select" aria-label="${esc(t("traj.allClients"))}">
              ${buildClientFilterOptions(allItems, ctx.allClients || ctx.clients || [])}
            </select>
          </div>

          <div class="df-filter-chips" id="tr-filter-chips">
            ${[
              "all",
              "completed",
              ...(allItems.some((it) => String(it?.outcome || "").toLowerCase() === "partial") ||
              state.outcome === "partial"
                ? ["partial"]
                : []),
              "failed",
              "aborted",
            ]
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
            <button type="button" class="df-filter-chip ${state.filtersExpanded || extraFilterCount > 0 ? "is-active" : ""}" aria-expanded="${state.filtersExpanded || extraFilterCount > 0}" id="tr-more-filters-btn">
              ${esc(t("traj.moreFilters"))}${extraFilterCount > 0 ? ` (${extraFilterCount})` : ""}
            </button>
          </div>

          <div class="df-more-filters" id="tr-more-filters-box" style="${state.filtersExpanded || extraFilterCount > 0 ? "" : "display:none"}">
            <select class="df-select" id="tr-signal-select" aria-label="${esc(t("traj.allSignals"))}">
              ${buildSelectOptions(facets.signals, state.signal, t("traj.allSignals"), formatSignalLabel)}
            </select>
            <select class="df-select" id="tr-triage-select" aria-label="${esc(t("traj.allTriage"))}">
              <option value="">${esc(t("traj.allTriage"))}</option>
              ${["untriaged", "investigating", "identified", "resolved", "ignored"]
                .map(
                  (st) =>
                    `<option value="${st}" ${state.triageStatus === st ? "selected" : ""}>${esc(formatTriageStatus(st))}</option>`,
                )
                .join("")}
            </select>
            <select class="df-select" id="tr-model-select" aria-label="${esc(t("traj.allModels"))}">
              ${buildSelectOptions(facets.models, state.model, t("traj.allModels"))}
            </select>
            <select class="df-select" id="tr-version-select" aria-label="${esc(t("traj.allVersions"))}">
              ${buildSelectOptions(facets.versions, state.version, t("traj.allVersions"))}
            </select>
            <select class="df-select" id="tr-origin-select" aria-label="${esc(t("traj.allOrigins"))}">
              ${buildSelectOptions(facets.origins, state.origin, t("traj.allOrigins"))}
            </select>
          </div>
        </div>
        <div class="df-list-status" id="tr-list-status"></div>
        <div class="df-scroll-pane" id="tr-list-scroll" role="listbox" aria-label="${esc(t("nav.trajectories"))}"></div>
      </div>

      <div class="df-split-right" id="tr-inspector-pane"></div>
    </div>
  `;

  bindFilterChrome(container, ctx);
  renderListOnly(container, ctx);
  renderRightPane(container, ctx);

  if (state.rightMode === "analytics" && allItems.length > 0 && !state.analyticsData) {
    void loadAnalytics(true);
  }
  if (
    state.rightMode === "inspector" &&
    state.selectedId &&
    !state.detailCache.has(state.selectedId) &&
    !state.errorCache.has(state.selectedId)
  ) {
    void loadDetail(state.selectedId);
  }
}

function updateModeButtons(container) {
  if (!container) return;
  const modePaneVisible = !isMobileSplitViewport() || state.mobilePane === "detail";
  const anBtn = container.querySelector("#tr-open-analytics");
  const cmpBtn = container.querySelector("#tr-toggle-compare");
  if (anBtn) {
    const active = modePaneVisible && state.rightMode === "analytics";
    anBtn.classList.toggle("df-btn-accent-subtle", active);
    anBtn.classList.toggle("df-btn-ghost", !active);
    anBtn.setAttribute("aria-pressed", String(active));
  }
  if (cmpBtn) {
    const active = modePaneVisible && state.rightMode === "compare";
    cmpBtn.classList.toggle("df-btn-accent-subtle", active);
    cmpBtn.classList.toggle("df-btn-ghost", !active);
    cmpBtn.setAttribute("aria-pressed", String(active));
    cmpBtn.innerHTML = `<span>${esc(t("traj.compareBtn"))}${state.compareIds.length > 0 ? ` (${state.compareIds.length}/2)` : ""}</span>`;
  }
}

function syncMoreFiltersBadge(container) {
  const extraCount = [
    state.signal,
    state.model,
    state.origin,
    state.version,
    state.triageStatus,
  ].filter(Boolean).length;
  const btn = container.querySelector("#tr-more-filters-btn");
  const box = container.querySelector("#tr-more-filters-box");
  if (btn) {
    const open = state.filtersExpanded || extraCount > 0;
    btn.classList.toggle("is-active", open);
    btn.setAttribute("aria-expanded", String(open));
    btn.textContent = `${t("traj.moreFilters")}${extraCount > 0 ? ` (${extraCount})` : ""}`;
  }
  if (box) {
    box.style.display = state.filtersExpanded || extraCount > 0 ? "" : "none";
  }
}

function bindFilterChrome(container, ctx) {
  const searchEl = container.querySelector("#tr-search");
  const clearEl = container.querySelector("#tr-search-clear");
  const getCtx = () => state.lastCtx || ctx;

  container.querySelector("#tr-open-analytics")?.addEventListener("click", () => {
    const activeCtx = getCtx();
    closeLiveRunSubscription();
    state.selectedLiveRunId = null;
    state.rightMode = "analytics";
    state.mobilePane = "detail";
    syncMobilePaneClass(container);
    updateModeButtons(container);
    renderListOnly(container, activeCtx);
    renderRightPane(container, activeCtx);
    void loadAnalytics(true);
  });

  container.querySelector("#tr-toggle-compare")?.addEventListener("click", () => {
    const activeCtx = getCtx();
    closeLiveRunSubscription();
    state.selectedLiveRunId = null;
    if (state.rightMode === "compare") {
      state.rightMode = state.selectedId ? "inspector" : "analytics";
      state.compareIds = [];
    } else {
      state.rightMode = "compare";
      if (state.selectedId && !state.compareIds.includes(state.selectedId)) {
        state.compareIds = [state.selectedId];
      }
      state.mobilePane = "detail";
    }
    syncMobilePaneClass(container);
    updateModeButtons(container);
    renderListOnly(container, activeCtx);
    renderRightPane(container, activeCtx);
  });

  container.querySelector("#tr-sort-select")?.addEventListener("change", (e) => {
    state.sortBy = e.target.value || "newest";
    getCtx().onFilterChange?.();
    renderListOnly(container, getCtx());
  });

  container.querySelector("#tr-more-filters-btn")?.addEventListener("click", () => {
    state.filtersExpanded = !state.filtersExpanded;
    syncMoreFiltersBadge(container);
  });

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

  const bindSelectFilter = (selId, key, extraFn = null) => {
    container.querySelector(selId)?.addEventListener("change", (e) => {
      const activeCtx = getCtx();
      state[key] = e.target.value;
      extraFn?.();
      syncMoreFiltersBadge(container);
      activeCtx.onFilterChange?.();
      renderListOnly(container, activeCtx);
    });
  };
  container.querySelector("#tr-client-select")?.addEventListener("change", (e) => {
    const activeCtx = getCtx();
    state.client = e.target.value || "";
    activeCtx.onFilterChange?.();
    renderListOnly(container, activeCtx);
    if (state.rightMode === "analytics") {
      state.analyticsData = null;
      void loadAnalytics(true);
    }
  });

  bindSelectFilter("#tr-signal-select", "signal", () => syncInspectorSignalPills(container));
  bindSelectFilter("#tr-triage-select", "triageStatus");
  bindSelectFilter("#tr-model-select", "model");
  bindSelectFilter("#tr-version-select", "version");
  bindSelectFilter("#tr-origin-select", "origin");
}

function clearTrajectorySelection(container, ctx) {
  const activeCtx = state.lastCtx || ctx;
  state.selectedId = null;
  state.lastRenderedDocId = null;
  state.rightMode = "analytics";
  state.mobilePane = "list";
  syncMobilePaneClass(container);
  updateModeButtons(container);
  activeCtx.onSelectTrajectory?.(null);
  renderListOnly(container, activeCtx);
  renderRightPane(container, activeCtx);
  if ((activeCtx.trajectories || []).length > 0 && !state.analyticsData) {
    void loadAnalytics(true);
  }
}

function resetFilters(container, ctx) {
  const activeCtx = state.lastCtx || ctx;
  state.search = "";
  state.outcome = "all";
  state.issuesOnly = false;
  state.client = "";
  state.signal = "";
  state.model = "";
  state.origin = "";
  state.version = "";
  state.triageStatus = "";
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
  syncFacetSelects(container, activeCtx.trajectories || []);
  for (const id of [
    "#tr-client-select",
    "#tr-signal-select",
    "#tr-triage-select",
    "#tr-model-select",
    "#tr-version-select",
    "#tr-origin-select",
  ]) {
    const el = container.querySelector(id);
    if (el) el.value = "";
  }
  syncMoreFiltersBadge(container);
  syncInspectorSignalPills(container);
  activeCtx.onFilterChange?.();
  renderListOnly(container, activeCtx);
  if (state.rightMode === "analytics") void loadAnalytics(true);
}

function applyDrillDownFilter(container, ctx, partial) {
  const activeCtx = state.lastCtx || ctx;
  setTrajectoryFilters(partial);
  if (
    "signal" in partial ||
    "model" in partial ||
    "origin" in partial ||
    "version" in partial ||
    "triageStatus" in partial
  ) {
    state.filtersExpanded = true;
  }
  syncFacetSelects(container, activeCtx.trajectories || []);
  const setVal = (sel, v) => {
    const el = container.querySelector(sel);
    if (el) el.value = v || "";
  };
  if ("client" in partial) setVal("#tr-client-select", partial.client);
  if ("signal" in partial) setVal("#tr-signal-select", partial.signal);
  if ("model" in partial) setVal("#tr-model-select", partial.model);
  if ("origin" in partial) setVal("#tr-origin-select", partial.origin);
  if ("version" in partial) setVal("#tr-version-select", partial.version);
  if ("triageStatus" in partial) setVal("#tr-triage-select", partial.triageStatus);
  syncMoreFiltersBadge(container);
  syncInspectorSignalPills(container);
  activeCtx.onFilterChange?.();
  renderListOnly(container, activeCtx);
  if ("client" in partial && state.rightMode === "analytics") {
    void loadAnalytics(true);
  }
  if (window.innerWidth <= 960) {
    state.mobilePane = "list";
    syncMobilePaneClass(container);
  }
}

function renderListOnly(container, ctx) {
  const listEl = container.querySelector("#tr-list-scroll");
  const statusEl = container.querySelector("#tr-list-status");
  if (!listEl) return;

  const locale = getLocale();
  const allItems = ctx.trajectories || [];
  const totalServer = ctx.overview?.trajectories?.total ?? allItems.length;
  const filtered = sortItems(filterItems(allItems));
  const activeFilter = hasAnyActiveFilter();
  const selectedHiddenByFilter = isSelectedTrajectoryHiddenByFilter({
    rightMode: state.rightMode,
    selectedId: state.selectedId,
    activeFilter,
    allItems,
    filtered,
  });

  if (statusEl) {
    const showInlineReset = activeFilter && filtered.length > 0;
    statusEl.innerHTML = `
      <span>${filtered.length} / ${totalServer}</span>
      ${
        showInlineReset
          ? `<button type="button" class="df-btn df-btn-ghost df-btn-sm" id="tr-reset-inline" style="padding:1px 6px;font-size:11px">${esc(t("common.resetFilters"))}</button>`
          : activeFilter
            ? ""
            : `<span class="mono df-desktop-hint" style="font-size:10.5px">j / k</span>`
      }
    `;
    statusEl
      .querySelector("#tr-reset-inline")
      ?.addEventListener("click", () => resetFilters(container, ctx));
  }

  const prevScroll = listEl.scrollTop;
  const liveSectionHtml = renderLiveRunsSectionHtml(ctx);
  const bindLiveRunRows = () => {
    listEl.querySelectorAll("[data-live-run-id]").forEach((row) => {
      const activateLive = () => {
        const runId = row.getAttribute("data-live-run-id");
        if (!runId) return;
        openLiveRun(runId, container, state.lastCtx || ctx);
      };
      row.addEventListener("click", activateLive);
      row.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          activateLive();
        }
      });
    });
  };

  if (allItems.length === 0) {
    const hasLiveRuns = Array.isArray(ctx?.liveRuns) && ctx.liveRuns.length > 0;
    listEl.innerHTML = `${liveSectionHtml}<div class="df-list-quiet-empty">${esc(
      t(hasLiveRuns ? "traj.emptyArchivedShort" : "traj.emptyShort"),
    )}</div>`;
    bindLiveRunRows();
    syncLiveRunClock(ctx);
    return;
  }

  if (filtered.length === 0) {
    listEl.innerHTML =
      liveSectionHtml +
      renderEmptyState({
        iconName: "search",
        title: t("traj.filteredEmptyTitle"),
        hint: selectedHiddenByFilter ? t("traj.hiddenByFilters") : "",
        actionHtml: `
        <button type="button" class="df-btn df-btn-sm" id="tr-reset-empty">${esc(t("common.resetFilters"))}</button>
        ${
          selectedHiddenByFilter
            ? `<button type="button" class="df-btn df-btn-ghost df-btn-sm" id="tr-clear-hidden-selection">${esc(t("common.clearSelection"))}</button>`
            : ""
        }
      `,
        compact: true,
      });
    bindLiveRunRows();
    syncLiveRunClock(ctx);
    listEl
      .querySelector("#tr-reset-empty")
      ?.addEventListener("click", () => resetFilters(container, ctx));
    listEl
      .querySelector("#tr-clear-hidden-selection")
      ?.addEventListener("click", () => clearTrajectorySelection(container, ctx));
    return;
  }

  const bannerHtml = selectedHiddenByFilter
    ? `<div class="df-list-notice">
        <span>${esc(t("traj.hiddenByFilters"))}</span>
        <button type="button" class="df-btn df-btn-ghost df-btn-sm df-list-notice-action" id="tr-clear-hidden-selection">${esc(t("common.clearSelection"))}</button>
      </div>`
    : "";

  const inCompare = state.rightMode === "compare";
  const knownClients = ctx.allClients || ctx.clients || [];

  listEl.innerHTML =
    liveSectionHtml +
    bannerHtml +
    filtered
      .map((item) => {
        const signals = Array.isArray(item.signals) ? item.signals : [];
        const visibleSignals = signals.slice(0, 2);
        const overflowCount = Math.max(0, signals.length - visibleSignals.length);
        const cmpIdx = state.compareIds.indexOf(item.id);
        const isSelected = inCompare
          ? cmpIdx >= 0
          : state.rightMode === "inspector" && item.id === state.selectedId;
        const triage =
          item.triageStatus && item.triageStatus !== "untriaged" ? item.triageStatus : "";
        const matchedClient = resolveClientForTrajectory(item, knownClients);
        const clientLabel = matchedClient?.clientName || item.clientName || item.clientId || "";
        return `
    <div class="df-row is-clickable ${isSelected ? "is-selected" : ""}" role="option" aria-selected="${isSelected}" tabindex="-1" data-traj-id="${esc(item.id)}">
      <div class="df-row-main">
        <div class="df-row-title">
          ${inCompare ? `<span class="df-pill ${cmpIdx === 0 ? "df-pill-blue" : cmpIdx === 1 ? "df-pill-accent" : ""}">${cmpIdx === 0 ? "A" : cmpIdx === 1 ? "B" : "○"}</span>` : ""}
          <span class="df-pill ${statusPillClass(item.outcome)}">${esc(formatOutcomeLabel(item.outcome))}</span>
          ${triage ? `<span class="df-pill df-triage-pill-${esc(triage)}">${esc(formatTriageStatus(triage))}</span>` : ""}
          <span class="truncate" title="${esc(item.title || item.id)}">${esc(item.title || item.id)}</span>
          ${runBadge(item)}
        </div>
        <div class="df-row-meta">
          ${
            clientLabel
              ? `<span class="df-client-badge-inline" title="${esc(clientLabel)}"><span class="df-live-dot ${matchedClient?.online ? "" : "is-off"}"></span><span class="truncate">${esc(clientLabel)}</span></span>`
              : ""
          }
          <span class="truncate" style="max-width:150px" title="${esc(item.origin || "")}">${esc(item.origin || "—")}</span>
          ${item.model ? `<span class="mono truncate" style="max-width:130px" title="${esc(item.model)}">${esc(item.model)}</span>` : ""}
          ${item.toolCalls > 0 ? `<span class="mono">${formatNumber(item.toolCalls)} ${esc(t("traj.toolsShort"))}</span>` : ""}
          ${item.durationMs ? `<span class="mono">${esc(formatDuration(item.durationMs))}</span>` : ""}
          ${item.totalTokens ? `<span>${formatNumber(item.totalTokens)} ${esc(t("overview.tokUnit"))}</span>` : ""}
          ${item.sizeBytes >= 2 * 1024 * 1024 ? `<span class="mono">${esc(formatBytes(item.sizeBytes))}</span>` : ""}
          <span>${esc(formatRelativeTime(item.receivedAt, locale))}</span>
        </div>
        ${
          signals.length > 0
            ? `<div class="df-signal-row" title="${esc(signals.join(", "))}">
                ${visibleSignals
                  .map(
                    (s) =>
                      `<span class="df-pill df-pill-amber df-pill-capped">${esc(formatSignalLabel(s))}</span>`,
                  )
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
  bindLiveRunRows();
  syncLiveRunClock(ctx);
  listEl
    .querySelector("#tr-clear-hidden-selection")
    ?.addEventListener("click", () => clearTrajectorySelection(container, ctx));

  bindRovingListbox(listEl, "[data-traj-id]");

  listEl.querySelectorAll("[data-traj-id]").forEach((row) => {
    const activate = () => {
      const activeCtx = state.lastCtx || ctx;
      const id = row.getAttribute("data-traj-id");
      if (!id) return;
      closeLiveRunSubscription();
      state.selectedLiveRunId = null;

      if (state.rightMode === "compare") {
        const idx = state.compareIds.indexOf(id);
        if (idx >= 0) {
          state.compareIds.splice(idx, 1);
        } else if (state.compareIds.length < 2) {
          state.compareIds.push(id);
        } else {
          state.compareIds = [state.compareIds[0], id];
        }
        updateModeButtons(container);
        renderListOnly(container, activeCtx);
        for (const cid of state.compareIds) {
          if (!state.detailCache.has(cid) && !state.errorCache.has(cid)) {
            void loadDetail(cid);
          }
        }
        state.mobilePane = "detail";
        syncMobilePaneClass(container);
        renderRightPane(container, activeCtx);
        return;
      }

      const changed = state.selectedId !== id;
      state.selectedId = id;
      state.rightMode = "inspector";
      if (changed) {
        state.timelineFilter = "all";
        state.timelineLimit = TIMELINE_INITIAL_ITEMS;
        state.rawSearch = "";
        state.payloadSearch = "";
        state.openDetails.clear();
        state.closedDetails.clear();
        state.expandedLargeBlocks.clear();
      }
      state.mobilePane = "detail";
      syncMobilePaneClass(container);
      updateModeButtons(container);
      activeCtx.onSelectTrajectory?.(id);
      listEl.querySelector(".df-list-notice")?.remove();
      listEl.querySelectorAll("[data-traj-id]").forEach((el) => {
        const active = el === row;
        el.classList.toggle("is-selected", active);
        el.setAttribute("aria-selected", String(active));
        el.tabIndex = active ? 0 : -1;
      });
      selectAndLoadDetail(id, container, activeCtx);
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
    <div class="df-loading-rail" aria-hidden="true"><span></span></div>
    <div class="df-inspector-skeleton" role="status" aria-live="polite" aria-busy="true">
      <div class="df-skeleton" style="width:52%;height:20px"></div>
      <div class="df-skeleton" style="width:36%;height:13px"></div>
      <div class="df-inspector-stats" style="margin:0 -20px;padding:12px 20px">
        ${Array.from({ length: 7 })
          .map(() => `<div class="df-skeleton" style="height:44px;border-radius:6px"></div>`)
          .join("")}
      </div>
      ${renderSkeletonRows(5)}
    </div>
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

function renderRightPane(container, ctx, previous) {
  const pane = container.querySelector("#tr-inspector-pane");
  if (!pane) return;

  const allItems = ctx.trajectories || [];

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
        renderRightPane(container, activeCtx);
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
        : state.selectedLiveRunId
          ? listEl?.querySelector(`[data-live-run-id="${CSS.escape(state.selectedLiveRunId)}"]`)
          : null;
      (targetRow || container.querySelector("#tr-search"))?.focus();
    });
  };

  // Mode 0: Live Running Trajectory Inspector (Phase 2)
  if (state.rightMode === "live") {
    state.lastRenderedDocId = null;
    const detail = state.liveRunDetail;
    const finalizedId = state.liveRunFinalizedId || detail?.finalizedTrajectoryId || null;
    if (state.liveRunLoading && !detail) {
      pane.innerHTML =
        renderMobileBackBar(t("traj.liveInspectorTitle")) + renderInspectorSkeleton();
      bindBackBtn();
      return;
    }
    if (!detail) {
      pane.innerHTML =
        renderMobileBackBar(t("traj.liveInspectorTitle")) +
        renderEmptyState({
          iconName: "trajectories",
          title: state.liveRunError || t("traj.liveNotFound"),
          actionHtml: finalizedId
            ? `<button type="button" class="df-btn df-btn-primary df-btn-sm" id="tr-open-finalized">${esc(t("traj.liveOpenArchived"))}</button>`
            : "",
        });
      bindBackBtn();
      pane.querySelector("#tr-open-finalized")?.addEventListener("click", () => {
        if (!finalizedId) return;
        closeLiveRunSubscription();
        state.selectedLiveRunId = null;
        state.selectedId = finalizedId;
        state.rightMode = "inspector";
        const activeCtx = state.lastCtx || ctx;
        activeCtx.onSelectTrajectory?.(finalizedId);
        renderListOnly(container, activeCtx);
        selectAndLoadDetail(finalizedId, container, activeCtx);
      });
      return;
    }

    const isRunning = detail.status === "running" && !detail._removed;
    const isLost = !finalizedId && (Boolean(detail._removed) || detail.status === "disconnected");
    const elapsed = isRunning
      ? Math.max(0, Date.now() - Number(detail.startedAt || Date.now()))
      : Number(detail.durationMs || 0);
    const steps = Array.isArray(detail.steps) ? detail.steps : [];
    const prevStepsScroll = pane.querySelector("#tr-live-steps-scroll");
    const stickBottom =
      !prevStepsScroll ||
      prevStepsScroll.scrollHeight - prevStepsScroll.scrollTop - prevStepsScroll.clientHeight < 64;
    const savedScrollTop = prevStepsScroll ? prevStepsScroll.scrollTop : 0;
    const lostBannerText =
      detail._lostReason === "evicted" ? t("traj.liveLostEvictedBanner") : t("traj.liveLostBanner");
    const parentConvTrajId = detail.conversationId
      ? (allItems.find(
          (it) =>
            it?.id === `conv-${detail.conversationId}` ||
            it?.conversationId === detail.conversationId,
        )?.id ?? null)
      : null;
    const timelineItems = buildLiveTimelineItems(steps, isRunning);
    const sourceLabel = formatLiveSourceLabel(detail.source);

    pane.innerHTML = `
      ${renderMobileBackBar(detail.title || detail.runId)}
      <div class="df-live-inspector">
        <div class="df-live-inspector-head">
          <div class="df-live-inspector-title-row">
            ${isRunning ? `<span class="df-ws-dot" aria-hidden="true"></span>` : ""}
            <span class="df-pill ${liveStatusPillClass(detail.status)}">${esc(formatLiveStatusLabel(detail.status))}</span>
            <h2 class="df-live-inspector-title">${esc(detail.title || detail.runId)}</h2>
            <div class="df-live-head-actions">
              ${
                parentConvTrajId
                  ? `<button type="button" class="df-btn df-btn-ghost df-btn-sm" id="tr-live-open-conv">${icon("trajectories")}<span>${esc(t("traj.liveOpenParentConv"))}</span></button>`
                  : ""
              }
              <button type="button" class="df-btn df-btn-ghost df-btn-sm" id="tr-live-copy-id" title="${esc(`${t("traj.liveCopyRunId")}: ${detail.runId}`)}" aria-label="${esc(t("traj.liveCopyRunId"))}">${icon("copy")}<span class="mono">${esc(detail.runId.length > 18 ? `${detail.runId.slice(0, 14)}…` : detail.runId)}</span></button>
            </div>
          </div>
          <div class="df-row-meta" style="font-size:12px">
            ${detail.clientName ? `<span class="df-client-badge-inline"><span class="df-live-dot ${isRunning ? "" : "is-off"}"></span><span>${esc(detail.clientName)}</span></span>` : ""}
            ${detail.model ? `<span class="df-pill mono">${esc(detail.model)}</span>` : ""}
            ${sourceLabel ? `<span class="df-pill df-pill-accent">${esc(sourceLabel)}</span>` : ""}
            ${detail.mode ? `<span class="df-pill">${esc(formatExecutionMode(detail.mode))}</span>` : ""}
            ${detail.origin ? `<span class="mono truncate" title="${esc(detail.siteUrl || detail.origin)}">${esc(detail.origin)}</span>` : ""}
            ${detail.extensionVersion ? `<span class="mono muted">v${esc(detail.extensionVersion)}</span>` : ""}
          </div>
          <div class="df-inspector-stats df-live-inspector-stats">
            <div class="df-mini-stat"><div class="df-mini-stat-label">${esc(t("traj.liveDuration"))}</div><div class="df-mini-stat-val mono" id="tr-live-duration-val"${isRunning && Number(detail.startedAt || 0) > 0 ? ` data-live-elapsed-start="${Number(detail.startedAt)}"` : ""}>${esc(formatDuration(elapsed))}</div></div>
            <div class="df-mini-stat"><div class="df-mini-stat-label">${esc(t("traj.liveModelCalls"))}</div><div class="df-mini-stat-val mono">${formatNumber(detail.modelCalls || 0)}</div></div>
            <div class="df-mini-stat"><div class="df-mini-stat-label">${esc(t("traj.liveToolCalls"))}</div><div class="df-mini-stat-val mono">${formatNumber(detail.toolCalls || 0)}</div></div>
            <div class="df-mini-stat"><div class="df-mini-stat-label">${esc(t("traj.liveToolFailures"))}</div><div class="df-mini-stat-val mono" style="${detail.toolFailureCount > 0 ? "color:var(--red)" : ""}">${formatNumber(detail.toolFailureCount || 0)}</div></div>
            <div class="df-mini-stat"><div class="df-mini-stat-label">${esc(t("traj.liveTokens"))}</div><div class="df-mini-stat-val mono">${formatCompactNumber(detail.totalTokens || 0)}</div></div>
            <div class="df-mini-stat"><div class="df-mini-stat-label">${esc(t("traj.liveSteps"))}</div><div class="df-mini-stat-val mono">${formatNumber(detail.stepCount || steps.length)}</div></div>
          </div>
        </div>
        ${
          finalizedId
            ? `<div class="df-live-finalized-banner">
                <span>${esc(t("traj.liveFinalizedBanner"))}</span>
                <button type="button" class="df-btn df-btn-primary df-btn-sm" id="tr-open-finalized">${esc(t("traj.liveOpenArchived"))}</button>
              </div>`
            : isLost
              ? `<div class="df-live-lost-banner" role="status">
                  <span>${esc(lostBannerText)}</span>
                  <button type="button" class="df-btn df-btn-sm" id="tr-live-retry">${esc(t("traj.liveReconnectBtn"))}</button>
                </div>`
              : isRunning
                ? `<div class="df-live-activity-bar" role="status">
                    <span class="df-live-mini-pulse" aria-hidden="true"></span>
                    <span class="df-live-activity-label">${esc(t("traj.livePhaseLabel"))}：</span>
                    <span class="df-live-activity-text truncate">${esc(detail.lastStepSummary || t("traj.liveWaitingSteps"))}</span>
                    <span class="df-pill df-pill-green df-live-activity-badge">${esc(t("traj.liveFollowing"))}</span>
                  </div>`
                : ""
        }
        <div class="df-live-steps-scroll" id="tr-live-steps-scroll">
          ${
            timelineItems.length === 0
              ? `<div class="muted" style="font-size:12.5px;padding:12px 0">${esc(t("traj.liveWaitingSteps"))}</div>`
              : `<div class="df-live-timeline">${timelineItems.map((it, idx) => renderLiveTimelineItem(it, idx, detail.title || "")).join("")}</div>`
          }
        </div>
      </div>
    `;
    bindBackBtn();
    pane.querySelector("#tr-live-copy-id")?.addEventListener("click", (e) => {
      void safeCopy(detail.runId || "", e.currentTarget);
    });
    pane.querySelector("#tr-live-open-conv")?.addEventListener("click", () => {
      if (!parentConvTrajId) return;
      closeLiveRunSubscription();
      state.selectedLiveRunId = null;
      state.selectedId = parentConvTrajId;
      state.rightMode = "inspector";
      const activeCtx = state.lastCtx || ctx;
      activeCtx.onSelectTrajectory?.(parentConvTrajId);
      renderListOnly(container, activeCtx);
      selectAndLoadDetail(parentConvTrajId, container, activeCtx);
    });
    pane.querySelector("#tr-open-finalized")?.addEventListener("click", () => {
      if (!finalizedId) return;
      closeLiveRunSubscription();
      state.selectedLiveRunId = null;
      state.selectedId = finalizedId;
      state.rightMode = "inspector";
      const activeCtx = state.lastCtx || ctx;
      activeCtx.onSelectTrajectory?.(finalizedId);
      renderListOnly(container, activeCtx);
      selectAndLoadDetail(finalizedId, container, activeCtx);
    });
    pane.querySelector("#tr-live-retry")?.addEventListener("click", (e) => {
      const btn = e.currentTarget;
      setButtonBusy(btn, true, t("common.working"));
      void recheckLostLiveRun(detail.runId, container, state.lastCtx || ctx).finally(() => {
        if (btn?.isConnected) setButtonBusy(btn, false);
      });
    });
    const nextScroll = pane.querySelector("#tr-live-steps-scroll");
    if (nextScroll) {
      nextScroll.scrollTop = stickBottom ? nextScroll.scrollHeight : savedScrollTop;
    }
    return;
  }

  // Mode 1: Compare Mode
  if (state.rightMode === "compare") {
    state.lastRenderedDocId = null;
    if (state.compareIds.length < 2) {
      pane.innerHTML =
        renderMobileBackBar(t("traj.compareTitle")) +
        renderEmptyState({
          iconName: "trajectories",
          title:
            state.compareIds.length === 1 ? t("traj.comparePickHint") : t("traj.compareNeedTwo"),
          actionHtml: `<button type="button" class="df-btn df-btn-sm" id="tr-compare-exit">${esc(t("traj.compareExit"))}</button>`,
        });
      bindBackBtn();
      pane.querySelector("#tr-compare-exit")?.addEventListener("click", () => {
        state.rightMode = state.selectedId ? "inspector" : "analytics";
        state.compareIds = [];
        updateModeButtons(container);
        renderListOnly(container, state.lastCtx || ctx);
        renderRightPane(container, state.lastCtx || ctx);
      });
      return;
    }

    const [idA, idB] = state.compareIds;
    const docA = state.detailCache.get(idA);
    const docB = state.detailCache.get(idB);
    const failedId = [idA, idB].find(
      (id) => !state.detailCache.has(id) && state.errorCache.has(id),
    );
    if (failedId) {
      pane.innerHTML =
        renderMobileBackBar(t("traj.compareTitle")) +
        renderErrorBanner({
          message: formatCapturedError(state.errorCache.get(failedId)),
          retryId: "tr-compare-retry",
        });
      bindBackBtn();
      pane
        .querySelector("#tr-compare-retry")
        ?.addEventListener("click", () => void loadDetail(failedId, true));
      return;
    }
    if (!docA || !docB) {
      pane.innerHTML = renderMobileBackBar(t("traj.compareTitle")) + renderInspectorSkeleton();
      bindBackBtn();
      if (!docA && !state.inFlight.has(idA)) void loadDetail(idA);
      if (!docB && !state.inFlight.has(idB)) void loadDetail(idB);
      return;
    }

    const itemA = allItems.find((i) => i.id === idA) || { id: idA };
    const itemB = allItems.find((i) => i.id === idB) || { id: idB };
    pane.innerHTML =
      renderMobileBackBar(t("traj.compareTitle")) + renderCompareView(docA, itemA, docB, itemB);
    bindBackBtn();
    pane.querySelector("#tr-compare-exit")?.addEventListener("click", () => {
      state.rightMode = state.selectedId ? "inspector" : "analytics";
      state.compareIds = [];
      updateModeButtons(container);
      renderListOnly(container, state.lastCtx || ctx);
      renderRightPane(container, state.lastCtx || ctx);
    });
    return;
  }

  // Mode 2: Analytics Overview Dashboard
  if (state.rightMode === "analytics") {
    state.lastRenderedDocId = null;
    if (allItems.length === 0) {
      pane.innerHTML = renderEmptyState({
        iconName: "trajectories",
        title: t("traj.emptyTitle"),
        hint: t("traj.emptyHint"),
      });
      return;
    }
    if (!state.analyticsData && !state.analyticsError) {
      pane.innerHTML = renderMobileBackBar(t("traj.analyticsTitle")) + renderInspectorSkeleton();
      bindBackBtn();
      return;
    }
    if (state.analyticsError && !state.analyticsData) {
      pane.innerHTML =
        renderMobileBackBar(t("traj.analyticsTitle")) +
        `<div style="padding:18px 20px">${renderErrorBanner({
          message: formatCapturedError(state.analyticsError),
          retryId: "tr-an-retry",
        })}</div>`;
      bindBackBtn();
      pane.querySelector("#tr-an-retry")?.addEventListener("click", () => void loadAnalytics(true));
      return;
    }
    pane.innerHTML =
      renderMobileBackBar(t("traj.analyticsTitle")) +
      renderAnalyticsDashboard(state.analyticsData, {
        days: state.analyticsDays,
        clients: ctx.allClients || ctx.clients || [],
      });
    bindBackBtn();
    bindAnalyticsEvents(pane, container, ctx);
    return;
  }

  // Mode 3: Single Trajectory Inspector
  const selectedId = state.selectedId;
  const selectedItem = allItems.find((i) => i.id === selectedId) || null;
  const selectedDoc = selectedId ? state.detailCache.get(selectedId) : null;
  const cachedErr = selectedId ? state.errorCache.get(selectedId) : null;

  if (!selectedId) {
    state.rightMode = "analytics";
    renderRightPane(container, ctx);
    return;
  }

  if (!selectedDoc && !cachedErr) {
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
      clearTrajectorySelection(container, ctx);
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
  const preserve = sameDoc && previous;
  const atBottom =
    preserve &&
    pane.scrollHeight > pane.clientHeight + 1 &&
    pane.scrollHeight - pane.clientHeight - prevScroll < 24;
  const expanded = preserve
    ? new Map(
        [...pane.querySelectorAll("details[data-detail-key]")].map((el) => [
          el.dataset.detailKey,
          el.open,
        ]),
      )
    : null;
  const draft = preserve ? pane.querySelector("#tr-triage-form") : null;
  const focus = preserve && pane.contains(document.activeElement) ? document.activeElement : null;
  const selection =
    focus?.selectionStart != null ? [focus.selectionStart, focus.selectionEnd] : null;
  const priorIds = new Set(previous?.runs?.map((run) => run.runId));
  const unread = pane.querySelector(".df-new-runs")?.unread;
  const added = preserve
    ? selectedDoc.runs.filter((run) => !priorIds.has(run.runId) || unread?.has(run.runId))
    : [];

  if (expanded) {
    for (const [key, isOpen] of expanded) {
      if (isOpen) {
        state.openDetails.add(key);
        state.closedDetails.delete(key);
      } else {
        state.openDetails.delete(key);
        state.closedDetails.add(key);
      }
    }
  }

  state.lastRenderedDocId = selectedId;
  clearInspectorRegistries();

  pane.innerHTML = renderDetailMarkup(selectedDoc, selectedItem, selectedId);
  if (expanded) {
    for (const el of pane.querySelectorAll("details[data-detail-key]")) {
      if (expanded.has(el.dataset.detailKey)) {
        const shouldOpen = expanded.get(el.dataset.detailKey);
        el.open = shouldOpen;
        if (shouldOpen) hydrateLazyDetails(el);
      }
    }
  }

  const tabsBar = pane.querySelector(".df-tabs");
  bindTablistKeys(tabsBar);
  positionTabIndicator(tabsBar, false);
  bindBackBtn();
  bindInspectorEvents(pane, ctx, selectedDoc, selectedItem, selectedId);
  if (draft) pane.querySelector("#tr-triage-form")?.replaceWith(draft);
  if (focus?.id) {
    const target = pane.querySelector("#" + CSS.escape(focus.id));
    target?.focus({ preventScroll: true });
    if (selection) target?.setSelectionRange(...selection);
  }
  pane.scrollTop = prevScroll;
  if (added.length) {
    showNewRuns(pane, added, selectedDoc, selectedItem, selectedId);
    if (
      atBottom &&
      state.detailTab === "timeline" &&
      ["all", "runs"].includes(state.timelineFilter)
    ) {
      ensureTimelineRenderedUpTo(pane, (entry) => entry.runId === added[added.length - 1].runId);
      pane.scrollTop = pane.scrollHeight;
    }
  }
}

function bindAnalyticsEvents(pane, container, ctx) {
  pane.querySelectorAll("[data-an-days]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const nextDays = Number(btn.getAttribute("data-an-days") || 0);
      if (state.analyticsDays === nextDays) return;
      state.analyticsDays = nextDays;
      state.analyticsData = null;
      void loadAnalytics(true);
    });
  });
  pane.querySelectorAll("[data-an-drill-signal]").forEach((btn) => {
    btn.addEventListener("click", () => {
      applyDrillDownFilter(container, ctx, {
        signal: btn.getAttribute("data-an-drill-signal") || "",
      });
    });
  });
  pane.querySelectorAll("[data-an-drill-triage]").forEach((btn) => {
    btn.addEventListener("click", () => {
      applyDrillDownFilter(container, ctx, {
        triageStatus: btn.getAttribute("data-an-drill-triage") || "",
      });
    });
  });
  pane.querySelectorAll("[data-an-drill-model]").forEach((row) => {
    row.addEventListener("click", () => {
      applyDrillDownFilter(container, ctx, {
        model: row.getAttribute("data-an-drill-model") || "",
      });
    });
  });
  pane.querySelectorAll("[data-an-drill-version]").forEach((row) => {
    row.addEventListener("click", () => {
      applyDrillDownFilter(container, ctx, {
        version: row.getAttribute("data-an-drill-version") || "",
      });
    });
  });
  pane.querySelectorAll("[data-an-drill-origin]").forEach((row) => {
    row.addEventListener("click", () => {
      applyDrillDownFilter(container, ctx, {
        origin: row.getAttribute("data-an-drill-origin") || "",
      });
    });
  });
  pane.querySelectorAll("[data-an-drill-client]").forEach((row) => {
    row.addEventListener("click", () => {
      const nextKey = row.getAttribute("data-an-drill-client") || "";
      applyDrillDownFilter(container, ctx, {
        client: state.client === nextKey ? "" : nextKey,
      });
    });
  });
}

function renderDetailMarkup(doc, indexItem, renderedId) {
  const meta = doc.meta || {};
  const diag = doc.diagnostics || {};
  const runs = Array.isArray(doc.runs) ? doc.runs.filter((r) => r && typeof r === "object") : [];
  const totalTokens =
    diag.totalTokens ??
    indexItem?.totalTokens ??
    runs.reduce((s, r) => s + Number(r.metrics?.totalTokens || 0), 0);
  const inputTokens = diag.totalInputTokens ?? indexItem?.totalInputTokens ?? 0;
  const outputTokens = diag.totalOutputTokens ?? indexItem?.totalOutputTokens ?? 0;
  const peakInput = diag.peakInputTokens ?? indexItem?.peakInputTokens ?? 0;
  const ctxWindow = Number(meta.provider?.contextWindow || 0);
  const peakPct = ctxWindow > 0 && peakInput > 0 ? Math.round((peakInput / ctxWindow) * 100) : null;
  const rawModelCalls = diag.modelCalls ?? indexItem?.modelCalls ?? 0;
  const ghostModelCalls = runs.reduce(
    (s, r) => s + (Array.isArray(r.calls) ? r.calls.filter(isGhostModelCall).length : 0),
    0,
  );
  const realModelCalls = runs.reduce(
    (s, r) => s + (Array.isArray(r.calls) ? r.calls.filter((c) => !isGhostModelCall(c)).length : 0),
    0,
  );
  const modelCalls = ghostModelCalls > 0 ? realModelCalls : rawModelCalls;
  const modelErrors = diag.modelErrorCount ?? indexItem?.modelErrors ?? 0;
  const effectiveTools = computeEffectiveToolCounts(doc, indexItem);
  const toolCalls = effectiveTools.toolCalls;
  const toolFailures = effectiveTools.toolFailures;
  const detectedRepeats = detectRepeatedToolCalls(runs);
  const repeats = detectedRepeats.hasTools
    ? detectedRepeats.total
    : (diag.repeatedToolCallCount ?? indexItem?.repeatedToolCalls ?? 0);
  const durationMs =
    diag.totalDurationMs ??
    indexItem?.durationMs ??
    runs.reduce((s, r) => s + Number(r.durationMs || 0), 0);
  const modelWorkMs = diag.totalModelWorkMs ?? indexItem?.totalModelWorkMs ?? 0;
  const ctxTrendSummary = buildContextTrendData(doc);
  const rawCacheHitVal = diag.avgCacheHitRatio ?? diag.cacheHitRate ?? indexItem?.avgCacheHitRatio;
  const rawCacheHit =
    rawCacheHitVal !== undefined && rawCacheHitVal !== null ? Number(rawCacheHitVal) : NaN;
  const cacheRate = Number.isFinite(rawCacheHit) ? `${Math.round(rawCacheHit * 100)}%` : "—";
  const rawWarmCacheVal =
    diag.warmCacheHitRatio ?? indexItem?.warmCacheHitRatio ?? ctxTrendSummary.warmCacheHitRatio;
  const rawWarmCache =
    rawWarmCacheVal !== undefined && rawWarmCacheVal !== null ? Number(rawWarmCacheVal) : NaN;
  const warmCacheRate = Number.isFinite(rawWarmCache) ? `${Math.round(rawWarmCache * 100)}%` : "";
  const isZh = getLocale() === "zh-CN";
  const compactions = diag.compactionCount ?? indexItem?.compactionCount ?? 0;
  const autoSteer = diag.autoSteeringCount ?? indexItem?.autoSteeringCount ?? 0;
  const subAgents = Array.isArray(doc.subAgentRuns) ? doc.subAgentRuns.length : 0;
  const lastRunOutcome = runs.length > 0 ? runs[runs.length - 1]?.outcome : undefined;
  const outcome =
    indexItem?.outcome ||
    (doc.taskOutcome && doc.taskOutcome !== "not_evaluated" ? doc.taskOutcome : lastRunOutcome) ||
    doc.taskOutcome ||
    "unknown";
  const rawSignals =
    Array.isArray(diag.signals) && diag.signals.length > 0
      ? [...diag.signals]
      : Array.isArray(indexItem?.signals)
        ? [...indexItem.signals]
        : [];
  if (toolFailures > 0 && !rawSignals.includes("tool_failures")) {
    rawSignals.push("tool_failures");
  }
  const signals =
    detectedRepeats.hasTools && detectedRepeats.total === 0
      ? rawSignals.filter((sig) => sig !== "repeated_tool_calls")
      : rawSignals;
  const titleText = meta.title || indexItem?.title || renderedId;
  const triageStatus = indexItem?.triageStatus || "untriaged";
  const isIssueTrajectory =
    Boolean(indexItem?.hasIssues) ||
    signals.length > 0 ||
    outcome === "failed" ||
    outcome === "aborted";
  const showTriageBadge = isIssueTrajectory || triageStatus !== "untriaged";
  const extVer = meta.extensionVersion || indexItem?.extensionVersion || "";
  const clientId = meta.clientId || indexItem?.clientId || "";
  const clientName = meta.clientName || indexItem?.clientName || "";
  const knownClients = state.lastCtx?.allClients || state.lastCtx?.clients || [];
  const matchedClient = resolveClientForTrajectory({ clientId, clientName }, knownClients);
  const clientFilterKey = matchedClient?.clientId || trajectoryClientKey({ clientId, clientName });
  const continueTarget = resolveTrajectoryContinueTarget(doc, indexItem, renderedId, knownClients);
  const insights = buildTrajectoryInsights(doc, indexItem);

  return `
    ${renderMobileBackBar(titleText)}
    <div class="df-inspector-head">
      <div class="df-inspector-head-main">
        <h2 class="df-inspector-title" title="${esc(titleText)}">${esc(titleText)}</h2>
        <div class="df-row-meta">
          <span class="df-pill ${statusPillClass(outcome)}">${esc(formatOutcomeLabel(outcome))}</span>
          ${showTriageBadge ? `<button type="button" class="df-pill df-pill-action df-triage-pill-${esc(triageStatus)}" id="tr-jump-triage">${esc(formatTriageStatus(triageStatus))}</button>` : ""}
          <span class="mono">${esc(renderedId)}</span>
          ${meta.origin ? `<span>${esc(meta.origin)}</span>` : ""}
          ${meta.provider?.model ? `<span class="mono">${esc(meta.provider.model)}</span>` : ""}
          ${extVer ? `<span class="mono">v${esc(extVer)}</span>` : ""}
          ${
            clientName || clientId
              ? `<button type="button" class="df-pill df-pill-action ${state.client === clientFilterKey && clientFilterKey ? "is-active" : ""}" data-filter-client="${esc(clientFilterKey)}" title="${esc(clientId || clientName)}"><span class="df-client-badge-inline"><span class="df-live-dot ${matchedClient?.online ? "" : "is-off"}"></span><span class="truncate">${esc(clientName || clientId)}</span></span></button>`
              : ""
          }
          ${indexItem?.receivedAt ? `<span>${esc(formatTime(indexItem.receivedAt))}</span>` : ""}
        </div>
        ${
          signals.length > 0
            ? `<div class="df-signal-row" style="margin-top:8px">
                ${signals
                  .map((s) => {
                    const active = state.signal === s;
                    return `<button type="button" class="df-pill df-pill-amber df-pill-action ${active ? "is-active" : ""}" aria-pressed="${active}" data-filter-signal="${esc(s)}" title="${esc(s)}">${esc(formatSignalLabel(s))}</button>`;
                  })
                  .join("")}
              </div>`
            : ""
        }
      </div>
      <div class="df-inspector-actions">
        ${
          continueTarget.canContinue
            ? `<button type="button" class="df-btn ${continueTarget.online ? "df-btn-primary" : "df-btn-accent-subtle"} df-btn-sm" id="tr-continue-chat" title="${esc(continueTarget.online ? t("traj.continueChat") : t("traj.continueChatOfflineHint"))}">${icon(continueTarget.online ? "messageSquare" : "clock")}<span>${esc(continueTarget.online ? t("traj.continueChat") : t("traj.continueChatOffline"))}</span></button>`
            : ""
        }
        <button type="button" class="df-btn df-btn-sm" id="tr-copy-id">${icon("copy")}<span>${esc(t("common.copyId"))}</span></button>
        <button type="button" class="df-btn df-btn-sm" id="tr-start-compare"><span>${esc(t("traj.compareBtn"))}</span></button>
        <button type="button" class="df-btn df-btn-sm" id="tr-export">${icon("download")}<span>${esc(t("common.exportJson"))}</span></button>
        <button type="button" class="df-btn df-btn-ghost-danger df-btn-sm" id="tr-delete">${icon("trash")}<span>${esc(t("common.delete"))}</span></button>
      </div>
    </div>

    ${
      insights.length > 0
        ? `<div class="df-insights-panel">
            <div class="df-insights-head">
              ${icon("alert")}
              <span>${esc(t("traj.insightsTitle"))} (${insights.length})</span>
            </div>
            <div class="df-insights-list">
              ${insights
                .map(
                  (ins, idx) => `
                <div class="df-insight-item is-${esc(ins.severity)}">
                  <div class="df-insight-text">
                    <strong>${esc(ins.title)}</strong>
                    <span class="muted">${esc(ins.detail)}</span>
                  </div>
                  ${
                    ins.action
                      ? `<button type="button" class="df-btn df-btn-ghost df-btn-sm" data-insight-idx="${idx}">${esc(ins.action.label)}</button>`
                      : ""
                  }
                </div>`,
                )
                .join("")}
            </div>
          </div>`
        : ""
    }

    <div class="df-mobile-kpi-bar">
      <div class="df-mobile-kpi-summary">
        <span class="df-nowrap"><strong>${formatCompactNumber(totalTokens)}</strong> ${esc(t("overview.tokUnit"))}</span>
        <span>·</span>
        <span class="df-nowrap"><strong>${esc(formatDuration(durationMs))}</strong></span>
        ${toolFailures > 0 ? `<span>·</span><span class="df-nowrap" style="color:var(--red-text)"><strong>${formatNumber(toolFailures)}</strong> ${esc(t("traj.toolFailures"))}</span>` : `<span>·</span><span class="df-nowrap">${esc(cacheRate)} ${esc(t("traj.cacheHit"))}</span>`}
      </div>
      <button type="button" class="df-btn df-btn-ghost df-btn-sm" id="tr-mobile-kpi-toggle" aria-expanded="${state.mobileKpiExpanded}">
        ${esc(state.mobileKpiExpanded ? t("traj.mobileKpiCollapse") : t("traj.mobileKpiExpand"))}
      </button>
    </div>

    <div class="df-inspector-stats ${state.mobileKpiExpanded ? "is-mobile-open" : ""}">
      <div class="df-mini-stat" title="${esc(`Input: ${formatNumber(inputTokens)} / Output: ${formatNumber(outputTokens)}`)}">
        <div class="df-mini-stat-label">${esc(t("traj.totalTokens"))}</div>
        <div class="df-mini-stat-val">${formatNumber(totalTokens)}</div>
        ${inputTokens > 0 ? `<div class="df-mini-stat-sub"><span class="df-nowrap">In ${esc(formatCompactNumber(inputTokens))}</span> · <span class="df-nowrap">Out ${esc(formatCompactNumber(outputTokens))}</span></div>` : ""}
      </div>
      <div class="df-mini-stat" title="${esc(peakPct !== null ? `${peakPct}% / ${formatNumber(ctxWindow)}` : formatNumber(peakInput))}">
        <div class="df-mini-stat-label">${esc(t("traj.peakInput"))}</div>
        <div class="df-mini-stat-val" style="${peakPct !== null && peakPct >= 85 ? "color:var(--red-text)" : ""}">${formatNumber(peakInput)}</div>
        ${peakPct !== null ? `<div class="df-mini-stat-sub"><span class="df-nowrap">${peakPct}%</span> / <span class="df-nowrap">${esc(formatCompactNumber(ctxWindow))}</span></div>` : ""}
      </div>
      <div class="df-mini-stat" title="${esc(warmCacheRate ? (isZh ? `总命中率 ${cacheRate}（含首轮冷启动）；热阶段命中率 ${warmCacheRate}（剔除首轮冷启动）· ${formatNumber(diag.totalCacheReadTokens || 0)} read` : `Overall ${cacheRate} (incl. cold start #1); Warm ${warmCacheRate} (excl. #1) · ${formatNumber(diag.totalCacheReadTokens || 0)} read`) : cacheRate)}">
        <div class="df-mini-stat-label">${esc(t("traj.cacheHit"))}</div>
        <div class="df-mini-stat-val">${esc(cacheRate)}</div>
        ${
          warmCacheRate || diag.totalCacheReadTokens
            ? `<div class="df-mini-stat-sub">${[
                warmCacheRate
                  ? `<span class="df-nowrap">${isZh ? "热态" : "Warm"} ${esc(warmCacheRate)}</span>`
                  : "",
                diag.totalCacheReadTokens
                  ? `<span class="df-nowrap">${esc(formatCompactNumber(diag.totalCacheReadTokens))} read</span>`
                  : "",
              ]
                .filter(Boolean)
                .join(" · ")}</div>`
            : ""
        }
      </div>
      <div class="df-mini-stat">
        <div class="df-mini-stat-label">${esc(t("traj.modelCalls"))}</div>
        <div class="df-mini-stat-val">${formatNumber(modelCalls)}</div>
        ${modelErrors > 0 ? `<div class="df-mini-stat-sub" style="color:var(--red-text)"><span class="df-nowrap">${modelErrors} err</span></div>` : ""}
      </div>
      <div class="df-mini-stat">
        <div class="df-mini-stat-label">${esc(t("traj.toolCalls"))}</div>
        <div class="df-mini-stat-val">${formatNumber(toolCalls)}</div>
        ${repeats > 0 ? `<div class="df-mini-stat-sub" style="color:var(--amber-text)"><span class="df-nowrap">${repeats} dup</span></div>` : ""}
      </div>
      <div class="df-mini-stat">
        <div class="df-mini-stat-label">${esc(t("traj.toolFailures"))}</div>
        <div class="df-mini-stat-val" style="${toolFailures > 0 ? "color:var(--red-text)" : ""}">${formatNumber(toolFailures)}</div>
        ${compactions > 0 || autoSteer > 0 || subAgents > 0 ? `<div class="df-mini-stat-sub">${[compactions ? `<span class="df-nowrap">C:${compactions}</span>` : "", autoSteer ? `<span class="df-nowrap">S:${autoSteer}</span>` : "", subAgents ? `<span class="df-nowrap">Sub:${subAgents}</span>` : ""].filter(Boolean).join(" · ")}</div>` : ""}
      </div>
      <div class="df-mini-stat">
        <div class="df-mini-stat-label">${esc(t("traj.duration"))}</div>
        <div class="df-mini-stat-val">${esc(formatDuration(durationMs))}</div>
        ${modelWorkMs > 0 ? `<div class="df-mini-stat-sub"><span class="df-nowrap">LLM ${esc(formatDuration(modelWorkMs))}</span></div>` : ""}
      </div>
    </div>

    <div class="df-tabs df-tabs-sticky" role="tablist">
      <button type="button" class="df-tab ${state.detailTab === "timeline" ? "is-active" : ""}" role="tab" id="tr-tab-timeline" aria-controls="tr-detail-body" aria-selected="${state.detailTab === "timeline"}" data-dtab="timeline">${esc(t("traj.tabTimeline"))}</button>
      <button type="button" class="df-tab ${state.detailTab === "diag" ? "is-active" : ""}" role="tab" id="tr-tab-diag" aria-controls="tr-detail-body" aria-selected="${state.detailTab === "diag"}" data-dtab="diag">${esc(t("traj.tabDiag"))}</button>
      <button type="button" class="df-tab ${state.detailTab === "defs" ? "is-active" : ""}" role="tab" id="tr-tab-defs" aria-controls="tr-detail-body" aria-selected="${state.detailTab === "defs"}" data-dtab="defs">${esc(t("traj.tabDefs"))}</button>
      <button type="button" class="df-tab ${state.detailTab === "payload" ? "is-active" : ""}" role="tab" id="tr-tab-payload" aria-controls="tr-detail-body" aria-selected="${state.detailTab === "payload"}" data-dtab="payload">${esc(t("traj.tabPayload"))}</button>
      <button type="button" class="df-tab ${state.detailTab === "triage" ? "is-active" : ""}" role="tab" id="tr-tab-triage" aria-controls="tr-detail-body" aria-selected="${state.detailTab === "triage"}" data-dtab="triage">${esc(t("traj.tabTriage"))}</button>
      <button type="button" class="df-tab ${state.detailTab === "raw" ? "is-active" : ""}" role="tab" id="tr-tab-raw" aria-controls="tr-detail-body" aria-selected="${state.detailTab === "raw"}" data-dtab="raw">${esc(t("traj.tabRaw"))}</button>
    </div>

    <div id="tr-detail-body" role="tabpanel" aria-labelledby="tr-tab-${esc(state.detailTab)}" class="df-view-enter">
      ${renderDetailTabBody(doc, indexItem, renderedId)}
    </div>
  `;
}

function renderDetailTabBody(doc, indexItem, renderedId) {
  if (state.detailTab === "timeline") return renderTimelineTab(doc, renderedId, indexItem);
  if (state.detailTab === "diag") return renderDiagnosticsTab(doc, renderedId);
  if (state.detailTab === "defs") return renderDefsTab(doc, renderedId);
  if (state.detailTab === "payload") return renderLatestPayloadTab(doc, renderedId);
  if (state.detailTab === "triage") return renderTriageTab(doc, indexItem, renderedId);
  return renderRawTab(doc, renderedId);
}

function switchDetailTab(pane, selectedDoc, selectedItem, renderedId, nextTab, opts = {}) {
  const tabsBar = pane.querySelector(".df-tabs");
  state.detailTab = nextTab;
  pane.querySelectorAll("[data-dtab]").forEach((el) => {
    const active = el.getAttribute("data-dtab") === nextTab;
    el.classList.toggle("is-active", active);
    el.setAttribute("aria-selected", String(active));
    el.tabIndex = active ? 0 : -1;
  });
  const bodyEl = pane.querySelector("#tr-detail-body");
  if (bodyEl) bodyEl.setAttribute("aria-labelledby", `tr-tab-${nextTab}`);
  positionTabIndicator(tabsBar, true);
  swapDetailBody(pane, selectedDoc, selectedItem, renderedId, opts);
}

function bindInspectorEvents(pane, ctx, selectedDoc, selectedItem, renderedId) {
  const insights = buildTrajectoryInsights(selectedDoc, selectedItem);

  pane.querySelectorAll("[data-insight-idx]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const idx = Number(btn.getAttribute("data-insight-idx"));
      const ins = insights[idx];
      if (!ins?.action) return;
      if (ins.action.type === "defs-diff") {
        switchDetailTab(pane, selectedDoc, selectedItem, renderedId, "defs");
        pane.querySelector("#tr-prompt-diff-card")?.scrollIntoView({
          block: "start",
          behavior: prefersReducedMotion() ? "auto" : "smooth",
        });
      } else if (ins.action.type === "tab-diag") {
        switchDetailTab(pane, selectedDoc, selectedItem, renderedId, "diag");
      } else if (ins.action.type === "filter-errors") {
        state.timelineFilter = "errors";
        state.timelineLimit = TIMELINE_INITIAL_ITEMS;
        if (state.detailTab !== "timeline") {
          switchDetailTab(pane, selectedDoc, selectedItem, renderedId, "timeline");
        } else {
          swapDetailBody(pane, selectedDoc, selectedItem, renderedId);
        }
        pane.querySelector(".df-timeline-toolbar")?.scrollIntoView({
          block: "start",
          behavior: prefersReducedMotion() ? "auto" : "smooth",
        });
      } else if (ins.action.type === "jump-anchor" && ins.action.anchor) {
        if (state.detailTab !== "timeline") {
          switchDetailTab(pane, selectedDoc, selectedItem, renderedId, "timeline");
        }
        revealAnchorElement(
          pane,
          `[data-step-anchor="${CSS.escape(ins.action.anchor)}"]`,
          ins.action.anchor,
        );
      }
    });
  });

  pane.querySelector("#tr-jump-triage")?.addEventListener("click", () => {
    switchDetailTab(pane, selectedDoc, selectedItem, renderedId, "triage");
  });

  pane.querySelector("#tr-mobile-kpi-toggle")?.addEventListener("click", (e) => {
    const btn = e.currentTarget;
    state.mobileKpiExpanded = !state.mobileKpiExpanded;
    const grid = pane.querySelector(".df-inspector-stats");
    grid?.classList.toggle("is-mobile-open", state.mobileKpiExpanded);
    btn.setAttribute("aria-expanded", String(state.mobileKpiExpanded));
    btn.textContent = state.mobileKpiExpanded
      ? t("traj.mobileKpiCollapse")
      : t("traj.mobileKpiExpand");
  });

  pane.querySelector("#tr-continue-chat")?.addEventListener("click", () => {
    const activeCtx = state.lastCtx || ctx;
    const knownClients = activeCtx?.allClients || activeCtx?.clients || [];
    const target = resolveTrajectoryContinueTarget(
      selectedDoc,
      selectedItem,
      renderedId,
      knownClients,
    );
    if (!target.canContinue) return;
    activeCtx.navigate("remote", {
      clientId: target.clientId,
      convId: target.conversationId,
      convTitle: target.title,
    });
  });

  pane.querySelector("#tr-start-compare")?.addEventListener("click", () => {
    const container = state.lastContainer;
    if (!container) return;
    state.rightMode = "compare";
    state.compareIds = [renderedId];
    updateModeButtons(container);
    renderListOnly(container, state.lastCtx || ctx);
    renderRightPane(container, state.lastCtx || ctx);
  });

  pane.querySelectorAll("[data-filter-client]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const container = state.lastContainer;
      const key = btn.getAttribute("data-filter-client") || "";
      if (!container || !key) return;
      applyDrillDownFilter(container, ctx, { client: state.client === key ? "" : key });
      btn.classList.toggle("is-active", state.client === key);
    });
  });

  pane.querySelectorAll("[data-filter-signal]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const activeCtx = state.lastCtx || ctx;
      const sig = btn.getAttribute("data-filter-signal") || "";
      state.signal = state.signal === sig ? "" : sig;
      const container = state.lastContainer;
      if (container) {
        syncFacetSelects(container, activeCtx.trajectories || []);
        const sel = container.querySelector("#tr-signal-select");
        if (sel) sel.value = state.signal;
        syncMoreFiltersBadge(container);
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
      switchDetailTab(pane, selectedDoc, selectedItem, renderedId, nextTab);
    });
  });

  pane.querySelector("#tr-copy-id")?.addEventListener("click", async (e) => {
    await safeCopy(renderedId || "", e.currentTarget);
  });

  pane.querySelector("#tr-export")?.addEventListener("click", () => {
    if (selectedDoc?._projected) {
      triggerNativeTrajectoryDownload(renderedId);
      return;
    }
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
    const preFiltered = sortItems(filterItems(preCtx.trajectories || []));
    const prevIdx = Math.max(
      0,
      preFiltered.findIndex((item) => item.id === targetId),
    );
    setButtonBusy(btn, true, t("common.deleting"));
    try {
      await api.deleteTrajectory(targetId);
      const liveCtx = state.lastCtx || ctx;
      state.detailCache.delete(targetId);
      clearProjectedStateForId(targetId);
      state.revisions.delete(targetId);
      state.inFlight.delete(targetId);
      state.errorCache.delete(targetId);
      state.compareIds = state.compareIds.filter((cid) => cid !== targetId);
      state.analyticsData = null;
      if (state.selectedId === targetId) {
        state.selectedId = null;
        state.rightMode = "analytics";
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
        syncFacetSelects(state.lastContainer, remaining);
        updateModeButtons(state.lastContainer);
        renderListOnly(state.lastContainer, liveCtx);
        renderRightPane(state.lastContainer, liveCtx);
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

  bindTabBodyEvents(pane, ctx, selectedDoc, selectedItem, renderedId);
}

function swapDetailBody(pane, selectedDoc, selectedItem, renderedId, opts = {}) {
  const bodyEl = pane.querySelector("#tr-detail-body");
  if (!bodyEl) return;
  clearInspectorRegistries();
  bodyEl.classList.remove("df-view-enter");
  bodyEl.innerHTML = renderDetailTabBody(selectedDoc, selectedItem, renderedId);
  void bodyEl.offsetWidth;
  bodyEl.classList.add("df-view-enter");
  bindTabBodyEvents(pane, state.lastCtx, selectedDoc, selectedItem, renderedId);
  if (!opts.skipScrollClamp) {
    const tabsBar = pane.querySelector(".df-tabs-sticky");
    const backBar = pane.querySelector(".df-mobile-back-bar");
    const stickyOffset =
      backBar && getComputedStyle(backBar).display !== "none" ? backBar.offsetHeight : 0;
    if (tabsBar && pane.scrollTop > tabsBar.offsetTop - stickyOffset) {
      pane.scrollTop = Math.max(0, tabsBar.offsetTop - stickyOffset);
    }
  }
  if (opts.restoreFocusSel) {
    pane.querySelector(opts.restoreFocusSel)?.focus({ preventScroll: true });
  }
}

function hydrateLazyDetails(det) {
  if (!det || det.tagName !== "DETAILS") return;
  const key = det.getAttribute("data-detail-key");
  if (!key) return;
  const renderer = state.lazyDetailRenderers.get(key);
  if (!renderer) return;
  const last = det.lastElementChild;
  const body =
    last && last.getAttribute("data-lazy-body") === key
      ? last
      : det.querySelector(`[data-lazy-body="${CSS.escape(key)}"]`);
  state.lazyDetailRenderers.delete(key);
  if (!body) return;
  body.removeAttribute("data-lazy-body");
  body.innerHTML = renderer();
}

function renderLazyDetails({
  key,
  cls = "df-details",
  attrs = "",
  summaryHtml,
  renderBody,
  bodyStyle = "",
  defaultOpen = false,
}) {
  const isOpen = state.openDetails.has(key) || (defaultOpen && !state.closedDetails.has(key));
  const styleAttr = bodyStyle ? ` style="${esc(bodyStyle)}"` : "";
  const extraAttrs = attrs ? ` ${attrs}` : "";
  if (isOpen) {
    return `
      <details class="${cls}" data-detail-key="${esc(key)}"${extraAttrs} open>
        <summary>${summaryHtml}</summary>
        <div class="df-details-body"${styleAttr}>${renderBody()}</div>
      </details>`;
  }
  state.lazyDetailRenderers.set(key, renderBody);
  return `
    <details class="${cls}" data-detail-key="${esc(key)}"${extraAttrs}>
      <summary>${summaryHtml}</summary>
      <div class="df-details-body" data-lazy-body="${esc(key)}"${styleAttr}></div>
    </details>`;
}

function renderTimelinePagerHtml(rendered, total) {
  const remaining = Math.max(0, total - rendered);
  if (remaining <= 0) return "";
  const nextStep = Math.min(TIMELINE_PAGE_SIZE, remaining);
  return `
    <div class="df-timeline-pager" id="tr-tl-pager">
      <span>${esc(t("traj.timelineShowing"))} <strong>${formatNumber(rendered)}</strong> / ${formatNumber(total)} ${esc(t("traj.timelineItemsUnit"))}</span>
      <div class="df-timeline-pager-actions">
        <button type="button" class="df-btn df-btn-sm df-btn-accent-subtle" id="tr-tl-load-more">
          ${esc(t("traj.timelineLoadMore"))} ${formatNumber(nextStep)} ${esc(t("traj.timelineItemsUnit"))}
        </button>
        <button type="button" class="df-btn df-btn-ghost df-btn-sm" id="tr-tl-jump-latest">
          ${esc(t("traj.timelineJumpLatest"))} ↓
        </button>
        <button type="button" class="df-btn df-btn-ghost df-btn-sm" id="tr-tl-show-all">
          ${esc(t("traj.timelineShowAll"))} (${formatNumber(total)})
        </button>
      </div>
    </div>
  `;
}

function appendTimelineItems(pane, targetCount) {
  const total = state.timelineItems.length;
  if (total === 0) return;
  const clamped = Math.min(total, Math.max(state.timelineRenderedCount, targetCount));
  if (clamped <= state.timelineRenderedCount) return;

  const pager = pane.querySelector("#tr-tl-pager");
  const container = pager?.parentElement || pane.querySelector("#tr-detail-body .df-timeline");
  if (!container) return;

  let html = "";
  for (let i = state.timelineRenderedCount; i < clamped; i += 1) {
    html += state.timelineItems[i].render();
  }
  state.timelineRenderedCount = clamped;
  state.timelineLimit = Math.max(state.timelineLimit, clamped);

  if (pager) {
    pager.insertAdjacentHTML("beforebegin", html);
    if (clamped >= total) {
      pager.remove();
    } else {
      pager.outerHTML = renderTimelinePagerHtml(clamped, total);
    }
  } else {
    container.insertAdjacentHTML("beforeend", html);
  }
  syncExpandAllLabel(pane);
}

function ensureTimelineRenderedUpTo(pane, matchFn) {
  if (!Array.isArray(state.timelineItems) || state.timelineItems.length === 0) return -1;
  const idx = state.timelineItems.findIndex(matchFn);
  if (idx < 0) return -1;
  if (idx >= state.timelineRenderedCount) {
    appendTimelineItems(pane, idx + 1);
  }
  return idx;
}

function renderJsonSearchOrPreview(cached, blockKey, query, previewLimit) {
  const q = String(query || "")
    .trim()
    .toLowerCase();
  if (q) {
    const lines = cached.getLines();
    const matched = [];
    for (let i = 0; i < lines.length; i += 1) {
      if (lines[i].toLowerCase().includes(q)) {
        matched.push(`${String(i + 1).padStart(5, " ")} │ ${lines[i]}`);
        if (matched.length >= 400) break;
      }
    }
    const matchInfo =
      matched.length > 0
        ? `${matched.length}${matched.length >= 400 ? "+" : ""} ${t("traj.rawMatches")}`
        : t("traj.rawNoMatches");
    const html =
      matched.length > 0
        ? `<pre class="df-pre df-pre-unbounded">${esc(matched.join("\n"))}</pre>`
        : renderEmptyState({ iconName: "search", title: t("traj.rawNoMatches"), compact: true });
    return { html, matchInfo };
  }
  return {
    html: renderTruncatablePre(
      cached.text,
      blockKey,
      previewLimit,
      "df-pre df-pre-unbounded",
      t("traj.showFullRawJson"),
    ),
    matchInfo: "",
  };
}

function updateRawSearchResults(pane, doc, renderedId) {
  const resultsEl = pane.querySelector("#tr-raw-results");
  if (!resultsEl) return;
  const cached = getCachedFormattedJson(doc, "raw-json", doc);
  const rawKey = `${renderedId || "doc"}:raw:json`;
  const { html, matchInfo } = renderJsonSearchOrPreview(cached, rawKey, state.rawSearch, 20000);
  resultsEl.innerHTML = html;
  const infoEl = pane.querySelector("#tr-raw-match-info");
  if (infoEl) {
    infoEl.textContent = matchInfo;
    infoEl.style.display = matchInfo ? "" : "none";
  }
}

function updatePayloadSearchResults(pane, doc, renderedId) {
  const resultsEl = pane.querySelector("#tr-payload-results");
  if (!resultsEl) return;
  const view = projectLatestPayloadForDisplay(doc, {
    hideSystem: state.payloadHideSystem,
    hideTools: state.payloadHideTools,
  });
  if (!view) return;
  const modeKey = `${view.hideSystem ? "hs" : "ss"}:${view.hideTools ? "ht" : "st"}`;
  const cached = getCachedFormattedJson(doc, `payload-json:${modeKey}`, () => view.displayBody);
  const payloadKey = `${renderedId || "doc"}:latest-payload:${modeKey}`;
  const { html, matchInfo } = renderJsonSearchOrPreview(
    cached,
    payloadKey,
    state.payloadSearch,
    30000,
  );
  resultsEl.innerHTML = html;
  const infoEl = pane.querySelector("#tr-payload-match-info");
  if (infoEl) {
    infoEl.textContent = matchInfo;
    infoEl.style.display = matchInfo ? "" : "none";
  }
}

function bindTabBodyEvents(pane, ctx, selectedDoc, selectedItem, renderedId) {
  const bodyEl = pane.querySelector("#tr-detail-body");
  if (!bodyEl) return;

  bodyEl._dfActive = { pane, ctx, selectedDoc, selectedItem, renderedId };

  if (!bodyEl._dfDelegated) {
    bodyEl._dfDelegated = true;

    // Capture-phase toggle delegation: <details> toggle does NOT bubble
    bodyEl.addEventListener(
      "toggle",
      (e) => {
        const det = e.target;
        if (!det || det.tagName !== "DETAILS" || !det.isConnected) return;
        const active = bodyEl._dfActive;
        if (!active) return;
        const key = det.getAttribute("data-detail-key");
        if (det.open) {
          hydrateLazyDetails(det);
          if (key) {
            state.openDetails.add(key);
            state.closedDetails.delete(key);
          }
        } else if (key) {
          state.openDetails.delete(key);
          state.closedDetails.add(key);
        }
        syncExpandAllLabel(active.pane);
      },
      true,
    );

    bodyEl.addEventListener("click", async (e) => {
      const target = e.target;
      if (!target || typeof target.closest !== "function") return;
      const active = bodyEl._dfActive;
      if (!active) return;
      const {
        pane: activePane,
        ctx: activeCtx,
        selectedDoc: doc,
        selectedItem: item,
        renderedId: docId,
      } = active;

      // 1. Copy button (inside summary or body)
      const copyBtn = target.closest("[data-copy-key]");
      if (copyBtn) {
        e.stopPropagation();
        const key = copyBtn.getAttribute("data-copy-key") || "";
        await safeCopy(resolveCopyText(key), copyBtn);
        return;
      }

      // 2. Jump from LLM Call / Payload drawer to Context Definitions tab
      const jumpDefBtn = target.closest("[data-jump-def]");
      if (jumpDefBtn) {
        e.stopPropagation();
        const targetKey = jumpDefBtn.getAttribute("data-jump-def") || "";
        switchDetailTab(activePane, doc, item, docId, "defs");
        const det = activePane.querySelector(`[data-def-anchor="${CSS.escape(targetKey)}"]`);
        if (det) {
          if (det.tagName === "DETAILS") {
            det.open = true;
            hydrateLazyDetails(det);
            const dKey = det.getAttribute("data-detail-key");
            if (dKey) {
              state.openDetails.add(dKey);
              state.closedDetails.delete(dKey);
            }
          }
          det.scrollIntoView({
            block: "center",
            behavior: prefersReducedMotion() ? "auto" : "smooth",
          });
          det.classList.add("is-flash-highlight");
          setTimeout(() => det.classList.remove("is-flash-highlight"), 1400);
        }
        return;
      }

      // 2b. Interactive Tool Definition selection inside Tool Sets / Payload hidden tools
      const toolPillBtn = target.closest("[data-toolset-key][data-tool-idx]");
      if (toolPillBtn) {
        e.stopPropagation();
        const tsKey = toolPillBtn.getAttribute("data-toolset-key") || "";
        const rawIdx = toolPillBtn.getAttribute("data-tool-idx") || "all";
        const entry = state.toolSetRegistry.get(tsKey);
        const viewer = toolPillBtn.closest(`[data-toolset-viewer="${CSS.escape(tsKey)}"]`);
        if (!entry || !viewer) return;
        const alreadyActive = toolPillBtn.classList.contains("is-active");
        const nextIdx = alreadyActive && rawIdx !== "all" ? "all" : rawIdx;
        viewer.querySelectorAll("[data-toolset-key][data-tool-idx]").forEach((btn) => {
          const isMatch = (btn.getAttribute("data-tool-idx") || "all") === nextIdx;
          btn.classList.toggle("is-active", isMatch);
          btn.setAttribute("aria-pressed", isMatch ? "true" : "false");
        });
        const panel = viewer.querySelector(".df-toolset-panel");
        if (panel) {
          if (nextIdx === "all") {
            panel.innerHTML = renderTruncatablePre(
              entry.rawJson,
              `${entry.detKey}:pre`,
              6000,
              "df-pre",
              t("traj.showFullRawJson"),
            );
          } else {
            const idxNum = Number(nextIdx);
            const toolItem = Number.isInteger(idxNum) ? entry.items[idxNum] : null;
            if (toolItem) {
              panel.innerHTML = renderToolDefCardHtml(toolItem, tsKey);
            }
          }
        }
        return;
      }

      // 3. Timeline filter chips & reset
      const tlFilterBtn = target.closest("[data-tl-filter]");
      if (tlFilterBtn) {
        const next = tlFilterBtn.getAttribute("data-tl-filter");
        if (state.timelineFilter === next) return;
        state.timelineFilter = next;
        state.timelineLimit = TIMELINE_INITIAL_ITEMS;
        swapDetailBody(activePane, doc, item, docId, {
          restoreFocusSel: `[data-tl-filter="${CSS.escape(next)}"]`,
        });
        return;
      }

      if (target.closest("#tr-tl-reset")) {
        state.timelineFilter = "all";
        state.timelineLimit = TIMELINE_INITIAL_ITEMS;
        swapDetailBody(activePane, doc, item, docId, {
          restoreFocusSel: '[data-tl-filter="all"]',
        });
        return;
      }

      // 4. Timeline windowed pager actions
      if (target.closest("#tr-tl-load-more")) {
        if (doc?._projected) {
          const evState = state.projectedEventsCache.get(`${docId}:${state.timelineFilter}`);
          if (evState && !evState.loading && evState.hasMore) {
            void loadProjectedEventsPage(docId, state.timelineFilter, {
              offset: evState.offset + evState.items.length,
              limit: PROJECTED_EVENTS_PAGE_SIZE,
              mode: "append",
            });
          }
          return;
        }
        appendTimelineItems(activePane, state.timelineRenderedCount + TIMELINE_PAGE_SIZE);
        return;
      }

      if (target.closest("#tr-tl-load-prev")) {
        if (doc?._projected) {
          const evState = state.projectedEventsCache.get(`${docId}:${state.timelineFilter}`);
          if (evState && !evState.loading && evState.hasPrev) {
            const prevOffset = Math.max(0, evState.offset - PROJECTED_EVENTS_PAGE_SIZE);
            const prevLimit = Math.max(1, evState.offset - prevOffset);
            void loadProjectedEventsPage(docId, state.timelineFilter, {
              offset: prevOffset,
              limit: prevLimit,
              mode: "prepend",
            });
          }
        }
        return;
      }

      if (target.closest("#tr-tl-back-start")) {
        if (doc?._projected) {
          void loadProjectedEventsPage(docId, state.timelineFilter, {
            offset: 0,
            limit: PROJECTED_EVENTS_PAGE_SIZE,
            mode: "replace",
          });
        }
        return;
      }

      if (target.closest("#tr-tl-proj-retry")) {
        if (doc?._projected) {
          void loadProjectedEventsPage(docId, state.timelineFilter, {
            offset: 0,
            limit: PROJECTED_EVENTS_PAGE_SIZE,
            mode: "replace",
          });
        }
        return;
      }

      const retrySecBtn = target.closest("[data-retry-section]");
      if (retrySecBtn) {
        const sec = retrySecBtn.getAttribute("data-retry-section") || "";
        if (sec && doc?._projected) {
          state.projectedSectionsError.delete(`${docId}:${sec}`);
          void loadProjectedSection(docId, sec);
          swapDetailBody(activePane, doc, item, docId, { skipScrollClamp: true });
        }
        return;
      }

      if (target.closest("#tr-projected-download")) {
        triggerNativeTrajectoryDownload(docId);
        return;
      }

      if (target.closest("#tr-tl-show-all")) {
        appendTimelineItems(activePane, state.timelineItems.length);
        return;
      }

      if (target.closest("#tr-tl-continue-chat")) {
        const knownClients = activeCtx?.allClients || activeCtx?.clients || [];
        const continueTarget = resolveTrajectoryContinueTarget(doc, item, docId, knownClients);
        if (continueTarget.canContinue) {
          activeCtx.navigate("remote", {
            clientId: continueTarget.clientId,
            convId: continueTarget.conversationId,
            convTitle: continueTarget.title,
          });
        }
        return;
      }

      if (target.closest("#tr-tl-jump-latest")) {
        if (doc?._projected) {
          void loadProjectedEventsPage(docId, state.timelineFilter, {
            tail: true,
            limit: PROJECTED_EVENTS_PAGE_SIZE,
            mode: "replace",
          });
          return;
        }
        appendTimelineItems(activePane, state.timelineItems.length);
        const timeline = activePane.querySelector("#tr-detail-body .df-timeline");
        const lastCard = timeline?.lastElementChild;
        if (lastCard) {
          lastCard.scrollIntoView({
            block: "end",
            behavior: prefersReducedMotion() ? "auto" : "smooth",
          });
        }
        return;
      }

      // 5. Expand / Collapse All rendered <details>
      if (target.closest("#tr-expand-all")) {
        const details = activePane.querySelectorAll("details[data-detail-key]");
        const anyClosed = Array.from(details).some((d) => !d.open);
        details.forEach((d) => {
          d.open = anyClosed;
          const key = d.getAttribute("data-detail-key");
          if (anyClosed) {
            hydrateLazyDetails(d);
            if (key) {
              state.openDetails.add(key);
              state.closedDetails.delete(key);
            }
          } else if (key) {
            state.openDetails.delete(key);
            state.closedDetails.add(key);
          }
        });
        syncExpandAllLabel(activePane);
        return;
      }

      // 6. Jump from Waterfall / Context Trend / Heavy Message row to Timeline step
      const jumpStepEl = target.closest("[data-jump-step]");
      if (jumpStepEl) {
        const anchor = jumpStepEl.getAttribute("data-jump-step") || "";
        if (!anchor) return;
        state.timelineFilter = "all";
        switchDetailTab(activePane, doc, item, docId, "timeline");
        revealAnchorElement(activePane, `[data-step-anchor="${CSS.escape(anchor)}"]`, anchor);
        return;
      }

      // 7. Incremental expand (+80 KB) for large text/JSON blocks
      const expandMoreBtn = target.closest("[data-expand-more]");
      if (expandMoreBtn) {
        const key = expandMoreBtn.getAttribute("data-expand-more");
        if (!key) return;
        const entry = state.largeTextRegistry.get(key);
        const wrap = expandMoreBtn.closest("[data-large-wrap]");
        if (wrap && entry) {
          const nextLimit = entry.limit + LARGE_BLOCK_STEP_CHARS;
          state.expandedLargeBlocks.set(key, nextLimit);
          if (nextLimit >= entry.text.length) {
            state.expandedLargeBlocks.set(key, Number.POSITIVE_INFINITY);
            state.largeTextRegistry.delete(key);
            wrap.innerHTML = renderPreChunks(entry.text, entry.preClass);
          } else {
            wrap.outerHTML = renderTruncatablePre(
              entry.text,
              key,
              nextLimit,
              entry.preClass,
              entry.expandLabel,
            );
          }
        } else {
          swapDetailBody(activePane, doc, item, docId, { skipScrollClamp: true });
        }
        return;
      }

      // 8. Full expand for large text/JSON blocks (rendered as chunked <pre>s)
      const expandFullBtn = target.closest("[data-expand-large]");
      if (expandFullBtn) {
        const key = expandFullBtn.getAttribute("data-expand-large");
        if (!key) return;
        state.expandedLargeBlocks.set(key, Number.POSITIVE_INFINITY);
        const entry = state.largeTextRegistry.get(key);
        state.largeTextRegistry.delete(key);
        const wrap = expandFullBtn.closest("[data-large-wrap]");
        if (wrap && entry && typeof entry.text === "string") {
          wrap.innerHTML = renderPreChunks(entry.text, entry.preClass || "df-pre");
          const focusTarget = wrap.firstElementChild;
          if (focusTarget) {
            focusTarget.tabIndex = 0;
            focusTarget.focus({ preventScroll: true });
          }
        } else {
          swapDetailBody(activePane, doc, item, docId, { skipScrollClamp: true });
        }
        return;
      }

      // 9. Raw JSON actions
      const copyRawBtn = target.closest("#tr-copy-raw");
      if (copyRawBtn) {
        const cached = getCachedFormattedJson(doc, "raw-json", doc);
        await safeCopy(cached.text, copyRawBtn);
        return;
      }

      if (target.closest("#tr-download-raw")) {
        if (doc?._projected) {
          triggerNativeTrajectoryDownload(docId);
          return;
        }
        downloadJson(`${docId}.json`, doc);
        return;
      }

      if (target.closest("#tr-load-full-raw")) {
        void loadFullRawDocument(docId);
        return;
      }

      // 10. Latest Payload toggles & actions
      if (target.closest("#tr-payload-hide-system")) {
        state.payloadHideSystem = !state.payloadHideSystem;
        swapDetailBody(activePane, doc, item, docId, {
          skipScrollClamp: true,
          restoreFocusSel: "#tr-payload-hide-system",
        });
        return;
      }

      if (target.closest("#tr-payload-hide-tools")) {
        state.payloadHideTools = !state.payloadHideTools;
        swapDetailBody(activePane, doc, item, docId, {
          skipScrollClamp: true,
          restoreFocusSel: "#tr-payload-hide-tools",
        });
        return;
      }

      const copyPayloadBtn = target.closest("#tr-copy-payload");
      if (copyPayloadBtn) {
        const view = projectLatestPayloadForDisplay(doc, {
          hideSystem: state.payloadHideSystem,
          hideTools: state.payloadHideTools,
        });
        if (!view) return;
        const modeKey = `${view.hideSystem ? "hs" : "ss"}:${view.hideTools ? "ht" : "st"}`;
        const cached = getCachedFormattedJson(
          doc,
          `payload-json:${modeKey}`,
          () => view.displayBody,
        );
        await safeCopy(cached.text, copyPayloadBtn);
        return;
      }

      if (target.closest("#tr-download-payload")) {
        const view = projectLatestPayloadForDisplay(doc, {
          hideSystem: state.payloadHideSystem,
          hideTools: state.payloadHideTools,
        });
        if (!view) return;
        downloadJson(`${docId}-latest-payload.json`, view.displayBody);
      }
    });

    // Debounced in-place search for Raw JSON & Latest Payload tabs
    bodyEl.addEventListener("input", (e) => {
      const el = e.target;
      if (!el || (el.id !== "tr-raw-search" && el.id !== "tr-payload-search")) return;
      const active = bodyEl._dfActive;
      if (!active) return;

      if (el.id === "tr-raw-search") {
        state.rawSearch = el.value;
      } else {
        state.payloadSearch = el.value;
      }

      clearTimeout(state.searchDebounceTimer);
      state.searchDebounceTimer = setTimeout(() => {
        state.searchDebounceTimer = null;
        if (!bodyEl.isConnected || bodyEl._dfActive !== active) return;
        if (el.id === "tr-raw-search") {
          updateRawSearchResults(active.pane, active.selectedDoc, active.renderedId);
        } else {
          updatePayloadSearchResults(active.pane, active.selectedDoc, active.renderedId);
        }
      }, SEARCH_DEBOUNCE_MS);
    });
  }

  // Triage & Eval tab events (only attaches when triage form is rendered)
  bindTriageTabEvents(pane, ctx, selectedDoc, selectedItem, renderedId);

  syncExpandAllLabel(pane);
}

function bindTriageTabEvents(pane, ctx, selectedDoc, selectedItem, renderedId) {
  const form = pane.querySelector("#tr-triage-form");
  if (!form) return;

  const selectedTags = new Set(
    Array.isArray(selectedItem?.triageTags) ? selectedItem.triageTags : [],
  );

  const syncTagChips = () => {
    form.querySelectorAll("[data-triage-tag]").forEach((btn) => {
      const tag = btn.getAttribute("data-triage-tag");
      const active = selectedTags.has(tag);
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-pressed", String(active));
    });
  };

  form.querySelectorAll("[data-triage-tag]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const tag = btn.getAttribute("data-triage-tag");
      if (!tag) return;
      if (selectedTags.has(tag)) selectedTags.delete(tag);
      else if (selectedTags.size < 12) selectedTags.add(tag);
      syncTagChips();
    });
  });

  const customTagInput = form.querySelector("#tr-triage-custom-tag");
  customTagInput?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      const val = customTagInput.value.trim().slice(0, 40);
      if (!val) return;
      if (selectedTags.size < 12) selectedTags.add(val);
      customTagInput.value = "";
      const row = form.querySelector("#tr-triage-tags-row");
      if (row && !row.querySelector(`[data-triage-tag="${CSS.escape(val)}"]`)) {
        const chip = document.createElement("button");
        chip.type = "button";
        chip.className = "df-filter-chip is-active";
        chip.setAttribute("aria-pressed", "true");
        chip.setAttribute("data-triage-tag", val);
        chip.textContent = val;
        chip.addEventListener("click", () => {
          if (selectedTags.has(val)) selectedTags.delete(val);
          else selectedTags.add(val);
          syncTagChips();
        });
        row.appendChild(chip);
      } else {
        syncTagChips();
      }
    }
  });

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const saveBtn = form.querySelector("#tr-triage-save");
    if (!saveBtn || saveBtn.disabled) return;
    const statusVal = form.querySelector("#tr-triage-status")?.value || "untriaged";
    const noteVal = form.querySelector("#tr-triage-note")?.value || "";
    setButtonBusy(saveBtn, true);
    try {
      const res = await api.updateTrajectoryAnnotation(renderedId, {
        triageStatus: statusVal,
        tags: [...selectedTags],
        note: noteVal,
      });
      const liveCtx = state.lastCtx || ctx;
      if (res?.annotation) {
        liveCtx?.updateTrajectoryAnnotationLocally?.(renderedId, res.annotation);
        state.analyticsData = null;
        if (
          state.lastContainer?.isConnected &&
          state.lastContainer.dataset.view === "trajectories"
        ) {
          renderListOnly(state.lastContainer, liveCtx);
          const headPill = pane.querySelector("#tr-jump-triage");
          if (headPill) {
            headPill.className = `df-pill df-pill-action df-triage-pill-${res.annotation.triageStatus}`;
            headPill.textContent = formatTriageStatus(res.annotation.triageStatus);
          }
          const updatedEl = form.querySelector("#tr-triage-updated");
          if (updatedEl) {
            updatedEl.textContent = `${t("traj.triageUpdatedAt")}: ${formatTime(res.annotation.updatedAt)}`;
          }
        }
      }
      showToast(t("traj.triageSaved"), "success");
    } catch (err) {
      if (err?.status !== 401) {
        showToast(err.message || t("traj.triageSaveFailed"), "error");
      }
    } finally {
      if (saveBtn.isConnected) setButtonBusy(saveBtn, false);
    }
  });

  pane.querySelector("#tr-export-eval")?.addEventListener("click", () => {
    const liveItem =
      (state.lastCtx?.trajectories || []).find((it) => it.id === renderedId) || selectedItem;
    const payload = buildEvalFixtureExport(selectedDoc, liveItem);
    downloadJson(`${renderedId}-eval-case.json`, payload);
    showToast(t("traj.evalExportSuccess"), "success");
  });
}

function revealAnchorElement(pane, selector, anchorStr = "") {
  const stepRunMatch = /^step-run-(\d+)-/.exec(String(anchorStr || ""));
  if (stepRunMatch) {
    const targetRunIdx = Number(stepRunMatch[1]);
    ensureTimelineRenderedUpTo(pane, (entry) => entry.runIdx === targetRunIdx);
    const owningDrawer = pane.querySelector(
      `details.df-run-trace-drawer[data-run-idx="${targetRunIdx}"]`,
    );
    if (owningDrawer) {
      owningDrawer.open = true;
      hydrateLazyDetails(owningDrawer);
      const dKey = owningDrawer.getAttribute("data-detail-key");
      if (dKey) {
        state.openDetails.add(dKey);
        state.closedDetails.delete(dKey);
      }
    }
  }
  const target = pane.querySelector(selector);
  if (!target) return;
  let ancestor = target.parentElement;
  while (ancestor && ancestor !== pane) {
    if (ancestor.tagName === "DETAILS") {
      ancestor.open = true;
      hydrateLazyDetails(ancestor);
      const key = ancestor.getAttribute("data-detail-key");
      if (key) {
        state.openDetails.add(key);
        state.closedDetails.delete(key);
      }
    }
    ancestor = ancestor.parentElement;
  }
  if (target.tagName === "DETAILS") {
    target.open = true;
    hydrateLazyDetails(target);
    const key = target.getAttribute("data-detail-key");
    if (key) {
      state.openDetails.add(key);
      state.closedDetails.delete(key);
    }
  }
  syncExpandAllLabel(pane);
  target.scrollIntoView({
    block: "center",
    behavior: prefersReducedMotion() ? "auto" : "smooth",
  });
  target.classList.add("is-flash-highlight");
  setTimeout(() => target.classList.remove("is-flash-highlight"), 1400);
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

function renderPreChunks(text, preClass = "df-pre") {
  if (text.length <= PRE_CHUNK_CHARS) {
    return `<pre class="${preClass}">${esc(text)}</pre>`;
  }
  const chunks = [];
  let pos = 0;
  const len = text.length;
  while (pos < len) {
    let end = Math.min(len, pos + PRE_CHUNK_CHARS);
    if (end < len) {
      const nl = text.lastIndexOf("\n", end);
      if (nl > pos + PRE_CHUNK_CHARS - 8192) {
        end = nl + 1;
      }
    }
    chunks.push(`<pre class="${preClass} df-pre-chunk">${esc(text.slice(pos, end))}</pre>`);
    pos = end;
  }
  return `<div class="df-pre-chunks">${chunks.join("")}</div>`;
}

function renderTruncatablePre(
  text,
  blockKey,
  limit = 4000,
  preClass = "df-pre",
  expandLabel = t("common.showFull"),
) {
  const expandedLimit = state.expandedLargeBlocks.get(blockKey);
  const curLimit = typeof expandedLimit === "number" ? expandedLimit : limit;
  if (text.length <= curLimit) {
    return renderPreChunks(text, preClass);
  }
  state.largeTextRegistry.set(blockKey, {
    text,
    limit: curLimit,
    preClass,
    expandLabel,
  });
  const remaining = text.length - curLimit;
  const preview = `${text.slice(0, curLimit)}\n… (+${formatNumber(remaining)} ${t("traj.charsUnit")})`;
  const showMoreBtn =
    remaining > LARGE_BLOCK_STEP_CHARS
      ? `<button type="button" class="df-btn df-btn-ghost df-btn-sm" data-expand-more="${esc(blockKey)}">
          ${esc(t("traj.showMoreChars"))} +${Math.round(LARGE_BLOCK_STEP_CHARS / 1000)}k
        </button>`
      : "";
  return `
    <div data-large-wrap="${esc(blockKey)}" data-pre-class="${esc(preClass)}">
      ${renderPreChunks(preview, preClass)}
      <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-top:6px">
        ${showMoreBtn}
        <button type="button" class="df-btn df-btn-ghost df-btn-sm" data-expand-large="${esc(blockKey)}">
          ${esc(expandLabel)} (${formatNumber(text.length)} ${esc(t("traj.charsUnit"))})
        </button>
      </div>
    </div>
  `;
}

function renderLlmCallDetails(c, rIdx, cIdx, docKey) {
  const callKey = `${docKey}:run:${rIdx}:call:${c.ordinal ?? cIdx}`;
  const anchor = `step-run-${rIdx}-llm-${c.ordinal ?? cIdx}`;
  const usage = normalizeUsage(c.response?.usage || c.usage);
  const callErr = isModelCallError(c);
  const truncated = Boolean(c.response?.truncated || c.response?.finishReason === "length");
  const cs = c.contextStats && typeof c.contextStats === "object" ? c.contextStats : null;

  const cacheHitPct =
    typeof cs?.cacheHitRatio === "number" && Number.isFinite(cs.cacheHitRatio)
      ? Math.round(cs.cacheHitRatio * 100)
      : usage.inputTokens > 0 && usage.cacheReadTokens > 0
        ? Math.round((usage.cacheReadTokens / usage.inputTokens) * 100)
        : null;

  const summaryHtml = `
    ${icon("chevron")}
    <span class="df-pill ${callErr ? "df-pill-red" : "df-pill-blue"}">LLM #${esc(c.ordinal ?? cIdx + 1)}</span>
    <span class="mono truncate">${esc(c.model || "model")}</span>
    ${c.attempt && c.attempt > 1 ? `<span class="df-pill df-pill-amber">${esc(t("traj.attemptBadge"))} #${esc(c.attempt)}</span>` : ""}
    ${truncated ? `<span class="df-pill df-pill-red">${esc(t("traj.truncatedBadge"))}</span>` : ""}
    ${cacheHitPct !== null ? `<span class="df-pill ${cacheHitPct < 25 ? "df-pill-amber" : "df-pill-green"} mono">cache ${cacheHitPct}%</span>` : ""}
    <span class="muted mono" style="margin-left:auto;flex-shrink:0">
      ${usage.hasData ? `${formatNumber(usage.totalTokens)} ${esc(t("overview.tokUnit"))} · ` : ""}${esc(formatDuration(c.durationMs))}
    </span>
  `;

  return renderLazyDetails({
    key: callKey,
    cls: "df-details df-step-card is-llm",
    attrs: `data-step-anchor="${esc(anchor)}"`,
    summaryHtml,
    bodyStyle: "display:flex;flex-direction:column;gap:8px",
    renderBody: () => {
      const respText = typeof c.response?.text === "string" ? c.response.text.trim() : "";
      const respReason =
        typeof c.response?.reasoning === "string" ? c.response.reasoning.trim() : "";
      const toolCalls = Array.isArray(c.response?.toolCalls) ? c.response.toolCalls : [];
      const reqParams =
        c.requestParams &&
        typeof c.requestParams === "object" &&
        Object.keys(c.requestParams).length > 0
          ? c.requestParams
          : null;

      const totalChars = Number(cs?.totalRequestChars || 0);
      const csBar =
        totalChars > 0
          ? (() => {
              const pSys = Math.round(((cs.systemChars || 0) / totalChars) * 100);
              const pTools = Math.round(((cs.toolsChars || 0) / totalChars) * 100);
              const pObs = Math.round(((cs.toolObservationChars || 0) / totalChars) * 100);
              const pHist = Math.max(0, 100 - pSys - pTools - pObs);
              return `
                <div class="df-ctx-bar-wrap">
                  <div class="df-ctx-stacked-bar" title="${esc(`System ${pSys}% · Tools ${pTools}% · Observation ${pObs}% · History ${pHist}%`)}">
                    <span class="is-sys" style="width:${pSys}%"></span>
                    <span class="is-tools" style="width:${pTools}%"></span>
                    <span class="is-obs" style="width:${pObs}%"></span>
                    <span class="is-hist" style="width:${pHist}%"></span>
                  </div>
                  <div class="df-row-meta" style="margin-top:4px;font-size:11px">
                    <span>Sys ${formatNumber(cs.systemChars || 0)}</span>
                    <span>Tools ${formatNumber(cs.toolsChars || 0)}</span>
                    <span>Obs ${formatNumber(cs.toolObservationChars || 0)}</span>
                    <span>Hist ${formatNumber(cs.historyChars || 0)}</span>
                    ${cs.imageCount ? `<span>Img ${cs.imageCount}</span>` : ""}
                    <span>Msgs ${cs.messageCount ?? "—"}</span>
                  </div>
                </div>`;
            })()
          : "";

      return `
        <div class="df-row-meta" style="font-size:11.5px">
          <span>status: <strong class="mono">${esc(c.status || "—")}</strong></span>
          ${c.response?.finishReason ? `<span>finish: <strong class="mono">${esc(c.response.finishReason)}</strong></span>` : ""}
          ${usage.hasData ? `<span class="mono">in:${formatNumber(usage.inputTokens)} out:${formatNumber(usage.outputTokens)}${usage.cacheReadTokens ? ` cache:${formatNumber(usage.cacheReadTokens)}` : ""}${usage.reasoningTokens ? ` reason:${formatNumber(usage.reasoningTokens)}` : ""}</span>` : ""}
          ${c.providerEndpoint ? `<span class="mono truncate" style="max-width:240px" title="${esc(c.providerEndpoint)}">${esc(c.providerEndpoint)}</span>` : ""}
          ${c.systemPromptHash ? `<button type="button" class="df-pill df-pill-action mono" data-jump-def="prompt:${esc(c.systemPromptHash)}">${esc(t("traj.promptHash"))}: ${esc(String(c.systemPromptHash).slice(0, 8))}</button>` : ""}
          ${c.toolDefinitionsHash ? `<button type="button" class="df-pill df-pill-action mono" data-jump-def="tools:${esc(c.toolDefinitionsHash)}">${esc(t("traj.toolsHash"))}: ${esc(String(c.toolDefinitionsHash).slice(0, 8))}</button>` : ""}
        </div>

        ${csBar}

        ${
          Array.isArray(c.errors) && c.errors.length > 0
            ? `<div>
                <div class="df-tool-section-head" style="color:var(--red-text)"><span>${esc(t("traj.errorLabel"))}</span></div>
                ${renderTruncatablePre(prettyJson(c.errors), `${callKey}:err`)}
              </div>`
            : ""
        }

        ${
          respReason
            ? renderLazyDetails({
                key: `${callKey}:reason`,
                summaryHtml: `${icon("chevron")}<span>${esc(t("traj.reasoning"))} (${formatNumber(respReason.length)} ${esc(t("traj.charsUnit"))})</span>`,
                renderBody: () => renderTruncatablePre(respReason, `${callKey}:reason:pre`),
              })
            : ""
        }

        ${
          respText
            ? `<div>
                <div class="df-tool-section-head">
                  <span>${esc(t("traj.responseText"))} (${formatNumber(respText.length)} ${esc(t("traj.charsUnit"))})</span>
                  <button type="button" class="df-btn df-btn-ghost df-btn-sm" data-copy-key="${esc(registerCopyText(respText))}" style="padding:2px 7px;font-size:11px">${icon("copy")}<span>${esc(t("common.copy"))}</span></button>
                </div>
                ${renderTruncatablePre(respText, `${callKey}:text`)}
              </div>`
            : ""
        }

        ${
          toolCalls.length > 0
            ? `<div>
                <div class="df-tool-section-head"><span>Tool Calls (${toolCalls.length})</span></div>
                <div class="df-signal-row" style="margin-top:0">
                  ${toolCalls
                    .map(
                      (tc) =>
                        `<span class="df-pill df-pill-accent mono">${esc(tc?.name || tc?.function?.name || String(tc))}</span>`,
                    )
                    .join("")}
                </div>
              </div>`
            : ""
        }

        ${
          reqParams
            ? renderLazyDetails({
                key: `${callKey}:params`,
                summaryHtml: `${icon("chevron")}<span>${esc(t("traj.requestParams"))}</span>`,
                renderBody: () => `<pre class="df-pre">${esc(prettyJson(reqParams))}</pre>`,
              })
            : ""
        }

        ${
          c.request
            ? renderLazyDetails({
                key: `${callKey}:req`,
                summaryHtml: `${icon("chevron")}<span>${esc(t("traj.requestMessages"))}</span>`,
                renderBody: () =>
                  renderTruncatablePre(
                    prettyJson(c.request),
                    `${callKey}:req:pre`,
                    6000,
                    "df-pre",
                    t("traj.showFullRawJson"),
                  ),
              })
            : ""
        }
      `;
    },
  });
}

function renderToolCallDetails(tc, rIdx, origIdx, docKey, subAgents = [], mergedLookup = null) {
  const toolKey = `${docKey}:run:${rIdx}:tool:${origIdx}`;
  const anchor = `step-run-${rIdx}-tool-${origIdx}`;
  const isErr = isToolCallError(tc) || Boolean(mergedLookup && isToolCallError(mergedLookup));

  const summaryHtml = `
    ${icon("chevron")}
    <span class="df-pill ${isErr ? "df-pill-red" : "df-pill-green"}">${isErr ? "ERR" : "OK"}</span>
    <span class="mono truncate">${esc(tc.name || tc.toolName || "tool")}</span>
    ${tc.callId ? `<span class="muted mono df-desktop-hint" style="font-size:10.5px">${esc(String(tc.callId).slice(0, 12))}</span>` : ""}
    ${subAgents.length > 0 ? `<span class="df-pill df-pill-accent">${esc(t("traj.subAgents"))} ×${subAgents.length}</span>` : ""}
    <span class="muted mono" style="margin-left:auto;flex-shrink:0">${esc(formatDuration(tc.durationMs))}</span>
  `;

  return renderLazyDetails({
    key: toolKey,
    cls: `df-details df-step-card is-tool ${isErr ? "is-err" : ""}`,
    attrs: `data-step-anchor="${esc(anchor)}"`,
    summaryHtml,
    renderBody: () => {
      const argsVal = tc.arguments ?? tc.args ?? tc.input ?? mergedLookup?.arguments ?? {};
      const argsStr = prettyJson(argsVal);
      const resultVal = tc.result ?? tc.output ?? tc.observation;
      const resultStr = resultVal !== undefined && resultVal !== null ? prettyJson(resultVal) : "";
      const errVal =
        getToolCallErrorValue(tc) ?? (mergedLookup ? getToolCallErrorValue(mergedLookup) : null);
      const errStr = errVal ? prettyJson(errVal) : "";
      const argsCopyKey = registerCopyText(argsStr);
      const fullCopyKey = registerCopyText(() =>
        prettyJson({
          args: argsVal,
          result: resultVal,
          error: errVal || undefined,
        }),
      );
      const errCopyKey = errStr ? registerCopyText(errStr) : "";
      const resCopyKey = resultStr ? registerCopyText(resultStr) : "";

      return `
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
        ${
          subAgents.length > 0
            ? `<div class="df-subagent-nested">
                ${subAgents.map((sub, si) => renderSubAgentCard(sub, `${toolKey}:sub:${si}`)).join("")}
              </div>`
            : ""
        }
      `;
    },
  });
}

function renderFailedToolRecordCard(tc, idx, docKey, defaultOpen = true) {
  const recKey = `${docKey}:tcrec:${idx}`;
  const name = tc.name || tc.toolName || "tool";
  const status = String(tc.status || "failed");
  const runId = typeof tc.runId === "string" ? tc.runId.trim() : "";
  const callId = String(tc.id || tc.callId || tc.idempotencyKey || "").trim();
  const dur =
    typeof tc.durationMs === "number"
      ? tc.durationMs
      : typeof tc.createdAt === "number" &&
          typeof tc.updatedAt === "number" &&
          tc.updatedAt >= tc.createdAt
        ? tc.updatedAt - tc.createdAt
        : null;
  const ts = typeof tc.createdAt === "number" ? formatTime(tc.createdAt) : "";

  const argsVal = tc.arguments ?? tc.args ?? {};
  const argsStr = prettyJson(argsVal);
  const errVal = getToolCallErrorValue(tc);
  const errStr = errVal ? prettyJson(errVal) : "";
  const obsVal = tc.observation ?? tc.result ?? tc.output;
  const obsStr =
    typeof obsVal === "string"
      ? obsVal
      : obsVal !== undefined && obsVal !== null
        ? prettyJson(obsVal)
        : "";
  const argsCopyKey = registerCopyText(argsStr);
  const errCopyKey = errStr ? registerCopyText(errStr) : "";
  const obsCopyKey = obsStr ? registerCopyText(obsStr) : "";

  return renderLazyDetails({
    key: recKey,
    cls: "df-details df-step-card is-tool is-err",
    defaultOpen,
    summaryHtml: `
      ${icon("chevron")}
      <span class="df-pill df-pill-red">ERR</span>
      <span class="df-pill">${esc(t("traj.failedToolRecordLabel"))}</span>
      <span class="mono truncate" style="font-weight:600">${esc(name)}</span>
      ${status && status !== "failed" ? `<span class="df-pill df-pill-amber">${esc(status)}</span>` : ""}
      ${runId ? `<span class="muted mono df-desktop-hint" style="font-size:10.5px">${esc(runId.slice(0, 14))}</span>` : ""}
      ${callId ? `<span class="muted mono df-desktop-hint" style="font-size:10.5px">${esc(callId.slice(0, 12))}</span>` : ""}
      <span class="muted mono" style="margin-left:auto;flex-shrink:0">
        ${dur !== null && dur > 0 ? `${esc(formatDuration(dur))}${ts ? " · " : ""}` : ""}${esc(ts)}
      </span>
    `,
    renderBody: () => `
      <div class="df-tool-section-head">
        <span>${esc(t("traj.argsLabel"))}</span>
        <button type="button" class="df-btn df-btn-ghost df-btn-sm" data-copy-key="${esc(argsCopyKey)}" style="padding:2px 7px;font-size:11px">${icon("copy")}<span>${esc(t("common.copy"))}</span></button>
      </div>
      ${renderTruncatablePre(argsStr, `${recKey}:args`)}
      ${
        errStr
          ? `<div class="df-tool-section-head" style="color:var(--red-text);margin-top:8px">
              <span>${esc(t("traj.errorLabel"))}</span>
              <button type="button" class="df-btn df-btn-ghost df-btn-sm" data-copy-key="${esc(errCopyKey)}" style="padding:2px 7px;font-size:11px">${icon("copy")}<span>${esc(t("common.copy"))}</span></button>
            </div>
            ${renderTruncatablePre(errStr, `${recKey}:err`)}`
          : ""
      }
      ${
        obsStr
          ? `<div class="df-tool-section-head" style="margin-top:8px">
              <span>${esc(t("traj.resultLabel"))}</span>
              <button type="button" class="df-btn df-btn-ghost df-btn-sm" data-copy-key="${esc(obsCopyKey)}" style="padding:2px 7px;font-size:11px">${icon("copy")}<span>${esc(t("common.copy"))}</span></button>
            </div>
            ${renderTruncatablePre(obsStr, `${recKey}:obs`)}`
          : ""
      }
    `,
  });
}

function renderSubAgentCard(sub, key) {
  const usage = normalizeUsage(sub?.usage);
  return `
    <div class="df-subagent-card">
      <div class="df-row-title">
        <span class="df-pill df-pill-accent">${esc(t("traj.subAgents"))}</span>
        <span class="df-pill ${statusPillClass(sub?.status)}">${esc(sub?.status || "unknown")}</span>
        <span class="truncate" style="font-size:12px">${esc(sub?.task || sub?.id || "")}</span>
        ${usage.hasData ? `<span class="muted mono" style="margin-left:auto;font-size:11px">${formatNumber(usage.totalTokens)} tok</span>` : ""}
      </div>
      ${sub?.stopReason ? `<div class="df-row-meta" style="margin-top:4px"><span>stopReason: ${esc(sub.stopReason)}</span><span>msgs: ${formatNumber(sub.messageCount || 0)}</span></div>` : ""}
      ${sub?.summary ? `<div style="margin-top:6px">${renderTruncatablePre(String(sub.summary), `${key}:sum`, 1200)}</div>` : ""}
    </div>
  `;
}

export function summarizeToolResultPreview(contentText, parsedJson = null) {
  const compact = (text, maxLen = 96) => {
    const single = String(text || "")
      .replace(/\s+/g, " ")
      .trim();
    if (!single) return "";
    return single.length > maxLen ? `${single.slice(0, maxLen)}…` : single;
  };
  if (parsedJson && typeof parsedJson === "object" && !Array.isArray(parsedJson)) {
    if (parsedJson.resultType === "file") {
      const target = parsedJson.path || parsedJson.filename || "";
      const sizeStr =
        typeof parsedJson.bytes === "number" && Number.isFinite(parsedJson.bytes)
          ? ` (${formatBytes(parsedJson.bytes)})`
          : "";
      if (target) return compact(`file: ${target}${sizeStr}`, 110);
    }
    if (typeof parsedJson.error === "string" && parsedJson.error.trim()) {
      return compact(`error: ${parsedJson.error}`, 96);
    }
    if (
      parsedJson.error &&
      typeof parsedJson.error === "object" &&
      typeof parsedJson.error.message === "string" &&
      parsedJson.error.message.trim()
    ) {
      return compact(`error: ${parsedJson.error.message}`, 96);
    }
    if (typeof parsedJson.observation === "string" && parsedJson.observation.trim()) {
      return compact(parsedJson.observation, 96);
    }
  }
  return compact(contentText, 96);
}

function renderMessageCard(m, i, docKey, toolLookup, options = {}) {
  const dialogueOnly = Boolean(options.dialogueOnly);
  const displayNumber = options.displayNumber ?? i + 1;
  const role = m.role || "message";
  const pillCls =
    role === "user" ? "df-pill-accent" : role === "assistant" ? "df-pill-green" : "df-pill-blue";
  const contentText = (
    typeof m.content === "string" ? m.content : m.content ? prettyJson(m.content) : ""
  ).trim();
  const reasoningText = typeof m.reasoning === "string" ? m.reasoning.trim() : "";
  const reasonKey = `${docKey}:msg:${i}:reason`;
  const msgToolCalls =
    !dialogueOnly && role === "assistant" && Array.isArray(m.toolCalls)
      ? m.toolCalls.filter((tc) => tc && typeof tc === "object")
      : [];
  const toolCallId =
    role === "tool"
      ? String(m.toolResult?.toolCallId || m.toolResult?.callId || m.toolCallId || "")
      : "";
  const toolLookupInfo = resolveToolLookupForMessage(toolLookup, m);
  const resolvedToolName =
    role === "tool" ? String(m.toolResult?.name || m.name || toolLookupInfo?.name || "") : "";
  const emptyLabel =
    role === "assistant" && !contentText
      ? t("traj.emptyAssistantToolTurn")
      : t("traj.emptyContent");
  const msgCopyKey = contentText
    ? registerCopyText(contentText)
    : reasoningText
      ? registerCopyText(reasoningText)
      : "";
  const reasoningHtml = reasoningText
    ? renderLazyDetails({
        key: reasonKey,
        defaultOpen: dialogueOnly,
        summaryHtml: `${icon("chevron")}<span>${esc(t("traj.reasoning"))} (${formatNumber(reasoningText.length)} ${esc(t("traj.charsUnit"))})</span>`,
        renderBody: () => renderTruncatablePre(reasoningText, `${reasonKey}:pre`),
      })
    : "";
  const msgTime = m.createdAt ?? m.timestamp;
  const usage = normalizeUsage(m.usage);
  const unexec = !dialogueOnly && Array.isArray(m.unexecutedToolCalls) ? m.unexecutedToolCalls : [];
  const looksLikeJson =
    role === "tool" &&
    contentText.length > 0 &&
    contentText.length <= MAX_INLINE_JSON_PARSE_CHARS &&
    ((contentText.startsWith("{") && contentText.endsWith("}")) ||
      (contentText.startsWith("[") && contentText.endsWith("]")));
  let formattedToolContent = contentText;
  let parsedToolJson = null;
  if (looksLikeJson) {
    try {
      parsedToolJson = JSON.parse(contentText);
      formattedToolContent = JSON.stringify(parsedToolJson, null, 2);
    } catch {
      formattedToolContent = contentText;
    }
  }
  const isToolErr = role === "tool" && isToolMessageError(m, parsedToolJson, toolLookupInfo);
  const toolLineCount =
    role === "tool" && formattedToolContent ? formattedToolContent.split("\n").length : 0;
  const isBulkyToolResult =
    role === "tool" && (formattedToolContent.length > 240 || toolLineCount > 4);
  const toolResultPreview =
    role === "tool" && contentText ? summarizeToolResultPreview(contentText, parsedToolJson) : "";

  return `
    <div class="df-msg-card">
      <div class="df-msg-head">
        <span class="df-pill ${pillCls}">${esc(role)}</span>
        <span class="muted mono">#${displayNumber}</span>
        ${
          role === "tool" && resolvedToolName
            ? `<span class="df-pill ${isToolErr ? "df-pill-red" : "df-pill-green"}">${isToolErr ? "ERR" : "OK"}</span>
               <span class="df-pill mono">${esc(resolvedToolName)}</span>`
            : ""
        }
        ${toolCallId ? `<span class="muted mono df-desktop-hint" style="font-size:10.5px">${esc(toolCallId.slice(0, 12))}</span>` : ""}
        ${m.kind ? `<span class="df-pill">${esc(m.kind)}</span>` : ""}
        ${m.runOutcome ? `<span class="df-pill ${statusPillClass(m.runOutcome)}">${esc(formatOutcomeLabel(m.runOutcome))}</span>` : ""}
        ${m.incompleteReason ? `<span class="df-pill df-pill-amber">${esc(m.incompleteReason)}</span>` : ""}
        <div style="margin-left:auto;display:flex;align-items:center;gap:6px">
          ${usage.hasData ? `<span class="muted mono" style="font-size:11px">${formatNumber(usage.totalTokens)} tok</span>` : ""}
          ${msgTime ? `<span class="muted">${esc(formatTime(msgTime))}</span>` : ""}
          ${msgCopyKey ? `<button type="button" class="df-btn df-btn-ghost df-btn-sm df-btn-icon" data-copy-key="${esc(msgCopyKey)}" aria-label="${esc(t("common.copy"))}" title="${esc(t("common.copy"))}">${icon("copy")}</button>` : ""}
        </div>
      </div>
      <div class="df-msg-body">
        ${dialogueOnly ? reasoningHtml : ""}
        ${
          !dialogueOnly && m.contextSummary
            ? `<div class="df-compaction-banner">
                <strong>${esc(t("traj.compactionEvent"))}</strong>
                ${renderTruncatablePre(typeof m.contextSummary === "string" ? m.contextSummary : prettyJson(m.contextSummary), `${docKey}:msg:${i}:compact`, 1600)}
              </div>`
            : ""
        }
        ${
          role === "tool" && contentText
            ? renderLazyDetails({
                key: `${docKey}:msg:${i}:toolres`,
                cls: `df-details df-msg-toolres-item${isToolErr ? " is-error" : ""}`,
                defaultOpen: isToolErr || !isBulkyToolResult,
                summaryHtml: `
                  ${icon("chevron")}
                  <span class="df-pill ${isToolErr ? "df-pill-red" : "df-pill-blue"}">${esc(t("traj.toolResultOutput"))}</span>
                  ${toolResultPreview ? `<span class="muted mono truncate" style="font-size:11px;min-width:0;flex:1">${esc(toolResultPreview)}</span>` : ""}
                  <span class="muted mono" style="margin-left:auto;flex-shrink:0;font-size:11px">${formatNumber(formattedToolContent.length)} ${esc(t("traj.charsUnit"))}</span>
                `,
                renderBody: () =>
                  looksLikeJson || contentText.length > 280
                    ? renderTruncatablePre(
                        formattedToolContent,
                        `${docKey}:msg:${i}:toolres:pre`,
                        2400,
                      )
                    : `<div class="df-msg-text">${esc(contentText)}</div>`,
              })
            : contentText ||
                (msgToolCalls.length === 0 &&
                  !reasoningText &&
                  !m.traceError &&
                  !m.incompleteReason)
              ? `<div class="df-msg-text ${!contentText ? "muted" : ""}">${esc(contentText || emptyLabel)}</div>`
              : ""
        }
        ${
          msgToolCalls.length > 0
            ? `<div class="df-msg-toolcalls">
                ${msgToolCalls
                  .map((tc, tcIdx) => {
                    const tcId = String(tc.id || tc.callId || "").trim();
                    const msgRunId = typeof m.runId === "string" ? m.runId.trim() : "";
                    const tcLookup =
                      tcId && toolLookup
                        ? (msgRunId && toolLookup.get(makeScopedToolLookupKey(msgRunId, tcId))) ||
                          toolLookup.get(tcId)
                        : null;
                    const tcName = String(tc.name || tc.function?.name || tcLookup?.name || "tool");
                    const tcArgs =
                      tc.arguments ?? tc.function?.arguments ?? tcLookup?.arguments ?? {};
                    const tcKey = `${docKey}:msg:${i}:tc:${tcIdx}`;
                    let shortPreview = "";
                    if (typeof tcArgs === "string") {
                      const trimmed = tcArgs.slice(0, 140).replace(/\s+/g, " ").trim();
                      if (trimmed && trimmed !== "{}") {
                        shortPreview = trimmed.length > 72 ? `${trimmed.slice(0, 72)}…` : trimmed;
                      }
                    } else if (tcArgs && typeof tcArgs === "object") {
                      const keys = Object.keys(tcArgs);
                      if (keys.length > 0) {
                        const rawPreview = keys
                          .slice(0, 3)
                          .map((k) => {
                            const v = tcArgs[k];
                            const vStr =
                              typeof v === "string"
                                ? JSON.stringify(v.slice(0, 28))
                                : typeof v === "number" || typeof v === "boolean"
                                  ? String(v)
                                  : Array.isArray(v)
                                    ? `[${v.length}]`
                                    : v && typeof v === "object"
                                      ? "{…}"
                                      : String(v);
                            return `${k}: ${vStr}`;
                          })
                          .join(", ");
                        const combined = `{ ${rawPreview}${keys.length > 3 ? ", …" : ""} }`;
                        shortPreview =
                          combined.length > 72 ? `${combined.slice(0, 72)}…` : combined;
                      }
                    }
                    return renderLazyDetails({
                      key: tcKey,
                      cls: "df-details df-msg-toolcall-item",
                      summaryHtml: `
                        ${icon("chevron")}
                        <span class="df-pill df-pill-accent">${esc(t("traj.toolCallsInMsg"))}</span>
                        <span class="mono" style="font-weight:600">${esc(tcName)}</span>
                        ${shortPreview ? `<span class="muted mono truncate df-desktop-hint" style="font-size:11px;min-width:0">${esc(shortPreview)}</span>` : ""}
                        ${tcId ? `<span class="muted mono df-desktop-hint" style="margin-left:auto;flex-shrink:0;font-size:10.5px">${esc(tcId.slice(0, 12))}</span>` : ""}
                      `,
                      renderBody: () => {
                        const tcArgsStr = typeof tcArgs === "string" ? tcArgs : prettyJson(tcArgs);
                        const tcCopyKey = registerCopyText(tcArgsStr);
                        return `
                          <div class="df-tool-section-head">
                            <span>${esc(t("traj.argsLabel"))}</span>
                            <button type="button" class="df-btn df-btn-ghost df-btn-sm" data-copy-key="${esc(tcCopyKey)}" style="padding:2px 7px;font-size:11px">${icon("copy")}<span>${esc(t("common.copy"))}</span></button>
                          </div>
                          ${renderTruncatablePre(tcArgsStr, `${tcKey}:args`, 2400)}
                        `;
                      },
                    });
                  })
                  .join("")}
              </div>`
            : ""
        }
        ${
          m.userInput
            ? `<div class="df-tool-section-head" style="margin-top:4px"><span>${esc(t("traj.userInputEvent"))}</span></div>
               ${renderTruncatablePre(prettyJson(m.userInput), `${docKey}:msg:${i}:uinput`, 1200)}`
            : ""
        }
        ${
          unexec.length > 0
            ? `<div class="df-tool-section-head" style="color:var(--amber-text);margin-top:4px"><span>${esc(t("traj.unexecutedTools"))} (${unexec.length})</span></div>
               ${renderTruncatablePre(prettyJson(unexec), `${docKey}:msg:${i}:unexec`, 1600)}`
            : ""
        }
        ${
          m.traceError
            ? `<div class="df-tool-section-head" style="color:var(--red-text);margin-top:6px"><span>${esc(t("traj.errorLabel"))}</span></div>
               ${renderTruncatablePre(typeof m.traceError === "string" ? m.traceError : prettyJson(m.traceError), `${docKey}:msg:${i}:err`)}`
            : ""
        }
        ${!dialogueOnly ? reasoningHtml : ""}
      </div>
    </div>
  `;
}

function createRunCardDescriptor(run, rIdx, { docKey, runRec, subAgentRuns, toolLookup, filter }) {
  const ghostCount = (Array.isArray(run.calls) ? run.calls : []).filter(isGhostModelCall).length;
  const causalSteps = buildRunCausalSteps(run, subAgentRuns, toolLookup);
  const allCallsCount = causalSteps.filter((s) => s.kind === "llm").length;
  const allToolsCount = causalSteps.filter((s) => s.kind === "tool").length;
  const runErrors = Array.isArray(run.errors) ? run.errors : [];
  const visibleSteps = filter === "errors" ? causalSteps.filter((s) => s.isError) : causalSteps;
  const isRunErr =
    ["failed", "aborted"].includes(String(run.outcome || "").toLowerCase()) ||
    runErrors.length > 0 ||
    Boolean(runRec?.taskError);
  const runId = run.runId || `run-${rIdx + 1}`;
  const errToolCount = visibleSteps.filter((s) => s.kind === "tool").length;
  const toolsMeta =
    filter === "errors"
      ? `${errToolCount} ${esc(t("traj.errOfTools"))} ${allToolsCount} ${esc(t("traj.toolsShort"))}`
      : `${allToolsCount} ${esc(t("traj.toolsShort"))}`;

  const renderRunInnerBody = (showPrompt) => {
    const promptCopyKey =
      showPrompt && run.input?.prompt ? registerCopyText(String(run.input.prompt)) : "";
    const stepsHtml =
      visibleSteps.length === 0
        ? filter === "errors"
          ? ""
          : `<div class="muted" style="font-size:12px;margin-top:4px">${esc(t("traj.noTools"))}</div>`
        : visibleSteps
            .map((step) => {
              if (step.kind === "llm") {
                return renderLlmCallDetails(step.call, rIdx, step.idx, docKey);
              }
              if (step.kind === "tool") {
                return renderToolCallDetails(
                  step.tool,
                  rIdx,
                  step.idx,
                  docKey,
                  step.subAgents,
                  step.mergedLookup,
                );
              }
              return renderSubAgentCard(step.sub, `${docKey}:run:${rIdx}:sub:${step.idx}`);
            })
            .join("");

    return `
      ${
        showPrompt && run.input?.prompt
          ? `<div class="df-prompt-box">
              <div class="df-msg-text"><strong>${esc(t("traj.promptLabel"))}:</strong> ${esc(String(run.input.prompt).trim())}</div>
              <button type="button" class="df-btn df-btn-ghost df-btn-sm df-btn-icon" data-copy-key="${esc(promptCopyKey)}" aria-label="${esc(t("common.copy"))}" title="${esc(t("common.copy"))}">${icon("copy")}</button>
            </div>`
          : ""
      }
      ${
        runRec?.compactionRequestedReason
          ? `<div class="df-compaction-banner"><strong>${esc(t("traj.compactionEvent"))}</strong>: ${esc(runRec.compactionRequestedMode || "")} (${esc(runRec.compactionRequestedReason)})</div>`
          : ""
      }
      ${
        runErrors.length > 0 || runRec?.taskError
          ? `<div class="df-tool-section-head" style="color:var(--red-text);margin-bottom:4px"><span>${esc(t("traj.errorLabel"))}</span></div>
             ${renderTruncatablePre(prettyJson(runErrors.length > 0 ? runErrors : runRec.taskError), `${docKey}:run:${rIdx}:errors`)}`
          : ""
      }
      ${stepsHtml}
    `;
  };

  const drawerKey = `${docKey}:run-drawer:${rIdx}`;
  return {
    run,
    runId,
    runIdx: rIdx,
    visibleSteps,
    isRunErr,
    startedAt: typeof run.startedAt === "number" ? run.startedAt : Number.MAX_SAFE_INTEGER,
    renderCard() {
      return `
        <div class="df-msg-card" data-run-id="${esc(runId)}" data-run-idx="${rIdx}">
          <div class="df-msg-head">
            <span class="df-pill ${statusPillClass(run.outcome)}">${esc(formatOutcomeLabel(run.outcome || "run"))}</span>
            <span class="mono" style="font-weight:600">${esc(t("traj.runLabel"))} #${rIdx + 1} · ${esc(runId)}</span>
            ${run.mode ? `<span class="df-pill" title="${esc(run.mode)}">${esc(formatExecutionMode(run.mode))}</span>` : ""}
            ${runRec?.autoSteeringCount ? `<span class="df-pill df-pill-amber">${esc(t("traj.autoSteer"))} ×${runRec.autoSteeringCount}</span>` : ""}
            ${run.recordingComplete === false ? `<span class="df-pill df-pill-amber">${esc(t("traj.recordingIncomplete"))}</span>` : ""}
            ${ghostCount > 0 ? `<span class="df-pill">${esc(t("traj.ghostCallsFolded"))} ×${ghostCount}</span>` : ""}
            <span class="muted" style="margin-left:auto">
              ${allCallsCount} ${esc(t("traj.modelShort"))} · ${toolsMeta} · ${esc(formatDuration(run.durationMs))}
            </span>
          </div>
          <div class="df-msg-body">
            ${renderRunInnerBody(true)}
          </div>
        </div>`;
    },
    renderDrawer(defaultOpen, hasTurnPrompt) {
      const timeSpan =
        typeof run.startedAt === "number" && typeof run.endedAt === "number"
          ? `${formatTime(run.startedAt).split(" ").pop()} → ${formatTime(run.endedAt).split(" ").pop()}`
          : "";
      return renderLazyDetails({
        key: drawerKey,
        cls: "df-details df-run-trace-drawer",
        attrs: `data-run-id="${esc(runId)}" data-run-idx="${rIdx}"`,
        defaultOpen,
        bodyStyle: "display:flex;flex-direction:column;gap:8px",
        summaryHtml: `
          ${icon("chevron")}
          <span class="df-pill ${statusPillClass(run.outcome)}">${esc(formatOutcomeLabel(run.outcome || "run"))}</span>
          <span class="mono" style="font-weight:600">${esc(t("traj.runTraceDrawer"))} · ${esc(runId)}</span>
          ${run.mode ? `<span class="df-pill" title="${esc(run.mode)}">${esc(formatExecutionMode(run.mode))}</span>` : ""}
          ${runRec?.autoSteeringCount ? `<span class="df-pill df-pill-amber">${esc(t("traj.autoSteer"))} ×${runRec.autoSteeringCount}</span>` : ""}
          ${run.recordingComplete === false ? `<span class="df-pill df-pill-amber">${esc(t("traj.recordingIncomplete"))}</span>` : ""}
          ${ghostCount > 0 ? `<span class="df-pill">${esc(t("traj.ghostCallsFolded"))} ×${ghostCount}</span>` : ""}
          <span class="muted mono" style="margin-left:auto;flex-shrink:0">
            ${timeSpan ? `${esc(timeSpan)} · ` : ""}${allCallsCount} ${esc(t("traj.modelShort"))} · ${toolsMeta} · ${esc(formatDuration(run.durationMs))}
          </span>
        `,
        renderBody: () => renderRunInnerBody(!hasTurnPrompt),
      });
    },
  };
}

function renderProjectedTimelineTab(doc, renderedId, indexItem = null) {
  const docKey = renderedId || "doc";
  const filter = state.timelineFilter;
  const counts = doc._timelineCounts || {};
  const sections = doc._sections || {};
  const subAgentRuns = Array.isArray(doc.subAgentRuns) ? doc.subAgentRuns : [];
  const cacheKey = `${docKey}:${filter}`;
  const evState = state.projectedEventsCache.get(cacheKey);

  if (!evState) {
    queueMicrotask(() => {
      if (state.selectedId === renderedId && !state.projectedEventsCache.has(cacheKey)) {
        void loadProjectedEventsPage(renderedId, filter, {
          offset: 0,
          limit: PROJECTED_EVENTS_PAGE_SIZE,
          mode: "replace",
        });
      }
    });
  }

  const toolbarHtml = `
    <div class="df-timeline-toolbar">
      <div class="df-filter-chips">
        ${[
          ["all", t("traj.filterAll")],
          ["conv", t("traj.filterConv")],
          ["runs", t("traj.filterRuns")],
          ["errors", t("traj.filterErrors")],
        ]
          .map(([val, label]) => {
            const countNum = typeof counts[val] === "number" ? counts[val] : null;
            return `
          <button type="button" class="df-filter-chip ${filter === val ? "is-active" : ""}" aria-pressed="${filter === val}" data-tl-filter="${val}">
            ${esc(label)}${countNum !== null ? ` <span class="muted mono" style="font-size:10.5px">(${formatNumber(countNum)})</span>` : ""}
          </button>`;
          })
          .join("")}
      </div>
      <button type="button" class="df-btn df-btn-ghost df-btn-sm" id="tr-expand-all">
        ${esc(t("common.expandAll"))}
      </button>
    </div>
  `;

  const projectedBarHtml = `
    <div class="df-projected-bar">
      <div class="df-projected-bar-main">
        <span class="df-pill df-pill-blue">${esc(t("traj.projectedBanner"))}</span>
        <span class="mono">${esc(formatBytes(doc._sizeBytes || sections.rawBytes || 0))}</span>
        ${sections.messageCount ? `<span class="mono">· ${formatNumber(sections.messageCount)} ${esc(t("traj.payloadMessagesUnit"))}</span>` : ""}
        <span class="muted">${esc(t("traj.projectedBannerMeta"))}</span>
      </div>
      <button type="button" class="df-btn df-btn-ghost df-btn-sm" id="tr-projected-download">
        ${icon("download")}<span>${esc(t("common.exportJson"))}</span>
      </button>
    </div>
  `;

  if (!evState || (evState.loading && evState.items.length === 0)) {
    return `
      <div class="df-timeline">
        ${toolbarHtml}
        ${projectedBarHtml}
        <div class="muted" style="font-size:12px;padding:6px 2px">${esc(t("traj.loadingEvents"))}</div>
        ${renderSkeletonRows(4)}
      </div>
    `;
  }

  if (evState.error && evState.items.length === 0) {
    return `
      <div class="df-timeline">
        ${toolbarHtml}
        ${projectedBarHtml}
        ${renderErrorBanner({
          message: formatCapturedError(evState.error),
          retryId: "tr-tl-proj-retry",
        })}
      </div>
    `;
  }

  const items = Array.isArray(evState.items) ? evState.items : [];
  if (items.length === 0) {
    const effectiveTools = computeEffectiveToolCounts(doc, indexItem);
    const hasUnrecordedFailureSignal =
      filter === "errors" &&
      (effectiveTools.toolFailures > 0 ||
        (Array.isArray(doc.diagnostics?.signals) &&
          doc.diagnostics.signals.includes("tool_failures")) ||
        (Array.isArray(indexItem?.signals) && indexItem.signals.includes("tool_failures")));
    const emptyTitle =
      filter === "errors"
        ? hasUnrecordedFailureSignal
          ? t("traj.emptyErrorsUnrecordedTitle")
          : t("traj.emptyErrors")
        : filter === "runs"
          ? t("traj.emptyRuns")
          : t("traj.emptyTimeline");
    const emptyHint = hasUnrecordedFailureSignal ? t("traj.emptyErrorsUnrecordedHint") : "";
    const resetAction =
      filter !== "all"
        ? `<button type="button" class="df-btn df-btn-sm" id="tr-tl-reset">${esc(t("traj.showAllEvents"))}</button>`
        : "";
    return `<div class="df-timeline">${toolbarHtml}${projectedBarHtml}${renderEmptyState({ title: emptyTitle, hint: emptyHint, actionHtml: resetAction, compact: true })}</div>`;
  }

  const toolLookup = hydrateProjectedToolLookup(doc, evState.toolMetaById);
  const autoOpenFailedRecords = filter === "errors" && evState.total <= 5;

  const cardsHtml = items
    .map((ev, localIdx) => {
      if (ev.kind === "msg" && ev.message) {
        return renderMessageCard(ev.message, ev.index ?? localIdx, docKey, toolLookup, {
          dialogueOnly: filter === "conv",
          displayNumber: ev.displayNumber ?? (ev.index ?? localIdx) + 1,
        });
      }
      if (ev.kind === "tcrec" && ev.record) {
        return renderFailedToolRecordCard(
          ev.record,
          ev.index ?? localIdx,
          docKey,
          autoOpenFailedRecords,
        );
      }
      if (ev.kind === "subagent" && ev.sub) {
        return renderSubAgentCard(ev.sub, `${docKey}:orphan-sub:${ev.index ?? localIdx}`);
      }
      if (ev.kind === "run" && ev.run) {
        const rc = createRunCardDescriptor(ev.run, ev.runIdx ?? localIdx, {
          docKey,
          runRec: ev.runRecord,
          subAgentRuns,
          toolLookup,
          filter,
        });
        return ev.asDrawer ? rc.renderDrawer(false, Boolean(ev.hasTurnPrompt)) : rc.renderCard();
      }
      return "";
    })
    .join("");

  const rangeStart = evState.offset + 1;
  const rangeEnd = evState.offset + items.length;
  const remainingAfter = Math.max(0, evState.total - rangeEnd);
  const nextStep = Math.min(PROJECTED_EVENTS_PAGE_SIZE, remainingAfter);

  const prevBarHtml = evState.hasPrev
    ? `
      <div class="df-timeline-pager">
        <span>${esc(t("traj.timelineShowing"))} <strong>#${formatNumber(rangeStart)}–#${formatNumber(rangeEnd)}</strong> / ${formatNumber(evState.total)} ${esc(t("traj.timelineItemsUnit"))}</span>
        <div class="df-timeline-pager-actions">
          <button type="button" class="df-btn df-btn-sm df-btn-accent-subtle" id="tr-tl-load-prev" ${evState.loading ? "disabled" : ""}>
            ↑ ${esc(t("traj.loadPrevPage"))} ${formatNumber(Math.min(PROJECTED_EVENTS_PAGE_SIZE, evState.offset))} ${esc(t("traj.timelineItemsUnit"))}
          </button>
          <button type="button" class="df-btn df-btn-ghost df-btn-sm" id="tr-tl-back-start" ${evState.loading ? "disabled" : ""}>
            ${esc(t("traj.backToStart"))}
          </button>
        </div>
      </div>
    `
    : "";

  const bottomPagerHtml =
    evState.hasMore || evState.hasPrev || evState.loading
      ? `
      <div class="df-timeline-pager" id="tr-tl-pager">
        <span>${esc(t("traj.timelineShowing"))} <strong>#${formatNumber(rangeStart)}–#${formatNumber(rangeEnd)}</strong> / ${formatNumber(evState.total)} ${esc(t("traj.timelineItemsUnit"))}${evState.loading ? ` · ${esc(t("common.working"))}` : ""}</span>
        <div class="df-timeline-pager-actions">
          ${
            evState.hasMore
              ? `<button type="button" class="df-btn df-btn-sm df-btn-accent-subtle" id="tr-tl-load-more" ${evState.loading ? "disabled" : ""}>
                  ${esc(t("traj.timelineLoadMore"))} ${formatNumber(nextStep)} ${esc(t("traj.timelineItemsUnit"))}
                </button>
                <button type="button" class="df-btn df-btn-ghost df-btn-sm" id="tr-tl-jump-latest" ${evState.loading ? "disabled" : ""}>
                  ${esc(t("traj.timelineJumpLatest"))} ↓
                </button>`
              : ""
          }
        </div>
      </div>
    `
      : "";

  const knownClients = state.lastCtx?.allClients || state.lastCtx?.clients || [];
  const continueTarget = resolveTrajectoryContinueTarget(doc, indexItem, renderedId, knownClients);
  const continueBarHtml = continueTarget.canContinue
    ? `<div class="df-tl-continue-bar">
        <span class="df-tl-continue-text">
          <span class="df-live-dot ${continueTarget.online ? "" : "is-off"}"></span>
          <span>${esc(t("traj.continueChatTimelineHint"))}</span>
        </span>
        <button type="button" class="df-btn ${continueTarget.online ? "df-btn-primary" : "df-btn-accent-subtle"} df-btn-sm" id="tr-tl-continue-chat">
          ${icon(continueTarget.online ? "messageSquare" : "clock")}
          <span>${esc(continueTarget.online ? t("traj.continueChat") : t("traj.continueChatOffline"))}</span>
        </button>
      </div>`
    : "";

  return `<div class="df-timeline">${toolbarHtml}${projectedBarHtml}${prevBarHtml}${cardsHtml}${bottomPagerHtml}${continueBarHtml}</div>`;
}

function renderTimelineTab(doc, renderedId, indexItem = null) {
  if (doc?._projected) {
    return renderProjectedTimelineTab(doc, renderedId, indexItem);
  }
  const rawMessages = Array.isArray(doc.messages)
    ? doc.messages
    : Array.isArray(doc.conversation?.messages)
      ? doc.conversation.messages
      : [];
  const messages = rawMessages.filter((m) => m && typeof m === "object");
  const runs = Array.isArray(doc.runs) ? doc.runs.filter((r) => r && typeof r === "object") : [];
  const subAgentRuns = Array.isArray(doc.subAgentRuns) ? doc.subAgentRuns : [];
  const runRecordsById = new Map(
    (Array.isArray(doc.runRecords) ? doc.runRecords : [])
      .filter((rr) => rr?.id)
      .map((rr) => [rr.id, rr]),
  );
  const toolLookup = buildToolLookup(doc);
  const docKey = renderedId || "doc";

  const toolbarHtml =
    messages.length > 0 || runs.length > 0
      ? `
      <div class="df-timeline-toolbar">
        <div class="df-filter-chips">
          ${[
            ["all", t("traj.filterAll")],
            ["conv", t("traj.filterConv")],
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

  const timelineItems = [];

  if (state.timelineFilter === "conv") {
    const dialogueMessages = extractDialogueMessages(messages, runs);
    for (const { m, i, displayIndex } of dialogueMessages) {
      timelineItems.push({
        kind: "msg",
        msgIndex: i,
        render: () =>
          renderMessageCard(m, i, docKey, toolLookup, {
            dialogueOnly: true,
            displayNumber: displayIndex,
          }),
      });
    }
  } else {
    // Build lightweight run descriptors; heavy step HTML is generated lazily on render/open
    const runCards = [];
    for (let rIdx = 0; rIdx < runs.length; rIdx += 1) {
      const run = runs[rIdx];
      const runRec = runRecordsById.get(run.runId);
      const desc = createRunCardDescriptor(run, rIdx, {
        docKey,
        runRec,
        subAgentRuns,
        toolLookup,
        filter: state.timelineFilter,
      });
      if (state.timelineFilter === "errors" && desc.visibleSteps.length === 0 && !desc.isRunErr) {
        continue;
      }
      runCards.push(desc);
    }

    if (state.timelineFilter === "all" && messages.length > 0) {
      // Group messages into user-anchored turns and attach each run as a clearly
      // scoped collapsible trace drawer at the end of its owning turn (never
      // spliced mid-conversation as a pseudo nested workflow).
      const turns = [];
      let currentTurn = null;
      for (let i = 0; i < messages.length; i += 1) {
        const m = messages[i];
        if (m.role === "user" || !currentTurn) {
          const rawTs = m.createdAt ?? m.timestamp;
          currentTurn = {
            userPrompt: m.role === "user" && typeof m.content === "string" ? m.content.trim() : "",
            startedAt: typeof rawTs === "number" && Number.isFinite(rawTs) ? rawTs : null,
            items: [],
            runs: [],
          };
          turns.push(currentTurn);
        }
        currentTurn.items.push({ m, i });
      }

      for (const rc of runCards) {
        const runPrompt =
          typeof rc.run.input?.prompt === "string" ? rc.run.input.prompt.trim() : "";
        let targetTurn = null;
        if (runPrompt) {
          const promptMatches = turns.filter((tr) => tr.userPrompt && tr.userPrompt === runPrompt);
          if (promptMatches.length === 1) {
            targetTurn = promptMatches[0];
          } else if (promptMatches.length > 1 && rc.startedAt !== Number.MAX_SAFE_INTEGER) {
            let bestDiff = Number.POSITIVE_INFINITY;
            for (const tr of promptMatches) {
              if (tr.startedAt === null) continue;
              const diff = Math.abs(rc.startedAt - tr.startedAt);
              if (diff < bestDiff) {
                bestDiff = diff;
                targetTurn = tr;
              }
            }
            if (!targetTurn) targetTurn = promptMatches[promptMatches.length - 1];
          } else if (promptMatches.length > 1) {
            targetTurn = promptMatches[promptMatches.length - 1];
          }
        }
        if (!targetTurn && rc.startedAt !== Number.MAX_SAFE_INTEGER) {
          for (let tIdx = turns.length - 1; tIdx >= 0; tIdx -= 1) {
            const tr = turns[tIdx];
            if (tr.startedAt !== null && tr.startedAt <= rc.startedAt + 2000) {
              targetTurn = tr;
              break;
            }
          }
        }
        if (!targetTurn && turns.length > 0) {
          targetTurn = turns[turns.length - 1];
        }
        if (targetTurn) {
          targetTurn.runs.push(rc);
        }
      }

      const autoOpenDrawer = turns.length <= 2 && runCards.length <= 2;
      for (const tr of turns) {
        const hasTurnPrompt = Boolean(tr.userPrompt);
        const isSimpleUserAssistantTurn =
          tr.items.length === 2 &&
          tr.items[0].m.role === "user" &&
          tr.items[1].m.role === "assistant" &&
          tr.runs.length > 0;
        if (isSimpleUserAssistantTurn) {
          const [userItem, assistantItem] = tr.items;
          timelineItems.push({
            kind: "msg",
            msgIndex: userItem.i,
            render: () => renderMessageCard(userItem.m, userItem.i, docKey, toolLookup),
          });
          for (const rc of tr.runs) {
            timelineItems.push({
              kind: "run",
              runId: rc.runId,
              runIdx: rc.runIdx,
              render: () => rc.renderDrawer(autoOpenDrawer, hasTurnPrompt),
            });
          }
          timelineItems.push({
            kind: "msg",
            msgIndex: assistantItem.i,
            render: () => renderMessageCard(assistantItem.m, assistantItem.i, docKey, toolLookup),
          });
        } else {
          for (const { m, i } of tr.items) {
            timelineItems.push({
              kind: "msg",
              msgIndex: i,
              render: () => renderMessageCard(m, i, docKey, toolLookup),
            });
          }
          for (const rc of tr.runs) {
            timelineItems.push({
              kind: "run",
              runId: rc.runId,
              runIdx: rc.runIdx,
              render: () => rc.renderDrawer(autoOpenDrawer, hasTurnPrompt),
            });
          }
        }
      }
    } else {
      if (state.timelineFilter === "errors") {
        const coveredToolKeys = new Set();
        const coveredSubIds = new Set();
        for (const rc of runCards) {
          const rcRunId = typeof rc.run?.runId === "string" ? rc.run.runId.trim() : "";
          for (const step of rc.visibleSteps || []) {
            if (step.kind === "tool" && step.tool) {
              const intId = String(step.tool.callId || step.tool.id || "").trim();
              const extId = String(step.tool.idempotencyKey || step.tool.toolCallId || "").trim();
              if (rcRunId && intId) coveredToolKeys.add(makeScopedToolLookupKey(rcRunId, intId));
              if (intId) coveredToolKeys.add(intId);
              if (rcRunId && extId) coveredToolKeys.add(makeScopedToolLookupKey(rcRunId, extId));
              if (extId) coveredToolKeys.add(`ext:${extId}`);
              for (const sub of step.subAgents || []) {
                if (sub?.id) coveredSubIds.add(sub.id);
              }
            } else if (step.kind === "subagent" && step.sub?.id) {
              coveredSubIds.add(step.sub.id);
            }
          }
        }

        // Also surface messages with traceError / incompleteReason / unexecutedToolCalls / failed tool outputs
        messages.forEach((m, i) => {
          const toolLookupInfo = resolveToolLookupForMessage(toolLookup, m);
          const isToolErr = isToolMessageError(m, undefined, toolLookupInfo);
          if (
            m.traceError ||
            m.incompleteReason ||
            (Array.isArray(m.unexecutedToolCalls) && m.unexecutedToolCalls.length > 0) ||
            isToolErr
          ) {
            if (isToolErr) {
              const mRunId = typeof m.runId === "string" ? m.runId.trim() : "";
              const intId =
                Array.isArray(m.toolCallIds) && typeof m.toolCallIds[0] === "string"
                  ? m.toolCallIds[0].trim()
                  : "";
              const extId = String(
                m.toolResult?.toolCallId || m.toolResult?.callId || m.toolCallId || "",
              ).trim();
              if (mRunId && intId) coveredToolKeys.add(makeScopedToolLookupKey(mRunId, intId));
              if (intId) coveredToolKeys.add(intId);
              if (mRunId && extId) coveredToolKeys.add(makeScopedToolLookupKey(mRunId, extId));
              if (extId) coveredToolKeys.add(`ext:${extId}`);
            }
            timelineItems.push({
              kind: "msg",
              msgIndex: i,
              render: () => renderMessageCard(m, i, docKey, toolLookup),
            });
          }
        });

        // Surface failed toolCallRecords not yet covered by run.tools or tool messages
        const supplementalFailed = collectSupplementalFailedToolRecords(doc, coveredToolKeys);
        const autoOpenFailedRecords = supplementalFailed.length <= 5;
        supplementalFailed.forEach((tc, idx) => {
          timelineItems.push({
            kind: "tcrec",
            render: () => renderFailedToolRecordCard(tc, idx, docKey, autoOpenFailedRecords),
          });
        });

        // Surface orphan failed sub-agent runs whose parent run was not recorded in doc.runs
        subAgentRuns.forEach((sub, idx) => {
          if (!sub || typeof sub !== "object") return;
          if (sub.id && coveredSubIds.has(sub.id)) return;
          if (sub.status === "failed" || sub.status === "error") {
            timelineItems.push({
              kind: "subagent",
              render: () => renderSubAgentCard(sub, `${docKey}:orphan-sub:${idx}`),
            });
          }
        });
      }
      for (const rc of runCards) {
        timelineItems.push({
          kind: "run",
          runId: rc.runId,
          runIdx: rc.runIdx,
          render: () => rc.renderCard(),
        });
      }
    }
  }

  state.timelineItems = timelineItems;

  if (timelineItems.length === 0) {
    state.timelineRenderedCount = 0;
    const effectiveTools = computeEffectiveToolCounts(doc, indexItem);
    const hasUnrecordedFailureSignal =
      state.timelineFilter === "errors" &&
      (effectiveTools.toolFailures > 0 ||
        (Array.isArray(doc.diagnostics?.signals) &&
          doc.diagnostics.signals.includes("tool_failures")) ||
        (Array.isArray(indexItem?.signals) && indexItem.signals.includes("tool_failures")));
    const emptyTitle =
      state.timelineFilter === "errors"
        ? hasUnrecordedFailureSignal
          ? t("traj.emptyErrorsUnrecordedTitle")
          : t("traj.emptyErrors")
        : state.timelineFilter === "runs"
          ? t("traj.emptyRuns")
          : t("traj.emptyTimeline");
    const emptyHint = hasUnrecordedFailureSignal ? t("traj.emptyErrorsUnrecordedHint") : "";
    const resetAction =
      state.timelineFilter !== "all"
        ? `<button type="button" class="df-btn df-btn-sm" id="tr-tl-reset">${esc(t("traj.showAllEvents"))}</button>`
        : "";
    return `<div class="df-timeline">${toolbarHtml}${renderEmptyState({ title: emptyTitle, hint: emptyHint, actionHtml: resetAction, compact: true })}</div>`;
  }

  const initialCount = Math.min(timelineItems.length, Math.max(1, state.timelineLimit));
  const initialHtml = [];
  for (let i = 0; i < initialCount; i += 1) {
    initialHtml.push(timelineItems[i].render());
  }
  state.timelineRenderedCount = initialCount;
  const pagerHtml = renderTimelinePagerHtml(initialCount, timelineItems.length);
  const knownClients = state.lastCtx?.allClients || state.lastCtx?.clients || [];
  const continueTarget = resolveTrajectoryContinueTarget(doc, indexItem, renderedId, knownClients);
  const continueBarHtml = continueTarget.canContinue
    ? `<div class="df-tl-continue-bar">
        <span class="df-tl-continue-text">
          <span class="df-live-dot ${continueTarget.online ? "" : "is-off"}"></span>
          <span>${esc(t("traj.continueChatTimelineHint"))}</span>
        </span>
        <button type="button" class="df-btn ${continueTarget.online ? "df-btn-primary" : "df-btn-accent-subtle"} df-btn-sm" id="tr-tl-continue-chat">
          ${icon(continueTarget.online ? "messageSquare" : "clock")}
          <span>${esc(continueTarget.online ? t("traj.continueChat") : t("traj.continueChatOffline"))}</span>
        </button>
      </div>`
    : "";

  return `<div class="df-timeline">${toolbarHtml}${initialHtml.join("")}${pagerHtml}${continueBarHtml}</div>`;
}

function renderDiagnosticsTab(doc, renderedId) {
  const docKey = renderedId || "doc";
  const diagSecKey = `${docKey}:diagnostics`;
  const pendingRunRecords =
    Boolean(doc?._projected) &&
    Number(doc._sections?.runRecordCount || 0) > 0 &&
    !state.projectedLoadedSections.has(diagSecKey);
  const diagSecErr = pendingRunRecords ? state.projectedSectionsError.get(diagSecKey) : null;
  if (pendingRunRecords && !diagSecErr && !state.projectedSectionsLoading.has(diagSecKey)) {
    queueMicrotask(() => {
      if (state.selectedId === renderedId && !state.projectedLoadedSections.has(diagSecKey)) {
        void loadProjectedSection(renderedId, "diagnostics");
      }
    });
  }
  const waterfallRuns = buildWaterfallData(doc);
  const ctxTrend = buildContextTrendData(doc);
  const meta = doc.meta || {};
  const subAgentRuns = Array.isArray(doc.subAgentRuns) ? doc.subAgentRuns : [];
  const artifacts = Array.isArray(doc.artifacts) ? doc.artifacts : [];
  const runRecords = Array.isArray(doc.runRecords) ? doc.runRecords : [];
  const settingsEntries = Object.entries(meta.settingsSummary || {});
  const providerEntries = Object.entries(meta.provider || {});

  return `
    <div class="df-timeline">
      <div class="df-card df-card-tight">
        <div class="df-card-header">
          <div class="df-card-title">${esc(t("traj.waterfallTitle"))}</div>
          <span class="df-nav-badge">${waterfallRuns.length}</span>
        </div>
        <div style="padding:12px 14px;display:flex;flex-direction:column;gap:14px">
          ${
            waterfallRuns.length === 0
              ? `<div class="muted" style="font-size:12px">${esc(t("traj.waterfallNoTiming"))}</div>`
              : waterfallRuns
                  .map(
                    (wf) => `
                <div class="df-wf-run">
                  <div class="df-row-meta" style="margin-bottom:6px">
                    <span class="df-pill ${statusPillClass(wf.outcome)}">${esc(formatOutcomeLabel(wf.outcome))}</span>
                    <strong class="mono">${esc(t("traj.runLabel"))} #${wf.runIndex + 1} · ${esc(wf.runId)}</strong>
                    <span class="muted mono" style="margin-left:auto">Total ${esc(formatDuration(wf.totalSpanMs))} · LLM ${esc(formatDuration(wf.llmTotalMs))} · Tool ${esc(formatDuration(wf.toolTotalMs))}</span>
                  </div>
                  <div class="df-wf-rows">
                    ${wf.spans
                      .map(
                        (sp) => `
                      <button type="button" class="df-wf-row" data-jump-step="${esc(sp.stepAnchor)}">
                        <span class="df-wf-label mono truncate" title="${esc(sp.label)}">${esc(sp.label)}</span>
                        <span class="df-wf-track">
                          <span class="df-wf-bar is-${esc(sp.kind)} ${sp.isError ? "is-err" : ""}" style="left:${sp.leftPct.toFixed(2)}%;width:${sp.widthPct.toFixed(2)}%"></span>
                        </span>
                        <span class="df-wf-dur mono">${esc(formatDuration(sp.dur))}</span>
                      </button>`,
                      )
                      .join("")}
                  </div>
                </div>`,
                  )
                  .join("")
          }
        </div>
      </div>

      ${
        ctxTrend.steps.length > 0
          ? `<div class="df-card df-card-tight">
              <div class="df-card-header">
                <div class="df-card-title">${esc(t("traj.contextTrendTitle"))}</div>
                <span class="df-nav-badge">${ctxTrend.steps.length}</span>
              </div>
              <div class="df-table-wrap">
                <table class="df-table">
                  <thead>
                    <tr>
                      <th>Step</th>
                      <th>Input / Cache</th>
                      <th class="num">Out / Reason</th>
                      <th class="num">Cache %</th>
                      <th class="num">Chars</th>
                      <th class="num">Prompt Hash</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${ctxTrend.steps
                      .map((st) => {
                        const inPct = Math.max(
                          4,
                          Math.round((st.usage.inputTokens / ctxTrend.maxInput) * 100),
                        );
                        const cachePctOfIn =
                          st.usage.inputTokens > 0
                            ? Math.min(
                                100,
                                Math.round((st.usage.cacheReadTokens / st.usage.inputTokens) * 100),
                              )
                            : 0;
                        return `
                      <tr class="is-clickable" data-jump-step="${esc(st.stepAnchor)}">
                        <td class="mono">#${st.seq}${st.truncated ? ' <span class="df-pill df-pill-red">trunc</span>' : ""}</td>
                        <td style="min-width:170px">
                          <div class="df-bar-track" style="height:8px">
                            <span class="df-bar-fill is-blue" style="width:${inPct}%">
                              ${cachePctOfIn > 0 ? `<span class="df-bar-fill-inner" style="width:${cachePctOfIn}%"></span>` : ""}
                            </span>
                          </div>
                          <div class="muted mono" style="font-size:10.5px;margin-top:2px">${formatNumber(st.usage.inputTokens)}${st.usage.cacheReadTokens ? ` (${formatNumber(st.usage.cacheReadTokens)} cached)` : ""}</div>
                        </td>
                        <td class="num mono">${formatNumber(st.usage.outputTokens)}${st.usage.reasoningTokens ? ` / ${formatNumber(st.usage.reasoningTokens)}` : ""}</td>
                        <td class="num mono" style="${st.cacheHitRatio !== null && st.cacheHitRatio < 0.25 ? "color:var(--amber-text)" : ""}">
                          <div>${st.cacheHitRatio !== null ? `${Math.round(st.cacheHitRatio * 100)}%` : "—"}</div>
                          ${st.cacheDropReason ? `<div style="margin-top:2px"><span class="df-pill ${st.cacheDropReason.tone === "red" ? "df-pill-red" : "df-pill-amber"}" style="font-size:10px;padding:1px 5px">${esc(st.cacheDropReason.label)}</span></div>` : ""}
                        </td>
                        <td class="num mono">${st.contextStats?.totalRequestChars ? formatNumber(st.contextStats.totalRequestChars) : "—"}</td>
                        <td class="num mono">${st.systemPromptHash ? esc(String(st.systemPromptHash).slice(0, 8)) : "—"}</td>
                      </tr>`;
                      })
                      .join("")}
                  </tbody>
                </table>
              </div>
            </div>`
          : ""
      }

      ${
        ctxTrend.heavyMessages.length > 0
          ? `<div class="df-card df-card-tight">
              <div class="df-card-header">
                <div class="df-card-title">${esc(t("traj.heavyMessagesTitle"))}</div>
                <span class="df-nav-badge">${ctxTrend.heavyMessages.length}</span>
              </div>
              <div class="df-table-wrap">
                <table class="df-table">
                  <thead>
                    <tr>
                      <th>Msg #</th>
                      <th>Role</th>
                      <th>Tool</th>
                      <th class="num">Chars</th>
                      <th class="num">Step</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${ctxTrend.heavyMessages
                      .map(
                        (hm) => `
                      <tr class="is-clickable" data-jump-step="${esc(hm.stepAnchor)}">
                        <td class="mono">#${hm.index}</td>
                        <td><span class="df-pill">${esc(hm.role)}</span></td>
                        <td class="mono">${esc(hm.toolName || "—")}</td>
                        <td class="num mono" style="${hm.chars >= 12000 ? "color:var(--amber-text);font-weight:600" : ""}">${formatNumber(hm.chars)}</td>
                        <td class="num mono">LLM #${hm.stepSeq}</td>
                      </tr>`,
                      )
                      .join("")}
                  </tbody>
                </table>
              </div>
            </div>`
          : ""
      }

      ${
        subAgentRuns.length > 0
          ? `<div class="df-card df-card-tight">
              <div class="df-card-header">
                <div class="df-card-title">${esc(t("traj.subAgentRunsTitle"))}</div>
                <span class="df-nav-badge">${subAgentRuns.length}</span>
              </div>
              <div style="padding:12px 14px;display:flex;flex-direction:column;gap:8px">
                ${subAgentRuns.map((sub, i) => renderSubAgentCard(sub, `${docKey}:diag:sub:${i}`)).join("")}
              </div>
            </div>`
          : ""
      }

      ${
        artifacts.length > 0
          ? `<div class="df-card df-card-tight">
              <div class="df-card-header">
                <div class="df-card-title">${esc(t("traj.artifactsTitle"))}</div>
                <span class="df-nav-badge">${artifacts.length}</span>
              </div>
              <div class="df-table-wrap">
                <table class="df-table">
                  <thead>
                    <tr>
                      <th>Name / ID</th>
                      <th>Kind</th>
                      <th>MIME</th>
                      <th class="num">Size</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${artifacts
                      .map(
                        (a) => `
                      <tr>
                        <td class="mono">${esc(a.name || a.id || "—")}</td>
                        <td><span class="df-pill">${esc(a.kind || "—")}</span></td>
                        <td class="mono muted">${esc(a.mimeType || "—")}</td>
                        <td class="num mono">${esc(formatBytes(a.size))}</td>
                      </tr>`,
                      )
                      .join("")}
                  </tbody>
                </table>
              </div>
            </div>`
          : ""
      }

      <div class="df-card df-card-tight">
        <div class="df-card-header">
          <div class="df-card-title">${esc(t("traj.envSettingsTitle"))}</div>
        </div>
        <div style="padding:12px 14px;display:flex;flex-direction:column;gap:10px">
          ${
            meta.payloadStats && meta.payloadStats.truncatedFields > 0
              ? `<div class="df-alert df-alert-error is-compact">
                  ${icon("alert")}
                  <span>${esc(t("traj.payloadTruncatedWarn"))}: ${formatNumber(meta.payloadStats.truncatedFields || 0)} · ${esc(t("traj.omittedDataUris"))}: ${formatNumber(meta.payloadStats.omittedDataUris || 0)} · ${esc(formatBytes(meta.payloadStats.serializedBytes))}</span>
                </div>`
              : meta.payloadStats && meta.payloadStats.omittedDataUris > 0
                ? `<div class="df-alert df-alert-info is-compact">
                    ${icon("alert")}
                    <span>${esc(t("traj.omittedDataUrisInfo"))} (${formatNumber(meta.payloadStats.omittedDataUris || 0)}) · ${esc(formatBytes(meta.payloadStats.serializedBytes))}</span>
                  </div>`
                : ""
          }
          <div class="df-kv-grid">
            ${meta.extensionVersion ? `<div class="df-kv-item"><span class="muted">extensionVersion</span><span class="mono">v${esc(meta.extensionVersion)}</span></div>` : ""}
            ${meta.clientName ? `<div class="df-kv-item"><span class="muted">clientName</span><span>${esc(meta.clientName)}</span></div>` : ""}
            ${meta.siteUrl ? `<div class="df-kv-item"><span class="muted">siteUrl</span><span class="mono truncate" title="${esc(meta.siteUrl)}">${esc(meta.siteUrl)}</span></div>` : ""}
            ${meta.environment?.timezone ? `<div class="df-kv-item"><span class="muted">timezone</span><span class="mono">${esc(meta.environment.timezone)}</span></div>` : ""}
            ${meta.environment?.language ? `<div class="df-kv-item"><span class="muted">language</span><span class="mono">${esc(meta.environment.language)}</span></div>` : ""}
            ${providerEntries.map(([k, v]) => `<div class="df-kv-item"><span class="muted">provider.${esc(k)}</span><span class="mono truncate" title="${esc(String(v))}">${esc(String(v))}</span></div>`).join("")}
          </div>
          ${
            settingsEntries.length > 0
              ? renderLazyDetails({
                  key: `${docKey}:diag:settings`,
                  summaryHtml: `${icon("chevron")}<span>settingsSummary (${settingsEntries.length})</span>`,
                  renderBody: () => `
                    <div class="df-kv-grid">
                      ${settingsEntries.map(([k, v]) => `<div class="df-kv-item"><span class="muted">${esc(k)}</span><span class="mono">${esc(String(v))}</span></div>`).join("")}
                    </div>`,
                })
              : ""
          }
          ${
            runRecords.length > 0
              ? renderLazyDetails({
                  key: `${docKey}:diag:runrecs`,
                  summaryHtml: `${icon("chevron")}<span>${esc(t("traj.runRecordsTitle"))} (${runRecords.length})</span>`,
                  renderBody: () =>
                    renderTruncatablePre(
                      prettyJson(runRecords),
                      `${docKey}:diag:runrecs:pre`,
                      4000,
                      "df-pre",
                      t("traj.showFullRawJson"),
                    ),
                })
              : pendingRunRecords
                ? diagSecErr
                  ? `<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:12px">
                      <span style="color:var(--red-text)">${esc(formatCapturedError(diagSecErr))}</span>
                      <button type="button" class="df-btn df-btn-sm" data-retry-section="diagnostics">${esc(t("common.retry"))}</button>
                    </div>`
                  : `<div class="muted" style="font-size:12px">${esc(t("traj.runRecordsLoading"))} (${formatNumber(doc._sections?.runRecordCount || 0)})</div>`
                : ""
          }
        </div>
      </div>
    </div>
  `;
}

export function renderToolDefCardHtml(item, toolsetKey) {
  const rawJson = prettyJson(item.raw);
  const copyKey = registerCopyText(rawJson);
  const paramHtml =
    item.properties.length > 0
      ? `
        <div>
          <div class="df-tool-def-section-label">${esc(t("traj.toolParameters"))} (${item.properties.length})</div>
          <div class="df-tool-param-list">
            ${item.properties
              .map(
                (prop) => `
                  <div class="df-tool-param-row">
                    <div class="df-tool-param-head">
                      <strong class="mono">${esc(prop.name)}</strong>
                      <span class="df-pill mono">${esc(prop.type)}</span>
                      ${prop.required ? `<span class="df-pill df-pill-amber">${esc(t("traj.toolRequired"))}</span>` : ""}
                      ${
                        prop.enumValues.length > 0 && prop.enumValues.length <= 8
                          ? `<span class="muted mono" style="font-size:11px">${esc(prop.enumValues.join(" | "))}</span>`
                          : ""
                      }
                    </div>
                    ${prop.description ? `<div class="df-tool-param-desc">${esc(prop.description)}</div>` : ""}
                  </div>
                `,
              )
              .join("")}
          </div>
        </div>
      `
      : item.schema
        ? `<div class="muted" style="font-size:12px">${esc(t("traj.toolNoParameters"))}</div>`
        : "";

  return `
    <div class="df-tool-def-card" data-tool-def-name="${esc(item.name)}">
      <div class="df-tool-def-head">
        <span class="df-tool-def-name mono">${esc(item.name)}</span>
        ${item.type ? `<span class="df-pill mono">${esc(item.type)}</span>` : ""}
        <span class="muted mono" style="font-size:11.5px">${formatNumber(rawJson.length)} ${esc(t("traj.charsUnit"))}</span>
        <div class="df-tool-def-actions">
          <button type="button" class="df-btn df-btn-ghost df-btn-sm" data-copy-key="${esc(copyKey)}">${icon("copy")}<span>${esc(t("traj.toolCopyDef"))}</span></button>
          <button type="button" class="df-btn df-btn-ghost df-btn-sm" data-toolset-key="${esc(toolsetKey)}" data-tool-idx="all">${esc(t("traj.toolAllJson"))}</button>
        </div>
      </div>
      <div class="df-tool-def-body">
        ${item.description ? `<p class="df-tool-def-desc">${esc(item.description)}</p>` : ""}
        ${paramHtml}
        <div>
          <div class="df-tool-def-section-label">${esc(t("traj.toolRawSchema"))}</div>
          <pre class="df-pre">${esc(rawJson)}</pre>
        </div>
      </div>
    </div>
  `;
}

function renderToolSetViewer({ key, tools, names, rawJson, showCopyAll = false }) {
  const items = extractToolDefinitionItems(tools);
  const copyAllBtn = showCopyAll
    ? `<button type="button" class="df-btn df-btn-ghost df-btn-sm" data-copy-key="${esc(registerCopyText(rawJson))}" style="flex-shrink:0">${icon("copy")}<span>${esc(t("common.copy"))}</span></button>`
    : "";

  if (items.length === 0) {
    return `
      ${
        names.length > 0 || showCopyAll
          ? `<div class="df-toolset-toolbar" style="margin:0 0 8px">
              <div class="df-signal-row" style="margin:0;flex:1">
                ${names.map((n) => `<span class="df-pill mono">${esc(n)}</span>`).join("")}
              </div>
              ${copyAllBtn}
            </div>`
          : ""
      }
      ${renderTruncatablePre(rawJson, `${key}:pre`, 6000, "df-pre", t("traj.showFullRawJson"))}
    `;
  }

  state.toolSetRegistry.set(key, { items, rawJson, detKey: key });
  return `
    <div class="df-toolset-viewer" data-toolset-viewer="${esc(key)}">
      <div class="df-toolset-toolbar">
        <div class="df-signal-row" style="margin:0;flex:1" role="group" aria-label="${esc(t("traj.toolClickHint"))}">
          <button type="button" class="df-pill df-pill-action df-tool-pill is-active" data-toolset-key="${esc(key)}" data-tool-idx="all" aria-pressed="true">${esc(t("traj.toolAllJson"))} (${items.length})</button>
          ${items
            .map(
              (item) =>
                `<button type="button" class="df-pill df-pill-action df-tool-pill mono" data-toolset-key="${esc(key)}" data-tool-idx="${item.index}" aria-pressed="false">${esc(item.name)}</button>`,
            )
            .join("")}
        </div>
        ${copyAllBtn}
      </div>
      <div class="df-toolset-panel">
        ${renderTruncatablePre(rawJson, `${key}:pre`, 6000, "df-pre", t("traj.showFullRawJson"))}
      </div>
    </div>
  `;
}

function renderDefsTab(doc, renderedId) {
  const docKey = renderedId || "doc";
  const defsSecKey = `${docKey}:defs`;
  if (
    doc?._projected &&
    doc._sections?.hasContextDefinitions &&
    !state.projectedLoadedSections.has(defsSecKey)
  ) {
    const secErr = state.projectedSectionsError.get(defsSecKey);
    if (secErr) {
      return `<div class="df-timeline">
        <div class="df-alert df-alert-error">
          ${icon("alert")}
          <span>${esc(formatCapturedError(secErr))}</span>
          <button type="button" class="df-btn df-btn-sm" style="margin-left:auto" data-retry-section="defs">${esc(t("common.retry"))}</button>
        </div>
      </div>`;
    }
    if (!state.projectedSectionsLoading.has(defsSecKey)) {
      queueMicrotask(() => {
        if (state.selectedId === renderedId && !state.projectedLoadedSections.has(defsSecKey)) {
          void loadProjectedSection(renderedId, "defs");
        }
      });
    }
    return `<div class="df-timeline">
      <div class="muted" style="font-size:12px;padding:6px 2px">${esc(t("traj.loadingSection"))} (${esc(formatBytes(doc._sections?.contextDefinitionsBytes || 0))})</div>
      ${renderSkeletonRows(3)}
    </div>`;
  }
  const defs = doc.contextDefinitions;
  const promptEntries =
    defs && typeof defs === "object"
      ? Object.entries(defs.systemPrompts || {}).map(([key, val]) =>
          extractSystemPromptEntry(key, val),
        )
      : [];
  const toolSetEntries =
    defs && typeof defs === "object"
      ? Object.entries(defs.toolDefinitions || defs.toolSets || {}).map(([key, val]) =>
          extractToolSetEntry(key, val),
        )
      : [];
  if (promptEntries.length === 0 && toolSetEntries.length === 0) {
    const anyIncomplete = (Array.isArray(doc.runs) ? doc.runs : []).some(
      (r) => r?.recordingComplete === false,
    );
    const isV2 = Number(doc.meta?.schemaVersion || 0) >= 2;
    const reqRecordingDisabled =
      doc.meta?.settingsSummary?.llmRequestRecordingEnabled === false ||
      doc.meta?.settingsSummary?.trajectoryRecordingMode === "lite";
    const emptyTitle = reqRecordingDisabled
      ? t("traj.defsMissingDisabled")
      : anyIncomplete || isV2
        ? t("traj.defsMissingIncomplete")
        : t("traj.legacyDefsEmpty");
    return renderEmptyState({
      iconName: "docs",
      title: emptyTitle,
      compact: true,
    });
  }

  // Compute inline System Prompt diff if multiple prompts exist
  const promptDiff =
    promptEntries.length >= 2
      ? computeLineDiff(promptEntries[0].text, promptEntries[promptEntries.length - 1].text)
      : null;

  return `
    <div class="df-timeline">
      ${
        promptEntries.length + toolSetEntries.length > 0
          ? `<div style="display:flex;justify-content:flex-end">
              <button type="button" class="df-btn df-btn-ghost df-btn-sm" id="tr-expand-all">${esc(t("common.expandAll"))}</button>
            </div>`
          : ""
      }

      ${
        promptDiff && !promptDiff.identical
          ? `<div class="df-msg-card" id="tr-prompt-diff-card">
              <div class="df-msg-head">
                <span class="df-pill df-pill-amber">DIFF</span>
                <strong>${esc(t("traj.promptDiffTitle"))}</strong>
                <span class="muted mono" style="margin-left:auto">${esc(promptEntries[0].hash.slice(0, 8))} → ${esc(promptEntries[promptEntries.length - 1].hash.slice(0, 8))}</span>
              </div>
              <div class="df-msg-body">
                <div class="muted" style="font-size:12px">${esc(t("traj.promptDiffHint"))}</div>
                ${renderDiffLinesHtml(promptDiff)}
              </div>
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
                  .map((entry, idx) => {
                    const detKey = `${docKey}:defs:prompt:${idx}`;
                    return renderLazyDetails({
                      key: detKey,
                      attrs: `data-def-anchor="prompt:${esc(entry.hash)}"`,
                      summaryHtml: `
                        ${icon("chevron")}
                        <span class="mono truncate">${esc(entry.hash)}</span>
                        <span class="muted" style="margin-left:auto;flex-shrink:0">${formatNumber(entry.chars)} ${esc(t("traj.charsUnit"))}</span>
                      `,
                      renderBody: () => {
                        const copyKey = registerCopyText(entry.text);
                        return `
                          <div style="display:flex;justify-content:flex-end;margin-bottom:6px">
                            <button type="button" class="df-btn df-btn-ghost df-btn-sm" data-copy-key="${esc(copyKey)}">${icon("copy")}<span>${esc(t("common.copy"))}</span></button>
                          </div>
                          ${renderTruncatablePre(entry.text, `${detKey}:pre`, 6000)}
                        `;
                      },
                    });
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
                  .map((entry, idx) => {
                    const detKey = `${docKey}:defs:toolset:${idx}`;
                    return renderLazyDetails({
                      key: detKey,
                      attrs: `data-def-anchor="tools:${esc(entry.hash)}"`,
                      summaryHtml: `
                        ${icon("chevron")}
                        <span class="mono truncate">${esc(entry.hash)}</span>
                        <span class="muted" style="margin-left:auto;flex-shrink:0">${formatNumber(entry.count)} ${esc(t("traj.toolsCountUnit"))} · ${formatNumber(entry.chars)} ${esc(t("traj.charsUnit"))}</span>
                      `,
                      renderBody: () => {
                        const text = prettyJson(entry.tools);
                        return renderToolSetViewer({
                          key: detKey,
                          tools: entry.tools,
                          names: entry.names,
                          rawJson: text,
                          showCopyAll: true,
                        });
                      },
                    });
                  })
                  .join("")
          }
        </div>
      </div>
    </div>
  `;
}

function formatCompactChars(chars) {
  const n = Number(chars || 0);
  if (n >= 1000) return `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}k`;
  return String(n);
}

function renderLatestPayloadTab(doc, renderedId) {
  const docKey = renderedId || "doc";
  const payloadSecKey = `${docKey}:payload`;
  if (
    doc?._projected &&
    doc._sections?.hasLatestRequestPayload &&
    !state.projectedLoadedSections.has(payloadSecKey)
  ) {
    const secErr = state.projectedSectionsError.get(payloadSecKey);
    if (secErr) {
      return `<div class="df-timeline">
        <div class="df-alert df-alert-error">
          ${icon("alert")}
          <span>${esc(formatCapturedError(secErr))}</span>
          <button type="button" class="df-btn df-btn-sm" style="margin-left:auto" data-retry-section="payload">${esc(t("common.retry"))}</button>
        </div>
      </div>`;
    }
    if (!state.projectedSectionsLoading.has(payloadSecKey)) {
      queueMicrotask(() => {
        if (state.selectedId === renderedId && !state.projectedLoadedSections.has(payloadSecKey)) {
          void loadProjectedSection(renderedId, "payload");
        }
      });
    }
    return `<div class="df-timeline">
      <div class="muted" style="font-size:12px;padding:6px 2px">${esc(t("traj.loadingSection"))} (${esc(formatBytes(doc._sections?.latestRequestPayloadBytes || 0))})</div>
      ${renderSkeletonRows(3)}
    </div>`;
  }
  const view = projectLatestPayloadForDisplay(doc, {
    hideSystem: state.payloadHideSystem,
    hideTools: state.payloadHideTools,
  });

  if (!view) {
    const reqRecordingDisabled =
      doc.meta?.settingsSummary?.llmRequestRecordingEnabled === false ||
      doc.meta?.settingsSummary?.trajectoryRecordingMode === "lite";
    const extVer = String(doc.meta?.extensionVersion || "");
    const anyIncomplete = (Array.isArray(doc.runs) ? doc.runs : []).some(
      (r) => r?.recordingComplete === false,
    );
    const hint = reqRecordingDisabled
      ? t("traj.payloadMissingDisabledHint")
      : anyIncomplete &&
          extVer &&
          extVer.localeCompare("0.101.2", undefined, { numeric: true }) >= 0
        ? t("traj.payloadMissingIncompleteHint")
        : t("traj.payloadMissingLegacyHint");
    return renderEmptyState({
      iconName: "docs",
      title: t("traj.payloadMissingTitle"),
      hint,
      compact: true,
    });
  }

  const { context, systemSummary, toolsSummary } = view;
  const modeKey = `${view.hideSystem ? "hs" : "ss"}:${view.hideTools ? "ht" : "st"}`;
  const cached = getCachedFormattedJson(doc, `payload-json:${modeKey}`, () => view.displayBody);
  const payloadKey = `${docKey}:latest-payload:${modeKey}`;
  const { html: jsonBodyHtml, matchInfo } = renderJsonSearchOrPreview(
    cached,
    payloadKey,
    state.payloadSearch,
    30000,
  );

  const callPosLabel =
    context.callPosition !== null && context.totalCalls > 0
      ? `#${context.callPosition} / ${context.totalCalls}`
      : context.callOrdinal !== null
        ? `#${context.callOrdinal}`
        : "";
  const cachePct =
    context.usage.inputTokens > 0 && context.usage.cacheReadTokens > 0
      ? Math.round((context.usage.cacheReadTokens / context.usage.inputTokens) * 100)
      : null;

  const msgSummaryText =
    view.totalMessages > 0
      ? view.hiddenSystemMessages > 0
        ? `${view.visibleMessages} / ${view.totalMessages} ${t("traj.payloadMessagesUnit")} (${view.hiddenSystemMessages} ${t("traj.payloadHiddenMsgsSuffix")})`
        : `${view.totalMessages} ${t("traj.payloadMessagesUnit")}`
      : "";

  const hiddenSystemDrawer =
    view.hideSystem && systemSummary.present
      ? (() => {
          const detKey = `${docKey}:payload:hidden-sys`;
          return renderLazyDetails({
            key: detKey,
            bodyStyle: "display:flex;flex-direction:column;gap:8px",
            summaryHtml: `
              ${icon("chevron")}
              <span class="df-pill">${esc(t("traj.payloadHiddenSystemSummary"))}</span>
              <span class="muted mono" style="font-size:11.5px">${systemSummary.count} · ${formatNumber(systemSummary.chars)} ${esc(t("traj.charsUnit"))}</span>
              ${
                systemSummary.hash
                  ? `<button type="button" class="df-pill df-pill-action mono" style="margin-left:auto" data-jump-def="prompt:${esc(systemSummary.hash)}">${esc(t("traj.payloadViewInDefs"))}</button>`
                  : ""
              }
            `,
            renderBody: () => {
              const combinedText = systemSummary.entries
                .map((entry) =>
                  typeof entry.value === "string" ? entry.value : prettyJson(entry.value),
                )
                .join("\n\n");
              const copyKey = registerCopyText(combinedText);
              return `
                <div style="display:flex;justify-content:space-between;align-items:center;gap:8px">
                  <span class="muted mono" style="font-size:11px">${esc(systemSummary.entries.map((e) => e.source).join(" · "))}</span>
                  <button type="button" class="df-btn df-btn-ghost df-btn-sm" data-copy-key="${esc(copyKey)}">${icon("copy")}<span>${esc(t("common.copy"))}</span></button>
                </div>
                ${renderTruncatablePre(combinedText, `${detKey}:pre`, 6000)}
              `;
            },
          });
        })()
      : "";

  const hiddenToolsDrawer =
    view.hideTools && toolsSummary.present
      ? (() => {
          const detKey = `${docKey}:payload:hidden-tools`;
          return renderLazyDetails({
            key: detKey,
            bodyStyle: "display:flex;flex-direction:column;gap:8px",
            summaryHtml: `
              ${icon("chevron")}
              <span class="df-pill">${esc(t("traj.payloadHiddenToolsSummary"))}</span>
              <span class="muted mono" style="font-size:11.5px">${formatNumber(toolsSummary.count)} ${esc(t("traj.toolsCountUnit"))} · ${formatNumber(toolsSummary.chars)} ${esc(t("traj.charsUnit"))}</span>
              ${
                toolsSummary.hash
                  ? `<button type="button" class="df-pill df-pill-action mono" style="margin-left:auto" data-jump-def="tools:${esc(toolsSummary.hash)}">${esc(t("traj.payloadViewInDefs"))}</button>`
                  : ""
              }
            `,
            renderBody: () => {
              const toolsJson = prettyJson(toolsSummary.tools);
              return renderToolSetViewer({
                key: detKey,
                tools: toolsSummary.tools,
                names: toolsSummary.names,
                rawJson: toolsJson,
                showCopyAll: true,
              });
            },
          });
        })()
      : "";

  return `
    <div class="df-timeline">
      <div class="df-msg-card">
        <div class="df-msg-head" style="flex-wrap:wrap;gap:6px">
          <span class="df-pill df-pill-blue">${esc(t("traj.payloadCallBadge"))}${callPosLabel ? ` ${esc(callPosLabel)}` : ""}</span>
          ${context.model ? `<span class="df-pill mono">${esc(context.model)}</span>` : ""}
          ${context.attempt && context.attempt > 1 ? `<span class="df-pill df-pill-amber">${esc(t("traj.attemptBadge"))} #${context.attempt}</span>` : ""}
          ${context.incomplete ? `<span class="df-pill df-pill-amber">${esc(t("traj.payloadIncompleteBadge"))}</span>` : ""}
          ${
            context.usage.hasData
              ? `<span class="muted mono" style="font-size:11.5px">In ${formatNumber(context.usage.inputTokens)}${context.usage.cacheReadTokens ? ` · Cache ${formatNumber(context.usage.cacheReadTokens)}${cachePct !== null ? ` (${cachePct}%)` : ""}` : ""}</span>`
              : ""
          }
          ${msgSummaryText ? `<span class="muted mono" style="font-size:11.5px">${esc(msgSummaryText)}</span>` : ""}
          <span class="muted mono" style="margin-left:auto;font-size:11.5px">${esc(t("traj.payloadDisplayedSize"))} ${esc(formatBytes(cached.getByteLength()))}</span>
        </div>
        ${
          context.providerEndpoint || context.capturedAt
            ? `<div class="df-row-meta" style="padding:6px 12px;border-top:1px solid var(--border);font-size:11px">
                ${context.providerEndpoint ? `<span class="mono truncate" title="${esc(context.providerEndpoint)}">${esc(context.providerEndpoint)}</span>` : ""}
                ${context.capturedAt ? `<span class="muted" style="margin-left:auto">${esc(formatTime(context.capturedAt))}</span>` : ""}
              </div>`
            : ""
        }
      </div>

      <div class="df-payload-toolbar">
        <div class="df-search-wrap df-payload-search-wrap">
          <span class="df-search-icon">${icon("search")}</span>
          <input class="df-input" id="tr-payload-search" value="${esc(state.payloadSearch)}" placeholder="${esc(t("traj.payloadSearchPlaceholder"))}" aria-label="${esc(t("traj.payloadSearchPlaceholder"))}">
        </div>
        <div class="df-filter-chips" style="margin:0">
          <button type="button" class="df-filter-chip ${view.hideSystem ? "is-active" : ""}" id="tr-payload-hide-system" aria-pressed="${view.hideSystem}">
            ${esc(t("traj.payloadHideSystem"))}${systemSummary.present ? ` (${esc(formatCompactChars(systemSummary.chars))})` : ""}
          </button>
          <button type="button" class="df-filter-chip ${view.hideTools ? "is-active" : ""}" id="tr-payload-hide-tools" aria-pressed="${view.hideTools}">
            ${esc(t("traj.payloadHideTools"))}${toolsSummary.present ? ` (${toolsSummary.count})` : ""}
          </button>
        </div>
        <span class="muted mono" id="tr-payload-match-info" style="font-size:11.5px;${matchInfo ? "" : "display:none"}">${esc(matchInfo)}</span>
        <button type="button" class="df-btn df-btn-sm" id="tr-copy-payload" title="${esc(view.hideSystem || view.hideTools ? t("traj.payloadCopyView") : `${t("common.copy")} JSON`)}">${icon("copy")}<span>${esc(view.hideSystem || view.hideTools ? t("traj.payloadCopyView") : `${t("common.copy")} JSON`)}</span></button>
        <button type="button" class="df-btn df-btn-sm" id="tr-download-payload" title="${esc(view.hideSystem || view.hideTools ? t("traj.payloadExportView") : t("common.exportJson"))}">${icon("download")}<span>${esc(view.hideSystem || view.hideTools ? t("traj.payloadExportView") : t("common.exportJson"))}</span></button>
      </div>

      ${hiddenSystemDrawer}
      ${hiddenToolsDrawer}
      <div id="tr-payload-results">${jsonBodyHtml}</div>
    </div>
  `;
}

function renderTriageTab(_doc, indexItem) {
  const status = indexItem?.triageStatus || "untriaged";
  const existingTags = Array.isArray(indexItem?.triageTags) ? indexItem.triageTags : [];
  const allTags = [...new Set([...TRIAGE_TAG_PRESETS, ...existingTags])];
  const note = indexItem?.triageNote || "";

  return `
    <div class="df-timeline">
      <form class="df-card df-card-tight" id="tr-triage-form">
        <div class="df-card-header">
          <div class="df-card-title">${esc(t("traj.triageTitle"))}</div>
          <span class="muted" id="tr-triage-updated" style="font-size:11.5px">${indexItem?.triageUpdatedAt ? `${esc(t("traj.triageUpdatedAt"))}: ${esc(formatTime(indexItem.triageUpdatedAt))}` : ""}</span>
        </div>
        <div style="padding:14px 16px;display:flex;flex-direction:column;gap:12px">
          <div>
            <label class="df-field-label" for="tr-triage-status">${esc(t("traj.triageStatusLabel"))}</label>
            <select class="df-select" id="tr-triage-status" style="max-width:260px">
              ${["untriaged", "investigating", "identified", "resolved", "ignored"]
                .map(
                  (st) =>
                    `<option value="${st}" ${status === st ? "selected" : ""}>${esc(formatTriageStatus(st))}</option>`,
                )
                .join("")}
            </select>
          </div>
          <div>
            <div class="df-field-label">${esc(t("traj.triageTagsLabel"))}</div>
            <div class="df-filter-chips" id="tr-triage-tags-row" style="margin-bottom:8px">
              ${allTags
                .map((tag) => {
                  const active = existingTags.includes(tag);
                  return `<button type="button" class="df-filter-chip ${active ? "is-active" : ""}" aria-pressed="${active}" data-triage-tag="${esc(tag)}">${esc(tag)}</button>`;
                })
                .join("")}
            </div>
            <input class="df-input" id="tr-triage-custom-tag" style="max-width:280px" placeholder="${esc(t("traj.triageCustomTag"))}" aria-label="${esc(t("traj.triageCustomTag"))}">
          </div>
          <div>
            <label class="df-field-label" for="tr-triage-note">${esc(t("traj.triageNoteLabel"))}</label>
            <textarea class="df-textarea" id="tr-triage-note" rows="5" placeholder="${esc(t("traj.triageNotePlaceholder"))}">${esc(note)}</textarea>
          </div>
          <div style="display:flex;justify-content:flex-end">
            <button type="submit" class="df-btn df-btn-primary" id="tr-triage-save">${esc(t("traj.triageSave"))}</button>
          </div>
        </div>
      </form>

      <div class="df-card df-card-tight">
        <div class="df-card-header">
          <div class="df-card-title">${esc(t("traj.evalExportTitle"))}</div>
        </div>
        <div style="padding:14px 16px;display:flex;flex-direction:column;gap:10px">
          <p class="muted" style="margin:0;font-size:12.5px;line-height:1.55">${esc(t("traj.evalExportDesc"))}</p>
          <div>
            <button type="button" class="df-btn df-btn-accent-subtle" id="tr-export-eval">
              ${icon("download")}<span>${esc(t("traj.evalExportBtn"))}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  `;
}

function renderRawTab(doc, renderedId) {
  if (doc?._projected) {
    const loadingFull = state.fullDocLoadingId === renderedId;
    const sizeBytes = Number(doc._sizeBytes || doc._sections?.rawBytes || 0);
    return `
      <div class="df-timeline">
        <div class="df-raw-guard-card">
          <div class="df-raw-guard-head">
            ${icon("docs")}
            <span>${esc(t("traj.rawLargeTitle"))}</span>
            ${sizeBytes > 0 ? `<span class="df-pill df-pill-amber mono">${esc(formatBytes(sizeBytes))}</span>` : ""}
          </div>
          <p class="muted" style="margin:0;font-size:12.5px;line-height:1.55">${esc(t("traj.rawLargeHint"))}</p>
          <div class="df-raw-guard-actions">
            <button type="button" class="df-btn df-btn-primary df-btn-sm" id="tr-download-raw">
              ${icon("download")}<span>${esc(t("traj.rawDownloadDirect"))}</span>
            </button>
            <button type="button" class="df-btn df-btn-sm" id="tr-load-full-raw" ${loadingFull ? "disabled" : ""}>
              <span>${esc(loadingFull ? t("traj.rawLoadingFull") : t("traj.rawLoadFullBtn"))}</span>
            </button>
          </div>
        </div>
      </div>
    `;
  }

  const cached = getCachedFormattedJson(doc, "raw-json", doc);
  const rawKey = `${renderedId || "doc"}:raw:json`;
  const { html: bodyHtml, matchInfo } = renderJsonSearchOrPreview(
    cached,
    rawKey,
    state.rawSearch,
    20000,
  );

  return `
    <div class="df-timeline">
      <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
        <div class="df-search-wrap" style="flex:1 1 220px">
          <span class="df-search-icon">${icon("search")}</span>
          <input class="df-input" id="tr-raw-search" value="${esc(state.rawSearch)}" placeholder="${esc(t("traj.rawSearchPlaceholder"))}" aria-label="${esc(t("traj.rawSearchPlaceholder"))}">
        </div>
        <span class="muted mono" id="tr-raw-match-info" style="font-size:11.5px;${matchInfo ? "" : "display:none"}">${esc(matchInfo)}</span>
        <button type="button" class="df-btn df-btn-sm" id="tr-copy-raw">${icon("copy")}<span>${esc(t("common.copy"))} JSON</span></button>
        <button type="button" class="df-btn df-btn-sm" id="tr-download-raw">${icon("download")}<span>${esc(t("common.exportJson"))}</span></button>
      </div>
      <div id="tr-raw-results">${bodyHtml}</div>
    </div>
  `;
}
