import { formatOutcomeLabel, formatTabCount, getLocale, t } from "./i18n.js";
import {
  animateCountValue,
  esc,
  formatBytes,
  formatNumber,
  formatRelativeTime,
  formatUptime,
  icon,
  prefersReducedMotion,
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
  const evals = ov.evals || { totalRuns: 0, suiteCount: 0, latestBySuite: [] };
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
    Number(storage.quotaBytes) > 0
      ? Math.min(
          100,
          Math.max(
            0,
            Math.round((Number(storage.usageBytes || 0) / Number(storage.quotaBytes)) * 100),
          ),
        )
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
    evals,
    totalTasks,
    runningTasks,
    finishedTasks,
    queuedTasks,
    scheduledCount,
    attentionCount,
    quotaPct,
  };
}

function renderSubPartsHtml(parts) {
  return parts
    .filter(Boolean)
    .map((part) => `<span class="df-kpi-sub-part">${esc(part)}</span>`)
    .join("");
}

function getClientsSubParts(d) {
  const parts = [`${formatNumber(d.remote.totalTabs)} ${t("overview.openTabs")}`];
  if (d.offlineClientsCount > 0) {
    parts.push(`${formatNumber(d.offlineClientsCount)} ${t("overview.offlineDevices")}`);
  }
  return parts;
}

function getTasksSubParts(d) {
  const parts = [];
  if (d.queuedTasks > 0) parts.push(`${formatNumber(d.queuedTasks)} ${t("overview.tasksQueued")}`);
  if (d.scheduledCount > 0)
    parts.push(`${formatNumber(d.scheduledCount)} ${t("overview.a2aScheduledPill")}`);
  if (d.finishedTasks > 0 || parts.length === 0) {
    parts.push(`${formatNumber(d.finishedTasks)} ${t("overview.tasksFinished")}`);
  }
  return parts;
}

function getStorageSubParts(d) {
  const parts = [`${t("overview.available")}: ${formatBytes(d.storage.availableBytes)}`];
  if (d.storage.quotaBytes > 0) parts.push(`${d.quotaPct}%`);
  return parts;
}

function computeHeroState(d) {
  const summary = t("overview.heroSub")
    .replace("{online}", formatNumber(d.onlineClientsCount))
    .replace("{total}", formatNumber(d.totalClientsCount))
    .replace("{tabs}", formatNumber(d.remote.totalTabs))
    .replace("{running}", formatNumber(d.runningTasks));
  if (d.attentionCount > 0) {
    return {
      tone: "is-attention",
      iconName: "alertTriangle",
      title: t("overview.heroTitleAttention").replace("{count}", formatNumber(d.attentionCount)),
      summary,
    };
  }
  if (d.onlineClientsCount > 0) {
    return {
      tone: "is-healthy",
      iconName: "radio",
      title: t("overview.heroTitleAllGood"),
      summary,
    };
  }
  return {
    tone: "is-idle",
    iconName: "sparkles",
    title: t("overview.heroTitleNoNodes"),
    summary,
  };
}

function storageToneClass(quotaPct) {
  if (quotaPct >= 95) return "is-danger";
  if (quotaPct >= 80) return "is-warn";
  return "";
}

function outcomeIconName(outcome) {
  const s = String(outcome || "").toLowerCase();
  if (s === "completed") return "checkCircle";
  if (s === "failed" || s === "error") return "xCircle";
  if (s === "partial" || s === "aborted" || s === "cancelled") return "alertTriangle";
  return "activity";
}

function outcomeToneClass(outcome) {
  const s = String(outcome || "").toLowerCase();
  if (s === "completed") return "df-tone-green";
  if (s === "failed" || s === "error") return "df-tone-red";
  if (s === "partial" || s === "aborted" || s === "cancelled") return "df-tone-amber";
  return "df-tone-blue";
}

function flashUpdated(el) {
  if (!el || prefersReducedMotion()) return;
  el.classList.remove("is-value-updated");
  void el.offsetWidth;
  el.classList.add("is-value-updated");
}

function renderA2aStripMarkup(a2a) {
  if (!a2a?.enabled) {
    return `
      <div class="df-a2a-strip-main">
        <span class="df-pill">${icon("zap")}<span>${esc(t("overview.a2aDisabled"))}</span></span>
        <span class="muted">${esc(t("overview.a2aDisabledHint"))}</span>
      </div>
    `;
  }
  return `
    <div class="df-a2a-strip-main">
      <span class="df-pill df-pill-green">${icon("zap")}<span>${esc(t("overview.a2aEnabled"))}</span></span>
      <span class="df-a2a-url mono truncate" title="${esc(a2a.cardUrl || a2a.origin || "")}">${icon("link")}<span>${esc(a2a.cardUrl || a2a.origin || "")}</span></span>
      <span class="muted df-meta-item">${icon("cpu")}<span>${formatNumber(a2a.nodeCount || 0)} ${esc(t("overview.a2aNodes"))}</span></span>
      <span class="muted df-meta-item">${icon("terminal")}<span>${formatNumber(a2a.taskCount || 0)} ${esc(t("overview.a2aTasks"))}</span></span>
      ${a2a.scheduledCount > 0 ? `<span class="df-pill df-pill-accent">${icon("clock")}<span>${formatNumber(a2a.scheduledCount)} ${esc(t("overview.a2aScheduledPill"))}</span></span>` : ""}
      ${a2a.attentionCount > 0 ? `<span class="df-pill df-pill-amber">${icon("alertTriangle")}<span>${formatNumber(a2a.attentionCount)} ${esc(t("overview.a2aAttentionPill"))}</span></span>` : ""}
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

function renderCapabilitiesMarkup(capabilities) {
  const caps = Array.isArray(capabilities) ? capabilities : [];
  return caps
    .map((cap) => `<span class="df-cap-chip">${icon("cpu")}<span>${esc(cap)}</span></span>`)
    .join("");
}

function renderEvalsSnapshotMarkup(evals) {
  const suites = Array.isArray(evals?.latestBySuite) ? evals.latestBySuite : [];
  if (suites.length === 0) return "";
  return `
    <div class="df-ov-evals-grid">
      ${suites
        .slice(0, 6)
        .map((s) => {
          const rate =
            s.blocked > 0 && s.reachablePassRate !== null ? s.reachablePassRate : s.passRate;
          const pct = `${(Number(rate || 0) * 100).toFixed(1)}%`;
          const tone =
            rate >= 0.85 ? "df-pill-green" : rate >= 0.65 ? "df-pill-amber" : "df-pill-red";
          return `
            <button type="button" class="df-ov-eval-tile" data-open-eval-suite="${esc(s.suite)}">
              <div class="df-ov-eval-tile-head">
                <span class="truncate"><strong>${esc(s.suite)}</strong></span>
                <span class="df-pill ${tone} mono">${esc(pct)}</span>
              </div>
              <div class="df-ov-eval-tile-meta muted mono">
                <span>${s.extensionVersion ? `v${esc(s.extensionVersion)}` : esc(s.label || s.runId)}</span>
                <span>${s.passed}/${s.total}${s.blocked ? ` (${s.blocked} blk)` : ""}</span>
              </div>
            </button>
          `;
        })
        .join("")}
    </div>
  `;
}

function bindEvalTiles(root, navigate) {
  root.querySelectorAll("[data-open-eval-suite]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const suite = btn.getAttribute("data-open-eval-suite") || "";
      navigate("evals", { evalSuite: suite, evalTab: "scoreboard", evalRunId: "" });
    });
  });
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
  const hero = computeHeroState(d);

  const setText = (sel, text, pulseOnChange = false) => {
    const el = container.querySelector(sel);
    if (el && el.textContent !== text) {
      el.textContent = text;
      if (pulseOnChange) flashUpdated(el);
    }
  };

  const heroEl = container.querySelector("#ov-hero");
  if (heroEl) {
    heroEl.classList.remove("is-healthy", "is-attention", "is-idle");
    heroEl.classList.add(hero.tone);
  }
  const heroIconEl = container.querySelector("#ov-hero-icon");
  if (heroIconEl && heroIconEl.dataset.icon !== hero.iconName) {
    heroIconEl.dataset.icon = hero.iconName;
    heroIconEl.innerHTML = icon(hero.iconName);
  }
  setText("#ov-hero-title", hero.title);
  setText("#ov-hero-sub", hero.summary);

  setText(
    "#ov-val-clients",
    d.totalClientsCount > 0
      ? `${formatNumber(d.onlineClientsCount)} / ${formatNumber(d.totalClientsCount)}`
      : "0",
    true,
  );
  const setHtml = (sel, html) => {
    const el = container.querySelector(sel);
    if (el && el.innerHTML !== html) {
      el.innerHTML = html;
    }
  };
  setHtml("#ov-sub-clients", renderSubPartsHtml(getClientsSubParts(d)));
  const clientPill = container.querySelector("#ov-pill-clients");
  if (clientPill) {
    clientPill.className = `df-pill ${d.onlineClientsCount > 0 ? "df-pill-green" : ""}`;
    clientPill.innerHTML =
      d.onlineClientsCount > 0
        ? `<span class="df-live-dot"></span><span>${esc(t("common.online"))}</span>`
        : esc(
            d.offlineClientsCount > 0
              ? `${formatNumber(d.offlineClientsCount)} ${t("common.offline")}`
              : t("common.offline"),
          );
  }

  setText("#ov-val-traj", formatNumber(d.traj.total), true);
  setText("#ov-sub-traj", `${formatNumber(d.traj.issueCount)} ${t("overview.issuesCount")}`);
  const issuesPill = container.querySelector("#ov-pill-issues");
  if (issuesPill) {
    issuesPill.style.display = d.traj.issueCount > 0 ? "" : "none";
    issuesPill.innerHTML = `${icon("alertTriangle")}<span>${formatNumber(d.traj.issueCount)} ${esc(t("overview.issuesPill"))}</span>`;
  }

  setText("#ov-val-tasks", formatNumber(d.totalTasks), true);
  setHtml("#ov-sub-tasks", renderSubPartsHtml(getTasksSubParts(d)));
  const runPill = container.querySelector("#ov-pill-running");
  if (runPill) {
    runPill.style.display = d.runningTasks > 0 ? "" : "none";
    runPill.innerHTML = `${icon("activity")}<span>${d.runningTasks} ${esc(t("overview.activePill"))}</span>`;
  }
  const attnPill = container.querySelector("#ov-pill-attention");
  if (attnPill) {
    attnPill.style.display = d.attentionCount > 0 ? "" : "none";
    attnPill.innerHTML = `${icon("alertTriangle")}<span>${d.attentionCount} ${esc(t("overview.a2aAttentionPill"))}</span>`;
  }

  setText("#ov-val-storage", formatBytes(d.storage.usageBytes), true);
  setHtml("#ov-sub-storage", renderSubPartsHtml(getStorageSubParts(d)));
  const progWrap = container.querySelector("#ov-storage-prog");
  if (progWrap) progWrap.style.display = d.storage.quotaBytes > 0 ? "" : "none";
  const prog = container.querySelector("#ov-storage-bar");
  if (prog) {
    prog.style.width = `${d.quotaPct}%`;
    prog.className = storageToneClass(d.quotaPct);
  }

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
  const syncBtnLabel = container.querySelector("#ov-btn-config-sync .df-ov-link-label");
  if (syncBtnLabel) {
    syncBtnLabel.textContent = `${t("overview.configSyncPrefix")}: ${d.configSync.found ? `${formatNumber(Number(d.configSync.historyCount || 0) + 1)} ${t("overview.verSuffix")}` : "—"}`;
  }
  const archBtnLabel = container.querySelector("#ov-btn-archives .df-ov-link-label");
  if (archBtnLabel) {
    archBtnLabel.textContent = `${t("overview.archiveV5Prefix")}: ${formatNumber(d.archives.count || 0)}`;
  }

  const a2aEl = container.querySelector("#ov-a2a-strip");
  if (a2aEl && !a2aEl.contains(document.activeElement)) {
    a2aEl.innerHTML = renderA2aStripMarkup(d.a2a);
    bindA2aStrip(a2aEl);
  }
  const capsEl = container.querySelector("#ov-caps");
  if (capsEl) {
    const caps = Array.isArray(d.server.capabilities) ? d.server.capabilities : [];
    capsEl.style.display = caps.length > 0 ? "flex" : "none";
    capsEl.innerHTML = renderCapabilitiesMarkup(caps);
  }

  // Only refresh dynamic list containers if no descendant inside them holds focus
  const fleetBody = container.querySelector("#ov-fleet-body");
  if (fleetBody && !fleetBody.contains(document.activeElement)) {
    fleetBody.innerHTML = renderFleetCardBody(
      ctx.clients || [],
      locale,
      d.archivedClientsCount,
      false,
    );
    bindFleetRows(fleetBody, ctx.navigate);
  }
  const trajBody = container.querySelector("#ov-traj-body");
  if (trajBody && !trajBody.contains(document.activeElement)) {
    trajBody.innerHTML = renderTrajCardBody((ctx.trajectories || []).slice(0, 8), locale, false);
    bindTrajRows(trajBody, ctx.navigate);
  }
  const evalsCard = container.querySelector("#ov-evals-card");
  const evalsBody = container.querySelector("#ov-evals-body");
  if (evalsCard && evalsBody && !evalsBody.contains(document.activeElement)) {
    const hasEvals = (d.evals?.latestBySuite?.length || 0) > 0;
    evalsCard.style.display = hasEvals ? "" : "none";
    if (hasEvals) {
      evalsBody.innerHTML = renderEvalsSnapshotMarkup(d.evals);
      bindEvalTiles(evalsBody, ctx.navigate);
    }
  }
}

function renderFleetCardBody(clients, locale, archivedCount = 0, animateRows = false) {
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
      .map((c, idx) => {
        const isOnline = Boolean(c.online);
        const trajCnt = Number(c.trajectoryCount || 0);
        const lastTs = isOnline ? c.updatedAt : c.lastSeenAt || c.updatedAt;
        return `
      <div class="df-row df-ov-row is-clickable ${isOnline ? "" : "is-muted-row"} ${animateRows ? "df-enter-row" : ""}" style="${animateRows ? `--row-i:${idx}` : ""}" role="button" tabindex="0" data-open-client="${esc(c.clientId)}">
        <div class="df-row-icon ${isOnline ? "df-tone-green" : "df-tone-muted"}" aria-hidden="true">
          ${icon("remote")}
          <span class="df-row-icon-dot ${isOnline ? "is-on" : ""}"></span>
        </div>
        <div class="df-row-main">
          <div class="df-row-title">
            <span class="truncate df-ov-device-name" title="${esc(c.clientName || c.clientId)}">${esc(c.clientName || c.clientId)}</span>
            ${c.a2aVersion === "1.0" ? `<span class="df-pill df-pill-accent">${icon("zap")}<span>${esc(t("remote.a2aBadge"))}</span></span>` : ""}
            ${c.extensionVersion ? `<span class="df-pill mono">v${esc(c.extensionVersion)}</span>` : ""}
            ${!isOnline ? `<span class="df-pill">${esc(t("common.offline"))}</span>` : ""}
          </div>
          <div class="df-row-meta">
            ${isOnline ? `<span class="df-meta-item">${icon("layers")}<span>${esc(formatTabCount((c.tabs || []).length))}</span></span>` : ""}
            ${trajCnt > 0 ? `<span class="df-meta-item">${icon("trajectories")}<span>${formatNumber(trajCnt)} ${esc(t("fleet.trajUnit"))}</span></span>` : ""}
            ${c.taskCount > 0 ? `<span class="df-meta-item">${icon("tasks")}<span>${formatNumber(c.taskCount)} ${esc(t("fleet.taskUnit"))}</span></span>` : ""}
            ${lastTs ? `<span class="df-meta-item">${icon("clock")}<span>${esc(formatRelativeTime(lastTs, locale))}</span></span>` : ""}
          </div>
        </div>
        <div class="df-row-right">
          ${
            !isOnline && trajCnt > 0
              ? `<button type="button" class="df-btn df-btn-sm" data-open-client-traj="${esc(c.clientId)}">${icon("trajectories")}<span>${esc(t("fleet.viewTrajectories"))}</span></button>`
              : ""
          }
          <span class="df-btn df-btn-sm df-btn-nav-arrow"><span>${esc(isOnline ? t("overview.openConsole") : t("fleet.viewDetails"))}</span>${icon("arrowRight")}</span>
        </div>
      </div>`;
      })
      .join("")}
  </div>
  ${
    archivedCount > 0
      ? `<div class="df-fleet-archived-foot"><button type="button" class="df-btn df-btn-ghost df-btn-sm df-btn-nav-arrow" data-goto-agents="1">${icon("archive")}<span>${esc(t("overview.archivedDevicesNote").replace("{count}", formatNumber(archivedCount)))}</span>${icon("arrowRight")}</button></div>`
      : ""
  }`;
}

function renderTrajCardBody(recentTraj, locale, animateRows = false) {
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
        (item, idx) => `
      <div class="df-row df-ov-row is-clickable ${animateRows ? "df-enter-row" : ""}" style="${animateRows ? `--row-i:${idx}` : ""}" role="button" tabindex="0" data-open-traj="${esc(item.id)}">
        <div class="df-row-icon ${outcomeToneClass(item.outcome)}" aria-hidden="true">
          ${icon(outcomeIconName(item.outcome))}
        </div>
        <div class="df-row-main">
          <div class="df-row-title">
            <span class="df-pill ${statusPillClass(item.outcome)}">${esc(formatOutcomeLabel(item.outcome))}</span>
            <span class="truncate" title="${esc(item.title || item.id)}">${esc(item.title || item.id)}</span>
          </div>
          <div class="df-row-meta">
            <span class="df-meta-item">${icon("globe")}<span class="truncate">${esc(item.origin || "—")}</span></span>
            ${item.model ? `<span class="df-meta-item mono">${icon("cpu")}<span>${esc(item.model)}</span></span>` : ""}
            ${item.totalTokens ? `<span class="df-meta-item">${icon("zap")}<span>${formatNumber(item.totalTokens)} ${esc(t("overview.tokUnit"))}</span></span>` : ""}
            <span class="df-meta-item">${icon("clock")}<span>${esc(formatRelativeTime(item.receivedAt, locale))}</span></span>
          </div>
        </div>
        <div class="df-row-right">
          ${
            item.hasIssues
              ? `<span class="df-pill df-pill-amber">${icon("alertTriangle")}<span>${(item.signals || []).length || 1} ${esc(t("overview.sigPill"))}</span></span>`
              : ""
          }
          <span class="df-row-chevron" aria-hidden="true">${icon("arrowRight")}</span>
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
  const hero = computeHeroState(d);
  const recentTraj = (trajectories || []).slice(0, 8);
  const clientsValText =
    d.totalClientsCount > 0
      ? `${formatNumber(d.onlineClientsCount)} / ${formatNumber(d.totalClientsCount)}`
      : "0";
  const trajValText = formatNumber(d.traj.total);
  const tasksValText = formatNumber(d.totalTasks);

  container.innerHTML = `
    <div class="df-page" id="ov-page-root">
      <section class="df-ov-hero df-enter-card ${hero.tone}" id="ov-hero" style="--stagger:0">
        <div class="df-ov-hero-bg" aria-hidden="true"></div>
        <div class="df-ov-hero-main">
          <div class="df-ov-hero-orb" aria-hidden="true">
            <span class="df-ov-hero-orb-ring"></span>
            <span id="ov-hero-icon" data-icon="${esc(hero.iconName)}">${icon(hero.iconName)}</span>
          </div>
          <div class="df-ov-hero-copy">
            <div class="df-ov-hero-eyebrow">
              <span class="df-pill df-pill-accent">${icon("sparkles")}<span>${esc(t("overview.heroEyebrow"))}</span></span>
              <span class="df-pill df-pill-green"><span class="df-live-dot"></span><span>${esc(t("overview.healthOnline"))}</span></span>
            </div>
            <h2 class="df-ov-hero-title" id="ov-hero-title">${esc(hero.title)}</h2>
            <p class="df-ov-hero-sub" id="ov-hero-sub">${esc(hero.summary)}</p>
          </div>
        </div>
        <div class="df-ov-hero-actions">
          <button type="button" class="df-btn df-btn-primary df-btn-sm df-btn-nav-arrow" data-goto="remote">
            ${icon("remote")}
            <span>${esc(t("overview.quickRemote"))}</span>
            ${icon("arrowRight")}
          </button>
          <button type="button" class="df-btn df-btn-sm df-btn-nav-arrow" data-goto="tasks">
            ${icon("tasks")}
            <span>${esc(t("overview.quickTasks"))}</span>
            ${icon("arrowRight")}
          </button>
          <button type="button" class="df-btn df-btn-sm df-btn-nav-arrow" data-goto="trajectories">
            ${icon("trajectories")}
            <span>${esc(t("overview.quickTraj"))}</span>
            ${icon("arrowRight")}
          </button>
          <button type="button" class="df-btn df-btn-sm df-btn-nav-arrow" data-goto="evals">
            ${icon("evals")}
            <span>${esc(t("overview.quickEvals"))}</span>
            ${icon("arrowRight")}
          </button>
        </div>
      </section>

      <div class="df-kpi-grid">
        <button type="button" class="df-card df-kpi-card df-kpi-tone-green df-enter-card" style="--stagger:1" data-kpi-nav="agents">
          <div>
            <div class="df-kpi-label">
              <span class="df-kpi-title-wrap">
                <span class="df-kpi-icon df-tone-green" aria-hidden="true">${icon("remote")}</span>
                <span>${esc(t("overview.onlineClients"))}</span>
              </span>
              <span class="df-pill ${d.onlineClientsCount > 0 ? "df-pill-green" : ""}" id="ov-pill-clients">
                ${
                  d.onlineClientsCount > 0
                    ? `<span class="df-live-dot"></span><span>${esc(t("common.online"))}</span>`
                    : esc(
                        d.offlineClientsCount > 0
                          ? `${formatNumber(d.offlineClientsCount)} ${t("common.offline")}`
                          : t("common.offline"),
                      )
                }
              </span>
            </div>
            <div class="df-kpi-value" id="ov-val-clients">${esc(clientsValText)}</div>
          </div>
          <div class="df-kpi-foot">
            <span class="df-kpi-sub df-kpi-sub-parts" id="ov-sub-clients">${renderSubPartsHtml(getClientsSubParts(d))}</span>
            <span class="df-kpi-arrow" aria-hidden="true">${icon("arrowRight")}</span>
          </div>
        </button>

        <div class="df-card df-kpi-card df-kpi-card-composite df-kpi-tone-accent df-enter-card" style="--stagger:2">
          <button type="button" class="df-kpi-card-hit" data-kpi-nav="trajectories" aria-label="${esc(t("overview.trajectories"))}"></button>
          <div>
            <div class="df-kpi-label">
              <span class="df-kpi-title-wrap">
                <span class="df-kpi-icon df-tone-accent" aria-hidden="true">${icon("trajectories")}</span>
                <span>${esc(t("overview.trajectories"))}</span>
              </span>
              <button type="button" class="df-pill df-pill-amber df-pill-action" id="ov-pill-issues" data-kpi-issues="1" aria-label="${esc(t("overview.filterIssuesAria"))}" style="${d.traj.issueCount > 0 ? "" : "display:none"}">${icon("alertTriangle")}<span>${formatNumber(d.traj.issueCount)} ${esc(t("overview.issuesPill"))}</span></button>
            </div>
            <div class="df-kpi-value" id="ov-val-traj">${esc(trajValText)}</div>
          </div>
          <div class="df-kpi-foot">
            <span class="df-kpi-sub" id="ov-sub-traj">${formatNumber(d.traj.issueCount)} ${esc(t("overview.issuesCount"))}</span>
            <span class="df-kpi-arrow" aria-hidden="true">${icon("arrowRight")}</span>
          </div>
        </div>

        <button type="button" class="df-card df-kpi-card df-kpi-tone-blue df-enter-card" style="--stagger:3" data-kpi-nav="tasks">
          <div>
            <div class="df-kpi-label">
              <span class="df-kpi-title-wrap">
                <span class="df-kpi-icon df-tone-blue" aria-hidden="true">${icon("tasks")}</span>
                <span>${esc(t("overview.remoteTasks"))}</span>
              </span>
              <span style="display:inline-flex;gap:4px;align-items:center">
                <span class="df-pill df-pill-amber" id="ov-pill-attention" style="${d.attentionCount > 0 ? "" : "display:none"}">${icon("alertTriangle")}<span>${d.attentionCount} ${esc(t("overview.a2aAttentionPill"))}</span></span>
                <span class="df-pill df-pill-blue" id="ov-pill-running" style="${d.runningTasks > 0 ? "" : "display:none"}">${icon("activity")}<span>${d.runningTasks} ${esc(t("overview.activePill"))}</span></span>
              </span>
            </div>
            <div class="df-kpi-value" id="ov-val-tasks">${esc(tasksValText)}</div>
          </div>
          <div class="df-kpi-foot">
            <span class="df-kpi-sub df-kpi-sub-parts" id="ov-sub-tasks">${renderSubPartsHtml(getTasksSubParts(d))}</span>
            <span class="df-kpi-arrow" aria-hidden="true">${icon("arrowRight")}</span>
          </div>
        </button>

        <button type="button" class="df-card df-kpi-card df-kpi-tone-teal df-enter-card" style="--stagger:4" data-kpi-nav="sync">
          <div>
            <div class="df-kpi-label">
              <span class="df-kpi-title-wrap">
                <span class="df-kpi-icon df-tone-teal" aria-hidden="true">${icon("hardDrive")}</span>
                <span>${esc(t("overview.storage"))}</span>
              </span>
            </div>
            <div class="df-kpi-value" id="ov-val-storage">${esc(formatBytes(d.storage.usageBytes))}</div>
            <div class="df-progress df-progress-animated" id="ov-storage-prog" style="${d.storage.quotaBytes > 0 ? "" : "display:none"}"><span id="ov-storage-bar" class="${storageToneClass(d.quotaPct)}" style="width:${d.quotaPct}%"></span></div>
          </div>
          <div class="df-kpi-foot">
            <span class="df-kpi-sub df-kpi-sub-parts" id="ov-sub-storage">${renderSubPartsHtml(getStorageSubParts(d))}</span>
            <span class="df-kpi-arrow" aria-hidden="true">${icon("arrowRight")}</span>
          </div>
        </button>
      </div>

      <div class="df-grid-2">
        <div class="df-card df-card-tight df-enter-card" style="--stagger:5">
          <div class="df-card-header">
            <div class="df-card-title">
              <span class="df-card-icon df-tone-green" aria-hidden="true">${icon("remote")}</span>
              <span>${esc(t("overview.fleetTitle"))}</span>
              <span class="df-nav-badge ${d.onlineClientsCount > 0 ? "is-live" : ""}" id="ov-fleet-badge">${clients.length > 0 && d.onlineClientsCount !== clients.length ? `${d.onlineClientsCount}/${clients.length}` : clients.length}</span>
            </div>
            <button type="button" class="df-btn df-btn-ghost df-btn-sm df-btn-nav-arrow" data-goto="remote">
              <span>${esc(t("overview.openConsole"))}</span>
              ${icon("arrowRight")}
            </button>
          </div>
          <div id="ov-fleet-body" style="flex:1;display:flex;flex-direction:column">
            ${renderFleetCardBody(clients, locale, d.archivedClientsCount, true)}
          </div>
        </div>

        <div class="df-card df-card-tight df-enter-card" style="--stagger:6">
          <div class="df-card-header">
            <div class="df-card-title">
              <span class="df-card-icon df-tone-accent" aria-hidden="true">${icon("trajectories")}</span>
              <span>${esc(t("overview.recentTrajTitle"))}</span>
            </div>
            <button type="button" class="df-btn df-btn-ghost df-btn-sm df-btn-nav-arrow" data-goto="trajectories">
              <span>${esc(t("nav.trajectories"))}</span>
              ${icon("arrowRight")}
            </button>
          </div>
          <div id="ov-traj-body" style="flex:1;display:flex;flex-direction:column">
            ${renderTrajCardBody(recentTraj, locale, true)}
          </div>
        </div>
      </div>

      <div class="df-card df-card-tight df-enter-card" id="ov-evals-card" style="--stagger:6.5;${(d.evals?.latestBySuite?.length || 0) > 0 ? "" : "display:none"}">
        <div class="df-card-header">
          <div class="df-card-title">
            <span class="df-card-icon df-tone-accent" aria-hidden="true">${icon("evals")}</span>
            <span>${esc(t("overview.evalsTitle"))}</span>
            <span class="df-nav-badge">${formatNumber(d.evals?.totalRuns || 0)}</span>
          </div>
          <button type="button" class="df-btn df-btn-ghost df-btn-sm df-btn-nav-arrow" data-goto="evals">
            <span>${esc(t("overview.openEvals"))}</span>
            ${icon("arrowRight")}
          </button>
        </div>
        <div id="ov-evals-body">
          ${renderEvalsSnapshotMarkup(d.evals)}
        </div>
      </div>

      <div class="df-card df-card-tight df-enter-card" style="--stagger:7">
        <div class="df-card-header">
          <div class="df-card-title">
            <span class="df-card-icon df-tone-blue" aria-hidden="true">${icon("server")}</span>
            <span>${esc(t("overview.serverInfo"))}</span>
            <span class="df-pill mono" id="ov-server-ver" style="${d.server.version ? "" : "display:none"}">${d.server.version ? `v${esc(d.server.version)}` : ""}</span>
            <span class="muted df-meta-item" style="font-weight:400;font-size:12px">
              ${icon("activity")}
              <span id="ov-server-uptime">${esc(t("overview.uptime"))} ${esc(formatUptime(d.server.uptime))} · ${esc(d.server.basePath || "/api")} · ${formatNumber(d.remote.activePulls)} ${esc(t("overview.activePulls"))}</span>
            </span>
          </div>
          <div class="df-server-links">
            <button type="button" class="df-btn df-btn-ghost df-btn-sm df-btn-nav-arrow" id="ov-btn-config-sync" data-goto="sync">
              ${icon("sliders")}
              <span class="df-ov-link-label">${esc(t("overview.configSyncPrefix"))}: ${d.configSync.found ? `${formatNumber(Number(d.configSync.historyCount || 0) + 1)} ${esc(t("overview.verSuffix"))}` : "—"}</span>
              ${icon("arrowRight")}
            </button>
            <button type="button" class="df-btn df-btn-ghost df-btn-sm df-btn-nav-arrow" id="ov-btn-archives" data-goto="sync">
              ${icon("archive")}
              <span class="df-ov-link-label">${esc(t("overview.archiveV5Prefix"))}: ${formatNumber(d.archives.count || 0)}</span>
              ${icon("arrowRight")}
            </button>
          </div>
        </div>
        <div id="ov-a2a-strip" class="df-a2a-strip">
          ${renderA2aStripMarkup(d.a2a)}
        </div>
        <div id="ov-caps" class="df-caps-strip" style="${(d.server.capabilities || []).length > 0 ? "display:flex" : "display:none"}">
          ${renderCapabilitiesMarkup(d.server.capabilities)}
        </div>
      </div>
    </div>
  `;

  animateCountValue(container.querySelector("#ov-val-clients"), clientsValText);
  animateCountValue(container.querySelector("#ov-val-traj"), trajValText);
  animateCountValue(container.querySelector("#ov-val-tasks"), tasksValText);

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
  bindEvalTiles(container, navigate);
  bindA2aStrip(container);
}
