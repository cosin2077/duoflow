import { api, DOCS_URL } from "./api.js";
import { formatConfigSummaryKey, getLocale, t } from "./i18n.js";
import {
  captureError,
  esc,
  formatBytes,
  formatCapturedError,
  formatNumber,
  formatRelativeTime,
  formatTime,
  icon,
  openConfirmDialog,
  renderEmptyState,
  renderErrorBanner,
  renderLoadingState,
  setButtonBusy,
  showToast,
} from "./utils.js";

const state = {
  loaded: false,
  loading: false,
  configError: null,
  archiveError: null,
  configMeta: null,
  archives: [],
  nextCursor: null,
  cursors: [],
  requestSeq: 0,
  lastContainer: null,
  lastCtx: null,
};

export function resetSyncState() {
  state.requestSeq += 1;
  state.loaded = false;
  state.loading = false;
  state.configError = null;
  state.archiveError = null;
  state.configMeta = null;
  state.archives = [];
  state.cursors = [];
  state.nextCursor = null;
}

function rerenderActiveSyncView() {
  const container = state.lastContainer;
  const ctx = state.lastCtx;
  if (!container?.isConnected || container.dataset.view !== "sync" || !ctx) return;
  renderSyncView(container, ctx, { isPoll: false });
}

export async function loadSyncData(onDone, opts = {}) {
  const force = Boolean(opts.force);
  if (state.loading && !force) return;
  const seq = ++state.requestSeq;
  state.loading = true;
  state.configError = null;
  state.archiveError = null;
  const startedAt = Date.now();
  try {
    const [cfgResult, archResult] = await Promise.allSettled([
      api.getConfigSyncMeta(),
      api.listArchiveSnapshots(30, (opts.cursors ?? state.cursors).at(-1)),
    ]);
    if (seq !== state.requestSeq) return;
    if (cfgResult.status === "fulfilled") {
      state.configMeta = cfgResult.value;
    } else if (cfgResult.reason?.status === 404) {
      state.configMeta = { found: false, history: [] };
    } else {
      state.configError = captureError(cfgResult.reason, "sync.configLoadFailed");
    }
    if (archResult.status === "fulfilled") {
      state.cursors = opts.cursors ?? state.cursors;
      state.nextCursor = archResult.value.nextCursor;
      state.archives = Array.isArray(archResult.value?.snapshots)
        ? archResult.value.snapshots.filter((s) => s && typeof s === "object")
        : [];
    } else {
      state.archiveError = captureError(archResult.reason, "sync.archiveLoadFailed");
    }
  } catch (err) {
    if (seq !== state.requestSeq) return;
    const captured = captureError(err, "sync.loadError");
    state.configError = captured;
    state.archiveError = captured;
  } finally {
    if (seq === state.requestSeq) {
      const elapsed = Date.now() - startedAt;
      if (state.loaded && elapsed < 360) {
        await new Promise((r) => setTimeout(r, 360 - elapsed));
      }
      if (seq === state.requestSeq) {
        state.loaded = true;
        state.loading = false;
        if (onDone) onDone();
        else rerenderActiveSyncView();
      }
    }
  }
}

export function renderSyncView(container, ctx, opts = {}) {
  state.lastContainer = container;
  state.lastCtx = ctx;
  const locale = getLocale();
  const rerender = () => rerenderActiveSyncView();

  if (!state.loaded) {
    container.innerHTML = `<div class="df-page"><div class="df-grid-2">${renderLoadingState({
      title: t("loading.syncTitle"),
      hint: t("loading.hint"),
      iconName: "sync",
      variant: "card",
      rows: 3,
    })}${renderLoadingState({
      title: t("sync.archiveTitle"),
      hint: t("loading.hint"),
      iconName: "archive",
      variant: "card",
      rows: 3,
    })}</div></div>`;
    if (!state.loading) void loadSyncData();
    return;
  }

  if (opts.isPoll && state.loaded && !state.loading) {
    return;
  }

  const cfg = state.configMeta;
  const history = Array.isArray(cfg?.history)
    ? cfg.history.filter((h) => h && typeof h === "object")
    : [];
  const snapshots = Array.isArray(state.archives) ? state.archives : [];

  container.innerHTML = `
    <div class="df-page">
      <div class="df-grid-2">
        <div class="df-card df-card-tight df-enter-card">
          <div class="df-card-header">
            <div class="df-card-title">
              <span class="df-card-icon df-tone-accent">${icon("sync")}</span>
              <span>${esc(t("sync.configTitle"))}</span>
            </div>
            <button type="button" class="df-btn df-btn-ghost df-btn-sm df-btn-icon ${state.loading ? "is-refreshing" : ""}" id="sy-reload" aria-label="${esc(t("common.refresh"))}" title="${esc(t("common.refresh"))}" ${state.loading ? "disabled" : ""}>
              ${icon("refresh")}
            </button>
          </div>
          ${
            state.configError
              ? renderErrorBanner({
                  message: `${t("sync.configLoadFailed")}: ${formatCapturedError(state.configError)}`,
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
                    <span class="df-pill df-pill-green">${icon("shieldCheck")}<span>${esc(t("sync.encryptedBadge"))}</span></span>
                    <span class="muted" style="font-size:12px">
                      ${esc(t("sync.updatedPrefix"))} ${esc(formatRelativeTime(cfg.updatedAt, locale))} (${esc(formatTime(cfg.updatedAt))})
                    </span>
                  </div>
                  ${
                    cfg.summary
                      ? `<div style="display:flex;flex-wrap:wrap;gap:6px">
                          ${Object.entries(cfg.summary)
                            .map(([k, v]) => {
                              const label = formatConfigSummaryKey(k);
                              const valStr =
                                k === "extensionVersion" && v && !String(v).startsWith("v")
                                  ? `v${v}`
                                  : String(v);
                              return `<span class="df-pill" title="${esc(`${k}: ${v}`)}">${esc(label)}: <span class="mono">${esc(valStr)}</span></span>`;
                            })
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
                  history.length > 0
                    ? `<p class="df-flow-note" style="margin:0;padding:8px 16px;border-bottom:1px solid var(--border);font-size:12px">${esc(t("sync.historyRestoreHint"))}</p>`
                    : ""
                }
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
                              <button type="button" class="df-btn df-btn-ghost-danger df-btn-sm df-btn-icon" data-del-cs="${esc(h.id)}" aria-label="${esc(`${t("common.delete")} ${h.id}`)}" title="${esc(t("common.delete"))}">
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

        <div class="df-card df-card-tight df-enter-card" style="--stagger:1">
          <div class="df-card-header">
            <div class="df-card-title">
              <span class="df-card-icon df-tone-blue">${icon("archive")}</span>
              <span>${esc(t("sync.archiveTitle"))}</span>
              <span class="df-nav-badge">${snapshots.length}</span>
              ${state.cursors.length ? '<button class="df-btn df-btn-sm" id="sy-prev">' + esc(t("page.prev")) + "</button>" : ""}
              ${state.nextCursor ? '<button class="df-btn df-btn-sm" id="sy-next">' + esc(t("page.next")) + "</button>" : ""}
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
                  message: `${t("sync.archiveLoadFailed")}: ${formatCapturedError(state.archiveError)}`,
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
                        <button type="button" class="df-btn df-btn-ghost-danger df-btn-sm df-btn-icon" data-del-arch="${esc(s.id)}" aria-label="${esc(`${t("common.delete")} ${s.id}`)}" title="${esc(t("common.delete"))}">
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
    void loadSyncData(undefined, { force: true });
  };

  container.querySelector("#sy-reload")?.addEventListener("click", triggerReload);
  container.querySelector("#sy-retry-config")?.addEventListener("click", triggerReload);
  container.querySelector("#sy-retry-archive")?.addEventListener("click", triggerReload);

  const restoreFocusAfterDelete = (selector, prevIdx, fallbackSel) => {
    const live = state.lastContainer;
    if (!live?.isConnected || live.dataset.view !== "sync") return;
    const btns = Array.from(live.querySelectorAll(selector));
    if (btns.length > 0) {
      btns[Math.min(prevIdx, btns.length - 1)]?.focus();
    } else {
      live.querySelector(fallbackSel)?.focus();
    }
  };

  container
    .querySelector("#sy-prev")
    ?.addEventListener("click", () =>
      loadSyncData(rerender, { cursors: state.cursors.slice(0, -1) }),
    );
  container
    .querySelector("#sy-next")
    ?.addEventListener("click", () =>
      loadSyncData(rerender, { cursors: [...state.cursors, state.nextCursor] }),
    );
  const csBtns = Array.from(container.querySelectorAll("[data-del-cs]"));
  csBtns.forEach((btn, idx) => {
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
        state.configMeta = null;
        showToast(t("sync.toastConfigDeleted"), "success");
        await loadSyncData(rerender, { force: true });
        restoreFocusAfterDelete("[data-del-cs]", idx, "#sy-reload");
      } catch (err) {
        if (btn.isConnected) setButtonBusy(btn, false);
        if (err?.status === 401) return;
        showToast(err.message || t("error.deleteFailed"), "error");
      }
    });
  });

  const archBtns = Array.from(container.querySelectorAll("[data-del-arch]"));
  archBtns.forEach((btn, idx) => {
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
        state.archives = state.archives.filter((item) => item.id !== id);
        if (!state.archives.length) state.cursors.pop();
        showToast(t("sync.toastArchiveDeleted"), "success");
        await loadSyncData(rerender, { force: true });
        restoreFocusAfterDelete("[data-del-arch]", idx, "#sy-reload");
      } catch (err) {
        if (btn.isConnected) setButtonBusy(btn, false);
        if (err?.status === 401) return;
        showToast(err.message || t("error.deleteFailed"), "error");
      }
    });
  });
}
