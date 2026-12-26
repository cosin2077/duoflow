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

const evalState = {
  loaded: false,
  loading: false,
  error: "",
  data: null,
  selectedSuite: "",
  activeTab: "scoreboard", // "scoreboard" | "compare" | "matrix"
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
};

let activeLoadSeq = 0;
let detailLoadSeq = 0;
let compareLoadSeq = 0;
let matrixLoadSeq = 0;
let activeContainer = null;
let activeCtx = null;
let untrapDrawer = null;
let drawerReturnFocus = null;
let pendingScrollToCases = false;

export function releaseEvalDrawerTrap() {
  untrapDrawer?.();
  untrapDrawer = null;
}

export function resetEvalsState() {
  activeLoadSeq += 1;
  detailLoadSeq += 1;
  compareLoadSeq += 1;
  matrixLoadSeq += 1;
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
}

export function getEvalRouteState() {
  return {
    suite: evalState.selectedSuite,
    tab: evalState.activeTab,
    runId: evalState.selectedRunId,
  };
}

export function setEvalRouteState(route = {}) {
  const suiteChanged = typeof route.suite === "string" && route.suite !== evalState.selectedSuite;
  const runChanged = typeof route.runId === "string" && route.runId !== evalState.selectedRunId;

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
  if (["scoreboard", "compare", "matrix"].includes(route.tab)) {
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
  evalState.loading = true;
  evalState.error = "";
  if (container && !evalState.loaded) renderEvalsShell(container, ctx);

  try {
    const params = { limit: 300 };
    if (evalState.modelFilter) params.model = evalState.modelFilter;
    if (evalState.verdictFilter) params.verdict = evalState.verdictFilter;
    const res = await api.listEvalRuns(params);
    if (seq !== activeLoadSeq) return;
    evalState.data = res;
    evalState.loaded = true;
    evalState.loading = false;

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

    if (container) {
      renderEvalsShell(container, ctx, { preserveDrawer: true });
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
        <div class="df-eval-legend-inline">
          <span class="df-eval-cell-chip is-passed" aria-hidden="true">✓</span><span class="muted">${esc(t("evals.statusPassed"))}</span>
          <span class="df-eval-cell-chip is-retry" aria-hidden="true">↻</span><span class="muted">${esc(t("evals.statusRetryPassed"))}</span>
          <span class="df-eval-cell-chip is-failed" aria-hidden="true">✕</span><span class="muted">${esc(t("evals.statusFailed"))}</span>
          <span class="df-eval-cell-chip is-blocked" aria-hidden="true">⊘</span><span class="muted">${esc(t("evals.statusBlocked"))}</span>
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

  if (suites.length === 0 && !evalState.modelFilter && !evalState.verdictFilter) {
    const cliCmd =
      "DUOFLOW_SERVER_URL=https://<your-host> DUOFLOW_TOKEN=<token> node scripts/upload-eval-run.mjs --import-repo-baselines";
    container.innerHTML = `
      <div class="df-page df-eval-page">
        ${renderEmptyState({
          iconName: "evals",
          title: t("evals.emptyTitle"),
          hint: t("evals.emptyHint"),
          actionHtml: `
            <div class="df-eval-empty-cli">
              <code class="mono">${esc(cliCmd)}</code>
              <button type="button" class="df-btn df-btn-sm" id="ev-copy-cli">${icon("copy")}<span>${esc(t("common.copy"))}</span></button>
            </div>
          `,
        })}
      </div>
    `;
    container.querySelector("#ev-copy-cli")?.addEventListener("click", (e) => {
      void safeCopy(cliCmd, e.currentTarget);
    });
    return;
  }

  const activeSuiteObj =
    suites.find((s) => s.suite === evalState.selectedSuite) || suites[0] || null;
  const suiteRuns = activeSuiteObj ? allRuns.filter((r) => r.suite === activeSuiteObj.suite) : [];
  const models = data.filters?.models || [];
  const hasFilters = Boolean(evalState.modelFilter || evalState.verdictFilter);

  const pageInnerHtml = `
    <div class="df-eval-topbar">
      <div class="df-eval-suite-pills" role="tablist" aria-label="${esc(t("evals.suiteSelect"))}">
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
      </div>

      <div class="df-eval-controls">
        <div class="df-mode-seg" role="tablist" aria-label="${esc(t("evals.viewTabsLabel"))}">
          ${[
            ["scoreboard", t("evals.tabScoreboard")],
            ["compare", t("evals.tabCompare")],
            ["matrix", t("evals.tabMatrix")],
          ]
            .map(([tabKey, label]) => {
              const active = evalState.activeTab === tabKey;
              return `<button type="button" role="tab" aria-selected="${active}" aria-controls="ev-tabpanel" tabindex="${active ? "0" : "-1"}" class="df-mode-btn ${active ? "is-active" : ""}" data-eval-tab="${tabKey}">${esc(label)}</button>`;
            })
            .join("")}
        </div>
        <div class="df-eval-controls-right">
          ${
            models.length > 0
              ? `<select class="df-select df-select-sm" id="ev-filter-model" aria-label="${esc(t("evals.colModel"))}">
                  <option value="">${esc(t("traj.allModels"))}</option>
                  ${models.map((m) => `<option value="${esc(m)}" ${evalState.modelFilter === m ? "selected" : ""}>${esc(m)}</option>`).join("")}
                </select>`
              : ""
          }
          <select class="df-select df-select-sm" id="ev-filter-verdict" aria-label="${esc(t("evals.colVerdict"))}">
            <option value="">${esc(t("evals.allVerdicts"))}</option>
            ${["baseline", "ship", "reject", "experiment", "running"]
              .map(
                (v) =>
                  `<option value="${v}" ${evalState.verdictFilter === v ? "selected" : ""}>${esc(verdictLabel(v))}</option>`,
              )
              .join("")}
          </select>
          ${
            hasFilters
              ? `<button type="button" class="df-btn df-btn-ghost df-btn-sm" id="ev-reset-filters">${esc(t("evals.resetFilters"))}</button>`
              : ""
          }
        </div>
      </div>
    </div>

    <div id="ev-tabpanel" role="tabpanel" class="df-eval-page">
      ${
        !activeSuiteObj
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
      evalState.activeTab = nextTab;
      ctx.onEvalRouteChange?.(true);
      renderEvalsShell(container, ctx, { preserveDrawer: true });
      if (nextTab === "compare" && evalState.compareBaseId && evalState.compareHeadId) {
        void loadCompareData(container, ctx);
      } else if (nextTab === "matrix" && evalState.selectedSuite) {
        void loadMatrixData(container, ctx);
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
  }
}
