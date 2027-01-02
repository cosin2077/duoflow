import { t } from "./i18n.js";

function resolveApiBase() {
  const meta = document.querySelector('meta[name="duoflow-console-base"]')?.getAttribute("content");
  const base = (meta || window.location.pathname).replace(/\/+$/, "");
  if (base.endsWith("/api/console")) {
    return base.slice(0, -"/console".length);
  }
  if (base.endsWith("/console")) {
    const prefix = base.slice(0, -"/console".length);
    return `${prefix}/api`;
  }
  return "/api";
}

export const API_BASE = resolveApiBase();
export const DOCS_URL = `${API_BASE}/docs/`;

let csrfToken = "";
let onUnauthorized = null;

export function setCsrfToken(token) {
  csrfToken = token || "";
}

export function setUnauthorizedHandler(fn) {
  onUnauthorized = fn;
}

export async function apiRequest(path, options = {}) {
  const method = (options.method || "GET").toUpperCase();
  const timeoutMs = Number(options.timeoutMs ?? 30_000);
  const headers = {
    accept: "application/json",
    ...(options.headers || {}),
  };
  let body = options.body;
  if (body !== undefined && typeof body !== "string") {
    headers["content-type"] = "application/json";
    body = JSON.stringify(body);
  }
  if (csrfToken && !["GET", "HEAD", "OPTIONS"].includes(method)) {
    headers["x-duoflow-csrf"] = csrfToken;
  }

  const controller = typeof AbortController === "function" ? new AbortController() : null;
  let timedOut = false;
  const timer =
    controller && timeoutMs > 0
      ? setTimeout(() => {
          timedOut = true;
          controller.abort();
        }, timeoutMs)
      : null;

  let res;
  let text;
  try {
    res = await fetch(`${API_BASE}${path}`, {
      method,
      headers,
      body,
      credentials: "same-origin",
      ...(controller ? { signal: controller.signal } : {}),
    });
    text = await res.text();
  } catch (networkErr) {
    if (timer) clearTimeout(timer);
    const i18nKey = timedOut ? "error.timeout" : "error.network";
    const err = new Error(t(i18nKey));
    err.status = 0;
    err.code = timedOut ? "TIMEOUT" : "NETWORK_ERROR";
    err.i18nKey = i18nKey;
    err.cause = networkErr;
    throw err;
  } finally {
    if (timer) clearTimeout(timer);
  }

  const contentType = res.headers.get("content-type") || "";
  let data = null;
  const trimmedText = text.trim();
  const looksLikeHtml =
    contentType.includes("text/html") || /^<!doctype\b|^<html\b/i.test(trimmedText);
  if (trimmedText && !looksLikeHtml) {
    try {
      data = JSON.parse(trimmedText);
    } catch {
      data = { ok: false, error: trimmedText.slice(0, 240) };
    }
  }
  if (res.status === 401 && !options.skipAuthRedirect) {
    onUnauthorized?.();
  }
  if (!res.ok) {
    let message = data?.error || `HTTP ${res.status}`;
    let i18nKey = "";
    if (res.status === 429 || data?.code === "RATE_LIMITED") {
      i18nKey = "error.rateLimited";
      message = t(i18nKey);
    } else if (res.status === 403 && data?.code === "CSRF_FAILED") {
      i18nKey = "error.csrfFailed";
      message = t(i18nKey);
    }
    const err = new Error(message);
    err.status = res.status;
    err.code = data?.code;
    if (i18nKey) err.i18nKey = i18nKey;
    throw err;
  }
  return data;
}

export const api = {
  authMe: () => apiRequest("/console/auth/me", { skipAuthRedirect: true }),
  login: (payload) =>
    apiRequest("/console/auth/login", { method: "POST", body: payload, skipAuthRedirect: true }),
  logout: () => apiRequest("/console/auth/logout", { method: "POST", skipAuthRedirect: true }),
  overview: () => apiRequest("/console/overview"),

  // Remote Control & Fleet
  listClients: () => apiRequest("/remote-control/clients"),
  listConsoleClients: () => apiRequest("/console/clients"),
  archiveClient: (clientId, archived, clientName) =>
    apiRequest(`/console/clients/${encodeURIComponent(clientId)}/archive`, {
      method: "POST",
      body: { archived: Boolean(archived), ...(clientName ? { clientName } : {}) },
    }),
  listTasks: (params = {}) => {
    const qs = new URLSearchParams();
    if (params.limit) qs.set("limit", String(params.limit));
    for (const key of ["offset", "group", "source"])
      if (params[key] && params[key] !== "all") qs.set(key, String(params[key]));
    if (params.taskId) qs.set("taskId", params.taskId);
    if (params.status) qs.set("status", params.status);
    if (params.clientId) qs.set("clientId", params.clientId);
    const suffix = qs.toString() ? `?${qs}` : "";
    return apiRequest(`/remote-control/tasks${suffix}`);
  },
  getTask: (taskId) => apiRequest(`/remote-control/tasks/${encodeURIComponent(taskId)}`),
  createTask: (body) => apiRequest("/remote-control/tasks", { method: "POST", body }),
  cancelTask: (taskId) =>
    apiRequest(`/remote-control/tasks/${encodeURIComponent(taskId)}/cancel`, { method: "POST" }),
  openTaskStream: (taskId) =>
    new EventSource(`${API_BASE}/remote-control/tasks/${encodeURIComponent(taskId)}/stream`, {
      withCredentials: true,
    }),

  // Fast Path Tabs
  openTab: (clientId, bodyOrUrl) =>
    apiRequest(`/remote-control/clients/${encodeURIComponent(clientId)}/tabs`, {
      method: "POST",
      body: typeof bodyOrUrl === "string" ? { url: bodyOrUrl } : bodyOrUrl,
    }),
  closeTab: (clientId, tabId, force = false) =>
    apiRequest(
      `/remote-control/clients/${encodeURIComponent(clientId)}/tabs/${encodeURIComponent(tabId)}${force ? "?force=true" : ""}`,
      { method: "DELETE" },
    ),
  navigateTab: (clientId, tabId, url) =>
    apiRequest(
      `/remote-control/clients/${encodeURIComponent(clientId)}/tabs/${encodeURIComponent(tabId)}/navigate`,
      { method: "POST", body: { url } },
    ),
  screenshotTab: (clientId, tabId, body = { format: "jpeg", quality: 78 }) =>
    apiRequest(
      `/remote-control/clients/${encodeURIComponent(clientId)}/tabs/${encodeURIComponent(tabId)}/screenshot`,
      { method: "POST", body, timeoutMs: 45_000 },
    ),
  readTabContent: (clientId, tabId, body = { maxChars: 24000, includeLinks: true }) =>
    apiRequest(
      `/remote-control/clients/${encodeURIComponent(clientId)}/tabs/${encodeURIComponent(tabId)}/content`,
      { method: "POST", body, timeoutMs: 45_000 },
    ),
  evalTab: (clientId, tabId, expression) =>
    apiRequest(
      `/remote-control/clients/${encodeURIComponent(clientId)}/tabs/${encodeURIComponent(tabId)}/eval`,
      { method: "POST", body: { expression }, timeoutMs: 45_000 },
    ),

  // Client Conversations
  listClientConversations: (clientId, limitOrOpts = 50) => {
    const lim =
      typeof limitOrOpts === "object" && limitOrOpts !== null
        ? Number(limitOrOpts.limit || 50)
        : Number(limitOrOpts || 50);
    return apiRequest(
      `/remote-control/clients/${encodeURIComponent(clientId)}/conversations?limit=${encodeURIComponent(String(lim))}`,
    );
  },
  getClientConversation: (clientId, convId, opts = {}) => {
    const qs = new URLSearchParams();
    const includeToolCalls = opts?.includeToolCalls !== false;
    qs.set("includeToolCalls", includeToolCalls ? "true" : "false");
    if (typeof opts?.limit === "number" && Number.isFinite(opts.limit) && opts.limit > 0) {
      qs.set("limit", String(Math.min(500, Math.floor(opts.limit))));
    }
    if (
      typeof opts?.beforeIndex === "number" &&
      Number.isFinite(opts.beforeIndex) &&
      opts.beforeIndex >= 0
    ) {
      qs.set("beforeIndex", String(Math.floor(opts.beforeIndex)));
    }
    if (
      typeof opts?.afterIndex === "number" &&
      Number.isFinite(opts.afterIndex) &&
      opts.afterIndex >= 0
    ) {
      qs.set("afterIndex", String(Math.floor(opts.afterIndex)));
    }
    if (
      typeof opts?.aroundIndex === "number" &&
      Number.isFinite(opts.aroundIndex) &&
      opts.aroundIndex >= 0
    ) {
      qs.set("aroundIndex", String(Math.floor(opts.aroundIndex)));
    }
    if (opts?.mode === "summary" || opts?.mode === "full") {
      qs.set("mode", opts.mode);
    }
    if (opts?.filter === "errors" || opts?.filter === "compactions" || opts?.filter === "all") {
      qs.set("filter", opts.filter);
    }
    if (opts?.fresh) {
      qs.set("fresh", "1");
    }
    return apiRequest(
      `/remote-control/clients/${encodeURIComponent(clientId)}/conversations/${encodeURIComponent(convId)}?${qs}`,
    );
  },
  getClientConversationMessage: (clientId, convId, messageId, opts = {}) => {
    const qs = opts?.fresh ? "?fresh=1" : "";
    return apiRequest(
      `/remote-control/clients/${encodeURIComponent(clientId)}/conversations/${encodeURIComponent(convId)}/messages/${encodeURIComponent(messageId)}${qs}`,
    );
  },
  createClientConversation: (clientId, bodyOrTitle = {}) => {
    const body =
      typeof bodyOrTitle === "string"
        ? bodyOrTitle.trim()
          ? { title: bodyOrTitle.trim() }
          : {}
        : bodyOrTitle || {};
    return apiRequest(`/remote-control/clients/${encodeURIComponent(clientId)}/conversations`, {
      method: "POST",
      body,
    });
  },
  selectClientConversation: (clientId, convId, tabId) =>
    apiRequest(
      `/remote-control/clients/${encodeURIComponent(clientId)}/conversations/${encodeURIComponent(convId)}/select`,
      { method: "POST", body: tabId ? { tabId } : {} },
    ),
  renameClientConversation: (clientId, convId, title) =>
    apiRequest(
      `/remote-control/clients/${encodeURIComponent(clientId)}/conversations/${encodeURIComponent(convId)}`,
      { method: "PATCH", body: { title } },
    ),
  deleteClientConversation: (clientId, convId) =>
    apiRequest(
      `/remote-control/clients/${encodeURIComponent(clientId)}/conversations/${encodeURIComponent(convId)}`,
      { method: "DELETE" },
    ),

  // Trajectories
  listTrajectories: (params = {}) => {
    const qs = new URLSearchParams();
    qs.set("limit", String(params.limit || 500));
    if (params.outcome) qs.set("outcome", params.outcome);
    if (params.hasIssues) qs.set("hasIssues", "true");
    if (params.model) qs.set("model", params.model);
    if (params.origin) qs.set("origin", params.origin);
    if (params.extensionVersion) qs.set("extensionVersion", params.extensionVersion);
    if (params.client) qs.set("client", params.client);
    if (params.signal) qs.set("signal", params.signal);
    if (params.triageStatus) qs.set("triageStatus", params.triageStatus);
    return apiRequest(`/trajectories?${qs}`);
  },
  getTrajectory: (id, opts = {}) =>
    apiRequest(`/trajectories/${encodeURIComponent(id)}`, { timeoutMs: 120_000, ...opts }),
  getTrajectoryOverview: (id) =>
    apiRequest(`/trajectories/${encodeURIComponent(id)}/overview`, { timeoutMs: 45_000 }),
  getTrajectoryEvents: (id, params = {}) => {
    const qs = new URLSearchParams();
    if (params.filter) qs.set("filter", String(params.filter));
    if (params.offset !== undefined && params.offset !== null) {
      qs.set("offset", String(params.offset));
    }
    if (params.limit !== undefined && params.limit !== null) {
      qs.set("limit", String(params.limit));
    }
    if (params.tail) qs.set("tail", "1");
    const suffix = qs.toString() ? `?${qs}` : "";
    return apiRequest(`/trajectories/${encodeURIComponent(id)}/events${suffix}`, {
      timeoutMs: 45_000,
    });
  },
  getTrajectorySection: (id, section) =>
    apiRequest(`/trajectories/${encodeURIComponent(id)}/section/${encodeURIComponent(section)}`, {
      timeoutMs: 60_000,
    }),
  getTrajectoryDownloadUrl: (id) => `${API_BASE}/trajectories/${encodeURIComponent(id)}?download=1`,
  deleteTrajectory: (id) =>
    apiRequest(`/trajectories/${encodeURIComponent(id)}`, { method: "DELETE" }),
  updateTrajectoryAnnotation: (id, body) =>
    apiRequest(`/trajectories/${encodeURIComponent(id)}/annotation`, {
      method: "PUT",
      body,
    }),
  trajectoryAnalytics: (params = {}) => {
    const qs = new URLSearchParams();
    if (params.days !== undefined && params.days !== null) qs.set("days", String(params.days));
    if (params.model) qs.set("model", params.model);
    if (params.origin) qs.set("origin", params.origin);
    if (params.extensionVersion) qs.set("extensionVersion", params.extensionVersion);
    if (params.client) qs.set("client", params.client);
    if (params.outcome) qs.set("outcome", params.outcome);
    if (params.hasIssues) qs.set("hasIssues", "true");
    const suffix = qs.toString() ? `?${qs}` : "";
    return apiRequest(`/console/trajectories/analytics${suffix}`);
  },

  // Config Sync & Archives
  getConfigSyncMeta: () => apiRequest("/config-sync?metaOnly=1"),
  deleteConfigSyncVersion: (version) =>
    apiRequest(`/config-sync${version ? `?version=${encodeURIComponent(version)}` : ""}`, {
      method: "DELETE",
    }),
  listArchiveSnapshots: (limit = 50, cursor = "") =>
    apiRequest(
      `/backups/snapshots?limit=${limit}${cursor ? "&cursor=" + encodeURIComponent(cursor) : ""}`,
    ),
  deleteArchiveSnapshot: (id) =>
    apiRequest(`/backups/snapshots/${encodeURIComponent(id)}`, { method: "DELETE" }),

  // Evals Visualization
  listEvalRuns: (params = {}) => {
    const qs = new URLSearchParams();
    if (params.suite) qs.set("suite", params.suite);
    if (params.model) qs.set("model", params.model);
    if (params.extensionVersion) qs.set("extensionVersion", params.extensionVersion);
    if (params.verdict) qs.set("verdict", params.verdict);
    if (params.limit) qs.set("limit", String(params.limit));
    const suffix = qs.toString() ? `?${qs}` : "";
    return apiRequest(`/console/evals/runs${suffix}`);
  },
  getEvalRun: (runId) => apiRequest(`/console/evals/runs/${encodeURIComponent(runId)}`),
  compareEvalRuns: (baseId, headId) =>
    apiRequest(
      `/console/evals/compare?base=${encodeURIComponent(baseId)}&head=${encodeURIComponent(headId)}`,
    ),
  getEvalMatrix: (suite, params = {}) => {
    const qs = new URLSearchParams();
    qs.set("suite", suite);
    if (params.limit) qs.set("limit", String(params.limit));
    if (params.model) qs.set("model", params.model);
    if (params.verdict) qs.set("verdict", params.verdict);
    return apiRequest(`/console/evals/matrix?${qs}`);
  },
  patchEvalRun: (runId, body) =>
    apiRequest(`/console/evals/runs/${encodeURIComponent(runId)}`, {
      method: "PATCH",
      body,
    }),
  deleteEvalRun: (runId) =>
    apiRequest(`/console/evals/runs/${encodeURIComponent(runId)}`, {
      method: "DELETE",
    }),

  // Evals Phase 2: Runners & Live Jobs
  listEvalRunners: () => apiRequest("/console/evals/runners"),
  listEvalJobs: (params = {}) => {
    const qs = new URLSearchParams();
    if (params.suite) qs.set("suite", params.suite);
    if (params.status) qs.set("status", params.status);
    if (params.limit) qs.set("limit", String(params.limit));
    if (params.summaryOnly) qs.set("summaryOnly", "true");
    const suffix = qs.toString() ? `?${qs}` : "";
    return apiRequest(`/console/evals/jobs${suffix}`);
  },
  createEvalJob: (body) =>
    apiRequest("/console/evals/jobs", {
      method: "POST",
      body,
    }),
  getEvalJob: (jobId) => apiRequest(`/console/evals/jobs/${encodeURIComponent(jobId)}`),
  cancelEvalJob: (jobId) =>
    apiRequest(`/console/evals/jobs/${encodeURIComponent(jobId)}/cancel`, {
      method: "POST",
    }),
  openEvalJobStream: (jobId) =>
    new EventSource(`${API_BASE}/console/evals/jobs/${encodeURIComponent(jobId)}/stream`),

  // Live Running Trajectories (Phase 2)
  listLiveRuns: () => apiRequest("/console/live-runs"),
  getLiveRun: (runId) => apiRequest(`/console/live-runs/${encodeURIComponent(runId)}`),
};
