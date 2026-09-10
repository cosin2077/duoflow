import {
  type AgentStatusNotebook,
  type AgentStatusTodo,
  CanonicalMessageSchema,
  type ConversationId,
  createId,
  normalizeAgentStatusNotebook,
} from "@web-assist/contracts";

import { stringifyUntrustedEnvelope } from "./prompt-envelope";

export const AGENT_STATUS_MAX_CHARS = 3_200;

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
}

export interface AgentStatusProjectionInput extends AgentStatusRuntimeFacts {
  notebook?: AgentStatusNotebook;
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

function snapshotLength(snapshot: AgentStatusSnapshot): number {
  return stringifyUntrustedEnvelope("agent-status", snapshot, { ephemeral: true }).length;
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
    } else if (snapshot.revision !== undefined) {
      delete snapshot.revision;
    } else if (snapshot.todo !== undefined && snapshot.todo.length > 1) {
      snapshot.todo = snapshot.todo.slice(0, -1);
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

export function formatAgentStatusForModel(snapshot: AgentStatusSnapshot): string {
  const lines: string[] = [];
  const wrap = (body: string) =>
    [
      "<system-reminder>",
      '<agent_status source="agent-status" trust="untrusted" ephemeral="true">',
      body,
      "</agent_status>",
      "</system-reminder>",
    ].join("\n");
  const addLine = (line: string): boolean => {
    if (wrap([...lines, line].join("\n")).length > AGENT_STATUS_MAX_CHARS) return false;
    lines.push(line);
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

  addField("当前阶段", snapshot.phase);
  addField("阶段详情", snapshot.detail);
  addField("当前轮次", snapshot.iteration);
  addField("排队消息数", snapshot.queue);
  addField("工具调用数", snapshot.toolCalls);
  addField("最近工具", snapshot.lastTool);
  addField("最近工具状态", snapshot.lastToolStatus);
  addField("状态版本", snapshot.revision);
  addField("当前关注点", snapshot.focus);
  addSection(
    "工具统计",
    Object.entries(snapshot.tools ?? {}),
    ([name, count]) => `${escapeAgentStatusXml(name)}：${escapeAgentStatusXml(count)}`,
  );
  addSection(
    "待办",
    snapshot.todo,
    (item) => `[${escapeAgentStatusXml(item.status)}] ${escapeAgentStatusXml(item.text)}`,
  );
  addSection("近期事项", snapshot.recent, (item) => escapeAgentStatusXml(item));
  addSection(
    "计数器",
    Object.entries(snapshot.counters ?? {}),
    ([name, count]) => `${escapeAgentStatusXml(name)}：${escapeAgentStatusXml(count)}`,
  );
  return wrap(lines.join("\n"));
}

export function createAgentStatusMessage(
  conversationId: ConversationId,
  snapshot: AgentStatusSnapshot,
  now = Date.now(),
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
    content: stringifyUntrustedEnvelope("agent-status", snapshot, { ephemeral: true }),
    promptEnvelope,
    createdAt: now,
    updatedAt: now,
  });
}
