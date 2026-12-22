import { api } from "./api.js";
import { getLocale, t } from "./i18n.js";
import {
  copyText,
  downloadJson,
  esc,
  formatBytes,
  formatDuration,
  formatNumber,
  formatRelativeTime,
  formatTime,
  icon,
  prettyJson,
  showToast,
  statusPillClass,
} from "./utils.js";

const state = {
  search: "",
  outcome: "",
  issuesOnly: false,
  signal: "",
  selectedId: null,
  detail: null,
  detailLoading: false,
  detailTab: "timeline", // timeline | defs | raw
};

export function selectTrajectoryId(id) {
  if (id && id !== state.selectedId) {
    state.selectedId = id;
    state.detail = null;
  }
}

async function fetchDetail(id, rerender) {
  state.selectedId = id;
  state.detailLoading = true;
  rerender();
  try {
    state.detail = await api.getTrajectory(id);
  } catch (err) {
    showToast(err.message || "Failed to load trajectory", "error");
    state.detail = null;
  } finally {
    state.detailLoading = false;
    rerender();
  }
}

export function renderTrajectoriesView(container, ctx) {
  const { trajectories, reloadTrajectories } = ctx;
  const locale = getLocale();
  const rerender = () => renderTrajectoriesView(container, ctx);

  const allItems = trajectories || [];
  const allSignals = [...new Set(allItems.flatMap((it) => it.signals || []))].sort();

  const q = state.search.trim().toLowerCase();
  const filtered = allItems.filter((item) => {
    if (state.outcome && item.outcome !== state.outcome) return false;
    if (state.issuesOnly && !item.hasIssues && item.outcome === "completed") return false;
    if (state.signal && !(item.signals || []).includes(state.signal)) return false;
    if (q) {
      const hay =
        `${item.title || ""} ${item.origin || ""} ${item.model || ""} ${item.id} ${item.clientName || ""}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  if (state.selectedId && !state.detail && !state.detailLoading) {
    void fetchDetail(state.selectedId, rerender);
  }

  container.innerHTML = `
    <div class="df-split">
      <div class="df-split-left">
        <div class="df-filter-bar">
          <input class="df-input" id="tr-search" style="flex:1;min-width:160px;height:28px;font-size:12px" placeholder="${esc(t("traj.searchPlaceholder"))}" value="${esc(state.search)}">
          <button type="button" class="df-filter-chip ${state.issuesOnly ? "is-active" : ""}" id="tr-issues">${esc(t("traj.issuesOnly"))}</button>
        </div>
        <div class="df-filter-bar" style="padding-top:6px;padding-bottom:6px;gap:5px">
          ${["", "completed", "failed", "aborted"]
            .map(
              (val) =>
                `<button type="button" class="df-filter-chip ${state.outcome === val ? "is-active" : ""}" data-outcome="${esc(val)}">${esc(val || t("traj.all"))}</button>`,
            )
            .join("")}
          ${
            allSignals.length > 0
              ? `<select class="df-select" id="tr-signal" style="width:auto;height:25px;font-size:11.5px;padding:0 6px;margin-left:auto">
                  <option value="">Signal: All</option>
                  ${allSignals
                    .map(
                      (s) =>
                        `<option value="${esc(s)}" ${state.signal === s ? "selected" : ""}>${esc(s)}</option>`,
                    )
                    .join("")}
                </select>`
              : ""
          }
        </div>
        <div style="flex:1;overflow:auto">
          ${
            filtered.length === 0
              ? `<div class="df-empty"><div class="df-empty-title">${esc(t("common.noData"))}</div></div>`
              : `<div class="df-list">
                  ${filtered
                    .map(
                      (item) => `
                    <div class="df-row is-clickable ${state.selectedId === item.id ? "is-selected" : ""}" data-traj-id="${esc(item.id)}">
                      <div class="df-row-main">
                        <div class="df-row-title">
                          <span class="df-pill ${statusPillClass(item.outcome)}">${esc(item.outcome)}</span>
                          <span class="truncate">${esc(item.title || item.id)}</span>
                        </div>
                        <div class="df-row-meta">
                          ${item.origin ? `<span class="mono">${esc(item.origin.replace(/^https?:\/\//, ""))}</span>` : ""}
                          ${item.model ? `<span class="mono">${esc(item.model)}</span>` : ""}
                          <span>${item.toolCalls ?? 0} tools</span>
                          ${item.totalTokens ? `<span>${formatNumber(item.totalTokens)} tok</span>` : ""}
                          <span>${esc(formatBytes(item.sizeBytes))}</span>
                          <span>${esc(formatRelativeTime(item.receivedAt, locale))}</span>
                        </div>
                        ${
                          (item.signals || []).length > 0
                            ? `<div style="display:flex;flex-wrap:wrap;gap:4px;margin-top:4px">
                                ${item.signals
                                  .slice(0, 4)
                                  .map(
                                    (s) =>
                                      `<span class="df-pill df-pill-amber" style="font-size:10px;padding:1px 6px">${esc(s)}</span>`,
                                  )
                                  .join("")}
                              </div>`
                            : ""
                        }
                      </div>
                    </div>`,
                    )
                    .join("")}
                </div>`
          }
        </div>
      </div>

      <div class="df-split-right">
        ${
          !state.selectedId
            ? `<div class="df-empty" style="margin:auto"><div class="df-empty-title">${esc(t("traj.selectPrompt"))}</div></div>`
            : state.detailLoading
              ? `<div class="df-empty" style="margin:auto"><div class="df-boot-spinner"></div><div>${esc(t("common.loading"))}</div></div>`
              : state.detail
                ? renderTrajectoryDetail(state.detail, locale)
                : `<div class="df-empty" style="margin:auto"><div class="df-empty-title">${esc(t("common.noData"))}</div></div>`
        }
      </div>
    </div>
  `;

  const searchInput = container.querySelector("#tr-search");
  searchInput?.addEventListener("input", (e) => {
    state.search = e.target.value;
    rerender();
    const next = container.querySelector("#tr-search");
    if (next) {
      next.focus();
      next.setSelectionRange(state.search.length, state.search.length);
    }
  });
  container.querySelector("#tr-issues")?.addEventListener("click", () => {
    state.issuesOnly = !state.issuesOnly;
    rerender();
  });
  container.querySelectorAll("[data-outcome]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.outcome = btn.getAttribute("data-outcome") || "";
      rerender();
    });
  });
  container.querySelector("#tr-signal")?.addEventListener("change", (e) => {
    state.signal = e.target.value;
    rerender();
  });
  container.querySelectorAll("[data-traj-id]").forEach((row) => {
    row.addEventListener("click", () => {
      void fetchDetail(row.getAttribute("data-traj-id"), rerender);
    });
  });

  if (state.detail) {
    container.querySelectorAll("[data-detail-tab]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.detailTab = btn.getAttribute("data-detail-tab");
        rerender();
      });
    });
    container.querySelector("#tr-export")?.addEventListener("click", () => {
      downloadJson(`${state.selectedId}.json`, state.detail);
    });
    container.querySelector("#tr-copy-raw")?.addEventListener("click", () => {
      void copyText(prettyJson(state.detail)).then(() => showToast(t("common.copied"), "success"));
    });
    container.querySelector("#tr-delete")?.addEventListener("click", async () => {
      if (!state.selectedId || !window.confirm(t("traj.deleteConfirm"))) return;
      try {
        await api.deleteTrajectory(state.selectedId);
        showToast("Trajectory deleted", "success");
        state.selectedId = null;
        state.detail = null;
        await reloadTrajectories();
      } catch (err) {
        showToast(err.message || "Delete failed", "error");
      }
    });
  }
}

function renderTrajectoryDetail(doc, _locale) {
  const meta = doc.meta || {};
  const diag = doc.diagnostics || {};
  const runs = doc.runs || [];
  const signals = diag.signals || [];
  const cachePct =
    typeof diag.avgCacheHitRatio === "number" ? `${Math.round(diag.avgCacheHitRatio * 100)}%` : "—";

  const totalModelCalls =
    diag.modelCalls ?? runs.reduce((sum, r) => sum + (r.calls?.length || 0), 0);
  const totalToolCalls = diag.toolCalls ?? runs.reduce((sum, r) => sum + (r.tools?.length || 0), 0);
  const totalDuration =
    diag.totalDurationMs ?? runs.reduce((sum, r) => sum + (r.durationMs || 0), 0);

  return `
    <div class="df-inspector-head">
      <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:12px">
        <div style="min-width:0">
          <div class="df-inspector-title">${esc(meta.title || state.selectedId)}</div>
          <div class="df-row-meta">
            <span class="mono">${esc(state.selectedId)}</span>
            ${meta.provider?.model ? `<span class="df-pill df-pill-accent mono">${esc(meta.provider.model)}</span>` : ""}
            ${meta.extensionVersion ? `<span class="df-pill mono">ext v${esc(meta.extensionVersion)}</span>` : ""}
            ${meta.clientName ? `<span>${esc(meta.clientName)}</span>` : ""}
            ${meta.siteUrl || meta.origin ? `<span class="mono truncate" style="max-width:340px">${esc(meta.siteUrl || meta.origin)}</span>` : ""}
            ${meta.uploadedAt ? `<span>${esc(formatTime(meta.uploadedAt))}</span>` : ""}
          </div>
        </div>
        <div style="display:flex;gap:6px;flex-shrink:0">
          <button type="button" class="df-btn df-btn-sm" id="tr-export">${icon("download")} ${esc(t("common.exportJson"))}</button>
          <button type="button" class="df-btn df-btn-sm df-btn-danger" id="tr-delete">${icon("trash")} ${esc(t("common.delete"))}</button>
        </div>
      </div>
      ${
        signals.length > 0
          ? `<div style="display:flex;flex-wrap:wrap;gap:5px;margin-top:10px">
              ${signals.map((s) => `<span class="df-pill df-pill-amber">${esc(s)}</span>`).join("")}
            </div>`
          : ""
      }
    </div>

    <div class="df-inspector-stats">
      <div class="df-mini-stat"><div class="df-mini-stat-label">${esc(t("traj.totalTokens"))}</div><div class="df-mini-stat-val">${formatNumber(diag.totalTokens)}</div></div>
      <div class="df-mini-stat"><div class="df-mini-stat-label">${esc(t("traj.peakInput"))}</div><div class="df-mini-stat-val">${formatNumber(diag.peakInputTokens)}</div></div>
      <div class="df-mini-stat"><div class="df-mini-stat-label">${esc(t("traj.cacheHit"))}</div><div class="df-mini-stat-val">${esc(cachePct)}</div></div>
      <div class="df-mini-stat"><div class="df-mini-stat-label">${esc(t("traj.modelCalls"))}</div><div class="df-mini-stat-val">${formatNumber(totalModelCalls)}</div></div>
      <div class="df-mini-stat"><div class="df-mini-stat-label">${esc(t("traj.toolCalls"))}</div><div class="df-mini-stat-val">${formatNumber(totalToolCalls)}</div></div>
      <div class="df-mini-stat"><div class="df-mini-stat-label">${esc(t("traj.toolFailures"))}</div><div class="df-mini-stat-val" style="${diag.toolFailureCount ? "color:var(--red)" : ""}">${formatNumber(diag.toolFailureCount ?? 0)}</div></div>
      <div class="df-mini-stat"><div class="df-mini-stat-label">${esc(t("traj.duration"))}</div><div class="df-mini-stat-val">${esc(formatDuration(totalDuration))}</div></div>
    </div>

    <div class="df-tabs">
      <button type="button" class="df-tab ${state.detailTab === "timeline" ? "is-active" : ""}" data-detail-tab="timeline">${esc(t("traj.tabTimeline"))} <span class="df-nav-badge">${runs.length} runs</span></button>
      <button type="button" class="df-tab ${state.detailTab === "defs" ? "is-active" : ""}" data-detail-tab="defs">${esc(t("traj.tabDefs"))}</button>
      <button type="button" class="df-tab ${state.detailTab === "raw" ? "is-active" : ""}" data-detail-tab="raw">${esc(t("traj.tabRaw"))}</button>
    </div>

    ${
      state.detailTab === "timeline"
        ? renderTimelineTab(doc)
        : state.detailTab === "defs"
          ? renderContextDefsTab(doc)
          : `<div class="df-timeline">
              <div style="display:flex;justify-content:flex-end">
                <button type="button" class="df-btn df-btn-sm" id="tr-copy-raw">${esc(t("common.copy"))}</button>
              </div>
              <pre class="df-pre" style="max-height:none">${esc(prettyJson(doc))}</pre>
            </div>`
    }
  `;
}

function renderTimelineTab(doc) {
  const messages = doc.messages || [];
  const runs = doc.runs || [];
  const parts = [];

  if (messages.length > 0) {
    parts.push(
      `<div class="df-nav-section" style="padding-left:0">Conversation Messages (${messages.length})</div>`,
    );
    for (const msg of messages) {
      const cls =
        msg.status === "error" || msg.traceError
          ? "is-error"
          : msg.role === "user"
            ? "is-user"
            : msg.role === "assistant"
              ? "is-assistant"
              : "is-tool";
      parts.push(`
        <div class="df-msg-card ${cls}">
          <div class="df-msg-head">
            <div style="display:flex;align-items:center;gap:6px">
              <span class="mono" style="font-weight:600">${esc(msg.role)}</span>
              ${msg.status ? `<span class="df-pill ${statusPillClass(msg.status)}">${esc(msg.status)}</span>` : ""}
              ${msg.usage?.totalTokens ? `<span class="mono muted">${formatNumber(msg.usage.totalTokens)} tok</span>` : ""}
            </div>
            <span class="mono muted">${esc(formatTime(msg.createdAt))}</span>
          </div>
          ${msg.content ? `<div class="df-msg-body">${esc(msg.content)}</div>` : ""}
          ${msg.traceError ? `<div class="df-msg-body" style="color:var(--red)">${esc(msg.traceError)}</div>` : ""}
          ${
            msg.reasoning
              ? `<details class="df-details"><summary>Reasoning (${msg.reasoning.length} chars)</summary><div class="df-details-body">${esc(msg.reasoning)}</div></details>`
              : ""
          }
          ${
            msg.toolResult
              ? `<details class="df-details"><summary>Tool Result: ${esc(msg.toolResult.name || "")}</summary><div class="df-details-body">${esc(prettyJson(msg.toolResult))}</div></details>`
              : ""
          }
        </div>
      `);
    }
  }

  parts.push(
    `<div class="df-nav-section" style="padding-left:0;margin-top:8px">Execution Runs & Tool Calls (${runs.length})</div>`,
  );
  runs.forEach((run, idx) => {
    const tools = run.tools || [];
    const calls = run.calls || [];
    const errors = run.errors || [];
    parts.push(`
      <div class="df-card df-card-tight">
        <div class="df-card-header">
          <div class="df-card-title">
            <span class="df-pill ${statusPillClass(run.outcome)}">${esc(run.outcome || "unknown")}</span>
            <span>Run #${idx + 1}</span>
            <span class="mono muted">${esc(run.runId)}</span>
          </div>
          <div class="df-row-meta">
            <span>${calls.length} model calls</span>
            <span>${tools.length} tool calls</span>
            <span>${esc(formatDuration(run.durationMs ?? run.metrics?.durationMs))}</span>
          </div>
        </div>
        ${run.input?.userPrompt ? `<div style="padding:10px 14px;border-bottom:1px solid var(--border);font-size:12.5px"><span class="muted">Prompt: </span>${esc(run.input.userPrompt)}</div>` : ""}
        ${
          errors.length > 0
            ? `<div style="padding:8px 14px;background:var(--red-soft);color:var(--red);font-size:12px;border-bottom:1px solid var(--border)">${esc(prettyJson(errors))}</div>`
            : ""
        }
        <div class="df-list">
          ${tools
            .map((tool, tIdx) => {
              const failed = tool.status === "failed" || (tool.errors && tool.errors.length > 0);
              return `
                <details class="df-details" style="border-top:0;border-bottom:1px solid var(--border)">
                  <summary style="justify-content:space-between">
                    <span style="display:flex;align-items:center;gap:8px;min-width:0">
                      <span class="mono muted">#${tIdx + 1}</span>
                      <span class="df-pill ${failed ? "df-pill-red" : "df-pill-green"}">${esc(tool.status || "ok")}</span>
                      <strong class="mono" style="color:var(--text-primary)">${esc(tool.name)}</strong>
                    </span>
                    <span class="mono muted">${esc(formatDuration(tool.durationMs))}</span>
                  </summary>
                  <div class="df-details-body">Arguments:\n${esc(prettyJson(tool.arguments))}\n\nResult:\n${esc(prettyJson(tool.result))}${tool.errors?.length ? `\n\nErrors:\n${esc(prettyJson(tool.errors))}` : ""}</div>
                </details>`;
            })
            .join("")}
        </div>
      </div>
    `);
  });

  return `<div class="df-timeline">${parts.join("")}</div>`;
}

function renderContextDefsTab(doc) {
  const defs = doc.contextDefinitions || {};
  const sysEntries = Object.entries(defs.systemPrompts || {});
  const toolEntries = Object.entries(defs.toolDefinitions || {});
  return `
    <div class="df-timeline">
      <div class="df-nav-section" style="padding-left:0">Deduplicated System Prompts (${sysEntries.length})</div>
      ${
        sysEntries.length === 0
          ? `<div class="muted" style="font-size:12px">${esc(t("common.noData"))}</div>`
          : sysEntries
              .map(
                ([hash, item]) => `
              <details class="df-details" style="border:1px solid var(--border);border-radius:8px;background:var(--bg-surface)">
                <summary><span class="mono">${esc(hash.slice(0, 16))}</span> · ${formatNumber(item.chars || item.text?.length || 0)} chars</summary>
                <div class="df-details-body">${esc(item.text || "")}</div>
              </details>`,
              )
              .join("")
      }
      <div class="df-nav-section" style="padding-left:0;margin-top:8px">Deduplicated Tool Definition Sets (${toolEntries.length})</div>
      ${
        toolEntries.length === 0
          ? `<div class="muted" style="font-size:12px">${esc(t("common.noData"))}</div>`
          : toolEntries
              .map(
                ([hash, item]) => `
              <details class="df-details" style="border:1px solid var(--border);border-radius:8px;background:var(--bg-surface)">
                <summary><span class="mono">${esc(hash.slice(0, 16))}</span> · ${item.count ?? item.names?.length ?? 0} tools (${esc((item.names || []).slice(0, 6).join(", "))})</summary>
                <div class="df-details-body">${esc(prettyJson(item.tools || item.names || item))}</div>
              </details>`,
              )
              .join("")
      }
    </div>
  `;
}
