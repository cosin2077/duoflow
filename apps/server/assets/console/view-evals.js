import { api } from "./api.js";
import { getLocale, t } from "./i18n.js";
import {
  bindModalFocusTrap,
  downloadJson,
  esc,
  formatCompactNumber,
  formatNumber,
  formatRelativeTime,
  formatTime,
  icon,
  openConfirmDialog,
  prefersReducedMotion,
  renderEmptyState,
  renderErrorBanner,
  renderLoadingState,
  safeCopy,
  setButtonBusy,
  showToast,
} from "./utils.js";
import { consoleWs } from "./ws-client.js";

const BUILTIN_SUITES = [
  "agent-core-micro",
  "compaction-eval",
  "browser-control-bench",
  "agent-eval-live-stream-live",
];

const evalState = {
  loaded: false,
  loading: false,
  error: "",
  data: null,
  selectedSuite: "",
  activeTab: "scoreboard", // "scoreboard" | "compare" | "matrix" | "jobs"
  modelFilter: "",
  verdictFilter: "",
  selectedRunId: "",
  runDetailCache: new Map(),
  runDetailLoading: false,
  runDetailError: "",
  caseStatusFilter: "all",
  caseSearch: "",
  targetTaskId: "",
  expandedTaskIds: new Set(),
  compareBaseId: "",
  compareHeadId: "",
  compareData: null,
  compareLoading: false,
  compareError: "",
  matrixData: null,
  matrixSuite: "",
  matrixModel: "",
  matrixVerdict: "",
  matrixLoading: false,
  matrixError: "",
  matrixStatusFilter: "all",
  matrixSearch: "",
  matrixBucketFilter: "",
  // Phase 2: Runners & Live Jobs
  runners: [],
  jobs: [],
  activeJobCount: 0,
  selectedJobId: "",
  selectedJobDetail: null,
  jobsLoaded: false,
  jobsLoading: false,
  jobsError: "",
  autoScrollLogs: true,
};

let activeLoadSeq = 0;
let detailLoadSeq = 0;
let compareLoadSeq = 0;
let matrixLoadSeq = 0;
let jobsLoadSeq = 0;
let jobDetailLoadSeq = 0;
let activeContainer = null;
let activeCtx = null;
let untrapDrawer = null;
let drawerReturnFocus = null;
let pendingScrollToCases = false;
let jobStream = null;
let jobStreamId = "";
let jobStreamSessionSeq = 0;
let jobWsUnsub = null;
let jobWsStatusUnsub = null;
let evalsTopicUnsub = null;
let evalsStatusUnsub = null;
let jobsPollTimer = null;
let wsEvalSeq = 0;
const wsRecentJobs = new Map();
const loadedJobDetailIds = new Set();
let inFlightJobDetailId = "";

function closeJobEventSourceOnly() {
  jobStreamSessionSeq += 1;
  if (jobStream) {
    try {
      jobStream.close();
    } catch {
      // ignore
    }
    jobStream = null;
  }
  if (jobWsUnsub) {
    try {
      jobWsUnsub();
    } catch {
      // ignore
    }
    jobWsUnsub = null;
  }
  if (jobWsStatusUnsub) {
    try {
      jobWsStatusUnsub();
    } catch {
      // ignore
    }
    jobWsStatusUnsub = null;
  }
  jobStreamId = "";
}

let jobsPollIntervalMs = 0;

function stopJobsPolling() {
  if (jobsPollTimer) {
    clearInterval(jobsPollTimer);
    jobsPollTimer = null;
  }
  jobsPollIntervalMs = 0;
}

function detachEvalsWs() {
  if (evalsTopicUnsub) {
    try {
      evalsTopicUnsub();
    } catch {
      // ignore
    }
    evalsTopicUnsub = null;
  }
  if (evalsStatusUnsub) {
    try {
      evalsStatusUnsub();
    } catch {
      // ignore
    }
    evalsStatusUnsub = null;
  }
}

function isEvalsViewActive(container) {
  return Boolean(
    container?.isConnected && (!container.dataset?.view || container.dataset.view === "evals"),
  );
}

export function closeEvalJobStream() {
  activeLoadSeq += 1;
  detailLoadSeq += 1;
  compareLoadSeq += 1;
  matrixLoadSeq += 1;
  jobsLoadSeq += 1;
  jobDetailLoadSeq += 1;
  inFlightJobDetailId = "";
  evalState.loading = false;
  evalState.jobsLoading = false;
  closeJobEventSourceOnly();
  stopJobsPolling();
  detachEvalsWs();
}

export function releaseEvalDrawerTrap() {
  untrapDrawer?.();
  untrapDrawer = null;
}

export function resetEvalsState() {
  activeLoadSeq += 1;
  detailLoadSeq += 1;
  compareLoadSeq += 1;
  matrixLoadSeq += 1;
  jobsLoadSeq += 1;
  jobDetailLoadSeq += 1;
  closeEvalJobStream();
  releaseEvalDrawerTrap();
  drawerReturnFocus = null;
  pendingScrollToCases = false;
  evalState.loaded = false;
  evalState.loading = false;
  evalState.error = "";
  evalState.data = null;
  evalState.selectedSuite = "";
  evalState.activeTab = "scoreboard";
  evalState.modelFilter = "";
  evalState.verdictFilter = "";
  evalState.selectedRunId = "";
  evalState.runDetailCache.clear();
  evalState.runDetailLoading = false;
  evalState.runDetailError = "";
  evalState.caseStatusFilter = "all";
  evalState.caseSearch = "";
  evalState.targetTaskId = "";
  evalState.expandedTaskIds.clear();
  evalState.compareBaseId = "";
  evalState.compareHeadId = "";
  evalState.compareData = null;
  evalState.compareLoading = false;
  evalState.compareError = "";
  evalState.matrixData = null;
  evalState.matrixSuite = "";
  evalState.matrixModel = "";
  evalState.matrixVerdict = "";
  evalState.matrixLoading = false;
  evalState.matrixError = "";
  evalState.matrixStatusFilter = "all";
  evalState.matrixSearch = "";
  evalState.matrixBucketFilter = "";
  evalState.runners = [];
  evalState.jobs = [];
  evalState.activeJobCount = 0;
  evalState.selectedJobId = "";
  evalState.selectedJobDetail = null;
  evalState.jobsLoaded = false;
  evalState.jobsLoading = false;
  evalState.jobsError = "";
  evalState.autoScrollLogs = true;
  notifiedTerminalJobIds.clear();
  wsRecentJobs.clear();
  loadedJobDetailIds.clear();
  inFlightJobDetailId = "";
  wsEvalSeq = 0;
}

export function getEvalRouteState() {
  return {
    suite: evalState.selectedSuite,
    tab: evalState.activeTab,
    runId: evalState.selectedRunId,
    jobId: evalState.selectedJobId,
  };
}

export function setEvalRouteState(route = {}) {
  const suiteChanged = typeof route.suite === "string" && route.suite !== evalState.selectedSuite;
  const runChanged = typeof route.runId === "string" && route.runId !== evalState.selectedRunId;
  const jobChanged = typeof route.jobId === "string" && route.jobId !== evalState.selectedJobId;

  if (suiteChanged) {
    detailLoadSeq += 1;
    compareLoadSeq += 1;
    matrixLoadSeq += 1;
    evalState.selectedSuite = route.suite;
    evalState.compareData = null;
    evalState.compareError = "";
    evalState.matrixData = null;
    evalState.matrixError = "";
    evalState.matrixStatusFilter = "all";
    evalState.matrixSearch = "";
    evalState.matrixBucketFilter = "";
  }
  if (["scoreboard", "compare", "matrix", "jobs"].includes(route.tab)) {
    if (route.tab !== "jobs") closeJobEventSourceOnly();
    evalState.activeTab = route.tab;
  }
  if (runChanged) {
    detailLoadSeq += 1;
    evalState.selectedRunId = route.runId;
    evalState.runDetailLoading = false;
    evalState.runDetailError = "";
    evalState.caseStatusFilter = "all";
    evalState.caseSearch = "";
    evalState.targetTaskId = "";
    evalState.expandedTaskIds.clear();
    pendingScrollToCases = false;
    if (!evalState.selectedRunId) {
      releaseEvalDrawerTrap();
      drawerReturnFocus = null;
    }
  }
  if (jobChanged) {
    jobDetailLoadSeq += 1;
    closeJobEventSourceOnly();
    evalState.selectedJobId = route.jobId;
    evalState.selectedJobDetail = null;
  }
}

export function isEvalDrawerOpen() {
  return Boolean(evalState.selectedRunId && document.getElementById("ev-drawer-backdrop"));
}

export function closeEvalDrawer(restoreFocus = true) {
  if (!evalState.selectedRunId) return;
  detailLoadSeq += 1;
  evalState.selectedRunId = "";
  evalState.runDetailLoading = false;
  evalState.runDetailError = "";
  evalState.targetTaskId = "";
  evalState.expandedTaskIds.clear();
  pendingScrollToCases = false;
  releaseEvalDrawerTrap();
  const target = drawerReturnFocus;
  drawerReturnFocus = null;
  activeCtx?.onEvalRouteChange?.(false);
  if (activeContainer) {
    renderDrawerOnly(activeContainer, activeCtx);
    syncSelectedRunHighlight(activeContainer);
  }
  if (restoreFocus && target && document.contains(target)) {
    target.focus();
  }
}

export async function refreshEvalsView(container, ctx) {
  evalState.runDetailCache.clear();
  evalState.compareData = null;
  evalState.matrixData = null;
  await loadEvalsData(container, ctx, { force: true });
}

function fmtPct(rate, digits = 1) {
  if (rate === null || rate === undefined || !Number.isFinite(Number(rate))) return "—";
  return `${(Number(rate) * 100).toFixed(digits)}%`;
}

function fmtDeltaPp(delta) {
  if (delta === null || delta === undefined || !Number.isFinite(Number(delta))) return "—";
  const pp = Number(delta) * 100;
  const sign = pp > 0 ? "+" : "";
  return `${sign}${pp.toFixed(1)} pp`;
}

function fmtSec(sec) {
  if (sec === null || sec === undefined || !Number.isFinite(Number(sec))) return "—";
  const v = Math.max(0, Number(sec));
  if (v < 59.95) return `${v.toFixed(1)}s`;
  const totalSec = Math.round(v);
  const mins = Math.floor(totalSec / 60);
  const rem = totalSec % 60;
  return rem === 0 ? `${mins}m` : `${mins}m ${rem}s`;
}

function fmtDeltaSec(deltaSec) {
  if (deltaSec === null || deltaSec === undefined || !Number.isFinite(Number(deltaSec))) {
    return "—";
  }
  const v = Number(deltaSec);
  if (Math.abs(v) < 0.05) return "0.0s";
  const sign = v > 0 ? "+" : "-";
  const abs = Math.abs(v);
  if (abs < 59.95) return `${sign}${abs.toFixed(1)}s`;
  const totalSec = Math.round(abs);
  const mins = Math.floor(totalSec / 60);
  const rem = totalSec % 60;
  return rem === 0 ? `${sign}${mins}m` : `${sign}${mins}m ${rem}s`;
}

function verdictPillClass(verdict) {
  const v = String(verdict || "").toLowerCase();
  if (v === "ship") return "df-pill-green";
  if (v === "baseline") return "df-pill-accent";
  if (v === "reject") return "df-pill-red";
  if (v === "running") return "df-pill-blue";
  return "";
}

function verdictLabel(verdict) {
  const v = String(verdict || "experiment").toLowerCase();
  if (v === "ship") return t("evals.verdictShip");
  if (v === "baseline") return t("evals.verdictBaseline");
  if (v === "reject") return t("evals.verdictReject");
  if (v === "running") return t("evals.verdictRunning");
  return t("evals.verdictExperiment");
}

function caseStatusPill(status) {
  const s = String(status || "").toLowerCase();
  if (s === "passed")
    return `<span class="df-pill df-pill-green">${esc(t("evals.statusPassed"))}</span>`;
  if (s === "retry_passed")
    return `<span class="df-pill df-pill-teal">${esc(t("evals.statusRetryPassed"))}</span>`;
  if (s === "blocked")
    return `<span class="df-pill df-pill-amber">${esc(t("evals.statusBlocked"))}</span>`;
  if (s === "skipped") return `<span class="df-pill">${esc(t("evals.statusSkipped"))}</span>`;
  return `<span class="df-pill df-pill-red">${esc(t("evals.statusFailed"))}</span>`;
}

function shortRunLabel(run) {
  if (!run) return "—";
  if (run.extensionVersion && run.label && !run.label.includes(run.extensionVersion)) {
    return `v${run.extensionVersion} · ${run.label}`;
  }
  if (run.label) return run.label;
  if (run.extensionVersion) return `v${run.extensionVersion}`;
  return run.runId;
}

function shortVersionTag(run) {
  if (!run) return "—";
  if (run.extensionVersion) return `v${run.extensionVersion}`;
  if (run.label) return run.label;
  if (run.gitSha) return run.gitSha.slice(0, 7);
  return run.runId;
}

function shortAxisLabel(pt) {
  if (pt.extensionVersion) return `v${pt.extensionVersion}`;
  if (pt.label) return pt.label.slice(0, 12);
  if (pt.gitSha) return pt.gitSha.slice(0, 7);
  return pt.runId.slice(0, 10);
}

function primaryRate(summary) {
  if (!summary) return 0;
  return summary.blocked > 0 && summary.reachablePassRate !== null
    ? summary.reachablePassRate
    : summary.passRate;
}

function suiteDisplayName(suite) {
  const map = {
    "webarena-verified": "WebArena-Verified",
    "online-mind2web": "Online-Mind2Web",
    "agent-core-micro": "Agent Core Micro",
    "compaction-eval": "Compaction Eval",
    "browser-control-bench": "Browser Control",
    "agent-eval-live-stream-live": "Live Stream",
  };
  return map[suite] || suite;
}

function dimDisplayName(k) {
  if (k === "bySite") return t("evals.dimBySite");
  if (k === "byType") return t("evals.dimByType");
  if (k === "byLevel") return t("evals.dimByLevel");
  if (k === "byPhase") return t("evals.dimByPhase");
  if (k === "byTier") return t("evals.dimByTier");
  return k;
}

function getSuiteRuns(suite = evalState.selectedSuite) {
  return (evalState.data?.runs || []).filter((r) => r.suite === suite);
}

function findBestRun(suiteRuns) {
  let best = null;
  let bestRate = -1;
  for (const r of suiteRuns) {
    const rate = primaryRate(r.summary);
    if (
      rate > bestRate ||
      (rate === bestRate && best && Number(r.createdAt || 0) > Number(best.createdAt || 0))
    ) {
      best = r;
      bestRate = rate;
    }
  }
  return best;
}

function syncCompareIdsForSuite(suiteRuns) {
  const runsWithCases = suiteRuns.filter((r) => r.hasCases);
  if (!evalState.compareHeadId || !runsWithCases.some((r) => r.runId === evalState.compareHeadId)) {
    evalState.compareHeadId = runsWithCases[0]?.runId || "";
  }
  if (
    !evalState.compareBaseId ||
    evalState.compareBaseId === evalState.compareHeadId ||
    !runsWithCases.some((r) => r.runId === evalState.compareBaseId)
  ) {
    evalState.compareBaseId = runsWithCases[1]?.runId || runsWithCases[0]?.runId || "";
  }
}

export async function loadEvalsData(container, ctx, { force = false } = {}) {
  if (container) activeContainer = container;
  if (ctx) activeCtx = ctx;
  if (evalState.loading && !force) return;
  const seq = ++activeLoadSeq;
  const reqWsEvalSeq = wsEvalSeq;
  evalState.loading = true;
  evalState.error = "";
  if (container && !evalState.loaded) renderEvalsShell(container, ctx);

  try {
    const params = { limit: 300 };
    if (evalState.modelFilter) params.model = evalState.modelFilter;
    if (evalState.verdictFilter) params.verdict = evalState.verdictFilter;
    const [res, jobsResult] = await Promise.all([
      api.listEvalRuns(params),
      api.listEvalJobs({ limit: 100, summaryOnly: true }).catch(() => null),
    ]);
    if (seq !== activeLoadSeq) return;
    evalState.data = res;
    evalState.loaded = true;
    evalState.loading = false;
    if (jobsResult) {
      applyFetchedEvalJobsSnapshot(jobsResult, reqWsEvalSeq);
    }

    const suites = res.suites || [];
    let routeMutated = false;
    if (!evalState.selectedSuite || !suites.some((s) => s.suite === evalState.selectedSuite)) {
      const nextSuite = suites[0]?.suite || "";
      if (nextSuite !== evalState.selectedSuite) {
        evalState.selectedSuite = nextSuite;
        routeMutated = true;
      }
    }

    const suiteRuns = getSuiteRuns(evalState.selectedSuite);
    if (evalState.selectedRunId && !suiteRuns.some((r) => r.runId === evalState.selectedRunId)) {
      evalState.selectedRunId = "";
      evalState.targetTaskId = "";
      evalState.expandedTaskIds.clear();
      routeMutated = true;
    }
    syncCompareIdsForSuite(suiteRuns);
    if (routeMutated) ctx?.onEvalRouteChange?.(false);

    const needDetail =
      Boolean(evalState.selectedRunId) &&
      (force || !evalState.runDetailCache.has(evalState.selectedRunId));
    const needCompare =
      evalState.activeTab === "compare" &&
      Boolean(evalState.compareBaseId && evalState.compareHeadId) &&
      evalState.compareBaseId !== evalState.compareHeadId &&
      suiteRuns.filter((r) => r.hasCases).length >= 2 &&
      (force ||
        !evalState.compareData ||
        evalState.compareData.base?.runId !== evalState.compareBaseId ||
        evalState.compareData.head?.runId !== evalState.compareHeadId);
    const needMatrix =
      evalState.activeTab === "matrix" &&
      Boolean(evalState.selectedSuite) &&
      (force ||
        !evalState.matrixData ||
        evalState.matrixSuite !== evalState.selectedSuite ||
        evalState.matrixModel !== evalState.modelFilter ||
        evalState.matrixVerdict !== evalState.verdictFilter);

    if (needDetail) {
      evalState.runDetailLoading = true;
      evalState.runDetailError = "";
    }
    if (needCompare) {
      evalState.compareLoading = true;
      evalState.compareError = "";
    }
    if (needMatrix) {
      evalState.matrixLoading = true;
      evalState.matrixError = "";
    }

    if (isEvalsViewActive(container)) {
      renderEvalsShell(container, ctx, { preserveDrawer: true });
      syncJobsPolling(container, ctx);
      if (needDetail) {
        void loadRunDetail(evalState.selectedRunId, container, ctx, {
          force,
          skipInitialRender: true,
        });
      }
      if (needCompare) {
        void loadCompareData(container, ctx, { skipInitialRender: true });
      } else if (needMatrix) {
        void loadMatrixData(container, ctx, { force, skipInitialRender: true });
      } else if (evalState.activeTab === "jobs" && evalState.selectedJobId) {
        openJobInspector(evalState.selectedJobId, container, ctx, { skipRouteSync: true });
      }
    }
  } catch (err) {
    if (seq !== activeLoadSeq) return;
    evalState.loading = false;
    evalState.error = err?.message || t("error.loadFailed");
    if (container) renderEvalsShell(container, ctx);
  }
}

async function loadRunDetail(
  runId,
  container,
  ctx,
  { force = false, skipInitialRender = false, focusSelector = "" } = {},
) {
  if (!runId) return;
  const seq = ++detailLoadSeq;
  if (!force && evalState.runDetailCache.has(runId)) {
    evalState.runDetailLoading = false;
    evalState.runDetailError = "";
    renderDrawerOnly(container, ctx, { focusSelector });
    syncSelectedRunHighlight(container);
    return;
  }
  evalState.runDetailLoading = true;
  evalState.runDetailError = "";
  if (!skipInitialRender) {
    renderDrawerOnly(container, ctx, { focusSelector });
    syncSelectedRunHighlight(container);
  }
  try {
    const res = await api.getEvalRun(runId);
    if (seq !== detailLoadSeq || evalState.selectedRunId !== runId) return;
    evalState.runDetailCache.set(runId, res.run);
    evalState.runDetailLoading = false;
    evalState.runDetailError = "";
    renderDrawerOnly(container, ctx, { preserveScroll: false, animate: false, focusSelector });
  } catch (err) {
    if (seq !== detailLoadSeq || evalState.selectedRunId !== runId) return;
    evalState.runDetailLoading = false;
    evalState.runDetailError = err?.message || t("error.loadFailed");
    renderDrawerOnly(container, ctx, { preserveScroll: false, animate: false, focusSelector });
  }
}

async function loadCompareData(container, ctx, { skipInitialRender = false } = {}) {
  const { compareBaseId, compareHeadId } = evalState;
  const seq = ++compareLoadSeq;
  if (!compareBaseId || !compareHeadId || compareBaseId === compareHeadId) {
    evalState.compareData = null;
    evalState.compareLoading = false;
    evalState.compareError = "";
    if (!skipInitialRender) patchCompareBody(container, ctx);
    return;
  }
  evalState.compareLoading = true;
  evalState.compareError = "";
  if (!skipInitialRender) patchCompareBody(container, ctx);
  try {
    const res = await api.compareEvalRuns(compareBaseId, compareHeadId);
    if (
      seq !== compareLoadSeq ||
      evalState.compareBaseId !== compareBaseId ||
      evalState.compareHeadId !== compareHeadId
    ) {
      return;
    }
    evalState.compareData = res;
    evalState.compareLoading = false;
    evalState.compareError = "";
    patchCompareBody(container, ctx);
  } catch (err) {
    if (seq !== compareLoadSeq) return;
    evalState.compareLoading = false;
    evalState.compareError = err?.message || t("error.loadFailed");
    patchCompareBody(container, ctx);
  }
}

async function loadMatrixData(container, ctx, { force = false, skipInitialRender = false } = {}) {
  const suite = evalState.selectedSuite;
  if (!suite) return;
  const seq = ++matrixLoadSeq;
  if (
    !force &&
    evalState.matrixData &&
    evalState.matrixSuite === suite &&
    evalState.matrixModel === evalState.modelFilter &&
    evalState.matrixVerdict === evalState.verdictFilter
  ) {
    evalState.matrixLoading = false;
    evalState.matrixError = "";
    if (!skipInitialRender) renderEvalsShell(container, ctx, { preserveDrawer: true });
    return;
  }
  evalState.matrixLoading = true;
  evalState.matrixError = "";
  evalState.matrixSuite = suite;
  evalState.matrixModel = evalState.modelFilter;
  evalState.matrixVerdict = evalState.verdictFilter;
  if (!skipInitialRender) renderEvalsShell(container, ctx, { preserveDrawer: true });
  try {
    const res = await api.getEvalMatrix(suite, {
      limit: 12,
      ...(evalState.modelFilter ? { model: evalState.modelFilter } : {}),
      ...(evalState.verdictFilter ? { verdict: evalState.verdictFilter } : {}),
    });
    if (seq !== matrixLoadSeq || evalState.selectedSuite !== suite) return;
    evalState.matrixData = res;
    evalState.matrixLoading = false;
    evalState.matrixError = "";
    renderEvalsShell(container, ctx, { preserveDrawer: true });
  } catch (err) {
    if (seq !== matrixLoadSeq || evalState.selectedSuite !== suite) return;
    evalState.matrixLoading = false;
    evalState.matrixError = err?.message || t("error.loadFailed");
    renderEvalsShell(container, ctx, { preserveDrawer: true });
  }
}

function renderTrendChartSvg(suiteOverview, selectedRunId) {
  const pts = suiteOverview?.trend || [];
  if (pts.length === 0) {
    return `<div class="muted" style="padding:24px;text-align:center">${esc(t("common.noData"))}</div>`;
  }
  const hasBlocked = pts.some((p) => (p.blocked || 0) > 0);
  const hasPassAt1 = pts.some((p) => p.passAt1Rate !== null && p.passAt1Rate !== undefined);
  const baselines = suiteOverview.externalBaselines || [];

  const W = 980;
  const H = 250;
  const padL = 48;
  const padR = baselines.length > 0 ? 176 : 36;
  const padT = 24;
  const padB = 42;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const innerPadX = pts.length > 1 ? 32 : 0;
  const spanW = Math.max(1, plotW - innerPadX * 2);

  const xFor = (i) =>
    pts.length === 1 ? padL + plotW / 2 : padL + innerPadX + (i / (pts.length - 1)) * spanW;
  const yFor = (rate) => padT + plotH - Math.max(0, Math.min(1, Number(rate || 0))) * plotH;

  const yTicks = [0, 0.25, 0.5, 0.75, 1];
  const gridLines = yTicks
    .map((tick) => {
      const y = yFor(tick).toFixed(1);
      return `
        <line x1="${padL}" y1="${y}" x2="${padL + plotW}" y2="${y}" class="df-eval-grid-line" />
        <text x="${padL - 8}" y="${(Number(y) + 3.5).toFixed(1)}" text-anchor="end" class="df-eval-axis-text">${Math.round(tick * 100)}%</text>
      `;
    })
    .join("");

  // External baseline reference lines (de-overlap + truncate long names)
  const sortedBaselines = [...baselines]
    .filter((b) => Number.isFinite(b.passRate))
    .sort((a, b) => b.passRate - a.passRate);
  let lastLabelY = -999;
  const baselineLines = sortedBaselines
    .map((b) => {
      const y = yFor(b.passRate);
      const labelY = Math.min(padT + plotH - 2, Math.max(y, lastLabelY + 15));
      lastLabelY = labelY;
      const fullLabel = `${b.name} ${fmtPct(b.passRate)}`;
      const shortName = b.name.length > 18 ? `${b.name.slice(0, 16)}…` : b.name;
      const displayLabel = `${shortName} ${fmtPct(b.passRate)}`;
      return `
        <g>
          <title>${esc(fullLabel)}${b.note ? ` · ${esc(b.note)}` : ""}</title>
          <line x1="${padL}" y1="${y.toFixed(1)}" x2="${padL + plotW}" y2="${y.toFixed(1)}" class="df-eval-ref-line" />
          <text x="${padL + plotW + 8}" y="${(labelY + 3.5).toFixed(1)}" class="df-eval-ref-label">${esc(displayLabel)}</text>
        </g>
      `;
    })
    .join("");

  const primaryCoords = pts.map((p, i) => ({
    x: xFor(i),
    y: yFor(hasBlocked && p.reachablePassRate !== null ? p.reachablePassRate : p.passRate),
    rate: hasBlocked && p.reachablePassRate !== null ? p.reachablePassRate : p.passRate,
    pt: p,
  }));
  const primaryPath = primaryCoords
    .map((c, i) => `${i === 0 ? "M" : "L"}${c.x.toFixed(1)},${c.y.toFixed(1)}`)
    .join(" ");
  const areaPath =
    pts.length > 1
      ? `${primaryPath} L${primaryCoords[primaryCoords.length - 1].x.toFixed(1)},${(padT + plotH).toFixed(1)} L${primaryCoords[0].x.toFixed(1)},${(padT + plotH).toFixed(1)} Z`
      : "";

  const passAt1Coords = hasPassAt1
    ? pts
        .map((p, i) => {
          const r =
            hasBlocked && p.passAt1ReachableRate !== null ? p.passAt1ReachableRate : p.passAt1Rate;
          if (r === null || r === undefined) return null;
          return { x: xFor(i), y: yFor(r), rate: r, primaryY: primaryCoords[i].y, pt: p };
        })
        .filter(Boolean)
    : [];
  const passAt1Path = passAt1Coords
    .map((c, i) => `${i === 0 ? "M" : "L"}${c.x.toFixed(1)},${c.y.toFixed(1)}`)
    .join(" ");

  const labelStep = Math.max(1, Math.ceil(pts.length / 8));
  const minGapToLast = Math.max(1, Math.ceil(labelStep * 0.6));
  const xLabels = primaryCoords
    .map((c, i) => {
      const isLast = i === pts.length - 1;
      if (i !== 0 && !isLast) {
        if (i % labelStep !== 0) return "";
        if (pts.length - 1 - i < minGapToLast) return "";
      }
      return `<text x="${c.x.toFixed(1)}" y="${H - 14}" text-anchor="middle" class="df-eval-axis-text">${esc(shortAxisLabel(c.pt))}</text>`;
    })
    .join("");

  const dots = primaryCoords
    .map((c) => {
      const isSel = c.pt.runId === selectedRunId;
      const blockedNote = c.pt.blocked ? `, ${c.pt.blocked} ${t("evals.blockedShort")}` : "";
      const p1Rate =
        hasBlocked && c.pt.passAt1ReachableRate !== null
          ? c.pt.passAt1ReachableRate
          : c.pt.passAt1Rate;
      const tip = `${shortRunLabel(c.pt)} · ${fmtPct(c.rate)} (${c.pt.passed}/${c.pt.total}${blockedNote})${p1Rate !== null && p1Rate !== undefined ? ` · Pass@1 ${fmtPct(p1Rate)}` : ""}`;
      const valY = Math.max(padT - 6, c.y - 10);
      return `
        <g class="df-eval-point ${isSel ? "is-selected" : ""}" data-chart-run="${esc(c.pt.runId)}" role="button" tabindex="0" aria-label="${esc(tip)}">
          <title>${esc(tip)}</title>
          <circle cx="${c.x.toFixed(1)}" cy="${c.y.toFixed(1)}" r="15" class="df-eval-point-hit" />
          <circle cx="${c.x.toFixed(1)}" cy="${c.y.toFixed(1)}" r="${isSel ? 6 : 4.5}" class="df-eval-dot" />
          <text x="${c.x.toFixed(1)}" y="${valY.toFixed(1)}" text-anchor="middle" class="df-eval-dot-val">${fmtPct(c.rate, 0)}</text>
        </g>
      `;
    })
    .join("");

  const passAt1Dots = passAt1Coords
    .map((c) => {
      const distinct = Math.abs(c.y - c.primaryY) >= 12;
      const labelY = Math.min(padT + plotH - 4, c.y + 14);
      const labelHtml =
        passAt1Coords.length <= 2 && distinct
          ? `<text x="${c.x.toFixed(1)}" y="${labelY.toFixed(1)}" text-anchor="middle" class="df-eval-dot-val-secondary">${fmtPct(c.rate, 0)}</text>`
          : "";
      return `
        <g>
          <circle cx="${c.x.toFixed(1)}" cy="${c.y.toFixed(1)}" r="3.4" class="df-eval-dot-secondary">
            <title>Pass@1 · ${esc(shortRunLabel(c.pt))}: ${fmtPct(c.rate)}</title>
          </circle>
          ${labelHtml}
        </g>
      `;
    })
    .join("");

  return `
    <div class="df-eval-chart-wrap">
      <div class="df-eval-chart-legend">
        <span class="df-eval-legend-item"><i class="df-eval-swatch is-primary"></i>${esc(hasBlocked ? t("evals.reachableRate") : t("evals.passRate"))}</span>
        ${hasPassAt1 ? `<span class="df-eval-legend-item"><i class="df-eval-swatch is-secondary"></i>Pass@1</span>` : ""}
        ${baselines.length > 0 ? `<span class="df-eval-legend-item"><i class="df-eval-swatch is-ref"></i>${esc(t("evals.externalBaselines"))}</span>` : ""}
      </div>
      <div class="df-eval-chart-scroll" id="ev-chart-scroll">
        <svg class="df-eval-svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid meet" role="img" aria-label="${esc(t("evals.trendChartTitle"))}">
          <defs>
            <linearGradient id="df-eval-area-grad" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stop-color="var(--accent)" stop-opacity="0.22" />
              <stop offset="100%" stop-color="var(--accent)" stop-opacity="0.01" />
            </linearGradient>
          </defs>
          ${gridLines}
          ${baselineLines}
          ${areaPath ? `<path d="${areaPath}" fill="url(#df-eval-area-grad)" />` : ""}
          ${pts.length > 1 ? `<path d="${primaryPath}" fill="none" class="df-eval-line-primary" />` : ""}
          ${passAt1Coords.length > 1 ? `<path d="${passAt1Path}" fill="none" class="df-eval-line-secondary" />` : ""}
          ${passAt1Dots}
          ${dots}
          ${xLabels}
        </svg>
      </div>
    </div>
  `;
}

function renderDimensionsGrid(run) {
  const dims = run?.dimensions || {};
  const entries = Object.entries(dims).filter(([, map]) => map && Object.keys(map).length > 0);
  if (entries.length === 0) return "";

  return `
    <div>
      <div class="df-eval-drawer-section-title">
        <span>${esc(t("evals.drawerDimensionsSection"))}</span>
      </div>
      <div class="df-eval-dims-grid">
        ${entries
          .map(([dimKey, statsMap]) => {
            const rows = Object.entries(statsMap).sort((a, b) => {
              const ra = a[1].reachablePassRate ?? a[1].passRate;
              const rb = b[1].reachablePassRate ?? b[1].passRate;
              return rb - ra;
            });
            return `
              <div class="df-card df-card-tight">
                <div class="df-card-header">
                  <div class="df-card-title">
                    <span>${esc(dimDisplayName(dimKey))}</span>
                  </div>
                </div>
                <div class="df-eval-bars">
                  ${rows
                    .map(([name, st]) => {
                      const rate = st.reachablePassRate ?? st.passRate;
                      const pct = Math.round(rate * 100);
                      const tone = rate >= 0.85 ? "is-good" : rate >= 0.65 ? "is-warn" : "is-bad";
                      const blkSuffix = st.blocked
                        ? ` (${st.blocked} ${t("evals.blockedShort")})`
                        : "";
                      return `
                        <div class="df-eval-bar-row">
                          <div class="df-eval-bar-meta">
                            <span class="mono truncate" title="${esc(name)}">${esc(name)}</span>
                            <span class="mono">${st.passed}/${st.total}${esc(blkSuffix)} · <strong>${fmtPct(rate)}</strong></span>
                          </div>
                          <div class="df-eval-bar-track"><span class="df-eval-bar-fill ${tone}" style="width:${pct}%"></span></div>
                        </div>
                      `;
                    })
                    .join("")}
                </div>
              </div>
            `;
          })
          .join("")}
      </div>
    </div>
  `;
}

function getFilteredDrawerCases(run) {
  const cases = run?.cases || [];
  if (evalState.targetTaskId) {
    const exact = cases.filter((c) => String(c.taskId) === evalState.targetTaskId);
    if (exact.length > 0) return exact;
  }
  const q = evalState.caseSearch.trim().toLowerCase();
  return cases.filter((c) => {
    if (evalState.caseStatusFilter !== "all" && c.status !== evalState.caseStatusFilter) {
      return false;
    }
    if (!q) return true;
    const hay =
      `${c.taskId} ${c.site || ""} ${c.taskType || ""} ${c.level || ""} ${c.phase || ""} ${c.stopReason || ""} ${c.failureBucket || ""} ${c.judgeVerdict || ""} ${c.error || ""}`.toLowerCase();
    return hay.includes(q);
  });
}

function hasCaseExpandableDetail(c) {
  return Boolean(
    c.error ||
      c.judgeVerdict ||
      c.retryTurns ||
      c.retryDurationSec ||
      String(c.taskId || "").length > 18 ||
      (c.failureBucket && c.stopReason && c.failureBucket !== c.stopReason),
  );
}

function renderDrawerCasesTableHtml(filteredCases) {
  if (filteredCases.length === 0) {
    return `<div class="muted" style="padding:20px;text-align:center">${esc(t("evals.noCasesMatched"))}</div>`;
  }
  const anyExpandable = filteredCases.some(hasCaseExpandableDetail);
  return `
    <div class="df-table-wrap">
      <table class="df-table df-eval-table">
        <thead>
          <tr>
            <th>${esc(t("evals.colTask"))}</th>
            <th>${esc(t("evals.colStatus"))}</th>
            <th>${esc(t("evals.colScope"))}</th>
            <th>${esc(t("evals.colDuration"))}</th>
            <th>${esc(t("evals.colTurns"))}</th>
            <th>${esc(t("evals.colTokens"))}</th>
            <th>${esc(t("evals.colReason"))}</th>
            <th class="df-eval-actions-col"></th>
          </tr>
        </thead>
        <tbody>
          ${filteredCases
            .map((c) => {
              const idStr = String(c.taskId);
              const displayId = idStr.length > 18 ? `${idStr.slice(0, 14)}…` : idStr;
              const scope =
                [c.site, c.level, c.taskType, c.phase].filter(Boolean).join(" · ") || "—";
              const reason = c.failureBucket || c.stopReason || c.error || "—";
              const expandable = hasCaseExpandableDetail(c);
              const expanded = expandable && evalState.expandedTaskIds.has(idStr);
              const isTarget = evalState.targetTaskId === idStr;
              const detailRow = expanded
                ? `
                  <tr class="df-eval-case-detail-row">
                    <td colspan="8">
                      <div class="df-eval-case-detail-box">
                        <div class="df-eval-case-detail-line">
                          <span class="df-eval-case-detail-label">${esc(t("evals.colTask"))}</span>
                          <span class="mono" style="word-break:break-all">${esc(idStr)}</span>
                          <button type="button" class="df-btn df-btn-ghost df-btn-sm" data-copy-task-id="${esc(idStr)}" title="${esc(t("common.copy"))}">${icon("copy")}</button>
                        </div>
                        ${
                          c.failureBucket || c.stopReason
                            ? `<div class="df-eval-case-detail-line">
                                <span class="df-eval-case-detail-label">${esc(t("evals.colReason"))}</span>
                                <span class="mono">${esc([c.failureBucket, c.stopReason].filter(Boolean).join(" · "))}</span>
                              </div>`
                            : ""
                        }
                        ${
                          c.retryTurns || c.retryDurationSec
                            ? `<div class="df-eval-case-detail-line">
                                <span class="df-eval-case-detail-label">${esc(t("evals.retryInfoLabel"))}</span>
                                <span class="mono">${[
                                  c.retryDurationSec ? fmtSec(c.retryDurationSec) : "",
                                  c.retryTurns
                                    ? `${formatNumber(c.retryTurns)} ${t("evals.turnsUnit")}`
                                    : "",
                                ]
                                  .filter(Boolean)
                                  .join(" · ")}</span>
                              </div>`
                            : ""
                        }
                        ${
                          c.judgeVerdict
                            ? `<div class="df-eval-case-detail-line">
                                <span class="df-eval-case-detail-label">${esc(t("evals.judgeVerdictLabel"))}</span>
                                <span class="df-eval-case-detail-text">${esc(c.judgeVerdict)}</span>
                              </div>`
                            : ""
                        }
                        ${
                          c.error
                            ? `<div class="df-eval-case-detail-line">
                                <span class="df-eval-case-detail-label">${esc(t("evals.errorLabel"))}</span>
                                <span class="df-eval-case-detail-text mono" style="color:var(--red-text)">${esc(c.error)}</span>
                              </div>`
                            : ""
                        }
                      </div>
                    </td>
                  </tr>
                `
                : "";
              const taskCellHtml = expandable
                ? `<button type="button" class="df-eval-case-toggle" data-toggle-case-btn="${esc(idStr)}" aria-expanded="${expanded}" aria-label="${esc(`${t("evals.caseDetailExpand")}: ${idStr}`)}"><span class="df-eval-case-chevron" aria-hidden="true">${icon("chevron")}</span><span>${esc(displayId)}</span></button>`
                : `<span class="df-eval-case-static">${anyExpandable ? '<span class="df-eval-case-spacer" aria-hidden="true"></span>' : ""}<span>${esc(displayId)}</span></span>`;
              return `
                <tr class="df-eval-case-row ${expandable ? "is-expandable" : ""} ${expanded ? "is-expanded" : ""} ${isTarget ? "is-target" : ""}" ${expandable ? `data-toggle-case="${esc(idStr)}"` : ""}>
                  <td class="mono" title="${esc(idStr)}">${taskCellHtml}</td>
                  <td>${caseStatusPill(c.status)}</td>
                  <td class="muted">${esc(scope)}</td>
                  <td class="mono">${fmtSec(c.durationSec)}${c.retryDurationSec ? ` <span class="muted">(${fmtSec(c.retryDurationSec)})</span>` : ""}</td>
                  <td class="mono">${c.turns !== null ? formatNumber(c.turns) : "—"}${c.retryTurns ? ` <span class="muted">(${formatNumber(c.retryTurns)})</span>` : ""}</td>
                  <td class="mono">${c.totalTokens !== null ? formatCompactNumber(c.totalTokens) : "—"}</td>
                  <td class="muted truncate" style="max-width:220px" title="${esc(c.judgeVerdict || c.error || reason)}">${esc(reason)}</td>
                  <td class="df-eval-actions-col">
                    ${
                      c.trajectoryId
                        ? `<button type="button" class="df-btn df-btn-sm" data-open-eval-traj="${esc(c.trajectoryId)}">${icon("trajectories")}<span>${esc(t("evals.viewTrace"))}</span></button>`
                        : ""
                    }
                  </td>
                </tr>
                ${detailRow}
              `;
            })
            .join("")}
        </tbody>
      </table>
    </div>
  `;
}

function renderRunDetailDrawerHtml({ isUpdating = false } = {}) {
  const runId = evalState.selectedRunId;
  if (!runId) return "";

  const suiteRuns = getSuiteRuns();
  const runIdx = suiteRuns.findIndex((r) => r.runId === runId);
  const prevRun = runIdx > 0 ? suiteRuns[runIdx - 1] : null;
  const nextRun = runIdx >= 0 && runIdx < suiteRuns.length - 1 ? suiteRuns[runIdx + 1] : null;
  const listSummary = runIdx >= 0 ? suiteRuns[runIdx] : null;
  const run = evalState.runDetailCache.get(runId) || null;
  const runsWithCasesCount = suiteRuns.filter((r) => r.hasCases).length;
  const canCompare = Boolean(
    (run?.cases?.length > 0 || listSummary?.hasCases) && runsWithCasesCount >= 2,
  );

  let bodyHtml = "";
  if ((evalState.runDetailLoading || !evalState.runDetailError) && !run) {
    bodyHtml = renderLoadingState({
      title: t("evals.loadingRun"),
      iconName: "evals",
      rows: 4,
    });
  } else if (evalState.runDetailError && !run) {
    bodyHtml = renderErrorBanner({
      message: evalState.runDetailError,
      retryId: "ev-retry-detail",
    });
  } else if (run) {
    const s = run.summary || {};
    const hasBlk = (s.blocked || 0) > 0;
    const pRate = primaryRate(s);
    const p1Rate =
      hasBlk && s.passAt1ReachableRate !== null && s.passAt1ReachableRate !== undefined
        ? s.passAt1ReachableRate
        : s.passAt1Rate;
    const cases = run.cases || [];
    const filteredCases = getFilteredDrawerCases(run);

    const statusCounts = {
      all: cases.length,
      failed: cases.filter((c) => c.status === "failed").length,
      blocked: cases.filter((c) => c.status === "blocked").length,
      retry_passed: cases.filter((c) => c.status === "retry_passed").length,
      passed: cases.filter((c) => c.status === "passed").length,
    };
    const failedOrBlockedIds = cases
      .filter((c) => c.status === "failed" || c.status === "blocked")
      .map((c) => String(c.taskId));

    bodyHtml = `
      <div class="df-eval-drawer-kpis">
        <div class="df-mini-stat">
          <div class="df-mini-stat-label">${esc(hasBlk ? t("evals.reachableRate") : t("evals.passRate"))}</div>
          <div class="df-mini-stat-val mono">${fmtPct(pRate)}</div>
          <div class="df-mini-stat-sub">${s.passed}/${s.total}${hasBlk ? ` · ${s.blocked} ${esc(t("evals.blockedShort"))}` : ""}</div>
        </div>
        <div class="df-mini-stat">
          <div class="df-mini-stat-label">Pass@1</div>
          <div class="df-mini-stat-val mono">${fmtPct(p1Rate)}</div>
          <div class="df-mini-stat-sub">${s.retryFlippedCount > 0 ? `+${s.retryFlippedCount} ${esc(t("evals.retryUnit"))}` : s.passAt1Passed !== null && s.passAt1Passed !== undefined ? `${s.passAt1Passed}/${hasBlk ? s.reachable : s.total}` : "—"}</div>
        </div>
        <div class="df-mini-stat">
          <div class="df-mini-stat-label">${esc(t("evals.colAvgDur"))}</div>
          <div class="df-mini-stat-val mono">${fmtSec(s.avgDurationSec ?? s.medianDurationSec)}</div>
          <div class="df-mini-stat-sub">${s.avgTurns !== null && s.avgTurns !== undefined ? `${s.avgTurns} ${esc(t("evals.turnsUnit"))}` : "—"}</div>
        </div>
        <div class="df-mini-stat">
          <div class="df-mini-stat-label">${esc(t("evals.drawerKpiTokens"))}</div>
          <div class="df-mini-stat-val mono">${s.avgTokens !== null && s.avgTokens !== undefined ? formatCompactNumber(s.avgTokens) : "—"}</div>
          <div class="df-mini-stat-sub">${s.avgCacheHitRatio !== null && s.avgCacheHitRatio !== undefined ? `KV ${fmtPct(s.avgCacheHitRatio, 0)}` : "—"}</div>
        </div>
      </div>

      <div>
        <div class="df-eval-drawer-section-title">
          <span>${esc(t("evals.drawerMetaSection"))}</span>
          <span class="df-pill df-pill-amber" id="ev-meta-dirty" hidden>${esc(t("evals.drawerUnsaved"))}</span>
        </div>
        <div class="df-eval-edit-strip">
          <label class="df-eval-inline-field">
            <span>${esc(t("evals.verdictLabel"))}</span>
            <select class="df-select df-select-sm" id="ev-edit-verdict">
              ${["baseline", "ship", "reject", "experiment", "running"]
                .map(
                  (v) =>
                    `<option value="${v}" ${run.verdict === v ? "selected" : ""}>${esc(verdictLabel(v))}</option>`,
                )
                .join("")}
            </select>
          </label>
          <label class="df-eval-inline-field is-grow">
            <span>${esc(t("evals.notesLabel"))}</span>
            <input class="df-input df-input-sm" id="ev-edit-notes" value="${esc(run.notes || "")}" placeholder="${esc(t("evals.notesPlaceholder"))}" />
          </label>
          <button type="button" class="df-btn df-btn-primary df-btn-sm" id="ev-save-meta" disabled>${esc(t("common.save"))}</button>
        </div>
      </div>

      ${renderDimensionsGrid(run)}

      <section class="df-card df-card-tight" id="ev-drawer-cases-card">
        <div class="df-card-header">
          <div class="df-card-title">
            <span class="df-card-icon df-tone-blue">${icon("layers")}</span>
            <span>${esc(t("evals.drawerCasesSection"))}</span>
            ${cases.length > 0 ? `<span class="df-nav-badge" id="ev-drawer-cases-count">${filteredCases.length}/${cases.length}</span>` : `<span class="df-pill">${esc(t("evals.snapshotBadge"))}</span>`}
          </div>
          ${
            failedOrBlockedIds.length > 0
              ? `<button type="button" class="df-btn df-btn-sm" id="ev-drawer-rerun-failed">${icon("play")}<span>${esc(t("evals.rerunFailedBtn"))} (${failedOrBlockedIds.length})</span></button>`
              : ""
          }
        </div>
        ${
          cases.length === 0
            ? `<div class="df-eval-snapshot-notice">
                <span>${icon("alert")}</span>
                <span>${esc(t("evals.noCasesRecorded"))}</span>
              </div>`
            : `
              ${
                evalState.targetTaskId
                  ? `<div class="df-eval-target-banner" id="ev-target-task-banner">
                      <span>${esc(t("evals.targetTaskBanner"))}: <strong class="mono">${esc(evalState.targetTaskId)}</strong></span>
                      <button type="button" class="df-btn df-btn-ghost df-btn-sm" id="ev-clear-target-task">${esc(t("evals.showAllTasks"))}</button>
                    </div>`
                  : ""
              }
              <div class="df-eval-cases-toolbar">
                <div class="df-filter-chips">
                  ${[
                    ["all", `${t("traj.all")} (${statusCounts.all})`, statusCounts.all],
                    [
                      "failed",
                      `${t("evals.statusFailed")} (${statusCounts.failed})`,
                      statusCounts.failed,
                    ],
                    [
                      "blocked",
                      `${t("evals.statusBlocked")} (${statusCounts.blocked})`,
                      statusCounts.blocked,
                    ],
                    [
                      "retry_passed",
                      `${t("evals.statusRetryPassed")} (${statusCounts.retry_passed})`,
                      statusCounts.retry_passed,
                    ],
                    [
                      "passed",
                      `${t("evals.statusPassed")} (${statusCounts.passed})`,
                      statusCounts.passed,
                    ],
                  ]
                    .map(([val, lbl, cnt]) => {
                      const active = evalState.caseStatusFilter === val && !evalState.targetTaskId;
                      const disabled = cnt === 0 && !active;
                      return `<button type="button" class="df-filter-chip ${active ? "is-active" : ""}" aria-pressed="${active}" data-case-status="${val}" ${disabled ? "disabled" : ""}>${esc(lbl)}</button>`;
                    })
                    .join("")}
                </div>
                <div class="df-search-wrap df-eval-search-wrap">
                  <span class="df-search-icon">${icon("search")}</span>
                  <input class="df-input df-input-sm" id="ev-case-search" value="${esc(evalState.caseSearch)}" placeholder="${esc(t("evals.caseSearchPlaceholder"))}" />
                  <button type="button" class="df-search-clear" id="ev-case-search-clear" aria-label="${esc(t("evals.clearSearch"))}" ${evalState.caseSearch ? "" : "hidden"}>${icon("close")}</button>
                </div>
              </div>
              <div id="ev-drawer-cases-body">
                ${renderDrawerCasesTableHtml(filteredCases)}
              </div>
            `
        }
      </section>
    `;
  }

  const headerRun = run || listSummary;
  const headerTitle = headerRun ? shortRunLabel(headerRun) : runId;

  return `
    <div class="df-eval-drawer-backdrop" id="ev-drawer-backdrop">
      <aside class="df-eval-drawer ${isUpdating ? "is-updating" : ""}" id="ev-detail-panel" tabindex="-1" role="dialog" aria-modal="true" aria-labelledby="ev-drawer-title" data-eval-detail>
        <div class="df-eval-drawer-head">
          <div class="df-eval-drawer-title-group">
            <div class="df-eval-drawer-title-row">
              <span class="df-card-icon df-tone-accent">${icon("evals")}</span>
              <span id="ev-drawer-title">${esc(headerTitle)}</span>
              ${headerRun?.verdict ? `<span class="df-pill ${verdictPillClass(headerRun.verdict)}" id="ev-drawer-verdict-pill">${esc(verdictLabel(headerRun.verdict))}</span>` : ""}
            </div>
            <div class="df-eval-drawer-submeta">
              <span class="mono">${esc(runId)}</span>
              ${headerRun?.gitSha ? `<button type="button" class="df-btn df-btn-ghost df-btn-sm" id="ev-copy-sha" data-sha="${esc(headerRun.gitSha)}" title="${esc(t("common.copy"))}">${icon("copy")}<span class="mono">${esc(headerRun.gitSha.slice(0, 8))}</span></button>` : ""}
              ${headerRun?.model ? `<span class="df-pill mono">${esc(headerRun.model)}</span>` : ""}
              ${headerRun?.createdAt ? `<span title="${esc(formatTime(headerRun.createdAt))}">${esc(formatRelativeTime(headerRun.createdAt, getLocale()))}</span>` : ""}
            </div>
          </div>
          <div class="df-eval-drawer-actions">
            ${
              suiteRuns.length > 1
                ? `<div class="df-eval-stepper">
                    <button type="button" class="df-btn df-btn-ghost df-btn-sm df-btn-icon" id="ev-step-prev" ${prevRun ? `data-step-run="${esc(prevRun.runId)}"` : "disabled"} title="${esc(prevRun ? `${t("evals.prevRun")}: ${shortRunLabel(prevRun)}` : t("evals.prevRun"))}" aria-label="${esc(t("evals.prevRun"))}">${icon("arrowLeft")}</button>
                    <button type="button" class="df-btn df-btn-ghost df-btn-sm df-btn-icon" id="ev-step-next" ${nextRun ? `data-step-run="${esc(nextRun.runId)}"` : "disabled"} title="${esc(nextRun ? `${t("evals.nextRun")}: ${shortRunLabel(nextRun)}` : t("evals.nextRun"))}" aria-label="${esc(t("evals.nextRun"))}">${icon("arrowRight")}</button>
                  </div>`
                : ""
            }
            ${
              canCompare
                ? `<button type="button" class="df-btn df-btn-sm" id="ev-drawer-compare" data-compare-as-head="${esc(runId)}">${icon("arrowLeftRight")}<span>${esc(t("evals.compareBtn"))}</span></button>`
                : ""
            }
            ${
              run
                ? `<button type="button" class="df-btn df-btn-ghost df-btn-sm" id="ev-export-run">${icon("download")}<span>${esc(t("common.exportJson"))}</span></button>`
                : ""
            }
            <button type="button" class="df-btn df-btn-ghost-danger df-btn-sm" id="ev-delete-run">${icon("trash")}<span>${esc(t("common.delete"))}</span></button>
            <button type="button" class="df-btn df-btn-ghost df-btn-sm df-btn-icon" id="ev-close-detail" aria-label="${esc(t("common.close"))}">${icon("close")}</button>
          </div>
        </div>
        <div class="df-eval-drawer-body">
          ${bodyHtml}
        </div>
      </aside>
    </div>
  `;
}

function syncSelectedRunHighlight(container) {
  if (!container) return;
  container.querySelectorAll("[data-select-run]").forEach((row) => {
    row.classList.toggle(
      "is-selected",
      row.getAttribute("data-select-run") === evalState.selectedRunId,
    );
  });
  container.querySelectorAll("[data-chart-run]").forEach((pt) => {
    pt.classList.toggle(
      "is-selected",
      pt.getAttribute("data-chart-run") === evalState.selectedRunId,
    );
  });
}

function bindDrawerEvents(
  drawerRoot,
  container,
  ctx,
  { shouldFocusDrawer = true, focusSelector = "" } = {},
) {
  const backdrop = drawerRoot.querySelector("#ev-drawer-backdrop");
  const drawer = drawerRoot.querySelector("#ev-detail-panel");
  releaseEvalDrawerTrap();
  if (!backdrop || !drawer) return;

  untrapDrawer = bindModalFocusTrap(drawer, () => closeEvalDrawer(true));
  backdrop.addEventListener("click", (e) => {
    if (e.target === backdrop) closeEvalDrawer(true);
  });

  drawerRoot.querySelector("#ev-close-detail")?.addEventListener("click", () => {
    closeEvalDrawer(true);
  });

  drawerRoot.querySelector("#ev-retry-detail")?.addEventListener("click", () => {
    void loadRunDetail(evalState.selectedRunId, container, ctx, { force: true });
  });

  drawerRoot.querySelector("#ev-copy-sha")?.addEventListener("click", (e) => {
    const sha = e.currentTarget.getAttribute("data-sha");
    if (sha) void safeCopy(sha, e.currentTarget);
  });

  const run = evalState.runDetailCache.get(evalState.selectedRunId);
  const verdictEl = drawerRoot.querySelector("#ev-edit-verdict");
  const notesEl = drawerRoot.querySelector("#ev-edit-notes");
  const dirtyBadge = drawerRoot.querySelector("#ev-meta-dirty");
  const saveBtn = drawerRoot.querySelector("#ev-save-meta");

  drawerRoot.querySelectorAll("[data-step-run]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const nextId = btn.getAttribute("data-step-run");
      if (!nextId) return;
      if (dirtyBadge && !dirtyBadge.hidden) {
        const ok = await openConfirmDialog({
          title: t("evals.unsavedStepTitle"),
          description: t("evals.unsavedStepConfirm"),
          confirmLabel: t("evals.discardAndSwitch"),
          destructive: true,
        });
        if (!ok) return;
      }
      const nextFocusSel = btn.id ? `#${btn.id}` : "";
      evalState.selectedRunId = nextId;
      evalState.caseStatusFilter = "all";
      evalState.caseSearch = "";
      evalState.targetTaskId = "";
      evalState.expandedTaskIds.clear();
      pendingScrollToCases = false;
      ctx?.onEvalRouteChange?.(false);
      void loadRunDetail(nextId, container, ctx, { focusSelector: nextFocusSel });
    });
  });

  drawerRoot.querySelector("#ev-export-run")?.addEventListener("click", () => {
    const r = evalState.runDetailCache.get(evalState.selectedRunId);
    if (r) downloadJson(`${r.runId}.json`, r);
  });

  drawerRoot.querySelector("#ev-drawer-rerun-failed")?.addEventListener("click", () => {
    const r = evalState.runDetailCache.get(evalState.selectedRunId);
    if (!r) return;
    const failedIds = (r.cases || [])
      .filter((c) => c.status === "failed" || c.status === "blocked")
      .map((c) => String(c.taskId));
    openRunEvalModal(container, ctx, {
      suite: r.suite,
      taskIds: failedIds,
      label: `rerun-failed-${shortVersionTag(r)}`,
      model: r.model || "",
    });
  });

  drawerRoot.querySelector("#ev-drawer-compare")?.addEventListener("click", () => {
    const headId = evalState.selectedRunId;
    const withCases = getSuiteRuns().filter((r) => r.hasCases);
    const headIdx = withCases.findIndex((r) => r.runId === headId);
    const baseCandidate =
      withCases[headIdx + 1]?.runId || withCases.find((r) => r.runId !== headId)?.runId || "";
    if (!baseCandidate || baseCandidate === headId) return;
    closeEvalDrawer(false);
    evalState.compareHeadId = headId;
    evalState.compareBaseId = baseCandidate;
    evalState.activeTab = "compare";
    ctx.onEvalRouteChange?.(true);
    renderEvalsShell(container, ctx, { preserveDrawer: true });
    void loadCompareData(container, ctx);
  });

  const syncDirty = () => {
    if (!run) return;
    const isDirty =
      (verdictEl?.value || "") !== (run.verdict || "") ||
      (notesEl?.value ?? "") !== (run.notes || "");
    if (dirtyBadge) dirtyBadge.hidden = !isDirty;
    if (saveBtn) saveBtn.disabled = !isDirty;
  };
  verdictEl?.addEventListener("change", syncDirty);
  notesEl?.addEventListener("input", syncDirty);

  saveBtn?.addEventListener("click", async (e) => {
    const btn = e.currentTarget;
    const runId = evalState.selectedRunId;
    if (!runId || btn.disabled) return;
    const verdict = verdictEl?.value;
    const notes = notesEl?.value ?? "";
    setButtonBusy(btn, true);
    try {
      const res = await api.patchEvalRun(runId, { verdict, notes });
      const cached = evalState.runDetailCache.get(runId);
      if (cached) {
        cached.verdict = res.run.verdict;
        cached.notes = res.run.notes;
      }
      evalState.matrixData = null;
      // Patch local index data in place so we don't flicker/close the open drawer
      const mismatchedFilter =
        Boolean(evalState.verdictFilter) && res.run.verdict !== evalState.verdictFilter;
      if (mismatchedFilter && evalState.data?.runs) {
        evalState.data.runs = evalState.data.runs.filter((r) => r.runId !== runId);
      } else {
        const idxRun = evalState.data?.runs?.find((r) => r.runId === runId);
        if (idxRun) {
          idxRun.verdict = res.run.verdict;
          idxRun.notes = res.run.notes;
        }
      }
      for (const s of evalState.data?.suites || []) {
        if (mismatchedFilter) {
          if (Array.isArray(s.trend)) {
            s.trend = s.trend.filter((pt) => pt.runId !== runId);
          }
          const remSuiteRuns = (evalState.data?.runs || []).filter((r) => r.suite === s.suite);
          if (s.suite === (cached?.suite || evalState.selectedSuite)) {
            s.runCount = remSuiteRuns.length;
            s.latestRun = remSuiteRuns[0] || null;
          }
        } else {
          if (s.latestRun?.runId === runId) {
            s.latestRun.verdict = res.run.verdict;
            s.latestRun.notes = res.run.notes;
          }
          if (Array.isArray(s.trend)) {
            const pt = s.trend.find((p) => p.runId === runId);
            if (pt) pt.verdict = res.run.verdict;
          }
        }
      }
      if (mismatchedFilter && evalState.data?.suites) {
        evalState.data.suites = evalState.data.suites.filter((s) => (s.runCount || 0) > 0);
      }
      const pill = drawerRoot.querySelector("#ev-drawer-verdict-pill");
      if (pill) {
        pill.className = `df-pill ${verdictPillClass(res.run.verdict)}`;
        pill.textContent = verdictLabel(res.run.verdict);
      }
      syncDirty();
      renderEvalsShell(container, ctx, { preserveDrawer: true });
      if (evalState.activeTab === "matrix" && evalState.selectedSuite) {
        void loadMatrixData(container, ctx, { force: true });
      }
      void ctx.refreshSilently?.();
      showToast(t("evals.savedToast"), "success");
    } catch (err) {
      showToast(err?.message || t("error.loadFailed"), "error");
    } finally {
      setButtonBusy(btn, false);
      syncDirty();
    }
  });

  drawerRoot.querySelector("#ev-delete-run")?.addEventListener("click", async () => {
    const runId = evalState.selectedRunId;
    if (!runId) return;
    const ok = await openConfirmDialog({
      title: t("evals.deleteTitle"),
      description: t("evals.deleteConfirm").replace("{runId}", runId),
      confirmLabel: t("common.confirmDelete"),
      destructive: true,
    });
    if (!ok) return;
    try {
      await api.deleteEvalRun(runId);
      evalState.runDetailCache.delete(runId);
      evalState.matrixData = null;
      evalState.compareData = null;
      closeEvalDrawer(false);
      showToast(t("evals.deletedToast"), "success");
      await loadEvalsData(container, ctx, { force: true });
      void ctx.refreshSilently?.();
    } catch (err) {
      showToast(err?.message || t("error.deleteFailed"), "error");
    }
  });

  const toggleCaseExpanded = (tid, restoreBtnFocus = false) => {
    if (!tid) return;
    if (evalState.expandedTaskIds.has(tid)) evalState.expandedTaskIds.delete(tid);
    else evalState.expandedTaskIds.add(tid);
    patchDrawerCases(restoreBtnFocus ? tid : "");
  };

  const bindDrawerCasesInner = () => {
    drawerRoot.querySelectorAll("[data-open-eval-traj]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const trajId = btn.getAttribute("data-open-eval-traj");
        if (trajId) {
          closeEvalDrawer(false);
          ctx.navigate("trajectories", { trajectoryId: trajId });
        }
      });
    });

    drawerRoot.querySelectorAll("[data-copy-task-id]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const tid = btn.getAttribute("data-copy-task-id");
        if (tid) void safeCopy(tid, btn);
      });
    });

    drawerRoot.querySelectorAll("[data-toggle-case-btn]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const tid = btn.getAttribute("data-toggle-case-btn");
        toggleCaseExpanded(tid, true);
      });
    });

    drawerRoot.querySelectorAll("[data-toggle-case]").forEach((row) => {
      row.addEventListener("click", (e) => {
        if (e.target instanceof Element && e.target.closest("button, a, input")) return;
        const tid = row.getAttribute("data-toggle-case");
        toggleCaseExpanded(tid, false);
      });
    });
  };

  const patchDrawerCases = (refocusTaskId = "") => {
    if (!run) return;
    const filtered = getFilteredDrawerCases(run);
    const bodyEl = drawerRoot.querySelector("#ev-drawer-cases-body");
    if (bodyEl) bodyEl.innerHTML = renderDrawerCasesTableHtml(filtered);
    const countEl = drawerRoot.querySelector("#ev-drawer-cases-count");
    if (countEl) countEl.textContent = `${filtered.length}/${(run.cases || []).length}`;
    bindDrawerCasesInner();
    if (refocusTaskId) {
      const targetBtn = Array.from(drawerRoot.querySelectorAll("[data-toggle-case-btn]")).find(
        (b) => b.getAttribute("data-toggle-case-btn") === refocusTaskId,
      );
      targetBtn?.focus();
    }
  };

  bindDrawerCasesInner();

  const clearTargetTaskBanner = () => {
    if (!evalState.targetTaskId) return;
    evalState.targetTaskId = "";
    drawerRoot.querySelector("#ev-target-task-banner")?.remove();
    drawerRoot.querySelectorAll("[data-case-status]").forEach((b) => {
      const isAct = b.getAttribute("data-case-status") === evalState.caseStatusFilter;
      b.classList.toggle("is-active", isAct);
      b.setAttribute("aria-pressed", String(isAct));
    });
  };

  drawerRoot.querySelector("#ev-clear-target-task")?.addEventListener("click", () => {
    evalState.targetTaskId = "";
    evalState.caseSearch = "";
    const inp = drawerRoot.querySelector("#ev-case-search");
    if (inp) inp.value = "";
    const clr = drawerRoot.querySelector("#ev-case-search-clear");
    if (clr) clr.hidden = true;
    drawerRoot.querySelector("#ev-target-task-banner")?.remove();
    drawerRoot.querySelectorAll("[data-case-status]").forEach((b) => {
      const isAct = b.getAttribute("data-case-status") === evalState.caseStatusFilter;
      b.classList.toggle("is-active", isAct);
      b.setAttribute("aria-pressed", String(isAct));
    });
    patchDrawerCases();
  });

  drawerRoot.querySelectorAll("[data-case-status]").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (btn.disabled) return;
      clearTargetTaskBanner();
      evalState.caseStatusFilter = btn.getAttribute("data-case-status") || "all";
      drawerRoot.querySelectorAll("[data-case-status]").forEach((b) => {
        const isAct = b.getAttribute("data-case-status") === evalState.caseStatusFilter;
        b.classList.toggle("is-active", isAct);
        b.setAttribute("aria-pressed", String(isAct));
      });
      patchDrawerCases();
    });
  });

  const caseSearchInput = drawerRoot.querySelector("#ev-case-search");
  const caseSearchClear = drawerRoot.querySelector("#ev-case-search-clear");
  let caseComposing = false;
  const onCaseSearchChange = (val) => {
    clearTargetTaskBanner();
    evalState.caseSearch = val;
    if (caseSearchClear) caseSearchClear.hidden = !val;
    patchDrawerCases();
  };
  caseSearchInput?.addEventListener("compositionstart", () => {
    caseComposing = true;
  });
  caseSearchInput?.addEventListener("compositionend", (e) => {
    caseComposing = false;
    onCaseSearchChange(e.target.value);
  });
  caseSearchInput?.addEventListener("input", (e) => {
    if (caseComposing) return;
    onCaseSearchChange(e.target.value);
  });
  caseSearchClear?.addEventListener("click", () => {
    if (caseSearchInput) {
      caseSearchInput.value = "";
      caseSearchInput.focus();
    }
    onCaseSearchChange("");
  });

  if (pendingScrollToCases && run) {
    pendingScrollToCases = false;
    requestAnimationFrame(() => {
      const casesCard = drawerRoot.querySelector("#ev-drawer-cases-card");
      casesCard?.scrollIntoView({
        behavior: prefersReducedMotion() ? "auto" : "smooth",
        block: "start",
      });
    });
  }

  if (focusSelector) {
    const preferred = drawerRoot.querySelector(focusSelector);
    if (preferred instanceof HTMLElement && !preferred.disabled) {
      preferred.focus();
    } else {
      const sibling =
        focusSelector === "#ev-step-prev"
          ? drawerRoot.querySelector("#ev-step-next")
          : focusSelector === "#ev-step-next"
            ? drawerRoot.querySelector("#ev-step-prev")
            : null;
      if (sibling instanceof HTMLElement && !sibling.disabled) {
        sibling.focus();
      } else {
        drawer.focus();
      }
    }
  } else if (shouldFocusDrawer || !drawer.contains(document.activeElement)) {
    drawer.focus();
  }
}

function renderDrawerOnly(
  container,
  ctx,
  { preserveScroll = false, animate = true, focusSelector = "" } = {},
) {
  if (!container) return;
  let drawerRoot = container.querySelector("#ev-drawer-root");
  if (!drawerRoot) {
    drawerRoot = document.createElement("div");
    drawerRoot.id = "ev-drawer-root";
    container.appendChild(drawerRoot);
  }
  if (!evalState.selectedRunId) {
    releaseEvalDrawerTrap();
    drawerRoot.innerHTML = "";
    return;
  }
  const existingBody = drawerRoot.querySelector(".df-eval-drawer-body");
  const prevScroll = preserveScroll && existingBody ? existingBody.scrollTop : 0;
  const alreadyOpen = Boolean(drawerRoot.querySelector("#ev-detail-panel"));
  drawerRoot.innerHTML = renderRunDetailDrawerHtml({ isUpdating: alreadyOpen || !animate });
  if (preserveScroll && prevScroll > 0) {
    const nextBody = drawerRoot.querySelector(".df-eval-drawer-body");
    if (nextBody) nextBody.scrollTop = prevScroll;
  }
  bindDrawerEvents(drawerRoot, container, ctx, {
    shouldFocusDrawer: !alreadyOpen,
    focusSelector,
  });
}

function renderScoreboardTab(suiteOverview, suiteRuns) {
  const latest = suiteOverview?.latestRun;
  const bestRun = findBestRun(suiteRuns) || latest;
  const trend = suiteOverview?.trend || [];
  const prev = trend.length >= 2 ? trend[trend.length - 2] : null;
  const hasBlocked = (latest?.summary?.blocked || 0) > 0;
  const latestPrimary = primaryRate(latest?.summary);
  const prevPrimary = prev
    ? prev.blocked > 0 && prev.reachablePassRate !== null
      ? prev.reachablePassRate
      : prev.passRate
    : null;
  const deltaPrimary = prevPrimary !== null ? latestPrimary - prevPrimary : null;
  const runsWithCasesCount = suiteRuns.filter((r) => r.hasCases).length;

  const effMetaParts = [
    latest?.summary?.avgTurns !== null && latest?.summary?.avgTurns !== undefined
      ? `<span style="white-space:nowrap">${latest.summary.avgTurns} ${esc(t("evals.turnsUnit"))}</span>`
      : "",
    latest?.summary?.avgTokens !== null && latest?.summary?.avgTokens !== undefined
      ? `<span style="white-space:nowrap">${esc(formatCompactNumber(latest.summary.avgTokens))} tok</span>`
      : "",
    latest?.summary?.avgCacheHitRatio !== null && latest?.summary?.avgCacheHitRatio !== undefined
      ? `<span style="white-space:nowrap">KV ${fmtPct(latest.summary.avgCacheHitRatio, 0)}</span>`
      : "",
  ].filter(Boolean);

  return `
    <div class="df-kpi-grid">
      <button type="button" class="df-card df-kpi-card df-kpi-tone-accent" ${latest ? `data-inspect-run="${esc(latest.runId)}"` : "disabled"} title="${esc(t("evals.drawerOpenLatestHint"))}">
        <div>
          <div class="df-kpi-label">
            <span class="df-kpi-title-wrap">
              <span class="df-kpi-icon df-tone-accent">${icon("evals")}</span>
              <span>${esc(hasBlocked ? t("evals.kpiReachable") : t("evals.kpiPassRate"))}</span>
            </span>
            ${
              deltaPrimary !== null
                ? `<span class="df-pill ${deltaPrimary >= 0 ? "df-pill-green" : "df-pill-red"}">${esc(fmtDeltaPp(deltaPrimary))}</span>`
                : ""
            }
          </div>
          <div class="df-kpi-value">${fmtPct(latestPrimary)}</div>
        </div>
        <div class="df-kpi-foot">
          <span class="df-kpi-sub">
            ${latest ? `${latest.summary.passed}/${latest.summary.total}${hasBlocked ? ` · ${t("evals.rawRate")} ${fmtPct(latest.summary.passRate)} · ${latest.summary.blocked} ${t("evals.blockedUnit")}` : ""}` : "—"}
          </span>
        </div>
      </button>

      <div class="df-card df-kpi-card is-static df-kpi-tone-teal">
        <div>
          <div class="df-kpi-label">
            <span class="df-kpi-title-wrap">
              <span class="df-kpi-icon df-tone-teal">${icon("zap")}</span>
              <span>${esc(t("evals.kpiPassAt1"))}</span>
            </span>
            ${
              latest?.summary?.retryFlippedCount > 0
                ? `<span class="df-pill df-pill-amber">+${latest.summary.retryFlippedCount} ${esc(t("evals.retryUnit"))}</span>`
                : ""
            }
          </div>
          <div class="df-kpi-value">${fmtPct(hasBlocked && latest?.summary?.passAt1ReachableRate !== null ? latest?.summary?.passAt1ReachableRate : latest?.summary?.passAt1Rate)}</div>
        </div>
        <div class="df-kpi-foot">
          <span class="df-kpi-sub">
            ${latest?.summary?.passAt1Passed !== null && latest?.summary?.passAt1Passed !== undefined ? `${latest.summary.passAt1Passed}/${hasBlocked ? latest.summary.reachable : latest.summary.total} ${t("evals.firstTryPassed")}` : t("evals.passAt1NA")}
          </span>
        </div>
      </div>

      <button type="button" class="df-card df-kpi-card df-kpi-tone-green" ${bestRun ? `data-inspect-run="${esc(bestRun.runId)}"` : "disabled"} title="${esc(t("evals.drawerOpenBestHint"))}">
        <div>
          <div class="df-kpi-label">
            <span class="df-kpi-title-wrap">
              <span class="df-kpi-icon df-tone-green">${icon("checkCircle")}</span>
              <span>${esc(t("evals.kpiBest"))}</span>
            </span>
            <span class="df-pill">${suiteOverview?.runCount || 0} ${esc(t("evals.runsUnit"))}</span>
          </div>
          <div class="df-kpi-value">${fmtPct(hasBlocked && suiteOverview?.bestReachablePassRate !== null ? suiteOverview.bestReachablePassRate : suiteOverview?.bestPassRate)}</div>
        </div>
        <div class="df-kpi-foot">
          <span class="df-kpi-sub">${esc(t("evals.bestRunLabel"))} ${esc(shortVersionTag(bestRun))}</span>
        </div>
      </button>

      <div class="df-card df-kpi-card is-static df-kpi-tone-blue">
        <div>
          <div class="df-kpi-label">
            <span class="df-kpi-title-wrap">
              <span class="df-kpi-icon df-tone-blue">${icon("clock")}</span>
              <span>${esc(t("evals.kpiEfficiency"))}</span>
            </span>
          </div>
          <div class="df-kpi-value">${fmtSec(latest?.summary?.avgDurationSec ?? latest?.summary?.medianDurationSec)}</div>
        </div>
        <div class="df-kpi-foot">
          <span class="df-kpi-sub df-eval-kpi-meta-row">
            ${effMetaParts.length > 0 ? effMetaParts.join("") : "—"}
          </span>
        </div>
      </div>
    </div>

    <section class="df-card df-card-tight">
      <div class="df-card-header">
        <div class="df-card-title">
          <span class="df-card-icon df-tone-accent">${icon("evals")}</span>
          <span>${esc(t("evals.trendChartTitle"))}</span>
          <span class="df-pill mono">${esc(suiteDisplayName(suiteOverview.suite))}</span>
        </div>
        <span class="muted" style="font-size:12px">${esc(t("evals.trendClickHint"))}</span>
      </div>
      ${renderTrendChartSvg(suiteOverview, evalState.selectedRunId)}
    </section>

    <section class="df-card df-card-tight">
      <div class="df-card-header">
        <div class="df-card-title">
          <span class="df-card-icon df-tone-blue">${icon("layers")}</span>
          <span>${esc(t("evals.runsTableTitle"))}</span>
          <span class="df-nav-badge">${suiteRuns.length}</span>
        </div>
      </div>
      <div class="df-table-wrap">
        <table class="df-table df-eval-table">
          <thead>
            <tr>
              <th>${esc(t("evals.colRun"))}</th>
              <th>${esc(t("evals.colVerdict"))}</th>
              <th>${esc(t("evals.colModel"))}</th>
              <th>${esc(t("evals.colScore"))}</th>
              <th>Pass@1</th>
              <th>${esc(t("evals.colAvgDur"))}</th>
              <th>${esc(t("evals.colTime"))}</th>
              <th class="df-eval-actions-col">${esc(t("evals.colActions"))}</th>
            </tr>
          </thead>
          <tbody>
            ${suiteRuns
              .map((r) => {
                const active = r.runId === evalState.selectedRunId;
                const pRate = primaryRate(r.summary);
                const canCompare = Boolean(r.hasCases && runsWithCasesCount >= 2);
                const blkSuffix = r.summary.blocked
                  ? `, ${r.summary.blocked} ${t("evals.blockedShort")}`
                  : "";
                return `
                  <tr class="df-eval-run-row ${active ? "is-selected" : ""}" data-select-run="${esc(r.runId)}">
                    <td>
                      <div class="df-eval-run-title">
                        <strong>${esc(shortRunLabel(r))}</strong>
                        ${r.gitSha ? `<span class="mono muted" style="font-size:11px">${esc(r.gitSha.slice(0, 8))}</span>` : ""}
                        ${!r.hasCases ? `<span class="df-pill" style="font-size:10px">${esc(t("evals.snapshotBadge"))}</span>` : ""}
                      </div>
                      <div class="muted mono" style="font-size:11px">${esc(r.runId)}</div>
                    </td>
                    <td><span class="df-pill ${verdictPillClass(r.verdict)}">${esc(verdictLabel(r.verdict))}</span></td>
                    <td class="mono muted" style="font-size:12px">${esc(r.model || "—")}</td>
                    <td class="mono">
                      <strong>${fmtPct(pRate)}</strong>
                      <span class="muted"> (${r.summary.passed}/${r.summary.total}${esc(blkSuffix)})</span>
                    </td>
                    <td class="mono">
                      ${fmtPct(r.summary.blocked > 0 && r.summary.passAt1ReachableRate !== null ? r.summary.passAt1ReachableRate : r.summary.passAt1Rate)}
                      ${r.summary.retryFlippedCount > 0 ? `<span class="df-pill df-pill-teal" style="margin-left:4px">+${r.summary.retryFlippedCount}</span>` : ""}
                    </td>
                    <td class="mono muted">${fmtSec(r.summary.avgDurationSec ?? r.summary.medianDurationSec)}</td>
                    <td class="muted" title="${esc(formatTime(r.createdAt))}">${esc(formatRelativeTime(r.createdAt, getLocale()))}</td>
                    <td class="df-eval-actions-col">
                      <div class="df-eval-row-actions">
                        <button type="button" class="df-btn df-btn-sm" data-inspect-run="${esc(r.runId)}">${esc(t("evals.inspectBtn"))}</button>
                        <button type="button" class="df-btn df-btn-ghost df-btn-sm" data-compare-as-head="${esc(r.runId)}" ${canCompare ? "" : "disabled"} title="${esc(canCompare ? t("evals.compareActionHint") : t("evals.compareDisabledHint"))}">${esc(t("evals.compareBtn"))}</button>
                      </div>
                    </td>
                  </tr>
                `;
              })
              .join("")}
          </tbody>
        </table>
      </div>
    </section>
  `;
}

function renderDeltaMetricCard(label, baseVal, headVal, deltaText, isGood, isNeutral = false) {
  const tone = isNeutral ? "" : isGood ? "df-delta-good" : "df-delta-bad";
  return `
    <div class="df-card df-eval-delta-card">
      <div class="muted" style="font-size:11.5px">${esc(label)}</div>
      <div class="df-eval-delta-val ${tone}">${esc(deltaText)}</div>
      <div class="muted mono" style="font-size:11px">${esc(baseVal)} → ${esc(headVal)}</div>
    </div>
  `;
}

function renderDiffBucket(
  bucketId,
  title,
  toneClass,
  items,
  emptyText,
  { preferBaseReason = false } = {},
) {
  return `
    <div class="df-card df-card-tight" id="${esc(bucketId)}">
      <div class="df-card-header">
        <div class="df-card-title">
          <span class="df-pill ${toneClass}">${items.length}</span>
          <span>${esc(title)}</span>
        </div>
      </div>
      ${
        items.length === 0
          ? `<div class="muted df-eval-card-body" style="font-size:12.5px">${esc(emptyText)}</div>`
          : `<div class="df-table-wrap">
              <table class="df-table df-eval-table">
                <thead>
                  <tr>
                    <th>${esc(t("evals.colTask"))}</th>
                    <th>${esc(t("evals.colScope"))}</th>
                    <th>Base → Head</th>
                    <th>${esc(t("evals.colDuration"))}</th>
                    <th>${esc(t("evals.colReason"))}</th>
                    <th class="df-eval-actions-col"></th>
                  </tr>
                </thead>
                <tbody>
                  ${items
                    .map((it) => {
                      const scope =
                        [it.site, it.level, it.taskType, it.phase].filter(Boolean).join(" · ") ||
                        "—";
                      const traceId = it.headTrajectoryId || it.baseTrajectoryId;
                      const baseReason = it.baseFailureBucket || it.baseStopReason || "";
                      const headReason = it.headFailureBucket || it.headStopReason || "";
                      const reasonDisplay =
                        preferBaseReason && baseReason
                          ? `${t("evals.fixedFromPrefix")}: ${baseReason}`
                          : headReason || baseReason || "—";
                      return `
                        <tr>
                          <td class="mono" title="${esc(it.taskId)}">${esc(it.taskId.length > 18 ? `${it.taskId.slice(0, 14)}…` : it.taskId)}</td>
                          <td class="muted">${esc(scope)}</td>
                          <td style="white-space:nowrap">${caseStatusPill(it.baseStatus)} <span class="muted">→</span> ${caseStatusPill(it.headStatus)}</td>
                          <td class="mono muted">${fmtSec(it.baseDurationSec)} → ${fmtSec(it.headDurationSec)}</td>
                          <td class="muted truncate" style="max-width:240px" title="${esc(reasonDisplay)}">${esc(reasonDisplay)}</td>
                          <td class="df-eval-actions-col">
                            ${
                              traceId
                                ? `<button type="button" class="df-btn df-btn-sm" data-open-eval-traj="${esc(traceId)}">${icon("trajectories")}<span>${esc(t("evals.viewTrace"))}</span></button>`
                                : ""
                            }
                          </td>
                        </tr>
                      `;
                    })
                    .join("")}
                </tbody>
              </table>
            </div>`
      }
    </div>
  `;
}

function renderCompareDimensionDeltas(cmp) {
  const entries = Object.entries(cmp?.dimensionDeltas || {}).filter(
    ([, list]) => Array.isArray(list) && list.length > 0,
  );
  if (entries.length === 0) return "";
  return `
    <div class="df-eval-dim-deltas-grid">
      ${entries
        .map(
          ([dimKey, rows]) => `
        <div class="df-card df-card-tight">
          <div class="df-card-header" style="min-height:40px;padding:8px 14px">
            <div class="df-card-title">
              <span>${esc(dimDisplayName(dimKey))} · ${esc(t("evals.dimDeltasTitle"))}</span>
            </div>
          </div>
          <div>
            ${rows
              .map((row) => {
                const delta = row.delta;
                const tone =
                  delta === null || delta === 0
                    ? "muted"
                    : delta > 0
                      ? "df-delta-good"
                      : "df-delta-bad";
                return `
                  <div class="df-eval-dim-delta-row">
                    <span class="mono truncate" title="${esc(row.key)}">${esc(row.key)}</span>
                    <span class="mono" style="white-space:nowrap">
                      <span class="muted">${fmtPct(row.basePassRate)} → ${fmtPct(row.headPassRate)}</span>
                      <span class="df-eval-dim-delta-val ${tone}">${fmtDeltaPp(delta)}</span>
                    </span>
                  </div>
                `;
              })
              .join("")}
          </div>
        </div>
      `,
        )
        .join("")}
    </div>
  `;
}

function renderCompareBodyHtml() {
  if (evalState.compareBaseId && evalState.compareBaseId === evalState.compareHeadId) {
    return `<div class="df-card"><div class="df-eval-snapshot-notice" style="padding:4px 0"><span>${icon("alert")}</span><span>${esc(t("evals.sameRunWarning"))}</span></div></div>`;
  }
  if (
    evalState.compareLoading ||
    (!evalState.compareData &&
      !evalState.compareError &&
      evalState.compareBaseId &&
      evalState.compareHeadId)
  ) {
    return renderLoadingState({ title: t("evals.loadingCompare"), iconName: "evals", rows: 3 });
  }
  if (evalState.compareError) {
    return renderErrorBanner({ message: evalState.compareError, retryId: "ev-retry-compare" });
  }
  const cmp = evalState.compareData;
  if (!cmp) return "";

  const d = cmp.metricDeltas;
  const hasBlk = (cmp.base.summary.blocked || 0) > 0 || (cmp.head.summary.blocked || 0) > 0;
  const rateDelta = hasBlk ? d.reachablePassRate : d.passRate;
  const baseRate = hasBlk ? cmp.base.summary.reachablePassRate : cmp.base.summary.passRate;
  const headRate = hasBlk ? cmp.head.summary.reachablePassRate : cmp.head.summary.passRate;

  const baseP1 =
    hasBlk && cmp.base.summary.passAt1ReachableRate !== null
      ? cmp.base.summary.passAt1ReachableRate
      : cmp.base.summary.passAt1Rate;
  const headP1 =
    hasBlk && cmp.head.summary.passAt1ReachableRate !== null
      ? cmp.head.summary.passAt1ReachableRate
      : cmp.head.summary.passAt1Rate;
  const p1Delta =
    hasBlk && d.passAt1ReachableRate !== undefined ? d.passAt1ReachableRate : d.passAt1Rate;

  const baseDur = cmp.base.summary.avgDurationSec ?? cmp.base.summary.medianDurationSec;
  const headDur = cmp.head.summary.avgDurationSec ?? cmp.head.summary.medianDurationSec;
  const durDelta =
    d.avgDurationSec !== null && d.avgDurationSec !== undefined
      ? d.avgDurationSec
      : baseDur !== null && headDur !== null
        ? headDur - baseDur
        : null;

  const blockedJumpTarget =
    cmp.counts.newlyBlocked > 0
      ? "ev-bucket-newly-blocked"
      : cmp.counts.unblocked > 0
        ? "ev-bucket-unblocked"
        : "";

  return `
    <div class="df-eval-delta-grid">
      ${renderDeltaMetricCard(
        hasBlk ? t("evals.reachableRate") : t("evals.passRate"),
        fmtPct(baseRate),
        fmtPct(headRate),
        fmtDeltaPp(rateDelta),
        (rateDelta ?? 0) >= 0,
        rateDelta === 0 || rateDelta === null,
      )}
      ${renderDeltaMetricCard(
        "Pass@1",
        fmtPct(baseP1),
        fmtPct(headP1),
        fmtDeltaPp(p1Delta),
        (p1Delta ?? 0) >= 0,
        p1Delta === 0 || p1Delta === null,
      )}
      ${renderDeltaMetricCard(
        t("evals.colAvgDur"),
        fmtSec(baseDur),
        fmtSec(headDur),
        fmtDeltaSec(durDelta),
        (durDelta ?? 0) <= 0,
        durDelta === 0 || durDelta === null,
      )}
      ${renderDeltaMetricCard(
        t("evals.colTurns"),
        cmp.base.summary.avgTurns !== null ? String(cmp.base.summary.avgTurns) : "—",
        cmp.head.summary.avgTurns !== null ? String(cmp.head.summary.avgTurns) : "—",
        d.avgTurns !== null ? `${d.avgTurns > 0 ? "+" : ""}${d.avgTurns.toFixed(1)}` : "—",
        (d.avgTurns ?? 0) <= 0,
        d.avgTurns === 0 || d.avgTurns === null,
      )}
      ${renderDeltaMetricCard(
        t("evals.statusBlocked"),
        String(cmp.base.summary.blocked),
        String(cmp.head.summary.blocked),
        `${d.blocked > 0 ? "+" : ""}${d.blocked}`,
        d.blocked <= 0,
        d.blocked === 0,
      )}
    </div>

    <div class="df-eval-diff-summary-pills">
      <button type="button" class="df-pill df-pill-red df-eval-jump-pill" data-jump-bucket="ev-bucket-regressed">${esc(t("evals.bucketRegressed"))}: ${cmp.counts.regressed}</button>
      <button type="button" class="df-pill df-pill-green df-eval-jump-pill" data-jump-bucket="ev-bucket-fixed">${esc(t("evals.bucketFixed"))}: ${cmp.counts.fixed}</button>
      ${cmp.counts.retryFlipped > 0 ? `<button type="button" class="df-pill df-pill-teal df-eval-jump-pill" data-jump-bucket="ev-bucket-retry">${esc(t("evals.bucketRetryFlipped"))}: ${cmp.counts.retryFlipped}</button>` : `<span class="df-pill df-pill-teal">${esc(t("evals.bucketRetryFlipped"))}: 0</span>`}
      ${
        blockedJumpTarget
          ? `<button type="button" class="df-pill df-pill-amber df-eval-jump-pill" data-jump-bucket="${blockedJumpTarget}">${esc(t("evals.bucketBlockedDelta"))}: +${cmp.counts.newlyBlocked} / -${cmp.counts.unblocked}</button>`
          : `<span class="df-pill df-pill-amber">${esc(t("evals.bucketBlockedDelta"))}: +${cmp.counts.newlyBlocked} / -${cmp.counts.unblocked}</span>`
      }
      ${cmp.counts.stillFailing > 0 ? `<button type="button" class="df-pill df-eval-jump-pill" data-jump-bucket="ev-bucket-failing">${esc(t("evals.bucketStillFailing"))}: ${cmp.counts.stillFailing}</button>` : `<span class="df-pill">${esc(t("evals.bucketStillFailing"))}: 0</span>`}
      <span class="df-pill">${esc(t("evals.bucketStillPassing"))}: ${cmp.counts.stillPassing}</span>
    </div>

    ${renderCompareDimensionDeltas(cmp)}

    ${renderDiffBucket("ev-bucket-regressed", t("evals.bucketRegressed"), "df-pill-red", cmp.buckets.regressed, t("evals.noRegressions"))}
    ${renderDiffBucket("ev-bucket-fixed", t("evals.bucketFixed"), "df-pill-green", cmp.buckets.fixed, t("evals.noFixes"), { preferBaseReason: true })}
    ${cmp.buckets.newlyBlocked?.length > 0 ? renderDiffBucket("ev-bucket-newly-blocked", t("evals.bucketNewlyBlocked"), "df-pill-amber", cmp.buckets.newlyBlocked, "") : ""}
    ${cmp.buckets.unblocked?.length > 0 ? renderDiffBucket("ev-bucket-unblocked", t("evals.bucketUnblocked"), "df-pill-blue", cmp.buckets.unblocked, "") : ""}
    ${cmp.buckets.retryFlipped.length > 0 ? renderDiffBucket("ev-bucket-retry", t("evals.bucketRetryFlipped"), "df-pill-teal", cmp.buckets.retryFlipped, "") : ""}
    ${cmp.buckets.stillFailing.length > 0 ? renderDiffBucket("ev-bucket-failing", t("evals.bucketStillFailing"), "df-pill-amber", cmp.buckets.stillFailing, "") : ""}
  `;
}

function bindCompareBodyEvents(bodyEl, container, ctx) {
  if (!bodyEl) return;
  bodyEl.querySelector("#ev-retry-compare")?.addEventListener("click", () => {
    void loadCompareData(container, ctx);
  });
  bodyEl.querySelectorAll("[data-jump-bucket]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.getAttribute("data-jump-bucket");
      const target = id ? bodyEl.querySelector(`#${id}`) : null;
      target?.scrollIntoView({
        behavior: prefersReducedMotion() ? "auto" : "smooth",
        block: "start",
      });
    });
  });
  bodyEl.querySelectorAll("[data-open-eval-traj]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const trajId = btn.getAttribute("data-open-eval-traj");
      if (trajId) ctx.navigate("trajectories", { trajectoryId: trajId });
    });
  });
}

function patchCompareBody(container, ctx) {
  const bodyEl = container?.querySelector("#ev-compare-body");
  if (!bodyEl) {
    if (container) renderEvalsShell(container, ctx, { preserveDrawer: true });
    return;
  }
  bodyEl.innerHTML = renderCompareBodyHtml();
  bindCompareBodyEvents(bodyEl, container, ctx);
}

function renderCompareTab(suiteRuns) {
  const runsWithCases = suiteRuns.filter((r) => r.hasCases);
  if (runsWithCases.length < 2) {
    return renderEmptyState({
      iconName: "evals",
      title: t("evals.compareNeedTwoTitle"),
      hint: t("evals.compareNeedTwoHint"),
    });
  }

  const optionsHtml = (selectedId) =>
    runsWithCases
      .map(
        (r) =>
          `<option value="${esc(r.runId)}" ${r.runId === selectedId ? "selected" : ""}>${esc(shortRunLabel(r))} (${fmtPct(primaryRate(r.summary))})</option>`,
      )
      .join("");

  return `
    <section class="df-card">
      <div class="df-eval-compare-bar">
        <label class="df-eval-inline-field is-grow">
          <span>Base (A)</span>
          <select class="df-select df-select-sm" id="ev-cmp-base">${optionsHtml(evalState.compareBaseId)}</select>
        </label>
        <button type="button" class="df-btn df-btn-sm df-btn-icon" id="ev-cmp-swap" title="${esc(t("evals.swapRuns"))}" aria-label="${esc(t("evals.swapRuns"))}">${icon("arrowLeftRight")}</button>
        <label class="df-eval-inline-field is-grow">
          <span>Head (B)</span>
          <select class="df-select df-select-sm" id="ev-cmp-head">${optionsHtml(evalState.compareHeadId)}</select>
        </label>
      </div>
    </section>
    <div id="ev-compare-body" class="df-eval-page">
      ${renderCompareBodyHtml()}
    </div>
  `;
}

function getFilteredMatrixRows(matrixData) {
  const q = evalState.matrixSearch.trim().toLowerCase();
  const bucket = evalState.matrixBucketFilter;
  const cols = matrixData?.columns || [];
  const latestColId = cols[cols.length - 1]?.runId || "";
  return (matrixData?.rows || []).filter((r) => {
    if (evalState.matrixStatusFilter === "failed" && r.latestStatus !== "failed") return false;
    if (evalState.matrixStatusFilter === "blocked" && r.latestStatus !== "blocked") return false;
    if (evalState.matrixStatusFilter === "retry" && r.latestStatus !== "retry_passed") return false;
    if (evalState.matrixStatusFilter === "flaky" && r.flips === 0) return false;
    if (bucket) {
      const latestCell = latestColId ? r.cells?.[latestColId] : null;
      if (!latestCell || latestCell.passed) return false;
      const cellBucket =
        latestCell.failureBucket ||
        (latestCell.blocked ? "env_blocked" : latestCell.stopReason || "unclassified_failure");
      if (cellBucket !== bucket) return false;
    }
    if (!q) return true;
    const latestCell = latestColId ? r.cells?.[latestColId] : null;
    const hay =
      `${r.taskId} ${r.site || ""} ${r.level || ""} ${r.taskType || ""} ${r.phase || ""} ${latestCell?.failureBucket || ""} ${latestCell?.stopReason || ""}`.toLowerCase();
    return hay.includes(q);
  });
}

function renderMatrixTbodyHtml(matrixData, rows) {
  if (rows.length === 0) {
    const colSpan = (matrixData.columns?.length || 0) + 1;
    return `<tr><td colspan="${colSpan}" class="muted" style="text-align:center;padding:20px">${esc(t("evals.noCasesMatched"))}</td></tr>`;
  }
  return rows
    .map((row) => {
      const tag = [row.site, row.level, row.taskType, row.phase]
        .filter(Boolean)
        .slice(0, 2)
        .join(" · ");
      return `
        <tr>
          <td class="df-eval-sticky-col">
            <div class="df-eval-matrix-task">
              <span class="mono" title="${esc(row.taskId)}">${esc(row.taskId.length > 16 ? `${row.taskId.slice(0, 12)}…` : row.taskId)}</span>
              ${row.flips > 0 ? `<span class="df-pill df-pill-amber" title="${esc(t("evals.flakyHint"))}">~${row.flips}</span>` : ""}
            </div>
            ${tag ? `<div class="muted" style="font-size:10.5px">${esc(tag)}</div>` : ""}
          </td>
          ${matrixData.columns
            .map((col) => {
              const cell = row.cells[col.runId];
              if (!cell)
                return `<td class="df-eval-matrix-td"><span class="df-eval-cell-chip is-empty" aria-hidden="true">—</span></td>`;
              const cls =
                cell.status === "passed"
                  ? "is-passed"
                  : cell.status === "retry_passed"
                    ? "is-retry"
                    : cell.status === "blocked"
                      ? "is-blocked"
                      : "is-failed";
              const sym =
                cell.status === "passed"
                  ? "✓"
                  : cell.status === "retry_passed"
                    ? "↻"
                    : cell.status === "blocked"
                      ? "⊘"
                      : "✕";
              const tip = `${row.taskId} @ ${shortRunLabel(col)} · ${cell.status}${cell.durationSec !== null ? ` · ${fmtSec(cell.durationSec)}` : ""}${cell.turns !== null ? ` · ${cell.turns} ${t("evals.turnsUnit")}` : ""}${cell.failureBucket ? ` · ${cell.failureBucket}` : cell.stopReason ? ` · ${cell.stopReason}` : ""}`;
              return `
                <td class="df-eval-matrix-td">
                  <button type="button" class="df-eval-cell-chip ${cls}" data-matrix-cell-run="${esc(col.runId)}" data-matrix-cell-task="${esc(row.taskId)}" title="${esc(tip)}" aria-label="${esc(tip)}">${sym}</button>
                </td>
              `;
            })
            .join("")}
        </tr>
      `;
    })
    .join("");
}

function renderMatrixBucketHeaderRight() {
  return evalState.matrixBucketFilter
    ? `<button type="button" class="df-btn df-btn-ghost df-btn-sm" id="ev-clear-bucket">${esc(t("evals.clearBucketFilter"))}: <span class="mono">${esc(evalState.matrixBucketFilter)}</span> ✕</button>`
    : `<span class="muted" style="font-size:12px">${esc(t("evals.latestRunScope"))}</span>`;
}

function renderMatrixTab() {
  if (
    evalState.matrixLoading ||
    (!evalState.matrixData && !evalState.matrixError && evalState.selectedSuite)
  ) {
    return renderLoadingState({ title: t("evals.loadingMatrix"), iconName: "evals", rows: 5 });
  }
  if (evalState.matrixError) {
    return renderErrorBanner({ message: evalState.matrixError, retryId: "ev-retry-matrix" });
  }
  const m = evalState.matrixData;
  if (!m || !m.columns || m.columns.length === 0) {
    return renderEmptyState({
      iconName: "evals",
      title: t("evals.matrixEmptyTitle"),
      hint: t("evals.matrixEmptyHint"),
    });
  }

  const allRows = m.rows || [];
  const rows = getFilteredMatrixRows(m);
  const bucketEntries = Object.entries(m.latestFailureBuckets || {}).sort((a, b) => b[1] - a[1]);
  const maxBucket = bucketEntries[0]?.[1] || 1;

  const counts = {
    all: allRows.length,
    failed: allRows.filter((r) => r.latestStatus === "failed").length,
    flaky: allRows.filter((r) => r.flips > 0).length,
    retry: allRows.filter((r) => r.latestStatus === "retry_passed").length,
    blocked: allRows.filter((r) => r.latestStatus === "blocked").length,
  };
  const failingLatestIds = allRows
    .filter((r) => r.latestStatus === "failed" || r.latestStatus === "blocked")
    .map((r) => String(r.taskId));

  return `
    ${
      bucketEntries.length > 0
        ? `<section class="df-card df-card-tight">
            <div class="df-card-header">
              <div class="df-card-title">
                <span class="df-card-icon df-tone-amber">${icon("alertTriangle")}</span>
                <span>${esc(t("evals.failureBucketsTitle"))}</span>
              </div>
              <div id="ev-bucket-header-right" style="display:flex;align-items:center;gap:8px">
                ${renderMatrixBucketHeaderRight()}
              </div>
            </div>
            <div class="df-eval-bars">
              ${bucketEntries
                .map(([bucket, count]) => {
                  const active = evalState.matrixBucketFilter === bucket;
                  return `
                    <button type="button" class="df-eval-bar-row-btn ${active ? "is-active" : ""}" aria-pressed="${active}" data-matrix-bucket="${esc(bucket)}" title="${esc(t("evals.failureBucketFilterHint"))}">
                      <div class="df-eval-bar-meta">
                        <span class="mono">${esc(bucket)}</span>
                        <span class="mono"><strong>${count}</strong></span>
                      </div>
                      <div class="df-eval-bar-track"><span class="df-eval-bar-fill is-bad" style="width:${Math.max(8, Math.round((count / maxBucket) * 100))}%"></span></div>
                    </button>
                  `;
                })
                .join("")}
            </div>
          </section>`
        : ""
    }

    <section class="df-card df-card-tight">
      <div class="df-card-header">
        <div class="df-card-title">
          <span class="df-card-icon df-tone-accent">${icon("layers")}</span>
          <span>${esc(t("evals.matrixTitle"))}</span>
          <span class="df-nav-badge" id="ev-matrix-count">${rows.length}/${allRows.length}</span>
        </div>
        <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">
          <div class="df-eval-legend-inline">
            <span class="df-eval-cell-chip is-passed" aria-hidden="true">✓</span><span class="muted">${esc(t("evals.statusPassed"))}</span>
            <span class="df-eval-cell-chip is-retry" aria-hidden="true">↻</span><span class="muted">${esc(t("evals.statusRetryPassed"))}</span>
            <span class="df-eval-cell-chip is-failed" aria-hidden="true">✕</span><span class="muted">${esc(t("evals.statusFailed"))}</span>
            <span class="df-eval-cell-chip is-blocked" aria-hidden="true">⊘</span><span class="muted">${esc(t("evals.statusBlocked"))}</span>
          </div>
          ${
            failingLatestIds.length > 0
              ? `<button type="button" class="df-btn df-btn-sm" id="ev-matrix-rerun-failed">${icon("play")}<span>${esc(t("evals.rerunFailedBtn"))} (${failingLatestIds.length})</span></button>`
              : ""
          }
        </div>
      </div>

      <div class="df-eval-cases-toolbar">
        <div class="df-filter-chips">
          ${[
            ["all", `${t("traj.all")} (${counts.all})`, counts.all],
            ["failed", `${t("evals.filterFailingLatest")} (${counts.failed})`, counts.failed],
            ["flaky", `${t("evals.filterFlaky")} (${counts.flaky})`, counts.flaky],
            ["retry", `${t("evals.statusRetryPassed")} (${counts.retry})`, counts.retry],
            ["blocked", `${t("evals.statusBlocked")} (${counts.blocked})`, counts.blocked],
          ]
            .map(([val, lbl, cnt]) => {
              const active = evalState.matrixStatusFilter === val;
              const disabled = cnt === 0 && !active;
              return `<button type="button" class="df-filter-chip ${active ? "is-active" : ""}" aria-pressed="${active}" data-matrix-filter="${val}" ${disabled ? "disabled" : ""}>${esc(lbl)}</button>`;
            })
            .join("")}
        </div>
        <div class="df-search-wrap df-eval-search-wrap">
          <span class="df-search-icon">${icon("search")}</span>
          <input class="df-input df-input-sm" id="ev-matrix-search" value="${esc(evalState.matrixSearch)}" placeholder="${esc(t("evals.caseSearchPlaceholder"))}" />
          <button type="button" class="df-search-clear" id="ev-matrix-search-clear" aria-label="${esc(t("evals.clearSearch"))}" ${evalState.matrixSearch ? "" : "hidden"}>${icon("close")}</button>
        </div>
      </div>

      <div class="df-table-wrap df-eval-matrix-wrap">
        <table class="df-table df-eval-matrix-table">
          <thead>
            <tr>
              <th class="df-eval-sticky-col">${esc(t("evals.colTask"))}</th>
              ${m.columns
                .map(
                  (col) => `
                <th class="df-eval-matrix-colhead" title="${esc(`${col.runId} · ${t("evals.matrixColClickHint")}`)}">
                  <button type="button" class="df-eval-col-btn" data-matrix-col-run="${esc(col.runId)}">
                    <span class="mono">${esc(shortAxisLabel(col))}</span>
                    <span class="muted mono" style="font-size:10.5px">${fmtPct(col.reachablePassRate ?? col.passRate, 0)}</span>
                  </button>
                </th>
              `,
                )
                .join("")}
            </tr>
          </thead>
          <tbody id="ev-matrix-tbody">
            ${renderMatrixTbodyHtml(m, rows)}
          </tbody>
        </table>
      </div>
    </section>
  `;
}

// ==================== Phase 2: Runners, Live Jobs & Launch Modal ====================

function isJobTerminal(status) {
  return status === "completed" || status === "failed" || status === "cancelled";
}

function jobStatusLabel(status) {
  if (status === "queued") return t("evals.jobStatusQueued");
  if (status === "running") return t("evals.jobStatusRunning");
  if (status === "completed") return t("evals.jobStatusCompleted");
  if (status === "failed") return t("evals.jobStatusFailed");
  if (status === "cancelled") return t("evals.jobStatusCancelled");
  return String(status || "");
}

function jobStatusPillClass(status) {
  if (status === "completed") return "df-pill-green";
  if (status === "running") return "df-pill-blue";
  if (status === "queued") return "df-pill-accent";
  if (status === "failed") return "df-pill-red";
  if (status === "cancelled") return "df-pill-amber";
  return "";
}

function fmtLogClock(ts) {
  try {
    const d = new Date(Number(ts || Date.now()));
    const hh = String(d.getHours()).padStart(2, "0");
    const mm = String(d.getMinutes()).padStart(2, "0");
    const ss = String(d.getSeconds()).padStart(2, "0");
    return `${hh}:${mm}:${ss}`;
  } catch {
    return "--:--:--";
  }
}

function getOnlineRunners() {
  return (evalState.runners || []).filter((r) => r.online);
}

function getAvailableSuites(extraSuite = "") {
  const ordered = [];
  const seen = new Set();
  const add = (s) => {
    const v = String(s || "").trim();
    if (!v || seen.has(v)) return;
    seen.add(v);
    ordered.push(v);
  };
  if (extraSuite) add(extraSuite);
  for (const r of evalState.runners || []) {
    for (const s of r.suites || []) add(s);
  }
  for (const s of evalState.data?.suites || []) add(s.suite);
  for (const s of BUILTIN_SUITES) add(s);
  return ordered;
}

function recomputeActiveJobCount() {
  evalState.activeJobCount = (evalState.jobs || []).filter((j) => !isJobTerminal(j.status)).length;
}

const notifiedTerminalJobIds = new Set();

function recordTerminalJobNotified(jobId) {
  if (!jobId) return false;
  if (notifiedTerminalJobIds.has(jobId)) return false;
  notifiedTerminalJobIds.add(jobId);
  if (notifiedTerminalJobIds.size > 100) {
    const oldest = notifiedTerminalJobIds.values().next().value;
    if (oldest !== undefined) notifiedTerminalJobIds.delete(oldest);
  }
  return true;
}

function handleJobTerminalTransition(job, prevStatus, container, ctx) {
  if (!job?.jobId || !isJobTerminal(job.status)) return;
  if (!prevStatus || isJobTerminal(prevStatus)) return;
  if (!recordTerminalJobNotified(job.jobId)) return;
  if (!isEvalsViewActive(container)) return;
  if (job.status === "completed") {
    showToast(t("evals.jobCompletedToast"), "success");
    void loadEvalsData(container, ctx, { force: true });
    void ctx?.refreshSilently?.();
  } else {
    void loadEvalJobs(container, ctx, { silent: true });
  }
}

function getJobCompletedProgress(job) {
  const progress = job?.progress;
  if (!progress || typeof progress !== "object") return 0;
  if (Number.isFinite(Number(progress.completed))) return Number(progress.completed);
  return (
    Number(progress.passed || 0) + Number(progress.failed || 0) + Number(progress.blocked || 0)
  );
}

export function isStaleEvalJobUpdate(current, incoming) {
  if (!current || !incoming || current.jobId !== incoming.jobId) return false;
  const curTerm = isJobTerminal(current.status);
  const incTerm = isJobTerminal(incoming.status);
  if (curTerm && !incTerm) return true;
  if (!curTerm && incTerm) return false;
  const curUpdated = Number(current.updatedAt || current.finishedAt || 0);
  const incUpdated = Number(incoming.updatedAt || incoming.finishedAt || 0);
  if (curUpdated > 0 && incUpdated > 0 && incUpdated < curUpdated) return true;
  if (curUpdated === incUpdated) {
    const curCompleted = getJobCompletedProgress(current);
    const incCompleted = getJobCompletedProgress(incoming);
    if (curCompleted > incCompleted) return true;
    if (curCompleted === incCompleted && current.cancelRequested && !incoming.cancelRequested) {
      return true;
    }
  }
  return false;
}

function mergeEvalLogs(existingLogs, incomingLogs) {
  const existing = Array.isArray(existingLogs) ? existingLogs : [];
  const incoming = Array.isArray(incomingLogs) ? incomingLogs : [];
  if (incoming.length === 0) return existing;
  if (existing.length === 0) return incoming.slice(-500);
  const bySeq = new Map();
  for (const entry of existing) {
    if (entry && entry.seq !== undefined) bySeq.set(entry.seq, entry);
  }
  for (const entry of incoming) {
    if (entry && entry.seq !== undefined) bySeq.set(entry.seq, entry);
  }
  const merged = [...bySeq.values()].sort((a, b) => Number(a.seq || 0) - Number(b.seq || 0));
  return merged.length > 500 ? merged.slice(-500) : merged;
}

/**
 * Merges EvalJobLiveCase records aligned with `job-store.ts` (`taskId` + `updatedAt`).
 * All case statuses (`passed`, `retry_passed`, `failed`, `blocked`, `skipped`) are authoritative
 * by recency so newer retries or transitions (e.g. `failed@1 -> retry_passed@2 -> blocked@3`)
 * always win while older HTTP snapshots cannot overwrite newer outcomes.
 */
export function mergeEvalLiveCases(existingCases, incomingCases) {
  const existing = Array.isArray(existingCases) ? existingCases : [];
  const incoming = Array.isArray(incomingCases) ? incomingCases : [];
  if (incoming.length === 0) return existing;
  if (existing.length === 0) return [...incoming];
  const byId = new Map();
  for (const c of existing) {
    if (c?.taskId) byId.set(c.taskId, c);
  }
  for (const c of incoming) {
    if (!c?.taskId) continue;
    const prev = byId.get(c.taskId);
    if (!prev) {
      byId.set(c.taskId, c);
      continue;
    }
    const prevTs = Number(prev.updatedAt || 0);
    const incTs = Number(c.updatedAt || 0);
    if (prevTs > 0 && incTs > 0 && incTs < prevTs) continue;
    if (prevTs > 0 && incTs === 0) continue;
    byId.set(c.taskId, c);
  }
  return [...byId.values()];
}

function applyFetchedEvalJobsSnapshot(jobsResult, reqWsEvalSeq) {
  const fetched = Array.isArray(jobsResult?.jobs) ? jobsResult.jobs : [];
  const prevById = new Map();
  for (const prev of evalState.jobs) {
    if (prev?.jobId) prevById.set(prev.jobId, prev);
  }
  if (evalState.selectedJobDetail?.jobId) {
    const prev = prevById.get(evalState.selectedJobDetail.jobId);
    prevById.set(
      evalState.selectedJobDetail.jobId,
      mergeJobRecords(prev || null, evalState.selectedJobDetail),
    );
  }
  const mergedById = new Map();
  for (const job of fetched) {
    if (!job?.jobId) continue;
    mergedById.set(job.jobId, mergeJobRecords(prevById.get(job.jobId) || null, job));
  }
  // Keep bounded wsRecentJobs intact across concurrent list fetches so an older HTTP response
  // never loses WS updates that arrived after its reqWsEvalSeq.
  for (const [jid, entry] of wsRecentJobs.entries()) {
    if (entry.seq > reqWsEvalSeq) {
      mergedById.set(jid, mergeJobRecords(mergedById.get(jid) || null, entry.job));
    }
  }
  evalState.jobs = [...mergedById.values()].sort(
    (a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0),
  );
  evalState.runners = Array.isArray(jobsResult?.runners) ? jobsResult.runners : [];
  recomputeActiveJobCount();
  evalState.jobsLoaded = true;
  evalState.jobsError = "";

  if (!evalState.selectedJobId && evalState.jobs.length > 0) {
    const activeJob = evalState.jobs.find((j) => !isJobTerminal(j.status));
    evalState.selectedJobId = (activeJob || evalState.jobs[0]).jobId;
  }
  if (evalState.selectedJobId) {
    const found = evalState.jobs.find((j) => j.jobId === evalState.selectedJobId);
    if (found) {
      const prev =
        evalState.selectedJobDetail?.jobId === found.jobId ? evalState.selectedJobDetail : null;
      const merged = mergeJobRecords(prev, found);
      evalState.selectedJobDetail = {
        ...merged,
        logs: Array.isArray(merged.logs) ? merged.logs : [],
        liveCases: Array.isArray(merged.liveCases) ? merged.liveCases : [],
      };
    }
  }
}

function mergeJobRecords(prev, incoming) {
  const { summaryOnly: _summaryOnly, ...cleanJob } = incoming;
  if (!prev) {
    return {
      ...cleanJob,
      ...(Array.isArray(cleanJob.logs) ? { logs: cleanJob.logs.slice(-500) } : {}),
      ...(Array.isArray(cleanJob.liveCases) ? { liveCases: [...cleanJob.liveCases] } : {}),
    };
  }
  const stale = isStaleEvalJobUpdate(prev, cleanJob);
  const base = stale ? prev : { ...prev, ...cleanJob };
  const mergedLogs =
    Array.isArray(cleanJob.logs) || Array.isArray(prev.logs)
      ? mergeEvalLogs(prev.logs, cleanJob.logs)
      : undefined;
  const mergedCases =
    Array.isArray(cleanJob.liveCases) || Array.isArray(prev.liveCases)
      ? mergeEvalLiveCases(prev.liveCases, cleanJob.liveCases)
      : undefined;
  return {
    ...base,
    ...(mergedLogs !== undefined ? { logs: mergedLogs } : {}),
    ...(mergedCases !== undefined ? { liveCases: mergedCases } : {}),
  };
}

function hasActiveJobStream(jobId) {
  return (
    Boolean(jobId) &&
    jobStreamId === jobId &&
    ((jobWsUnsub !== null && consoleWs.isConnected()) ||
      (jobStream !== null && jobStream.readyState !== EventSource.CLOSED))
  );
}

function upsertJobRecord(job, { updateSelectedDetail = true } = {}) {
  if (!job?.jobId) return;
  const idx = evalState.jobs.findIndex((j) => j.jobId === job.jobId);
  if (idx >= 0) {
    evalState.jobs[idx] = mergeJobRecords(evalState.jobs[idx], job);
  } else {
    evalState.jobs.unshift(mergeJobRecords(null, job));
  }
  if (updateSelectedDetail && evalState.selectedJobId === job.jobId) {
    const prev =
      evalState.selectedJobDetail?.jobId === job.jobId ? evalState.selectedJobDetail : null;
    const merged = mergeJobRecords(prev, job);
    evalState.selectedJobDetail = {
      ...merged,
      logs: Array.isArray(merged.logs) ? merged.logs : [],
      liveCases: Array.isArray(merged.liveCases) ? merged.liveCases : [],
    };
  }
  recomputeActiveJobCount();
}

function syncJobsPolling(container, ctx) {
  const shouldPoll =
    isEvalsViewActive(container) &&
    (evalState.activeTab === "jobs" || evalState.activeJobCount > 0);
  if (!shouldPoll) {
    stopJobsPolling();
    detachEvalsWs();
    return;
  }
  if (!evalsTopicUnsub) {
    evalsTopicUnsub = consoleWs.subscribe("evals", (ev) => {
      if (!isEvalsViewActive(container)) {
        closeEvalJobStream();
        return;
      }
      if (ev?.kind === "job" && ev.job?.jobId) {
        wsEvalSeq += 1;
        const prevTracked = wsRecentJobs.get(ev.job.jobId)?.job;
        wsRecentJobs.delete(ev.job.jobId);
        wsRecentJobs.set(ev.job.jobId, {
          job: mergeJobRecords(prevTracked || null, ev.job),
          seq: wsEvalSeq,
        });
        while (wsRecentJobs.size > 100) {
          const oldest = wsRecentJobs.keys().next().value;
          if (oldest === undefined) break;
          wsRecentJobs.delete(oldest);
        }
        const isStreamedSelected =
          evalState.selectedJobId === ev.job.jobId && hasActiveJobStream(ev.job.jobId);
        const prevListJob = evalState.jobs.find((j) => j.jobId === ev.job.jobId);
        const prevStatus = prevListJob?.status ?? null;
        // Let the dedicated `eval:<jobId>` stream own selectedJobDetail & terminal transitions
        // to avoid duplicate inspector renders or swallowing the terminal toast.
        upsertJobRecord(ev.job, { updateSelectedDetail: !isStreamedSelected });
        patchJobListOnly(container, ctx);
        patchTopbarJobIndicators(container, ctx);
        if (!isStreamedSelected) {
          if (evalState.selectedJobId === ev.job.jobId) {
            patchJobInspectorOnly(container, ctx);
          }
          handleJobTerminalTransition(ev.job, prevStatus, container, ctx);
        }
      }
    });
  }
  if (!evalsStatusUnsub) {
    evalsStatusUnsub = consoleWs.onStatusChange((status, meta) => {
      if (!isEvalsViewActive(container)) {
        closeEvalJobStream();
        return;
      }
      if (status === "connected" && meta?.isReconnect) {
        void loadEvalJobs(container, ctx, { silent: true });
        if (
          evalState.activeTab === "jobs" &&
          evalState.selectedJobId &&
          evalState.selectedJobDetail &&
          !isJobTerminal(evalState.selectedJobDetail.status)
        ) {
          if (jobStream) {
            // Upgrade cleanly from SSE fallback back to the recovered shared WS.
            closeJobEventSourceOnly();
            connectJobStream(evalState.selectedJobId, container, ctx);
          }
          void loadJobDetail(evalState.selectedJobId, container, ctx);
        }
      }
      syncJobsPolling(container, ctx);
    });
  }
  // Keep a low-frequency 30s reconciliation poll when WS is connected so runner online status
  // and server-side timeout expirations (pruneAndExpire) never stall indefinitely.
  const desiredIntervalMs = consoleWs.isConnected() ? 30_000 : 5_000;
  if (jobsPollTimer && jobsPollIntervalMs === desiredIntervalMs) return;
  stopJobsPolling();
  jobsPollIntervalMs = desiredIntervalMs;
  jobsPollTimer = setInterval(() => {
    if (!isEvalsViewActive(container) || document.visibilityState !== "visible") {
      if (!isEvalsViewActive(container)) closeEvalJobStream();
      return;
    }
    void loadEvalJobs(container, ctx, { silent: true });
  }, desiredIntervalMs);
}

async function loadEvalJobs(container, ctx, { silent = false } = {}) {
  const seq = ++jobsLoadSeq;
  const reqWsEvalSeq = wsEvalSeq;
  if (!silent) {
    evalState.jobsLoading = true;
    evalState.jobsError = "";
  }
  try {
    const res = await api.listEvalJobs({ limit: 100, summaryOnly: true });
    if (seq !== jobsLoadSeq) return;
    applyFetchedEvalJobsSnapshot(res, reqWsEvalSeq);
    evalState.jobsLoading = false;

    if (isEvalsViewActive(container)) {
      patchJobsLiveUi(container, ctx);
      syncJobsPolling(container, ctx);
      if (evalState.activeTab === "jobs" && evalState.selectedJobId) {
        if (
          evalState.selectedJobDetail &&
          !isJobTerminal(evalState.selectedJobDetail.status) &&
          !hasActiveJobStream(evalState.selectedJobId) &&
          (consoleWs.isConnected() || typeof EventSource === "function")
        ) {
          connectJobStream(evalState.selectedJobId, container, ctx);
        }
        if (
          !loadedJobDetailIds.has(evalState.selectedJobId) &&
          inFlightJobDetailId !== evalState.selectedJobId
        ) {
          void loadJobDetail(evalState.selectedJobId, container, ctx);
        }
      }
    }
  } catch (err) {
    if (seq !== jobsLoadSeq) return;
    evalState.jobsLoading = false;
    if (!silent) {
      evalState.jobsError = err?.message || t("error.loadFailed");
      if (isEvalsViewActive(container) && evalState.activeTab === "jobs") {
        patchJobsLiveUi(container, ctx);
      }
    }
  }
}

async function loadJobDetail(jobId, container, ctx, { reconnectStream = true } = {}) {
  if (!jobId) return;
  const seq = ++jobDetailLoadSeq;
  inFlightJobDetailId = jobId;
  try {
    const res = await api.getEvalJob(jobId);
    if (
      seq !== jobDetailLoadSeq ||
      evalState.selectedJobId !== jobId ||
      !isEvalsViewActive(container)
    ) {
      return;
    }
    if (res?.job) {
      if (!res.job.summaryOnly) {
        loadedJobDetailIds.add(jobId);
      }
      const prevStatus =
        evalState.selectedJobDetail?.jobId === jobId
          ? evalState.selectedJobDetail.status
          : (evalState.jobs.find((j) => j.jobId === jobId)?.status ?? null);
      upsertJobRecord(res.job);
      const merged = evalState.selectedJobDetail;
      patchJobInspectorOnly(container, ctx);
      patchJobListOnly(container, ctx);
      patchTopbarJobIndicators(container, ctx);
      if (merged && isJobTerminal(merged.status)) {
        closeJobEventSourceOnly();
        handleJobTerminalTransition(merged, prevStatus, container, ctx);
      } else if (
        reconnectStream &&
        merged &&
        !isJobTerminal(merged.status) &&
        evalState.activeTab === "jobs" &&
        isEvalsViewActive(container) &&
        (consoleWs.isConnected() || typeof EventSource === "function")
      ) {
        connectJobStream(jobId, container, ctx);
      }
    }
  } catch (err) {
    if (
      seq !== jobDetailLoadSeq ||
      evalState.selectedJobId !== jobId ||
      !isEvalsViewActive(container)
    ) {
      return;
    }
    showToast(err?.message || t("error.loadFailed"), "error");
  } finally {
    if (inFlightJobDetailId === jobId && seq === jobDetailLoadSeq) {
      inFlightJobDetailId = "";
    }
  }
}

function connectJobStream(jobId, container, ctx) {
  if (!jobId || evalState.activeTab !== "jobs" || !isEvalsViewActive(container)) return;
  if (hasActiveJobStream(jobId)) {
    return;
  }

  closeJobEventSourceOnly();
  const sessionSeq = jobStreamSessionSeq;
  jobStreamId = jobId;

  const handleJobFrame = (nextJob) => {
    if (!nextJob || evalState.selectedJobId !== jobId || sessionSeq !== jobStreamSessionSeq) return;
    const prevStatus =
      evalState.selectedJobDetail?.jobId === jobId
        ? evalState.selectedJobDetail.status
        : (evalState.jobs.find((j) => j.jobId === jobId)?.status ?? null);
    upsertJobRecord(nextJob, { updateSelectedDetail: true });
    const latest = evalState.selectedJobDetail || nextJob;
    patchJobInspectorOnly(container, ctx);
    patchJobListOnly(container, ctx);
    patchTopbarJobIndicators(container, ctx);

    if (isJobTerminal(latest.status)) {
      closeJobEventSourceOnly();
      handleJobTerminalTransition(latest, prevStatus, container, ctx);
    }
  };

  const handleLogFrame = (entry) => {
    if (!entry || evalState.selectedJobId !== jobId || sessionSeq !== jobStreamSessionSeq) return;
    if (!evalState.selectedJobDetail || evalState.selectedJobDetail.jobId !== jobId) return;
    const logs = evalState.selectedJobDetail.logs || [];
    if (logs.some((l) => l.seq === entry.seq)) return;
    logs.push(entry);
    if (logs.length > 500) logs.splice(0, logs.length - 500);
    evalState.selectedJobDetail.logs = logs;
    appendLogLineToDom(container, entry);
  };

  const handleCaseFrame = (liveCase) => {
    if (!liveCase || evalState.selectedJobId !== jobId || sessionSeq !== jobStreamSessionSeq) {
      return;
    }
    if (!evalState.selectedJobDetail || evalState.selectedJobDetail.jobId !== jobId) return;
    const cases = mergeEvalLiveCases(evalState.selectedJobDetail.liveCases, [liveCase]);
    evalState.selectedJobDetail.liveCases = cases;
    patchLiveCasesInDom(container, cases);
  };

  const attachEventSource = () => {
    if (jobStream || jobStreamId !== jobId || sessionSeq !== jobStreamSessionSeq) return;
    if (typeof EventSource !== "function") {
      closeJobEventSourceOnly();
      void loadJobDetail(jobId, container, ctx, { reconnectStream: false });
      return;
    }
    const es = api.openEvalJobStream(jobId);
    jobStream = es;

    es.addEventListener("job", (ev) => {
      if (
        jobStream !== es ||
        evalState.selectedJobId !== jobId ||
        sessionSeq !== jobStreamSessionSeq
      ) {
        return;
      }
      try {
        handleJobFrame(JSON.parse(ev.data));
      } catch {
        // ignore
      }
    });

    es.addEventListener("log", (ev) => {
      if (
        jobStream !== es ||
        evalState.selectedJobId !== jobId ||
        sessionSeq !== jobStreamSessionSeq
      ) {
        return;
      }
      try {
        handleLogFrame(JSON.parse(ev.data));
      } catch {
        // ignore
      }
    });

    es.addEventListener("case", (ev) => {
      if (
        jobStream !== es ||
        evalState.selectedJobId !== jobId ||
        sessionSeq !== jobStreamSessionSeq
      ) {
        return;
      }
      try {
        handleCaseFrame(JSON.parse(ev.data));
      } catch {
        // ignore
      }
    });

    es.onerror = () => {
      if (jobStream !== es || sessionSeq !== jobStreamSessionSeq) return;
      const cur = evalState.selectedJobDetail;
      if (cur && cur.jobId === jobId && isJobTerminal(cur.status)) {
        closeJobEventSourceOnly();
        return;
      }
      if (es.readyState === EventSource.CLOSED) {
        closeJobEventSourceOnly();
        void loadJobDetail(jobId, container, ctx, { reconnectStream: false });
        return;
      }
      if (consoleWs.isConnected()) {
        // Shared WS recovered while SSE is retrying: switch back cleanly to WS and backfill detail.
        closeJobEventSourceOnly();
        connectJobStream(jobId, container, ctx);
        void loadJobDetail(jobId, container, ctx);
      }
    };
  };

  if (consoleWs.isConnected()) {
    jobWsUnsub = consoleWs.subscribe(`eval:${jobId}`, (ev) => {
      if (
        jobStreamId !== jobId ||
        evalState.selectedJobId !== jobId ||
        sessionSeq !== jobStreamSessionSeq
      ) {
        return;
      }
      if (ev?.kind === "job") {
        handleJobFrame(ev.job);
      } else if (ev?.kind === "log") {
        handleLogFrame(ev.entry);
      } else if (ev?.kind === "case") {
        handleCaseFrame(ev.liveCase);
      }
    });
    jobWsStatusUnsub = consoleWs.onStatusChange((status) => {
      if (jobStreamId !== jobId || sessionSeq !== jobStreamSessionSeq) return;
      if (status !== "connected") {
        if (jobWsUnsub) {
          jobWsUnsub();
          jobWsUnsub = null;
        }
        if (jobWsStatusUnsub) {
          jobWsStatusUnsub();
          jobWsStatusUnsub = null;
        }
        attachEventSource();
      }
    });
    return;
  }

  attachEventSource();
}

function openJobInspector(jobId, container, ctx, { skipRouteSync = false } = {}) {
  if (!jobId || !isEvalsViewActive(container)) return;
  const changed = evalState.selectedJobId !== jobId;
  if (changed) {
    closeJobEventSourceOnly();
    evalState.selectedJobId = jobId;
  }
  const existing = evalState.jobs.find((j) => j.jobId === jobId) || null;
  if (existing && (!evalState.selectedJobDetail || evalState.selectedJobDetail.jobId !== jobId)) {
    evalState.selectedJobDetail = existing;
  }
  if (!skipRouteSync) ctx?.onEvalRouteChange?.(false);
  patchJobListOnly(container, ctx);
  patchJobInspectorOnly(container, ctx);

  if (existing && !isJobTerminal(existing.status)) {
    connectJobStream(jobId, container, ctx);
    // Shared WS sends compact summary snapshots only; always fetch full historical logs/cases
    // via HTTP and merge losslessly with incoming live WS events.
    void loadJobDetail(jobId, container, ctx);
  } else {
    void loadJobDetail(jobId, container, ctx);
  }
}

function renderLogLineHtml(entry) {
  const lvl = ["error", "warn", "case"].includes(entry.level) ? entry.level : "info";
  return `<div class="df-eval-log-line is-${lvl}"><span class="df-eval-log-ts">${esc(fmtLogClock(entry.ts))}</span><span class="df-eval-log-msg">${esc(entry.text)}</span></div>`;
}

function appendLogLineToDom(container, entry) {
  const box = container?.querySelector("#ev-job-log-box");
  if (!box) return;
  box.querySelector(".df-eval-log-empty")?.remove();
  const wrap = document.createElement("div");
  wrap.innerHTML = renderLogLineHtml(entry);
  if (wrap.firstElementChild) box.appendChild(wrap.firstElementChild);
  while (box.childElementCount > 500) {
    box.firstElementChild?.remove();
  }
  if (evalState.autoScrollLogs) {
    box.scrollTop = box.scrollHeight;
  }
}

function renderLiveCaseChipHtml(c) {
  const tone =
    c.status === "passed" || c.status === "retry_passed"
      ? "is-passed"
      : c.status === "blocked"
        ? "is-blocked"
        : "is-failed";
  const sym =
    c.status === "passed"
      ? "✓"
      : c.status === "retry_passed"
        ? "↻"
        : c.status === "blocked"
          ? "⊘"
          : "✕";
  const dur =
    c.durationSec !== null && c.durationSec !== undefined ? ` · ${fmtSec(c.durationSec)}` : "";
  const title = `${c.taskId} · ${c.status}${dur}${c.error ? ` · ${c.error}` : ""}`;
  return `<span class="df-eval-live-case-chip ${tone}" title="${esc(title)}"><span>${sym}</span><span class="mono">${esc(c.taskId)}</span>${dur ? `<span class="muted mono">${esc(fmtSec(c.durationSec))}</span>` : ""}</span>`;
}

function patchLiveCasesInDom(container, cases) {
  const wrap = container?.querySelector("#ev-job-live-cases-wrap");
  if (!wrap) return;
  if (!cases || cases.length === 0) {
    wrap.hidden = true;
    return;
  }
  wrap.hidden = false;
  const list = wrap.querySelector("#ev-job-live-cases");
  if (list) list.innerHTML = cases.map(renderLiveCaseChipHtml).join("");
  const badge = wrap.querySelector("#ev-job-live-cases-count");
  if (badge) badge.textContent = String(cases.length);
}

function getMatchingOnlineRunnersForJob(job) {
  if (!job) return [];
  return getOnlineRunners().filter(
    (r) => (r.suites || []).includes(job.suite) && (!job.runnerId || r.runnerId === job.runnerId),
  );
}

function renderActiveJobBannerHtml() {
  if (evalState.activeJobCount <= 0 || evalState.activeTab === "jobs") return "";
  const activeJob = (evalState.jobs || []).find((j) => !isJobTerminal(j.status));
  if (!activeJob) return "";
  const p = activeJob.progress || {};
  const waitingNoRunner =
    activeJob.status === "queued" && getMatchingOnlineRunnersForJob(activeJob).length === 0;
  const progText =
    p.total && p.total > 0
      ? `${p.completed || 0}/${p.total}`
      : p.completed > 0
        ? `${p.completed} done`
        : jobStatusLabel(activeJob.status);
  return `
    <div class="df-eval-active-banner${waitingNoRunner ? " is-waiting" : ""}" id="ev-active-banner" role="status">
      <div class="df-eval-active-banner-left">
        <span class="df-eval-runner-dot ${waitingNoRunner ? "" : "is-online"}" aria-hidden="true"></span>
        <strong>${esc(t(waitingNoRunner ? "evals.jobQueuedWaitingBanner" : "evals.jobActiveBanner"))}</strong>
        <span class="df-pill ${jobStatusPillClass(activeJob.status)}">${esc(jobStatusLabel(activeJob.status))}</span>
        <span class="mono">${esc(suiteDisplayName(activeJob.suite))}</span>
        <span class="muted mono">${esc(progText)}${p.currentTaskId ? ` · #${esc(p.currentTaskId)}` : ""}</span>
        ${evalState.activeJobCount > 1 ? `<span class="df-pill">+${evalState.activeJobCount - 1}</span>` : ""}
      </div>
      <button type="button" class="df-btn df-btn-sm" id="ev-open-active-job" data-jump-job="${esc(activeJob.jobId)}">
        ${icon("activity")}<span>${esc(t("evals.jobOpenLive"))}</span>
      </button>
    </div>
  `;
}

function renderRunnerStatusPillInner() {
  const onlineCount = getOnlineRunners().length;
  return `
    <span class="df-eval-runner-dot ${onlineCount > 0 ? "is-online" : ""}" aria-hidden="true"></span>
    <span>${esc(onlineCount > 0 ? `${onlineCount} ${t("evals.runnersOnline")}` : t("evals.noRunnersOnline"))}</span>
  `;
}

function renderRunnersCardInnerHtml() {
  const runners = evalState.runners || [];
  const onlineCount = getOnlineRunners().length;
  const setupCmd = `DUOFLOW_SERVER_URL=${window.location.origin} DUOFLOW_TOKEN=<your-token> pnpm eval:runner`;

  return `
    <div class="df-card-header">
      <div class="df-card-title">
        <span class="df-card-icon ${onlineCount > 0 ? "df-tone-green" : "df-tone-blue"}">${icon("server")}</span>
        <span>${esc(t("evals.runnersSection"))}</span>
        <span class="df-nav-badge">${onlineCount}/${runners.length}</span>
      </div>
      <button type="button" class="df-btn df-btn-ghost df-btn-sm" id="ev-refresh-jobs">${icon("refresh")}<span>${esc(t("common.refresh"))}</span></button>
    </div>
    ${
      runners.length > 0
        ? `<div class="df-eval-runners-grid">
            ${runners
              .map((r) => {
                const statusLabel = !r.online
                  ? t("evals.runnerOffline")
                  : r.busy
                    ? t("evals.runnerBusy")
                    : t("evals.runnerIdle");
                const statusCls = !r.online ? "" : r.busy ? "df-pill-amber" : "df-pill-green";
                const hostMeta = [r.capabilities?.platform, r.capabilities?.host]
                  .filter(Boolean)
                  .join(" · ");
                return `
                  <div class="df-eval-runner-card ${r.online ? "" : "is-offline"}">
                    <div class="df-eval-runner-card-head">
                      <span class="df-eval-runner-name">
                        <span class="df-eval-runner-dot ${r.online ? "is-online" : ""}" aria-hidden="true"></span>
                        <span class="truncate" title="${esc(r.runnerName)}">${esc(r.runnerName)}</span>
                      </span>
                      <span class="df-pill ${statusCls}">${esc(statusLabel)}</span>
                    </div>
                    <div class="muted" style="font-size:11.5px;display:flex;justify-content:space-between;gap:8px">
                      <span class="mono truncate" title="${esc(r.runnerId)}">${esc(hostMeta || r.runnerId)}</span>
                      <span title="${esc(formatTime(r.lastSeenAt))}">${esc(formatRelativeTime(r.lastSeenAt, getLocale()))}</span>
                    </div>
                    <div class="df-eval-runner-suites">
                      ${(r.suites || [])
                        .map(
                          (s) =>
                            `<button type="button" class="df-pill mono" style="cursor:pointer" data-quick-run-suite="${esc(s)}" data-quick-run-runner="${esc(r.runnerId)}" title="${esc(t("evals.runEvalBtn"))}">${esc(suiteDisplayName(s))}</button>`,
                        )
                        .join("")}
                    </div>
                  </div>
                `;
              })
              .join("")}
          </div>`
        : ""
    }
    ${
      onlineCount === 0
        ? `<div style="padding:14px 16px 16px;display:flex;flex-direction:column;gap:8px;${runners.length > 0 ? "border-top:1px solid var(--border)" : ""}">
            <div style="font-size:13px;font-weight:500">${esc(t("evals.runnerSetupTitle"))}</div>
            <div class="muted" style="font-size:12px">${esc(t("evals.runnerSetupHint"))}</div>
            <div class="df-eval-empty-cli" style="margin-top:2px;max-width:100%">
              <code class="mono">${esc(setupCmd)}</code>
              <button type="button" class="df-btn df-btn-sm" id="ev-copy-runner-cmd" data-copy-cmd="${esc(setupCmd)}">${icon("copy")}<span>${esc(t("common.copy"))}</span></button>
            </div>
          </div>`
        : ""
    }
  `;
}

function renderJobListItemsHtml() {
  const jobs = evalState.jobs || [];
  if (jobs.length === 0) {
    return renderEmptyState({
      iconName: "activity",
      title: t("evals.jobsEmptyTitle"),
      hint: t("evals.jobsEmptyHint"),
      compact: true,
      actionHtml: `<button type="button" class="df-btn df-btn-primary df-btn-sm" data-open-run-modal>${icon("play")}<span>${esc(t("evals.runEvalBtn"))}</span></button>`,
    });
  }
  return `
    <div class="df-eval-job-list">
      ${jobs
        .map((j) => {
          const active = j.jobId === evalState.selectedJobId;
          const p = j.progress || {};
          const taskTag = j.options?.taskIds?.length ? `${j.options.taskIds.length} tasks` : "";
          const progSummary =
            p.total && p.total > 0
              ? `${p.passed || 0}/${p.total}`
              : p.completed > 0
                ? `${p.passed || 0}/${p.completed}`
                : "";
          return `
            <button type="button" class="df-eval-job-item ${active ? "is-selected" : ""}" data-select-job="${esc(j.jobId)}">
              <div class="df-eval-job-item-top">
                <strong class="truncate">${esc(suiteDisplayName(j.suite))}</strong>
                <span class="df-pill ${jobStatusPillClass(j.status)}">${esc(jobStatusLabel(j.status))}</span>
              </div>
              ${
                j.options?.label || taskTag || j.options?.model
                  ? `<div class="muted truncate" style="font-size:11.5px">${esc([j.options?.label, taskTag, j.options?.model].filter(Boolean).join(" · "))}</div>`
                  : ""
              }
              <div class="df-eval-job-item-meta">
                <span class="mono truncate">${esc(j.claimedBy?.runnerName || j.runnerId || "auto")}${progSummary ? ` · ${progSummary}` : ""}</span>
                <span title="${esc(formatTime(j.createdAt))}">${esc(formatRelativeTime(j.createdAt, getLocale()))}</span>
              </div>
            </button>
          `;
        })
        .join("")}
    </div>
  `;
}

function renderJobInspectorHtml(job) {
  if (!job) {
    return renderEmptyState({
      iconName: "terminal",
      title: t("evals.jobSelectHint"),
      compact: true,
    });
  }

  const p = job.progress || {};
  const isActive = !isJobTerminal(job.status);
  const matchingOnlineRunners = getMatchingOnlineRunnersForJob(job);
  const queuedNoRunner = job.status === "queued" && matchingOnlineRunners.length === 0;
  const pct =
    p.total && p.total > 0
      ? Math.min(100, Math.round(((p.completed || 0) / p.total) * 100))
      : job.status === "completed"
        ? 100
        : job.status === "running"
          ? 28
          : job.status === "queued"
            ? 0
            : 100;
  const fillTone =
    job.status === "completed"
      ? "is-done"
      : job.status === "failed"
        ? "is-failed"
        : job.status === "cancelled"
          ? "is-cancelled"
          : "";
  const logs = job.logs || [];
  const liveCases = job.liveCases || [];
  const elapsedSec =
    job.startedAt && (job.finishedAt || isActive)
      ? Math.max(0, ((job.finishedAt || Date.now()) - job.startedAt) / 1000)
      : null;

  return `
    <div class="df-card-header">
      <div class="df-card-title" style="min-width:0">
        <span class="df-card-icon df-tone-accent">${icon("terminal")}</span>
        <span class="truncate">${esc(suiteDisplayName(job.suite))}</span>
        <span class="df-pill ${jobStatusPillClass(job.status)}">${esc(jobStatusLabel(job.status))}</span>
      </div>
      <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
        ${
          job.resultRunId
            ? `<button type="button" class="df-btn df-btn-primary df-btn-sm" id="ev-job-open-report" data-open-job-run="${esc(job.resultRunId)}" data-open-job-suite="${esc(job.suite)}">${icon("evals")}<span>${esc(t("evals.jobViewReport"))}</span></button>`
            : ""
        }
        ${
          isActive
            ? `<button type="button" class="df-btn df-btn-ghost-danger df-btn-sm" id="ev-job-cancel" data-cancel-job="${esc(job.jobId)}" ${job.cancelRequested ? "disabled" : ""}>${icon("stop")}<span>${esc(job.cancelRequested ? t("evals.jobCancelRequested") : t("evals.jobCancelBtn"))}</span></button>`
            : ""
        }
      </div>
    </div>

    <div class="df-eval-job-detail-body">
      <div class="muted" style="display:flex;flex-wrap:wrap;gap:8px 14px;font-size:12px">
        <span class="mono">${esc(job.jobId)}</span>
        ${job.claimedBy ? `<span>Runner: <strong class="mono">${esc(job.claimedBy.runnerName)}</strong></span>` : ""}
        ${job.options?.label ? `<span>${esc(job.options.label)}</span>` : ""}
        ${job.options?.model ? `<span class="df-pill mono">${esc(job.options.model)}</span>` : ""}
        ${job.options?.taskIds?.length ? `<span class="df-pill mono">${job.options.taskIds.length} tasks</span>` : ""}
        ${elapsedSec !== null ? `<span class="mono">${fmtSec(elapsedSec)}</span>` : ""}
      </div>

      ${
        job.error
          ? `<div class="df-alert df-alert-error is-compact" role="alert">${icon("alert")}<span style="overflow-wrap:anywhere">${esc(job.error)}</span></div>`
          : ""
      }

      ${
        queuedNoRunner
          ? `<div class="df-eval-run-modal-warn" role="status">${icon("alertTriangle")}<span style="overflow-wrap:anywhere">${esc(t("evals.jobQueuedNoRunnerWarn"))}</span></div>`
          : job.status === "queued"
            ? `<div class="muted" style="font-size:12px">${esc(t("evals.jobQueuedWaitingBusy"))}</div>`
            : ""
      }

      <div class="df-eval-progress-wrap">
        <div class="df-eval-progress-head">
          <span class="mono">${esc(p.phase || job.status)}${p.currentTaskId ? ` · #${esc(p.currentTaskId)}` : ""}</span>
          <span class="mono">
            ${p.passed || 0} ✓ · ${p.failed || 0} ✕${p.blocked ? ` · ${p.blocked} ⊘` : ""}
            ${p.total ? ` (${p.completed || 0}/${p.total})` : p.completed ? ` (${p.completed})` : ""}
          </span>
        </div>
        <div class="df-eval-progress-track${job.status === "queued" ? " is-queued" : ""}">
          <div class="df-eval-progress-fill ${fillTone}" style="width:${pct}%"></div>
        </div>
      </div>

      <div id="ev-job-live-cases-wrap" ${liveCases.length === 0 ? "hidden" : ""}>
        <div class="df-eval-drawer-section-title" style="margin-bottom:6px">
          <span>${esc(t("evals.jobLiveCases"))}</span>
          <span class="df-nav-badge" id="ev-job-live-cases-count">${liveCases.length}</span>
        </div>
        <div class="df-eval-live-cases" id="ev-job-live-cases">
          ${liveCases.map(renderLiveCaseChipHtml).join("")}
        </div>
      </div>

      <div>
        <div class="df-eval-drawer-section-title" style="margin-bottom:6px">
          <span>${esc(t("evals.jobLiveLogs"))}</span>
          <label style="display:inline-flex;align-items:center;gap:5px;font-size:11.5px;text-transform:none;letter-spacing:0;cursor:pointer;color:var(--text-secondary)">
            <input type="checkbox" id="ev-job-autoscroll" ${evalState.autoScrollLogs ? "checked" : ""} />
            <span>${esc(t("evals.jobAutoScroll"))}</span>
          </label>
        </div>
        <div class="df-eval-log-box" id="ev-job-log-box" role="log" aria-live="polite">
          ${
            logs.length > 0
              ? logs.map(renderLogLineHtml).join("")
              : `<div class="muted df-eval-log-empty">${esc(t("evals.jobNoLogsYet"))}</div>`
          }
        </div>
      </div>
    </div>
  `;
}

function renderJobsTab() {
  const selectedJob =
    (evalState.selectedJobDetail?.jobId === evalState.selectedJobId
      ? evalState.selectedJobDetail
      : null) ||
    evalState.jobs.find((j) => j.jobId === evalState.selectedJobId) ||
    null;

  return `
    <section class="df-card df-card-tight" id="ev-runners-card">
      ${renderRunnersCardInnerHtml()}
    </section>

    <div class="df-eval-jobs-layout">
      <section class="df-card df-card-tight">
        <div class="df-card-header">
          <div class="df-card-title">
            <span class="df-card-icon df-tone-blue">${icon("activity")}</span>
            <span>${esc(t("evals.jobsListTitle"))}</span>
            <span class="df-nav-badge" id="ev-jobs-count-badge">${evalState.jobs.length}</span>
          </div>
        </div>
        <div id="ev-job-list-body">
          ${renderJobListItemsHtml()}
        </div>
      </section>

      <section class="df-card df-card-tight" id="ev-job-inspector">
        ${renderJobInspectorHtml(selectedJob)}
      </section>
    </div>
  `;
}

function patchTopbarJobIndicators(container, ctx) {
  if (!container) return;
  const pill = container.querySelector("#ev-runner-pill");
  if (pill) pill.innerHTML = renderRunnerStatusPillInner();

  const tabBadge = container.querySelector("#ev-jobs-tab-badge");
  if (tabBadge) {
    tabBadge.textContent = String(evalState.activeJobCount);
    tabBadge.hidden = evalState.activeJobCount <= 0;
  }

  const bannerSlot = container.querySelector("#ev-active-banner-slot");
  if (bannerSlot) {
    bannerSlot.innerHTML = renderActiveJobBannerHtml();
    bannerSlot.querySelector("#ev-open-active-job")?.addEventListener("click", (e) => {
      const jid = e.currentTarget.getAttribute("data-jump-job") || "";
      evalState.activeTab = "jobs";
      if (jid) evalState.selectedJobId = jid;
      ctx?.onEvalRouteChange?.(true);
      renderEvalsShell(container, ctx, { preserveDrawer: true });
      if (jid) openJobInspector(jid, container, ctx, { skipRouteSync: true });
    });
  }
}

function patchJobListOnly(container, ctx) {
  if (!container || evalState.activeTab !== "jobs") return;
  const listBody = container.querySelector("#ev-job-list-body");
  if (listBody) {
    listBody.innerHTML = renderJobListItemsHtml();
    bindJobListEvents(listBody, container, ctx);
  }
  const badge = container.querySelector("#ev-jobs-count-badge");
  if (badge) badge.textContent = String(evalState.jobs.length);
}

function patchJobInspectorOnly(container, ctx) {
  if (!container || evalState.activeTab !== "jobs") return;
  const inspector = container.querySelector("#ev-job-inspector");
  if (!inspector) return;
  const prevBox = inspector.querySelector("#ev-job-log-box");
  const prevScrollTop = prevBox ? prevBox.scrollTop : 0;
  const job =
    (evalState.selectedJobDetail?.jobId === evalState.selectedJobId
      ? evalState.selectedJobDetail
      : null) ||
    evalState.jobs.find((j) => j.jobId === evalState.selectedJobId) ||
    null;
  inspector.innerHTML = renderJobInspectorHtml(job);
  bindJobInspectorEvents(inspector, container, ctx);
  const nextBox = inspector.querySelector("#ev-job-log-box");
  if (nextBox) {
    nextBox.scrollTop = evalState.autoScrollLogs ? nextBox.scrollHeight : prevScrollTop;
  }
}

function patchJobsLiveUi(container, ctx) {
  patchTopbarJobIndicators(container, ctx);
  if (evalState.activeTab !== "jobs") return;
  const runnersCard = container.querySelector("#ev-runners-card");
  if (runnersCard) {
    runnersCard.innerHTML = renderRunnersCardInnerHtml();
    bindRunnersCardEvents(runnersCard, container, ctx);
  }
  patchJobListOnly(container, ctx);
  if (!jobStream || jobStreamId !== evalState.selectedJobId) {
    patchJobInspectorOnly(container, ctx);
  }
}

function bindRunnersCardEvents(runnersCard, container, ctx) {
  if (!runnersCard) return;
  runnersCard.querySelector("#ev-refresh-jobs")?.addEventListener("click", () => {
    void loadEvalJobs(container, ctx, { silent: false });
  });
  runnersCard.querySelector("#ev-copy-runner-cmd")?.addEventListener("click", (e) => {
    const cmd = e.currentTarget.getAttribute("data-copy-cmd");
    if (cmd) void safeCopy(cmd, e.currentTarget);
  });
  runnersCard.querySelectorAll("[data-quick-run-suite]").forEach((btn) => {
    btn.addEventListener("click", () => {
      openRunEvalModal(container, ctx, {
        suite: btn.getAttribute("data-quick-run-suite") || "",
        runnerId: btn.getAttribute("data-quick-run-runner") || "",
      });
    });
  });
}

function bindJobListEvents(listBody, container, ctx) {
  if (!listBody) return;
  listBody.querySelectorAll("[data-select-job]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const jid = btn.getAttribute("data-select-job") || "";
      if (jid) openJobInspector(jid, container, ctx);
    });
  });
  listBody.querySelectorAll("[data-open-run-modal]").forEach((btn) => {
    btn.addEventListener("click", () => {
      openRunEvalModal(container, ctx, { suite: evalState.selectedSuite });
    });
  });
}

function bindJobInspectorEvents(inspector, container, ctx) {
  if (!inspector) return;
  inspector.querySelector("#ev-job-autoscroll")?.addEventListener("change", (e) => {
    evalState.autoScrollLogs = Boolean(e.target.checked);
    if (evalState.autoScrollLogs) {
      const box = inspector.querySelector("#ev-job-log-box");
      if (box) box.scrollTop = box.scrollHeight;
    }
  });
  inspector.querySelector("#ev-job-cancel")?.addEventListener("click", async (e) => {
    const btn = e.currentTarget;
    const jid = btn.getAttribute("data-cancel-job");
    if (!jid || btn.disabled) return;
    setButtonBusy(btn, true);
    try {
      const res = await api.cancelEvalJob(jid);
      if (res?.job) {
        upsertJobRecord(res.job);
        patchJobInspectorOnly(container, ctx);
        patchJobListOnly(container, ctx);
        patchTopbarJobIndicators(container, ctx);
      }
      showToast(t("evals.jobCancelledToast"), "info");
    } catch (err) {
      showToast(err?.message || t("error.loadFailed"), "error");
      setButtonBusy(btn, false);
    }
  });
  inspector.querySelector("#ev-job-open-report")?.addEventListener("click", async (e) => {
    const runId = e.currentTarget.getAttribute("data-open-job-run");
    const suite = e.currentTarget.getAttribute("data-open-job-suite") || "";
    if (!runId) return;
    closeJobEventSourceOnly();
    if (suite) evalState.selectedSuite = suite;
    evalState.activeTab = "scoreboard";
    evalState.selectedRunId = runId;
    ctx?.onEvalRouteChange?.(true);
    await loadEvalsData(container, ctx, { force: true });
    openRunDrawer(runId, container, ctx);
  });
}

function bindJobsTabEvents(pageRoot, container, ctx) {
  bindRunnersCardEvents(pageRoot.querySelector("#ev-runners-card"), container, ctx);
  bindJobListEvents(pageRoot.querySelector("#ev-job-list-body"), container, ctx);
  bindJobInspectorEvents(pageRoot.querySelector("#ev-job-inspector"), container, ctx);
  const logBox = pageRoot.querySelector("#ev-job-log-box");
  if (logBox && evalState.autoScrollLogs) {
    logBox.scrollTop = logBox.scrollHeight;
  }
}

function openRunEvalModal(container, ctx, prefill = {}) {
  const prevFocused = document.activeElement;
  const availableSuites = getAvailableSuites(prefill.suite || evalState.selectedSuite);
  const initialSuite = prefill.suite || evalState.selectedSuite || availableSuites[0] || "";
  const initialTaskIds = Array.isArray(prefill.taskIds) ? prefill.taskIds.join(", ") : "";
  const initialLabel = prefill.label || "";
  const initialModel = prefill.model || "";
  const initialRunnerId = prefill.runnerId || "";

  const host = document.createElement("div");
  host.className = "df-modal-backdrop";
  host.innerHTML = `
    <form class="df-dialog-modal df-eval-run-modal" role="dialog" aria-modal="true" aria-labelledby="ev-run-modal-title">
      <div class="df-dialog-head">
        <h2 class="df-dialog-title" id="ev-run-modal-title">${esc(t("evals.modalRunTitle"))}</h2>
        <button type="button" class="df-btn df-btn-ghost df-btn-sm df-btn-icon" data-ev-modal-close aria-label="${esc(t("common.close"))}">${icon("close")}</button>
      </div>

      <div class="df-eval-run-modal-body">
        <div class="df-field">
          <label for="ev-run-suite">${esc(t("evals.modalSuiteLabel"))}</label>
          <select class="df-select" id="ev-run-suite">
            ${availableSuites
              .map((s) => {
                const label = suiteDisplayName(s);
                const text = label === s ? s : `${label} (${s})`;
                return `<option value="${esc(s)}" ${s === initialSuite ? "selected" : ""}>${esc(text)}</option>`;
              })
              .join("")}
          </select>
        </div>

        <div class="df-field">
          <label for="ev-run-runner">${esc(t("evals.modalRunnerLabel"))}</label>
          <select class="df-select" id="ev-run-runner"></select>
        </div>

        <div class="df-eval-run-modal-warn" id="ev-run-no-runner-warn" hidden>
          ${icon("alertTriangle")}
          <span>${esc(t("evals.modalNoRunnerWarn"))}</span>
        </div>

        <div class="df-field">
          <label for="ev-run-task-ids">${esc(t("evals.modalTaskIdsLabel"))}</label>
          <textarea class="df-input mono" id="ev-run-task-ids" rows="2" placeholder="${esc(t("evals.modalTaskIdsPlaceholder"))}">${esc(initialTaskIds)}</textarea>
        </div>

        <div class="df-eval-run-modal-grid">
          <div class="df-field">
            <label for="ev-run-label">${esc(t("evals.modalLabelField"))}</label>
            <input class="df-input" id="ev-run-label" value="${esc(initialLabel)}" placeholder="${esc(t("evals.modalLabelPlaceholder"))}" />
          </div>
          <div class="df-field">
            <label for="ev-run-model">${esc(t("evals.modalModelLabel"))}</label>
            <input class="df-input mono" id="ev-run-model" value="${esc(initialModel)}" placeholder="${esc(t("evals.modalModelPlaceholder"))}" />
          </div>
        </div>

        <div class="df-eval-run-modal-grid">
          <div class="df-field">
            <label for="ev-run-verdict">${esc(t("evals.verdictLabel"))}</label>
            <select class="df-select" id="ev-run-verdict">
              ${["experiment", "baseline", "ship", "reject"]
                .map((v) => `<option value="${v}">${esc(verdictLabel(v))}</option>`)
                .join("")}
            </select>
          </div>
          <div class="df-field" id="ev-run-repeat-wrap" hidden>
            <label for="ev-run-repeat">${esc(t("evals.modalRepeatLabel"))}</label>
            <input class="df-input mono" id="ev-run-repeat" type="number" min="1" max="10" value="1" />
          </div>
        </div>

        <div class="df-eval-run-modal-grid" id="ev-run-live-opts" hidden>
          <div class="df-field">
            <label for="ev-run-tier">${esc(t("evals.modalTierLabel"))}</label>
            <select class="df-select" id="ev-run-tier">
              <option value="smoke">smoke</option>
              <option value="standard" selected>standard</option>
              <option value="full">full</option>
            </select>
          </div>
          <div class="df-field">
            <label for="ev-run-mode">${esc(t("evals.modalModeLabel"))}</label>
            <select class="df-select" id="ev-run-mode">
              <option value="headless" selected>headless</option>
              <option value="headed">headed</option>
            </select>
          </div>
        </div>
      </div>

      <div class="df-dialog-footer">
        <button type="button" class="df-btn df-btn-sm" data-ev-modal-close>${esc(t("common.cancel"))}</button>
        <button type="submit" class="df-btn df-btn-primary df-btn-sm" id="ev-run-submit">${icon("play")}<span>${esc(t("evals.modalSubmitBtn"))}</span></button>
      </div>
    </form>
  `;
  document.body.appendChild(host);

  const form = host.querySelector("form");
  const suiteSelect = host.querySelector("#ev-run-suite");
  const runnerSelect = host.querySelector("#ev-run-runner");
  const warnEl = host.querySelector("#ev-run-no-runner-warn");
  const liveOptsEl = host.querySelector("#ev-run-live-opts");
  const repeatWrapEl = host.querySelector("#ev-run-repeat-wrap");
  const submitBtn = host.querySelector("#ev-run-submit");

  const syncModalSuiteContext = (preferredRunner = "") => {
    const suite = suiteSelect.value;
    const matchingRunners = (evalState.runners || []).filter((r) =>
      (r.suites || []).includes(suite),
    );
    const matchingOnline = matchingRunners.filter((r) => r.online);
    runnerSelect.innerHTML = [
      `<option value="">${esc(t("evals.modalRunnerAuto"))}</option>`,
      ...matchingRunners.map((r) => {
        const tag = !r.online
          ? t("evals.runnerOffline")
          : r.busy
            ? t("evals.runnerBusy")
            : t("evals.runnerIdle");
        const selected = preferredRunner && preferredRunner === r.runnerId ? "selected" : "";
        return `<option value="${esc(r.runnerId)}" ${selected}>${esc(r.runnerName)} (${esc(tag)})</option>`;
      }),
    ].join("");
    if (warnEl) warnEl.hidden = matchingOnline.length > 0;

    const isLiveStream = suite === "agent-eval-live-stream-live";
    const supportsRepeat =
      isLiveStream ||
      matchingRunners.some((r) => (r.capabilities?.supportsRepeat || []).includes(suite));
    if (liveOptsEl) liveOptsEl.hidden = !isLiveStream;
    if (repeatWrapEl) repeatWrapEl.hidden = !supportsRepeat;
  };

  syncModalSuiteContext(initialRunnerId);
  suiteSelect.addEventListener("change", () => syncModalSuiteContext(""));

  let closed = false;
  let untrap = () => {};
  const close = (restoreFocus = true) => {
    if (closed) return;
    closed = true;
    untrap();
    host.remove();
    if (restoreFocus && prevFocused && document.contains(prevFocused)) {
      prevFocused.focus();
    }
  };
  untrap = bindModalFocusTrap(form, () => close(true));
  host.addEventListener("click", (e) => {
    if (e.target === host) close(true);
  });
  host.querySelectorAll("[data-ev-modal-close]").forEach((btn) => {
    btn.addEventListener("click", () => close(true));
  });

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (submitBtn.disabled) return;
    const suite = suiteSelect.value;
    if (!suite) return;
    const runnerId = runnerSelect.value || undefined;
    const rawIds = host.querySelector("#ev-run-task-ids")?.value || "";
    const taskIds = rawIds
      .split(/[\s,]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    const label = host.querySelector("#ev-run-label")?.value.trim() || "";
    const model = host.querySelector("#ev-run-model")?.value.trim() || "";
    const verdict = host.querySelector("#ev-run-verdict")?.value || "experiment";
    const options = {
      verdict,
      ...(taskIds.length > 0 ? { taskIds } : {}),
      ...(label ? { label } : {}),
      ...(model ? { model } : {}),
    };
    if (!liveOptsEl.hidden) {
      const tier = host.querySelector("#ev-run-tier")?.value;
      const mode = host.querySelector("#ev-run-mode")?.value;
      if (tier) options.tier = tier;
      if (mode) options.mode = mode;
    }
    if (!repeatWrapEl.hidden) {
      const rep = Number(host.querySelector("#ev-run-repeat")?.value || "1");
      if (Number.isInteger(rep) && rep > 1) options.repeat = Math.min(10, rep);
    }

    setButtonBusy(submitBtn, true);
    try {
      const res = await api.createEvalJob({
        suite,
        ...(runnerId ? { runnerId } : {}),
        options,
      });
      close(false);
      if (isEvalDrawerOpen()) closeEvalDrawer(false);
      if (res?.job) {
        upsertJobRecord(res.job);
        evalState.selectedJobId = res.job.jobId;
        evalState.selectedJobDetail = res.job;
      }
      evalState.activeTab = "jobs";
      ctx?.onEvalRouteChange?.(true);
      renderEvalsShell(container, ctx, { preserveDrawer: false });
      syncJobsPolling(container, ctx);
      if (res?.job?.jobId) {
        connectJobStream(res.job.jobId, container, ctx);
      }
      showToast(t("evals.jobQueuedToast"), "success");
    } catch (err) {
      setButtonBusy(submitBtn, false);
      showToast(err?.message || t("error.loadFailed"), "error");
    }
  });

  suiteSelect.focus();
}

function renderEvalsShell(container, ctx, { preserveDrawer = false } = {}) {
  if (container) activeContainer = container;
  if (ctx) activeCtx = ctx;

  if (!evalState.selectedRunId) {
    releaseEvalDrawerTrap();
  }

  if (evalState.loading && !evalState.loaded) {
    container.innerHTML = `<div class="df-page df-eval-page">${renderLoadingState({
      title: t("evals.loading"),
      hint: t("loading.hint"),
      iconName: "evals",
      rows: 5,
    })}</div>`;
    return;
  }

  if (evalState.error && !evalState.data) {
    container.innerHTML = `<div class="df-page df-eval-page">${renderErrorBanner({
      message: evalState.error,
      retryId: "ev-retry-all",
    })}</div>`;
    container
      .querySelector("#ev-retry-all")
      ?.addEventListener("click", () => void loadEvalsData(container, ctx, { force: true }));
    return;
  }

  const data = evalState.data || { suites: [], runs: [], filters: { models: [] } };
  const suites = data.suites || [];
  const allRuns = data.runs || [];
  const hasFilters = Boolean(evalState.modelFilter || evalState.verdictFilter);
  const noSuitesYet = suites.length === 0 && !hasFilters;

  const activeSuiteObj =
    suites.find((s) => s.suite === evalState.selectedSuite) || suites[0] || null;
  const suiteRuns = activeSuiteObj ? allRuns.filter((r) => r.suite === activeSuiteObj.suite) : [];
  const models = data.filters?.models || [];
  const showHistoryFilters = evalState.activeTab !== "jobs" && !noSuitesYet;
  const uploadCliCmd =
    "DUOFLOW_SERVER_URL=https://<your-host> DUOFLOW_TOKEN=<token> node scripts/upload-eval-run.mjs --import-repo-baselines";

  const pageInnerHtml = `
    <div class="df-eval-topbar">
      ${
        suites.length > 0
          ? `<div class="df-eval-suite-pills" role="tablist" aria-label="${esc(t("evals.suiteSelect"))}">
              ${suites
                .map((s) => {
                  const active = s.suite === activeSuiteObj?.suite;
                  const rate = primaryRate(s.latestRun?.summary);
                  return `
                    <button type="button" role="tab" aria-selected="${active}" tabindex="${active ? "0" : "-1"}" class="df-eval-suite-tab ${active ? "is-active" : ""}" data-suite="${esc(s.suite)}">
                      <span>${esc(suiteDisplayName(s.suite))}</span>
                      <span class="df-pill ${rate >= 0.85 ? "df-pill-green" : rate >= 0.65 ? "df-pill-amber" : "df-pill-red"} mono">${fmtPct(rate)}</span>
                    </button>
                  `;
                })
                .join("")}
            </div>`
          : ""
      }

      <div class="df-eval-controls">
        <div class="df-mode-seg" role="tablist" aria-label="${esc(t("evals.viewTabsLabel"))}">
          ${[
            ["scoreboard", t("evals.tabScoreboard")],
            ["compare", t("evals.tabCompare")],
            ["matrix", t("evals.tabMatrix")],
            ["jobs", t("evals.tabJobs")],
          ]
            .map(([tabKey, label]) => {
              const active = evalState.activeTab === tabKey;
              const badgeHtml =
                tabKey === "jobs"
                  ? `<span class="df-eval-tab-badge" id="ev-jobs-tab-badge" ${evalState.activeJobCount > 0 ? "" : "hidden"}>${evalState.activeJobCount}</span>`
                  : "";
              return `<button type="button" role="tab" aria-selected="${active}" aria-controls="ev-tabpanel" tabindex="${active ? "0" : "-1"}" class="df-mode-btn ${active ? "is-active" : ""}" data-eval-tab="${tabKey}">${esc(label)}${badgeHtml}</button>`;
            })
            .join("")}
        </div>
        <div class="df-eval-controls-right">
          ${
            showHistoryFilters && models.length > 0
              ? `<select class="df-select df-select-sm" id="ev-filter-model" aria-label="${esc(t("evals.colModel"))}">
                  <option value="">${esc(t("traj.allModels"))}</option>
                  ${models.map((m) => `<option value="${esc(m)}" ${evalState.modelFilter === m ? "selected" : ""}>${esc(m)}</option>`).join("")}
                </select>`
              : ""
          }
          ${
            showHistoryFilters
              ? `<select class="df-select df-select-sm" id="ev-filter-verdict" aria-label="${esc(t("evals.colVerdict"))}">
                  <option value="">${esc(t("evals.allVerdicts"))}</option>
                  ${["baseline", "ship", "reject", "experiment", "running"]
                    .map(
                      (v) =>
                        `<option value="${v}" ${evalState.verdictFilter === v ? "selected" : ""}>${esc(verdictLabel(v))}</option>`,
                    )
                    .join("")}
                </select>`
              : ""
          }
          ${
            showHistoryFilters && hasFilters
              ? `<button type="button" class="df-btn df-btn-ghost df-btn-sm" id="ev-reset-filters">${esc(t("evals.resetFilters"))}</button>`
              : ""
          }
          <button type="button" class="df-eval-runner-btn" id="ev-runner-pill" title="${esc(t("evals.runnersSection"))}">
            ${renderRunnerStatusPillInner()}
          </button>
          <button type="button" class="df-btn df-btn-primary df-btn-sm" id="ev-open-run-modal">
            ${icon("play")}<span>${esc(t("evals.runEvalBtn"))}</span>
          </button>
        </div>
      </div>
    </div>

    <div id="ev-active-banner-slot">
      ${renderActiveJobBannerHtml()}
    </div>

    <div id="ev-tabpanel" role="tabpanel" class="df-eval-page">
      ${
        evalState.activeTab === "jobs"
          ? renderJobsTab()
          : noSuitesYet
            ? renderEmptyState({
                iconName: "evals",
                title: t("evals.emptyTitle"),
                hint: t("evals.emptyHint"),
                actionHtml: `
                  <div style="display:flex;flex-direction:column;align-items:center;gap:12px;width:100%">
                    <button type="button" class="df-btn df-btn-primary df-btn-sm" data-open-run-modal>${icon("play")}<span>${esc(t("evals.runEvalBtn"))}</span></button>
                    <div class="df-eval-empty-cli">
                      <code class="mono">${esc(uploadCliCmd)}</code>
                      <button type="button" class="df-btn df-btn-sm" id="ev-copy-cli" data-copy-cli="${esc(uploadCliCmd)}">${icon("copy")}<span>${esc(t("common.copy"))}</span></button>
                    </div>
                  </div>
                `,
              })
            : !activeSuiteObj
              ? renderEmptyState({
                  iconName: "evals",
                  title: t("evals.filteredEmptyTitle"),
                  actionHtml: hasFilters
                    ? `<button type="button" class="df-btn df-btn-sm" id="ev-empty-reset-filters">${esc(t("evals.resetFilters"))}</button>`
                    : "",
                })
              : evalState.activeTab === "scoreboard"
                ? renderScoreboardTab(activeSuiteObj, suiteRuns)
                : evalState.activeTab === "compare"
                  ? renderCompareTab(suiteRuns)
                  : renderMatrixTab()
      }
    </div>
  `;

  let pageRoot = container.querySelector("#ev-page-root");
  let drawerRoot = container.querySelector("#ev-drawer-root");
  if (preserveDrawer && pageRoot && drawerRoot) {
    pageRoot.innerHTML = pageInnerHtml;
  } else {
    container.innerHTML = `<div class="df-page df-eval-page" id="ev-page-root">${pageInnerHtml}</div><div id="ev-drawer-root"></div>`;
    pageRoot = container.querySelector("#ev-page-root");
    drawerRoot = container.querySelector("#ev-drawer-root");
  }

  bindEvalsEvents(pageRoot, container, ctx, suiteRuns);

  // On mobile / narrow viewports, default trend chart scroll to the rightmost (latest) runs
  const chartScroll = pageRoot.querySelector("#ev-chart-scroll");
  if (chartScroll && chartScroll.scrollWidth > chartScroll.clientWidth + 4) {
    chartScroll.scrollLeft = chartScroll.scrollWidth;
  }

  if (
    evalState.selectedRunId &&
    (!preserveDrawer || !drawerRoot.querySelector("#ev-detail-panel"))
  ) {
    renderDrawerOnly(container, ctx);
  } else if (!evalState.selectedRunId) {
    releaseEvalDrawerTrap();
    if (drawerRoot?.querySelector("#ev-detail-panel")) {
      renderDrawerOnly(container, ctx);
    }
  }
}

function openRunDrawer(runId, container, ctx, { targetTaskId = "", triggerEl = null } = {}) {
  if (!runId) return;
  drawerReturnFocus =
    triggerEl || (document.activeElement instanceof HTMLElement ? document.activeElement : null);
  evalState.selectedRunId = runId;
  evalState.caseStatusFilter = "all";
  evalState.caseSearch = "";
  evalState.targetTaskId = targetTaskId;
  evalState.expandedTaskIds.clear();
  if (targetTaskId) {
    evalState.expandedTaskIds.add(String(targetTaskId));
    pendingScrollToCases = true;
  } else {
    pendingScrollToCases = false;
  }
  ctx?.onEvalRouteChange?.(true);
  void loadRunDetail(runId, container, ctx);
}

function bindTablistKeyboard(tablistEl) {
  if (!tablistEl) return;
  tablistEl.addEventListener("keydown", (e) => {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft" && e.key !== "Home" && e.key !== "End") {
      return;
    }
    const tabs = Array.from(tablistEl.querySelectorAll('[role="tab"]'));
    if (tabs.length < 2) return;
    const idx = tabs.indexOf(document.activeElement);
    if (idx < 0) return;
    e.preventDefault();
    let nextIdx = idx;
    if (e.key === "ArrowRight") nextIdx = (idx + 1) % tabs.length;
    else if (e.key === "ArrowLeft") nextIdx = (idx - 1 + tabs.length) % tabs.length;
    else if (e.key === "Home") nextIdx = 0;
    else if (e.key === "End") nextIdx = tabs.length - 1;
    tabs[nextIdx].focus();
    tabs[nextIdx].click();
  });
}

function bindEvalsEvents(pageRoot, container, ctx, suiteRuns) {
  pageRoot.querySelectorAll('[role="tablist"]').forEach(bindTablistKeyboard);

  pageRoot.querySelector("#ev-copy-cli")?.addEventListener("click", (e) => {
    const cmd = e.currentTarget.getAttribute("data-copy-cli");
    if (cmd) void safeCopy(cmd, e.currentTarget);
  });

  pageRoot.querySelector("#ev-open-run-modal")?.addEventListener("click", () => {
    openRunEvalModal(container, ctx, { suite: evalState.selectedSuite });
  });

  pageRoot.querySelectorAll("[data-open-run-modal]").forEach((btn) => {
    btn.addEventListener("click", () => {
      openRunEvalModal(container, ctx, { suite: evalState.selectedSuite });
    });
  });

  pageRoot.querySelector("#ev-runner-pill")?.addEventListener("click", () => {
    if (evalState.activeTab === "jobs") {
      void loadEvalJobs(container, ctx, { silent: false });
      return;
    }
    evalState.activeTab = "jobs";
    ctx.onEvalRouteChange?.(true);
    renderEvalsShell(container, ctx, { preserveDrawer: true });
    syncJobsPolling(container, ctx);
    void loadEvalJobs(container, ctx, { silent: false });
  });

  pageRoot.querySelector("#ev-open-active-job")?.addEventListener("click", (e) => {
    const jid = e.currentTarget.getAttribute("data-jump-job") || "";
    evalState.activeTab = "jobs";
    if (jid) evalState.selectedJobId = jid;
    ctx.onEvalRouteChange?.(true);
    renderEvalsShell(container, ctx, { preserveDrawer: true });
    syncJobsPolling(container, ctx);
    if (jid) openJobInspector(jid, container, ctx, { skipRouteSync: true });
  });

  pageRoot.querySelectorAll("[data-suite]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const nextSuite = btn.getAttribute("data-suite") || "";
      if (nextSuite === evalState.selectedSuite) return;
      detailLoadSeq += 1;
      compareLoadSeq += 1;
      matrixLoadSeq += 1;
      evalState.selectedSuite = nextSuite;
      evalState.selectedRunId = "";
      evalState.runDetailLoading = false;
      evalState.runDetailError = "";
      evalState.targetTaskId = "";
      evalState.expandedTaskIds.clear();
      evalState.compareData = null;
      evalState.compareError = "";
      evalState.matrixData = null;
      evalState.matrixError = "";
      evalState.matrixBucketFilter = "";
      evalState.matrixStatusFilter = "all";
      evalState.matrixSearch = "";
      syncCompareIdsForSuite(getSuiteRuns(nextSuite));
      ctx.onEvalRouteChange?.(true);
      renderEvalsShell(container, ctx, { preserveDrawer: false });
      if (evalState.activeTab === "compare" && evalState.compareBaseId && evalState.compareHeadId) {
        void loadCompareData(container, ctx);
      } else if (evalState.activeTab === "matrix") {
        void loadMatrixData(container, ctx, { force: true });
      }
    });
  });

  pageRoot.querySelectorAll("[data-eval-tab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const nextTab = btn.getAttribute("data-eval-tab") || "scoreboard";
      if (nextTab === evalState.activeTab) return;
      if (nextTab !== "jobs") closeJobEventSourceOnly();
      evalState.activeTab = nextTab;
      ctx.onEvalRouteChange?.(true);
      renderEvalsShell(container, ctx, { preserveDrawer: true });
      syncJobsPolling(container, ctx);
      if (nextTab === "compare" && evalState.compareBaseId && evalState.compareHeadId) {
        void loadCompareData(container, ctx);
      } else if (nextTab === "matrix" && evalState.selectedSuite) {
        void loadMatrixData(container, ctx);
      } else if (nextTab === "jobs") {
        void loadEvalJobs(container, ctx, { silent: false });
        if (evalState.selectedJobId) {
          openJobInspector(evalState.selectedJobId, container, ctx, { skipRouteSync: true });
        }
      }
    });
  });

  const resetTopFilters = () => {
    evalState.modelFilter = "";
    evalState.verdictFilter = "";
    evalState.compareData = null;
    evalState.matrixData = null;
    void loadEvalsData(container, ctx, { force: true });
  };

  pageRoot.querySelector("#ev-reset-filters")?.addEventListener("click", resetTopFilters);
  pageRoot.querySelector("#ev-empty-reset-filters")?.addEventListener("click", resetTopFilters);

  pageRoot.querySelector("#ev-filter-model")?.addEventListener("change", (e) => {
    evalState.modelFilter = e.target.value;
    evalState.compareData = null;
    evalState.matrixData = null;
    void loadEvalsData(container, ctx, { force: true });
  });

  pageRoot.querySelector("#ev-filter-verdict")?.addEventListener("change", (e) => {
    evalState.verdictFilter = e.target.value;
    evalState.compareData = null;
    evalState.matrixData = null;
    void loadEvalsData(container, ctx, { force: true });
  });

  // Chart point & run row / KPI inspection
  pageRoot.querySelectorAll("[data-chart-run]").forEach((el) => {
    const runId = el.getAttribute("data-chart-run");
    el.addEventListener(
      "click",
      () => runId && openRunDrawer(runId, container, ctx, { triggerEl: el }),
    );
    el.addEventListener("keydown", (e) => {
      if ((e.key === "Enter" || e.key === " ") && runId) {
        e.preventDefault();
        openRunDrawer(runId, container, ctx, { triggerEl: el });
      }
    });
  });

  pageRoot.querySelectorAll("[data-inspect-run]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      openRunDrawer(btn.getAttribute("data-inspect-run"), container, ctx, { triggerEl: btn });
    });
  });

  pageRoot.querySelectorAll("[data-select-run]").forEach((row) => {
    row.addEventListener("click", () => {
      const focusTarget = row.querySelector("[data-inspect-run]") || row;
      openRunDrawer(row.getAttribute("data-select-run"), container, ctx, {
        triggerEl: focusTarget,
      });
    });
  });

  pageRoot.querySelectorAll("[data-compare-as-head]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      if (btn.disabled) return;
      const headId = btn.getAttribute("data-compare-as-head") || "";
      const withCases = suiteRuns.filter((r) => r.hasCases);
      if (withCases.length < 2) return;
      const headIdx = withCases.findIndex((r) => r.runId === headId);
      const baseCandidate =
        withCases[headIdx + 1]?.runId || withCases.find((r) => r.runId !== headId)?.runId || "";
      if (!baseCandidate || baseCandidate === headId) return;
      evalState.compareHeadId = headId;
      evalState.compareBaseId = baseCandidate;
      evalState.activeTab = "compare";
      ctx.onEvalRouteChange?.(true);
      renderEvalsShell(container, ctx, { preserveDrawer: true });
      void loadCompareData(container, ctx);
    });
  });

  // Compare tab controls (preserve selectors & focus on change/swap)
  const cmpBaseEl = pageRoot.querySelector("#ev-cmp-base");
  const cmpHeadEl = pageRoot.querySelector("#ev-cmp-head");
  cmpBaseEl?.addEventListener("change", (e) => {
    const nextBase = e.target.value;
    if (nextBase === evalState.compareHeadId && evalState.compareBaseId !== nextBase) {
      evalState.compareHeadId = evalState.compareBaseId;
      if (cmpHeadEl) cmpHeadEl.value = evalState.compareHeadId;
    }
    evalState.compareBaseId = nextBase;
    void loadCompareData(container, ctx);
  });
  cmpHeadEl?.addEventListener("change", (e) => {
    const nextHead = e.target.value;
    if (nextHead === evalState.compareBaseId && evalState.compareHeadId !== nextHead) {
      evalState.compareBaseId = evalState.compareHeadId;
      if (cmpBaseEl) cmpBaseEl.value = evalState.compareBaseId;
    }
    evalState.compareHeadId = nextHead;
    void loadCompareData(container, ctx);
  });
  pageRoot.querySelector("#ev-cmp-swap")?.addEventListener("click", () => {
    const tmp = evalState.compareBaseId;
    evalState.compareBaseId = evalState.compareHeadId;
    evalState.compareHeadId = tmp;
    if (cmpBaseEl) cmpBaseEl.value = evalState.compareBaseId;
    if (cmpHeadEl) cmpHeadEl.value = evalState.compareHeadId;
    void loadCompareData(container, ctx);
  });
  bindCompareBodyEvents(pageRoot.querySelector("#ev-compare-body"), container, ctx);

  // Matrix tab controls (targeted DOM patching to preserve input IME & horizontal scroll)
  pageRoot.querySelector("#ev-retry-matrix")?.addEventListener("click", () => {
    void loadMatrixData(container, ctx, { force: true });
  });

  pageRoot.querySelector("#ev-matrix-rerun-failed")?.addEventListener("click", () => {
    const m = evalState.matrixData;
    if (!m) return;
    const failingIds = (m.rows || [])
      .filter((r) => r.latestStatus === "failed" || r.latestStatus === "blocked")
      .map((r) => String(r.taskId));
    openRunEvalModal(container, ctx, {
      suite: m.suite,
      taskIds: failingIds,
      label: `rerun-failed-${m.suite}`,
    });
  });

  const bindMatrixCellEvents = () => {
    pageRoot.querySelectorAll("[data-matrix-cell-run]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const runId = btn.getAttribute("data-matrix-cell-run");
        const taskId = btn.getAttribute("data-matrix-cell-task") || "";
        if (!runId) return;
        openRunDrawer(runId, container, ctx, { targetTaskId: taskId, triggerEl: btn });
      });
    });
  };
  bindMatrixCellEvents();

  pageRoot.querySelectorAll("[data-matrix-col-run]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const runId = btn.getAttribute("data-matrix-col-run");
      if (runId) openRunDrawer(runId, container, ctx, { triggerEl: btn });
    });
  });

  const patchMatrixRows = () => {
    const m = evalState.matrixData;
    if (!m) return;
    const rows = getFilteredMatrixRows(m);
    const tbody = pageRoot.querySelector("#ev-matrix-tbody");
    if (tbody) tbody.innerHTML = renderMatrixTbodyHtml(m, rows);
    const badge = pageRoot.querySelector("#ev-matrix-count");
    if (badge) badge.textContent = `${rows.length}/${(m.rows || []).length}`;
    bindMatrixCellEvents();
  };

  const syncMatrixBucketUi = () => {
    pageRoot.querySelectorAll("[data-matrix-bucket]").forEach((b) => {
      const active = b.getAttribute("data-matrix-bucket") === evalState.matrixBucketFilter;
      b.classList.toggle("is-active", active);
      b.setAttribute("aria-pressed", String(active));
    });
    const headerRight = pageRoot.querySelector("#ev-bucket-header-right");
    if (headerRight) {
      headerRight.innerHTML = renderMatrixBucketHeaderRight();
      headerRight.querySelector("#ev-clear-bucket")?.addEventListener("click", () => {
        evalState.matrixBucketFilter = "";
        syncMatrixBucketUi();
        patchMatrixRows();
      });
    }
  };

  pageRoot.querySelectorAll("[data-matrix-filter]").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (btn.disabled) return;
      evalState.matrixStatusFilter = btn.getAttribute("data-matrix-filter") || "all";
      pageRoot.querySelectorAll("[data-matrix-filter]").forEach((b) => {
        const active = b.getAttribute("data-matrix-filter") === evalState.matrixStatusFilter;
        b.classList.toggle("is-active", active);
        b.setAttribute("aria-pressed", String(active));
      });
      patchMatrixRows();
    });
  });

  pageRoot.querySelectorAll("[data-matrix-bucket]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const bucket = btn.getAttribute("data-matrix-bucket") || "";
      evalState.matrixBucketFilter = evalState.matrixBucketFilter === bucket ? "" : bucket;
      syncMatrixBucketUi();
      patchMatrixRows();
    });
  });

  pageRoot.querySelector("#ev-clear-bucket")?.addEventListener("click", () => {
    evalState.matrixBucketFilter = "";
    syncMatrixBucketUi();
    patchMatrixRows();
  });

  const matrixSearchInput = pageRoot.querySelector("#ev-matrix-search");
  const matrixSearchClear = pageRoot.querySelector("#ev-matrix-search-clear");
  let matrixComposing = false;
  const onMatrixSearchChange = (val) => {
    evalState.matrixSearch = val;
    if (matrixSearchClear) matrixSearchClear.hidden = !val;
    patchMatrixRows();
  };
  matrixSearchInput?.addEventListener("compositionstart", () => {
    matrixComposing = true;
  });
  matrixSearchInput?.addEventListener("compositionend", (e) => {
    matrixComposing = false;
    onMatrixSearchChange(e.target.value);
  });
  matrixSearchInput?.addEventListener("input", (e) => {
    if (matrixComposing) return;
    onMatrixSearchChange(e.target.value);
  });
  matrixSearchClear?.addEventListener("click", () => {
    if (matrixSearchInput) {
      matrixSearchInput.value = "";
      matrixSearchInput.focus();
    }
    onMatrixSearchChange("");
  });

  if (evalState.activeTab === "jobs") {
    bindJobsTabEvents(pageRoot, container, ctx);
  }
}

export function renderEvalsView(container, ctx, opts = {}) {
  if (container) activeContainer = container;
  if (ctx) activeCtx = ctx;
  if (!evalState.loaded && !evalState.loading) {
    void loadEvalsData(container, ctx, { force: false });
    return;
  }
  if ((opts.isPoll || evalState.loading) && container.querySelector("#ev-page-root")) {
    return;
  }
  const suiteRuns = getSuiteRuns(evalState.selectedSuite);
  syncCompareIdsForSuite(suiteRuns);
  renderEvalsShell(container, ctx, { preserveDrawer: false });
  syncJobsPolling(container, ctx);
  // Ensure hashchange / back-forward navigation loads sub-resources automatically
  if (evalState.selectedRunId && !evalState.runDetailCache.has(evalState.selectedRunId)) {
    void loadRunDetail(evalState.selectedRunId, container, ctx);
  }
  if (
    evalState.activeTab === "compare" &&
    evalState.compareBaseId &&
    evalState.compareHeadId &&
    evalState.compareBaseId !== evalState.compareHeadId &&
    (!evalState.compareData ||
      evalState.compareData.base?.runId !== evalState.compareBaseId ||
      evalState.compareData.head?.runId !== evalState.compareHeadId)
  ) {
    void loadCompareData(container, ctx);
  } else if (
    evalState.activeTab === "matrix" &&
    evalState.selectedSuite &&
    (!evalState.matrixData ||
      evalState.matrixSuite !== evalState.selectedSuite ||
      evalState.matrixModel !== evalState.modelFilter ||
      evalState.matrixVerdict !== evalState.verdictFilter)
  ) {
    void loadMatrixData(container, ctx);
  } else if (evalState.activeTab === "jobs") {
    void loadEvalJobs(container, ctx, { silent: false });
    if (evalState.selectedJobId) {
      openJobInspector(evalState.selectedJobId, container, ctx, { skipRouteSync: true });
    }
  }
}
