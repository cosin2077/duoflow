import { api } from "./api.js";
import { getLocale, t } from "./i18n.js";
import {
  downloadJson,
  esc,
  formatCompactNumber,
  formatNumber,
  formatRelativeTime,
  formatTime,
  icon,
  openConfirmDialog,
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
  compareBaseId: "",
  compareHeadId: "",
  compareData: null,
  compareLoading: false,
  compareError: "",
  matrixData: null,
  matrixSuite: "",
  matrixModel: "",
  matrixLoading: false,
  matrixError: "",
  matrixStatusFilter: "all",
  matrixSearch: "",
};

let activeLoadSeq = 0;

export function resetEvalsState() {
  activeLoadSeq += 1;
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
  evalState.compareBaseId = "";
  evalState.compareHeadId = "";
  evalState.compareData = null;
  evalState.compareLoading = false;
  evalState.compareError = "";
  evalState.matrixData = null;
  evalState.matrixSuite = "";
  evalState.matrixModel = "";
  evalState.matrixLoading = false;
  evalState.matrixError = "";
  evalState.matrixStatusFilter = "all";
  evalState.matrixSearch = "";
}

export function getEvalRouteState() {
  return {
    suite: evalState.selectedSuite,
    tab: evalState.activeTab,
    runId: evalState.selectedRunId,
  };
}

export function setEvalRouteState(route = {}) {
  if (typeof route.suite === "string") evalState.selectedSuite = route.suite;
  if (["scoreboard", "compare", "matrix"].includes(route.tab)) {
    evalState.activeTab = route.tab;
  }
  if (typeof route.runId === "string") evalState.selectedRunId = route.runId;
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
  const v = Number(sec);
  if (v < 60) return `${v.toFixed(1)}s`;
  const mins = Math.floor(v / 60);
  const rem = Math.round(v % 60);
  return `${mins}m ${rem}s`;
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

export async function loadEvalsData(container, ctx, { force = false } = {}) {
  if (evalState.loading && !force) return;
  const seq = ++activeLoadSeq;
  evalState.loading = true;
  evalState.error = "";
  if (container) renderEvalsShell(container, ctx);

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
    if (!evalState.selectedSuite || !suites.some((s) => s.suite === evalState.selectedSuite)) {
      evalState.selectedSuite = suites[0]?.suite || "";
    }

    const suiteRuns = (res.runs || []).filter((r) => r.suite === evalState.selectedSuite);
    if (evalState.selectedRunId && !suiteRuns.some((r) => r.runId === evalState.selectedRunId)) {
      evalState.selectedRunId = "";
    }
    const runsWithCases = suiteRuns.filter((r) => r.hasCases);
    if (
      !evalState.compareHeadId ||
      !runsWithCases.some((r) => r.runId === evalState.compareHeadId)
    ) {
      evalState.compareHeadId = runsWithCases[0]?.runId || "";
    }
    if (
      !evalState.compareBaseId ||
      evalState.compareBaseId === evalState.compareHeadId ||
      !runsWithCases.some((r) => r.runId === evalState.compareBaseId)
    ) {
      evalState.compareBaseId = runsWithCases[1]?.runId || runsWithCases[0]?.runId || "";
    }

    if (container) {
      renderEvalsShell(container, ctx);
      if (evalState.selectedRunId) {
        void loadRunDetail(evalState.selectedRunId, container, ctx);
      }
      if (evalState.activeTab === "compare" && evalState.compareBaseId && evalState.compareHeadId) {
        void loadCompareData(container, ctx);
      } else if (evalState.activeTab === "matrix" && evalState.selectedSuite) {
        void loadMatrixData(container, ctx);
      }
    }
  } catch (err) {
    if (seq !== activeLoadSeq) return;
    evalState.loading = false;
    evalState.error = err?.message || t("error.loadFailed");
    if (container) renderEvalsShell(container, ctx);
  }
}

async function loadRunDetail(runId, container, ctx, { force = false } = {}) {
  if (!runId) return;
  if (!force && evalState.runDetailCache.has(runId)) {
    renderEvalsShell(container, ctx);
    return;
  }
  evalState.runDetailLoading = true;
  evalState.runDetailError = "";
  renderEvalsShell(container, ctx);
  try {
    const res = await api.getEvalRun(runId);
    evalState.runDetailCache.set(runId, res.run);
    evalState.runDetailLoading = false;
    renderEvalsShell(container, ctx);
  } catch (err) {
    evalState.runDetailLoading = false;
    evalState.runDetailError = err?.message || t("error.loadFailed");
    renderEvalsShell(container, ctx);
  }
}

async function loadCompareData(container, ctx) {
  const { compareBaseId, compareHeadId } = evalState;
  if (!compareBaseId || !compareHeadId) {
    evalState.compareData = null;
    renderEvalsShell(container, ctx);
    return;
  }
  evalState.compareLoading = true;
  evalState.compareError = "";
  renderEvalsShell(container, ctx);
  try {
    const res = await api.compareEvalRuns(compareBaseId, compareHeadId);
    evalState.compareData = res;
    evalState.compareLoading = false;
    renderEvalsShell(container, ctx);
  } catch (err) {
    evalState.compareLoading = false;
    evalState.compareError = err?.message || t("error.loadFailed");
    renderEvalsShell(container, ctx);
  }
}

async function loadMatrixData(container, ctx, { force = false } = {}) {
  const suite = evalState.selectedSuite;
  if (!suite) return;
  if (
    !force &&
    evalState.matrixData &&
    evalState.matrixSuite === suite &&
    evalState.matrixModel === evalState.modelFilter
  ) {
    renderEvalsShell(container, ctx);
    return;
  }
  evalState.matrixLoading = true;
  evalState.matrixError = "";
  evalState.matrixSuite = suite;
  evalState.matrixModel = evalState.modelFilter;
  renderEvalsShell(container, ctx);
  try {
    const res = await api.getEvalMatrix(suite, {
      limit: 12,
      ...(evalState.modelFilter ? { model: evalState.modelFilter } : {}),
    });
    evalState.matrixData = res;
    evalState.matrixLoading = false;
    renderEvalsShell(container, ctx);
  } catch (err) {
    evalState.matrixLoading = false;
    evalState.matrixError = err?.message || t("error.loadFailed");
    renderEvalsShell(container, ctx);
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

  const W = 760;
  const H = 248;
  const padL = 46;
  const padR = baselines.length > 0 ? 156 : 24;
  const padT = 20;
  const padB = 42;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const xFor = (i) => (pts.length === 1 ? padL + plotW / 2 : padL + (i / (pts.length - 1)) * plotW);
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

  // External baseline reference lines (de-overlap right labels)
  const sortedBaselines = [...baselines]
    .filter((b) => Number.isFinite(b.passRate))
    .sort((a, b) => b.passRate - a.passRate);
  let lastLabelY = -999;
  const baselineLines = sortedBaselines
    .map((b) => {
      const y = yFor(b.passRate);
      const labelY = Math.max(y, lastLabelY + 13);
      lastLabelY = labelY;
      return `
        <line x1="${padL}" y1="${y.toFixed(1)}" x2="${padL + plotW}" y2="${y.toFixed(1)}" class="df-eval-ref-line" />
        <text x="${padL + plotW + 6}" y="${(labelY + 3).toFixed(1)}" class="df-eval-ref-label">${esc(b.name)} ${fmtPct(b.passRate)}</text>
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
          return { x: xFor(i), y: yFor(r), rate: r, pt: p };
        })
        .filter(Boolean)
    : [];
  const passAt1Path = passAt1Coords
    .map((c, i) => `${i === 0 ? "M" : "L"}${c.x.toFixed(1)},${c.y.toFixed(1)}`)
    .join(" ");

  const labelStep = Math.max(1, Math.ceil(pts.length / 8));
  const xLabels = primaryCoords
    .map((c, i) => {
      if (i !== 0 && i !== pts.length - 1 && i % labelStep !== 0) return "";
      return `<text x="${c.x.toFixed(1)}" y="${H - 14}" text-anchor="middle" class="df-eval-axis-text">${esc(shortAxisLabel(c.pt))}</text>`;
    })
    .join("");

  const dots = primaryCoords
    .map((c) => {
      const isSel = c.pt.runId === selectedRunId;
      const tip = `${shortRunLabel(c.pt)} · ${fmtPct(c.rate)} (${c.pt.passed}/${c.pt.total}${c.pt.blocked ? `, ${c.pt.blocked} blocked` : ""})${c.pt.passAt1Rate !== null ? ` · pass@1 ${fmtPct(hasBlocked && c.pt.passAt1ReachableRate !== null ? c.pt.passAt1ReachableRate : c.pt.passAt1Rate)}` : ""}`;
      return `
        <g class="df-eval-point ${isSel ? "is-selected" : ""}" data-chart-run="${esc(c.pt.runId)}" role="button" tabindex="0" aria-label="${esc(tip)}">
          <title>${esc(tip)}</title>
          <circle cx="${c.x.toFixed(1)}" cy="${c.y.toFixed(1)}" r="${isSel ? 6 : 4.2}" class="df-eval-dot" />
          <text x="${c.x.toFixed(1)}" y="${(c.y - 9).toFixed(1)}" text-anchor="middle" class="df-eval-dot-val">${fmtPct(c.rate, 0)}</text>
        </g>
      `;
    })
    .join("");

  const passAt1Dots = passAt1Coords
    .map(
      (c) => `
      <circle cx="${c.x.toFixed(1)}" cy="${c.y.toFixed(1)}" r="3" class="df-eval-dot-secondary">
        <title>pass@1 · ${esc(shortRunLabel(c.pt))}: ${fmtPct(c.rate)}</title>
      </circle>
    `,
    )
    .join("");

  return `
    <div class="df-eval-chart-wrap">
      <div class="df-eval-chart-legend">
        <span class="df-eval-legend-item"><i class="df-eval-swatch is-primary"></i>${esc(hasBlocked ? t("evals.reachableRate") : t("evals.passRate"))}</span>
        ${hasPassAt1 ? `<span class="df-eval-legend-item"><i class="df-eval-swatch is-secondary"></i>Pass@1</span>` : ""}
        ${baselines.length > 0 ? `<span class="df-eval-legend-item"><i class="df-eval-swatch is-ref"></i>${esc(t("evals.externalBaselines"))}</span>` : ""}
      </div>
      <svg class="df-eval-svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid meet" role="img" aria-label="${esc(t("evals.trendChartTitle"))}">
        <defs>
          <linearGradient id="df-eval-area-grad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="var(--accent)" stop-opacity="0.24" />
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
  `;
}

function renderDimensionsCard(run) {
  const dims = run?.dimensions || {};
  const entries = Object.entries(dims).filter(([, map]) => map && Object.keys(map).length > 0);
  if (entries.length === 0) return "";

  const dimLabel = (k) => {
    if (k === "bySite") return t("evals.dimBySite");
    if (k === "byType") return t("evals.dimByType");
    if (k === "byLevel") return t("evals.dimByLevel");
    if (k === "byPhase") return t("evals.dimByPhase");
    if (k === "byTier") return t("evals.dimByTier");
    return k;
  };

  return `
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
                  <span>${esc(dimLabel(dimKey))}</span>
                </div>
                <span class="muted mono" style="font-size:11px">${esc(shortRunLabel(run))}</span>
              </div>
              <div class="df-eval-bars">
                ${rows
                  .map(([name, st]) => {
                    const rate = st.reachablePassRate ?? st.passRate;
                    const pct = Math.round(rate * 100);
                    const tone = rate >= 0.85 ? "is-good" : rate >= 0.65 ? "is-warn" : "is-bad";
                    return `
                      <div class="df-eval-bar-row">
                        <div class="df-eval-bar-meta">
                          <span class="mono truncate" title="${esc(name)}">${esc(name)}</span>
                          <span class="mono">${st.passed}/${st.total}${st.blocked ? ` (${st.blocked} blk)` : ""} · <strong>${fmtPct(rate)}</strong></span>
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
  `;
}

function renderRunDetailPanel(ctx) {
  const runId = evalState.selectedRunId;
  if (!runId) return "";
  if (evalState.runDetailLoading && !evalState.runDetailCache.has(runId)) {
    return renderLoadingState({
      title: t("evals.loadingRun"),
      iconName: "evals",
      rows: 3,
    });
  }
  if (evalState.runDetailError) {
    return renderErrorBanner({
      message: evalState.runDetailError,
      retryId: "ev-retry-detail",
    });
  }
  const run = evalState.runDetailCache.get(runId);
  if (!run) return "";

  const cases = run.cases || [];
  const q = evalState.caseSearch.trim().toLowerCase();
  const filteredCases = cases.filter((c) => {
    if (evalState.caseStatusFilter !== "all" && c.status !== evalState.caseStatusFilter) {
      return false;
    }
    if (!q) return true;
    const hay =
      `${c.taskId} ${c.site || ""} ${c.taskType || ""} ${c.level || ""} ${c.phase || ""} ${c.stopReason || ""} ${c.failureBucket || ""} ${c.error || ""}`.toLowerCase();
    return hay.includes(q);
  });

  return `
    <section class="df-card df-card-tight df-eval-detail-card" id="ev-detail-panel">
      <div class="df-card-header">
        <div class="df-card-title">
          <span class="df-card-icon df-tone-accent">${icon("evals")}</span>
          <span>${esc(shortRunLabel(run))}</span>
          <span class="df-pill ${verdictPillClass(run.verdict)}">${esc(verdictLabel(run.verdict))}</span>
          ${run.gitSha ? `<span class="df-pill mono">${esc(run.gitSha.slice(0, 8))}</span>` : ""}
          ${run.model ? `<span class="df-pill mono">${esc(run.model)}</span>` : ""}
        </div>
        <div class="df-eval-detail-actions">
          <button type="button" class="df-btn df-btn-ghost df-btn-sm" id="ev-export-run">${icon("download")}<span>${esc(t("common.exportJson"))}</span></button>
          <button type="button" class="df-btn df-btn-ghost df-btn-sm df-btn-danger-ghost" id="ev-delete-run">${icon("trash")}<span>${esc(t("common.delete"))}</span></button>
          <button type="button" class="df-btn df-btn-ghost df-btn-sm df-btn-icon" id="ev-close-detail" aria-label="${esc(t("common.close"))}">${icon("close")}</button>
        </div>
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
        <button type="button" class="df-btn df-btn-primary df-btn-sm" id="ev-save-meta">${esc(t("common.save"))}</button>
      </div>

      ${renderDimensionsCard(run)}

      <div class="df-eval-cases-toolbar">
        <div class="df-eval-filter-pills">
          ${[
            ["all", `${t("traj.all")} (${cases.length})`],
            [
              "failed",
              `${t("evals.statusFailed")} (${cases.filter((c) => c.status === "failed").length})`,
            ],
            [
              "blocked",
              `${t("evals.statusBlocked")} (${cases.filter((c) => c.status === "blocked").length})`,
            ],
            [
              "retry_passed",
              `${t("evals.statusRetryPassed")} (${cases.filter((c) => c.status === "retry_passed").length})`,
            ],
            [
              "passed",
              `${t("evals.statusPassed")} (${cases.filter((c) => c.status === "passed").length})`,
            ],
          ]
            .map(
              ([val, lbl]) =>
                `<button type="button" class="df-chip ${evalState.caseStatusFilter === val ? "is-active" : ""}" data-case-status="${val}">${esc(lbl)}</button>`,
            )
            .join("")}
        </div>
        <input class="df-input df-input-sm df-eval-search" id="ev-case-search" value="${esc(evalState.caseSearch)}" placeholder="${esc(t("evals.caseSearchPlaceholder"))}" />
      </div>

      ${
        cases.length === 0
          ? `<div class="muted" style="padding:18px;text-align:center">${esc(t("evals.noCasesRecorded"))}</div>`
          : filteredCases.length === 0
            ? `<div class="muted" style="padding:18px;text-align:center">${esc(t("evals.noCasesMatched"))}</div>`
            : `<div class="df-table-wrap">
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
                      <th></th>
                    </tr>
                  </thead>
                  <tbody>
                    ${filteredCases
                      .map((c) => {
                        const scope =
                          [c.site, c.level, c.taskType, c.phase].filter(Boolean).join(" · ") || "—";
                        const reason = c.failureBucket || c.stopReason || c.error || "—";
                        return `
                          <tr>
                            <td class="mono" title="${esc(c.taskId)}">${esc(c.taskId.length > 18 ? `${c.taskId.slice(0, 14)}…` : c.taskId)}</td>
                            <td>${caseStatusPill(c.status)}</td>
                            <td class="muted">${esc(scope)}</td>
                            <td class="mono">${fmtSec(c.durationSec)}${c.retryDurationSec ? ` <span class="muted">(${fmtSec(c.retryDurationSec)})</span>` : ""}</td>
                            <td class="mono">${c.turns !== null ? formatNumber(c.turns) : "—"}${c.retryTurns ? ` <span class="muted">(${formatNumber(c.retryTurns)})</span>` : ""}</td>
                            <td class="mono">${c.totalTokens !== null ? formatCompactNumber(c.totalTokens) : "—"}</td>
                            <td class="muted truncate" style="max-width:260px" title="${esc(c.judgeVerdict || c.error || reason)}">${esc(reason)}</td>
                            <td style="text-align:right">
                              ${
                                c.trajectoryId
                                  ? `<button type="button" class="df-btn df-btn-ghost df-btn-sm" data-open-eval-traj="${esc(c.trajectoryId)}">${icon("trajectories")}<span>${esc(t("evals.viewTrace"))}</span></button>`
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
    </section>
  `;
}

function renderScoreboardTab(suiteOverview, suiteRuns, ctx) {
  const latest = suiteOverview?.latestRun;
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

  return `
    <div class="df-kpi-grid">
      <div class="df-card df-kpi-card df-kpi-tone-accent">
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
      </div>

      <div class="df-card df-kpi-card df-kpi-tone-teal">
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

      <div class="df-card df-kpi-card df-kpi-tone-green">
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
          <span class="df-kpi-sub">${latest?.extensionVersion ? `Latest v${latest.extensionVersion}` : shortRunLabel(latest)}</span>
        </div>
      </div>

      <div class="df-card df-kpi-card df-kpi-tone-blue">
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
          <span class="df-kpi-sub">
            ${
              [
                latest?.summary?.avgTurns !== null && latest?.summary?.avgTurns !== undefined
                  ? `${latest.summary.avgTurns} ${t("evals.turnsUnit")}`
                  : "",
                latest?.summary?.avgTokens !== null && latest?.summary?.avgTokens !== undefined
                  ? `${formatCompactNumber(latest.summary.avgTokens)} tok`
                  : "",
                latest?.summary?.avgCacheHitRatio !== null &&
                latest?.summary?.avgCacheHitRatio !== undefined
                  ? `KV ${fmtPct(latest.summary.avgCacheHitRatio, 0)}`
                  : "",
              ]
                .filter(Boolean)
                .join(" · ") || "—"
            }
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
              <th style="text-align:right">${esc(t("evals.colActions"))}</th>
            </tr>
          </thead>
          <tbody>
            ${suiteRuns
              .map((r) => {
                const active = r.runId === evalState.selectedRunId;
                const pRate = primaryRate(r.summary);
                return `
                  <tr class="df-eval-run-row ${active ? "is-selected" : ""}" data-select-run="${esc(r.runId)}">
                    <td>
                      <div class="df-eval-run-title">
                        <strong>${esc(shortRunLabel(r))}</strong>
                        ${r.gitSha ? `<span class="mono muted" style="font-size:11px">${esc(r.gitSha.slice(0, 8))}</span>` : ""}
                      </div>
                      <div class="muted mono" style="font-size:11px">${esc(r.runId)}</div>
                    </td>
                    <td><span class="df-pill ${verdictPillClass(r.verdict)}">${esc(verdictLabel(r.verdict))}</span></td>
                    <td class="mono muted" style="font-size:12px">${esc(r.model || "—")}</td>
                    <td class="mono">
                      <strong>${fmtPct(pRate)}</strong>
                      <span class="muted"> (${r.summary.passed}/${r.summary.total}${r.summary.blocked ? `, ${r.summary.blocked} blk` : ""})</span>
                    </td>
                    <td class="mono">
                      ${fmtPct(r.summary.blocked > 0 && r.summary.passAt1ReachableRate !== null ? r.summary.passAt1ReachableRate : r.summary.passAt1Rate)}
                      ${r.summary.retryFlippedCount > 0 ? `<span class="df-pill df-pill-teal" style="margin-left:4px">+${r.summary.retryFlippedCount}</span>` : ""}
                    </td>
                    <td class="mono muted">${fmtSec(r.summary.avgDurationSec ?? r.summary.medianDurationSec)}</td>
                    <td class="muted" title="${esc(formatTime(r.createdAt))}">${esc(formatRelativeTime(r.createdAt, getLocale()))}</td>
                    <td style="text-align:right;white-space:nowrap">
                      <button type="button" class="df-btn df-btn-ghost df-btn-sm" data-inspect-run="${esc(r.runId)}">${esc(t("evals.inspectBtn"))}</button>
                      ${
                        r.hasCases
                          ? `<button type="button" class="df-btn df-btn-ghost df-btn-sm" data-compare-as-head="${esc(r.runId)}" title="${esc(t("evals.compareActionHint"))}">${esc(t("evals.compareBtn"))}</button>`
                          : ""
                      }
                    </td>
                  </tr>
                `;
              })
              .join("")}
          </tbody>
        </table>
      </div>
    </section>

    ${renderRunDetailPanel(ctx)}
  `;
}

function renderDeltaMetricCard(label, baseVal, headVal, deltaText, isGood, isNeutral = false) {
  const tone = isNeutral ? "" : isGood ? "df-delta-good" : "df-delta-bad";
  return `
    <div class="df-card df-card-tight df-eval-delta-card">
      <div class="muted" style="font-size:11.5px">${esc(label)}</div>
      <div class="df-eval-delta-val ${tone}">${esc(deltaText)}</div>
      <div class="muted mono" style="font-size:11px">${esc(baseVal)} → ${esc(headVal)}</div>
    </div>
  `;
}

function renderDiffBucket(title, toneClass, items, emptyText) {
  return `
    <div class="df-card df-card-tight">
      <div class="df-card-header">
        <div class="df-card-title">
          <span class="df-pill ${toneClass}">${items.length}</span>
          <span>${esc(title)}</span>
        </div>
      </div>
      ${
        items.length === 0
          ? `<div class="muted" style="padding:10px 4px;font-size:12.5px">${esc(emptyText)}</div>`
          : `<div class="df-table-wrap">
              <table class="df-table df-eval-table">
                <thead>
                  <tr>
                    <th>${esc(t("evals.colTask"))}</th>
                    <th>${esc(t("evals.colScope"))}</th>
                    <th>Base → Head</th>
                    <th>${esc(t("evals.colDuration"))}</th>
                    <th>${esc(t("evals.colReason"))}</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  ${items
                    .map((it) => {
                      const scope =
                        [it.site, it.level, it.taskType, it.phase].filter(Boolean).join(" · ") ||
                        "—";
                      const traceId = it.headTrajectoryId || it.baseTrajectoryId;
                      return `
                        <tr>
                          <td class="mono" title="${esc(it.taskId)}">${esc(it.taskId.length > 18 ? `${it.taskId.slice(0, 14)}…` : it.taskId)}</td>
                          <td class="muted">${esc(scope)}</td>
                          <td style="white-space:nowrap">${caseStatusPill(it.baseStatus)} <span class="muted">→</span> ${caseStatusPill(it.headStatus)}</td>
                          <td class="mono muted">${fmtSec(it.baseDurationSec)} → ${fmtSec(it.headDurationSec)}</td>
                          <td class="muted truncate" style="max-width:220px">${esc(it.headFailureBucket || it.headStopReason || "—")}</td>
                          <td style="text-align:right">
                            ${
                              traceId
                                ? `<button type="button" class="df-btn df-btn-ghost df-btn-sm" data-open-eval-traj="${esc(traceId)}">${icon("trajectories")}<span>${esc(t("evals.viewTrace"))}</span></button>`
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

  let bodyHtml = "";
  if (evalState.compareLoading) {
    bodyHtml = renderLoadingState({ title: t("evals.loadingCompare"), iconName: "evals", rows: 3 });
  } else if (evalState.compareError) {
    bodyHtml = renderErrorBanner({ message: evalState.compareError, retryId: "ev-retry-compare" });
  } else if (evalState.compareData) {
    const cmp = evalState.compareData;
    const d = cmp.metricDeltas;
    const hasBlk = (cmp.base.summary.blocked || 0) > 0 || (cmp.head.summary.blocked || 0) > 0;
    const rateDelta = hasBlk ? d.reachablePassRate : d.passRate;
    const baseRate = hasBlk ? cmp.base.summary.reachablePassRate : cmp.base.summary.passRate;
    const headRate = hasBlk ? cmp.head.summary.reachablePassRate : cmp.head.summary.passRate;

    bodyHtml = `
      <div class="df-eval-delta-grid">
        ${renderDeltaMetricCard(
          hasBlk ? t("evals.kpiReachable") : t("evals.kpiPassRate"),
          fmtPct(baseRate),
          fmtPct(headRate),
          fmtDeltaPp(rateDelta),
          (rateDelta ?? 0) >= 0,
          rateDelta === 0 || rateDelta === null,
        )}
        ${renderDeltaMetricCard(
          "Pass@1",
          fmtPct(cmp.base.summary.passAt1Rate),
          fmtPct(cmp.head.summary.passAt1Rate),
          fmtDeltaPp(d.passAt1Rate),
          (d.passAt1Rate ?? 0) >= 0,
          d.passAt1Rate === 0 || d.passAt1Rate === null,
        )}
        ${renderDeltaMetricCard(
          t("evals.colAvgDur"),
          fmtSec(cmp.base.summary.avgDurationSec),
          fmtSec(cmp.head.summary.avgDurationSec),
          d.avgDurationSec !== null
            ? `${d.avgDurationSec > 0 ? "+" : ""}${d.avgDurationSec.toFixed(1)}s`
            : "—",
          (d.avgDurationSec ?? 0) <= 0,
          d.avgDurationSec === 0 || d.avgDurationSec === null,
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
        <span class="df-pill df-pill-red">${esc(t("evals.bucketRegressed"))}: ${cmp.counts.regressed}</span>
        <span class="df-pill df-pill-green">${esc(t("evals.bucketFixed"))}: ${cmp.counts.fixed}</span>
        <span class="df-pill df-pill-teal">${esc(t("evals.bucketRetryFlipped"))}: ${cmp.counts.retryFlipped}</span>
        <span class="df-pill df-pill-amber">${esc(t("evals.bucketBlockedDelta"))}: +${cmp.counts.newlyBlocked} / -${cmp.counts.unblocked}</span>
        <span class="df-pill">${esc(t("evals.bucketStillFailing"))}: ${cmp.counts.stillFailing}</span>
        <span class="df-pill">${esc(t("evals.bucketStillPassing"))}: ${cmp.counts.stillPassing}</span>
      </div>

      ${renderDiffBucket(t("evals.bucketRegressed"), "df-pill-red", cmp.buckets.regressed, t("evals.noRegressions"))}
      ${renderDiffBucket(t("evals.bucketFixed"), "df-pill-green", cmp.buckets.fixed, t("evals.noFixes"))}
      ${cmp.buckets.retryFlipped.length > 0 ? renderDiffBucket(t("evals.bucketRetryFlipped"), "df-pill-teal", cmp.buckets.retryFlipped, "") : ""}
      ${cmp.buckets.stillFailing.length > 0 ? renderDiffBucket(t("evals.bucketStillFailing"), "df-pill-amber", cmp.buckets.stillFailing, "") : ""}
    `;
  }

  return `
    <section class="df-card df-card-tight">
      <div class="df-eval-compare-bar">
        <label class="df-eval-inline-field is-grow">
          <span>Base (A)</span>
          <select class="df-select df-select-sm" id="ev-cmp-base">${optionsHtml(evalState.compareBaseId)}</select>
        </label>
        <button type="button" class="df-btn df-btn-ghost df-btn-sm" id="ev-cmp-swap" title="${esc(t("evals.swapRuns"))}">⇄</button>
        <label class="df-eval-inline-field is-grow">
          <span>Head (B)</span>
          <select class="df-select df-select-sm" id="ev-cmp-head">${optionsHtml(evalState.compareHeadId)}</select>
        </label>
      </div>
    </section>
    ${bodyHtml}
  `;
}

function renderMatrixTab() {
  if (evalState.matrixLoading) {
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

  const q = evalState.matrixSearch.trim().toLowerCase();
  const rows = (m.rows || []).filter((r) => {
    if (evalState.matrixStatusFilter === "failed" && r.latestStatus !== "failed") return false;
    if (evalState.matrixStatusFilter === "blocked" && r.latestStatus !== "blocked") return false;
    if (evalState.matrixStatusFilter === "retry" && r.latestStatus !== "retry_passed") return false;
    if (evalState.matrixStatusFilter === "flaky" && r.flips === 0) return false;
    if (!q) return true;
    return `${r.taskId} ${r.site || ""} ${r.level || ""} ${r.taskType || ""} ${r.phase || ""}`
      .toLowerCase()
      .includes(q);
  });

  const bucketEntries = Object.entries(m.latestFailureBuckets || {}).sort((a, b) => b[1] - a[1]);
  const maxBucket = bucketEntries[0]?.[1] || 1;

  return `
    ${
      bucketEntries.length > 0
        ? `<section class="df-card df-card-tight">
            <div class="df-card-header">
              <div class="df-card-title">
                <span class="df-card-icon df-tone-amber">${icon("alertTriangle")}</span>
                <span>${esc(t("evals.failureBucketsTitle"))}</span>
              </div>
              <span class="muted" style="font-size:12px">${esc(t("evals.latestRunScope"))}</span>
            </div>
            <div class="df-eval-bars">
              ${bucketEntries
                .map(
                  ([bucket, count]) => `
                  <div class="df-eval-bar-row">
                    <div class="df-eval-bar-meta">
                      <span class="mono">${esc(bucket)}</span>
                      <span class="mono"><strong>${count}</strong></span>
                    </div>
                    <div class="df-eval-bar-track"><span class="df-eval-bar-fill is-bad" style="width:${Math.max(8, Math.round((count / maxBucket) * 100))}%"></span></div>
                  </div>
                `,
                )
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
          <span class="df-nav-badge">${rows.length}/${m.rows.length}</span>
        </div>
        <div class="df-eval-legend-inline">
          <span class="df-eval-cell-chip is-passed">✓</span><span class="muted">${esc(t("evals.statusPassed"))}</span>
          <span class="df-eval-cell-chip is-retry">↻</span><span class="muted">${esc(t("evals.statusRetryPassed"))}</span>
          <span class="df-eval-cell-chip is-failed">✕</span><span class="muted">${esc(t("evals.statusFailed"))}</span>
          <span class="df-eval-cell-chip is-blocked">⊘</span><span class="muted">${esc(t("evals.statusBlocked"))}</span>
        </div>
      </div>

      <div class="df-eval-cases-toolbar">
        <div class="df-eval-filter-pills">
          ${[
            ["all", t("traj.all")],
            ["failed", t("evals.filterFailingLatest")],
            ["flaky", t("evals.filterFlaky")],
            ["retry", t("evals.statusRetryPassed")],
            ["blocked", t("evals.statusBlocked")],
          ]
            .map(
              ([val, lbl]) =>
                `<button type="button" class="df-chip ${evalState.matrixStatusFilter === val ? "is-active" : ""}" data-matrix-filter="${val}">${esc(lbl)}</button>`,
            )
            .join("")}
        </div>
        <input class="df-input df-input-sm df-eval-search" id="ev-matrix-search" value="${esc(evalState.matrixSearch)}" placeholder="${esc(t("evals.caseSearchPlaceholder"))}" />
      </div>

      <div class="df-table-wrap df-eval-matrix-wrap">
        <table class="df-table df-eval-matrix-table">
          <thead>
            <tr>
              <th class="df-eval-sticky-col">${esc(t("evals.colTask"))}</th>
              ${m.columns
                .map(
                  (col) => `
                <th class="df-eval-matrix-colhead" title="${esc(col.runId)}">
                  <div class="mono">${esc(shortAxisLabel(col))}</div>
                  <div class="muted mono" style="font-size:10.5px">${fmtPct(col.reachablePassRate ?? col.passRate, 0)}</div>
                </th>
              `,
                )
                .join("")}
            </tr>
          </thead>
          <tbody>
            ${rows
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
                    ${m.columns
                      .map((col) => {
                        const cell = row.cells[col.runId];
                        if (!cell)
                          return `<td class="df-eval-matrix-td"><span class="df-eval-cell-chip is-empty">—</span></td>`;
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
                        const tip = `${row.taskId} @ ${shortRunLabel(col)} · ${cell.status}${cell.durationSec !== null ? ` · ${fmtSec(cell.durationSec)}` : ""}${cell.turns !== null ? ` · ${cell.turns} turns` : ""}${cell.failureBucket ? ` · ${cell.failureBucket}` : cell.stopReason ? ` · ${cell.stopReason}` : ""}`;
                        return `
                          <td class="df-eval-matrix-td">
                            <button type="button" class="df-eval-cell-chip ${cls}" data-matrix-cell-run="${esc(col.runId)}" data-matrix-cell-task="${esc(row.taskId)}" title="${esc(tip)}">${sym}</button>
                          </td>
                        `;
                      })
                      .join("")}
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

function renderEvalsShell(container, ctx) {
  if (evalState.loading && !evalState.loaded) {
    container.innerHTML = `<div class="df-page">${renderLoadingState({
      title: t("evals.loading"),
      hint: t("loading.hint"),
      iconName: "evals",
      rows: 5,
    })}</div>`;
    return;
  }

  if (evalState.error && !evalState.data) {
    container.innerHTML = `<div class="df-page">${renderErrorBanner({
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
      <div class="df-page">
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

  container.innerHTML = `
    <div class="df-page" id="ev-page-root">
      <div class="df-eval-topbar">
        <div class="df-eval-suite-pills" role="tablist" aria-label="${esc(t("evals.suiteSelect"))}">
          ${suites
            .map((s) => {
              const active = s.suite === activeSuiteObj?.suite;
              const rate = primaryRate(s.latestRun?.summary);
              return `
                <button type="button" role="tab" aria-selected="${active}" class="df-eval-suite-tab ${active ? "is-active" : ""}" data-suite="${esc(s.suite)}">
                  <span>${esc(suiteDisplayName(s.suite))}</span>
                  <span class="df-pill ${rate >= 0.85 ? "df-pill-green" : rate >= 0.65 ? "df-pill-amber" : "df-pill-red"} mono">${fmtPct(rate)}</span>
                </button>
              `;
            })
            .join("")}
        </div>

        <div class="df-eval-controls">
          <div class="df-eval-subtabs" role="tablist">
            ${[
              ["scoreboard", t("evals.tabScoreboard")],
              ["compare", t("evals.tabCompare")],
              ["matrix", t("evals.tabMatrix")],
            ]
              .map(
                ([tabKey, label]) =>
                  `<button type="button" role="tab" aria-selected="${evalState.activeTab === tabKey}" class="df-chip ${evalState.activeTab === tabKey ? "is-active" : ""}" data-eval-tab="${tabKey}">${esc(label)}</button>`,
              )
              .join("")}
          </div>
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
            ${["baseline", "ship", "reject", "experiment"]
              .map(
                (v) =>
                  `<option value="${v}" ${evalState.verdictFilter === v ? "selected" : ""}>${esc(verdictLabel(v))}</option>`,
              )
              .join("")}
          </select>
        </div>
      </div>

      ${
        !activeSuiteObj
          ? renderEmptyState({ iconName: "evals", title: t("evals.filteredEmptyTitle") })
          : evalState.activeTab === "scoreboard"
            ? renderScoreboardTab(activeSuiteObj, suiteRuns, ctx)
            : evalState.activeTab === "compare"
              ? renderCompareTab(suiteRuns)
              : renderMatrixTab()
      }
    </div>
  `;

  bindEvalsEvents(container, ctx, suiteRuns);
}

function bindEvalsEvents(container, ctx, suiteRuns) {
  container.querySelectorAll("[data-suite]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const nextSuite = btn.getAttribute("data-suite") || "";
      if (nextSuite === evalState.selectedSuite) return;
      evalState.selectedSuite = nextSuite;
      evalState.selectedRunId = "";
      evalState.compareData = null;
      evalState.matrixData = null;
      const nextRuns = (evalState.data?.runs || []).filter(
        (r) => r.suite === nextSuite && r.hasCases,
      );
      evalState.compareHeadId = nextRuns[0]?.runId || "";
      evalState.compareBaseId = nextRuns[1]?.runId || nextRuns[0]?.runId || "";
      ctx.onEvalRouteChange?.();
      renderEvalsShell(container, ctx);
      if (evalState.activeTab === "compare" && evalState.compareBaseId && evalState.compareHeadId) {
        void loadCompareData(container, ctx);
      } else if (evalState.activeTab === "matrix") {
        void loadMatrixData(container, ctx, { force: true });
      }
    });
  });

  container.querySelectorAll("[data-eval-tab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const nextTab = btn.getAttribute("data-eval-tab") || "scoreboard";
      if (nextTab === evalState.activeTab) return;
      evalState.activeTab = nextTab;
      ctx.onEvalRouteChange?.();
      renderEvalsShell(container, ctx);
      if (nextTab === "compare" && evalState.compareBaseId && evalState.compareHeadId) {
        void loadCompareData(container, ctx);
      } else if (nextTab === "matrix" && evalState.selectedSuite) {
        void loadMatrixData(container, ctx);
      }
    });
  });

  container.querySelector("#ev-filter-model")?.addEventListener("change", (e) => {
    evalState.modelFilter = e.target.value;
    evalState.matrixData = null;
    void loadEvalsData(container, ctx, { force: true });
  });

  container.querySelector("#ev-filter-verdict")?.addEventListener("change", (e) => {
    evalState.verdictFilter = e.target.value;
    void loadEvalsData(container, ctx, { force: true });
  });

  // Chart point & run row inspection
  const openRunDetail = (runId) => {
    evalState.selectedRunId = runId;
    evalState.caseStatusFilter = "all";
    evalState.caseSearch = "";
    ctx.onEvalRouteChange?.();
    void loadRunDetail(runId, container, ctx);
  };

  container.querySelectorAll("[data-chart-run]").forEach((el) => {
    const runId = el.getAttribute("data-chart-run");
    el.addEventListener("click", () => runId && openRunDetail(runId));
    el.addEventListener("keydown", (e) => {
      if ((e.key === "Enter" || e.key === " ") && runId) {
        e.preventDefault();
        openRunDetail(runId);
      }
    });
  });

  container.querySelectorAll("[data-inspect-run]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      openRunDetail(btn.getAttribute("data-inspect-run"));
    });
  });

  container.querySelectorAll("[data-select-run]").forEach((row) => {
    row.addEventListener("click", () => {
      openRunDetail(row.getAttribute("data-select-run"));
    });
  });

  container.querySelectorAll("[data-compare-as-head]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const headId = btn.getAttribute("data-compare-as-head") || "";
      const withCases = suiteRuns.filter((r) => r.hasCases);
      const headIdx = withCases.findIndex((r) => r.runId === headId);
      const baseCandidate =
        withCases[headIdx + 1]?.runId || withCases.find((r) => r.runId !== headId)?.runId || headId;
      evalState.compareHeadId = headId;
      evalState.compareBaseId = baseCandidate;
      evalState.activeTab = "compare";
      ctx.onEvalRouteChange?.();
      void loadCompareData(container, ctx);
    });
  });

  // Run Detail controls
  container.querySelector("#ev-close-detail")?.addEventListener("click", () => {
    evalState.selectedRunId = "";
    ctx.onEvalRouteChange?.();
    renderEvalsShell(container, ctx);
  });

  container.querySelector("#ev-retry-detail")?.addEventListener("click", () => {
    void loadRunDetail(evalState.selectedRunId, container, ctx, { force: true });
  });

  container.querySelector("#ev-export-run")?.addEventListener("click", () => {
    const run = evalState.runDetailCache.get(evalState.selectedRunId);
    if (run) downloadJson(`${run.runId}.json`, run);
  });

  container.querySelector("#ev-save-meta")?.addEventListener("click", async (e) => {
    const btn = e.currentTarget;
    const runId = evalState.selectedRunId;
    if (!runId || btn.disabled) return;
    const verdict = container.querySelector("#ev-edit-verdict")?.value;
    const notes = container.querySelector("#ev-edit-notes")?.value ?? "";
    setButtonBusy(btn, true);
    try {
      const res = await api.patchEvalRun(runId, { verdict, notes });
      const cached = evalState.runDetailCache.get(runId);
      if (cached) {
        cached.verdict = res.run.verdict;
        cached.notes = res.run.notes;
      }
      showToast(t("evals.savedToast"), "success");
      await loadEvalsData(container, ctx, { force: true });
    } catch (err) {
      showToast(err?.message || t("error.loadFailed"), "error");
    } finally {
      setButtonBusy(btn, false);
    }
  });

  container.querySelector("#ev-delete-run")?.addEventListener("click", async () => {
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
      evalState.selectedRunId = "";
      evalState.matrixData = null;
      evalState.compareData = null;
      showToast(t("evals.deletedToast"), "success");
      await loadEvalsData(container, ctx, { force: true });
      void ctx.refreshSilently?.();
    } catch (err) {
      showToast(err?.message || t("error.deleteFailed"), "error");
    }
  });

  container.querySelectorAll("[data-case-status]").forEach((btn) => {
    btn.addEventListener("click", () => {
      evalState.caseStatusFilter = btn.getAttribute("data-case-status") || "all";
      renderEvalsShell(container, ctx);
    });
  });

  container.querySelector("#ev-case-search")?.addEventListener("input", (e) => {
    evalState.caseSearch = e.target.value;
    const pos = e.target.selectionStart;
    renderEvalsShell(container, ctx);
    const nextInput = container.querySelector("#ev-case-search");
    if (nextInput) {
      nextInput.focus();
      nextInput.setSelectionRange(pos, pos);
    }
  });

  // Trajectory deep link
  container.querySelectorAll("[data-open-eval-traj]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const trajId = btn.getAttribute("data-open-eval-traj");
      if (trajId) ctx.navigate("trajectories", { trajectoryId: trajId });
    });
  });

  // Compare tab controls
  container.querySelector("#ev-cmp-base")?.addEventListener("change", (e) => {
    evalState.compareBaseId = e.target.value;
    void loadCompareData(container, ctx);
  });
  container.querySelector("#ev-cmp-head")?.addEventListener("change", (e) => {
    evalState.compareHeadId = e.target.value;
    void loadCompareData(container, ctx);
  });
  container.querySelector("#ev-cmp-swap")?.addEventListener("click", () => {
    const tmp = evalState.compareBaseId;
    evalState.compareBaseId = evalState.compareHeadId;
    evalState.compareHeadId = tmp;
    void loadCompareData(container, ctx);
  });
  container.querySelector("#ev-retry-compare")?.addEventListener("click", () => {
    void loadCompareData(container, ctx);
  });

  // Matrix tab controls
  container.querySelector("#ev-retry-matrix")?.addEventListener("click", () => {
    void loadMatrixData(container, ctx, { force: true });
  });
  container.querySelectorAll("[data-matrix-filter]").forEach((btn) => {
    btn.addEventListener("click", () => {
      evalState.matrixStatusFilter = btn.getAttribute("data-matrix-filter") || "all";
      renderEvalsShell(container, ctx);
    });
  });
  container.querySelector("#ev-matrix-search")?.addEventListener("input", (e) => {
    evalState.matrixSearch = e.target.value;
    const pos = e.target.selectionStart;
    renderEvalsShell(container, ctx);
    const nextInput = container.querySelector("#ev-matrix-search");
    if (nextInput) {
      nextInput.focus();
      nextInput.setSelectionRange(pos, pos);
    }
  });
  container.querySelectorAll("[data-matrix-cell-run]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const runId = btn.getAttribute("data-matrix-cell-run");
      const taskId = btn.getAttribute("data-matrix-cell-task") || "";
      if (!runId) return;
      evalState.activeTab = "scoreboard";
      evalState.selectedRunId = runId;
      evalState.caseStatusFilter = "all";
      evalState.caseSearch = taskId;
      ctx.onEvalRouteChange?.();
      void loadRunDetail(runId, container, ctx);
    });
  });
}

export function renderEvalsView(container, ctx, opts = {}) {
  if (!evalState.loaded && !evalState.loading) {
    void loadEvalsData(container, ctx, { force: false });
    return;
  }
  if (opts.isPoll && container.querySelector("#ev-page-root")) {
    return;
  }
  renderEvalsShell(container, ctx);
}
