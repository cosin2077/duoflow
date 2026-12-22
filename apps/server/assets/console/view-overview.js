import { getLocale, t } from "./i18n.js";
import {
  esc,
  formatBytes,
  formatNumber,
  formatRelativeTime,
  formatUptime,
  statusPillClass,
} from "./utils.js";

export function renderOverviewView(container, ctx) {
  const { overview, clients, trajectories, navigate } = ctx;
  const locale = getLocale();
  if (!overview) {
    container.innerHTML = `<div class="df-empty"><div class="df-boot-spinner"></div><div>${esc(t("common.loading"))}</div></div>`;
    return;
  }

  const quotaBytes = overview.storage?.quotaBytes || 1;
  const usageBytes = overview.storage?.usageBytes || 0;
  const usagePct = Math.min(100, Math.round((usageBytes / quotaBytes) * 100));
  const statusCounts = overview.remote?.statusCounts || {};
  const totalTasks = Object.values(statusCounts).reduce((a, b) => a + Number(b || 0), 0);
  const activeTasks =
    (statusCounts.queued || 0) +
    (statusCounts.claimed || 0) +
    (statusCounts.opening || 0) +
    (statusCounts.dispatched || 0) +
    (statusCounts.running || 0);

  const recentTrajs = (trajectories || []).slice(0, 8);
  const onlineClients = clients || [];

  container.innerHTML = `
    <div class="df-page">
      <div class="df-kpi-grid">
        <div class="df-card">
          <div class="df-kpi-label">
            <span>${esc(t("overview.onlineClients"))}</span>
            <span class="df-live-dot ${onlineClients.length ? "" : "is-off"}"></span>
          </div>
          <div class="df-kpi-value">${formatNumber(overview.remote?.onlineClients ?? 0)}</div>
          <div class="df-kpi-sub">${formatNumber(overview.remote?.totalTabs ?? 0)} ${esc(t("overview.openTabs"))}</div>
        </div>
        <div class="df-card">
          <div class="df-kpi-label">
            <span>${esc(t("overview.trajectories"))}</span>
            ${overview.trajectories?.issueCount ? `<span class="df-pill df-pill-amber">${overview.trajectories.issueCount} issues</span>` : ""}
          </div>
          <div class="df-kpi-value">${formatNumber(overview.trajectories?.total ?? 0)}</div>
          <div class="df-kpi-sub">${formatNumber(overview.trajectories?.issueCount ?? 0)} ${esc(t("overview.issuesCount"))}</div>
        </div>
        <div class="df-card">
          <div class="df-kpi-label">
            <span>${esc(t("overview.remoteTasks"))}</span>
            ${activeTasks ? `<span class="df-pill df-pill-blue">${activeTasks} active</span>` : ""}
          </div>
          <div class="df-kpi-value">${formatNumber(totalTasks)}</div>
          <div class="df-kpi-sub">${formatNumber(overview.remote?.activePulls ?? 0)} ${esc(t("overview.activePulls"))}</div>
        </div>
        <div class="df-card">
          <div class="df-kpi-label">
            <span>${esc(t("overview.storage"))}</span>
            <span class="mono muted">${usagePct}%</span>
          </div>
          <div class="df-kpi-value">${esc(formatBytes(usageBytes))}</div>
          <div class="df-kpi-sub">${esc(t("overview.available"))}: ${esc(formatBytes(overview.storage?.availableBytes))}</div>
          <div class="df-progress"><div class="df-progress-fill" style="width:${usagePct}%"></div></div>
        </div>
      </div>

      <div class="df-grid-2" style="margin-bottom:14px">
        <div class="df-card df-card-tight">
          <div class="df-card-header">
            <div class="df-card-title">
              <span class="df-live-dot ${onlineClients.length ? "" : "is-off"}"></span>
              <span>${esc(t("overview.fleetTitle"))}</span>
            </div>
            <button type="button" class="df-btn df-btn-ghost df-btn-sm" data-goto="remote">${esc(t("overview.openConsole"))} →</button>
          </div>
          ${
            onlineClients.length === 0
              ? `<div class="df-empty"><div class="df-empty-title">${esc(t("remote.noClients"))}</div><div style="max-width:340px;font-size:12px">${esc(t("overview.fleetEmpty"))}</div></div>`
              : `<div class="df-list">
                  ${onlineClients
                    .map(
                      (c) => `
                    <div class="df-row is-clickable" data-open-client="${esc(c.clientId)}">
                      <div class="df-row-main">
                        <div class="df-row-title">
                          <span class="df-live-dot"></span>
                          <span class="truncate">${esc(c.clientName || c.clientId)}</span>
                        </div>
                        <div class="df-row-meta">
                          <span class="mono">${esc(c.clientId.slice(0, 18))}</span>
                          <span>${c.tabs?.length ?? 0} tabs</span>
                          <span>${esc(formatRelativeTime(c.updatedAt, locale))}</span>
                        </div>
                      </div>
                      <div class="df-row-right">
                        <span class="df-pill df-pill-green">${esc(t("common.online"))}</span>
                      </div>
                    </div>`,
                    )
                    .join("")}
                </div>`
          }
        </div>

        <div class="df-card df-card-tight">
          <div class="df-card-header">
            <div class="df-card-title"><span>${esc(t("overview.recentTrajTitle"))}</span></div>
            <button type="button" class="df-btn df-btn-ghost df-btn-sm" data-goto="trajectories">${esc(t("traj.all"))} →</button>
          </div>
          ${
            recentTrajs.length === 0
              ? `<div class="df-empty"><div class="df-empty-title">${esc(t("overview.recentTrajEmpty"))}</div></div>`
              : `<div class="df-list">
                  ${recentTrajs
                    .map(
                      (item) => `
                    <div class="df-row is-clickable" data-open-traj="${esc(item.id)}">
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
                          <span>${esc(formatRelativeTime(item.receivedAt, locale))}</span>
                        </div>
                      </div>
                      <div class="df-row-right">
                        ${(item.signals || [])
                          .slice(0, 2)
                          .map((s) => `<span class="df-pill df-pill-amber">${esc(s)}</span>`)
                          .join("")}
                      </div>
                    </div>`,
                    )
                    .join("")}
                </div>`
          }
        </div>
      </div>

      <div class="df-card">
        <div class="df-kpi-label" style="margin-bottom:10px">
          <span>${esc(t("overview.serverInfo"))}</span>
          <span class="mono">v${esc(overview.server?.version)} · uptime ${esc(formatUptime(overview.server?.uptime))}</span>
        </div>
        <div style="display:flex;flex-wrap:wrap;gap:6px;align-items:center">
          ${(overview.server?.capabilities || [])
            .map((cap) => `<span class="df-pill df-pill-accent mono">${esc(cap)}</span>`)
            .join("")}
          <span class="df-pill mono">tenant: ${esc(overview.server?.username)}</span>
          ${overview.configSync?.found ? `<span class="df-pill df-pill-green">config-sync: ${overview.configSync.historyCount} snapshots</span>` : ""}
          ${overview.archives?.count ? `<span class="df-pill df-pill-blue">archive-v5: ${overview.archives.count}</span>` : ""}
        </div>
      </div>
    </div>
  `;

  container.querySelectorAll("[data-goto]").forEach((btn) => {
    btn.addEventListener("click", () => navigate(btn.getAttribute("data-goto")));
  });
  container.querySelectorAll("[data-open-client]").forEach((row) => {
    row.addEventListener("click", () =>
      navigate("remote", { clientId: row.getAttribute("data-open-client") }),
    );
  });
  container.querySelectorAll("[data-open-traj]").forEach((row) => {
    row.addEventListener("click", () =>
      navigate("trajectories", { trajectoryId: row.getAttribute("data-open-traj") }),
    );
  });
}
