import { api, DOCS_URL, setCsrfToken, setUnauthorizedHandler } from "./api.js";
import { formatOutcomeLabel, formatTabCount, getLocale, setLocale, t } from "./i18n.js";
import {
  bindModalFocusTrap,
  esc,
  formatRelativeTime,
  IS_MAC,
  icon,
  prefersReducedMotion,
  renderErrorBanner,
  setButtonBusy,
  showToast,
} from "./utils.js";
import { renderOverviewView } from "./view-overview.js";
import {
  closeRemoteStream,
  getSelectedRemoteClientId,
  renderRemoteView,
  selectRemoteClient,
} from "./view-remote.js";
import { loadSyncData, renderSyncView } from "./view-sync.js";
import {
  focusTrajectorySearch,
  getSelectedTrajectoryId,
  getTrajectoryFilters,
  renderTrajectoriesView,
  selectTrajectoryId,
  setTrajectoryFilters,
  stepTrajectorySelection,
} from "./view-trajectories.js";

const appEl = document.getElementById("app");
const logoHref = document.querySelector('link[rel="icon"]')?.getAttribute("href") || "";
const CMD_SHORTCUT_LABEL = IS_MAC ? "⌘K" : "Ctrl K";

const store = {
  auth: null,
  loginMode: "password",
  loginUsername: "",
  loginReveal: false,
  loginError: "",
  loginBusy: false,
  view: "overview",
  navOpen: false,
  theme: localStorage.getItem("df.console.theme") || "dark",
  cmdOpen: false,
  cmdQuery: "",
  cmdIndex: 0,
  shortcutsOpen: false,
  overview: null,
  clients: [],
  trajectories: [],
  refreshing: false,
  lastDataSignature: "",
  lastSyncedAt: 0,
  pollError: "",
};

let pollTimer = null;
let syncLabelTimer = null;
let shellMounted = false;
let loginMounted = false;
let lastFocusedBeforeCmd = null;
let cmdSessionId = 0;
let shortcutsSessionId = 0;
let untrapCmd = null;
let themeTransitionTimer = null;
let chordTimer = null;
let drawerCleanupTimer = null;
let loginFieldsAnim = null;

const mobileDrawerMq = window.matchMedia?.("(max-width: 960px)");
mobileDrawerMq?.addEventListener?.("change", (e) => {
  if (!e.matches) {
    if (store.navOpen) setNavOpen(false);
    const mainEl = document.getElementById("df-main");
    if (mainEl) mainEl.inert = false;
  }
});

let resizeRaf = null;
window.addEventListener("resize", () => {
  if (resizeRaf) return;
  resizeRaf = requestAnimationFrame(() => {
    resizeRaf = null;
    if (shellMounted) {
      positionNavIndicator(false);
      if (window.innerWidth > 960) {
        const mainEl = document.getElementById("df-main");
        if (mainEl) mainEl.inert = false;
      }
    }
  });
});

function applyTheme(theme, animate = false) {
  store.theme = theme === "light" ? "light" : "dark";
  if (animate && !prefersReducedMotion()) {
    document.documentElement.classList.add("is-theme-transitioning");
    clearTimeout(themeTransitionTimer);
    themeTransitionTimer = setTimeout(() => {
      document.documentElement.classList.remove("is-theme-transitioning");
    }, 200);
  }
  document.documentElement.setAttribute("data-theme", store.theme);
  localStorage.setItem("df.console.theme", store.theme);
  syncThemeButtons();
}

function syncThemeButtons() {
  const iconHtml = store.theme === "dark" ? icon("sun") : icon("moon");
  const label = store.theme === "dark" ? t("theme.light") : t("theme.dark");
  document.querySelectorAll("[data-theme-toggle]").forEach((btn) => {
    const labelSpan = btn.querySelector("[data-theme-label]");
    const iconSpan = btn.querySelector("[data-theme-icon]");
    if (iconSpan) iconSpan.innerHTML = iconHtml;
    if (labelSpan) labelSpan.textContent = label;
  });
}

applyTheme(store.theme, false);
document.documentElement.lang = getLocale();

/* ==================== URL Hash Routing & Filter Sync ==================== */
function parseHashRoute() {
  const raw = (window.location.hash || "").replace(/^#\/?/, "");
  if (!raw) return { view: "overview", recognized: true };
  const [pathPart, queryPart = ""] = raw.split("?");
  const parts = pathPart.split("/").filter(Boolean);
  const first = parts[0];
  const params = new URLSearchParams(queryPart);

  if (first === "overview") return { view: "overview", recognized: true };
  if (first === "remote") {
    return {
      view: "remote",
      recognized: true,
      clientId: parts[1] ? decodeURIComponent(parts[1]) : null,
    };
  }
  if (first === "trajectories") {
    return {
      view: "trajectories",
      recognized: true,
      trajectoryId: parts[1] ? decodeURIComponent(parts[1]) : null,
      filters: {
        search: params.get("q") || "",
        outcome: params.get("outcome") || "all",
        issuesOnly: params.get("issues") === "1",
        signal: params.get("signal") || "",
      },
    };
  }
  if (first === "sync") return { view: "sync", recognized: true };
  return { view: "overview", recognized: false };
}

function syncHashFromState(replace = false) {
  let nextHash = "#/overview";
  if (store.view === "remote") {
    const cid = getSelectedRemoteClientId();
    nextHash = cid ? `#/remote/${encodeURIComponent(cid)}` : "#/remote";
  } else if (store.view === "trajectories") {
    const tid = getSelectedTrajectoryId();
    const base = tid ? `#/trajectories/${encodeURIComponent(tid)}` : "#/trajectories";
    const f = getTrajectoryFilters();
    const qs = new URLSearchParams();
    if (f.search.trim()) qs.set("q", f.search.trim());
    if (f.outcome && f.outcome !== "all") qs.set("outcome", f.outcome);
    if (f.issuesOnly) qs.set("issues", "1");
    if (f.signal) qs.set("signal", f.signal);
    const qstr = qs.toString();
    nextHash = qstr ? `${base}?${qstr}` : base;
  } else if (store.view === "sync") {
    nextHash = "#/sync";
  }
  if (window.location.hash === nextHash) return;
  if (replace) {
    history.replaceState(null, "", nextHash);
  } else {
    history.pushState(null, "", nextHash);
  }
}

window.addEventListener("hashchange", () => {
  if (!store.auth?.authenticated) return;
  const route = parseHashRoute();
  if (route.clientId) selectRemoteClient(route.clientId);
  if (route.view === "trajectories") {
    selectTrajectoryId(route.trajectoryId || null);
    if (route.filters) setTrajectoryFilters(route.filters);
  }
  navigate(route.view, { fromHash: true });
  if (!route.recognized) syncHashFromState(true);
});

/* ==================== Polling & Data ==================== */
function stopPolling() {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
  if (syncLabelTimer) {
    clearInterval(syncLabelTimer);
    syncLabelTimer = null;
  }
}

function startPolling() {
  stopPolling();
  pollTimer = setInterval(() => {
    if (document.visibilityState === "visible" && store.auth?.authenticated && !store.refreshing) {
      void refreshLiveData(false);
    }
  }, 6000);
  syncLabelTimer = setInterval(() => {
    if (shellMounted && store.lastSyncedAt && !store.pollError) {
      patchSyncFreshness();
    }
  }, 5000);
}

function setRefreshingState(active) {
  store.refreshing = active;
  const btn = document.getElementById("df-refresh-btn");
  if (btn) {
    btn.disabled = active;
    btn.classList.toggle("is-refreshing", active);
  }
}

function computeDataSignature(overview, clients, trajectories) {
  try {
    return JSON.stringify({
      r: overview?.remote,
      t: overview?.trajectories,
      s: overview?.storage?.usageBytes,
      cs: overview?.configSync?.updatedAt,
      ar: overview?.archives?.count,
      c: (clients || []).map((c) => [c.clientId, c.updatedAt, (c.tabs || []).length]),
      tr: (trajectories || []).map((it) => [it.id, it.receivedAt, it.outcome, it.hasIssues]),
    });
  } catch {
    return String(Date.now());
  }
}

async function refreshLiveData(manual = true) {
  if (!store.auth?.authenticated) return;
  const startedAt = Date.now();
  if (manual) setRefreshingState(true);
  try {
    const [overview, clientsRes, trajRes] = await Promise.all([
      api.overview(),
      api.listClients(),
      api.listTrajectories({ limit: 200 }),
    ]);
    const clients = clientsRes.clients || [];
    const trajectories = trajRes.items || [];
    const nextSig = computeDataSignature(overview, clients, trajectories);
    const changed = nextSig !== store.lastDataSignature;

    store.overview = overview;
    store.clients = clients;
    store.trajectories = trajectories;
    store.lastDataSignature = nextSig;
    store.lastSyncedAt = Date.now();
    store.pollError = "";

    if (!shellMounted) {
      mountShell();
    } else {
      patchShellBadges();
      patchSyncFreshness();
      if (manual || changed) {
        renderCurrentView({ isPoll: !manual, animate: false });
      }
    }
  } catch (err) {
    if (err.status !== 401) {
      store.pollError = err.message || t("common.syncPaused");
      if (!shellMounted) {
        // Never deadlock on boot spinner (e.g. 429/500): mount shell with retryable error indicator
        mountShell();
      }
      patchSyncFreshness();
      if (manual) showToast(err.message || "Refresh failed", "error");
    }
  } finally {
    if (manual) {
      const elapsed = Date.now() - startedAt;
      if (elapsed < 480) {
        await new Promise((r) => setTimeout(r, 480 - elapsed));
      }
      setRefreshingState(false);
    }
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
    store.lastDataSignature = computeDataSignature(
      store.overview,
      store.clients,
      store.trajectories,
    );
    store.lastSyncedAt = Date.now();
    patchShellBadges();
    patchSyncFreshness();
    renderCurrentView({ isPoll: false, animate: false });
  } catch (err) {
    showToast(err.message || "Reload failed", "error");
  }
}

function setNavOpen(open) {
  const next = Boolean(open);
  if (store.navOpen === next) return;
  store.navOpen = next;
  const sidebar = document.getElementById("df-sidebar");
  const backdrop = document.getElementById("df-nav-backdrop");
  const menuBtn = document.getElementById("df-menu-btn");
  const mainEl = document.getElementById("df-main");

  if (sidebar) {
    clearTimeout(drawerCleanupTimer);
    sidebar.classList.add("is-drawer-animating");
    sidebar.classList.toggle("is-open", next);
    const cleanup = () => {
      clearTimeout(drawerCleanupTimer);
      sidebar.classList.remove("is-drawer-animating");
    };
    const onEnd = (e) => {
      if (e.target === sidebar && e.propertyName === "transform") {
        sidebar.removeEventListener("transitionend", onEnd);
        cleanup();
      }
    };
    sidebar.addEventListener("transitionend", onEnd);
    drawerCleanupTimer = setTimeout(() => {
      sidebar.removeEventListener("transitionend", onEnd);
      cleanup();
    }, 280);
  }
  backdrop?.classList.toggle("is-open", next);
  menuBtn?.setAttribute("aria-expanded", String(next));
  if (mainEl) mainEl.inert = next && window.innerWidth <= 960;

  if (next) {
    requestAnimationFrame(() => {
      document.getElementById("df-drawer-close")?.focus();
    });
  } else if (menuBtn && window.innerWidth <= 960) {
    menuBtn.focus();
  }
}

function navigate(nextView, opts = {}) {
  const viewChanged = store.view !== nextView;
  if (nextView !== "remote" && store.view === "remote") {
    closeRemoteStream();
  }
  store.view = nextView;
  setNavOpen(false);

  if (opts.clientId) selectRemoteClient(opts.clientId);
  if (opts.trajectoryId) selectTrajectoryId(opts.trajectoryId);
  if (opts.issuesOnly) setTrajectoryFilters({ issuesOnly: true, outcome: "all" });
  if (opts.resetIssues) setTrajectoryFilters({ issuesOnly: false });

  if (!opts.fromHash) syncHashFromState(false);
  if (!shellMounted) {
    mountShell();
    return;
  }
  patchShellNavState(viewChanged);
  renderCurrentView({ isPoll: false, animate: viewChanged });
}

/* ==================== Login Gate (Persistent Card + Smooth Height) ==================== */
function renderLogin(focusTarget = null) {
  shellMounted = false;
  if (!loginMounted || !appEl.querySelector("#df-login-card")) {
    mountLoginShell();
  }
  updateLoginFields(focusTarget, false);
}

function mountLoginShell() {
  loginMounted = true;
  const auth = store.auth || {};
  const supportsPassword = auth.supportsPassword !== false;
  const supportsToken = auth.supportsToken !== false;
  if (!supportsPassword && supportsToken) store.loginMode = "token";

  appEl.innerHTML = `
    <div class="df-login-wrap">
      <div class="df-login-utils">
        <button type="button" class="df-btn df-btn-ghost df-btn-sm" id="df-login-theme" data-theme-toggle aria-label="${esc(t("nav.toggleTheme"))}" title="${esc(t("nav.toggleTheme"))}">
          <span data-theme-icon>${store.theme === "dark" ? icon("sun") : icon("moon")}</span>
          <span data-theme-label>${esc(store.theme === "dark" ? t("theme.light") : t("theme.dark"))}</span>
        </button>
        <button type="button" class="df-btn df-btn-ghost df-btn-sm" id="df-login-lang" aria-label="${esc(t("nav.toggleLang"))}" title="${esc(t("nav.toggleLang"))}">
          ${icon("globe")}
          <span>${getLocale() === "zh-CN" ? "EN" : "中文"}</span>
        </button>
      </div>

      <form class="df-login-card is-entering" id="df-login-card" novalidate>
        <div class="df-login-head">
          ${logoHref ? `<img class="df-login-logo" src="${esc(logoHref)}" alt="DuoFlow">` : ""}
          <div>
            <h1 class="df-login-title">${esc(t("app.title"))}</h1>
            <p class="df-login-sub">${esc(t("app.subtitle"))}</p>
          </div>
        </div>

        ${
          supportsPassword && supportsToken
            ? `<div class="df-segmented" id="df-login-segmented" data-mode="${esc(store.loginMode)}">
                <div class="df-segmented-thumb"></div>
                <button type="button" class="${store.loginMode === "password" ? "is-active" : ""}" data-login-mode="password">${esc(t("login.passwordTab"))}</button>
                <button type="button" class="${store.loginMode === "token" ? "is-active" : ""}" data-login-mode="token">${esc(t("login.tokenTab"))}</button>
              </div>`
            : ""
        }

        <div class="df-collapse" id="df-login-error-wrap">
          <div class="df-collapse-inner" id="df-login-error-slot"></div>
        </div>
        <div class="df-login-fields-wrap" id="df-login-fields"></div>

        <button type="submit" class="df-btn df-btn-primary df-btn-block" id="df-login-submit" style="margin-top:6px">
          ${esc(t("login.submit"))}
        </button>
        <div class="muted" style="font-size:11.5px;margin-top:14px;text-align:center">
          ${esc(t("login.hint"))}
        </div>
      </form>
    </div>
  `;

  const cardEl = appEl.querySelector("#df-login-card");
  cardEl?.addEventListener(
    "animationend",
    () => {
      cardEl.classList.remove("is-entering");
    },
    { once: true },
  );

  appEl.querySelector("#df-login-theme")?.addEventListener("click", () => {
    applyTheme(store.theme === "dark" ? "light" : "dark", true);
  });

  appEl.querySelector("#df-login-lang")?.addEventListener("click", () => {
    setLocale(getLocale() === "zh-CN" ? "en" : "zh-CN");
    loginMounted = false;
    renderLogin("auto");
  });

  appEl.querySelectorAll("[data-login-mode]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const nextMode = btn.getAttribute("data-login-mode");
      if (store.loginMode === nextMode) return;
      store.loginMode = nextMode;
      store.loginError = "";
      store.loginReveal = false;
      updateLoginFields("auto", true);
    });
  });

  cardEl?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    let payload;
    if (store.loginMode === "token") {
      const tokenVal = String(form.get("token") || "").trim();
      if (!tokenVal) {
        triggerLoginError(t("login.emptyToken"), "token");
        return;
      }
      payload = { mode: "token", token: tokenVal };
    } else {
      const usernameVal = String(form.get("username") || "").trim();
      const passwordVal = String(form.get("password") || "");
      store.loginUsername = usernameVal;
      if (!usernameVal || !passwordVal.trim()) {
        triggerLoginError(t("login.emptyCreds"), usernameVal ? "password" : "username");
        return;
      }
      payload = { mode: "password", username: usernameVal, password: passwordVal };
    }

    store.loginBusy = true;
    store.loginError = "";
    updateLoginSubmitState();
    try {
      const res = await api.login(payload);
      store.auth = res;
      store.loginBusy = false;
      loginMounted = false;
      setCsrfToken(res.csrfToken || "");
      const initialRoute = parseHashRoute();
      store.view = initialRoute.view;
      if (initialRoute.clientId) selectRemoteClient(initialRoute.clientId);
      if (initialRoute.view === "trajectories") {
        selectTrajectoryId(initialRoute.trajectoryId || null);
        if (initialRoute.filters) setTrajectoryFilters(initialRoute.filters);
      }
      syncHashFromState(true);
      startPolling();
      await refreshLiveData(false);
    } catch (err) {
      store.loginBusy = false;
      triggerLoginError(
        err.message || "Authentication failed",
        store.loginMode === "token" ? "token" : "password",
      );
    }
  });
}

function triggerLoginError(message, focusField) {
  store.loginError = message;
  // Preserve typed password & eye-reveal state — do NOT wipe inputs!
  updateLoginSubmitState();
  const card = appEl.querySelector("#df-login-card");
  if (card) {
    card.classList.remove("is-entering", "is-shaking");
    void card.offsetWidth;
    card.classList.add("is-shaking");
    card.addEventListener(
      "animationend",
      () => {
        card.classList.remove("is-shaking");
      },
      { once: true },
    );
  }
  const target =
    focusField === "username"
      ? appEl.querySelector("#df-login-user")
      : focusField === "token"
        ? appEl.querySelector("#df-login-token")
        : appEl.querySelector("#df-login-pass");
  if (target) {
    target.focus();
    target.select();
  }
}

function updateLoginSubmitState() {
  const submitBtn = appEl.querySelector("#df-login-submit");
  if (submitBtn) {
    submitBtn.disabled = store.loginBusy;
    submitBtn.innerHTML = store.loginBusy
      ? `<span class="df-inline-spinner" aria-hidden="true"></span><span>${esc(t("login.signingIn"))}</span>`
      : esc(t("login.submit"));
  }
  const errWrap = appEl.querySelector("#df-login-error-wrap");
  const errSlot = appEl.querySelector("#df-login-error-slot");
  if (errSlot && errWrap) {
    if (store.loginError) {
      errSlot.innerHTML = `<div class="df-alert df-alert-error" role="alert">${icon("alert")}<span>${esc(store.loginError)}</span></div>`;
      errWrap.classList.add("is-open");
    } else {
      errWrap.classList.remove("is-open");
    }
  }
}

function updateLoginFields(focusTarget = null, animateHeight = false) {
  const seg = appEl.querySelector("#df-login-segmented");
  if (seg) {
    seg.setAttribute("data-mode", store.loginMode);
    seg.querySelectorAll("[data-login-mode]").forEach((btn) => {
      btn.classList.toggle("is-active", btn.getAttribute("data-login-mode") === store.loginMode);
    });
  }

  updateLoginSubmitState();

  const fieldsEl = appEl.querySelector("#df-login-fields");
  if (!fieldsEl) return;

  const prevHeight = animateHeight && !prefersReducedMotion() ? fieldsEl.offsetHeight : 0;
  const secretType = store.loginReveal ? "text" : "password";
  const revealLabel = store.loginReveal ? t("login.hideSecret") : t("login.showSecret");

  fieldsEl.innerHTML =
    store.loginMode === "password"
      ? `
        <div class="df-field">
          <label for="df-login-user">${esc(t("login.username"))}</label>
          <input class="df-input" id="df-login-user" name="username" autocomplete="username" placeholder="${esc(t("login.usernamePlaceholder"))}" value="${esc(store.loginUsername)}" required>
        </div>
        <div class="df-field">
          <label for="df-login-pass">${esc(t("login.password"))}</label>
          <div class="df-input-wrap">
            <input class="df-input" id="df-login-pass" name="password" type="${secretType}" autocomplete="current-password" placeholder="${esc(t("login.passwordPlaceholder"))}" required>
            <button type="button" class="df-input-eye" id="df-toggle-secret" aria-label="${esc(revealLabel)}" title="${esc(revealLabel)}">
              ${store.loginReveal ? icon("eyeOff") : icon("eye")}
            </button>
          </div>
        </div>`
      : `
        <div class="df-field">
          <label for="df-login-token">${esc(t("login.token"))}</label>
          <div class="df-input-wrap">
            <input class="df-input mono" id="df-login-token" name="token" type="${secretType}" autocomplete="off" placeholder="${esc(t("login.tokenPlaceholder"))}" required>
            <button type="button" class="df-input-eye" id="df-toggle-secret" aria-label="${esc(revealLabel)}" title="${esc(revealLabel)}">
              ${store.loginReveal ? icon("eyeOff") : icon("eye")}
            </button>
          </div>
        </div>`;

  if (prevHeight > 0 && typeof fieldsEl.animate === "function") {
    if (loginFieldsAnim) {
      loginFieldsAnim.cancel();
      loginFieldsAnim = null;
    }
    const nextHeight = fieldsEl.offsetHeight;
    fieldsEl.style.overflow = "hidden";
    const anim = fieldsEl.animate(
      [
        { height: `${prevHeight}px`, opacity: 0.65 },
        { height: `${nextHeight}px`, opacity: 1 },
      ],
      { duration: 180, easing: "cubic-bezier(0.16, 1, 0.3, 1)" },
    );
    loginFieldsAnim = anim;
    anim.onfinish = () => {
      if (loginFieldsAnim !== anim) return;
      loginFieldsAnim = null;
      fieldsEl.style.overflow = "";
    };
  }

  fieldsEl.querySelector("#df-login-user")?.addEventListener("input", (e) => {
    store.loginUsername = e.target.value;
  });

  fieldsEl.querySelector("#df-toggle-secret")?.addEventListener("click", () => {
    store.loginReveal = !store.loginReveal;
    const input =
      fieldsEl.querySelector("#df-login-pass") || fieldsEl.querySelector("#df-login-token");
    const btn = fieldsEl.querySelector("#df-toggle-secret");
    if (input) input.type = store.loginReveal ? "text" : "password";
    if (btn) {
      btn.innerHTML = store.loginReveal ? icon("eyeOff") : icon("eye");
      const nextLabel = store.loginReveal ? t("login.hideSecret") : t("login.showSecret");
      btn.setAttribute("aria-label", nextLabel);
      btn.setAttribute("title", nextLabel);
    }
    input?.focus();
  });

  if (focusTarget === "username") {
    fieldsEl.querySelector("#df-login-user")?.focus();
  } else if (focusTarget === "password") {
    fieldsEl.querySelector("#df-login-pass")?.focus();
  } else if (focusTarget === "token") {
    fieldsEl.querySelector("#df-login-token")?.focus();
  } else if (focusTarget === "auto") {
    const el =
      store.loginMode === "token"
        ? fieldsEl.querySelector("#df-login-token")
        : store.loginUsername
          ? fieldsEl.querySelector("#df-login-pass")
          : fieldsEl.querySelector("#df-login-user");
    el?.focus();
  }
}

/* ==================== Persistent Authenticated Shell ==================== */
function viewTitle(view) {
  if (view === "remote") return t("nav.remote");
  if (view === "trajectories") return t("nav.trajectories");
  if (view === "sync") return t("nav.sync");
  return t("nav.overview");
}

function positionNavIndicator(animate = true) {
  const nav = document.getElementById("df-nav");
  const indicator = document.getElementById("df-nav-indicator");
  const active = nav?.querySelector(".df-nav-item.is-active");
  if (!nav || !indicator || !active) return;
  const top = active.offsetTop + 6;
  const height = Math.max(12, active.offsetHeight - 12);
  if (!animate || prefersReducedMotion()) {
    indicator.style.transition = "none";
  } else {
    indicator.style.transition = "";
  }
  indicator.style.opacity = "1";
  indicator.style.height = `${height}px`;
  indicator.style.transform = `translateY(${top}px)`;
  if (!animate) {
    void indicator.offsetWidth;
    indicator.style.transition = "";
  }
}

function mountShell() {
  loginMounted = false;
  shellMounted = true;
  const user = store.auth?.user || { username: "admin" };
  const initial = (user.username || "A").slice(0, 1).toUpperCase();
  const ver = store.overview?.server?.version || store.auth?.serverVersion || "";

  appEl.innerHTML = `
    <div class="df-shell" id="df-shell">
      <div class="df-nav-backdrop ${store.navOpen ? "is-open" : ""}" id="df-nav-backdrop"></div>
      <aside class="df-sidebar ${store.navOpen ? "is-open" : ""}" id="df-sidebar" aria-label="Primary navigation">
        <div class="df-brand-bar">
          ${logoHref ? `<img src="${esc(logoHref)}" alt="DuoFlow">` : ""}
          <span class="df-brand-name">DuoFlow</span>
          ${ver ? `<span class="df-ver-tag">v${esc(ver)}</span>` : ""}
          <button type="button" class="df-btn df-btn-ghost df-btn-sm df-btn-icon df-drawer-close" id="df-drawer-close" aria-label="${esc(t("nav.closeMenu"))}" title="${esc(t("nav.closeMenu"))}">
            ${icon("close")}
          </button>
        </div>

        <button type="button" class="df-cmd-trigger" id="df-open-cmd">
          ${icon("search")}
          <span class="truncate">${esc(t("nav.search"))}</span>
          <span class="df-kbd df-desktop-hint">${esc(CMD_SHORTCUT_LABEL)}</span>
        </button>

        <nav class="df-nav" id="df-nav">
          <span class="df-nav-indicator" id="df-nav-indicator" aria-hidden="true"></span>
          <div class="df-nav-section">${esc(t("nav.workspace"))}</div>
          <button type="button" class="df-nav-item ${store.view === "overview" ? "is-active" : ""}" ${store.view === "overview" ? 'aria-current="page"' : ""} data-nav="overview">
            ${icon("overview")}
            <span>${esc(t("nav.overview"))}</span>
          </button>
          <button type="button" class="df-nav-item ${store.view === "remote" ? "is-active" : ""}" ${store.view === "remote" ? 'aria-current="page"' : ""} data-nav="remote">
            ${icon("remote")}
            <span>${esc(t("nav.remote"))}</span>
            <span class="df-nav-badge" id="df-badge-remote">0</span>
          </button>
          <button type="button" class="df-nav-item ${store.view === "trajectories" ? "is-active" : ""}" ${store.view === "trajectories" ? 'aria-current="page"' : ""} data-nav="trajectories">
            ${icon("trajectories")}
            <span>${esc(t("nav.trajectories"))}</span>
            <span class="df-nav-badge" id="df-badge-traj">0</span>
          </button>
          <button type="button" class="df-nav-item ${store.view === "sync" ? "is-active" : ""}" ${store.view === "sync" ? 'aria-current="page"' : ""} data-nav="sync">
            ${icon("sync")}
            <span>${esc(t("nav.sync"))}</span>
          </button>

          <div class="df-nav-section">${esc(t("nav.resources"))}</div>
          <a class="df-nav-item" href="${esc(DOCS_URL)}" target="_blank" rel="noopener">
            ${icon("docs")}
            <span>${esc(t("nav.apiDocs"))}</span>
            <span class="muted" style="margin-left:auto;font-size:11px">↗</span>
          </a>
        </nav>

        <div class="df-sidebar-footer">
          <div class="df-user-row">
            <div class="df-avatar">${esc(initial)}</div>
            <div class="df-user-meta">
              <div class="df-user-name truncate">${esc(user.username)}</div>
              <div class="df-user-role">${esc(store.auth?.multiUser ? t("role.tenantAdmin") : t("role.operator"))}</div>
            </div>
            ${
              store.auth?.authRequired
                ? `<button type="button" class="df-btn df-btn-ghost df-btn-sm df-btn-icon" id="df-logout" aria-label="${esc(t("nav.logout"))}" title="${esc(t("nav.logout"))}">${icon("logout")}</button>`
                : ""
            }
          </div>
          <div class="df-footer-actions">
            <button type="button" class="df-btn df-btn-sm" id="df-toggle-theme" data-theme-toggle aria-label="${esc(t("nav.toggleTheme"))}">
              <span data-theme-icon>${store.theme === "dark" ? icon("sun") : icon("moon")}</span>
              <span data-theme-label>${esc(store.theme === "dark" ? t("theme.light") : t("theme.dark"))}</span>
            </button>
            <button type="button" class="df-btn df-btn-sm" id="df-toggle-lang" aria-label="${esc(t("nav.toggleLang"))}" title="${esc(t("nav.toggleLang"))}">
              ${getLocale() === "zh-CN" ? "EN" : "中文"}
            </button>
            <button type="button" class="df-btn df-btn-ghost df-btn-sm df-btn-icon df-desktop-hint" id="df-open-shortcuts" aria-label="${esc(t("nav.shortcuts"))}" title="${esc(t("nav.shortcuts"))} (?)">
              ${icon("keyboard")}
            </button>
          </div>
        </div>
      </aside>

      <div class="df-main" id="df-main">
        <header class="df-topbar">
          <button type="button" class="df-btn df-btn-ghost df-btn-sm df-btn-icon df-menu-btn" id="df-menu-btn" aria-label="${esc(t("nav.openMenu"))}" aria-controls="df-sidebar" aria-expanded="false" title="${esc(t("nav.openMenu"))}">
            ${icon("menu")}
          </button>
          <h1 class="df-page-title" id="df-page-title">${esc(viewTitle(store.view))}</h1>
          <div class="df-topbar-right">
            <button type="button" class="df-sync-meta" id="df-sync-meta" title="${esc(t("common.refresh"))}" hidden></button>
            <button type="button" class="df-live-pill" id="df-live-pill" aria-label="0 ${esc(t("common.online"))}" title="${esc(t("nav.remote"))}">
              <span class="df-live-dot is-off" id="df-live-dot"></span>
              <span id="df-live-count">0</span>
              <span class="df-live-word">${esc(t("common.online"))}</span>
            </button>
            <button type="button" class="df-btn df-btn-sm" id="df-refresh-btn">
              ${icon("refresh")}
              <span>${esc(t("common.refresh"))}</span>
            </button>
          </div>
        </header>
        <div id="df-global-alert-slot"></div>
        <main class="df-content" id="df-view-root"></main>
      </div>

      <div id="df-modal-root"></div>
      <div class="df-chord-pill" id="df-chord-pill" aria-hidden="true"></div>
    </div>
  `;

  bindShellEvents();
  patchShellBadges();
  patchSyncFreshness();
  positionNavIndicator(false);
  renderCurrentView({ isPoll: false, animate: true });
}

function bindShellEvents() {
  appEl.querySelector("#df-menu-btn")?.addEventListener("click", () => {
    setNavOpen(!store.navOpen);
  });
  appEl.querySelector("#df-drawer-close")?.addEventListener("click", () => setNavOpen(false));
  appEl.querySelector("#df-nav-backdrop")?.addEventListener("click", () => setNavOpen(false));

  appEl.querySelectorAll("[data-nav]").forEach((btn) => {
    btn.addEventListener("click", () => navigate(btn.getAttribute("data-nav")));
  });

  appEl.querySelector("#df-live-pill")?.addEventListener("click", () => navigate("remote"));
  appEl.querySelector("#df-sync-meta")?.addEventListener("click", () => void refreshLiveData(true));

  appEl.querySelector("#df-open-cmd")?.addEventListener("click", () => {
    setNavOpen(false);
    openCommandPalette();
  });

  appEl.querySelector("#df-open-shortcuts")?.addEventListener("click", () => {
    openShortcutsModal();
  });

  appEl.querySelector("#df-refresh-btn")?.addEventListener("click", () => {
    void refreshLiveData(true);
    if (store.view === "sync") void loadSyncData(() => renderCurrentView({ isPoll: false }));
  });

  appEl.querySelector("#df-toggle-theme")?.addEventListener("click", () => {
    applyTheme(store.theme === "dark" ? "light" : "dark", true);
  });

  appEl.querySelector("#df-toggle-lang")?.addEventListener("click", () => {
    setLocale(getLocale() === "zh-CN" ? "en" : "zh-CN");
    mountShell();
  });

  appEl.querySelector("#df-logout")?.addEventListener("click", async (e) => {
    const btn = e.currentTarget;
    if (btn.disabled) return;
    setButtonBusy(btn, true);
    stopPolling();
    closeRemoteStream();
    try {
      await api.logout();
    } catch {
      // ignore network error on logout; still clear local session state
    }
    setCsrfToken("");
    store.auth = { ...(store.auth || {}), authenticated: false };
    store.overview = null;
    store.clients = [];
    store.trajectories = [];
    store.lastDataSignature = "";
    store.lastSyncedAt = 0;
    store.pollError = "";
    shellMounted = false;
    loginMounted = false;
    renderLogin("auto");
  });
}

function patchShellNavState(animate = true) {
  appEl.querySelectorAll("[data-nav]").forEach((btn) => {
    const active = btn.getAttribute("data-nav") === store.view;
    btn.classList.toggle("is-active", active);
    if (active) btn.setAttribute("aria-current", "page");
    else btn.removeAttribute("aria-current");
  });
  const titleEl = document.getElementById("df-page-title");
  if (titleEl) titleEl.textContent = viewTitle(store.view);
  positionNavIndicator(animate);
}

function patchShellBadges() {
  const onlineCount = store.clients.length;
  const trajTotal = store.overview?.trajectories?.total ?? store.trajectories.length;

  const remoteBadge = document.getElementById("df-badge-remote");
  if (remoteBadge) {
    remoteBadge.textContent = String(onlineCount);
    remoteBadge.className = `df-nav-badge ${onlineCount > 0 ? "is-live" : ""}`;
  }
  const trajBadge = document.getElementById("df-badge-traj");
  if (trajBadge) {
    trajBadge.textContent = String(trajTotal);
  }
  const liveDot = document.getElementById("df-live-dot");
  if (liveDot) {
    liveDot.classList.toggle("is-off", onlineCount === 0);
  }
  const liveCount = document.getElementById("df-live-count");
  if (liveCount) {
    liveCount.textContent = String(onlineCount);
  }
  const livePill = document.getElementById("df-live-pill");
  if (livePill) {
    livePill.setAttribute("aria-label", `${onlineCount} ${t("common.online")}`);
  }
}

function patchSyncFreshness() {
  const el = document.getElementById("df-sync-meta");
  const alertSlot = document.getElementById("df-global-alert-slot");
  if (el) {
    if (store.pollError) {
      el.hidden = false;
      el.className = "df-sync-meta is-error";
      el.textContent = `${t("common.syncPaused")} · ${t("common.retry")}`;
    } else if (store.lastSyncedAt) {
      el.hidden = false;
      el.className = "df-sync-meta";
      el.textContent = `${t("common.synced")} ${formatRelativeTime(store.lastSyncedAt, getLocale())}`;
    } else {
      el.hidden = true;
    }
  }
  if (alertSlot) {
    if (store.pollError) {
      alertSlot.innerHTML = `<div class="df-global-alert">${renderErrorBanner({
        message: `${t("error.loadFailed")}: ${store.pollError}`,
        retryId: "df-global-retry",
      })}</div>`;
      alertSlot
        .querySelector("#df-global-retry")
        ?.addEventListener("click", () => void refreshLiveData(true));
    } else if (alertSlot.innerHTML) {
      alertSlot.innerHTML = "";
    }
  }
}

function renderCurrentView({ isPoll = false, animate = false } = {}) {
  const content = document.getElementById("df-view-root");
  if (!content) return;

  const ctx = {
    overview: store.overview,
    clients: store.clients,
    trajectories: store.trajectories,
    navigate,
    refreshAll: () => refreshLiveData(true),
    reloadTrajectories,
    onSelectClient: () => syncHashFromState(true),
    onSelectTrajectory: () => syncHashFromState(true),
    onFilterChange: () => syncHashFromState(true),
  };

  if (animate) {
    content.classList.remove("df-view-enter");
    void content.offsetWidth;
    content.classList.add("df-view-enter");
    content.addEventListener(
      "animationend",
      () => {
        content.classList.remove("df-view-enter");
      },
      { once: true },
    );
  }

  if (store.view === "overview") renderOverviewView(content, ctx, { isPoll });
  else if (store.view === "remote") renderRemoteView(content, ctx, { isPoll });
  else if (store.view === "trajectories") renderTrajectoriesView(content, ctx, { isPoll });
  else renderSyncView(content, ctx, { isPoll });
}

/* ==================== Independent Command Palette ==================== */
function buildCommandItems() {
  const items = [
    {
      group: t("cmd.groupNav"),
      iconName: "overview",
      label: t("nav.overview"),
      keys: ["G", "O"],
      run: () => navigate("overview"),
    },
    {
      group: t("cmd.groupNav"),
      iconName: "remote",
      label: t("nav.remote"),
      keys: ["G", "R"],
      run: () => navigate("remote"),
    },
    {
      group: t("cmd.groupNav"),
      iconName: "trajectories",
      label: t("nav.trajectories"),
      keys: ["G", "T"],
      run: () => navigate("trajectories"),
    },
    {
      group: t("cmd.groupNav"),
      iconName: "sync",
      label: t("nav.sync"),
      keys: ["G", "S"],
      run: () => navigate("sync"),
    },
    {
      group: t("cmd.groupActions"),
      iconName: "refresh",
      label: t("common.refresh"),
      keys: ["R"],
      run: () => {
        void refreshLiveData(true);
        if (store.view === "sync") void loadSyncData(() => renderCurrentView({ isPoll: false }));
      },
    },
    {
      group: t("cmd.groupActions"),
      iconName: store.theme === "dark" ? "sun" : "moon",
      label: store.theme === "dark" ? t("theme.switchToLight") : t("theme.switchToDark"),
      sub: t("theme.label"),
      run: () => applyTheme(store.theme === "dark" ? "light" : "dark", true),
    },
    {
      group: t("cmd.groupActions"),
      iconName: "globe",
      label: getLocale() === "zh-CN" ? "Switch Language to English" : "切换语言为简体中文",
      sub: t("lang.label"),
      run: () => {
        setLocale(getLocale() === "zh-CN" ? "en" : "zh-CN");
        mountShell();
      },
    },
    {
      group: t("cmd.groupActions"),
      iconName: "keyboard",
      label: t("nav.shortcuts"),
      keys: ["?"],
      run: () => openShortcutsModal(),
    },
  ];
  for (const c of store.clients) {
    items.push({
      group: t("cmd.groupClients"),
      iconName: "remote",
      label: c.clientName || c.clientId,
      sub: formatTabCount(c.tabs?.length || 0),
      run: () => navigate("remote", { clientId: c.clientId }),
    });
  }
  for (const tr of store.trajectories) {
    items.push({
      group: t("cmd.groupTraj"),
      iconName: "trajectories",
      label: tr.title || tr.id,
      sub: formatOutcomeLabel(tr.outcome || ""),
      searchExtra: `${tr.id} ${tr.origin || ""} ${tr.model || ""}`,
      run: () => navigate("trajectories", { trajectoryId: tr.id }),
    });
  }
  return items;
}

function getFilteredCommandItems() {
  const items = buildCommandItems();
  const q = store.cmdQuery.trim().toLowerCase();
  const matched = q
    ? items.filter(
        (item) =>
          item.label.toLowerCase().includes(q) ||
          (item.sub || "").toLowerCase().includes(q) ||
          (item.searchExtra || "").toLowerCase().includes(q),
      )
    : items;
  return matched.slice(0, 24);
}

function openCommandPalette() {
  if (store.cmdOpen) return;
  closeShortcutsModal(false);
  cmdSessionId += 1;
  lastFocusedBeforeCmd = document.activeElement;
  store.cmdOpen = true;
  store.cmdQuery = "";
  store.cmdIndex = 0;

  const modalRoot = document.getElementById("df-modal-root");
  if (!modalRoot) return;
  modalRoot.innerHTML = `
    <div class="df-modal-backdrop" id="df-cmd-backdrop">
      <div class="df-cmd-modal" role="dialog" aria-modal="true" aria-label="Command palette">
        <div class="df-cmd-input-row">
          ${icon("search")}
          <input class="df-cmd-input" id="df-cmd-input" role="combobox" aria-autocomplete="list" aria-expanded="true" aria-controls="df-cmd-list" aria-activedescendant="df-cmd-opt-0" placeholder="${esc(t("cmd.placeholder"))}" value="">
          <span class="df-kbd">ESC</span>
        </div>
        <div class="df-cmd-list" id="df-cmd-list" role="listbox"></div>
        <div class="df-cmd-footer">
          <span><kbd class="df-kbd">↑</kbd><kbd class="df-kbd">↓</kbd> ${esc(t("cmd.footerNav"))}</span>
          <span><kbd class="df-kbd">↵</kbd> ${esc(t("cmd.footerSelect"))}</span>
          <span><kbd class="df-kbd">ESC</kbd> ${esc(t("cmd.footerClose"))}</span>
        </div>
      </div>
    </div>
  `;

  const backdrop = modalRoot.querySelector("#df-cmd-backdrop");
  const modal = modalRoot.querySelector(".df-cmd-modal");
  const input = modalRoot.querySelector("#df-cmd-input");

  untrapCmd?.();
  untrapCmd = bindModalFocusTrap(modal, () => closeCommandPalette(true));

  backdrop?.addEventListener("click", (e) => {
    if (e.target === backdrop) closeCommandPalette(true);
  });

  let composing = false;
  input?.addEventListener("compositionstart", () => {
    composing = true;
  });
  input?.addEventListener("compositionend", (e) => {
    composing = false;
    store.cmdQuery = e.target.value;
    store.cmdIndex = 0;
    renderCommandList();
  });
  input?.addEventListener("input", (e) => {
    if (composing) return;
    store.cmdQuery = e.target.value;
    store.cmdIndex = 0;
    renderCommandList();
  });

  input?.addEventListener("keydown", (e) => {
    const filtered = getFilteredCommandItems();
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (filtered.length > 0) {
        store.cmdIndex = (store.cmdIndex + 1) % filtered.length;
        syncCommandActiveItem(true);
      }
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (filtered.length > 0) {
        store.cmdIndex = (store.cmdIndex - 1 + filtered.length) % filtered.length;
        syncCommandActiveItem(true);
      }
    } else if (e.key === "Enter") {
      e.preventDefault();
      const target = filtered[store.cmdIndex];
      if (target) {
        closeCommandPalette(false);
        target.run();
      }
    }
  });

  renderCommandList();
  input?.focus();
}

function closeCommandPalette(restoreFocus = true) {
  if (!store.cmdOpen) return;
  const closingSession = cmdSessionId;
  store.cmdOpen = false;
  untrapCmd?.();
  untrapCmd = null;
  const modalRoot = document.getElementById("df-modal-root");
  const backdrop = modalRoot?.querySelector("#df-cmd-backdrop");
  const targetFocus = lastFocusedBeforeCmd;
  lastFocusedBeforeCmd = null;

  let finished = false;
  const finish = () => {
    if (finished || closingSession !== cmdSessionId) return;
    finished = true;
    if (modalRoot && !store.cmdOpen && !store.shortcutsOpen) modalRoot.innerHTML = "";
    if (restoreFocus && targetFocus && document.contains(targetFocus)) {
      targetFocus.focus();
    }
  };
  if (backdrop) {
    backdrop.classList.add("is-closing");
    backdrop.addEventListener("animationend", (e) => {
      if (e.target === backdrop) finish();
    });
    setTimeout(finish, 140);
  } else {
    finish();
  }
}

function renderCommandList() {
  const listEl = document.getElementById("df-cmd-list");
  if (!listEl) return;
  const filtered = getFilteredCommandItems();
  if (store.cmdIndex >= filtered.length) store.cmdIndex = 0;

  if (filtered.length === 0) {
    listEl.innerHTML = `<div class="df-empty is-compact">${esc(t("cmd.empty"))}</div>`;
    document.getElementById("df-cmd-input")?.removeAttribute("aria-activedescendant");
    return;
  }

  let html = "";
  let currentGroup = "";
  filtered.forEach((it, idx) => {
    if (it.group !== currentGroup) {
      currentGroup = it.group;
      html += `<div class="df-cmd-group">${esc(currentGroup)}</div>`;
    }
    const rightHtml = it.keys
      ? `<span class="df-cmd-keys">${it.keys.map((k) => `<kbd class="df-kbd">${esc(k)}</kbd>`).join("")}</span>`
      : `<span class="muted mono" style="font-size:11px">${esc(it.sub || "")}</span>`;
    html += `
      <button type="button" id="df-cmd-opt-${idx}" tabindex="-1" class="df-cmd-item ${idx === store.cmdIndex ? "is-active" : ""}" role="option" aria-selected="${idx === store.cmdIndex}" data-cmd-idx="${idx}">
        <span class="df-cmd-item-left truncate">
          ${icon(it.iconName)}
          <span class="truncate">${esc(it.label)}</span>
        </span>
        ${rightHtml}
      </button>
    `;
  });
  listEl.innerHTML = html;

  let lastPointerX = -1;
  let lastPointerY = -1;
  listEl.querySelectorAll("[data-cmd-idx]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const idx = Number(btn.getAttribute("data-cmd-idx"));
      const target = filtered[idx];
      if (target) {
        closeCommandPalette(false);
        target.run();
      }
    });
    // Use real pointer movement so keyboard scrollIntoView never fights mouse hover!
    btn.addEventListener("pointermove", (e) => {
      if (e.clientX === lastPointerX && e.clientY === lastPointerY) return;
      lastPointerX = e.clientX;
      lastPointerY = e.clientY;
      const idx = Number(btn.getAttribute("data-cmd-idx"));
      if (idx !== store.cmdIndex) {
        store.cmdIndex = idx;
        syncCommandActiveItem(false);
      }
    });
  });

  syncCommandActiveItem(false);
}

function syncCommandActiveItem(scroll = true) {
  const listEl = document.getElementById("df-cmd-list");
  if (!listEl) return;
  let activeEl = null;
  listEl.querySelectorAll("[data-cmd-idx]").forEach((btn) => {
    const isActive = Number(btn.getAttribute("data-cmd-idx")) === store.cmdIndex;
    btn.classList.toggle("is-active", isActive);
    btn.setAttribute("aria-selected", String(isActive));
    if (isActive) activeEl = btn;
  });
  const input = document.getElementById("df-cmd-input");
  if (input && activeEl) {
    input.setAttribute("aria-activedescendant", activeEl.id);
  }
  if (scroll && activeEl) {
    activeEl.scrollIntoView({ block: "nearest" });
  }
}

/* ==================== Keyboard Shortcuts Modal (?) ==================== */
let untrapShortcuts = null;
let lastFocusedBeforeShortcuts = null;

function openShortcutsModal() {
  if (store.shortcutsOpen) return;
  closeCommandPalette(false);
  shortcutsSessionId += 1;
  store.shortcutsOpen = true;
  lastFocusedBeforeShortcuts = document.activeElement;
  const modalRoot = document.getElementById("df-modal-root");
  if (!modalRoot) return;

  const rows = [
    [t("shortcuts.palette"), [CMD_SHORTCUT_LABEL]],
    [t("shortcuts.goOverview"), ["G", "O"]],
    [t("shortcuts.goRemote"), ["G", "R"]],
    [t("shortcuts.goTraj"), ["G", "T"]],
    [t("shortcuts.goSync"), ["G", "S"]],
    [t("shortcuts.refresh"), ["R"]],
    [t("shortcuts.search"), ["/"]],
    [t("shortcuts.jk"), ["J", "K"]],
    [t("shortcuts.help"), ["?"]],
  ];

  modalRoot.innerHTML = `
    <div class="df-modal-backdrop" id="df-shortcuts-backdrop">
      <div class="df-dialog-modal" tabindex="-1" role="dialog" aria-modal="true" aria-labelledby="df-sc-title" style="max-width:440px">
        <div class="df-dialog-head">
          <h2 class="df-dialog-title" id="df-sc-title">${esc(t("shortcuts.title"))}</h2>
          <button type="button" class="df-btn df-btn-ghost df-btn-sm df-btn-icon" id="df-sc-close" aria-label="${esc(t("common.close"))}">${icon("close")}</button>
        </div>
        <div class="df-shortcuts-list">
          ${rows
            .map(
              ([label, keys]) => `
            <div class="df-shortcut-row">
              <span>${esc(label)}</span>
              <span class="df-cmd-keys">${keys.map((k) => `<kbd class="df-kbd">${esc(k)}</kbd>`).join("")}</span>
            </div>`,
            )
            .join("")}
        </div>
      </div>
    </div>
  `;

  const backdrop = modalRoot.querySelector("#df-shortcuts-backdrop");
  const modal = modalRoot.querySelector(".df-dialog-modal");
  untrapShortcuts?.();
  untrapShortcuts = bindModalFocusTrap(modal, () => closeShortcutsModal(true));
  backdrop?.addEventListener("click", (e) => {
    if (e.target === backdrop) closeShortcutsModal(true);
  });
  modalRoot
    .querySelector("#df-sc-close")
    ?.addEventListener("click", () => closeShortcutsModal(true));
  modal?.focus();
}

function closeShortcutsModal(restoreFocus = true) {
  if (!store.shortcutsOpen) return;
  const closingSession = shortcutsSessionId;
  store.shortcutsOpen = false;
  untrapShortcuts?.();
  untrapShortcuts = null;
  const modalRoot = document.getElementById("df-modal-root");
  const backdrop = modalRoot?.querySelector("#df-shortcuts-backdrop");
  const targetFocus = lastFocusedBeforeShortcuts;
  lastFocusedBeforeShortcuts = null;

  let finished = false;
  let fallbackTimer = null;
  const finish = () => {
    if (finished || closingSession !== shortcutsSessionId) return;
    finished = true;
    clearTimeout(fallbackTimer);
    if (modalRoot && !store.shortcutsOpen && !store.cmdOpen) modalRoot.innerHTML = "";
    if (
      restoreFocus &&
      !store.cmdOpen &&
      !document.querySelector(".df-cmd-modal, .df-dialog-modal") &&
      targetFocus &&
      document.contains(targetFocus)
    ) {
      targetFocus.focus();
    }
  };
  if (backdrop) {
    backdrop.classList.add("is-closing");
    backdrop.addEventListener("animationend", (e) => {
      if (e.target === backdrop) finish();
    });
    fallbackTimer = setTimeout(finish, 140);
  } else {
    finish();
  }
}

/* ==================== Chord Feedback Pill & Global Shortcuts ==================== */
function showChordHint() {
  const pill = document.getElementById("df-chord-pill");
  if (!pill) return;
  pill.innerHTML = `<span>${esc(t("shortcuts.chordPrompt"))}</span> <kbd class="df-kbd">O</kbd> <kbd class="df-kbd">R</kbd> <kbd class="df-kbd">T</kbd> <kbd class="df-kbd">S</kbd>`;
  pill.classList.add("is-visible");
  clearTimeout(chordTimer);
  chordTimer = setTimeout(() => {
    pill.classList.remove("is-visible");
  }, 900);
}

function hideChordHint() {
  clearTimeout(chordTimer);
  document.getElementById("df-chord-pill")?.classList.remove("is-visible");
}

let lastGAt = 0;
window.addEventListener("keydown", (e) => {
  if (!store.auth?.authenticated) return;
  // Never let global shortcuts bleed through active Confirm/Prompt dialogs!
  if (!store.shortcutsOpen && document.querySelector(".df-dialog-modal")) return;

  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
    e.preventDefault();
    if (store.cmdOpen) closeCommandPalette(true);
    else {
      setNavOpen(false);
      openCommandPalette();
    }
    return;
  }

  if (e.key === "Escape") {
    if (store.shortcutsOpen) {
      e.preventDefault();
      closeShortcutsModal(true);
      return;
    }
    if (store.cmdOpen) {
      e.preventDefault();
      closeCommandPalette(true);
      return;
    }
    if (store.navOpen) {
      e.preventDefault();
      setNavOpen(false);
      return;
    }
  }

  if (e.ctrlKey || e.metaKey || e.altKey) return;
  const tag = document.activeElement?.tagName;
  if (
    tag === "INPUT" ||
    tag === "TEXTAREA" ||
    tag === "SELECT" ||
    store.cmdOpen ||
    store.shortcutsOpen
  ) {
    return;
  }

  if (e.key === "?") {
    e.preventDefault();
    openShortcutsModal();
    return;
  }

  const key = e.key.toLowerCase();
  const now = Date.now();
  if (now - lastGAt < 900) {
    lastGAt = 0;
    hideChordHint();
    if (key === "o") {
      e.preventDefault();
      navigate("overview");
      return;
    }
    if (key === "r") {
      e.preventDefault();
      navigate("remote");
      return;
    }
    if (key === "t") {
      e.preventDefault();
      navigate("trajectories");
      return;
    }
    if (key === "s") {
      e.preventDefault();
      navigate("sync");
      return;
    }
  }

  if (key === "g") {
    lastGAt = now;
    showChordHint();
    return;
  }

  if (key === "r") {
    e.preventDefault();
    void refreshLiveData(true);
    if (store.view === "sync") void loadSyncData(() => renderCurrentView({ isPoll: false }));
    return;
  }

  if (e.key === "/" && store.view === "trajectories") {
    e.preventDefault();
    focusTrajectorySearch();
    return;
  }

  if (store.view === "trajectories") {
    if (key === "j" || e.key === "ArrowDown") {
      if (stepTrajectorySelection(1)) e.preventDefault();
    } else if (key === "k" || e.key === "ArrowUp") {
      if (stepTrajectorySelection(-1)) e.preventDefault();
    }
  }
});

setUnauthorizedHandler(() => {
  const wasAuthenticated = Boolean(store.auth?.authenticated);
  stopPolling();
  closeRemoteStream();
  setCsrfToken("");
  store.auth = { ...(store.auth || {}), authenticated: false };
  if (wasAuthenticated) {
    store.loginError = t("error.sessionExpired");
  }
  shellMounted = false;
  loginMounted = false;
  renderLogin("auto");
});

/* ==================== Boot ==================== */
async function boot() {
  try {
    const me = await api.authMe();
    store.auth = me;
    if (me.authenticated) {
      setCsrfToken(me.csrfToken || "");
      const initialRoute = parseHashRoute();
      store.view = initialRoute.view;
      if (initialRoute.clientId) selectRemoteClient(initialRoute.clientId);
      if (initialRoute.view === "trajectories") {
        selectTrajectoryId(initialRoute.trajectoryId || null);
        if (initialRoute.filters) setTrajectoryFilters(initialRoute.filters);
      }
      syncHashFromState(true);
      startPolling();
      await refreshLiveData(false);
    } else {
      renderLogin("auto");
    }
  } catch (err) {
    appEl.innerHTML = `<div class="df-login-wrap"><div class="df-login-card"><div class="df-alert df-alert-error" role="alert">${icon("alert")}<span>${esc(err.message || "Failed to connect to DuoFlow Server")}</span></div><button type="button" class="df-btn df-btn-primary df-btn-block" id="df-boot-retry">${esc(t("common.retry"))}</button></div></div>`;
    appEl.querySelector("#df-boot-retry")?.addEventListener("click", () => void boot());
  }
}

void boot();
