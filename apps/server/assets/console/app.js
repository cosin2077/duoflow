import { api, DOCS_URL, setCsrfToken, setUnauthorizedHandler } from "./api.js";
import { formatOutcomeLabel, formatTabCount, getLocale, setLocale, t } from "./i18n.js";
import {
  bindModalFocusTrap,
  captureError,
  clearAllToasts,
  dismissAllDialogs,
  ensureToastRegions,
  esc,
  formatCapturedError,
  formatRelativeTime,
  IS_MAC,
  icon,
  positionTabIndicator,
  prefersReducedMotion,
  renderErrorBanner,
  safeGetStorage,
  safeSetStorage,
  setButtonBusy,
  showToast,
  syncTabsScrollMask,
} from "./utils.js";
import { renderCollaboration } from "./view-collaboration.js";
import {
  closeEvalDrawer,
  closeEvalJobStream,
  getEvalRouteState,
  isEvalDrawerOpen,
  loadEvalsData,
  refreshEvalsView,
  releaseEvalDrawerTrap,
  renderEvalsView,
  resetEvalsState,
  setEvalRouteState,
} from "./view-evals.js";
import { renderOverviewView } from "./view-overview.js";
import {
  applyTaskUpdateFromWs,
  closeConvLiveChannel,
  closeRemoteStream,
  getSelectedRemoteClientId,
  getSelectedRemoteConvId,
  refreshTasks,
  renderAgents,
  renderRemoteView,
  renderTaskCenter,
  resetRemoteState,
  selectRemoteClient,
  selectRemoteConversation,
  selectTaskScope,
  taskScopeHash,
} from "./view-remote.js";
import { loadSyncData, renderSyncView, resetSyncState } from "./view-sync.js";
import {
  closeLiveRunSubscription,
  focusTrajectorySearch,
  getSelectedTrajectoryId,
  getTrajectoryFilters,
  handleLiveRunEventFromWs,
  invalidateTrajectoryDetailCache,
  refreshTrajectoryDetails,
  renderTrajectoriesView,
  resetTrajectoriesState,
  selectTrajectoryId,
  setTrajectoryFilters,
  stepTrajectorySelection,
} from "./view-trajectories.js";
import { applyLiveRunsEvent, consoleWs, createTrajectoryWsTracker } from "./ws-client.js";

const appEl = document.getElementById("app");
const logoHref =
  document.querySelector('meta[name="duoflow-admin-logo"]')?.getAttribute("content") ||
  document.querySelector('link[rel="icon"]')?.getAttribute("href") ||
  "";
const CMD_SHORTCUT_LABEL = IS_MAC ? "⌘K" : "Ctrl K";

const store = {
  auth: null,
  loginMode: "password",
  loginUsername: "",
  loginReveal: false,
  loginError: "",
  loginErrorKey: "",
  loginBusy: false,
  view: "overview",
  navOpen: false,
  sidebarCollapsed: safeGetStorage("df.console.sidebarCollapsed") === "1",
  theme: safeGetStorage("df.console.theme") === "light" ? "light" : "dark",
  cmdOpen: false,
  cmdQuery: "",
  cmdIndex: 0,
  shortcutsOpen: false,
  overview: null,
  clients: [],
  allClients: [],
  trajectories: [],
  liveRuns: [],
  wsStatus: "offline",
  refreshing: false,
  traceId: "",
  lastDataSignature: "",
  lastSyncedAt: 0,
  pollErrors: [],
};

let pollTimer = null;
let syncLabelTimer = null;
let wsUnsubs = [];
let liveRunsUnsub = null;
let liveRunsTopic = "";
let wsClientsSeq = 0;
let wsOverviewSeq = 0;
let trajWriteSeq = 0;
let overviewWriteSeq = 0;
let clientsWriteSeq = 0;
let initialHttpStarted = false;
let wsCalibratedForConn = false;
let wsClientsRefreshTimer = null;
let wsOverviewRefreshTimer = null;
const trajectoryWsTracker = createTrajectoryWsTracker();
let shellMounted = false;
let loginMounted = false;
let pendingLoginLocaleRebuild = false;
let modalReturnFocus = null;
let cmdSessionId = 0;
let shortcutsSessionId = 0;
let untrapCmd = null;
let untrapDrawer = null;
let themeTransitionTimer = null;
let chordTimer = null;
let drawerCleanupTimer = null;
let sidebarSyncTimer = null;
let loginFieldsAnim = null;
let loginErrorClearTimer = null;
let authGeneration = 0;
let pollInFlight = false;
let refreshSeq = 0;
let booting = false;
let refreshFocusRestore = false;
let currentCmdItems = [];

ensureToastRegions();

const mobileDrawerMq = window.matchMedia?.("(max-width: 960px)");
mobileDrawerMq?.addEventListener?.("change", (e) => {
  if (!e.matches) {
    if (store.navOpen) setNavOpen(false);
    const mainEl = document.getElementById("df-main");
    if (mainEl) mainEl.inert = false;
  }
});

let resizeRaf = null;
window.addEventListener("resize", () => {
  if (resizeRaf) return;
  resizeRaf = requestAnimationFrame(() => {
    resizeRaf = null;
    if (shellMounted) {
      positionNavIndicator(false);
      if (window.innerWidth > 960) {
        const mainEl = document.getElementById("df-main");
        if (mainEl) mainEl.inert = false;
      }
    }
  });
});

function applyTheme(theme, animate = false) {
  store.theme = theme === "light" ? "light" : "dark";
  if (animate && !prefersReducedMotion()) {
    document.documentElement.classList.add("is-theme-transitioning");
    clearTimeout(themeTransitionTimer);
    themeTransitionTimer = setTimeout(() => {
      document.documentElement.classList.remove("is-theme-transitioning");
    }, 200);
  }
  document.documentElement.setAttribute("data-theme", store.theme);
  safeSetStorage("df.console.theme", store.theme);
  syncThemeButtons();
}

function syncThemeButtons() {
  const iconHtml = store.theme === "dark" ? icon("sun") : icon("moon");
  const label = store.theme === "dark" ? t("theme.light") : t("theme.dark");
  const aria = store.theme === "dark" ? t("theme.switchToLight") : t("theme.switchToDark");
  document.querySelectorAll("[data-theme-toggle]").forEach((btn) => {
    const labelSpan = btn.querySelector("[data-theme-label]");
    const iconSpan = btn.querySelector("[data-theme-icon]");
    if (iconSpan) iconSpan.innerHTML = iconHtml;
    if (labelSpan) labelSpan.textContent = label;
    btn.setAttribute("aria-label", aria);
    btn.setAttribute("title", aria);
  });
}

applyTheme(store.theme, false);
document.documentElement.lang = getLocale();
const bootEl = appEl.querySelector(".df-boot");
if (bootEl) {
  const bootText = t("loading.boot");
  bootEl.setAttribute("aria-label", bootText);
  const bootLabelSpan = bootEl.querySelector(".df-boot-label > span:first-child");
  if (bootLabelSpan) bootLabelSpan.textContent = bootText;
}

function rebuildLoginForLocale(focusLangBtn = false) {
  if (store.loginBusy) {
    pendingLoginLocaleRebuild = true;
    return;
  }
  pendingLoginLocaleRebuild = false;
  const prevSecret =
    appEl.querySelector("#df-login-pass")?.value ??
    appEl.querySelector("#df-login-token")?.value ??
    "";
  if (store.loginErrorKey) {
    store.loginError = t(store.loginErrorKey);
  }
  loginMounted = false;
  renderLogin(null, { skipEnterAnim: true, preservedSecret: prevSecret });
  if (focusLangBtn) appEl.querySelector("#df-login-lang")?.focus();
}

window.addEventListener("storage", (e) => {
  if (e.key === "df.console.theme" && (e.newValue === "light" || e.newValue === "dark")) {
    if (e.newValue !== store.theme) applyTheme(e.newValue, false);
  } else if (
    e.key === "df.console.sidebarCollapsed" &&
    (e.newValue === "0" || e.newValue === "1")
  ) {
    const nextCollapsed = e.newValue === "1";
    if (nextCollapsed !== store.sidebarCollapsed) setSidebarCollapsed(nextCollapsed, false);
  } else if (e.key === "df.console.locale" && (e.newValue === "en" || e.newValue === "zh-CN")) {
    if (e.newValue !== getLocale()) {
      setLocale(e.newValue);
      if (shellMounted) {
        mountShell({ animateView: false, preserveScroll: true });
      } else if (loginMounted) {
        rebuildLoginForLocale(false);
      }
    }
  }
});

/* ==================== URL Hash Routing & Filter Sync ==================== */
function safeDecode(str) {
  try {
    return decodeURIComponent(str);
  } catch {
    return null;
  }
}

function parseHashRoute() {
  const raw = (window.location.hash || "").replace(/^#\/?/, "");
  if (!raw) return { view: "overview", recognized: true };
  const qIdx = raw.indexOf("?");
  const pathPart = qIdx >= 0 ? raw.slice(0, qIdx) : raw;
  const queryPart = qIdx >= 0 ? raw.slice(qIdx + 1) : "";
  const parts = pathPart.split("/").filter(Boolean);
  const first = parts[0];
  const params = new URLSearchParams(queryPart);

  if (["tasks", "agents", "collaboration", "access"].includes(first))
    return { view: first, recognized: true, taskScope: Object.fromEntries(params) };
  if (first === "overview") return { view: "overview", recognized: true };
  if (first === "remote") {
    const decoded = parts[1] ? safeDecode(parts[1]) : null;
    if (parts[1] && decoded === null) {
      return { view: "remote", recognized: false, clientId: null, convId: "" };
    }
    return {
      view: "remote",
      recognized: true,
      clientId: decoded,
      convId: params.get("conv") || "",
    };
  }
  if (first === "trajectories") {
    const decoded = parts[1] ? safeDecode(parts[1]) : null;
    const rawOutcome = params.get("outcome") || "all";
    const outcome = ["all", "completed", "partial", "failed", "aborted"].includes(rawOutcome)
      ? rawOutcome
      : "all";
    return {
      view: "trajectories",
      recognized: !(parts[1] && decoded === null) && rawOutcome === outcome,
      trajectoryId: decoded,
      filters: {
        client: params.get("client") || "",
        model: params.get("model"),
        origin: params.get("origin"),
        version: params.get("version"),
        triageStatus: params.get("triageStatus"),
        sortBy: params.get("sortBy"),
        search: params.get("q") || "",
        outcome,
        issuesOnly: params.get("issues") === "1",
        signal: params.get("signal") || "",
      },
    };
  }
  if (first === "evals") {
    const decodedSuite = parts[1] ? safeDecode(parts[1]) : "";
    return {
      view: "evals",
      recognized: !(parts[1] && decodedSuite === null),
      evalRoute: {
        suite: decodedSuite || "",
        tab: params.get("tab") || "scoreboard",
        runId: params.get("run") || "",
        jobId: params.get("job") || "",
      },
    };
  }
  if (first === "sync") return { view: "sync", recognized: true };
  return { view: "overview", recognized: false };
}

function syncHashFromState(replace = false) {
  let nextHash =
    store.view === "tasks"
      ? taskScopeHash()
      : store.view === "collaboration"
        ? "#/collaboration" + (store.traceId ? "?task=" + encodeURIComponent(store.traceId) : "")
        : ["access", "agents"].includes(store.view)
          ? "#/" + store.view
          : "#/overview";
  if (store.view === "remote") {
    const cid = getSelectedRemoteClientId();
    const convId = getSelectedRemoteConvId();
    const base = cid ? `#/remote/${encodeURIComponent(cid)}` : "#/remote";
    nextHash = cid && convId ? `${base}?conv=${encodeURIComponent(convId)}` : base;
  } else if (store.view === "trajectories") {
    const tid = getSelectedTrajectoryId();
    const base = tid ? `#/trajectories/${encodeURIComponent(tid)}` : "#/trajectories";
    const f = getTrajectoryFilters();
    const qs = new URLSearchParams();
    if (f.search.trim()) qs.set("q", f.search.trim());
    if (f.outcome && f.outcome !== "all") qs.set("outcome", f.outcome);
    if (f.issuesOnly) qs.set("issues", "1");
    for (const key of ["client", "model", "origin", "version", "triageStatus", "sortBy"])
      if (f[key] && !(key === "sortBy" && f[key] === "newest")) qs.set(key, f[key]);
    if (f.signal) qs.set("signal", f.signal);
    const qstr = qs.toString();
    nextHash = qstr ? `${base}?${qstr}` : base;
  } else if (store.view === "evals") {
    const ev = getEvalRouteState();
    const base = ev.suite ? `#/evals/${encodeURIComponent(ev.suite)}` : "#/evals";
    const qs = new URLSearchParams();
    if (ev.tab && ev.tab !== "scoreboard") qs.set("tab", ev.tab);
    if (ev.runId) qs.set("run", ev.runId);
    if (ev.jobId && ev.tab === "jobs") qs.set("job", ev.jobId);
    const qstr = qs.toString();
    nextHash = qstr ? `${base}?${qstr}` : base;
  } else if (store.view === "sync") {
    nextHash = "#/sync";
  }
  if (window.location.hash === nextHash) return;
  if (replace) {
    history.replaceState(null, "", nextHash);
  } else {
    history.pushState(null, "", nextHash);
  }
}

window.addEventListener("hashchange", () => {
  if (!store.auth?.authenticated) return;
  closeCommandPalette(false);
  closeShortcutsModal(false);
  dismissAllDialogs();
  const route = parseHashRoute();
  if (route.clientId) selectRemoteClient(route.clientId);
  if (route.view === "remote" && route.convId) {
    selectRemoteConversation(route.convId, "", { focusPrompt: false });
  }
  if (route.view === "trajectories") {
    selectTrajectoryId(route.trajectoryId || null);
    if (route.filters) setTrajectoryFilters(route.filters);
  }
  if (route.view === "evals" && route.evalRoute) {
    setEvalRouteState(route.evalRoute);
  }
  navigate(route.view, { fromHash: true, taskScope: route.taskScope });
  if (
    !route.recognized ||
    (route.view === "remote" && !route.clientId && getSelectedRemoteClientId())
  ) {
    syncHashFromState(true);
  }
});

/* ==================== Polling & Realtime WS ==================== */
const POLL_INTERVAL_FALLBACK_MS = 6_000;
const POLL_INTERVAL_WS_RECONCILE_MS = 60_000;

function stopPolling() {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
  if (syncLabelTimer) {
    clearInterval(syncLabelTimer);
    syncLabelTimer = null;
  }
}

function startPolling() {
  stopPolling();
  const intervalMs = consoleWs.isConnected()
    ? POLL_INTERVAL_WS_RECONCILE_MS
    : POLL_INTERVAL_FALLBACK_MS;
  pollTimer = setInterval(() => {
    if (
      document.visibilityState === "visible" &&
      store.auth?.authenticated &&
      !store.refreshing &&
      !pollInFlight
    ) {
      void refreshLiveData(false);
    }
  }, intervalMs);
  syncLabelTimer = setInterval(() => {
    if (
      shellMounted &&
      (store.lastSyncedAt || consoleWs.isConnected()) &&
      store.pollErrors.length === 0
    ) {
      patchSyncFreshness();
    }
  }, 5000);
}

function clearLiveRunsState({ notifyView = true } = {}) {
  if (liveRunsUnsub) {
    try {
      liveRunsUnsub();
    } catch {
      // ignore
    }
    liveRunsUnsub = null;
  }
  liveRunsTopic = "";
  const hadRuns = store.liveRuns.length > 0;
  store.liveRuns = [];
  if (notifyView && shellMounted) {
    if (hadRuns) patchShellBadges();
    if (store.view === "trajectories") {
      if (hadRuns) {
        handleLiveRunEventFromWs({ kind: "disconnected" }, buildViewCtx());
      } else {
        closeLiveRunSubscription();
      }
    }
  }
}

function syncLiveRunsSubscription() {
  const isVisible = typeof document === "undefined" || document.visibilityState !== "hidden";
  const shouldWatch =
    Boolean(store.auth?.authenticated) &&
    store.view === "trajectories" &&
    isVisible &&
    consoleWs.isConnected() &&
    consoleWs.hasReceivedWelcome();
  if (!shouldWatch) {
    clearLiveRunsState({ notifyView: true });
    return;
  }
  const desiredTopic = consoleWs.hasCapability("live-runs:status")
    ? "live-runs:status"
    : "live-runs";
  if (liveRunsUnsub && liveRunsTopic === desiredTopic) return;
  if (liveRunsUnsub) {
    try {
      liveRunsUnsub();
    } catch {
      // ignore
    }
    liveRunsUnsub = null;
  }
  const gen = authGeneration;
  liveRunsTopic = desiredTopic;
  liveRunsUnsub = consoleWs.subscribe(desiredTopic, (ev) => {
    if (gen !== authGeneration || !store.auth?.authenticated) return;
    if (!consoleWs.isConnected() || store.view !== "trajectories") return;
    const applied = applyLiveRunsEvent(store.liveRuns, ev);
    if (!applied.changed) return;
    store.liveRuns = applied.items;
    if (shellMounted) {
      patchShellBadges();
      if (store.view === "trajectories") {
        handleLiveRunEventFromWs(ev, buildViewCtx());
      }
    }
  });
}

function scheduleClientsRefreshFromWs() {
  if (wsClientsRefreshTimer) return;
  wsClientsRefreshTimer = setTimeout(() => {
    wsClientsRefreshTimer = null;
    if (!store.auth?.authenticated) return;
    const gen = authGeneration;
    const reqClientsSeq = wsClientsSeq;
    const reqOverviewSeq = wsOverviewSeq;
    const ovGen = ++overviewWriteSeq;
    const cliGen = ++clientsWriteSeq;
    void Promise.allSettled([
      api.overview(),
      api.listConsoleClients(),
      ["remote", "tasks"].includes(store.view) ? refreshTasks() : null,
    ]).then(([ovRes, cliRes]) => {
      if (gen !== authGeneration || !store.auth?.authenticated) return;
      let changed = false;
      if (ovRes.status === "fulfilled" && ovGen === overviewWriteSeq) {
        store.overview = ovRes.value;
        changed = true;
        if (wsOverviewSeq > reqOverviewSeq) {
          scheduleOverviewRefreshFromWs();
        }
      }
      if (cliRes.status === "fulfilled" && cliGen === clientsWriteSeq) {
        const rawClients = Array.isArray(cliRes.value?.clients)
          ? cliRes.value.clients.filter((c) => c && typeof c === "object")
          : [];
        store.allClients = rawClients;
        store.clients = rawClients.filter((c) => !c.archived);
        changed = true;
      }
      if (changed && shellMounted) {
        store.lastSyncedAt = Date.now();
        store.lastDataSignature = computeDataSignature(
          store.overview,
          store.allClients,
          store.trajectories,
        );
        patchShellBadges();
        patchSyncFreshness();
        if (
          ["overview", "remote", "agents", "tasks", "collaboration", "access"].includes(store.view)
        ) {
          renderCurrentView({ isPoll: true, animate: false });
        }
      }
      if (wsClientsSeq > reqClientsSeq) {
        scheduleClientsRefreshFromWs();
      }
    });
  }, 200);
}

function scheduleOverviewRefreshFromWs() {
  if (wsOverviewRefreshTimer) return;
  wsOverviewRefreshTimer = setTimeout(() => {
    wsOverviewRefreshTimer = null;
    if (!store.auth?.authenticated) return;
    const gen = authGeneration;
    const reqOverviewSeq = wsOverviewSeq;
    const ovGen = ++overviewWriteSeq;
    void api
      .overview()
      .then((ov) => {
        if (gen !== authGeneration || !store.auth?.authenticated) return;
        if (ovGen !== overviewWriteSeq) return;
        store.overview = ov;
        store.lastSyncedAt = Date.now();
        patchShellBadges();
        patchSyncFreshness();
        if (store.view === "overview") {
          renderCurrentView({ isPoll: true, animate: false });
        }
        if (wsOverviewSeq > reqOverviewSeq) {
          scheduleOverviewRefreshFromWs();
        }
      })
      .catch(() => undefined);
  }, 280);
}

function stopRealtimeSession() {
  if (wsClientsRefreshTimer) {
    clearTimeout(wsClientsRefreshTimer);
    wsClientsRefreshTimer = null;
  }
  if (wsOverviewRefreshTimer) {
    clearTimeout(wsOverviewRefreshTimer);
    wsOverviewRefreshTimer = null;
  }
  clearLiveRunsState({ notifyView: false });
  for (const unsub of wsUnsubs) {
    try {
      unsub();
    } catch {
      // ignore
    }
  }
  wsUnsubs = [];
  consoleWs.disconnect();
  store.wsStatus = "offline";
  store.liveRuns = [];
  wsClientsSeq = 0;
  wsOverviewSeq = 0;
  trajWriteSeq += 1;
  overviewWriteSeq += 1;
  clientsWriteSeq += 1;
  initialHttpStarted = false;
  wsCalibratedForConn = false;
  trajectoryWsTracker.reset();
}

function startRealtimeSession() {
  stopRealtimeSession();
  const gen = authGeneration;

  wsUnsubs.push(
    consoleWs.onStatusChange((status) => {
      if (gen !== authGeneration || !store.auth?.authenticated) return;
      store.wsStatus = status;
      startPolling();
      if (status !== "connected") {
        wsCalibratedForConn = false;
        clearLiveRunsState({ notifyView: true });
      }
      if (shellMounted) patchSyncFreshness();
    }),
  );

  wsUnsubs.push(
    consoleWs.onWelcome(() => {
      if (gen !== authGeneration || !store.auth?.authenticated) return;
      syncLiveRunsSubscription();
    }),
  );

  wsUnsubs.push(
    consoleWs.onSubscribed(({ isReconnect }) => {
      if (gen !== authGeneration || !store.auth?.authenticated) return;
      if (wsCalibratedForConn) return;
      wsCalibratedForConn = true;
      // Calibrate only AFTER server confirms core topic subscriptions. If the initial HTTP load
      // already started (possibly reading a pre-WS snapshot) or this is a reconnect, force a fresh
      // snapshot to close any event gap between HTTP read and WS subscribe.
      if (isReconnect || initialHttpStarted) {
        void refreshLiveData(false, { force: true });
      }
    }),
  );

  wsUnsubs.push(
    consoleWs.subscribe("clients", () => {
      if (gen !== authGeneration || !store.auth?.authenticated) return;
      wsClientsSeq += 1;
      wsOverviewSeq += 1;
      scheduleClientsRefreshFromWs();
    }),
  );

  wsUnsubs.push(
    consoleWs.subscribe("tasks", (ev) => {
      if (gen !== authGeneration || !store.auth?.authenticated) return;
      if (
        ev?.task &&
        (ev.kind === "created" || ev.kind === "updated" || ev.kind === "cancel_requested")
      ) {
        wsOverviewSeq += 1;
        applyTaskUpdateFromWs(ev.task);
        store.lastSyncedAt = Date.now();
        scheduleOverviewRefreshFromWs();
        if (shellMounted && store.view === "collaboration") {
          renderCurrentView({ isPoll: true, animate: false });
        }
      }
    }),
  );

  wsUnsubs.push(
    consoleWs.subscribe("trajectories", (ev) => {
      if (gen !== authGeneration || !store.auth?.authenticated) return;
      if (ev?.kind === "upserted" && ev.item) {
        wsOverviewSeq += 1;
        const item = ev.item;
        trajectoryWsTracker.recordUpsert(item);
        const prevLen = store.trajectories.length;
        const existed = store.trajectories.some((it) => it.id === item.id);
        const nextList = [item, ...store.trajectories.filter((it) => it.id !== item.id)]
          .sort((a, b) => Number(b.receivedAt || 0) - Number(a.receivedAt || 0))
          .slice(0, 500);
        store.trajectories = nextList;
        if (
          !existed &&
          store.overview?.trajectories &&
          typeof store.overview.trajectories.total === "number"
        ) {
          store.overview.trajectories.total = Math.max(
            prevLen + 1,
            store.overview.trajectories.total + 1,
          );
        }
        store.lastSyncedAt = Date.now();
        store.lastDataSignature = computeDataSignature(
          store.overview,
          store.allClients,
          store.trajectories,
        );
        invalidateTrajectoryDetailCache(item.id, Boolean(ev.overwritten));
        scheduleOverviewRefreshFromWs();
        if (shellMounted) {
          patchShellBadges();
          patchSyncFreshness();
          if (store.view === "trajectories" || store.view === "overview") {
            renderCurrentView({ isPoll: true, animate: false });
          }
        }
      } else if (ev?.kind === "deleted" && ev.id) {
        wsOverviewSeq += 1;
        trajectoryWsTracker.recordDelete(ev.id);
        const before = store.trajectories.length;
        store.trajectories = store.trajectories.filter((it) => it.id !== ev.id);
        if (
          store.trajectories.length < before &&
          store.overview?.trajectories &&
          typeof store.overview.trajectories.total === "number"
        ) {
          store.overview.trajectories.total = Math.max(0, store.overview.trajectories.total - 1);
        }
        store.lastSyncedAt = Date.now();
        scheduleOverviewRefreshFromWs();
        if (shellMounted) {
          patchShellBadges();
          patchSyncFreshness();
          if (store.view === "trajectories" || store.view === "overview") {
            renderCurrentView({ isPoll: true, animate: false });
          }
        }
      }
    }),
  );

  if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
    const onVisibility = () => {
      if (gen !== authGeneration || !store.auth?.authenticated) return;
      syncLiveRunsSubscription();
    };
    document.addEventListener("visibilitychange", onVisibility);
    wsUnsubs.push(() => document.removeEventListener("visibilitychange", onVisibility));
  }

  consoleWs.connect();
}

function setRefreshingState(active) {
  store.refreshing = active;
  const btn = document.getElementById("df-refresh-btn");
  if (btn) {
    if (active) {
      refreshFocusRestore = document.activeElement === btn;
      btn.disabled = true;
      btn.classList.add("is-refreshing");
    } else {
      btn.disabled = false;
      btn.classList.remove("is-refreshing");
      if (refreshFocusRestore && document.activeElement === document.body) {
        btn.focus();
      }
      refreshFocusRestore = false;
    }
  }
}

function computeDataSignature(overview, clients, trajectories) {
  try {
    return JSON.stringify({
      r: overview?.remote,
      a2a: overview?.a2a,
      t: overview?.trajectories,
      s: overview?.storage?.usageBytes,
      sa: overview?.storage?.availableBytes,
      sq: overview?.storage?.quotaBytes,
      csf: Boolean(overview?.configSync?.found),
      cs: overview?.configSync?.updatedAt,
      csh: overview?.configSync?.historyCount,
      ar: overview?.archives?.count,
      ev: overview?.evals,
      ver: overview?.server?.version,
      caps: overview?.server?.capabilities,
      c: (clients || []).map((c) => [
        c.clientId,
        c.clientName || "",
        Boolean(c.online),
        Boolean(c.archived),
        c.updatedAt,
        c.lastSeenAt || 0,
        c.extensionVersion || "",
        c.trajectoryCount || 0,
        c.trajectoryIssueCount || 0,
        c.taskCount || 0,
        (c.tabs || []).map((tb) => [tb.tabId, tb.state, tb.url, tb.title, tb.activeConvId]),
      ]),
      tr: (trajectories || []).map((it) => [
        it.id,
        it.receivedAt,
        it.runId,
        it.runCount,
        it.sizeBytes,
        it.outcome,
        it.hasIssues,
        it.triageStatus || "",
        it.triageUpdatedAt || 0,
      ]),
    });
  } catch {
    return String(Date.now());
  }
}

async function refreshLiveData(manual = true, { force = false } = {}) {
  if (!store.auth?.authenticated) return;
  if (!manual && !force && pollInFlight) return;
  const gen = authGeneration;
  const seq = ++refreshSeq;
  initialHttpStarted = true;
  const reqTrajSeq = trajectoryWsTracker.snapshotSeq();
  const reqClientsSeq = wsClientsSeq;
  const reqOverviewSeq = wsOverviewSeq;
  const trajGen = ++trajWriteSeq;
  const ovGen = ++overviewWriteSeq;
  const cliGen = ++clientsWriteSeq;
  pollInFlight = true;
  const startedAt = Date.now();
  if (manual) setRefreshingState(true);
  try {
    const [ovRes, cliRes, trajRes, taskRes] = await Promise.allSettled([
      api.overview(),
      api.listConsoleClients(),
      api.listTrajectories({ limit: 500 }),
      ["remote", "tasks"].includes(store.view) ? refreshTasks() : null,
    ]);
    if (seq !== refreshSeq || gen !== authGeneration || !store.auth?.authenticated) return;

    const errors = [];
    if (taskRes.status === "rejected")
      errors.push(captureError(taskRes.reason, "error.tasksLoadFailed"));
    else if (taskRes.value) errors.push(taskRes.value);
    let anyFulfilled = false;
    let saw401 = false;

    if (ovRes.status === "fulfilled") {
      if (ovGen === overviewWriteSeq) {
        store.overview = ovRes.value;
        if (wsOverviewSeq > reqOverviewSeq) {
          scheduleOverviewRefreshFromWs();
        }
      }
      anyFulfilled = true;
    } else {
      if (ovRes.reason?.status === 401) saw401 = true;
      else errors.push(captureError(ovRes.reason, "error.loadFailed"));
    }

    if (cliRes.status === "fulfilled") {
      if (cliGen === clientsWriteSeq) {
        const rawClients = Array.isArray(cliRes.value?.clients)
          ? cliRes.value.clients.filter((c) => c && typeof c === "object")
          : [];
        store.allClients = rawClients;
        store.clients = rawClients.filter((c) => !c.archived);
        if (wsClientsSeq > reqClientsSeq) {
          scheduleClientsRefreshFromWs();
        }
      }
      anyFulfilled = true;
    } else {
      if (cliRes.reason?.status === 401) saw401 = true;
      else errors.push(captureError(cliRes.reason, "error.loadFailed"));
    }

    if (trajRes.status === "fulfilled") {
      if (trajGen === trajWriteSeq) {
        const fetchedTrajectories = Array.isArray(trajRes.value?.items)
          ? trajRes.value.items.filter((it) => it && typeof it === "object")
          : [];
        store.trajectories = trajectoryWsTracker.mergeHttpList(
          fetchedTrajectories,
          reqTrajSeq,
          500,
        );
      }
      anyFulfilled = true;
    } else {
      if (trajRes.reason?.status === 401) saw401 = true;
      else errors.push(captureError(trajRes.reason, "error.loadFailed"));
    }

    if (saw401 || seq !== refreshSeq || gen !== authGeneration || !store.auth?.authenticated)
      return;

    const detailErrors = await refreshTrajectoryDetails(
      store.trajectories,
      manual && store.view === "trajectories",
      store.view === "trajectories",
    );
    if (seq !== refreshSeq || gen !== authGeneration || !store.auth?.authenticated) return;
    errors.push(...detailErrors);
    const nextSig = computeDataSignature(store.overview, store.allClients, store.trajectories);
    const changed = nextSig !== store.lastDataSignature;
    if (anyFulfilled) {
      store.lastDataSignature = nextSig;
      if (!errors.length) store.lastSyncedAt = Date.now();
    }

    store.pollErrors = errors;

    if (!shellMounted) {
      mountShell();
    } else {
      patchShellBadges();
      patchSyncFreshness();
      if (anyFulfilled && (manual || changed)) {
        renderCurrentView({
          isPoll: !manual || store.view === "trajectories" || store.view === "evals",
          animate: false,
        });
      }
      if (store.cmdOpen && changed) {
        renderCommandList();
      }
    }
    if (errors.length > 0 && manual) {
      showToast(formatCapturedError(errors[0]) || t("error.refreshFailed"), "error");
    }
  } finally {
    if (seq === refreshSeq) pollInFlight = false;
    if (manual) {
      const elapsed = Date.now() - startedAt;
      if (elapsed < 480) {
        await new Promise((r) => setTimeout(r, 480 - elapsed));
      }
      if (seq === refreshSeq) setRefreshingState(false);
    }
  }
}

async function reloadTrajectories() {
  const gen = authGeneration;
  const reqTrajSeq = trajectoryWsTracker.snapshotSeq();
  const reqOverviewSeq = wsOverviewSeq;
  const trajGen = ++trajWriteSeq;
  const ovGen = ++overviewWriteSeq;
  try {
    const [overview, trajRes] = await Promise.all([
      api.overview(),
      api.listTrajectories({ limit: 500 }),
    ]);
    if (gen !== authGeneration || !store.auth?.authenticated) return;
    let updated = false;
    if (ovGen === overviewWriteSeq) {
      store.overview = overview;
      updated = true;
      if (wsOverviewSeq > reqOverviewSeq) {
        scheduleOverviewRefreshFromWs();
      }
    }
    if (trajGen === trajWriteSeq) {
      const fetched = Array.isArray(trajRes.items)
        ? trajRes.items.filter((it) => it && typeof it === "object")
        : [];
      store.trajectories = trajectoryWsTracker.mergeHttpList(fetched, reqTrajSeq, 500);
      updated = true;
    }
    if (!updated) return;
    store.lastDataSignature = computeDataSignature(
      store.overview,
      store.allClients,
      store.trajectories,
    );
    store.lastSyncedAt = Date.now();
    patchShellBadges();
    patchSyncFreshness();
    if (store.view === "trajectories" || store.view === "overview") {
      renderCurrentView({ isPoll: true, animate: false });
    }
  } catch (err) {
    if (gen !== authGeneration || !store.auth?.authenticated) return;
    if (err?.status === 401) return;
    showToast(err.message || t("error.reloadFailed"), "error");
  }
}

function syncSidebarToggleButton() {
  const btn = document.getElementById("df-sidebar-toggle");
  if (!btn) return;
  const collapsed = store.sidebarCollapsed;
  const label = collapsed ? t("nav.expandSidebar") : t("nav.collapseSidebar");
  btn.innerHTML = collapsed ? icon("panelLeftOpen") : icon("panelLeftClose");
  btn.setAttribute("aria-expanded", String(!collapsed));
  btn.setAttribute("aria-label", label);
  btn.setAttribute("title", `${label} ([)`);
}

function syncVisibleTabBars() {
  document.querySelectorAll(".df-tabs").forEach((tabsBar) => {
    positionTabIndicator(tabsBar, false);
    syncTabsScrollMask(tabsBar);
  });
}

function setSidebarCollapsed(collapsed, persist = true) {
  const next = Boolean(collapsed);
  store.sidebarCollapsed = next;
  if (persist) {
    safeSetStorage("df.console.sidebarCollapsed", next ? "1" : "0");
  }
  const shell = document.getElementById("df-shell");
  shell?.classList.toggle("is-sidebar-collapsed", next);
  syncSidebarToggleButton();
  positionNavIndicator(false);
  syncVisibleTabBars();
  clearTimeout(sidebarSyncTimer);
  sidebarSyncTimer = setTimeout(() => {
    positionNavIndicator(false);
    syncVisibleTabBars();
  }, 220);
}

function setNavOpen(open) {
  const next = Boolean(open);
  if (store.navOpen === next) return;
  store.navOpen = next;
  const sidebar = document.getElementById("df-sidebar");
  const backdrop = document.getElementById("df-nav-backdrop");
  const menuBtn = document.getElementById("df-menu-btn");
  const mainEl = document.getElementById("df-main");
  const isMobile = window.innerWidth <= 960;

  untrapDrawer?.();
  untrapDrawer = null;

  if (sidebar) {
    clearTimeout(drawerCleanupTimer);
    sidebar.classList.add("is-drawer-animating");
    sidebar.classList.toggle("is-open", next);
    if (next && isMobile) {
      sidebar.setAttribute("role", "dialog");
      sidebar.setAttribute("aria-modal", "true");
      untrapDrawer = bindModalFocusTrap(sidebar, () => setNavOpen(false));
    } else {
      sidebar.removeAttribute("role");
      sidebar.removeAttribute("aria-modal");
    }
    const cleanup = () => {
      clearTimeout(drawerCleanupTimer);
      sidebar.classList.remove("is-drawer-animating");
    };
    const onEnd = (e) => {
      if (e.target === sidebar && e.propertyName === "transform") {
        sidebar.removeEventListener("transitionend", onEnd);
        cleanup();
      }
    };
    sidebar.addEventListener("transitionend", onEnd);
    drawerCleanupTimer = setTimeout(() => {
      sidebar.removeEventListener("transitionend", onEnd);
      cleanup();
    }, 280);
  }
  backdrop?.classList.toggle("is-open", next);
  menuBtn?.setAttribute("aria-expanded", String(next));
  if (mainEl) mainEl.inert = next && isMobile;

  if (next && isMobile) {
    requestAnimationFrame(() => {
      document.getElementById("df-drawer-close")?.focus();
    });
  } else if (!next && menuBtn && isMobile) {
    menuBtn.focus();
  }
}

function navigate(nextView, opts = {}) {
  const viewChanged = store.view !== nextView;
  if (viewChanged || opts.fromHash) {
    closeCommandPalette(false);
    closeShortcutsModal(false);
    dismissAllDialogs();
  }
  if (nextView !== "remote" && store.view === "remote") {
    closeRemoteStream();
    closeConvLiveChannel();
  }
  if (nextView !== "evals" && store.view === "evals") {
    releaseEvalDrawerTrap();
    closeEvalJobStream();
  }
  if (nextView !== "trajectories" && store.view === "trajectories") {
    closeLiveRunSubscription();
  }
  if ((viewChanged || opts.fromHash) && ["tasks", "remote"].includes(nextView))
    selectTaskScope(opts.taskScope);
  store.traceId = nextView === "collaboration" ? opts.taskScope?.task || "" : "";
  store.view = nextView;
  syncLiveRunsSubscription();
  setNavOpen(false);

  if (opts.clientId) selectRemoteClient(opts.clientId);
  if (nextView === "remote" && opts.convId) {
    selectRemoteConversation(opts.convId, opts.convTitle || "", { focusPrompt: !opts.fromHash });
  }
  if (opts.trajectoryId) selectTrajectoryId(opts.trajectoryId);
  if (
    opts.evalSuite !== undefined ||
    opts.evalTab !== undefined ||
    opts.evalRunId !== undefined ||
    opts.evalJobId !== undefined
  ) {
    setEvalRouteState({
      ...(opts.evalSuite !== undefined ? { suite: opts.evalSuite } : {}),
      ...(opts.evalTab !== undefined ? { tab: opts.evalTab } : {}),
      ...(opts.evalRunId !== undefined ? { runId: opts.evalRunId } : {}),
      ...(opts.evalJobId !== undefined ? { jobId: opts.evalJobId } : {}),
    });
  }
  if (opts.client !== undefined) {
    selectTrajectoryId(null);
    setTrajectoryFilters({ client: opts.client || "" });
  }
  if (opts.issuesOnly) {
    setTrajectoryFilters({ issuesOnly: true, outcome: "all", search: "", signal: "" });
  }
  if (opts.resetFilters) {
    setTrajectoryFilters({
      client: "",
      issuesOnly: false,
      outcome: "all",
      search: "",
      signal: "",
    });
  }
  if (opts.resetIssues) setTrajectoryFilters({ issuesOnly: false });

  if (!opts.fromHash) syncHashFromState(false);
  if (!shellMounted) {
    mountShell();
    return;
  }
  patchShellNavState(viewChanged);
  renderCurrentView({ isPoll: false, animate: viewChanged });
}

function resetAuthenticatedSessionState({ loginError = "", loginErrorKey = "" } = {}) {
  authGeneration += 1;
  stopPolling();
  stopRealtimeSession();
  closeRemoteStream();
  closeConvLiveChannel();
  closeEvalJobStream();
  closeLiveRunSubscription();
  closeCommandPalette(false);
  closeShortcutsModal(false);
  dismissAllDialogs();
  clearAllToasts();
  untrapDrawer?.();
  untrapDrawer = null;
  store.navOpen = false;
  setCsrfToken("");
  resetRemoteState();
  resetTrajectoriesState();
  resetEvalsState();
  resetSyncState();
  store.auth = { ...(store.auth || {}), authenticated: false };
  store.overview = null;
  store.clients = [];
  store.allClients = [];
  store.trajectories = [];
  store.lastDataSignature = "";
  store.lastSyncedAt = 0;
  store.pollErrors = [];
  store.loginUsername = "";
  store.loginReveal = false;
  store.loginError = loginError;
  store.loginErrorKey = loginErrorKey;
  pendingLoginLocaleRebuild = false;
  shellMounted = false;
  loginMounted = false;
}

/* ==================== Login Gate (Persistent Card + Smooth Height) ==================== */
function renderLogin(focusTarget = null, opts = {}) {
  shellMounted = false;
  if (!loginMounted || !appEl.querySelector("#df-login-card")) {
    mountLoginShell(opts);
  }
  updateLoginFields(focusTarget, false, opts);
}

function mountLoginShell(opts = {}) {
  loginMounted = true;
  const auth = store.auth || {};
  const supportsPassword = auth.supportsPassword !== false;
  const supportsToken = auth.supportsToken !== false;
  if (!supportsPassword && supportsToken) store.loginMode = "token";
  else if (supportsPassword && !supportsToken) store.loginMode = "password";

  const themeAria = store.theme === "dark" ? t("theme.switchToLight") : t("theme.switchToDark");
  const langAria = getLocale() === "zh-CN" ? t("a11y.switchLangToEn") : t("a11y.switchLangToZh");

  appEl.innerHTML = `
    <main class="df-login-wrap">
      <div class="df-login-utils">
        <button type="button" class="df-btn df-btn-ghost df-btn-sm" id="df-login-theme" data-theme-toggle aria-label="${esc(themeAria)}" title="${esc(themeAria)}">
          <span data-theme-icon>${store.theme === "dark" ? icon("sun") : icon("moon")}</span>
          <span data-theme-label>${esc(store.theme === "dark" ? t("theme.light") : t("theme.dark"))}</span>
        </button>
        <button type="button" class="df-btn df-btn-ghost df-btn-sm" id="df-login-lang" aria-label="${esc(langAria)}" title="${esc(langAria)}">
          ${icon("globe")}
          <span>${getLocale() === "zh-CN" ? "EN" : "中文"}</span>
        </button>
      </div>

      <form class="df-login-card ${opts.skipEnterAnim ? "" : "is-entering"}" id="df-login-card" novalidate>
        <div class="df-login-head">
          ${logoHref ? `<img class="df-login-logo" src="${esc(logoHref)}" alt="DuoFlow Admin">` : ""}
          <div>
            <h1 class="df-login-title">${esc(t("app.title"))}</h1>
            <p class="df-login-sub">${esc(t("app.subtitle"))}</p>
          </div>
        </div>

        ${
          supportsPassword && supportsToken
            ? `<div class="df-segmented" id="df-login-segmented" role="tablist" aria-label="${esc(t("login.submit"))}" data-mode="${esc(store.loginMode)}">
                <div class="df-segmented-thumb"></div>
                <button type="button" role="tab" aria-selected="${store.loginMode === "password"}" class="${store.loginMode === "password" ? "is-active" : ""}" data-login-mode="password">${esc(t("login.passwordTab"))}</button>
                <button type="button" role="tab" aria-selected="${store.loginMode === "token"}" class="${store.loginMode === "token" ? "is-active" : ""}" data-login-mode="token">${esc(t("login.tokenTab"))}</button>
              </div>`
            : ""
        }

        <div class="df-collapse" id="df-login-error-wrap" inert>
          <div class="df-collapse-inner" id="df-login-error-slot"></div>
        </div>
        <div class="df-login-fields-wrap" id="df-login-fields"></div>

        <button type="submit" class="df-btn df-btn-primary df-btn-block" id="df-login-submit" style="margin-top:6px">
          ${esc(t("login.submit"))}
        </button>
        <div class="muted" style="font-size:11.5px;margin-top:14px;text-align:center;text-wrap:balance">
          ${esc(t("login.hint"))}
        </div>
      </form>
    </main>
  `;

  const cardEl = appEl.querySelector("#df-login-card");
  cardEl?.addEventListener(
    "animationend",
    () => {
      cardEl.classList.remove("is-entering");
    },
    { once: true },
  );

  appEl.querySelector("#df-login-theme")?.addEventListener("click", () => {
    applyTheme(store.theme === "dark" ? "light" : "dark", true);
  });

  appEl.querySelector("#df-login-lang")?.addEventListener("click", () => {
    if (store.loginBusy) return;
    setLocale(getLocale() === "zh-CN" ? "en" : "zh-CN");
    rebuildLoginForLocale(true);
  });

  appEl.querySelectorAll("[data-login-mode]").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (store.loginBusy) return;
      const nextMode = btn.getAttribute("data-login-mode");
      if (store.loginMode === nextMode) return;
      store.loginMode = nextMode;
      store.loginError = "";
      store.loginErrorKey = "";
      store.loginReveal = false;
      updateLoginFields("auto", true);
    });
  });

  cardEl?.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (store.loginBusy) return;
    const form = new FormData(e.currentTarget);
    let payload;
    if (store.loginMode === "token") {
      const tokenVal = String(form.get("token") || "").trim();
      if (!tokenVal) {
        triggerLoginError(t("login.emptyToken"), "token", "login.emptyToken");
        return;
      }
      payload = { mode: "token", token: tokenVal };
    } else {
      const usernameVal = String(form.get("username") || "").trim();
      const passwordVal = String(form.get("password") || "");
      store.loginUsername = usernameVal;
      if (!usernameVal || !passwordVal.trim()) {
        triggerLoginError(
          t("login.emptyCreds"),
          usernameVal ? "password" : "username",
          "login.emptyCreds",
        );
        return;
      }
      payload = { mode: "password", username: usernameVal, password: passwordVal };
    }

    store.loginBusy = true;
    store.loginError = "";
    store.loginErrorKey = "";
    updateLoginSubmitState();
    try {
      const res = await api.login(payload);
      authGeneration += 1;
      resetRemoteState();
      resetTrajectoriesState();
      resetSyncState();
      resetEvalsState();
      store.auth = res;
      store.loginBusy = false;
      pendingLoginLocaleRebuild = false;
      loginMounted = false;
      setCsrfToken(res.csrfToken || "");
      const initialRoute = parseHashRoute();
      store.traceId = initialRoute.taskScope?.task || "";
      store.view = initialRoute.view;
      if (store.view === "tasks") selectTaskScope(initialRoute.taskScope);
      if (initialRoute.clientId) selectRemoteClient(initialRoute.clientId);
      if (initialRoute.view === "remote" && initialRoute.convId) {
        selectRemoteConversation(initialRoute.convId, "", { focusPrompt: false });
      }
      if (initialRoute.view === "trajectories") {
        selectTrajectoryId(initialRoute.trajectoryId || null);
        if (initialRoute.filters) setTrajectoryFilters(initialRoute.filters);
      }
      if (initialRoute.view === "evals" && initialRoute.evalRoute) {
        setEvalRouteState(initialRoute.evalRoute);
      }
      syncHashFromState(true);
      startRealtimeSession();
      startPolling();
      await refreshLiveData(false);
    } catch (err) {
      store.loginBusy = false;
      const errKey = err.i18nKey || "";
      const errMsg = errKey ? t(errKey) : err.message || t("login.signInFailed");
      if (pendingLoginLocaleRebuild) {
        pendingLoginLocaleRebuild = false;
        store.loginError = errMsg;
        store.loginErrorKey = errKey;
        rebuildLoginForLocale(false);
      }
      triggerLoginError(errMsg, store.loginMode === "token" ? "token" : "password", errKey);
    }
  });
}

function triggerLoginError(message, focusField, errorKey = "") {
  store.loginError = message;
  store.loginErrorKey = errorKey;
  // Preserve typed password & eye-reveal state — do NOT wipe inputs!
  updateLoginSubmitState();
  const card = appEl.querySelector("#df-login-card");
  if (card) {
    card.classList.remove("is-entering", "is-shaking");
    void card.offsetWidth;
    card.classList.add("is-shaking");
    card.addEventListener(
      "animationend",
      () => {
        card.classList.remove("is-shaking");
      },
      { once: true },
    );
  }
  const target =
    focusField === "username"
      ? appEl.querySelector("#df-login-user")
      : focusField === "token"
        ? appEl.querySelector("#df-login-token")
        : appEl.querySelector("#df-login-pass");
  if (target) {
    target.focus();
    target.select();
  }
}

function updateLoginSubmitState() {
  const submitBtn = appEl.querySelector("#df-login-submit");
  if (submitBtn) {
    submitBtn.disabled = store.loginBusy;
    submitBtn.innerHTML = store.loginBusy
      ? `<span class="df-inline-spinner" aria-hidden="true"></span><span>${esc(t("login.signingIn"))}</span>`
      : esc(t("login.submit"));
  }
  appEl.querySelectorAll("[data-login-mode], #df-login-lang").forEach((btn) => {
    btn.disabled = store.loginBusy;
  });
  const errWrap = appEl.querySelector("#df-login-error-wrap");
  const errSlot = appEl.querySelector("#df-login-error-slot");
  if (errSlot && errWrap) {
    clearTimeout(loginErrorClearTimer);
    if (store.loginError) {
      errSlot.innerHTML = `<div class="df-alert df-alert-error" role="alert">${icon("alert")}<span style="min-width:0;overflow-wrap:anywhere">${esc(store.loginError)}</span></div>`;
      errWrap.inert = false;
      errWrap.classList.add("is-open");
    } else {
      errWrap.classList.remove("is-open");
      errWrap.inert = true;
      loginErrorClearTimer = setTimeout(() => {
        if (!store.loginError && errSlot.isConnected) errSlot.innerHTML = "";
      }, 210);
    }
  }
}

function updateLoginFields(focusTarget = null, animateHeight = false, opts = {}) {
  const seg = appEl.querySelector("#df-login-segmented");
  if (seg) {
    seg.setAttribute("data-mode", store.loginMode);
    seg.querySelectorAll("[data-login-mode]").forEach((btn) => {
      const active = btn.getAttribute("data-login-mode") === store.loginMode;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-selected", String(active));
    });
  }

  updateLoginSubmitState();

  const fieldsEl = appEl.querySelector("#df-login-fields");
  if (!fieldsEl) return;

  const prevHeight = animateHeight && !prefersReducedMotion() ? fieldsEl.offsetHeight : 0;
  const secretType = store.loginReveal ? "text" : "password";
  const revealLabel = store.loginReveal ? t("login.hideSecret") : t("login.showSecret");

  fieldsEl.innerHTML =
    store.loginMode === "password"
      ? `
        <div class="df-field">
          <label for="df-login-user">${esc(t("login.username"))}</label>
          <input class="df-input" id="df-login-user" name="username" autocomplete="username" placeholder="${esc(t("login.usernamePlaceholder"))}" value="${esc(store.loginUsername)}" required>
        </div>
        <div class="df-field">
          <label for="df-login-pass">${esc(t("login.password"))}</label>
          <div class="df-input-wrap">
            <input class="df-input" id="df-login-pass" name="password" type="${secretType}" autocomplete="current-password" placeholder="${esc(t("login.passwordPlaceholder"))}" required>
            <button type="button" class="df-input-eye" id="df-toggle-secret" aria-pressed="${store.loginReveal}" aria-label="${esc(revealLabel)}" title="${esc(revealLabel)}">
              ${store.loginReveal ? icon("eyeOff") : icon("eye")}
            </button>
          </div>
        </div>`
      : `
        <div class="df-field">
          <label for="df-login-token">${esc(t("login.token"))}</label>
          <div class="df-input-wrap">
            <input class="df-input mono" id="df-login-token" name="token" type="${secretType}" autocomplete="off" placeholder="${esc(t("login.tokenPlaceholder"))}" required>
            <button type="button" class="df-input-eye" id="df-toggle-secret" aria-pressed="${store.loginReveal}" aria-label="${esc(revealLabel)}" title="${esc(revealLabel)}">
              ${store.loginReveal ? icon("eyeOff") : icon("eye")}
            </button>
          </div>
        </div>`;

  if (typeof opts.preservedSecret === "string" && opts.preservedSecret) {
    const secretEl =
      fieldsEl.querySelector("#df-login-pass") || fieldsEl.querySelector("#df-login-token");
    if (secretEl) secretEl.value = opts.preservedSecret;
  }

  if (prevHeight > 0 && typeof fieldsEl.animate === "function") {
    if (loginFieldsAnim) {
      loginFieldsAnim.cancel();
      loginFieldsAnim = null;
    }
    const nextHeight = fieldsEl.offsetHeight;
    fieldsEl.style.overflow = "hidden";
    const anim = fieldsEl.animate(
      [
        { height: `${prevHeight}px`, opacity: 0.65 },
        { height: `${nextHeight}px`, opacity: 1 },
      ],
      { duration: 180, easing: "cubic-bezier(0.16, 1, 0.3, 1)" },
    );
    loginFieldsAnim = anim;
    anim.onfinish = () => {
      if (loginFieldsAnim !== anim) return;
      loginFieldsAnim = null;
      fieldsEl.style.overflow = "";
    };
  }

  fieldsEl.querySelector("#df-login-user")?.addEventListener("input", (e) => {
    store.loginUsername = e.target.value;
  });

  fieldsEl.querySelector("#df-toggle-secret")?.addEventListener("click", (e) => {
    store.loginReveal = !store.loginReveal;
    const input =
      fieldsEl.querySelector("#df-login-pass") || fieldsEl.querySelector("#df-login-token");
    const btn = fieldsEl.querySelector("#df-toggle-secret");
    if (input) input.type = store.loginReveal ? "text" : "password";
    if (btn) {
      btn.innerHTML = store.loginReveal ? icon("eyeOff") : icon("eye");
      const nextLabel = store.loginReveal ? t("login.hideSecret") : t("login.showSecret");
      btn.setAttribute("aria-pressed", String(store.loginReveal));
      btn.setAttribute("aria-label", nextLabel);
      btn.setAttribute("title", nextLabel);
    }
    // Only return focus to input on pointer click (e.detail > 0), preserving keyboard focus on toggle
    if (e.detail > 0) input?.focus();
  });

  if (focusTarget === "username") {
    fieldsEl.querySelector("#df-login-user")?.focus();
  } else if (focusTarget === "password") {
    fieldsEl.querySelector("#df-login-pass")?.focus();
  } else if (focusTarget === "token") {
    fieldsEl.querySelector("#df-login-token")?.focus();
  } else if (focusTarget === "auto") {
    const el =
      store.loginMode === "token"
        ? fieldsEl.querySelector("#df-login-token")
        : store.loginUsername
          ? fieldsEl.querySelector("#df-login-pass")
          : fieldsEl.querySelector("#df-login-user");
    el?.focus();
  }
}

/* ==================== Persistent Authenticated Shell ==================== */
function viewTitle(view) {
  if (["tasks", "agents", "collaboration", "access"].includes(view)) return t("nav." + view);
  if (view === "remote") return t("nav.remote");
  if (view === "trajectories") return t("nav.trajectories");
  if (view === "evals") return t("nav.evals");
  if (view === "sync") return t("nav.sync");
  return t("nav.overview");
}

function positionNavIndicator(animate = true) {
  const nav = document.getElementById("df-nav");
  const indicator = document.getElementById("df-nav-indicator");
  const active = nav?.querySelector(".df-nav-item.is-active");
  if (!nav || !indicator || !active) return;
  const top = active.offsetTop + 6;
  const height = Math.max(12, active.offsetHeight - 12);
  if (!animate || prefersReducedMotion()) {
    indicator.style.transition = "none";
  } else {
    indicator.style.transition = "";
  }
  indicator.style.opacity = "1";
  indicator.style.height = `${height}px`;
  indicator.style.transform = `translateY(${top}px)`;
  if (!animate) {
    void indicator.offsetWidth;
    indicator.style.transition = "";
  }
}

function mountShell({ animateView = true, preserveScroll = false, focusId = "" } = {}) {
  const prevScroll = preserveScroll ? document.getElementById("df-view-root")?.scrollTop || 0 : 0;
  closeCommandPalette(false);
  closeShortcutsModal(false);
  dismissAllDialogs();
  untrapDrawer?.();
  untrapDrawer = null;
  loginMounted = false;
  shellMounted = true;
  const user = store.auth?.user || { username: "admin" };
  const initial = (user.username || "A").slice(0, 1).toUpperCase();
  const ver = store.overview?.server?.version || store.auth?.serverVersion || "";
  const roleLabel = store.auth?.multiUser ? t("role.tenantAdmin") : t("role.operator");
  const brandTitle = ver ? `DuoFlow Admin v${ver}` : "DuoFlow Admin";
  const sidebarToggleLabel = store.sidebarCollapsed
    ? t("nav.expandSidebar")
    : t("nav.collapseSidebar");
  const themeAria = store.theme === "dark" ? t("theme.switchToLight") : t("theme.switchToDark");
  const langAria = getLocale() === "zh-CN" ? t("a11y.switchLangToEn") : t("a11y.switchLangToZh");
  const isMobileDrawerOpen = store.navOpen && window.innerWidth <= 960;

  appEl.innerHTML = `
    <div class="df-shell ${store.sidebarCollapsed ? "is-sidebar-collapsed" : ""}" id="df-shell">
      <a class="df-skip-link" href="#df-view-root">${esc(t("a11y.skipToContent"))}</a>
      <div class="df-nav-backdrop ${store.navOpen ? "is-open" : ""}" id="df-nav-backdrop"></div>
      <aside class="df-sidebar ${store.navOpen ? "is-open" : ""}" id="df-sidebar" ${isMobileDrawerOpen ? 'role="dialog" aria-modal="true"' : ""} aria-label="${esc(t("a11y.primaryNav"))}">
        <div class="df-brand-bar" title="${esc(brandTitle)}">
          ${logoHref ? `<img src="${esc(logoHref)}" alt="DuoFlow Admin">` : ""}
          <span class="df-brand-name">DuoFlow</span>
          <span class="df-brand-role">Admin</span>
          ${ver ? `<span class="df-ver-tag">v${esc(ver)}</span>` : ""}
          <button type="button" class="df-btn df-btn-ghost df-btn-sm df-btn-icon df-drawer-close" id="df-drawer-close" aria-label="${esc(t("nav.closeMenu"))}" title="${esc(t("nav.closeMenu"))}">
            ${icon("close")}
          </button>
        </div>

        <button type="button" class="df-cmd-trigger" id="df-open-cmd" aria-label="${esc(t("nav.search"))} (${esc(CMD_SHORTCUT_LABEL)})" title="${esc(t("nav.search"))} (${esc(CMD_SHORTCUT_LABEL)})">
          ${icon("search")}
          <span class="truncate">${esc(t("nav.search"))}</span>
          <span class="df-kbd df-desktop-hint">${esc(CMD_SHORTCUT_LABEL)}</span>
        </button>

        <nav class="df-nav" id="df-nav">
          <span class="df-nav-indicator" id="df-nav-indicator" aria-hidden="true"></span>
          <div class="df-nav-section">${esc(t("nav.workspace"))}</div>
          <button type="button" class="df-nav-item ${store.view === "overview" ? "is-active" : ""}" ${store.view === "overview" ? 'aria-current="page"' : ""} data-nav="overview" aria-label="${esc(t("nav.overview"))}" title="${esc(t("nav.overview"))}">
            ${icon("overview")}
            <span>${esc(t("nav.overview"))}</span>
          </button>
          ${["tasks", "agents", "collaboration", "access"].map((view) => `<button type="button" class="df-nav-item ${store.view === view ? "is-active" : ""}" ${store.view === view ? 'aria-current="page"' : ""} data-nav="${view}" aria-label="${esc(t("nav." + view))}" title="${esc(t("nav." + view))}">${icon(view)}<span>${esc(t("nav." + view))}</span></button>`).join("")}
          <button type="button" class="df-nav-item ${store.view === "remote" ? "is-active" : ""}" ${store.view === "remote" ? 'aria-current="page"' : ""} data-nav="remote" aria-label="${esc(t("nav.remote"))}" title="${esc(t("nav.remote"))}">
            ${icon("remote")}
            <span>${esc(t("nav.remote"))}</span>
            <span class="df-nav-badge" id="df-badge-remote">0</span>
          </button>
          <button type="button" class="df-nav-item ${store.view === "trajectories" ? "is-active" : ""}" ${store.view === "trajectories" ? 'aria-current="page"' : ""} data-nav="trajectories" aria-label="${esc(t("nav.trajectories"))}" title="${esc(t("nav.trajectories"))}">
            ${icon("trajectories")}
            <span>${esc(t("nav.trajectories"))}</span>
            <span class="df-nav-badge" id="df-badge-traj">0</span>
          </button>
          <button type="button" class="df-nav-item ${store.view === "evals" ? "is-active" : ""}" ${store.view === "evals" ? 'aria-current="page"' : ""} data-nav="evals" aria-label="${esc(t("nav.evals"))}" title="${esc(t("nav.evals"))}">
            ${icon("evals")}
            <span>${esc(t("nav.evals"))}</span>
            <span class="df-nav-badge" id="df-badge-evals">0</span>
          </button>
          <button type="button" class="df-nav-item ${store.view === "sync" ? "is-active" : ""}" ${store.view === "sync" ? 'aria-current="page"' : ""} data-nav="sync" aria-label="${esc(t("nav.sync"))}" title="${esc(t("nav.sync"))}">
            ${icon("sync")}
            <span>${esc(t("nav.sync"))}</span>
          </button>

          <div class="df-nav-section">${esc(t("nav.resources"))}</div>
          <a class="df-nav-item" href="${esc(DOCS_URL)}" target="_blank" rel="noopener" aria-label="${esc(t("nav.apiDocs"))}" title="${esc(t("nav.apiDocs"))}">
            ${icon("docs")}
            <span>${esc(t("nav.apiDocs"))}</span>
            <span class="df-nav-ext" aria-hidden="true">${icon("externalLink")}</span>
          </a>
        </nav>

        <div class="df-sidebar-footer">
          <div class="df-user-row" title="${esc(`${user.username} · ${roleLabel}`)}">
            <div class="df-avatar">${esc(initial)}</div>
            <div class="df-user-meta">
              <div class="df-user-name truncate" title="${esc(user.username)}">${esc(user.username)}</div>
              <div class="df-user-role">${esc(roleLabel)}</div>
            </div>
            ${
              store.auth?.authRequired
                ? `<button type="button" class="df-btn df-btn-ghost df-btn-sm df-btn-icon" id="df-logout" aria-label="${esc(t("nav.logout"))}" title="${esc(t("nav.logout"))}">${icon("logout")}</button>`
                : ""
            }
          </div>
          <div class="df-footer-actions">
            <button type="button" class="df-btn df-btn-sm" id="df-toggle-theme" data-theme-toggle aria-label="${esc(themeAria)}" title="${esc(themeAria)}">
              <span data-theme-icon>${store.theme === "dark" ? icon("sun") : icon("moon")}</span>
              <span data-theme-label>${esc(store.theme === "dark" ? t("theme.light") : t("theme.dark"))}</span>
            </button>
            <button type="button" class="df-btn df-btn-sm" id="df-toggle-lang" aria-label="${esc(langAria)}" title="${esc(langAria)}">
              <span class="df-lang-full">${getLocale() === "zh-CN" ? "EN" : "中文"}</span>
              <span class="df-lang-short" aria-hidden="true">${getLocale() === "zh-CN" ? "EN" : "中"}</span>
            </button>
            <button type="button" class="df-btn df-btn-ghost df-btn-sm df-btn-icon df-desktop-hint" id="df-open-shortcuts" aria-label="${esc(t("nav.shortcuts"))}" title="${esc(t("nav.shortcuts"))} (?)">
              ${icon("keyboard")}
            </button>
          </div>
        </div>
      </aside>

      <div class="df-main" id="df-main">
        <header class="df-topbar">
          <button type="button" class="df-btn df-btn-ghost df-btn-sm df-btn-icon df-menu-btn" id="df-menu-btn" aria-label="${esc(t("nav.openMenu"))}" aria-controls="df-sidebar" aria-expanded="${String(store.navOpen)}" title="${esc(t("nav.openMenu"))}">
            ${icon("menu")}
          </button>
          <button type="button" class="df-btn df-btn-ghost df-btn-sm df-btn-icon df-sidebar-toggle" id="df-sidebar-toggle" aria-label="${esc(sidebarToggleLabel)}" aria-controls="df-sidebar" aria-expanded="${String(!store.sidebarCollapsed)}" title="${esc(sidebarToggleLabel)} ([)">
            ${store.sidebarCollapsed ? icon("panelLeftOpen") : icon("panelLeftClose")}
          </button>
          <div class="df-page-heading">
            <span class="df-page-icon" id="df-page-icon" aria-hidden="true">${icon(store.view)}</span>
            <h1 class="df-page-title" id="df-page-title">${esc(viewTitle(store.view))}</h1>
          </div>
          <div class="df-topbar-right">
            <button type="button" class="df-sync-meta" id="df-sync-meta" title="${esc(t("common.refresh"))}" hidden></button>
            <button type="button" class="df-live-pill" id="df-live-pill" aria-label="0 ${esc(t("common.online"))}" title="${esc(t("nav.remote"))}">
              <span class="df-live-dot is-off" id="df-live-dot"></span>
              <span class="df-live-icon" aria-hidden="true">${icon("remote")}</span>
              <span id="df-live-count">0</span>
              <span class="df-live-word">${esc(t("common.online"))}</span>
            </button>
            <button type="button" class="df-btn df-btn-sm" id="df-refresh-btn">
              ${icon("refresh")}
              <span>${esc(t("common.refresh"))}</span>
            </button>
          </div>
        </header>
        <div id="df-global-alert-slot"></div>
        <main class="df-content" id="df-view-root" tabindex="-1"></main>
      </div>

      <div id="df-modal-root"></div>
      <div class="df-chord-pill" id="df-chord-pill" role="status" aria-live="polite"></div>
    </div>
  `;

  if (isMobileDrawerOpen) {
    const mainEl = document.getElementById("df-main");
    if (mainEl) mainEl.inert = true;
    const sidebar = document.getElementById("df-sidebar");
    if (sidebar) untrapDrawer = bindModalFocusTrap(sidebar, () => setNavOpen(false));
  }

  bindShellEvents();
  patchShellBadges();
  patchSyncFreshness();
  positionNavIndicator(false);
  renderCurrentView({ isPoll: false, animate: animateView });
  if (preserveScroll) {
    const viewRoot = document.getElementById("df-view-root");
    if (viewRoot) viewRoot.scrollTop = prevScroll;
  }
  if (focusId) {
    document.getElementById(focusId)?.focus();
  }
}

function bindShellEvents() {
  appEl.querySelector("#df-menu-btn")?.addEventListener("click", () => {
    setNavOpen(!store.navOpen);
  });
  appEl.querySelector("#df-sidebar-toggle")?.addEventListener("click", () => {
    setSidebarCollapsed(!store.sidebarCollapsed);
  });
  appEl.querySelector("#df-drawer-close")?.addEventListener("click", () => setNavOpen(false));
  appEl.querySelector("#df-nav-backdrop")?.addEventListener("click", () => setNavOpen(false));

  appEl.querySelectorAll("[data-nav]").forEach((btn) => {
    btn.addEventListener("click", () => navigate(btn.getAttribute("data-nav")));
  });

  appEl.querySelector("#df-live-pill")?.addEventListener("click", () => navigate("remote"));
  appEl.querySelector("#df-sync-meta")?.addEventListener("click", () => void refreshLiveData(true));

  appEl.querySelector("#df-open-cmd")?.addEventListener("click", () => {
    setNavOpen(false);
    openCommandPalette();
  });

  appEl.querySelector("#df-open-shortcuts")?.addEventListener("click", () => {
    openShortcutsModal();
  });

  appEl.querySelector("#df-refresh-btn")?.addEventListener("click", () => {
    void refreshLiveData(true);
    if (store.view === "sync") void loadSyncData(undefined, { force: true });
    if (store.view === "evals") {
      const root = document.getElementById("df-view-root");
      if (root)
        void refreshEvalsView(root, {
          navigate,
          refreshSilently: () => refreshLiveData(false),
          onEvalRouteChange: (push = false) => syncHashFromState(!push),
        });
    }
  });

  appEl.querySelector("#df-toggle-theme")?.addEventListener("click", () => {
    applyTheme(store.theme === "dark" ? "light" : "dark", true);
  });

  appEl.querySelector("#df-toggle-lang")?.addEventListener("click", () => {
    setLocale(getLocale() === "zh-CN" ? "en" : "zh-CN");
    mountShell({ animateView: false, preserveScroll: true, focusId: "df-toggle-lang" });
  });

  appEl.querySelector("#df-logout")?.addEventListener("click", async (e) => {
    const btn = e.currentTarget;
    if (btn.disabled) return;
    setButtonBusy(btn, true);
    authGeneration += 1;
    stopPolling();
    stopRealtimeSession();
    closeRemoteStream();
    closeEvalJobStream();
    closeLiveRunSubscription();
    try {
      await api.logout();
    } catch {
      // ignore network error on logout; still clear local session state
    }
    resetAuthenticatedSessionState();
    renderLogin("auto");
  });
}

function patchShellNavState(animate = true) {
  appEl.querySelectorAll("[data-nav]").forEach((btn) => {
    const active = btn.getAttribute("data-nav") === store.view;
    btn.classList.toggle("is-active", active);
    if (active) btn.setAttribute("aria-current", "page");
    else btn.removeAttribute("aria-current");
  });
  const titleEl = document.getElementById("df-page-title");
  if (titleEl) titleEl.textContent = viewTitle(store.view);
  const iconEl = document.getElementById("df-page-icon");
  if (iconEl) {
    iconEl.innerHTML = icon(store.view);
    if (animate && !prefersReducedMotion()) {
      iconEl.classList.remove("is-pop");
      void iconEl.offsetWidth;
      iconEl.classList.add("is-pop");
    }
  }
  positionNavIndicator(animate);
}

function patchShellBadges() {
  const onlineCount = store.clients.filter((c) => c.online).length;
  const totalCount = store.clients.length;
  const trajTotal = store.overview?.trajectories?.total ?? store.trajectories.length;

  const remoteBadge = document.getElementById("df-badge-remote");
  const remoteCountText =
    totalCount > 0 && onlineCount !== totalCount
      ? `${onlineCount}/${totalCount}`
      : String(onlineCount);
  if (remoteBadge) {
    remoteBadge.textContent = remoteCountText;
    remoteBadge.className = `df-nav-badge ${onlineCount > 0 ? "is-live" : ""}`;
  }
  const remoteNavBtn = document.querySelector('[data-nav="remote"]');
  if (remoteNavBtn) {
    remoteNavBtn.setAttribute("title", `${t("nav.remote")} (${remoteCountText})`);
  }
  const trajBadge = document.getElementById("df-badge-traj");
  const activeLiveCount = store.liveRuns.filter((r) => r.status === "running").length;
  if (trajBadge) {
    trajBadge.textContent = String(trajTotal);
    trajBadge.className = `df-nav-badge ${activeLiveCount > 0 ? "is-live" : ""}`;
  }
  const trajNavBtn = document.querySelector('[data-nav="trajectories"]');
  if (trajNavBtn) {
    trajNavBtn.setAttribute(
      "title",
      activeLiveCount > 0
        ? `${t("nav.trajectories")} (${trajTotal} · ${activeLiveCount} ${t("traj.runningPill")})`
        : `${t("nav.trajectories")} (${trajTotal})`,
    );
  }
  const evalsTotal = store.overview?.evals?.totalRuns ?? 0;
  const evalsBadge = document.getElementById("df-badge-evals");
  if (evalsBadge) {
    evalsBadge.textContent = String(evalsTotal);
  }
  const evalsNavBtn = document.querySelector('[data-nav="evals"]');
  if (evalsNavBtn) {
    evalsNavBtn.setAttribute("title", `${t("nav.evals")} (${evalsTotal})`);
  }
  const liveDot = document.getElementById("df-live-dot");
  if (liveDot) {
    liveDot.classList.toggle("is-off", onlineCount === 0);
  }
  const liveCount = document.getElementById("df-live-count");
  if (liveCount) {
    liveCount.textContent = totalCount > 0 ? `${onlineCount}/${totalCount}` : "0";
  }
  const livePill = document.getElementById("df-live-pill");
  if (livePill) {
    livePill.setAttribute(
      "aria-label",
      totalCount > 0
        ? `${onlineCount} ${t("common.online")} / ${totalCount}`
        : `0 ${t("common.online")}`,
    );
  }
}

function formatPollError() {
  if (!Array.isArray(store.pollErrors) || store.pollErrors.length === 0) return "";
  const formatted = [
    ...new Set(store.pollErrors.map((e) => formatCapturedError(e)).filter(Boolean)),
  ];
  return formatted.join(" · ");
}

function patchSyncFreshness() {
  const el = document.getElementById("df-sync-meta");
  const alertSlot = document.getElementById("df-global-alert-slot");
  const pollErrText = formatPollError();
  if (el) {
    if (pollErrText) {
      el.hidden = false;
      el.className = "df-sync-meta is-error";
      el.textContent = `${t("common.syncPaused")} · ${t("common.retry")}`;
    } else if (consoleWs.isConnected()) {
      el.hidden = false;
      el.className = "df-sync-meta is-live";
      const rel = store.lastSyncedAt
        ? ` · ${formatRelativeTime(store.lastSyncedAt, getLocale())}`
        : "";
      el.innerHTML = `<span class="df-ws-dot" aria-hidden="true"></span><span>${esc(t("common.wsLive"))}${esc(rel)}</span>`;
    } else if (store.wsStatus === "reconnecting") {
      el.hidden = false;
      el.className = "df-sync-meta";
      el.innerHTML = `<span class="df-ws-dot is-reconnecting" aria-hidden="true"></span><span>${esc(t("common.wsReconnecting"))}</span>`;
    } else if (store.lastSyncedAt) {
      el.hidden = false;
      el.className = "df-sync-meta";
      el.textContent = `${t("common.synced")} ${formatRelativeTime(store.lastSyncedAt, getLocale())}`;
    } else {
      el.hidden = true;
    }
  }
  if (alertSlot) {
    if (pollErrText) {
      alertSlot.innerHTML = `<div class="df-global-alert">${renderErrorBanner({
        message: `${t("error.loadFailed")}: ${pollErrText}`,
        retryId: "df-global-retry",
      })}</div>`;
      alertSlot
        .querySelector("#df-global-retry")
        ?.addEventListener("click", () => void refreshLiveData(true));
    } else if (alertSlot.innerHTML) {
      alertSlot.innerHTML = "";
    }
  }
}

function buildViewCtx() {
  return {
    get overview() {
      return store.overview;
    },
    get clients() {
      return store.clients;
    },
    get allClients() {
      return store.allClients;
    },
    get trajectories() {
      return store.trajectories;
    },
    get liveRuns() {
      return store.liveRuns;
    },
    get wsStatus() {
      return store.wsStatus;
    },
    consoleWs,
    getClients: () => store.clients,
    navigate,
    refreshAll: () => refreshLiveData(true),
    refreshSilently: () => refreshLiveData(false),
    reloadTrajectories,
    removeTrajectoryLocally: (id) => {
      wsOverviewSeq += 1;
      trajectoryWsTracker.recordDelete(id);
      store.trajectories = store.trajectories.filter((item) => item.id !== id);
      if (store.overview?.trajectories && typeof store.overview.trajectories.total === "number") {
        store.overview.trajectories.total = Math.max(0, store.overview.trajectories.total - 1);
      }
      patchShellBadges();
    },
    updateTrajectoryAnnotationLocally: (id, annotation) => {
      store.trajectories = store.trajectories.map((item) =>
        item.id === id
          ? {
              ...item,
              triageStatus: annotation.triageStatus,
              triageTags: annotation.tags,
              triageNote: annotation.note,
              triageUpdatedAt: annotation.updatedAt,
            }
          : item,
      );
      store.lastDataSignature = computeDataSignature(
        store.overview,
        store.allClients,
        store.trajectories,
      );
    },
    onSelectClient: () => syncHashFromState(true),
    onSelectConv: () => syncHashFromState(true),
    onSelectTrajectory: () => syncHashFromState(true),
    onEvalRouteChange: (push = false) => syncHashFromState(!push),
    onFilterChange: () => syncHashFromState(true),
  };
}

function renderCurrentView({ isPoll = false, animate = false } = {}) {
  const content = document.getElementById("df-view-root");
  if (!content) return;
  content.dataset.view = store.view;

  const ctx = buildViewCtx();

  if (animate) {
    content.classList.remove("df-view-enter");
    void content.offsetWidth;
    content.classList.add("df-view-enter");
    content.addEventListener(
      "animationend",
      () => {
        content.classList.remove("df-view-enter");
      },
      { once: true },
    );
  }

  if (store.view === "overview") renderOverviewView(content, ctx, { isPoll });
  else if (store.view === "tasks") renderTaskCenter(content, ctx, isPoll);
  else if (store.view === "agents") renderAgents(content, ctx, isPoll);
  else if (["access", "collaboration"].includes(store.view))
    void renderCollaboration(content, ctx, store.view, store.traceId, isPoll);
  else if (store.view === "remote") renderRemoteView(content, ctx, { isPoll });
  else if (store.view === "trajectories") renderTrajectoriesView(content, ctx, { isPoll });
  else if (store.view === "evals") renderEvalsView(content, ctx, { isPoll });
  else renderSyncView(content, ctx, { isPoll });
}

/* ==================== Independent Command Palette ==================== */
function buildCommandItems() {
  const items = [
    {
      group: t("cmd.groupNav"),
      iconName: "overview",
      label: t("nav.overview"),
      keys: ["G", "O"],
      run: () => navigate("overview"),
    },
    {
      group: t("cmd.groupNav"),
      iconName: "tasks",
      label: t("nav.tasks"),
      run: () => navigate("tasks"),
    },
    {
      group: t("cmd.groupNav"),
      iconName: "agents",
      label: t("nav.agents"),
      run: () => navigate("agents"),
    },
    {
      group: t("cmd.groupNav"),
      iconName: "collaboration",
      label: t("nav.collaboration"),
      run: () => navigate("collaboration"),
    },
    {
      group: t("cmd.groupNav"),
      iconName: "access",
      label: t("nav.access"),
      run: () => navigate("access"),
    },
    {
      group: t("cmd.groupNav"),
      iconName: "remote",
      label: t("nav.remote"),
      keys: ["G", "R"],
      run: () => navigate("remote"),
    },
    {
      group: t("cmd.groupNav"),
      iconName: "trajectories",
      label: t("nav.trajectories"),
      keys: ["G", "T"],
      run: () => navigate("trajectories"),
    },
    {
      group: t("cmd.groupNav"),
      iconName: "evals",
      label: t("nav.evals"),
      keys: ["G", "E"],
      run: () => navigate("evals"),
    },
    {
      group: t("cmd.groupNav"),
      iconName: "sync",
      label: t("nav.sync"),
      keys: ["G", "S"],
      run: () => navigate("sync"),
    },
    {
      group: t("cmd.groupActions"),
      iconName: "refresh",
      label: t("common.refresh"),
      keys: ["R"],
      restoreFocus: true,
      run: () => {
        void refreshLiveData(true);
        if (store.view === "sync") {
          void loadSyncData(undefined, { force: true });
        }
        if (store.view === "evals") {
          const root = document.getElementById("df-view-root");
          if (root)
            void refreshEvalsView(root, {
              navigate,
              refreshSilently: () => refreshLiveData(false),
              onEvalRouteChange: (push = false) => syncHashFromState(!push),
            });
        }
      },
    },
    {
      group: t("cmd.groupActions"),
      iconName: store.sidebarCollapsed ? "panelLeftOpen" : "panelLeftClose",
      label: store.sidebarCollapsed ? t("nav.expandSidebar") : t("nav.collapseSidebar"),
      keys: ["["],
      restoreFocus: true,
      run: () => setSidebarCollapsed(!store.sidebarCollapsed),
    },
    {
      group: t("cmd.groupActions"),
      iconName: store.theme === "dark" ? "sun" : "moon",
      label: store.theme === "dark" ? t("theme.switchToLight") : t("theme.switchToDark"),
      sub: t("theme.label"),
      restoreFocus: true,
      run: () => applyTheme(store.theme === "dark" ? "light" : "dark", true),
    },
    {
      group: t("cmd.groupActions"),
      iconName: "globe",
      label: getLocale() === "zh-CN" ? "Switch Language to English" : "切换语言为简体中文",
      sub: t("lang.label"),
      run: () => {
        setLocale(getLocale() === "zh-CN" ? "en" : "zh-CN");
        mountShell({ animateView: false, preserveScroll: true });
      },
    },
    {
      group: t("cmd.groupActions"),
      iconName: "keyboard",
      label: t("nav.shortcuts"),
      keys: ["?"],
      keepFocusAnchor: true,
      run: () => openShortcutsModal(),
    },
  ];
  for (const c of store.clients) {
    const subParts = c.online
      ? [t("common.online"), formatTabCount(c.tabs?.length || 0)]
      : [
          t("common.offline"),
          c.trajectoryCount ? `${c.trajectoryCount} ${t("fleet.trajUnit")}` : "",
        ].filter(Boolean);
    items.push({
      group: t("cmd.groupClients"),
      iconName: "remote",
      label: c.clientName || c.clientId,
      sub: subParts.join(" · "),
      searchExtra: `${c.clientId} ${c.extensionVersion || ""} ${c.online ? "online 在线" : "offline 离线"}`,
      run: () => navigate("remote", { clientId: c.clientId }),
    });
  }
  for (const tr of store.trajectories) {
    items.push({
      group: t("cmd.groupTraj"),
      iconName: "trajectories",
      label: tr.title || tr.id,
      sub: formatOutcomeLabel(tr.outcome || ""),
      searchExtra: `${tr.id} ${tr.origin || ""} ${tr.model || ""}`,
      run: () => navigate("trajectories", { trajectoryId: tr.id }),
    });
  }
  return items;
}

function getFilteredCommandItems() {
  const items = buildCommandItems();
  const q = store.cmdQuery.trim().toLowerCase();
  const matched = q
    ? items.filter(
        (item) =>
          item.label.toLowerCase().includes(q) ||
          (item.sub || "").toLowerCase().includes(q) ||
          (item.searchExtra || "").toLowerCase().includes(q),
      )
    : items;
  return matched.slice(0, 24);
}

function openCommandPalette() {
  if (store.cmdOpen) return;
  const handingOff = store.shortcutsOpen;
  if (!handingOff) {
    modalReturnFocus = document.activeElement;
  }
  closeShortcutsModal(false, true);
  cmdSessionId += 1;
  store.cmdOpen = true;
  store.cmdQuery = "";
  store.cmdIndex = 0;

  const modalRoot = document.getElementById("df-modal-root");
  if (!modalRoot) return;
  modalRoot.innerHTML = `
    <div class="df-modal-backdrop" id="df-cmd-backdrop">
      <div class="df-cmd-modal" role="dialog" aria-modal="true" aria-label="${esc(t("a11y.commandPalette"))}">
        <div class="df-cmd-input-row">
          ${icon("search")}
          <input class="df-cmd-input" id="df-cmd-input" role="combobox" aria-autocomplete="list" aria-expanded="true" aria-controls="df-cmd-list" aria-activedescendant="df-cmd-opt-0" aria-label="${esc(t("cmd.placeholder"))}" placeholder="${esc(t("cmd.placeholder"))}" value="">
          <button type="button" class="df-btn df-btn-ghost df-btn-sm df-cmd-esc-btn" id="df-cmd-close" aria-label="${esc(t("common.close"))}">
            <span class="df-kbd df-desktop-hint">ESC</span>
            <span class="df-mobile-only" aria-hidden="true">${icon("close")}</span>
          </button>
        </div>
        <div class="df-cmd-list" id="df-cmd-list" role="listbox" aria-label="${esc(t("a11y.commandsList"))}"></div>
        <div class="df-cmd-footer">
          <span><kbd class="df-kbd">↑</kbd><kbd class="df-kbd">↓</kbd> ${esc(t("cmd.footerNav"))}</span>
          <span><kbd class="df-kbd">↵</kbd> ${esc(t("cmd.footerSelect"))}</span>
          <span><kbd class="df-kbd">ESC</kbd> ${esc(t("cmd.footerClose"))}</span>
        </div>
      </div>
    </div>
  `;

  const backdrop = modalRoot.querySelector("#df-cmd-backdrop");
  const modal = modalRoot.querySelector(".df-cmd-modal");
  const input = modalRoot.querySelector("#df-cmd-input");

  untrapCmd?.();
  untrapCmd = bindModalFocusTrap(modal, () => closeCommandPalette(true));

  backdrop?.addEventListener("click", (e) => {
    if (e.target === backdrop) closeCommandPalette(true);
  });
  modalRoot
    .querySelector("#df-cmd-close")
    ?.addEventListener("click", () => closeCommandPalette(true));

  let composing = false;
  input?.addEventListener("compositionstart", () => {
    composing = true;
  });
  input?.addEventListener("compositionend", (e) => {
    composing = false;
    store.cmdQuery = e.target.value;
    store.cmdIndex = 0;
    renderCommandList();
  });
  input?.addEventListener("input", (e) => {
    if (composing) return;
    store.cmdQuery = e.target.value;
    store.cmdIndex = 0;
    renderCommandList();
  });

  input?.addEventListener("keydown", (e) => {
    const filtered = currentCmdItems;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (filtered.length > 0) {
        store.cmdIndex = (store.cmdIndex + 1) % filtered.length;
        syncCommandActiveItem(true);
      }
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (filtered.length > 0) {
        store.cmdIndex = (store.cmdIndex - 1 + filtered.length) % filtered.length;
        syncCommandActiveItem(true);
      }
    } else if (e.key === "Enter") {
      e.preventDefault();
      const target = filtered[store.cmdIndex];
      if (target) {
        closeCommandPalette(Boolean(target.restoreFocus), Boolean(target.keepFocusAnchor));
        target.run();
      }
    }
  });

  renderCommandList();
  input?.focus();
}

function closeCommandPalette(restoreFocus = true, keepFocusAnchor = false) {
  if (!store.cmdOpen) return;
  const closingSession = cmdSessionId;
  store.cmdOpen = false;
  currentCmdItems = [];
  untrapCmd?.();
  untrapCmd = null;
  const modalRoot = document.getElementById("df-modal-root");
  const backdrop = modalRoot?.querySelector("#df-cmd-backdrop");
  const targetFocus = modalReturnFocus;
  if (!keepFocusAnchor) modalReturnFocus = null;

  let finished = false;
  const finish = () => {
    if (finished || closingSession !== cmdSessionId) return;
    finished = true;
    if (modalRoot && !store.cmdOpen && !store.shortcutsOpen) modalRoot.innerHTML = "";
    if (restoreFocus && !store.shortcutsOpen && targetFocus && document.contains(targetFocus)) {
      targetFocus.focus();
    }
  };
  if (backdrop && !keepFocusAnchor) {
    backdrop.classList.add("is-closing");
    backdrop.addEventListener("animationend", (e) => {
      if (e.target === backdrop) finish();
    });
    setTimeout(finish, 140);
  } else {
    finish();
  }
}

function renderCommandList() {
  const listEl = document.getElementById("df-cmd-list");
  if (!listEl) return;
  const filtered = getFilteredCommandItems();
  currentCmdItems = filtered;
  if (store.cmdIndex >= filtered.length) store.cmdIndex = 0;

  if (filtered.length === 0) {
    listEl.innerHTML = `<div class="df-empty is-compact">${esc(t("cmd.empty"))}</div>`;
    document.getElementById("df-cmd-input")?.removeAttribute("aria-activedescendant");
    return;
  }

  let html = "";
  let currentGroup = "";
  filtered.forEach((it, idx) => {
    if (it.group !== currentGroup) {
      currentGroup = it.group;
      html += `<div class="df-cmd-group" role="presentation">${esc(currentGroup)}</div>`;
    }
    const rightHtml = it.keys
      ? `<span class="df-cmd-keys">${it.keys.map((k) => `<kbd class="df-kbd">${esc(k)}</kbd>`).join("")}</span>`
      : `<span class="muted mono" style="font-size:11px;flex-shrink:0">${esc(it.sub || "")}</span>`;
    html += `
      <button type="button" id="df-cmd-opt-${idx}" tabindex="-1" class="df-cmd-item ${idx === store.cmdIndex ? "is-active" : ""}" role="option" aria-selected="${idx === store.cmdIndex}" data-cmd-idx="${idx}">
        <span class="df-cmd-item-left truncate">
          ${icon(it.iconName)}
          <span class="truncate">${esc(it.label)}</span>
        </span>
        ${rightHtml}
      </button>
    `;
  });
  listEl.innerHTML = html;

  let lastPointerX = -1;
  let lastPointerY = -1;
  listEl.querySelectorAll("[data-cmd-idx]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const idx = Number(btn.getAttribute("data-cmd-idx"));
      const target = currentCmdItems[idx];
      if (target) {
        closeCommandPalette(Boolean(target.restoreFocus), Boolean(target.keepFocusAnchor));
        target.run();
      }
    });
    // Use real pointer movement so keyboard scrollIntoView never fights mouse hover!
    btn.addEventListener("pointermove", (e) => {
      if (e.clientX === lastPointerX && e.clientY === lastPointerY) return;
      lastPointerX = e.clientX;
      lastPointerY = e.clientY;
      const idx = Number(btn.getAttribute("data-cmd-idx"));
      if (idx !== store.cmdIndex) {
        store.cmdIndex = idx;
        syncCommandActiveItem(false);
      }
    });
  });

  syncCommandActiveItem(false);
}

function syncCommandActiveItem(scroll = true) {
  const listEl = document.getElementById("df-cmd-list");
  if (!listEl) return;
  let activeEl = null;
  listEl.querySelectorAll("[data-cmd-idx]").forEach((btn) => {
    const isActive = Number(btn.getAttribute("data-cmd-idx")) === store.cmdIndex;
    btn.classList.toggle("is-active", isActive);
    btn.setAttribute("aria-selected", String(isActive));
    if (isActive) activeEl = btn;
  });
  const input = document.getElementById("df-cmd-input");
  if (input && activeEl) {
    input.setAttribute("aria-activedescendant", activeEl.id);
  }
  if (scroll && activeEl) {
    activeEl.scrollIntoView({ block: "nearest" });
  }
}

/* ==================== Keyboard Shortcuts Modal (?) ==================== */
let untrapShortcuts = null;

function openShortcutsModal() {
  if (store.shortcutsOpen) return;
  const handingOff = store.cmdOpen || Boolean(modalReturnFocus);
  if (!handingOff) {
    modalReturnFocus = document.activeElement;
  }
  closeCommandPalette(false, true);
  shortcutsSessionId += 1;
  store.shortcutsOpen = true;
  const modalRoot = document.getElementById("df-modal-root");
  if (!modalRoot) return;

  const rows = [
    [t("shortcuts.palette"), [CMD_SHORTCUT_LABEL], " "],
    [t("shortcuts.toggleSidebar"), ["["], " "],
    [t("shortcuts.goOverview"), ["G", "O"], " "],
    [t("shortcuts.goRemote"), ["G", "R"], " "],
    [t("shortcuts.goTraj"), ["G", "T"], " "],
    [t("shortcuts.goEvals"), ["G", "E"], " "],
    [t("shortcuts.goSync"), ["G", "S"], " "],
    [t("shortcuts.refresh"), ["R"], " "],
    [t("shortcuts.search"), ["/"], " "],
    [t("shortcuts.jk"), ["J", "K"], " / "],
    [t("shortcuts.help"), ["?"], " "],
  ];

  modalRoot.innerHTML = `
    <div class="df-modal-backdrop" id="df-shortcuts-backdrop">
      <div class="df-dialog-modal" tabindex="-1" role="dialog" aria-modal="true" aria-labelledby="df-sc-title" style="max-width:440px">
        <div class="df-dialog-head">
          <h2 class="df-dialog-title" id="df-sc-title">${esc(t("shortcuts.title"))}</h2>
          <button type="button" class="df-btn df-btn-ghost df-btn-sm df-btn-icon" id="df-sc-close" aria-label="${esc(t("common.close"))}">${icon("close")}</button>
        </div>
        <div class="df-shortcuts-list">
          ${rows
            .map(
              ([label, keys, sep]) => `
            <div class="df-shortcut-row">
              <span>${esc(label)}</span>
              <span class="df-cmd-keys">${keys.map((k) => `<kbd class="df-kbd">${esc(k)}</kbd>`).join(sep === " / " ? '<span class="muted" style="font-size:11px;padding:0 1px">/</span>' : "")}</span>
            </div>`,
            )
            .join("")}
        </div>
      </div>
    </div>
  `;

  const backdrop = modalRoot.querySelector("#df-shortcuts-backdrop");
  const modal = modalRoot.querySelector(".df-dialog-modal");
  untrapShortcuts?.();
  untrapShortcuts = bindModalFocusTrap(modal, () => closeShortcutsModal(true));
  backdrop?.addEventListener("click", (e) => {
    if (e.target === backdrop) closeShortcutsModal(true);
  });
  modalRoot
    .querySelector("#df-sc-close")
    ?.addEventListener("click", () => closeShortcutsModal(true));
  modal?.focus();
}

function closeShortcutsModal(restoreFocus = true, keepFocusAnchor = false) {
  if (!store.shortcutsOpen) return;
  const closingSession = shortcutsSessionId;
  store.shortcutsOpen = false;
  untrapShortcuts?.();
  untrapShortcuts = null;
  const modalRoot = document.getElementById("df-modal-root");
  const backdrop = modalRoot?.querySelector("#df-shortcuts-backdrop");
  const targetFocus = modalReturnFocus;
  if (!keepFocusAnchor) modalReturnFocus = null;

  let finished = false;
  let fallbackTimer = null;
  const finish = () => {
    if (finished || closingSession !== shortcutsSessionId) return;
    finished = true;
    clearTimeout(fallbackTimer);
    if (modalRoot && !store.shortcutsOpen && !store.cmdOpen) modalRoot.innerHTML = "";
    if (
      restoreFocus &&
      !store.cmdOpen &&
      !document.querySelector(".df-cmd-modal, .df-dialog-modal") &&
      targetFocus &&
      document.contains(targetFocus)
    ) {
      targetFocus.focus();
    }
  };
  if (backdrop && !keepFocusAnchor) {
    backdrop.classList.add("is-closing");
    backdrop.addEventListener("animationend", (e) => {
      if (e.target === backdrop) finish();
    });
    fallbackTimer = setTimeout(finish, 140);
  } else {
    finish();
  }
}

/* ==================== Chord Feedback Pill & Global Shortcuts ==================== */
function showChordHint() {
  const pill = document.getElementById("df-chord-pill");
  if (!pill) return;
  pill.innerHTML = `<span>${esc(t("shortcuts.chordPrompt"))}</span> <kbd class="df-kbd">O</kbd> <kbd class="df-kbd">R</kbd> <kbd class="df-kbd">T</kbd> <kbd class="df-kbd">E</kbd> <kbd class="df-kbd">S</kbd>`;
  pill.classList.add("is-visible");
  clearTimeout(chordTimer);
  chordTimer = setTimeout(() => {
    pill.classList.remove("is-visible");
  }, 900);
}

function hideChordHint() {
  clearTimeout(chordTimer);
  document.getElementById("df-chord-pill")?.classList.remove("is-visible");
}

let lastGAt = 0;
window.addEventListener("keydown", (e) => {
  if (!store.auth?.authenticated) return;
  // Never let global shortcuts bleed through active Confirm/Prompt dialogs!
  if (!store.shortcutsOpen && document.querySelector(".df-dialog-modal")) return;

  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
    e.preventDefault();
    if (store.cmdOpen) closeCommandPalette(true);
    else {
      setNavOpen(false);
      openCommandPalette();
    }
    return;
  }

  if (e.key === "Escape") {
    if (store.shortcutsOpen) {
      e.preventDefault();
      closeShortcutsModal(true);
      return;
    }
    if (store.cmdOpen) {
      e.preventDefault();
      closeCommandPalette(true);
      return;
    }
    if (store.navOpen) {
      e.preventDefault();
      setNavOpen(false);
      return;
    }
    if (store.view === "evals" && isEvalDrawerOpen()) {
      e.preventDefault();
      closeEvalDrawer(true);
      return;
    }
  }

  if (store.view === "evals" && isEvalDrawerOpen()) return;

  if (e.ctrlKey || e.metaKey || e.altKey) return;
  const tag = document.activeElement?.tagName;
  if (
    tag === "INPUT" ||
    tag === "TEXTAREA" ||
    tag === "SELECT" ||
    store.cmdOpen ||
    store.shortcutsOpen
  ) {
    return;
  }

  if (e.key === "?") {
    e.preventDefault();
    openShortcutsModal();
    return;
  }

  if (e.key === "[" && window.innerWidth > 960) {
    e.preventDefault();
    setSidebarCollapsed(!store.sidebarCollapsed);
    return;
  }

  const key = e.key.toLowerCase();
  const now = Date.now();
  if (now - lastGAt < 900) {
    lastGAt = 0;
    hideChordHint();
    if (key === "o") {
      e.preventDefault();
      navigate("overview");
      return;
    }
    if (key === "r") {
      e.preventDefault();
      navigate("remote");
      return;
    }
    if (key === "t") {
      e.preventDefault();
      navigate("trajectories");
      return;
    }
    if (key === "e") {
      e.preventDefault();
      navigate("evals");
      return;
    }
    if (key === "s") {
      e.preventDefault();
      navigate("sync");
      return;
    }
  }

  if (key === "g") {
    lastGAt = now;
    showChordHint();
    return;
  }

  if (key === "r") {
    e.preventDefault();
    void refreshLiveData(true);
    if (store.view === "sync") void loadSyncData(undefined, { force: true });
    if (store.view === "evals") {
      const root = document.getElementById("df-view-root");
      if (root)
        void refreshEvalsView(root, {
          navigate,
          refreshSilently: () => refreshLiveData(false),
          onEvalRouteChange: (push = false) => syncHashFromState(!push),
        });
    }
    return;
  }

  if (e.key === "/" && store.view === "trajectories") {
    e.preventDefault();
    focusTrajectorySearch();
    return;
  }

  if (store.view === "trajectories") {
    const listEl = document.getElementById("tr-list-scroll");
    const allowArrows =
      !document.activeElement ||
      document.activeElement === document.body ||
      Boolean(listEl?.contains(document.activeElement));
    if (key === "j" || (e.key === "ArrowDown" && allowArrows)) {
      if (stepTrajectorySelection(1)) e.preventDefault();
    } else if (key === "k" || (e.key === "ArrowUp" && allowArrows)) {
      if (stepTrajectorySelection(-1)) e.preventDefault();
    }
  }
});

const handleAuthExpired = () => {
  const wasAuthenticated = Boolean(store.auth?.authenticated);
  // Idempotent guard: concurrent 401s (e.g. parallel polls or SSE reconcile) must not wipe the expired banner!
  if (!wasAuthenticated && loginMounted) return;
  resetAuthenticatedSessionState({
    loginError: wasAuthenticated ? t("error.sessionExpired") : "",
    loginErrorKey: wasAuthenticated ? "error.sessionExpired" : "",
  });
  renderLogin("auto");
};

setUnauthorizedHandler(handleAuthExpired);
consoleWs.setAuthFailureHandler(handleAuthExpired);

/* ==================== Boot ==================== */
async function boot() {
  if (booting) return;
  booting = true;
  try {
    const me = await api.authMe();
    store.auth = me;
    if (me.authenticated) {
      authGeneration += 1;
      setCsrfToken(me.csrfToken || "");
      const initialRoute = parseHashRoute();
      store.traceId = initialRoute.taskScope?.task || "";
      store.view = initialRoute.view;
      if (store.view === "tasks") selectTaskScope(initialRoute.taskScope);
      if (initialRoute.clientId) selectRemoteClient(initialRoute.clientId);
      if (initialRoute.view === "remote" && initialRoute.convId) {
        selectRemoteConversation(initialRoute.convId, "", { focusPrompt: false });
      }
      if (initialRoute.view === "trajectories") {
        selectTrajectoryId(initialRoute.trajectoryId || null);
        if (initialRoute.filters) setTrajectoryFilters(initialRoute.filters);
      }
      if (initialRoute.view === "evals" && initialRoute.evalRoute) {
        setEvalRouteState(initialRoute.evalRoute);
      }
      syncHashFromState(true);
      startRealtimeSession();
      startPolling();
      await refreshLiveData(false);
    } else {
      renderLogin("auto");
    }
  } catch (err) {
    appEl.innerHTML = `<main class="df-login-wrap"><div class="df-login-card"><div class="df-login-head">${logoHref ? `<img class="df-login-logo" src="${esc(logoHref)}" alt="DuoFlow Admin">` : ""}<div><h1 class="df-login-title">${esc(t("app.title"))}</h1><p class="df-login-sub">${esc(t("app.subtitle"))}</p></div></div><div class="df-alert df-alert-error" role="alert">${icon("alert")}<span style="min-width:0;overflow-wrap:anywhere">${esc(err.message || t("error.bootFailed"))}</span></div><button type="button" class="df-btn df-btn-primary df-btn-block" id="df-boot-retry">${esc(t("common.retry"))}</button></div></main>`;
    const retryBtn = appEl.querySelector("#df-boot-retry");
    retryBtn?.addEventListener("click", () => {
      if (booting || retryBtn.disabled) return;
      setButtonBusy(retryBtn, true, t("common.loading"));
      void boot();
    });
  } finally {
    booting = false;
  }
}

void boot();
