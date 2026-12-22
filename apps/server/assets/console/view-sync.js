import { api, DOCS_URL } from "./api.js";
import { getLocale, t } from "./i18n.js";
import {
  esc,
  formatBytes,
  formatNumber,
  formatRelativeTime,
  formatTime,
  icon,
  openConfirmDialog,
  renderEmptyState,
  renderErrorBanner,
  renderSkeletonRows,
  setButtonBusy,
  showToast,
} from "./utils.js";

const state = {
  loaded: false,
  loading: false,
  configError: "",
  archiveError: "",
  configMeta: null,
  archives: [],
  requestSeq: 0,
};

export function resetSyncState() {
  state.requestSeq += 1;
  state.loaded = false;
  state.loading = false;
  state.configError = "";
  state.archiveError = "";
  state.configMeta = null;
  state.archives = [];
}

export async function loadSyncData(onDone, opts = {}) {
  const force = Boolean(opts.force);
  if (state.loading && !force) return;
  const seq = ++state.requestSeq;
  state.loading = true;
  state.configError = "";
  state.archiveError = "";
  const startedAt = Date.now();
  try {
    const [cfgResult, archResult] = await Promise.allSettled([
      api.getConfigSyncMeta(),
      api.listArchiveSnapshots(30),
    ]);
    if (seq !== state.requestSeq) return;
    if (cfgResult.status === "fulfilled") {
      state.configMeta = cfgResult.value;
    } else if (cfgResult.reason?.status === 404) {
      state.configMeta = { found: false, history: [] };
    } else {
      state.configError = cfgResult.reason?.message || t("sync.configLoadFailed");
    }
    if (archResult.status === "fulfilled") {
      state.archives = Array.isArray(archResult.value?.snapshots) ? archResult.value.snapshots : [];
    } else {
      state.archiveError = archResult.reason?.message || t("sync.archiveLoadFailed");
    }
  } catch (err) {
    if (seq !== state.requestSeq) return;
    const msg = err.message || t("sync.loadError");
    state.configError = msg;
    state.archiveError = msg;
  } finally {
    if (seq === state.requestSeq) {
      const elapsed = Date.now() - startedAt;
      if (state.loaded && elapsed < 360) {
        await new Promise((r) => setTimeout(r, 360 - elapsed));
      }
      if (seq === state.requestSeq) {
        state.loaded = true;
        state.loading = false;
        onDone?.();
      }
    }
  }
}

export function renderSyncView(container, ctx, opts = {}) {
  const locale = getLocale();
  const rerender = () => {
    if (!container.isConnected || container.dataset.view !== "sync") return;
    renderSyncView(container, ctx, { isPoll: false });
  };

  if (!state.loaded) {
    container.innerHTML = `<div class="df-page">${renderSkeletonRows(4)}</div>`;
    if (!state.loading) void loadSyncData(rerender);
    return;
  }

  if (opts.isPoll && state.loaded && !state.loading) {
    return;
  }

  const cfg = state.configMeta;
  const history = Array.isArray(cfg?.history) ? cfg.history : [];
  const snapshots = Array.isArray(state.archives) ? state.archives : [];

  container.innerHTML = `
    <div class="df-page">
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
            state.configError
              ? renderErrorBanner({
                  message: `${t("sync.configLoadFailed")}: ${state.configError}`,
                  retryId: "sy-retry-config",
                  compact: true,
                })
              : ""
          }
          ${
            !cfg?.found
              ? state.configError
                ? ""
                : renderEmptyState({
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
                              <div class="df-row-title mono" style="font-size:12px">
                                <span class="truncate" title="${esc(h.id)}">${esc(h.id)}</span>
                              </div>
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
              ${icon("archive")}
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
            state.archiveError
              ? renderErrorBanner({
                  message: `${t("sync.archiveLoadFailed")}: ${state.archiveError}`,
                  retryId: "sy-retry-archive",
                  compact: true,
                })
              : ""
          }
          ${
            snapshots.length === 0
              ? state.archiveError
                ? ""
                : renderEmptyState({
                    iconName: "archive",
                    title: t("sync.archiveEmpty"),
                    hint: t("sync.archiveEmptyHint"),
                  })
              : `<div class="df-list">
                  ${snapshots
                    .map((s) => {
                      const deviceLabel =
                        s.device?.name || s.device?.id || t("sync.deviceFallback");
                      return `
                    <div class="df-row">
                      <div class="df-row-main">
                        <div class="df-row-title">
                          <span class="mono truncate" style="font-size:12px" title="${esc(s.id)}">${esc(s.id)}</span>
                          <span class="df-pill df-pill-capped" title="${esc(deviceLabel)}">${esc(deviceLabel)}</span>
                        </div>
                        <div class="df-row-meta">
                          <span>${esc(formatRelativeTime(s.createdAt, locale))}</span>
                          <span>${esc(formatNumber(s.siteCount ?? 0))} ${esc(t("sync.sitesUnit"))}</span>
                          <span>${esc(formatNumber(s.totalChunks ?? 0))} ${esc(t("sync.chunksUnit"))}</span>
                          <span>${esc(formatBytes(s.totalBytes))}</span>
                        </div>
                      </div>
                      <div class="df-row-right">
                        <button type="button" class="df-btn df-btn-ghost-danger df-btn-sm df-btn-icon" data-del-arch="${esc(s.id)}" aria-label="${esc(t("common.delete"))}" title="${esc(t("common.delete"))}">
                          ${icon("trash")}
                        </button>
                      </div>
                    </div>`;
                    })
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
    void loadSyncData(rerender, { force: true });
  };

  container.querySelector("#sy-reload")?.addEventListener("click", triggerReload);
  container.querySelector("#sy-retry-config")?.addEventListener("click", triggerReload);
  container.querySelector("#sy-retry-archive")?.addEventListener("click", triggerReload);

  container.querySelectorAll("[data-del-cs]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      if (btn.disabled) return;
      const id = btn.getAttribute("data-del-cs");
      const ok = await openConfirmDialog({
        title: t("common.confirmDelete"),
        description: `${t("sync.deleteConfigConfirm")} (${id})`,
        confirmLabel: t("common.delete"),
        destructive: true,
      });
      if (!ok) return;
      setButtonBusy(btn, true);
      try {
        await api.deleteConfigSyncVersion(id);
        showToast(t("sync.toastConfigDeleted"), "success");
        await loadSyncData(rerender, { force: true });
      } catch (err) {
        setButtonBusy(btn, false);
        showToast(err.message || t("error.deleteFailed"), "error");
      }
    });
  });

  container.querySelectorAll("[data-del-arch]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      if (btn.disabled) return;
      const id = btn.getAttribute("data-del-arch");
      const ok = await openConfirmDialog({
        title: t("common.confirmDelete"),
        description: `${t("sync.deleteArchiveConfirm")} (${id})`,
        confirmLabel: t("common.delete"),
        destructive: true,
      });
      if (!ok) return;
      setButtonBusy(btn, true);
      try {
        await api.deleteArchiveSnapshot(id);
        showToast(t("sync.toastArchiveDeleted"), "success");
        await loadSyncData(rerender, { force: true });
      } catch (err) {
        setButtonBusy(btn, false);
        showToast(err.message || t("error.deleteFailed"), "error");
      }
    });
  });
}
