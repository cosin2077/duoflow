/**
 * Trajectory Analytics Overview & Side-by-Side Compare View renderers.
 */

import { formatOutcomeLabel, formatSignalLabel, formatTriageStatus, getLocale, t } from "./i18n.js";
import { buildTrajectoryComparison } from "./traj-diagnostics.js";
import {
  esc,
  formatCompactNumber,
  formatDuration,
  formatNumber,
  icon,
  renderEmptyState,
  statusPillClass,
} from "./utils.js";

function fmtPct(ratio) {
  if (ratio === null || ratio === undefined || !Number.isFinite(Number(ratio))) return "—";
  return `${Math.round(Number(ratio) * 100)}%`;
}

function fmtDelta(valA, valB, { lowerIsBetter = true, unit = "", format = null } = {}) {
  if (valA === null || valA === undefined || valB === null || valB === undefined) return "—";
  const diff = Number(valB) - Number(valA);
  if (!Number.isFinite(diff) || diff === 0) return `<span class="muted">0</span>`;
  const good = lowerIsBetter ? diff < 0 : diff > 0;
  const cls = good ? "df-delta-good" : "df-delta-bad";
  const sign = diff > 0 ? "+" : "-";
  const absFormatted = format ? format(Math.abs(diff)) : `${formatNumber(Math.abs(diff))}${unit}`;
  return `<span class="${cls} mono">${sign}${esc(absFormatted)}</span>`;
}

export function renderAnalyticsDashboard(analytics, opts = {}) {
  const zh = getLocale() === "zh-CN";
  const days = opts.days ?? 0;
  if (!analytics?.summary) {
    return renderEmptyState({
      iconName: "trajectories",
      title: t("traj.emptyTitle"),
      hint: t("traj.emptyHint"),
    });
  }

  const s = analytics.summary;
  const trend = Array.isArray(analytics.trend) ? analytics.trend : [];
  const signals = Array.isArray(analytics.signalBreakdown) ? analytics.signalBreakdown : [];
  const tools = Array.isArray(analytics.toolBreakdown) ? analytics.toolBreakdown : [];
  const models = Array.isArray(analytics.modelBreakdown) ? analytics.modelBreakdown : [];
  const versions = Array.isArray(analytics.versionBreakdown) ? analytics.versionBreakdown : [];
  const origins = Array.isArray(analytics.originBreakdown) ? analytics.originBreakdown : [];
  const clientRows = Array.isArray(analytics.clientBreakdown) ? analytics.clientBreakdown : [];
  const knownClients = Array.isArray(opts.clients) ? opts.clients : [];
  const triage = analytics.triageBreakdown || {};

  const resolveClientOnline = (row) => {
    if (row.clientId) {
      return knownClients.some((c) => c.clientId === row.clientId && c.online);
    }
    return knownClients.some((c) => c.clientName === row.clientName && c.online);
  };

  const maxDayTotal = Math.max(1, ...trend.map((d) => d.total));
  const maxSignalCount = Math.max(1, ...signals.map((item) => item.count));
  const triageStatuses = ["untriaged", "investigating", "identified", "resolved", "ignored"];
  const triageSum = triageStatuses.reduce((sum, k) => sum + Number(triage[k] || 0), 0);
  const triageEligible = Number(s.triageEligibleCount ?? triageSum);
  const totalTriage = Math.max(1, triageEligible);
  const showBarCounts = trend.length > 0 && trend.length <= 10;
  const otherOutcomeCount = Math.max(
    0,
    Number(s.filtered ?? s.total ?? 0) -
      Number(s.completedCount || 0) -
      Number(s.failedCount || 0) -
      Number(s.abortedCount || 0),
  );

  return `
    <div class="df-analytics-page">
      <div class="df-inspector-head">
        <div class="df-inspector-head-main">
          <h2 class="df-inspector-title">${esc(t("traj.analyticsTitle"))}</h2>
          <div class="df-row-meta">
            <span>${formatNumber(s.filtered)} / ${formatNumber(s.total)} ${esc(t("traj.colSamples"))}</span>
            <span>${formatNumber(s.totalTokens)} ${esc(t("overview.tokUnit"))}</span>
            ${s.totalCompactions > 0 ? `<span>${esc(t("traj.compactions"))}: ${formatNumber(s.totalCompactions)}</span>` : ""}
            ${s.totalRepeatedToolCalls > 0 ? `<span style="color:var(--amber-text)">${esc(t("traj.repeatedTools"))}: ${formatNumber(s.totalRepeatedToolCalls)}</span>` : ""}
          </div>
        </div>
        <div class="df-filter-chips" role="group" aria-label="Time range">
          ${[
            [0, t("traj.analyticsRangeAll")],
            [1, t("traj.analyticsRange1d")],
            [7, t("traj.analyticsRange7d")],
            [30, t("traj.analyticsRange30d")],
          ]
            .map(
              ([val, label]) => `
            <button type="button" class="df-filter-chip ${days === val ? "is-active" : ""}" aria-pressed="${days === val}" data-an-days="${val}">
              ${esc(label)}
            </button>`,
            )
            .join("")}
        </div>
      </div>

      <div class="df-analytics-kpi-grid">
        <div class="df-mini-stat" title="${esc(`${formatNumber(s.completedCount)} OK · ${formatNumber(s.failedCount)} ERR · ${formatNumber(s.abortedCount)} ABT${otherOutcomeCount > 0 ? ` · ${formatNumber(otherOutcomeCount)} ${zh ? "部分/其他" : "Partial/Other"}` : ""}`)}">
          <div class="df-mini-stat-label">${esc(t("traj.analyticsSuccessRate"))}</div>
          <div class="df-mini-stat-val" style="${s.successRate !== null && s.successRate < 0.7 ? "color:var(--red-text)" : "color:var(--green-text)"}">${esc(fmtPct(s.successRate))}</div>
          <div class="df-mini-stat-sub">${formatNumber(s.completedCount)} OK · ${formatNumber(s.failedCount)} ERR · ${formatNumber(s.abortedCount)} ABT${otherOutcomeCount > 0 ? ` · ${formatNumber(otherOutcomeCount)} ${zh ? "其他" : "OTH"}` : ""}</div>
        </div>
        <div class="df-mini-stat">
          <div class="df-mini-stat-label">${esc(t("traj.analyticsP50P90"))}</div>
          <div class="df-mini-stat-val">${esc(formatDuration(s.p50DurationMs))} / ${esc(formatDuration(s.p90DurationMs))}</div>
          <div class="df-mini-stat-sub">${esc(t("traj.modelWorkTime"))}: ${esc(formatDuration(s.avgModelWorkMs))}</div>
        </div>
        <div class="df-mini-stat" title="${esc(`${s.avgWarmCacheHitRatio !== null && s.avgWarmCacheHitRatio !== undefined ? `${zh ? "热态" : "Warm"} ${fmtPct(s.avgWarmCacheHitRatio)} · ` : ""}In ${formatNumber(s.totalInputTokens)} · Out ${formatNumber(s.totalOutputTokens)}`)}">
          <div class="df-mini-stat-label">${esc(t("traj.analyticsAvgCache"))}</div>
          <div class="df-mini-stat-val">${esc(fmtPct(s.avgCacheHitRatio))}</div>
          <div class="df-mini-stat-sub">${s.avgWarmCacheHitRatio !== null && s.avgWarmCacheHitRatio !== undefined ? `<span class="df-nowrap">${zh ? "热态" : "Warm"} ${esc(fmtPct(s.avgWarmCacheHitRatio))}</span> · ` : ""}<span class="df-nowrap">In ${esc(formatCompactNumber(s.totalInputTokens))}</span> · <span class="df-nowrap">Out ${esc(formatCompactNumber(s.totalOutputTokens))}</span></div>
        </div>
        <div class="df-mini-stat">
          <div class="df-mini-stat-label">${esc(t("traj.analyticsToolFailRate"))}</div>
          <div class="df-mini-stat-val" style="${s.toolFailureRate > 0.15 ? "color:var(--red-text)" : ""}">${esc(fmtPct(s.toolFailureRate))}</div>
          <div class="df-mini-stat-sub">${formatNumber(s.totalToolFailures)} / ${formatNumber(s.totalToolCalls)} ${esc(t("traj.toolsShort"))}</div>
        </div>
        <div class="df-mini-stat">
          <div class="df-mini-stat-label">${esc(t("traj.analyticsUntriaged"))}</div>
          <div class="df-mini-stat-val" style="${s.untriagedIssues > 0 ? "color:var(--amber-text)" : ""}">${formatNumber(s.untriagedIssues)}</div>
          <div class="df-mini-stat-sub">${formatNumber(s.issueCount)} ${esc(t("overview.issuesCount"))}</div>
        </div>
      </div>

      <div class="df-analytics-grid">
        <div class="df-card df-card-tight">
          <div class="df-card-header">
            <div class="df-card-title">${esc(t("traj.analyticsTrendTitle"))}</div>
            <div class="df-trend-legend">
              <span class="df-trend-legend-item"><i class="df-trend-swatch is-total"></i>${esc(t("traj.analyticsTrendTotal"))}</span>
              <span class="df-trend-legend-item"><i class="df-trend-swatch is-issue"></i>${esc(t("traj.analyticsTrendIssues"))}</span>
              <span class="muted mono" style="font-size:11px">${trend.length}d</span>
            </div>
          </div>
          <div style="padding:14px 16px">
            ${
              trend.length === 0
                ? `<div class="muted" style="font-size:12px">${esc(t("common.noData"))}</div>`
                : `<div class="df-trend-chart" role="img" aria-label="${esc(t("traj.analyticsTrendTitle"))}">
                    ${trend
                      .map((d) => {
                        const totalH = Math.max(6, Math.round((d.total / maxDayTotal) * 100));
                        const issuePct = d.total > 0 ? Math.round((d.issues / d.total) * 100) : 0;
                        const shortDate = d.date.slice(5);
                        return `
                          <div class="df-trend-col" title="${esc(`${d.date}: ${d.total} total, ${d.issues} issues, ${formatNumber(d.totalTokens)} tok`)}">
                            ${showBarCounts ? `<span class="df-trend-val mono">${formatNumber(d.total)}${d.issues > 0 ? `<em class="df-trend-val-issue">/${formatNumber(d.issues)}</em>` : ""}</span>` : ""}
                            <div class="df-trend-bar-track">
                              <div class="df-trend-bar" style="height:${totalH}%">
                                ${issuePct > 0 ? `<div class="df-trend-bar-issue" style="height:${issuePct}%"></div>` : ""}
                              </div>
                            </div>
                            <span class="df-trend-label mono">${esc(shortDate)}</span>
                          </div>`;
                      })
                      .join("")}
                  </div>`
            }
          </div>
        </div>

        <div class="df-card df-card-tight">
          <div class="df-card-header">
            <div class="df-card-title">${esc(t("traj.analyticsSignalsTitle"))}</div>
            <span class="df-nav-badge">${signals.length}</span>
          </div>
          <div style="padding:12px 14px;display:flex;flex-direction:column;gap:8px">
            ${
              signals.length === 0
                ? `<div class="muted" style="font-size:12px">${esc(t("traj.emptyErrors"))}</div>`
                : signals
                    .slice(0, 8)
                    .map((sig) => {
                      const pct = Math.max(6, Math.round((sig.count / maxSignalCount) * 100));
                      return `
                        <button type="button" class="df-bar-row-btn" data-an-drill-signal="${esc(sig.signal)}">
                          <div class="df-bar-row-head">
                            <span class="mono truncate" title="${esc(sig.signal)}">${esc(formatSignalLabel(sig.signal))}</span>
                            <span class="mono muted">${formatNumber(sig.count)}</span>
                          </div>
                          <div class="df-bar-track"><span class="df-bar-fill is-amber" style="width:${pct}%"></span></div>
                        </button>`;
                    })
                    .join("")
            }
          </div>
        </div>
      </div>

      <div class="df-card df-card-tight">
        <div class="df-card-header">
          <div class="df-card-title">${esc(t("traj.analyticsTriageTitle"))}</div>
          <span class="muted mono" style="font-size:11.5px">${esc(t("traj.analyticsTriageScope"))} · ${formatNumber(triageEligible)} / ${formatNumber(s.filtered)}</span>
        </div>
        <div class="df-triage-strip">
          ${triageStatuses
            .map((st) => {
              const cnt = Number(triage[st] || 0);
              const pct = triageEligible > 0 ? Math.round((cnt / totalTriage) * 100) : 0;
              return `
                <button type="button" class="df-triage-chip-stat" data-an-drill-triage="${esc(st)}">
                  <span class="df-pill df-triage-pill-${esc(st)}">${esc(formatTriageStatus(st))}</span>
                  <strong class="mono">${formatNumber(cnt)}</strong>
                  <span class="muted mono" style="font-size:11px">${pct}%</span>
                </button>`;
            })
            .join("")}
        </div>
      </div>

      <div class="df-card df-card-tight">
        <div class="df-card-header">
          <div class="df-card-title">${esc(t("traj.analyticsToolsTitle"))}</div>
          <span class="df-nav-badge">${tools.length}</span>
        </div>
        ${
          tools.length === 0
            ? `<div style="padding:14px" class="muted">${esc(t("common.noData"))}</div>`
            : `<div class="df-table-wrap">
                <table class="df-table">
                  <thead>
                    <tr>
                      <th>${esc(t("traj.colTool"))}</th>
                      <th class="num">${esc(t("traj.colCalls"))}</th>
                      <th class="num">${esc(t("traj.colFailures"))}</th>
                      <th class="num">${esc(t("traj.colFailRate"))}</th>
                      <th class="num">${esc(t("traj.colAvgDur"))}</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${tools
                      .slice(0, 12)
                      .map(
                        (tb) => `
                      <tr>
                        <td class="mono">${esc(tb.name)}</td>
                        <td class="num mono">${formatNumber(tb.calls)}</td>
                        <td class="num mono" style="${tb.failures > 0 ? "color:var(--red-text);font-weight:600" : ""}">${formatNumber(tb.failures)}</td>
                        <td class="num mono" style="${tb.failureRate >= 0.2 ? "color:var(--red-text)" : ""}">${esc(fmtPct(tb.failureRate))}</td>
                        <td class="num mono">${esc(formatDuration(tb.avgDurationMs))}</td>
                      </tr>`,
                      )
                      .join("")}
                  </tbody>
                </table>
              </div>`
        }
      </div>

      <div class="df-analytics-grid">
        <div class="df-card df-card-tight">
          <div class="df-card-header">
            <div class="df-card-title">${esc(t("traj.analyticsModelsTitle"))}</div>
            <span class="df-nav-badge">${models.length}</span>
          </div>
          ${
            models.length === 0
              ? `<div style="padding:14px" class="muted">${esc(t("common.noData"))}</div>`
              : `<div class="df-table-wrap">
                  <table class="df-table">
                    <thead>
                      <tr>
                        <th>${esc(t("traj.colModel"))}</th>
                        <th class="num">${esc(t("traj.colSamples"))}</th>
                        <th class="num">${esc(t("traj.colSuccess"))}</th>
                        <th class="num">${esc(t("traj.colAvgDur"))}</th>
                        <th class="num">${esc(t("traj.colAvgTok"))}</th>
                        <th class="num">${esc(t("traj.cacheHit"))}</th>
                      </tr>
                    </thead>
                    <tbody>
                      ${models
                        .map(
                          (m) => `
                        <tr class="${m.model !== "(unknown)" ? "is-clickable" : ""}" ${m.model !== "(unknown)" ? `data-an-drill-model="${esc(m.model)}"` : ""}>
                          <td class="mono truncate" style="max-width:170px" title="${esc(m.model)}">${esc(m.model)}</td>
                          <td class="num mono">${formatNumber(m.count)}</td>
                          <td class="num mono">${esc(fmtPct(m.successRate))}</td>
                          <td class="num mono">${esc(formatDuration(m.avgDurationMs))}</td>
                          <td class="num mono">${formatNumber(m.avgTokens)}</td>
                          <td class="num mono">${esc(fmtPct(m.avgCacheHitRatio))}</td>
                        </tr>`,
                        )
                        .join("")}
                    </tbody>
                  </table>
                </div>`
          }
        </div>

        <div class="df-card df-card-tight">
          <div class="df-card-header">
            <div class="df-card-title">${esc(t("traj.analyticsVersionsTitle"))}</div>
            <span class="df-nav-badge">${versions.length}</span>
          </div>
          ${
            versions.length === 0
              ? `<div style="padding:14px" class="muted">${esc(t("common.noData"))}</div>`
              : `<div class="df-table-wrap">
                  <table class="df-table">
                    <thead>
                      <tr>
                        <th>${esc(t("traj.colVersion"))}</th>
                        <th class="num">${esc(t("traj.colSamples"))}</th>
                        <th class="num">${esc(t("traj.colSuccess"))}</th>
                        <th class="num">${esc(t("traj.colIssues"))}</th>
                        <th class="num">${esc(t("traj.colAvgDur"))}</th>
                        <th class="num">${esc(t("traj.colAvgTok"))}</th>
                      </tr>
                    </thead>
                    <tbody>
                      ${versions
                        .map(
                          (v) => `
                        <tr class="${v.version !== "(unknown)" ? "is-clickable" : ""}" ${v.version !== "(unknown)" ? `data-an-drill-version="${esc(v.version)}"` : ""}>
                          <td class="mono">${esc(v.version)}</td>
                          <td class="num mono">${formatNumber(v.count)}</td>
                          <td class="num mono">${esc(fmtPct(v.successRate))}</td>
                          <td class="num mono" style="${v.issueCount > 0 ? "color:var(--amber-text)" : ""}">${formatNumber(v.issueCount)}</td>
                          <td class="num mono">${esc(formatDuration(v.avgDurationMs))}</td>
                          <td class="num mono">${formatNumber(v.avgTokens)}</td>
                        </tr>`,
                        )
                        .join("")}
                    </tbody>
                  </table>
                </div>`
          }
        </div>
      </div>

      ${
        clientRows.length > 0
          ? `<div class="df-card df-card-tight">
              <div class="df-card-header">
                <div class="df-card-title">${esc(t("traj.analyticsClientsTitle"))}</div>
                <span class="df-nav-badge">${clientRows.length}</span>
              </div>
              <div class="df-table-wrap">
                <table class="df-table">
                  <thead>
                    <tr>
                      <th>${esc(t("traj.colClient"))}</th>
                      <th class="num">${esc(t("traj.colSamples"))}</th>
                      <th class="num">${esc(t("traj.colSuccess"))}</th>
                      <th class="num">${esc(t("traj.colIssues"))}</th>
                      <th class="num">${esc(t("traj.colWarmCache"))}</th>
                      <th class="num">${esc(t("traj.colAvgDur"))}</th>
                      <th class="num">${esc(t("traj.colVersion"))}</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${clientRows
                      .slice(0, 15)
                      .map((c) => {
                        const isOnline = resolveClientOnline(c);
                        const canDrill = c.clientKey && c.clientKey !== "(unknown)";
                        return `
                      <tr class="${canDrill ? "is-clickable" : ""}" ${canDrill ? `data-an-drill-client="${esc(c.clientKey)}"` : ""}>
                        <td>
                          <span class="df-inline-client-cell">
                            <span class="df-live-dot ${isOnline ? "" : "is-off"}"></span>
                            <span class="truncate" style="max-width:220px" title="${esc(c.clientId ? `${c.clientName} (${c.clientId})` : c.clientName)}">${esc(c.clientName)}</span>
                          </span>
                        </td>
                        <td class="num mono">${formatNumber(c.count)}</td>
                        <td class="num mono">${esc(fmtPct(c.successRate))}</td>
                        <td class="num mono" style="${c.issueCount > 0 ? "color:var(--amber-text)" : ""}">${formatNumber(c.issueCount)}</td>
                        <td class="num mono">${esc(fmtPct(c.avgWarmCacheHitRatio ?? c.avgCacheHitRatio))}</td>
                        <td class="num mono">${esc(formatDuration(c.avgDurationMs))}</td>
                        <td class="num mono">${c.extensionVersion ? esc(`v${c.extensionVersion}`) : "—"}</td>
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
        origins.length > 0
          ? `<div class="df-card df-card-tight">
              <div class="df-card-header">
                <div class="df-card-title">${esc(t("traj.analyticsOriginsTitle"))}</div>
                <span class="df-nav-badge">${origins.length}</span>
              </div>
              <div class="df-table-wrap">
                <table class="df-table">
                  <thead>
                    <tr>
                      <th>${esc(t("traj.colOrigin"))}</th>
                      <th class="num">${esc(t("traj.colSamples"))}</th>
                      <th class="num">${esc(t("traj.colIssues"))}</th>
                      <th class="num">${esc(t("traj.failed"))}</th>
                      <th class="num">${esc(t("traj.colAvgDur"))}</th>
                      <th class="num">${esc(t("traj.totalTokens"))}</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${origins
                      .slice(0, 10)
                      .map(
                        (o) => `
                      <tr class="${o.origin !== "(unknown)" ? "is-clickable" : ""}" ${o.origin !== "(unknown)" ? `data-an-drill-origin="${esc(o.origin)}"` : ""}>
                        <td class="mono truncate" style="max-width:260px" title="${esc(o.origin)}">${esc(o.origin)}</td>
                        <td class="num mono">${formatNumber(o.count)}</td>
                        <td class="num mono" style="${o.issueCount > 0 ? "color:var(--amber-text)" : ""}">${formatNumber(o.issueCount)}</td>
                        <td class="num mono" style="${o.failedCount > 0 ? "color:var(--red-text)" : ""}">${formatNumber(o.failedCount)}</td>
                        <td class="num mono">${esc(formatDuration(o.avgDurationMs))}</td>
                        <td class="num mono">${formatNumber(o.totalTokens)}</td>
                      </tr>`,
                      )
                      .join("")}
                  </tbody>
                </table>
              </div>
            </div>`
          : ""
      }
    </div>
  `;
}

export function renderDiffLinesHtml(diff) {
  if (!diff || diff.identical) return "";
  return `
    <div class="df-diff-summary">
      <span class="df-delta-good mono">+${diff.added}</span>
      <span class="df-delta-bad mono">-${diff.removed}</span>
    </div>
    <div class="df-diff-box mono">
      ${diff.hunks
        .map((h) => {
          if (h.type === "skip") {
            return `<div class="df-diff-line is-skip">… (${h.count} unchanged lines) …</div>`;
          }
          const prefix = h.type === "add" ? "+" : h.type === "del" ? "-" : " ";
          return `<div class="df-diff-line is-${h.type}"><span class="df-diff-ln">${h.lineA ?? ""}</span><span class="df-diff-ln">${h.lineB ?? ""}</span><span class="df-diff-sign">${prefix}</span><span class="df-diff-code">${esc(h.line)}</span></div>`;
        })
        .join("")}
    </div>
  `;
}

export function renderCompareView(docA, itemA, docB, itemB) {
  const cmp = buildTrajectoryComparison(docA, itemA, docB, itemB);
  const { a, b, toolRows, promptDiff } = cmp;

  const metricRows = [
    {
      label: t("traj.totalTokens"),
      va: formatNumber(a.totalTokens),
      vb: formatNumber(b.totalTokens),
      delta: fmtDelta(a.totalTokens, b.totalTokens, { lowerIsBetter: true }),
    },
    {
      label: t("traj.peakInput"),
      va: formatNumber(a.peakInput),
      vb: formatNumber(b.peakInput),
      delta: fmtDelta(a.peakInput, b.peakInput, { lowerIsBetter: true }),
    },
    {
      label: t("traj.cacheHit"),
      va: fmtPct(a.cacheHit),
      vb: fmtPct(b.cacheHit),
      delta:
        a.cacheHit !== null && b.cacheHit !== null
          ? fmtDelta(Math.round(a.cacheHit * 100), Math.round(b.cacheHit * 100), {
              lowerIsBetter: false,
              unit: "%",
            })
          : "—",
    },
    {
      label: t("traj.duration"),
      va: formatDuration(a.durationMs),
      vb: formatDuration(b.durationMs),
      delta: fmtDelta(a.durationMs, b.durationMs, { lowerIsBetter: true, format: formatDuration }),
    },
    {
      label: t("traj.modelWorkTime"),
      va: formatDuration(a.modelWorkMs),
      vb: formatDuration(b.modelWorkMs),
      delta: fmtDelta(a.modelWorkMs, b.modelWorkMs, {
        lowerIsBetter: true,
        format: formatDuration,
      }),
    },
    {
      label: t("traj.modelCalls"),
      va: formatNumber(a.modelCalls),
      vb: formatNumber(b.modelCalls),
      delta: fmtDelta(a.modelCalls, b.modelCalls, { lowerIsBetter: true }),
    },
    {
      label: t("traj.toolCalls"),
      va: formatNumber(a.toolCalls),
      vb: formatNumber(b.toolCalls),
      delta: fmtDelta(a.toolCalls, b.toolCalls, { lowerIsBetter: true }),
    },
    {
      label: t("traj.toolFailures"),
      va: formatNumber(a.toolFailures),
      vb: formatNumber(b.toolFailures),
      delta: fmtDelta(a.toolFailures, b.toolFailures, { lowerIsBetter: true }),
    },
    {
      label: t("traj.repeatedTools"),
      va: formatNumber(a.repeats),
      vb: formatNumber(b.repeats),
      delta: fmtDelta(a.repeats, b.repeats, { lowerIsBetter: true }),
    },
    {
      label: t("traj.compactions"),
      va: formatNumber(a.compactions),
      vb: formatNumber(b.compactions),
      delta: fmtDelta(a.compactions, b.compactions, { lowerIsBetter: true }),
    },
  ];

  return `
    <div class="df-analytics-page">
      <div class="df-inspector-head">
        <div class="df-inspector-head-main">
          <h2 class="df-inspector-title">${esc(t("traj.compareTitle"))}</h2>
          <div class="df-row-meta">
            <span class="df-pill df-pill-blue">A</span>
            <span class="truncate" style="max-width:220px">${esc(a.title)}</span>
            <span class="muted">vs</span>
            <span class="df-pill df-pill-accent">B</span>
            <span class="truncate" style="max-width:220px">${esc(b.title)}</span>
          </div>
        </div>
        <button type="button" class="df-btn df-btn-sm" id="tr-compare-exit">${icon("close")}<span>${esc(t("traj.compareExit"))}</span></button>
      </div>

      <div class="df-compare-headers">
        <div class="df-card df-card-tight" style="padding:12px 14px">
          <div class="df-row-title">
            <span class="df-pill df-pill-blue">A</span>
            <span class="df-pill ${statusPillClass(a.outcome)}">${esc(formatOutcomeLabel(a.outcome))}</span>
            <strong class="truncate">${esc(a.title)}</strong>
          </div>
          <div class="df-row-meta" style="margin-top:6px">
            <span class="mono">${esc(a.model)}</span>
            <span class="mono">v${esc(a.version)}</span>
            <span class="truncate">${esc(a.origin)}</span>
          </div>
        </div>
        <div class="df-card df-card-tight" style="padding:12px 14px">
          <div class="df-row-title">
            <span class="df-pill df-pill-accent">B</span>
            <span class="df-pill ${statusPillClass(b.outcome)}">${esc(formatOutcomeLabel(b.outcome))}</span>
            <strong class="truncate">${esc(b.title)}</strong>
          </div>
          <div class="df-row-meta" style="margin-top:6px">
            <span class="mono">${esc(b.model)}</span>
            <span class="mono">v${esc(b.version)}</span>
            <span class="truncate">${esc(b.origin)}</span>
          </div>
        </div>
      </div>

      <div class="df-card df-card-tight">
        <div class="df-table-wrap">
          <table class="df-table">
            <thead>
              <tr>
                <th>${esc(t("traj.compareMetric"))}</th>
                <th class="num">A</th>
                <th class="num">B</th>
                <th class="num">${esc(t("traj.compareDelta"))}</th>
              </tr>
            </thead>
            <tbody>
              ${metricRows
                .map(
                  (r) => `
                <tr>
                  <td>${esc(r.label)}</td>
                  <td class="num mono">${esc(r.va)}</td>
                  <td class="num mono">${esc(r.vb)}</td>
                  <td class="num">${r.delta}</td>
                </tr>`,
                )
                .join("")}
            </tbody>
          </table>
        </div>
      </div>

      ${
        toolRows.length > 0
          ? `<div class="df-card df-card-tight">
              <div class="df-card-header">
                <div class="df-card-title">${esc(t("traj.compareToolsTitle"))}</div>
                <span class="df-nav-badge">${toolRows.length}</span>
              </div>
              <div class="df-table-wrap">
                <table class="df-table">
                  <thead>
                    <tr>
                      <th>${esc(t("traj.colTool"))}</th>
                      <th class="num">A (${esc(t("traj.colCalls"))} / ${esc(t("traj.colFailures"))})</th>
                      <th class="num">B (${esc(t("traj.colCalls"))} / ${esc(t("traj.colFailures"))})</th>
                      <th class="num">${esc(t("traj.compareDelta"))}</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${toolRows
                      .map(
                        (tr) => `
                      <tr>
                        <td class="mono">${esc(tr.name)}</td>
                        <td class="num mono">${tr.aCalls}${tr.aFail > 0 ? ` <span style="color:var(--red-text)">(${tr.aFail} err)</span>` : ""}</td>
                        <td class="num mono">${tr.bCalls}${tr.bFail > 0 ? ` <span style="color:var(--red-text)">(${tr.bFail} err)</span>` : ""}</td>
                        <td class="num">${fmtDelta(tr.aCalls, tr.bCalls, { lowerIsBetter: true })}</td>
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
          <div class="df-card-title">${esc(t("traj.comparePromptDiffTitle"))}</div>
        </div>
        <div style="padding:12px 14px">
          ${
            !promptDiff
              ? `<div class="muted" style="font-size:12px">${esc(t("traj.compareNoPrompt"))}</div>`
              : promptDiff.identical
                ? `<div class="muted" style="font-size:12px">${esc(t("traj.compareSamePrompt"))}</div>`
                : renderDiffLinesHtml(promptDiff)
          }
        </div>
      </div>
    </div>
  `;
}
