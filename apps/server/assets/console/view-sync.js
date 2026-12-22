import { api, DOCS_URL } from "./api.js";
import { getLocale, t } from "./i18n.js";
import { esc, formatBytes, formatRelativeTime, formatTime, icon, showToast } from "./utils.js";

const state = {
  loaded: false,
  loading: false,
  configSync: null,
  archives: [],
};

export async function loadSyncData(rerender) {
  state.loading = true;
  rerender();
  try {
    const [configSync, archiveRes] = await Promise.all([
      api.getConfigSyncMeta().catch(() => null),
      api.listArchiveSnapshots(50).catch(() => ({ snapshots: [] })),
    ]);
    state.configSync = configSync;
    state.archives = archiveRes?.snapshots || [];
    state.loaded = true;
  } finally {
    state.loading = false;
    rerender();
  }
}

export function renderSyncView(container, _ctx) {
  const locale = getLocale();
  const rerender = () => renderSyncView(container, _ctx);

  if (!state.loaded && !state.loading) {
    void loadSyncData(rerender);
  }

  if (state.loading && !state.loaded) {
    container.innerHTML = `<div class="df-empty"><div class="df-boot-spinner"></div><div>${esc(t("common.loading"))}</div></div>`;
    return;
  }

  const cs = state.configSync;
  const history = cs?.history || [];
  const archives = state.archives || [];

  container.innerHTML = `
    <div class="df-page">
      <div class="df-grid-2" style="align-items:start">
        <div class="df-card df-card-tight">
          <div class="df-card-header">
            <div class="df-card-title"><span>${esc(t("sync.configTitle"))}</span></div>
            <button type="button" class="df-btn df-btn-ghost df-btn-sm" id="sy-reload">${icon("refresh")}</button>
          </div>
          ${
            !cs?.found
              ? `<div class="df-empty"><div class="df-empty-title">${esc(t("sync.configEmpty"))}</div></div>`
              : `<div style="padding:14px 16px;border-bottom:1px solid var(--border)">
                  <div style="display:flex;flex-wrap:wrap;gap:6px;margin-bottom:8px">
                    <span class="df-pill df-pill-green">AES-256-GCM</span>
                    <span class="df-pill mono">${esc(formatBytes(cs.sizeBytes))}</span>
                    ${cs.summary?.deviceName ? `<span class="df-pill">${esc(cs.summary.deviceName)}</span>` : ""}
                    ${cs.summary?.extensionVersion ? `<span class="df-pill mono">v${esc(cs.summary.extensionVersion)}</span>` : ""}
                  </div>
                  <div class="df-row-meta">
                    <span>Providers: ${cs.summary?.providerCount ?? 0}</span>
                    <span>Memories: ${cs.summary?.memoryCount ?? 0}</span>
                    <span>Skills: ${cs.summary?.skillGuideCount ?? 0}</span>
                    <span>Hooks: ${cs.summary?.hookCount ?? 0}</span>
                    <span>Updated: ${esc(formatTime(cs.updatedAt))}</span>
                  </div>
                </div>`
          }
          ${
            history.length > 0
              ? `<div class="df-nav-section" style="padding:10px 14px 4px">${esc(t("sync.historyTitle"))} (${history.length})</div>
                <div class="df-list">
                  ${history
                    .map(
                      (h) => `
                    <div class="df-row">
                      <div class="df-row-main">
                        <div class="df-row-title mono">${esc(h.id)}</div>
                        <div class="df-row-meta">
                          <span>${esc(formatBytes(h.sizeBytes))}</span>
                          ${h.summary?.deviceName ? `<span>${esc(h.summary.deviceName)}</span>` : ""}
                          <span>${esc(formatRelativeTime(h.updatedAt, locale))}</span>
                        </div>
                      </div>
                      <button type="button" class="df-btn df-btn-sm df-btn-danger" data-del-cs="${esc(h.id)}">${icon("trash")}</button>
                    </div>`,
                    )
                    .join("")}
                </div>`
              : ""
          }
        </div>

        <div class="df-card df-card-tight">
          <div class="df-card-header">
            <div class="df-card-title"><span>${esc(t("sync.archiveTitle"))}</span><span class="df-nav-badge">${archives.length}</span></div>
            <a class="df-btn df-btn-ghost df-btn-sm" href="${esc(DOCS_URL)}" target="_blank" rel="noopener">${icon("docs")} ${esc(t("nav.apiDocs"))} ↗</a>
          </div>
          ${
            archives.length === 0
              ? `<div class="df-empty"><div class="df-empty-title">${esc(t("sync.archiveEmpty"))}</div></div>`
              : `<div class="df-list">
                  ${archives
                    .map(
                      (snap) => `
                    <div class="df-row">
                      <div class="df-row-main">
                        <div class="df-row-title mono">${esc(snap.id)}</div>
                        <div class="df-row-meta">
                          ${snap.siteCount !== undefined ? `<span>${snap.siteCount} sites</span>` : ""}
                          ${snap.sizeBytes !== undefined ? `<span>${esc(formatBytes(snap.sizeBytes))}</span>` : ""}
                          <span>${esc(formatRelativeTime(snap.createdAt, locale))}</span>
                        </div>
                      </div>
                      <button type="button" class="df-btn df-btn-sm df-btn-danger" data-del-arch="${esc(snap.id)}">${icon("trash")}</button>
                    </div>`,
                    )
                    .join("")}
                </div>`
          }
        </div>
      </div>
    </div>
  `;

  container
    .querySelector("#sy-reload")
    ?.addEventListener("click", () => void loadSyncData(rerender));
  container.querySelectorAll("[data-del-cs]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const ver = btn.getAttribute("data-del-cs");
      if (!window.confirm(t("common.confirmDelete"))) return;
      try {
        await api.deleteConfigSyncVersion(ver);
        showToast("Config snapshot deleted", "success");
        void loadSyncData(rerender);
      } catch (err) {
        showToast(err.message || "Delete failed", "error");
      }
    });
  });
  container.querySelectorAll("[data-del-arch]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.getAttribute("data-del-arch");
      if (!window.confirm(t("common.confirmDelete"))) return;
      try {
        await api.deleteArchiveSnapshot(id);
        showToast("Archive deleted", "success");
        void loadSyncData(rerender);
      } catch (err) {
        showToast(err.message || "Delete failed", "error");
      }
    });
  });
}
