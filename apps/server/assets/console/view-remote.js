import { api } from "./api.js";
import {
  formatOutcomeLabel,
  formatTabCount,
  formatTabState,
  formatTaskStatus,
  getLocale,
  t,
} from "./i18n.js";
import { bindMarkdownCopyButtons, renderSafeMarkdown } from "./markdown.js";
import {
  bindAnimatedDetails,
  bindModalFocusTrap,
  bindRovingListbox,
  bindTablistKeys,
  captureError,
  dismissAllDialogs,
  esc,
  formatBytes,
  formatCapturedError,
  formatDuration,
  formatNumber,
  formatRelativeTime,
  formatTime,
  icon,
  isSafeImageDataUrl,
  openConfirmDialog,
  openPromptDialog,
  positionTabIndicator,
  prefersReducedMotion,
  prettyJson,
  renderEmptyState,
  renderErrorBanner,
  renderLoadingState,
  renderSkeletonRows,
  safeCopy,
  safeGetStorage,
  safeSetStorage,
  setButtonBusy,
  showToast,
  statusPillClass,
  syncTabsScrollMask,
} from "./utils.js";
import { consoleWs } from "./ws-client.js";

const TERMINAL_STATUSES = new Set(["completed", "failed", "cancelled"]);
const MAX_SCHEDULE_AHEAD_MS = 6 * 24 * 60 * 60 * 1000;
export const REMOTE_AGENT_TAB_ID = "__agent__";
const CHAT_VISIBLE_PAGE_SIZE = 50;
const CHAT_HISTORY_PAGE_SIZE = 40;
const CHAT_MAX_DOM_MESSAGES = 80;
const CHAT_MAX_WINDOW_MESSAGES = 120;
const CHAT_FOLLOW_THRESHOLD_PX = 80;
const CHAT_HYDRATED_CACHE_MAX = 30;
const INCREMENTAL_SYNC_DEBOUNCE_MS = 1800;
const MAX_INCREMENTAL_SYNC_PAGES = 5;
const STREAM_RESYNC_MIN_INTERVAL_MS = 150;
const FLEET_COLLAPSED_STORAGE_KEY = "df.console.remoteFleetCollapsed";

export function makeConvTopic(clientId, convId) {
  return `conv:${encodeURIComponent(String(clientId || "").trim())}:${encodeURIComponent(String(convId || "").trim())}`;
}

let untrapTasksDrawer = null;
let fleetSyncTimer = null;
let unbindMobileFleetDismiss = null;

function releaseTasksDrawerTrap() {
  if (untrapTasksDrawer) {
    try {
      untrapTasksDrawer();
    } catch {
      // ignore
    }
    untrapTasksDrawer = null;
  }
}

function releaseMobileFleetDismiss() {
  if (unbindMobileFleetDismiss) {
    try {
      unbindMobileFleetDismiss();
    } catch {
      // ignore
    }
    unbindMobileFleetDismiss = null;
  }
}

function renderSubTabLabelMarkup(fullLabel, shortLabel, count = null) {
  const hasCount = count !== null && count !== undefined;
  return `<span class="df-tab-label-full">${esc(fullLabel)}</span><span class="df-tab-label-short">${esc(shortLabel)}</span>${hasCount ? `<span class="df-tab-count"> (${esc(String(count))})</span>` : ""}`;
}

function getPromptPlaceholder(activeRunning) {
  const isNarrow =
    typeof window !== "undefined" && Number(window.innerWidth) > 0 && window.innerWidth <= 640;
  if (activeRunning && !state.scheduleAt) {
    return t(
      isNarrow ? "remote.promptRunningPlaceholderMobile" : "remote.promptRunningPlaceholder",
    );
  }
  return t(isNarrow ? "remote.promptPlaceholderMobile" : "remote.promptPlaceholder");
}

const state = {
  selectedClientId: null,
  lastRenderedClientId: null,
  prevSelectedOnline: null,
  prevSupportsDirect: null,
  fleetCollapsed: safeGetStorage(FLEET_COLLAPSED_STORAGE_KEY) === "1",
  mobileFleetOpen: false,
  offlineRailOpen: null,
  agentsFilter: "all", // all | online | offline | archived
  expandedAgentTabs: new Set(),
  a2aGuideOpen: null,
  a2aGuideClientId: "",
  a2aGuideUrl: "",
  a2aGuideContextId: "",
  a2aGuidePrompt: "",
  subTab: "agent", // agent | tabs | convs | trajectories
  action: "agent.run",
  tabId: "",
  tabModeExplicit: false,
  tabAutoBound: false,
  contextInherit: false,
  convMode: "new",
  convIdInput: "",
  convLabel: "",
  convIdEntryOpen: false,
  openUrl: "",
  scheduleAt: "",
  scheduleOpen: false,
  recentTasksOpen: false,
  prompt: "",
  parentTaskId: "",
  parentTaskSummary: "",
  // Direct Agent Chat multi-turn workspace state (scoped per selected client)
  chatConvId: "",
  chatMessages: [],
  chatTotalMessages: 0,
  chatStartIndex: 0,
  chatEndIndex: 0,
  chatNextBeforeIndex: null,
  chatNextAfterIndex: null,
  chatHasMore: false,
  chatHasNewer: false,
  chatRevision: 0,
  chatActiveStartSeq: 0,
  chatMode: "summary",
  chatFilter: "all", // all | errors | compactions
  chatJumpInput: "",
  chatTruncated: false,
  chatLoading: false,
  chatLoadingEarlier: false,
  chatLoadingNewer: false,
  chatHistoryError: null, // null | { notFound: boolean, message: string }
  chatEarlierError: null,
  chatReqSeq: 0,
  chatEarlierReqSeq: 0,
  chatShowAllHistory: false,
  chatPrependAnchor: null,
  chatJumpTargetIndex: null,
  chatFollowTail: true,
  chatFollowPausedByUser: false,
  chatUnreadNewCount: 0,
  chatHydratedMessages: new Map(), // messageId -> { message, toolResults, truncated }
  chatHydratingMessageIds: new Set(),
  chatExpandedCompactionIds: new Set(),
  chatIncrementalSyncTimer: null,
  chatIncrementalSyncInFlight: false,
  chatIncrementalSyncDirty: false,
  chatIncrementalSyncOverlap: false,
  chatLocalTurns: [], // [{ taskId, prompt, reply, error, reasoning, steps, status, createdAt }]
  // Session-scoped live channel + Live Run Dock state (P1)
  convLiveTopic: "",
  convLiveUnsub: null,
  convLiveClientId: "",
  convLiveConvId: "",
  convLiveRun: null,
  convLiveDockPreviewOpen: false,
  convLiveDockClock: null,
  convLiveVisibilityListenerBound: false,
  streamLastSeq: 0,
  streamTruncatedLeading: false,
  streamTransport: "none", // none | ws | sse
  streamGapPending: false,
  streamNeedsAuthoritativeSnapshot: false,
  streamLastResyncAt: 0,
  streamResyncTimer: null,
  streamResyncPendingForce: false,
  streamGlobalTerminalTimer: null,
  pendingConvHistoryLoad: false,
  pendingPromptFocus: false,
  convPickerOpen: false,
  convPickerIndex: 0,
  targetPickerOpen: false,
  targetPickerTrigger: "chip", // "chip" | "at"
  targetPickerIndex: 0,
  queueBySession: new Map(), // sessionKey -> { items: [{ id, text, createdAt }], paused: boolean }
  draftSaveTimer: null,
  convsFetchedForClient: null,
  dispatchingByClient: new Set(),
  activeTask: null,
  activeTaskOnTerminal: null,
  activeTaskTerminalHandledId: null,
  stopConfirmTaskId: null,
  cancellingTaskId: null,
  wsTasksRefreshTimer: null,
  streamText: "",
  streamTextMessageId: "",
  streamReasoning: "",
  streamReasoningMessageId: "",
  streamSteps: [], // [{ id, kind, name, detail, argsPreview, resultPreview, status, startedAt, finishedAt }]
  streamTraceOpen: false,
  streamEvents: [],
  streamStatus: "closed", // live | reconnecting | disconnected | closed
  streamStartedAt: 0,
  streamEndedAt: 0,
  streamClock: null,
  streamRetryTimer: null,
  streamRetryCount: 0,
  streamRetryExhausted: false,
  streamReconcilingTaskId: null,
  streamSessionSeq: 0,
  streamTaskId: null,
  streamBufferTaskId: null,
  eventSource: null,
  wsTaskUnsub: null,
  wsStatusUnsub: null,
  streamRaf: null,
  wsTaskSeq: 0,
  wsRecentTasks: new Map(),
  taskClient: "",
  taskQuery: "",
  tasks: [],
  offset: 0,
  taskTotal: 0,
  summary: {},
  tasksLoaded: false,
  tasksLoading: false,
  tasksPendingReload: false,
  tasksReqSeq: 0,
  tasksError: null,
  taskSourceFilter: "all", // all | a2a | remote
  taskStateFilter: "all", // all | attention | scheduled | active
  remoteTaskScope: "device", // device | all (used in remote view)
  inspectedTaskId: null,
  // Fast Path state (scoped per selected client)
  openTabUrl: "",
  screenshotDataUrl: null,
  screenshotMeta: "",
  screenshotJustCreated: false,
  streamJustCreated: false,
  fastPathOutputTitle: "",
  fastPathOutputText: null, // null = hidden; string (including "") = shown
  evalTabId: null,
  evalExpr: "document.title",
  fastPathBusyByClient: new Map(), // clientId -> busyKey string
  lastTabsSig: "",
  tabsRenderDeferred: false,
  // Conversations state
  convs: [],
  convsLoading: false,
  convsListReqSeq: 0,
  convsError: null,
  selectedConvId: null,
  convDetail: null,
  convDetailLoading: false,
  convDetailError: null,
  convReqSeq: 0,
  lastContainer: null,
  lastCtx: null,
};

function resetChatHistoryPagination() {
  state.chatMessages = [];
  state.chatTotalMessages = 0;
  state.chatStartIndex = 0;
  state.chatEndIndex = 0;
  state.chatNextBeforeIndex = null;
  state.chatNextAfterIndex = null;
  state.chatHasMore = false;
  state.chatHasNewer = false;
  state.chatRevision = 0;
  state.chatActiveStartSeq = 0;
  state.chatFilter = "all";
  state.chatJumpInput = "";
  state.chatTruncated = false;
  state.chatLoadingEarlier = false;
  state.chatLoadingNewer = false;
  state.chatEarlierError = null;
  state.chatEarlierReqSeq += 1;
  state.chatShowAllHistory = false;
  state.chatPrependAnchor = null;
  state.chatJumpTargetIndex = null;
  state.chatFollowTail = true;
  state.chatFollowPausedByUser = false;
  state.chatUnreadNewCount = 0;
  state.chatHydratedMessages.clear();
  state.chatHydratingMessageIds.clear();
  state.chatExpandedCompactionIds.clear();
  if (state.chatIncrementalSyncTimer) {
    clearTimeout(state.chatIncrementalSyncTimer);
    state.chatIncrementalSyncTimer = null;
  }
  state.chatIncrementalSyncInFlight = false;
  state.chatIncrementalSyncDirty = false;
  state.chatIncrementalSyncOverlap = false;
}

function clearPerClientState() {
  closeConvLiveChannel();
  state.action = "agent.run";
  state.tabId = "";
  state.tabModeExplicit = false;
  state.tabAutoBound = false;
  state.contextInherit = false;
  state.convMode = "new";
  state.convIdInput = "";
  state.convLabel = "";
  state.convIdEntryOpen = false;
  state.convLiveDockPreviewOpen = false;
  state.scheduleOpen = false;
  state.parentTaskId = "";
  state.parentTaskSummary = "";
  state.chatConvId = "";
  resetChatHistoryPagination();
  state.chatLoading = false;
  state.chatHistoryError = null;
  state.chatReqSeq += 1;
  state.chatLocalTurns = [];
  state.pendingConvHistoryLoad = false;
  state.pendingPromptFocus = false;
  state.convPickerOpen = false;
  state.convPickerIndex = 0;
  state.targetPickerOpen = false;
  state.targetPickerTrigger = "chip";
  state.targetPickerIndex = 0;
  state.stopConfirmTaskId = null;
  state.cancellingTaskId = null;
  state.convsFetchedForClient = null;
  state.prevSupportsDirect = null;
  state.openTabUrl = "";
  state.screenshotDataUrl = null;
  state.screenshotMeta = "";
  state.screenshotJustCreated = false;
  state.fastPathOutputTitle = "";
  state.fastPathOutputText = null;
  state.evalTabId = null;
  state.tabsRenderDeferred = false;
  state.convs = [];
  state.convsLoading = false;
  state.convsListReqSeq += 1;
  state.convsError = null;
  state.selectedConvId = null;
  state.convDetail = null;
  state.convDetailLoading = false;
  state.convDetailError = null;
  state.convReqSeq += 1;
}

export function resetRemoteState() {
  closeRemoteStream();
  closeConvLiveChannel();
  clearRemoteStreamBuffer();
  state.activeTask = null;
  if (state.wsTasksRefreshTimer) {
    clearTimeout(state.wsTasksRefreshTimer);
    state.wsTasksRefreshTimer = null;
  }
  state.wsTaskSeq = 0;
  state.wsRecentTasks.clear();
  state.stopConfirmTaskId = null;
  state.cancellingTaskId = null;
  clearPerClientState();
  state.selectedClientId = null;
  state.lastRenderedClientId = null;
  state.prevSelectedOnline = null;
  state.prevSupportsDirect = null;
  state.offlineRailOpen = null;
  state.agentsFilter = "all";
  state.expandedAgentTabs.clear();
  state.a2aGuideOpen = null;
  state.a2aGuideClientId = "";
  state.a2aGuideUrl = "";
  state.a2aGuideContextId = "";
  state.a2aGuidePrompt = "";
  state.subTab = "agent";
  state.action = "agent.run";
  state.convMode = "new";
  state.convIdInput = "";
  state.convLabel = "";
  state.convIdEntryOpen = false;
  state.convLiveDockPreviewOpen = false;
  state.tabModeExplicit = false;
  state.tabAutoBound = false;
  state.contextInherit = false;
  state.convPickerOpen = false;
  state.convPickerIndex = 0;
  state.openUrl = "";
  state.scheduleAt = "";
  state.scheduleOpen = false;
  state.recentTasksOpen = false;
  state.mobileFleetOpen = false;
  releaseTasksDrawerTrap();
  releaseMobileFleetDismiss();
  if (fleetSyncTimer) {
    clearTimeout(fleetSyncTimer);
    fleetSyncTimer = null;
  }
  state.fleetCollapsed = safeGetStorage(FLEET_COLLAPSED_STORAGE_KEY) === "1";
  state.prompt = "";
  state.parentTaskId = "";
  state.parentTaskSummary = "";
  state.dispatchingByClient.clear();
  state.activeTask = null;
  state.streamText = "";
  state.streamTextMessageId = "";
  state.streamReasoning = "";
  state.streamReasoningMessageId = "";
  state.streamSteps = [];
  state.streamTraceOpen = false;
  state.streamEvents = [];
  state.queueBySession.clear();
  if (state.draftSaveTimer) {
    clearTimeout(state.draftSaveTimer);
    state.draftSaveTimer = null;
  }
  state.streamStartedAt = 0;
  state.streamEndedAt = 0;
  state.taskClient = "";
  state.taskQuery = "";
  state.tasks = [];
  state.offset = 0;
  state.taskTotal = 0;
  state.summary = {};
  state.tasksLoaded = false;
  state.tasksLoading = false;
  state.tasksPendingReload = false;
  state.tasksReqSeq += 1;
  state.tasksError = null;
  state.taskSourceFilter = "all";
  state.taskStateFilter = "all";
  state.remoteTaskScope = "device";
  state.inspectedTaskId = null;
  state.evalExpr = "document.title";
  state.fastPathBusyByClient.clear();
  state.lastTabsSig = "";
  state.tabsRenderDeferred = false;
}

function draftStorageKey(clientId, convId) {
  return `df.console.draft:${clientId || "_"}:${convId || "__new__"}`;
}

function loadSessionDraft(clientId, convId) {
  if (!clientId) return "";
  const raw = safeGetStorage(draftStorageKey(clientId, convId));
  return typeof raw === "string" ? raw : "";
}

function persistSessionDraft(clientId, convId, text) {
  if (!clientId) return;
  const key = draftStorageKey(clientId, convId);
  const value = String(text || "");
  if (!value) {
    try {
      window.localStorage?.removeItem?.(key);
    } catch {
      safeSetStorage(key, "");
    }
    return;
  }
  safeSetStorage(key, value.slice(0, 20000));
}

function scheduleDraftSave(clientId, convId, text) {
  if (state.draftSaveTimer) clearTimeout(state.draftSaveTimer);
  state.draftSaveTimer = setTimeout(() => {
    state.draftSaveTimer = null;
    persistSessionDraft(clientId, convId, text);
  }, 200);
}

function flushActiveDraft() {
  if (state.draftSaveTimer) {
    clearTimeout(state.draftSaveTimer);
    state.draftSaveTimer = null;
  }
  if (state.selectedClientId) {
    persistSessionDraft(state.selectedClientId, getSelectedRemoteConvId(), state.prompt);
  }
}

function sessionQueueKey(clientId, convId) {
  return `${clientId || "_"}:${convId || "__new__"}`;
}

function getSessionQueue(clientId, convId) {
  const key = sessionQueueKey(clientId, convId);
  let entry = state.queueBySession.get(key);
  if (!entry) {
    entry = { items: [], paused: false };
    state.queueBySession.set(key, entry);
  }
  return entry;
}

export function getSelectedRemoteConvId() {
  return state.chatConvId || (state.convMode === "id" ? state.convIdInput.trim() : "");
}

export function selectRemoteConversation(convId, title = "", opts = {}) {
  const cleanId = String(convId || "").trim();
  if (!cleanId) return;
  flushActiveDraft();
  state.subTab = "agent";
  state.action = "agent.run";
  state.convMode = "id";
  state.convIdInput = cleanId;
  state.convLabel = String(title || "").trim();
  state.convIdEntryOpen = false;
  state.contextInherit = true;
  state.tabModeExplicit = false;
  state.chatConvId = cleanId;
  resetChatHistoryPagination();
  state.chatLocalTurns = [];
  state.chatHistoryError = null;
  state.pendingConvHistoryLoad = true;
  state.pendingPromptFocus = Boolean(opts.focusPrompt);
  state.convPickerOpen = false;
  state.convPickerIndex = 0;
  state.targetPickerOpen = false;
  state.stopConfirmTaskId = null;
  if (state.activeTask && state.activeTask.resolvedConvId !== cleanId) {
    closeRemoteStream();
    clearRemoteStreamBuffer();
    state.activeTask = null;
  }
  state.prompt = loadSessionDraft(state.selectedClientId, cleanId);
}

export function selectRemoteClient(clientId) {
  const next = clientId || null;
  if (state.selectedClientId !== next) {
    flushActiveDraft();
    state.selectedClientId = next;
    state.prevSelectedOnline = null;
    clearPerClientState();
    state.prompt = loadSessionDraft(next, "");
  }
}

export function doesTaskBelongToClient(task, clientId) {
  if (!task || !clientId) return false;
  const ownerId = task.resolvedClientId || task.target?.clientId || "";
  return ownerId === clientId;
}

export function clientSupportsDirectChat(client) {
  return Boolean(
    client && Array.isArray(client.capabilities) && client.capabilities.includes("direct-chat"),
  );
}

export function resolveDefaultComposerTarget(client) {
  return client?.online && clientSupportsDirectChat(client) ? REMOTE_AGENT_TAB_ID : "";
}

export function resolveComposerMode(client, action = state.action, tabId = state.tabId) {
  if (action === "tab.open_run") return "open_url";
  if (tabId === REMOTE_AGENT_TAB_ID && client?.online && clientSupportsDirectChat(client)) {
    return "direct";
  }
  return "tab";
}

export function isContextInheritAvailable(convMode = state.convMode) {
  return convMode === "last" || convMode === "id";
}

export function isContextInheritActive(
  action = state.action,
  convMode = state.convMode,
  contextInherit = state.contextInherit,
) {
  return Boolean(
    contextInherit && action !== "tab.open_run" && isContextInheritAvailable(convMode),
  );
}

export function resolveEffectiveDispatchTabId(client, opts = {}) {
  const effectiveAction = opts.effectiveAction ?? state.action;
  if (effectiveAction === "tab.open_run") return "";
  const convMode = opts.convMode ?? state.convMode;
  const convId = String(
    opts.convId ?? (state.chatConvId || (convMode === "id" ? state.convIdInput.trim() : "")),
  ).trim();
  const contextInherit = opts.contextInherit ?? state.contextInherit;
  const tabId = String(opts.tabId ?? state.tabId ?? "");
  if (!isContextInheritActive(effectiveAction, convMode, contextInherit)) {
    return tabId;
  }
  const tabs = Array.isArray(client?.tabs) ? client.tabs : [];
  if (convMode === "id") {
    if (convId) {
      const matched = resolveUniqueTabForConversation(client, convId);
      if (matched.tabId) return matched.tabId;
    }
    if (tabId === REMOTE_AGENT_TAB_ID && client?.online && clientSupportsDirectChat(client)) {
      return REMOTE_AGENT_TAB_ID;
    }
    if (tabId && tabs.some((tb) => String(tb.tabId) === tabId)) {
      return tabId;
    }
    return resolveDefaultComposerTarget(client);
  }
  // convMode === "last": continue the remote client's current active tab/conversation without
  // overriding its bound tab; fall back to __agent__ only when no browser tab is open.
  if (client?.online && tabs.length > 0) {
    return "";
  }
  return resolveDefaultComposerTarget(client);
}

export function describeAgentChatEmptyState(client, mode) {
  const isOnline = Boolean(client?.online);
  const supportsDirect = clientSupportsDirectChat(client);
  if (!isOnline) {
    return {
      title: t("remote.chatOfflineEmptyTitle"),
      hint: t("remote.chatOfflineEmptyHint"),
      isLegacy: false,
    };
  }
  if (!supportsDirect) {
    if (mode === "open_url") {
      return {
        title: t("remote.chatOpenUrlEmptyTitle"),
        hint: t("remote.chatOpenUrlEmptyHint"),
        isLegacy: true,
      };
    }
    return {
      title: t("remote.chatLegacyTitle"),
      hint: t("remote.chatLegacyHint"),
      isLegacy: true,
    };
  }
  if (mode === "open_url") {
    return {
      title: t("remote.chatOpenUrlEmptyTitle"),
      hint: t("remote.chatOpenUrlEmptyHint"),
      isLegacy: false,
    };
  }
  if (mode === "tab") {
    return {
      title: t("remote.chatTabEmptyTitle"),
      hint: t("remote.chatTabEmptyHint"),
      isLegacy: false,
    };
  }
  return {
    title: t("remote.chatEmptyTitle"),
    hint: t("remote.chatEmptyHint"),
    isLegacy: false,
  };
}

function truncateLabel(text, maxLen = 40) {
  const s = String(text || "")
    .replace(/\s+/g, " ")
    .trim();
  if (s.length <= maxLen) return s;
  return `${s.slice(0, Math.max(1, maxLen - 1))}…`;
}

export function collectClientConversations(client, loadedConvs = []) {
  const byId = new Map();
  const upsert = (id, title, updatedAt) => {
    const cleanId = String(id || "").trim();
    if (!cleanId) return;
    const cleanTitle = String(title || "").trim();
    const ts = Number(updatedAt || 0);
    const existing = byId.get(cleanId);
    if (!existing) {
      byId.set(cleanId, {
        id: cleanId,
        title: cleanTitle && cleanTitle !== cleanId ? cleanTitle : "",
        updatedAt: Number.isFinite(ts) ? ts : 0,
      });
      return;
    }
    if (!existing.title && cleanTitle && cleanTitle !== cleanId) {
      existing.title = cleanTitle;
    }
    if (Number.isFinite(ts) && ts > existing.updatedAt) {
      existing.updatedAt = ts;
    }
  };

  for (const cv of Array.isArray(loadedConvs) ? loadedConvs : []) {
    if (cv && typeof cv === "object") {
      upsert(cv.id, cv.title, cv.updatedAt);
    }
  }
  for (const tab of Array.isArray(client?.tabs) ? client.tabs : []) {
    if (!tab || typeof tab !== "object") continue;
    if (Array.isArray(tab.recentConversations)) {
      for (const rc of tab.recentConversations) {
        if (rc && typeof rc === "object") {
          upsert(rc.id, rc.title, rc.updatedAt);
        }
      }
    }
    if (tab.activeConvId) {
      upsert(tab.activeConvId, "", 0);
    }
  }

  return Array.from(byId.values()).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
}

export function resolveConversationTitle(
  convId,
  client,
  loadedConvs = [],
  trajectories = [],
  explicitLabel = "",
) {
  const cleanId = String(convId || "").trim();
  if (!cleanId) return "";
  const direct = String(explicitLabel || "").trim();
  if (direct && direct !== cleanId) return direct;
  const known = collectClientConversations(client, loadedConvs);
  const matched = known.find((cv) => cv.id === cleanId);
  if (matched?.title) return matched.title;
  const traj = (Array.isArray(trajectories) ? trajectories : []).find(
    (item) => item && item.conversationId === cleanId && item.title,
  );
  return traj?.title ? String(traj.title).trim() : "";
}

export function resolveUniqueTabForConversation(client, convId) {
  const cleanId = String(convId || "").trim();
  if (!cleanId) return { tabId: "", autoBound: false };
  const tabs = Array.isArray(client?.tabs) ? client.tabs : [];
  const matches = tabs.filter((tab) => tab && tab.activeConvId === cleanId);
  if (matches.length === 1 && matches[0].tabId != null) {
    return { tabId: String(matches[0].tabId), autoBound: true };
  }
  return { tabId: "", autoBound: false };
}

export function buildFollowUpContext(task, targetClient, loadedConvs = [], trajectories = []) {
  const parentTaskId = String(task?.taskId || "");
  const parentTaskSummary = String(task?.input?.text || "").trim();
  const resolvedConvId = String(task?.resolvedConvId || "").trim();
  const convMode = resolvedConvId ? "id" : "last";
  const convIdInput = resolvedConvId;
  const convLabel = resolvedConvId
    ? resolveConversationTitle(resolvedConvId, targetClient, loadedConvs, trajectories)
    : "";

  const tabs = Array.isArray(targetClient?.tabs) ? targetClient.tabs : [];
  let tabId = "";
  let tabAutoBound = false;
  if (task?.resolvedTabId === REMOTE_AGENT_TAB_ID && clientSupportsDirectChat(targetClient)) {
    tabId = REMOTE_AGENT_TAB_ID;
    tabAutoBound = false;
  } else if (
    task?.resolvedTabId != null &&
    tabs.some((tb) => String(tb.tabId) === String(task.resolvedTabId))
  ) {
    tabId = String(task.resolvedTabId);
    tabAutoBound = true;
  } else if (resolvedConvId) {
    const matched = resolveUniqueTabForConversation(targetClient, resolvedConvId);
    tabId = matched.tabId;
    tabAutoBound = matched.autoBound;
  }

  return {
    parentTaskId,
    parentTaskSummary,
    convMode,
    convIdInput,
    convLabel,
    tabId,
    tabAutoBound,
  };
}

export function computeTaskListFilterState({
  view,
  selectedClientId,
  taskClient,
  taskQuery,
  taskSourceFilter,
  taskStateFilter,
}) {
  const showDeviceScope =
    view === "remote" && Boolean(selectedClientId) && !String(selectedClientId).startsWith("name:");
  const hasUserFilter = Boolean(
    taskClient ||
      taskQuery ||
      (taskSourceFilter && taskSourceFilter !== "all") ||
      (taskStateFilter && taskStateFilter !== "all"),
  );
  return { showDeviceScope, hasUserFilter };
}

export function formatConversationRole(role) {
  const r = String(role || "").toLowerCase();
  if (r === "user") return t("remote.roleUser");
  if (r === "assistant") return t("remote.roleAssistant");
  if (r === "tool") return t("remote.roleTool");
  if (r === "system") return t("remote.roleSystem");
  return role || "msg";
}

function shortClientId(id) {
  const s = String(id || "");
  if (s.startsWith("name:")) return s.slice(5);
  if (s.length <= 16) return s;
  return `${s.slice(0, 6)}…${s.slice(-4)}`;
}

function formatClientLabel(client, allClients) {
  const baseName = (client?.clientName || "").trim();
  if (!baseName) return shortClientId(client?.clientId || "");
  const dupCount = (allClients || []).filter(
    (other) => (other?.clientName || "").trim() === baseName,
  ).length;
  if (dupCount > 1 && client?.clientId && !client.synthetic) {
    const suffix = client.clientId.slice(-4);
    return `${baseName} · #${suffix}`;
  }
  return baseName;
}

function isUniqueRealClientName(clientName, allClients) {
  if (!clientName) return false;
  let count = 0;
  for (const c of allClients || []) {
    if (!c.synthetic && c.clientName === clientName) count += 1;
  }
  return count === 1;
}

function getClientTrajectories(client, trajectories, allClients) {
  if (!client || !Array.isArray(trajectories)) return [];
  const uniqueName = !client.synthetic && isUniqueRealClientName(client.clientName, allClients);
  return trajectories.filter((item) => {
    if (!item || typeof item !== "object") return false;
    if (client.synthetic) {
      return Boolean(client.clientName && item.clientName === client.clientName);
    }
    if (item.clientId === client.clientId) return true;
    if (!item.clientId && uniqueName && item.clientName === client.clientName) return true;
    return false;
  });
}

function renderOfflineBanner(client, locale) {
  const isSynthetic = Boolean(client.synthetic);
  const lastTs = client.lastDisconnectedAt || client.lastSeenAt || client.updatedAt;
  const metaParts = [
    lastTs ? `${t("fleet.lastSeen")} ${formatRelativeTime(lastTs, locale)}` : "",
    client.extensionVersion ? `v${client.extensionVersion}` : "",
    client.platform || "",
  ].filter(Boolean);
  return `
    <div class="df-offline-banner ${isSynthetic ? "" : "is-amber"}" role="status">
      <span class="df-offline-banner-icon">${icon("alert")}</span>
      <div class="df-offline-banner-main">
        <div class="df-offline-banner-title">
          <span>${esc(t("remote.offlineBannerTitle"))}</span>
          ${isSynthetic ? `<span class="df-pill">${esc(t("fleet.syntheticBadge"))}</span>` : ""}
          ${metaParts.length > 0 ? `<span class="muted mono" style="font-size:11px;font-weight:400">${esc(metaParts.join(" · "))}</span>` : ""}
        </div>
        <div class="df-offline-banner-desc">${esc(isSynthetic ? t("remote.syntheticOfflineHint") : t("remote.offlineBannerHint"))}</div>
      </div>
    </div>
  `;
}

function renderOfflineLiveUnavailable(client, locale) {
  return `
    ${renderOfflineBanner(client, locale)}
    ${renderEmptyState({
      iconName: "remote",
      title: t("remote.offlineBannerTitle"),
      hint: t("remote.offlineLiveDisabled"),
      actionHtml: `
        <button type="button" class="df-btn df-btn-sm df-btn-accent-subtle" data-switch-subtab="trajectories">${esc(t("remote.tabTraj"))}</button>
        <button type="button" class="df-btn df-btn-sm" data-switch-subtab="agent">${esc(t("remote.tabAgent"))}</button>
      `,
    })}
  `;
}

function renderClientTrajectoriesSubTab(client, ctx, locale) {
  const clientTrajs = getClientTrajectories(client, ctx.trajectories || [], ctx.clients || []);
  return `
    ${!client.online ? renderOfflineBanner(client, locale) : ""}
    <div class="df-card df-card-tight">
      <div class="df-card-header">
        <div class="df-card-title">
          ${icon("trajectories")}
          <span>${esc(t("remote.tabTraj"))}</span>
          <span class="df-nav-badge">${clientTrajs.length}</span>
        </div>
        <button type="button" class="df-btn df-btn-ghost df-btn-sm" id="rc-open-all-traj">
          ${esc(t("remote.openAllTraj"))} →
        </button>
      </div>
      ${
        clientTrajs.length === 0
          ? renderEmptyState({
              iconName: "trajectories",
              title: t("remote.noClientTraj"),
              compact: true,
            })
          : `<div class="df-list">
              ${clientTrajs
                .slice(0, 50)
                .map((item) => {
                  const warmPct =
                    typeof item.warmCacheHitRatio === "number"
                      ? `${Math.round(item.warmCacheHitRatio * 100)}%`
                      : typeof item.avgCacheHitRatio === "number"
                        ? `${Math.round(item.avgCacheHitRatio * 100)}%`
                        : "";
                  return `
                    <div class="df-row is-clickable" role="button" tabindex="0" data-open-client-traj-id="${esc(item.id)}">
                      <div class="df-row-main">
                        <div class="df-row-title">
                          <span class="df-pill ${statusPillClass(item.outcome)}">${esc(formatOutcomeLabel(item.outcome))}</span>
                          <span class="truncate" title="${esc(item.title || item.id)}">${esc(item.title || item.id)}</span>
                          ${
                            typeof item.turnCount === "number" && item.turnCount > 1
                              ? `<span class="df-pill ${item.turnCount >= 50 ? "df-pill-accent" : ""} df-run-count">${formatNumber(item.turnCount)} ${locale === "zh-CN" ? "轮" : "turns"}</span>`
                              : ""
                          }
                        </div>
                        <div class="df-row-meta">
                          <span>${esc(item.origin || "—")}</span>
                          ${item.model ? `<span class="mono">${esc(item.model)}</span>` : ""}
                          ${item.toolCalls > 0 ? `<span class="mono">${formatNumber(item.toolCalls)} ${esc(t("traj.toolsShort"))}</span>` : ""}
                          ${item.durationMs ? `<span class="mono">${esc(formatDuration(item.durationMs))}</span>` : ""}
                          ${item.totalTokens ? `<span>${formatNumber(item.totalTokens)} ${esc(t("overview.tokUnit"))}</span>` : ""}
                          ${warmPct ? `<span class="mono">${esc(t("traj.cacheHit"))} ${esc(warmPct)}</span>` : ""}
                          <span>${esc(formatRelativeTime(item.receivedAt, locale))}</span>
                        </div>
                      </div>
                      <div class="df-row-right">
                        ${
                          item.hasIssues
                            ? `<span class="df-pill df-pill-amber">${(item.signals || []).length || 1} ${esc(t("overview.sigPill"))}</span>`
                            : ""
                        }
                      </div>
                    </div>`;
                })
                .join("")}
            </div>`
      }
    </div>
  `;
}

function bindClientTrajectoriesSubTab(container, client, ctx) {
  container.querySelector("#rc-open-all-traj")?.addEventListener("click", () => {
    const liveCtx = state.lastCtx || ctx;
    liveCtx.navigate("trajectories", { client: client.clientId });
  });
  container.querySelectorAll("[data-open-client-traj-id]").forEach((row) => {
    const open = () => {
      const id = row.getAttribute("data-open-client-traj-id");
      if (!id) return;
      (state.lastCtx || ctx).navigate("trajectories", { trajectoryId: id });
    };
    row.addEventListener("click", open);
    row.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        open();
      }
    });
  });
}

export function getSelectedRemoteClientId() {
  return state.selectedClientId;
}

function hasActiveRemoteStream(taskId = null) {
  if (!(state.eventSource || state.wsTaskUnsub)) return false;
  if (taskId) return state.streamTaskId === taskId;
  return true;
}

function hasPendingOrActiveRemoteStream(taskId) {
  if (!taskId) return hasActiveRemoteStream();
  if (hasActiveRemoteStream(taskId)) return true;
  return Boolean(
    (state.streamRetryTimer && state.streamBufferTaskId === taskId) ||
      state.streamReconcilingTaskId === taskId ||
      (state.streamRetryExhausted && state.streamBufferTaskId === taskId),
  );
}

function isPrimaryStreamTask(task) {
  if (!task || typeof task !== "object") return false;
  return task.action !== "agent.steer";
}

function observedTaskPriority(status) {
  switch (status) {
    case "running":
    case "cancel_requested":
      return 4;
    case "dispatched":
    case "opening":
      return 3;
    case "claimed":
      return 2;
    case "queued":
      return 1;
    default:
      return 0;
  }
}

function shouldAdoptObservedTask(currentTask, incomingTask) {
  if (!incomingTask?.taskId || !isTaskActive(incomingTask)) return false;
  if (!isPrimaryStreamTask(incomingTask)) return false;
  if (!currentTask || !isTaskActive(currentTask) || currentTask.taskId === incomingTask.taskId) {
    return true;
  }
  // Never allow a lower-priority queued/claimed task to hijack an already-running primary task.
  return observedTaskPriority(incomingTask.status) >= observedTaskPriority(currentTask.status);
}

function clearRemoteStreamBuffer() {
  state.streamBufferTaskId = null;
  state.streamRetryCount = 0;
  state.streamRetryExhausted = false;
  state.streamReconcilingTaskId = null;
  state.activeTaskOnTerminal = null;
  state.activeTaskTerminalHandledId = null;
  state.streamText = "";
  state.streamTextMessageId = "";
  state.streamReasoning = "";
  state.streamReasoningMessageId = "";
  state.streamSteps = [];
  state.streamTraceOpen = false;
  state.streamEvents = [];
  state.streamStartedAt = 0;
  state.streamEndedAt = 0;
  state.streamLastSeq = 0;
  state.streamTruncatedLeading = false;
  state.streamTransport = "none";
  state.streamGapPending = false;
  state.streamNeedsAuthoritativeSnapshot = false;
  state.streamLastResyncAt = 0;
  state.streamResyncPendingForce = false;
  if (state.streamResyncTimer) {
    clearTimeout(state.streamResyncTimer);
    state.streamResyncTimer = null;
  }
  if (state.streamGlobalTerminalTimer) {
    clearTimeout(state.streamGlobalTerminalTimer);
    state.streamGlobalTerminalTimer = null;
  }
}

export function closeRemoteStream() {
  state.streamSessionSeq += 1;
  state.streamReconcilingTaskId = null;
  state.streamRetryExhausted = false;
  if (state.streamResyncTimer) {
    clearTimeout(state.streamResyncTimer);
    state.streamResyncTimer = null;
  }
  state.streamResyncPendingForce = false;
  if (state.streamGlobalTerminalTimer) {
    clearTimeout(state.streamGlobalTerminalTimer);
    state.streamGlobalTerminalTimer = null;
  }
  if (state.streamRaf) {
    cancelAnimationFrame(state.streamRaf);
    state.streamRaf = null;
  }
  if (state.streamClock) {
    clearInterval(state.streamClock);
    state.streamClock = null;
  }
  if (state.streamRetryTimer) {
    clearTimeout(state.streamRetryTimer);
    state.streamRetryTimer = null;
  }
  if (state.eventSource) {
    try {
      state.eventSource.close();
    } catch {
      // ignore
    }
    state.eventSource = null;
  }
  if (state.wsTaskUnsub) {
    try {
      state.wsTaskUnsub();
    } catch {
      // ignore
    }
    state.wsTaskUnsub = null;
  }
  if (state.wsStatusUnsub) {
    try {
      state.wsStatusUnsub();
    } catch {
      // ignore
    }
    state.wsStatusUnsub = null;
  }
  state.streamTaskId = null;
  state.streamTransport = "none";
  state.streamGapPending = false;
  if (state.streamStartedAt && !state.streamEndedAt) {
    state.streamEndedAt = Date.now();
  }
  state.streamStatus = "closed";
  if (!state.lastContainer?.isConnected) {
    if (state.wsTasksRefreshTimer) {
      clearTimeout(state.wsTasksRefreshTimer);
      state.wsTasksRefreshTimer = null;
    }
    releaseTasksDrawerTrap();
    state.recentTasksOpen = false;
  }
}

function getStreamElapsedMs() {
  const task = state.activeTask;
  if (task?.createdAt != null && task?.finishedAt != null) {
    const start = Number(new Date(task.createdAt).getTime());
    const end = Number(new Date(task.finishedAt).getTime());
    if (Number.isFinite(start) && Number.isFinite(end) && end >= start) {
      return end - start;
    }
  }
  if (!state.streamStartedAt) return null;
  const endTs = state.streamEndedAt || Date.now();
  return Math.max(0, endTs - state.streamStartedAt);
}

function getActiveTaskErrorText(activeTask) {
  if (!activeTask) return "";
  if (activeTask.errorEntry) return formatCapturedError(activeTask.errorEntry);
  return activeTask.error ? String(activeTask.error) : "";
}

function formatTaskResultText(result) {
  if (result == null) return "";
  if (typeof result === "string") return result;
  if (typeof result === "object" && typeof result.text === "string") return result.text;
  return prettyJson(result);
}

function getStreamReplyOnlyText(activeTask) {
  const taskResult = formatTaskResultText(activeTask?.result);
  const streamText =
    activeTask?.taskId && state.streamTaskId && state.streamTaskId !== activeTask.taskId
      ? ""
      : state.streamText;
  if (
    activeTask &&
    TERMINAL_STATUSES.has(activeTask.status) &&
    taskResult &&
    taskResult.length >= streamText.length
  ) {
    return taskResult;
  }
  return streamText || taskResult || "";
}

function getStreamCopyText(activeTask) {
  return getStreamReplyOnlyText(activeTask) || getActiveTaskErrorText(activeTask) || "";
}

function isA2aTask(task) {
  return String(task?.taskId || "").startsWith("a2a_");
}

function isTaskActive(task) {
  return Boolean(task && task.finishedAt == null && !TERMINAL_STATUSES.has(task.status));
}

function describeTaskBlock(task) {
  if (!task) return null;
  const blocked = String(task.blockedReason || "");
  const active = isTaskActive(task);
  if (task.status === "uncertain" || (active && blocked === "run:uncertain")) {
    return {
      kind: "uncertain",
      pillClass: "df-pill-red",
      label: t("remote.blockedUncertain"),
      banner: t("remote.uncertainHint"),
      isDanger: true,
    };
  }
  if (!active) return null;
  if (blocked === "run:approval") {
    return {
      kind: "approval",
      pillClass: "df-pill-amber",
      label: t("remote.blockedApproval"),
      banner: t("remote.attentionHint"),
      isDanger: false,
    };
  }
  if (blocked === "run:paused") {
    return {
      kind: "paused",
      pillClass: "df-pill-amber",
      label: t("remote.blockedPaused"),
      banner: t("remote.attentionHint"),
      isDanger: false,
    };
  }
  if (blocked.startsWith("scheduled:")) {
    const ts = Number(blocked.slice(10));
    const timeLabel = Number.isFinite(ts) && ts > 0 ? formatTime(ts) : "";
    return {
      kind: "scheduled",
      pillClass: "df-pill-accent",
      label: timeLabel
        ? `${t("remote.blockedScheduled")} · ${timeLabel}`
        : t("remote.blockedScheduled"),
      banner: timeLabel
        ? `${t("remote.scheduledFor")}: ${timeLabel}`
        : t("remote.waitingScheduled"),
      isDanger: false,
      scheduledAt: Number.isFinite(ts) && ts > 0 ? ts : null,
    };
  }
  if (blocked === "waiting_target") {
    return {
      kind: "waiting_target",
      pillClass: "df-pill-amber",
      label: t("remote.blockedWaitingTarget"),
      banner: "",
      isDanger: false,
    };
  }
  return null;
}

function isTaskAttention(task) {
  const info = describeTaskBlock(task);
  return Boolean(
    info && (info.kind === "approval" || info.kind === "paused" || info.kind === "uncertain"),
  );
}

function isTaskScheduled(task) {
  const info = describeTaskBlock(task);
  return Boolean(info && info.kind === "scheduled");
}

function filterRemoteTasks(tasks) {
  return (tasks || []).filter((task) => {
    if (state.taskSourceFilter === "a2a" && !isA2aTask(task)) return false;
    if (state.taskSourceFilter === "remote" && isA2aTask(task)) return false;
    if (state.taskStateFilter === "attention" && !isTaskAttention(task)) return false;
    if (state.taskStateFilter === "scheduled" && !isTaskScheduled(task)) return false;
    if (state.taskStateFilter === "history" && isTaskActive(task)) return false;
    if (state.taskStateFilter === "active" && !isTaskActive(task)) return false;
    return true;
  });
}

export function getStreamDisplayOutput(activeTask) {
  const activeRunning = isTaskActive(activeTask);
  const taskResult = formatTaskResultText(activeTask?.result);
  if (
    activeTask &&
    TERMINAL_STATUSES.has(activeTask.status) &&
    taskResult &&
    taskResult.length >= state.streamText.length
  ) {
    return { text: taskResult, muted: false };
  }
  if (state.streamText) return { text: state.streamText, muted: false };
  if (taskResult) return { text: taskResult, muted: false };
  if (getActiveTaskErrorText(activeTask)) {
    return { text: t("remote.noStreamOutputOnFailure"), muted: true };
  }
  if (activeTask?.status === "cancelled") {
    return { text: t("remote.noStreamOutputOnCancel"), muted: true };
  }
  if (isTaskScheduled(activeTask)) {
    return { text: t("remote.waitingScheduled"), muted: true };
  }
  if (activeRunning && state.streamStatus === "disconnected") {
    return { text: t("remote.streamDisconnected"), muted: true };
  }
  if (activeRunning && state.streamStatus !== "closed") {
    return { text: t("remote.waitingStreamOutput"), muted: true };
  }
  return {
    text: activeRunning ? t("remote.streamClosed") : t("common.noData"),
    muted: true,
  };
}

function summarizeToolArgsPreview(rawArgs) {
  if (!rawArgs) return "";
  if (typeof rawArgs === "string") return truncateLabel(rawArgs, 90);
  if (typeof rawArgs === "object" && !Array.isArray(rawArgs)) {
    for (const key of [
      "url",
      "query",
      "q",
      "path",
      "selector",
      "text",
      "command",
      "expression",
      "title",
    ]) {
      const val = rawArgs[key];
      if (typeof val === "string" && val.trim()) {
        return truncateLabel(val.trim(), 90);
      }
    }
    const entries = Object.entries(rawArgs).slice(0, 2);
    if (entries.length > 0) {
      return truncateLabel(
        entries.map(([k, v]) => `${k}=${typeof v === "string" ? v : JSON.stringify(v)}`).join(", "),
        90,
      );
    }
  }
  return "";
}

function summarizeToolResultPreview(rawResult) {
  if (rawResult == null) return "";
  if (typeof rawResult === "string") {
    const trimmed = rawResult.trim();
    if (!trimmed) return "";
    if (trimmed.startsWith("{")) {
      try {
        const parsed = JSON.parse(trimmed);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          const msg = parsed.error || parsed.message || parsed.summary || parsed.title;
          if (typeof msg === "string" && msg.trim()) return truncateLabel(msg.trim(), 120);
        }
      } catch {
        // fall through
      }
    }
    return truncateLabel(trimmed, 120);
  }
  if (typeof rawResult === "object") {
    const msg = rawResult.error || rawResult.message || rawResult.summary;
    if (typeof msg === "string" && msg.trim()) return truncateLabel(msg.trim(), 120);
  }
  return truncateLabel(prettyJson(rawResult), 120);
}

export function renderRemoteTraceHtml({
  reasoning = "",
  steps = [],
  streaming = false,
  open = false,
  elapsedMs = null,
  statusLabel = "",
} = {}) {
  const cleanReasoning = String(reasoning || "").trim();
  const normalizedSteps = Array.isArray(steps) ? steps : [];
  const toolSteps = normalizedSteps.filter((s) => s.kind === "tool");
  const hasTrace = Boolean(
    cleanReasoning || normalizedSteps.length > 0 || (streaming && statusLabel),
  );
  if (!hasTrace) return "";

  const activeTool = [...toolSteps].reverse().find((s) => s.status === "running");
  const doneTools = toolSteps.filter((s) => s.status !== "running").length;
  const errTools = toolSteps.filter((s) => s.status === "error").length;

  let summaryText = "";
  if (streaming) {
    if (activeTool) {
      const cleanToolDetail = stripRedundantToolPrefix(activeTool.name, activeTool.detail);
      summaryText = `${activeTool.name}${cleanToolDetail ? ` · ${truncateLabel(cleanToolDetail, 42)}` : ""}`;
      if (doneTools > 0) summaryText += ` (${doneTools} ${t("remote.traceStepUnit")})`;
    } else if (statusLabel) {
      summaryText = statusLabel;
    } else if (cleanReasoning) {
      summaryText = t("remote.traceThinking");
    } else {
      summaryText = t("remote.traceWorking");
    }
  } else {
    const parts = [];
    if (cleanReasoning && toolSteps.length === 0) {
      parts.push(t("remote.traceReasoningLabel"));
    } else {
      parts.push(t("remote.traceDone"));
    }
    if (toolSteps.length > 0) {
      parts.push(`${toolSteps.length} ${t("remote.traceStepUnit")}`);
    }
    if (errTools > 0) {
      parts.push(`${errTools} ${t("remote.traceToolErr")}`);
    }
    if (elapsedMs !== null && elapsedMs > 0) {
      parts.push(formatDuration(elapsedMs));
    }
    summaryText = parts.join(" · ");
  }

  const headIcon = streaming
    ? '<span class="df-inline-spinner df-trace-spinner" aria-hidden="true"></span>'
    : cleanReasoning && toolSteps.length === 0
      ? icon("brain")
      : icon("wrench");

  const stepRowsHtml = toolSteps
    .map((step) => {
      const statusCls =
        step.status === "error" ? "is-error" : step.status === "ok" ? "is-ok" : "is-running";
      const statusBadge =
        step.status === "error"
          ? `✗ ${t("remote.traceToolErr")}`
          : step.status === "ok"
            ? `✓ ${t("remote.traceToolOk")}`
            : t("remote.traceToolRunning");
      const dur =
        step.startedAt && step.finishedAt && step.finishedAt >= step.startedAt
          ? formatDuration(step.finishedAt - step.startedAt)
          : "";
      const hasRawPayload = Boolean(step.rawArgs || step.rawResult);
      const rowHead = `
        <span class="df-trace-step-dot ${statusCls}" aria-hidden="true"></span>
        <span class="df-trace-step-name mono">${esc(step.name || "tool")}</span>
        ${step.detail ? `<span class="df-trace-step-detail truncate" title="${esc(step.detail)}">${esc(step.detail)}</span>` : ""}
        <span class="df-trace-step-meta">
          ${dur ? `<span class="mono muted">${esc(dur)}</span>` : ""}
          <span class="df-trace-step-state ${statusCls}">${esc(statusBadge)}</span>
        </span>
      `;
      if (hasRawPayload) {
        return `
          <details class="df-trace-step-details">
            <summary class="df-trace-step-row">${rowHead}</summary>
            <div class="df-trace-step-payload">
              ${
                step.rawArgs
                  ? `<div class="df-trace-payload-block"><span class="df-trace-payload-label">${esc(t("remote.traceToolArgs"))}</span><pre class="df-pre">${esc(step.rawArgs)}</pre></div>`
                  : ""
              }
              ${
                step.rawResult
                  ? `<div class="df-trace-payload-block"><span class="df-trace-payload-label">${esc(t("remote.traceToolOutput"))}</span><pre class="df-pre">${esc(step.rawResult)}</pre></div>`
                  : ""
              }
            </div>
          </details>
        `;
      }
      return `<div class="df-trace-step-row">${rowHead}</div>`;
    })
    .join("");

  const reasoningHtml = cleanReasoning
    ? `<div class="df-trace-reasoning">
        <div class="df-trace-reasoning-head">${icon("brain")}<span>${esc(t("remote.traceReasoningLabel"))}</span></div>
        <div class="df-trace-reasoning-body">${esc(cleanReasoning)}</div>
      </div>`
    : "";

  const statusOnlyRows =
    toolSteps.length === 0 && !cleanReasoning && normalizedSteps.length > 0
      ? `<div class="df-trace-status-list">${normalizedSteps
          .slice(-6)
          .map((s) => `<div class="df-trace-status-item">${esc(s.detail || s.name)}</div>`)
          .join("")}</div>`
      : "";

  return `
    <details class="df-trace-box ${streaming ? "is-streaming" : ""}" ${open ? "open" : ""}>
      <summary class="df-trace-summary">
        <span class="df-trace-icon">${headIcon}</span>
        <span class="df-trace-summary-text truncate" title="${esc(summaryText)}">${esc(summaryText)}</span>
        <span class="df-trace-chevron" aria-hidden="true">${icon("chevron")}</span>
      </summary>
      <div class="df-trace-body">
        ${reasoningHtml}
        ${stepRowsHtml ? `<div class="df-trace-steps">${stepRowsHtml}</div>` : ""}
        ${statusOnlyRows}
      </div>
    </details>
  `;
}

function formatJumpBottomLabel(activeRunning) {
  if (state.chatHasNewer) return t("remote.jumpToLive");
  if (state.chatUnreadNewCount > 0) {
    const key = activeRunning ? "remote.jumpLiveNewCount" : "remote.jumpNewCount";
    return t(key).replace("{count}", formatNumber(state.chatUnreadNewCount));
  }
  return t("remote.jumpToBottom");
}

function resumeFollowTail(container, clientId, convId, { scroll = true } = {}) {
  const needsCatchUp = state.chatHasNewer || state.chatUnreadNewCount > 0 || !state.chatFollowTail;
  state.chatFollowTail = true;
  state.chatFollowPausedByUser = false;
  if (state.chatHasNewer && clientId && convId) {
    state.chatUnreadNewCount = 0;
    void loadChatHistory(clientId, convId, () => rerenderIfActive(clientId, "agent"), {
      filter: "all",
    });
    return;
  }
  if (scroll) {
    const listEl = container?.querySelector("#rc-chat-messages");
    if (listEl) {
      listEl.scrollTo({
        top: listEl.scrollHeight,
        behavior: prefersReducedMotion() ? "auto" : "smooth",
      });
    }
  }
  if (needsCatchUp && clientId && convId && state.chatFilter === "all") {
    scheduleIncrementalHistorySync(clientId, convId, 0);
  } else {
    state.chatUnreadNewCount = 0;
  }
  updateJumpBottomVisibility(container);
}

function updateJumpBottomVisibility(container, { skipLiveDock = false } = {}) {
  const listEl = container?.querySelector("#rc-chat-messages");
  const btn = container?.querySelector("#rc-jump-bottom");
  if (!listEl || !btn) return;
  const dist = listEl.scrollHeight - listEl.scrollTop - listEl.clientHeight;
  const atBottom = dist <= CHAT_FOLLOW_THRESHOLD_PX;
  const activeRunning = Boolean(
    (state.activeTask && isTaskActive(state.activeTask)) ||
      (state.convLiveRun && state.convLiveRun.status === "running"),
  );
  const showBtn =
    !atBottom || state.chatHasNewer || state.chatUnreadNewCount > 0 || state.chatFollowPausedByUser;
  btn.hidden = !showBtn;
  btn.classList.toggle(
    "is-live",
    activeRunning || state.chatUnreadNewCount > 0 || state.chatHasNewer,
  );
  const labelSpan = btn.querySelector("span");
  const nextLabel = formatJumpBottomLabel(activeRunning);
  if (labelSpan && labelSpan.textContent !== nextLabel) {
    labelSpan.textContent = nextLabel;
  }
  if (!skipLiveDock) patchLiveDockDom(container);
}

function isLiveRunActiveForView(clientId, convId) {
  const run = state.convLiveRun;
  if (!run || run.status !== "running") return false;
  if (clientId && run.clientId && run.clientId !== clientId) return false;
  if (convId && run.conversationId && run.conversationId !== convId) return false;
  return true;
}

function stripRedundantToolPrefix(toolName, detail) {
  const name = String(toolName || "").trim();
  const text = String(detail || "").trim();
  if (!name || !text) return text;
  if (text === name) return "";
  if (text.startsWith(name)) {
    const rest = text.slice(name.length);
    const stripped = rest.replace(/^[\s·:|/—-]+/, "").trim();
    if (stripped.length !== rest.length) return stripped;
  }
  return text;
}

function formatLiveDockToolSummary(step) {
  if (!step) return "";
  const name = String(step.name || "").trim();
  const detail = stripRedundantToolPrefix(name, step.detail);
  if (!name) return detail;
  return detail ? `${name} · ${detail}` : name;
}

function computeLiveDockViewModel(client, activeConvId) {
  if (!client || !activeConvId) return null;
  const activeTaskMatches =
    state.activeTask &&
    doesTaskBelongToClient(state.activeTask, client.clientId) &&
    (!state.activeTask.resolvedConvId || state.activeTask.resolvedConvId === activeConvId) &&
    isTaskActive(state.activeTask);
  const activeTask = activeTaskMatches ? state.activeTask : null;
  const nativeRun =
    !activeTask && isLiveRunActiveForView(client.clientId, activeConvId) ? state.convLiveRun : null;
  if (!activeTask && !nativeRun) return null;

  const isRemote = Boolean(activeTask);
  const sourceLabel = isRemote
    ? isA2aTask(activeTask)
      ? t("remote.liveDockA2a")
      : t("remote.liveDockRemote")
    : t("remote.liveDockNative");
  const latestToolStep = isRemote
    ? [...state.streamSteps].reverse().find((s) => s.kind === "tool" || s.kind === "status")
    : null;
  const summaryText = isRemote
    ? latestToolStep
      ? formatLiveDockToolSummary(latestToolStep)
      : formatTaskStatus(activeTask.status)
    : nativeRun.lastStepSummary || nativeRun.title || t("remote.traceWorking");
  const elapsedMs = isRemote
    ? getStreamElapsedMs()
    : nativeRun.startedAt
      ? Math.max(0, Date.now() - Number(nativeRun.startedAt))
      : null;
  const metaParts = [];
  if (elapsedMs !== null) metaParts.push(formatDuration(elapsedMs));
  if (isRemote && state.streamSteps.length > 0) {
    metaParts.push(
      t("remote.liveDockSteps").replace("{count}", formatNumber(state.streamSteps.length)),
    );
  } else if (!isRemote) {
    if (nativeRun.model) metaParts.push(String(nativeRun.model));
    if (nativeRun.stepCount > 0) {
      metaParts.push(
        t("remote.liveDockSteps").replace("{count}", formatNumber(nativeRun.stepCount)),
      );
    }
    if (nativeRun.totalTokens > 0) {
      metaParts.push(
        t("remote.liveDockTokens").replace("{count}", formatNumber(nativeRun.totalTokens)),
      );
    }
  }
  const followPaused = !state.chatFollowTail || state.chatHasNewer;
  const followLabel = followPaused
    ? state.chatUnreadNewCount > 0
      ? `${t("remote.followLivePaused")} (+${formatNumber(state.chatUnreadNewCount)})`
      : t("remote.followLivePaused")
    : t("remote.followLiveOn");
  const previewOpen = Boolean(state.convLiveDockPreviewOpen);
  const previewText = previewOpen
    ? isRemote
      ? state.streamText || state.streamReasoning || formatTaskStatus(activeTask.status)
      : (Array.isArray(nativeRun.steps) ? nativeRun.steps.slice(-6) : [])
          .map(
            (st) =>
              `${st.eventType}${st.name ? ` · ${st.name}` : ""}${st.error ? ` (${st.error})` : ""}`,
          )
          .join("\n") ||
        nativeRun.lastStepSummary ||
        ""
    : "";
  const previewStepsHtml =
    previewOpen && isRemote && state.streamSteps.length > 0
      ? `<div class="df-live-dock-steps">${state.streamSteps
          .slice(-8)
          .map(
            (st) =>
              `<span class="df-pill ${st.status === "error" ? "df-pill-red" : st.status === "ok" ? "df-pill-green" : "df-pill-accent"}">${esc(st.name || st.detail || st.kind)}</span>`,
          )
          .join("")}</div>`
      : "";
  const previewInnerHtml = previewOpen
    ? `${state.streamTruncatedLeading && isRemote ? `<div class="df-live-dock-truncated">${esc(t("remote.liveDockTruncatedLeading"))}</div>` : ""}${previewStepsHtml}<div class="df-chat-bubble-md">${previewText ? renderSafeMarkdown(previewText.slice(-4000)) : `<span class="muted">${esc(t("remote.traceWorking"))}</span>`}</div>`
    : "";

  return {
    isRemote,
    sourceLabel,
    sourcePillClass: `df-pill ${isRemote ? "df-pill-accent" : "df-pill-green"}`,
    summaryText,
    metaText: metaParts.join(" · "),
    previewOpen,
    previewToggleLabel: previewOpen ? t("remote.liveDockHidePreview") : t("remote.liveDockPreview"),
    followPaused,
    followBtnClass: `df-btn df-btn-sm ${followPaused ? "df-btn-accent-subtle" : "df-btn-ghost"}`,
    followLabel,
    steerLabel: t("remote.liveDockSteer"),
    stopLabel: t("remote.liveDockStop"),
    previewInnerHtml,
  };
}

function renderLiveDockMarkup(
  client,
  activeConvId,
  vm = computeLiveDockViewModel(client, activeConvId),
) {
  if (!vm) {
    return `<div class="df-live-dock" id="rc-live-dock" data-dock-mounted="empty" hidden></div>`;
  }
  return `
    <div class="df-live-dock" id="rc-live-dock" data-dock-mounted="active" role="region" aria-label="${esc(vm.sourceLabel)}">
      <div class="df-live-dock-main">
        <div class="df-live-dock-info">
          <span class="df-live-dot" aria-hidden="true"></span>
          <span class="${vm.sourcePillClass}" id="rc-live-dock-source">${esc(vm.sourceLabel)}</span>
          <span class="df-live-dock-summary" id="rc-live-dock-summary" title="${esc(vm.summaryText)}">${esc(vm.summaryText)}</span>
          <span class="df-live-dock-meta mono" id="rc-live-dock-meta"${vm.metaText ? "" : " hidden"}>${esc(vm.metaText)}</span>
        </div>
        <div class="df-live-dock-actions">
          <button type="button" class="df-btn df-btn-ghost df-btn-sm" id="rc-live-dock-preview-toggle" aria-expanded="${String(vm.previewOpen)}">${esc(vm.previewToggleLabel)}</button>
          <button type="button" class="${vm.followBtnClass}" id="rc-live-dock-follow">${esc(vm.followLabel)}</button>
          <button type="button" class="df-btn df-btn-ghost df-btn-sm" id="rc-live-dock-steer"${vm.isRemote ? "" : " hidden"}>${esc(vm.steerLabel)}</button>
          <button type="button" class="df-btn df-btn-ghost df-btn-sm" id="rc-live-dock-stop"${vm.isRemote ? "" : " hidden"}>${esc(vm.stopLabel)}</button>
        </div>
      </div>
      <div class="df-live-dock-preview" id="rc-live-dock-preview"${vm.previewOpen ? "" : " hidden"}>${vm.previewInnerHtml}</div>
    </div>
  `;
}

function bindLiveDockEvents(container, client, _ctx) {
  const dockRoot = container?.querySelector("#rc-live-dock-slot") || container;
  const dockEl = dockRoot?.querySelector("#rc-live-dock");
  if (!dockEl || dockEl.dataset?.dockMounted !== "active" || dockEl.dataset?.dockBound === "1") {
    return;
  }
  dockEl.dataset.dockBound = "1";
  const resolveClientId = () =>
    getFreshClient(state.lastCtx)?.clientId || state.selectedClientId || client?.clientId || "";
  dockRoot.querySelector("#rc-live-dock-preview-toggle")?.addEventListener("click", () => {
    state.convLiveDockPreviewOpen = !state.convLiveDockPreviewOpen;
    patchLiveDockDom(container);
  });
  dockRoot.querySelector("#rc-live-dock-follow")?.addEventListener("click", () => {
    const activeConvId = getSelectedRemoteConvId();
    if (!state.chatFollowTail || state.chatHasNewer || state.chatFollowPausedByUser) {
      resumeFollowTail(container, resolveClientId(), activeConvId, { scroll: true });
    } else {
      state.chatFollowTail = false;
      state.chatFollowPausedByUser = true;
      updateJumpBottomVisibility(container);
    }
  });
  dockRoot.querySelector("#rc-live-dock-steer")?.addEventListener("click", () => {
    const promptEl = container.querySelector("#rc-prompt");
    if (promptEl) promptEl.focus();
  });
  dockRoot.querySelector("#rc-live-dock-stop")?.addEventListener("click", () => {
    const cid = resolveClientId();
    if (state.activeTask?.taskId && cid) {
      state.stopConfirmTaskId = state.activeTask.taskId;
      syncStopConfirmBar(container, cid, true);
      syncComposerRightControls(container);
    }
  });
}

function patchLiveDockDom(container = state.lastContainer) {
  if (!container?.isConnected || container.dataset.view !== "remote" || state.subTab !== "agent") {
    return;
  }
  const slot = container.querySelector("#rc-live-dock-slot");
  if (!slot) return;
  const liveCtx = state.lastCtx;
  const client = getFreshClient(liveCtx);
  const activeConvId = getSelectedRemoteConvId();
  const vm = computeLiveDockViewModel(client, activeConvId);
  const existingDock = slot.querySelector("#rc-live-dock");

  if (!vm) {
    if (!existingDock || existingDock.dataset?.dockMounted !== "empty" || !existingDock.hidden) {
      slot.innerHTML = renderLiveDockMarkup(client, activeConvId, null);
      slot.dataset.dockMounted = "empty";
    }
    return;
  }

  const canPatchInPlace = Boolean(
    existingDock &&
      existingDock.dataset?.dockMounted === "active" &&
      slot.querySelector("#rc-live-dock-meta") &&
      slot.querySelector("#rc-live-dock-preview-toggle") &&
      slot.querySelector("#rc-live-dock-follow"),
  );

  if (!canPatchInPlace) {
    const activeEl = typeof document !== "undefined" ? document.activeElement : null;
    const focusedDockId = activeEl && slot.contains(activeEl) && activeEl.id ? activeEl.id : "";
    slot.innerHTML = renderLiveDockMarkup(client, activeConvId, vm);
    slot.dataset.dockMounted = "active";
    const mountedPreview = slot.querySelector("#rc-live-dock-preview");
    if (mountedPreview) mountedPreview.dataset.lastHtml = vm.previewInnerHtml;
    bindLiveDockEvents(container, client, liveCtx);
    if (focusedDockId) {
      slot.querySelector(`#${CSS.escape(focusedDockId)}`)?.focus();
    }
    return;
  }

  // Patch live dock fields in place without replacing action buttons or restarting animations.
  if (existingDock.hidden) existingDock.hidden = false;
  if (existingDock.getAttribute?.("aria-label") !== vm.sourceLabel) {
    existingDock.setAttribute?.("aria-label", vm.sourceLabel);
  }
  const sourceEl = slot.querySelector("#rc-live-dock-source");
  if (sourceEl) {
    if (sourceEl.className !== vm.sourcePillClass) sourceEl.className = vm.sourcePillClass;
    if (sourceEl.textContent !== vm.sourceLabel) sourceEl.textContent = vm.sourceLabel;
  }
  const summaryEl = slot.querySelector("#rc-live-dock-summary");
  if (summaryEl) {
    if (summaryEl.textContent !== vm.summaryText) summaryEl.textContent = vm.summaryText;
    if (summaryEl.getAttribute?.("title") !== vm.summaryText) {
      summaryEl.setAttribute?.("title", vm.summaryText);
    }
  }
  const metaEl = slot.querySelector("#rc-live-dock-meta");
  if (metaEl) {
    const hideMeta = !vm.metaText;
    if (metaEl.hidden !== hideMeta) metaEl.hidden = hideMeta;
    if (metaEl.textContent !== vm.metaText) metaEl.textContent = vm.metaText;
  }
  const previewToggleEl = slot.querySelector("#rc-live-dock-preview-toggle");
  if (previewToggleEl) {
    const expandedStr = String(vm.previewOpen);
    if (previewToggleEl.getAttribute?.("aria-expanded") !== expandedStr) {
      previewToggleEl.setAttribute?.("aria-expanded", expandedStr);
    }
    if (previewToggleEl.textContent !== vm.previewToggleLabel) {
      previewToggleEl.textContent = vm.previewToggleLabel;
    }
  }
  const followEl = slot.querySelector("#rc-live-dock-follow");
  if (followEl) {
    if (followEl.className !== vm.followBtnClass) followEl.className = vm.followBtnClass;
    if (followEl.textContent !== vm.followLabel) followEl.textContent = vm.followLabel;
  }
  const steerEl = slot.querySelector("#rc-live-dock-steer");
  if (steerEl) {
    const hideSteer = !vm.isRemote;
    if (steerEl.hidden !== hideSteer) steerEl.hidden = hideSteer;
    if (steerEl.textContent !== vm.steerLabel) steerEl.textContent = vm.steerLabel;
  }
  const stopEl = slot.querySelector("#rc-live-dock-stop");
  if (stopEl) {
    const hideStop = !vm.isRemote;
    if (stopEl.hidden !== hideStop) stopEl.hidden = hideStop;
    if (stopEl.textContent !== vm.stopLabel) stopEl.textContent = vm.stopLabel;
  }
  const previewEl = slot.querySelector("#rc-live-dock-preview");
  if (previewEl) {
    const prevScrollTop = previewEl.scrollTop;
    const pinned =
      previewEl.hidden ||
      previewEl.scrollHeight - previewEl.scrollTop - previewEl.clientHeight < 28;
    const hidePreview = !vm.previewOpen;
    if (previewEl.hidden !== hidePreview) previewEl.hidden = hidePreview;
    if (previewEl.dataset.lastHtml !== vm.previewInnerHtml) {
      previewEl.dataset.lastHtml = vm.previewInnerHtml;
      previewEl.innerHTML = vm.previewInnerHtml;
      if (!previewEl.hidden) {
        previewEl.scrollTop = pinned ? previewEl.scrollHeight : prevScrollTop;
      }
    }
  }
  bindLiveDockEvents(container, client, liveCtx);
}

function patchStreamDom() {
  const container = state.lastContainer;
  patchLiveDockDom(container);
  if (
    !container?.isConnected ||
    !state.activeTask ||
    !doesTaskBelongToClient(state.activeTask, state.selectedClientId)
  ) {
    return;
  }
  const chatList = container.querySelector("#rc-chat-messages");
  const chatPinned =
    state.chatFollowTail &&
    !state.chatHasNewer &&
    (chatList ? chatList.scrollHeight - chatList.scrollTop - chatList.clientHeight < 64 : true);

  const cardEl = container.querySelector(".df-stream-card");
  const isFailed = state.activeTask.status === "failed";
  const stillActive = isTaskActive(state.activeTask);
  cardEl?.classList.toggle("is-failed", isFailed);
  cardEl?.classList.toggle("is-running", stillActive);

  const errEl = container.querySelector("#rc-stream-error");
  if (errEl) {
    const errText = getActiveTaskErrorText(state.activeTask);
    if (errText) {
      errEl.hidden = false;
      const span = errEl.querySelector("span");
      if (span && span.textContent !== errText) span.textContent = errText;
    } else {
      errEl.hidden = true;
    }
  }
  const noticeEl = container.querySelector("#rc-stream-notice");
  if (noticeEl) {
    const blockInfo = describeTaskBlock(state.activeTask);
    const noticeText = blockInfo?.banner || "";
    if (noticeText) {
      noticeEl.hidden = false;
      noticeEl.classList.toggle("is-danger", Boolean(blockInfo?.isDanger));
      const span = noticeEl.querySelector("span");
      if (span && span.textContent !== noticeText) span.textContent = noticeText;
    } else {
      noticeEl.hidden = true;
    }
  }

  const traceSlot = container.querySelector("#rc-stream-trace-slot");
  if (traceSlot) {
    const latestStatus = [...state.streamSteps].reverse().find((s) => s.kind === "status")?.detail;
    const nextTraceHtml = renderRemoteTraceHtml({
      reasoning: state.streamReasoning,
      steps: state.streamSteps,
      streaming: stillActive,
      open: state.streamTraceOpen,
      elapsedMs: getStreamElapsedMs(),
      statusLabel: latestStatus || (stillActive ? t("remote.traceWorking") : ""),
    });
    if (traceSlot.dataset.lastHtml !== nextTraceHtml) {
      const prevReasoningEl = traceSlot.querySelector(".df-trace-reasoning-body");
      const prevReasoningScrollTop = prevReasoningEl ? prevReasoningEl.scrollTop : 0;
      const reasoningPinned =
        !prevReasoningEl ||
        prevReasoningEl.scrollHeight - prevReasoningEl.scrollTop - prevReasoningEl.clientHeight <
          32;
      traceSlot.dataset.lastHtml = nextTraceHtml;
      traceSlot.innerHTML = nextTraceHtml;
      traceSlot.querySelector(".df-trace-box")?.addEventListener("toggle", (e) => {
        state.streamTraceOpen = e.currentTarget.open;
      });
      const nextReasoningEl = traceSlot.querySelector(".df-trace-reasoning-body");
      if (nextReasoningEl) {
        if (stillActive && reasoningPinned) {
          nextReasoningEl.scrollTop = nextReasoningEl.scrollHeight;
        } else if (prevReasoningEl) {
          nextReasoningEl.scrollTop = prevReasoningScrollTop;
        }
      }
    }
  }

  const outEl = container.querySelector("#rc-stream-output");
  if (outEl) {
    const out = getStreamDisplayOutput(state.activeTask);
    outEl.classList.toggle("muted", out.muted);
    const rawKey = `${out.muted ? "1" : "0"}:${out.text}`;
    if (outEl.dataset.rawKey !== rawKey) {
      outEl.dataset.rawKey = rawKey;
      if (out.muted) {
        outEl.innerHTML = `<span class="df-stream-placeholder">${esc(out.text)}</span>`;
      } else {
        outEl.innerHTML = renderSafeMarkdown(out.text);
        bindMarkdownCopyButtons(outEl, safeCopy);
      }
    }
  }

  const statusEl = container.querySelector("#rc-stream-status");
  if (statusEl) {
    const hideStatus = state.activeTask.status === "completed";
    statusEl.style.display = hideStatus ? "none" : "";
    const nextStatusCls = `df-pill ${statusPillClass(state.activeTask.status)}`;
    const nextStatusText = formatTaskStatus(state.activeTask.status);
    if (statusEl.className !== nextStatusCls) statusEl.className = nextStatusCls;
    if (statusEl.textContent !== nextStatusText) statusEl.textContent = nextStatusText;
  }
  const connEl = container.querySelector("#rc-stream-conn");
  if (connEl) {
    const isReconnecting = state.streamStatus === "reconnecting";
    const isDisconnected = state.streamStatus === "disconnected";
    connEl.style.display = isReconnecting || isDisconnected ? "" : "none";
    const nextConnCls = `df-pill ${isDisconnected ? "df-pill-red" : "df-pill-amber"}`;
    const label = isDisconnected ? t("remote.streamDisconnected") : t("remote.streamReconnecting");
    if (connEl.className !== nextConnCls) connEl.className = nextConnCls;
    if (connEl.textContent !== label) connEl.textContent = label;
  }
  const reconnectBtn = container.querySelector("#rc-stream-reconnect");
  if (reconnectBtn) {
    const showReconnect = state.streamStatus === "disconnected" && isTaskActive(state.activeTask);
    reconnectBtn.style.display = showReconnect ? "" : "none";
  }
  const viewTrajBtn = container.querySelector("#rc-view-stream-traj");
  if (viewTrajBtn) {
    viewTrajBtn.style.display = state.activeTask.status === "completed" ? "" : "none";
  }
  const elapsedEl = container.querySelector("#rc-stream-elapsed");
  const elapsedMs = getStreamElapsedMs();
  if (elapsedEl && elapsedMs !== null) {
    elapsedEl.textContent = formatDuration(elapsedMs);
  }
  if (chatList) {
    if (chatPinned) {
      chatList.scrollTop = chatList.scrollHeight;
    }
    updateJumpBottomVisibility(container, { skipLiveDock: true });
  }
  syncComposerRightControls(container);
}

export function getRemoteStreamSnapshot() {
  return {
    status: state.streamStatus,
    taskId: state.streamTaskId,
    text: state.streamText,
    reasoning: state.streamReasoning,
    steps: state.streamSteps.map((s) => ({ ...s })),
  };
}

export function appendTurnDelimitedText(
  current,
  currentMessageId,
  incomingText,
  incomingMessageId,
) {
  const nextText = typeof incomingText === "string" ? incomingText : "";
  if (!nextText) return { text: current, messageId: currentMessageId };
  const msgId = typeof incomingMessageId === "string" ? incomingMessageId : "";
  let text = current;
  if (msgId && currentMessageId && currentMessageId !== msgId && text && !text.endsWith("\n\n")) {
    text += text.endsWith("\n") ? "\n" : "\n\n";
  }
  return {
    text: text + nextText,
    messageId: msgId || currentMessageId,
  };
}

export function applyStreamDeltaEvent(d) {
  if (!d || typeof d !== "object") return;
  const detail = d.detail && typeof d.detail === "object" ? d.detail : {};
  const kind = d.kind === "tool_call" ? "tool" : d.kind;
  if (kind === "thinking" || kind === "reasoning") {
    if (typeof d.text === "string" && d.text) {
      const merged = appendTurnDelimitedText(
        state.streamReasoning,
        state.streamReasoningMessageId,
        d.text,
        detail.messageId,
      );
      state.streamReasoning = merged.text;
      state.streamReasoningMessageId = merged.messageId;
    }
    return;
  }
  if (kind === "status") {
    if (detail.event === "run.state" && !d.text && !d.status) return;
    const label = String(d.text || d.status || detail.detail || detail.phase || "").trim();
    if (!label) return;
    const prev = state.streamEvents[state.streamEvents.length - 1];
    if (!prev || prev.kind !== "status" || prev.text !== label) {
      state.streamEvents.push({ kind: "status", text: label, at: Date.now() });
      if (state.streamEvents.length > 30) state.streamEvents.shift();
    }
    const prevStep = state.streamSteps[state.streamSteps.length - 1];
    if (!prevStep || prevStep.kind !== "status" || prevStep.detail !== label) {
      state.streamSteps.push({
        id: `st_${Date.now()}_${state.streamSteps.length}`,
        kind: "status",
        name: String(detail.phase || "status"),
        detail: label,
        status: "ok",
        startedAt: Date.now(),
      });
      if (state.streamSteps.length > 40) state.streamSteps.shift();
    }
    return;
  }
  if (kind === "tool") {
    const toolName = String(
      detail.toolName || detail.name || d.toolName || d.text || detail.detail || "",
    ).trim();
    const callId = String(detail.toolCallId || detail.callId || "").trim();
    const summaryDetail = stripRedundantToolPrefix(
      toolName,
      detail.argsSummary || detail.summary || detail.detail || "",
    );
    const resultSummary = String(detail.resultSummary || detail.error || "").trim();
    if (detail.event === "tool_committed") {
      const outcome = detail.ok === false ? "error" : "ok";
      // Update streamEvents (legacy pill compatibility)
      let updatedEvent = false;
      for (let i = state.streamEvents.length - 1; i >= 0; i -= 1) {
        const ev = state.streamEvents[i];
        if (ev.kind === "tool" && !ev.outcome && (!toolName || ev.text === toolName)) {
          ev.outcome = outcome;
          updatedEvent = true;
          break;
        }
      }
      if (!updatedEvent) {
        for (let i = state.streamEvents.length - 1; i >= 0; i -= 1) {
          const ev = state.streamEvents[i];
          if (ev.kind === "tool" && !ev.outcome) {
            ev.outcome = outcome;
            updatedEvent = true;
            break;
          }
        }
      }
      if (!updatedEvent && toolName) {
        state.streamEvents.push({ kind: "tool", text: toolName, outcome, at: Date.now() });
        if (state.streamEvents.length > 30) state.streamEvents.shift();
      }
      // Update structured streamSteps (match exact callId first, then adopt anonymous step of same tool)
      let matchedStep = null;
      if (callId) {
        for (let i = state.streamSteps.length - 1; i >= 0; i -= 1) {
          const st = state.streamSteps[i];
          if (st.kind === "tool" && st.status === "running" && st.callId === callId) {
            matchedStep = st;
            break;
          }
        }
      }
      if (!matchedStep) {
        for (let i = state.streamSteps.length - 1; i >= 0; i -= 1) {
          const st = state.streamSteps[i];
          if (
            st.kind === "tool" &&
            st.status === "running" &&
            (!callId || !st.callId) &&
            (!toolName || st.name === toolName)
          ) {
            matchedStep = st;
            if (callId && !st.callId) {
              st.callId = callId;
              st.id = callId;
            }
            break;
          }
        }
      }
      if (matchedStep) {
        matchedStep.status = outcome;
        matchedStep.finishedAt = Date.now();
        if (summaryDetail && summaryDetail !== toolName && !matchedStep.detail) {
          matchedStep.detail = summaryDetail;
        }
        if (resultSummary) {
          matchedStep.rawResult = resultSummary;
          if (outcome === "error" && !matchedStep.detail) matchedStep.detail = resultSummary;
        }
      } else if (toolName) {
        state.streamSteps.push({
          id: callId || `tl_${Date.now()}_${state.streamSteps.length}`,
          callId,
          kind: "tool",
          name: toolName,
          detail: summaryDetail && summaryDetail !== toolName ? summaryDetail : "",
          rawResult: resultSummary || "",
          status: outcome,
          startedAt: Date.now(),
          finishedAt: Date.now(),
        });
      }
      return;
    }
    if (!toolName) return;
    const prevEv = state.streamEvents[state.streamEvents.length - 1];
    if (!prevEv || prevEv.kind !== "tool" || prevEv.text !== toolName || prevEv.outcome) {
      state.streamEvents.push({ kind: "tool", text: toolName, at: Date.now() });
      if (state.streamEvents.length > 30) state.streamEvents.shift();
    }
    let existingRunning = null;
    if (callId) {
      existingRunning =
        state.streamSteps.find(
          (st) => st.kind === "tool" && st.status === "running" && st.callId === callId,
        ) ||
        state.streamSteps.find(
          (st) =>
            st.kind === "tool" && st.status === "running" && !st.callId && st.name === toolName,
        ) ||
        null;
      if (existingRunning && !existingRunning.callId) {
        existingRunning.callId = callId;
        existingRunning.id = callId;
      }
    } else {
      existingRunning =
        state.streamSteps.find(
          (st) => st.kind === "tool" && st.status === "running" && st.name === toolName,
        ) || null;
    }
    if (existingRunning) {
      if (summaryDetail && summaryDetail !== toolName) existingRunning.detail = summaryDetail;
      if (detail.argsPreview) existingRunning.rawArgs = String(detail.argsPreview);
      return;
    }
    state.streamSteps.push({
      id: callId || `tl_${Date.now()}_${state.streamSteps.length}`,
      callId,
      kind: "tool",
      name: toolName,
      detail: summaryDetail && summaryDetail !== toolName ? summaryDetail : "",
      rawArgs: detail.argsPreview ? String(detail.argsPreview) : "",
      status: "running",
      startedAt: Date.now(),
    });
    if (state.streamSteps.length > 40) state.streamSteps.shift();
  }
}

export function renderStreamEventPills(events) {
  return (events || [])
    .map((e) => {
      const suffix = e.outcome === "ok" ? " ✓" : e.outcome === "error" ? " ✗" : "";
      const pillCls =
        e.kind === "tool" ? (e.outcome === "error" ? "df-pill-red" : "df-pill-accent") : "";
      const label = `${String(e.text)}${suffix}`;
      return `<span class="df-pill df-stream-ev-pill ${pillCls}" title="${esc(label)}"><span class="truncate">${esc(label)}</span></span>`;
    })
    .join("");
}

async function navigateToTaskTrajectory(task, fallbackClientId, btn, ctx) {
  const liveCtx = state.lastCtx || ctx;
  if (!task || !liveCtx) return;
  const convId = task.resolvedConvId || "";
  const findMatch = () => {
    const trajs = (state.lastCtx || liveCtx).trajectories || [];
    if (!convId) return null;
    return trajs.find((it) => it.conversationId === convId || it.id === `conv-${convId}`) || null;
  };
  let matched = findMatch();
  if (!matched && convId && typeof liveCtx.reloadTrajectories === "function") {
    if (btn) setButtonBusy(btn, true);
    try {
      await liveCtx.reloadTrajectories();
      matched = findMatch();
      if (!matched) {
        await new Promise((r) => setTimeout(r, 900));
        await liveCtx.reloadTrajectories();
        matched = findMatch();
      }
    } finally {
      if (btn?.isConnected) setButtonBusy(btn, false);
    }
  }
  if (matched) {
    liveCtx.navigate("trajectories", { trajectoryId: matched.id });
  } else {
    liveCtx.navigate("trajectories", {
      client: task.resolvedClientId || task.target?.clientId || fallbackClientId || "",
    });
  }
}

function scheduleStreamPatch() {
  if (state.streamRaf) return;
  let fired = false;
  const rafId = requestAnimationFrame(() => {
    fired = true;
    state.streamRaf = null;
    patchStreamDom();
  });
  if (!fired) state.streamRaf = rafId;
}

const MAX_STREAM_RETRIES = 6;
const STREAM_RETRY_BASE_MS = 1500;
const STREAM_RETRY_MAX_MS = 30_000;

async function reconcileTaskAfterStreamClose(taskId, onTerminal, expectedSessionSeq) {
  let unauthorized = false;
  let reconciledTask = null;
  state.streamReconcilingTaskId = taskId;
  try {
    const res = await api.getTask(taskId);
    if (expectedSessionSeq !== undefined && state.streamSessionSeq !== expectedSessionSeq) return;
    const fetched = res?.task || (res?.taskId ? res : null);
    if (fetched) {
      reconciledTask = fetched;
      upsertTask(fetched);
      if (state.activeTask?.taskId === taskId) {
        if (!isStaleTaskUpdate(state.activeTask, fetched)) {
          state.activeTask = fetched;
          syncActiveTaskToChat(fetched);
        }
        if (finalizeActiveTaskIfTerminal(state.activeTask)) {
          return;
        }
        patchStreamDom();
      }
    }
  } catch (err) {
    if (expectedSessionSeq !== undefined && state.streamSessionSeq !== expectedSessionSeq) return;
    if (err?.status === 401) {
      unauthorized = true;
    } else {
      const captured = captureError(err, "error.loadFailed");
      const msg = formatCapturedError(captured);
      if (state.activeTask?.taskId === taskId && !getActiveTaskErrorText(state.activeTask)) {
        state.activeTask = { ...state.activeTask, error: msg, errorEntry: captured };
        patchStreamDom();
      }
      if (state.streamRetryCount === 0) {
        showToast(msg, "error");
      }
    }
  } finally {
    if (state.streamReconcilingTaskId === taskId) {
      state.streamReconcilingTaskId = null;
    }
  }
  if (unauthorized) return;
  if (expectedSessionSeq !== undefined && state.streamSessionSeq !== expectedSessionSeq) return;
  const latest = state.activeTask?.taskId === taskId ? state.activeTask : reconciledTask;
  if (latest && isTaskActive(latest)) {
    // Task is still active after SSE/WS stream dropped; schedule a bounded exponential-backoff
    // re-attach (preserving buffered text/reasoning/steps) instead of falsely firing onTerminal.
    if (
      state.lastContainer?.isConnected &&
      state.lastContainer.dataset.view === "remote" &&
      !state.streamRetryTimer
    ) {
      if (state.streamRetryCount >= MAX_STREAM_RETRIES) {
        state.streamRetryExhausted = true;
        state.streamStatus = "disconnected";
        patchStreamDom();
        return;
      }
      const delayMs = Math.min(
        STREAM_RETRY_MAX_MS,
        STREAM_RETRY_BASE_MS * 2 ** state.streamRetryCount,
      );
      state.streamRetryCount += 1;
      state.streamStatus = "reconnecting";
      scheduleStreamPatch();
      state.streamRetryTimer = setTimeout(() => {
        state.streamRetryTimer = null;
        if (
          state.streamSessionSeq === expectedSessionSeq &&
          state.activeTask?.taskId === taskId &&
          isTaskActive(state.activeTask) &&
          state.lastContainer?.isConnected &&
          state.lastContainer.dataset.view === "remote"
        ) {
          attachTaskStream(taskId, onTerminal, { resetBuffer: false, resetRetryCount: false });
        }
      }, delayMs);
    }
    return;
  }
  if (latest && finalizeActiveTaskIfTerminal(latest)) return;
  if (state.activeTaskTerminalHandledId !== taskId) {
    state.activeTaskTerminalHandledId = taskId;
    state.activeTaskOnTerminal = null;
    onTerminal?.(latest || state.activeTask);
  }
}

function isSameTaskSnapshot(a, b) {
  if (!a || !b || a.taskId !== b.taskId) return false;
  return (
    a.status === b.status &&
    Number(a.updatedAt || 0) === Number(b.updatedAt || 0) &&
    (a.finishedAt ?? null) === (b.finishedAt ?? null) &&
    (a.error ?? null) === (b.error ?? null) &&
    Boolean(a.result) === Boolean(b.result)
  );
}

function isStaleTaskUpdate(current, incoming) {
  if (!current || !incoming || current.taskId !== incoming.taskId) return false;
  const currentTerminal = current.finishedAt != null || TERMINAL_STATUSES.has(current.status);
  const incomingTerminal = incoming.finishedAt != null || TERMINAL_STATUSES.has(incoming.status);
  if (currentTerminal && !incomingTerminal) return true;
  if (!currentTerminal && incomingTerminal) return false;
  const curUpdated = Number(current.updatedAt || 0);
  const incUpdated = Number(incoming.updatedAt || 0);
  if (curUpdated > 0 && incUpdated > 0 && incUpdated < curUpdated) return true;
  return false;
}

function finalizeActiveTaskIfTerminal(task) {
  if (!task?.taskId) return false;
  if (task.finishedAt == null && !TERMINAL_STATUSES.has(task.status)) return false;
  const onTerminal = state.activeTaskOnTerminal;
  const alreadyHandled = state.activeTaskTerminalHandledId === task.taskId;
  state.activeTaskTerminalHandledId = task.taskId;
  state.activeTaskOnTerminal = null;
  closeRemoteStream();
  patchStreamDom();
  if (!alreadyHandled) {
    if (task.status === "failed") {
      showToast(task.error || t("remote.toastTaskFailed"), "error");
    } else if (task.status === "cancelled") {
      showToast(t("remote.toastTaskCancelled"), "warning");
    } else if (task.status === "completed") {
      showToast(t("remote.toastTaskCompleted"), "success");
    } else {
      showToast(t("remote.uncertainHint"), "error");
    }
    onTerminal?.(task);
  }
  return true;
}

function applyActiveTaskFrame(task) {
  if (!task?.taskId) return;
  if (isStaleTaskUpdate(state.activeTask, task)) return;
  const isTerminal = task.finishedAt != null || TERMINAL_STATUSES.has(task.status);
  if (!isTerminal && state.streamStatus === "live" && isSameTaskSnapshot(state.activeTask, task)) {
    return;
  }
  state.activeTask = task;
  syncActiveTaskToChat(task);
  if (finalizeActiveTaskIfTerminal(task)) return;
  if (hasActiveRemoteStream()) {
    state.streamStatus = "live";
  }
  scheduleStreamPatch();
}

function scheduleTasksRefreshFromWs() {
  if (state.wsTasksRefreshTimer) return;
  state.wsTasksRefreshTimer = setTimeout(() => {
    state.wsTasksRefreshTimer = null;
    if (
      state.lastContainer?.isConnected &&
      ["remote", "tasks"].includes(state.lastContainer.dataset.view)
    ) {
      void refreshTasks();
    }
  }, 300);
}

function attachTaskStream(
  taskId,
  onTerminal,
  { resetBuffer = false, resetRetryCount = false } = {},
) {
  if (state.streamStatus !== "closed" && state.streamTaskId === taskId && hasActiveRemoteStream()) {
    if (typeof onTerminal === "function") {
      state.activeTaskOnTerminal = onTerminal;
    }
    return;
  }
  const isSameTaskReconnect = !resetBuffer && state.streamBufferTaskId === taskId;
  closeRemoteStream();
  const sessionSeq = state.streamSessionSeq;
  state.streamTaskId = taskId;
  state.activeTaskOnTerminal = typeof onTerminal === "function" ? onTerminal : null;
  if (!isSameTaskReconnect) {
    clearRemoteStreamBuffer();
    state.streamBufferTaskId = taskId;
    state.activeTaskOnTerminal = typeof onTerminal === "function" ? onTerminal : null;
    state.streamStartedAt = Date.now();
  } else if (resetRetryCount) {
    state.streamRetryCount = 0;
    state.streamRetryExhausted = false;
  }
  state.streamStatus = "live";
  state.streamEndedAt = 0;

  // If the task already reached a terminal state before subscription attached, finalize immediately.
  if (state.activeTask?.taskId === taskId && finalizeActiveTaskIfTerminal(state.activeTask)) {
    return;
  }

  state.streamClock = setInterval(() => {
    if (state.streamStatus !== "closed") patchStreamDom();
  }, 1000);

  const handleTaskFrame = (task) => {
    if (!task) return;
    state.streamRetryCount = 0;
    upsertTaskInPlace(task);
    applyActiveTaskFrame(task);
  };

  const requestStreamResync = (topic, { forceSnapshot = false } = {}) => {
    if (!topic || !consoleWs.isConnected()) return;
    const nowMs = Date.now();
    const elapsed = nowMs - state.streamLastResyncAt;
    state.streamGapPending = true;
    if (!forceSnapshot && elapsed < STREAM_RESYNC_MIN_INTERVAL_MS) {
      state.streamResyncPendingForce = state.streamResyncPendingForce || forceSnapshot;
      if (!state.streamResyncTimer) {
        const delay = Math.max(10, STREAM_RESYNC_MIN_INTERVAL_MS - elapsed);
        state.streamResyncTimer = setTimeout(() => {
          state.streamResyncTimer = null;
          if (state.streamStatus === "closed" || state.streamSessionSeq !== sessionSeq) return;
          if (!state.streamGapPending && !state.streamNeedsAuthoritativeSnapshot) return;
          const pendingForce =
            state.streamResyncPendingForce || state.streamNeedsAuthoritativeSnapshot;
          state.streamResyncPendingForce = false;
          requestStreamResync(topic, { forceSnapshot: pendingForce });
        }, delay);
      }
      return;
    }
    if (state.streamResyncTimer) {
      clearTimeout(state.streamResyncTimer);
      state.streamResyncTimer = null;
    }
    const effectiveForce = forceSnapshot || state.streamResyncPendingForce;
    state.streamResyncPendingForce = false;
    state.streamLastResyncAt = nowMs;
    consoleWs.requestResync(topic, {
      taskId,
      afterSeq: effectiveForce ? 0 : state.streamLastSeq,
      ...(effectiveForce ? { forceSnapshot: true } : {}),
    });
  };

  const applyDeltaPayload = (d) => {
    if (d.kind === "text" && typeof d.text === "string") {
      const merged = appendTurnDelimitedText(
        state.streamText,
        state.streamTextMessageId,
        d.text,
        d.detail && typeof d.detail === "object" ? d.detail.messageId : "",
      );
      state.streamText = merged.text;
      state.streamTextMessageId = merged.messageId;
    } else if (
      d.kind === "thinking" ||
      d.kind === "reasoning" ||
      d.kind === "tool" ||
      d.kind === "tool_call" ||
      d.kind === "status"
    ) {
      applyStreamDeltaEvent(d);
    }
  };

  const handleDeltaFrame = (d, seq = 0, { fromReplay = false, topic = `task:${taskId}` } = {}) => {
    if (!d || typeof d !== "object") return;
    if (typeof seq === "number" && Number.isFinite(seq) && seq > 0) {
      if (seq <= state.streamLastSeq) return;
      if (!fromReplay) {
        if (state.streamNeedsAuthoritativeSnapshot) {
          requestStreamResync(topic, { forceSnapshot: true });
          return;
        }
        if (state.streamGapPending || (state.streamLastSeq > 0 && seq > state.streamLastSeq + 1)) {
          requestStreamResync(topic);
          return;
        }
      }
      state.streamLastSeq = seq;
    }
    state.streamRetryCount = 0;
    state.streamStatus = "live";
    applyDeltaPayload(d);
    scheduleStreamPatch();
  };

  const applyReplay = (replay) => {
    if (!replay || typeof replay !== "object") return;
    if (replay.mode === "replay" && Array.isArray(replay.events)) {
      if (state.streamNeedsAuthoritativeSnapshot) {
        // Switching from SSE -> WS with a full replay starting at seq=1: replace buffer cleanly.
        const firstSeq = replay.events[0]?.seq ?? 0;
        if (firstSeq <= 1) {
          state.streamText = "";
          state.streamTextMessageId = "";
          state.streamReasoning = "";
          state.streamReasoningMessageId = "";
          state.streamSteps = [];
          state.streamLastSeq = 0;
          state.streamNeedsAuthoritativeSnapshot = false;
        } else {
          requestStreamResync(`task:${taskId}`, { forceSnapshot: true });
          return;
        }
      }
      for (const item of replay.events) {
        if (item?.delta) handleDeltaFrame(item.delta, item.seq, { fromReplay: true });
      }
      if (typeof replay.lastSeq === "number" && replay.lastSeq > state.streamLastSeq) {
        state.streamLastSeq = replay.lastSeq;
      }
      state.streamGapPending = false;
      state.streamResyncPendingForce = false;
      if (state.streamResyncTimer) {
        clearTimeout(state.streamResyncTimer);
        state.streamResyncTimer = null;
      }
      return;
    }
    if (replay.mode === "snapshot" && replay.snapshot) {
      const snap = replay.snapshot;
      const snapSeq = Number(snap.lastSeq || replay.lastSeq || 0);
      const forceApply =
        state.streamNeedsAuthoritativeSnapshot ||
        state.streamGapPending ||
        state.streamLastSeq === 0;
      if (!forceApply && snapSeq > 0 && snapSeq <= state.streamLastSeq) return;
      state.streamText = snap.textTail ? String(snap.textTail) : "";
      state.streamTextMessageId = snap.textMessageId ? String(snap.textMessageId) : "";
      state.streamReasoning = snap.reasoningTail ? String(snap.reasoningTail) : "";
      state.streamSteps = Array.isArray(snap.steps) ? snap.steps.map((st) => ({ ...st })) : [];
      state.streamTruncatedLeading = Boolean(snap.truncatedLeading);
      if (snapSeq > 0) state.streamLastSeq = snapSeq;
      state.streamGapPending = false;
      state.streamNeedsAuthoritativeSnapshot = false;
      state.streamResyncPendingForce = false;
      if (state.streamResyncTimer) {
        clearTimeout(state.streamResyncTimer);
        state.streamResyncTimer = null;
      }
      scheduleStreamPatch();
    }
  };

  const attachEventSource = () => {
    if (
      state.streamStatus === "closed" ||
      state.eventSource ||
      state.streamSessionSeq !== sessionSeq
    ) {
      return;
    }
    if (typeof EventSource !== "function") {
      closeRemoteStream();
      patchStreamDom();
      void reconcileTaskAfterStreamClose(taskId, onTerminal, state.streamSessionSeq);
      return;
    }
    state.streamTransport = "sse";
    const es = api.openTaskStream(taskId);
    state.eventSource = es;

    // Keep watching WS recovery while SSE is active so healthy SSE immediately hands off back to
    // WS with an authoritative snapshot instead of running dual consumers or duplicating text.
    if (!state.wsStatusUnsub) {
      state.wsStatusUnsub = consoleWs.onStatusChange((status) => {
        if (state.streamStatus === "closed" || state.streamSessionSeq !== sessionSeq) return;
        if (status === "connected" && state.eventSource) {
          try {
            state.eventSource.close();
          } catch {
            // ignore
          }
          state.eventSource = null;
          if (state.wsStatusUnsub) {
            state.wsStatusUnsub();
            state.wsStatusUnsub = null;
          }
          state.streamNeedsAuthoritativeSnapshot = true;
          state.streamLastSeq = 0;
          attachWsTaskStream();
        }
      });
    }

    es.onopen = () => {
      if (state.eventSource !== es || state.streamSessionSeq !== sessionSeq) return;
      state.streamStatus = "live";
      scheduleStreamPatch();
    };

    es.addEventListener("task", (e) => {
      if (state.eventSource !== es || state.streamSessionSeq !== sessionSeq) return;
      try {
        const data = JSON.parse(e.data);
        const task = data?.task || (data?.taskId ? data : null);
        handleTaskFrame(task);
      } catch {
        // ignore malformed frame
      }
    });

    es.addEventListener("delta", (e) => {
      if (state.eventSource !== es || state.streamSessionSeq !== sessionSeq) return;
      try {
        const data = JSON.parse(e.data);
        handleDeltaFrame(data?.delta || data || {});
      } catch {
        // ignore
      }
    });

    es.addEventListener("done", () => {
      if (state.eventSource !== es || state.streamSessionSeq !== sessionSeq) return;
      closeRemoteStream();
      patchStreamDom();
      if (state.activeTask?.taskId === taskId && isTaskActive(state.activeTask)) {
        void reconcileTaskAfterStreamClose(taskId, onTerminal, state.streamSessionSeq);
      } else if (state.activeTask?.taskId === taskId) {
        finalizeActiveTaskIfTerminal(state.activeTask);
      } else {
        onTerminal?.(state.activeTask);
      }
    });

    es.onerror = () => {
      if (
        state.eventSource !== es ||
        state.streamStatus === "closed" ||
        state.streamSessionSeq !== sessionSeq
      ) {
        return;
      }
      if (state.activeTask?.taskId === taskId && !isTaskActive(state.activeTask)) {
        finalizeActiveTaskIfTerminal(state.activeTask);
        return;
      }
      if (es.readyState === EventSource.CLOSED) {
        closeRemoteStream();
        patchStreamDom();
        void reconcileTaskAfterStreamClose(taskId, onTerminal, state.streamSessionSeq);
        return;
      }
      if (consoleWs.isConnected()) {
        // Shared WS is back while SSE is retrying: switch back cleanly to WS with authoritative snapshot.
        try {
          es.close();
        } catch {
          // ignore
        }
        state.eventSource = null;
        if (state.wsStatusUnsub) {
          state.wsStatusUnsub();
          state.wsStatusUnsub = null;
        }
        state.streamNeedsAuthoritativeSnapshot = true;
        state.streamLastSeq = 0;
        attachWsTaskStream();
        return;
      }
      state.streamStatus = "reconnecting";
      scheduleStreamPatch();
    };
  };

  const attachWsTaskStream = () => {
    if (
      state.streamStatus === "closed" ||
      state.wsTaskUnsub ||
      state.streamSessionSeq !== sessionSeq
    ) {
      return;
    }
    state.streamTransport = "ws";
    const topic = `task:${taskId}`;
    state.wsTaskUnsub = consoleWs.subscribe(
      topic,
      (ev) => {
        if (state.streamStatus === "closed" || state.streamSessionSeq !== sessionSeq) return;
        if (ev?.kind === "task" && ev.task) {
          handleTaskFrame(ev.task);
        } else if (ev?.kind === "delta" && ev.delta) {
          handleDeltaFrame(ev.delta, ev.seq, { topic });
        } else if (ev?.kind === "stream.replay") {
          applyReplay(ev);
        } else if (ev?.kind === "stream.gap") {
          if (typeof ev.lastSeq !== "number" || ev.lastSeq > state.streamLastSeq) {
            requestStreamResync(topic);
          }
        }
      },
      {
        getCursor: () => {
          if (state.streamNeedsAuthoritativeSnapshot) return 0;
          return state.streamBufferTaskId === taskId ? state.streamLastSeq : 0;
        },
      },
    );
    state.wsStatusUnsub = consoleWs.onStatusChange((status) => {
      if (state.streamStatus === "closed" || state.streamSessionSeq !== sessionSeq) return;
      if (status !== "connected") {
        // WS disconnected mid-task: cleanly fall back to SSE and converge if terminal during handoff.
        if (state.wsTaskUnsub) {
          state.wsTaskUnsub();
          state.wsTaskUnsub = null;
        }
        if (state.wsStatusUnsub) {
          state.wsStatusUnsub();
          state.wsStatusUnsub = null;
        }
        state.streamStatus = "reconnecting";
        scheduleStreamPatch();
        attachEventSource();
      }
    });
  };

  if (consoleWs.isConnected()) {
    attachWsTaskStream();
    return;
  }

  attachEventSource();
}

export function applyTaskUpdateFromWs(task) {
  if (!task?.taskId) return;
  state.wsTaskSeq += 1;
  const existingTracked = state.wsRecentTasks.get(task.taskId)?.task;
  if (!existingTracked || !isStaleTaskUpdate(existingTracked, task)) {
    state.wsRecentTasks.delete(task.taskId);
    state.wsRecentTasks.set(task.taskId, { task, seq: state.wsTaskSeq });
    while (state.wsRecentTasks.size > 100) {
      const oldest = state.wsRecentTasks.keys().next().value;
      if (oldest === undefined) break;
      state.wsRecentTasks.delete(oldest);
    }
  }
  const updatedInPlace = upsertTaskInPlace(task);
  for (const turn of state.chatLocalTurns) {
    if (!Array.isArray(turn.steers)) continue;
    const steer = turn.steers.find((item) => item.taskId === task.taskId);
    if (steer) {
      steer.status = task.status;
      if (task.error) steer.error = String(task.error);
    }
  }
  if (state.activeTask?.taskId === task.taskId) {
    const isTerminal = task.finishedAt != null || TERMINAL_STATUSES.has(task.status);
    // If a dedicated task:* WS stream currently has a pending gap/resync in flight, defer global
    // terminal close briefly so the in-flight stream.replay can settle before tearing down WS.
    if (
      isTerminal &&
      state.streamTaskId === task.taskId &&
      state.wsTaskUnsub &&
      (state.streamGapPending || state.streamResyncTimer)
    ) {
      if (!state.streamGlobalTerminalTimer) {
        const expectedSession = state.streamSessionSeq;
        state.streamGlobalTerminalTimer = setTimeout(() => {
          state.streamGlobalTerminalTimer = null;
          if (
            state.streamSessionSeq === expectedSession &&
            state.activeTask?.taskId === task.taskId
          ) {
            applyActiveTaskFrame(task);
          }
        }, 250);
      }
    } else {
      applyActiveTaskFrame(task);
    }
  }
  if (
    updatedInPlace &&
    state.lastContainer?.isConnected &&
    ["remote", "tasks"].includes(state.lastContainer.dataset.view)
  ) {
    patchActiveRecentTasks();
  }
  scheduleTasksRefreshFromWs();
}

function upsertTaskInPlace(task) {
  if (!task?.taskId) return false;
  const idx = state.tasks.findIndex((tItem) => tItem.taskId === task.taskId);
  if (idx < 0) return false;
  if (isStaleTaskUpdate(state.tasks[idx], task)) return false;
  if (isSameTaskSnapshot(state.tasks[idx], task)) return false;
  state.tasks[idx] = task;
  return true;
}

function upsertTask(task) {
  if (!task?.taskId) return;
  const idx = state.tasks.findIndex((tItem) => tItem.taskId === task.taskId);
  if (idx >= 0) {
    if (!isStaleTaskUpdate(state.tasks[idx], task)) state.tasks[idx] = task;
  } else if (state.offset === 0) {
    state.tasks.unshift(task);
    if (state.tasks.length > 30) state.tasks.length = 30;
  }
}

export async function refreshTasks() {
  const previous = JSON.stringify([state.tasks, state.summary, state.tasksError, state.taskTotal]);
  await loadTasks(() => {
    if (
      previous !== JSON.stringify([state.tasks, state.summary, state.tasksError, state.taskTotal])
    )
      patchActiveRecentTasks();
  });
  return state.tasksError;
}
function resolveTaskClientDisplay(clientId) {
  if (!clientId) return "";
  const allClients = state.lastCtx?.allClients || state.lastCtx?.clients || [];
  const matched = allClients.find((c) => c.clientId === clientId);
  if (matched?.clientName) return formatClientLabel(matched, allClients);
  return shortClientId(clientId);
}

function getEffectiveTaskClientId() {
  if (
    state.lastContainer?.dataset.view === "remote" &&
    state.selectedClientId &&
    !state.selectedClientId.startsWith("name:")
  ) {
    return state.remoteTaskScope === "device" ? state.selectedClientId : "";
  }
  return state.taskClient;
}

async function loadTasks(onDone) {
  if (state.tasksLoading) {
    state.tasksPendingReload = true;
    return;
  }
  const seq = ++state.tasksReqSeq;
  const reqWsTaskSeq = state.wsTaskSeq;
  state.tasksLoading = true;
  state.tasksPendingReload = false;
  state.tasksError = null;
  const startedAt = Date.now();
  try {
    const res = await api.listTasks({
      limit: 30,
      clientId: getEffectiveTaskClientId(),
      taskId: state.taskQuery,
      offset: state.offset,
      source: state.taskSourceFilter,
      group: state.taskStateFilter,
    });
    if (seq !== state.tasksReqSeq) return;
    const fetched = Array.isArray(res.tasks) ? res.tasks : [];
    const localById = new Map();
    for (const existing of state.tasks) {
      if (existing?.taskId) localById.set(existing.taskId, existing);
    }
    if (state.activeTask?.taskId) {
      const prev = localById.get(state.activeTask.taskId);
      if (!prev || !isStaleTaskUpdate(prev, state.activeTask)) {
        localById.set(state.activeTask.taskId, state.activeTask);
      }
    }
    for (const [tid, entry] of [...state.wsRecentTasks.entries()]) {
      if (entry.seq > reqWsTaskSeq) {
        const prev = localById.get(tid);
        if (!prev || !isStaleTaskUpdate(prev, entry.task)) {
          localById.set(tid, entry.task);
        }
      } else {
        state.wsRecentTasks.delete(tid);
      }
    }
    const merged = fetched.map((item) => {
      const newer = item?.taskId ? localById.get(item.taskId) : null;
      return newer && isStaleTaskUpdate(newer, item) ? newer : item;
    });
    state.taskTotal = res.total ?? merged.length;
    state.summary = res.summary ?? {};
    if (state.offset && !merged.length) {
      state.offset = 0;
      state.lastCtx?.onFilterChange?.();
      state.tasksPendingReload = true;
    }
    state.tasks = merged;
    state.tasksLoaded = true;
    if (state.wsTaskSeq > reqWsTaskSeq) {
      // A newer WS task event arrived while this HTTP snapshot was in flight; re-sync once so
      // summary counters & newly created rows converge cleanly.
      state.tasksPendingReload = true;
    }
  } catch (err) {
    if (seq !== state.tasksReqSeq) return;
    state.tasksLoaded = true;
    state.tasksError = captureError(err, "error.tasksLoadFailed");
    if (err?.status !== 401) showToast(formatCapturedError(state.tasksError), "error");
  } finally {
    if (seq === state.tasksReqSeq) {
      const elapsed = Date.now() - startedAt;
      if (elapsed < 360) await new Promise((r) => setTimeout(r, 360 - elapsed));
      if (seq === state.tasksReqSeq) {
        state.tasksLoading = false;
        const button = state.lastContainer?.querySelector("#rc-reload-tasks");
        if (button) {
          button.disabled = false;
          button.classList.remove("is-refreshing");
        }
        onDone?.();
        if (state.tasksPendingReload) {
          state.tasksPendingReload = false;
          void loadTasks(onDone);
        }
      }
    }
  }
}

async function loadConversations(clientId, onDone, opts = {}) {
  if (!clientId) return;
  const reqId = ++state.convsListReqSeq;
  state.convsLoading = true;
  state.convsError = null;
  onDone?.();
  try {
    const res = await api.listClientConversations(clientId, 30);
    if (reqId !== state.convsListReqSeq || state.selectedClientId !== clientId) return;
    state.convs = Array.isArray(res.conversations) ? res.conversations : [];
  } catch (err) {
    if (reqId !== state.convsListReqSeq || state.selectedClientId !== clientId) return;
    state.convsError = captureError(err, "error.convsLoadFailed");
    state.convs = [];
    if (!opts.silent && err?.status !== 401) {
      showToast(formatCapturedError(state.convsError), "error");
    }
  } finally {
    if (reqId === state.convsListReqSeq && state.selectedClientId === clientId) {
      state.convsLoading = false;
      onDone?.();
    }
  }
}

function parseConversationPage(res) {
  const conv = res?.conversation && typeof res.conversation === "object" ? res.conversation : {};
  const rawMessages = Array.isArray(res?.messages)
    ? res.messages
    : Array.isArray(conv.messages)
      ? conv.messages
      : [];
  const messages = rawMessages.filter((m) => m && typeof m === "object");
  const totalMessages =
    typeof res?.totalMessages === "number" && Number.isFinite(res.totalMessages)
      ? Math.max(messages.length, Math.floor(res.totalMessages))
      : messages.length;
  const startIndex =
    typeof res?.startIndex === "number" && Number.isFinite(res.startIndex)
      ? Math.max(0, Math.floor(res.startIndex))
      : Math.max(0, totalMessages - messages.length);
  const endIndex =
    typeof res?.endIndex === "number" && Number.isFinite(res.endIndex)
      ? Math.max(startIndex, Math.floor(res.endIndex))
      : startIndex + messages.length;
  const rawHasMore = typeof res?.hasMore === "boolean" ? res.hasMore : startIndex > 0;
  const candidateBefore =
    typeof res?.nextBeforeIndex === "number" && Number.isFinite(res.nextBeforeIndex)
      ? Math.max(0, Math.floor(res.nextBeforeIndex))
      : startIndex;
  const hasMore = Boolean(rawHasMore && candidateBefore > 0);
  const rawHasNewer = typeof res?.hasNewer === "boolean" ? res.hasNewer : endIndex < totalMessages;
  const candidateAfter =
    typeof res?.nextAfterIndex === "number" && Number.isFinite(res.nextAfterIndex)
      ? Math.max(0, Math.floor(res.nextAfterIndex))
      : endIndex;
  const hasNewer = Boolean(rawHasNewer && candidateAfter < totalMessages);
  const revision =
    typeof conv?.revision === "number" && Number.isFinite(conv.revision)
      ? Math.max(0, Math.floor(conv.revision))
      : 0;
  const activeStartSeq =
    typeof conv?.activeStartSeq === "number" && Number.isFinite(conv.activeStartSeq)
      ? Math.max(0, Math.floor(conv.activeStartSeq))
      : 0;
  return {
    conv,
    messages,
    totalMessages,
    startIndex,
    endIndex,
    nextBeforeIndex: hasMore ? candidateBefore : null,
    nextAfterIndex: hasNewer ? candidateAfter : null,
    hasMore,
    hasNewer,
    revision,
    activeStartSeq,
    mode: res?.mode === "summary" ? "summary" : "full",
    filter: res?.filter === "errors" || res?.filter === "compactions" ? res.filter : "all",
    truncated: Boolean(res?.truncated),
  };
}

function hasMessageMutatedInPlace(prev, next) {
  if (!prev || !next) return false;
  if (Number(next.updatedAt || 0) > Number(prev.updatedAt || 0)) return true;
  if (String(prev.status || "") !== String(next.status || "")) return true;
  if (String(prev.runOutcome || "") !== String(next.runOutcome || "")) return true;
  if (String(prev.content || "") !== String(next.content || "")) return true;
  if (Number(prev.contentLength || 0) !== Number(next.contentLength || 0)) return true;
  if (Boolean(prev.contentTruncated) !== Boolean(next.contentTruncated)) return true;
  if (String(prev.error || prev.traceError || "") !== String(next.error || next.traceError || "")) {
    return true;
  }
  return false;
}

function dedupeAppendMessages(currentMessages, newerMessages, { allowInPlaceUpdate = false } = {}) {
  const existingIdxById = new Map();
  const existingIdxByIndex = new Map();
  const existingKeys = new Set();
  const merged = [...currentMessages];
  for (let i = 0; i < merged.length; i += 1) {
    const item = merged[i];
    const id = item?.id ? String(item.id) : "";
    if (id) {
      existingIdxById.set(id, i);
    } else if (typeof item?.index === "number") {
      existingIdxByIndex.set(item.index, i);
    } else {
      const k = getHistoryMessageKey(item);
      if (k) existingKeys.add(k);
    }
  }
  const incoming = [];
  let updatedCount = 0;
  const seenIncoming = new Set();
  for (const msg of newerMessages) {
    if (!msg || typeof msg !== "object") continue;
    const id = msg.id ? String(msg.id) : "";
    if (id) {
      if (existingIdxById.has(id)) {
        if (allowInPlaceUpdate) {
          const prevIdx = existingIdxById.get(id);
          if (hasMessageMutatedInPlace(merged[prevIdx], msg)) {
            merged[prevIdx] = msg;
            state.chatHydratedMessages.delete(id);
            updatedCount += 1;
          }
        }
        continue;
      }
      if (seenIncoming.has(`id:${id}`)) continue;
      seenIncoming.add(`id:${id}`);
      existingIdxById.set(id, merged.length);
    } else if (typeof msg.index === "number") {
      if (existingIdxByIndex.has(msg.index)) {
        if (allowInPlaceUpdate) {
          const prevIdx = existingIdxByIndex.get(msg.index);
          if (hasMessageMutatedInPlace(merged[prevIdx], msg)) {
            merged[prevIdx] = msg;
            updatedCount += 1;
          }
        }
        continue;
      }
      if (seenIncoming.has(`idx:${msg.index}`)) continue;
      seenIncoming.add(`idx:${msg.index}`);
      existingIdxByIndex.set(msg.index, merged.length);
    } else {
      const k = getHistoryMessageKey(msg);
      if (k && (existingKeys.has(k) || seenIncoming.has(`key:${k}`))) continue;
      if (k) {
        seenIncoming.add(`key:${k}`);
        existingKeys.add(k);
      }
    }
    incoming.push(msg);
    merged.push(msg);
  }
  return {
    incoming,
    updatedCount,
    merged,
  };
}

function enforceChatSlidingWindow() {
  if (!state.chatFollowTail || state.chatHasNewer || state.chatFilter !== "all") return;
  if (state.chatMessages.length <= CHAT_MAX_DOM_MESSAGES) return;
  const overflow = state.chatMessages.length - CHAT_MAX_DOM_MESSAGES;
  state.chatMessages = state.chatMessages.slice(overflow);
  const firstIdx =
    typeof state.chatMessages[0]?.index === "number"
      ? state.chatMessages[0].index
      : state.chatStartIndex + overflow;
  state.chatStartIndex = Math.max(state.chatStartIndex, firstIdx);
  if (state.chatStartIndex > 0) {
    state.chatHasMore = true;
    state.chatNextBeforeIndex = state.chatStartIndex;
  }
}

function cacheHydratedMessage(messageId, detail) {
  if (!messageId || !detail) return;
  state.chatHydratedMessages.delete(messageId);
  state.chatHydratedMessages.set(messageId, detail);
  while (state.chatHydratedMessages.size > CHAT_HYDRATED_CACHE_MAX) {
    const oldest = state.chatHydratedMessages.keys().next().value;
    if (oldest === undefined) break;
    state.chatHydratedMessages.delete(oldest);
  }
}

function clearIncrementalSyncTimer() {
  if (state.chatIncrementalSyncTimer) {
    clearTimeout(state.chatIncrementalSyncTimer);
    state.chatIncrementalSyncTimer = null;
  }
}

export function closeConvLiveChannel() {
  clearIncrementalSyncTimer();
  if (state.convLiveDockClock) {
    clearInterval(state.convLiveDockClock);
    state.convLiveDockClock = null;
  }
  if (state.convLiveUnsub) {
    try {
      state.convLiveUnsub();
    } catch {
      // ignore
    }
    state.convLiveUnsub = null;
  }
  state.convLiveTopic = "";
  state.convLiveClientId = "";
  state.convLiveConvId = "";
  state.convLiveRun = null;
}

export function getConvLiveState() {
  return {
    topic: state.convLiveTopic,
    clientId: state.convLiveClientId,
    convId: state.convLiveConvId,
    liveRun: state.convLiveRun,
    followTail: state.chatFollowTail,
    unreadNewCount: state.chatUnreadNewCount,
    streamLastSeq: state.streamLastSeq,
    streamTruncatedLeading: state.streamTruncatedLeading,
  };
}

function ensureConvLiveDockClock() {
  const hasRunningNative =
    Boolean(state.convLiveRun && state.convLiveRun.status === "running") &&
    !(state.activeTask && isTaskActive(state.activeTask));
  if (hasRunningNative) {
    if (!state.convLiveDockClock) {
      state.convLiveDockClock = setInterval(() => {
        if (state.convLiveRun?.status === "running") {
          patchLiveDockDom();
        } else if (state.convLiveDockClock) {
          clearInterval(state.convLiveDockClock);
          state.convLiveDockClock = null;
        }
      }, 1000);
    }
  } else if (state.convLiveDockClock) {
    clearInterval(state.convLiveDockClock);
    state.convLiveDockClock = null;
  }
}

function applyConvStreamReplay(taskId, replay) {
  if (!replay || typeof replay !== "object") return;
  if (state.streamBufferTaskId !== taskId) {
    clearRemoteStreamBuffer();
    state.streamBufferTaskId = taskId;
    state.streamStartedAt = Date.now();
  }
  if (replay.mode === "replay" && Array.isArray(replay.events)) {
    if (state.streamNeedsAuthoritativeSnapshot) {
      const firstSeq = replay.events[0]?.seq ?? 0;
      if (firstSeq <= 1) {
        state.streamText = "";
        state.streamTextMessageId = "";
        state.streamReasoning = "";
        state.streamReasoningMessageId = "";
        state.streamSteps = [];
        state.streamLastSeq = 0;
        state.streamNeedsAuthoritativeSnapshot = false;
      } else if (state.convLiveTopic) {
        consoleWs.requestResync(state.convLiveTopic, { taskId, forceSnapshot: true });
        return;
      }
    }
    for (const item of replay.events) {
      if (!item?.delta) continue;
      if (typeof item.seq === "number" && item.seq > 0) {
        if (item.seq <= state.streamLastSeq) continue;
        state.streamLastSeq = item.seq;
      }
      if (item.delta.kind === "text" && typeof item.delta.text === "string") {
        const merged = appendTurnDelimitedText(
          state.streamText,
          state.streamTextMessageId,
          item.delta.text,
          item.delta.detail && typeof item.delta.detail === "object"
            ? item.delta.detail.messageId
            : "",
        );
        state.streamText = merged.text;
        state.streamTextMessageId = merged.messageId;
      } else {
        applyStreamDeltaEvent(item.delta);
      }
    }
    if (typeof replay.lastSeq === "number" && replay.lastSeq > state.streamLastSeq) {
      state.streamLastSeq = replay.lastSeq;
    }
    state.streamGapPending = false;
    return;
  }
  if (replay.mode === "snapshot" && replay.snapshot) {
    const snap = replay.snapshot;
    const snapSeq = Number(snap.lastSeq || replay.lastSeq || 0);
    const forceApply =
      state.streamNeedsAuthoritativeSnapshot || state.streamGapPending || state.streamLastSeq === 0;
    if (!forceApply && snapSeq > 0 && snapSeq <= state.streamLastSeq) return;
    state.streamText = snap.textTail ? String(snap.textTail) : "";
    state.streamTextMessageId = snap.textMessageId ? String(snap.textMessageId) : "";
    state.streamReasoning = snap.reasoningTail ? String(snap.reasoningTail) : "";
    state.streamSteps = Array.isArray(snap.steps) ? snap.steps.map((st) => ({ ...st })) : [];
    state.streamTruncatedLeading = Boolean(snap.truncatedLeading);
    if (snapSeq > 0) state.streamLastSeq = snapSeq;
    state.streamGapPending = false;
    state.streamNeedsAuthoritativeSnapshot = false;
  }
}

function adoptObservedActiveTask(task, clientId, convId, replay = null) {
  if (!shouldAdoptObservedTask(state.activeTask, task)) return;
  const isDifferentTask = state.activeTask?.taskId !== task.taskId;
  if (isDifferentTask) {
    if (state.activeTask && state.activeTask.taskId !== task.taskId) {
      flushActiveTaskToLocalTurns(state.activeTask, clientId, convId);
    }
    // Always close the previous task's stream BEFORE resetting buffers and adopting the new task.
    closeRemoteStream();
    clearRemoteStreamBuffer();
    state.activeTask = task;
    state.streamBufferTaskId = task.taskId;
    state.streamStartedAt = Number(task.createdAt || Date.now());
    state.streamStatus = "live";
  } else if (!isStaleTaskUpdate(state.activeTask, task)) {
    state.activeTask = task;
  }
  // If we were temporarily on SSE and WS just delivered conv.snapshot, close SSE cleanly before applying replay.
  if (!isDifferentTask && state.streamTransport === "sse" && state.eventSource) {
    closeRemoteStream();
    state.streamNeedsAuthoritativeSnapshot = true;
    state.streamLastSeq = 0;
  }
  if (replay) {
    applyConvStreamReplay(task.taskId, replay);
  }
  const liveCtx = state.lastCtx;
  if (!hasPendingOrActiveRemoteStream(task.taskId)) {
    attachTaskStream(task.taskId, (doneTask) =>
      handleActiveTaskTerminal(doneTask, clientId, liveCtx),
    );
  }
  // If user is following the live tail and this is a brand-new third-party task, mount the live bubble;
  // otherwise keep scroll/viewport untouched and only update the always-pinned Live Run Dock!
  if (
    isDifferentTask &&
    state.chatFollowTail &&
    !state.chatHasNewer &&
    state.chatFilter === "all"
  ) {
    rerenderIfActive(clientId, "agent");
  } else {
    patchLiveDockDom();
    scheduleStreamPatch();
  }
}

function handleConvLiveEvent(ev, clientId, convId) {
  if (!ev || typeof ev !== "object") return;
  if (state.selectedClientId !== clientId || getSelectedRemoteConvId() !== convId) return;

  if (ev.kind === "conv.snapshot") {
    state.convLiveRun = ev.activeLiveRun || null;
    ensureConvLiveDockClock();
    if (ev.activeTask && shouldAdoptObservedTask(state.activeTask, ev.activeTask)) {
      adoptObservedActiveTask(ev.activeTask, clientId, convId, ev.taskStreamReplay || null);
    } else {
      patchLiveDockDom();
    }
    return;
  }

  if (ev.kind === "task" && ev.task) {
    const task = ev.task;
    upsertTaskInPlace(task);
    // Keep steer pills synced on the primary turn without hijacking state.activeTask.
    if (!isPrimaryStreamTask(task)) {
      for (const turn of state.chatLocalTurns) {
        if (!Array.isArray(turn.steers)) continue;
        const steer = turn.steers.find((item) => item.taskId === task.taskId);
        if (steer) {
          steer.status = task.status;
          if (task.error) steer.error = String(task.error);
        }
      }
      patchLiveDockDom();
      return;
    }
    if (isTaskActive(task)) {
      if (shouldAdoptObservedTask(state.activeTask, task)) {
        clearIncrementalSyncTimer();
        adoptObservedActiveTask(task, clientId, convId);
      } else {
        patchLiveDockDom();
      }
    } else if (state.activeTask?.taskId === task.taskId) {
      applyActiveTaskFrame(task);
    } else {
      // A third-party task finished in this conversation without being attached as state.activeTask.
      if (state.chatFollowTail && !state.chatHasNewer && state.chatFilter === "all") {
        scheduleIncrementalHistorySync(clientId, convId, INCREMENTAL_SYNC_DEBOUNCE_MS, {
          overlapTail: true,
        });
      } else {
        state.chatUnreadNewCount += 1;
        updateJumpBottomVisibility(state.lastContainer);
      }
      patchLiveDockDom();
    }
    return;
  }

  if (ev.kind === "stream.replay" && ev.taskId) {
    if (!state.activeTask || state.activeTask.taskId !== ev.taskId) return;
    if (
      state.streamTransport === "sse" ||
      (state.wsTaskUnsub && state.streamTaskId === ev.taskId)
    ) {
      return;
    }
    applyConvStreamReplay(ev.taskId, ev);
    scheduleStreamPatch();
    return;
  }

  if (ev.kind === "stream.gap" && ev.taskId) {
    if (!state.activeTask || state.activeTask.taskId !== ev.taskId) return;
    if (
      state.streamTransport === "sse" ||
      (state.wsTaskUnsub && state.streamTaskId === ev.taskId)
    ) {
      return;
    }
    if (typeof ev.lastSeq !== "number" || ev.lastSeq > state.streamLastSeq) {
      state.streamGapPending = true;
      consoleWs.requestResync(state.convLiveTopic, {
        taskId: ev.taskId,
        afterSeq: state.streamLastSeq,
      });
    }
    return;
  }

  if (ev.kind === "task.delta" && ev.delta) {
    if (!state.activeTask || state.activeTask.taskId !== ev.taskId) return;
    // Never dual-consume deltas when SSE or dedicated `task:<taskId>` WS stream owns activeTask.
    if (
      state.streamTransport === "sse" ||
      (state.wsTaskUnsub && state.streamTaskId === ev.taskId)
    ) {
      return;
    }
    if (typeof ev.seq === "number" && ev.seq > 0) {
      if (ev.seq <= state.streamLastSeq) return;
      if (
        state.streamNeedsAuthoritativeSnapshot ||
        state.streamGapPending ||
        (state.streamLastSeq > 0 && ev.seq > state.streamLastSeq + 1)
      ) {
        const nowMs = Date.now();
        const elapsed = nowMs - state.streamLastResyncAt;
        const needSnap = Boolean(state.streamNeedsAuthoritativeSnapshot);
        state.streamGapPending = true;
        if (elapsed >= STREAM_RESYNC_MIN_INTERVAL_MS || needSnap) {
          if (state.streamResyncTimer) {
            clearTimeout(state.streamResyncTimer);
            state.streamResyncTimer = null;
          }
          state.streamLastResyncAt = nowMs;
          consoleWs.requestResync(state.convLiveTopic, {
            taskId: ev.taskId,
            afterSeq: needSnap ? 0 : state.streamLastSeq,
            ...(needSnap ? { forceSnapshot: true } : {}),
          });
        } else if (!state.streamResyncTimer) {
          const targetTopic = state.convLiveTopic;
          const targetTaskId = ev.taskId;
          state.streamResyncTimer = setTimeout(
            () => {
              state.streamResyncTimer = null;
              if (
                state.convLiveTopic === targetTopic &&
                state.activeTask?.taskId === targetTaskId &&
                (state.streamGapPending || state.streamNeedsAuthoritativeSnapshot)
              ) {
                state.streamLastResyncAt = Date.now();
                consoleWs.requestResync(targetTopic, {
                  taskId: targetTaskId,
                  afterSeq: state.streamNeedsAuthoritativeSnapshot ? 0 : state.streamLastSeq,
                  ...(state.streamNeedsAuthoritativeSnapshot ? { forceSnapshot: true } : {}),
                });
              }
            },
            Math.max(10, STREAM_RESYNC_MIN_INTERVAL_MS - elapsed),
          );
        }
        return;
      }
      state.streamLastSeq = ev.seq;
    }
    if (ev.delta.kind === "text" && typeof ev.delta.text === "string") {
      const merged = appendTurnDelimitedText(
        state.streamText,
        state.streamTextMessageId,
        ev.delta.text,
        ev.delta.detail && typeof ev.delta.detail === "object" ? ev.delta.detail.messageId : "",
      );
      state.streamText = merged.text;
      state.streamTextMessageId = merged.messageId;
    } else {
      applyStreamDeltaEvent(ev.delta);
    }
    scheduleStreamPatch();
    return;
  }

  if (ev.kind === "live_run.updated" && ev.run) {
    const prevSteps =
      state.convLiveRun?.runId === ev.run.runId && Array.isArray(state.convLiveRun.steps)
        ? state.convLiveRun.steps
        : [];
    const nextSteps = ev.step ? [...prevSteps, ev.step].slice(-40) : prevSteps;
    state.convLiveRun = { ...ev.run, steps: nextSteps };
    ensureConvLiveDockClock();
    if (ev.run.status !== "running") {
      if (state.chatFollowTail && !state.chatHasNewer && state.chatFilter === "all") {
        scheduleIncrementalHistorySync(clientId, convId, INCREMENTAL_SYNC_DEBOUNCE_MS, {
          overlapTail: true,
        });
      } else {
        state.chatUnreadNewCount += 1;
        updateJumpBottomVisibility(state.lastContainer);
      }
    }
    patchLiveDockDom();
    return;
  }

  if (ev.kind === "live_run.removed") {
    if (state.convLiveRun?.runId === ev.runId) {
      state.convLiveRun = null;
      ensureConvLiveDockClock();
      if (state.chatFollowTail && !state.chatHasNewer && state.chatFilter === "all") {
        scheduleIncrementalHistorySync(clientId, convId, INCREMENTAL_SYNC_DEBOUNCE_MS, {
          overlapTail: true,
        });
      } else {
        state.chatUnreadNewCount += 1;
        updateJumpBottomVisibility(state.lastContainer);
      }
      patchLiveDockDom();
    }
  }
}

function bindConvVisibilityListenerOnce() {
  if (state.convLiveVisibilityListenerBound) return;
  if (typeof document === "undefined" || typeof document.addEventListener !== "function") return;
  state.convLiveVisibilityListenerBound = true;
  document.addEventListener("visibilitychange", () => {
    if (!state.lastContainer?.isConnected || state.lastContainer.dataset.view !== "remote") {
      closeConvLiveChannel();
      return;
    }
    if (document.visibilityState === "hidden") {
      closeConvLiveChannel();
      return;
    }
    syncConvLiveChannel();
    const cid = state.selectedClientId;
    const convId = getSelectedRemoteConvId();
    if (
      cid &&
      convId &&
      state.chatFollowTail &&
      !state.chatHasNewer &&
      state.chatFilter === "all"
    ) {
      scheduleIncrementalHistorySync(cid, convId, 150);
    }
  });
}

function syncConvLiveChannel() {
  bindConvVisibilityListenerOnce();
  const isRemoteAgentActive =
    Boolean(state.lastContainer?.isConnected) &&
    state.lastContainer?.dataset.view === "remote" &&
    state.subTab === "agent";
  const isVisible = typeof document === "undefined" || document.visibilityState !== "hidden";
  const clientId = state.selectedClientId || "";
  const convId = getSelectedRemoteConvId();
  if (!isRemoteAgentActive || !isVisible || !clientId || clientId.startsWith("name:") || !convId) {
    if (state.convLiveUnsub) closeConvLiveChannel();
    return;
  }
  const desiredTopic = makeConvTopic(clientId, convId);
  if (state.convLiveTopic === desiredTopic && state.convLiveUnsub) {
    return;
  }
  closeConvLiveChannel();
  state.convLiveTopic = desiredTopic;
  state.convLiveClientId = clientId;
  state.convLiveConvId = convId;
  // Do NOT send a task-agnostic numeric cursor on conv:* subscribe — conv:* always initializes
  // with an authoritative snapshot so a previous task's seq can never skip a new task's prefix.
  state.convLiveUnsub = consoleWs.subscribe(desiredTopic, (ev) =>
    handleConvLiveEvent(ev, clientId, convId),
  );
}

function scheduleIncrementalHistorySync(
  clientId,
  convId,
  delayMs = INCREMENTAL_SYNC_DEBOUNCE_MS,
  { overlapTail = false } = {},
) {
  if (!clientId || !convId) return;
  if (state.chatFilter !== "all" || state.chatHasNewer) return;
  if (overlapTail) state.chatIncrementalSyncOverlap = true;
  if (state.chatIncrementalSyncInFlight) {
    state.chatIncrementalSyncDirty = true;
    return;
  }
  clearIncrementalSyncTimer();
  state.chatIncrementalSyncTimer = setTimeout(() => {
    state.chatIncrementalSyncTimer = null;
    if (
      !state.lastContainer?.isConnected ||
      state.lastContainer.dataset.view !== "remote" ||
      state.selectedClientId !== clientId ||
      getSelectedRemoteConvId() !== convId
    ) {
      return;
    }
    if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
    if (state.chatFilter !== "all" || state.chatHasNewer) return;
    // If another task is already actively streaming on this conversation, defer sync to avoid RPC pressure.
    if (
      state.activeTask &&
      isTaskActive(state.activeTask) &&
      (!state.activeTask.resolvedConvId || state.activeTask.resolvedConvId === convId)
    ) {
      return;
    }
    const useOverlap = state.chatIncrementalSyncOverlap;
    state.chatIncrementalSyncOverlap = false;
    void loadIncrementalChatHistory(clientId, convId, { overlapTail: useOverlap });
  }, delayMs);
}

function subsumeLocalTurnsForView(clientId, convId) {
  state.chatLocalTurns = state.chatLocalTurns.filter((item) => {
    if (!doesLocalTurnBelongToView(item, clientId, convId)) return true;
    const st = normalizeHistoryMsgStatus(item);
    if (["cancelled", "failed", "uncertain"].includes(st)) {
      return !isAbnormalTurnSubsumedByHistory(item, state.chatMessages);
    }
    return !isCompletedTurnSubsumedByHistory(item, state.chatMessages);
  });
}

async function loadIncrementalChatHistory(clientId, convId, { overlapTail = false } = {}) {
  if (
    !clientId ||
    !convId ||
    state.chatLoading ||
    state.chatLoadingEarlier ||
    state.chatLoadingNewer ||
    state.chatFilter !== "all" ||
    state.chatHasNewer
  ) {
    return;
  }
  if (state.chatIncrementalSyncInFlight) {
    state.chatIncrementalSyncDirty = true;
    if (overlapTail) state.chatIncrementalSyncOverlap = true;
    return;
  }
  const fresh = getFreshClient(state.lastCtx, clientId);
  if (!fresh?.online) return;
  const reqSeq = state.chatReqSeq;
  state.chatIncrementalSyncInFlight = true;
  state.chatIncrementalSyncDirty = false;
  let totalIncomingCount = 0;
  let totalUpdatedCount = 0;
  let fellBackToTailReload = false;
  try {
    const baseEnd = Math.max(state.chatEndIndex, state.chatStartIndex + state.chatMessages.length);
    const tailHasMutableMsg = (state.chatMessages || [])
      .slice(-4)
      .some((m) =>
        ["streaming", "running", "pending", "in_progress"].includes(
          String(m?.status || "").toLowerCase(),
        ),
      );
    const shouldOverlap = Boolean(overlapTail || tailHasMutableMsg) && baseEnd > 0;
    const overlapSize = shouldOverlap ? Math.min(4, (state.chatMessages || []).length, baseEnd) : 0;
    let cursor = Math.max(0, baseEnd - overlapSize);
    let pagesFetched = 0;
    let stillHasNewer = false;
    let nextAfter = null;

    while (pagesFetched < MAX_INCREMENTAL_SYNC_PAGES) {
      const res = await api.getClientConversation(clientId, convId, {
        limit: CHAT_HISTORY_PAGE_SIZE,
        afterIndex: cursor,
        mode: "summary",
        ...(shouldOverlap && pagesFetched === 0 ? { fresh: true } : {}),
      });
      if (
        reqSeq !== state.chatReqSeq ||
        state.selectedClientId !== clientId ||
        state.chatConvId !== convId ||
        state.chatFilter !== "all"
      ) {
        return;
      }
      pagesFetched += 1;
      const page = parseConversationPage(res);
      // Compatibility guard: if an older extension/mock ignored `afterIndex` and returned an
      // overlapping slice starting before `afterIndex`, trim the already-loaded prefix.
      const candidateMessages =
        page.startIndex < cursor
          ? page.messages.slice(Math.max(0, cursor - page.startIndex))
          : page.messages;
      const filteredNew = candidateMessages.filter(
        (m) => !(typeof m?.index === "number" && m.index < cursor),
      );
      const { incoming, updatedCount, merged } = dedupeAppendMessages(
        state.chatMessages || [],
        filteredNew,
        { allowInPlaceUpdate: shouldOverlap && pagesFetched === 1 },
      );
      state.chatTotalMessages = Math.max(
        state.chatTotalMessages,
        page.totalMessages,
        merged.length,
      );
      const nextEnd = Math.max(state.chatEndIndex, page.endIndex, cursor + incoming.length);
      state.chatEndIndex = nextEnd;
      if (page.revision > state.chatRevision) state.chatRevision = page.revision;
      if (page.activeStartSeq > 0) state.chatActiveStartSeq = page.activeStartSeq;
      if (incoming.length > 0 || updatedCount > 0) {
        state.chatMessages = merged;
        totalIncomingCount += incoming.length;
        totalUpdatedCount += updatedCount;
      }
      const candidateAfter = page.nextAfterIndex ?? page.endIndex;
      stillHasNewer = Boolean(
        page.hasNewer &&
          typeof candidateAfter === "number" &&
          candidateAfter < state.chatTotalMessages,
      );
      nextAfter = stillHasNewer ? candidateAfter : null;

      if (!stillHasNewer || typeof candidateAfter !== "number" || candidateAfter <= cursor) {
        break;
      }
      cursor = candidateAfter;
    }

    if (stillHasNewer) {
      if (state.chatFollowTail) {
        // Subsume local turns already visible in the fetched pages BEFORE tail reload discards them!
        subsumeLocalTurnsForView(clientId, convId);
        // Too far behind (> MAX_INCREMENTAL_SYNC_PAGES pages): jump cleanly to latest tail page.
        fellBackToTailReload = true;
        state.chatIncrementalSyncInFlight = false;
        await loadChatHistory(clientId, convId, () => rerenderIfActive(clientId, "agent"), {
          preserveFilter: true,
        });
        return;
      }
      state.chatHasNewer = true;
      state.chatNextAfterIndex = nextAfter;
      state.chatUnreadNewCount = Math.max(
        state.chatUnreadNewCount,
        Math.max(0, state.chatTotalMessages - state.chatEndIndex),
      );
      updateJumpBottomVisibility(state.lastContainer);
      return;
    }

    state.chatHasNewer = false;
    state.chatNextAfterIndex = null;
    const totalChangedCount = totalIncomingCount + totalUpdatedCount;

    if (state.chatFollowTail) {
      // Subsume completed/abnormal local turns BEFORE enforcing the 80-message sliding window!
      subsumeLocalTurnsForView(clientId, convId);
      enforceChatSlidingWindow();
      state.chatUnreadNewCount = 0;
      if (
        totalChangedCount > 0 &&
        state.activeTask &&
        !isTaskActive(state.activeTask) &&
        state.activeTask.status === "completed"
      ) {
        state.activeTask = null;
      }
      if (totalChangedCount > 0) {
        rerenderIfActive(clientId, "agent");
      } else {
        updateJumpBottomVisibility(state.lastContainer);
      }
    } else if (totalIncomingCount > 0) {
      state.chatUnreadNewCount += totalIncomingCount;
      updateJumpBottomVisibility(state.lastContainer);
    } else if (totalUpdatedCount > 0) {
      rerenderIfActive(clientId, "agent");
    }
  } catch {
    // Non-fatal: incremental catch-up will retry on next terminal event or manual refresh.
  } finally {
    if (!fellBackToTailReload) {
      state.chatIncrementalSyncInFlight = false;
    }
    if (
      state.chatIncrementalSyncDirty &&
      state.selectedClientId === clientId &&
      state.chatConvId === convId &&
      state.chatFilter === "all" &&
      !state.chatHasNewer
    ) {
      const nextOverlap = state.chatIncrementalSyncOverlap;
      state.chatIncrementalSyncDirty = false;
      state.chatIncrementalSyncOverlap = false;
      scheduleIncrementalHistorySync(clientId, convId, 150, { overlapTail: nextOverlap });
    }
  }
}

function enforceBidirectionalWindow(direction) {
  if (state.chatMessages.length <= CHAT_MAX_WINDOW_MESSAGES) return;
  const overflow = state.chatMessages.length - CHAT_MAX_WINDOW_MESSAGES;
  if (direction === "prepend") {
    // Trimming tail while scrolling up into older history.
    state.chatMessages = state.chatMessages.slice(0, CHAT_MAX_WINDOW_MESSAGES);
    const lastMsg = state.chatMessages[state.chatMessages.length - 1];
    const nextEnd =
      typeof lastMsg?.index === "number"
        ? lastMsg.index + 1
        : Math.max(state.chatStartIndex + state.chatMessages.length, state.chatEndIndex - overflow);
    state.chatEndIndex = nextEnd;
    if (state.chatEndIndex < state.chatTotalMessages) {
      state.chatHasNewer = true;
      state.chatNextAfterIndex = state.chatEndIndex;
    }
  } else {
    // Trimming head while scrolling forward into newer history.
    state.chatMessages = state.chatMessages.slice(overflow);
    const firstMsg = state.chatMessages[0];
    const nextStart =
      typeof firstMsg?.index === "number" ? firstMsg.index : state.chatStartIndex + overflow;
    state.chatStartIndex = Math.max(state.chatStartIndex, nextStart);
    if (state.chatStartIndex > 0) {
      state.chatHasMore = true;
      state.chatNextBeforeIndex = state.chatStartIndex;
    }
  }
}

async function loadNewerChatHistory(clientId, convId, onDone) {
  if (
    !clientId ||
    !convId ||
    state.chatLoading ||
    state.chatLoadingEarlier ||
    state.chatLoadingNewer
  ) {
    return;
  }
  const requestedAfter = state.chatNextAfterIndex ?? state.chatEndIndex;
  if (!state.chatHasNewer || typeof requestedAfter !== "number") return;
  const baseReqSeq = state.chatReqSeq;
  const expectedEndIndex = state.chatEndIndex;
  state.chatLoadingNewer = true;
  onDone?.({ phase: "start", ok: false });
  let loaded = false;
  try {
    const res = await api.getClientConversation(clientId, convId, {
      limit: CHAT_HISTORY_PAGE_SIZE,
      afterIndex: requestedAfter,
      mode: "summary",
    });
    if (
      baseReqSeq !== state.chatReqSeq ||
      state.selectedClientId !== clientId ||
      state.chatConvId !== convId ||
      state.chatEndIndex !== expectedEndIndex
    ) {
      return;
    }
    const page = parseConversationPage(res);
    if (page.startIndex > expectedEndIndex) {
      // Legacy extension (< v0.101.34) ignored `afterIndex` and jumped straight to the latest tail.
      // Never stitch non-contiguous ranges together (which would create a silent history gap);
      // instead replace cleanly with the returned tail window and inform the user.
      state.chatMessages = page.messages;
      state.chatTotalMessages = Math.max(
        state.chatTotalMessages,
        page.totalMessages,
        page.messages.length,
      );
      state.chatStartIndex = page.startIndex;
      state.chatEndIndex = page.endIndex;
      state.chatHasMore = Boolean(page.hasMore && page.startIndex > 0);
      state.chatNextBeforeIndex = state.chatHasMore
        ? (page.nextBeforeIndex ?? page.startIndex)
        : null;
      state.chatHasNewer = Boolean(page.hasNewer && state.chatEndIndex < state.chatTotalMessages);
      state.chatNextAfterIndex = state.chatHasNewer
        ? (page.nextAfterIndex ?? state.chatEndIndex)
        : null;
      if (page.revision > state.chatRevision) state.chatRevision = page.revision;
      if (page.activeStartSeq > 0) state.chatActiveStartSeq = page.activeStartSeq;
      if (!state.chatHasNewer) {
        state.chatFollowTail = !state.chatFollowPausedByUser;
        state.chatUnreadNewCount = 0;
      }
      showToast(t("remote.legacyLoadNewerJumpedTail"), "info");
      loaded = true;
      return;
    }
    const { merged } = dedupeAppendMessages(state.chatMessages || [], page.messages);
    state.chatMessages = merged;
    state.chatTotalMessages = Math.max(state.chatTotalMessages, page.totalMessages, merged.length);
    state.chatEndIndex = Math.max(state.chatEndIndex, page.endIndex);
    enforceBidirectionalWindow("append");
    state.chatHasNewer = Boolean(page.hasNewer && state.chatEndIndex < state.chatTotalMessages);
    state.chatNextAfterIndex = state.chatHasNewer
      ? (page.nextAfterIndex ?? state.chatEndIndex)
      : null;
    if (page.revision > state.chatRevision) state.chatRevision = page.revision;
    if (page.activeStartSeq > 0) state.chatActiveStartSeq = page.activeStartSeq;
    if (!state.chatHasNewer) {
      state.chatFollowTail = true;
      state.chatFollowPausedByUser = false;
      state.chatUnreadNewCount = 0;
    }
    loaded = true;
  } catch (err) {
    if (err?.status !== 401)
      showToast(String(err?.message || t("remote.chatHistoryLoadError")), "error");
  } finally {
    state.chatLoadingNewer = false;
    onDone?.({ phase: "end", ok: loaded });
  }
}

async function expandSummaryMessage(clientId, convId, messageId, container) {
  if (!clientId || !convId || !messageId) return;
  if (state.chatHydratingMessageIds.has(messageId)) return;
  if (state.chatHydratedMessages.has(messageId)) {
    rerenderIfActive(clientId, "agent");
    return;
  }
  state.chatHydratingMessageIds.add(messageId);
  const btn = container?.querySelector(`[data-expand-msg-id="${CSS.escape(messageId)}"]`);
  if (btn) setButtonBusy(btn, true);
  try {
    const res = await api.getClientConversationMessage(clientId, convId, messageId);
    if (state.selectedClientId !== clientId || state.chatConvId !== convId) return;
    if (res?.message) {
      const hydratedMsg = res.truncated ? { ...res.message, detailTruncated: true } : res.message;
      cacheHydratedMessage(messageId, {
        message: hydratedMsg,
        toolResults: Array.isArray(res.toolResults) ? res.toolResults : [],
        truncated: Boolean(res.truncated),
      });
      // Patch ONLY the target bubble in place (O(1) DOM update without scrolling!).
      const existingBubble = container?.querySelector(
        `[data-chat-msg-id="${CSS.escape(messageId)}"]`,
      );
      if (existingBubble && existingBubble.parentElement) {
        const toolMap = new Map();
        for (const tr of Array.isArray(res.toolResults) ? res.toolResults : []) {
          const cid = String(tr?.toolCallId || tr?.toolResult?.toolCallId || tr?.id || "");
          if (cid) toolMap.set(cid, tr);
        }
        const wrapper = document.createElement("div");
        wrapper.innerHTML = renderChatMessageBubble(hydratedMsg, toolMap);
        const nextBubble = wrapper.firstElementChild;
        if (nextBubble) {
          existingBubble.replaceWith(nextBubble);
          bindMarkdownCopyButtons(nextBubble, safeCopy);
          nextBubble.querySelectorAll("[data-chat-copy]").forEach((copyBtn) => {
            copyBtn.addEventListener("click", async () => {
              await safeCopy(copyBtn.getAttribute("data-chat-copy") || "", copyBtn);
            });
          });
          nextBubble.querySelectorAll("[data-toggle-compaction-id]").forEach((toggleBtn) => {
            toggleBtn.addEventListener("click", () => {
              const cid = toggleBtn.getAttribute("data-toggle-compaction-id") || "";
              if (!cid) return;
              if (state.chatExpandedCompactionIds.has(cid)) {
                state.chatExpandedCompactionIds.delete(cid);
              } else {
                state.chatExpandedCompactionIds.add(cid);
              }
              rerenderIfActive(clientId, "agent");
            });
          });
          return;
        }
      }
      rerenderIfActive(clientId, "agent");
    }
  } catch (err) {
    if (err?.status !== 401) {
      showToast(String(err?.message || t("remote.summaryLoadFailed")), "error");
    }
  } finally {
    state.chatHydratingMessageIds.delete(messageId);
    if (btn?.isConnected) setButtonBusy(btn, false);
  }
}

function dedupePrependMessages(olderMessages, currentMessages) {
  const existingIds = new Set(
    currentMessages.map((m) => (m?.id ? String(m.id) : "")).filter(Boolean),
  );
  const incoming = [];
  const seenIncoming = new Set();
  for (const msg of olderMessages) {
    if (!msg || typeof msg !== "object") continue;
    const id = msg.id ? String(msg.id) : "";
    if (id) {
      if (existingIds.has(id) || seenIncoming.has(id)) continue;
      seenIncoming.add(id);
    }
    incoming.push(msg);
  }
  return {
    incoming,
    merged: [...incoming, ...currentMessages],
  };
}

async function loadConversationDetail(clientId, convId, onDone) {
  if (!clientId || !convId) return;
  const reqId = ++state.convReqSeq;
  state.selectedConvId = convId;
  state.convDetailLoading = true;
  state.convDetailError = null;
  onDone?.();
  try {
    const res = await api.getClientConversation(clientId, convId, {
      limit: CHAT_HISTORY_PAGE_SIZE,
    });
    if (
      reqId !== state.convReqSeq ||
      state.selectedClientId !== clientId ||
      state.selectedConvId !== convId
    ) {
      return;
    }
    const page = parseConversationPage(res);
    state.convDetail = {
      ...page.conv,
      messages: page.messages,
      totalMessages: page.totalMessages,
      startIndex: page.startIndex,
      nextBeforeIndex: page.nextBeforeIndex,
      hasMore: page.hasMore,
      truncated: page.truncated,
      loadingEarlier: false,
      earlierError: null,
    };
  } catch (err) {
    if (
      reqId !== state.convReqSeq ||
      state.selectedClientId !== clientId ||
      state.selectedConvId !== convId
    ) {
      return;
    }
    state.convDetail = null;
    state.convDetailError = captureError(err, "error.convDetailFailed");
    if (err?.status !== 401) showToast(formatCapturedError(state.convDetailError), "error");
  } finally {
    if (reqId === state.convReqSeq && state.selectedClientId === clientId) {
      state.convDetailLoading = false;
      onDone?.();
    }
  }
}

async function loadEarlierConversationDetail(clientId, convId, onDone) {
  const detail = state.convDetail;
  if (!clientId || !convId || !detail || state.convDetailLoading || detail.loadingEarlier) return;
  const requestedBefore = detail.nextBeforeIndex;
  if (!detail.hasMore || typeof requestedBefore !== "number" || requestedBefore <= 0) return;

  const baseReqSeq = state.convReqSeq;
  detail.loadingEarlier = true;
  detail.earlierError = null;
  onDone?.();
  try {
    const res = await api.getClientConversation(clientId, convId, {
      limit: CHAT_HISTORY_PAGE_SIZE,
      beforeIndex: requestedBefore,
    });
    if (
      baseReqSeq !== state.convReqSeq ||
      state.selectedClientId !== clientId ||
      state.selectedConvId !== convId ||
      !state.convDetail
    ) {
      return;
    }
    const page = parseConversationPage(res);
    const { merged } = dedupePrependMessages(page.messages, state.convDetail.messages || []);
    const candidateBefore = page.nextBeforeIndex ?? page.startIndex;
    const madeProgress =
      typeof candidateBefore === "number" &&
      candidateBefore < requestedBefore &&
      page.messages.length > 0;
    const hasMore = Boolean(page.hasMore && madeProgress && candidateBefore > 0);
    state.convDetail = {
      ...state.convDetail,
      ...page.conv,
      messages: merged,
      totalMessages: Math.max(
        state.convDetail.totalMessages || 0,
        page.totalMessages,
        merged.length,
      ),
      startIndex: Math.min(state.convDetail.startIndex ?? page.startIndex, page.startIndex),
      nextBeforeIndex: hasMore ? candidateBefore : null,
      hasMore,
      truncated: Boolean(state.convDetail.truncated || page.truncated),
      loadingEarlier: false,
      earlierError: null,
    };
  } catch (err) {
    if (
      baseReqSeq === state.convReqSeq &&
      state.selectedClientId === clientId &&
      state.selectedConvId === convId &&
      state.convDetail
    ) {
      state.convDetail.loadingEarlier = false;
      state.convDetail.earlierError = String(
        err?.message || t("remote.chatHistoryLoadEarlierFailed"),
      );
      if (err?.status !== 401) showToast(state.convDetail.earlierError, "error");
    }
  } finally {
    if (
      baseReqSeq === state.convReqSeq &&
      state.selectedClientId === clientId &&
      state.selectedConvId === convId
    ) {
      if (state.convDetail) state.convDetail.loadingEarlier = false;
      onDone?.();
    }
  }
}

function isEditingInside(container) {
  const active = document.activeElement;
  if (!active || !container.contains(active)) return false;
  return ["INPUT", "TEXTAREA", "SELECT"].includes(active.tagName);
}

function formatConvShort(convId) {
  if (!convId) return "";
  const s = String(convId);
  const bare = s.replace(/^(?:conversation_|conv_)/, "");
  if (bare.length <= 12) return `conv:${bare}`;
  return `conv:${bare.slice(0, 6)}…${bare.slice(-4)}`;
}

function getFreshClient(ctx, clientId = state.selectedClientId) {
  const activeCtx = state.lastCtx || ctx;
  if (!clientId || !activeCtx) return null;
  const list = activeCtx.getClients ? activeCtx.getClients() : activeCtx.clients || [];
  return list.find((c) => c.clientId === clientId) || null;
}

function rerenderIfActive(expectedClientId, expectedSubTab = null, restoreFocusSel = null) {
  const container = state.lastContainer;
  const ctx = state.lastCtx;
  if (!container?.isConnected || container.dataset.view !== "remote" || !ctx) return;
  if (expectedClientId && state.selectedClientId !== expectedClientId) return;
  if (expectedSubTab && state.subTab !== expectedSubTab) return;
  const client = getFreshClient(ctx, state.selectedClientId);
  if (!client) return;
  renderSubTabBody(container, client, ctx, false);
  if (restoreFocusSel) {
    container.querySelector(restoreFocusSel)?.focus();
  }
}

function patchActiveRecentTasks() {
  const container = state.lastContainer;
  const ctx = state.lastCtx;
  if (!container?.isConnected || !["remote", "tasks"].includes(container.dataset.view) || !ctx)
    return;
  patchRecentTasksCard(container, ctx, getLocale());
}

function computeTabsSig(client) {
  const tabs = Array.isArray(client?.tabs) ? client.tabs : [];
  return tabs
    .map(
      (tb) =>
        `${tb.tabId}|${tb.title || ""}|${tb.url || ""}|${tb.state || ""}|${tb.activeConvId || ""}`,
    )
    .join(";;");
}

function syncActiveTaskToChat(task) {
  if (!task || !doesTaskBelongToClient(task, state.selectedClientId)) return;
  const resolvedConvId = String(task.resolvedConvId || "").trim();
  if (resolvedConvId && state.chatConvId !== resolvedConvId) {
    const prevKey = sessionQueueKey(state.selectedClientId, state.chatConvId);
    const nextKey = sessionQueueKey(state.selectedClientId, resolvedConvId);
    if (prevKey !== nextKey && state.queueBySession.has(prevKey)) {
      const prevQ = state.queueBySession.get(prevKey);
      const nextQ = getSessionQueue(state.selectedClientId, resolvedConvId);
      if (prevQ?.items?.length) {
        nextQ.items.push(...prevQ.items);
        prevQ.items = [];
      }
      state.queueBySession.delete(prevKey);
    }
    state.chatConvId = resolvedConvId;
    if (state.convMode !== "id" || !state.convIdInput.trim()) {
      state.convMode = "id";
      state.convIdInput = resolvedConvId;
      state.convIdEntryOpen = false;
      const container = state.lastContainer;
      const ctx = state.lastCtx;
      ctx?.onSelectConv?.(resolvedConvId);
      if (container?.isConnected && state.subTab === "agent" && ctx) {
        const client = getFreshClient(ctx, state.selectedClientId);
        if (client) patchAgentConvChrome(container, client, ctx);
      }
    }
  }
  if (!isTaskActive(task) && state.action === "agent.steer") {
    state.action = "agent.run";
  }
  if (resolvedConvId) {
    for (const item of state.chatLocalTurns) {
      if (
        !item.convId &&
        (!item.clientId || item.clientId === state.selectedClientId) &&
        (item.taskId === task.taskId || !item.taskId)
      ) {
        item.convId = resolvedConvId;
      }
    }
  }
  const turn = state.chatLocalTurns.find((item) => item.taskId === task.taskId);
  if (turn) {
    const streamMatchesTask = Boolean(task.taskId && state.streamTaskId === task.taskId);
    turn.status = task.status;
    if (resolvedConvId && !turn.convId) turn.convId = resolvedConvId;
    const replyText = getStreamReplyOnlyText(task);
    if (replyText) turn.reply = replyText;
    const errText = getActiveTaskErrorText(task);
    if (errText) turn.error = errText;
    if (streamMatchesTask && state.streamReasoning) turn.reasoning = state.streamReasoning;
    if (streamMatchesTask && state.streamSteps.length > 0) {
      turn.steps = state.streamSteps.map((s) => ({ ...s }));
    }
  }
}

function dispatchQueuedFollowUp(clientId, convId, itemId, mode, ctx, triggerBtn = null) {
  if (!clientId || !itemId) return Promise.resolve(false);
  const liveContainer = state.lastContainer;
  if (!liveContainer?.isConnected || liveContainer.dataset.view !== "remote") {
    return Promise.resolve(false);
  }
  if (state.selectedClientId !== clientId || getSelectedRemoteConvId() !== convId) {
    return Promise.resolve(false);
  }
  if (state.dispatchingByClient.has(clientId)) {
    return Promise.resolve(false);
  }
  if (
    mode === "run" &&
    doesTaskBelongToClient(state.activeTask, clientId) &&
    isTaskActive(state.activeTask)
  ) {
    return Promise.resolve(false);
  }
  const initialQ = state.queueBySession.get(sessionQueueKey(clientId, convId));
  const target = initialQ?.items.find((it) => it.id === itemId);
  if (!target?.text) return Promise.resolve(false);
  const text = target.text;

  const findLiveQueueWithItem = (extraConvId = "") => {
    const keys = new Set([
      sessionQueueKey(clientId, convId),
      sessionQueueKey(clientId, getSelectedRemoteConvId()),
      ...(extraConvId ? [sessionQueueKey(clientId, extraConvId)] : []),
    ]);
    for (const key of keys) {
      const entry = state.queueBySession.get(key);
      if (entry?.items.some((it) => it.id === itemId)) return entry;
    }
    return null;
  };

  let handledFailure = false;
  const pauseIfStillPresent = () => {
    if (handledFailure) return;
    handledFailure = true;
    const liveQ = findLiveQueueWithItem();
    if (liveQ) {
      liveQ.paused = true;
    }
  };

  return dispatchRemoteInstruction(clientId, text, {
    mode,
    ctx,
    fromQueue: true,
    triggerBtn,
    onSuccess: (createdTask) => {
      const liveQ = findLiveQueueWithItem(String(createdTask?.resolvedConvId || "").trim());
      if (liveQ) {
        liveQ.items = liveQ.items.filter((it) => it.id !== itemId);
        if (mode === "run" || liveQ.items.length === 0) {
          liveQ.paused = false;
        }
      }
    },
    onFailure: () => {
      pauseIfStillPresent();
    },
  }).then((ok) => {
    if (!ok && !handledFailure) {
      pauseIfStillPresent();
      rerenderIfActive(clientId, "agent");
    }
    return ok;
  });
}

function handleActiveTaskTerminal(task, clientId, ctx) {
  scheduleTasksRefreshFromWs();
  const liveCtx = state.lastCtx || ctx;
  if (!task || !doesTaskBelongToClient(task, state.selectedClientId)) return;

  syncActiveTaskToChat(task);
  const activeConvId = String(task.resolvedConvId || getSelectedRemoteConvId() || "").trim();
  const q = state.queueBySession.get(sessionQueueKey(clientId, activeConvId));

  if (task.status === "completed") {
    const fresh = getFreshClient(liveCtx, clientId);
    if (fresh?.online && activeConvId) {
      if (state.chatFollowTail && !state.chatHasNewer && state.chatFilter === "all") {
        // Zero-storm convergence: keep the already-received local turn visible immediately and
        // coalesce a lightweight `afterIndex` incremental sync (with tail overlap for in-place updates).
        scheduleIncrementalHistorySync(clientId, activeConvId, 0, { overlapTail: true });
        rerenderIfActive(clientId, "agent");
      } else {
        // User is reading older history: never hijack scroll or hammer the extension SW.
        state.chatUnreadNewCount += 1;
        updateJumpBottomVisibility(state.lastContainer);
        patchLiveDockDom();
      }
    } else {
      rerenderIfActive(clientId, "agent");
    }
    if (q && q.items.length > 0 && !q.paused && !state.dispatchingByClient.has(clientId)) {
      const nextItemId = q.items[0]?.id;
      if (nextItemId) {
        setTimeout(() => {
          if (
            !state.lastContainer?.isConnected ||
            state.lastContainer.dataset.view !== "remote" ||
            state.selectedClientId !== clientId ||
            getSelectedRemoteConvId() !== activeConvId ||
            state.dispatchingByClient.has(clientId)
          ) {
            return;
          }
          const liveQ = state.queueBySession.get(sessionQueueKey(clientId, activeConvId));
          if (!liveQ || liveQ.paused || !liveQ.items.some((it) => it.id === nextItemId)) {
            return;
          }
          if (
            doesTaskBelongToClient(state.activeTask, clientId) &&
            isTaskActive(state.activeTask)
          ) {
            return;
          }
          void dispatchQueuedFollowUp(clientId, activeConvId, nextItemId, "run", liveCtx);
        }, 120);
      }
    }
  } else {
    if (q && q.items.length > 0) {
      q.paused = true;
    }
    const fresh = getFreshClient(liveCtx, clientId);
    if (
      fresh?.online &&
      activeConvId &&
      state.chatFollowTail &&
      !state.chatHasNewer &&
      state.chatFilter === "all"
    ) {
      // Converge any in-place streaming message persisted in history on failed/cancelled terminal!
      scheduleIncrementalHistorySync(clientId, activeConvId, 0, { overlapTail: true });
    }
    if (!state.chatFollowTail) {
      state.chatUnreadNewCount += 1;
      updateJumpBottomVisibility(state.lastContainer);
      patchLiveDockDom();
    } else {
      rerenderIfActive(clientId, "agent");
    }
  }
}

async function cancelActiveTask(clientId, btn = null) {
  const taskId = state.activeTask?.taskId;
  if (!taskId || (btn && btn.disabled) || state.cancellingTaskId === taskId) return;
  state.stopConfirmTaskId = null;
  state.cancellingTaskId = taskId;
  if (btn) setButtonBusy(btn, true);
  try {
    const res = await api.cancelTask(taskId);
    const alreadyTerminal = res?.task && !isTaskActive(res.task);
    if (res?.task) {
      upsertTask(res.task);
      if (state.activeTask?.taskId === taskId && isTaskActive(state.activeTask)) {
        state.activeTask = res.task;
        syncActiveTaskToChat(res.task);
        if (!isTaskActive(res.task)) closeRemoteStream();
        patchStreamDom();
      }
    }
    showToast(
      alreadyTerminal ? t("remote.toastTaskCancelled") : t("remote.toastCancelRequested"),
      "warning",
    );
  } catch (err) {
    if (err?.status !== 401) {
      showToast(err.message || t("remote.cancelFailed"), "error");
    }
  } finally {
    if (state.cancellingTaskId === taskId) state.cancellingTaskId = null;
    if (btn?.isConnected) setButtonBusy(btn, false);
    if (state.selectedClientId === clientId) {
      syncComposerRightControls(state.lastContainer);
    }
  }
}

async function dispatchRemoteInstruction(clientId, rawText, opts = {}) {
  if (state.dispatchingByClient.has(clientId)) return false;
  const container = state.lastContainer;
  const liveCtx = opts.ctx || state.lastCtx;
  const client = getFreshClient(liveCtx, clientId);
  const text = String(rawText ?? state.prompt).trim();
  if (!text) {
    showToast(t("remote.enterInstruction"), "error");
    container?.querySelector("#rc-prompt")?.focus();
    return false;
  }
  const effectiveAction =
    opts.mode === "steer"
      ? "agent.steer"
      : state.action === "tab.open_run"
        ? "tab.open_run"
        : "agent.run";

  if (effectiveAction === "tab.open_run" && !state.openUrl.trim()) {
    showToast(t("remote.openUrlRequired"), "error");
    container?.querySelector("#rc-open-url")?.focus();
    return false;
  }
  if (state.convMode === "id" && !state.convIdInput.trim()) {
    showToast(t("remote.convIdRequired"), "error");
    container?.querySelector("#rc-conv-id")?.focus();
    return false;
  }
  let notBefore;
  if (!opts.fromQueue && effectiveAction !== "agent.steer" && state.scheduleAt) {
    const parsed = Date.parse(state.scheduleAt);
    const nowMs = Date.now();
    if (!Number.isFinite(parsed) || parsed <= nowMs || parsed > nowMs + MAX_SCHEDULE_AHEAD_MS) {
      showToast(t("remote.scheduleInvalid"), "error");
      container?.querySelector("#rc-schedule-at")?.focus();
      return false;
    }
    notBefore = Math.floor(parsed);
  }
  if (!opts.fromQueue && state.parentTaskId) {
    const parent = state.parentTaskId;
    if (
      !(await openConfirmDialog({
        title: t("tasks.follow"),
        description: `${t("tasks.parent")} · ${parent} → ${client?.clientName || clientId} (${clientId})`,
        confirmLabel: t("tasks.follow"),
      })) ||
      state.selectedClientId !== clientId ||
      state.parentTaskId !== parent ||
      state.dispatchingByClient.has(clientId)
    ) {
      return false;
    }
  }

  state.dispatchingByClient.add(clientId);
  const btn = opts.triggerBtn || container?.querySelector("#rc-dispatch");
  if (btn) setButtonBusy(btn, true, t("remote.dispatching"));
  try {
    const effectiveTabId = resolveEffectiveDispatchTabId(client, { effectiveAction });
    const payload = {
      action: effectiveAction,
      ...(state.parentTaskId ? { parentTaskId: state.parentTaskId } : {}),
      target: {
        clientId,
        ...(effectiveTabId ? { tabId: effectiveTabId } : {}),
        conversation: {
          mode: state.convMode,
          ...(state.convMode === "id" ? { id: state.convIdInput.trim() } : {}),
        },
      },
      input: {
        text,
        ...(effectiveAction === "tab.open_run" ? { url: state.openUrl.trim() } : {}),
      },
      ...(notBefore !== undefined ? { notBefore } : {}),
    };
    const res = await api.createTask(payload);
    opts.onSuccess?.(res.task);
    if (state.parentTaskId === payload.parentTaskId) {
      state.parentTaskId = "";
      state.parentTaskSummary = "";
    }
    if (!opts.fromQueue && state.prompt.trim() === text) {
      state.prompt = "";
      persistSessionDraft(clientId, getSelectedRemoteConvId(), "");
    }
    if (notBefore !== undefined) {
      state.scheduleAt = "";
      state.scheduleOpen = false;
    }
    state.convPickerOpen = false;
    state.targetPickerOpen = false;
    upsertTask(res.task);
    const liveContainer = state.lastContainer;
    const canShowStream =
      state.selectedClientId === clientId &&
      Boolean(liveContainer?.isConnected) &&
      liveContainer.dataset.view === "remote";
    if (canShowStream) {
      const currentConvId = String(
        res.task.resolvedConvId || getSelectedRemoteConvId() || "",
      ).trim();
      if (effectiveAction === "agent.steer") {
        // Steer injects into the active run: attach to the active turn in chronological order
        // (after original prompt, before live output) and never overwrite or restart the stream.
        const activeMatchesConv =
          !currentConvId ||
          !state.activeTask?.resolvedConvId ||
          state.activeTask.resolvedConvId === currentConvId;
        const canAttachToActive =
          Boolean(state.activeTask) &&
          isTaskActive(state.activeTask) &&
          doesTaskBelongToClient(state.activeTask, clientId) &&
          activeMatchesConv;
        if (canAttachToActive) {
          let activeTurn = state.chatLocalTurns.find(
            (item) => item.taskId === state.activeTask.taskId,
          );
          if (!activeTurn) {
            activeTurn = {
              taskId: state.activeTask.taskId,
              clientId,
              convId: String(state.activeTask.resolvedConvId || currentConvId || "").trim(),
              prompt: String(state.activeTask.input?.text || "").trim(),
              reply: getStreamReplyOnlyText(state.activeTask),
              error: getActiveTaskErrorText(state.activeTask),
              reasoning: state.streamReasoning,
              steps: state.streamSteps.map((s) => ({ ...s })),
              steers: [],
              status: state.activeTask.status,
              createdAt: state.activeTask.createdAt || Date.now(),
              ...captureHistoryBaseline(
                String(state.activeTask.resolvedConvId || currentConvId || "").trim(),
              ),
            };
            state.chatLocalTurns.push(activeTurn);
          }
          if (!Array.isArray(activeTurn.steers)) activeTurn.steers = [];
          if (!activeTurn.steers.some((s) => s.taskId === res.task.taskId)) {
            activeTurn.steers.push({
              taskId: res.task.taskId,
              prompt: text,
              status: res.task.status,
              createdAt: res.task.createdAt || Date.now(),
            });
          }
        } else {
          if (state.activeTask && state.activeTask.taskId !== res.task.taskId) {
            flushActiveTaskToLocalTurns(state.activeTask, clientId, currentConvId);
          }
          state.chatLocalTurns.push({
            taskId: res.task.taskId,
            clientId,
            convId: currentConvId,
            prompt: text,
            reply: "",
            error: "",
            reasoning: "",
            steps: [],
            steers: [],
            isSteer: true,
            status: res.task.status,
            createdAt: res.task.createdAt || Date.now(),
            ...captureHistoryBaseline(currentConvId),
          });
          state.activeTask = res.task;
          state.streamJustCreated = true;
          attachTaskStream(res.task.taskId, (doneTask) =>
            handleActiveTaskTerminal(doneTask, clientId, liveCtx),
          );
          syncActiveTaskToChat(res.task);
        }
        showToast(`${t("remote.steerNow")} · ${res.task.taskId}`, "success");
      } else {
        if (state.activeTask && state.activeTask.taskId !== res.task.taskId) {
          flushActiveTaskToLocalTurns(state.activeTask, clientId, currentConvId);
        }
        state.chatLocalTurns.push({
          taskId: res.task.taskId,
          clientId,
          convId: currentConvId,
          prompt: text,
          reply: "",
          error: "",
          reasoning: "",
          steps: [],
          steers: [],
          status: res.task.status,
          createdAt: res.task.createdAt || Date.now(),
          ...captureHistoryBaseline(currentConvId),
        });
        state.activeTask = res.task;
        state.streamJustCreated = true;
        attachTaskStream(res.task.taskId, (doneTask) =>
          handleActiveTaskTerminal(doneTask, clientId, liveCtx),
        );
        syncActiveTaskToChat(res.task);
        showToast(`${t("remote.dispatchedPrefix")} ${res.task.taskId}`, "success");
      }
    } else if (liveContainer?.isConnected && liveContainer.dataset.view === "remote") {
      patchActiveRecentTasks();
    }
    return true;
  } catch (err) {
    opts.onFailure?.(err);
    if (err?.status !== 401) {
      if (opts.fromQueue) {
        const msg = err?.message
          ? `${t("remote.queueDispatchFailedVerify")} · ${err.message}`
          : t("remote.queueDispatchFailedVerify");
        showToast(msg, "error");
      } else {
        showToast(err.message || t("remote.dispatchFailed"), "error");
      }
    }
    return false;
  } finally {
    state.dispatchingByClient.delete(clientId);
    const activeEl = document.activeElement;
    const preservePromptFocus =
      activeEl?.id === "rc-prompt" && state.lastContainer?.contains(activeEl);
    const selStart = preservePromptFocus ? activeEl.selectionStart : null;
    const selEnd = preservePromptFocus ? activeEl.selectionEnd : null;
    if (state.selectedClientId === clientId || state.streamJustCreated) {
      rerenderIfActive(null, "agent");
      if (preservePromptFocus) {
        const nextPrompt = state.lastContainer?.querySelector("#rc-prompt");
        if (nextPrompt) {
          nextPrompt.focus({ preventScroll: true });
          if (typeof selStart === "number" && typeof selEnd === "number") {
            nextPrompt.setSelectionRange(selStart, selEnd);
          }
        }
      }
    }
    state.streamJustCreated = false;
  }
}

function matchesLegacyChatFilter(msg, filter) {
  if (!msg || typeof msg !== "object" || filter === "all") return true;
  if (filter === "compactions") {
    return Boolean(
      msg.isCompactionSummary ||
        msg.role === "compaction" ||
        msg.kind === "compaction" ||
        (msg.role === "system" &&
          typeof msg.content === "string" &&
          /compaction|上下文压缩|历史摘要/i.test(msg.content)),
    );
  }
  if (filter === "errors") {
    if (msg.status === "error" || msg.runOutcome === "failed" || msg.runOutcome === "error") {
      return true;
    }
    if (msg.toolSummary && Number(msg.toolSummary.errorCount || 0) > 0) return true;
    if (msg.role === "tool" && typeof msg.content === "string") {
      if (/"ok"\s*:\s*false\b|"error"\s*:/i.test(msg.content)) return true;
    }
    if (Array.isArray(msg.toolCalls)) {
      for (const tc of msg.toolCalls) {
        if (tc?.status === "error" || tc?.error) return true;
      }
    }
    return false;
  }
  return true;
}

async function loadChatHistory(clientId, convId, onDone, opts = {}) {
  if (!clientId || !convId) return;
  const reqId = ++state.chatReqSeq;
  state.chatEarlierReqSeq += 1;
  clearIncrementalSyncTimer();
  const convChanged = state.chatConvId !== convId;
  state.chatConvId = convId;
  const nextFilter =
    opts.filter === "errors" || opts.filter === "compactions" || opts.filter === "all"
      ? opts.filter
      : opts.preserveFilter
        ? state.chatFilter
        : "all";
  state.chatFilter = nextFilter;
  if (convChanged || opts.fresh) {
    state.chatHydratedMessages.clear();
    state.chatHydratingMessageIds.clear();
    state.chatExpandedCompactionIds.clear();
  }
  state.chatLoading = true;
  state.chatLoadingEarlier = false;
  state.chatLoadingNewer = false;
  state.chatHistoryError = null;
  state.chatEarlierError = null;
  state.chatShowAllHistory = false;
  state.chatPrependAnchor = null;
  const isJumpMode = typeof opts.aroundIndex === "number" && Number.isFinite(opts.aroundIndex);
  state.chatJumpTargetIndex = isJumpMode ? Math.max(0, Math.floor(opts.aroundIndex)) : null;
  if (convChanged || opts.resetFollowTail) {
    state.chatFollowPausedByUser = false;
  }
  state.chatFollowTail = !isJumpMode && nextFilter === "all" && !state.chatFollowPausedByUser;
  state.chatUnreadNewCount = 0;
  syncConvLiveChannel();
  let loaded = false;
  onDone?.({ phase: "start", ok: false });
  try {
    const res = await api.getClientConversation(clientId, convId, {
      limit: CHAT_HISTORY_PAGE_SIZE,
      mode: "summary",
      ...(nextFilter !== "all" ? { filter: nextFilter } : {}),
      ...(isJumpMode ? { aroundIndex: Math.max(0, Math.floor(opts.aroundIndex)) } : {}),
      ...(opts.fresh ? { fresh: true } : {}),
    });
    if (
      reqId !== state.chatReqSeq ||
      state.selectedClientId !== clientId ||
      state.chatConvId !== convId
    ) {
      return;
    }
    const page = parseConversationPage(res);
    const isLegacySliceResponse = res?.mode === undefined && res?.filter === undefined;
    let effectiveMessages = page.messages;
    if (isJumpMode && isLegacySliceResponse) {
      const targetIdx = Math.max(0, Math.floor(opts.aroundIndex));
      if (targetIdx < page.startIndex || targetIdx >= page.endIndex) {
        state.chatJumpTargetIndex = null;
        if (!page.hasNewer && nextFilter === "all" && !state.chatFollowPausedByUser) {
          state.chatFollowTail = true;
        }
        showToast(t("remote.legacyJumpUnsupported"), "info");
      }
    }
    if (nextFilter !== "all" && res?.filter !== nextFilter) {
      effectiveMessages = page.messages.filter((m) => matchesLegacyChatFilter(m, nextFilter));
      showToast(t("remote.legacyFilterWindowOnly"), "info");
    }
    state.chatMessages = effectiveMessages;
    state.chatTotalMessages = page.totalMessages;
    state.chatStartIndex = page.startIndex;
    state.chatEndIndex = page.endIndex;
    state.chatNextBeforeIndex = page.nextBeforeIndex;
    state.chatNextAfterIndex = page.nextAfterIndex;
    state.chatHasMore = page.hasMore;
    state.chatHasNewer = page.hasNewer;
    state.chatRevision = page.revision;
    state.chatActiveStartSeq = page.activeStartSeq;
    state.chatMode = page.mode;
    state.chatTruncated = page.truncated;
    state.chatHistoryError = null;
    state.chatEarlierError = null;
    if (page.hasNewer) {
      state.chatFollowTail = false;
    }
    loaded = true;
    if (page.conv.title && !state.convLabel) {
      state.convLabel = String(page.conv.title);
    }
  } catch (err) {
    if (
      reqId === state.chatReqSeq &&
      state.selectedClientId === clientId &&
      state.chatConvId === convId
    ) {
      const msg = String(err?.message || "");
      const notFound = err?.status === 404 || /not found/i.test(msg);
      state.chatHistoryError = {
        notFound,
        message: msg || t("remote.chatHistoryLoadError"),
      };
    }
  } finally {
    if (reqId === state.chatReqSeq && state.selectedClientId === clientId) {
      state.chatLoading = false;
      onDone?.({ phase: "end", ok: loaded });
    }
  }
}

function captureChatScrollAnchor(listEl) {
  if (!listEl) return null;
  const nonToolCandidates = [];
  const toolCandidates = [];
  if (typeof listEl.querySelectorAll === "function") {
    const listRect =
      typeof listEl.getBoundingClientRect === "function" ? listEl.getBoundingClientRect() : null;
    const items = listEl.querySelectorAll("[data-chat-msg-id]");
    for (const itemEl of items) {
      const msgIdAttr = itemEl.getAttribute?.("data-chat-msg-id") || "";
      if (!msgIdAttr) continue;
      let relTop = null;
      if (listRect && typeof itemEl.getBoundingClientRect === "function") {
        const itemRect = itemEl.getBoundingClientRect();
        if (itemRect.bottom >= listRect.top) {
          relTop = itemRect.top - listRect.top;
        }
      } else if (typeof itemEl.offsetTop === "number") {
        if (itemEl.offsetTop >= listEl.scrollTop) {
          relTop = itemEl.offsetTop - listEl.scrollTop;
        }
      }
      if (relTop === null) continue;
      const isToolBubble = Boolean(
        itemEl.classList?.contains("df-chat-bubble-tool") ||
          itemEl.getAttribute?.("data-chat-role") === "tool",
      );
      const bucket = isToolBubble ? toolCandidates : nonToolCandidates;
      if (bucket.length < 3) {
        bucket.push({ anchorMsgId: msgIdAttr, anchorRelTop: relTop });
      }
      if (nonToolCandidates.length >= 3) break;
    }
  }
  const anchorCandidates = [...nonToolCandidates, ...toolCandidates].slice(0, 4);
  const primary = anchorCandidates[0] || { anchorMsgId: "", anchorRelTop: 0 };
  return {
    prevScrollHeight: listEl.scrollHeight,
    prevScrollTop: listEl.scrollTop,
    anchorMsgId: primary.anchorMsgId,
    anchorRelTop: primary.anchorRelTop,
    anchorCandidates,
  };
}

function patchPagingButtonLoading(container, selector, loadingText) {
  const btn = container?.querySelector(selector);
  if (!btn) return;
  btn.disabled = true;
  btn.innerHTML = `<span class="df-inline-spinner" aria-hidden="true"></span><span>${esc(loadingText)}</span>`;
}

async function loadEarlierChatHistory(clientId, convId, onDone) {
  if (
    !clientId ||
    !convId ||
    state.chatLoading ||
    state.chatLoadingEarlier ||
    state.chatLoadingNewer
  ) {
    return;
  }
  const requestedBefore = state.chatNextBeforeIndex;
  if (!state.chatHasMore || typeof requestedBefore !== "number" || requestedBefore <= 0) return;

  const baseReqSeq = state.chatReqSeq;
  const earlierReqSeq = ++state.chatEarlierReqSeq;
  const expectedStartIndex = state.chatStartIndex;
  state.chatLoadingEarlier = true;
  state.chatEarlierError = null;
  state.chatFollowTail = false;
  onDone?.({ phase: "start", ok: false });
  let loaded = false;
  try {
    const res = await api.getClientConversation(clientId, convId, {
      limit: CHAT_HISTORY_PAGE_SIZE,
      beforeIndex: requestedBefore,
      mode: "summary",
      ...(state.chatFilter !== "all" ? { filter: state.chatFilter } : {}),
    });
    if (
      baseReqSeq !== state.chatReqSeq ||
      earlierReqSeq !== state.chatEarlierReqSeq ||
      state.selectedClientId !== clientId ||
      state.chatConvId !== convId ||
      state.chatStartIndex !== expectedStartIndex
    ) {
      return;
    }
    const page = parseConversationPage(res);
    const effectivePageMessages =
      state.chatFilter !== "all" && res?.filter !== state.chatFilter
        ? page.messages.filter((m) => matchesLegacyChatFilter(m, state.chatFilter))
        : page.messages;
    const listEl = state.lastContainer?.querySelector("#rc-chat-messages");
    const anchor = captureChatScrollAnchor(listEl);
    const { incoming, merged } = dedupePrependMessages(
      effectivePageMessages,
      state.chatMessages || [],
    );
    state.chatMessages = merged;
    if (incoming.length > 0) {
      for (const turn of state.chatLocalTurns) {
        if (
          doesLocalTurnBelongToView(turn, clientId, convId) &&
          typeof turn.historyBaselineCount === "number" &&
          turn.historyBaselineCount > 0
        ) {
          turn.historyBaselineCount += incoming.length;
        }
      }
    }
    const candidateBefore = page.nextBeforeIndex ?? page.startIndex;
    const madeProgress =
      typeof candidateBefore === "number" &&
      candidateBefore < requestedBefore &&
      (state.chatFilter !== "all" || page.messages.length > 0);
    state.chatTotalMessages = Math.max(state.chatTotalMessages, page.totalMessages, merged.length);
    state.chatStartIndex = Math.min(state.chatStartIndex, page.startIndex);
    state.chatHasMore = Boolean(page.hasMore && madeProgress && candidateBefore > 0);
    state.chatNextBeforeIndex = state.chatHasMore ? candidateBefore : null;
    enforceBidirectionalWindow("prepend");
    state.chatTruncated = Boolean(state.chatTruncated || page.truncated);
    state.chatShowAllHistory = true;
    state.chatEarlierError = null;
    state.chatPrependAnchor = anchor;
    loaded = true;
  } catch (err) {
    if (
      baseReqSeq === state.chatReqSeq &&
      earlierReqSeq === state.chatEarlierReqSeq &&
      state.selectedClientId === clientId &&
      state.chatConvId === convId
    ) {
      state.chatEarlierError = String(err?.message || t("remote.chatHistoryLoadEarlierFailed"));
      if (err?.status !== 401) showToast(state.chatEarlierError, "error");
    }
  } finally {
    if (
      baseReqSeq === state.chatReqSeq &&
      earlierReqSeq === state.chatEarlierReqSeq &&
      state.selectedClientId === clientId
    ) {
      state.chatLoadingEarlier = false;
      onDone?.({ phase: "end", ok: loaded });
    }
  }
}

function reconcileClientTabs(client) {
  const tabs = Array.isArray(client?.tabs) ? client.tabs : [];
  const supportsDirect = clientSupportsDirectChat(client);
  if (state.tabId === REMOTE_AGENT_TAB_ID) {
    if (!supportsDirect) {
      state.tabId = "";
      state.tabAutoBound = false;
    }
  } else if (state.tabId && !tabs.some((tb) => String(tb.tabId) === String(state.tabId))) {
    state.tabId = "";
    state.tabAutoBound = false;
  }
  if (!state.tabId && !state.tabModeExplicit && client?.online && supportsDirect) {
    state.tabId = REMOTE_AGENT_TAB_ID;
  }
  if (state.evalTabId && !tabs.some((tb) => String(tb.tabId) === String(state.evalTabId))) {
    state.evalTabId = null;
  }
}

export function renderRemoteView(container, ctx, opts = {}) {
  state.lastContainer = container;
  state.lastCtx = ctx;
  const clients = ctx.clients || [];
  const locale = getLocale();

  const prevClientId = state.selectedClientId;
  let clientFellBack = false;
  if (clients.length > 0 && !clients.some((c) => c.clientId === state.selectedClientId)) {
    selectRemoteClient(clients[0].clientId);
    clientFellBack = true;
  } else if (clients.length === 0 && state.selectedClientId !== null) {
    selectRemoteClient(null);
    closeRemoteStream();
    clearRemoteStreamBuffer();
    state.activeTask = null;
    clientFellBack = true;
  }
  if (clientFellBack) {
    if (prevClientId) {
      dismissAllDialogs();
      if (opts.isPoll) showToast(t("remote.clientDisconnected"), "info");
    }
    ctx.onSelectClient?.(state.selectedClientId);
  }

  const selectedClient = clients.find((c) => c.clientId === state.selectedClientId) || null;
  if (selectedClient) {
    if (state.pendingConvHistoryLoad && state.chatConvId) {
      const tabMatch = resolveUniqueTabForConversation(selectedClient, state.chatConvId);
      state.tabId = tabMatch.tabId || resolveDefaultComposerTarget(selectedClient);
      state.tabAutoBound = tabMatch.autoBound;
    }
    reconcileClientTabs(selectedClient);
  }

  const clientChanged =
    prevClientId !== state.selectedClientId ||
    state.lastRenderedClientId !== state.selectedClientId;
  state.lastRenderedClientId = state.selectedClientId;

  if (clientChanged && state.remoteTaskScope === "device") {
    state.offset = 0;
    state.tasksReqSeq += 1;
    state.tasksLoading = false;
    state.tasksLoaded = false;
    state.tasks = [];
    state.inspectedTaskId = null;
  }
  if (!state.tasksLoaded && !state.tasksLoading) {
    void loadTasks(() => patchActiveRecentTasks());
  }

  const onlineTransitioned =
    Boolean(selectedClient) &&
    !clientChanged &&
    state.prevSelectedOnline !== null &&
    state.prevSelectedOnline !== Boolean(selectedClient.online);
  const directCapChanged =
    Boolean(selectedClient) &&
    !clientChanged &&
    state.prevSupportsDirect !== null &&
    state.prevSupportsDirect !== clientSupportsDirectChat(selectedClient);
  if (opts.isPoll && onlineTransitioned && !selectedClient.online) {
    showToast(t("remote.clientWentOffline"), "info");
  }
  state.prevSelectedOnline = selectedClient ? Boolean(selectedClient.online) : null;
  state.prevSupportsDirect = selectedClient ? clientSupportsDirectChat(selectedClient) : null;
  if (clientChanged && selectedClient?.synthetic && state.subTab !== "trajectories") {
    state.subTab = "trajectories";
  }

  const hasRoot = Boolean(container.querySelector("#rc-layout-root"));
  const hasClientPane = Boolean(container.querySelector("#rc-tabs-bar"));
  const paneMismatch = hasClientPane !== Boolean(selectedClient);
  const clientTrajs = selectedClient
    ? getClientTrajectories(selectedClient, ctx.trajectories || [], clients)
    : [];
  const onlineCount = clients.filter((c) => c.online).length;

  // On background 6s poll: update in-place only if selected client, online status & capabilities haven't changed
  if (
    opts.isPoll &&
    hasRoot &&
    !paneMismatch &&
    !clientChanged &&
    !onlineTransitioned &&
    !directCapChanged
  ) {
    patchFleetRail(container, ctx, locale);
    if (selectedClient) {
      const tabsBtn = container.querySelector("#rc-tab-tabs");
      if (tabsBtn) {
        tabsBtn.innerHTML = renderSubTabLabelMarkup(
          t("remote.tabTabs"),
          t("remote.tabTabsShort"),
          (selectedClient.tabs || []).length,
        );
      }
      const trajBtn = container.querySelector("#rc-tab-trajectories");
      if (trajBtn) {
        trajBtn.innerHTML = renderSubTabLabelMarkup(
          t("remote.tabTraj"),
          t("remote.tabTrajShort"),
          clientTrajs.length,
        );
      }
      positionTabIndicator(container.querySelector("#rc-tabs-bar"), false);
      const nextTabsSig = computeTabsSig(selectedClient);
      const tabsChanged = nextTabsSig !== state.lastTabsSig;
      if (state.subTab === "tabs" && selectedClient.online) {
        const modalOpen = Boolean(document.querySelector(".df-dialog-modal"));
        if ((tabsChanged || state.tabsRenderDeferred) && !modalOpen) {
          patchTabsListCard(container, selectedClient, ctx);
        }
      } else if (state.subTab === "trajectories") {
        renderSubTabBody(container, selectedClient, ctx, false);
      } else if (state.subTab === "agent" && selectedClient.online) {
        if (!state.convPickerOpen) {
          const convSlot = container.querySelector("#rc-conv-chip-slot");
          if (convSlot) {
            convSlot.innerHTML = renderConvChipMarkup(selectedClient, ctx);
            bindConvChipEvents(container, selectedClient, ctx);
          }
          syncConvCrumbDom(container, selectedClient, ctx);
        }
        if (!state.targetPickerOpen) {
          const chipSlot = container.querySelector("#rc-target-chip-slot");
          if (chipSlot) {
            chipSlot.innerHTML = renderTargetChipMarkup(selectedClient);
            bindTargetChipEvents(container, selectedClient, ctx);
          }
        }
      }
    }
    return;
  }

  releaseTasksDrawerTrap();
  releaseMobileFleetDismiss();

  const fleetCountText =
    clients.length > 0 && onlineCount !== clients.length
      ? `${onlineCount}/${clients.length}`
      : String(clients.length);
  const mobileSelectedLabel = selectedClient
    ? formatClientLabel(selectedClient, clients)
    : t("remote.clients");

  container.innerHTML = `
    <div class="df-remote-layout ${state.fleetCollapsed ? "is-fleet-collapsed" : ""}" id="rc-layout-root">
      <div class="df-fleet-rail ${state.mobileFleetOpen ? "is-mobile-open" : ""}" id="rc-fleet-rail">
        <div class="df-mobile-fleet-bar" id="rc-mobile-fleet-bar">
          <button type="button" class="df-mobile-fleet-toggle" id="rc-mobile-fleet-toggle" aria-expanded="${String(state.mobileFleetOpen)}" aria-controls="rc-fleet-list" aria-label="${esc(t("remote.mobileFleetToggle"))}">
            <span class="df-live-dot ${selectedClient?.online ? "" : "is-off"}" id="rc-mobile-fleet-dot"></span>
            <span class="df-mobile-fleet-name truncate" id="rc-mobile-fleet-name" title="${esc(selectedClient?.clientName || selectedClient?.clientId || t("remote.clients"))}">${esc(mobileSelectedLabel)}</span>
            <span class="df-nav-badge ${onlineCount > 0 ? "is-live" : ""}" id="rc-mobile-fleet-count">${esc(fleetCountText)}</span>
            <span class="df-mobile-fleet-chevron" aria-hidden="true">${icon("chevron")}</span>
          </button>
          ${
            selectedClient
              ? `<button type="button" class="df-btn df-btn-ghost df-btn-sm df-btn-icon" id="rc-mobile-copy-cid" aria-label="${esc(t("common.copyId"))}" title="${esc(selectedClient.clientId)}">${icon("copy")}</button>`
              : ""
          }
          <button type="button" class="df-btn df-btn-ghost df-btn-sm df-btn-icon" id="rc-mobile-refresh-fleet" aria-label="${esc(t("common.refresh"))}" title="${esc(t("common.refresh"))}">
            ${icon("refresh")}
          </button>
        </div>
        <div class="df-card-header">
          <div class="df-card-title">
            <span>${esc(t("remote.clients"))}</span>
            <span class="df-nav-badge ${onlineCount > 0 ? "is-live" : ""}" id="rc-fleet-count">${esc(fleetCountText)}</span>
          </div>
          <div class="df-fleet-rail-actions">
            <button type="button" class="df-btn df-btn-ghost df-btn-sm df-btn-icon" id="rc-refresh-fleet" aria-label="${esc(t("common.refresh"))}" title="${esc(t("common.refresh"))}">
              ${icon("refresh")}
            </button>
            <button type="button" class="df-btn df-btn-ghost df-btn-sm df-btn-icon df-fleet-collapse-btn" id="rc-fleet-collapse" aria-label="${esc(t("remote.collapseFleet"))}" aria-controls="rc-fleet-rail" aria-expanded="${String(!state.fleetCollapsed)}" title="${esc(t("remote.collapseFleet"))}">
              ${icon("panelLeftClose")}
            </button>
          </div>
        </div>
        <div class="df-scroll-pane" id="rc-fleet-list" role="listbox" aria-label="${esc(t("remote.clients"))}">
          ${renderFleetListMarkup(clients, locale)}
        </div>
      </div>

      <div class="df-remote-main" id="rc-remote-main">
        ${
          selectedClient
            ? `
          <div class="df-remote-tabs-header">
            <button type="button" class="df-btn df-btn-ghost df-btn-sm df-fleet-expand-btn" id="rc-fleet-expand" aria-label="${esc(t("remote.expandFleet"))}" aria-controls="rc-fleet-rail" aria-expanded="${String(!state.fleetCollapsed)}" title="${esc(t("remote.expandFleet"))}">
              ${icon("panelLeftOpen")}<span>${esc(t("remote.fleetShort"))}</span>
            </button>
            <div class="df-tabs" id="rc-tabs-bar" role="tablist">
              <button type="button" class="df-tab ${state.subTab === "agent" ? "is-active" : ""}" role="tab" id="rc-tab-agent" aria-controls="rc-remote-body" aria-selected="${state.subTab === "agent"}" data-subtab="agent">${renderSubTabLabelMarkup(t("remote.tabAgent"), t("remote.tabAgentShort"))}</button>
              <button type="button" class="df-tab ${state.subTab === "tabs" ? "is-active" : ""}" role="tab" id="rc-tab-tabs" aria-controls="rc-remote-body" aria-selected="${state.subTab === "tabs"}" data-subtab="tabs">${renderSubTabLabelMarkup(t("remote.tabTabs"), t("remote.tabTabsShort"), (selectedClient.tabs || []).length)}</button>
              <button type="button" class="df-tab ${state.subTab === "convs" ? "is-active" : ""}" role="tab" id="rc-tab-convs" aria-controls="rc-remote-body" aria-selected="${state.subTab === "convs"}" data-subtab="convs">${renderSubTabLabelMarkup(t("remote.tabConvs"), t("remote.tabConvsShort"))}</button>
              <button type="button" class="df-tab ${state.subTab === "trajectories" ? "is-active" : ""}" role="tab" id="rc-tab-trajectories" aria-controls="rc-remote-body" aria-selected="${state.subTab === "trajectories"}" data-subtab="trajectories">${renderSubTabLabelMarkup(t("remote.tabTraj"), t("remote.tabTrajShort"), clientTrajs.length)}</button>
            </div>
            <div class="df-remote-tabs-actions" id="rc-tasks-drawer-trigger-slot">${renderTasksDrawerTriggerMarkup()}</div>
          </div>
          <div class="df-remote-body" id="rc-remote-body" role="tabpanel" aria-labelledby="rc-tab-${esc(state.subTab)}"></div>
          <div id="rc-tasks-drawer-host"></div>`
            : renderNoClientPane(locale)
        }
      </div>
    </div>
  `;

  bindFleetEvents(container, ctx);

  if (selectedClient) {
    bindTasksDrawerTrigger(container, ctx);
    if (state.recentTasksOpen) {
      syncTasksDrawer(container, ctx, locale, { focus: false });
    }
    const tabsBar = container.querySelector("#rc-tabs-bar");
    bindTablistKeys(tabsBar);
    positionTabIndicator(tabsBar, false);
    requestAnimationFrame(() => syncTabsScrollMask(tabsBar));

    tabsBar?.querySelectorAll("[data-subtab]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const next = btn.getAttribute("data-subtab");
        if (state.subTab === next) return;
        state.subTab = next;
        tabsBar.querySelectorAll("[data-subtab]").forEach((el) => {
          const active = el === btn;
          el.classList.toggle("is-active", active);
          el.setAttribute("aria-selected", String(active));
          el.tabIndex = active ? 0 : -1;
        });
        const bodyEl = container.querySelector("#rc-remote-body");
        if (bodyEl) bodyEl.setAttribute("aria-labelledby", `rc-tab-${next}`);
        positionTabIndicator(tabsBar, true);
        const liveCtx = state.lastCtx || ctx;
        const curClient = getFreshClient(liveCtx);
        if (!curClient) return;
        renderSubTabBody(container, curClient, liveCtx, true);
        if (
          next === "convs" &&
          curClient.online &&
          state.convs.length === 0 &&
          !state.convsLoading
        ) {
          const cid = curClient.clientId;
          void loadConversations(cid, () => rerenderIfActive(cid, "convs"));
        }
      });
    });

    renderSubTabBody(container, selectedClient, ctx, false);
    if (state.pendingConvHistoryLoad && state.chatConvId) {
      const targetConvId = state.chatConvId;
      const cid = selectedClient.clientId;
      state.pendingConvHistoryLoad = false;
      if (selectedClient.online) {
        void loadChatHistory(cid, targetConvId, () => rerenderIfActive(cid, "agent"));
      }
    }
    if (state.pendingPromptFocus && state.subTab === "agent") {
      state.pendingPromptFocus = false;
      requestAnimationFrame(() => {
        container.querySelector("#rc-prompt")?.focus();
      });
    }
    if (
      state.activeTask &&
      isTaskActive(state.activeTask) &&
      !hasPendingOrActiveRemoteStream(state.activeTask.taskId)
    ) {
      const cid = selectedClient.clientId;
      attachTaskStream(state.activeTask.taskId, (doneTask) =>
        handleActiveTaskTerminal(doneTask, cid, ctx),
      );
      patchStreamDom();
      patchActiveRecentTasks();
    }
    if (clientChanged && state.subTab === "convs" && selectedClient.online && !state.convsLoading) {
      const cid = selectedClient.clientId;
      void loadConversations(cid, () => rerenderIfActive(cid, "convs"));
    }
    if (
      state.subTab === "agent" &&
      selectedClient.online &&
      !selectedClient.synthetic &&
      state.convsFetchedForClient !== selectedClient.clientId &&
      !state.convsLoading
    ) {
      const cid = selectedClient.clientId;
      state.convsFetchedForClient = cid;
      void loadConversations(
        cid,
        () => {
          const liveContainer = state.lastContainer;
          const liveCtx = state.lastCtx || ctx;
          if (
            liveContainer?.isConnected &&
            state.selectedClientId === cid &&
            state.subTab === "agent"
          ) {
            const fresh = getFreshClient(liveCtx, cid);
            if (fresh) patchAgentConvChrome(liveContainer, fresh, liveCtx);
          }
        },
        { silent: true },
      );
    }
  } else {
    bindRecentTasksCard(container, ctx, locale);
  }
}

function renderSubTabBody(container, client, ctx, animate = false) {
  const bodyEl = container.querySelector("#rc-remote-body");
  if (!bodyEl) return;
  const locale = getLocale();
  const prevScroll = animate ? 0 : bodyEl.scrollTop;
  const prevStreamOut = bodyEl.querySelector("#rc-stream-output");
  const prevStreamPinned = prevStreamOut
    ? prevStreamOut.scrollHeight - prevStreamOut.scrollTop - prevStreamOut.clientHeight < 36
    : false;
  const prevStreamScroll = prevStreamOut ? prevStreamOut.scrollTop : 0;
  const prevChatList = bodyEl.querySelector("#rc-chat-messages");
  const prevChatPinned = prevChatList
    ? prevChatList.scrollHeight - prevChatList.scrollTop - prevChatList.clientHeight < 48
    : true;
  const prevChatScroll = prevChatList ? prevChatList.scrollTop : 0;
  const prevFpPre = bodyEl.querySelector("#fp-output-card pre");
  const prevFpScroll = prevFpPre ? prevFpPre.scrollTop : 0;

  const isAgentChatPane = state.subTab === "agent" && !client.synthetic;
  bodyEl.classList.toggle("is-agent-chat", isAgentChatPane);

  if (state.subTab === "agent") {
    bodyEl.innerHTML = renderAgentSubTab(client, locale, ctx);
  } else if (state.subTab === "tabs") {
    state.lastTabsSig = computeTabsSig(client);
    bodyEl.innerHTML = client.online
      ? renderTabsSubTab(client)
      : renderOfflineLiveUnavailable(client, locale);
  } else if (state.subTab === "trajectories") {
    bodyEl.innerHTML = renderClientTrajectoriesSubTab(client, ctx, locale);
  } else {
    bodyEl.innerHTML = client.online
      ? renderConvsSubTab(client, locale)
      : renderOfflineLiveUnavailable(client, locale);
  }

  bodyEl.scrollTop = prevScroll;
  const nextStreamOut = bodyEl.querySelector("#rc-stream-output");
  if (nextStreamOut && prevStreamOut) {
    nextStreamOut.scrollTop = prevStreamPinned ? nextStreamOut.scrollHeight : prevStreamScroll;
  }
  const nextChatList = bodyEl.querySelector("#rc-chat-messages");
  if (nextChatList) {
    if (state.chatJumpTargetIndex !== null) {
      const targetIdx = state.chatJumpTargetIndex;
      state.chatJumpTargetIndex = null;
      const targetEl = nextChatList.querySelector(`[data-chat-msg-index="${targetIdx}"]`);
      if (targetEl) {
        targetEl.classList?.add("is-jump-target");
        if (typeof targetEl.scrollIntoView === "function") {
          targetEl.scrollIntoView({ block: "center" });
        } else if (typeof targetEl.offsetTop === "number") {
          nextChatList.scrollTop = Math.max(
            0,
            targetEl.offsetTop - Math.floor((nextChatList.clientHeight || 0) / 3),
          );
        }
      }
    } else if (state.chatPrependAnchor) {
      const { prevScrollHeight, prevScrollTop, anchorMsgId, anchorRelTop, anchorCandidates } =
        state.chatPrependAnchor;
      state.chatPrependAnchor = null;
      let restoredByAnchor = false;
      const candidates =
        Array.isArray(anchorCandidates) && anchorCandidates.length > 0
          ? anchorCandidates
          : anchorMsgId
            ? [{ anchorMsgId, anchorRelTop }]
            : [];
      for (const cand of candidates) {
        if (!cand?.anchorMsgId) continue;
        const anchorEl = nextChatList.querySelector(
          `[data-chat-msg-id="${CSS.escape(cand.anchorMsgId)}"]`,
        );
        if (!anchorEl) continue;
        if (
          typeof nextChatList.getBoundingClientRect === "function" &&
          typeof anchorEl.getBoundingClientRect === "function"
        ) {
          const listRect = nextChatList.getBoundingClientRect();
          const itemRect = anchorEl.getBoundingClientRect();
          if (listRect.height > 0 || itemRect.top !== 0) {
            nextChatList.scrollTop = Math.max(
              0,
              nextChatList.scrollTop + (itemRect.top - listRect.top - cand.anchorRelTop),
            );
            restoredByAnchor = true;
            break;
          }
        } else if (typeof anchorEl.offsetTop === "number") {
          nextChatList.scrollTop = Math.max(0, anchorEl.offsetTop - cand.anchorRelTop);
          restoredByAnchor = true;
          break;
        }
      }
      if (!restoredByAnchor) {
        const delta = Math.max(0, nextChatList.scrollHeight - prevScrollHeight);
        nextChatList.scrollTop = prevScrollTop + delta;
      }
    } else if (state.chatHasNewer || !state.chatFollowTail) {
      nextChatList.scrollTop = prevChatList ? prevChatScroll : 0;
    } else {
      nextChatList.scrollTop =
        !prevChatList || prevChatPinned || state.streamJustCreated
          ? nextChatList.scrollHeight
          : prevChatScroll;
    }
  }
  syncConvLiveChannel();
  const nextFpPre = bodyEl.querySelector("#fp-output-card pre");
  if (nextFpPre && prevFpPre) {
    nextFpPre.scrollTop = prevFpScroll;
  }

  if (animate) {
    bodyEl.classList.remove("df-view-enter");
    void bodyEl.offsetWidth;
    bodyEl.classList.add("df-view-enter");
  }

  bodyEl.querySelectorAll("[data-switch-subtab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const targetTab = btn.getAttribute("data-switch-subtab");
      container.querySelector(`[data-subtab="${CSS.escape(targetTab)}"]`)?.click();
    });
  });

  if (state.subTab === "agent") {
    bindAgentSubTab(container, client, ctx);
  } else if (state.subTab === "tabs") {
    if (client.online) bindTabsSubTab(container, client, ctx);
  } else if (state.subTab === "trajectories") {
    bindClientTrajectoriesSubTab(container, client, ctx);
  } else {
    if (client.online) bindConvsSubTab(container, client, ctx);
  }
}

function renderFleetItemMarkup(c, allClients, locale) {
  const isOnline = Boolean(c.online);
  const label = formatClientLabel(c, allClients);
  const lastTs = isOnline ? c.updatedAt : c.lastSeenAt || c.updatedAt;
  const trajCnt = Number(c.trajectoryCount || 0);
  const taskCnt = Number(c.taskCount || 0);
  return `
    <div class="df-fleet-item ${isOnline ? "" : "is-offline"} ${c.clientId === state.selectedClientId ? "is-selected" : ""}" role="option" aria-selected="${c.clientId === state.selectedClientId}" tabindex="-1" data-client-id="${esc(c.clientId)}">
      <div class="df-row-title">
        <span class="df-live-dot ${isOnline ? "" : "is-off"}"></span>
        <span class="truncate" title="${esc(c.clientName || c.clientId)}">${esc(label)}</span>
      </div>
      <div class="df-row-meta">
        ${
          isOnline
            ? `<span class="mono truncate" style="max-width:116px" title="${esc(c.clientId)}">${esc(shortClientId(c.clientId))}</span>
               <span>${esc(formatTabCount((c.tabs || []).length))}</span>`
            : `${c.extensionVersion ? `<span class="mono">v${esc(c.extensionVersion)}</span>` : ""}
               ${trajCnt > 0 ? `<span>${formatNumber(trajCnt)} ${esc(t("fleet.trajUnit"))}</span>` : ""}
               ${taskCnt > 0 ? `<span>${formatNumber(taskCnt)} ${esc(t("fleet.taskUnit"))}</span>` : ""}`
        }
      </div>
      <div class="df-row-meta">
        <span>${lastTs ? esc(formatRelativeTime(lastTs, locale)) : "—"}</span>
        ${c.a2aVersion === "1.0" ? `<span class="df-pill df-pill-accent">${esc(t("remote.a2aBadge"))}</span>` : ""}
        ${c.synthetic ? `<span class="df-pill">${esc(t("fleet.syntheticBadge"))}</span>` : ""}
      </div>
    </div>`;
}

function renderFleetListMarkup(clients, locale) {
  if (clients.length === 0) {
    return renderEmptyState({
      iconName: "remote",
      title: t("remote.noClients"),
      compact: true,
    });
  }
  const online = clients.filter((c) => c.online);
  const offline = clients.filter((c) => !c.online);
  const offlineOpen =
    state.offlineRailOpen !== null
      ? state.offlineRailOpen
      : online.length === 0 ||
        offline.length <= 8 ||
        offline.some((c) => c.clientId === state.selectedClientId);

  let html = "";
  if (online.length > 0) {
    html += `<div class="df-fleet-group-label"><span>${esc(t("remote.onlineGroup"))}</span><span class="mono">${online.length}</span></div>`;
    html += online.map((c) => renderFleetItemMarkup(c, clients, locale)).join("");
  }
  if (offline.length > 0) {
    html += `
      <details class="df-fleet-group" id="rc-offline-group" ${offlineOpen ? "open" : ""}>
        <summary class="df-fleet-group-summary">
          ${icon("chevron")}
          <span>${esc(t("remote.offlineGroup"))}</span>
          <span class="mono" style="margin-left:auto">${offline.length}</span>
        </summary>
        ${offline.map((c) => renderFleetItemMarkup(c, clients, locale)).join("")}
      </details>
    `;
  }
  return html;
}

function patchFleetRail(container, ctx, locale) {
  const clients = ctx.clients || [];
  const onlineCount = clients.filter((c) => c.online).length;
  const countText =
    clients.length > 0 && onlineCount !== clients.length
      ? `${onlineCount}/${clients.length}`
      : String(clients.length);
  const badgeClass = `df-nav-badge ${onlineCount > 0 ? "is-live" : ""}`;
  const countEl = container.querySelector("#rc-fleet-count");
  if (countEl) {
    countEl.textContent = countText;
    countEl.className = badgeClass;
  }
  const mobileCountEl = container.querySelector("#rc-mobile-fleet-count");
  if (mobileCountEl) {
    mobileCountEl.textContent = countText;
    mobileCountEl.className = badgeClass;
  }
  const selectedClient = clients.find((c) => c.clientId === state.selectedClientId) || null;
  const mobileDot = container.querySelector("#rc-mobile-fleet-dot");
  if (mobileDot) {
    mobileDot.className = `df-live-dot ${selectedClient?.online ? "" : "is-off"}`;
  }
  const mobileName = container.querySelector("#rc-mobile-fleet-name");
  if (mobileName) {
    mobileName.textContent = selectedClient
      ? formatClientLabel(selectedClient, clients)
      : t("remote.clients");
  }
  const listEl = container.querySelector("#rc-fleet-list");
  if (listEl) {
    const focusedClientId = listEl.contains(document.activeElement)
      ? document.activeElement?.getAttribute?.("data-client-id") || null
      : null;
    const prevScroll = listEl.scrollTop;
    listEl.innerHTML = renderFleetListMarkup(clients, locale);
    listEl.scrollTop = prevScroll;
    bindFleetSelection(container, ctx);
    if (focusedClientId) {
      const nextFocus =
        listEl.querySelector(`[data-client-id="${CSS.escape(focusedClientId)}"]`) ||
        listEl.querySelector("[data-client-id]");
      nextFocus?.focus({ preventScroll: true });
    }
  }
}

function bindFleetSelection(container, ctx) {
  const listEl = container.querySelector("#rc-fleet-list");
  bindRovingListbox(listEl, "[data-client-id]");
  container.querySelector("#rc-offline-group")?.addEventListener("toggle", (e) => {
    state.offlineRailOpen = e.currentTarget.open;
  });
  container.querySelectorAll("[data-client-id]").forEach((el) => {
    const activate = () => {
      const liveCtx = state.lastCtx || ctx;
      const nextId = el.getAttribute("data-client-id");
      state.mobileFleetOpen = false;
      releaseMobileFleetDismiss();
      selectRemoteClient(nextId);
      liveCtx.onSelectClient?.(nextId);
      renderRemoteView(container, liveCtx, { isPoll: false });
      const nextClient = (liveCtx.clients || []).find((c) => c.clientId === nextId);
      if (state.subTab === "convs" && nextId && nextClient?.online) {
        void loadConversations(nextId, () => rerenderIfActive(nextId, "convs"));
      }
    };
    el.addEventListener("click", activate);
    el.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        activate();
      }
    });
  });
}

function setFleetCollapsed(container, next, persist = true) {
  const collapsed = Boolean(next);
  state.fleetCollapsed = collapsed;
  if (persist) {
    safeSetStorage(FLEET_COLLAPSED_STORAGE_KEY, collapsed ? "1" : "0");
  }
  const root = container?.querySelector("#rc-layout-root");
  root?.classList.toggle("is-fleet-collapsed", collapsed);
  const collapseBtn = container?.querySelector("#rc-fleet-collapse");
  if (collapseBtn) collapseBtn.setAttribute("aria-expanded", String(!collapsed));
  const expandBtn = container?.querySelector("#rc-fleet-expand");
  if (expandBtn) expandBtn.setAttribute("aria-expanded", String(!collapsed));
  if (fleetSyncTimer) clearTimeout(fleetSyncTimer);
  const resyncTabs = () => {
    const tabsBar = container?.querySelector("#rc-tabs-bar");
    if (!tabsBar) return;
    positionTabIndicator(tabsBar, false);
    syncTabsScrollMask(tabsBar);
  };
  requestAnimationFrame(resyncTabs);
  fleetSyncTimer = setTimeout(() => {
    fleetSyncTimer = null;
    resyncTabs();
  }, 240);
}

function setMobileFleetOpen(container, next) {
  const open = Boolean(next);
  state.mobileFleetOpen = open;
  const rail = container?.querySelector("#rc-fleet-rail");
  rail?.classList.toggle("is-mobile-open", open);
  const toggleBtn = container?.querySelector("#rc-mobile-fleet-toggle");
  if (toggleBtn) toggleBtn.setAttribute("aria-expanded", String(open));
  releaseMobileFleetDismiss();
  if (open && typeof document !== "undefined") {
    const onPointerDown = (e) => {
      const liveRail = container?.querySelector("#rc-fleet-rail");
      if (!liveRail || !liveRail.contains?.(e.target)) {
        setMobileFleetOpen(container, false);
      }
    };
    const onKeyDown = (e) => {
      if (e.key === "Escape") {
        setMobileFleetOpen(container, false);
        container?.querySelector("#rc-mobile-fleet-toggle")?.focus?.();
      }
    };
    document.addEventListener?.("pointerdown", onPointerDown);
    document.addEventListener?.("keydown", onKeyDown);
    unbindMobileFleetDismiss = () => {
      document.removeEventListener?.("pointerdown", onPointerDown);
      document.removeEventListener?.("keydown", onKeyDown);
    };
  }
}

function bindRefreshFleetBtn(btn, ctx) {
  btn?.addEventListener("click", (e) => {
    const targetBtn = e.currentTarget;
    targetBtn.classList.add("is-refreshing");
    targetBtn.disabled = true;
    const started = Date.now();
    const liveCtx = state.lastCtx || ctx;
    void Promise.resolve(liveCtx.refreshAll()).finally(() => {
      const wait = Math.max(0, 420 - (Date.now() - started));
      setTimeout(() => {
        targetBtn.classList.remove("is-refreshing");
        targetBtn.disabled = false;
      }, wait);
    });
  });
}

function bindFleetEvents(container, ctx) {
  bindRefreshFleetBtn(container.querySelector("#rc-refresh-fleet"), ctx);
  bindRefreshFleetBtn(container.querySelector("#rc-mobile-refresh-fleet"), ctx);
  container.querySelector("#rc-mobile-fleet-toggle")?.addEventListener("click", () => {
    setMobileFleetOpen(container, !state.mobileFleetOpen);
  });
  container.querySelector("#rc-mobile-copy-cid")?.addEventListener("click", () => {
    const liveCtx = state.lastCtx || ctx;
    const cur = getFreshClient(liveCtx);
    if (cur?.clientId) void safeCopy(cur.clientId);
  });
  if (state.mobileFleetOpen) {
    setMobileFleetOpen(container, true);
  }
  container.querySelector("#rc-fleet-collapse")?.addEventListener("click", () => {
    setFleetCollapsed(container, true, true);
    requestAnimationFrame(() => container.querySelector("#rc-fleet-expand")?.focus());
  });
  container.querySelector("#rc-fleet-expand")?.addEventListener("click", () => {
    setFleetCollapsed(container, false, true);
    requestAnimationFrame(() => container.querySelector("#rc-fleet-collapse")?.focus());
  });
  bindFleetSelection(container, ctx);
}

function renderNoClientPane(locale) {
  return `
    <div class="df-remote-body">
      <details class="df-setup-card" ${state.taskTotal ? "" : "open"}>
        <summary>
        <div style="display:flex;align-items:center;gap:10px">
          <div class="df-empty-icon" style="margin-bottom:0">${icon("remote")}</div>
          <div>
            <div style="font-size:14px;font-weight:600">${esc(t("remote.setupTitle"))}</div>
            <div class="muted" style="font-size:12px">${esc(t("remote.selectClient"))}</div>
          </div>
        </div>
        </summary><div class="df-setup-steps">
          <div class="df-setup-step">
            <span class="df-step-num">1</span>
            <div style="font-size:12px;color:var(--text-secondary)">${esc(t("remote.setupStep1"))}</div>
          </div>
          <div class="df-setup-step">
            <span class="df-step-num">2</span>
            <div style="font-size:12px;color:var(--text-secondary)">${esc(t("remote.setupStep2"))}</div>
          </div>
          <div class="df-setup-step">
            <span class="df-step-num">3</span>
            <div style="font-size:12px;color:var(--text-secondary)">${esc(t("remote.setupStep3"))}</div>
          </div>
        </div>
      </details>
      <div id="rc-tasks-slot">${renderRecentTasksCard(locale)}</div>
    </div>
  `;
}

function formatCompactScheduleLabel(rawValue) {
  if (!rawValue) return t("remote.scheduleShort");
  const d = new Date(rawValue);
  if (Number.isNaN(d.getTime())) return t("remote.scheduleShort");
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  const hh = String(d.getHours()).padStart(2, "0");
  const min = String(d.getMinutes()).padStart(2, "0");
  return `${mm}/${dd} ${hh}:${min}`;
}

function buildConvPickerItems(client, ctx) {
  const knownConvs = collectClientConversations(client, state.convs);
  const activeConvId =
    state.chatConvId || (state.convMode === "id" ? state.convIdInput.trim() : "");
  const activeInKnown = Boolean(activeConvId && knownConvs.some((cv) => cv.id === activeConvId));
  const activeConvTitle = activeConvId
    ? resolveConversationTitle(
        activeConvId,
        client,
        state.convs,
        ctx?.trajectories || [],
        state.convLabel,
      )
    : "";
  const locale = getLocale();
  const items = [
    {
      kind: "last",
      value: "__last__",
      label: t("remote.convLast"),
      sub: t("remote.convLastDesc"),
      iconName: "arrowRight",
      active: !state.convIdEntryOpen && state.convMode === "last",
    },
    {
      kind: "new",
      value: "__new__",
      label: t("remote.chatNewConv"),
      sub: t("remote.convNewDesc"),
      iconName: "messageSquarePlus",
      active: !state.convIdEntryOpen && state.convMode === "new",
    },
  ];
  let recentAdded = false;
  if (activeConvId && !activeInKnown) {
    items.push({
      kind: "id",
      value: activeConvId,
      title: activeConvTitle,
      label: truncateLabel(activeConvTitle || formatConvShort(activeConvId), 40),
      sub: formatConvShort(activeConvId),
      iconName: "messageSquare",
      active: !state.convIdEntryOpen && state.convMode === "id",
      groupLabel: t("remote.chatConvGroupRecent"),
    });
    recentAdded = true;
  }
  for (const cv of knownConvs.slice(0, 15)) {
    const label = cv.title ? truncateLabel(cv.title, 40) : formatConvShort(cv.id);
    const relTime = cv.updatedAt ? formatRelativeTime(cv.updatedAt, locale) : "";
    const sub = cv.title ? relTime || formatConvShort(cv.id) : relTime;
    items.push({
      kind: "id",
      value: cv.id,
      title: cv.title || "",
      tooltip: cv.title ? `${cv.title} (${cv.id})` : cv.id,
      label,
      sub,
      iconName: "messageSquare",
      active: !state.convIdEntryOpen && state.convMode === "id" && activeConvId === cv.id,
      groupLabel: recentAdded ? "" : t("remote.chatConvGroupRecent"),
    });
    recentAdded = true;
  }
  items.push({
    kind: "manual",
    value: "__manual__",
    label: t("remote.chatConvManual"),
    sub: t("remote.convManualDesc"),
    iconName: "edit",
    active: Boolean(state.convIdEntryOpen),
    dividerBefore: true,
  });
  return items;
}

function getConvCrumbInfo(client, ctx) {
  const activeConvId =
    state.chatConvId || (state.convMode === "id" ? state.convIdInput.trim() : "");
  if (state.convIdEntryOpen) {
    const raw = state.convIdInput.trim();
    const label = raw ? truncateLabel(raw, 28) : t("remote.convId");
    return { iconName: "edit", label, title: raw || t("remote.chatConvManual"), accent: true };
  }
  if (state.convMode === "last") {
    return {
      iconName: "arrowRight",
      label: t("remote.convLast"),
      title: t("remote.convLastDesc"),
      accent: true,
    };
  }
  if (state.convMode === "id" && activeConvId) {
    const title = resolveConversationTitle(
      activeConvId,
      client,
      state.convs,
      ctx?.trajectories || [],
      state.convLabel,
    );
    const fullLabel = title || formatConvShort(activeConvId);
    return {
      iconName: "messageSquare",
      label: truncateLabel(fullLabel, 24),
      title: title ? `${title} (${activeConvId})` : activeConvId,
      accent: true,
    };
  }
  return {
    iconName: "messageSquarePlus",
    label: t("remote.chatNewConv"),
    title: t("remote.convNewDesc"),
    accent: false,
  };
}

function syncConvCrumbDom(container, client, ctx) {
  const crumb = container?.querySelector("#rc-conv-crumb");
  if (!crumb) return;
  const info = getConvCrumbInfo(client, ctx);
  crumb.title = info.title;
  const iconEl = crumb.querySelector(".df-chat-conv-crumb-icon");
  if (iconEl) iconEl.innerHTML = icon(info.iconName);
  const textEl = crumb.querySelector(".df-chat-conv-crumb-text");
  if (textEl) textEl.textContent = info.label;
}

function renderConvChipMarkup(client, ctx) {
  const info = getConvCrumbInfo(client, ctx);
  return `
    <button type="button" class="df-target-chip df-conv-chip ${info.accent ? "is-direct" : ""} ${state.convPickerOpen ? "is-open" : ""}" id="rc-conv-switcher" aria-haspopup="listbox" aria-expanded="${state.convPickerOpen}" aria-label="${esc(t("remote.chatConvSwitcher"))}" title="${esc(info.title)}">
      ${icon(info.iconName)}
      <span class="df-chip-k">${esc(t("remote.convChipPrefix"))}</span>
      <span class="truncate">${esc(info.label)}</span>
      <span class="df-target-chip-caret" aria-hidden="true">${icon("chevron")}</span>
    </button>
  `;
}

function renderConvPopoverMarkup(client, ctx) {
  if (!state.convPickerOpen) return "";
  const items = buildConvPickerItems(client, ctx);
  if (state.convPickerIndex >= items.length) state.convPickerIndex = -1;
  return `
    <div class="df-target-popover df-conv-popover" id="rc-conv-popover" role="listbox" aria-label="${esc(t("remote.convPickerTitle"))}">
      <div class="df-target-popover-head">${esc(t("remote.convPickerTitle"))}</div>
      <div class="df-target-popover-list">
        ${items
          .map((it, idx) => {
            const isSelected = state.convPickerIndex >= 0 && idx === state.convPickerIndex;
            const tooltip = it.tooltip || it.label;
            return `
              ${it.groupLabel ? `<div class="df-target-popover-group">${esc(it.groupLabel)}</div>` : ""}
              ${it.dividerBefore ? '<div class="df-target-popover-divider" role="separator"></div>' : ""}
              <button type="button" class="df-target-popover-item ${it.active ? "is-current" : ""} ${isSelected ? "is-highlighted" : ""}" role="option" aria-selected="${it.active}" data-conv-opt-idx="${idx}" data-conv-opt-kind="${esc(it.kind)}" title="${esc(tooltip)}">
                <span class="df-target-popover-icon">${icon(it.iconName)}</span>
                <span class="df-target-popover-main">
                  <span class="truncate">${esc(it.label)}</span>
                  ${it.sub ? `<span class="df-target-popover-sub truncate">${esc(it.sub)}</span>` : ""}
                </span>
                ${it.active ? `<span class="df-target-popover-check">${icon("check")}</span>` : ""}
              </button>
            `;
          })
          .join("")}
      </div>
    </div>
  `;
}

function buildTargetPickerItems(client) {
  const isOnline = Boolean(client?.online);
  const supportsDirect = clientSupportsDirectChat(client);
  const tabs = Array.isArray(client?.tabs) ? client.tabs : [];
  const inheritAvailable = isContextInheritAvailable();
  const inheritActive = isContextInheritActive();
  const activeConvId = getSelectedRemoteConvId();
  const items = [];
  if (state.targetPickerTrigger !== "at") {
    if (inheritAvailable) {
      const boundTab =
        state.convMode === "id" && activeConvId
          ? resolveUniqueTabForConversation(client, activeConvId)
          : { tabId: "", autoBound: false };
      items.push({
        kind: "inherit",
        value: "__inherit__",
        label: t("remote.contextInheritTitle"),
        sub: boundTab.tabId
          ? `${t("remote.contextInheritBoundTab")} #${boundTab.tabId}`
          : t("remote.contextInheritDesc"),
        iconName: "link",
        active: inheritActive,
      });
    }
    if (isOnline && supportsDirect) {
      items.push({
        kind: "direct",
        value: REMOTE_AGENT_TAB_ID,
        label: t("remote.modeDirect"),
        sub: t("remote.directAgentOption"),
        iconName: "sparkles",
        active: !inheritActive && resolveComposerMode(client) === "direct",
      });
    }
    items.push({
      kind: "tab",
      value: "",
      label: isOnline ? t("remote.anyTab") : t("remote.offlineAnyTab"),
      sub: "",
      iconName: "globe",
      active:
        !inheritActive &&
        resolveComposerMode(client) === "tab" &&
        (!state.tabId || state.tabId === REMOTE_AGENT_TAB_ID),
    });
    items.push({
      kind: "open_url",
      value: "__open_url__",
      label: t("remote.modeOpenUrl"),
      sub: t("remote.openUrlLabel"),
      iconName: "externalLink",
      active: resolveComposerMode(client) === "open_url",
    });
  }
  if (isOnline) {
    let tabGroupAdded = state.targetPickerTrigger === "at";
    for (const tab of tabs) {
      const tid = String(tab.tabId);
      items.push({
        kind: "tab_item",
        value: tid,
        label: truncateLabel(tab.title || tab.url || `${t("remote.tabPrefix")} #${tid}`, 42),
        sub: `#${tid}${tab.host ? ` · ${tab.host}` : ""}`,
        iconName: "globe",
        active:
          !inheritActive && resolveComposerMode(client) === "tab" && String(state.tabId) === tid,
        groupLabel: tabGroupAdded ? "" : t("remote.targetPickerTabs"),
      });
      tabGroupAdded = true;
    }
  }
  return items;
}

function renderTargetChipMarkup(client) {
  const isOnline = Boolean(client?.online);
  const mode = resolveComposerMode(client);
  const inheritActive = isContextInheritActive();
  const tabs = Array.isArray(client?.tabs) ? client.tabs : [];
  let chipIcon = "globe";
  let chipLabel = isOnline ? t("remote.targetChipAnyTab") : t("remote.offlineAnyTab");
  let chipTitle = chipLabel;

  if (inheritActive) {
    chipIcon = "link";
    chipLabel = t("remote.contextInheritChip");
    const activeConvId = getSelectedRemoteConvId();
    const boundTab =
      state.convMode === "id" && activeConvId
        ? resolveUniqueTabForConversation(client, activeConvId)
        : { tabId: "", autoBound: false };
    if (boundTab.tabId) {
      const matchedTab = tabs.find((tb) => String(tb.tabId) === String(boundTab.tabId));
      const tabDesc = matchedTab
        ? `#${matchedTab.tabId} · ${matchedTab.title || matchedTab.host || matchedTab.url || ""}`
        : `#${boundTab.tabId}`;
      chipTitle = `${t("remote.contextInheritTitle")} (${tabDesc})`;
    } else {
      chipTitle = `${t("remote.contextInheritTitle")} · ${t("remote.contextInheritDesc")}`;
    }
  } else if (mode === "direct") {
    chipIcon = "sparkles";
    chipLabel = t("remote.targetChipDirect");
    chipTitle = t("remote.directAgentOption");
  } else if (mode === "open_url") {
    chipIcon = "externalLink";
    chipLabel = state.openUrl.trim()
      ? truncateLabel(state.openUrl.trim().replace(/^https?:\/\//i, ""), 28)
      : t("remote.targetChipOpenUrl");
    chipTitle = state.openUrl.trim() || t("remote.modeOpenUrl");
  } else if (state.tabId && state.tabId !== REMOTE_AGENT_TAB_ID) {
    const matchedTab = tabs.find((tb) => String(tb.tabId) === String(state.tabId));
    if (matchedTab) {
      chipLabel = `#${matchedTab.tabId} · ${truncateLabel(matchedTab.title || matchedTab.host || matchedTab.url || t("remote.tabPrefix"), 22)}`;
      chipTitle = matchedTab.title || matchedTab.url || chipLabel;
    } else {
      chipLabel = `#${state.tabId}`;
      chipTitle = chipLabel;
    }
  }

  const chipAccent = inheritActive || mode === "direct";
  return `
    <button type="button" class="df-target-chip ${chipAccent ? "is-direct" : ""} ${state.targetPickerOpen ? "is-open" : ""}" id="rc-target-chip" aria-haspopup="listbox" aria-expanded="${state.targetPickerOpen}" aria-label="${esc(t("remote.targetPickerTitle"))}" title="${esc(chipTitle)}">
      ${icon(chipIcon)}
      <span class="df-chip-k">${esc(t("remote.contextChipPrefix"))}</span>
      <span class="truncate">${esc(chipLabel)}</span>
      <span class="df-target-chip-caret" aria-hidden="true">${icon("chevron")}</span>
    </button>
  `;
}

function renderTargetPopoverMarkup(client) {
  if (!state.targetPickerOpen) return "";
  const items = buildTargetPickerItems(client);
  if (state.targetPickerIndex >= items.length) state.targetPickerIndex = -1;
  const heading =
    state.targetPickerTrigger === "at"
      ? t("remote.targetPickerTabs")
      : t("remote.targetPickerTitle");
  return `
    <div class="df-target-popover" id="rc-target-popover" role="listbox" aria-label="${esc(heading)}">
      <div class="df-target-popover-head">${esc(heading)}</div>
      <div class="df-target-popover-list">
        ${
          items.length === 0
            ? `<div class="df-target-popover-empty">${esc(t("remote.targetPickerNoTabs"))}</div>`
            : items
                .map((it, idx) => {
                  const isSelected =
                    state.targetPickerIndex >= 0 && idx === state.targetPickerIndex;
                  return `
                    ${it.groupLabel ? `<div class="df-target-popover-group">${esc(it.groupLabel)}</div>` : ""}
                    <button type="button" class="df-target-popover-item ${it.active ? "is-current" : ""} ${isSelected ? "is-highlighted" : ""}" role="option" aria-selected="${it.active}" data-target-opt-idx="${idx}">
                      <span class="df-target-popover-icon">${icon(it.iconName)}</span>
                      <span class="df-target-popover-main">
                        <span class="truncate">${esc(it.label)}</span>
                        ${it.sub ? `<span class="df-target-popover-sub ${it.kind === "tab_item" ? "mono " : ""}truncate">${esc(it.sub)}</span>` : ""}
                      </span>
                      ${it.active ? `<span class="df-target-popover-check">${icon("check")}</span>` : ""}
                    </button>
                  `;
                })
                .join("")
        }
      </div>
    </div>
  `;
}

function renderFollowUpQueueMarkup(clientId, activeConvId, activeRunning) {
  const q = state.queueBySession.get(sessionQueueKey(clientId, activeConvId));
  if (!q?.items.length) return "";
  const isDispatching = state.dispatchingByClient.has(clientId);
  return `
    <div class="df-chat-queue-card" id="rc-follow-queue">
      <div class="df-chat-queue-head">
        <span class="df-chat-queue-title">
          ${icon("listPlus")}
          <span>${esc(t("remote.queueTitle"))}</span>
          <span class="df-nav-badge">${q.items.length}</span>
          ${q.paused ? `<span class="df-pill df-pill-amber">${esc(t("remote.queuePausedHint"))}</span>` : ""}
        </span>
        <div class="df-chat-queue-head-actions">
          ${
            !activeRunning
              ? `<button type="button" class="df-btn df-btn-accent-subtle df-btn-sm" id="rc-queue-run-next" ${isDispatching ? "disabled" : ""}>${icon("play")}<span>${esc(t("remote.queueRunNext"))}</span></button>`
              : ""
          }
          <button type="button" class="df-btn df-btn-ghost df-btn-sm" id="rc-queue-clear">${esc(t("remote.queueClear"))}</button>
        </div>
      </div>
      <ol class="df-chat-queue-list">
        ${q.items
          .map(
            (item, idx) => `
          <li class="df-chat-queue-item" data-queue-id="${esc(item.id)}">
            <span class="df-chat-queue-idx mono">${idx + 1}</span>
            <span class="df-chat-queue-text truncate" title="${esc(item.text)}">${esc(item.text)}</span>
            <div class="df-chat-queue-item-actions">
              <button type="button" class="df-btn df-btn-ghost df-btn-sm df-btn-icon" data-queue-steer="${esc(item.id)}" title="${esc(t("remote.queueSteerItem"))}" aria-label="${esc(t("remote.queueSteerItem"))}" ${isDispatching ? "disabled" : ""}>${icon("zap")}</button>
              <button type="button" class="df-btn df-btn-ghost df-btn-sm df-btn-icon" data-queue-edit="${esc(item.id)}" title="${esc(t("remote.queueEditItem"))}" aria-label="${esc(t("remote.queueEditItem"))}">${icon("edit")}</button>
              <button type="button" class="df-btn df-btn-ghost df-btn-sm df-btn-icon" data-queue-remove="${esc(item.id)}" title="${esc(t("remote.queueRemoveItem"))}" aria-label="${esc(t("remote.queueRemoveItem"))}">${icon("close")}</button>
            </div>
          </li>`,
          )
          .join("")}
      </ol>
    </div>
  `;
}

function isStopConfirmOpenFor(activeTask, activeRunning) {
  return Boolean(
    activeRunning &&
      activeTask?.taskId &&
      state.stopConfirmTaskId === activeTask.taskId &&
      state.cancellingTaskId !== activeTask.taskId,
  );
}

function renderStopConfirmMarkup(activeTask, activeRunning) {
  if (!isStopConfirmOpenFor(activeTask, activeRunning)) return "";
  return `
    <div class="df-stop-confirm" id="rc-stop-confirm" role="alertdialog" aria-labelledby="rc-stop-confirm-title" aria-describedby="rc-stop-confirm-desc">
      <span class="df-stop-confirm-icon" aria-hidden="true">${icon("alert")}</span>
      <div class="df-stop-confirm-text">
        <strong id="rc-stop-confirm-title">${esc(t("remote.stopConfirmTitle"))}</strong>
        <span id="rc-stop-confirm-desc">${esc(t("remote.stopConfirmDesc"))}</span>
      </div>
      <div class="df-stop-confirm-actions">
        <button type="button" class="df-btn df-btn-sm" id="rc-stop-confirm-continue">${esc(t("remote.stopConfirmContinue"))}</button>
        <button type="button" class="df-btn df-btn-danger df-btn-sm" id="rc-stop-confirm-yes" data-stop-confirm>${esc(t("remote.stopConfirmYes"))}</button>
      </div>
    </div>
  `;
}

function renderComposerRightActionsMarkup(client, activeRunning) {
  const isOnline = Boolean(client?.online);
  const isDispatching = Boolean(client && state.dispatchingByClient.has(client.clientId));
  const hasText = Boolean(state.prompt.trim());
  const isScheduled = Boolean(state.scheduleAt);
  const activeTask =
    client && doesTaskBelongToClient(state.activeTask, client.clientId) ? state.activeTask : null;
  const isConfirming = isStopConfirmOpenFor(activeTask, activeRunning);
  const isCancelling = Boolean(activeTask?.taskId && state.cancellingTaskId === activeTask.taskId);

  if (activeRunning && !isScheduled) {
    if (!hasText) {
      return `
        <button type="button" class="df-composer-stop-btn ${isConfirming ? "is-confirming" : ""}" id="rc-stop-active" aria-label="${esc(t("remote.stopAria"))}" aria-expanded="${isConfirming}" title="${esc(t("remote.cancelTask"))}" ${isCancelling ? "disabled" : ""}>
          <span class="df-composer-stop-ring" aria-hidden="true"></span>
          <span class="df-composer-stop-square" aria-hidden="true"></span>
        </button>
      `;
    }
    return `
      <button type="button" class="df-btn df-btn-sm df-steer-action-btn" id="rc-steer-now" title="${esc(t("remote.steerNowHint"))}" ${isDispatching ? "disabled" : ""}>
        ${icon("zap")}<span>${esc(t("remote.steerNow"))}</span>
      </button>
      <button type="button" class="df-btn df-btn-primary df-btn-sm" id="rc-queue-add" title="${esc(t("remote.queueAddHint"))}" ${isDispatching ? "disabled" : ""}>
        ${icon("listPlus")}<span>${esc(t("remote.queueAdd"))}</span>
      </button>
      <button type="button" class="df-composer-stop-btn is-compact ${isConfirming ? "is-confirming" : ""}" id="rc-stop-active" aria-label="${esc(t("remote.stopAria"))}" aria-expanded="${isConfirming}" title="${esc(t("remote.cancelTask"))}" ${isCancelling ? "disabled" : ""}>
        <span class="df-composer-stop-ring" aria-hidden="true"></span>
        <span class="df-composer-stop-square" aria-hidden="true"></span>
      </button>
    `;
  }

  if (isScheduled || !isOnline) {
    const label = isScheduled ? t("remote.scheduleSend") : t("remote.queueForOnline");
    return `
      <button type="button" class="df-btn df-btn-primary df-btn-sm ${isDispatching ? "is-busy" : ""}" id="rc-dispatch" ${isDispatching || !hasText ? "disabled" : ""} ${isDispatching ? 'aria-busy="true"' : ""}>
        <span class="df-btn-label">${icon("arrowUp")}<span>${esc(label)}</span></span>
        ${isDispatching ? '<span class="df-btn-spinner-overlay" aria-hidden="true"><span class="df-inline-spinner"></span></span>' : ""}
      </button>
    `;
  }

  return `
    <button type="button" class="df-composer-send-btn ${isDispatching ? "is-busy" : ""}" id="rc-dispatch" aria-label="${esc(t("remote.sendAria"))}" title="${esc(t("remote.chatSend"))}" ${isDispatching || !hasText ? "disabled" : ""} ${isDispatching ? 'aria-busy="true"' : ""}>
      ${isDispatching ? '<span class="df-inline-spinner" aria-hidden="true"></span>' : icon("arrowUp")}
    </button>
  `;
}

function syncStopConfirmBar(container, clientId, focusConfirm = false) {
  const slot = container?.querySelector("#rc-stop-confirm-slot");
  const activeTask = doesTaskBelongToClient(state.activeTask, clientId) ? state.activeTask : null;
  const activeRunning = isTaskActive(activeTask);
  if (!activeRunning && state.stopConfirmTaskId) {
    state.stopConfirmTaskId = null;
  }
  if (!slot) return;
  const nextHtml = renderStopConfirmMarkup(activeTask, activeRunning);
  if (slot.dataset.lastHtml !== nextHtml) {
    slot.dataset.lastHtml = nextHtml;
    slot.innerHTML = nextHtml;
    if (nextHtml) {
      bindStopConfirmEvents(container, clientId);
    }
  }
  if (focusConfirm && nextHtml) {
    container.querySelector("#rc-stop-confirm-yes")?.focus();
  }
}

function bindStopConfirmEvents(container, clientId) {
  const scope = container.querySelector("#rc-stop-confirm-slot");
  const q = (sel) => scope?.querySelector(sel) || container.querySelector(sel);
  const dismiss = (restorePromptFocus = true) => {
    state.stopConfirmTaskId = null;
    syncStopConfirmBar(container, clientId, false);
    syncComposerRightControls(container);
    if (restorePromptFocus) {
      const promptEl = container.querySelector("#rc-prompt");
      if (promptEl) {
        promptEl.focus({ preventScroll: true });
        promptEl.setSelectionRange?.(promptEl.value.length, promptEl.value.length);
      }
    }
  };
  q("#rc-stop-confirm-continue")?.addEventListener("click", (e) => {
    e.stopPropagation();
    dismiss(true);
  });
  q("#rc-stop-confirm-yes")?.addEventListener("click", (e) => {
    e.stopPropagation();
    // Commit decision immediately and remove the cancellable bar before awaiting the network call.
    state.stopConfirmTaskId = null;
    syncStopConfirmBar(container, clientId, false);
    syncComposerRightControls(container);
    const stopBtn = container.querySelector("#rc-stop-active");
    void cancelActiveTask(clientId, stopBtn);
  });
  q("#rc-stop-confirm")?.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      dismiss(true);
    }
  });
}

function syncComposerRightControls(container) {
  const slot = container?.querySelector("#rc-composer-actions");
  const liveCtx = state.lastCtx;
  if (!slot || !liveCtx || !state.selectedClientId) return;
  const client = getFreshClient(liveCtx, state.selectedClientId);
  if (!client) return;
  const activeTask = doesTaskBelongToClient(state.activeTask, client.clientId)
    ? state.activeTask
    : null;
  const activeRunning = isTaskActive(activeTask);
  if (!activeRunning && state.stopConfirmTaskId) {
    state.stopConfirmTaskId = null;
  }
  syncStopConfirmBar(container, client.clientId, false);
  const nextHtml = renderComposerRightActionsMarkup(client, activeRunning);
  if (slot.dataset.lastHtml !== nextHtml) {
    slot.dataset.lastHtml = nextHtml;
    slot.innerHTML = nextHtml;
    bindComposerRightActionEvents(container, client, liveCtx);
  }
  const promptEl = container.querySelector("#rc-prompt");
  if (promptEl) {
    const nextPh = getPromptPlaceholder(activeRunning);
    if (promptEl.placeholder !== nextPh) promptEl.placeholder = nextPh;
  }
}

function buildHistoryStepsForAssistant(m, toolResultsByCallId) {
  const toolCalls = Array.isArray(m.toolCalls) ? m.toolCalls : [];
  return toolCalls.map((tc, idx) => {
    const callId = String(tc?.id || tc?.toolCallId || tc?.idempotencyKey || `tc_${idx}`);
    const name = String(tc?.targetName || tc?.name || tc?.function?.name || "tool");
    const rawArgsObj = tc?.arguments ?? tc?.function?.arguments;
    let parsedArgs = rawArgsObj;
    if (typeof rawArgsObj === "string") {
      try {
        parsedArgs = JSON.parse(rawArgsObj);
      } catch {
        parsedArgs = rawArgsObj;
      }
    }
    const matchedResult = toolResultsByCallId.get(callId);
    const resultPayload = matchedResult?.toolResult ?? matchedResult?.content ?? tc?.result;
    const isErr =
      tc?.status === "failed" ||
      tc?.status === "error" ||
      matchedResult?.toolResult?.ok === false ||
      (typeof resultPayload === "string" && /"ok"\s*:\s*false/.test(resultPayload));
    const detail = summarizeToolArgsPreview(parsedArgs);
    return {
      id: callId,
      kind: "tool",
      name,
      detail,
      rawArgs:
        rawArgsObj != null
          ? typeof rawArgsObj === "string"
            ? rawArgsObj
            : prettyJson(rawArgsObj)
          : "",
      rawResult:
        resultPayload != null
          ? typeof resultPayload === "string"
            ? resultPayload
            : prettyJson(resultPayload)
          : "",
      status: isErr ? "error" : "ok",
    };
  });
}

function renderHistoryMessages(messages) {
  const toolResultsByCallId = new Map();
  const toolResultIndicesByCallId = new Map();
  const foldedToolIndices = new Set();
  for (let i = 0; i < messages.length; i += 1) {
    const m = messages[i];
    if (String(m?.role || "").toLowerCase() === "tool") {
      const cid = String(m.toolCallId || m.toolResult?.toolCallId || m.id || "");
      if (cid) {
        toolResultsByCallId.set(cid, m);
        let idxs = toolResultIndicesByCallId.get(cid);
        if (!idxs) {
          idxs = [];
          toolResultIndicesByCallId.set(cid, idxs);
        }
        idxs.push(i);
      }
    }
  }
  for (let i = 0; i < messages.length; i += 1) {
    const raw = messages[i];
    const hydrated = raw?.id ? state.chatHydratedMessages.get(String(raw.id)) : null;
    const m = hydrated?.message || raw;
    if (hydrated?.toolResults) {
      for (const tr of hydrated.toolResults) {
        const cid = String(tr?.toolCallId || tr?.toolResult?.toolCallId || tr?.id || "");
        if (cid) toolResultsByCallId.set(cid, tr);
      }
    }
    if (String(m?.role || "").toLowerCase() === "assistant") {
      const callIds = new Set();
      if (Array.isArray(m.toolCalls)) {
        for (const tc of m.toolCalls) {
          const cid = String(tc?.id || tc?.toolCallId || tc?.idempotencyKey || "");
          if (cid) callIds.add(cid);
        }
      }
      if (Array.isArray(m.summaryMeta?.toolCallIds)) {
        for (const cid of m.summaryMeta.toolCallIds) {
          if (cid) callIds.add(String(cid));
        }
      }
      for (const cid of callIds) {
        const idxs = toolResultIndicesByCallId.get(cid);
        if (idxs) {
          for (const resultIdx of idxs) foldedToolIndices.add(resultIdx);
        }
      }
    }
  }
  return messages
    .map((raw, idx) => {
      if (foldedToolIndices.has(idx)) return "";
      const hydrated = raw?.id ? state.chatHydratedMessages.get(String(raw.id)) : null;
      const m = hydrated?.message || raw;
      return renderChatMessageBubble(m, toolResultsByCallId);
    })
    .join("");
}

function renderChatQuickConvsMarkup(client) {
  if (!client?.online) return "";
  const knownConvs = collectClientConversations(client, state.convs);
  if (knownConvs.length === 0) return "";
  return `
    <div class="df-chat-quick-convs">
      <span class="df-chat-quick-label">${esc(t("remote.chatRecentQuick"))}</span>
      ${knownConvs
        .slice(0, 3)
        .map(
          (cv) =>
            `<button type="button" class="df-chat-quick-chip" data-chat-pick-conv="${esc(cv.id)}" title="${esc(cv.title || cv.id)}">${esc(truncateLabel(cv.title || formatConvShort(cv.id), 26))}</button>`,
        )
        .join("")}
    </div>`;
}

function patchAgentConvChrome(container, client, ctx) {
  syncConvCrumbDom(container, client, ctx);
  if (state.convPickerOpen) {
    renderAndBindConvPopover(container, client, ctx);
  } else {
    const convChipSlot = container.querySelector("#rc-conv-chip-slot");
    if (convChipSlot) {
      convChipSlot.innerHTML = renderConvChipMarkup(client, ctx);
      bindConvChipEvents(container, client, ctx);
    }
  }
  const quickSlot = container.querySelector("#rc-chat-quick-slot");
  if (quickSlot) {
    quickSlot.innerHTML = renderChatQuickConvsMarkup(client);
    quickSlot.querySelectorAll("[data-chat-pick-conv]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const id = (btn.getAttribute("data-chat-pick-conv") || "").trim();
        const fresh = getFreshClient(ctx, client.clientId) || client;
        const matched = collectClientConversations(fresh, state.convs).find((cv) => cv.id === id);
        if (!id) return;
        flushActiveDraft();
        state.convMode = "id";
        state.convIdInput = id;
        state.convLabel = matched?.title || "";
        state.convIdEntryOpen = false;
        state.chatConvId = id;
        resetChatHistoryPagination();
        state.chatHistoryError = null;
        state.chatLocalTurns = [];
        state.convPickerOpen = false;
        state.targetPickerOpen = false;
        state.stopConfirmTaskId = null;
        state.prompt = loadSessionDraft(client.clientId, id);
        if (state.activeTask && state.activeTask.resolvedConvId !== id) {
          closeRemoteStream();
          clearRemoteStreamBuffer();
          state.activeTask = null;
        }
        if (!state.tabModeExplicit) {
          state.action = "agent.run";
          state.contextInherit = true;
          const tabMatch = resolveUniqueTabForConversation(fresh, id);
          state.tabId = tabMatch.tabId || resolveDefaultComposerTarget(fresh);
          state.tabAutoBound = tabMatch.autoBound;
        } else if (!state.tabId || state.tabAutoBound) {
          const tabMatch = resolveUniqueTabForConversation(fresh, id);
          state.tabId = tabMatch.tabId || resolveDefaultComposerTarget(fresh);
          state.tabAutoBound = tabMatch.autoBound;
        }
        (state.lastCtx || ctx)?.onSelectConv?.(id);
        rerenderIfActive(client.clientId, "agent", "#rc-prompt");
        if (fresh.online) {
          void loadChatHistory(client.clientId, id, () =>
            rerenderIfActive(client.clientId, "agent"),
          );
        }
      });
    });
  }
}

function flushActiveTaskToLocalTurns(task, fallbackClientId, fallbackConvId) {
  if (!task?.taskId) return;
  const streamMatchesTask = state.streamTaskId === task.taskId;
  const replyText = getStreamReplyOnlyText(task);
  const errorText = getActiveTaskErrorText(task);
  const existing = state.chatLocalTurns.find((item) => item.taskId === task.taskId);
  if (existing) {
    existing.status = task.status;
    if (!existing.convId && (task.resolvedConvId || fallbackConvId)) {
      existing.convId = String(task.resolvedConvId || fallbackConvId).trim();
    }
    if (replyText) existing.reply = replyText;
    if (errorText) existing.error = errorText;
    if (streamMatchesTask && state.streamReasoning) existing.reasoning = state.streamReasoning;
    if (streamMatchesTask && state.streamSteps.length > 0) {
      existing.steps = state.streamSteps.map((s) => ({ ...s }));
    }
    return;
  }
  state.chatLocalTurns.push({
    taskId: task.taskId,
    clientId: String(task.resolvedClientId || task.target?.clientId || fallbackClientId || ""),
    convId: String(task.resolvedConvId || fallbackConvId || "").trim(),
    prompt: String(task.input?.text || "").trim(),
    reply: replyText,
    error: errorText,
    reasoning: streamMatchesTask ? state.streamReasoning : "",
    steps: streamMatchesTask ? state.streamSteps.map((s) => ({ ...s })) : [],
    steers: [],
    status: task.status,
    createdAt: task.createdAt || Date.now(),
    ...captureHistoryBaseline(String(task.resolvedConvId || fallbackConvId || "").trim()),
  });
}

function normalizeHistoryMsgStatus(msg) {
  const raw = String(
    msg?.taskStatus ||
      msg?.status ||
      (msg?.aborted ? "cancelled" : "") ||
      (msg?.error ? "failed" : ""),
  ).toLowerCase();
  if (raw === "cancelled" || raw === "aborted") return "cancelled";
  if (raw === "failed" || raw === "error") return "failed";
  if (raw === "uncertain") return "uncertain";
  if (raw === "complete" || raw === "completed" || raw === "done") return "completed";
  return raw || "completed";
}

function getHistoryMessageKey(msg) {
  if (!msg || typeof msg !== "object") return "";
  const role = String(msg.role || "").toLowerCase();
  const content = String(msg.content || "").trim();
  const ts = String(msg.timestamp ?? msg.createdAt ?? "");
  const st = role === "assistant" ? normalizeHistoryMsgStatus(msg) : "";
  return `${role}\u0000${st}\u0000${ts}\u0000${content}`;
}

function captureHistoryBaseline(convId) {
  const activeConv = String(state.chatConvId || "").trim();
  const targetConv = String(convId || "").trim();
  if (targetConv && activeConv && targetConv !== activeConv) {
    return {
      historyBaselineCount: 0,
      historyBaselineEndIndex: 0,
      historyBaselineTailKey: "",
    };
  }
  const msgs = Array.isArray(state.chatMessages) ? state.chatMessages : [];
  const computedEnd = Math.max(state.chatEndIndex || 0, (state.chatStartIndex || 0) + msgs.length);
  return {
    historyBaselineCount: msgs.length,
    historyBaselineEndIndex: computedEnd,
    historyBaselineTailKey: msgs.length > 0 ? getHistoryMessageKey(msgs[msgs.length - 1]) : "",
  };
}

function doesLocalTurnBelongToView(turn, clientId, activeConvId) {
  if (!turn) return false;
  if (turn.clientId && clientId && turn.clientId !== clientId) return false;
  if (activeConvId && turn.convId && turn.convId !== activeConvId) return false;
  return true;
}

function findHistorySearchStart(turn, historyMessages) {
  if (!Array.isArray(historyMessages) || historyMessages.length === 0) return -1;
  const baselineEndIndex = Number(turn?.historyBaselineEndIndex || 0);
  // Prefer absolute monotonic message index when present (immune to 80-message DOM sliding window!).
  if (baselineEndIndex > 0) {
    const hasExplicitIndices = historyMessages.some((m) => typeof m?.index === "number");
    if (hasExplicitIndices) {
      const firstNewIdx = historyMessages.findIndex(
        (m) => typeof m?.index === "number" && m.index >= baselineEndIndex,
      );
      return firstNewIdx;
    }
  }
  const baselineCount = Number(turn?.historyBaselineCount || 0);
  const baselineTailKey = String(turn?.historyBaselineTailKey || "");
  if (baselineCount > 0) {
    if (baselineTailKey) {
      for (let i = historyMessages.length - 1; i >= 0; i -= 1) {
        if (getHistoryMessageKey(historyMessages[i]) === baselineTailKey) {
          return i + 1 < historyMessages.length ? i + 1 : -1;
        }
      }
    }
    if (historyMessages.length <= baselineCount) {
      // If sliding window evicted the baseline tail, allow scanning when total messages grew.
      if (baselineEndIndex > 0 && state.chatEndIndex > baselineEndIndex) {
        return 0;
      }
      return -1;
    }
    return baselineCount;
  }
  return 0;
}

function collectTurnAssistantSlice(turn, historyMessages, userIdx) {
  const steerPrompts = new Set(
    (Array.isArray(turn?.steers) ? turn.steers : [])
      .map((s) => String(s?.prompt || "").trim())
      .filter(Boolean),
  );
  const assistants = [];
  for (let j = userIdx + 1; j < historyMessages.length; j += 1) {
    const msg = historyMessages[j];
    const role = String(msg?.role || "").toLowerCase();
    if (role === "user") {
      const content = String(msg?.content || "").trim();
      if (content && steerPrompts.has(content)) continue;
      break;
    }
    if (role === "assistant") {
      assistants.push(msg);
    }
  }
  return assistants;
}

function doesHistoryReplyMatchTurn(assistantMsg, turnReply) {
  const histContent = String(assistantMsg?.content || "").trim();
  if (!histContent) return false;
  if (histContent === turnReply) return true;
  if (assistantMsg?.contentTruncated) {
    // Summary mode truncates long assistant replies (e.g. >3600 chars) with trailing ellipsis.
    const cleanPrefix = histContent.replace(/[….\s]+$/u, "").trim();
    if (cleanPrefix.length >= 40 && turnReply.startsWith(cleanPrefix)) {
      return true;
    }
  }
  return false;
}

function isCompletedTurnSubsumedByHistory(turn, historyMessages) {
  if (normalizeHistoryMsgStatus(turn) !== "completed") return false;
  const startIdx = findHistorySearchStart(turn, historyMessages);
  if (startIdx < 0) return false;
  const prompt = String(turn?.prompt || "").trim();
  const reply = String(turn?.reply || "").trim();
  if (!prompt) return false;
  for (let i = historyMessages.length - 1; i >= startIdx; i -= 1) {
    const msg = historyMessages[i];
    const msgContent = String(msg?.content || "").trim();
    const promptMatches =
      msgContent === prompt ||
      (msg?.contentTruncated &&
        msgContent.replace(/[….\s]+$/u, "").trim().length >= 40 &&
        prompt.startsWith(msgContent.replace(/[….\s]+$/u, "").trim()));
    if (String(msg?.role || "").toLowerCase() === "user" && promptMatches) {
      const assistants = collectTurnAssistantSlice(turn, historyMessages, i);
      const normalAssistants = assistants.filter(
        (a) => normalizeHistoryMsgStatus(a) === "completed",
      );
      const normalParts = normalAssistants
        .map((a) => String(a?.content || "").trim())
        .filter(Boolean);
      if (!reply) {
        if (normalParts.length > 0) return true;
        continue;
      }
      if (
        normalParts.includes(reply) ||
        normalParts.join("\n\n") === reply ||
        normalAssistants.some((a) => doesHistoryReplyMatchTurn(a, reply))
      ) {
        return true;
      }
    }
  }
  return false;
}

function isAbnormalTurnSubsumedByHistory(turn, historyMessages) {
  const targetStatus = normalizeHistoryMsgStatus(turn);
  if (!["cancelled", "failed", "uncertain"].includes(targetStatus)) return false;
  const startIdx = findHistorySearchStart(turn, historyMessages);
  if (startIdx < 0) return false;
  const prompt = String(turn?.prompt || "").trim();
  if (!prompt) return false;
  for (let i = historyMessages.length - 1; i >= startIdx; i -= 1) {
    const msg = historyMessages[i];
    if (
      String(msg?.role || "").toLowerCase() === "user" &&
      String(msg?.content || "").trim() === prompt
    ) {
      const assistants = collectTurnAssistantSlice(turn, historyMessages, i);
      if (assistants.some((a) => normalizeHistoryMsgStatus(a) === targetStatus)) {
        return true;
      }
    }
  }
  return false;
}

function reconcileActiveUserAndSteers(
  historyMessages,
  activeUserPrompt,
  activeSteers,
  baselineCount = 0,
) {
  const minIdx = Math.max(0, Number(baselineCount || 0));
  const trailingUsers = [];
  for (let i = historyMessages.length - 1; i >= minIdx; i -= 1) {
    const msg = historyMessages[i];
    if (String(msg?.role || "").toLowerCase() !== "user") break;
    trailingUsers.unshift(String(msg?.content || "").trim());
  }
  let matchIdx = -1;
  if (activeUserPrompt) {
    matchIdx = trailingUsers.indexOf(activeUserPrompt);
  }
  const activeUserAlreadyInHistory = matchIdx >= 0;
  const remainingTrailing = activeUserAlreadyInHistory ? trailingUsers.slice(matchIdx + 1) : [];
  const steers = Array.isArray(activeSteers) ? activeSteers : [];
  let cursor = 0;
  const visibleSteers = [];
  for (const steer of steers) {
    const steerText = String(steer?.prompt || "").trim();
    if (!steerText) continue;
    if (cursor < remainingTrailing.length && remainingTrailing[cursor] === steerText) {
      cursor += 1;
      continue;
    }
    visibleSteers.push(steer);
  }
  return { activeUserAlreadyInHistory, visibleSteers };
}

function formatApproxSize(chars) {
  const n = Number(chars || 0);
  if (!Number.isFinite(n) || n <= 0) return "";
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  if (n >= 1024) return `${Math.max(1, Math.round(n / 1024))} KB`;
  return `${n} B`;
}

function renderChatMessageBubble(m, toolResultsByCallId = new Map()) {
  const msgId = m?.id ? String(m.id) : "";
  const msgIdxLabel =
    typeof m?.index === "number" && Number.isFinite(m.index) ? `#${formatNumber(m.index + 1)}` : "";

  // P2: Render compaction summary messages as crisp Compaction Epoch Dividers.
  if (m?.contextSummary && typeof m.contextSummary === "object") {
    const cs = m.contextSummary;
    const archivedCount = Number(cs.originalMessageCount || 0);
    const expanded = msgId && state.chatExpandedCompactionIds.has(msgId);
    const tokenNote =
      typeof cs.sourceTokens === "number" && typeof cs.summaryTokens === "number"
        ? `${formatNumber(cs.sourceTokens)} → ${formatNumber(cs.summaryTokens)} tok`
        : typeof cs.estimatedTokens === "number" && cs.estimatedTokens > 0
          ? `~${formatNumber(cs.estimatedTokens)} tok`
          : "";
    const metaText = [
      archivedCount > 0
        ? t("remote.compactionArchivedCount").replace("{count}", formatNumber(archivedCount))
        : "",
      tokenNote,
      msgIdxLabel,
    ]
      .filter(Boolean)
      .join(" · ");
    const summaryContent = typeof m.content === "string" ? m.content.trim() : "";
    const needsExpandFetch = Boolean(
      msgId && m.contentTruncated && !state.chatHydratedMessages.has(msgId),
    );
    return `
      <div class="df-compaction-divider" data-chat-msg-id="${esc(msgId)}"${typeof m.index === "number" ? ` data-chat-msg-index="${m.index}"` : ""}>
        <div class="df-compaction-divider-head">
          <span class="df-compaction-divider-title">
            ${icon("sparkles")}
            <span>${esc(t("remote.compactionDivider"))}</span>
            ${metaText ? `<span class="muted mono" style="font-weight:400">${esc(metaText)}</span>` : ""}
          </span>
          ${
            msgId
              ? `<button type="button" class="df-btn df-btn-ghost df-btn-sm" data-toggle-compaction-id="${esc(msgId)}">${esc(expanded ? t("remote.compactionHideSummary") : t("remote.compactionExpandSummary"))}</button>`
              : ""
          }
        </div>
        ${
          expanded
            ? `<div class="df-compaction-divider-body df-chat-bubble-md">
                ${summaryContent ? renderSafeMarkdown(summaryContent) : ""}
                ${
                  needsExpandFetch
                    ? `<div class="df-msg-expand-row"><button type="button" class="df-btn df-btn-sm df-btn-ghost" data-expand-msg-id="${esc(msgId)}">${esc(t("remote.expandFullContent").replace("{size}", formatApproxSize(m.contentLength)))}</button></div>`
                    : ""
                }
              </div>`
            : ""
        }
      </div>
    `;
  }

  const role = String(m.role || "msg").toLowerCase();
  const isUser = role === "user";
  const isAssistant = role === "assistant";
  const rawTaskStatus = isAssistant
    ? String(
        m.taskStatus ||
          m.status ||
          m.runOutcome ||
          (m.aborted ? "cancelled" : "") ||
          (m.error || m.traceError ? "failed" : ""),
      ).toLowerCase()
    : "";
  const isCancelled = isAssistant && (rawTaskStatus === "cancelled" || rawTaskStatus === "aborted");
  const isFailed = isAssistant && (rawTaskStatus === "failed" || rawTaskStatus === "error");
  const isUncertain = isAssistant && rawTaskStatus === "uncertain";
  const isAbnormalTerminal = isCancelled || isFailed || isUncertain;
  const canonicalStatus = isCancelled
    ? "cancelled"
    : isFailed
      ? "failed"
      : isUncertain
        ? "uncertain"
        : "";
  const pillCls = isUser
    ? "df-pill-accent"
    : isAssistant
      ? isAbnormalTerminal
        ? ""
        : "df-pill-green"
      : "df-pill-blue";
  const isStringContent = typeof m.content === "string";
  const rawContent = isStringContent
    ? m.content.trim()
    : m.content !== undefined && m.content !== null
      ? prettyJson(m.content)
      : "";
  const contentText =
    rawContent ||
    (m.toolResult !== undefined && m.toolResult !== null ? prettyJson(m.toolResult) : "");
  const errorText = isAssistant
    ? typeof m.error === "string" && m.error.trim()
      ? m.error.trim()
      : typeof m.traceError === "string" && m.traceError.trim()
        ? m.traceError.trim()
        : ""
    : "";
  const msgTs = m.timestamp || m.createdAt || m.updatedAt;
  const reasoning = typeof m.reasoning === "string" ? m.reasoning.trim() : "";
  const toolSteps = isAssistant
    ? Array.isArray(m.steps) && m.steps.length > 0
      ? m.steps
      : buildHistoryStepsForAssistant(m, toolResultsByCallId)
    : [];
  const traceHtml =
    isAssistant && (reasoning || toolSteps.length > 0)
      ? renderRemoteTraceHtml({
          reasoning,
          steps: toolSteps,
          streaming: false,
          open: false,
          elapsedMs:
            typeof m.runDurationMs === "number" ? m.runDurationMs : (m.traceDurationMs ?? null),
        })
      : "";

  // P0 Summary Mode lazy indicators when full reasoning/toolCalls/content were deferred.
  const sm = m?.summaryMeta && typeof m.summaryMeta === "object" ? m.summaryMeta : null;
  const hasDeferredTrace = Boolean(
    isAssistant &&
      !traceHtml &&
      sm &&
      (sm.hasToolCalls || sm.hasReasoning) &&
      msgId &&
      !state.chatHydratedMessages.has(msgId),
  );
  const hasDeferredContent = Boolean(
    m?.contentTruncated && msgId && !state.chatHydratedMessages.has(msgId),
  );
  const summaryBarHtml = hasDeferredTrace
    ? `<div class="df-msg-summary-bar">
        ${
          sm.toolCallCount > 0
            ? `<span class="df-pill df-pill-blue">${esc(t("remote.summaryToolsPill").replace("{count}", formatNumber(sm.toolCallCount)))}</span>`
            : ""
        }
        ${
          sm.toolErrorCount > 0
            ? `<span class="df-pill df-pill-red">${esc(t("remote.summaryToolsFailedPill").replace("{count}", formatNumber(sm.toolErrorCount)))}</span>`
            : ""
        }
        ${sm.hasReasoning ? `<span class="df-pill">${esc(t("remote.summaryReasoningPill"))}</span>` : ""}
        ${
          typeof m.runDurationMs === "number" || typeof m.traceDurationMs === "number"
            ? `<span class="muted mono" style="font-size:11px">${esc(formatDuration(typeof m.runDurationMs === "number" ? m.runDurationMs : m.traceDurationMs))}</span>`
            : ""
        }
        <button type="button" class="df-btn df-btn-ghost df-btn-sm" data-expand-msg-id="${esc(msgId)}">${esc(t("remote.expandDetail"))}</button>
      </div>`
    : "";
  const expandContentHtml = hasDeferredContent
    ? `<div class="df-msg-expand-row">
        <button type="button" class="df-btn df-btn-sm df-btn-ghost" data-expand-msg-id="${esc(msgId)}">${esc(
          t("remote.expandFullContent").replace("{size}", formatApproxSize(m.contentLength)),
        )}</button>
      </div>`
    : m?.detailTruncated
      ? `<div class="df-msg-expand-row">
          <span class="df-pill df-pill-amber">${esc(t("remote.detailTruncatedNotice"))}</span>
        </div>`
      : "";

  if (!contentText && !traceHtml && !summaryBarHtml && !errorText && !isAbnormalTerminal) return "";

  const errorHtml = errorText
    ? `<div class="df-stream-error df-chat-bubble-error" role="alert">${icon("alert")}<span>${esc(errorText)}</span></div>`
    : "";

  const bodyHtml = contentText
    ? isAssistant && isStringContent && rawContent
      ? `<div class="df-chat-bubble-body df-chat-bubble-md">${renderSafeMarkdown(contentText)}</div>`
      : isStringContent && rawContent && role !== "tool"
        ? `<div class="df-chat-bubble-body">${esc(contentText)}</div>`
        : `<pre class="df-pre" style="width:100%">${esc(contentText)}</pre>`
    : "";

  let statusNoteHtml = "";
  if (isAbnormalTerminal) {
    const hasPartial = Boolean(contentText);
    const noteKey = isCancelled
      ? hasPartial
        ? "remote.turnCancelledPartialNote"
        : "remote.turnCancelledEmptyNote"
      : isFailed
        ? hasPartial
          ? "remote.turnFailedPartialNote"
          : errorText
            ? ""
            : "remote.turnFailedEmptyNote"
        : hasPartial
          ? "remote.turnUncertainPartialNote"
          : "remote.turnUncertainEmptyNote";
    if (noteKey) {
      statusNoteHtml = `<div class="df-chat-bubble-status-note muted" role="status">${esc(t(noteKey))}</div>`;
    }
  }

  const bubbleModifiers = [
    isUser ? "df-chat-bubble-user" : "df-chat-bubble-assistant",
    isUser && m.isSteer ? "is-steer" : "",
    isCancelled ? "is-cancelled" : "",
    isFailed ? "is-failed" : "",
    isUncertain ? "is-uncertain" : "",
  ]
    .filter(Boolean)
    .join(" ");
  const copyPayload = contentText || errorText;

  return `
    <div class="df-chat-bubble ${bubbleModifiers}"${msgId ? ` data-chat-msg-id="${esc(msgId)}"` : ""} data-chat-role="${esc(role)}"${typeof m.index === "number" ? ` data-chat-msg-index="${m.index}"` : ""}${canonicalStatus ? ` data-turn-status="${esc(canonicalStatus)}"` : ""}${isUser && m.isSteer ? ' data-turn-steer="true"' : ""}>
      <div class="df-chat-bubble-head">
        <span class="df-pill ${pillCls}">${esc(formatConversationRole(role))}</span>
        ${msgIdxLabel ? `<span class="df-chat-bubble-index mono">${esc(msgIdxLabel)}</span>` : ""}
        ${isUser && m.isSteer ? `<span class="df-pill df-pill-blue">${esc(t("remote.steerBadge"))}</span>` : ""}
        ${canonicalStatus ? `<span class="df-pill ${statusPillClass(canonicalStatus)}" data-turn-status-pill="${esc(canonicalStatus)}">${esc(formatTaskStatus(canonicalStatus))}</span>` : ""}
        ${msgTs ? `<span class="muted" style="font-size:11px">${esc(formatTime(msgTs))}</span>` : ""}
        ${copyPayload ? `<button type="button" class="df-btn df-btn-ghost df-btn-sm df-btn-icon df-chat-hover-copy" style="margin-left:auto" data-chat-copy="${esc(copyPayload)}" aria-label="${esc(t("common.copy"))}" title="${esc(t("common.copy"))}">${icon("copy")}</button>` : ""}
      </div>
      ${errorHtml}
      ${traceHtml}
      ${summaryBarHtml}
      ${bodyHtml}
      ${expandContentHtml}
      ${statusNoteHtml}
    </div>
  `;
}

function renderAgentSubTab(client, locale, ctx) {
  const activeConvId =
    state.chatConvId || (state.convMode === "id" ? state.convIdInput.trim() : "");
  const activeTaskMatchesConv =
    !activeConvId ||
    !state.activeTask?.resolvedConvId ||
    state.activeTask.resolvedConvId === activeConvId;
  const activeTask =
    doesTaskBelongToClient(state.activeTask, client.clientId) && activeTaskMatchesConv
      ? state.activeTask
      : null;
  const activeRunning = isTaskActive(activeTask);
  const isOnline = Boolean(client.online);
  const isSynthetic = Boolean(client.synthetic);
  const supportsDirect = clientSupportsDirectChat(client);
  const mode = resolveComposerMode(client);
  const isDirectMode = mode === "direct";
  const emptyState = describeAgentChatEmptyState(client, mode);
  const elapsedMs = getStreamElapsedMs();
  const streamOut = activeTask ? getStreamDisplayOutput(activeTask) : { text: "", muted: true };
  const activeBlock = describeTaskBlock(activeTask);
  const parentChipLabel = truncateLabel(state.parentTaskSummary || state.parentTaskId, 44);
  const activePromptText = String(activeTask?.input?.text || "").trim();

  const showManualConvBar =
    state.convIdEntryOpen || (state.convMode === "id" && !state.convIdInput.trim());
  const manualConvTitle =
    showManualConvBar && state.convIdInput.trim()
      ? resolveConversationTitle(
          state.convIdInput.trim(),
          client,
          state.convs,
          ctx?.trajectories || [],
          state.convLabel,
        )
      : "";

  const historyMessages = (state.chatMessages || []).filter((m) => m && typeof m === "object");
  const hiddenCount =
    !state.chatShowAllHistory && historyMessages.length > CHAT_VISIBLE_PAGE_SIZE
      ? historyMessages.length - CHAT_VISIBLE_PAGE_SIZE
      : 0;
  const visibleHistory = hiddenCount > 0 ? historyMessages.slice(hiddenCount) : historyMessages;
  const remoteEarlierCount = state.chatHasMore
    ? Math.max(
        1,
        typeof state.chatNextBeforeIndex === "number"
          ? state.chatNextBeforeIndex
          : Math.max(0, state.chatTotalMessages - historyMessages.length),
      )
    : 0;
  const totalEarlierCount = hiddenCount + remoteEarlierCount;
  const totalKnownMessages = Math.max(state.chatTotalMessages, historyMessages.length);
  const earlierBarSummary =
    state.chatHasMore && totalKnownMessages > visibleHistory.length
      ? `${t("remote.chatHistoryLoadedSummary")
          .replace("{loaded}", formatNumber(visibleHistory.length))
          .replace("{total}", formatNumber(totalKnownMessages))} · ${t(
          "remote.chatHistoryEarlierRemaining",
        ).replace("{count}", formatNumber(totalEarlierCount))}`
      : `${formatNumber(totalEarlierCount)} ${t("remote.chatMessagesHidden")}`;

  // Render unabsorbed local turns belonging to the current client/conversation (including
  // cancelled/failed turns even when earlier persisted history exists), keeping mid-run steers
  // attached directly after their parent turn's original prompt and before its assistant output.
  const priorLocalTurns = state.chatLocalTurns.filter(
    (item) =>
      item.taskId !== activeTask?.taskId &&
      doesLocalTurnBelongToView(item, client.clientId, activeConvId) &&
      !isCompletedTurnSubsumedByHistory(item, historyMessages) &&
      !isAbnormalTurnSubsumedByHistory(item, historyMessages),
  );
  const activeLocalTurn = activeTask
    ? state.chatLocalTurns.find((item) => item.taskId === activeTask.taskId) || null
    : null;
  const activeTaskSubsumed =
    Boolean(activeTask) &&
    activeTask.status === "completed" &&
    isCompletedTurnSubsumedByHistory(
      activeLocalTurn || {
        taskId: activeTask.taskId,
        prompt: activePromptText,
        reply: getStreamReplyOnlyText(activeTask),
        status: activeTask.status,
        historyBaselineCount: 0,
        historyBaselineTailKey: "",
      },
      historyMessages,
    );
  const displayActiveTask = activeTaskSubsumed ? null : activeTask;
  const activeUserPrompt = activeLocalTurn?.prompt || activePromptText;
  const { activeUserAlreadyInHistory, visibleSteers: visibleActiveSteers } =
    reconcileActiveUserAndSteers(
      historyMessages,
      activeUserPrompt,
      activeLocalTurn?.steers || [],
      activeLocalTurn?.historyBaselineCount || 0,
    );

  const hasChatContent =
    visibleHistory.length > 0 || priorLocalTurns.length > 0 || Boolean(displayActiveTask);
  const showNewConvBtn = hasChatContent || Boolean(activeConvId) || state.convMode !== "new";
  const showScheduleBar = Boolean(state.scheduleOpen || state.scheduleAt);
  const inheritActive = isContextInheritActive();
  const showTabAutoBound = Boolean(
    !inheritActive && state.tabAutoBound && state.tabId && mode === "tab",
  );
  const convCrumb = getConvCrumbInfo(client, ctx);
  const latestStatus = [...state.streamSteps].reverse().find((s) => s.kind === "status")?.detail;
  const liveTraceHtml = activeTask
    ? renderRemoteTraceHtml({
        reasoning: state.streamReasoning,
        steps: state.streamSteps,
        streaming: activeRunning,
        open: state.streamTraceOpen,
        elapsedMs,
        statusLabel: latestStatus || (activeRunning ? t("remote.traceWorking") : ""),
      })
    : "";

  const historyErrorBannerHtml =
    state.chatHistoryError && !state.chatLoading
      ? `<div class="df-chat-history-alert" role="status">
          <div class="df-chat-history-alert-main">
            ${icon("alert")}
            <div>
              <strong>${esc(state.chatHistoryError.notFound ? t("remote.chatNotFoundTitle") : t("remote.chatHistoryLoadError"))}</strong>
              <div class="muted">${esc(state.chatHistoryError.notFound ? t("remote.chatNotFoundHint") : state.chatHistoryError.message)}</div>
            </div>
          </div>
          ${
            state.chatHistoryError.notFound
              ? `<button type="button" class="df-btn df-btn-sm df-btn-primary" id="rc-chat-notfound-new">+ ${esc(t("remote.chatNewConv"))}</button>`
              : `<button type="button" class="df-btn df-btn-sm" id="rc-chat-err-retry">${esc(t("common.retry"))}</button>`
          }
        </div>`
      : "";

  const showNavBar = Boolean(
    activeConvId &&
      isOnline &&
      (totalKnownMessages > 30 ||
        state.chatFilter !== "all" ||
        state.chatHasNewer ||
        state.chatActiveStartSeq > 1),
  );
  const windowStartDisplay =
    visibleHistory.length > 0
      ? typeof visibleHistory[0]?.index === "number"
        ? visibleHistory[0].index + 1
        : state.chatStartIndex + 1
      : 0;
  const windowEndDisplay =
    visibleHistory.length > 0
      ? typeof visibleHistory[visibleHistory.length - 1]?.index === "number"
        ? visibleHistory[visibleHistory.length - 1].index + 1
        : Math.max(
            windowStartDisplay,
            state.chatEndIndex || state.chatStartIndex + visibleHistory.length,
          )
      : 0;
  const navRangeLabel =
    windowStartDisplay > 0 && totalKnownMessages > 0
      ? t("remote.windowRangeSummary")
          .replace("{start}", formatNumber(windowStartDisplay))
          .replace("{end}", formatNumber(windowEndDisplay))
          .replace("{total}", formatNumber(totalKnownMessages))
      : totalKnownMessages > 0
        ? formatNumber(totalKnownMessages)
        : "";
  const navBarHtml = showNavBar
    ? `<div class="df-chat-nav-bar" id="rc-chat-nav-bar">
        <div class="df-chat-nav-group">
          ${navRangeLabel ? `<span class="muted mono">${esc(navRangeLabel)}</span>` : ""}
          <div class="df-chat-nav-filters" role="group" aria-label="Message filter">
            <button type="button" class="df-chat-nav-filter-btn ${state.chatFilter === "all" ? "is-active" : ""}" data-chat-filter="all">${esc(t("remote.filterAll"))}</button>
            <button type="button" class="df-chat-nav-filter-btn ${state.chatFilter === "errors" ? "is-active" : ""}" data-chat-filter="errors">${esc(t("remote.filterErrors"))}</button>
            <button type="button" class="df-chat-nav-filter-btn ${state.chatFilter === "compactions" ? "is-active" : ""}" data-chat-filter="compactions">${esc(t("remote.filterCompactions"))}</button>
          </div>
        </div>
        <div class="df-chat-nav-group">
          ${
            state.chatActiveStartSeq > 1
              ? `<button type="button" class="df-btn df-btn-ghost df-btn-sm" id="rc-chat-jump-compaction" title="#${esc(String(state.chatActiveStartSeq))}">${esc(t("remote.jumpToLatestCompaction"))} (#${esc(formatNumber(state.chatActiveStartSeq))})</button>`
              : ""
          }
          <form class="df-chat-jump-form" id="rc-chat-jump-form">
            <input type="number" min="1" max="${esc(String(Math.max(1, totalKnownMessages)))}" class="df-input mono df-chat-jump-input" id="rc-chat-jump-input" placeholder="${esc(t("remote.jumpTurnPlaceholder"))}" value="${esc(state.chatJumpInput)}" aria-label="${esc(t("remote.jumpTurnPlaceholder"))}">
            <button type="submit" class="df-btn df-btn-sm">${esc(t("remote.jumpTurnBtn"))}</button>
          </form>
          <button type="button" class="df-btn df-btn-ghost df-btn-sm" id="rc-chat-open-traj">${icon("trajectories")}<span>${esc(t("remote.openInTrajectories"))}</span></button>
        </div>
      </div>`
    : "";

  const filterEmptyHtml =
    state.chatFilter !== "all" && visibleHistory.length === 0 && !state.chatLoading
      ? `<div class="df-chat-earlier-bar" role="status">
          <span>${esc(state.chatFilter === "errors" ? t("remote.filterEmptyErrors") : t("remote.filterEmptyCompactions"))}</span>
          <button type="button" class="df-btn df-btn-sm" data-chat-filter="all">${esc(t("remote.filterAll"))}</button>
        </div>`
      : "";
  const newerBarHtml =
    state.chatHasNewer && state.chatFilter === "all"
      ? `<div class="df-chat-earlier-bar" id="rc-chat-newer-bar">
          <button type="button" class="df-btn df-btn-sm" id="rc-chat-load-newer" ${state.chatLoadingNewer ? "disabled" : ""}>${esc(t("remote.loadNewer"))}</button>
          <button type="button" class="df-btn df-btn-sm df-btn-accent-subtle" id="rc-chat-jump-live">${esc(t("remote.jumpToLive"))}</button>
        </div>`
      : "";

  const chatMessagesHtml =
    state.chatLoading && !hasChatContent
      ? renderLoadingState({ title: t("remote.chatLoading"), variant: "inline" })
      : !hasChatContent && !historyErrorBannerHtml && !filterEmptyHtml
        ? `<div class="df-chat-welcome ${emptyState.isLegacy ? "is-legacy" : ""}">
          <div class="df-chat-welcome-icon" aria-hidden="true">${icon(
            !isOnline
              ? "clock"
              : mode === "open_url"
                ? "link"
                : isDirectMode
                  ? "sparkles"
                  : "globe",
          )}</div>
          <div class="df-chat-welcome-title">${esc(emptyState.title)}</div>
          <div class="df-chat-welcome-hint">${esc(emptyState.hint)}</div>
          <div id="rc-chat-quick-slot">${renderChatQuickConvsMarkup(client)}</div>
        </div>`
        : `
        ${historyErrorBannerHtml}
        ${
          totalEarlierCount > 0
            ? `<div class="df-chat-earlier-bar" id="rc-chat-earlier-bar">
                <span>${esc(earlierBarSummary)}</span>
                ${state.chatEarlierError ? `<span class="df-chat-earlier-error">${esc(state.chatEarlierError)}</span>` : ""}
                <button type="button" class="df-btn df-btn-sm" id="rc-chat-load-earlier" ${state.chatLoadingEarlier ? "disabled" : ""}>${
                  state.chatLoadingEarlier
                    ? `<span class="df-inline-spinner" aria-hidden="true"></span><span>${esc(t("remote.chatLoadingEarlier"))}</span>`
                    : esc(t("remote.chatLoadEarlier"))
                }</button>
              </div>`
            : ""
        }
        ${filterEmptyHtml}
        ${renderHistoryMessages(visibleHistory)}
        ${newerBarHtml}
        ${priorLocalTurns
          .map((turn) => {
            const turnStatus = String(turn.status || "").toLowerCase();
            const isAbnormalTurn = ["cancelled", "failed", "uncertain"].includes(turnStatus);
            const steersHtml = (Array.isArray(turn.steers) ? turn.steers : [])
              .map((steer) =>
                renderChatMessageBubble({
                  role: "user",
                  content: steer.prompt,
                  createdAt: steer.createdAt,
                  isSteer: true,
                }),
              )
              .join("");
            const hasAssistantCard =
              Boolean(turn.reply) ||
              Boolean(turn.error) ||
              Boolean(turn.reasoning) ||
              (Array.isArray(turn.steps) && turn.steps.length > 0) ||
              isAbnormalTurn;
            return `
              ${renderChatMessageBubble({ role: "user", content: turn.prompt, createdAt: turn.createdAt, isSteer: Boolean(turn.isSteer) })}
              ${steersHtml}
              ${
                hasAssistantCard
                  ? renderChatMessageBubble({
                      role: "assistant",
                      content: turn.reply || "",
                      error: turn.error || "",
                      taskStatus: turn.status || "",
                      reasoning: turn.reasoning || "",
                      steps: turn.steps || [],
                      createdAt: turn.createdAt,
                    })
                  : ""
              }
            `;
          })
          .join("")}
        ${
          displayActiveTask
            ? `${
                activeUserPrompt && !activeUserAlreadyInHistory
                  ? renderChatMessageBubble({
                      role: "user",
                      content: activeUserPrompt,
                      createdAt: displayActiveTask.createdAt,
                      isSteer: Boolean(activeLocalTurn?.isSteer),
                    })
                  : ""
              }
              ${visibleActiveSteers
                .map((steer) =>
                  renderChatMessageBubble({
                    role: "user",
                    content: steer.prompt,
                    createdAt: steer.createdAt,
                    isSteer: true,
                  }),
                )
                .join("")}
              <div class="df-chat-bubble df-chat-bubble-assistant df-chat-bubble-streaming df-stream-card ${activeTask.status === "failed" ? "is-failed" : ""} ${activeRunning ? "is-running" : ""} ${state.streamJustCreated ? "is-entering" : ""}">
                <div class="df-stream-error" id="rc-stream-error" role="alert" ${getActiveTaskErrorText(activeTask) ? "" : "hidden"}>
                  ${icon("alert")}
                  <span>${esc(getActiveTaskErrorText(activeTask))}</span>
                </div>
                <div class="df-stream-notice ${activeBlock?.isDanger ? "is-danger" : ""}" id="rc-stream-notice" role="status" ${activeBlock?.banner ? "" : "hidden"}>
                  ${icon("alert")}
                  <span>${esc(activeBlock?.banner || "")}</span>
                </div>
                <div id="rc-stream-trace-slot">${liveTraceHtml}</div>
                <div class="df-chat-bubble-body df-chat-bubble-md df-stream-output-md ${streamOut.muted ? "muted" : ""}" id="rc-stream-output" role="log" aria-label="${esc(t("remote.streamOutputLabel"))}">${streamOut.muted ? `<span class="df-stream-placeholder">${esc(streamOut.text)}</span>` : renderSafeMarkdown(streamOut.text)}</div>
                <div class="df-stream-footer">
                  <span class="df-pill ${statusPillClass(activeTask.status)}" id="rc-stream-status" style="${activeTask.status === "completed" ? "display:none" : ""}">${esc(formatTaskStatus(activeTask.status))}</span>
                  ${isA2aTask(activeTask) ? `<span class="df-pill df-pill-accent">${esc(t("remote.a2aBadge"))}</span>` : ""}
                  <span class="df-pill ${state.streamStatus === "disconnected" ? "df-pill-red" : "df-pill-amber"}" id="rc-stream-conn" role="status" aria-live="polite" style="${state.streamStatus === "reconnecting" || state.streamStatus === "disconnected" ? "" : "display:none"}">${esc(state.streamStatus === "disconnected" ? t("remote.streamDisconnected") : t("remote.streamReconnecting"))}</span>
                  <span class="muted mono" id="rc-stream-elapsed" style="font-size:11px">${elapsedMs !== null ? esc(formatDuration(elapsedMs)) : ""}</span>
                  <button type="button" class="df-stream-task-copy mono muted" id="rc-copy-stream-tid" title="${esc(activeTask.taskId)}">${esc(activeTask.taskId.slice(0, 14))}</button>
                  <div class="df-stream-footer-actions">
                    <button type="button" class="df-btn df-btn-accent-subtle df-btn-sm" id="rc-stream-reconnect" style="${state.streamStatus === "disconnected" && activeRunning ? "" : "display:none"}">${icon("refresh")}<span>${esc(t("remote.reconnectStream"))}</span></button>
                    <button type="button" class="df-btn df-btn-accent-subtle df-btn-sm" id="rc-view-stream-traj" style="${activeTask.status === "completed" ? "" : "display:none"}">${icon("trajectories")}<span>${esc(t("remote.viewResultTraj"))}</span></button>
                    <button type="button" class="df-btn df-btn-ghost df-btn-sm" id="rc-copy-stream">${icon("copy")}<span>${esc(t("common.copy"))}</span></button>
                  </div>
                </div>
              </div>`
            : ""
        }
      `;

  return `
    ${!isOnline ? renderOfflineBanner(client, locale) : ""}
    ${
      isSynthetic
        ? renderEmptyState({
            iconName: "remote",
            title: t("remote.offlineBannerTitle"),
            hint: t("remote.syntheticOfflineHint"),
            actionHtml: `
              <button type="button" class="df-btn df-btn-sm df-btn-accent-subtle" data-switch-subtab="trajectories">${esc(t("remote.tabTraj"))}</button>
              <button type="button" class="df-btn df-btn-sm" id="rc-open-tasks-from-empty">${esc(t("remote.recentTasks"))}</button>
            `,
          })
        : `<div class="df-chat-workspace">
      <div class="df-chat-header">
        <div class="df-chat-header-title">
          <span class="df-chat-header-device">
            <span class="df-live-dot ${isOnline ? "" : "is-off"}"></span>
            <span class="truncate" title="${esc(client.clientName || client.clientId)}">${esc(client.clientName || client.clientId)}</span>
            <button type="button" class="df-btn df-btn-ghost df-btn-sm df-btn-icon" id="rc-copy-cid" aria-label="${esc(t("common.copyId"))}" title="${esc(client.clientId)}">${icon("copy")}</button>
            <span class="df-chat-header-sep" aria-hidden="true">/</span>
          </span>
          <span class="df-chat-conv-crumb" id="rc-conv-crumb" title="${esc(convCrumb.title)}">
            <span class="df-chat-conv-crumb-icon" aria-hidden="true">${icon(convCrumb.iconName)}</span>
            <span class="df-chat-conv-crumb-text truncate">${esc(convCrumb.label)}</span>
          </span>
          ${isOnline && !supportsDirect ? `<span class="df-pill df-pill-amber" title="${esc(t("remote.directChatUpgradeTooltip"))}">${esc(t("remote.directChatUpgradePill"))}</span>` : ""}
        </div>
        <div class="df-chat-header-actions">
          ${activeConvId ? `<button type="button" class="df-btn df-btn-ghost df-btn-sm df-btn-icon" id="rc-chat-copy-conv" aria-label="${esc(t("common.copyId"))}" title="${esc(activeConvId)}">${icon("copy")}</button>` : ""}
          ${activeConvId && isOnline ? `<button type="button" class="df-btn df-btn-ghost df-btn-sm df-btn-icon ${state.chatLoading ? "is-refreshing" : ""}" id="rc-chat-refresh-history" aria-label="${esc(t("common.refresh"))}" title="${esc(t("common.refresh"))}" ${state.chatLoading ? "disabled" : ""}>${icon("refresh")}</button>` : ""}
          ${showNewConvBtn ? `<button type="button" class="df-btn df-btn-sm" id="rc-chat-new-conv">+ ${esc(t("remote.chatNewConv"))}</button>` : ""}
        </div>
      </div>

      <div id="rc-live-dock-slot">${renderLiveDockMarkup(client, activeConvId)}</div>
      ${navBarHtml}

      <div class="df-chat-messages-shell">
        <div class="df-chat-messages" id="rc-chat-messages">
          ${chatMessagesHtml}
        </div>
        <button type="button" class="df-jump-bottom-btn ${activeRunning || state.chatUnreadNewCount > 0 || state.chatHasNewer ? "is-live" : ""}" id="rc-jump-bottom" hidden aria-label="${esc(t("remote.jumpToBottom"))}">
          ${icon("arrowDown")}<span>${esc(formatJumpBottomLabel(activeRunning))}</span>
        </button>
      </div>

      <div class="df-chat-composer-wrap">
        <div id="rc-follow-queue-slot">${renderFollowUpQueueMarkup(client.clientId, activeConvId, activeRunning)}</div>
        <div class="df-composer-box df-chat-composer-card">
          <div id="rc-stop-confirm-slot">${renderStopConfirmMarkup(activeTask, activeRunning)}</div>
          ${
            showManualConvBar
              ? `<div class="df-composer-subbar" id="rc-manual-conv-bar">
                  <label class="df-composer-subbar-label" for="rc-conv-id">${icon("edit")}<span>${esc(t("remote.convId"))}</span></label>
                  <input class="df-input mono df-composer-subbar-input" id="rc-conv-id" aria-label="${esc(t("remote.convId"))}" placeholder="${esc(t("remote.chatConvIdPlaceholder"))}" value="${esc(state.convIdInput)}">
                  <span class="df-conv-title-hint" id="rc-conv-title-hint" ${manualConvTitle ? "" : "hidden"}>
                    <strong class="truncate" title="${esc(manualConvTitle)}">${esc(manualConvTitle)}</strong>
                  </span>
                  <button type="button" class="df-btn df-btn-ghost df-btn-sm df-btn-icon" id="rc-manual-conv-close" aria-label="${esc(t("common.close"))}">${icon("close")}</button>
                </div>`
              : ""
          }
          ${
            state.parentTaskId || showTabAutoBound
              ? `<div class="df-composer-chips-row">
                  ${state.parentTaskId ? `<button type="button" class="df-btn df-btn-sm" id="rc-clear-parent" title="${esc(state.parentTaskId)}">${esc(t("tasks.parent"))} · ${esc(parentChipLabel)} ×</button>` : ""}
                  ${showTabAutoBound ? `<span class="df-pill df-pill-accent" id="rc-tab-autobound-hint">${esc(t("remote.tabAutoBoundHint"))} · #${esc(state.tabId)}</span>` : ""}
                </div>`
              : ""
          }
          ${
            mode === "open_url"
              ? `<div class="df-composer-subbar">
                  <label class="df-composer-subbar-label" for="rc-open-url">${icon("externalLink")}<span>${esc(t("remote.openUrlLabel"))}</span></label>
                  <input class="df-input df-composer-subbar-input" id="rc-open-url" aria-label="${esc(t("remote.openUrlPlaceholder"))}" placeholder="${esc(t("remote.openUrlPlaceholder"))}" value="${esc(state.openUrl)}">
                </div>`
              : ""
          }
          <textarea class="df-textarea df-chat-textarea" id="rc-prompt" rows="1" aria-label="${esc(getPromptPlaceholder(activeRunning))}" placeholder="${esc(getPromptPlaceholder(activeRunning))}">${esc(state.prompt)}</textarea>
          ${
            showScheduleBar
              ? `<div class="df-composer-subbar df-composer-schedule-bar">
                  <label class="df-composer-subbar-label" for="rc-schedule-at">${icon("clock")}<span>${esc(t("remote.scheduleLabel"))}</span></label>
                  <input type="datetime-local" class="df-input df-schedule-input" id="rc-schedule-at" aria-label="${esc(t("remote.scheduleLabel"))}" value="${esc(state.scheduleAt)}">
                  <button type="button" class="df-btn df-btn-ghost df-btn-sm" id="rc-schedule-clear">${esc(state.scheduleAt ? t("remote.scheduleClear") : t("common.close"))}</button>
                </div>`
              : ""
          }
          <div class="df-composer-bar">
            <div class="df-composer-bar-left">
              <div class="df-composer-chip-anchor df-conv-chip-anchor">
                <div id="rc-conv-popover-slot" class="df-target-popover-anchor">${renderConvPopoverMarkup(client, ctx)}</div>
                <div id="rc-conv-chip-slot">${renderConvChipMarkup(client, ctx)}</div>
              </div>
              <div class="df-composer-chip-anchor df-target-chip-anchor">
                <div id="rc-target-popover-slot" class="df-target-popover-anchor">${renderTargetPopoverMarkup(client)}</div>
                <div id="rc-target-chip-slot">${renderTargetChipMarkup(client)}</div>
              </div>
              <button type="button" class="df-btn df-btn-ghost df-btn-sm df-schedule-toggle ${showScheduleBar ? "is-active" : ""} ${state.scheduleAt ? "has-schedule" : ""}" id="rc-schedule-toggle" aria-expanded="${showScheduleBar}" aria-label="${esc(t("remote.scheduleLabel"))}" title="${esc(t("remote.scheduleLabel"))}">
                ${icon("clock")}<span class="df-schedule-toggle-label">${esc(formatCompactScheduleLabel(state.scheduleAt))}</span>
              </button>
            </div>
            <div class="df-composer-bar-right" id="rc-composer-actions">
              ${renderComposerRightActionsMarkup(client, activeRunning)}
            </div>
          </div>
        </div>
      </div>
    </div>`
    }
  `;
}

function getRecentTasksCounts() {
  const a2aCount =
    state.summary.a2aTaskCount ?? state.tasks.filter((task) => isA2aTask(task)).length;
  const attentionCount =
    state.summary.attentionCount ?? state.tasks.filter((task) => isTaskAttention(task)).length;
  const scheduledCount =
    state.summary.scheduledCount ?? state.tasks.filter((task) => isTaskScheduled(task)).length;
  const activeCount = state.tasks.filter(
    (task) => isTaskActive(task) && !isTaskScheduled(task),
  ).length;
  const isInitialLoading = !state.tasksLoaded && !state.tasksError;
  const showLoading = state.tasksLoading || isInitialLoading;
  return {
    a2aCount,
    attentionCount,
    scheduledCount,
    activeCount,
    isInitialLoading,
    showLoading,
  };
}

function renderTasksDrawerTriggerMarkup() {
  const { attentionCount, activeCount, isInitialLoading } = getRecentTasksCounts();
  return `
    <button type="button" class="df-btn df-btn-ghost df-btn-sm df-remote-tasks-trigger ${state.recentTasksOpen ? "is-active" : ""}" id="rc-open-tasks-drawer" aria-expanded="${String(state.recentTasksOpen)}" aria-controls="rc-tasks-drawer" title="${esc(t("remote.recentTasksToggle"))}">
      ${icon("tasks")}
      <span class="df-remote-tasks-trigger-label">${esc(t("remote.recentTasksShort"))}</span>
      <span class="df-nav-badge ${activeCount > 0 ? "is-live" : ""}" id="rc-tasks-drawer-badge">${isInitialLoading ? "…" : state.taskTotal}</span>
      ${attentionCount > 0 ? '<span class="df-remote-tasks-dot is-amber" aria-hidden="true"></span>' : ""}
    </button>
  `;
}

function syncTasksDrawerTrigger(container, ctx) {
  const slot = container?.querySelector("#rc-tasks-drawer-trigger-slot");
  if (!slot) return;
  slot.innerHTML = renderTasksDrawerTriggerMarkup();
  bindTasksDrawerTrigger(container, ctx);
}

function bindTasksDrawerTrigger(container, ctx) {
  container.querySelector("#rc-open-tasks-drawer")?.addEventListener("click", () => {
    const nextOpen = !state.recentTasksOpen;
    state.recentTasksOpen = nextOpen;
    if (!nextOpen) {
      state.inspectedTaskId = null;
    }
    syncTasksDrawerTrigger(container, ctx);
    syncTasksDrawer(container, ctx, getLocale(), { focus: nextOpen, restoreFocus: !nextOpen });
  });
}

function renderTasksDrawerHeadInnerMarkup() {
  const { attentionCount, scheduledCount, activeCount, isInitialLoading, showLoading } =
    getRecentTasksCounts();
  return `
    <div class="df-card-title" id="rc-tasks-drawer-title">
      ${icon("tasks")}
      <span>${esc(t("remote.recentTasks"))}</span>
      <span class="df-nav-badge ${activeCount > 0 ? "is-live" : ""}">${isInitialLoading ? "…" : state.taskTotal}</span>
      ${activeCount > 0 ? `<span class="df-pill df-pill-green">${activeCount} ${esc(t("remote.taskFilterActive"))}</span>` : ""}
      ${attentionCount > 0 ? `<span class="df-pill df-pill-amber">${attentionCount} ${esc(t("remote.taskFilterAttention"))}</span>` : ""}
      ${scheduledCount > 0 ? `<span class="df-pill df-pill-accent">${scheduledCount} ${esc(t("remote.taskFilterScheduled"))}</span>` : ""}
    </div>
    <div class="df-remote-tasks-drawer-actions">
      <button type="button" class="df-btn df-btn-ghost df-btn-sm df-btn-icon ${showLoading ? "is-refreshing" : ""}" id="rc-reload-tasks" aria-label="${esc(t("common.refresh"))}" title="${esc(t("common.refresh"))}" ${showLoading ? "disabled" : ""}>
        ${icon("refresh")}
      </button>
      <button type="button" class="df-btn df-btn-ghost df-btn-sm df-btn-icon" id="rc-close-tasks-drawer" aria-label="${esc(t("common.close"))}" title="${esc(t("common.close"))}">
        ${icon("close")}
      </button>
    </div>
  `;
}

function syncTasksDrawer(container, ctx, locale, opts = {}) {
  const host = container?.querySelector("#rc-tasks-drawer-host");
  if (!host) return;
  if (!state.recentTasksOpen) {
    releaseTasksDrawerTrap();
    host.innerHTML = "";
    if (opts.restoreFocus) {
      container.querySelector("#rc-open-tasks-drawer")?.focus();
    }
    return;
  }

  const closeDrawer = (restoreFocus = true) => {
    if (!state.recentTasksOpen) return;
    state.recentTasksOpen = false;
    state.inspectedTaskId = null;
    syncTasksDrawerTrigger(container, ctx);
    syncTasksDrawer(container, ctx, getLocale(), { restoreFocus });
  };

  const existingDrawer = host.querySelector("#rc-tasks-drawer");
  if (existingDrawer && opts.inPlace) {
    const head = host.querySelector(".df-remote-tasks-drawer-head");
    if (head) {
      head.innerHTML = renderTasksDrawerHeadInnerMarkup();
      head
        .querySelector("#rc-close-tasks-drawer")
        ?.addEventListener("click", () => closeDrawer(true));
    }
    const slot = host.querySelector("#rc-tasks-slot");
    if (slot) {
      slot.innerHTML = renderRecentTasksCard(locale, { inDrawer: true });
    }
    bindRecentTasksCard(container, ctx, locale);
    return;
  }

  releaseTasksDrawerTrap();
  host.innerHTML = `
    <div class="df-remote-tasks-backdrop" id="rc-tasks-drawer-backdrop">
      <div class="df-remote-tasks-drawer" id="rc-tasks-drawer" role="dialog" aria-modal="true" aria-labelledby="rc-tasks-drawer-title" tabindex="-1">
        <div class="df-remote-tasks-drawer-head">
          ${renderTasksDrawerHeadInnerMarkup()}
        </div>
        <div class="df-remote-tasks-drawer-body">
          <div id="rc-tasks-slot"></div>
        </div>
      </div>
    </div>
  `;
  const drawerSlot = host.querySelector("#rc-tasks-slot");
  if (drawerSlot) {
    drawerSlot.innerHTML = renderRecentTasksCard(locale, { inDrawer: true });
  }

  const backdrop = host.querySelector("#rc-tasks-drawer-backdrop");
  const drawer = host.querySelector("#rc-tasks-drawer");
  backdrop?.addEventListener("click", (e) => {
    if (e.target === backdrop) closeDrawer(true);
  });
  host.querySelector("#rc-close-tasks-drawer")?.addEventListener("click", () => closeDrawer(true));
  if (drawer) {
    untrapTasksDrawer = bindModalFocusTrap(drawer, () => closeDrawer(true));
    if (opts.focus) {
      requestAnimationFrame(() => {
        host.querySelector("#rc-close-tasks-drawer")?.focus();
      });
    }
  }
  bindRecentTasksCard(container, ctx, locale);
}

function renderRecentTasksCard(locale, opts = {}) {
  const inDrawer = Boolean(opts.inDrawer);
  const { a2aCount, attentionCount, scheduledCount, activeCount, isInitialLoading, showLoading } =
    getRecentTasksCounts();
  const filtered = filterRemoteTasks(state.tasks);
  const viewName = state.lastContainer?.dataset.view || "";
  const isRemoteCollapsible = viewName === "remote" && !inDrawer;
  const { showDeviceScope, hasUserFilter } = computeTaskListFilterState({
    view: viewName,
    selectedClientId: state.selectedClientId,
    taskClient: state.taskClient,
    taskQuery: state.taskQuery,
    taskSourceFilter: state.taskSourceFilter,
    taskStateFilter: state.taskStateFilter,
  });
  const isExpanded =
    inDrawer ||
    !isRemoteCollapsible ||
    state.recentTasksOpen ||
    hasUserFilter ||
    Boolean(state.inspectedTaskId);
  if (isRemoteCollapsible && !isExpanded) {
    return `
      <div class="df-card df-card-tight df-recent-tasks-collapsed">
        <div class="df-recent-tasks-summary-row">
          <button type="button" class="df-recent-tasks-toggle" id="rc-toggle-recent-tasks" aria-expanded="false" aria-label="${esc(t("remote.recentTasksToggle"))}">
            <span class="df-recent-tasks-chevron" aria-hidden="true">${icon("chevron")}</span>
            <span class="df-recent-tasks-title">${esc(t("remote.recentTasks"))}</span>
            <span class="df-nav-badge">${isInitialLoading ? "…" : state.taskTotal}</span>
            ${activeCount > 0 ? `<span class="df-pill df-pill-green">${activeCount} ${esc(t("remote.taskFilterActive"))}</span>` : ""}
            ${attentionCount > 0 ? `<span class="df-pill df-pill-amber">${attentionCount} ${esc(t("remote.taskFilterAttention"))}</span>` : ""}
            ${scheduledCount > 0 ? `<span class="df-pill df-pill-accent">${scheduledCount} ${esc(t("remote.taskFilterScheduled"))}</span>` : ""}
            <span class="df-recent-tasks-hint">
              ${esc(activeCount === 0 && attentionCount === 0 && scheduledCount === 0 && state.taskTotal > 0 ? `${t("remote.recentTasksAllDone")} · ${t("remote.recentTasksExpandHint")}` : t("remote.recentTasksExpandHint"))}
            </span>
          </button>
          <button type="button" class="df-btn df-btn-ghost df-btn-sm df-btn-icon ${showLoading ? "is-refreshing" : ""}" id="rc-reload-tasks" aria-label="${esc(t("common.refresh"))}" title="${esc(t("common.refresh"))}" ${showLoading ? "disabled" : ""}>
            ${icon("refresh")}
          </button>
        </div>
      </div>
    `;
  }
  const innerHtml = `
      ${
        inDrawer
          ? ""
          : `<div class="df-card-header">
        <div class="df-card-title">
          ${
            isRemoteCollapsible
              ? `<button type="button" class="df-recent-tasks-toggle is-open" id="rc-toggle-recent-tasks" aria-expanded="true" aria-label="${esc(t("remote.recentTasksToggle"))}">
                  <span class="df-recent-tasks-chevron is-open" aria-hidden="true">${icon("chevron")}</span>
                  <span>${esc(t("remote.recentTasks"))}</span>
                </button>`
              : `<span>${esc(t(viewName === "tasks" ? "nav.tasks" : "remote.recentTasks"))}</span>`
          }
          <span class="df-nav-badge">${isInitialLoading ? "…" : state.taskTotal}</span>
          ${attentionCount > 0 ? `<span class="df-pill df-pill-amber">${attentionCount} ${esc(t("remote.taskFilterAttention"))}</span>` : ""}
          ${scheduledCount > 0 ? `<span class="df-pill df-pill-accent">${scheduledCount} ${esc(t("remote.taskFilterScheduled"))}</span>` : ""}
        </div>
        <div style="display:flex;align-items:center;gap:4px">
          ${
            isRemoteCollapsible
              ? `<button type="button" class="df-btn df-btn-ghost df-btn-sm" id="rc-collapse-recent-tasks">${esc(t("remote.recentTasksCollapseHint"))}</button>`
              : ""
          }
          <button type="button" class="df-btn df-btn-ghost df-btn-sm df-btn-icon ${showLoading ? "is-refreshing" : ""}" id="rc-reload-tasks" aria-label="${esc(t("common.refresh"))}" title="${esc(t("common.refresh"))}" ${showLoading ? "disabled" : ""}>
            ${icon("refresh")}
          </button>
        </div>
      </div>`
      }
      ${
        hasUserFilter || state.tasks.length > 0 || showDeviceScope
          ? `<div class="df-task-filters">
              <div class="df-task-filters-left">
                ${
                  showDeviceScope
                    ? `<div class="df-filter-chips">
                        <button type="button" class="df-filter-chip ${state.remoteTaskScope === "device" ? "is-active" : ""}" aria-pressed="${state.remoteTaskScope === "device"}" data-task-device-scope="device">${esc(t("remote.taskScopeCurrent"))}</button>
                        <button type="button" class="df-filter-chip ${state.remoteTaskScope === "all" ? "is-active" : ""}" aria-pressed="${state.remoteTaskScope === "all"}" data-task-device-scope="all">${esc(t("remote.taskScopeAll"))}</button>
                      </div>
                      <span class="df-filter-sep" aria-hidden="true"></span>`
                    : ""
                }
                <div class="df-filter-chips">
                  ${[
                    ["all", t("remote.sourceAll")],
                    ["a2a", `${t("remote.sourceA2a")}${a2aCount > 0 ? ` (${a2aCount})` : ""}`],
                    ["remote", t("remote.sourceRemote")],
                  ]
                    .map(
                      ([val, label]) =>
                        `<button type="button" class="df-filter-chip ${state.taskSourceFilter === val ? "is-active" : ""}" aria-pressed="${state.taskSourceFilter === val}" data-task-source="${val}">${esc(label)}</button>`,
                    )
                    .join("")}
                </div>
              </div>
              <div class="df-filter-chips df-task-filters-right">
                ${[
                  ["all", t("remote.taskFilterAll")],
                  [
                    "attention",
                    `${t("remote.taskFilterAttention")}${attentionCount > 0 ? ` (${attentionCount})` : ""}`,
                  ],
                  [
                    "scheduled",
                    `${t("remote.taskFilterScheduled")}${scheduledCount > 0 ? ` (${scheduledCount})` : ""}`,
                  ],
                  ["active", t("remote.taskFilterActive")],
                  ["history", t("tasks.history")],
                ]
                  .map(
                    ([val, label]) =>
                      `<button type="button" class="df-filter-chip ${state.taskStateFilter === val ? "is-active" : ""}" aria-pressed="${state.taskStateFilter === val}" data-task-state="${val}">${esc(label)}</button>`,
                  )
                  .join("")}
              </div>
            </div>`
          : ""
      }
      ${state.taskTotal > 30 ? `<div class="df-pager"><button id="rc-prev" class="df-btn df-btn-sm" ${!state.offset ? "disabled" : ""}>${esc(t("page.prev"))}</button><span>${state.offset + 1}–${Math.min(state.taskTotal, state.offset + 30)} / ${state.taskTotal}</span><button id="rc-next" class="df-btn df-btn-sm" ${state.offset + 30 >= state.taskTotal ? "disabled" : ""}>${esc(t("page.next"))}</button></div>` : ""}
      ${
        state.tasksError
          ? renderErrorBanner({
              message: `${t("error.tasksLoadFailed")}: ${formatCapturedError(state.tasksError)}`,
              retryId: "rc-retry-tasks",
              compact: true,
            })
          : ""
      }
      ${
        isInitialLoading
          ? `<div class="df-loading-rail" aria-hidden="true"><span></span></div>${renderSkeletonRows(viewName === "tasks" ? 5 : 3)}`
          : !hasUserFilter && state.tasks.length === 0
            ? state.tasksError
              ? ""
              : renderEmptyState({
                  title:
                    showDeviceScope && state.remoteTaskScope === "device"
                      ? t("remote.noDeviceTasks")
                      : t("remote.noTasks"),
                  compact: true,
                })
            : filtered.length === 0
              ? renderEmptyState({
                  title: t("remote.noFilteredTasks"),
                  actionHtml: `<button type="button" class="df-btn df-btn-sm" id="rc-reset-task-filters">${esc(t("common.resetFilters"))}</button>`,
                  compact: true,
                })
              : `<div class="df-list">
              ${filtered
                .map((task) => {
                  const isOpen = state.inspectedTaskId === task.taskId;
                  const canCancel = isTaskActive(task);
                  const blockInfo = describeTaskBlock(task);
                  const canAttach =
                    canCancel &&
                    state.lastContainer?.dataset.view === "remote" &&
                    Boolean(state.selectedClientId) &&
                    (state.activeTask?.taskId !== task.taskId ||
                      !hasPendingOrActiveRemoteStream(task.taskId) ||
                      state.streamStatus === "disconnected" ||
                      state.streamStatus === "closed");
                  return `
                    <div class="df-task-group ${isOpen ? "is-open" : ""}">
                      <div class="df-row is-clickable ${isOpen ? "is-selected" : ""}" role="button" tabindex="0" aria-expanded="${isOpen}" data-inspect-task="${esc(task.taskId)}">
                        <div class="df-row-main">
                          <div class="df-row-title">
                            <span class="df-pill ${statusPillClass(task.status)}">${esc(formatTaskStatus(task.status))}</span>
                            ${isA2aTask(task) ? `<span class="df-pill df-pill-accent">${esc(t("remote.a2aBadge"))}</span>` : ""}
                            ${blockInfo ? `<span class="df-pill ${blockInfo.pillClass}">${esc(blockInfo.label)}</span>` : ""}
                            ${task.action ? `<span class="df-pill mono">${esc(task.action)}</span>` : ""}
                            <span class="truncate">${esc(task.input?.text || task.taskId)}</span>
                          </div>
                          <div class="df-row-meta">
                            <span class="mono">${esc(task.taskId)}</span>
                            ${
                              task.resolvedClientId || task.target?.clientId
                                ? `<span title="${esc(task.resolvedClientId || task.target?.clientId)}">${esc(resolveTaskClientDisplay(task.resolvedClientId || task.target?.clientId))}</span>`
                                : ""
                            }
                            <span>${esc(formatRelativeTime(task.createdAt, locale))}</span>
                          </div>
                        </div>
                        <div class="df-row-right">
                          ${
                            canAttach
                              ? `<button type="button" class="df-btn df-btn-accent-subtle df-btn-sm" data-attach-task="${esc(task.taskId)}">${esc(t("remote.attachLiveStream"))}</button>`
                              : ""
                          }
                          ${
                            canCancel
                              ? `<button type="button" class="df-btn df-btn-danger df-btn-sm" data-cancel-task="${esc(task.taskId)}">${esc(t("remote.cancelTask"))}</button>`
                              : ""
                          }
                          <span class="df-task-chevron" aria-hidden="true">${icon("chevron")}</span>
                        </div>
                      </div>
                      <div class="df-collapse ${isOpen ? "is-open" : ""}" data-task-detail="${esc(task.taskId)}" ${isOpen ? "" : "inert"}>
                        <div class="df-collapse-inner">
                          <div class="df-task-drawer-body">
                            ${
                              blockInfo?.banner
                                ? `<div class="df-task-notice ${blockInfo.isDanger ? "is-danger" : ""}">${icon("alert")}<span>${esc(blockInfo.banner)}</span></div>`
                                : ""
                            }
                            <div class="df-task-tools"><a class="df-btn df-btn-sm" href="#/collaboration?task=${encodeURIComponent(task.taskId)}">${esc(t("tasks.trace"))}</a>${task.status === "completed" && task.resolvedConvId ? `<button type="button" class="df-btn df-btn-accent-subtle df-btn-sm" data-view-task-traj="${esc(task.taskId)}">${icon("trajectories")}<span>${esc(t("remote.viewResultTraj"))}</span></button>` : ""}<button type="button" class="df-btn df-btn-sm" data-follow="${esc(task.taskId)}">${esc(t("tasks.follow"))}</button></div>
                            ${task.result ? `<div style="margin-bottom:8px"><strong style="font-size:11.5px;color:var(--green-text)">${esc(t("remote.resultLabel"))}</strong><pre class="df-pre">${esc(task.result)}</pre></div>` : ""}
                            ${task.error ? `<div style="margin-bottom:8px"><strong style="font-size:11.5px;color:var(--red-text)">${esc(t("remote.errorLabel"))}</strong><pre class="df-pre">${esc(task.error)}</pre></div>` : ""}
                            <details class="df-details">
                              <summary>${icon("chevron")}<span>${esc(t("remote.taskPayloadJson"))}</span></summary>
                              <div class="df-details-body"><pre class="df-pre">${esc(prettyJson(task))}</pre></div>
                            </details>
                          </div>
                        </div>
                      </div>
                    </div>`;
                })
                .join("")}
            </div>`
      }
  `;
  return inDrawer ? innerHtml : `<div class="df-card df-card-tight">${innerHtml}</div>`;
}

function patchRecentTasksCard(container, ctx, locale) {
  if (!container.isConnected || !["remote", "tasks"].includes(container.dataset.view)) return;
  if (container.querySelector("#rc-tasks-drawer-trigger-slot")) {
    syncTasksDrawerTrigger(container, ctx);
  }
  const drawerHost = container.querySelector("#rc-tasks-drawer-host");
  if (drawerHost) {
    if (state.recentTasksOpen) {
      syncTasksDrawer(container, ctx, locale, { inPlace: true });
    }
    return;
  }
  const slot = container.querySelector("#rc-tasks-slot");
  if (!slot) return;
  slot.innerHTML = renderRecentTasksCard(locale);
  const setup = container.querySelector(".df-setup-card");
  if (setup && state.taskTotal && !setup.dataset.ready) {
    setup.open = false;
    setup.dataset.ready = "1";
  }
  bindRecentTasksCard(container, ctx, locale);
}

function bindRecentTasksCard(container, ctx) {
  const drawerHost = container.querySelector("#rc-tasks-drawer-host");
  const slot = container.querySelector("#rc-tasks-slot") || container;
  const reloadScope = drawerHost?.contains(slot) ? drawerHost : slot;
  bindAnimatedDetails(slot);

  const reloadTasks = () => {
    const btn = reloadScope.querySelector("#rc-reload-tasks");
    if (btn) {
      btn.classList.add("is-refreshing");
      btn.disabled = true;
    }
    void loadTasks(() => patchActiveRecentTasks());
  };
  function changePage(offset) {
    state.offset = offset;
    ctx.onFilterChange?.();
    if (state.wsTasksRefreshTimer) {
      clearTimeout(state.wsTasksRefreshTimer);
      state.wsTasksRefreshTimer = null;
    }
    state.tasksReqSeq++;
    state.tasksLoading = false;
    state.tasksLoaded = false;
    state.tasks = [];
    state.inspectedTaskId = null;
    reloadTasks();
    patchActiveRecentTasks();
  }
  slot.querySelector("#rc-toggle-recent-tasks")?.addEventListener("click", () => {
    state.recentTasksOpen = !state.recentTasksOpen;
    if (!state.recentTasksOpen) {
      state.inspectedTaskId = null;
    }
    patchActiveRecentTasks();
  });
  slot.querySelector("#rc-collapse-recent-tasks")?.addEventListener("click", () => {
    state.recentTasksOpen = false;
    state.inspectedTaskId = null;
    patchActiveRecentTasks();
  });
  slot
    .querySelector("#rc-prev")
    ?.addEventListener("click", () => changePage(Math.max(0, state.offset - 30)));
  slot.querySelector("#rc-next")?.addEventListener("click", () => changePage(state.offset + 30));
  reloadScope.querySelector("#rc-reload-tasks")?.addEventListener("click", reloadTasks);
  slot.querySelector("#rc-retry-tasks")?.addEventListener("click", reloadTasks);

  slot.querySelectorAll("[data-task-device-scope]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const next = btn.getAttribute("data-task-device-scope") || "device";
      if (state.remoteTaskScope === next) return;
      state.remoteTaskScope = next;
      changePage(0);
    });
  });

  slot.querySelectorAll("[data-task-source]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const next = btn.getAttribute("data-task-source") || "all";
      if (state.taskSourceFilter === next) return;
      state.taskSourceFilter = next;
      changePage(0);
    });
  });

  slot.querySelectorAll("[data-task-state]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const next = btn.getAttribute("data-task-state") || "all";
      if (state.taskStateFilter === next) return;
      state.taskStateFilter = next;
      changePage(0);
    });
  });

  slot.querySelector("#rc-reset-task-filters")?.addEventListener("click", () => {
    state.taskSourceFilter = "all";
    state.taskStateFilter = "all";
    state.taskClient = "";
    state.taskQuery = "";
    const input = container.querySelector("#df-task-search input");
    if (input) input.value = "";
    container.querySelector("#df-device-reset")?.remove();
    changePage(0);
  });

  for (const button of slot.querySelectorAll("[data-view-task-traj]"))
    button.onclick = () => {
      const task = state.tasks.find((item) => item.taskId === button.dataset.viewTaskTraj);
      if (task) void navigateToTaskTrajectory(task, state.selectedClientId, button, ctx);
    };
  for (const button of slot.querySelectorAll("[data-follow]"))
    button.onclick = () => {
      const task = state.tasks.find((item) => item.taskId === button.dataset.follow);
      const target = task?.resolvedClientId || task?.target?.clientId;
      const targetClient = (ctx.clients || []).find((client) => client.clientId === target) || null;
      const clientId = targetClient?.clientId;
      if (clientId) {
        selectRemoteClient(clientId);
      }
      const followCtx = buildFollowUpContext(
        task || { taskId: button.dataset.follow },
        targetClient,
        clientId && clientId === state.selectedClientId ? state.convs : [],
        ctx.trajectories || [],
      );
      state.parentTaskId = followCtx.parentTaskId;
      state.parentTaskSummary = followCtx.parentTaskSummary;
      state.convMode = followCtx.convMode;
      state.convIdInput = followCtx.convIdInput;
      state.convLabel = followCtx.convLabel;
      state.tabId = followCtx.tabId;
      state.tabAutoBound = followCtx.tabAutoBound;
      state.action = "agent.run";
      state.contextInherit =
        followCtx.convMode === "last" || followCtx.tabAutoBound || !followCtx.tabId;
      state.tabModeExplicit = false;
      state.convPickerOpen = false;
      state.targetPickerOpen = false;
      state.recentTasksOpen = false;
      releaseTasksDrawerTrap();
      state.subTab = "agent";
      ctx.navigate("remote", { clientId });
      container.querySelector("#rc-prompt")?.focus();
    };
  slot.querySelectorAll("[data-attach-task]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const id = btn.getAttribute("data-attach-task");
      const task = state.tasks.find((tItem) => tItem.taskId === id);
      if (!task) return;
      state.activeTask = task;
      state.streamJustCreated = true;
      state.recentTasksOpen = false;
      syncTasksDrawerTrigger(container, ctx);
      syncTasksDrawer(container, ctx, getLocale(), { restoreFocus: false });
      const cid = state.selectedClientId;
      attachTaskStream(task.taskId, (doneTask) => handleActiveTaskTerminal(doneTask, cid, ctx), {
        resetRetryCount: true,
      });
      rerenderIfActive(cid, "agent");
      state.streamJustCreated = false;
    });
  });

  slot.querySelectorAll("[data-inspect-task]").forEach((el) => {
    const toggle = (e) => {
      if (e?.target?.closest?.("[data-cancel-task], [data-attach-task]")) return;
      const id = el.getAttribute("data-inspect-task");
      state.inspectedTaskId = state.inspectedTaskId === id ? null : id;
      slot.querySelectorAll("[data-inspect-task]").forEach((row) => {
        const rid = row.getAttribute("data-inspect-task");
        const open = rid === state.inspectedTaskId;
        row.classList.toggle("is-selected", open);
        row.setAttribute("aria-expanded", String(open));
        row.closest(".df-task-group")?.classList.toggle("is-open", open);
        row.querySelector(".df-task-chevron")?.classList.toggle("is-open", open);
      });
      slot.querySelectorAll("[data-task-detail]").forEach((panel) => {
        const rid = panel.getAttribute("data-task-detail");
        const open = rid === state.inspectedTaskId;
        panel.classList.toggle("is-open", open);
        panel.inert = !open;
      });
    };
    el.addEventListener("click", toggle);
    el.addEventListener("keydown", (e) => {
      if (e.target !== el && e.target?.closest?.("button, a, input, select, textarea")) return;
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        toggle(e);
      }
    });
  });

  slot.querySelectorAll("[data-cancel-task]").forEach((btn) => {
    btn.addEventListener("click", async (e) => {
      e.stopPropagation();
      if (btn.disabled) return;
      const id = btn.getAttribute("data-cancel-task");
      setButtonBusy(btn, true);
      try {
        const res = await api.cancelTask(id);
        const alreadyTerminal = res?.task && !isTaskActive(res.task);
        if (res?.task) {
          upsertTask(res.task);
          if (state.activeTask?.taskId === id && isTaskActive(state.activeTask)) {
            state.activeTask = res.task;
            if (!isTaskActive(res.task)) closeRemoteStream();
            patchStreamDom();
          }
        }
        showToast(
          alreadyTerminal ? t("remote.toastTaskCancelled") : t("remote.toastCancelRequested"),
          "warning",
        );
        void loadTasks(() => patchActiveRecentTasks());
      } catch (err) {
        if (btn.isConnected) setButtonBusy(btn, false);
        if (err?.status === 401) return;
        showToast(err.message || t("remote.cancelFailed"), "error");
      }
    });
  });
}

function resizePromptTextarea(el) {
  if (!el) return;
  el.style.height = "auto";
  const maxHeight = 168;
  const nextHeight = Math.min(maxHeight, Math.max(40, el.scrollHeight));
  el.style.height = `${nextHeight}px`;
  el.style.overflowY = el.scrollHeight > maxHeight ? "auto" : "hidden";
}

function enqueueFollowUpForSession(clientId, text) {
  const clean = String(text || "").trim();
  if (!clean) return false;
  const activeConvId = getSelectedRemoteConvId();
  const q = getSessionQueue(clientId, activeConvId);
  q.items.push({
    id: `q_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    text: clean,
    createdAt: Date.now(),
  });
  state.prompt = "";
  persistSessionDraft(clientId, activeConvId, "");
  showToast(t("remote.queueAdded"), "info");
  rerenderIfActive(clientId, "agent", "#rc-prompt");
  return true;
}

function applyTargetPickerOption(container, client, ctx, opt) {
  if (!opt) return;
  const clientId = client.clientId;
  const wasAtTrigger = state.targetPickerTrigger === "at";
  if (wasAtTrigger && state.prompt.endsWith("@")) {
    state.prompt = state.prompt.slice(0, -1);
    persistSessionDraft(clientId, getSelectedRemoteConvId(), state.prompt);
  }
  state.targetPickerOpen = false;
  state.targetPickerTrigger = "chip";
  state.targetPickerIndex = 0;
  state.convPickerOpen = false;
  state.stopConfirmTaskId = null;
  state.cancellingTaskId = null;

  if (opt.kind === "inherit") {
    state.action = "agent.run";
    state.contextInherit = true;
    state.tabModeExplicit = false;
    const activeConvId = getSelectedRemoteConvId();
    if (state.convMode === "id" && activeConvId) {
      const tabMatch = resolveUniqueTabForConversation(client, activeConvId);
      state.tabId = tabMatch.tabId || resolveDefaultComposerTarget(client);
      state.tabAutoBound = tabMatch.autoBound;
    } else {
      state.tabAutoBound = false;
    }
    rerenderIfActive(clientId, "agent", "#rc-prompt");
  } else if (opt.kind === "direct") {
    state.action = "agent.run";
    state.tabId = REMOTE_AGENT_TAB_ID;
    state.contextInherit = false;
    state.tabModeExplicit = true;
    state.tabAutoBound = false;
    rerenderIfActive(clientId, "agent", "#rc-prompt");
  } else if (opt.kind === "open_url") {
    state.action = "tab.open_run";
    state.contextInherit = false;
    state.tabModeExplicit = true;
    state.tabAutoBound = false;
    rerenderIfActive(clientId, "agent", "#rc-open-url");
  } else {
    state.action = "agent.run";
    state.tabId = opt.value || "";
    state.contextInherit = false;
    state.tabModeExplicit = true;
    state.tabAutoBound = false;
    rerenderIfActive(clientId, "agent", "#rc-prompt");
  }
}

function applyConvPickerOption(container, client, ctx, opt) {
  if (!opt) return;
  const clientId = client.clientId;
  const fresh = getFreshClient(state.lastCtx || ctx, clientId) || client;
  state.convPickerOpen = false;
  state.convPickerIndex = 0;
  state.targetPickerOpen = false;
  state.stopConfirmTaskId = null;

  if (opt.kind === "new") {
    flushActiveDraft();
    closeRemoteStream();
    clearRemoteStreamBuffer();
    state.activeTask = null;
    state.chatConvId = "";
    resetChatHistoryPagination();
    state.chatHistoryError = null;
    state.chatLocalTurns = [];
    state.convMode = "new";
    state.convIdInput = "";
    state.convLabel = "";
    state.convIdEntryOpen = false;
    state.parentTaskId = "";
    state.parentTaskSummary = "";
    state.contextInherit = false;
    state.prompt = loadSessionDraft(clientId, "");
    if (!state.tabModeExplicit) {
      state.tabId = resolveDefaultComposerTarget(fresh);
      state.tabAutoBound = false;
    }
    (state.lastCtx || ctx)?.onSelectConv?.("");
    rerenderIfActive(clientId, "agent", "#rc-prompt");
    return;
  }

  if (opt.kind === "last") {
    flushActiveDraft();
    state.convMode = "last";
    state.convIdInput = "";
    state.convLabel = "";
    state.convIdEntryOpen = false;
    state.chatConvId = "";
    resetChatHistoryPagination();
    state.chatHistoryError = null;
    state.chatLocalTurns = [];
    state.prompt = loadSessionDraft(clientId, "");
    if (!state.tabModeExplicit) {
      state.action = "agent.run";
      state.contextInherit = true;
      state.tabAutoBound = false;
    }
    (state.lastCtx || ctx)?.onSelectConv?.("");
    rerenderIfActive(clientId, "agent", "#rc-prompt");
    return;
  }

  if (opt.kind === "manual") {
    state.convMode = "id";
    state.convIdEntryOpen = true;
    if (!state.tabModeExplicit) {
      state.action = "agent.run";
      state.contextInherit = true;
    }
    rerenderIfActive(clientId, "agent", "#rc-conv-id");
    return;
  }

  if (opt.kind === "id" && opt.value) {
    const cleanId = String(opt.value).trim();
    flushActiveDraft();
    state.convMode = "id";
    state.convIdInput = cleanId;
    state.convLabel = opt.title || "";
    state.convIdEntryOpen = false;
    state.chatConvId = cleanId;
    resetChatHistoryPagination();
    state.chatHistoryError = null;
    state.chatLocalTurns = [];
    state.prompt = loadSessionDraft(clientId, cleanId);
    if (state.activeTask && state.activeTask.resolvedConvId !== cleanId) {
      closeRemoteStream();
      clearRemoteStreamBuffer();
      state.activeTask = null;
    }
    if (!state.tabModeExplicit) {
      state.action = "agent.run";
      state.contextInherit = true;
      const tabMatch = resolveUniqueTabForConversation(fresh, cleanId);
      state.tabId = tabMatch.tabId || resolveDefaultComposerTarget(fresh);
      state.tabAutoBound = tabMatch.autoBound;
    } else if (!state.tabId || state.tabAutoBound) {
      const tabMatch = resolveUniqueTabForConversation(fresh, cleanId);
      state.tabId = tabMatch.tabId || resolveDefaultComposerTarget(fresh);
      state.tabAutoBound = tabMatch.autoBound;
    }
    (state.lastCtx || ctx)?.onSelectConv?.(cleanId);
    rerenderIfActive(clientId, "agent", "#rc-prompt");
    if (fresh.online) {
      void loadChatHistory(clientId, cleanId, () => rerenderIfActive(clientId, "agent"));
    }
  }
}

function clampPopoverToComposer(container, popoverSelector) {
  const card = container?.querySelector?.(".df-chat-composer-card");
  const pop = container?.querySelector?.(popoverSelector);
  if (!card?.getBoundingClientRect || !pop?.getBoundingClientRect) return;
  pop.style.left = "";
  pop.style.right = "";
  const cardRect = card.getBoundingClientRect();
  const popRect = pop.getBoundingClientRect();
  if (!cardRect.width || !popRect.width) return;
  const pad = 4;
  if (popRect.right > cardRect.right - pad) {
    const shift = Math.ceil(popRect.right - (cardRect.right - pad));
    const maxShift = Math.max(0, Math.floor(popRect.left - (cardRect.left + pad)));
    pop.style.left = `-${Math.min(shift, maxShift)}px`;
  }
}

function renderAndBindConvPopover(container, client, ctx) {
  const popoverSlot = container.querySelector("#rc-conv-popover-slot");
  const chipSlot = container.querySelector("#rc-conv-chip-slot");
  if (popoverSlot) {
    popoverSlot.innerHTML = renderConvPopoverMarkup(client, ctx);
    const items = buildConvPickerItems(client, ctx);
    popoverSlot.querySelectorAll("[data-conv-opt-idx]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const idx = Number(btn.getAttribute("data-conv-opt-idx"));
        applyConvPickerOption(container, client, ctx, items[idx]);
      });
    });
    if (state.convPickerOpen) clampPopoverToComposer(container, "#rc-conv-popover");
  }
  if (chipSlot) {
    chipSlot.innerHTML = renderConvChipMarkup(client, ctx);
    bindConvChipEvents(container, client, ctx);
  }
}

function bindConvChipEvents(container, client, ctx) {
  const scope = container.querySelector("#rc-conv-chip-slot");
  const btn =
    scope?.querySelector("#rc-conv-switcher") || container.querySelector("#rc-conv-switcher");
  btn?.addEventListener("click", (e) => {
    e.stopPropagation();
    const opening = !state.convPickerOpen;
    state.convPickerOpen = opening;
    state.convPickerIndex = -1;
    const fresh = getFreshClient(state.lastCtx || ctx, client.clientId) || client;
    if (opening) {
      if (state.targetPickerOpen) {
        state.targetPickerOpen = false;
        state.targetPickerTrigger = "chip";
        renderAndBindTargetPopover(container, fresh, ctx);
      }
      if (state.stopConfirmTaskId) {
        state.stopConfirmTaskId = null;
        syncStopConfirmBar(container, client.clientId, false);
        syncComposerRightControls(container);
      }
    }
    renderAndBindConvPopover(container, fresh, ctx);
  });
}

function renderAndBindTargetPopover(container, client, ctx) {
  const popoverSlot = container.querySelector("#rc-target-popover-slot");
  const chipSlot = container.querySelector("#rc-target-chip-slot");
  if (popoverSlot) {
    popoverSlot.innerHTML = renderTargetPopoverMarkup(client);
    const items = buildTargetPickerItems(client);
    popoverSlot.querySelectorAll("[data-target-opt-idx]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const idx = Number(btn.getAttribute("data-target-opt-idx"));
        applyTargetPickerOption(container, client, ctx, items[idx]);
      });
    });
    if (state.targetPickerOpen) clampPopoverToComposer(container, "#rc-target-popover");
  }
  if (chipSlot) {
    chipSlot.innerHTML = renderTargetChipMarkup(client);
    bindTargetChipEvents(container, client, ctx);
  }
}

function bindTargetChipEvents(container, client, ctx) {
  const scope = container.querySelector("#rc-target-chip-slot");
  const btn = scope?.querySelector("#rc-target-chip") || container.querySelector("#rc-target-chip");
  btn?.addEventListener("click", (e) => {
    e.stopPropagation();
    const opening = !state.targetPickerOpen;
    state.targetPickerOpen = opening;
    state.targetPickerTrigger = "chip";
    state.targetPickerIndex = -1;
    const fresh = getFreshClient(state.lastCtx || ctx, client.clientId) || client;
    if (opening) {
      if (state.convPickerOpen) {
        state.convPickerOpen = false;
        renderAndBindConvPopover(container, fresh, ctx);
      }
      if (state.stopConfirmTaskId) {
        state.stopConfirmTaskId = null;
        syncStopConfirmBar(container, client.clientId, false);
        syncComposerRightControls(container);
      }
    }
    renderAndBindTargetPopover(container, fresh, ctx);
  });
}

function bindComposerRightActionEvents(container, client, ctx) {
  const clientId = client.clientId;
  const scope = container.querySelector("#rc-composer-actions");
  const q = (sel) => scope?.querySelector(sel) || container.querySelector(sel);
  q("#rc-dispatch")?.addEventListener("click", (e) => {
    void dispatchRemoteInstruction(clientId, state.prompt, {
      mode: "run",
      ctx,
      triggerBtn: e.currentTarget,
    });
  });
  q("#rc-steer-now")?.addEventListener("click", (e) => {
    void dispatchRemoteInstruction(clientId, state.prompt, {
      mode: "steer",
      ctx,
      triggerBtn: e.currentTarget,
    });
  });
  q("#rc-queue-add")?.addEventListener("click", () => {
    enqueueFollowUpForSession(clientId, state.prompt);
  });
  q("#rc-stop-active")?.addEventListener("click", (e) => {
    e.stopPropagation();
    const activeTask = doesTaskBelongToClient(state.activeTask, clientId) ? state.activeTask : null;
    if (!activeTask?.taskId || !isTaskActive(activeTask)) return;
    if (state.cancellingTaskId === activeTask.taskId) return;
    const opening = state.stopConfirmTaskId !== activeTask.taskId;
    state.stopConfirmTaskId = opening ? activeTask.taskId : null;
    if (opening) {
      const fresh = getFreshClient(state.lastCtx || ctx, clientId) || client;
      if (state.convPickerOpen) {
        state.convPickerOpen = false;
        renderAndBindConvPopover(container, fresh, ctx);
      }
      if (state.targetPickerOpen) {
        state.targetPickerOpen = false;
        state.targetPickerTrigger = "chip";
        renderAndBindTargetPopover(container, fresh, ctx);
      }
    }
    syncStopConfirmBar(container, clientId, opening);
    syncComposerRightControls(container);
    if (!opening) {
      const promptEl = container.querySelector("#rc-prompt");
      promptEl?.focus({ preventScroll: true });
    }
  });
}

function bindAgentSubTab(container, client, ctx) {
  const clientId = client.clientId;

  const syncManualConvTitleHint = () => {
    const fresh = getFreshClient(ctx, clientId) || client;
    const curId = state.convIdInput.trim();
    const title = resolveConversationTitle(
      curId,
      fresh,
      state.convs,
      (state.lastCtx || ctx)?.trajectories || [],
      state.convLabel,
    );
    const hintEl = container.querySelector("#rc-conv-title-hint");
    if (hintEl) {
      hintEl.hidden = !title;
      const strong = hintEl.querySelector("strong");
      if (strong) {
        strong.textContent = title;
        strong.title = title;
      }
    }
  };

  const resetToNewConversation = () => {
    const fresh = getFreshClient(ctx, clientId) || client;
    applyConvPickerOption(container, fresh, ctx, { kind: "new" });
  };

  const selectChatConversation = (convId, title = "") => {
    const cleanId = String(convId || "").trim();
    if (!cleanId) return;
    const fresh = getFreshClient(ctx, clientId) || client;
    applyConvPickerOption(container, fresh, ctx, { kind: "id", value: cleanId, title });
  };

  container.querySelector("#rc-open-tasks-from-empty")?.addEventListener("click", () => {
    container.querySelector("#rc-open-tasks-drawer")?.click();
  });

  container.querySelector("#rc-chat-new-conv")?.addEventListener("click", resetToNewConversation);
  container
    .querySelector("#rc-chat-notfound-new")
    ?.addEventListener("click", resetToNewConversation);
  container.querySelector("#rc-chat-err-retry")?.addEventListener("click", () => {
    const id = state.chatConvId || state.convIdInput.trim();
    if (id) void loadChatHistory(clientId, id, () => rerenderIfActive(clientId, "agent"));
  });

  container.querySelector("#rc-manual-conv-close")?.addEventListener("click", () => {
    state.convIdEntryOpen = false;
    if (!state.convIdInput.trim()) {
      state.convMode = "new";
      state.chatConvId = "";
      state.contextInherit = false;
      (state.lastCtx || ctx)?.onSelectConv?.("");
    }
    rerenderIfActive(clientId, "agent", "#rc-prompt");
  });

  container.querySelector("#rc-chat-copy-conv")?.addEventListener("click", async (e) => {
    const id = state.chatConvId || state.convIdInput.trim();
    if (id) await safeCopy(id, e.currentTarget);
  });

  container.querySelector("#rc-chat-refresh-history")?.addEventListener("click", () => {
    const id = state.chatConvId || state.convIdInput.trim();
    if (id) {
      void loadChatHistory(clientId, id, () => rerenderIfActive(clientId, "agent"), {
        fresh: true,
        preserveFilter: true,
      });
    }
  });

  bindLiveDockEvents(container, client, ctx);

  container.querySelectorAll("[data-chat-filter]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const nextFilter = btn.getAttribute("data-chat-filter") || "all";
      const id = state.chatConvId || state.convIdInput.trim();
      if (!id || (nextFilter === state.chatFilter && !state.chatHasNewer)) return;
      void loadChatHistory(clientId, id, () => rerenderIfActive(clientId, "agent"), {
        filter: nextFilter,
      });
    });
  });

  container.querySelector("#rc-chat-jump-compaction")?.addEventListener("click", () => {
    const id = state.chatConvId || state.convIdInput.trim();
    if (!id || state.chatActiveStartSeq <= 1) return;
    void loadChatHistory(clientId, id, () => rerenderIfActive(clientId, "agent"), {
      aroundIndex: Math.max(0, state.chatActiveStartSeq - 1),
      filter: "all",
    });
  });

  container.querySelector("#rc-chat-jump-form")?.addEventListener("submit", (e) => {
    e.preventDefault();
    const inputEl = container.querySelector("#rc-chat-jump-input");
    const rawVal = inputEl ? inputEl.value.trim() : "";
    state.chatJumpInput = rawVal;
    const targetNum = Number(rawVal);
    const id = state.chatConvId || state.convIdInput.trim();
    if (!id || !Number.isFinite(targetNum) || targetNum < 1) return;
    void loadChatHistory(clientId, id, () => rerenderIfActive(clientId, "agent"), {
      aroundIndex: Math.max(0, Math.floor(targetNum) - 1),
      filter: "all",
    });
  });

  container.querySelector("#rc-chat-open-traj")?.addEventListener("click", () => {
    const liveCtx = state.lastCtx || ctx;
    const id = state.chatConvId || state.convIdInput.trim();
    const trajs = liveCtx?.trajectories || [];
    const matched = id
      ? trajs.find((it) => it.conversationId === id || it.id === `conv-${id}`)
      : null;
    if (matched?.id) {
      liveCtx.navigate("trajectories", { trajectoryId: matched.id });
    } else {
      liveCtx.navigate("trajectories", { client: clientId });
    }
  });

  container.querySelector("#rc-chat-load-newer")?.addEventListener("click", () => {
    const id = state.chatConvId || state.convIdInput.trim();
    if (id && state.chatHasNewer) {
      void loadNewerChatHistory(clientId, id, (ev) => {
        if (ev?.phase === "start") {
          patchPagingButtonLoading(container, "#rc-chat-load-newer", t("remote.loadNewer"));
          return;
        }
        rerenderIfActive(clientId, "agent");
      });
    }
  });

  container.querySelector("#rc-chat-jump-live")?.addEventListener("click", () => {
    const id = state.chatConvId || state.convIdInput.trim();
    state.chatFollowTail = true;
    state.chatUnreadNewCount = 0;
    if (id) {
      void loadChatHistory(clientId, id, () => rerenderIfActive(clientId, "agent"), {
        filter: "all",
      });
    }
  });

  container.querySelectorAll("[data-expand-msg-id]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const msgId = btn.getAttribute("data-expand-msg-id") || "";
      const id = state.chatConvId || state.convIdInput.trim();
      if (id && msgId) {
        void expandSummaryMessage(clientId, id, msgId, container);
      }
    });
  });

  container.querySelectorAll("[data-toggle-compaction-id]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const msgId = btn.getAttribute("data-toggle-compaction-id") || "";
      if (!msgId) return;
      if (state.chatExpandedCompactionIds.has(msgId)) {
        state.chatExpandedCompactionIds.delete(msgId);
      } else {
        state.chatExpandedCompactionIds.add(msgId);
      }
      rerenderIfActive(clientId, "agent");
    });
  });

  container.querySelector("#rc-chat-load-earlier")?.addEventListener("click", () => {
    const historyLen = (state.chatMessages || []).filter((m) => m && typeof m === "object").length;
    const localHidden =
      !state.chatShowAllHistory && historyLen > CHAT_VISIBLE_PAGE_SIZE
        ? historyLen - CHAT_VISIBLE_PAGE_SIZE
        : 0;
    if (localHidden > 0) {
      const listEl = container.querySelector("#rc-chat-messages");
      state.chatPrependAnchor = captureChatScrollAnchor(listEl);
      state.chatShowAllHistory = true;
      rerenderIfActive(clientId, "agent");
      return;
    }
    const id = state.chatConvId || state.convIdInput.trim();
    if (id && state.chatHasMore) {
      void loadEarlierChatHistory(clientId, id, (ev) => {
        if (ev?.phase === "start") {
          patchPagingButtonLoading(
            container,
            "#rc-chat-load-earlier",
            t("remote.chatLoadingEarlier"),
          );
          return;
        }
        rerenderIfActive(clientId, "agent");
      });
    }
  });

  container.querySelectorAll("[data-chat-pick-conv]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.getAttribute("data-chat-pick-conv") || "";
      const fresh = getFreshClient(ctx, clientId) || client;
      const matched = collectClientConversations(fresh, state.convs).find((cv) => cv.id === id);
      selectChatConversation(id, matched?.title || "");
    });
  });

  container.querySelectorAll("[data-chat-copy]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      await safeCopy(btn.getAttribute("data-chat-copy") || "", btn);
    });
  });

  const chatMessagesEl = container.querySelector("#rc-chat-messages");
  bindMarkdownCopyButtons(chatMessagesEl, safeCopy);
  chatMessagesEl?.addEventListener(
    "scroll",
    () => {
      const dist =
        chatMessagesEl.scrollHeight - chatMessagesEl.scrollTop - chatMessagesEl.clientHeight;
      if (dist > CHAT_FOLLOW_THRESHOLD_PX) {
        if (state.chatFollowTail) state.chatFollowTail = false;
      } else if (
        dist <= 48 &&
        !state.chatFollowPausedByUser &&
        !state.chatFollowTail &&
        !state.chatHasNewer
      ) {
        const id = state.chatConvId || state.convIdInput.trim();
        resumeFollowTail(container, clientId, id, { scroll: false });
        return;
      }
      updateJumpBottomVisibility(container);
    },
    { passive: true },
  );
  updateJumpBottomVisibility(container);

  container.querySelector("#rc-jump-bottom")?.addEventListener("click", () => {
    const id = state.chatConvId || state.convIdInput.trim();
    resumeFollowTail(container, clientId, id, { scroll: true });
  });

  container
    .querySelector("#rc-stream-trace-slot .df-trace-box")
    ?.addEventListener("toggle", (e) => {
      state.streamTraceOpen = e.currentTarget.open;
    });

  // Conversation & target chips & popovers
  bindConvChipEvents(container, client, ctx);
  if (state.convPickerOpen) {
    renderAndBindConvPopover(container, client, ctx);
  }
  bindTargetChipEvents(container, client, ctx);
  if (state.targetPickerOpen) {
    renderAndBindTargetPopover(container, client, ctx);
  }
  if (state.stopConfirmTaskId) {
    bindStopConfirmEvents(container, clientId);
  }
  const closePopoverOnOutside = (e) => {
    if (state.convPickerOpen && !e.target?.closest?.("#rc-conv-popover, #rc-conv-switcher")) {
      state.convPickerOpen = false;
      const fresh = getFreshClient(state.lastCtx || ctx, clientId) || client;
      if (container.isConnected) renderAndBindConvPopover(container, fresh, ctx);
    }
    if (state.targetPickerOpen && !e.target?.closest?.("#rc-target-popover, #rc-target-chip")) {
      state.targetPickerOpen = false;
      state.targetPickerTrigger = "chip";
      const fresh = getFreshClient(state.lastCtx || ctx, clientId) || client;
      if (container.isConnected) renderAndBindTargetPopover(container, fresh, ctx);
    }
    if (state.stopConfirmTaskId && !e.target?.closest?.("#rc-stop-confirm, #rc-stop-active")) {
      state.stopConfirmTaskId = null;
      if (container.isConnected) {
        syncStopConfirmBar(container, clientId, false);
        syncComposerRightControls(container);
      }
    }
  };
  container.querySelector(".df-chat-workspace")?.addEventListener("click", closePopoverOnOutside);

  // Follow-up queue actions
  const activeConvId = getSelectedRemoteConvId();
  container.querySelector("#rc-queue-run-next")?.addEventListener("click", (e) => {
    const liveConvId = getSelectedRemoteConvId();
    const liveQ = state.queueBySession.get(sessionQueueKey(clientId, liveConvId));
    const firstId = liveQ?.items[0]?.id;
    if (!firstId) return;
    void dispatchQueuedFollowUp(clientId, liveConvId, firstId, "run", ctx, e.currentTarget);
  });
  container.querySelector("#rc-queue-clear")?.addEventListener("click", () => {
    const liveQ = state.queueBySession.get(sessionQueueKey(clientId, activeConvId));
    if (liveQ) {
      liveQ.items = [];
      liveQ.paused = false;
    }
    rerenderIfActive(clientId, "agent", "#rc-prompt");
  });
  container.querySelectorAll("[data-queue-steer]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const qid = btn.getAttribute("data-queue-steer");
      if (!qid) return;
      const liveConvId = getSelectedRemoteConvId();
      const activeRunning =
        doesTaskBelongToClient(state.activeTask, clientId) && isTaskActive(state.activeTask);
      void dispatchQueuedFollowUp(
        clientId,
        liveConvId,
        qid,
        activeRunning ? "steer" : "run",
        ctx,
        btn,
      );
    });
  });
  container.querySelectorAll("[data-queue-edit]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const qid = btn.getAttribute("data-queue-edit");
      const liveQ = state.queueBySession.get(sessionQueueKey(clientId, activeConvId));
      const idx = liveQ ? liveQ.items.findIndex((it) => it.id === qid) : -1;
      if (idx < 0) return;
      const [item] = liveQ.items.splice(idx, 1);
      if (liveQ.items.length === 0) liveQ.paused = false;
      state.prompt = state.prompt.trim() ? `${item.text}\n${state.prompt}` : item.text;
      persistSessionDraft(clientId, activeConvId, state.prompt);
      rerenderIfActive(clientId, "agent", "#rc-prompt");
    });
  });
  container.querySelectorAll("[data-queue-remove]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const qid = btn.getAttribute("data-queue-remove");
      const liveQ = state.queueBySession.get(sessionQueueKey(clientId, activeConvId));
      if (!liveQ) return;
      liveQ.items = liveQ.items.filter((it) => it.id !== qid);
      if (liveQ.items.length === 0) liveQ.paused = false;
      rerenderIfActive(clientId, "agent", "#rc-prompt");
    });
  });

  container.querySelector("#rc-open-url")?.addEventListener("input", (e) => {
    state.openUrl = e.target.value;
    const chipSlot = container.querySelector("#rc-target-chip-slot");
    if (chipSlot) {
      chipSlot.innerHTML = renderTargetChipMarkup(client);
      bindTargetChipEvents(container, client, ctx);
    }
  });

  container.querySelector("#rc-conv-id")?.addEventListener("input", (e) => {
    state.convIdInput = e.target.value;
    state.convLabel = "";
    syncManualConvTitleHint();
  });

  container.querySelector("#rc-conv-id")?.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && state.convIdInput.trim()) {
      e.preventDefault();
      selectChatConversation(state.convIdInput.trim());
    }
  });

  container.querySelector("#rc-copy-cid")?.addEventListener("click", async (e) => {
    await safeCopy(clientId, e.currentTarget);
  });

  container.querySelector("#rc-schedule-toggle")?.addEventListener("click", () => {
    state.scheduleOpen = !state.scheduleOpen;
    rerenderIfActive(clientId, "agent", state.scheduleOpen ? "#rc-schedule-at" : "#rc-prompt");
  });

  const scheduleInput = container.querySelector("#rc-schedule-at");
  const scheduleClearBtn = container.querySelector("#rc-schedule-clear");
  scheduleInput?.addEventListener("change", (e) => {
    state.scheduleAt = e.target.value;
    rerenderIfActive(clientId, "agent");
  });
  scheduleClearBtn?.addEventListener("click", () => {
    state.scheduleAt = "";
    state.scheduleOpen = false;
    rerenderIfActive(clientId, "agent", "#rc-prompt");
  });

  container.querySelector("#rc-clear-parent")?.addEventListener("click", (e) => {
    state.parentTaskId = "";
    state.parentTaskSummary = "";
    e.currentTarget.remove();
  });

  const promptEl = container.querySelector("#rc-prompt");
  resizePromptTextarea(promptEl);
  promptEl?.addEventListener("input", (e) => {
    const val = e.target.value;
    state.prompt = val;
    resizePromptTextarea(promptEl);
    scheduleDraftSave(clientId, getSelectedRemoteConvId(), val);
    syncComposerRightControls(container);

    const fresh = getFreshClient(state.lastCtx || ctx, clientId) || client;
    if (
      val.endsWith("@") &&
      fresh.online &&
      (fresh.tabs || []).length > 0 &&
      !state.targetPickerOpen
    ) {
      if (state.convPickerOpen) {
        state.convPickerOpen = false;
        renderAndBindConvPopover(container, fresh, ctx);
      }
      state.targetPickerOpen = true;
      state.targetPickerTrigger = "at";
      state.targetPickerIndex = 0;
      renderAndBindTargetPopover(container, fresh, ctx);
    } else if (!val.endsWith("@") && state.targetPickerOpen && state.targetPickerTrigger === "at") {
      state.targetPickerOpen = false;
      state.targetPickerTrigger = "chip";
      renderAndBindTargetPopover(container, fresh, ctx);
    }
  });
  promptEl?.addEventListener("blur", () => {
    flushActiveDraft();
  });

  bindComposerRightActionEvents(container, client, ctx);

  promptEl?.addEventListener("keydown", (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === "Escape" && state.stopConfirmTaskId) {
      e.preventDefault();
      state.stopConfirmTaskId = null;
      syncStopConfirmBar(container, clientId, false);
      syncComposerRightControls(container);
      return;
    }
    if (state.convPickerOpen) {
      const fresh = getFreshClient(state.lastCtx || ctx, clientId) || client;
      const items = buildConvPickerItems(fresh, ctx);
      if (e.key === "Escape") {
        e.preventDefault();
        state.convPickerOpen = false;
        renderAndBindConvPopover(container, fresh, ctx);
        return;
      }
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        if (items.length > 0) {
          state.convPickerIndex =
            state.convPickerIndex < 0
              ? e.key === "ArrowDown"
                ? 0
                : items.length - 1
              : (state.convPickerIndex + (e.key === "ArrowDown" ? 1 : -1) + items.length) %
                items.length;
          renderAndBindConvPopover(container, fresh, ctx);
        }
        return;
      }
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        const pickIdx =
          state.convPickerIndex >= 0
            ? state.convPickerIndex
            : Math.max(
                0,
                items.findIndex((i) => i.active),
              );
        applyConvPickerOption(container, fresh, ctx, items[pickIdx]);
        return;
      }
    }
    if (state.targetPickerOpen) {
      const fresh = getFreshClient(state.lastCtx || ctx, clientId) || client;
      const items = buildTargetPickerItems(fresh);
      if (e.key === "Escape") {
        e.preventDefault();
        state.targetPickerOpen = false;
        state.targetPickerTrigger = "chip";
        renderAndBindTargetPopover(container, fresh, ctx);
        return;
      }
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        if (items.length > 0) {
          state.targetPickerIndex =
            state.targetPickerIndex < 0
              ? e.key === "ArrowDown"
                ? 0
                : items.length - 1
              : (state.targetPickerIndex + (e.key === "ArrowDown" ? 1 : -1) + items.length) %
                items.length;
          renderAndBindTargetPopover(container, fresh, ctx);
        }
        return;
      }
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        const pickIdx =
          state.targetPickerIndex >= 0
            ? state.targetPickerIndex
            : Math.max(
                0,
                items.findIndex((i) => i.active),
              );
        applyTargetPickerOption(container, fresh, ctx, items[pickIdx]);
        return;
      }
    }

    if (e.key === "Enter" && !e.shiftKey) {
      const hasMeta = e.metaKey || e.ctrlKey;
      if (e.altKey) return;
      e.preventDefault();
      const text = state.prompt.trim();
      if (!text) return;
      const activeRunning =
        doesTaskBelongToClient(state.activeTask, clientId) && isTaskActive(state.activeTask);
      if (activeRunning && !state.scheduleAt) {
        if (hasMeta) {
          void dispatchRemoteInstruction(clientId, text, { mode: "steer", ctx });
        } else {
          enqueueFollowUpForSession(clientId, text);
        }
      } else {
        void dispatchRemoteInstruction(clientId, text, { mode: "run", ctx });
      }
    }
  });

  container.querySelector("#rc-stream-reconnect")?.addEventListener("click", () => {
    const task = state.activeTask;
    if (!task || !isTaskActive(task)) return;
    attachTaskStream(task.taskId, (doneTask) => handleActiveTaskTerminal(doneTask, clientId, ctx), {
      resetRetryCount: true,
    });
    patchStreamDom();
  });

  container.querySelector("#rc-view-stream-traj")?.addEventListener("click", (e) => {
    if (!state.activeTask) return;
    void navigateToTaskTrajectory(state.activeTask, clientId, e.currentTarget, ctx);
  });

  container.querySelector("#rc-copy-stream")?.addEventListener("click", async (e) => {
    const text = getStreamCopyText(state.activeTask);
    if (!text) return;
    await safeCopy(text, e.currentTarget);
  });

  container.querySelector("#rc-copy-stream-tid")?.addEventListener("click", async (e) => {
    const tid = state.activeTask?.taskId;
    if (tid) await safeCopy(tid, e.currentTarget);
  });
}

function renderBusyBtn(attrs, cls, innerHtml, isBusy, disabledAll) {
  return `<button type="button" class="df-btn ${cls} ${isBusy ? "is-busy" : ""}" ${attrs} ${disabledAll ? "disabled" : ""} ${isBusy ? 'aria-busy="true"' : ""}><span class="df-btn-label">${innerHtml}</span>${isBusy ? '<span class="df-btn-spinner-overlay" aria-hidden="true"><span class="df-inline-spinner"></span></span>' : ""}</button>`;
}

function renderTabsListCardMarkup(client) {
  const tabs = client.tabs || [];
  const busyKey = state.fastPathBusyByClient.get(client.clientId) || "";
  const isBusy = Boolean(busyKey);

  return `
    <div class="df-card df-card-tight" id="fp-tabs-card">
      <div class="df-card-header">
        <div class="df-card-title"><span>${esc(t("remote.tabsCardPrefix"))} · ${esc(client.clientName || client.clientId)}</span><span class="df-nav-badge">${tabs.length}</span></div>
      </div>
      ${
        tabs.length === 0
          ? renderEmptyState({ title: t("remote.noTabs"), compact: true })
          : `<div class="df-list">
              ${tabs
                .map((tab) => {
                  const evalOpen =
                    state.evalTabId !== null && String(state.evalTabId) === String(tab.tabId);
                  return `
                <div class="df-row df-tab-row">
                  <div class="df-row-main">
                    <div class="df-row-title">
                      <span class="df-pill df-pill-capped mono" title="#${esc(tab.tabId)}">#${esc(tab.tabId)}</span>
                      <span class="df-pill ${statusPillClass(tab.state)}">${esc(formatTabState(tab.state))}</span>
                      <span class="truncate" title="${esc(tab.title || tab.url || "")}">${esc(tab.title || tab.url || t("remote.untitledTab"))}</span>
                    </div>
                    <div class="df-row-meta">
                      <span class="mono truncate" style="max-width:440px" title="${esc(tab.url)}">${esc(tab.url)}</span>
                      ${tab.activeConvId ? `<span class="mono" title="${esc(tab.activeConvId)}">${esc(formatConvShort(tab.activeConvId))}</span>` : ""}
                    </div>
                  </div>
                  <div class="df-row-right df-tab-actions">
                    ${renderBusyBtn(`data-fp-shot="${esc(tab.tabId)}"`, "df-btn-sm", `${icon("camera")}<span>${esc(t("remote.screenshot"))}</span>`, busyKey === `shot:${tab.tabId}`, isBusy)}
                    ${renderBusyBtn(`data-fp-content="${esc(tab.tabId)}"`, "df-btn-sm", `<span>${esc(t("remote.readContent"))}</span>`, busyKey === `content:${tab.tabId}`, isBusy)}
                    ${renderBusyBtn(`data-fp-nav="${esc(tab.tabId)}"`, "df-btn-sm", `<span>${esc(t("remote.navigate"))}</span>`, busyKey === `nav:${tab.tabId}`, isBusy)}
                    <button type="button" class="df-btn df-btn-sm" data-fp-eval="${esc(tab.tabId)}" aria-expanded="${evalOpen}">${esc(t("remote.eval"))}</button>
                    <button type="button" class="df-btn df-btn-accent-subtle df-btn-sm" data-fp-agent="${esc(tab.tabId)}">${esc(t("remote.useForAgent"))}</button>
                    ${renderBusyBtn(`data-fp-close="${esc(tab.tabId)}" aria-label="${esc(`${t("remote.closeTab")} #${tab.tabId}`)}" title="${esc(`${t("remote.closeTab")} #${tab.tabId}`)}"`, "df-btn-ghost-danger df-btn-sm df-btn-icon", icon("close"), busyKey === `close:${tab.tabId}`, isBusy)}
                  </div>
                </div>
                <div class="df-collapse ${evalOpen ? "is-open" : ""}" data-eval-drawer="${esc(tab.tabId)}" ${evalOpen ? "" : "inert"}>
                  <div class="df-collapse-inner">
                    <div style="padding:10px 14px;background:var(--bg-panel);border-bottom:1px solid var(--border);display:flex;gap:8px;align-items:center">
                      <input class="df-input mono" data-eval-input="${esc(tab.tabId)}" aria-label="${esc(t("remote.evalPlaceholder"))}" value="${esc(state.evalExpr)}" placeholder="${esc(t("remote.evalPlaceholder"))}">
                      ${renderBusyBtn(`data-eval-run="${esc(tab.tabId)}"`, "df-btn-primary df-btn-sm", `<span>${esc(t("remote.runBtn"))}</span>`, busyKey === `eval:${tab.tabId}`, isBusy)}
                      <button type="button" class="df-btn df-btn-ghost df-btn-sm" data-eval-cancel="${esc(tab.tabId)}">${esc(t("common.close"))}</button>
                    </div>
                  </div>
                </div>`;
                })
                .join("")}
            </div>`
      }
    </div>
  `;
}

function renderTabsSubTab(client) {
  const busyKey = state.fastPathBusyByClient.get(client.clientId) || "";
  const isBusy = Boolean(busyKey);

  return `
    <div class="df-composer-box" style="flex-direction:row;gap:8px;align-items:center;padding:10px 12px">
      <input class="df-input" id="fp-open-url" aria-label="${esc(t("remote.openTabPlaceholder"))}" placeholder="${esc(t("remote.openTabPlaceholder"))}" value="${esc(state.openTabUrl)}">
      ${renderBusyBtn('id="fp-open-btn"', "df-btn-primary", `<span>${esc(t("remote.openTab"))}</span>`, busyKey === "open", isBusy)}
    </div>

    ${
      state.screenshotDataUrl
        ? `<div class="df-shot-card ${state.screenshotJustCreated ? "is-entering" : ""}" id="fp-shot-card">
            <div class="df-card-header">
              <div class="df-card-title">${icon("camera")} <span>${esc(state.screenshotMeta)}</span></div>
              <div style="display:flex;gap:6px">
                <a class="df-btn df-btn-sm" href="${esc(state.screenshotDataUrl)}" download="duoflow-screenshot.jpg">${icon("download")}<span>${esc(t("remote.download"))}</span></a>
                <button type="button" class="df-btn df-btn-ghost df-btn-sm" id="fp-clear-shot">${esc(t("common.close"))}</button>
              </div>
            </div>
            <img class="df-shot-img" src="${esc(state.screenshotDataUrl)}" alt="Tab screenshot">
          </div>`
        : ""
    }

    ${
      state.fastPathOutputText !== null
        ? `<div class="df-card df-card-tight" id="fp-output-card">
            <div class="df-card-header">
              <div class="df-card-title">${esc(state.fastPathOutputTitle)}</div>
              <div style="display:flex;gap:6px">
                <button type="button" class="df-btn df-btn-ghost df-btn-sm" id="fp-copy-out">${icon("copy")}<span>${esc(t("common.copy"))}</span></button>
                <button type="button" class="df-btn df-btn-ghost df-btn-sm" id="fp-clear-out">${esc(t("common.close"))}</button>
              </div>
            </div>
            <div style="padding:12px"><pre class="df-pre ${state.fastPathOutputText === "" ? "muted" : ""}">${esc(state.fastPathOutputText === "" ? t("remote.emptyContent") : state.fastPathOutputText)}</pre></div>
          </div>`
        : ""
    }

    <div id="fp-tabs-card-slot">${renderTabsListCardMarkup(client)}</div>
  `;
}

function captureTabControlSelector(el) {
  if (!el || !(el instanceof HTMLElement)) return null;
  for (const attr of [
    "data-fp-shot",
    "data-fp-content",
    "data-fp-nav",
    "data-fp-eval",
    "data-fp-agent",
    "data-fp-close",
    "data-eval-run",
    "data-eval-cancel",
  ]) {
    const val = el.getAttribute(attr);
    if (val !== null) return `[${attr}="${CSS.escape(val)}"]`;
  }
  return null;
}

function patchTabsListCard(container, client, ctx) {
  const slot = container.querySelector("#fp-tabs-card-slot");
  if (!slot) {
    renderSubTabBody(container, client, ctx, false);
    return;
  }
  if (isEditingInside(slot)) {
    state.tabsRenderDeferred = true;
    return;
  }
  const activeEl = document.activeElement;
  const focusedInSlot = Boolean(activeEl && slot.contains(activeEl));
  const restoreSel = focusedInSlot ? captureTabControlSelector(activeEl) : null;
  state.lastTabsSig = computeTabsSig(client);
  state.tabsRenderDeferred = false;
  slot.innerHTML = renderTabsListCardMarkup(client);
  bindTabsListEvents(container, client, ctx);
  if (focusedInSlot) {
    const nextTarget =
      (restoreSel ? slot.querySelector(restoreSel) : null) ||
      container.querySelector("#fp-open-url");
    nextTarget?.focus({ preventScroll: true });
  }
}

function bindTabsSubTab(container, client, ctx) {
  const clientId = client.clientId;
  const triggerBgRefresh = () => {
    const liveCtx = state.lastCtx || ctx;
    void (liveCtx.refreshSilently ? liveCtx.refreshSilently() : liveCtx.refreshAll());
  };
  const isBusy = () => state.fastPathBusyByClient.has(clientId);
  const rerenderBody = (restoreFocusSel = null) =>
    rerenderIfActive(clientId, "tabs", restoreFocusSel);

  const openUrlEl = container.querySelector("#fp-open-url");
  openUrlEl?.addEventListener("input", (e) => {
    state.openTabUrl = e.target.value;
  });

  const doOpenTab = async () => {
    const url = state.openTabUrl.trim();
    if (!url || isBusy()) return;
    state.fastPathBusyByClient.set(clientId, "open");
    rerenderBody();
    try {
      await api.openTab(clientId, { url });
      if (state.selectedClientId === clientId) state.openTabUrl = "";
      showToast(t("remote.toastTabOpened"), "success");
      setTimeout(triggerBgRefresh, 600);
    } catch (err) {
      if (err?.status !== 401) {
        showToast(err.message || t("remote.openTabFailed"), "error");
      }
    } finally {
      state.fastPathBusyByClient.delete(clientId);
      rerenderBody("#fp-open-url");
    }
  };

  container.querySelector("#fp-open-btn")?.addEventListener("click", () => void doOpenTab());
  openUrlEl?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      void doOpenTab();
    }
  });

  container.querySelector("#fp-clear-shot")?.addEventListener("click", () => {
    state.screenshotDataUrl = null;
    rerenderBody("#fp-open-url");
  });
  container.querySelector("#fp-copy-out")?.addEventListener("click", async (e) => {
    await safeCopy(state.fastPathOutputText ?? "", e.currentTarget);
  });
  container.querySelector("#fp-clear-out")?.addEventListener("click", () => {
    state.fastPathOutputText = null;
    rerenderBody("#fp-open-url");
  });

  const tabsSlot = container.querySelector("#fp-tabs-card-slot");
  tabsSlot?.addEventListener("focusout", () => {
    if (!state.tabsRenderDeferred) return;
    queueMicrotask(() => {
      if (!state.tabsRenderDeferred || !tabsSlot.isConnected) return;
      if (isEditingInside(tabsSlot)) return;
      const liveCtx = state.lastCtx || ctx;
      const fresh = getFreshClient(liveCtx, clientId);
      if (fresh && state.subTab === "tabs") {
        patchTabsListCard(container, fresh, liveCtx);
      }
    });
  });

  bindTabsListEvents(container, client, ctx);
}

function bindTabsListEvents(container, client, ctx) {
  const clientId = client.clientId;
  const slot = container.querySelector("#fp-tabs-card-slot") || container;
  const triggerBgRefresh = () => {
    const liveCtx = state.lastCtx || ctx;
    void (liveCtx.refreshSilently ? liveCtx.refreshSilently() : liveCtx.refreshAll());
  };
  const isBusy = () => state.fastPathBusyByClient.has(clientId);
  const rerenderBody = (restoreFocusSel = null) =>
    rerenderIfActive(clientId, "tabs", restoreFocusSel);
  const scrollBehavior = () => (prefersReducedMotion() ? "auto" : "smooth");

  slot.querySelectorAll("[data-fp-shot]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      if (isBusy()) return;
      const tabId = btn.getAttribute("data-fp-shot");
      const restoreSel = `[data-fp-shot="${CSS.escape(tabId)}"]`;
      state.fastPathBusyByClient.set(clientId, `shot:${tabId}`);
      rerenderBody();
      let created = false;
      try {
        const res = await api.screenshotTab(clientId, tabId);
        const imgUrl = res.dataUrl || res.image || null;
        if (imgUrl && !isSafeImageDataUrl(imgUrl)) {
          showToast(t("remote.invalidScreenshot"), "error");
        } else if (imgUrl) {
          if (state.selectedClientId === clientId) {
            state.screenshotDataUrl = imgUrl;
            state.screenshotMeta = `${t("remote.tabPrefix")} #${tabId} · ${new Date().toLocaleTimeString(getLocale())}`;
            state.screenshotJustCreated = true;
            created = true;
          }
          showToast(t("remote.toastScreenshotOk"), "success");
        } else {
          showToast(t("remote.toastScreenshotEmpty"), "error");
        }
      } catch (err) {
        if (err?.status !== 401) {
          showToast(err.message || t("remote.screenshotFailed"), "error");
        }
      } finally {
        state.fastPathBusyByClient.delete(clientId);
        rerenderBody(restoreSel);
        state.screenshotJustCreated = false;
        if (created && state.selectedClientId === clientId) {
          state.lastContainer
            ?.querySelector("#fp-shot-card")
            ?.scrollIntoView({ block: "start", behavior: scrollBehavior() });
        }
      }
    });
  });

  slot.querySelectorAll("[data-fp-content]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      if (isBusy()) return;
      const tabId = btn.getAttribute("data-fp-content");
      const restoreSel = `[data-fp-content="${CSS.escape(tabId)}"]`;
      state.fastPathBusyByClient.set(clientId, `content:${tabId}`);
      rerenderBody();
      let loaded = false;
      try {
        const res = await api.readTabContent(clientId, tabId);
        if (state.selectedClientId === clientId) {
          state.fastPathOutputTitle = `${t("remote.domContentPrefix")} · ${t("remote.tabPrefix")} #${tabId}`;
          state.fastPathOutputText =
            typeof res.text === "string"
              ? res.text
              : typeof res.content === "string"
                ? res.content
                : prettyJson(res);
          loaded = true;
        }
        showToast(t("remote.toastContentOk"), "success");
      } catch (err) {
        if (err?.status !== 401) {
          showToast(err.message || t("remote.readContentFailed"), "error");
        }
      } finally {
        state.fastPathBusyByClient.delete(clientId);
        rerenderBody(restoreSel);
        if (loaded && state.selectedClientId === clientId) {
          state.lastContainer
            ?.querySelector("#fp-output-card")
            ?.scrollIntoView({ block: "start", behavior: scrollBehavior() });
        }
      }
    });
  });

  slot.querySelectorAll("[data-fp-nav]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      if (isBusy()) return;
      const tabId = btn.getAttribute("data-fp-nav");
      const restoreSel = `[data-fp-nav="${CSS.escape(tabId)}"]`;
      const url = await openPromptDialog({
        title: `${t("remote.navigatePromptTitle")} (#${tabId})`,
        label: t("remote.navigatePromptLabel"),
        placeholder: "https://example.com",
        defaultValue: "https://",
        confirmLabel: t("remote.navigate"),
        required: true,
      });
      if (!url?.trim() || state.selectedClientId !== clientId) return;
      state.fastPathBusyByClient.set(clientId, `nav:${tabId}`);
      rerenderBody();
      try {
        await api.navigateTab(clientId, tabId, url.trim());
        showToast(`${t("remote.navigatingTab")} #${tabId}`, "success");
        setTimeout(triggerBgRefresh, 800);
      } catch (err) {
        if (err?.status !== 401) {
          showToast(err.message || t("remote.navigateFailed"), "error");
        }
      } finally {
        state.fastPathBusyByClient.delete(clientId);
        rerenderBody(restoreSel);
      }
    });
  });

  // Smooth in-place Eval drawer toggle with inert & synced input value
  slot.querySelectorAll("[data-fp-eval]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const tabId = String(btn.getAttribute("data-fp-eval") || "");
      state.evalTabId = state.evalTabId === tabId ? null : tabId;
      slot.querySelectorAll("[data-fp-eval]").forEach((b) => {
        b.setAttribute("aria-expanded", String(b.getAttribute("data-fp-eval") === state.evalTabId));
      });
      slot.querySelectorAll("[data-eval-drawer]").forEach((drawer) => {
        const open = drawer.getAttribute("data-eval-drawer") === state.evalTabId;
        drawer.classList.toggle("is-open", open);
        drawer.inert = !open;
        if (open) {
          const input = drawer.querySelector("input");
          if (input) {
            input.value = state.evalExpr;
            input.focus();
          }
        }
      });
    });
  });

  const doEval = async (tabId) => {
    const activeInput = slot.querySelector(`[data-eval-input="${CSS.escape(tabId)}"]`);
    const expr = (activeInput ? activeInput.value : state.evalExpr).trim();
    if (!tabId || !expr || isBusy()) return;
    state.evalExpr = expr;
    const restoreSel = `[data-eval-input="${CSS.escape(tabId)}"]`;
    state.fastPathBusyByClient.set(clientId, `eval:${tabId}`);
    rerenderBody();
    let ok = false;
    try {
      const res = await api.evalTab(clientId, tabId, expr);
      if (state.selectedClientId === clientId) {
        state.fastPathOutputTitle = `${t("remote.evalResultPrefix")} · ${t("remote.tabPrefix")} #${tabId}`;
        const val = Object.hasOwn(res || {}, "result") ? res.result : res;
        state.fastPathOutputText = prettyJson(val);
        ok = true;
      }
      showToast(t("remote.toastEvalOk"), "success");
    } catch (err) {
      if (err?.status !== 401) {
        showToast(err.message || t("remote.evalFailed"), "error");
      }
    } finally {
      state.fastPathBusyByClient.delete(clientId);
      rerenderBody(restoreSel);
      if (ok && state.selectedClientId === clientId) {
        state.lastContainer
          ?.querySelector("#fp-output-card")
          ?.scrollIntoView({ block: "start", behavior: scrollBehavior() });
      }
    }
  };

  slot.querySelectorAll("[data-eval-input]").forEach((input) => {
    input.addEventListener("input", (e) => {
      state.evalExpr = e.target.value;
    });
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        void doEval(input.getAttribute("data-eval-input"));
      }
    });
  });
  slot.querySelectorAll("[data-eval-run]").forEach((btn) => {
    btn.addEventListener("click", () => void doEval(btn.getAttribute("data-eval-run")));
  });
  slot.querySelectorAll("[data-eval-cancel]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const tabId = btn.getAttribute("data-eval-cancel");
      state.evalTabId = null;
      slot.querySelectorAll("[data-fp-eval]").forEach((b) => {
        b.setAttribute("aria-expanded", "false");
      });
      slot.querySelectorAll("[data-eval-drawer]").forEach((d) => {
        d.classList.remove("is-open");
        d.inert = true;
      });
      if (tabId) slot.querySelector(`[data-fp-eval="${CSS.escape(tabId)}"]`)?.focus();
    });
  });

  slot.querySelectorAll("[data-fp-agent]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.tabId = btn.getAttribute("data-fp-agent");
      state.tabAutoBound = false;
      state.contextInherit = false;
      state.tabModeExplicit = true;
      state.convPickerOpen = false;
      state.targetPickerOpen = false;
      state.action = "agent.run";
      state.subTab = "agent";
      const tabsBar = container.querySelector("#rc-tabs-bar");
      tabsBar?.querySelectorAll("[data-subtab]").forEach((el) => {
        const active = el.getAttribute("data-subtab") === "agent";
        el.classList.toggle("is-active", active);
        el.setAttribute("aria-selected", String(active));
        el.tabIndex = active ? 0 : -1;
      });
      const bodyEl = container.querySelector("#rc-remote-body");
      if (bodyEl) bodyEl.setAttribute("aria-labelledby", "rc-tab-agent");
      positionTabIndicator(tabsBar, true);
      const liveCtx = state.lastCtx || ctx;
      const fresh = getFreshClient(liveCtx, clientId) || client;
      renderSubTabBody(container, fresh, liveCtx, true);
      container.querySelector("#rc-prompt")?.focus();
    });
  });

  const closeBtns = Array.from(slot.querySelectorAll("[data-fp-close]"));
  closeBtns.forEach((btn, idx) => {
    btn.addEventListener("click", async () => {
      if (isBusy()) return;
      const tabId = btn.getAttribute("data-fp-close");
      const ok = await openConfirmDialog({
        title: `${t("remote.closeTab")} (#${tabId})`,
        description: t("remote.closeTabConfirm"),
        confirmLabel: t("remote.closeTab"),
        destructive: true,
      });
      if (!ok || state.selectedClientId !== clientId) return;
      state.fastPathBusyByClient.set(clientId, `close:${tabId}`);
      rerenderBody();
      let closed = false;
      try {
        await api.closeTab(clientId, tabId);
        closed = true;
        showToast(t("remote.toastTabClosed"), "info");
        setTimeout(triggerBgRefresh, 500);
      } catch (err) {
        if (err?.status !== 401) {
          showToast(err.message || t("remote.closeTabFailed"), "error");
        }
      } finally {
        state.fastPathBusyByClient.delete(clientId);
        rerenderBody();
        if (state.lastContainer?.isConnected && state.subTab === "tabs") {
          const remaining = Array.from(state.lastContainer.querySelectorAll("[data-fp-close]"));
          const fallback = closed
            ? remaining.find((b) => b.getAttribute("data-fp-close") !== tabId) ||
              remaining[Math.min(idx, remaining.length - 1)] ||
              state.lastContainer.querySelector("#fp-open-url")
            : state.lastContainer.querySelector(`[data-fp-close="${CSS.escape(tabId)}"]`) ||
              state.lastContainer.querySelector("#fp-open-url");
          fallback?.focus();
        }
      }
    });
  });
}

function renderConvsSubTab(_client, locale) {
  const convs = state.convs || [];
  const detail = state.convDetail;
  const selectedMeta = convs.find((cv) => cv.id === state.selectedConvId) || null;
  const detailTitle = detail?.title || selectedMeta?.title || state.selectedConvId;
  const messages = Array.isArray(detail?.messages)
    ? detail.messages.filter((m) => m && typeof m === "object")
    : [];
  const totalMessages =
    typeof detail?.totalMessages === "number" && detail.totalMessages > messages.length
      ? detail.totalMessages
      : messages.length;
  const msgCountLabel =
    totalMessages > messages.length
      ? `${messages.length} / ${totalMessages}`
      : `${messages.length}`;

  return `
    <div class="df-convs-grid">
      <div class="df-card df-card-tight df-convs-list-card">
        <div class="df-card-header df-card-header-nowrap">
          <div class="df-card-title truncate">
            <span class="truncate">${esc(t("remote.tabConvs"))}</span>
            <span class="df-nav-badge">${convs.length}</span>
          </div>
          <div style="display:flex;gap:5px;flex-shrink:0">
            <button type="button" class="df-btn df-btn-sm df-btn-primary" id="cv-new" aria-label="${esc(t("remote.convCreateTitle"))}">+ ${esc(t("remote.convCreate"))}</button>
            <button type="button" class="df-btn df-btn-ghost df-btn-sm df-btn-icon ${state.convsLoading ? "is-refreshing" : ""}" id="cv-refresh" aria-label="${esc(t("common.refresh"))}" title="${esc(t("common.refresh"))}" ${state.convsLoading ? "disabled" : ""}>${icon("refresh")}</button>
          </div>
        </div>
        ${
          state.convsLoading
            ? renderSkeletonRows(4)
            : state.convsError
              ? renderErrorBanner({
                  message: `${t("error.convsLoadFailed")}: ${formatCapturedError(state.convsError)}`,
                  retryId: "cv-retry-list",
                  compact: true,
                })
              : convs.length === 0
                ? renderEmptyState({ title: t("remote.convEmpty"), compact: true })
                : `<div class="df-list df-convs-scroll" id="cv-list-scroll" role="listbox" aria-label="${esc(t("remote.tabConvs"))}">
                  ${convs
                    .map(
                      (cv) => `
                    <div class="df-row is-clickable ${cv.id === state.selectedConvId ? "is-selected" : ""}" role="option" aria-selected="${cv.id === state.selectedConvId}" tabindex="-1" data-cv-id="${esc(cv.id)}">
                      <div class="df-row-main">
                        <div class="df-row-title"><span class="truncate" title="${esc(cv.title || cv.id)}">${esc(cv.title || cv.id)}</span></div>
                        <div class="df-row-meta">
                          <span class="mono" title="${esc(cv.id)}">${esc(formatConvShort(cv.id))}</span>
                          ${cv.updatedAt ? `<span>${esc(formatRelativeTime(cv.updatedAt, locale))}</span>` : ""}
                        </div>
                      </div>
                    </div>`,
                    )
                    .join("")}
                </div>`
        }
      </div>

      <div class="df-card df-card-tight df-convs-detail-card" id="cv-detail-card">
        ${
          !state.selectedConvId
            ? renderEmptyState({ title: t("remote.convSelectPrompt"), compact: true })
            : `
                <div class="df-card-header">
                  <div class="df-card-title" style="flex:1 1 180px;min-width:0">
                    <span class="truncate" title="${esc(detailTitle)}">${esc(detailTitle)}</span>
                    ${!state.convDetailLoading && !state.convDetailError && messages.length > 0 ? `<span class="df-nav-badge" title="${esc(msgCountLabel)}">${esc(msgCountLabel)}</span>` : ""}
                    <span class="df-pill mono" title="${esc(state.selectedConvId)}">${esc(formatConvShort(state.selectedConvId))}</span>
                    <button type="button" class="df-btn df-btn-ghost df-btn-sm df-btn-icon" id="cv-copy-id" aria-label="${esc(t("common.copyId"))}" title="${esc(state.selectedConvId)}">${icon("copy")}</button>
                  </div>
                  <div style="display:flex;gap:5px;flex-shrink:0;flex-wrap:wrap">
                    <button type="button" class="df-btn df-btn-sm" id="cv-focus">${esc(t("remote.convSelect"))}</button>
                    <button type="button" class="df-btn df-btn-sm" id="cv-rename">${esc(t("remote.convRename"))}</button>
                    <button type="button" class="df-btn df-btn-accent-subtle df-btn-sm" id="cv-dispatch">${esc(t("remote.useForAgent"))}</button>
                    <button type="button" class="df-btn df-btn-ghost-danger df-btn-sm df-btn-icon" id="cv-delete" aria-label="${esc(t("common.delete"))}" title="${esc(t("common.delete"))}">${icon("trash")}</button>
                  </div>
                </div>
                ${
                  state.convDetailLoading
                    ? renderSkeletonRows(4)
                    : state.convDetailError
                      ? renderErrorBanner({
                          message: `${t("error.convDetailFailed")}: ${formatCapturedError(state.convDetailError)}`,
                          retryId: "cv-retry-detail",
                          compact: true,
                        })
                      : `<div class="df-conv-thread" id="cv-conv-thread">
                        ${
                          detail?.hasMore
                            ? `<div class="df-chat-earlier-bar" id="cv-earlier-bar">
                                <span>${esc(
                                  `${t("remote.chatHistoryLoadedSummary")
                                    .replace("{loaded}", formatNumber(messages.length))
                                    .replace("{total}", formatNumber(totalMessages))} · ${t(
                                    "remote.chatHistoryEarlierRemaining",
                                  ).replace(
                                    "{count}",
                                    formatNumber(
                                      Math.max(
                                        1,
                                        typeof detail.nextBeforeIndex === "number"
                                          ? detail.nextBeforeIndex
                                          : totalMessages - messages.length,
                                      ),
                                    ),
                                  )}`,
                                )}</span>
                                ${detail.earlierError ? `<span class="df-chat-earlier-error">${esc(detail.earlierError)}</span>` : ""}
                                <button type="button" class="df-btn df-btn-sm" id="cv-load-earlier" ${detail.loadingEarlier ? "disabled" : ""}>${
                                  detail.loadingEarlier
                                    ? `<span class="df-inline-spinner" aria-hidden="true"></span><span>${esc(t("remote.chatLoadingEarlier"))}</span>`
                                    : esc(t("remote.chatLoadEarlier"))
                                }</button>
                              </div>`
                            : ""
                        }
                        ${
                          messages.length === 0
                            ? renderEmptyState({ title: t("common.noData"), compact: true })
                            : messages
                                .map((m) => {
                                  const role = m.role || "msg";
                                  const pillCls =
                                    role === "user"
                                      ? "df-pill-accent"
                                      : role === "assistant"
                                        ? "df-pill-green"
                                        : "df-pill-blue";
                                  const isStringContent = typeof m.content === "string";
                                  const rawContent = isStringContent
                                    ? m.content.trim()
                                    : m.content !== undefined && m.content !== null
                                      ? prettyJson(m.content)
                                      : "";
                                  const contentText =
                                    rawContent ||
                                    (m.toolResult !== undefined && m.toolResult !== null
                                      ? prettyJson(m.toolResult)
                                      : "");
                                  const msgTs = m.timestamp || m.createdAt || m.updatedAt;
                                  const toolCalls = Array.isArray(m.toolCalls) ? m.toolCalls : [];
                                  return `
                                <div class="df-conv-msg">
                                  <div class="df-conv-msg-head">
                                    <span class="df-pill ${pillCls}">${esc(formatConversationRole(role))}</span>
                                    ${msgTs ? `<span class="muted" style="font-size:11px">${esc(formatTime(msgTs))}</span>` : ""}
                                    ${contentText ? `<button type="button" class="df-btn df-btn-ghost df-btn-sm df-btn-icon" style="margin-left:auto" data-cv-copy="${esc(contentText)}" aria-label="${esc(t("common.copy"))}" title="${esc(t("common.copy"))}">${icon("copy")}</button>` : ""}
                                  </div>
                                  ${
                                    contentText
                                      ? isStringContent && rawContent && role !== "tool"
                                        ? `<div class="df-msg-text">${esc(contentText)}</div>`
                                        : role === "tool"
                                          ? `<details class="df-details" style="width:100%">
                                              <summary>${icon("chevron")}<span>${esc(t("remote.toolResultLabel"))} · ${esc(formatBytes(new TextEncoder().encode(contentText).length))}</span></summary>
                                              <div class="df-details-body"><pre class="df-pre" style="width:100%">${esc(contentText)}</pre></div>
                                            </details>`
                                          : `<pre class="df-pre" style="width:100%">${esc(contentText)}</pre>`
                                      : ""
                                  }
                                  ${
                                    toolCalls.length > 0
                                      ? `<details class="df-details" style="width:100%">
                                          <summary>${icon("chevron")}<span>${esc(t("remote.toolCallsLabel"))} (${toolCalls.length})</span></summary>
                                          <div class="df-details-body"><pre class="df-pre">${esc(prettyJson(toolCalls))}</pre></div>
                                        </details>`
                                      : ""
                                  }
                                </div>`;
                                })
                                .join("")
                        }
                      </div>`
                }`
        }
      </div>
    </div>
  `;
}

function bindConvsSubTab(container, client, ctx) {
  const clientId = client.clientId;
  const rerenderBody = () => rerenderIfActive(clientId, "convs");

  bindAnimatedDetails(container.querySelector("#cv-detail-card"));
  bindRovingListbox(container.querySelector("#cv-list-scroll"), "[data-cv-id]");

  container
    .querySelector("#cv-refresh")
    ?.addEventListener("click", () => void loadConversations(clientId, rerenderBody));
  container
    .querySelector("#cv-retry-list")
    ?.addEventListener("click", () => void loadConversations(clientId, rerenderBody));
  container
    .querySelector("#cv-retry-detail")
    ?.addEventListener(
      "click",
      () => void loadConversationDetail(clientId, state.selectedConvId, rerenderBody),
    );
  container.querySelector("#cv-load-earlier")?.addEventListener("click", () => {
    if (!state.selectedConvId || !state.convDetail?.hasMore) return;
    void loadEarlierConversationDetail(clientId, state.selectedConvId, rerenderBody);
  });

  container.querySelector("#cv-copy-id")?.addEventListener("click", async (e) => {
    if (!state.selectedConvId) return;
    await safeCopy(state.selectedConvId, e.currentTarget);
  });

  container.querySelectorAll("[data-cv-copy]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      await safeCopy(btn.getAttribute("data-cv-copy") || "", btn);
    });
  });

  container.querySelector("#cv-new")?.addEventListener("click", async (e) => {
    const btn = e.currentTarget;
    if (btn.disabled) return;
    const title = await openPromptDialog({
      title: t("remote.convCreateTitle"),
      label: t("remote.convTitleLabel"),
      placeholder: "e.g. Sprint triage",
      confirmLabel: t("remote.convCreate"),
    });
    if (title === null || state.selectedClientId !== clientId) return;
    setButtonBusy(btn, true);
    try {
      await api.createClientConversation(clientId, title.trim() ? { title: title.trim() } : {});
      showToast(t("remote.toastConvCreated"), "success");
      if (state.selectedClientId === clientId) {
        await loadConversations(clientId, rerenderBody);
      }
    } catch (err) {
      if (btn.isConnected) setButtonBusy(btn, false);
      if (err?.status === 401) return;
      showToast(err.message || t("remote.createConvFailed"), "error");
    }
  });

  container.querySelectorAll("[data-cv-id]").forEach((row) => {
    const activate = () => {
      const id = row.getAttribute("data-cv-id");
      if (!id) return;
      void loadConversationDetail(clientId, id, () => {
        rerenderBody();
        if (window.innerWidth <= 1024) {
          state.lastContainer?.querySelector("#cv-detail-card")?.scrollIntoView({
            block: "nearest",
            behavior: prefersReducedMotion() ? "auto" : "smooth",
          });
        }
      });
    };
    row.addEventListener("click", activate);
    row.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        activate();
      }
    });
  });

  container.querySelector("#cv-focus")?.addEventListener("click", async (e) => {
    const btn = e.currentTarget;
    if (!state.selectedConvId || btn.disabled) return;
    setButtonBusy(btn, true);
    try {
      await api.selectClientConversation(clientId, state.selectedConvId);
      showToast(t("remote.toastFocused"), "success");
    } catch (err) {
      if (err?.status !== 401) {
        showToast(err.message || t("remote.selectConvFailed"), "error");
      }
    } finally {
      if (btn.isConnected) setButtonBusy(btn, false);
    }
  });

  container.querySelector("#cv-rename")?.addEventListener("click", async (e) => {
    const btn = e.currentTarget;
    const convId = state.selectedConvId;
    if (!convId || btn.disabled) return;
    const nextTitle = await openPromptDialog({
      title: t("remote.convRenameTitle"),
      label: t("remote.convRenameLabel"),
      defaultValue: state.convDetail?.title || "",
      confirmLabel: t("common.save"),
      required: true,
    });
    if (!nextTitle?.trim() || state.selectedClientId !== clientId) return;
    setButtonBusy(btn, true);
    try {
      await api.renameClientConversation(clientId, convId, nextTitle.trim());
      showToast(t("remote.toastRenamed"), "success");
      if (state.selectedClientId === clientId) {
        await loadConversations(clientId, rerenderBody);
      }
      if (state.selectedClientId === clientId && state.selectedConvId === convId) {
        await loadConversationDetail(clientId, convId, rerenderBody);
      }
    } catch (err) {
      if (btn.isConnected) setButtonBusy(btn, false);
      if (err?.status === 401) return;
      showToast(err.message || t("remote.renameConvFailed"), "error");
    }
  });

  container.querySelector("#cv-dispatch")?.addEventListener("click", () => {
    if (!state.selectedConvId) return;
    const convId = state.selectedConvId;
    const liveCtx = state.lastCtx || ctx;
    const fresh = getFreshClient(liveCtx, clientId) || client;
    const selectedMeta = (state.convs || []).find((cv) => cv.id === convId) || null;
    state.convMode = "id";
    state.convIdInput = convId;
    state.convLabel = state.convDetail?.title || selectedMeta?.title || "";
    state.chatConvId = convId;
    resetChatHistoryPagination();
    state.chatMessages = Array.isArray(state.convDetail?.messages)
      ? [...state.convDetail.messages]
      : [];
    state.chatTotalMessages =
      typeof state.convDetail?.totalMessages === "number"
        ? Math.max(state.convDetail.totalMessages, state.chatMessages.length)
        : state.chatMessages.length;
    state.chatStartIndex =
      typeof state.convDetail?.startIndex === "number"
        ? state.convDetail.startIndex
        : Math.max(0, state.chatTotalMessages - state.chatMessages.length);
    state.chatHasMore = Boolean(state.convDetail?.hasMore);
    state.chatNextBeforeIndex =
      state.chatHasMore && typeof state.convDetail?.nextBeforeIndex === "number"
        ? state.convDetail.nextBeforeIndex
        : null;
    state.chatTruncated = Boolean(state.convDetail?.truncated);
    state.chatHistoryError = null;
    state.chatLocalTurns = [];
    state.prompt = loadSessionDraft(clientId, convId);
    const tabMatch = resolveUniqueTabForConversation(fresh, convId);
    state.tabId = tabMatch.tabId || resolveDefaultComposerTarget(fresh);
    state.tabAutoBound = tabMatch.autoBound;
    state.action = "agent.run";
    state.contextInherit = true;
    state.tabModeExplicit = false;
    state.convPickerOpen = false;
    state.targetPickerOpen = false;
    state.subTab = "agent";
    liveCtx.onSelectConv?.(convId);
    const tabsBar = container.querySelector("#rc-tabs-bar");
    tabsBar?.querySelectorAll("[data-subtab]").forEach((el) => {
      const active = el.getAttribute("data-subtab") === "agent";
      el.classList.toggle("is-active", active);
      el.setAttribute("aria-selected", String(active));
      el.tabIndex = active ? 0 : -1;
    });
    const bodyEl = container.querySelector("#rc-remote-body");
    if (bodyEl) bodyEl.setAttribute("aria-labelledby", "rc-tab-agent");
    positionTabIndicator(tabsBar, true);
    renderSubTabBody(container, fresh, liveCtx, true);
    if (state.chatMessages.length === 0 && fresh.online) {
      void loadChatHistory(clientId, convId, () => rerenderIfActive(clientId, "agent"));
    }
    container.querySelector("#rc-prompt")?.focus();
  });

  container.querySelector("#cv-delete")?.addEventListener("click", async (e) => {
    const btn = e.currentTarget;
    const convId = state.selectedConvId;
    if (!convId || btn.disabled) return;
    const convTitle = state.convDetail?.title || convId;
    const ok = await openConfirmDialog({
      title: t("common.confirmDelete"),
      description: `${t("common.delete")} (${convTitle})?`,
      confirmLabel: t("common.delete"),
      destructive: true,
    });
    if (!ok || state.selectedClientId !== clientId) return;
    const prevIdx = Math.max(
      0,
      (state.convs || []).findIndex((cv) => cv.id === convId),
    );
    setButtonBusy(btn, true);
    try {
      await api.deleteClientConversation(clientId, convId);
      if (state.selectedClientId === clientId && state.selectedConvId === convId) {
        state.selectedConvId = null;
        state.convDetail = null;
      }
      showToast(t("remote.toastConvDeleted"), "info");
      if (state.selectedClientId === clientId) {
        await loadConversations(clientId, rerenderBody);
        if (state.lastContainer?.isConnected && state.subTab === "convs") {
          const rows = Array.from(state.lastContainer.querySelectorAll("[data-cv-id]"));
          const nextFocus =
            rows.length > 0
              ? rows[Math.min(prevIdx, rows.length - 1)]
              : state.lastContainer.querySelector("#cv-new");
          nextFocus?.focus();
        }
      }
    } catch (err) {
      if (btn.isConnected) setButtonBusy(btn, false);
      if (err?.status === 401) return;
      showToast(err.message || t("error.deleteFailed"), "error");
    }
  });
}

export function taskScopeHash() {
  const params = new URLSearchParams();
  if (state.taskClient) params.set("clientId", state.taskClient);
  if (state.taskQuery) params.set("taskId", state.taskQuery);
  if (state.taskSourceFilter !== "all") params.set("source", state.taskSourceFilter);
  if (state.taskStateFilter !== "all") params.set("group", state.taskStateFilter);
  if (state.offset) params.set("offset", String(state.offset));
  return "#/tasks" + (params.size ? "?" + params.toString() : "");
}
export function selectTaskScope(scope = {}) {
  state.taskClient = scope.clientId || "";
  state.taskQuery = scope.taskId || "";
  state.taskSourceFilter = ["remote", "a2a"].includes(scope.source) ? scope.source : "all";
  state.taskStateFilter = ["active", "attention", "scheduled", "history"].includes(scope.group)
    ? scope.group
    : "all";
  const offset = Number(scope.offset);
  state.offset = Number.isSafeInteger(offset) && offset > 0 && offset % 30 === 0 ? offset : 0;
  if (state.wsTasksRefreshTimer) {
    clearTimeout(state.wsTasksRefreshTimer);
    state.wsTasksRefreshTimer = null;
  }
  state.tasksReqSeq++;
  state.tasksLoading = false;
  state.tasksLoaded = false;
  state.tasksPendingReload = false;
  state.tasks = [];
  state.summary = {};
  state.taskTotal = 0;
  state.inspectedTaskId = null;
  state.tasksError = null;
}

export function renderTaskCenter(container, ctx, isPoll = false) {
  state.lastContainer = container;
  state.lastCtx = ctx;
  if (isPoll && container.querySelector("#df-task-search")) return;
  container.innerHTML = `<div class="df-page">
 <form class="df-task-tools" id="df-task-search">
 <input class="df-input" type="search" maxlength="200" value="${esc(state.taskQuery)}" placeholder="${esc(t("tasks.find"))}" aria-label="${esc(t("tasks.find"))}">
 <button class="df-btn" type="submit">${esc(t("tasks.find"))}</button>
 ${state.taskClient ? `<button class="df-btn" type="button" id="df-device-reset" title="${esc(state.taskClient)}">${esc(resolveTaskClientDisplay(state.taskClient))} ×</button>` : ""}
 </form>
 <div id="rc-tasks-slot">${renderRecentTasksCard(getLocale())}</div></div>`;
  const search = container.querySelector("#df-task-search");
  const reload = (clientId, taskId) => {
    selectTaskScope({
      clientId,
      taskId,
      group: state.taskStateFilter,
      source: state.taskSourceFilter,
    });
    ctx.onFilterChange?.();
    renderTaskCenter(container, ctx);
  };
  search.addEventListener("submit", (e) => {
    e.preventDefault();
    reload(state.taskClient, search.querySelector("input").value.trim());
  });
  container
    .querySelector("#df-device-reset")
    ?.addEventListener("click", () => reload("", state.taskQuery));
  bindRecentTasksCard(container, ctx);
  if (!state.tasksLoaded && !state.tasksLoading) void loadTasks(patchActiveRecentTasks);
}

export function buildA2aCurlSend(endpointUrl, clientId, targetUrl, promptText, contextId = "") {
  const cleanContextId = String(contextId || "").trim();
  const cleanUrl = String(targetUrl || "").trim();
  const duoflowMeta = {
    clientId: clientId || "<CLIENT_ID>",
    ...(cleanUrl && !cleanContextId ? { url: cleanUrl } : {}),
  };
  const message = {
    messageId: "msg-001",
    role: "ROLE_USER",
    ...(cleanContextId ? { contextId: cleanContextId } : {}),
    parts: [{ text: promptText || t("a2a.defaultPrompt") }],
  };
  const payload = {
    message,
    configuration: { returnImmediately: true },
    metadata: {
      duoflow: duoflowMeta,
    },
  };
  const body = JSON.stringify(payload, null, 2).replace(/'/g, "'\\''");
  return `curl -X POST '${endpointUrl}/message:send' \\\n  -H 'Authorization: Bearer <YOUR_BEARER_TOKEN>' \\\n  -H 'A2A-Version: 1.0' \\\n  -H 'Content-Type: application/a2a+json' \\\n  -d '${body}'`;
}

function buildA2aCurlNodes(endpointUrl) {
  return `curl -sS '${endpointUrl}/duoflow/nodes' \\\n  -H 'Authorization: Bearer <YOUR_BEARER_TOKEN>' \\\n  -H 'A2A-Version: 1.0'`;
}

export function renderAgents(container, ctx, isPoll = false) {
  if (isPoll && container.querySelector("#df-a2a-guide") && isEditingInside(container)) return;
  const a2a = ctx.overview?.a2a;
  const allClients = ctx.allClients || ctx.clients || [];
  const activeClients = allClients.filter((c) => !c.archived);
  const onlineClients = activeClients.filter((c) => c.online);
  const offlineClients = activeClients.filter((c) => !c.online);
  const archivedClients = allClients.filter((c) => c.archived);
  const realClients = activeClients.filter((c) => !c.synthetic);
  const locale = getLocale();

  if (!state.a2aGuideClientId || !realClients.some((c) => c.clientId === state.a2aGuideClientId)) {
    const preferred =
      realClients.find((c) => c.online && c.a2aVersion === "1.0") ||
      realClients.find((c) => c.online) ||
      realClients[0];
    state.a2aGuideClientId = preferred?.clientId || "";
  }
  const effectivePrompt = state.a2aGuidePrompt || t("a2a.defaultPrompt");
  const a2aEnabled = Boolean(a2a?.enabled && a2a?.endpointUrl);
  const a2aGuideOpen =
    state.a2aGuideOpen !== null
      ? state.a2aGuideOpen
      : realClients.length === 0 && (a2a?.taskCount ?? 0) === 0;
  const sendCurl = a2aEnabled
    ? buildA2aCurlSend(
        a2a.endpointUrl,
        state.a2aGuideClientId,
        state.a2aGuideUrl,
        effectivePrompt,
        state.a2aGuideContextId,
      )
    : "";
  const nodesCurl = a2aEnabled ? buildA2aCurlNodes(a2a.endpointUrl) : "";
  const directChatClient =
    realClients.find((c) => c.clientId === state.a2aGuideClientId && c.online) ||
    onlineClients.find((c) => !c.synthetic) ||
    null;

  const visible =
    state.agentsFilter === "online"
      ? onlineClients
      : state.agentsFilter === "offline"
        ? offlineClients
        : state.agentsFilter === "archived"
          ? archivedClients
          : activeClients;

  const filterTabs = [
    ["all", `${t("fleet.all")} (${activeClients.length})`],
    ["online", `${t("common.online")} (${onlineClients.length})`],
    ["offline", `${t("common.offline")} (${offlineClients.length})`],
    ...(archivedClients.length > 0 || state.agentsFilter === "archived"
      ? [["archived", `${t("fleet.archived")} (${archivedClients.length})`]]
      : []),
  ];

  container.innerHTML = `<div class="df-page df-agents">
 <section class="df-card df-card-tight">
   <div class="df-card-header">
     <div class="df-card-title">
       <span>A2A 1.0</span>
       <span class="df-pill ${a2aEnabled ? (a2a?.nodeCount ? "df-pill-green" : "df-pill-accent") : "df-pill-amber"}">
         ${esc(a2aEnabled ? `${a2a?.nodeCount ?? 0} ${t("common.online")}` : t("overview.a2aDisabled"))}
       </span>
     </div>
     <div style="display:flex;gap:6px;flex-wrap:wrap">
       ${
         directChatClient
           ? `<button type="button" class="df-btn df-btn-primary df-btn-sm" id="df-a2a-direct-chat">${esc(t("a2a.directChatBtn"))}</button>`
           : ""
}
       <button type="button" class="df-btn df-btn-sm" id="df-a2a-access">${esc(t("a2a.accessBtn"))}</button>
       <button type="button" class="df-btn df-btn-sm" id="df-a2a-tasks">${esc(t("a2a.tasksBtn"))} · ${a2a?.taskCount ?? 0}</button>
     </div>
   </div>
   ${
     a2aEnabled
       ? `<div class="df-a2a-endpoints">
           ${
             a2a.cardUrl
               ? `<div class="df-a2a-ep-row">
                   <span class="df-a2a-ep-label">${esc(t("a2a.cardUrlLabel"))}</span>
                   <code class="mono truncate" title="${esc(a2a.cardUrl)}">${esc(a2a.cardUrl)}</code>
                   <button type="button" class="df-btn df-btn-ghost df-btn-sm" id="df-a2a-copy-card">${icon("copy")}<span>${esc(t("common.copy"))}</span></button>
                 </div>`
               : ""
}
           <div class="df-a2a-ep-row">
             <span class="df-a2a-ep-label">${esc(t("a2a.endpointUrlLabel"))}</span>
             <code class="mono truncate" title="${esc(a2a.endpointUrl)}">${esc(a2a.endpointUrl)}</code>
             <button type="button" class="df-btn df-btn-ghost df-btn-sm" id="df-a2a-copy-endpoint">${icon("copy")}<span>${esc(t("common.copy"))}</span></button>
           </div>
         </div>
         <details class="df-details df-a2a-guide" id="df-a2a-guide" ${a2aGuideOpen ? "open" : ""}>
           <summary>${icon("chevron")}<span>${esc(t("a2a.guideSummary"))}</span></summary>
           <div class="df-details-body df-a2a-guide-body">
             <div class="df-a2a-guide-col">
               <div class="df-a2a-guide-title">${esc(t("a2a.extFlowTitle"))}</div>
               <ol class="df-a2a-steps">
                 <li>${esc(t("a2a.extStep1"))}</li>
                 <li>${esc(t("a2a.extStep2"))}</li>
                 <li>${esc(t("a2a.extStep3"))}</li>
               </ol>
             </div>
             <div class="df-a2a-guide-col">
               <div class="df-a2a-guide-title">${esc(t("a2a.apiFlowTitle"))}</div>
               <p class="df-a2a-note">${esc(t("a2a.apiAuthNote"))}</p>
               <div class="df-a2a-form">
                 <label class="df-a2a-field">
                   <span>${esc(t("a2a.targetDevice"))}</span>
                   <select class="df-select" id="df-a2a-target-client">
                     ${
                       realClients.length === 0
                         ? `<option value="">${esc(t("a2a.noRealDeviceOption"))}</option>`
                         : realClients
                             .map(
                               (c) =>
                                 `<option value="${esc(c.clientId)}" ${c.clientId === state.a2aGuideClientId ? "selected" : ""}>${esc(formatClientLabel(c, allClients))} · ${esc(c.online ? t("common.online") : t("common.offline"))}${c.a2aVersion === "1.0" ? " · A2A 1.0" : ""}</option>`,
                             )
                             .join("")
}
                   </select>
                 </label>
                 <label class="df-a2a-field">
                   <span>${esc(t("a2a.targetUrlLabel"))}</span>
                   <input class="df-input mono" id="df-a2a-target-url" value="${esc(state.a2aGuideUrl)}" placeholder="${esc(t("a2a.targetUrlPlaceholder"))}">
                 </label>
                 <label class="df-a2a-field">
                   <span>${esc(t("a2a.contextIdLabel"))}</span>
                   <input class="df-input mono" id="df-a2a-context-id" value="${esc(state.a2aGuideContextId)}" placeholder="${esc(t("a2a.contextIdPlaceholder"))}">
                 </label>
                 <label class="df-a2a-field df-a2a-field-wide">
                   <span>${esc(t("a2a.promptLabel"))}</span>
                   <input class="df-input" id="df-a2a-prompt" value="${esc(state.a2aGuidePrompt)}" placeholder="${esc(t("a2a.defaultPrompt"))}">
                 </label>
               </div>
               <div class="df-a2a-snippet">
                 <div class="df-a2a-snippet-head">
                   <span>${esc(t("a2a.sendCmdLabel"))}</span>
                   <button type="button" class="df-btn df-btn-ghost df-btn-sm" id="df-a2a-copy-send">${icon("copy")}<span>${esc(t("a2a.copyCmd"))}</span></button>
                 </div>
                 <pre class="df-pre" id="df-a2a-send-pre">${esc(sendCurl)}</pre>
               </div>
               <div class="df-a2a-snippet">
                 <div class="df-a2a-snippet-head">
                   <span>${esc(t("a2a.nodesCmdLabel"))}</span>
                   <button type="button" class="df-btn df-btn-ghost df-btn-sm" id="df-a2a-copy-nodes">${icon("copy")}<span>${esc(t("a2a.copyCmd"))}</span></button>
                 </div>
                 <pre class="df-pre" id="df-a2a-nodes-pre">${esc(nodesCurl)}</pre>
               </div>
             </div>
           </div>
         </details>`
       : `<div class="df-a2a-disabled-box">
           <span>${esc(t("a2a.disabledConfigHint"))}</span>
         </div>`
}
 </section>
 <section class="df-card df-card-tight">
   <div class="df-card-header">
     <div class="df-card-title">
       <span>${esc(t("remote.clients"))}</span>
       <span class="df-nav-badge ${onlineClients.length > 0 ? "is-live" : ""}">${onlineClients.length}/${activeClients.length}</span>
     </div>
   </div>
   <div class="df-agents-filter-bar">
     <div class="df-filter-chips" role="tablist" aria-label="${esc(t("remote.clients"))}">
       ${filterTabs
         .map(
           ([val, label]) =>
             `<button type="button" class="df-filter-chip ${state.agentsFilter === val ? "is-active" : ""}" aria-pressed="${state.agentsFilter === val}" data-agents-filter="${val}">${esc(label)}</button>`,
         )
         .join("")}
     </div>
   </div>
   <div class="df-list">
   ${
     visible
       .map((c) => {
         const isOnline = Boolean(c.online);
         const isArchived = Boolean(c.archived);
         const label = formatClientLabel(c, allClients);
         const lastTs = isOnline ? c.updatedAt : c.lastSeenAt || c.updatedAt;
         const warmRatio = c.warmCacheHitRatio ?? c.avgCacheHitRatio;
         const warmPct =
           typeof warmRatio === "number" && Number.isFinite(warmRatio)
             ? `${Math.round(warmRatio * 100)}%`
             : "";
         const tabs = isOnline && Array.isArray(c.tabs) ? c.tabs : [];
         const busyTabCount = tabs.filter((tab) =>
           ["busy", "running", "loading"].includes(String(tab.state || "").toLowerCase()),
         ).length;
         const errorTabCount = tabs.filter(
           (tab) => String(tab.state || "").toLowerCase() === "error",
         ).length;
         const tabsOpen = tabs.length > 0 && state.expandedAgentTabs.has(c.clientId);
         return `<div class="df-agent-group ${tabsOpen ? "is-open" : ""}"><div class="df-row ${isOnline ? "" : "is-muted-row"}"><div class="df-row-main">
 <div class="df-row-title">
   <span class="df-live-dot ${isOnline ? "" : "is-off"}"></span>
   <span class="truncate" title="${esc(c.clientName || c.clientId)}">${esc(label)}</span>
   <span class="df-pill ${isOnline ? "df-pill-green" : ""}">${esc(isArchived ? t("fleet.archived") : isOnline ? t("common.online") : t("common.offline"))}</span>
   ${c.a2aVersion ? `<span class="df-pill df-pill-accent">A2A ${esc(c.a2aVersion)}</span>` : ""}
   ${c.extensionVersion ? `<span class="df-pill mono">v${esc(c.extensionVersion)}</span>` : ""}
   ${c.access?.restricted ? `<span class="df-pill df-pill-amber">${esc(t("fleet.restricted"))}</span>` : ""}
   ${c.synthetic ? `<span class="df-pill">${esc(t("fleet.syntheticBadge"))}</span>` : ""}
   ${c.staleEmpty ? `<span class="df-pill">${esc(t("fleet.staleEmpty"))}</span>` : ""}
 </div>
 <div class="df-row-meta">
   ${!c.synthetic ? `<span class="mono" title="${esc(c.clientId)}">${esc(shortClientId(c.clientId))}</span>` : ""}
   ${c.platform ? `<span>${esc(c.platform)}</span>` : ""}
   ${
     isOnline
       ? tabs.length > 0
         ? `<button type="button" class="df-agent-tabs-toggle ${tabsOpen ? "is-open" : ""}" data-toggle-agent-tabs="${esc(c.clientId)}" aria-expanded="${tabsOpen}">
             <span>${esc(formatTabCount(tabs.length))}</span>
             ${busyTabCount > 0 ? `<span class="df-agent-tabs-status is-busy">${busyTabCount} ${esc(t("fleet.tabsBusy"))}</span>` : ""}
             ${errorTabCount > 0 ? `<span class="df-agent-tabs-status is-err">${errorTabCount} ${esc(t("fleet.tabsError"))}</span>` : ""}
             <span class="df-agent-tabs-chevron" aria-hidden="true">${icon("chevron")}</span>
           </button>`
         : `<span>${esc(formatTabCount(0))}</span>`
       : ""
}
   ${lastTs ? `<span>${esc(t("fleet.lastSeen"))} ${esc(formatRelativeTime(lastTs, locale))}</span>` : ""}
   ${c.trajectoryCount > 0 ? `<span>${formatNumber(c.trajectoryCount)} ${esc(t("fleet.trajUnit"))}${c.trajectoryIssueCount > 0 ? ` · <strong style="color:var(--amber-text);font-weight:500">${formatNumber(c.trajectoryIssueCount)} ${esc(t("overview.issuesPill"))}</strong>` : ""}</span>` : ""}
   ${warmPct ? `<span class="mono">${esc(t("fleet.warmCache"))} ${esc(warmPct)}</span>` : ""}
   ${c.taskCount > 0 ? `<span>${formatNumber(c.taskCount)} ${esc(t("fleet.taskUnit"))}</span>` : ""}
 </div>
 </div><div class="df-row-right">
   ${c.trajectoryCount > 0 ? `<button type="button" class="df-btn df-btn-sm" data-device-traj="${esc(c.clientId)}">${esc(t("fleet.viewTrajectories"))}</button>` : ""}
   ${!c.synthetic && (isOnline || c.taskCount > 0) ? `<button type="button" class="df-btn df-btn-sm" data-device-tasks="${esc(c.clientId)}">${esc(t("fleet.viewTasks"))}</button>` : ""}
   ${!isArchived ? `<button type="button" class="df-btn ${isOnline ? "df-btn-primary" : ""} df-btn-sm" data-control="${esc(c.clientId)}">${esc(isOnline ? t("nav.remote") : t("fleet.viewDetails"))}</button>` : ""}
   ${!isOnline && !isArchived ? `<button type="button" class="df-btn df-btn-ghost df-btn-sm" data-archive-client="${esc(c.clientId)}" data-archive-name="${esc(c.clientName || "")}">${esc(t("fleet.archive"))}</button>` : ""}
   ${isArchived ? `<button type="button" class="df-btn df-btn-sm" data-restore-client="${esc(c.clientId)}" data-archive-name="${esc(c.clientName || "")}">${esc(t("fleet.restore"))}</button>` : ""}
 </div></div>${
   tabs.length > 0
     ? `<div class="df-collapse ${tabsOpen ? "is-open" : ""}" data-agent-tabs-drawer="${esc(c.clientId)}" ${tabsOpen ? "" : "inert"}>
   <div class="df-collapse-inner">
     <div class="df-agent-tabs-drawer">
       <div class="df-agent-tabs-head">
         <span class="df-agent-tabs-head-label">${esc(t("fleet.registeredTabs"))} · ${tabs.length}</span>
         <button type="button" class="df-btn df-btn-ghost df-btn-sm" data-open-agent-tabs="${esc(c.clientId)}">${esc(t("fleet.manageTabs"))}</button>
       </div>
       <div class="df-agent-tabs-grid">
         ${tabs
           .map((tab) => {
             const st = String(tab.state || "ready").toLowerCase();
             const isBusy = st === "busy" || st === "running" || st === "loading";
             const isErr = st === "error";
             let hostLabel = tab.host || "";
             if (!hostLabel && tab.url) {
               try {
                 hostLabel = new URL(tab.url).host;
               } catch {
                 hostLabel = "";
               }
             }
             const titleText = tab.title || hostLabel || `#${tab.tabId}`;
             const tooltip = [titleText, tab.url].filter(Boolean).join("\n");
             return `<button type="button" class="df-agent-tab-chip ${isBusy ? "is-busy" : isErr ? "is-err" : ""}" data-agent-tab-client="${esc(c.clientId)}" data-agent-tab-id="${esc(tab.tabId)}" title="${esc(tooltip)}">
               <span class="df-agent-tab-dot ${isBusy ? "is-busy" : isErr ? "is-err" : ""}" aria-hidden="true"></span>
               <span class="df-agent-tab-title truncate">${esc(titleText)}</span>
               ${
                 isBusy || isErr
                   ? `<span class="df-pill ${isErr ? "df-pill-red" : "df-pill-blue"}">${esc(formatTabState(tab.state))}</span>`
                   : hostLabel
                     ? `<span class="df-agent-tab-host mono truncate">${esc(hostLabel)}</span>`
                     : ""
}
             </button>`;
           })
           .join("")}
       </div>
     </div>
   </div>
 </div>`
     : ""
}</div>`;
       })
       .join("") ||
     renderEmptyState({
       title: allClients.length === 0 ? t("remote.noClients") : t("fleet.emptyFiltered"),
       compact: true,
     })
}
   </div>
 </section></div>`;

  container.querySelector("#df-a2a-direct-chat")?.addEventListener("click", () => {
    if (!directChatClient) return;
    selectRemoteClient(directChatClient.clientId);
    state.subTab = "agent";
    state.tabId = resolveDefaultComposerTarget(directChatClient);
    ctx.navigate("remote", { clientId: directChatClient.clientId });
  });
  container.querySelector("#df-a2a-tasks").onclick = () =>
    ctx.navigate("tasks", { taskScope: { source: "a2a" } });
  container.querySelector("#df-a2a-access").onclick = () => ctx.navigate("access");

  if (a2aEnabled) {
    container.querySelector("#df-a2a-guide")?.addEventListener("toggle", (e) => {
      state.a2aGuideOpen = e.currentTarget.open;
    });
    container.querySelector("#df-a2a-copy-card")?.addEventListener("click", (e) => {
      if (a2a.cardUrl) void safeCopy(a2a.cardUrl, e.currentTarget);
    });
    container.querySelector("#df-a2a-copy-endpoint")?.addEventListener("click", (e) => {
      void safeCopy(a2a.endpointUrl, e.currentTarget);
    });
    const refreshSendSnippet = () => {
      const pre = container.querySelector("#df-a2a-send-pre");
      if (pre) {
        pre.textContent = buildA2aCurlSend(
          a2a.endpointUrl,
          state.a2aGuideClientId,
          state.a2aGuideUrl,
          state.a2aGuidePrompt || t("a2a.defaultPrompt"),
          state.a2aGuideContextId,
        );
      }
    };
    container.querySelector("#df-a2a-target-client")?.addEventListener("change", (e) => {
      state.a2aGuideClientId = e.target.value;
      refreshSendSnippet();
    });
    container.querySelector("#df-a2a-target-url")?.addEventListener("input", (e) => {
      state.a2aGuideUrl = e.target.value;
      refreshSendSnippet();
    });
    container.querySelector("#df-a2a-context-id")?.addEventListener("input", (e) => {
      state.a2aGuideContextId = e.target.value;
      refreshSendSnippet();
    });
    container.querySelector("#df-a2a-prompt")?.addEventListener("input", (e) => {
      state.a2aGuidePrompt = e.target.value;
      refreshSendSnippet();
    });
    container.querySelector("#df-a2a-copy-send")?.addEventListener("click", (e) => {
      const text = container.querySelector("#df-a2a-send-pre")?.textContent || "";
      if (text) void safeCopy(text, e.currentTarget);
    });
    container.querySelector("#df-a2a-copy-nodes")?.addEventListener("click", (e) => {
      const text = container.querySelector("#df-a2a-nodes-pre")?.textContent || "";
      if (text) void safeCopy(text, e.currentTarget);
    });
  }

  for (const btn of container.querySelectorAll("[data-toggle-agent-tabs]")) {
    btn.onclick = () => {
      const cid = btn.dataset.toggleAgentTabs;
      if (!cid) return;
      const nextOpen = !state.expandedAgentTabs.has(cid);
      if (nextOpen) state.expandedAgentTabs.add(cid);
      else state.expandedAgentTabs.delete(cid);
      btn.classList.toggle("is-open", nextOpen);
      btn.setAttribute("aria-expanded", String(nextOpen));
      const group = btn.closest(".df-agent-group");
      group?.classList.toggle("is-open", nextOpen);
      const drawer = group?.querySelector(`[data-agent-tabs-drawer="${CSS.escape(cid)}"]`);
      if (drawer) {
        drawer.classList.toggle("is-open", nextOpen);
        drawer.inert = !nextOpen;
      }
    };
  }
  for (const btn of container.querySelectorAll("[data-open-agent-tabs]")) {
    btn.onclick = () => {
      const cid = btn.dataset.openAgentTabs;
      if (!cid) return;
      selectRemoteClient(cid);
      state.subTab = "tabs";
      ctx.navigate("remote", { clientId: cid });
    };
  }
  for (const btn of container.querySelectorAll("[data-agent-tab-client]")) {
    btn.onclick = () => {
      const cid = btn.dataset.agentTabClient;
      const tid = btn.dataset.agentTabId;
      if (!cid) return;
      selectRemoteClient(cid);
      state.subTab = "agent";
      if (tid) {
        state.tabId = String(tid);
        state.tabModeExplicit = true;
      }
      ctx.navigate("remote", { clientId: cid });
    };
  }
  for (const btn of container.querySelectorAll("[data-agents-filter]")) {
    btn.onclick = () => {
      const next = btn.getAttribute("data-agents-filter") || "all";
      if (state.agentsFilter === next) return;
      state.agentsFilter = next;
      renderAgents(container, ctx);
    };
  }
  for (const btn of container.querySelectorAll("[data-device-traj]")) {
    btn.onclick = () => ctx.navigate("trajectories", { client: btn.dataset.deviceTraj });
  }
  for (const btn of container.querySelectorAll("[data-device-tasks]")) {
    btn.onclick = () => ctx.navigate("tasks", { taskScope: { clientId: btn.dataset.deviceTasks } });
  }
  for (const btn of container.querySelectorAll("[data-control]")) {
    btn.onclick = () => ctx.navigate("remote", { clientId: btn.dataset.control });
  }
  for (const btn of container.querySelectorAll("[data-archive-client]")) {
    btn.onclick = async () => {
      const cid = btn.dataset.archiveClient;
      const cname = btn.dataset.archiveName || "";
      if (!cid || btn.disabled) return;
      const ok = await openConfirmDialog({
        title: t("fleet.archiveConfirmTitle"),
        description: `${cname || cid} — ${t("fleet.archiveConfirmDesc")}`,
        confirmLabel: t("fleet.archive"),
      });
      if (!ok) return;
      setButtonBusy(btn, true);
      try {
        await api.archiveClient(cid, true, cname);
        showToast(t("fleet.archivedToast"), "info");
        await ctx.refreshAll();
      } catch (err) {
        if (btn.isConnected) setButtonBusy(btn, false);
        if (err?.status !== 401) showToast(err.message || t("fleet.archiveFailed"), "error");
      }
    };
  }
  for (const btn of container.querySelectorAll("[data-restore-client]")) {
    btn.onclick = async () => {
      const cid = btn.dataset.restoreClient;
      const cname = btn.dataset.archiveName || "";
      if (!cid || btn.disabled) return;
      setButtonBusy(btn, true);
      try {
        await api.archiveClient(cid, false, cname);
        showToast(t("fleet.restoredToast"), "success");
        await ctx.refreshAll();
      } catch (err) {
        if (btn.isConnected) setButtonBusy(btn, false);
        if (err?.status !== 401) showToast(err.message || t("fleet.archiveFailed"), "error");
      }
    };
  }
}
