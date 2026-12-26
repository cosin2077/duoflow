import type { TrajectoryEventRecord } from "../../platform/storage/database";
import {
  summarizeTaskOutcomes,
  type TaskOutcome,
  type TaskOutcomeStatus,
} from "../agent/task-outcome";
import { isEncodedRequestBody } from "./input-codec";
import type { TrajectorySnapshot } from "./recorder";

export type TrajectoryCallContextStats = {
  messageCount: number;
  roleCounts: {
    system: number;
    user: number;
    assistant: number;
    tool: number;
    other: number;
  };
  systemChars: number;
  toolsChars: number;
  historyChars: number;
  toolObservationChars: number;
  totalRequestChars: number;
  imageCount: number;
  cacheHitRatio: number | null;
  topHeavyMessages: Array<{
    index: number;
    role: string;
    toolName?: string;
    chars: number;
  }>;
};

export type TrajectorySystemPromptDefinition = {
  hash: string;
  chars: number;
  text: string;
};

export type TrajectoryToolDefinitionSet = {
  hash: string;
  count: number;
  chars: number;
  names: string[];
  tools: unknown[];
};

export type TrajectoryContextDefinitions = {
  systemPrompts: Record<string, TrajectorySystemPromptDefinition>;
  toolDefinitions: Record<string, TrajectoryToolDefinitionSet>;
};

export type TrajectoryLatestRequestPayload = {
  runId: string;
  requestId: string;
  logicalRequestId?: string;
  callOrdinal: number;
  attempt?: number;
  model: string | null;
  providerEndpoint?: string;
  capturedAt: number | null;
  incomplete: boolean;
  systemPromptHash?: string;
  toolDefinitionsHash?: string;
  body: Record<string, unknown>;
};

export type TrajectoryReportCall = {
  requestId: string;
  logicalRequestId?: string;
  ordinal: number;
  attempt?: number;
  model: string | null;
  providerEndpoint?: string;
  status: "pending" | "completed" | "error" | "interrupted";
  startedAt: number | null;
  endedAt: number | null;
  durationMs: number | null;
  systemPromptHash?: string;
  toolDefinitionsHash?: string;
  requestParams?: Record<string, unknown>;
  contextStats?: TrajectoryCallContextStats;
  request: unknown;
  response: {
    text: string;
    reasoning: string;
    toolCalls: unknown[];
    usage: Record<string, unknown> | null;
    finishReason: string;
    truncated: boolean;
  } | null;
  errors: unknown[];
};

export type TrajectoryReportTool = {
  callId: string;
  name: string;
  status: string;
  arguments: unknown;
  result: unknown;
  startedAt: number | null;
  endedAt: number | null;
  durationMs: number | null;
  errors: unknown[];
};

export type TrajectoryReportRun = {
  runId: string;
  traceId: string;
  scriptVersion: string | null;
  origin: string | null;
  mode: string | null;
  source: string | null;
  input: unknown;
  startedAt: number | null;
  endedAt: number | null;
  durationMs: number | null;
  outcome: string;
  taskOutcome: TaskOutcomeStatus;
  taskOutcomes: TaskOutcome[];
  recordingComplete: boolean;
  calls: TrajectoryReportCall[];
  tools: TrajectoryReportTool[];
  errors: unknown[];
  metrics: {
    durationMs: number | null;
    modelWorkMs: number;
    modelCalls: number;
    toolCalls: number;
    inputTokens: number | null;
    outputTokens: number | null;
    totalTokens: number | null;
  };
};

export type TrajectoryReport = {
  format: "duoflow-trajectory-report";
  version: 1;
  taskOutcome: TaskOutcomeStatus;
  runs: TrajectoryReportRun[];
  contextDefinitions?: TrajectoryContextDefinitions;
  latestRequestPayload?: TrajectoryLatestRequestPayload;
};

type EventData = Record<string, unknown>;

function asRecord(value: unknown): EventData {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as EventData)
    : {};
}

function asString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function asFiniteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function hasMissingMarker(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  if (Array.isArray(value)) return value.some(hasMissingMarker);
  const record = value as Record<string, unknown>;
  return record.$missing === true || Object.values(record).some(hasMissingMarker);
}

export function modelCaptureIncomplete(value: unknown): boolean {
  const data = asRecord(value),
    response = asRecord(data.response),
    capture = asRecord(response.capture);
  return (
    data.incomplete === true ||
    capture.complete === false ||
    capture.truncated === true ||
    (data.truncated === true && Object.keys(response).length === 0)
  );
}

export function decodeTrajectoryValue(
  value: unknown,
  payloads: ReadonlyMap<string, string>,
): unknown {
  if (Array.isArray(value)) return value.map((child) => decodeTrajectoryValue(child, payloads));
  if (!value || typeof value !== "object") return value;
  const record = value as Record<string, unknown>;
  if (Array.isArray(record.$chunks)) {
    const chunks = record.$chunks.map((id) =>
      typeof id === "string" ? payloads.get(id) : undefined,
    );
    if (chunks.some((chunk) => chunk === undefined)) {
      return { $missing: true, reason: "payload_missing", ids: record.$chunks };
    }
    return chunks.join("");
  }
  if (Array.isArray(record.$jsonChunks)) {
    const chunks = record.$jsonChunks.map((id) =>
      typeof id === "string" ? payloads.get(id) : undefined,
    );
    if (chunks.some((chunk) => chunk === undefined)) {
      return { $missing: true, reason: "payload_missing", ids: record.$jsonChunks };
    }
    try {
      const parsed = JSON.parse(chunks.join("") as string) as unknown;
      return decodeTrajectoryValue(parsed, payloads);
    } catch {
      return { $missing: true, reason: "invalid_payload_json" };
    }
  }
  return Object.fromEntries(
    Object.entries(record).map(([key, child]) => [key, decodeTrajectoryValue(child, payloads)]),
  );
}

function eventData(event: TrajectoryEventRecord, payloads: ReadonlyMap<string, string>): EventData {
  return asRecord(decodeTrajectoryValue(event.data, payloads));
}

function usageValue(usage: Record<string, unknown> | null, key: string): number | null {
  const value = usage?.[key];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function sumUsage(calls: readonly TrajectoryReportCall[], key: string): number | null {
  const values = calls
    .map((call) => usageValue(call.response?.usage ?? null, key))
    .filter((value): value is number => value !== null);
  return values.length ? values.reduce((sum, value) => sum + value, 0) : null;
}

function fnv1a64Hex(input: string): string {
  let hash = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  const mask = 0xffffffffffffffffn;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= BigInt(input.charCodeAt(i));
    hash = (hash * prime) & mask;
  }
  return hash.toString(16).padStart(16, "0");
}

function sanitizeProviderEndpoint(rawUrl: unknown): string | undefined {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) return undefined;
  try {
    const parsed = new URL(rawUrl);
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return undefined;
  }
}

function extractTextFromContent(value: unknown): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) {
    return value
      .map((item) => {
        if (typeof item === "string") return item;
        if (item && typeof item === "object") {
          const rec = item as Record<string, unknown>;
          if (typeof rec.text === "string") return rec.text;
          if (typeof rec.content === "string") return rec.content;
        }
        return "";
      })
      .filter(Boolean)
      .join("\n");
  }
  if (value && typeof value === "object") {
    const rec = value as Record<string, unknown>;
    if (typeof rec.text === "string") return rec.text;
    if (Array.isArray(rec.parts)) return extractTextFromContent(rec.parts);
  }
  return "";
}

function countImagesInValue(value: unknown, depth = 0): number {
  if (depth > 8 || value === null || value === undefined) return 0;
  if (Array.isArray(value)) {
    let total = 0;
    for (const item of value) total += countImagesInValue(item, depth + 1);
    return total;
  }
  if (typeof value === "object") {
    const rec = value as Record<string, unknown>;
    if (
      rec.type === "image_url" ||
      rec.type === "input_image" ||
      rec.type === "image" ||
      "inlineData" in rec ||
      "inline_data" in rec
    ) {
      return 1;
    }
    let total = 0;
    for (const child of Object.values(rec)) total += countImagesInValue(child, depth + 1);
    return total;
  }
  return 0;
}

function serializedChars(value: unknown): number {
  if (typeof value === "string") return value.length;
  try {
    return JSON.stringify(value)?.length ?? 0;
  } catch {
    return 0;
  }
}

function extractToolNameFromDefinition(def: unknown): string | undefined {
  if (!def || typeof def !== "object") return undefined;
  const rec = def as Record<string, unknown>;
  if (typeof rec.name === "string" && rec.name) return rec.name;
  const fn = rec.function;
  if (fn && typeof fn === "object" && typeof (fn as Record<string, unknown>).name === "string") {
    return (fn as Record<string, unknown>).name as string;
  }
  return undefined;
}

function normalizeToolsArray(rawTools: unknown): { tools: unknown[]; names: string[] } | null {
  if (!Array.isArray(rawTools) || rawTools.length === 0) return null;
  const names: string[] = [];
  for (const item of rawTools) {
    const direct = extractToolNameFromDefinition(item);
    if (direct) {
      names.push(direct);
      continue;
    }
    // Gemini functionDeclarations / function_declarations wrapper
    if (item && typeof item === "object") {
      const rec = item as Record<string, unknown>;
      const decls = Array.isArray(rec.functionDeclarations)
        ? rec.functionDeclarations
        : Array.isArray(rec.function_declarations)
          ? rec.function_declarations
          : undefined;
      if (decls) {
        for (const decl of decls) {
          const name = extractToolNameFromDefinition(decl);
          if (name) names.push(name);
        }
      }
    }
  }
  return { tools: rawTools, names };
}

type ExtractedHttpRequestContext = {
  systemPrompt: string | null;
  toolDefinitions: { tools: unknown[]; names: string[] } | null;
  requestParams?: Record<string, unknown>;
  contextStats: TrajectoryCallContextStats;
};

const INTERESTING_REQUEST_PARAM_KEYS = [
  "temperature",
  "top_p",
  "max_tokens",
  "max_completion_tokens",
  "max_output_tokens",
  "reasoning_effort",
  "reasoning",
  "thinking",
  "tool_choice",
  "parallel_tool_calls",
  "stream",
  "generationConfig",
];

interface MemoizedMessageStats {
  isSystem: boolean;
  systemText: string | null;
  normalizedRole: string;
  toolName?: string;
  chars: number;
  imageCount: number;
}

function analyzeSingleRequestMessage(entry: unknown): MemoizedMessageStats {
  const item = entry && typeof entry === "object" ? (entry as Record<string, unknown>) : {};
  const rawRole = typeof item.role === "string" ? item.role.toLowerCase() : "";
  const itemType = typeof item.type === "string" ? item.type.toLowerCase() : "";
  const chars = serializedChars(entry);
  const imageCount = countImagesInValue(entry);

  if (rawRole === "system" || rawRole === "developer") {
    const text = extractTextFromContent(item.content);
    return {
      isSystem: true,
      systemText: text.trim() ? text : null,
      normalizedRole: "system",
      chars,
      imageCount,
    };
  }

  let normalizedRole = "other";
  let toolName = typeof item.name === "string" ? item.name : undefined;
  if (rawRole === "tool" || itemType === "function_call_output") {
    normalizedRole = "tool";
  } else if (rawRole === "user") {
    const contentArr = Array.isArray(item.content) ? item.content : undefined;
    const isAnthropicToolResult =
      contentArr !== undefined &&
      contentArr.length > 0 &&
      contentArr.every(
        (block) =>
          block &&
          typeof block === "object" &&
          (block as Record<string, unknown>).type === "tool_result",
      );
    const partsArr = Array.isArray(item.parts) ? item.parts : undefined;
    const isGeminiToolResult =
      partsArr !== undefined &&
      partsArr.length > 0 &&
      partsArr.every(
        (part) =>
          part &&
          typeof part === "object" &&
          ("functionResponse" in (part as Record<string, unknown>) ||
            "function_response" in (part as Record<string, unknown>)),
      );
    normalizedRole = isAnthropicToolResult || isGeminiToolResult ? "tool" : "user";
  } else if (rawRole === "assistant" || rawRole === "model" || itemType === "function_call") {
    normalizedRole = "assistant";
  }

  if (!toolName && itemType === "function_call" && typeof item.name === "string") {
    toolName = item.name;
  }

  return {
    isSystem: false,
    systemText: null,
    normalizedRole,
    ...(toolName ? { toolName } : {}),
    chars,
    imageCount,
  };
}

interface EncodedBodyAnalysisCaches {
  decodedDef: Map<string, unknown>;
  messageStats: Map<string, MemoizedMessageStats>;
  toolsDef: Map<
    string,
    {
      normalized: { tools: unknown[]; names: string[] } | null;
      chars: number;
      rawChars: number;
      hasRawValue: boolean;
    }
  >;
}

function lookupEncodedDef(
  id: string,
  payloads: ReadonlyMap<string, string>,
  caches?: EncodedBodyAnalysisCaches,
): unknown {
  if (caches?.decodedDef.has(id)) return caches.decodedDef.get(id);
  const raw = payloads.get(id);
  if (!raw) return undefined;
  let result: unknown;
  try {
    const parsed = JSON.parse(raw) as { data?: unknown };
    result = decodeTrajectoryValue(parsed.data, payloads);
  } catch {
    result = undefined;
  }
  caches?.decodedDef.set(id, result);
  return result;
}

function resolveEncodedRequestBody(
  rawBody: unknown,
  payloads: ReadonlyMap<string, string>,
  caches?: EncodedBodyAnalysisCaches,
): unknown {
  if (typeof rawBody === "string") {
    try {
      return JSON.parse(rawBody);
    } catch {
      return null;
    }
  }
  if (!isEncodedRequestBody(rawBody)) return rawBody;
  const decoded: Record<string, unknown> = { ...rawBody.data };
  if (rawBody.messageField && Array.isArray(rawBody.messageIds)) {
    const resolvedMessages: unknown[] = [];
    for (const id of rawBody.messageIds) {
      const msg = lookupEncodedDef(id, payloads, caches);
      if (msg !== undefined) resolvedMessages.push(msg);
    }
    decoded[rawBody.messageField] = resolvedMessages;
  }
  if (rawBody.toolsId) {
    const tools = lookupEncodedDef(rawBody.toolsId, payloads, caches);
    if (tools !== undefined) decoded.tools = tools;
  }
  return decoded;
}

/**
 * O(unique messages) memoized context stats extraction directly from `input_refs_v1`
 * without expanding or re-stringifying historical request bodies on every turn.
 */
function extractEncodedHttpRequestContext(
  rawBody: unknown,
  payloads: ReadonlyMap<string, string>,
  caches: EncodedBodyAnalysisCaches,
): ExtractedHttpRequestContext | null {
  if (!isEncodedRequestBody(rawBody)) return null;
  const rec = rawBody.data;
  const systemParts: string[] = [];
  if (typeof rec.instructions === "string" && rec.instructions.trim()) {
    systemParts.push(rec.instructions);
  }
  if (rec.system !== undefined) {
    const s = extractTextFromContent(rec.system);
    if (s.trim()) systemParts.push(s);
  }
  if (rec.systemInstruction !== undefined || rec.system_instruction !== undefined) {
    const s = extractTextFromContent(rec.systemInstruction ?? rec.system_instruction);
    if (s.trim()) systemParts.push(s);
  }

  const roleCounts = { system: 0, user: 0, assistant: 0, tool: 0, other: 0 };
  let historyChars = 0;
  let toolObservationChars = 0;
  let imageCount = 0;
  let allMessagesChars = 0;
  const messageSizes: Array<{ index: number; role: string; toolName?: string; chars: number }> = [];
  const hasEncodedMessages = Boolean(rawBody.messageField) && Array.isArray(rawBody.messageIds);
  let messageCount = 0;

  const accumulateMessageStats = (stats: MemoizedMessageStats) => {
    const index = messageCount;
    messageCount += 1;
    allMessagesChars += stats.chars;
    imageCount += stats.imageCount;
    if (stats.isSystem) {
      roleCounts.system += 1;
      if (stats.systemText) systemParts.push(stats.systemText);
      return;
    }
    if (stats.normalizedRole === "tool") {
      roleCounts.tool += 1;
      toolObservationChars += stats.chars;
    } else if (stats.normalizedRole === "user") {
      roleCounts.user += 1;
      historyChars += stats.chars;
    } else if (stats.normalizedRole === "assistant") {
      roleCounts.assistant += 1;
      historyChars += stats.chars;
    } else {
      roleCounts.other += 1;
      historyChars += stats.chars;
    }
    messageSizes.push({
      index,
      role: stats.normalizedRole,
      ...(stats.toolName ? { toolName: stats.toolName } : {}),
      chars: stats.chars,
    });
  };

  if (hasEncodedMessages) {
    for (const id of rawBody.messageIds!) {
      let stats = caches.messageStats.get(id);
      if (!stats) {
        const msg = lookupEncodedDef(id, payloads, caches);
        if (msg === undefined) continue;
        stats = analyzeSingleRequestMessage(msg);
        caches.messageStats.set(id, stats);
      }
      accumulateMessageStats(stats);
    }
  } else {
    const inlineMessages: unknown[] = Array.isArray(rec.messages)
      ? rec.messages
      : Array.isArray(rec.input)
        ? rec.input
        : Array.isArray(rec.contents)
          ? rec.contents
          : [];
    for (const msg of inlineMessages) {
      accumulateMessageStats(analyzeSingleRequestMessage(msg));
    }
  }

  let toolDefinitions: { tools: unknown[]; names: string[] } | null = null;
  let toolsChars = 0;
  let encodedToolsRawChars: number | undefined;
  if (rawBody.toolsId) {
    let cachedTools = caches.toolsDef.get(rawBody.toolsId);
    if (cachedTools === undefined) {
      const rawTools = lookupEncodedDef(rawBody.toolsId, payloads, caches);
      const normalized = normalizeToolsArray(rawTools);
      cachedTools = {
        normalized,
        chars: normalized ? serializedChars(normalized.tools) : 0,
        rawChars: rawTools === undefined ? 0 : serializedChars(rawTools),
        hasRawValue: rawTools !== undefined,
      };
      caches.toolsDef.set(rawBody.toolsId, cachedTools);
    }
    if (cachedTools.normalized) {
      toolDefinitions = {
        tools: cachedTools.normalized.tools,
        names: cachedTools.normalized.names,
      };
      toolsChars = cachedTools.chars;
    }
    if (cachedTools.hasRawValue) {
      encodedToolsRawChars = cachedTools.rawChars;
    }
  } else if (rec.tools !== undefined) {
    toolDefinitions = normalizeToolsArray(rec.tools);
    toolsChars = toolDefinitions ? serializedChars(toolDefinitions.tools) : 0;
  }

  const systemPrompt = systemParts.length > 0 ? systemParts.join("\n\n") : null;
  const systemChars = systemPrompt ? systemPrompt.length : 0;
  // Reconstruct the exact JSON.stringify(expandedBody).length without building the expanded object.
  let totalRequestChars = serializedChars(rec);
  let hasFields = totalRequestChars > 2;
  if (hasEncodedMessages && rawBody.messageField) {
    const arrChars = 2 + allMessagesChars + Math.max(0, messageCount - 1);
    totalRequestChars +=
      (hasFields ? 1 : 0) + JSON.stringify(rawBody.messageField).length + 1 + arrChars;
    hasFields = true;
  }
  if (encodedToolsRawChars !== undefined) {
    totalRequestChars += (hasFields ? 1 : 0) + '"tools":'.length + encodedToolsRawChars;
    hasFields = true;
  }

  const requestParams: Record<string, unknown> = {};
  for (const key of INTERESTING_REQUEST_PARAM_KEYS) {
    if (rec[key] !== undefined) requestParams[key] = rec[key];
  }
  const topHeavyMessages = messageSizes.sort((left, right) => right.chars - left.chars).slice(0, 3);

  return {
    systemPrompt,
    toolDefinitions,
    ...(Object.keys(requestParams).length > 0 ? { requestParams } : {}),
    contextStats: {
      messageCount,
      roleCounts,
      systemChars,
      toolsChars,
      historyChars,
      toolObservationChars,
      totalRequestChars,
      imageCount,
      cacheHitRatio: null,
      topHeavyMessages,
    },
  };
}

function extractHttpRequestContext(body: unknown): ExtractedHttpRequestContext | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const rec = body as Record<string, unknown>;

  // 1. Extract system prompt across OpenAI Compatible, OpenAI Responses, Anthropic, Gemini
  const systemParts: string[] = [];
  if (typeof rec.instructions === "string" && rec.instructions.trim()) {
    systemParts.push(rec.instructions);
  }
  if (rec.system !== undefined) {
    const s = extractTextFromContent(rec.system);
    if (s.trim()) systemParts.push(s);
  }
  if (rec.systemInstruction !== undefined || rec.system_instruction !== undefined) {
    const s = extractTextFromContent(rec.systemInstruction ?? rec.system_instruction);
    if (s.trim()) systemParts.push(s);
  }

  // 2. Collect raw message list across protocols
  const rawMessages: unknown[] = Array.isArray(rec.messages)
    ? rec.messages
    : Array.isArray(rec.input)
      ? rec.input
      : Array.isArray(rec.contents)
        ? rec.contents
        : [];

  const roleCounts = { system: 0, user: 0, assistant: 0, tool: 0, other: 0 };
  let historyChars = 0;
  let toolObservationChars = 0;
  let imageCount = 0;
  const messageSizes: Array<{ index: number; role: string; toolName?: string; chars: number }> = [];

  for (let index = 0; index < rawMessages.length; index += 1) {
    const entry = rawMessages[index];
    const item = entry && typeof entry === "object" ? (entry as Record<string, unknown>) : {};
    const rawRole = typeof item.role === "string" ? item.role.toLowerCase() : "";
    const itemType = typeof item.type === "string" ? item.type.toLowerCase() : "";
    const chars = serializedChars(entry);
    imageCount += countImagesInValue(entry);

    if (rawRole === "system" || rawRole === "developer") {
      roleCounts.system += 1;
      const text = extractTextFromContent(item.content);
      if (text.trim()) systemParts.push(text);
      continue;
    }

    let normalizedRole = "other";
    let toolName = typeof item.name === "string" ? item.name : undefined;
    if (rawRole === "tool" || itemType === "function_call_output") {
      normalizedRole = "tool";
      roleCounts.tool += 1;
      toolObservationChars += chars;
    } else if (rawRole === "user") {
      // Anthropic tool_result blocks live inside role="user" content arrays
      const contentArr = Array.isArray(item.content) ? item.content : undefined;
      const isAnthropicToolResult =
        contentArr !== undefined &&
        contentArr.length > 0 &&
        contentArr.every(
          (block) =>
            block &&
            typeof block === "object" &&
            (block as Record<string, unknown>).type === "tool_result",
        );
      // Gemini functionResponse parts live inside role="user" parts arrays
      const partsArr = Array.isArray(item.parts) ? item.parts : undefined;
      const isGeminiToolResult =
        partsArr !== undefined &&
        partsArr.length > 0 &&
        partsArr.every(
          (part) =>
            part &&
            typeof part === "object" &&
            ("functionResponse" in (part as Record<string, unknown>) ||
              "function_response" in (part as Record<string, unknown>)),
        );
      if (isAnthropicToolResult || isGeminiToolResult) {
        normalizedRole = "tool";
        roleCounts.tool += 1;
        toolObservationChars += chars;
      } else {
        normalizedRole = "user";
        roleCounts.user += 1;
        historyChars += chars;
      }
    } else if (rawRole === "assistant" || rawRole === "model" || itemType === "function_call") {
      normalizedRole = "assistant";
      roleCounts.assistant += 1;
      historyChars += chars;
    } else {
      roleCounts.other += 1;
      historyChars += chars;
    }

    if (!toolName && itemType === "function_call" && typeof item.name === "string") {
      toolName = item.name;
    }
    messageSizes.push({
      index,
      role: normalizedRole,
      ...(toolName ? { toolName } : {}),
      chars,
    });
  }

  const systemPrompt = systemParts.length > 0 ? systemParts.join("\n\n") : null;
  const toolDefinitions = normalizeToolsArray(rec.tools);
  const systemChars = systemPrompt ? systemPrompt.length : 0;
  const toolsChars = toolDefinitions ? serializedChars(toolDefinitions.tools) : 0;
  const totalRequestChars = serializedChars(body);

  const requestParams: Record<string, unknown> = {};
  for (const key of INTERESTING_REQUEST_PARAM_KEYS) {
    if (rec[key] !== undefined) requestParams[key] = rec[key];
  }

  const topHeavyMessages = messageSizes.sort((left, right) => right.chars - left.chars).slice(0, 3);

  return {
    systemPrompt,
    toolDefinitions,
    ...(Object.keys(requestParams).length > 0 ? { requestParams } : {}),
    contextStats: {
      messageCount: rawMessages.length,
      roleCounts,
      systemChars,
      toolsChars,
      historyChars,
      toolObservationChars,
      totalRequestChars,
      imageCount,
      cacheHitRatio: null,
      topHeavyMessages,
    },
  };
}

function buildLatestRequestPayloadBody(
  resolvedBody: Record<string, unknown>,
  toolDef?: TrajectoryToolDefinitionSet,
): Record<string, unknown> {
  const body: Record<string, unknown> = { ...resolvedBody };
  if (toolDef && body.tools !== undefined) {
    body.tools = {
      $ref: "contextDefinitions.toolDefinitions",
      hash: toolDef.hash,
      count: toolDef.count,
      chars: toolDef.chars,
    };
  }
  return body;
}

export function buildTrajectoryReport(
  snapshots: TrajectorySnapshot | readonly TrajectorySnapshot[],
): TrajectoryReport {
  const inputs: readonly TrajectorySnapshot[] = Array.isArray(snapshots)
    ? (snapshots as readonly TrajectorySnapshot[])
    : [snapshots as TrajectorySnapshot];
  const runs: TrajectoryReportRun[] = [];
  const systemPrompts: Record<string, TrajectorySystemPromptDefinition> = {};
  const toolDefinitions: Record<string, TrajectoryToolDefinitionSet> = {};
  const latestPayloadByRun = new Map<string, TrajectoryLatestRequestPayload>();

  const registerSystemPrompt = (text: string): string => {
    const hash = `sys_${fnv1a64Hex(text)}`;
    if (!systemPrompts[hash]) {
      systemPrompts[hash] = { hash, chars: text.length, text };
    }
    return hash;
  };

  const registerToolDefinitions = (def: { tools: unknown[]; names: string[] }): string => {
    const serialized = JSON.stringify(def.tools) ?? "[]";
    const hash = `tools_${fnv1a64Hex(serialized)}`;
    if (!toolDefinitions[hash]) {
      toolDefinitions[hash] = {
        hash,
        count: def.names.length > 0 ? def.names.length : def.tools.length,
        chars: serialized.length,
        names: def.names,
        tools: def.tools,
      };
    }
    return hash;
  };

  for (const snapshot of inputs) {
    const payloads = new Map<string, string>(
      snapshot.payloads.map((payload) => [payload.hash, payload.text]),
    );
    const encodedCaches: EncodedBodyAnalysisCaches = {
      decodedDef: new Map(),
      messageStats: new Map(),
      toolsDef: new Map(),
    };
    const eventsByRun = new Map<string, TrajectoryEventRecord[]>();
    for (const event of snapshot.events) {
      const events = eventsByRun.get(event.runId) ?? [];
      events.push(event);
      eventsByRun.set(event.runId, events);
    }

    for (const [runId, events] of eventsByRun) {
      events.sort((left, right) => left.sequence - right.sequence);
      const runStart = events.find((event) => event.type === "run_start");
      const runEnd = events.findLast((event) => event.type === "run_end");
      const startData = runStart ? eventData(runStart, payloads) : {};
      const runMeta = asRecord(startData.run);
      const endedData = runEnd ? eventData(runEnd, payloads) : {};
      const calls = new Map<string, TrajectoryReportCall>();
      const callKeyByLogicalId = new Map<string, string>();
      const callKeyByRequestId = new Map<string, string>();
      const tools = new Map<string, TrajectoryReportTool>();
      const errors: unknown[] = [];
      let recordingComplete = snapshot.manifest.complete;
      let runLatestPayload: TrajectoryLatestRequestPayload | null = null;

      const findOrCreateCall = (input: {
        requestId?: string | null;
        logicalRequestId?: string | null;
        model?: string | null;
        startedAt?: number | null;
      }): TrajectoryReportCall => {
        const reqId = input.requestId ?? undefined;
        const logId = input.logicalRequestId ?? undefined;
        const existingKey =
          (reqId ? callKeyByRequestId.get(reqId) : undefined) ??
          (logId ? callKeyByLogicalId.get(logId) : undefined);
        if (existingKey) {
          const existing = calls.get(existingKey);
          if (existing) {
            if (reqId) {
              existing.requestId = reqId;
              callKeyByRequestId.set(reqId, existingKey);
            }
            if (logId) {
              existing.logicalRequestId = logId;
              callKeyByLogicalId.set(logId, existingKey);
            }
            if (!existing.model && input.model) existing.model = input.model;
            if (
              existing.startedAt === null &&
              input.startedAt !== undefined &&
              input.startedAt !== null
            ) {
              existing.startedAt = input.startedAt;
            }
            return existing;
          }
        }
        const key = reqId ?? logId ?? `request-${calls.size + 1}`;
        const created: TrajectoryReportCall = {
          requestId: reqId ?? logId ?? key,
          ...(logId ? { logicalRequestId: logId } : {}),
          ordinal: calls.size + 1,
          model: input.model ?? null,
          status: "pending",
          startedAt: input.startedAt ?? null,
          endedAt: null,
          durationMs: null,
          request: null,
          response: null,
          errors: [],
        };
        calls.set(key, created);
        if (reqId) callKeyByRequestId.set(reqId, key);
        if (logId) callKeyByLogicalId.set(logId, key);
        return created;
      };

      const lastHttpRequestIndex = events.findLastIndex(
        (event) => event.type === "model.http_request",
      );
      for (let eventIndex = 0; eventIndex < events.length; eventIndex += 1) {
        const event = events[eventIndex]!;
        const data = eventData(event, payloads);
        if (event.missing || hasMissingMarker(data)) recordingComplete = false;
        if (event.type === "model.start") {
          findOrCreateCall({
            logicalRequestId: asString(data.logicalRequestId),
            model: asString(data.model),
            startedAt: asFiniteNumber(data.startedAt) ?? event.timestamp,
          });
        } else if (event.type === "model.request") {
          const call = findOrCreateCall({
            requestId: asString(data.requestId),
            logicalRequestId: asString(data.logicalRequestId),
            model: asString(data.model),
            startedAt: asFiniteNumber(data.startedAt) ?? event.timestamp,
          });
          if (call.request === null) call.request = data.request ?? null;
        } else if (event.type === "model.http_request") {
          const call = findOrCreateCall({
            requestId: asString(data.requestId),
            logicalRequestId: asString(data.logicalRequestId),
            model: asString(data.model),
            startedAt: asFiniteNumber(data.startedAt) ?? event.timestamp,
          });
          const attempt = asFiniteNumber(data.attempt);
          if (attempt !== null) call.attempt = attempt;
          const endpoint = sanitizeProviderEndpoint(data.url);
          if (endpoint) call.providerEndpoint = endpoint;
          const isEncoded = isEncodedRequestBody(data.body);
          const isLatestInRun = eventIndex === lastHttpRequestIndex;
          const resolvedBody =
            !isEncoded || isLatestInRun
              ? resolveEncodedRequestBody(data.body, payloads, encodedCaches)
              : null;
          const extracted = isEncoded
            ? extractEncodedHttpRequestContext(data.body, payloads, encodedCaches)
            : extractHttpRequestContext(resolvedBody);
          if (extracted) {
            if (extracted.systemPrompt) {
              call.systemPromptHash = registerSystemPrompt(extracted.systemPrompt);
            }
            if (extracted.toolDefinitions) {
              call.toolDefinitionsHash = registerToolDefinitions(extracted.toolDefinitions);
            }
            if (extracted.requestParams) call.requestParams = extracted.requestParams;
            call.contextStats = extracted.contextStats;
          }
          if (
            isLatestInRun &&
            resolvedBody &&
            typeof resolvedBody === "object" &&
            !Array.isArray(resolvedBody) &&
            (resolvedBody as Record<string, unknown>).$missing !== true
          ) {
            const bodyRec = resolvedBody as Record<string, unknown>;
            const toolDef = call.toolDefinitionsHash
              ? toolDefinitions[call.toolDefinitionsHash]
              : undefined;
            runLatestPayload = {
              runId,
              requestId: call.requestId,
              ...(call.logicalRequestId ? { logicalRequestId: call.logicalRequestId } : {}),
              callOrdinal: call.ordinal,
              ...(call.attempt !== undefined ? { attempt: call.attempt } : {}),
              model: call.model,
              ...(call.providerEndpoint ? { providerEndpoint: call.providerEndpoint } : {}),
              capturedAt: asFiniteNumber(data.startedAt) ?? event.timestamp ?? call.startedAt,
              incomplete: hasMissingMarker(bodyRec) || event.missing === true,
              ...(call.systemPromptHash ? { systemPromptHash: call.systemPromptHash } : {}),
              ...(call.toolDefinitionsHash
                ? { toolDefinitionsHash: call.toolDefinitionsHash }
                : {}),
              body: buildLatestRequestPayloadBody(bodyRec, toolDef),
            };
          }
        } else if (event.type === "model.response" || event.type === "model.failure") {
          const call = findOrCreateCall({
            requestId: asString(data.requestId),
            logicalRequestId: asString(data.logicalRequestId),
            model: asString(data.model),
            startedAt: asFiniteNumber(data.startedAt),
          });
          call.endedAt = event.timestamp;
          call.durationMs =
            asFiniteNumber(data.durationMs) ??
            (call.startedAt === null ? null : Math.max(0, event.timestamp - call.startedAt));
          const usage = data.usage && typeof data.usage === "object" ? asRecord(data.usage) : null;
          call.response = {
            text: asString(data.text) ?? "",
            reasoning: asString(data.reasoning) ?? "",
            toolCalls: Array.isArray(data.toolCalls) ? data.toolCalls : [],
            usage,
            finishReason: asString(data.finishReason) ?? "",
            truncated: data.truncated === true,
          };
          if (call.contextStats && usage) {
            const inputTok = usageValue(usage, "inputTokens");
            const cacheTok = usageValue(usage, "cacheReadTokens");
            if (inputTok !== null && inputTok > 0 && cacheTok !== null) {
              call.contextStats.cacheHitRatio = Math.round((cacheTok / inputTok) * 10_000) / 10_000;
            }
          }
          const error = asRecord(data.error);
          call.status =
            event.type === "model.failure"
              ? error.name === "AbortError"
                ? "interrupted"
                : "error"
              : "completed";
          if (event.type === "model.failure") {
            const failure = data.error ?? { message: "模型请求失败" };
            call.errors.push(failure);
            errors.push({ kind: "model", requestId: call.requestId, error: failure });
          }
          if (data.truncated === true) recordingComplete = false;
        } else if (
          event.type === "tool.call" ||
          event.type === "tool.failure" ||
          event.type === "tool.result"
        ) {
          const callId = asString(data.callId) ?? `tool-${tools.size + 1}`;
          let tool = tools.get(callId);
          if (!tool) {
            tool = {
              callId,
              name: asString(data.name) ?? "未知工具",
              status: "pending",
              arguments: data.arguments ?? null,
              result: null,
              startedAt: null,
              endedAt: null,
              durationMs: null,
              errors: [],
            };
            tools.set(callId, tool);
          }
          if (event.type === "tool.call") {
            tool.startedAt = event.timestamp;
            tool.status = asString(data.status) ?? "dispatched";
          } else if (event.type === "tool.failure") {
            const failure = data.error ?? { message: "工具执行结果未确认" };
            tool.endedAt = event.timestamp;
            tool.status = "uncertain";
            tool.errors.push(failure);
            errors.push({ kind: "tool", callId, error: failure });
          } else {
            const result = asRecord(data.result);
            tool.endedAt = event.timestamp;
            tool.result = data.result ?? null;
            tool.status = result.ok === false ? "failed" : "completed";
            tool.durationMs =
              asFiniteNumber(result.durationMs) ??
              (tool.startedAt === null ? null : Math.max(0, tool.endedAt - tool.startedAt));
            if (result.ok === false)
              errors.push({ kind: "tool", callId, error: result.error ?? result });
          }
        }
      }

      const callList = [...calls.values()].sort((left, right) => left.ordinal - right.ordinal);
      const toolList = [...tools.values()].sort(
        (left, right) =>
          (left.startedAt ?? Number.MAX_SAFE_INTEGER) -
          (right.startedAt ?? Number.MAX_SAFE_INTEGER),
      );
      const durationMs =
        asFiniteNumber(endedData.durationMs) ??
        (runStart && runEnd ? Math.max(0, runEnd.timestamp - runStart.timestamp) : null);
      if (runLatestPayload) {
        latestPayloadByRun.set(runId, runLatestPayload);
      }
      runs.push({
        runId,
        traceId: events[0]?.traceId ?? snapshot.manifest.traceId,
        scriptVersion: asString(runMeta.scriptVersion),
        origin: asString(runMeta.origin),
        mode: asString(runMeta.mode),
        source: asString(runMeta.source),
        input: startData.input ?? startData.messages ?? null,
        startedAt: runStart?.timestamp ?? null,
        endedAt: runEnd?.timestamp ?? null,
        durationMs,
        outcome: asString(endedData.status) ?? (runEnd ? "unknown" : "running"),
        taskOutcome: summarizeTaskOutcomes(
          (snapshot.taskOutcomes ?? []).filter((item) => item.runId === runId),
          events.map((event) => event.taskCycleId).filter(Boolean),
        ),
        taskOutcomes: (snapshot.taskOutcomes ?? []).filter((item) => item.runId === runId),
        recordingComplete,
        calls: callList,
        tools: toolList,
        errors,
        metrics: {
          durationMs,
          modelWorkMs: callList.reduce((sum, call) => sum + (call.durationMs ?? 0), 0),
          modelCalls: callList.length,
          toolCalls: toolList.length,
          inputTokens: sumUsage(callList, "inputTokens"),
          outputTokens: sumUsage(callList, "outputTokens"),
          totalTokens: sumUsage(callList, "totalTokens"),
        },
      });
    }
  }

  runs.sort(
    (left, right) =>
      (left.startedAt ?? Number.MAX_SAFE_INTEGER) - (right.startedAt ?? Number.MAX_SAFE_INTEGER),
  );

  let latestRequestPayload: TrajectoryLatestRequestPayload | undefined;
  for (let i = runs.length - 1; i >= 0; i -= 1) {
    const run = runs[i];
    if (!run) continue;
    const candidate = latestPayloadByRun.get(run.runId);
    if (candidate) {
      latestRequestPayload = candidate;
      break;
    }
  }

  const hasContextDefinitions =
    Object.keys(systemPrompts).length > 0 || Object.keys(toolDefinitions).length > 0;

  return {
    format: "duoflow-trajectory-report",
    version: 1,
    taskOutcome: summarizeTaskOutcomes(
      inputs.flatMap((input) => input.taskOutcomes ?? []),
      inputs.flatMap((input) => input.events.map((event) => event.taskCycleId).filter(Boolean)),
    ),
    runs,
    ...(hasContextDefinitions
      ? {
          contextDefinitions: {
            systemPrompts,
            toolDefinitions,
          },
        }
      : {}),
    ...(latestRequestPayload ? { latestRequestPayload } : {}),
  };
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).sort(([left], [right]) =>
      left.localeCompare(right),
    );
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "undefined";
}

function diffValues(
  before: unknown,
  after: unknown,
  path: string,
  changes: Array<{ path: string; before: unknown; after: unknown }>,
): void {
  if (canonical(before) === canonical(after)) return;
  if (
    before &&
    after &&
    typeof before === "object" &&
    typeof after === "object" &&
    Array.isArray(before) === Array.isArray(after)
  ) {
    const left = before as Record<string, unknown>;
    const right = after as Record<string, unknown>;
    for (const key of new Set([...Object.keys(left), ...Object.keys(right)])) {
      diffValues(left[key], right[key], `${path}.${key}`, changes);
      if (changes.length >= 500) return;
    }
  } else {
    changes.push({ path, before, after });
  }
}

export function compareTrajectoryRuns(left: TrajectoryReportRun, right: TrajectoryReportRun) {
  const changes: Array<{ path: string; before: unknown; after: unknown }> = [];
  diffValues(left.scriptVersion, right.scriptVersion, "scriptVersion", changes);
  diffValues(left.mode, right.mode, "mode", changes);
  const count = Math.max(left.calls.length, right.calls.length);
  for (let index = 0; index < count && changes.length < 500; index += 1) {
    const before = left.calls[index];
    const after = right.calls[index];
    if (!before || !after) {
      changes.push({ path: `calls[${index}]`, before: before ?? null, after: after ?? null });
      continue;
    }
    diffValues(before.model, after.model, `calls[${index}].model`, changes);
    diffValues(before.request, after.request, `calls[${index}].request`, changes);
    diffValues(before.response, after.response, `calls[${index}].response`, changes);
    diffValues(before.status, after.status, `calls[${index}].status`, changes);
  }
  diffValues(
    left.tools.map(({ name, arguments: args, result, status }) => ({ name, args, result, status })),
    right.tools.map(({ name, arguments: args, result, status }) => ({
      name,
      args,
      result,
      status,
    })),
    "tools",
    changes,
  );
  return {
    leftRunId: left.runId,
    rightRunId: right.runId,
    changes,
    truncated: changes.length >= 500,
    metrics: Object.fromEntries(
      Object.keys(left.metrics).map((key) => {
        const before = left.metrics[key as keyof typeof left.metrics];
        const after = right.metrics[key as keyof typeof right.metrics];
        return [
          key,
          {
            before,
            after,
            delta: typeof before === "number" && typeof after === "number" ? after - before : null,
          },
        ];
      }),
    ),
    limitations: [
      "按调用顺序对齐；新增或缺失的调用需要结合输入复核。",
      "响应差异不能单独证明质量变化。",
    ],
  };
}

export function replayTrajectoryRun(run: TrajectoryReportRun) {
  if (!run.recordingComplete || run.endedAt === null) {
    throw new Error("执行轨迹不完整，无法完整回放已记录结果");
  }
  const calls = run.calls.map((call) => {
    if (!call.response || call.response.truncated) {
      throw new Error(`模型调用 ${call.ordinal} 的响应缺失或截断`);
    }
    return {
      requestId: call.requestId,
      model: call.model,
      status: call.status,
      request: call.request,
      response: call.response,
      errors: call.errors,
    };
  });
  return {
    mode: "recorded-results-only" as const,
    runId: run.runId,
    calls,
    tools: run.tools.map((tool) => ({
      callId: tool.callId,
      name: tool.name,
      status: tool.status,
      arguments: tool.arguments,
      result: tool.result,
      errors: tool.errors,
    })),
    taskOutcome: run.taskOutcome,
    taskOutcomes: run.taskOutcomes,
    externalEffectsExecuted: false as const,
  };
}

export type TrajectoryAssertion =
  | { type: "contentIncludes"; value: string }
  | { type: "toolCalled"; value: string }
  | { type: "maxInputTokens"; value: number }
  | { type: "maxDurationMs"; value: number }
  | { type: "noErrors" };

export function evaluateTrajectoryRun(run: TrajectoryReportRun, assertions: TrajectoryAssertion[]) {
  if (!Array.isArray(assertions) || assertions.length > 100) {
    throw new Error("评估断言必须是最多 100 项的数组");
  }
  const content = run.calls.map((call) => call.response?.text ?? "").join("\n");
  const checks = assertions.map((rule) => {
    if (
      rule.type === "contentIncludes" &&
      (typeof rule.value !== "string" || rule.value.length > 10_000)
    ) {
      throw new Error("contentIncludes.value 必须是 10000 字符以内的文本");
    }
    if (rule.type === "toolCalled" && (typeof rule.value !== "string" || rule.value.length > 120)) {
      throw new Error("toolCalled.value 必须是 120 字符以内的工具名");
    }
    if (
      (rule.type === "maxInputTokens" || rule.type === "maxDurationMs") &&
      (!Number.isFinite(rule.value) || rule.value < 0 || rule.value > 1_000_000_000_000)
    ) {
      throw new Error(`${rule.type}.value 必须是有限的非负数`);
    }
    let actual: unknown;
    let passed: boolean;
    switch (rule.type) {
      case "contentIncludes":
        actual = content;
        passed = content.includes(rule.value);
        break;
      case "toolCalled":
        actual = run.tools.map((tool) => tool.name);
        passed = run.tools.some((tool) => tool.name === rule.value);
        break;
      case "maxInputTokens":
        actual = run.metrics.inputTokens;
        passed = run.metrics.inputTokens !== null && run.metrics.inputTokens <= rule.value;
        break;
      case "maxDurationMs":
        actual = run.durationMs;
        passed = run.durationMs !== null && run.durationMs <= rule.value;
        break;
      case "noErrors":
        actual = {
          outcome: run.outcome,
          errors: run.errors.length,
          complete: run.recordingComplete,
        };
        passed = run.outcome === "completed" && run.errors.length === 0 && run.recordingComplete;
        break;
    }
    return { rule, actual, passed };
  });
  return {
    status:
      assertions.length === 0
        ? "not_evaluated"
        : checks.every((check) => check.passed)
          ? "passed"
          : "failed",
    checks,
  } as const;
}
