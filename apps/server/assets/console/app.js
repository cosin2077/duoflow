import { api, DOCS_URL, setCsrfToken, setUnauthorizedHandler } from "./api.js";
import { getLocale, setLocale, t } from "./i18n.js";
import { esc, icon, showToast } from "./utils.js";
import { renderOverviewView } from "./view-overview.js";
import { closeRemoteStream, renderRemoteView, selectRemoteClient } from "./view-remote.js";
import { loadSyncData, renderSyncView } from "./view-sync.js";
import { renderTrajectoriesView, selectTrajectoryId } from "./view-trajectories.js";

const appEl = document.getElementById("app");
const logoHref = document.querySelector('link[rel="icon"]')?.getAttribute("href") || "";

const store = {
  auth: null, // null | { authenticated, authRequired, multiUser, user, serverVersion, supportsPassword, supportsToken }
  loginMode: "password",
  loginError: "",
  loginBusy: false,
  view: "overview", // overview | remote | trajectories | sync
  navOpen: false,
  theme: localStorage.getItem("df.console.theme") || "dark",
  cmdOpen: false,
  cmdQuery: "",
  cmdIndex: 0,
  overview: null,
  clients: [],
  trajectories: [],
  refreshing: false,
};

let pollTimer = null;

function applyTheme(theme) {
  store.theme = theme === "light" ? "light" : "dark";
  document.documentElement.setAttribute("data-theme", store.theme);
  localStorage.setItem("df.console.theme", store.theme);
}

applyTheme(store.theme);
document.documentElement.lang = getLocale();

function stopPolling() {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

function startPolling() {
  stopPolling();
  pollTimer = setInterval(() => {
    if (document.visibilityState === "visible" && store.auth?.authenticated) {
      void refreshLiveData(false);
    }
  }, 6000);
}

async function refreshLiveData(showSpinner = true) {
  if (!store.auth?.authenticated) return;
  if (showSpinner) {
    store.refreshing = true;
    renderCurrentViewOnly();
  }
  try {
    const [overview, clientsRes, trajRes] = await Promise.all([
      api.overview(),
      api.listClients(),
      api.listTrajectories({ limit: 200 }),
    ]);
    store.overview = overview;
    store.clients = clientsRes.clients || [];
    store.trajectories = trajRes.items || [];
  } catch (err) {
    if (err.status !== 401) {
      showToast(err.message || "Refresh failed", "error");
    }
  } finally {
    store.refreshing = false;
    render();
  }
}

async function reloadTrajectories() {
  try {
    const [overview, trajRes] = await Promise.all([
      api.overview(),
      api.listTrajectories({ limit: 200 }),
    ]);
    store.overview = overview;
    store.trajectories = trajRes.items || [];
    render();
  } catch (err) {
    showToast(err.message || "Reload failed", "error");
  }
}

function navigate(nextView, opts = {}) {
  if (nextView !== "remote" && store.view === "remote") {
    closeRemoteStream();
  }
  store.view = nextView;
  store.navOpen = false;
  if (opts.clientId) selectRemoteClient(opts.clientId);
  if (opts.trajectoryId) selectTrajectoryId(opts.trajectoryId);
  render();
}

setUnauthorizedHandler(() => {
  closeRemoteStream();
  stopPolling();
  setCsrfToken("");
  store.auth = {
    ...(store.auth || {}),
    authenticated: false,
    authRequired: true,
    supportsPassword: true,
    supportsToken: true,
  };
  render();
});

function renderLogin() {
  const auth = store.auth || {};
  if (auth.supportsPassword === false && auth.supportsToken) {
    store.loginMode = "token";
  }
  appEl.innerHTML = `
    <div class="df-login-wrap">
      <form class="df-login-card" id="df-login-form">
        <div class="df-login-brand">
          ${logoHref ? `<img src="${esc(logoHref)}" alt="DuoFlow">` : ""}
          <div>
            <div class="df-login-title">${esc(t("app.title"))}</div>
            <div class="df-login-sub">${esc(t("app.subtitle"))}</div>
          </div>
        </div>
        ${store.loginError ? `<div class="df-alert df-alert-error">${esc(store.loginError)}</div>` : ""}
        <div class="df-segmented">
          <button type="button" class="${store.loginMode === "password" ? "is-active" : ""}" data-login-mode="password">${esc(t("login.passwordTab"))}</button>
          <button type="button" class="${store.loginMode === "token" ? "is-active" : ""}" data-login-mode="token">${esc(t("login.tokenTab"))}</button>
        </div>
        ${
          store.loginMode === "password"
            ? `
          <div class="df-field">
            <label for="df-login-user">${esc(t("login.username"))}</label>
            <input class="df-input" id="df-login-user" name="username" autocomplete="username" required autofocus>
          </div>
          <div class="df-field">
            <label for="df-login-pass">${esc(t("login.password"))}</label>
            <input class="df-input" id="df-login-pass" name="password" type="password" autocomplete="current-password" required>
          </div>`
            : `
          <div class="df-field">
            <label for="df-login-token">${esc(t("login.token"))}</label>
            <input class="df-input mono" id="df-login-token" name="token" type="password" autocomplete="off" required autofocus>
          </div>`
        }
        <button type="submit" class="df-btn df-btn-primary df-btn-block" ${store.loginBusy ? "disabled" : ""}>
          ${esc(store.loginBusy ? t("login.signingIn") : t("login.submit"))}
        </button>
        <div class="muted" style="font-size:11.5px;margin-top:14px;text-align:center">
          ${esc(t("login.hint"))}
        </div>
      </form>
    </div>
  `;

  appEl.querySelectorAll("[data-login-mode]").forEach((btn) => {
    btn.addEventListener("click", () => {
      store.loginMode = btn.getAttribute("data-login-mode");
      store.loginError = "";
      renderLogin();
    });
  });

  appEl.querySelector("#df-login-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const payload =
      store.loginMode === "token"
        ? { mode: "token", token: String(form.get("token") || "").trim() }
        : {
            mode: "password",
            username: String(form.get("username") || "").trim(),
            password: String(form.get("password") || ""),
          };
    store.loginBusy = true;
    store.loginError = "";
    renderLogin();
    try {
      const res = await api.login(payload);
      store.auth = res;
      setCsrfToken(res.csrfToken || "");
      startPolling();
      await refreshLiveData(false);
    } catch (err) {
      store.loginError = err.message || "Authentication failed";
      store.loginBusy = false;
      renderLogin();
    } finally {
      store.loginBusy = false;
    }
  });
}

function viewTitle(view) {
  if (view === "remote") return t("nav.remote");
  if (view === "trajectories") return t("nav.trajectories");
  if (view === "sync") return t("nav.sync");
  return t("nav.overview");
}

function renderCurrentViewOnly() {
  const content = appEl.querySelector("#df-view-root");
  if (!content) return;
  const ctx = {
    overview: store.overview,
    clients: store.clients,
    trajectories: store.trajectories,
    navigate,
    refreshAll: () => refreshLiveData(true),
    reloadTrajectories,
  };
  if (store.view === "overview") renderOverviewView(content, ctx);
  else if (store.view === "remote") renderRemoteView(content, ctx);
  else if (store.view === "trajectories") renderTrajectoriesView(content, ctx);
  else renderSyncView(content, ctx);
}

function renderCommandPalette() {
  if (!store.cmdOpen) return "";
  const items = buildCommandItems();
  const q = store.cmdQuery.trim().toLowerCase();
  const filtered = q
    ? items.filter(
        (item) =>
          item.label.toLowerCase().includes(q) || (item.sub || "").toLowerCase().includes(q),
      )
    : items;
  if (store.cmdIndex >= filtered.length) store.cmdIndex = 0;

  return `
    <div class="df-modal-backdrop" id="df-cmd-backdrop">
      <div class="df-cmd-modal" role="dialog" aria-modal="true" aria-label="Command palette">
        <div class="df-cmd-input-row">
          ${icon("search")}
          <input class="df-cmd-input" id="df-cmd-input" placeholder="${esc(t("cmd.placeholder"))}" value="${esc(store.cmdQuery)}">
          <span class="df-kbd">ESC</span>
        </div>
        <div class="df-cmd-list">
          ${
            filtered.length === 0
              ? `<div class="df-empty" style="padding:24px">${esc(t("cmd.empty"))}</div>`
              : filtered
                  .slice(0, 14)
                  .map(
                    (it, idx) => `
                  <button type="button" class="df-cmd-item ${idx === store.cmdIndex ? "is-active" : ""}" data-cmd-idx="${idx}">
                    <span class="truncate">${esc(it.label)}</span>
                    <span class="muted mono" style="font-size:11px">${esc(it.sub || "")}</span>
                  </button>`,
                  )
                  .join("")
          }
        </div>
      </div>
    </div>
  `;
}

function buildCommandItems() {
  const items = [
    { label: t("nav.overview"), sub: "G O", run: () => navigate("overview") },
    { label: t("nav.remote"), sub: "G R", run: () => navigate("remote") },
    { label: t("nav.trajectories"), sub: "G T", run: () => navigate("trajectories") },
    { label: t("nav.sync"), sub: "G S", run: () => navigate("sync") },
    {
      label: store.theme === "dark" ? "Switch to Light Theme" : "Switch to Dark Theme",
      sub: "Theme",
      run: () => {
        applyTheme(store.theme === "dark" ? "light" : "dark");
        render();
      },
    },
    {
      label: getLocale() === "zh-CN" ? "Switch Language to English" : "切换语言为简体中文",
      sub: "i18n",
      run: () => {
        setLocale(getLocale() === "zh-CN" ? "en" : "zh-CN");
        render();
      },
    },
    { label: t("common.refresh"), sub: "R", run: () => void refreshLiveData(true) },
  ];
  for (const c of store.clients) {
    items.push({
      label: `Client: ${c.clientName || c.clientId}`,
      sub: `${c.tabs?.length ?? 0} tabs`,
      run: () => navigate("remote", { clientId: c.clientId }),
    });
  }
  for (const tr of store.trajectories.slice(0, 12)) {
    items.push({
      label: `Trajectory: ${tr.title || tr.id}`,
      sub: tr.outcome,
      run: () => navigate("trajectories", { trajectoryId: tr.id }),
    });
  }
  return items;
}

function render() {
  if (!store.auth) {
    appEl.innerHTML = `<div class="df-boot"><div class="df-boot-spinner"></div></div>`;
    return;
  }
  if (!store.auth.authenticated) {
    renderLogin();
    return;
  }

  const username = store.auth.user?.username || "admin";
  const serverVersion = store.overview?.server?.version || store.auth.serverVersion || "";
  const onlineCount = store.clients.length;
  const trajCount = store.trajectories.length;
  const trajIssues = store.overview?.trajectories?.issueCount || 0;

  appEl.innerHTML = `
    <div class="df-shell ${store.navOpen ? "is-nav-open" : ""}">
      <aside class="df-sidebar">
        <div class="df-brand-bar">
          <div class="df-brand-left">
            ${logoHref ? `<img src="${esc(logoHref)}" alt="">` : ""}
            <span class="df-brand-name">DuoFlow</span>
            ${serverVersion ? `<span class="df-ver-tag">v${esc(serverVersion)}</span>` : ""}
          </div>
          <span class="df-live-dot" title="Server connected"></span>
        </div>

        <button type="button" class="df-cmd-trigger" id="df-open-cmd">
          <span style="display:flex;align-items:center;gap:6px">${icon("search")} ${esc(t("nav.search"))}</span>
          <span class="df-kbd">⌘K</span>
        </button>

        <nav class="df-nav" aria-label="Primary">
          <div class="df-nav-section">${esc(t("nav.workspace"))}</div>
          <button type="button" class="df-nav-item ${store.view === "overview" ? "is-active" : ""}" data-nav="overview">
            <span class="df-nav-item-left">${icon("overview")} <span>${esc(t("nav.overview"))}</span></span>
          </button>
          <button type="button" class="df-nav-item ${store.view === "remote" ? "is-active" : ""}" data-nav="remote">
            <span class="df-nav-item-left">${icon("remote")} <span>${esc(t("nav.remote"))}</span></span>
            <span class="df-nav-badge ${onlineCount ? "is-live" : ""}">${onlineCount}</span>
          </button>
          <button type="button" class="df-nav-item ${store.view === "trajectories" ? "is-active" : ""}" data-nav="trajectories">
            <span class="df-nav-item-left">${icon("trajectories")} <span>${esc(t("nav.trajectories"))}</span></span>
            <span class="df-nav-badge ${trajIssues ? "is-warn" : ""}">${trajCount}</span>
          </button>
          <button type="button" class="df-nav-item ${store.view === "sync" ? "is-active" : ""}" data-nav="sync">
            <span class="df-nav-item-left">${icon("sync")} <span>${esc(t("nav.sync"))}</span></span>
          </button>

          <div class="df-nav-section">${esc(t("nav.resources"))}</div>
          <a class="df-nav-item" href="${esc(DOCS_URL)}" target="_blank" rel="noopener">
            <span class="df-nav-item-left">${icon("docs")} <span>${esc(t("nav.apiDocs"))}</span></span>
            <span class="muted">↗</span>
          </a>
        </nav>

        <div class="df-sidebar-footer">
          <div class="df-user-row">
            <div class="df-user-pill">
              <div class="df-avatar">${esc(username.slice(0, 1).toUpperCase())}</div>
              <span class="truncate" style="font-weight:500">${esc(username)}</span>
            </div>
            <div class="df-footer-tools">
              <button type="button" class="df-btn df-btn-ghost df-btn-icon" id="df-toggle-theme" title="Toggle theme">
                ${icon(store.theme === "dark" ? "sun" : "moon")}
              </button>
              <button type="button" class="df-btn df-btn-ghost df-btn-sm" id="df-toggle-lang" style="padding:0 6px">
                ${getLocale() === "zh-CN" ? "EN" : "中"}
              </button>
              ${
                store.auth.authRequired
                  ? `<button type="button" class="df-btn df-btn-ghost df-btn-icon" id="df-logout" title="${esc(t("nav.logout"))}">${icon("logout")}</button>`
                  : ""
              }
            </div>
          </div>
        </div>
      </aside>

      <div class="df-main">
        <header class="df-topbar">
          <div class="df-topbar-left">
            <button type="button" class="df-btn df-btn-ghost df-btn-icon" id="df-menu-btn" aria-label="Menu" style="display:none">${icon("menu")}</button>
            <span class="df-page-title">${esc(viewTitle(store.view))}</span>
          </div>
          <div class="df-topbar-right">
            <button type="button" class="df-btn df-btn-sm" id="df-refresh-btn" ${store.refreshing ? "disabled" : ""}>
              ${icon("refresh")} <span>${esc(t("common.refresh"))}</span>
            </button>
          </div>
        </header>
        <div class="df-content" id="df-view-root"></div>
      </div>
    </div>
    ${renderCommandPalette()}
  `;

  if (window.innerWidth <= 960) {
    const menuBtn = appEl.querySelector("#df-menu-btn");
    if (menuBtn) menuBtn.style.display = "inline-flex";
  }

  appEl.querySelectorAll("[data-nav]").forEach((btn) => {
    btn.addEventListener("click", () => navigate(btn.getAttribute("data-nav")));
  });
  appEl.querySelector("#df-menu-btn")?.addEventListener("click", () => {
    store.navOpen = !store.navOpen;
    render();
  });
  appEl.querySelector("#df-open-cmd")?.addEventListener("click", () => {
    store.cmdOpen = true;
    store.cmdQuery = "";
    store.cmdIndex = 0;
    render();
    appEl.querySelector("#df-cmd-input")?.focus();
  });
  appEl.querySelector("#df-refresh-btn")?.addEventListener("click", () => {
    if (store.view === "sync") {
      void loadSyncData(renderCurrentViewOnly);
    }
    void refreshLiveData(true);
  });
  appEl.querySelector("#df-toggle-theme")?.addEventListener("click", () => {
    applyTheme(store.theme === "dark" ? "light" : "dark");
    render();
  });
  appEl.querySelector("#df-toggle-lang")?.addEventListener("click", () => {
    setLocale(getLocale() === "zh-CN" ? "en" : "zh-CN");
    render();
  });
  appEl.querySelector("#df-logout")?.addEventListener("click", async () => {
    closeRemoteStream();
    stopPolling();
    await api.logout().catch(() => {});
    setCsrfToken("");
    store.auth = await api.authMe();
    render();
  });

  if (store.cmdOpen) {
    const items = buildCommandItems();
    const q = store.cmdQuery.trim().toLowerCase();
    const filtered = q
      ? items.filter(
          (item) =>
            item.label.toLowerCase().includes(q) || (item.sub || "").toLowerCase().includes(q),
        )
      : items;
    const backdrop = appEl.querySelector("#df-cmd-backdrop");
    backdrop?.addEventListener("click", (e) => {
      if (e.target === backdrop) {
        store.cmdOpen = false;
        render();
      }
    });
    const input = appEl.querySelector("#df-cmd-input");
    input?.focus();
    input?.setSelectionRange(store.cmdQuery.length, store.cmdQuery.length);
    input?.addEventListener("input", (e) => {
      store.cmdQuery = e.target.value;
      store.cmdIndex = 0;
      render();
    });
    input?.addEventListener("keydown", (e) => {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        store.cmdIndex = Math.min(filtered.length - 1, store.cmdIndex + 1);
        render();
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        store.cmdIndex = Math.max(0, store.cmdIndex - 1);
        render();
      } else if (e.key === "Enter" && filtered[store.cmdIndex]) {
        e.preventDefault();
        store.cmdOpen = false;
        filtered[store.cmdIndex].run();
      }
    });
    appEl.querySelectorAll("[data-cmd-idx]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const idx = Number(btn.getAttribute("data-cmd-idx"));
        store.cmdOpen = false;
        filtered[idx]?.run();
      });
    });
  }

  renderCurrentViewOnly();
}

// Global Linear-style keyboard shortcuts
let lastGAt = 0;
window.addEventListener("keydown", (e) => {
  if (!store.auth?.authenticated) return;
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
    e.preventDefault();
    store.cmdOpen = !store.cmdOpen;
    store.cmdQuery = "";
    store.cmdIndex = 0;
    render();
    return;
  }
  if (e.key === "Escape" && store.cmdOpen) {
    store.cmdOpen = false;
    render();
    return;
  }
  const tag = document.activeElement?.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || store.cmdOpen) return;
  const key = e.key.toLowerCase();
  if (key === "g") {
    lastGAt = Date.now();
    return;
  }
  if (Date.now() - lastGAt < 900) {
    lastGAt = 0;
    if (key === "o") navigate("overview");
    else if (key === "r") navigate("remote");
    else if (key === "t") navigate("trajectories");
    else if (key === "s") navigate("sync");
  }
});

async function boot() {
  try {
    const me = await api.authMe();
    store.auth = me;
    if (me.authenticated) {
      setCsrfToken(me.csrfToken || "");
      startPolling();
      await refreshLiveData(false);
    } else {
      render();
    }
  } catch (err) {
    appEl.innerHTML = `<div class="df-login-wrap"><div class="df-login-card"><div class="df-alert df-alert-error">${esc(err.message || "Failed to connect to DuoFlow Server")}</div></div></div>`;
  }
}

void boot();
