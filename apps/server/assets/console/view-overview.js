import { getLocale, t } from "./i18n.js";
import {
  esc,
  formatBytes,
  formatNumber,
  formatRelativeTime,
  formatUptime,
  icon,
  renderEmptyState,
  statusPillClass,
} from "./utils.js";

export function renderOverviewView(container, ctx) {
  const { overview, clients, trajectories, navigate } = ctx;
  const locale = getLocale();
  const ov = overview || {};
  const remote = ov.remote || { onlineClients: 0, totalTabs: 0, activePulls: 0, statusCounts: {} };
  const traj = ov.trajectories || { total: 0, issueCount: 0, latestReceivedAt: null };
  const storage = ov.storage || { usageBytes: 0, availableBytes: 0, quotaBytes: 0 };
  const server = ov.server || { version: "", uptime: 0, capabilities: [] };
  const configSync = ov.configSync || { found: false, historyCount: 0 };
  const archives = ov.archives || { count: 0 };

  const totalTasks = Object.values(remote.statusCounts || {}).reduce(
    (sum, n) => sum + Number(n || 0),
    0,
  );
  const runningTasks =
    Number(remote.statusCounts?.running || 0) +
    Number(remote.statusCounts?.queued || 0) +
    Number(remote.statusCounts?.claimed || 0);
  const quotaPct =
    storage.quotaBytes > 0
      ? Math.min(100, Math.round((storage.usageBytes / storage.quotaBytes) * 100))
      : 0;

  const recentTraj = (trajectories || []).slice(0, 8);

  container.innerHTML = `
    <div class="df-page">
      <div class="df-kpi-grid">
        <button type="button" class="df-card df-kpi-card" data-kpi-nav="remote">
          <div>
            <div class="df-kpi-label">
              <span>${esc(t("overview.onlineClients"))}</span>
              ${
                remote.onlineClients > 0
                  ? `<span class="df-pill df-pill-green">${esc(t("common.online"))}</span>`
                  : `<span class="df-pill">${esc(t("common.offline"))}</span>`
              }
            </div>
            <div class="df-kpi-value">${formatNumber(remote.onlineClients)}</div>
          </div>
          <div class="df-kpi-sub">${formatNumber(remote.totalTabs)} ${esc(t("overview.openTabs"))}</div>
        </button>

        <button type="button" class="df-card df-kpi-card" data-kpi-nav="trajectories">
          <div>
            <div class="df-kpi-label">
              <span>${esc(t("overview.trajectories"))}</span>
              ${
                traj.issueCount > 0
                  ? `<span class="df-pill df-pill-amber" data-kpi-issues="1">${formatNumber(traj.issueCount)} issues</span>`
                  : ""
              }
            </div>
            <div class="df-kpi-value">${formatNumber(traj.total)}</div>
          </div>
          <div class="df-kpi-sub">${formatNumber(traj.issueCount)} ${esc(t("overview.issuesCount"))}</div>
        </button>

        <button type="button" class="df-card df-kpi-card" data-kpi-nav="remote">
          <div>
            <div class="df-kpi-label">
              <span>${esc(t("overview.remoteTasks"))}</span>
              ${runningTasks > 0 ? `<span class="df-pill df-pill-blue">${runningTasks} active</span>` : ""}
            </div>
            <div class="df-kpi-value">${formatNumber(totalTasks)}</div>
          </div>
          <div class="df-kpi-sub">${formatNumber(remote.activePulls)} ${esc(t("overview.activePulls"))}</div>
        </button>

        <button type="button" class="df-card df-kpi-card" data-kpi-nav="sync">
          <div>
            <div class="df-kpi-label"><span>${esc(t("overview.storage"))}</span></div>
            <div class="df-kpi-value">${esc(formatBytes(storage.usageBytes))}</div>
            ${
              storage.quotaBytes > 0
                ? `<div class="df-progress"><span style="width:${quotaPct}%"></span></div>`
                : ""
            }
          </div>
          <div class="df-kpi-sub">
            ${esc(t("overview.available"))}: ${esc(formatBytes(storage.availableBytes))}
            ${storage.quotaBytes > 0 ? ` · ${quotaPct}%` : ""}
          </div>
        </button>
      </div>

      <div class="df-grid-2">
        <div class="df-card df-card-tight">
          <div class="df-card-header">
            <div class="df-card-title">
              ${icon("remote")}
              <span>${esc(t("overview.fleetTitle"))}</span>
              <span class="df-nav-badge ${clients.length > 0 ? "is-live" : ""}">${clients.length}</span>
            </div>
            <button type="button" class="df-btn df-btn-ghost df-btn-sm" data-goto="remote">
              ${esc(t("overview.openConsole"))} →
            </button>
          </div>
          ${
            clients.length === 0
              ? renderEmptyState({
                  iconName: "remote",
                  title: t("overview.fleetEmpty"),
                  hint: t("overview.fleetEmptyHint"),
                })
              : `<div class="df-list">
                  ${clients
                    .map(
                      (c) => `
                    <div class="df-row is-clickable" role="button" tabindex="0" data-open-client="${esc(c.clientId)}">
                      <div class="df-row-main">
                        <div class="df-row-title">
                          <span class="df-live-dot"></span>
                          <span class="truncate">${esc(c.clientName || c.clientId)}</span>
                        </div>
                        <div class="df-row-meta">
                          <span class="mono">${esc(c.clientId.slice(0, 18))}</span>
                          <span>${c.tabs.length} tabs</span>
                          <span>${esc(formatRelativeTime(c.updatedAt, locale))}</span>
                        </div>
                      </div>
                      <div class="df-row-right">
                        <span class="df-btn df-btn-sm">${esc(t("overview.openConsole"))}</span>
                      </div>
                    </div>`,
                    )
                    .join("")}
                </div>`
          }
        </div>

        <div class="df-card df-card-tight">
          <div class="df-card-header">
            <div class="df-card-title">
              ${icon("trajectories")}
              <span>${esc(t("overview.recentTrajTitle"))}</span>
            </div>
            <button type="button" class="df-btn df-btn-ghost df-btn-sm" data-goto="trajectories">
              ${esc(t("nav.trajectories"))} →
            </button>
          </div>
          ${
            recentTraj.length === 0
              ? renderEmptyState({
                  iconName: "trajectories",
                  title: t("overview.recentTrajEmpty"),
                  hint: t("overview.recentTrajEmptyHint"),
                })
              : `<div class="df-list">
                  ${recentTraj
                    .map(
                      (item) => `
                    <div class="df-row is-clickable" role="button" tabindex="0" data-open-traj="${esc(item.id)}">
                      <div class="df-row-main">
                        <div class="df-row-title">
                          <span class="df-pill ${statusPillClass(item.outcome)}">${esc(item.outcome || "unknown")}</span>
                          <span class="truncate">${esc(item.title || item.id)}</span>
                        </div>
                        <div class="df-row-meta">
                          <span>${esc(item.origin || "—")}</span>
                          ${item.model ? `<span class="mono">${esc(item.model)}</span>` : ""}
                          ${item.totalTokens ? `<span>${formatNumber(item.totalTokens)} tok</span>` : ""}
                          <span>${esc(formatRelativeTime(item.receivedAt, locale))}</span>
                        </div>
                      </div>
                      <div class="df-row-right">
                        ${
                          item.hasIssues
                            ? `<span class="df-pill df-pill-amber">${(item.signals || []).length || 1} sig</span>`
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

      <div class="df-card df-card-tight">
        <div class="df-card-header">
          <div class="df-card-title">
            <span>${esc(t("overview.serverInfo"))}</span>
            <span class="df-pill mono">v${esc(server.version || "—")}</span>
            <span class="muted" style="font-weight:400;font-size:12px">
              uptime ${esc(formatUptime(server.uptime))} · ${esc(server.basePath || "/api")}
            </span>
          </div>
          <div style="display:flex;gap:6px;flex-wrap:wrap">
            <button type="button" class="df-btn df-btn-ghost df-btn-sm" data-goto="sync">
              Config Sync: ${configSync.found ? `${configSync.historyCount + 1} ver` : "—"}
            </button>
            <button type="button" class="df-btn df-btn-ghost df-btn-sm" data-goto="sync">
              Archive v5: ${archives.count}
            </button>
          </div>
        </div>
        <div style="padding:12px 15px;display:flex;flex-wrap:wrap;gap:6px">
          ${(server.capabilities || [])
            .map((cap) => `<span class="df-cap-chip">${esc(cap)}</span>`)
            .join("")}
        </div>
      </div>
    </div>
  `;

  container.querySelectorAll("[data-kpi-nav]").forEach((el) => {
    el.addEventListener("click", (e) => {
      if (e.target.closest("[data-kpi-issues]")) {
        navigate("trajectories", { issuesOnly: true });
        return;
      }
      navigate(el.getAttribute("data-kpi-nav"));
    });
  });
  container.querySelectorAll("[data-goto]").forEach((el) => {
    el.addEventListener("click", () => navigate(el.getAttribute("data-goto")));
  });
  const bindRowActivate = (el, handler) => {
    el.addEventListener("click", handler);
    el.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        handler();
      }
    });
  };
  container.querySelectorAll("[data-open-client]").forEach((el) => {
    bindRowActivate(el, () =>
      navigate("remote", { clientId: el.getAttribute("data-open-client") }),
    );
  });
  container.querySelectorAll("[data-open-traj]").forEach((el) => {
    bindRowActivate(el, () =>
      navigate("trajectories", { trajectoryId: el.getAttribute("data-open-traj") }),
    );
  });
}
