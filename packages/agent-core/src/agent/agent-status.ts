import {
  type AgentStatusNotebook,
  type AgentStatusTodo,
  type CanonicalMessage,
  CanonicalMessageSchema,
  type ConversationId,
  createId,
  normalizeAgentStatusNotebook,
} from "@duoflow/contracts";

export const AGENT_STATUS_MAX_CHARS = 3_200;
const AGENT_STATUS_SHARED_STORE_MAX_CHARS = 700;
const AGENT_STATUS_WORKING_SET_MAX_FILES = 8;
const AGENT_STATUS_WORKING_SET_MAX_TOKENS = 512;
export const AGENT_STATUS_TODO_REMINDER_INTERVAL = 10;
export const AGENT_STATUS_TODO_STALE_USER_TURNS = 3;

export interface AgentStatusModelRenderOptions {
  /** Whether to include `<page_context>` (set false when unchanged from the previous turn). */
  includePageContext?: boolean;
  /** Whether to include active `todo` items (cadence-gated across turns). */
  includeTodo?: boolean;
}

export function computePageContextSignature(
  pageContext: AgentStatusPageContext | undefined,
): string | undefined {
  if (!pageContext) return undefined;
  return JSON.stringify({
    url: pageContext.url ?? "",
    host: pageContext.host ?? "",
    path: pageContext.path ?? "",
    title: pageContext.title ?? "",
    tabState: pageContext.tabState ?? "",
    activeTab: pageContext.activeTab
      ? { url: pageContext.activeTab.url ?? "", title: pageContext.activeTab.title ?? "" }
      : undefined,
    previousPage: pageContext.previousPage
      ? { url: pageContext.previousPage.url ?? "", title: pageContext.previousPage.title ?? "" }
      : undefined,
  });
}

export function computeTodoSignature(
  todo: readonly AgentStatusTodo[] | undefined,
): string | undefined {
  if (!todo || todo.length === 0) return undefined;
  return JSON.stringify(todo.map((item) => [item.status, item.text]));
}

export interface AgentStatusPageRef {
  url?: string;
  title?: string;
}

export interface AgentStatusPageContext {
  url?: string;
  host?: string;
  path?: string;
  title?: string;
  tabState?: "active" | "background" | "discarded";
  activeTab?: AgentStatusPageRef;
  previousPage?: AgentStatusPageRef;
}

export interface AgentStatusWorkingFile {
  fileRef: string;
  path?: string;
  revision?: string;
  version?: string;
  contentType?: string;
  range?: Record<string, number>;
  complete?: boolean;
  cursorInvalidated?: boolean;
}

export interface AgentStatusRuntimeFacts {
  phase?: string;
  detail?: string;
  iteration?: number;
  maxIterations?: number;
  queue?: number;
  toolCalls?: number;
  tools?: Record<string, number>;
  lastTool?: string;
  lastToolStatus?: string;
  sharedUpdates?: string[];
  workingSet?: AgentStatusWorkingFile[];
  pageContext?: AgentStatusPageContext;
}

export interface AgentStatusProjectionInput extends AgentStatusRuntimeFacts {
  notebook?: Partial<AgentStatusNotebook>;
  currentTaskCycleId?: string;
}

export interface AgentStatusSnapshot {
  phase?: string;
  detail?: string;
  iteration?: number | string;
  queue?: number;
  toolCalls?: number;
  tools?: Record<string, number>;
  lastTool?: string;
  lastToolStatus?: string;
  revision?: number;
  focus?: string;
  todo?: AgentStatusTodo[];
  recent?: string[];
  counters?: Record<string, number>;
  goal?: string;
  completionCriteria?: string;
  taskPhase?: string;
  taskStatus?: AgentStatusNotebook["taskStatus"];
  evidenceRefs?: string[];
  verification?: AgentStatusNotebook["verification"];
  stopReason?: string;
  sharedUpdates?: string[];
  workingSet?: AgentStatusWorkingFile[];
  pageContext?: AgentStatusPageContext;
}

function statusText(value: unknown, max: number): string {
  if (value === undefined || value === null) return "";
  return String(value).replace(/\s+/gu, " ").trim().slice(0, max);
}

function boundedCount(value: unknown): number | undefined {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) return undefined;
  return Math.min(Math.floor(number), 1_000_000);
}

function boundedEntries(value: unknown): Record<string, number> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
  const entries = Object.entries(value as Record<string, unknown>)
    .map(([key, count]) => {
      const name = statusText(key, 60);
      const bounded = boundedCount(count);
      return name && bounded !== undefined ? ([name, bounded] as const) : undefined;
    })
    .filter((entry): entry is readonly [string, number] => entry !== undefined)
    .sort((left, right) => right[1] - left[1])
    .slice(0, 8);
  return Object.fromEntries(entries);
}

function boundedRange(value: unknown): Record<string, number> | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const range: Record<string, number> = {};
  for (const key of ["offset", "limit", "start", "end", "startLine", "endLine"]) {
    const number = Number((value as Record<string, unknown>)[key]);
    if (Number.isSafeInteger(number) && number >= 0) range[key] = number;
  }
  return Object.keys(range).length > 0 ? range : undefined;
}

function statusTokenEstimate(value: string): number {
  const parts = value.match(/[\p{Script=Han}\p{P}\p{S}]|[\p{L}\p{N}]+/gu) ?? [];
  return parts.reduce((total, part) => {
    const isSingleCodePoint = Array.from(part).length === 1;
    return total + (isSingleCodePoint ? 1 : Math.ceil(Array.from(part).length / 4));
  }, 0);
}

function workingSetLine(file: AgentStatusWorkingFile): string {
  const parts = [file.path || file.fileRef];
  if (file.path && file.path !== file.fileRef) parts.push(`fileRef ${file.fileRef}`);
  if (file.revision || file.version) parts.push(`版本 ${file.revision || file.version}`);
  if (file.range) parts.push(`范围 ${JSON.stringify(file.range)}`);
  if (file.cursorInvalidated) parts.push("需从范围末尾重读");
  else if (file.complete === false) parts.push("待续读");
  else if (file.complete === true) parts.push("已读完");
  return parts.join(" · ");
}

function workingSetFromInput(value: unknown): AgentStatusWorkingFile[] {
  if (!Array.isArray(value)) return [];
  const recent = value.slice(-AGENT_STATUS_WORKING_SET_MAX_FILES);
  const files: AgentStatusWorkingFile[] = [];
  let usedTokens = statusTokenEstimate("工作文件：\n");
  for (const raw of recent.reverse()) {
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) continue;
    const entry = raw as Record<string, unknown>;
    const fileRef = statusText(entry.fileRef, 4_096);
    if (!fileRef) continue;
    const file: AgentStatusWorkingFile = { fileRef };
    for (const key of ["path", "revision", "version", "contentType"] as const) {
      const text = statusText(entry[key], key === "path" ? 180 : 80);
      if (text) file[key] = text;
    }
    const range = boundedRange(entry.range);
    if (range) file.range = range;
    if (entry.complete === true || entry.complete === false) file.complete = entry.complete;
    if (entry.cursorInvalidated === true) file.cursorInvalidated = true;
    const cost = statusTokenEstimate(`- ${workingSetLine(file)}\n`);
    if (usedTokens + cost > AGENT_STATUS_WORKING_SET_MAX_TOKENS) continue;
    usedTokens += cost;
    files.push(file);
  }
  return files;
}

function parseToolResult(value: string): unknown {
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return undefined;
  }
}

/** Rebuilds file references from successful FileSystem tool results in the live transcript. */
export function collectAgentWorkingSet(
  messages: readonly CanonicalMessage[],
): AgentStatusWorkingFile[] {
  const calls = new Map<string, { name: string; arguments: unknown }>();
  for (const message of messages) {
    for (const call of message.toolCalls ?? []) {
      calls.set(call.id, { name: call.name, arguments: call.arguments });
    }
  }

  const references = new Map<string, AgentStatusWorkingFile>();
  const visit = (
    value: unknown,
    inherited: Partial<AgentStatusWorkingFile> = {},
    seen = new WeakSet<object>(),
    depth = 0,
  ) => {
    if (depth > 12 || typeof value !== "object" || value === null || seen.has(value)) return;
    seen.add(value);
    if (Array.isArray(value)) {
      for (const item of value) visit(item, inherited, seen, depth + 1);
      return;
    }
    const row = value as Record<string, unknown>;
    const descriptor =
      (typeof row.fileInfo === "object" && row.fileInfo !== null ? row.fileInfo : undefined) ??
      (typeof row.file === "object" && row.file !== null ? row.file : undefined) ??
      inherited;
    const fileDescriptor = descriptor as Record<string, unknown>;
    const path = statusText(fileDescriptor.path ?? row.path ?? inherited.path, 180);
    const revision = statusText(fileDescriptor.revision ?? row.revision ?? inherited.revision, 80);
    const version = statusText(fileDescriptor.version ?? row.version ?? inherited.version, 80);
    const contentType = statusText(
      fileDescriptor.contentType ?? row.contentType ?? inherited.contentType,
      80,
    );
    const range = boundedRange(row.range) ?? boundedRange(inherited.range);
    const complete =
      typeof row.complete === "boolean"
        ? row.complete
        : typeof inherited.complete === "boolean"
          ? inherited.complete
          : undefined;
    const cursorInvalidated =
      row.cursorInvalidated === true || inherited.cursorInvalidated === true;
    const next: Partial<AgentStatusWorkingFile> = {
      ...(path ? { path } : {}),
      ...(revision ? { revision } : {}),
      ...(version ? { version } : {}),
      ...(contentType ? { contentType } : {}),
      ...(range === undefined ? {} : { range }),
      ...(complete === undefined ? {} : { complete }),
      ...(cursorInvalidated ? { cursorInvalidated: true } : {}),
    };
    const rawRef = row.fileRef ?? row.file_ref;
    if (typeof rawRef === "string" && rawRef.trim()) {
      const fileRef = rawRef.trim();
      const previous = references.get(fileRef);
      references.delete(fileRef);
      const merged: AgentStatusWorkingFile = { fileRef };
      for (const key of ["path", "revision", "version", "contentType"] as const) {
        const text = next[key] ?? previous?.[key];
        if (text) merged[key] = text;
      }
      const mergedRange = next.range ?? previous?.range;
      if (mergedRange) merged.range = mergedRange;
      const mergedComplete = next.complete ?? previous?.complete;
      if (mergedComplete !== undefined) merged.complete = mergedComplete;
      if (next.cursorInvalidated || previous?.cursorInvalidated) merged.cursorInvalidated = true;
      references.set(fileRef, merged);
    }
    for (const child of Object.values(row)) visit(child, next, seen, depth + 1);
  };

  for (const message of messages) {
    if (message.role !== "tool" || !message.toolResult) continue;
    const call = calls.get(message.toolResult.toolCallId);
    if (call?.name !== "file_system" || message.toolResult.status === "failed") continue;
    const result = parseToolResult(message.toolResult.result);
    if (typeof result !== "object" || result === null || Array.isArray(result)) continue;
    const row = result as Record<string, unknown>;
    if (row.ok === false || row.error || row.status === "failed" || row.status === "error")
      continue;
    const args = call.arguments;
    const action =
      typeof args === "object" && args !== null
        ? String((args as Record<string, unknown>).action ?? "").toLowerCase()
        : "";
    visit(result);
    if (action === "read") visit(args);
  }
  return [...references.values()];
}

function pageRefFromInput(value: AgentStatusPageRef | undefined): AgentStatusPageRef | undefined {
  if (!value) return undefined;
  const url = statusText(value.url, 400);
  const title = statusText(value.title, 160);
  if (!url && !title) return undefined;
  return {
    ...(title ? { title } : {}),
    ...(url ? { url } : {}),
  };
}

function pageContextFromInput(
  value: AgentStatusPageContext | undefined,
): AgentStatusPageContext | undefined {
  if (!value) return undefined;
  const url = statusText(value.url, 500);
  const title = statusText(value.title, 200);
  let host = statusText(value.host, 160);
  let path = statusText(value.path, 240);
  if (url && (!host || !path)) {
    try {
      const parsed = new URL(url);
      if (!host && parsed.host) host = statusText(parsed.host, 160);
      if (!path && parsed.pathname) path = statusText(parsed.pathname, 240);
    } catch {
      /* Ignore malformed URLs and keep raw url text. */
    }
  }
  const tabState =
    value.tabState === "active" || value.tabState === "background" || value.tabState === "discarded"
      ? value.tabState
      : undefined;
  const activeTab = pageRefFromInput(value.activeTab);
  const previousPage = pageRefFromInput(value.previousPage);
  const pageContext: AgentStatusPageContext = {
    ...(title ? { title } : {}),
    ...(url ? { url } : {}),
    ...(!url && host ? { host } : {}),
    ...(!url && path ? { path } : {}),
    ...(tabState ? { tabState } : {}),
    ...(activeTab && activeTab.url !== url ? { activeTab } : {}),
    ...(previousPage && previousPage.url !== url ? { previousPage } : {}),
  };
  return Object.keys(pageContext).length > 0 ? pageContext : undefined;
}

function snapshotLength(snapshot: AgentStatusSnapshot): number {
  return formatAgentStatusForModel(snapshot, Number.POSITIVE_INFINITY).length;
}

export function buildAgentStatusSnapshot(
  input: AgentStatusProjectionInput = {},
): AgentStatusSnapshot {
  const notebook = normalizeAgentStatusNotebook(input.notebook);
  const snapshot: AgentStatusSnapshot = {};
  const phase = statusText(input.phase, 80);
  const detail = statusText(input.detail, 160);
  if (phase && phase !== "idle") snapshot.phase = phase;
  if (detail) snapshot.detail = detail;

  const iteration = boundedCount(input.iteration);
  const maxIterations = boundedCount(input.maxIterations);
  if (iteration !== undefined) {
    snapshot.iteration = maxIterations === undefined ? iteration : `${iteration}/${maxIterations}`;
  }
  const queue = boundedCount(input.queue);
  const toolCalls = boundedCount(input.toolCalls);
  if (queue !== undefined) snapshot.queue = queue;
  if (toolCalls !== undefined) snapshot.toolCalls = toolCalls;

  const tools = boundedEntries(input.tools);
  if (Object.keys(tools).length > 0) snapshot.tools = tools;
  const lastTool = statusText(input.lastTool, 80);
  const lastToolStatus = statusText(input.lastToolStatus, 40);
  if (lastTool) snapshot.lastTool = lastTool;
  if (lastToolStatus) snapshot.lastToolStatus = lastToolStatus;

  if (notebook.revision > 0) snapshot.revision = notebook.revision;
  if (notebook.focus) snapshot.focus = notebook.focus;
  const activeTodo = notebook.todo.filter(
    (item) => item.status !== "completed" && item.status !== "cancelled",
  );
  if (activeTodo.length > 0) snapshot.todo = activeTodo;
  if (notebook.recent.length > 0) snapshot.recent = notebook.recent;
  if (Object.keys(notebook.counters).length > 0) snapshot.counters = notebook.counters;
  const taskMatches =
    Boolean(input.currentTaskCycleId) && notebook.taskCycleId === input.currentTaskCycleId;
  if (taskMatches && notebook.goal) snapshot.goal = statusText(notebook.goal, 180);
  if (taskMatches && notebook.completionCriteria)
    snapshot.completionCriteria = statusText(notebook.completionCriteria, 180);
  if (taskMatches && notebook.taskPhase) snapshot.taskPhase = notebook.taskPhase;
  if (taskMatches && notebook.goal) snapshot.taskStatus = notebook.taskStatus;
  if (taskMatches && notebook.evidenceRefs.length > 0)
    snapshot.evidenceRefs = notebook.evidenceRefs.slice(0, 4).map((ref) => statusText(ref, 100));
  if (taskMatches && notebook.goal) snapshot.verification = notebook.verification;
  if (taskMatches && notebook.stopReason) snapshot.stopReason = notebook.stopReason;
  const sharedUpdates: string[] = [];
  for (const item of input.sharedUpdates ?? []) {
    if (sharedUpdates.length >= 5) break;
    const value = statusText(item, 180);
    if (!value) continue;
    const candidate = [...sharedUpdates, value];
    if (JSON.stringify(candidate).length > AGENT_STATUS_SHARED_STORE_MAX_CHARS) break;
    sharedUpdates.push(value);
  }
  if (sharedUpdates.length > 0) snapshot.sharedUpdates = sharedUpdates;
  const workingSet = workingSetFromInput(input.workingSet);
  if (workingSet.length > 0) snapshot.workingSet = workingSet;
  const pageContext = pageContextFromInput(input.pageContext);
  if (pageContext) snapshot.pageContext = pageContext;

  while (snapshotLength(snapshot) > AGENT_STATUS_MAX_CHARS) {
    if (snapshot.recent !== undefined && snapshot.recent.length > 0) {
      snapshot.recent = snapshot.recent.slice(1);
      if (snapshot.recent.length === 0) delete snapshot.recent;
    } else if (snapshot.counters !== undefined && Object.keys(snapshot.counters).length > 0) {
      const keys = Object.keys(snapshot.counters);
      delete snapshot.counters[keys.at(-1) as string];
      if (Object.keys(snapshot.counters).length === 0) delete snapshot.counters;
    } else if (snapshot.tools !== undefined && Object.keys(snapshot.tools).length > 0) {
      const keys = Object.keys(snapshot.tools);
      delete snapshot.tools[keys.at(-1) as string];
      if (Object.keys(snapshot.tools).length === 0) delete snapshot.tools;
    } else if (snapshot.sharedUpdates !== undefined && snapshot.sharedUpdates.length > 1) {
      snapshot.sharedUpdates = snapshot.sharedUpdates.slice(0, -1);
    } else if (snapshot.sharedUpdates !== undefined) {
      delete snapshot.sharedUpdates;
    } else if (snapshot.workingSet !== undefined && snapshot.workingSet.length > 0) {
      snapshot.workingSet = snapshot.workingSet.slice(0, -1);
      if (snapshot.workingSet.length === 0) delete snapshot.workingSet;
    } else if (snapshot.lastToolStatus !== undefined) {
      delete snapshot.lastToolStatus;
    } else if (snapshot.lastTool !== undefined) {
      delete snapshot.lastTool;
    } else if (snapshot.toolCalls !== undefined) {
      delete snapshot.toolCalls;
    } else if (snapshot.queue !== undefined) {
      delete snapshot.queue;
    } else if (snapshot.iteration !== undefined) {
      delete snapshot.iteration;
    } else if (snapshot.detail !== undefined) {
      delete snapshot.detail;
    } else if (snapshot.evidenceRefs !== undefined && snapshot.evidenceRefs.length > 0) {
      snapshot.evidenceRefs = snapshot.evidenceRefs.slice(0, -1);
      if (snapshot.evidenceRefs.length === 0) delete snapshot.evidenceRefs;
    } else if (snapshot.stopReason !== undefined) {
      delete snapshot.stopReason;
    } else if (snapshot.verification !== undefined) {
      delete snapshot.verification;
    } else if (snapshot.taskStatus !== undefined) {
      delete snapshot.taskStatus;
    } else if (snapshot.taskPhase !== undefined) {
      delete snapshot.taskPhase;
    } else if (snapshot.completionCriteria !== undefined) {
      delete snapshot.completionCriteria;
    } else if (snapshot.goal !== undefined) {
      delete snapshot.goal;
    } else if (snapshot.revision !== undefined) {
      delete snapshot.revision;
    } else if (snapshot.todo !== undefined && snapshot.todo.length > 1) {
      snapshot.todo = snapshot.todo.slice(0, -1);
    } else if (snapshot.pageContext?.previousPage !== undefined) {
      delete snapshot.pageContext.previousPage;
    } else if (snapshot.pageContext?.activeTab !== undefined) {
      delete snapshot.pageContext.activeTab;
    } else {
      break;
    }
  }
  return snapshot;
}

export function escapeAgentStatusXml(value: unknown): string {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

export function formatAgentStatusForModel(
  snapshot: AgentStatusSnapshot,
  maxChars = AGENT_STATUS_MAX_CHARS,
  options: AgentStatusModelRenderOptions = {},
): string {
  const lines: string[] = [];
  const wrap = (body: string) =>
    [
      "<system-reminder>",
      '<agent_status source="runtime" ephemeral="true">',
      body,
      "</agent_status>",
      "</system-reminder>",
    ].join("\n");
  // Track the joined length as a scalar instead of re-wrapping the accumulated text on
  // every line: the wrapper is constant width, so body length is the whole budget.
  let bodyLength = 0;
  const addLine = (line: string): boolean => {
    const nextLength = bodyLength === 0 ? line.length : bodyLength + 1 + line.length;
    if (nextLength + wrap("").length > maxChars) return false;
    lines.push(line);
    bodyLength = nextLength;
    return true;
  };
  const addField = (label: string, value: unknown) => {
    if (value === undefined || value === null || value === "") return;
    addLine(`${label}：${escapeAgentStatusXml(value)}`);
  };
  const addSection = <T>(
    title: string,
    entries: readonly T[] | undefined,
    format: (entry: T) => string,
  ) => {
    if (!entries || entries.length === 0 || !addLine(`${title}：`)) return;
    for (const entry of entries) {
      if (!addLine(`- ${format(entry)}`)) break;
    }
  };

  if (options.includePageContext !== false && snapshot.pageContext) {
    const pageLines: string[] = [];
    if (snapshot.pageContext.title) {
      pageLines.push(`- 标题：${escapeAgentStatusXml(snapshot.pageContext.title)}`);
    }
    if (snapshot.pageContext.url) {
      pageLines.push(`- URL：${escapeAgentStatusXml(snapshot.pageContext.url)}`);
    } else {
      if (snapshot.pageContext.host) {
        pageLines.push(`- Host：${escapeAgentStatusXml(snapshot.pageContext.host)}`);
      }
      if (snapshot.pageContext.path) {
        pageLines.push(`- 路径：${escapeAgentStatusXml(snapshot.pageContext.path)}`);
      }
    }
    if (snapshot.pageContext.tabState === "background") {
      pageLines.push(
        "- 标签页状态：后台运行中（用户正在浏览其他标签页；优先使用 DOM 读取、滚动或无焦点交互，避免依赖前台键盘焦点或截图）",
      );
    } else if (snapshot.pageContext.tabState === "discarded") {
      pageLines.push("- 标签页状态：已被浏览器休眠（内容脚本可能暂停，需等待重载或提示用户切回）");
    }
    const formatRef = (ref: AgentStatusPageRef): string => {
      if (ref.title && ref.url) {
        return `${escapeAgentStatusXml(ref.title)} (${escapeAgentStatusXml(ref.url)})`;
      }
      return escapeAgentStatusXml(ref.url ?? ref.title ?? "");
    };
    if (snapshot.pageContext.activeTab) {
      pageLines.push(`- 用户当前浏览页：${formatRef(snapshot.pageContext.activeTab)}`);
    }
    if (snapshot.pageContext.previousPage) {
      pageLines.push(`- 上一轮任务页：${formatRef(snapshot.pageContext.previousPage)}`);
    }
    if (pageLines.length > 0) {
      const openTag = '<page_context source="page" trust="untrusted">\n## 当前页面';
      const closeTag = "</page_context>";
      const included: string[] = [];
      let blockLen = openTag.length + 1 + closeTag.length;
      const available = maxChars - wrap("").length - (bodyLength === 0 ? 0 : bodyLength + 1);
      for (const line of pageLines) {
        if (blockLen + 1 + line.length > available) break;
        included.push(line);
        blockLen += 1 + line.length;
      }
      if (included.length > 0) {
        addLine([openTag, ...included, closeTag].join("\n"));
      }
    }
  }
  addField("当前关注点", snapshot.focus);
  addField("任务目标", snapshot.goal);
  addField("完成条件", snapshot.completionCriteria);
  addField("任务阶段", snapshot.taskPhase);
  addField("任务状态", snapshot.taskStatus);
  addField("验证状态", snapshot.verification);
  addField("停止原因", snapshot.stopReason);
  addSection("共享资料目录变化", snapshot.sharedUpdates, (item) => escapeAgentStatusXml(item));
  if (options.includeTodo !== false) {
    addSection(
      "待办",
      snapshot.todo,
      (item) => `[${escapeAgentStatusXml(item.status)}] ${escapeAgentStatusXml(item.text)}`,
    );
  }
  addSection("工作文件", snapshot.workingSet, (item) => escapeAgentStatusXml(workingSetLine(item)));
  addSection("近期事项", snapshot.recent, (item) => escapeAgentStatusXml(item));
  addSection("证据引用", snapshot.evidenceRefs, (item) => escapeAgentStatusXml(item));
  addSection(
    "计数器",
    Object.entries(snapshot.counters ?? {}),
    ([name, count]) => `${escapeAgentStatusXml(name)}：${escapeAgentStatusXml(count)}`,
  );
  if (lines.length === 0) return "";
  return wrap(lines.join("\n"));
}

export function createModelAgentStatusMessage(
  conversationId: ConversationId,
  snapshot: AgentStatusSnapshot,
  now = Date.now(),
  options: AgentStatusModelRenderOptions = {},
): CanonicalMessage | undefined {
  const content = formatAgentStatusForModel(snapshot, AGENT_STATUS_MAX_CHARS, options);
  if (!content) return undefined;
  const promptEnvelope = {
    kind: "data" as const,
    source: "agent-status",
    trust: "untrusted" as const,
    payload: snapshot,
    meta: { ephemeral: true },
  };
  return CanonicalMessageSchema.parse({
    id: createId("message"),
    conversationId,
    role: "user",
    content,
    promptEnvelope,
    createdAt: now,
    updatedAt: now,
  });
}

export function createAgentStatusMessage(
  conversationId: ConversationId,
  snapshot: AgentStatusSnapshot,
  now = Date.now(),
  options: AgentStatusModelRenderOptions = {},
) {
  const promptEnvelope = {
    kind: "data" as const,
    source: "agent-status",
    trust: "untrusted" as const,
    payload: snapshot,
    meta: { ephemeral: true },
  };
  return CanonicalMessageSchema.parse({
    id: createId("message"),
    conversationId,
    role: "user",
    content: formatAgentStatusForModel(snapshot, AGENT_STATUS_MAX_CHARS, options),
    promptEnvelope,
    createdAt: now,
    updatedAt: now,
  });
}
