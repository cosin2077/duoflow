import { api } from "./api.js";
import { getLocale, t } from "./i18n.js";
import {
  esc,
  formatRelativeTime,
  icon,
  prettyJson,
  renderEmptyState,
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
  eventSource: null,
  streamRaf: null,
  tasks: [],
  tasksLoaded: false,
  tasksLoading: false,
  inspectedTaskId: null,
  // Fast Path state
  openTabUrl: "",
  screenshotDataUrl: null,
  screenshotMeta: "",
  fastPathOutputTitle: "",
  fastPathOutputText: "",
  evalTabId: null,
  evalExpr: "document.title",
  fastPathBusy: false,
  // Conversations state
  convs: [],
  convsLoading: false,
  selectedConvId: null,
  convDetail: null,
  convDetailLoading: false,
  // DOM references for incremental stream updates
  lastContainer: null,
};

export function selectRemoteClient(clientId) {
  if (clientId && state.selectedClientId !== clientId) {
    state.selectedClientId = clientId;
    state.tabId = "";
    state.convs = [];
    state.selectedConvId = null;
    state.convDetail = null;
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
  if (state.eventSource) {
    try {
      state.eventSource.close();
    } catch {
      // ignore
    }
    state.eventSource = null;
  }
}

function patchStreamDom() {
  const container = state.lastContainer;
  if (!container || !state.activeTask) return;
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
  const es = api.openTaskStream(taskId);
  state.eventSource = es;

  es.addEventListener("task", (e) => {
    try {
      const data = JSON.parse(e.data);
      if (data.task) {
        state.activeTask = data.task;
        if (["completed", "failed", "cancelled"].includes(data.task.status)) {
          closeRemoteStream();
          patchStreamDom();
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
      const d = data.delta || {};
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
    // EventSource retries automatically unless task reached terminal state.
  };
}

async function loadTasks(onDone) {
  state.tasksLoading = true;
  try {
    const res = await api.listTasks({ limit: 30 });
    state.tasks = res.tasks || [];
    state.tasksLoaded = true;
  } catch (err) {
    showToast(err.message || "Failed to load tasks", "error");
  } finally {
    state.tasksLoading = false;
    onDone?.();
  }
}

async function loadConversations(clientId, rerender) {
  if (!clientId) return;
  state.convsLoading = true;
  rerender();
  try {
    const res = await api.listClientConversations(clientId, { limit: 30 });
    state.convs = res.conversations || [];
  } catch (err) {
    showToast(err.message || "Failed to query client conversations", "error");
    state.convs = [];
  } finally {
    state.convsLoading = false;
    rerender();
  }
}

async function loadConversationDetail(clientId, convId, rerender) {
  if (!clientId || !convId) return;
  state.selectedConvId = convId;
  state.convDetailLoading = true;
  rerender();
  try {
    const res = await api.getClientConversation(clientId, convId, { limit: 60 });
    state.convDetail = res.conversation || res;
  } catch (err) {
    showToast(err.message || "Failed to load conversation", "error");
  } finally {
    state.convDetailLoading = false;
    rerender();
  }
}

function isEditingInside(container) {
  const active = document.activeElement;
  if (!active || !container.contains(active)) return false;
  return ["INPUT", "TEXTAREA", "SELECT"].includes(active.tagName);
}

export function renderRemoteView(container, ctx, opts = {}) {
  state.lastContainer = container;
  const clients = ctx.clients || [];
  const locale = getLocale();
  const rerender = () => renderRemoteView(container, ctx, { isPoll: false });

  if (!state.tasksLoaded && !state.tasksLoading) {
    void loadTasks(() => {
      if (state.lastContainer === container && container.isConnected) {
        patchRecentTasksCard(container, rerender, locale);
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

  // On background 6s poll: NEVER blow away active forms, active stream, or user focus!
  if (opts.isPoll && container.querySelector("#rc-layout-root")) {
    const clientPresenceChanged = Boolean(prevClientId) !== Boolean(state.selectedClientId);
    if (!clientPresenceChanged || isEditingInside(container)) {
      patchFleetRail(container, ctx, locale, rerender);
      return;
    }
  }

  const selectedClient = clients.find((c) => c.clientId === state.selectedClientId) || null;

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
        <div class="df-scroll-pane" id="rc-fleet-list">
          ${renderFleetListMarkup(clients, locale)}
        </div>
      </div>

      <div class="df-remote-main">
        ${
          selectedClient
            ? `
          <div class="df-tabs">
            <button type="button" class="df-tab ${state.subTab === "agent" ? "is-active" : ""}" data-subtab="agent">${esc(t("remote.tabAgent"))}</button>
            <button type="button" class="df-tab ${state.subTab === "tabs" ? "is-active" : ""}" data-subtab="tabs">${esc(t("remote.tabTabs"))} (${selectedClient.tabs.length})</button>
            <button type="button" class="df-tab ${state.subTab === "convs" ? "is-active" : ""}" data-subtab="convs">${esc(t("remote.tabConvs"))}</button>
          </div>
          <div class="df-remote-body df-view-enter" id="rc-remote-body">
            ${
              state.subTab === "agent"
                ? renderAgentSubTab(selectedClient, locale)
                : state.subTab === "tabs"
                  ? renderTabsSubTab(selectedClient)
                  : renderConvsSubTab(selectedClient, locale)
            }
          </div>`
            : renderNoClientPane(locale)
        }
      </div>
    </div>
  `;

  bindFleetEvents(container, ctx, rerender);

  container.querySelectorAll("[data-subtab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const next = btn.getAttribute("data-subtab");
      if (state.subTab === next) return;
      state.subTab = next;
      rerender();
      if (next === "convs" && selectedClient && state.convs.length === 0 && !state.convsLoading) {
        void loadConversations(selectedClient.clientId, rerender);
      }
    });
  });

  if (selectedClient) {
    if (state.subTab === "agent") bindAgentSubTab(container, selectedClient, ctx, rerender);
    else if (state.subTab === "tabs") bindTabsSubTab(container, selectedClient, ctx, rerender);
    else bindConvsSubTab(container, selectedClient, rerender);
  }

  // Always bind Recent Tasks card (works both with selectedClient and with 0 online clients!)
  bindRecentTasksCard(container, rerender, locale);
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
    <div class="df-fleet-item ${c.clientId === state.selectedClientId ? "is-selected" : ""}" role="button" tabindex="0" data-client-id="${esc(c.clientId)}">
      <div class="df-row-title">
        <span class="df-live-dot"></span>
        <span class="truncate">${esc(c.clientName || c.clientId)}</span>
      </div>
      <div class="df-row-meta">
        <span class="mono truncate" style="max-width:128px">${esc(c.clientId)}</span>
        <span>${c.tabs.length} tabs</span>
      </div>
      <div class="df-row-meta">
        <span>${esc(formatRelativeTime(c.updatedAt, locale))}</span>
      </div>
    </div>`,
    )
    .join("");
}

function patchFleetRail(container, ctx, locale, rerender) {
  const clients = ctx.clients || [];
  const countEl = container.querySelector("#rc-fleet-count");
  if (countEl) {
    countEl.textContent = String(clients.length);
    countEl.className = `df-nav-badge ${clients.length > 0 ? "is-live" : ""}`;
  }
  const listEl = container.querySelector("#rc-fleet-list");
  if (listEl) {
    const prevScroll = listEl.scrollTop;
    listEl.innerHTML = renderFleetListMarkup(clients, locale);
    listEl.scrollTop = prevScroll;
    bindFleetSelection(container, ctx, rerender);
  }
}

function bindFleetSelection(container, ctx, rerender) {
  container.querySelectorAll("[data-client-id]").forEach((el) => {
    const activate = () => {
      const nextId = el.getAttribute("data-client-id");
      selectRemoteClient(nextId);
      ctx.onSelectClient?.(nextId);
      rerender();
      if (state.subTab === "convs" && nextId) {
        void loadConversations(nextId, rerender);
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

function bindFleetEvents(container, ctx, rerender) {
  container.querySelector("#rc-refresh-fleet")?.addEventListener("click", (e) => {
    const btn = e.currentTarget;
    btn.classList.add("is-refreshing");
    btn.disabled = true;
    void Promise.resolve(ctx.refreshAll()).finally(() => {
      btn.classList.remove("is-refreshing");
      btn.disabled = false;
    });
  });
  bindFleetSelection(container, ctx, rerender);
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

function renderAgentSubTab(client, locale) {
  const tabs = client.tabs || [];
  const activeTask = state.activeTask;
  const activeRunning =
    activeTask && !["completed", "failed", "cancelled"].includes(activeTask.status);

  return `
    <div class="df-composer-box">
      <div class="df-composer-row">
        <select class="df-select" id="rc-action" aria-label="${esc(t("remote.action"))}">
          <option value="agent.run" ${state.action === "agent.run" ? "selected" : ""}>agent.run</option>
          <option value="agent.steer" ${state.action === "agent.steer" ? "selected" : ""}>agent.steer</option>
          <option value="tab.open_run" ${state.action === "tab.open_run" ? "selected" : ""}>tab.open_run</option>
        </select>
        ${
          state.action !== "tab.open_run"
            ? `<select class="df-select" id="rc-tab" aria-label="${esc(t("remote.targetTab"))}" style="flex:1;min-width:200px">
                <option value="">${esc(t("remote.anyTab"))}</option>
                ${tabs
                  .map(
                    (tab) =>
                      `<option value="${esc(tab.tabId)}" ${state.tabId === tab.tabId ? "selected" : ""}>#${esc(tab.tabId)} · ${esc(tab.title || tab.url || "Tab")}</option>`,
                  )
                  .join("")}
              </select>`
            : `<input class="df-input" id="rc-open-url" style="flex:1;min-width:240px" placeholder="${esc(t("remote.openUrlPlaceholder"))}" value="${esc(state.openUrl)}">`
        }
        <select class="df-select" id="rc-conv-mode" aria-label="${esc(t("remote.convMode"))}">
          <option value="last" ${state.convMode === "last" ? "selected" : ""}>${esc(t("remote.convLast"))}</option>
          <option value="new" ${state.convMode === "new" ? "selected" : ""}>${esc(t("remote.convNew"))}</option>
          <option value="id" ${state.convMode === "id" ? "selected" : ""}>${esc(t("remote.convId"))}</option>
        </select>
        ${
          state.convMode === "id"
            ? `<input class="df-input mono" id="rc-conv-id" style="width:210px" placeholder="conversation_..." value="${esc(state.convIdInput)}">`
            : ""
        }
      </div>
      <textarea class="df-textarea" id="rc-prompt" placeholder="${esc(t("remote.promptPlaceholder"))}">${esc(state.prompt)}</textarea>
      <div class="df-composer-footer">
        <span class="muted" style="font-size:11.5px">
          Target: <span class="mono">${esc(client.clientName || client.clientId)}</span>
        </span>
        <button type="button" class="df-btn df-btn-primary" id="rc-dispatch" ${state.dispatching ? "disabled" : ""}>
          ${icon("send")}
          <span>${esc(state.dispatching ? t("remote.dispatching") : t("remote.dispatch"))}</span>
        </button>
      </div>
    </div>

    ${
      activeTask
        ? `<div class="df-stream-card">
            <div class="df-card-header">
              <div class="df-card-title">
                <span class="df-pill ${statusPillClass(activeTask.status)}" id="rc-stream-status">${esc(activeTask.status)}</span>
                <span class="mono">${esc(activeTask.taskId)}</span>
                ${activeTask.resolvedConvId ? `<span class="mono muted">${esc(activeTask.resolvedConvId)}</span>` : ""}
              </div>
              <div style="display:flex;gap:6px">
                <button type="button" class="df-btn df-btn-danger df-btn-sm" id="rc-cancel-active" style="${activeRunning ? "" : "display:none"}">${esc(t("remote.cancelTask"))}</button>
                <button type="button" class="df-btn df-btn-ghost df-btn-sm" id="rc-close-stream">${esc(t("common.close"))}</button>
              </div>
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
        state.tasks.length === 0
          ? renderEmptyState({ title: t("remote.noTasks"), compact: true })
          : `<div class="df-list">
              ${state.tasks
                .map((task) => {
                  const isOpen = state.inspectedTaskId === task.taskId;
                  const canCancel =
                    task.finishedAt === null &&
                    !["completed", "failed", "cancelled"].includes(task.status);
                  return `
                    <div class="df-row is-clickable ${isOpen ? "is-selected" : ""}" role="button" tabindex="0" data-inspect-task="${esc(task.taskId)}">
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
                    ${
                      isOpen
                        ? `<div style="padding:10px 14px;background:var(--bg-panel);border-bottom:1px solid var(--border)">
                            ${task.result ? `<div style="margin-bottom:8px"><strong style="font-size:11.5px;color:var(--green-text)">Result</strong><pre class="df-pre">${esc(task.result)}</pre></div>` : ""}
                            ${task.error ? `<div style="margin-bottom:8px"><strong style="font-size:11.5px;color:var(--red-text)">Error</strong><pre class="df-pre">${esc(task.error)}</pre></div>` : ""}
                            <details class="df-details">
                              <summary>${icon("chevron")}<span>Task Payload JSON</span></summary>
                              <div class="df-details-body"><pre class="df-pre">${esc(prettyJson(task))}</pre></div>
                            </details>
                          </div>`
                        : ""
                    }`;
                })
                .join("")}
            </div>`
      }
    </div>
  `;
}

function patchRecentTasksCard(container, rerender, locale) {
  const slot = container.querySelector("#rc-tasks-slot");
  if (!slot) return;
  slot.innerHTML = renderRecentTasksCard(locale);
  bindRecentTasksCard(container, rerender, locale);
}

function bindRecentTasksCard(container, rerender, locale) {
  container.querySelector("#rc-reload-tasks")?.addEventListener("click", () => {
    const btn = container.querySelector("#rc-reload-tasks");
    if (btn) {
      btn.classList.add("is-refreshing");
      btn.disabled = true;
    }
    void loadTasks(() => patchRecentTasksCard(container, rerender, locale));
  });

  container.querySelectorAll("[data-inspect-task]").forEach((el) => {
    const toggle = (e) => {
      if (e?.target?.closest?.("[data-cancel-task]")) return;
      const id = el.getAttribute("data-inspect-task");
      state.inspectedTaskId = state.inspectedTaskId === id ? null : id;
      patchRecentTasksCard(container, rerender, locale);
    };
    el.addEventListener("click", toggle);
    el.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        toggle(e);
      }
    });
  });

  container.querySelectorAll("[data-cancel-task]").forEach((btn) => {
    btn.addEventListener("click", async (e) => {
      e.stopPropagation();
      const id = btn.getAttribute("data-cancel-task");
      try {
        await api.cancelTask(id);
        showToast("Cancel requested", "info");
        void loadTasks(() => patchRecentTasksCard(container, rerender, locale));
      } catch (err) {
        showToast(err.message || "Cancel failed", "error");
      }
    });
  });
}

function bindAgentSubTab(container, client, ctx, rerender) {
  const locale = getLocale();
  container.querySelector("#rc-action")?.addEventListener("change", (e) => {
    state.action = e.target.value;
    rerender();
  });
  container.querySelector("#rc-tab")?.addEventListener("change", (e) => {
    state.tabId = e.target.value;
  });
  container.querySelector("#rc-open-url")?.addEventListener("input", (e) => {
    state.openUrl = e.target.value;
  });
  container.querySelector("#rc-conv-mode")?.addEventListener("change", (e) => {
    state.convMode = e.target.value;
    rerender();
  });
  container.querySelector("#rc-conv-id")?.addEventListener("input", (e) => {
    state.convIdInput = e.target.value;
  });
  const promptEl = container.querySelector("#rc-prompt");
  promptEl?.addEventListener("input", (e) => {
    state.prompt = e.target.value;
  });

  const dispatch = async () => {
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
    rerender();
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
      state.prompt = "";
      state.tasks.unshift(res.task);
      attachTaskStream(res.task.taskId, () => {
        void loadTasks(() => patchRecentTasksCard(container, rerender, locale));
        void ctx.refreshAll();
      });
      showToast(`Task ${res.task.taskId} dispatched`, "success");
    } catch (err) {
      showToast(err.message || "Dispatch failed", "error");
    } finally {
      state.dispatching = false;
      rerender();
    }
  };

  container.querySelector("#rc-dispatch")?.addEventListener("click", () => void dispatch());
  promptEl?.addEventListener("keydown", (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
      e.preventDefault();
      void dispatch();
    }
  });
  container.querySelector("#rc-cancel-active")?.addEventListener("click", async () => {
    if (!state.activeTask) return;
    try {
      const res = await api.cancelTask(state.activeTask.taskId);
      state.activeTask = res.task;
      showToast("Cancel requested", "info");
      patchStreamDom();
    } catch (err) {
      showToast(err.message || "Cancel failed", "error");
    }
  });
  container.querySelector("#rc-close-stream")?.addEventListener("click", () => {
    closeRemoteStream();
    state.activeTask = null;
    rerender();
  });
}

function renderTabsSubTab(client) {
  const tabs = client.tabs || [];
  return `
    <div class="df-composer-box" style="flex-direction:row;gap:8px;align-items:center;padding:10px 12px">
      <input class="df-input" id="fp-open-url" placeholder="${esc(t("remote.openTabPlaceholder"))}" value="${esc(state.openTabUrl)}">
      <button type="button" class="df-btn df-btn-primary" id="fp-open-btn" ${state.fastPathBusy ? "disabled" : ""}>${esc(t("remote.openTab"))}</button>
    </div>

    <div class="df-card df-card-tight">
      <div class="df-card-header">
        <div class="df-card-title"><span>Tabs · ${esc(client.clientName || client.clientId)}</span><span class="df-nav-badge">${tabs.length}</span></div>
      </div>
      ${
        tabs.length === 0
          ? renderEmptyState({ title: t("remote.noTabs"), compact: true })
          : `<div class="df-list">
              ${tabs
                .map(
                  (tab) => `
                <div class="df-row">
                  <div class="df-row-main">
                    <div class="df-row-title">
                      <span class="df-pill mono">#${esc(tab.tabId)}</span>
                      <span class="df-pill ${statusPillClass(tab.state)}">${esc(tab.state || "ready")}</span>
                      <span class="truncate">${esc(tab.title || tab.url || "(untitled)")}</span>
                    </div>
                    <div class="df-row-meta">
                      <span class="mono truncate" style="max-width:440px">${esc(tab.url)}</span>
                      ${tab.activeConvId ? `<span class="mono">conv:${esc(tab.activeConvId.slice(0, 14))}</span>` : ""}
                    </div>
                  </div>
                  <div class="df-row-right">
                    <button type="button" class="df-btn df-btn-sm" data-fp-shot="${esc(tab.tabId)}" ${state.fastPathBusy ? "disabled" : ""}>${icon("camera")} ${esc(t("remote.screenshot"))}</button>
                    <button type="button" class="df-btn df-btn-sm" data-fp-content="${esc(tab.tabId)}" ${state.fastPathBusy ? "disabled" : ""}>${esc(t("remote.readContent"))}</button>
                    <button type="button" class="df-btn df-btn-sm" data-fp-nav="${esc(tab.tabId)}">${esc(t("remote.navigate"))}</button>
                    <button type="button" class="df-btn df-btn-sm" data-fp-eval="${esc(tab.tabId)}">${esc(t("remote.eval"))}</button>
                    <button type="button" class="df-btn df-btn-sm df-btn-primary" data-fp-agent="${esc(tab.tabId)}">${esc(t("remote.useForAgent"))}</button>
                    <button type="button" class="df-btn df-btn-sm df-btn-danger" data-fp-close="${esc(tab.tabId)}">${esc(t("remote.closeTab"))}</button>
                  </div>
                </div>
                ${
                  state.evalTabId === tab.tabId
                    ? `<div style="padding:10px 14px;background:var(--bg-panel);border-bottom:1px solid var(--border);display:flex;gap:8px;align-items:center">
                        <input class="df-input mono" id="fp-eval-expr" value="${esc(state.evalExpr)}" placeholder="JavaScript expression (Enter to run)">
                        <button type="button" class="df-btn df-btn-primary df-btn-sm" id="fp-eval-run" ${state.fastPathBusy ? "disabled" : ""}>Run</button>
                        <button type="button" class="df-btn df-btn-ghost df-btn-sm" id="fp-eval-cancel">${esc(t("common.close"))}</button>
                      </div>`
                    : ""
                }`,
                )
                .join("")}
            </div>`
      }
    </div>

    ${
      state.screenshotDataUrl
        ? `<div class="df-shot-card">
            <div class="df-card-header">
              <div class="df-card-title">${icon("camera")} <span>${esc(state.screenshotMeta)}</span></div>
              <div style="display:flex;gap:6px">
                <a class="df-btn df-btn-sm" href="${esc(state.screenshotDataUrl)}" download="duoflow-screenshot.jpg">${icon("download")} Download</a>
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
              <button type="button" class="df-btn df-btn-ghost df-btn-sm" id="fp-clear-out">${esc(t("common.close"))}</button>
            </div>
            <div style="padding:12px"><pre class="df-pre">${esc(state.fastPathOutputText)}</pre></div>
          </div>`
        : ""
    }
  `;
}

function bindTabsSubTab(container, client, ctx, rerender) {
  const { refreshAll } = ctx;
  const openUrlEl = container.querySelector("#fp-open-url");
  openUrlEl?.addEventListener("input", (e) => {
    state.openTabUrl = e.target.value;
  });

  const doOpenTab = async () => {
    const url = state.openTabUrl.trim();
    if (!url) return;
    state.fastPathBusy = true;
    rerender();
    try {
      await api.openTab(client.clientId, url);
      state.openTabUrl = "";
      showToast("Tab opened", "success");
      setTimeout(() => void refreshAll(), 600);
    } catch (err) {
      showToast(err.message || "Open tab failed", "error");
    } finally {
      state.fastPathBusy = false;
      rerender();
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
      const tabId = btn.getAttribute("data-fp-shot");
      state.fastPathBusy = true;
      rerender();
      try {
        const res = await api.screenshotTab(client.clientId, tabId);
        state.screenshotDataUrl = res.dataUrl || res.image || null;
        state.screenshotMeta = `Tab #${tabId} · ${new Date().toLocaleTimeString()}`;
      } catch (err) {
        showToast(err.message || "Screenshot failed", "error");
      } finally {
        state.fastPathBusy = false;
        rerender();
      }
    });
  });

  container.querySelectorAll("[data-fp-content]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const tabId = btn.getAttribute("data-fp-content");
      state.fastPathBusy = true;
      rerender();
      try {
        const res = await api.readTabContent(client.clientId, tabId);
        state.fastPathOutputTitle = `DOM Content · Tab #${tabId}`;
        state.fastPathOutputText =
          typeof res.text === "string"
            ? res.text
            : typeof res.content === "string"
              ? res.content
              : prettyJson(res);
      } catch (err) {
        showToast(err.message || "Read content failed", "error");
      } finally {
        state.fastPathBusy = false;
        rerender();
      }
    });
  });

  container.querySelectorAll("[data-fp-nav]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const tabId = btn.getAttribute("data-fp-nav");
      const url = window.prompt("Navigate tab to URL:", "https://");
      if (!url?.trim()) return;
      state.fastPathBusy = true;
      rerender();
      try {
        await api.navigateTab(client.clientId, tabId, url.trim());
        showToast(`Navigating tab #${tabId}`, "success");
        setTimeout(() => void refreshAll(), 800);
      } catch (err) {
        showToast(err.message || "Navigate failed", "error");
      } finally {
        state.fastPathBusy = false;
        rerender();
      }
    });
  });

  container.querySelectorAll("[data-fp-eval]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const tabId = btn.getAttribute("data-fp-eval");
      state.evalTabId = state.evalTabId === tabId ? null : tabId;
      rerender();
      container.querySelector("#fp-eval-expr")?.focus();
    });
  });

  const evalInput = container.querySelector("#fp-eval-expr");
  evalInput?.addEventListener("input", (e) => {
    state.evalExpr = e.target.value;
  });
  container.querySelector("#fp-eval-cancel")?.addEventListener("click", () => {
    state.evalTabId = null;
    rerender();
  });

  const doEval = async () => {
    if (!state.evalTabId || !state.evalExpr.trim()) return;
    state.fastPathBusy = true;
    rerender();
    try {
      const res = await api.evalTab(client.clientId, state.evalTabId, state.evalExpr);
      state.fastPathOutputTitle = `Eval Result · Tab #${state.evalTabId}`;
      state.fastPathOutputText = prettyJson(res.result ?? res);
    } catch (err) {
      showToast(err.message || "Eval failed", "error");
    } finally {
      state.fastPathBusy = false;
      rerender();
    }
  };

  container.querySelector("#fp-eval-run")?.addEventListener("click", () => void doEval());
  evalInput?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      void doEval();
    }
  });

  container.querySelectorAll("[data-fp-agent]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.tabId = btn.getAttribute("data-fp-agent");
      state.action = "agent.run";
      state.subTab = "agent";
      rerender();
      container.querySelector("#rc-prompt")?.focus();
    });
  });

  container.querySelectorAll("[data-fp-close]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const tabId = btn.getAttribute("data-fp-close");
      if (!window.confirm(`Close tab #${tabId}?`)) return;
      try {
        await api.closeTab(client.clientId, tabId);
        showToast(`Closed tab #${tabId}`, "info");
        setTimeout(() => void refreshAll(), 500);
      } catch (err) {
        showToast(err.message || "Close tab failed", "error");
      }
    });
  });

  container.querySelector("#fp-clear-shot")?.addEventListener("click", () => {
    state.screenshotDataUrl = null;
    rerender();
  });
  container.querySelector("#fp-clear-out")?.addEventListener("click", () => {
    state.fastPathOutputText = "";
    rerender();
  });
}

function renderConvsSubTab(_client, locale) {
  const convs = state.convs || [];
  const detail = state.convDetail;
  const messages = Array.isArray(detail?.messages) ? detail.messages : [];

  return `
    <div class="df-convs-grid">
      <div class="df-card df-card-tight">
        <div class="df-card-header">
          <div class="df-card-title">
            <span>${esc(t("remote.tabConvs"))}</span>
            <span class="df-nav-badge">${convs.length}</span>
          </div>
          <div style="display:flex;gap:6px">
            <button type="button" class="df-btn df-btn-sm df-btn-primary" id="cv-new">+ ${esc(t("remote.convCreate"))}</button>
            <button type="button" class="df-btn df-btn-ghost df-btn-sm df-btn-icon ${state.convsLoading ? "is-refreshing" : ""}" id="cv-refresh" aria-label="${esc(t("common.refresh"))}" title="${esc(t("common.refresh"))}" ${state.convsLoading ? "disabled" : ""}>${icon("refresh")}</button>
          </div>
        </div>
        ${
          state.convsLoading
            ? `<div class="df-empty is-compact"><div class="df-boot-spinner"></div></div>`
            : convs.length === 0
              ? renderEmptyState({ title: t("remote.convEmpty"), compact: true })
              : `<div class="df-list">
                  ${convs
                    .map(
                      (cv) => `
                    <div class="df-row is-clickable ${cv.id === state.selectedConvId ? "is-selected" : ""}" role="button" tabindex="0" data-cv-id="${esc(cv.id)}">
                      <div class="df-row-main">
                        <div class="df-row-title truncate">${esc(cv.title || cv.id)}</div>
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
            ? renderEmptyState({ title: "Select a conversation to view messages", compact: true })
            : state.convDetailLoading
              ? `<div class="df-empty is-compact"><div class="df-boot-spinner"></div></div>`
              : `
                <div class="df-card-header">
                  <div class="df-card-title truncate">${esc(detail?.title || state.selectedConvId)}</div>
                  <div style="display:flex;gap:6px;flex-wrap:wrap">
                    <button type="button" class="df-btn df-btn-sm" id="cv-focus">${esc(t("remote.convSelect"))}</button>
                    <button type="button" class="df-btn df-btn-sm" id="cv-rename">${esc(t("remote.convRename"))}</button>
                    <button type="button" class="df-btn df-btn-sm df-btn-primary" id="cv-dispatch">${esc(t("remote.useForAgent"))}</button>
                    <button type="button" class="df-btn df-btn-danger df-btn-sm df-btn-icon" id="cv-delete" aria-label="${esc(t("common.delete"))}" title="${esc(t("common.delete"))}">${icon("trash")}</button>
                  </div>
                </div>
                <div class="df-timeline">
                  ${
                    messages.length === 0
                      ? renderEmptyState({ title: t("common.noData"), compact: true })
                      : messages
                          .map(
                            (m) => `
                        <div class="df-msg-card">
                          <div class="df-msg-head">
                            <span class="df-pill ${m.role === "user" ? "df-pill-accent" : "df-pill-green"}">${esc(m.role || "msg")}</span>
                          </div>
                          <div class="df-msg-body">${esc(typeof m.content === "string" ? m.content : prettyJson(m.content))}</div>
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

function bindConvsSubTab(container, client, rerender) {
  container
    .querySelector("#cv-refresh")
    ?.addEventListener("click", () => void loadConversations(client.clientId, rerender));

  container.querySelector("#cv-new")?.addEventListener("click", async () => {
    const title = window.prompt("New conversation title (optional):", "");
    if (title === null) return;
    try {
      await api.createClientConversation(client.clientId, title.trim() || undefined);
      showToast("Conversation created", "success");
      await loadConversations(client.clientId, rerender);
    } catch (err) {
      showToast(err.message || "Create failed", "error");
    }
  });

  container.querySelectorAll("[data-cv-id]").forEach((row) => {
    const activate = () => {
      const id = row.getAttribute("data-cv-id");
      if (id) void loadConversationDetail(client.clientId, id, rerender);
    };
    row.addEventListener("click", activate);
    row.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        activate();
      }
    });
  });

  container.querySelector("#cv-focus")?.addEventListener("click", async () => {
    if (!state.selectedConvId) return;
    try {
      await api.selectClientConversation(client.clientId, state.selectedConvId);
      showToast("Focused in client Side Panel", "success");
    } catch (err) {
      showToast(err.message || "Select failed", "error");
    }
  });

  container.querySelector("#cv-rename")?.addEventListener("click", async () => {
    if (!state.selectedConvId) return;
    const nextTitle = window.prompt("New title:", state.convDetail?.title || "");
    if (!nextTitle?.trim()) return;
    try {
      await api.renameClientConversation(client.clientId, state.selectedConvId, nextTitle.trim());
      showToast("Renamed", "success");
      await loadConversations(client.clientId, rerender);
      await loadConversationDetail(client.clientId, state.selectedConvId, rerender);
    } catch (err) {
      showToast(err.message || "Rename failed", "error");
    }
  });

  container.querySelector("#cv-dispatch")?.addEventListener("click", () => {
    if (!state.selectedConvId) return;
    state.convMode = "id";
    state.convIdInput = state.selectedConvId;
    state.subTab = "agent";
    rerender();
    container.querySelector("#rc-prompt")?.focus();
  });

  container.querySelector("#cv-delete")?.addEventListener("click", async () => {
    if (!state.selectedConvId || !window.confirm(t("common.confirmDelete"))) return;
    try {
      await api.deleteClientConversation(client.clientId, state.selectedConvId);
      state.selectedConvId = null;
      state.convDetail = null;
      showToast("Deleted", "info");
      await loadConversations(client.clientId, rerender);
    } catch (err) {
      showToast(err.message || "Delete failed", "error");
    }
  });
}
