import { getLocale, t } from "./i18n.js";

export function safeGetStorage(key) {
  try {
    return window.localStorage?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

export function safeSetStorage(key, value) {
  try {
    window.localStorage?.setItem(key, value);
  } catch {
    // ignore storage errors in restricted contexts
  }
}

export function isSafeImageDataUrl(value) {
  if (typeof value !== "string") return false;
  return /^data:image\/(?:png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=\s]+$/i.test(value.trim());
}

export function esc(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export const IS_MAC = /Mac|iPhone|iPad|iPod/i.test(
  navigator.userAgentData?.platform || navigator.platform || navigator.userAgent || "",
);

export function prefersReducedMotion() {
  return Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches);
}

export function formatBytes(bytes) {
  const n = Number(bytes ?? 0);
  if (!Number.isFinite(n) || n <= 0) return "0 B";
  if (n < 1) return "< 1 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const idx = Math.max(0, Math.min(units.length - 1, Math.floor(Math.log(n) / Math.log(1024))));
  const val = n / 1024 ** idx;
  return `${val >= 100 || idx === 0 ? Math.round(val) : val.toFixed(1)} ${units[idx]}`;
}

export function formatNumber(value) {
  const n = Number(value ?? 0);
  if (!Number.isFinite(n)) return "—";
  return n.toLocaleString();
}

export function formatCompactNumber(value) {
  const n = Number(value ?? 0);
  if (!Number.isFinite(n)) return "—";
  const abs = Math.abs(n);
  if (abs < 10_000) return n.toLocaleString();
  if (abs < 1_000_000) {
    const k = n / 1_000;
    return `${Math.abs(k) >= 100 ? Math.round(k) : k.toFixed(1).replace(/\.0$/, "")}K`;
  }
  if (abs < 1_000_000_000) {
    const m = n / 1_000_000;
    return `${Math.abs(m) >= 100 ? Math.round(m) : m.toFixed(1).replace(/\.0$/, "")}M`;
  }
  const b = n / 1_000_000_000;
  return `${b.toFixed(1).replace(/\.0$/, "")}B`;
}

export function formatDuration(ms) {
  if (ms === null || ms === undefined || !Number.isFinite(Number(ms))) return "—";
  const v = Math.max(0, Number(ms));
  if (v < 1000) return `${Math.round(v)}ms`;
  if (v < 59_950) return `${(v / 1000).toFixed(1)}s`;
  const totalSecs = Math.round(v / 1000);
  const mins = Math.floor(totalSecs / 60);
  const secs = totalSecs % 60;
  return `${mins}m ${secs}s`;
}

export function formatUptime(sec) {
  const raw = Number(sec ?? 0);
  if (!Number.isFinite(raw) || raw < 0) return "0m 0s";
  const s = Math.floor(raw);
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m ${s % 60}s`;
}

function toEpochMs(ts) {
  if (ts === null || ts === undefined || ts === "") return Number.NaN;
  if (typeof ts === "number") return ts;
  if (typeof ts === "string" && !/^\d+$/.test(ts.trim())) return Date.parse(ts);
  return Number(ts);
}

export function formatRelativeTime(ts, locale = "zh-CN") {
  const ms = toEpochMs(ts);
  if (!Number.isFinite(ms) || ms <= 0) return "—";
  const diffSec = Math.round((Date.now() - ms) / 1000);
  const zh = locale === "zh-CN";
  if (diffSec < -60) {
    const aheadMin = Math.max(1, Math.round(-diffSec / 60));
    if (aheadMin < 60) return zh ? `${aheadMin} 分钟后` : `in ${aheadMin}m`;
    return formatTime(ms);
  }
  if (diffSec < 10) return zh ? "刚刚" : "just now";
  if (diffSec < 60) return zh ? `${diffSec} 秒前` : `${diffSec}s ago`;
  const min = Math.floor(diffSec / 60);
  if (min < 60) return zh ? `${min} 分钟前` : `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return zh ? `${hr} 小时前` : `${hr}h ago`;
  const day = Math.floor(hr / 24);
  if (day < 30) return zh ? `${day} 天前` : `${day}d ago`;
  return new Date(ms).toLocaleDateString(locale);
}

export function formatTime(ts) {
  const ms = toEpochMs(ts);
  if (!Number.isFinite(ms) || ms <= 0) return "—";
  try {
    return new Date(ms).toLocaleString(getLocale());
  } catch {
    return "—";
  }
}

export function statusPillClass(status) {
  const s = String(status ?? "").toLowerCase();
  if (s === "completed" || s === "ready" || s === "online" || s === "committed")
    return "df-pill-green";
  if (
    s === "running" ||
    s === "claimed" ||
    s === "dispatched" ||
    s === "opening" ||
    s === "queued" ||
    s === "loading"
  )
    return "df-pill-blue";
  if (
    s === "aborted" ||
    s === "partial" ||
    s === "cancelled" ||
    s === "cancel_requested" ||
    s === "uncertain" ||
    s === "busy"
  )
    return "df-pill-amber";
  if (s === "failed" || s === "error") return "df-pill-red";
  return "";
}

export function prettyJson(value) {
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value ?? "");
  }
}

export function downloadJson(filename, payload) {
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function copyText(text) {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
    return;
  }
  const ta = document.createElement("textarea");
  ta.value = text;
  document.body.appendChild(ta);
  ta.select();
  const ok = document.execCommand("copy");
  ta.remove();
  if (!ok) {
    throw new Error(t("common.copyFailed"));
  }
}

export async function safeCopy(text, btn = null) {
  try {
    await copyText(text);
    if (btn) flashCopied(btn);
    showToast(t("common.copied"), "success");
    return true;
  } catch (err) {
    showToast(err?.message || t("common.copyFailed"), "error");
    return false;
  }
}

export function setButtonBusy(btn, busy, busyLabel = "") {
  if (!btn || !(btn instanceof HTMLElement)) return;
  if (busy) {
    if (!btn.dataset.busyOrigHtml) {
      btn.dataset.busyOrigHtml = btn.innerHTML;
      btn.dataset.busyOrigAria = btn.getAttribute("aria-label") || "";
    }
    btn.disabled = true;
    btn.classList.add("is-busy");
    btn.setAttribute("aria-busy", "true");
    if (busyLabel) btn.setAttribute("aria-label", busyLabel);
    btn.innerHTML = `<span class="df-btn-label" aria-hidden="true">${btn.dataset.busyOrigHtml}</span><span class="df-btn-spinner-overlay" aria-hidden="true"><span class="df-inline-spinner"></span></span>`;
  } else {
    btn.disabled = false;
    btn.classList.remove("is-busy");
    btn.removeAttribute("aria-busy");
    if (btn.dataset.busyOrigHtml !== undefined) {
      btn.innerHTML = btn.dataset.busyOrigHtml;
      delete btn.dataset.busyOrigHtml;
    }
    if (btn.dataset.busyOrigAria !== undefined) {
      if (btn.dataset.busyOrigAria) btn.setAttribute("aria-label", btn.dataset.busyOrigAria);
      else btn.removeAttribute("aria-label");
      delete btn.dataset.busyOrigAria;
    }
  }
}

export function captureError(err, fallbackKey = "error.loadFailed") {
  if (!err) return { i18nKey: fallbackKey, message: "", fallbackKey };
  if (typeof err === "string") return { i18nKey: "", message: err, fallbackKey };
  return {
    i18nKey: typeof err.i18nKey === "string" ? err.i18nKey : "",
    message: typeof err.message === "string" ? err.message : "",
    fallbackKey,
  };
}

export function formatCapturedError(entry) {
  if (!entry) return "";
  if (typeof entry === "string") return entry;
  if (entry.i18nKey) return t(entry.i18nKey);
  if (entry.message) return entry.message;
  return entry.fallbackKey ? t(entry.fallbackKey) : t("error.loadFailed");
}

export function renderErrorBanner({ message, retryId = "", compact = false }) {
  return `
    <div class="df-alert df-alert-error ${compact ? "is-compact" : ""}" role="alert" style="justify-content:space-between;align-items:center">
      <div style="display:flex;align-items:flex-start;gap:8px;min-width:0">
        ${icon("alert")}
        <span style="min-width:0;overflow-wrap:anywhere;word-break:break-word">${esc(message)}</span>
      </div>
      ${retryId ? `<button type="button" class="df-btn df-btn-sm" id="${esc(retryId)}" style="flex-shrink:0">${esc(t("common.retry"))}</button>` : ""}
    </div>
  `;
}

export function flashCopied(btn) {
  if (!btn || !(btn instanceof HTMLElement)) return;
  if (!btn.dataset.origHtml) {
    btn.dataset.origHtml = btn.innerHTML;
  }
  clearTimeout(Number(btn.dataset.copyTimer || 0));
  btn.classList.add("is-copied");
  const svg = btn.querySelector("svg");
  if (svg) {
    const tmp = document.createElement("span");
    tmp.innerHTML = icon("check");
    if (tmp.firstElementChild) svg.replaceWith(tmp.firstElementChild);
  } else if (!btn.textContent.trim()) {
    btn.innerHTML = icon("check");
  }
  const timer = setTimeout(() => {
    btn.classList.remove("is-copied");
    if (btn.dataset.origHtml !== undefined) {
      btn.innerHTML = btn.dataset.origHtml;
      delete btn.dataset.origHtml;
    }
    delete btn.dataset.copyTimer;
  }, 1400);
  btn.dataset.copyTimer = String(timer);
}

/* ==================== Toasts (Deduplicated, Capped at 3, Smooth Collapse) ==================== */
let toastContainer = null;
let alertAnnouncer = null;
const activeToasts = [];

export function ensureToastRegions() {
  if (!toastContainer || !document.contains(toastContainer)) {
    toastContainer = document.getElementById("df-toast-stack");
    if (!toastContainer) {
      toastContainer = document.createElement("div");
      toastContainer.id = "df-toast-stack";
      toastContainer.className = "df-toast-stack";
      toastContainer.setAttribute("role", "status");
      toastContainer.setAttribute("aria-live", "polite");
      toastContainer.setAttribute("aria-atomic", "false");
      document.body.appendChild(toastContainer);
    }
  }
  if (!alertAnnouncer || !document.contains(alertAnnouncer)) {
    alertAnnouncer = document.getElementById("df-toast-alert");
    if (!alertAnnouncer) {
      alertAnnouncer = document.createElement("div");
      alertAnnouncer.id = "df-toast-alert";
      alertAnnouncer.className = "df-sr-only";
      alertAnnouncer.setAttribute("role", "alert");
      alertAnnouncer.setAttribute("aria-live", "assertive");
      alertAnnouncer.setAttribute("aria-atomic", "true");
      document.body.appendChild(alertAnnouncer);
    }
  }
}

export function clearAllToasts() {
  while (activeToasts.length > 0) {
    activeToasts[0].dismiss();
  }
  if (alertAnnouncer) alertAnnouncer.textContent = "";
}

export function showToast(message, kind = "info") {
  ensureToastRegions();
  if (kind === "error" && alertAnnouncer) {
    alertAnnouncer.textContent = "";
    requestAnimationFrame(() => {
      if (alertAnnouncer) alertAnnouncer.textContent = String(message || "");
    });
  }

  // Deduplicate matching visible toast: pulse & extend lifetime
  const existing = activeToasts.find((entry) => entry.message === message && entry.kind === kind);
  if (existing) {
    existing.el.classList.remove("is-pulsing");
    void existing.el.offsetWidth;
    existing.el.classList.add("is-pulsing");
    existing.resetTimer();
    return;
  }

  // Cap stack at 3 visible toasts
  while (activeToasts.length >= 3) {
    activeToasts[0].dismiss();
  }

  const el = document.createElement("div");
  el.className = `df-toast is-${kind}`;
  // Avoid double SR announcement: error toasts are announced assertively via #df-toast-alert
  if (kind === "error") {
    el.setAttribute("aria-hidden", "true");
  }
  const dot = document.createElement("span");
  dot.className = "df-toast-dot";
  const text = document.createElement("span");
  text.textContent = message;
  el.append(dot, text);
  toastContainer.appendChild(el);

  let timer = null;
  let removed = false;
  const entry = { message, kind, el, dismiss: () => {}, resetTimer: () => {} };

  const dismiss = () => {
    if (removed) return;
    removed = true;
    clearTimeout(timer);
    const idx = activeToasts.indexOf(entry);
    if (idx >= 0) activeToasts.splice(idx, 1);
    el.style.maxHeight = `${el.offsetHeight}px`;
    void el.offsetHeight;
    el.classList.add("is-leaving");
    const done = () => el.remove();
    el.addEventListener("animationend", done, { once: true });
    setTimeout(done, 240);
  };
  const schedule = (delay = 3200) => {
    clearTimeout(timer);
    timer = setTimeout(dismiss, delay);
  };

  entry.dismiss = dismiss;
  entry.resetTimer = () => schedule(3000);
  activeToasts.push(entry);

  el.addEventListener("mouseenter", () => clearTimeout(timer));
  el.addEventListener("mouseleave", () => schedule(1400));
  el.addEventListener("click", dismiss);
  schedule(3200);
}

/* ==================== Focus Trap & In-App Linear Modals ==================== */
function getFocusableElements(root) {
  return Array.from(
    root.querySelectorAll(
      'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    ),
  ).filter((el) => el.offsetParent !== null);
}

const activeFocusTraps = [];

export function bindModalFocusTrap(modalEl, onEscape) {
  const entry = { modalEl };
  const onKeyDown = (e) => {
    if (!modalEl.isConnected) return;
    // Only the topmost connected trap in the LIFO stack handles keyboard events
    let topEntry = null;
    for (let i = activeFocusTraps.length - 1; i >= 0; i -= 1) {
      if (activeFocusTraps[i].modalEl.isConnected) {
        topEntry = activeFocusTraps[i];
        break;
      }
    }
    if (topEntry !== entry) return;

    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      onEscape?.();
      return;
    }
    if (e.key !== "Tab") return;
    const focusables = getFocusableElements(modalEl);
    if (focusables.length === 0) {
      e.preventDefault();
      return;
    }
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (e.shiftKey) {
      if (document.activeElement === first || !modalEl.contains(document.activeElement)) {
        e.preventDefault();
        last.focus();
      }
    } else if (document.activeElement === last || !modalEl.contains(document.activeElement)) {
      e.preventDefault();
      first.focus();
    }
  };
  activeFocusTraps.push(entry);
  document.addEventListener("keydown", onKeyDown, true);
  return () => {
    const idx = activeFocusTraps.indexOf(entry);
    if (idx >= 0) activeFocusTraps.splice(idx, 1);
    document.removeEventListener("keydown", onKeyDown, true);
  };
}

const openDialogs = new Set();

export function dismissAllDialogs() {
  for (const dismiss of Array.from(openDialogs)) {
    dismiss();
  }
  openDialogs.clear();
}

export function openConfirmDialog({
  title,
  description = "",
  confirmLabel = t("common.confirm"),
  cancelLabel = t("common.cancel"),
  destructive = false,
}) {
  return new Promise((resolve) => {
    const prevFocused = document.activeElement;
    const host = document.createElement("div");
    host.className = "df-modal-backdrop";
    host.innerHTML = `
      <div class="df-dialog-modal" role="alertdialog" aria-modal="true" aria-labelledby="df-dlg-title">
        <div class="df-dialog-head">
          <h2 class="df-dialog-title" id="df-dlg-title">${esc(title)}</h2>
          <button type="button" class="df-btn df-btn-ghost df-btn-sm df-btn-icon" data-dlg-cancel aria-label="${esc(t("common.close"))}">${icon("close")}</button>
        </div>
        ${description ? `<p class="df-dialog-desc">${esc(description)}</p>` : ""}
        <div class="df-dialog-footer">
          <button type="button" class="df-btn df-btn-sm" data-dlg-cancel>${esc(cancelLabel)}</button>
          <button type="button" class="df-btn df-btn-sm ${destructive ? "df-btn-danger" : "df-btn-primary"}" data-dlg-ok>${esc(confirmLabel)}</button>
        </div>
      </div>
    `;
    document.body.appendChild(host);
    const modal = host.querySelector(".df-dialog-modal");
    let settled = false;
    let cleaned = false;
    let fallbackTimer = null;
    let untrap = () => {};

    const close = (result, immediate = false) => {
      if (settled) return;
      settled = true;
      openDialogs.delete(forceDismiss);
      untrap();
      const done = () => {
        if (cleaned) return;
        cleaned = true;
        clearTimeout(fallbackTimer);
        host.remove();
        if (
          !immediate &&
          prevFocused &&
          document.contains(prevFocused) &&
          !document.querySelector(".df-cmd-modal, .df-dialog-modal")
        ) {
          prevFocused.focus();
        }
      };
      if (immediate) {
        done();
      } else {
        host.classList.add("is-closing");
        host.addEventListener("animationend", (e) => {
          if (e.target === host) done();
        });
        fallbackTimer = setTimeout(done, 150);
      }
      resolve(result);
    };
    const forceDismiss = () => close(false, true);
    openDialogs.add(forceDismiss);

    untrap = bindModalFocusTrap(modal, () => close(false));
    host.addEventListener("click", (e) => {
      if (e.target === host) close(false);
    });
    host.querySelectorAll("[data-dlg-cancel]").forEach((btn) => {
      btn.addEventListener("click", () => close(false));
    });
    const okBtn = host.querySelector("[data-dlg-ok]");
    const cancelBtn = host.querySelector("[data-dlg-cancel]:not(.df-btn-icon)");
    okBtn?.addEventListener("click", () => close(true));
    if (destructive && cancelBtn) {
      cancelBtn.focus();
    } else {
      okBtn?.focus();
    }
  });
}

export function openPromptDialog({
  title,
  label = "",
  placeholder = "",
  defaultValue = "",
  confirmLabel = t("common.save"),
  cancelLabel = t("common.cancel"),
  required = false,
}) {
  return new Promise((resolve) => {
    const prevFocused = document.activeElement;
    const host = document.createElement("div");
    host.className = "df-modal-backdrop";
    host.innerHTML = `
      <form class="df-dialog-modal" role="dialog" aria-modal="true" aria-labelledby="df-dlg-title">
        <div class="df-dialog-head">
          <h2 class="df-dialog-title" id="df-dlg-title">${esc(title)}</h2>
          <button type="button" class="df-btn df-btn-ghost df-btn-sm df-btn-icon" data-dlg-cancel aria-label="${esc(t("common.close"))}">${icon("close")}</button>
        </div>
        <div class="df-field" style="margin:0 18px 16px">
          ${label ? `<label for="df-prompt-input">${esc(label)}</label>` : ""}
          <input class="df-input" id="df-prompt-input" value="${esc(defaultValue)}" placeholder="${esc(placeholder)}" ${required ? "required" : ""}>
        </div>
        <div class="df-dialog-footer">
          <button type="button" class="df-btn df-btn-sm" data-dlg-cancel>${esc(cancelLabel)}</button>
          <button type="submit" class="df-btn df-btn-sm df-btn-primary">${esc(confirmLabel)}</button>
        </div>
      </form>
    `;
    document.body.appendChild(host);
    const form = host.querySelector("form");
    const input = host.querySelector("#df-prompt-input");
    let settled = false;
    let cleaned = false;
    let fallbackTimer = null;
    let untrap = () => {};

    const close = (result, immediate = false) => {
      if (settled) return;
      settled = true;
      openDialogs.delete(forceDismiss);
      untrap();
      const done = () => {
        if (cleaned) return;
        cleaned = true;
        clearTimeout(fallbackTimer);
        host.remove();
        if (
          !immediate &&
          prevFocused &&
          document.contains(prevFocused) &&
          !document.querySelector(".df-cmd-modal, .df-dialog-modal")
        ) {
          prevFocused.focus();
        }
      };
      if (immediate) {
        done();
      } else {
        host.classList.add("is-closing");
        host.addEventListener("animationend", (e) => {
          if (e.target === host) done();
        });
        fallbackTimer = setTimeout(done, 150);
      }
      resolve(result);
    };
    const forceDismiss = () => close(null, true);
    openDialogs.add(forceDismiss);

    untrap = bindModalFocusTrap(form, () => close(null));
    host.addEventListener("click", (e) => {
      if (e.target === host) close(null);
    });
    host.querySelectorAll("[data-dlg-cancel]").forEach((btn) => {
      btn.addEventListener("click", () => close(null));
    });
    form?.addEventListener("submit", (e) => {
      e.preventDefault();
      const val = String(input?.value ?? "");
      if (required && !val.trim()) {
        input?.focus();
        return;
      }
      close(val);
    });
    input?.focus();
    input?.select();
  });
}

/* ==================== Gliding Indicator & Smooth Details ==================== */
const tabResizeObservers = new WeakMap();

export function syncTabsScrollMask(tabsBar) {
  if (!tabsBar) return;
  const maxScroll = Math.max(0, tabsBar.scrollWidth - tabsBar.clientWidth);
  tabsBar.classList.toggle("has-scroll-left", tabsBar.scrollLeft > 4);
  tabsBar.classList.toggle("has-scroll-right", maxScroll - tabsBar.scrollLeft > 4);
}

export function bindTablistKeys(tabsBar) {
  if (!tabsBar || tabsBar.dataset.tablistBound) return;
  tabsBar.dataset.tablistBound = "1";
  const syncRoving = () => {
    const tabs = Array.from(tabsBar.querySelectorAll('[role="tab"]'));
    let hasSelected = false;
    tabs.forEach((tab) => {
      const active =
        tab.getAttribute("aria-selected") === "true" || tab.classList.contains("is-active");
      if (active) hasSelected = true;
      tab.tabIndex = active ? 0 : -1;
    });
    if (!hasSelected && tabs[0]) tabs[0].tabIndex = 0;
  };
  syncRoving();
  syncTabsScrollMask(tabsBar);
  tabsBar.addEventListener("scroll", () => syncTabsScrollMask(tabsBar), { passive: true });
  tabsBar.addEventListener("click", () => queueMicrotask(syncRoving));
  tabsBar.addEventListener("keydown", (e) => {
    const tabs = Array.from(tabsBar.querySelectorAll('[role="tab"]'));
    if (tabs.length < 2) return;
    const curIdx = tabs.indexOf(document.activeElement);
    if (curIdx < 0) return;
    let nextIdx = -1;
    if (e.key === "ArrowRight") nextIdx = (curIdx + 1) % tabs.length;
    else if (e.key === "ArrowLeft") nextIdx = (curIdx - 1 + tabs.length) % tabs.length;
    else if (e.key === "Home") nextIdx = 0;
    else if (e.key === "End") nextIdx = tabs.length - 1;
    if (nextIdx >= 0) {
      e.preventDefault();
      tabs.forEach((tab, idx) => {
        tab.tabIndex = idx === nextIdx ? 0 : -1;
      });
      tabs[nextIdx].focus();
      tabs[nextIdx].click();
      tabs[nextIdx].scrollIntoView({ inline: "nearest", block: "nearest" });
      syncTabsScrollMask(tabsBar);
    }
  });
}

export function bindRovingListbox(listEl, optionSelector) {
  if (!listEl) return;
  const syncRoving = () => {
    const options = Array.from(listEl.querySelectorAll(optionSelector));
    if (options.length === 0) return;
    let activeIdx = options.findIndex(
      (el) => el.getAttribute("aria-selected") === "true" || el.classList.contains("is-selected"),
    );
    if (activeIdx < 0) activeIdx = 0;
    options.forEach((el, idx) => {
      el.tabIndex = idx === activeIdx ? 0 : -1;
    });
  };
  syncRoving();
  if (listEl.dataset.rovingBound) return;
  listEl.dataset.rovingBound = "1";
  listEl.addEventListener("keydown", (e) => {
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) return;
    const options = Array.from(listEl.querySelectorAll(optionSelector));
    if (options.length === 0) return;
    const curIdx = options.indexOf(document.activeElement);
    if (curIdx < 0) return;
    e.preventDefault();
    let nextIdx = curIdx;
    if (e.key === "ArrowDown") nextIdx = (curIdx + 1) % options.length;
    else if (e.key === "ArrowUp") nextIdx = (curIdx - 1 + options.length) % options.length;
    else if (e.key === "Home") nextIdx = 0;
    else if (e.key === "End") nextIdx = options.length - 1;
    options.forEach((el, idx) => {
      el.tabIndex = idx === nextIdx ? 0 : -1;
    });
    options[nextIdx].focus();
    options[nextIdx].scrollIntoView({ block: "nearest" });
  });
}

export function positionTabIndicator(tabsBar, animate = true) {
  if (!tabsBar) return;
  let indicator = tabsBar.querySelector(".df-tab-indicator");
  if (!indicator) {
    indicator = document.createElement("span");
    indicator.className = "df-tab-indicator";
    indicator.setAttribute("aria-hidden", "true");
    tabsBar.appendChild(indicator);
  }
  if (!tabResizeObservers.has(tabsBar) && typeof ResizeObserver === "function") {
    const ro = new ResizeObserver(() => {
      if (tabsBar.isConnected) {
        positionTabIndicator(tabsBar, false);
        syncTabsScrollMask(tabsBar);
      }
    });
    ro.observe(tabsBar);
    tabResizeObservers.set(tabsBar, ro);
  }
  syncTabsScrollMask(tabsBar);
  const active = tabsBar.querySelector(".df-tab.is-active");
  if (!active) {
    indicator.style.opacity = "0";
    return;
  }
  const left = active.offsetLeft + 6;
  const width = Math.max(0, active.offsetWidth - 12);
  if (!animate || prefersReducedMotion()) {
    indicator.style.transition = "none";
  } else {
    indicator.style.transition = "";
  }
  indicator.style.opacity = "1";
  indicator.style.transform = `translateX(${left}px) scaleX(${width})`;
  if (!animate) {
    void indicator.offsetWidth;
    indicator.style.transition = "";
  }
}

const detailsAnimations = new WeakMap();

export function cancelDetailsAnimations(root) {
  if (!root) return;
  root.querySelectorAll("details.df-details").forEach((det) => {
    const anim = detailsAnimations.get(det);
    if (anim) {
      anim.cancel();
      detailsAnimations.delete(det);
    }
    det.classList.remove("is-closing");
    det.style.height = "";
    det.style.overflow = "";
    delete det.dataset.animState;
  });
}

export function bindAnimatedDetails(root) {
  if (!root) return;
  root.querySelectorAll("details.df-details").forEach((det) => {
    if (det.dataset.animBound) return;
    det.dataset.animBound = "1";
    const summary = det.querySelector("summary");
    if (!summary) return;
    summary.addEventListener("click", (e) => {
      if (prefersReducedMotion() || typeof det.animate !== "function") return;
      e.preventDefault();
      const prevAnim = detailsAnimations.get(det);
      const wasClosing = det.dataset.animState === "closing";
      const startHeight = det.offsetHeight;
      if (prevAnim) {
        prevAnim.cancel();
        detailsAnimations.delete(det);
      }

      const shouldClose = det.open && !wasClosing;
      if (shouldClose) {
        det.dataset.animState = "closing";
        det.classList.add("is-closing");
        const endHeight = summary.offsetHeight + 2;
        det.style.overflow = "hidden";
        const anim = det.animate([{ height: `${startHeight}px` }, { height: `${endHeight}px` }], {
          duration: 170,
          easing: "cubic-bezier(0.16, 1, 0.3, 1)",
        });
        detailsAnimations.set(det, anim);
        anim.onfinish = () => {
          if (detailsAnimations.get(det) !== anim) return;
          detailsAnimations.delete(det);
          det.open = false;
          det.classList.remove("is-closing");
          det.style.height = "";
          det.style.overflow = "";
          delete det.dataset.animState;
        };
      } else {
        det.dataset.animState = "opening";
        det.classList.remove("is-closing");
        det.open = true;
        det.style.height = "";
        const endHeight = det.offsetHeight;
        det.style.overflow = "hidden";
        const anim = det.animate([{ height: `${startHeight}px` }, { height: `${endHeight}px` }], {
          duration: 190,
          easing: "cubic-bezier(0.16, 1, 0.3, 1)",
        });
        detailsAnimations.set(det, anim);
        anim.onfinish = () => {
          if (detailsAnimations.get(det) !== anim) return;
          detailsAnimations.delete(det);
          det.style.height = "";
          det.style.overflow = "";
          delete det.dataset.animState;
        };
      }
    });
  });
}

export function renderEmptyState({ iconName, title, hint = "", actionHtml = "", compact = false }) {
  return `
    <div class="df-empty ${compact ? "is-compact" : ""}">
      ${iconName ? `<div class="df-empty-icon">${icon(iconName)}</div>` : ""}
      <div class="df-empty-title">${esc(title)}</div>
      ${hint ? `<div class="df-empty-hint">${esc(hint)}</div>` : ""}
      ${actionHtml ? `<div class="df-empty-actions">${actionHtml}</div>` : ""}
    </div>
  `;
}

export function renderSkeletonRows(count = 4) {
  return `<div class="df-skeleton-stack" aria-hidden="true">${Array.from(
    { length: count },
    (_, i) =>
      `<div class="df-skeleton-row" style="animation-delay:${i * 65}ms">
        <span class="df-skeleton-avatar"></span>
        <div class="df-skeleton-body">
          <div class="df-skeleton-line is-wide" style="width:${62 + ((i * 11) % 24)}%"></div>
          <div class="df-skeleton-line is-short" style="width:${32 + ((i * 9) % 22)}%"></div>
        </div>
        <span class="df-skeleton-pill"></span>
      </div>`,
  ).join("")}</div>`;
}

export function renderLoadingState({
  title = "",
  hint = "",
  iconName = "sparkles",
  variant = "card",
  rows = 4,
} = {}) {
  const label = title || t("common.loading");
  if (variant === "inline") {
    return `
      <div class="df-loading-inline" role="status" aria-live="polite">
        <span class="df-loading-orb-sm" aria-hidden="true"></span>
        <span class="df-loading-inline-text">${esc(label)}</span>
        <span class="df-loading-dots" aria-hidden="true"><i></i><i></i><i></i></span>
      </div>
    `;
  }
  return `
    <section class="df-card df-card-tight df-loading-card" role="status" aria-live="polite" aria-busy="true">
      <div class="df-loading-rail" aria-hidden="true"><span></span></div>
      <div class="df-loading-head">
        <div class="df-loading-badge" aria-hidden="true">
          <span class="df-loading-badge-ring"></span>
          ${icon(iconName)}
        </div>
        <div class="df-loading-meta">
          <div class="df-loading-title">
            <span>${esc(label)}</span>
            <span class="df-loading-dots" aria-hidden="true"><i></i><i></i><i></i></span>
          </div>
          ${hint ? `<div class="df-loading-hint">${esc(hint)}</div>` : ""}
        </div>
      </div>
      ${rows > 0 ? renderSkeletonRows(rows) : ""}
    </section>
  `;
}

export function animateCountValue(el, targetText) {
  if (!el || typeof targetText !== "string") return;
  if (prefersReducedMotion() || typeof requestAnimationFrame !== "function") {
    el.textContent = targetText;
    return;
  }
  const match = targetText.match(/^(\d[\d,]*)(\s*\/\s*\d[\d,]*)?$/);
  if (!match) {
    el.textContent = targetText;
    return;
  }
  const targetNum = Number(match[1].replace(/,/g, ""));
  const suffix = match[2] || "";
  if (!Number.isFinite(targetNum) || targetNum <= 0) {
    el.textContent = targetText;
    return;
  }
  const startTs = performance.now();
  const duration = Math.min(520, Math.max(260, 220 + Math.log10(targetNum + 1) * 110));
  const token = String(startTs);
  el.dataset.countAnim = token;
  const tick = (now) => {
    if (!el.isConnected || el.dataset.countAnim !== token) return;
    const progress = Math.min(1, (now - startTs) / duration);
    const eased = 1 - (1 - progress) ** 3;
    const current = Math.round(targetNum * eased);
    el.textContent = `${formatNumber(current)}${suffix}`;
    if (progress < 1) {
      requestAnimationFrame(tick);
    } else {
      el.textContent = targetText;
      delete el.dataset.countAnim;
    }
  };
  el.textContent = `0${suffix}`;
  requestAnimationFrame(tick);
}

const ICONS = {
  overview:
    '<svg aria-hidden="true" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="9" rx="1.5"/><rect x="14" y="3" width="7" height="5" rx="1.5"/><rect x="14" y="12" width="7" height="9" rx="1.5"/><rect x="3" y="16" width="7" height="5" rx="1.5"/></svg>',
  tasks:
    '<svg aria-hidden="true" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="m7 9 1.5 1.5L11 8"/><path d="M13 9h4"/><path d="m7 14 1.5 1.5L11 13"/><path d="M13 14h4"/></svg>',
  agents:
    '<svg aria-hidden="true" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="7" y="7" width="10" height="10" rx="2"/><path d="M9 3v4M15 3v4M9 17v4M15 17v4M3 9h4M3 15h4M17 9h4M17 15h4"/></svg>',
  remote:
    '<svg aria-hidden="true" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="4" width="20" height="14" rx="2"/><path d="M8 20h8"/><path d="M12 18v2"/><path d="m9 11 2 2 4-4"/></svg>',
  trajectories:
    '<svg aria-hidden="true" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><polyline points="22 12 18 12 15 21 9 3 6 12 2 12"/></svg>',
  evals:
    '<svg aria-hidden="true" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 3v18h18"/><path d="m19 9-5 5-4-4-3 3"/></svg>',
  collaboration:
    '<svg aria-hidden="true" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="5" cy="12" r="3"/><circle cx="19" cy="5" r="3"/><circle cx="19" cy="19" r="3"/><path d="M8 12h4V5h4m-4 7v7h4"/></svg>',
  access:
    '<svg aria-hidden="true" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M12 2 3 6v6q0 6 9 10 9-4 9-10V6Z"/><path d="m8 12 3 3 5-6"/></svg>',
  sync: '<svg aria-hidden="true" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16"/><path d="M16 16h5v5"/></svg>',
  docs: '<svg aria-hidden="true" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H19a1 1 0 0 1 1 1v18a1 1 0 0 1-1 1H6.5a1 1 0 0 1 0-5H20"/></svg>',
  search:
    '<svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg>',
  refresh:
    '<svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M8 16H3v5"/></svg>',
  sun: '<svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2"/><path d="M12 20v2"/><path d="m4.93 4.93 1.41 1.41"/><path d="m17.66 17.66 1.41 1.41"/><path d="M2 12h2"/><path d="M20 12h2"/><path d="m6.34 17.66-1.41 1.41"/><path d="m19.07 4.93-1.41 1.41"/></svg>',
  moon: '<svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/></svg>',
  logout:
    '<svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/></svg>',
  menu: '<svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><line x1="4" y1="7" x2="20" y2="7"/><line x1="4" y1="12" x2="20" y2="12"/><line x1="4" y1="17" x2="20" y2="17"/></svg>',
  panelLeftClose:
    '<svg aria-hidden="true" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect width="18" height="18" x="3" y="3" rx="2"/><path d="M9 3v18"/><path d="m16 15-3-3 3-3"/></svg>',
  panelLeftOpen:
    '<svg aria-hidden="true" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect width="18" height="18" x="3" y="3" rx="2"/><path d="M9 3v18"/><path d="m14 9 3 3-3 3"/></svg>',
  close:
    '<svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>',
  chevron:
    '<svg aria-hidden="true" class="df-chevron" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m9 18 6-6-6-6"/></svg>',
  send: '<svg aria-hidden="true" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m22 2-7 20-4-9-9-4Z"/><path d="M22 2 11 13"/></svg>',
  camera:
    '<svg aria-hidden="true" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z"/><circle cx="12" cy="13" r="3"/></svg>',
  trash:
    '<svg aria-hidden="true" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/></svg>',
  download:
    '<svg aria-hidden="true" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>',
  copy: '<svg aria-hidden="true" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>',
  check:
    '<svg aria-hidden="true" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>',
  eye: '<svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0"/><circle cx="12" cy="12" r="3"/></svg>',
  eyeOff:
    '<svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M10.733 5.076a10.744 10.744 0 0 1 11.205 6.575 1 1 0 0 1 0 .696 10.747 10.747 0 0 1-1.444 2.49"/><path d="M14.084 14.158a3 3 0 0 1-4.242-4.242"/><path d="M17.479 17.499a10.75 10.75 0 0 1-15.417-5.151 1 1 0 0 1 0-.696 10.75 10.75 0 0 1 4.446-5.143"/><path d="m2 2 20 20"/></svg>',
  globe:
    '<svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20"/><path d="M2 12h20"/></svg>',
  alert:
    '<svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>',
  keyboard:
    '<svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="4" width="20" height="16" rx="2"/><path d="M6 8h.01"/><path d="M10 8h.01"/><path d="M14 8h.01"/><path d="M18 8h.01"/><path d="M8 12h.01"/><path d="M12 12h.01"/><path d="M16 12h.01"/><path d="M7 16h10"/></svg>',
  arrowLeft:
    '<svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m12 19-7-7 7-7"/><path d="M19 12H5"/></svg>',
  arrowRight:
    '<svg aria-hidden="true" class="df-arrow-right" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14"/><path d="m12 5 7 7-7 7"/></svg>',
  archive:
    '<svg aria-hidden="true" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect width="20" height="5" x="2" y="3" rx="1"/><path d="M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8"/><path d="M10 12h4"/></svg>',
  more: '<svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/></svg>',
  clock:
    '<svg aria-hidden="true" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>',
  server:
    '<svg aria-hidden="true" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect width="20" height="8" x="2" y="2" rx="2"/><rect width="20" height="8" x="2" y="14" rx="2"/><line x1="6" x2="6.01" y1="6" y2="6"/><line x1="6" x2="6.01" y1="18" y2="18"/></svg>',
  hardDrive:
    '<svg aria-hidden="true" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><line x1="22" x2="2" y1="12" y2="12"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/><line x1="6" x2="6.01" y1="16" y2="16"/><line x1="10" x2="10.01" y1="16" y2="16"/></svg>',
  zap: '<svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 14a1 1 0 0 1-.78-1.63l9.9-10.2a.5.5 0 0 1 .86.46l-1.92 6.02A1 1 0 0 0 13 10h7a1 1 0 0 1 .78 1.63l-9.9 10.2a.5.5 0 0 1-.86-.46l1.92-6.02A1 1 0 0 0 11 14z"/></svg>',
  sparkles:
    '<svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z"/><path d="M20 3v4"/><path d="M22 5h-4"/></svg>',
  activity:
    '<svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M22 12h-2.48a2 2 0 0 0-1.93 1.46l-2.35 8.36a.25.25 0 0 1-.48 0L9.24 2.18a.25.25 0 0 0-.48 0l-2.35 8.36A2 2 0 0 1 4.49 12H2"/></svg>',
  layers:
    '<svg aria-hidden="true" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="m12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83Z"/><path d="m22 17.65-9.17 4.16a2 2 0 0 1-1.66 0L2 17.65"/><path d="m22 12.65-9.17 4.16a2 2 0 0 1-1.66 0L2 12.65"/></svg>',
  shieldCheck:
    '<svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/><path d="m9 12 2 2 4-4"/></svg>',
  alertTriangle:
    '<svg aria-hidden="true" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"/><path d="M12 9v4"/><path d="M12 17h.01"/></svg>',
  checkCircle:
    '<svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="m9 12 2 2 4-4"/></svg>',
  xCircle:
    '<svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="m15 9-6 6"/><path d="m9 9 6 6"/></svg>',
  cpu: '<svg aria-hidden="true" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect width="16" height="16" x="4" y="4" rx="2"/><rect width="6" height="6" x="9" y="9" rx="1"/><path d="M15 2v2"/><path d="M15 20v2"/><path d="M2 15h2"/><path d="M2 9h2"/><path d="M20 15h2"/><path d="M20 9h2"/><path d="M9 2v2"/><path d="M9 20v2"/></svg>',
  radio:
    '<svg aria-hidden="true" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4.9 19.1C1 15.2 1 8.8 4.9 4.9"/><path d="M7.8 16.2c-2.3-2.3-2.3-6.1 0-8.5"/><circle cx="12" cy="12" r="2"/><path d="M16.2 7.8c2.3 2.3 2.3 6.1 0 8.5"/><path d="M19.1 4.9C23 8.8 23 15.1 19.1 19"/></svg>',
  sliders:
    '<svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><line x1="21" x2="14" y1="4" y2="4"/><line x1="10" x2="3" y1="4" y2="4"/><line x1="21" x2="12" y1="12" y2="12"/><line x1="8" x2="3" y1="12" y2="12"/><line x1="21" x2="16" y1="20" y2="20"/><line x1="12" x2="3" y1="20" y2="20"/><line x1="14" x2="14" y1="2" y2="6"/><line x1="8" x2="8" y1="10" y2="14"/><line x1="16" x2="16" y1="18" y2="22"/></svg>',
  link: '<svg aria-hidden="true" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>',
  terminal:
    '<svg aria-hidden="true" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><polyline points="4 17 10 11 4 5"/><line x1="12" x2="20" y1="19" y2="19"/></svg>',
  externalLink:
    '<svg aria-hidden="true" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/></svg>',
  arrowLeftRight:
    '<svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M8 3 4 7l4 4"/><path d="M4 7h16"/><path d="m16 21 4-4-4-4"/><path d="M20 17H4"/></svg>',
  play: '<svg aria-hidden="true" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="6 3 20 12 6 21 6 3"/></svg>',
  stop: '<svg aria-hidden="true" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="6" y="6" width="12" height="12" rx="1.5"/></svg>',
  arrowUp:
    '<svg aria-hidden="true" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12 7-7 7 7"/><path d="M12 19V5"/></svg>',
  arrowDown:
    '<svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 5v14"/><path d="m19 12-7 7-7-7"/></svg>',
  listPlus:
    '<svg aria-hidden="true" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M11 12H3"/><path d="M16 6H3"/><path d="M16 18H3"/><path d="M18 9v6"/><path d="M21 12h-6"/></svg>',
  brain:
    '<svg aria-hidden="true" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 5a3 3 0 1 0-5.997.125 4 4 0 0 0-2.526 5.77 4 4 0 0 0 .556 6.588A4 4 0 1 0 12 18Z"/><path d="M12 5a3 3 0 1 1 5.997.125 4 4 0 0 1 2.526 5.77 4 4 0 0 1-.556 6.588A4 4 0 1 1 12 18Z"/><path d="M15 13a4.5 4.5 0 0 1-3-4 4.5 4.5 0 0 1-3 4"/></svg>',
  wrench:
    '<svg aria-hidden="true" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/></svg>',
  edit: '<svg aria-hidden="true" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/></svg>',
  messageSquare:
    '<svg aria-hidden="true" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>',
  messageSquarePlus:
    '<svg aria-hidden="true" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/><path d="M12 7v6"/><path d="M9 10h6"/></svg>',
};

export function icon(name) {
  return ICONS[name] || "";
}
