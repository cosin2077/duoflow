import { api } from "./api.js";
import { formatTabCount, getLocale, t } from "./i18n.js";
import {
  bindAnimatedDetails,
  esc,
  formatDuration,
  formatRelativeTime,
  icon,
  openConfirmDialog,
  openPromptDialog,
  positionTabIndicator,
  prettyJson,
  renderEmptyState,
  renderErrorBanner,
  renderSkeletonRows,
  safeCopy,
  setButtonBusy,
  showToast,
  statusPillClass,
} from "./utils.js";

const state = {
  selectedClientId: null,
  subTab: "agent", // agent | tabs | convs
  action: "agent.run",
  tabId: "",
  convMode: "last",
  convIdInput: "",
  openUrl: "",
  prompt: "",
  dispatching: false,
  activeTask: null,
  streamText: "",
  streamEvents: [],
  streamStatus: "closed", // live | reconnecting | closed
  streamStartedAt: 0,
  streamClock: null,
  eventSource: null,
  streamRaf: null,
  tasks: [],
  tasksLoaded: false,
  tasksLoading: false,
  tasksError: "",
  inspectedTaskId: null,
  // Fast Path state
  openTabUrl: "",
  screenshotDataUrl: null,
  screenshotMeta: "",
  screenshotJustCreated: false,
  streamJustCreated: false,
  fastPathOutputTitle: "",
  fastPathOutputText: "",
  evalTabId: null,
  evalExpr: "document.title",
  fastPathBusy: false,
  fastPathBusyKey: "",
  // Conversations state
  convs: [],
  convsLoading: false,
  convsError: "",
  selectedConvId: null,
  convDetail: null,
  convDetailLoading: false,
  convDetailError: "",
  convReqSeq: 0,
  lastContainer: null,
};

export function selectRemoteClient(clientId) {
  if (clientId && state.selectedClientId !== clientId) {
    state.selectedClientId = clientId;
    state.tabId = "";
    state.convs = [];
    state.convsError = "";
    state.selectedConvId = null;
    state.convDetail = null;
    state.convDetailError = "";
  }
}

export function getSelectedRemoteClientId() {
  return state.selectedClientId;
}

export function closeRemoteStream() {
  if (state.streamRaf) {
    cancelAnimationFrame(state.streamRaf);
    state.streamRaf = null;
  }
  if (state.streamClock) {
    clearInterval(state.streamClock);
    state.streamClock = null;
  }
  if (state.eventSource) {
    try {
      state.eventSource.close();
    } catch {
      // ignore
    }
    state.eventSource = null;
  }
  state.streamStatus = "closed";
}

function patchStreamDom() {
  const container = state.lastContainer;
  if (!container || !state.activeTask) return;
  const cardEl = container.querySelector(".df-stream-card");
  const isFailed = state.activeTask.status === "failed";
  cardEl?.classList.toggle("is-failed", isFailed);

  const errEl = container.querySelector("#rc-stream-error");
  if (errEl) {
    if (state.activeTask.error) {
      errEl.hidden = false;
      const span = errEl.querySelector("span");
      if (span) span.textContent = String(state.activeTask.error);
    } else {
      errEl.hidden = true;
    }
  }

  const outEl = container.querySelector("#rc-stream-output");
  if (outEl) {
    const pinnedBottom = outEl.scrollHeight - outEl.scrollTop - outEl.clientHeight < 36;
    const nextText =
      state.streamText ||
      state.activeTask.result ||
      state.activeTask.error ||
      (["completed", "failed", "cancelled"].includes(state.activeTask.status)
        ? "No output"
        : "Waiting for browser Agent output…");
    if (outEl.textContent !== nextText) {
      outEl.textContent = nextText;
      if (pinnedBottom) outEl.scrollTop = outEl.scrollHeight;
    }
  }
  const statusEl = container.querySelector("#rc-stream-status");
  if (statusEl) {
    statusEl.className = `df-pill ${statusPillClass(state.activeTask.status)}`;
    statusEl.textContent = state.activeTask.status;
  }
  const connEl = container.querySelector("#rc-stream-conn");
  if (connEl) {
    const label =
      state.streamStatus === "live"
        ? t("remote.streamLive")
        : state.streamStatus === "reconnecting"
          ? t("remote.streamReconnecting")
          : t("remote.streamClosed");
    const cls =
      state.streamStatus === "live"
        ? "df-pill-green"
        : state.streamStatus === "reconnecting"
          ? "df-pill-amber"
          : "";
    connEl.className = `df-pill ${cls}`;
    connEl.textContent = label;
  }
  const elapsedEl = container.querySelector("#rc-stream-elapsed");
  if (elapsedEl && state.streamStartedAt) {
    elapsedEl.textContent = formatDuration(Date.now() - state.streamStartedAt);
  }
  const eventsEl = container.querySelector("#rc-stream-events");
  if (eventsEl) {
    eventsEl.style.display = state.streamEvents.length > 0 ? "flex" : "none";
    eventsEl.innerHTML = state.streamEvents
      .map(
        (e) =>
          `<span class="df-pill ${e.kind === "tool" ? "df-pill-accent" : ""}">${esc(e.kind)}: ${esc(String(e.text).slice(0, 60))}</span>`,
      )
      .join("");
  }
  const cancelBtn = container.querySelector("#rc-cancel-active");
  if (cancelBtn) {
    const stillActive = !["completed", "failed", "cancelled"].includes(state.activeTask.status);
    cancelBtn.style.display = stillActive ? "" : "none";
  }
}

function scheduleStreamPatch() {
  if (state.streamRaf) return;
  state.streamRaf = requestAnimationFrame(() => {
    state.streamRaf = null;
    patchStreamDom();
  });
}

function attachTaskStream(taskId, onTerminal) {
  closeRemoteStream();
  state.streamText = "";
  state.streamEvents = [];
  state.streamStatus = "live";
  state.streamStartedAt = Date.now();
  const es = api.openTaskStream(taskId);
  state.eventSource = es;

  state.streamClock = setInterval(() => {
    if (state.streamStatus !== "closed") patchStreamDom();
  }, 1000);

  es.onopen = () => {
    state.streamStatus = "live";
    scheduleStreamPatch();
  };

  es.addEventListener("task", (e) => {
    try {
      const data = JSON.parse(e.data);
      const task = data?.task || (data?.taskId ? data : null);
      if (task) {
        state.activeTask = task;
        upsertTask(task);
        state.streamStatus = "live";
        if (task.finishedAt != null || ["completed", "failed", "cancelled"].includes(task.status)) {
          closeRemoteStream();
          patchStreamDom();
          if (task.status === "failed") {
            showToast(task.error || t("remote.toastTaskFailed"), "error");
          } else if (task.status === "cancelled") {
            showToast(t("remote.toastTaskCancelled"), "info");
          } else {
            showToast(t("remote.toastTaskCompleted"), "success");
          }
          onTerminal();
          return;
        }
        scheduleStreamPatch();
      }
    } catch {
      // ignore malformed frame
    }
  });

  es.addEventListener("delta", (e) => {
    try {
      const data = JSON.parse(e.data);
      const d = data?.delta || data || {};
      state.streamStatus = "live";
      if (d.kind === "text" && typeof d.text === "string") {
        state.streamText += d.text;
      } else if (d.kind === "tool" || d.kind === "tool_call" || d.kind === "status") {
        state.streamEvents.push({
          kind: d.kind,
          text: d.text || d.toolName || d.status || JSON.stringify(d),
          at: Date.now(),
        });
        if (state.streamEvents.length > 30) state.streamEvents.shift();
      }
      scheduleStreamPatch();
    } catch {
      // ignore
    }
  });

  es.addEventListener("done", () => {
    closeRemoteStream();
    patchStreamDom();
    onTerminal();
  });

  es.onerror = () => {
    if (state.eventSource === es && state.streamStatus !== "closed") {
      state.streamStatus = "reconnecting";
      scheduleStreamPatch();
    }
  };
}

function upsertTask(task) {
  if (!task?.taskId) return;
  const idx = state.tasks.findIndex((tItem) => tItem.taskId === task.taskId);
  if (idx >= 0) state.tasks[idx] = task;
  else state.tasks.unshift(task);
}

async function loadTasks(onDone) {
  if (state.tasksLoading) return;
  state.tasksLoading = true;
  state.tasksError = "";
  const startedAt = Date.now();
  try {
    const res = await api.listTasks({ limit: 30 });
    state.tasks = res.tasks || [];
    state.tasksLoaded = true;
  } catch (err) {
    state.tasksLoaded = true;
    state.tasksError = err.message || t("error.tasksLoadFailed");
    showToast(state.tasksError, "error");
  } finally {
    const elapsed = Date.now() - startedAt;
    if (elapsed < 360) await new Promise((r) => setTimeout(r, 360 - elapsed));
    state.tasksLoading = false;
    onDone?.();
  }
}

async function loadConversations(clientId, onDone) {
  if (!clientId) return;
  state.convsLoading = true;
  state.convsError = "";
  onDone();
  try {
    const res = await api.listClientConversations(clientId, 30);
    if (state.selectedClientId !== clientId) return;
    state.convs = res.conversations || [];
  } catch (err) {
    if (state.selectedClientId !== clientId) return;
    state.convsError = err.message || t("error.convsLoadFailed");
    state.convs = [];
    showToast(state.convsError, "error");
  } finally {
    state.convsLoading = false;
    onDone();
  }
}

async function loadConversationDetail(clientId, convId, onDone) {
  if (!clientId || !convId) return;
  const reqId = ++state.convReqSeq;
  state.selectedConvId = convId;
  state.convDetailLoading = true;
  state.convDetailError = "";
  onDone();
  try {
    const res = await api.getClientConversation(clientId, convId);
    if (reqId !== state.convReqSeq || state.selectedConvId !== convId) return;
    state.convDetail = res.conversation || res;
  } catch (err) {
    if (reqId !== state.convReqSeq || state.selectedConvId !== convId) return;
    state.convDetail = null;
    state.convDetailError = err.message || t("error.convDetailFailed");
    showToast(state.convDetailError, "error");
  } finally {
    if (reqId === state.convReqSeq) {
      state.convDetailLoading = false;
      onDone();
    }
  }
}

function isEditingInside(container) {
  const active = document.activeElement;
  if (!active || !container.contains(active)) return false;
  return ["INPUT", "TEXTAREA", "SELECT"].includes(active.tagName);
}

function formatConvShort(convId) {
  if (!convId) return "";
  const s = String(convId);
  return s.startsWith("conv_") ? s.slice(0, 14) : `conv:${s.slice(0, 14)}`;
}

export function renderRemoteView(container, ctx, opts = {}) {
  state.lastContainer = container;
  const clients = ctx.clients || [];
  const locale = getLocale();

  if (!state.tasksLoaded && !state.tasksLoading) {
    void loadTasks(() => {
      if (state.lastContainer === container && container.isConnected) {
        patchRecentTasksCard(container, ctx, locale);
      }
    });
  }

  const prevClientId = state.selectedClientId;
  if (clients.length > 0 && !clients.some((c) => c.clientId === state.selectedClientId)) {
    state.selectedClientId = clients[0].clientId;
  }
  if (clients.length === 0) {
    state.selectedClientId = null;
  }

  const selectedClient = clients.find((c) => c.clientId === state.selectedClientId) || null;
  const hasRoot = Boolean(container.querySelector("#rc-layout-root"));

  // On background 6s poll: update fleet list + Tabs badge/list in place without stealing focus!
  if (opts.isPoll && hasRoot) {
    const clientPresenceChanged = Boolean(prevClientId) !== Boolean(state.selectedClientId);
    if (!clientPresenceChanged || isEditingInside(container)) {
      patchFleetRail(container, ctx, locale);
      if (selectedClient) {
        const tabsBtn = container.querySelector('[data-subtab="tabs"]');
        if (tabsBtn) {
          tabsBtn.textContent = `${t("remote.tabTabs")} (${selectedClient.tabs.length})`;
          positionTabIndicator(container.querySelector(".df-tabs"), false);
        }
        if (state.subTab === "tabs" && !isEditingInside(container)) {
          renderSubTabBody(container, selectedClient, ctx, false);
        }
      }
      return;
    }
  }

  container.innerHTML = `
    <div class="df-remote-layout" id="rc-layout-root">
      <div class="df-fleet-rail">
        <div class="df-card-header">
          <div class="df-card-title">
            <span>${esc(t("remote.clients"))}</span>
            <span class="df-nav-badge ${clients.length > 0 ? "is-live" : ""}" id="rc-fleet-count">${clients.length}</span>
          </div>
          <button type="button" class="df-btn df-btn-ghost df-btn-sm df-btn-icon" id="rc-refresh-fleet" aria-label="${esc(t("common.refresh"))}" title="${esc(t("common.refresh"))}">
            ${icon("refresh")}
          </button>
        </div>
        <div class="df-scroll-pane" id="rc-fleet-list" role="listbox" aria-label="${esc(t("remote.clients"))}">
          ${renderFleetListMarkup(clients, locale)}
        </div>
      </div>

      <div class="df-remote-main" id="rc-remote-main">
        ${
          selectedClient
            ? `
          <div class="df-tabs" id="rc-tabs-bar" role="tablist">
            <button type="button" class="df-tab ${state.subTab === "agent" ? "is-active" : ""}" role="tab" aria-selected="${state.subTab === "agent"}" data-subtab="agent">${esc(t("remote.tabAgent"))}</button>
            <button type="button" class="df-tab ${state.subTab === "tabs" ? "is-active" : ""}" role="tab" aria-selected="${state.subTab === "tabs"}" data-subtab="tabs">${esc(t("remote.tabTabs"))} (${selectedClient.tabs.length})</button>
            <button type="button" class="df-tab ${state.subTab === "convs" ? "is-active" : ""}" role="tab" aria-selected="${state.subTab === "convs"}" data-subtab="convs">${esc(t("remote.tabConvs"))}</button>
          </div>
          <div class="df-remote-body" id="rc-remote-body"></div>`
            : renderNoClientPane(locale)
        }
      </div>
    </div>
  `;

  bindFleetEvents(container, ctx);

  if (selectedClient) {
    const tabsBar = container.querySelector("#rc-tabs-bar");
    positionTabIndicator(tabsBar, false);

    tabsBar?.querySelectorAll("[data-subtab]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const next = btn.getAttribute("data-subtab");
        if (state.subTab === next) return;
        state.subTab = next;
        tabsBar.querySelectorAll("[data-subtab]").forEach((el) => {
          const active = el === btn;
          el.classList.toggle("is-active", active);
          el.setAttribute("aria-selected", String(active));
        });
        positionTabIndicator(tabsBar, true);
        const curClient = (ctx.clients || []).find((c) => c.clientId === state.selectedClientId);
        if (!curClient) return;
        renderSubTabBody(container, curClient, ctx, true);
        if (next === "convs" && state.convs.length === 0 && !state.convsLoading) {
          void loadConversations(curClient.clientId, () => {
            if (state.subTab === "convs" && container.isConnected) {
              renderSubTabBody(container, curClient, ctx, false);
            }
          });
        }
      });
    });

    renderSubTabBody(container, selectedClient, ctx, false);
  } else {
    bindRecentTasksCard(container, ctx, locale);
  }
}

function renderSubTabBody(container, client, ctx, animate = false) {
  const bodyEl = container.querySelector("#rc-remote-body");
  if (!bodyEl) return;
  const locale = getLocale();
  const prevScroll = animate ? 0 : bodyEl.scrollTop;

  if (state.subTab === "agent") {
    bodyEl.innerHTML = renderAgentSubTab(client, locale);
  } else if (state.subTab === "tabs") {
    bodyEl.innerHTML = renderTabsSubTab(client);
  } else {
    bodyEl.innerHTML = renderConvsSubTab(client, locale);
  }

  bodyEl.scrollTop = prevScroll;

  if (animate) {
    bodyEl.classList.remove("df-view-enter");
    void bodyEl.offsetWidth;
    bodyEl.classList.add("df-view-enter");
  }

  if (state.subTab === "agent") {
    bindAgentSubTab(container, client, ctx);
    bindRecentTasksCard(container, ctx, locale);
  } else if (state.subTab === "tabs") {
    bindTabsSubTab(container, client, ctx);
  } else {
    bindConvsSubTab(container, client, ctx);
  }
}

function renderFleetListMarkup(clients, locale) {
  if (clients.length === 0) {
    return renderEmptyState({
      iconName: "remote",
      title: t("remote.noClients"),
      compact: true,
    });
  }
  return clients
    .map(
      (c) => `
    <div class="df-fleet-item ${c.clientId === state.selectedClientId ? "is-selected" : ""}" role="option" aria-selected="${c.clientId === state.selectedClientId}" tabindex="0" data-client-id="${esc(c.clientId)}">
      <div class="df-row-title">
        <span class="df-live-dot"></span>
        <span class="truncate">${esc(c.clientName || c.clientId)}</span>
      </div>
      <div class="df-row-meta">
        <span class="mono truncate" style="max-width:132px" title="${esc(c.clientId)}">${esc(c.clientId)}</span>
        <span>${esc(formatTabCount(c.tabs.length))}</span>
      </div>
      <div class="df-row-meta">
        <span>${esc(formatRelativeTime(c.updatedAt, locale))}</span>
      </div>
    </div>`,
    )
    .join("");
}

function patchFleetRail(container, ctx, locale) {
  const clients = ctx.clients || [];
  const countEl = container.querySelector("#rc-fleet-count");
  if (countEl) {
    countEl.textContent = String(clients.length);
    countEl.className = `df-nav-badge ${clients.length > 0 ? "is-live" : ""}`;
  }
  const listEl = container.querySelector("#rc-fleet-list");
  if (listEl && !listEl.contains(document.activeElement)) {
    const prevScroll = listEl.scrollTop;
    listEl.innerHTML = renderFleetListMarkup(clients, locale);
    listEl.scrollTop = prevScroll;
    bindFleetSelection(container, ctx);
  }
}

function bindFleetSelection(container, ctx) {
  container.querySelectorAll("[data-client-id]").forEach((el) => {
    const activate = () => {
      const nextId = el.getAttribute("data-client-id");
      selectRemoteClient(nextId);
      ctx.onSelectClient?.(nextId);
      renderRemoteView(container, ctx, { isPoll: false });
      if (state.subTab === "convs" && nextId) {
        const curClient = (ctx.clients || []).find((c) => c.clientId === nextId);
        if (curClient) {
          void loadConversations(nextId, () => {
            if (state.subTab === "convs" && container.isConnected) {
              renderSubTabBody(container, curClient, ctx, false);
            }
          });
        }
      }
    };
    el.addEventListener("click", activate);
    el.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        activate();
      }
    });
  });
}

function bindFleetEvents(container, ctx) {
  container.querySelector("#rc-refresh-fleet")?.addEventListener("click", (e) => {
    const btn = e.currentTarget;
    btn.classList.add("is-refreshing");
    btn.disabled = true;
    const started = Date.now();
    void Promise.resolve(ctx.refreshAll()).finally(() => {
      const wait = Math.max(0, 420 - (Date.now() - started));
      setTimeout(() => {
        btn.classList.remove("is-refreshing");
        btn.disabled = false;
      }, wait);
    });
  });
  bindFleetSelection(container, ctx);
}

function renderNoClientPane(locale) {
  return `
    <div class="df-remote-body">
      <div class="df-setup-card">
        <div style="display:flex;align-items:center;gap:10px">
          <div class="df-empty-icon" style="margin-bottom:0">${icon("remote")}</div>
          <div>
            <div style="font-size:14px;font-weight:600">${esc(t("remote.setupTitle"))}</div>
            <div class="muted" style="font-size:12px">${esc(t("remote.selectClient"))}</div>
          </div>
        </div>
        <div class="df-setup-steps">
          <div class="df-setup-step">
            <span class="df-step-num">1</span>
            <div style="font-size:12px;color:var(--text-secondary)">${esc(t("remote.setupStep1"))}</div>
          </div>
          <div class="df-setup-step">
            <span class="df-step-num">2</span>
            <div style="font-size:12px;color:var(--text-secondary)">${esc(t("remote.setupStep2"))}</div>
          </div>
          <div class="df-setup-step">
            <span class="df-step-num">3</span>
            <div style="font-size:12px;color:var(--text-secondary)">${esc(t("remote.setupStep3"))}</div>
          </div>
        </div>
      </div>
      <div id="rc-tasks-slot">${renderRecentTasksCard(locale)}</div>
    </div>
  `;
}

function renderComposerTargetSlot(client) {
  const tabs = client.tabs || [];
  return state.action !== "tab.open_run"
    ? `<select class="df-select" id="rc-tab" aria-label="${esc(t("remote.targetTab"))}" style="flex:1;min-width:190px">
        <option value="">${esc(t("remote.anyTab"))}</option>
        ${tabs
          .map(
            (tab) =>
              `<option value="${esc(tab.tabId)}" ${state.tabId === tab.tabId ? "selected" : ""}>#${esc(tab.tabId)} · ${esc(tab.title || tab.url || "Tab")}</option>`,
          )
          .join("")}
      </select>`
    : `<input class="df-input" id="rc-open-url" style="flex:1;min-width:220px" placeholder="${esc(t("remote.openUrlPlaceholder"))}" value="${esc(state.openUrl)}">`;
}

function renderAgentSubTab(client, locale) {
  const activeTask = state.activeTask;
  const activeRunning =
    activeTask && !["completed", "failed", "cancelled"].includes(activeTask.status);
  const connLabel =
    state.streamStatus === "live"
      ? t("remote.streamLive")
      : state.streamStatus === "reconnecting"
        ? t("remote.streamReconnecting")
        : t("remote.streamClosed");
  const connCls =
    state.streamStatus === "live"
      ? "df-pill-green"
      : state.streamStatus === "reconnecting"
        ? "df-pill-amber"
        : "";

  return `
    <div class="df-composer-box">
      <div class="df-composer-row">
        <select class="df-select" id="rc-action" aria-label="${esc(t("remote.action"))}">
          <option value="agent.run" ${state.action === "agent.run" ? "selected" : ""}>agent.run</option>
          <option value="agent.steer" ${state.action === "agent.steer" ? "selected" : ""}>agent.steer</option>
          <option value="tab.open_run" ${state.action === "tab.open_run" ? "selected" : ""}>tab.open_run</option>
        </select>
        <div id="rc-target-slot" style="flex:1;min-width:190px;display:flex">
          ${renderComposerTargetSlot(client)}
        </div>
        <select class="df-select" id="rc-conv-mode" aria-label="${esc(t("remote.convMode"))}">
          <option value="last" ${state.convMode === "last" ? "selected" : ""}>${esc(t("remote.convLast"))}</option>
          <option value="new" ${state.convMode === "new" ? "selected" : ""}>${esc(t("remote.convNew"))}</option>
          <option value="id" ${state.convMode === "id" ? "selected" : ""}>${esc(t("remote.convId"))}</option>
        </select>
        <input class="df-input mono" id="rc-conv-id" style="width:200px;${state.convMode === "id" ? "" : "display:none"}" placeholder="conversation_..." value="${esc(state.convIdInput)}">
      </div>
      <textarea class="df-textarea" id="rc-prompt" placeholder="${esc(t("remote.promptPlaceholder"))}">${esc(state.prompt)}</textarea>
      <div class="df-composer-footer">
        <span class="muted" style="font-size:12px;display:inline-flex;align-items:center;gap:6px">
          <span>${esc(t("remote.targetLabel"))}: <strong style="color:var(--text-secondary);font-weight:500">${esc(client.clientName || client.clientId)}</strong></span>
          <button type="button" class="df-btn df-btn-ghost df-btn-sm df-btn-icon" id="rc-copy-cid" aria-label="${esc(t("common.copyId"))}" title="${esc(client.clientId)}">${icon("copy")}</button>
        </span>
        <button type="button" class="df-btn df-btn-primary" id="rc-dispatch" ${state.dispatching ? "disabled" : ""}>
          ${state.dispatching ? '<span class="df-inline-spinner" aria-hidden="true"></span>' : icon("send")}
          <span>${esc(state.dispatching ? t("remote.dispatching") : t("remote.dispatch"))}</span>
        </button>
      </div>
    </div>

    ${
      activeTask
        ? `<div class="df-stream-card ${activeTask.status === "failed" ? "is-failed" : ""} ${state.streamJustCreated ? "is-entering" : ""}">
            <div class="df-card-header">
              <div class="df-card-title">
                <span class="df-pill ${statusPillClass(activeTask.status)}" id="rc-stream-status">${esc(activeTask.status)}</span>
                <span class="df-pill ${connCls}" id="rc-stream-conn">${esc(connLabel)}</span>
                <span class="mono">${esc(activeTask.taskId)}</span>
                <span class="muted mono" id="rc-stream-elapsed" style="font-size:11px">${state.streamStartedAt ? esc(formatDuration(Date.now() - state.streamStartedAt)) : ""}</span>
              </div>
              <div style="display:flex;gap:6px">
                <button type="button" class="df-btn df-btn-ghost df-btn-sm" id="rc-copy-stream">${icon("copy")}<span>${esc(t("common.copy"))}</span></button>
                <button type="button" class="df-btn df-btn-danger df-btn-sm" id="rc-cancel-active" style="${activeRunning ? "" : "display:none"}">${esc(t("remote.cancelTask"))}</button>
                <button type="button" class="df-btn df-btn-ghost df-btn-sm" id="rc-close-stream">${esc(t("common.close"))}</button>
              </div>
            </div>
            <div class="df-stream-error" id="rc-stream-error" role="alert" ${activeTask.error ? "" : "hidden"}>
              ${icon("alert")}
              <span>${esc(activeTask.error || "")}</span>
            </div>
            <div class="df-stream-output" id="rc-stream-output">${esc(
              state.streamText ||
                activeTask.result ||
                activeTask.error ||
                (activeRunning ? "Waiting for browser Agent output…" : "No output"),
            )}</div>
            <div class="df-stream-events" id="rc-stream-events" style="${state.streamEvents.length > 0 ? "" : "display:none"}">
              ${state.streamEvents
                .map(
                  (e) =>
                    `<span class="df-pill ${e.kind === "tool" ? "df-pill-accent" : ""}">${esc(e.kind)}: ${esc(String(e.text).slice(0, 60))}</span>`,
                )
                .join("")}
            </div>
          </div>`
        : ""
    }

    <div id="rc-tasks-slot">${renderRecentTasksCard(locale)}</div>
  `;
}

function renderRecentTasksCard(locale) {
  return `
    <div class="df-card df-card-tight">
      <div class="df-card-header">
        <div class="df-card-title">
          <span>${esc(t("remote.recentTasks"))}</span>
          <span class="df-nav-badge">${state.tasks.length}</span>
        </div>
        <button type="button" class="df-btn df-btn-ghost df-btn-sm df-btn-icon ${state.tasksLoading ? "is-refreshing" : ""}" id="rc-reload-tasks" aria-label="${esc(t("common.refresh"))}" title="${esc(t("common.refresh"))}" ${state.tasksLoading ? "disabled" : ""}>
          ${icon("refresh")}
        </button>
      </div>
      ${
        state.tasksError
          ? renderErrorBanner({
              message: `${t("error.tasksLoadFailed")}: ${state.tasksError}`,
              retryId: "rc-retry-tasks",
              compact: true,
            })
          : state.tasksLoading && !state.tasksLoaded
            ? renderSkeletonRows(3)
            : state.tasks.length === 0
              ? renderEmptyState({ title: t("remote.noTasks"), compact: true })
              : `<div class="df-list">
              ${state.tasks
                .map((task) => {
                  const isOpen = state.inspectedTaskId === task.taskId;
                  const canCancel =
                    task.finishedAt === null &&
                    !["completed", "failed", "cancelled"].includes(task.status);
                  return `
                    <div class="df-task-group">
                      <div class="df-row is-clickable ${isOpen ? "is-selected" : ""}" role="button" tabindex="0" aria-expanded="${isOpen}" data-inspect-task="${esc(task.taskId)}">
                        <div class="df-row-main">
                          <div class="df-row-title">
                            <span class="df-pill ${statusPillClass(task.status)}">${esc(task.status)}</span>
                            <span class="df-pill mono">${esc(task.action)}</span>
                            <span class="truncate">${esc(task.input?.text || task.taskId)}</span>
                          </div>
                          <div class="df-row-meta">
                            <span class="mono">${esc(task.taskId)}</span>
                            ${task.resolvedClientId ? `<span>${esc(task.resolvedClientId)}</span>` : ""}
                            <span>${esc(formatRelativeTime(task.createdAt, locale))}</span>
                          </div>
                        </div>
                        <div class="df-row-right">
                          ${
                            canCancel
                              ? `<button type="button" class="df-btn df-btn-danger df-btn-sm" data-cancel-task="${esc(task.taskId)}">${esc(t("remote.cancelTask"))}</button>`
                              : ""
                          }
                        </div>
                      </div>
                      <div class="df-collapse ${isOpen ? "is-open" : ""}" data-task-detail="${esc(task.taskId)}">
                        <div class="df-collapse-inner">
                          <div style="padding:10px 14px;background:var(--bg-panel);border-bottom:1px solid var(--border)">
                            ${task.result ? `<div style="margin-bottom:8px"><strong style="font-size:11.5px;color:var(--green-text)">Result</strong><pre class="df-pre">${esc(task.result)}</pre></div>` : ""}
                            ${task.error ? `<div style="margin-bottom:8px"><strong style="font-size:11.5px;color:var(--red-text)">Error</strong><pre class="df-pre">${esc(task.error)}</pre></div>` : ""}
                            <details class="df-details">
                              <summary>${icon("chevron")}<span>${esc(t("remote.taskPayloadJson"))}</span></summary>
                              <div class="df-details-body"><pre class="df-pre">${esc(prettyJson(task))}</pre></div>
                            </details>
                          </div>
                        </div>
                      </div>
                    </div>`;
                })
                .join("")}
            </div>`
      }
    </div>
  `;
}

function patchRecentTasksCard(container, ctx, locale) {
  const slot = container.querySelector("#rc-tasks-slot");
  if (!slot) return;
  slot.innerHTML = renderRecentTasksCard(locale);
  bindRecentTasksCard(container, ctx, locale);
}

function bindRecentTasksCard(container, ctx, locale) {
  const slot = container.querySelector("#rc-tasks-slot") || container;
  bindAnimatedDetails(slot);

  const reloadTasks = () => {
    const btn = slot.querySelector("#rc-reload-tasks");
    if (btn) {
      btn.classList.add("is-refreshing");
      btn.disabled = true;
    }
    void loadTasks(() => patchRecentTasksCard(container, ctx, locale));
  };
  slot.querySelector("#rc-reload-tasks")?.addEventListener("click", reloadTasks);
  slot.querySelector("#rc-retry-tasks")?.addEventListener("click", reloadTasks);

  slot.querySelectorAll("[data-inspect-task]").forEach((el) => {
    const toggle = (e) => {
      if (e?.target?.closest?.("[data-cancel-task]")) return;
      const id = el.getAttribute("data-inspect-task");
      state.inspectedTaskId = state.inspectedTaskId === id ? null : id;
      // Smooth in-place accordion toggle preserving focus!
      slot.querySelectorAll("[data-inspect-task]").forEach((row) => {
        const rid = row.getAttribute("data-inspect-task");
        const open = rid === state.inspectedTaskId;
        row.classList.toggle("is-selected", open);
        row.setAttribute("aria-expanded", String(open));
      });
      slot.querySelectorAll("[data-task-detail]").forEach((panel) => {
        const rid = panel.getAttribute("data-task-detail");
        panel.classList.toggle("is-open", rid === state.inspectedTaskId);
      });
    };
    el.addEventListener("click", toggle);
    el.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        toggle(e);
      }
    });
  });

  slot.querySelectorAll("[data-cancel-task]").forEach((btn) => {
    btn.addEventListener("click", async (e) => {
      e.stopPropagation();
      if (btn.disabled) return;
      const id = btn.getAttribute("data-cancel-task");
      setButtonBusy(btn, true);
      try {
        await api.cancelTask(id);
        showToast(t("remote.toastCancelRequested"), "info");
        void loadTasks(() => patchRecentTasksCard(container, ctx, locale));
      } catch (err) {
        setButtonBusy(btn, false);
        showToast(err.message || "Cancel failed", "error");
      }
    });
  });
}

function bindAgentSubTab(container, client, ctx) {
  const locale = getLocale();

  const bindTargetInput = () => {
    container.querySelector("#rc-tab")?.addEventListener("change", (e) => {
      state.tabId = e.target.value;
    });
    container.querySelector("#rc-open-url")?.addEventListener("input", (e) => {
      state.openUrl = e.target.value;
    });
  };
  bindTargetInput();

  // In-place patch on action / convMode change (zero scroll reset, zero focus loss!)
  container.querySelector("#rc-action")?.addEventListener("change", (e) => {
    state.action = e.target.value;
    const slot = container.querySelector("#rc-target-slot");
    if (slot) {
      slot.innerHTML = renderComposerTargetSlot(client);
      bindTargetInput();
    }
  });

  container.querySelector("#rc-conv-mode")?.addEventListener("change", (e) => {
    state.convMode = e.target.value;
    const idInput = container.querySelector("#rc-conv-id");
    if (idInput) {
      idInput.style.display = state.convMode === "id" ? "" : "none";
      if (state.convMode === "id") idInput.focus();
    }
  });

  container.querySelector("#rc-conv-id")?.addEventListener("input", (e) => {
    state.convIdInput = e.target.value;
  });

  container.querySelector("#rc-copy-cid")?.addEventListener("click", async (e) => {
    await safeCopy(client.clientId, e.currentTarget);
  });

  const promptEl = container.querySelector("#rc-prompt");
  promptEl?.addEventListener("input", (e) => {
    state.prompt = e.target.value;
  });

  const dispatch = async () => {
    if (state.dispatching) return;
    const text = state.prompt.trim();
    if (!text) {
      showToast("Please enter an instruction", "error");
      promptEl?.focus();
      return;
    }
    if (state.action === "tab.open_run" && !state.openUrl.trim()) {
      showToast("tab.open_run requires a target URL", "error");
      container.querySelector("#rc-open-url")?.focus();
      return;
    }
    state.dispatching = true;
    const btn = container.querySelector("#rc-dispatch");
    setButtonBusy(btn, true, t("remote.dispatching"));
    try {
      const payload = {
        action: state.action,
        target: {
          clientId: client.clientId,
          ...(state.action !== "tab.open_run" && state.tabId ? { tabId: state.tabId } : {}),
          conversation: {
            mode: state.convMode,
            ...(state.convMode === "id" && state.convIdInput.trim()
              ? { id: state.convIdInput.trim() }
              : {}),
          },
        },
        input: {
          text,
          ...(state.action === "tab.open_run" ? { url: state.openUrl.trim() } : {}),
        },
      };
      const res = await api.createTask(payload);
      state.activeTask = res.task;
      state.streamJustCreated = true;
      state.prompt = "";
      upsertTask(res.task);
      attachTaskStream(res.task.taskId, () => {
        void loadTasks(() => patchRecentTasksCard(container, ctx, locale));
        void ctx.refreshAll();
      });
      showToast(`Task ${res.task.taskId} dispatched`, "success");
    } catch (err) {
      showToast(err.message || "Dispatch failed", "error");
    } finally {
      state.dispatching = false;
      renderSubTabBody(container, client, ctx, false);
      state.streamJustCreated = false;
    }
  };

  container.querySelector("#rc-dispatch")?.addEventListener("click", () => void dispatch());
  promptEl?.addEventListener("keydown", (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
      e.preventDefault();
      void dispatch();
    }
  });

  container.querySelector("#rc-copy-stream")?.addEventListener("click", async (e) => {
    const text = state.streamText || state.activeTask?.result || state.activeTask?.error || "";
    if (!text) return;
    await safeCopy(text, e.currentTarget);
  });

  container.querySelector("#rc-cancel-active")?.addEventListener("click", async (e) => {
    const btn = e.currentTarget;
    if (!state.activeTask || btn.disabled) return;
    setButtonBusy(btn, true);
    try {
      const res = await api.cancelTask(state.activeTask.taskId);
      state.activeTask = res.task;
      showToast(t("remote.toastCancelRequested"), "info");
      patchStreamDom();
    } catch (err) {
      showToast(err.message || "Cancel failed", "error");
    } finally {
      setButtonBusy(btn, false);
    }
  });

  container.querySelector("#rc-close-stream")?.addEventListener("click", () => {
    closeRemoteStream();
    state.activeTask = null;
    renderSubTabBody(container, client, ctx, false);
  });
}

function renderTabsSubTab(client) {
  const tabs = client.tabs || [];
  return `
    <div class="df-composer-box" style="flex-direction:row;gap:8px;align-items:center;padding:10px 12px">
      <input class="df-input" id="fp-open-url" placeholder="${esc(t("remote.openTabPlaceholder"))}" value="${esc(state.openTabUrl)}">
      <button type="button" class="df-btn df-btn-primary" id="fp-open-btn" ${state.fastPathBusy ? "disabled" : ""}>${state.fastPathBusyKey === "open" ? '<span class="df-inline-spinner" aria-hidden="true"></span>' : ""}<span>${esc(t("remote.openTab"))}</span></button>
    </div>

    <div class="df-card df-card-tight">
      <div class="df-card-header">
        <div class="df-card-title"><span>${esc(t("remote.tabsCardPrefix"))} · ${esc(client.clientName || client.clientId)}</span><span class="df-nav-badge">${tabs.length}</span></div>
      </div>
      ${
        tabs.length === 0
          ? renderEmptyState({ title: t("remote.noTabs"), compact: true })
          : `<div class="df-list">
              ${tabs
                .map(
                  (tab) => `
                <div class="df-row df-tab-row">
                  <div class="df-row-main">
                    <div class="df-row-title">
                      <span class="df-pill mono">#${esc(tab.tabId)}</span>
                      <span class="df-pill ${statusPillClass(tab.state)}">${esc(tab.state || "ready")}</span>
                      <span class="truncate">${esc(tab.title || tab.url || "(untitled)")}</span>
                    </div>
                    <div class="df-row-meta">
                      <span class="mono truncate" style="max-width:440px">${esc(tab.url)}</span>
                      ${tab.activeConvId ? `<span class="mono">${esc(formatConvShort(tab.activeConvId))}</span>` : ""}
                    </div>
                  </div>
                  <div class="df-row-right df-tab-actions">
                    <button type="button" class="df-btn df-btn-sm" data-fp-shot="${esc(tab.tabId)}" ${state.fastPathBusy ? "disabled" : ""}>${state.fastPathBusyKey === `shot:${tab.tabId}` ? '<span class="df-inline-spinner" aria-hidden="true"></span>' : icon("camera")}<span>${esc(t("remote.screenshot"))}</span></button>
                    <button type="button" class="df-btn df-btn-sm" data-fp-content="${esc(tab.tabId)}" ${state.fastPathBusy ? "disabled" : ""}>${state.fastPathBusyKey === `content:${tab.tabId}` ? '<span class="df-inline-spinner" aria-hidden="true"></span>' : ""}<span>${esc(t("remote.readContent"))}</span></button>
                    <button type="button" class="df-btn df-btn-sm" data-fp-nav="${esc(tab.tabId)}" ${state.fastPathBusy ? "disabled" : ""}>${state.fastPathBusyKey === `nav:${tab.tabId}` ? '<span class="df-inline-spinner" aria-hidden="true"></span>' : ""}<span>${esc(t("remote.navigate"))}</span></button>
                    <button type="button" class="df-btn df-btn-sm" data-fp-eval="${esc(tab.tabId)}">${esc(t("remote.eval"))}</button>
                    <button type="button" class="df-btn df-btn-accent-subtle df-btn-sm" data-fp-agent="${esc(tab.tabId)}">${esc(t("remote.useForAgent"))}</button>
                    <button type="button" class="df-btn df-btn-ghost-danger df-btn-sm df-btn-icon" data-fp-close="${esc(tab.tabId)}" ${state.fastPathBusy ? "disabled" : ""} aria-label="${esc(t("remote.closeTab"))}" title="${esc(t("remote.closeTab"))}">${state.fastPathBusyKey === `close:${tab.tabId}` ? '<span class="df-inline-spinner" aria-hidden="true"></span>' : icon("close")}</button>
                  </div>
                </div>
                <div class="df-collapse ${state.evalTabId === tab.tabId ? "is-open" : ""}" data-eval-drawer="${esc(tab.tabId)}">
                  <div class="df-collapse-inner">
                    <div style="padding:10px 14px;background:var(--bg-panel);border-bottom:1px solid var(--border);display:flex;gap:8px;align-items:center">
                      <input class="df-input mono" data-eval-input="${esc(tab.tabId)}" value="${esc(state.evalExpr)}" placeholder="JavaScript expression (Enter to run)">
                      <button type="button" class="df-btn df-btn-primary df-btn-sm" data-eval-run="${esc(tab.tabId)}" ${state.fastPathBusy ? "disabled" : ""}>${state.fastPathBusyKey === `eval:${tab.tabId}` ? '<span class="df-inline-spinner" aria-hidden="true"></span>' : ""}<span>${esc(t("remote.runBtn"))}</span></button>
                      <button type="button" class="df-btn df-btn-ghost df-btn-sm" data-eval-cancel="${esc(tab.tabId)}">${esc(t("common.close"))}</button>
                    </div>
                  </div>
                </div>`,
                )
                .join("")}
            </div>`
      }
    </div>

    ${
      state.screenshotDataUrl
        ? `<div class="df-shot-card ${state.screenshotJustCreated ? "is-entering" : ""}">
            <div class="df-card-header">
              <div class="df-card-title">${icon("camera")} <span>${esc(state.screenshotMeta)}</span></div>
              <div style="display:flex;gap:6px">
                <a class="df-btn df-btn-sm" href="${esc(state.screenshotDataUrl)}" download="duoflow-screenshot.jpg">${icon("download")}<span>${esc(t("remote.download"))}</span></a>
                <button type="button" class="df-btn df-btn-ghost df-btn-sm" id="fp-clear-shot">${esc(t("common.close"))}</button>
              </div>
            </div>
            <img class="df-shot-img" src="${esc(state.screenshotDataUrl)}" alt="Tab screenshot">
          </div>`
        : ""
    }

    ${
      state.fastPathOutputText
        ? `<div class="df-card df-card-tight">
            <div class="df-card-header">
              <div class="df-card-title">${esc(state.fastPathOutputTitle)}</div>
              <div style="display:flex;gap:6px">
                <button type="button" class="df-btn df-btn-ghost df-btn-sm" id="fp-copy-out">${icon("copy")}<span>${esc(t("common.copy"))}</span></button>
                <button type="button" class="df-btn df-btn-ghost df-btn-sm" id="fp-clear-out">${esc(t("common.close"))}</button>
              </div>
            </div>
            <div style="padding:12px"><pre class="df-pre">${esc(state.fastPathOutputText)}</pre></div>
          </div>`
        : ""
    }
  `;
}

function bindTabsSubTab(container, client, ctx) {
  const { refreshAll } = ctx;
  const rerenderBody = () => renderSubTabBody(container, client, ctx, false);

  const openUrlEl = container.querySelector("#fp-open-url");
  openUrlEl?.addEventListener("input", (e) => {
    state.openTabUrl = e.target.value;
  });

  const doOpenTab = async () => {
    const url = state.openTabUrl.trim();
    if (!url || state.fastPathBusy) return;
    state.fastPathBusy = true;
    state.fastPathBusyKey = "open";
    rerenderBody();
    try {
      await api.openTab(client.clientId, { url });
      state.openTabUrl = "";
      showToast(t("remote.toastTabOpened"), "success");
      setTimeout(() => void refreshAll(), 600);
    } catch (err) {
      showToast(err.message || "Open tab failed", "error");
    } finally {
      state.fastPathBusy = false;
      state.fastPathBusyKey = "";
      rerenderBody();
    }
  };

  container.querySelector("#fp-open-btn")?.addEventListener("click", () => void doOpenTab());
  openUrlEl?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      void doOpenTab();
    }
  });

  container.querySelectorAll("[data-fp-shot]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      if (state.fastPathBusy) return;
      const tabId = btn.getAttribute("data-fp-shot");
      state.fastPathBusy = true;
      state.fastPathBusyKey = `shot:${tabId}`;
      rerenderBody();
      try {
        const res = await api.screenshotTab(client.clientId, tabId);
        const imgUrl = res.dataUrl || res.image || null;
        if (imgUrl) {
          state.screenshotDataUrl = imgUrl;
          state.screenshotMeta = `Tab #${tabId} · ${new Date().toLocaleTimeString()}`;
          state.screenshotJustCreated = true;
          showToast(t("remote.toastScreenshotOk"), "success");
        } else {
          showToast(t("remote.toastScreenshotEmpty"), "error");
        }
      } catch (err) {
        showToast(err.message || "Screenshot failed", "error");
      } finally {
        state.fastPathBusy = false;
        state.fastPathBusyKey = "";
        rerenderBody();
        state.screenshotJustCreated = false;
      }
    });
  });

  container.querySelectorAll("[data-fp-content]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      if (state.fastPathBusy) return;
      const tabId = btn.getAttribute("data-fp-content");
      state.fastPathBusy = true;
      state.fastPathBusyKey = `content:${tabId}`;
      rerenderBody();
      try {
        const res = await api.readTabContent(client.clientId, tabId);
        state.fastPathOutputTitle = `DOM Content · Tab #${tabId}`;
        state.fastPathOutputText =
          typeof res.text === "string"
            ? res.text
            : typeof res.content === "string"
              ? res.content
              : prettyJson(res);
        showToast(t("remote.toastContentOk"), "success");
      } catch (err) {
        showToast(err.message || "Read content failed", "error");
      } finally {
        state.fastPathBusy = false;
        state.fastPathBusyKey = "";
        rerenderBody();
      }
    });
  });

  container.querySelectorAll("[data-fp-nav]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      if (state.fastPathBusy) return;
      const tabId = btn.getAttribute("data-fp-nav");
      const url = await openPromptDialog({
        title: `${t("remote.navigatePromptTitle")} (#${tabId})`,
        label: t("remote.navigatePromptLabel"),
        placeholder: "https://example.com",
        defaultValue: "https://",
        confirmLabel: t("remote.navigate"),
        required: true,
      });
      if (!url?.trim()) return;
      state.fastPathBusy = true;
      state.fastPathBusyKey = `nav:${tabId}`;
      rerenderBody();
      try {
        await api.navigateTab(client.clientId, tabId, url.trim());
        showToast(`Navigating tab #${tabId}`, "success");
        setTimeout(() => void refreshAll(), 800);
      } catch (err) {
        showToast(err.message || "Navigate failed", "error");
      } finally {
        state.fastPathBusy = false;
        state.fastPathBusyKey = "";
        rerenderBody();
      }
    });
  });

  // Smooth in-place Eval drawer toggle (no full-view re-render!)
  container.querySelectorAll("[data-fp-eval]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const tabId = btn.getAttribute("data-fp-eval");
      state.evalTabId = state.evalTabId === tabId ? null : tabId;
      container.querySelectorAll("[data-eval-drawer]").forEach((drawer) => {
        const open = drawer.getAttribute("data-eval-drawer") === state.evalTabId;
        drawer.classList.toggle("is-open", open);
        if (open) {
          drawer.querySelector("input")?.focus();
        }
      });
    });
  });

  const doEval = async (tabId) => {
    if (!tabId || !state.evalExpr.trim() || state.fastPathBusy) return;
    state.fastPathBusy = true;
    state.fastPathBusyKey = `eval:${tabId}`;
    rerenderBody();
    try {
      const res = await api.evalTab(client.clientId, tabId, state.evalExpr);
      state.fastPathOutputTitle = `Eval Result · Tab #${tabId}`;
      state.fastPathOutputText = prettyJson(res.result ?? res);
      showToast(t("remote.toastEvalOk"), "success");
    } catch (err) {
      showToast(err.message || "Eval failed", "error");
    } finally {
      state.fastPathBusy = false;
      state.fastPathBusyKey = "";
      rerenderBody();
    }
  };

  container.querySelectorAll("[data-eval-input]").forEach((input) => {
    input.addEventListener("input", (e) => {
      state.evalExpr = e.target.value;
    });
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        void doEval(input.getAttribute("data-eval-input"));
      }
    });
  });
  container.querySelectorAll("[data-eval-run]").forEach((btn) => {
    btn.addEventListener("click", () => void doEval(btn.getAttribute("data-eval-run")));
  });
  container.querySelectorAll("[data-eval-cancel]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.evalTabId = null;
      container.querySelectorAll("[data-eval-drawer]").forEach((d) => {
        d.classList.remove("is-open");
      });
    });
  });

  container.querySelectorAll("[data-fp-agent]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.tabId = btn.getAttribute("data-fp-agent");
      state.action = "agent.run";
      state.subTab = "agent";
      const tabsBar = container.querySelector("#rc-tabs-bar");
      tabsBar?.querySelectorAll("[data-subtab]").forEach((el) => {
        const active = el.getAttribute("data-subtab") === "agent";
        el.classList.toggle("is-active", active);
        el.setAttribute("aria-selected", String(active));
      });
      positionTabIndicator(tabsBar, true);
      renderSubTabBody(container, client, ctx, true);
      container.querySelector("#rc-prompt")?.focus();
    });
  });

  container.querySelectorAll("[data-fp-close]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      if (state.fastPathBusy) return;
      const tabId = btn.getAttribute("data-fp-close");
      const ok = await openConfirmDialog({
        title: `${t("remote.closeTab")} (#${tabId})`,
        description: t("remote.closeTabConfirm"),
        confirmLabel: t("remote.closeTab"),
        destructive: true,
      });
      if (!ok) return;
      state.fastPathBusy = true;
      state.fastPathBusyKey = `close:${tabId}`;
      rerenderBody();
      try {
        await api.closeTab(client.clientId, tabId);
        showToast(t("remote.toastTabClosed"), "info");
        setTimeout(() => void refreshAll(), 500);
      } catch (err) {
        showToast(err.message || "Close tab failed", "error");
      } finally {
        state.fastPathBusy = false;
        state.fastPathBusyKey = "";
        rerenderBody();
      }
    });
  });

  container.querySelector("#fp-clear-shot")?.addEventListener("click", () => {
    state.screenshotDataUrl = null;
    rerenderBody();
  });
  container.querySelector("#fp-copy-out")?.addEventListener("click", async (e) => {
    await safeCopy(state.fastPathOutputText || "", e.currentTarget);
  });
  container.querySelector("#fp-clear-out")?.addEventListener("click", () => {
    state.fastPathOutputText = "";
    rerenderBody();
  });
}

function renderConvsSubTab(_client, locale) {
  const convs = state.convs || [];
  const detail = state.convDetail;
  const messages = Array.isArray(detail?.messages) ? detail.messages : [];

  return `
    <div class="df-convs-grid">
      <div class="df-card df-card-tight">
        <div class="df-card-header df-card-header-nowrap">
          <div class="df-card-title truncate">
            <span class="truncate">${esc(t("remote.tabConvs"))}</span>
            <span class="df-nav-badge">${convs.length}</span>
          </div>
          <div style="display:flex;gap:5px;flex-shrink:0">
            <button type="button" class="df-btn df-btn-sm df-btn-primary" id="cv-new" aria-label="${esc(t("remote.convCreateTitle"))}">+ ${esc(t("remote.convCreate"))}</button>
            <button type="button" class="df-btn df-btn-ghost df-btn-sm df-btn-icon ${state.convsLoading ? "is-refreshing" : ""}" id="cv-refresh" aria-label="${esc(t("common.refresh"))}" title="${esc(t("common.refresh"))}" ${state.convsLoading ? "disabled" : ""}>${icon("refresh")}</button>
          </div>
        </div>
        ${
          state.convsLoading
            ? renderSkeletonRows(4)
            : state.convsError
              ? renderErrorBanner({
                  message: `${t("error.convsLoadFailed")}: ${state.convsError}`,
                  retryId: "cv-retry-list",
                  compact: true,
                })
              : convs.length === 0
                ? renderEmptyState({ title: t("remote.convEmpty"), compact: true })
                : `<div class="df-list" role="listbox" aria-label="${esc(t("remote.tabConvs"))}">
                  ${convs
                    .map(
                      (cv) => `
                    <div class="df-row is-clickable ${cv.id === state.selectedConvId ? "is-selected" : ""}" role="option" aria-selected="${cv.id === state.selectedConvId}" tabindex="0" data-cv-id="${esc(cv.id)}">
                      <div class="df-row-main">
                        <div class="df-row-title"><span class="truncate">${esc(cv.title || cv.id)}</span></div>
                        <div class="df-row-meta">
                          <span class="mono">${esc(String(cv.id).slice(0, 14))}</span>
                          ${cv.updatedAt ? `<span>${esc(formatRelativeTime(cv.updatedAt, locale))}</span>` : ""}
                        </div>
                      </div>
                    </div>`,
                    )
                    .join("")}
                </div>`
        }
      </div>

      <div class="df-card df-card-tight">
        ${
          !state.selectedConvId
            ? renderEmptyState({ title: t("remote.convSelectPrompt"), compact: true })
            : state.convDetailLoading
              ? renderSkeletonRows(4)
              : state.convDetailError
                ? renderErrorBanner({
                    message: `${t("error.convDetailFailed")}: ${state.convDetailError}`,
                    retryId: "cv-retry-detail",
                    compact: true,
                  })
                : `
                <div class="df-card-header">
                  <div class="df-card-title" style="flex:1 1 180px;min-width:0"><span class="truncate">${esc(detail?.title || state.selectedConvId)}</span></div>
                  <div style="display:flex;gap:5px;flex-shrink:0;flex-wrap:wrap">
                    <button type="button" class="df-btn df-btn-sm" id="cv-focus">${esc(t("remote.convSelect"))}</button>
                    <button type="button" class="df-btn df-btn-sm" id="cv-rename">${esc(t("remote.convRename"))}</button>
                    <button type="button" class="df-btn df-btn-accent-subtle df-btn-sm" id="cv-dispatch">${esc(t("remote.useForAgent"))}</button>
                    <button type="button" class="df-btn df-btn-ghost-danger df-btn-sm df-btn-icon" id="cv-delete" aria-label="${esc(t("common.delete"))}" title="${esc(t("common.delete"))}">${icon("trash")}</button>
                  </div>
                </div>
                <div class="df-conv-thread">
                  ${
                    messages.length === 0
                      ? renderEmptyState({ title: t("common.noData"), compact: true })
                      : messages
                          .map(
                            (m) => `
                        <div class="df-conv-msg">
                          <span class="df-pill ${m.role === "user" ? "df-pill-accent" : "df-pill-green"}">${esc(m.role || "msg")}</span>
                          <div class="df-msg-text">${esc((typeof m.content === "string" ? m.content : prettyJson(m.content)).trim())}</div>
                        </div>`,
                          )
                          .join("")
                  }
                </div>`
        }
      </div>
    </div>
  `;
}

function bindConvsSubTab(container, client, ctx) {
  const rerenderBody = () => renderSubTabBody(container, client, ctx, false);

  container
    .querySelector("#cv-refresh")
    ?.addEventListener("click", () => void loadConversations(client.clientId, rerenderBody));
  container
    .querySelector("#cv-retry-list")
    ?.addEventListener("click", () => void loadConversations(client.clientId, rerenderBody));
  container
    .querySelector("#cv-retry-detail")
    ?.addEventListener(
      "click",
      () => void loadConversationDetail(client.clientId, state.selectedConvId, rerenderBody),
    );

  container.querySelector("#cv-new")?.addEventListener("click", async (e) => {
    const btn = e.currentTarget;
    if (btn.disabled) return;
    const title = await openPromptDialog({
      title: t("remote.convCreateTitle"),
      label: t("remote.convTitleLabel"),
      placeholder: "e.g. Sprint triage",
      confirmLabel: t("remote.convCreate"),
    });
    if (title === null) return;
    setButtonBusy(btn, true);
    try {
      await api.createClientConversation(
        client.clientId,
        title.trim() ? { title: title.trim() } : {},
      );
      showToast(t("remote.toastConvCreated"), "success");
      await loadConversations(client.clientId, rerenderBody);
    } catch (err) {
      setButtonBusy(btn, false);
      showToast(err.message || "Create failed", "error");
    }
  });

  container.querySelectorAll("[data-cv-id]").forEach((row) => {
    const activate = () => {
      const id = row.getAttribute("data-cv-id");
      if (id) void loadConversationDetail(client.clientId, id, rerenderBody);
    };
    row.addEventListener("click", activate);
    row.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        activate();
      }
    });
  });

  container.querySelector("#cv-focus")?.addEventListener("click", async (e) => {
    const btn = e.currentTarget;
    if (!state.selectedConvId || btn.disabled) return;
    setButtonBusy(btn, true);
    try {
      await api.selectClientConversation(client.clientId, state.selectedConvId);
      showToast(t("remote.toastFocused"), "success");
    } catch (err) {
      showToast(err.message || "Select failed", "error");
    } finally {
      setButtonBusy(btn, false);
    }
  });

  container.querySelector("#cv-rename")?.addEventListener("click", async (e) => {
    const btn = e.currentTarget;
    const convId = state.selectedConvId;
    if (!convId || btn.disabled) return;
    const nextTitle = await openPromptDialog({
      title: t("remote.convRenameTitle"),
      label: t("remote.convTitleLabel"),
      defaultValue: state.convDetail?.title || "",
      confirmLabel: t("common.save"),
      required: true,
    });
    if (!nextTitle?.trim()) return;
    setButtonBusy(btn, true);
    try {
      await api.renameClientConversation(client.clientId, convId, nextTitle.trim());
      showToast(t("remote.toastRenamed"), "success");
      await loadConversations(client.clientId, rerenderBody);
      await loadConversationDetail(client.clientId, convId, rerenderBody);
    } catch (err) {
      setButtonBusy(btn, false);
      showToast(err.message || "Rename failed", "error");
    }
  });

  container.querySelector("#cv-dispatch")?.addEventListener("click", () => {
    if (!state.selectedConvId) return;
    state.convMode = "id";
    state.convIdInput = state.selectedConvId;
    state.subTab = "agent";
    const tabsBar = container.querySelector("#rc-tabs-bar");
    tabsBar?.querySelectorAll("[data-subtab]").forEach((el) => {
      const active = el.getAttribute("data-subtab") === "agent";
      el.classList.toggle("is-active", active);
      el.setAttribute("aria-selected", String(active));
    });
    positionTabIndicator(tabsBar, true);
    renderSubTabBody(container, client, ctx, true);
    container.querySelector("#rc-prompt")?.focus();
  });

  container.querySelector("#cv-delete")?.addEventListener("click", async (e) => {
    const btn = e.currentTarget;
    const convId = state.selectedConvId;
    if (!convId || btn.disabled) return;
    const convTitle = state.convDetail?.title || convId;
    const ok = await openConfirmDialog({
      title: t("common.confirmDelete"),
      description: `${t("common.delete")} (${convTitle})?`,
      confirmLabel: t("common.delete"),
      destructive: true,
    });
    if (!ok) return;
    setButtonBusy(btn, true);
    try {
      await api.deleteClientConversation(client.clientId, convId);
      if (state.selectedConvId === convId) {
        state.selectedConvId = null;
        state.convDetail = null;
      }
      showToast(t("remote.toastConvDeleted"), "info");
      await loadConversations(client.clientId, rerenderBody);
    } catch (err) {
      setButtonBusy(btn, false);
      showToast(err.message || "Delete failed", "error");
    }
  });
}
