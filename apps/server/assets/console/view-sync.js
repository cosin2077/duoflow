import { api, DOCS_URL } from "./api.js";
import { getLocale, t } from "./i18n.js";
import {
  esc,
  formatBytes,
  formatRelativeTime,
  formatTime,
  icon,
  openConfirmDialog,
  renderEmptyState,
  renderSkeletonRows,
  showToast,
} from "./utils.js";

const state = {
  loaded: false,
  loading: false,
  error: "",
  configMeta: null,
  archives: [],
};

export async function loadSyncData(onDone) {
  if (state.loading) return;
  state.loading = true;
  state.error = "";
  const startedAt = Date.now();
  try {
    const [cfgResult, archResult] = await Promise.allSettled([
      api.getConfigSyncMeta(),
      api.listArchiveSnapshots(30),
    ]);
    const errors = [];
    if (cfgResult.status === "fulfilled") {
      state.configMeta = cfgResult.value;
    } else if (cfgResult.reason?.status === 404) {
      state.configMeta = { found: false, history: [] };
    } else {
      errors.push(cfgResult.reason?.message || "Config Sync failed");
    }
    if (archResult.status === "fulfilled") {
      state.archives = archResult.value?.snapshots || [];
    } else {
      errors.push(archResult.reason?.message || "Archive list failed");
    }
    state.error = errors.join(" · ");
  } catch (err) {
    state.error = err.message || t("sync.loadError");
  } finally {
    const elapsed = Date.now() - startedAt;
    if (state.loaded && elapsed < 360) {
      await new Promise((r) => setTimeout(r, 360 - elapsed));
    }
    state.loaded = true;
    state.loading = false;
    onDone?.();
  }
}

export function renderSyncView(container, ctx, opts = {}) {
  const locale = getLocale();
  const rerender = () => {
    if (!container.isConnected) return;
    renderSyncView(container, ctx, { isPoll: false });
  };

  if (!state.loaded && !state.loading) {
    container.innerHTML = `<div class="df-page">${renderSkeletonRows(4)}</div>`;
    void loadSyncData(rerender);
    return;
  }

  if (opts.isPoll && state.loaded && !state.loading) {
    return;
  }

  const cfg = state.configMeta;
  const history = cfg?.history || [];
  const snapshots = state.archives || [];

  container.innerHTML = `
    <div class="df-page">
      ${
        state.error
          ? `<div class="df-alert df-alert-error" role="alert" style="justify-content:space-between;align-items:center">
              <div style="display:flex;align-items:flex-start;gap:8px">
                ${icon("alert")}
                <span>${esc(t("sync.loadError"))}: ${esc(state.error)}</span>
              </div>
              <button type="button" class="df-btn df-btn-sm" id="sy-retry">${esc(t("common.retry"))}</button>
            </div>`
          : ""
      }

      <div class="df-grid-2">
        <div class="df-card df-card-tight">
          <div class="df-card-header">
            <div class="df-card-title">
              ${icon("sync")}
              <span>${esc(t("sync.configTitle"))}</span>
            </div>
            <button type="button" class="df-btn df-btn-ghost df-btn-sm df-btn-icon ${state.loading ? "is-refreshing" : ""}" id="sy-reload" aria-label="${esc(t("common.refresh"))}" title="${esc(t("common.refresh"))}" ${state.loading ? "disabled" : ""}>
              ${icon("refresh")}
            </button>
          </div>
          ${
            !cfg?.found
              ? renderEmptyState({
                  iconName: "sync",
                  title: t("sync.configEmpty"),
                  hint: t("sync.configEmptyHint"),
                })
              : `<div style="padding:14px 16px;border-bottom:1px solid var(--border)">
                  <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:8px">
                    <span class="df-pill df-pill-green">${esc(t("sync.encryptedBadge"))}</span>
                    <span class="muted" style="font-size:12px">
                      ${esc(t("sync.updatedPrefix"))} ${esc(formatRelativeTime(cfg.updatedAt, locale))} (${esc(formatTime(cfg.updatedAt))})
                    </span>
                  </div>
                  ${
                    cfg.summary
                      ? `<div style="display:flex;flex-wrap:wrap;gap:6px">
                          ${Object.entries(cfg.summary)
                            .map(
                              ([k, v]) =>
                                `<span class="df-pill mono">${esc(k)}: ${esc(String(v))}</span>`,
                            )
                            .join("")}
                        </div>`
                      : ""
                  }
                </div>
                <div class="df-card-header" style="background:var(--bg-panel)">
                  <div class="df-card-title">
                    <span>${esc(t("sync.historyTitle"))}</span>
                    <span class="df-nav-badge">${history.length}</span>
                  </div>
                </div>
                ${
                  history.length === 0
                    ? renderEmptyState({ title: t("common.noData"), compact: true })
                    : `<div class="df-list">
                        ${history
                          .map(
                            (h) => `
                          <div class="df-row">
                            <div class="df-row-main">
                              <div class="df-row-title mono" style="font-size:12px">${esc(h.id)}</div>
                              <div class="df-row-meta">
                                <span>${esc(formatTime(h.updatedAt))}</span>
                                <span>${esc(formatBytes(h.sizeBytes ?? h.bytes))}</span>
                              </div>
                            </div>
                            <div class="df-row-right">
                              <button type="button" class="df-btn df-btn-ghost-danger df-btn-sm df-btn-icon" data-del-cs="${esc(h.id)}" aria-label="${esc(t("common.delete"))}" title="${esc(t("common.delete"))}">
                                ${icon("trash")}
                              </button>
                            </div>
                          </div>`,
                          )
                          .join("")}
                      </div>`
                }`
          }
        </div>

        <div class="df-card df-card-tight">
          <div class="df-card-header">
            <div class="df-card-title">
              ${icon("docs")}
              <span>${esc(t("sync.archiveTitle"))}</span>
              <span class="df-nav-badge">${snapshots.length}</span>
            </div>
            <div style="display:flex;align-items:center;gap:6px">
              <a class="df-btn df-btn-ghost df-btn-sm" href="${esc(DOCS_URL)}" target="_blank" rel="noopener">
                ${esc(t("nav.apiDocs"))} ↗
              </a>
            </div>
          </div>
          ${
            snapshots.length === 0
              ? renderEmptyState({
                  iconName: "docs",
                  title: t("sync.archiveEmpty"),
                  hint: t("sync.archiveEmptyHint"),
                })
              : `<div class="df-list">
                  ${snapshots
                    .map(
                      (s) => `
                    <div class="df-row">
                      <div class="df-row-main">
                        <div class="df-row-title">
                          <span class="mono truncate" style="font-size:12px">${esc(s.id)}</span>
                          <span class="df-pill">${esc(s.device?.name || s.device?.id || "device")}</span>
                        </div>
                        <div class="df-row-meta">
                          <span>${esc(formatRelativeTime(s.createdAt, locale))}</span>
                          <span>${s.siteCount ?? 0} ${esc(t("sync.sitesUnit"))}</span>
                          <span>${s.totalChunks ?? 0} ${esc(t("sync.chunksUnit"))}</span>
                          <span>${esc(formatBytes(s.totalBytes))}</span>
                        </div>
                      </div>
                      <div class="df-row-right">
                        <button type="button" class="df-btn df-btn-ghost-danger df-btn-sm df-btn-icon" data-del-arch="${esc(s.id)}" aria-label="${esc(t("common.delete"))}" title="${esc(t("common.delete"))}">
                          ${icon("trash")}
                        </button>
                      </div>
                    </div>`,
                    )
                    .join("")}
                </div>`
          }
        </div>
      </div>
    </div>
  `;

  const triggerReload = () => {
    const btn = container.querySelector("#sy-reload");
    if (btn) {
      btn.classList.add("is-refreshing");
      btn.disabled = true;
    }
    void loadSyncData(rerender);
  };

  container.querySelector("#sy-reload")?.addEventListener("click", triggerReload);
  container.querySelector("#sy-retry")?.addEventListener("click", triggerReload);

  container.querySelectorAll("[data-del-cs]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.getAttribute("data-del-cs");
      const ok = await openConfirmDialog({
        title: t("common.confirmDelete"),
        description: `${t("sync.deleteConfigConfirm")} (${id})`,
        confirmLabel: t("common.delete"),
        destructive: true,
      });
      if (!ok) return;
      try {
        await api.deleteConfigSyncVersion(id);
        showToast(t("sync.toastConfigDeleted"), "success");
        await loadSyncData(rerender);
      } catch (err) {
        showToast(err.message || "Delete failed", "error");
      }
    });
  });

  container.querySelectorAll("[data-del-arch]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.getAttribute("data-del-arch");
      const ok = await openConfirmDialog({
        title: t("common.confirmDelete"),
        description: `${t("sync.deleteArchiveConfirm")} (${id})`,
        confirmLabel: t("common.delete"),
        destructive: true,
      });
      if (!ok) return;
      try {
        await api.deleteArchiveSnapshot(id);
        showToast(t("sync.toastArchiveDeleted"), "success");
        await loadSyncData(rerender);
      } catch (err) {
        showToast(err.message || "Delete failed", "error");
      }
    });
  });
}
