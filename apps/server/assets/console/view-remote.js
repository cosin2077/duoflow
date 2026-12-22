import { api } from "./api.js";
import { getLocale, t } from "./i18n.js";
import {
  copyText,
  esc,
  formatRelativeTime,
  icon,
  prettyJson,
  showToast,
  statusPillClass,
} from "./utils.js";

const state = {
  selectedClientId: null,
  subTab: "agent", // agent | tabs | convs
  action: "agent.run",
  targetTabId: "",
  convMode: "last",
  convIdInput: "",
  openUrl: "",
  prompt: "",
  dispatching: false,

  // Active SSE stream
  activeTask: null,
  streamText: "",
  streamEvents: [],
  eventSource: null,

  // Tasks list
  tasks: [],
  tasksLoading: false,
  inspectedTaskId: null,

  // Fast path output
  fastPathBusy: false,
  screenshotDataUrl: null,
  screenshotMeta: "",
  fastPathOutputTitle: "",
  fastPathOutputText: "",
  openTabUrl: "",
  evalTabId: null,
  evalExpr: "document.title",

  // Conversations
  convs: [],
  convsLoading: false,
  selectedConvId: null,
  selectedConvDetail: null,
  convDetailLoading: false,
};

export function selectRemoteClient(clientId) {
  if (clientId && clientId !== state.selectedClientId) {
    state.selectedClientId = clientId;
    state.targetTabId = "";
    state.convs = [];
    state.selectedConvId = null;
    state.selectedConvDetail = null;
    state.screenshotDataUrl = null;
    state.fastPathOutputText = "";
  }
}

export function closeRemoteStream() {
  if (state.eventSource) {
    state.eventSource.close();
    state.eventSource = null;
  }
}

function attachTaskStream(taskId, rerender) {
  closeRemoteStream();
  state.streamText = "";
  state.streamEvents = [];
  const es = api.openTaskStream(taskId);
  state.eventSource = es;

  es.addEventListener("task", (ev) => {
    try {
      const task = JSON.parse(ev.data);
      state.activeTask = task;
      if (task.result && !state.streamText) state.streamText = task.result;
      const idx = state.tasks.findIndex((item) => item.taskId === task.taskId);
      if (idx >= 0) state.tasks[idx] = task;
      else state.tasks.unshift(task);
      if (task.finishedAt !== null || ["completed", "failed", "cancelled"].includes(task.status)) {
        closeRemoteStream();
      }
      rerender();
    } catch {
      // ignore malformed frame
    }
  });

  es.addEventListener("delta", (ev) => {
    try {
      const delta = JSON.parse(ev.data);
      if (delta.kind === "text" && delta.text) {
        state.streamText += delta.text;
      } else {
        state.streamEvents.push({
          kind: delta.kind,
          text:
            delta.text ||
            delta.detail?.name ||
            delta.detail?.status ||
            JSON.stringify(delta.detail || ""),
          at: Date.now(),
        });
        if (state.streamEvents.length > 60) state.streamEvents.shift();
      }
      rerender();
    } catch {
      // ignore
    }
  });

  es.onerror = () => {
    if (
      state.activeTask &&
      ["completed", "failed", "cancelled"].includes(state.activeTask.status)
    ) {
      closeRemoteStream();
    }
  };
}

async function loadTasks(rerender) {
  state.tasksLoading = true;
  try {
    const res = await api.listTasks({
      limit: 30,
      ...(state.selectedClientId ? { clientId: state.selectedClientId } : {}),
    });
    state.tasks = res.tasks || [];
  } catch (err) {
    showToast(err.message || "Failed to load tasks", "error");
  } finally {
    state.tasksLoading = false;
    rerender();
  }
}

async function loadConversations(clientId, rerender) {
  if (!clientId) return;
  state.convsLoading = true;
  rerender();
  try {
    const res = await api.listClientConversations(clientId, 60);
    state.convs = res.conversations || res.items || [];
  } catch (err) {
    showToast(err.message || "Failed to load conversations", "error");
    state.convs = [];
  } finally {
    state.convsLoading = false;
    rerender();
  }
}

async function loadConversationDetail(clientId, convId, rerender) {
  state.selectedConvId = convId;
  state.convDetailLoading = true;
  rerender();
  try {
    state.selectedConvDetail = await api.getClientConversation(clientId, convId);
  } catch (err) {
    showToast(err.message || "Failed to load conversation", "error");
    state.selectedConvDetail = null;
  } finally {
    state.convDetailLoading = false;
    rerender();
  }
}

let lastTasksClientKey = "__init__";

export function renderRemoteView(container, ctx) {
  const { clients, refreshAll } = ctx;
  const locale = getLocale();
  const rerender = () => renderRemoteView(container, ctx);

  if (clients.length > 0) {
    if (!state.selectedClientId || !clients.some((c) => c.clientId === state.selectedClientId)) {
      state.selectedClientId = clients[0].clientId;
    }
  }
  const selectedClient = clients.find((c) => c.clientId === state.selectedClientId) || null;

  const tasksKey = state.selectedClientId || "__all__";
  if (lastTasksClientKey !== tasksKey) {
    lastTasksClientKey = tasksKey;
    void loadTasks(rerender);
    if (state.subTab === "convs" && state.selectedClientId) {
      void loadConversations(state.selectedClientId, rerender);
    }
  }

  container.innerHTML = `
    <div class="df-remote-layout">
      <aside class="df-fleet-rail">
        <div class="df-card-header">
          <div class="df-card-title">
            <span>${esc(t("remote.clients"))}</span>
            <span class="df-nav-badge ${clients.length ? "is-live" : ""}">${clients.length}</span>
          </div>
          <button type="button" class="df-btn df-btn-ghost df-btn-sm" id="rc-refresh-fleet">${icon("refresh")}</button>
        </div>
        <div style="flex:1;overflow:auto">
          ${
            clients.length === 0
              ? `<div class="df-empty" style="padding:28px 14px">
                  <div class="df-empty-title">${esc(t("remote.noClients"))}</div>
                  <div style="font-size:11.5px">${esc(t("remote.noClientsHint"))}</div>
                </div>`
              : clients
                  .map(
                    (c) => `
                  <div class="df-fleet-item ${c.clientId === state.selectedClientId ? "is-selected" : ""}" data-select-client="${esc(c.clientId)}">
                    <div class="df-row-title">
                      <span class="df-live-dot"></span>
                      <span class="truncate">${esc(c.clientName || c.clientId)}</span>
                    </div>
                    <div class="df-row-meta">
                      <span class="mono">${esc(c.clientId.slice(0, 14))}</span>
                      <span>${c.tabs?.length ?? 0} tabs</span>
                      <span>${esc(formatRelativeTime(c.updatedAt, locale))}</span>
                    </div>
                  </div>`,
                  )
                  .join("")
          }
        </div>
      </aside>

      <section class="df-remote-body">
        ${
          !selectedClient
            ? renderNoClientPane(locale)
            : `
          <div class="df-tabs">
            <button type="button" class="df-tab ${state.subTab === "agent" ? "is-active" : ""}" data-subtab="agent">${esc(t("remote.tabAgent"))}</button>
            <button type="button" class="df-tab ${state.subTab === "tabs" ? "is-active" : ""}" data-subtab="tabs">${esc(t("remote.tabTabs"))} <span class="df-nav-badge">${selectedClient.tabs?.length ?? 0}</span></button>
            <button type="button" class="df-tab ${state.subTab === "convs" ? "is-active" : ""}" data-subtab="convs">${esc(t("remote.tabConvs"))}</button>
          </div>
          <div class="df-remote-pane">
            ${
              state.subTab === "agent"
                ? renderAgentSubTab(selectedClient, locale)
                : state.subTab === "tabs"
                  ? renderTabsSubTab(selectedClient)
                  : renderConvsSubTab(selectedClient, locale)
            }
          </div>`
        }
      </section>
    </div>
  `;

  // Bind fleet events
  container.querySelector("#rc-refresh-fleet")?.addEventListener("click", () => {
    void refreshAll();
    void loadTasks(rerender);
  });
  container.querySelectorAll("[data-select-client]").forEach((el) => {
    el.addEventListener("click", () => {
      selectRemoteClient(el.getAttribute("data-select-client"));
      lastTasksClientKey = "__reload__";
      rerender();
    });
  });
  container.querySelectorAll("[data-subtab]").forEach((el) => {
    el.addEventListener("click", () => {
      state.subTab = el.getAttribute("data-subtab");
      if (state.subTab === "convs" && selectedClient) {
        void loadConversations(selectedClient.clientId, rerender);
      } else {
        rerender();
      }
    });
  });

  if (selectedClient) {
    if (state.subTab === "agent") bindAgentSubTab(container, selectedClient, rerender);
    else if (state.subTab === "tabs")
      bindTabsSubTab(container, selectedClient, refreshAll, rerender);
    else bindConvsSubTab(container, selectedClient, rerender);
  }
}

function renderNoClientPane(locale) {
  return `
    <div class="df-remote-pane">
      <div class="df-empty" style="margin-bottom:20px">
        <div class="df-empty-title">${esc(t("remote.selectClient"))}</div>
        <div style="max-width:420px;font-size:12px">${esc(t("remote.noClientsHint"))}</div>
      </div>
      ${renderRecentTasksCard(locale)}
    </div>
  `;
}

function renderAgentSubTab(client, locale) {
  const tabs = client.tabs || [];
  const activeTask = state.activeTask;
  const activeRunning =
    activeTask &&
    activeTask.finishedAt === null &&
    !["completed", "failed", "cancelled"].includes(activeTask.status);

  return `
    <div class="df-composer-box">
      <div class="df-composer-controls">
        <select class="df-select" id="rc-action" aria-label="${esc(t("remote.action"))}">
          <option value="agent.run" ${state.action === "agent.run" ? "selected" : ""}>agent.run</option>
          <option value="agent.steer" ${state.action === "agent.steer" ? "selected" : ""}>agent.steer</option>
          <option value="tab.open_run" ${state.action === "tab.open_run" ? "selected" : ""}>tab.open_run</option>
        </select>
        ${
          state.action !== "tab.open_run"
            ? `<select class="df-select" id="rc-tab" aria-label="${esc(t("remote.targetTab"))}" style="max-width:300px">
                <option value="">${esc(t("remote.anyTab"))}</option>
                ${tabs
                  .map(
                    (tab) =>
                      `<option value="${esc(tab.tabId)}" ${state.targetTabId === tab.tabId ? "selected" : ""}>#${esc(tab.tabId)} · ${esc((tab.title || tab.host || tab.url).slice(0, 48))}</option>`,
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
                <span class="df-pill ${statusPillClass(activeTask.status)}">${esc(activeTask.status)}</span>
                <span class="mono">${esc(activeTask.taskId)}</span>
                ${activeTask.resolvedConvId ? `<span class="mono muted">${esc(activeTask.resolvedConvId)}</span>` : ""}
              </div>
              <div style="display:flex;gap:6px">
                ${activeRunning ? `<button type="button" class="df-btn df-btn-danger df-btn-sm" id="rc-cancel-active">${esc(t("remote.cancelTask"))}</button>` : ""}
                <button type="button" class="df-btn df-btn-ghost df-btn-sm" id="rc-close-stream">${esc(t("common.close"))}</button>
              </div>
            </div>
            <div class="df-stream-output">${esc(
              state.streamText ||
                activeTask.result ||
                activeTask.error ||
                (activeRunning ? "Waiting for browser Agent output…" : "No output"),
            )}</div>
            ${
              state.streamEvents.length > 0
                ? `<div class="df-stream-events">
                    ${state.streamEvents
                      .map(
                        (e) =>
                          `<span class="df-pill ${e.kind === "tool" ? "df-pill-accent" : ""}">${esc(e.kind)}: ${esc(String(e.text).slice(0, 60))}</span>`,
                      )
                      .join("")}
                  </div>`
                : ""
            }
          </div>`
        : ""
    }

    ${renderRecentTasksCard(locale)}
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
        <button type="button" class="df-btn df-btn-ghost df-btn-sm" id="rc-reload-tasks">${icon("refresh")}</button>
      </div>
      ${
        state.tasks.length === 0
          ? `<div class="df-empty" style="padding:26px"><div class="df-empty-title">${esc(t("remote.noTasks"))}</div></div>`
          : `<div class="df-list">
              ${state.tasks
                .map((task) => {
                  const isOpen = state.inspectedTaskId === task.taskId;
                  const canCancel =
                    task.finishedAt === null &&
                    !["completed", "failed", "cancelled"].includes(task.status);
                  return `
                    <div class="df-row is-clickable ${isOpen ? "is-selected" : ""}" data-inspect-task="${esc(task.taskId)}">
                      <div class="df-row-main">
                        <div class="df-row-title">
                          <span class="df-pill ${statusPillClass(task.status)}">${esc(task.status)}</span>
                          <span class="df-pill mono">${esc(task.action)}</span>
                          <span class="truncate">${esc(task.input?.text || task.input?.url || task.taskId)}</span>
                        </div>
                        <div class="df-row-meta">
                          <span class="mono">${esc(task.taskId)}</span>
                          ${task.resolvedTabId ? `<span>tab #${esc(task.resolvedTabId)}</span>` : ""}
                          <span>${esc(formatRelativeTime(task.createdAt, locale))}</span>
                        </div>
                      </div>
                      <div class="df-row-right">
                        ${canCancel ? `<button type="button" class="df-btn df-btn-danger df-btn-sm" data-cancel-task="${esc(task.taskId)}">${esc(t("common.cancel"))}</button>` : ""}
                      </div>
                    </div>
                    ${
                      isOpen
                        ? `<div style="padding:12px 14px;background:var(--bg-code);border-bottom:1px solid var(--border)">
                            ${task.result ? `<div style="margin-bottom:8px"><strong style="font-size:11.5px;color:var(--green)">Result</strong><pre class="df-pre" style="margin-top:4px">${esc(task.result)}</pre></div>` : ""}
                            ${task.error ? `<div style="margin-bottom:8px"><strong style="font-size:11.5px;color:var(--red)">Error</strong><pre class="df-pre" style="margin-top:4px">${esc(task.error)}</pre></div>` : ""}
                            <details class="df-details" style="border:1px solid var(--border);border-radius:6px">
                              <summary>Task JSON</summary>
                              <div class="df-details-body">${esc(prettyJson(task))}</div>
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

function bindAgentSubTab(container, client, rerender) {
  container.querySelector("#rc-action")?.addEventListener("change", (e) => {
    state.action = e.target.value;
    rerender();
  });
  container.querySelector("#rc-tab")?.addEventListener("change", (e) => {
    state.targetTabId = e.target.value;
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
    if (!text) return;
    if (state.action === "tab.open_run" && !state.openUrl.trim()) {
      showToast("tab.open_run 需要填写目标 URL", "error");
      return;
    }
    state.dispatching = true;
    rerender();
    try {
      const payload = {
        action: state.action,
        target: {
          clientId: client.clientId,
          ...(state.targetTabId && state.action !== "tab.open_run"
            ? { tabId: state.targetTabId }
            : {}),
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
      attachTaskStream(res.task.taskId, rerender);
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
      rerender();
    } catch (err) {
      showToast(err.message || "Cancel failed", "error");
    }
  });
  container.querySelector("#rc-close-stream")?.addEventListener("click", () => {
    closeRemoteStream();
    state.activeTask = null;
    rerender();
  });
  container
    .querySelector("#rc-reload-tasks")
    ?.addEventListener("click", () => void loadTasks(rerender));
  container.querySelectorAll("[data-inspect-task]").forEach((el) => {
    el.addEventListener("click", (e) => {
      if (e.target.closest("[data-cancel-task]")) return;
      const id = el.getAttribute("data-inspect-task");
      state.inspectedTaskId = state.inspectedTaskId === id ? null : id;
      rerender();
    });
  });
  container.querySelectorAll("[data-cancel-task]").forEach((btn) => {
    btn.addEventListener("click", async (e) => {
      e.stopPropagation();
      const id = btn.getAttribute("data-cancel-task");
      try {
        await api.cancelTask(id);
        showToast("Cancel requested", "info");
        void loadTasks(rerender);
      } catch (err) {
        showToast(err.message || "Cancel failed", "error");
      }
    });
  });
}

function renderTabsSubTab(client) {
  const tabs = client.tabs || [];
  return `
    <div class="df-composer-box" style="display:flex;gap:8px;align-items:center;padding:10px 12px">
      <input class="df-input" id="fp-open-url" placeholder="${esc(t("remote.openTabPlaceholder"))}" value="${esc(state.openTabUrl)}">
      <button type="button" class="df-btn df-btn-primary" id="fp-open-btn" ${state.fastPathBusy ? "disabled" : ""}>${esc(t("remote.openTab"))}</button>
    </div>

    <div class="df-card df-card-tight">
      <div class="df-card-header">
        <div class="df-card-title"><span>Tabs · ${esc(client.clientName || client.clientId)}</span><span class="df-nav-badge">${tabs.length}</span></div>
      </div>
      ${
        tabs.length === 0
          ? `<div class="df-empty"><div class="df-empty-title">${esc(t("remote.noTabs"))}</div></div>`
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
                    ? `<div style="padding:10px 14px;background:var(--bg-sidebar);border-bottom:1px solid var(--border);display:flex;gap:8px;align-items:center">
                        <input class="df-input mono" id="fp-eval-expr" value="${esc(state.evalExpr)}" placeholder="JavaScript expression">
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
        ? `<div class="df-card df-card-tight" style="margin-top:14px">
            <div class="df-card-header">
              <div class="df-card-title">${esc(state.fastPathOutputTitle)}</div>
              <div style="display:flex;gap:6px">
                <button type="button" class="df-btn df-btn-sm" id="fp-copy-out">${esc(t("common.copy"))}</button>
                <button type="button" class="df-btn df-btn-ghost df-btn-sm" id="fp-clear-out">${esc(t("common.close"))}</button>
              </div>
            </div>
            <pre class="df-pre" style="border:0;border-radius:0">${esc(state.fastPathOutputText)}</pre>
          </div>`
        : ""
    }
  `;
}

function bindTabsSubTab(container, client, refreshAll, rerender) {
  const openInput = container.querySelector("#fp-open-url");
  openInput?.addEventListener("input", (e) => {
    state.openTabUrl = e.target.value;
  });
  container.querySelector("#fp-open-btn")?.addEventListener("click", async () => {
    const url = state.openTabUrl.trim();
    if (!url) return;
    state.fastPathBusy = true;
    rerender();
    try {
      await api.openTab(client.clientId, { url, active: true });
      state.openTabUrl = "";
      showToast("Tab opened", "success");
      setTimeout(() => void refreshAll(), 600);
    } catch (err) {
      showToast(err.message || "Open tab failed", "error");
    } finally {
      state.fastPathBusy = false;
      rerender();
    }
  });

  container.querySelectorAll("[data-fp-shot]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const tabId = btn.getAttribute("data-fp-shot");
      state.fastPathBusy = true;
      rerender();
      try {
        const res = await api.screenshotTab(client.clientId, tabId);
        const dataUrl =
          res.dataUrl ||
          (res.base64 ? `data:${res.mimeType || "image/jpeg"};base64,${res.base64}` : null);
        if (!dataUrl) throw new Error("No image returned");
        state.screenshotDataUrl = dataUrl;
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
    });
  });

  container.querySelector("#fp-eval-expr")?.addEventListener("input", (e) => {
    state.evalExpr = e.target.value;
  });
  container.querySelector("#fp-eval-cancel")?.addEventListener("click", () => {
    state.evalTabId = null;
    rerender();
  });
  container.querySelector("#fp-eval-run")?.addEventListener("click", async () => {
    if (!state.evalTabId || !state.evalExpr.trim()) return;
    state.fastPathBusy = true;
    rerender();
    try {
      const res = await api.evalTab(client.clientId, state.evalTabId, state.evalExpr.trim());
      state.fastPathOutputTitle = `Eval Result · Tab #${state.evalTabId}`;
      state.fastPathOutputText = prettyJson(res.result !== undefined ? res.result : res);
    } catch (err) {
      showToast(err.message || "Eval failed", "error");
    } finally {
      state.fastPathBusy = false;
      rerender();
    }
  });

  container.querySelectorAll("[data-fp-agent]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.targetTabId = btn.getAttribute("data-fp-agent") || "";
      state.action = "agent.run";
      state.subTab = "agent";
      rerender();
    });
  });

  container.querySelectorAll("[data-fp-close]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const tabId = btn.getAttribute("data-fp-close");
      if (!window.confirm(`Close tab #${tabId}?`)) return;
      try {
        await api.closeTab(client.clientId, tabId, true);
        showToast(`Tab #${tabId} closed`, "success");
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
  container.querySelector("#fp-copy-out")?.addEventListener("click", () => {
    void copyText(state.fastPathOutputText).then(() => showToast(t("common.copied"), "success"));
  });
}

function renderConvsSubTab(client, locale) {
  const detail = state.selectedConvDetail;
  const messages = detail?.messages || detail?.conversation?.messages || [];
  return `
    <div style="display:grid;grid-template-columns:minmax(260px,340px) minmax(0,1fr);gap:14px;align-items:start">
      <div class="df-card df-card-tight">
        <div class="df-card-header">
          <div class="df-card-title"><span>${esc(t("remote.tabConvs"))}</span><span class="df-nav-badge">${state.convs.length}</span></div>
          <div style="display:flex;gap:4px">
            <button type="button" class="df-btn df-btn-sm df-btn-primary" id="cv-create">${esc(t("remote.convCreate"))}</button>
            <button type="button" class="df-btn df-btn-sm df-btn-ghost" id="cv-refresh">${icon("refresh")}</button>
          </div>
        </div>
        ${
          state.convsLoading
            ? `<div class="df-empty" style="padding:24px"><div class="df-boot-spinner"></div></div>`
            : state.convs.length === 0
              ? `<div class="df-empty" style="padding:24px"><div class="df-empty-title">${esc(t("remote.convEmpty"))}</div></div>`
              : `<div class="df-list">
                  ${state.convs
                    .map((c) => {
                      const id = c.id || c.convId;
                      return `
                        <div class="df-row is-clickable ${state.selectedConvId === id ? "is-selected" : ""}" data-open-conv="${esc(id)}">
                          <div class="df-row-main">
                            <div class="df-row-title"><span class="truncate">${esc(c.title || id)}</span></div>
                            <div class="df-row-meta">
                              <span class="mono">${esc(String(id).slice(0, 16))}</span>
                              ${c.messageCount !== undefined ? `<span>${c.messageCount} msgs</span>` : ""}
                              ${c.updatedAt ? `<span>${esc(formatRelativeTime(c.updatedAt, locale))}</span>` : ""}
                            </div>
                          </div>
                        </div>`;
                    })
                    .join("")}
                </div>`
        }
      </div>

      <div class="df-card df-card-tight">
        ${
          !state.selectedConvId
            ? `<div class="df-empty"><div class="df-empty-title">${esc(t("remote.tabConvs"))}</div><div style="font-size:12px">Select a conversation on the left to inspect or focus on ${esc(client.clientName || client.clientId)}</div></div>`
            : state.convDetailLoading
              ? `<div class="df-empty"><div class="df-boot-spinner"></div></div>`
              : `
                <div class="df-card-header">
                  <div class="df-card-title truncate">${esc(detail?.conversation?.title || detail?.title || state.selectedConvId)}</div>
                  <div style="display:flex;gap:6px">
                    <button type="button" class="df-btn df-btn-sm" id="cv-select">${esc(t("remote.convSelect"))}</button>
                    <button type="button" class="df-btn df-btn-sm" id="cv-rename">${esc(t("remote.convRename"))}</button>
                    <button type="button" class="df-btn df-btn-sm df-btn-primary" id="cv-dispatch">${esc(t("remote.useForAgent"))}</button>
                    <button type="button" class="df-btn df-btn-sm df-btn-danger" id="cv-delete">${icon("trash")}</button>
                  </div>
                </div>
                <div class="df-timeline" style="padding:14px">
                  ${
                    messages.length === 0
                      ? `<div class="df-empty" style="padding:20px">${esc(t("common.noData"))}</div>`
                      : messages
                          .map(
                            (m) => `
                          <div class="df-msg-card ${m.role === "user" ? "is-user" : m.role === "assistant" ? "is-assistant" : "is-tool"}">
                            <div class="df-msg-head">
                              <span class="mono">${esc(m.role || "message")}</span>
                              ${m.status ? `<span class="df-pill ${statusPillClass(m.status)}">${esc(m.status)}</span>` : ""}
                            </div>
                            <div class="df-msg-body">${esc(m.content || (m.toolResult ? prettyJson(m.toolResult) : ""))}</div>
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
  container.querySelector("#cv-refresh")?.addEventListener("click", () => {
    void loadConversations(client.clientId, rerender);
  });
  container.querySelector("#cv-create")?.addEventListener("click", async () => {
    const title = window.prompt("New conversation title (optional):", "") ?? undefined;
    try {
      const res = await api.createClientConversation(client.clientId, title ? { title } : {});
      showToast("Conversation created", "success");
      await loadConversations(client.clientId, rerender);
      const newId = res.convId || res.conversation?.id;
      if (newId) void loadConversationDetail(client.clientId, newId, rerender);
    } catch (err) {
      showToast(err.message || "Create failed", "error");
    }
  });
  container.querySelectorAll("[data-open-conv]").forEach((row) => {
    row.addEventListener("click", () => {
      void loadConversationDetail(client.clientId, row.getAttribute("data-open-conv"), rerender);
    });
  });
  container.querySelector("#cv-select")?.addEventListener("click", async () => {
    if (!state.selectedConvId) return;
    try {
      await api.selectClientConversation(client.clientId, state.selectedConvId);
      showToast("Focused in browser Side Panel", "success");
    } catch (err) {
      showToast(err.message || "Select failed", "error");
    }
  });
  container.querySelector("#cv-rename")?.addEventListener("click", async () => {
    if (!state.selectedConvId) return;
    const title = window.prompt("Rename conversation:");
    if (!title?.trim()) return;
    try {
      await api.renameClientConversation(client.clientId, state.selectedConvId, title.trim());
      showToast("Renamed", "success");
      void loadConversations(client.clientId, rerender);
      void loadConversationDetail(client.clientId, state.selectedConvId, rerender);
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
  });
  container.querySelector("#cv-delete")?.addEventListener("click", async () => {
    if (!state.selectedConvId || !window.confirm(t("common.confirmDelete"))) return;
    try {
      await api.deleteClientConversation(client.clientId, state.selectedConvId);
      state.selectedConvId = null;
      state.selectedConvDetail = null;
      showToast("Conversation deleted", "success");
      void loadConversations(client.clientId, rerender);
    } catch (err) {
      showToast(err.message || "Delete failed", "error");
    }
  });
}
