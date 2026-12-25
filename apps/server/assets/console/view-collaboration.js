import { apiRequest } from "./api.js";
import { formatTaskStatus, getLocale, t } from "./i18n.js";
import {
  esc,
  formatRelativeTime,
  formatTime,
  icon,
  openConfirmDialog,
  renderEmptyState,
  renderErrorBanner,
  renderLoadingState,
  showToast,
  statusPillClass,
} from "./utils.js";

const tr = (zh, en) => (getLocale() === "zh-CN" ? zh : en);
const channels = ["remote", "a2a", "rpc"];
const traceLink = (id) => "#/collaboration?task=" + encodeURIComponent(id);
const taskLink = (id) => "#/tasks?taskId=" + encodeURIComponent(id);
const shortClientId = (id) => {
  const s = String(id || "");
  if (s.length <= 18) return s;
  return `${s.slice(0, 8)}…${s.slice(-6)}`;
};
const formatClientRef = (id, clientMap) => {
  if (!id) return esc(tr("未指定", "Unspecified"));
  const c = clientMap?.get(id);
  if (c?.clientName) {
    return `<span title="${esc(id)}">${esc(c.clientName)}</span>`;
  }
  return `<span class="mono" title="${esc(id)}">${esc(shortClientId(id))}</span>`;
};
const status = (node) =>
  `<span class="df-pill ${statusPillClass(node.status)}">${esc(formatTaskStatus(node.status))}</span>`;

function graph(nodes, clientMap) {
  const edges = new Map();
  for (const node of nodes) {
    if (!node.taskId.startsWith("a2a_")) continue;
    const key = JSON.stringify([node.controllerId, node.clientId]);
    if (!edges.has(key)) edges.set(key, []);
    edges.get(key).push(node);
  }
  return `<section class="df-card df-card-tight df-enter-card"><div class="df-card-header"><div class="df-card-title"><span class="df-card-icon df-tone-accent">${icon("collaboration")}</span><strong>${tr("A2A 协作关系", "A2A connections")}</strong><span class="df-nav-badge">${edges.size}</span></div></div>
 <p class="df-flow-note">${tr("按保留任务聚合。发起端由调用方声明，未经身份验证。选择连线查看执行链。", "Retained tasks grouped by caller and destination. Caller IDs are self-reported. Expand a connection to trace its tasks.")}</p>
 ${
   [...edges.values()]
     .map((group) => {
       const last = group.at(-1);
       return `<details class="df-edge" data-edge="${esc(JSON.stringify([last.controllerId, last.clientId]))}"><summary><span>${formatClientRef(last.controllerId, clientMap)}</span><span class="df-edge-line"><b>${group.length}</b> ${icon("arrowRight")}</span><span>${formatClientRef(last.clientId, clientMap)}</span></summary>
 ${group
   .reverse()
   .map(
     (n) =>
       `<a class="df-row is-clickable" href="${traceLink(n.taskId)}">${status(n)}<span class="mono">${esc(n.taskId)}</span><span class="muted df-meta-item">${icon("clock")}<span>${esc(formatTime(n.createdAt))}</span></span></a>`,
   )
   .join("")}</details>`;
     })
     .join("") ||
   renderEmptyState({
     iconName: "collaboration",
     title: tr("暂无 A2A 任务", "No A2A tasks yet"),
     hint: tr(
       "在扩展或外部 Agent 中发起 A2A 跨机任务后，调用关系与执行链会自动汇聚到这里。",
       "A2A cross-device calls and execution chains will appear here once dispatched.",
     ),
     actionHtml: `<a class="df-btn df-btn-sm df-btn-nav-arrow" href="#/agents">${icon("zap")}<span>${tr("前往「Agent 与设备」查看 A2A 接入指南", "Open Agents & Devices for A2A guide")}</span>${icon("arrowRight")}</a>`,
     compact: true,
   })
}</section>`;
}

function trace(nodes, id, clientMap) {
  const index = new Map(nodes.map((n) => [n.taskId, n]));
  let root = index.get(id);
  if (!root) {
    return `<section class="df-card"><div class="df-card-header"><strong>${tr("执行链", "Execution chain")}</strong></div><div class="df-empty df-empty-compact"><div class="df-empty-title">${tr("任务不存在或已过期", "Task unavailable or expired")}</div><div class="df-empty-hint">${tr("任务 ID", "Task ID")}: <code class="mono">${esc(id)}</code> · ${tr("该记录可能已被清理或超出保留窗口。", "This record may have been pruned or is outside the retention window.")}</div><div class="df-empty-actions"><a class="df-btn df-btn-primary df-btn-sm" href="#/collaboration">${tr("返回协作关系", "Back to Collaboration")}</a><a class="df-btn df-btn-sm" href="#/tasks">${esc(t("nav.tasks"))}</a></div></div></section>`;
  }
  const visited = new Set();
  const children = new Map();
  for (const n of nodes) {
    if (!children.has(n.parentTaskId)) children.set(n.parentTaskId, []);
    children.get(n.parentTaskId).push(n);
  }
  while (index.has(root.parentTaskId) && !visited.has(root.taskId)) {
    visited.add(root.taskId);
    root = index.get(root.parentTaskId);
  }
  visited.clear();
  const queue = [[root, 0]],
    rows = [];
  while (queue.length) {
    const [node, depth] = queue.pop();
    if (visited.has(node.taskId)) continue;
    visited.add(node.taskId);
    const elapsed =
      !Number.isFinite(node.finishedAt) || !Number.isFinite(node.createdAt)
        ? ""
        : ` · ${((node.finishedAt - node.createdAt) / 1000).toFixed(1)}s`;
    rows.push(`<article class="df-trace ${id === node.taskId ? "is-current" : ""}" style="margin-inline-start:${Math.min(depth, 5) * 12}px">
 <div class="df-row-title">${depth ? "↳" : ""} ${status(node)} <b>${esc(node.action)}</b>${node.directChat ? ` <span class="df-pill df-pill-accent">${esc(tr("直接对话", "Direct chat"))}</span>` : ""} · ${formatClientRef(node.clientId, clientMap)}</div>
 <div class="df-row-meta">${esc(formatTime(node.createdAt))}${elapsed} · ${esc(node.taskId)}${node.contextId ? ` · <span class="mono" title="${esc(node.contextId)}">ctx:${esc(shortClientId(node.contextId))}</span>` : ""}</div>
 ${node.parentTaskId ? `<div class="df-row-meta">${tr("父任务", "Parent")} · ${index.has(node.parentTaskId) ? `<a href="${traceLink(node.parentTaskId)}">${esc(node.parentTaskId)}</a>` : tr("已不在保留范围", "No longer retained")}</div>` : ""}
 <a class="df-btn df-btn-sm" href="${taskLink(node.taskId)}">${tr("查看任务", "View task")}</a></article>`);
    for (const child of [...(children.get(node.taskId) || [])].reverse())
      queue.push([child, depth + 1]);
  }
  return `<section class="df-card"><div class="df-card-header"><strong>${tr("执行链", "Execution chain")} · ${rows.length}</strong><a href="#/collaboration">${t("nav.collaboration")}</a></div>${rows.join("")}</section>`;
}

function permissions(access, clients, nodes, clientMap) {
  const realClients = (clients || []).filter((c) => c && !c.synthetic);
  const devices = new Set([
    ...access.devices.map((d) => d.clientId),
    ...realClients.map((c) => c.clientId),
    ...nodes.map((n) => n.clientId).filter(Boolean),
  ]);
  const sortedDevices = [...devices].sort((a, b) => {
    const ca = clientMap.get(a);
    const cb = clientMap.get(b);
    const aOnline = Boolean(ca?.online);
    const bOnline = Boolean(cb?.online);
    return (
      Number(Boolean(ca?.archived)) - Number(Boolean(cb?.archived)) ||
      Number(bOnline) - Number(aOnline) ||
      (aOnline && bOnline ? 0 : Number(cb?.lastSeenAt || 0) - Number(ca?.lastSeenAt || 0)) ||
      (ca?.clientName || a).localeCompare(cb?.clientName || b) ||
      a.localeCompare(b)
    );
  });
  const activeDevices = [];
  const archivedDevices = [];
  for (const devId of sortedDevices) {
    const info = clientMap.get(devId);
    if (info?.archived || !info) archivedDevices.push(devId);
    else activeDevices.push(devId);
  }
  const locale = getLocale();
  const titles = [tr("远控派发", "Remote tasks"), "A2A", tr("实时操作", "Live RPC")];
  const row = (id, rule, readOnly = false) => {
    const info = id ? clientMap.get(id) : null;
    const isArchived = Boolean(info?.archived);
    const isHistorical = Boolean(id && !info);
    const statusLabel = isArchived
      ? t("fleet.archived")
      : isHistorical
        ? tr("历史设备", "Historical")
        : info?.online
          ? t("common.online")
          : t("common.offline");
    const legendHtml = id
      ? `<span class="df-rule-legend-inner">
          <span class="df-live-dot ${info?.online ? "" : "is-off"}"></span>
          <span>${esc(info?.clientName || shortClientId(id))}</span>
          <span class="df-pill ${info?.online ? "df-pill-green" : ""}">${esc(statusLabel)}</span>
          ${info?.clientName ? `<span class="muted mono" style="font-size:11px" title="${esc(id)}">${esc(shortClientId(id))}</span>` : ""}
          ${info?.lastSeenAt ? `<span class="muted" style="font-size:11px">${esc(formatRelativeTime(info.lastSeenAt, locale))}</span>` : ""}
        </span>`
      : esc(tr("租户总开关", "Tenant controls"));
    return `<fieldset class="df-rule ${isArchived || isHistorical ? "is-archived" : ""}" data-device="${esc(id)}" ${readOnly ? "disabled" : ""}><legend>${legendHtml}</legend>
 ${channels.map((key, i) => `<label><input type="checkbox" name="${key}" ${rule?.[key] === false ? "" : "checked"} ${readOnly ? "disabled" : ""}> ${titles[i]}</label>`).join("")}</fieldset>`;
  };
  return `<form class="df-card df-card-tight df-enter-card" id="df-access"><div class="df-card-header"><div class="df-card-title"><span class="df-card-icon df-tone-green">${icon("shieldCheck")}</span><strong>${t("nav.access")}</strong></div><button class="df-btn df-btn-primary df-btn-sm" disabled>${icon("check")}<span>${t("common.save")}</span></button></div>
 <p class="df-flow-note">${tr("总开关关闭后，设备无法单独开启。实时操作包括读取页面、脚本和会话。禁用某台设备的远控派发后，调用方须显式指定其他获准设备，不可自动路由。已创建任务不受影响。", "Tenant restrictions override devices. Live RPC includes page reads, scripts and conversations. After disabling dispatch on a device, callers must explicitly target an allowed device instead of auto-routing. Existing tasks are unaffected.")}</p>
 ${row("", access)}${activeDevices
   .map((id) =>
     row(
       id,
       access.devices.find((d) => d.clientId === id),
       false,
     ),
   )
   .join("")}${
   archivedDevices.length > 0
     ? `<details class="df-details df-archived-rules"><summary><span>${tr(`已归档 / 历史设备（${archivedDevices.length} · 只读）`, `Archived / historical devices (${archivedDevices.length} · read-only)`)}</span></summary><div class="df-details-body">${archivedDevices
         .map((id) =>
           row(
             id,
             access.devices.find((d) => d.clientId === id),
             true,
           ),
         )
         .join("")}</div></details>`
     : ""
}</form>`;
}

export async function renderCollaboration(container, ctx, view, id, isPoll) {
  const existing = container.querySelector("#df-access");
  if (existing?.dataset.dirty && view === "access") {
    if (isPoll || existing.inert) return;
    if (
      !(await openConfirmDialog({
        title: t("nav.access"),
        description: tr(
          "放弃未保存的更改并重新加载权限？",
          "Discard edits and reload permissions?",
        ),
        confirmLabel: t("common.refresh"),
      })) ||
      !existing.isConnected
    )
      return;
  }
  if (isPoll && view === "access") return;
  const previous = container.querySelector(".df-flow");
  const background = isPoll && previous;
  const slot = document.createElement("div");
  slot.className = "df-page df-flow";
  slot.innerHTML = renderLoadingState({
    title: view === "access" ? t("loading.accessTitle") : t("loading.collabTitle"),
    hint: t("loading.hint"),
    iconName: view === "access" ? "access" : "collaboration",
    variant: "card",
    rows: 4,
  });
  if (!background) container.replaceChildren(slot);
  try {
    const { nodes, access } = await apiRequest("/console/collaboration");
    if (background ? !previous.isConnected : !slot.isConnected) return;
    if (background && previous.snapshot === JSON.stringify(nodes)) return;
    if (view === "collaboration") slot.snapshot = JSON.stringify(nodes);
    const allClients = ctx.allClients || ctx.clients || [];
    const clientMap = new Map(allClients.map((c) => [c.clientId, c]));
    slot.innerHTML =
      view === "access"
        ? permissions(access, allClients, nodes, clientMap)
        : id
          ? trace(nodes, id, clientMap)
          : graph(nodes, clientMap);
    if (background) {
      const open = new Set(
        [...previous.querySelectorAll("details[open]")].map((el) => el.dataset.edge),
      );
      const focus = document.activeElement?.closest("details")?.dataset.edge;
      const href = document.activeElement?.getAttribute("href");
      const scroll = container.scrollTop;
      for (const edge of slot.querySelectorAll("details")) edge.open = open.has(edge.dataset.edge);
      container.replaceChildren(slot);
      container.scrollTop = scroll;
      const edge = [...slot.querySelectorAll("details")].find((el) => el.dataset.edge === focus);
      const restore = href
        ? [...slot.querySelectorAll("a")].find((el) => el.getAttribute("href") === href)
        : edge?.querySelector("summary");
      restore?.focus({ preventScroll: true });
    }
    const form = slot.querySelector("form");
    if (!form) return;
    const save = form.querySelector("button");
    form.onchange = () => {
      form.dataset.dirty = "true";
      save.disabled = false;
    };
    form.onsubmit = async (e) => {
      e.preventDefault();
      if (save.disabled) return;
      save.disabled = true;
      try {
        if (
          !(await openConfirmDialog({
            title: t("nav.access"),
            description: tr("将权限变更应用到当前租户？", "Apply the changes to this tenant?"),
            confirmLabel: t("common.save"),
          })) ||
          !form.isConnected
        )
          return;
        const [tenant, ...rules] = [...form.querySelectorAll("fieldset")].map((field) => ({
          clientId: field.dataset.device,
          ...Object.fromEntries(
            channels.map((key) => [key, field.querySelector("input[name=" + key + "]").checked]),
          ),
        }));
        const { clientId: _, ...flags } = tenant;
        const body = {
          revision: access.revision,
          ...flags,
          devices: rules.filter((rule) => channels.some((k) => !rule[k])),
        };
        form.inert = true;
        const result = await apiRequest("/console/access", { method: "PUT", body });
        if (!form.isConnected) return;
        access.revision = result.access.revision;
        delete form.dataset.dirty;
        showToast(tr("权限已保存", "Permissions saved"), "success");
      } catch (error) {
        if (form.isConnected) {
          showToast(error.message, "error");
          if (error.status === 409 && !form.querySelector("[data-reload]")) {
            const reload = document.createElement("button");
            reload.className = "df-btn";
            reload.type = "button";
            reload.dataset.reload = "1";
            reload.textContent = tr("重新加载权限", "Reload permissions");
            reload.onclick = () => renderCollaboration(container, ctx, view, id, false);
            save.after(reload);
          }
        }
      } finally {
        form.inert = false;
        save.disabled = !form.dataset.dirty;
      }
    };
  } catch (error) {
    if (slot.isConnected) {
      slot.innerHTML = renderErrorBanner({
        message: error.message || t("error.loadFailed"),
        retryId: "df-collab-retry",
      });
      slot
        .querySelector("#df-collab-retry")
        ?.addEventListener(
          "click",
          () => void renderCollaboration(container, ctx, view, id, false),
        );
    } else if (background && previous.isConnected) showToast(error.message, "error");
  }
}
