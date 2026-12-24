import { formatOutcomeLabel, formatTabCount, getLocale, t } from "./i18n.js";
import {
  esc,
  formatBytes,
  formatNumber,
  formatRelativeTime,
  formatUptime,
  icon,
  renderEmptyState,
  safeCopy,
  statusPillClass,
} from "./utils.js";

function computeOverviewData(ctx) {
  const ov = ctx.overview || {};
  const remote = ov.remote || {
    onlineClients: 0,
    offlineClients: 0,
    totalClients: 0,
    a2aNodeCount: 0,
    totalTabs: 0,
    activePulls: 0,
    statusCounts: {},
    scheduledCount: 0,
    attentionCount: 0,
  };
  const clientsList = Array.isArray(ctx.clients) ? ctx.clients : [];
  const onlineClientsCount = Number(
    remote.onlineClients ?? clientsList.filter((c) => c.online).length,
  );
  const totalClientsCount = Number(remote.totalClients ?? clientsList.length);
  const offlineClientsCount = Number(
    remote.offlineClients ?? Math.max(0, totalClientsCount - onlineClientsCount),
  );
  const a2a = ov.a2a || {
    enabled: false,
    origin: null,
    cardUrl: null,
    endpointUrl: null,
    nodeCount: Number(remote.a2aNodeCount || 0),
    taskCount: 0,
    activeCount: 0,
    scheduledCount: Number(remote.scheduledCount || 0),
    attentionCount: Number(remote.attentionCount || 0),
  };
  const traj = ov.trajectories || { total: 0, issueCount: 0, latestReceivedAt: null };
  const storage = ov.storage || { usageBytes: 0, availableBytes: 0, quotaBytes: 0 };
  const server = ov.server || { version: "", uptime: 0, capabilities: [] };
  const configSync = ov.configSync || { found: false, historyCount: 0 };
  const archives = ov.archives || { count: 0 };
  const totalTasks = Object.values(remote.statusCounts || {}).reduce(
    (sum, n) => sum + Number(n || 0),
    0,
  );
  const runningTasks = Number(remote.activeCount ?? 0);
  const finishedTasks =
    Number(remote.statusCounts?.completed || 0) +
    Number(remote.statusCounts?.failed || 0) +
    Number(remote.statusCounts?.cancelled || 0);
  const queuedTasks =
    Number(remote.statusCounts?.queued || 0) +
    Number(remote.statusCounts?.dispatched || 0) +
    Number(remote.statusCounts?.claimed || 0);
  const archivedClientsCount = Number(
    remote.archivedClients ?? Math.max(0, (ctx.allClients || []).length - clientsList.length),
  );
  const scheduledCount = Number(remote.scheduledCount ?? a2a.scheduledCount ?? 0);
  const attentionCount = Number(remote.attentionCount ?? a2a.attentionCount ?? 0);
  const quotaPct =
    storage.quotaBytes > 0
      ? Math.min(100, Math.round((storage.usageBytes / storage.quotaBytes) * 100))
      : 0;
  return {
    remote,
    onlineClientsCount,
    offlineClientsCount,
    totalClientsCount,
    archivedClientsCount,
    a2a,
    traj,
    storage,
    server,
    configSync,
    archives,
    totalTasks,
    runningTasks,
    finishedTasks,
    queuedTasks,
    scheduledCount,
    attentionCount,
    quotaPct,
  };
}

function formatTasksSubText(d) {
  const parts = [];
  if (d.queuedTasks > 0) parts.push(`${formatNumber(d.queuedTasks)} ${t("overview.tasksQueued")}`);
  if (d.scheduledCount > 0)
    parts.push(`${formatNumber(d.scheduledCount)} ${t("overview.a2aScheduledPill")}`);
  if (d.finishedTasks > 0 || parts.length === 0) {
    parts.push(`${formatNumber(d.finishedTasks)} ${t("overview.tasksFinished")}`);
  }
  return parts.join(" · ");
}

function renderA2aStripMarkup(a2a) {
  if (!a2a?.enabled) {
    return `
      <div class="df-a2a-strip-main">
        <span class="df-pill">${esc(t("overview.a2aDisabled"))}</span>
        <span class="muted">${esc(t("overview.a2aDisabledHint"))}</span>
      </div>
    `;
  }
  return `
    <div class="df-a2a-strip-main">
      <span class="df-pill df-pill-green">${esc(t("overview.a2aEnabled"))}</span>
      <span class="mono truncate" title="${esc(a2a.cardUrl || a2a.origin || "")}">${esc(a2a.cardUrl || a2a.origin || "")}</span>
      <span class="muted">· ${formatNumber(a2a.nodeCount || 0)} ${esc(t("overview.a2aNodes"))} · ${formatNumber(a2a.taskCount || 0)} ${esc(t("overview.a2aTasks"))}</span>
      ${a2a.scheduledCount > 0 ? `<span class="df-pill df-pill-accent">${formatNumber(a2a.scheduledCount)} ${esc(t("overview.a2aScheduledPill"))}</span>` : ""}
      ${a2a.attentionCount > 0 ? `<span class="df-pill df-pill-amber">${formatNumber(a2a.attentionCount)} ${esc(t("overview.a2aAttentionPill"))}</span>` : ""}
    </div>
    ${
      a2a.cardUrl
        ? `<div class="df-a2a-strip-actions">
            <button type="button" class="df-btn df-btn-ghost df-btn-sm" id="ov-copy-a2a-card" data-card-url="${esc(a2a.cardUrl)}">${icon("copy")}<span>${esc(t("overview.a2aCopyCard"))}</span></button>
          </div>`
        : ""
    }
  `;
}

function bindA2aStrip(root) {
  root.querySelector("#ov-copy-a2a-card")?.addEventListener("click", async (e) => {
    const btn = e.currentTarget;
    const url = btn.getAttribute("data-card-url") || "";
    if (url) await safeCopy(url, btn);
  });
}

function patchOverviewInPlace(container, ctx) {
  const locale = getLocale();
  const d = computeOverviewData(ctx);
  const setText = (sel, text) => {
    const el = container.querySelector(sel);
    if (el && el.textContent !== text) el.textContent = text;
  };
  setText(
    "#ov-val-clients",
    d.totalClientsCount > 0
      ? `${formatNumber(d.onlineClientsCount)} / ${formatNumber(d.totalClientsCount)}`
      : "0",
  );
  setText(
    "#ov-sub-clients",
    d.offlineClientsCount > 0
      ? `${formatNumber(d.remote.totalTabs)} ${t("overview.openTabs")} · ${formatNumber(d.offlineClientsCount)} ${t("overview.offlineDevices")}`
      : `${formatNumber(d.remote.totalTabs)} ${t("overview.openTabs")}`,
  );
  const clientPill = container.querySelector("#ov-pill-clients");
  if (clientPill) {
    clientPill.className = `df-pill ${d.onlineClientsCount > 0 ? "df-pill-green" : ""}`;
    clientPill.textContent =
      d.onlineClientsCount > 0
        ? t("common.online")
        : d.offlineClientsCount > 0
          ? `${formatNumber(d.offlineClientsCount)} ${t("common.offline")}`
          : t("common.offline");
  }

  setText("#ov-val-traj", formatNumber(d.traj.total));
  setText("#ov-sub-traj", `${formatNumber(d.traj.issueCount)} ${t("overview.issuesCount")}`);
  const issuesPill = container.querySelector("#ov-pill-issues");
  if (issuesPill) {
    issuesPill.style.display = d.traj.issueCount > 0 ? "" : "none";
    issuesPill.textContent = `${formatNumber(d.traj.issueCount)} ${t("overview.issuesPill")}`;
  }

  setText("#ov-val-tasks", formatNumber(d.totalTasks));
  setText("#ov-sub-tasks", formatTasksSubText(d));
  const runPill = container.querySelector("#ov-pill-running");
  if (runPill) {
    runPill.style.display = d.runningTasks > 0 ? "" : "none";
    runPill.textContent = `${d.runningTasks} ${t("overview.activePill")}`;
  }
  const attnPill = container.querySelector("#ov-pill-attention");
  if (attnPill) {
    attnPill.style.display = d.attentionCount > 0 ? "" : "none";
    attnPill.textContent = `${d.attentionCount} ${t("overview.a2aAttentionPill")}`;
  }

  setText("#ov-val-storage", formatBytes(d.storage.usageBytes));
  setText(
    "#ov-sub-storage",
    `${t("overview.available")}: ${formatBytes(d.storage.availableBytes)}${d.storage.quotaBytes > 0 ? ` · ${d.quotaPct}%` : ""}`,
  );
  const progWrap = container.querySelector("#ov-storage-prog");
  if (progWrap) progWrap.style.display = d.storage.quotaBytes > 0 ? "" : "none";
  const prog = container.querySelector("#ov-storage-bar");
  if (prog) prog.style.width = `${d.quotaPct}%`;

  const fleetBadge = container.querySelector("#ov-fleet-badge");
  if (fleetBadge) {
    const activeList = ctx.clients || [];
    const onCnt = activeList.filter((c) => c.online).length;
    fleetBadge.textContent =
      activeList.length > 0 && onCnt !== activeList.length
        ? `${onCnt}/${activeList.length}`
        : String(activeList.length);
    fleetBadge.className = `df-nav-badge ${onCnt > 0 ? "is-live" : ""}`;
  }

  const verEl = container.querySelector("#ov-server-ver");
  if (verEl) {
    if (d.server.version) {
      verEl.textContent = `v${d.server.version}`;
      verEl.style.display = "";
    } else {
      verEl.style.display = "none";
    }
  }
  setText(
    "#ov-server-uptime",
    `${t("overview.uptime")} ${formatUptime(d.server.uptime)} · ${d.server.basePath || "/api"} · ${formatNumber(d.remote.activePulls)} ${t("overview.activePulls")}`,
  );
  setText(
    "#ov-btn-config-sync",
    `${t("overview.configSyncPrefix")}: ${d.configSync.found ? `${formatNumber(Number(d.configSync.historyCount || 0) + 1)} ${t("overview.verSuffix")}` : "—"} →`,
  );
  setText(
    "#ov-btn-archives",
    `${t("overview.archiveV5Prefix")}: ${formatNumber(d.archives.count || 0)} →`,
  );
  const a2aEl = container.querySelector("#ov-a2a-strip");
  if (a2aEl && !a2aEl.contains(document.activeElement)) {
    a2aEl.innerHTML = renderA2aStripMarkup(d.a2a);
    bindA2aStrip(a2aEl);
  }
  const capsEl = container.querySelector("#ov-caps");
  if (capsEl) {
    const caps = Array.isArray(d.server.capabilities) ? d.server.capabilities : [];
    capsEl.style.display = caps.length > 0 ? "flex" : "none";
    capsEl.innerHTML = caps.map((cap) => `<span class="df-cap-chip">${esc(cap)}</span>`).join("");
  }

  // Only refresh dynamic list containers if no descendant inside them holds focus
  const fleetBody = container.querySelector("#ov-fleet-body");
  if (fleetBody && !fleetBody.contains(document.activeElement)) {
    fleetBody.innerHTML = renderFleetCardBody(ctx.clients || [], locale, d.archivedClientsCount);
    bindFleetRows(fleetBody, ctx.navigate);
  }
  const trajBody = container.querySelector("#ov-traj-body");
  if (trajBody && !trajBody.contains(document.activeElement)) {
    trajBody.innerHTML = renderTrajCardBody((ctx.trajectories || []).slice(0, 8), locale);
    bindTrajRows(trajBody, ctx.navigate);
  }
}

function renderFleetCardBody(clients, locale, archivedCount = 0) {
  if (clients.length === 0) {
    return renderEmptyState({
      iconName: "remote",
      title: t("overview.fleetEmpty"),
      hint: t("overview.fleetEmptyHint"),
    });
  }
  return `<div class="df-list">
    ${clients
      .slice(0, 8)
      .map((c) => {
        const isOnline = Boolean(c.online);
        const trajCnt = Number(c.trajectoryCount || 0);
        const lastTs = isOnline ? c.updatedAt : c.lastSeenAt || c.updatedAt;
        return `
      <div class="df-row is-clickable ${isOnline ? "" : "is-muted-row"}" role="button" tabindex="0" data-open-client="${esc(c.clientId)}">
        <div class="df-row-main">
          <div class="df-row-title">
            <span class="df-live-dot ${isOnline ? "" : "is-off"}"></span>
            <span class="truncate">${esc(c.clientName || c.clientId)}</span>
            ${c.a2aVersion === "1.0" ? `<span class="df-pill df-pill-accent">${esc(t("remote.a2aBadge"))}</span>` : ""}
            ${c.extensionVersion ? `<span class="df-pill mono">v${esc(c.extensionVersion)}</span>` : ""}
            ${!isOnline ? `<span class="df-pill">${esc(t("common.offline"))}</span>` : ""}
          </div>
          <div class="df-row-meta">
            ${isOnline ? `<span>${esc(formatTabCount((c.tabs || []).length))}</span>` : ""}
            ${trajCnt > 0 ? `<span>${formatNumber(trajCnt)} ${esc(t("fleet.trajUnit"))}</span>` : ""}
            ${c.taskCount > 0 ? `<span>${formatNumber(c.taskCount)} ${esc(t("fleet.taskUnit"))}</span>` : ""}
            ${lastTs ? `<span>${esc(formatRelativeTime(lastTs, locale))}</span>` : ""}
          </div>
        </div>
        <div class="df-row-right">
          ${
            !isOnline && trajCnt > 0
              ? `<button type="button" class="df-btn df-btn-sm" data-open-client-traj="${esc(c.clientId)}">${icon("trajectories")}<span>${esc(t("fleet.viewTrajectories"))}</span></button>`
              : ""
          }
          <span class="df-btn df-btn-sm">${esc(isOnline ? t("overview.openConsole") : t("fleet.viewDetails"))}</span>
        </div>
      </div>`;
      })
      .join("")}
  </div>
  ${
    archivedCount > 0
      ? `<div class="df-fleet-archived-foot"><button type="button" class="df-btn df-btn-ghost df-btn-sm" data-goto-agents="1">${esc(t("overview.archivedDevicesNote").replace("{count}", formatNumber(archivedCount)))} →</button></div>`
      : ""
  }`;
}

function renderTrajCardBody(recentTraj, locale) {
  if (recentTraj.length === 0) {
    return renderEmptyState({
      iconName: "trajectories",
      title: t("overview.recentTrajEmpty"),
      hint: t("overview.recentTrajEmptyHint"),
    });
  }
  return `<div class="df-list">
    ${recentTraj
      .map(
        (item) => `
      <div class="df-row is-clickable" role="button" tabindex="0" data-open-traj="${esc(item.id)}">
        <div class="df-row-main">
          <div class="df-row-title">
            <span class="df-pill ${statusPillClass(item.outcome)}">${esc(formatOutcomeLabel(item.outcome))}</span>
            <span class="truncate">${esc(item.title || item.id)}</span>
          </div>
          <div class="df-row-meta">
            <span>${esc(item.origin || "—")}</span>
            ${item.model ? `<span class="mono">${esc(item.model)}</span>` : ""}
            ${item.totalTokens ? `<span>${formatNumber(item.totalTokens)} ${esc(t("overview.tokUnit"))}</span>` : ""}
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
      </div>`,
      )
      .join("")}
  </div>`;
}

function bindRowActivate(el, handler) {
  el.addEventListener("click", handler);
  el.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      handler();
    }
  });
}

function bindFleetRows(root, navigate) {
  root.querySelectorAll("[data-open-client-traj]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      navigate("trajectories", { client: btn.getAttribute("data-open-client-traj") });
    });
  });
  root.querySelectorAll("[data-goto-agents]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      navigate("agents");
    });
  });
  root.querySelectorAll("[data-open-client]").forEach((el) => {
    bindRowActivate(el, () =>
      navigate("remote", { clientId: el.getAttribute("data-open-client") }),
    );
  });
}

function bindTrajRows(root, navigate) {
  root.querySelectorAll("[data-open-traj]").forEach((el) => {
    bindRowActivate(el, () =>
      navigate("trajectories", { trajectoryId: el.getAttribute("data-open-traj") }),
    );
  });
}

export function renderOverviewView(container, ctx, opts = {}) {
  if (opts.isPoll && container.querySelector("#ov-page-root")) {
    patchOverviewInPlace(container, ctx);
    return;
  }

  const { clients, trajectories, navigate } = ctx;
  const locale = getLocale();
  const d = computeOverviewData(ctx);
  const recentTraj = (trajectories || []).slice(0, 8);

  container.innerHTML = `
    <div class="df-page" id="ov-page-root">
      <div class="df-kpi-grid">
        <button type="button" class="df-card df-kpi-card" data-kpi-nav="agents">
          <div>
            <div class="df-kpi-label">
              <span>${esc(t("overview.onlineClients"))}</span>
              <span class="df-pill ${d.onlineClientsCount > 0 ? "df-pill-green" : ""}" id="ov-pill-clients">
                ${esc(d.onlineClientsCount > 0 ? t("common.online") : d.offlineClientsCount > 0 ? `${formatNumber(d.offlineClientsCount)} ${t("common.offline")}` : t("common.offline"))}
              </span>
            </div>
            <div class="df-kpi-value" id="ov-val-clients">${d.totalClientsCount > 0 ? `${formatNumber(d.onlineClientsCount)} / ${formatNumber(d.totalClientsCount)}` : "0"}</div>
          </div>
          <div class="df-kpi-sub" id="ov-sub-clients">${formatNumber(d.remote.totalTabs)} ${esc(t("overview.openTabs"))}${d.offlineClientsCount > 0 ? ` · ${formatNumber(d.offlineClientsCount)} ${esc(t("overview.offlineDevices"))}` : ""}</div>
        </button>

        <div class="df-card df-kpi-card df-kpi-card-composite">
          <button type="button" class="df-kpi-card-hit" data-kpi-nav="trajectories" aria-label="${esc(t("overview.trajectories"))}"></button>
          <div>
            <div class="df-kpi-label">
              <span>${esc(t("overview.trajectories"))}</span>
              <button type="button" class="df-pill df-pill-amber df-pill-action" id="ov-pill-issues" data-kpi-issues="1" aria-label="${esc(t("overview.filterIssuesAria"))}" style="${d.traj.issueCount > 0 ? "" : "display:none"}">${formatNumber(d.traj.issueCount)} ${esc(t("overview.issuesPill"))}</button>
            </div>
            <div class="df-kpi-value" id="ov-val-traj">${formatNumber(d.traj.total)}</div>
          </div>
          <div class="df-kpi-sub" id="ov-sub-traj">${formatNumber(d.traj.issueCount)} ${esc(t("overview.issuesCount"))}</div>
        </div>

        <button type="button" class="df-card df-kpi-card" data-kpi-nav="tasks">
          <div>
            <div class="df-kpi-label">
              <span>${esc(t("overview.remoteTasks"))}</span>
              <span style="display:inline-flex;gap:4px;align-items:center">
                <span class="df-pill df-pill-amber" id="ov-pill-attention" style="${d.attentionCount > 0 ? "" : "display:none"}">${d.attentionCount} ${esc(t("overview.a2aAttentionPill"))}</span>
                <span class="df-pill df-pill-blue" id="ov-pill-running" style="${d.runningTasks > 0 ? "" : "display:none"}">${d.runningTasks} ${esc(t("overview.activePill"))}</span>
              </span>
            </div>
            <div class="df-kpi-value" id="ov-val-tasks">${formatNumber(d.totalTasks)}</div>
          </div>
          <div class="df-kpi-sub" id="ov-sub-tasks">${esc(formatTasksSubText(d))}</div>
        </button>

        <button type="button" class="df-card df-kpi-card" data-kpi-nav="sync">
          <div>
            <div class="df-kpi-label"><span>${esc(t("overview.storage"))}</span></div>
            <div class="df-kpi-value" id="ov-val-storage">${esc(formatBytes(d.storage.usageBytes))}</div>
            <div class="df-progress" id="ov-storage-prog" style="${d.storage.quotaBytes > 0 ? "" : "display:none"}"><span id="ov-storage-bar" style="width:${d.quotaPct}%"></span></div>
          </div>
          <div class="df-kpi-sub" id="ov-sub-storage">
            ${esc(t("overview.available"))}: ${esc(formatBytes(d.storage.availableBytes))}
            ${d.storage.quotaBytes > 0 ? ` · ${d.quotaPct}%` : ""}
          </div>
        </button>
      </div>

      <div class="df-grid-2">
        <div class="df-card df-card-tight">
          <div class="df-card-header">
            <div class="df-card-title">
              ${icon("remote")}
              <span>${esc(t("overview.fleetTitle"))}</span>
              <span class="df-nav-badge ${d.onlineClientsCount > 0 ? "is-live" : ""}" id="ov-fleet-badge">${clients.length > 0 && d.onlineClientsCount !== clients.length ? `${d.onlineClientsCount}/${clients.length}` : clients.length}</span>
            </div>
            <button type="button" class="df-btn df-btn-ghost df-btn-sm" data-goto="remote">
              ${esc(t("overview.openConsole"))} →
            </button>
          </div>
          <div id="ov-fleet-body" style="flex:1;display:flex;flex-direction:column">
            ${renderFleetCardBody(clients, locale, d.archivedClientsCount)}
          </div>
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
          <div id="ov-traj-body" style="flex:1;display:flex;flex-direction:column">
            ${renderTrajCardBody(recentTraj, locale)}
          </div>
        </div>
      </div>

      <div class="df-card df-card-tight">
        <div class="df-card-header">
          <div class="df-card-title">
            <span>${esc(t("overview.serverInfo"))}</span>
            <span class="df-pill mono" id="ov-server-ver" style="${d.server.version ? "" : "display:none"}">${d.server.version ? `v${esc(d.server.version)}` : ""}</span>
            <span class="muted" id="ov-server-uptime" style="font-weight:400;font-size:12px">
              ${esc(t("overview.uptime"))} ${esc(formatUptime(d.server.uptime))} · ${esc(d.server.basePath || "/api")} · ${formatNumber(d.remote.activePulls)} ${esc(t("overview.activePulls"))}
            </span>
          </div>
          <div class="df-server-links">
            <button type="button" class="df-btn df-btn-ghost df-btn-sm" id="ov-btn-config-sync" data-goto="sync">
              ${esc(t("overview.configSyncPrefix"))}: ${d.configSync.found ? `${formatNumber(Number(d.configSync.historyCount || 0) + 1)} ${esc(t("overview.verSuffix"))}` : "—"} →
            </button>
            <button type="button" class="df-btn df-btn-ghost df-btn-sm" id="ov-btn-archives" data-goto="sync">
              ${esc(t("overview.archiveV5Prefix"))}: ${formatNumber(d.archives.count || 0)} →
            </button>
          </div>
        </div>
        <div id="ov-a2a-strip" class="df-a2a-strip">
          ${renderA2aStripMarkup(d.a2a)}
        </div>
        <div id="ov-caps" class="df-caps-strip" style="${(d.server.capabilities || []).length > 0 ? "display:flex" : "display:none"}">
          ${(d.server.capabilities || [])
            .map((cap) => `<span class="df-cap-chip">${esc(cap)}</span>`)
            .join("")}
        </div>
      </div>
    </div>
  `;

  container.querySelector("#ov-pill-issues")?.addEventListener("click", (e) => {
    e.stopPropagation();
    navigate("trajectories", { issuesOnly: true });
  });
  container.querySelectorAll("[data-kpi-nav]").forEach((el) => {
    el.addEventListener("click", () => {
      const target = el.getAttribute("data-kpi-nav");
      navigate(target, target === "trajectories" ? { resetFilters: true } : {});
    });
  });
  container.querySelectorAll("[data-goto]").forEach((el) => {
    el.addEventListener("click", () => {
      const target = el.getAttribute("data-goto");
      navigate(target, target === "trajectories" ? { resetFilters: true } : {});
    });
  });
  bindFleetRows(container, navigate);
  bindTrajRows(container, navigate);
  bindA2aStrip(container);
}
