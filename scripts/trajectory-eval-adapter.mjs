#!/usr/bin/env node
/**
 * Universal DuoFlow Production Trajectory Adapter, Redactor & Telemetry Extractor.
 *
 * Auto-detects and normalizes all DuoFlow JSON/directory export formats into a single
 * canonical `NormalizedTrajectory` structure (schemaVersion: 1):
 *   1. `duoflow-trajectory-report` (`format: "duoflow-trajectory-report"`, `runs[]`)
 *   2. Extracted session export folder (`report.json` + optional `events/*.jsonl`)
 *   3. Conversation JSON (`/export json` or chat download: `{ title, messages: [{ role, content }] }`)
 *   4. Raw LLM request / CanonicalMessage array (`{ messages, tools? }` or `[{ role, content }]`)
 */

import { readdir, readFile, stat } from "node:fs/promises";
import { basename, extname, join, resolve } from "node:path";

const WRITE_TOOL_NAMES = new Set([
  "click_element",
  "input_text",
  "select_option",
  "upload_files",
  "press_key",
  "submit_form",
  "drag_and_drop",
  "browser_navigate",
  "execute_javascript",
  "eval_js",
]);

const AUTH_OR_WRITE_URL_PATTERNS = [
  /\/(login|signin|auth|oauth|checkout|payment|billing|settings|account|admin|compose|publish)/iu,
  /(x\.com|twitter\.com|mail\.google\.com|github\.com\/settings|stripe\.com|feishu\.cn|notion\.so)/iu,
];

/**
 * Redacts credentials, tokens, cookies, and large base64 payloads from arbitrary text
 * so trajectory packets can be safely reviewed by an independent Judge Subagent.
 * @param {string} text
 * @returns {string}
 */
export function redactTrajectoryText(text) {
  if (typeof text !== "string" || text.length === 0) return "";
  return text
    .replace(
      /data:(image|audio|video|application)\/[a-zA-Z0-9.+_-]+;base64,[A-Za-z0-9+/=\s]{64,}/gu,
      "[REDACTED_DATA_URI]",
    )
    .replace(/\b(Bearer\s+)[A-Za-z0-9._~+/-]{12,}=*/giu, "$1[REDACTED_TOKEN]")
    .replace(
      /\b(sk-[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{20,}|gho_[A-Za-z0-9]{20,}|xox[baprs]-[A-Za-z0-9-]{16,}|AIza[0-9A-Za-z_-]{20,})\b/gu,
      "[REDACTED_SECRET]",
    )
    .replace(
      /(["']?(?:authorization|cookie|set-cookie|x-api-key|api[_-]?key|access[_-]?token|refresh[_-]?token|password|passwd|secret)["']?\s*[:=]\s*["'])([^"'\r\n]{4,})(["'])/giu,
      "$1[REDACTED]$3",
    )
    .replace(
      /(\b(?:authorization|cookie|set-cookie|x-api-key|api[_-]?key|access[_-]?token|refresh[_-]?token|password|passwd|secret)\s*[:=]\s*)([^\s"'\r\n,;}{]{6,})/giu,
      "$1[REDACTED]",
    );
}

/**
 * Deeply redacts strings inside JSON-like structures.
 * @param {unknown} value
 * @param {number} [depth]
 * @returns {unknown}
 */
export function redactTrajectoryValue(value, depth = 0) {
  if (depth > 24) return "[MAX_DEPTH]";
  if (typeof value === "string") return redactTrajectoryText(value);
  if (Array.isArray(value)) return value.map((item) => redactTrajectoryValue(item, depth + 1));
  if (value && typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (
        /^(cookie|authorization|x-api-key|apiKey|password|secret|accessToken|refreshToken)$/iu.test(
          k,
        )
      ) {
        out[k] = "[REDACTED]";
      } else {
        out[k] = redactTrajectoryValue(v, depth + 1);
      }
    }
    return out;
  }
  return value;
}

/**
 * Canonical deterministic JSON serialization (sorted keys) for tool argument matching.
 * @param {unknown} value
 * @returns {string}
 */
export function canonicalJson(value) {
  if (value === null || value === undefined) return "null";
  if (typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((v) => canonicalJson(v)).join(",")}]`;
  const entries = Object.entries(value)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => a.localeCompare(b));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
}

/**
 * Extracts text from OpenAI/Anthropic/DuoFlow message content (string or multimodal array).
 * @param {unknown} content
 * @returns {string}
 */
export function extractMessageText(content) {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === "string") return part;
        if (!part || typeof part !== "object") return "";
        const rec = /** @type {Record<string, unknown>} */ (part);
        if (typeof rec.text === "string") return rec.text;
        if (rec.type === "image_url" || rec.type === "image") return "[IMAGE_ATTACHMENT]";
        return "";
      })
      .filter(Boolean)
      .join("\n");
  }
  if (content && typeof content === "object") {
    return JSON.stringify(content);
  }
  return "";
}

function isSyntheticRuntimeUserMessage(text) {
  const trimmed = text.trim();
  if (!trimmed) return true;
  if (trimmed === "查看上一条消息关联的页面截图。") return true;
  if (trimmed.startsWith("<system-reminder>")) return true;
  if (trimmed.startsWith("{") && trimmed.includes('"__wa_message"')) return true;
  return false;
}

function asNumberOrNull(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function sumNullable(values) {
  const nums = values.filter((v) => typeof v === "number" && Number.isFinite(v));
  if (nums.length === 0) return null;
  return nums.reduce((a, b) => a + b, 0);
}

/**
 * Counts consecutive identical tool calls that produced identical observations (no-op loops).
 * @param {Array<{ name: string; arguments: unknown; result: unknown }>} toolEvents
 * @returns {number}
 */
export function countRepeatedNoOpPairs(toolEvents) {
  let repeated = 0;
  for (let i = 1; i < toolEvents.length; i += 1) {
    const prev = toolEvents[i - 1];
    const curr = toolEvents[i];
    if (
      prev.name === curr.name &&
      canonicalJson(prev.arguments) === canonicalJson(curr.arguments) &&
      canonicalJson(prev.result) === canonicalJson(curr.result)
    ) {
      repeated += 1;
    }
  }
  return repeated;
}

/**
 * Infers default replay mode (`live` vs `offline`) for a trajectory.
 * Live is only chosen automatically when `origin` is a public http(s) URL without auth/write risk.
 * @param {{ origin: string | null; toolEvents: Array<{ name: string }> }} info
 * @returns {"live" | "offline"}
 */
export function inferReplayMode(info) {
  if (!info.origin) return "offline";
  let parsed;
  try {
    parsed = new URL(info.origin);
  } catch {
    return "offline";
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return "offline";
  if (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost") return "live";
  if (AUTH_OR_WRITE_URL_PATTERNS.some((re) => re.test(info.origin))) return "offline";
  const hasWriteTool = info.toolEvents.some((t) => WRITE_TOOL_NAMES.has(t.name));
  return hasWriteTool ? "offline" : "live";
}

function buildTelemetry({
  taskOutcome,
  durationMs,
  modelWorkMs,
  modelCalls,
  toolEvents,
  inputTokens,
  outputTokens,
  cacheReadTokens,
  totalTokens,
}) {
  const toolCalls = toolEvents.length;
  const toolErrors = toolEvents.filter(
    (t) =>
      t.status === "error" ||
      t.status === "failed" ||
      (Array.isArray(t.errors) && t.errors.length > 0) ||
      (typeof t.result === "string" &&
        (t.result.includes("PERMISSION_DENIED") ||
          t.result.includes("STALE_TARGET") ||
          t.result.includes('"ok":false'))),
  ).length;
  const toolErrorRate = toolCalls > 0 ? Math.round((toolErrors / toolCalls) * 10000) / 10000 : 0;
  const repeatedNoOpPairs = countRepeatedNoOpPairs(toolEvents);
  const promptCacheHitRate =
    typeof inputTokens === "number" && inputTokens > 0 && typeof cacheReadTokens === "number"
      ? Math.round((cacheReadTokens / inputTokens) * 10000) / 10000
      : null;

  return {
    taskOutcome: taskOutcome ?? "unknown",
    durationMs: asNumberOrNull(durationMs),
    modelWorkMs: asNumberOrNull(modelWorkMs),
    modelCalls,
    toolCalls,
    toolErrors,
    toolErrorRate,
    repeatedNoOpPairs,
    inputTokens: asNumberOrNull(inputTokens),
    outputTokens: asNumberOrNull(outputTokens),
    cacheReadTokens: asNumberOrNull(cacheReadTokens),
    totalTokens:
      asNumberOrNull(totalTokens) ??
      (typeof inputTokens === "number" && typeof outputTokens === "number"
        ? inputTokens + outputTokens
        : null),
    promptCacheHitRate,
  };
}

function extractUserTurnsFromMessages(messages) {
  const turns = [];
  for (const msg of messages) {
    if (!msg || typeof msg !== "object") continue;
    if (msg.role !== "user") continue;
    const text = extractMessageText(msg.content).trim();
    if (!text || isSyntheticRuntimeUserMessage(text)) continue;
    turns.push({
      index: turns.length,
      content: text,
      createdAt: msg.createdAt ?? null,
      isSteering: turns.length > 0,
    });
  }
  return turns;
}

function extractAssistantTurnsFromMessages(messages) {
  const turns = [];
  for (const msg of messages) {
    if (!msg || typeof msg !== "object") continue;
    if (msg.role !== "assistant") continue;
    const content = extractMessageText(msg.content).trim();
    const rawToolCalls = Array.isArray(msg.toolCalls)
      ? msg.toolCalls
      : Array.isArray(msg.tool_calls)
        ? msg.tool_calls
        : [];
    const toolCalls = rawToolCalls.map((tc) => {
      const fn = tc?.function && typeof tc.function === "object" ? tc.function : tc;
      let args = fn?.arguments ?? {};
      if (typeof args === "string") {
        try {
          args = JSON.parse(args);
        } catch {
          args = { raw: args };
        }
      }
      return {
        id: tc?.id ?? null,
        name: fn?.name ?? tc?.name ?? "unknown",
        arguments: args,
      };
    });
    if (!content && toolCalls.length === 0) continue;
    turns.push({
      index: turns.length,
      content,
      reasoning: typeof msg.reasoning === "string" ? msg.reasoning : "",
      toolCalls,
      createdAt: msg.createdAt ?? null,
    });
  }
  return turns;
}

function extractToolEventsFromMessages(messages) {
  const callById = new Map();
  for (const msg of messages) {
    if (msg?.role !== "assistant") continue;
    const rawToolCalls = Array.isArray(msg.toolCalls)
      ? msg.toolCalls
      : Array.isArray(msg.tool_calls)
        ? msg.tool_calls
        : [];
    for (const tc of rawToolCalls) {
      const fn = tc?.function && typeof tc.function === "object" ? tc.function : tc;
      let args = fn?.arguments ?? {};
      if (typeof args === "string") {
        try {
          args = JSON.parse(args);
        } catch {
          args = { raw: args };
        }
      }
      if (tc?.id) {
        callById.set(tc.id, { name: fn?.name ?? tc?.name ?? "unknown", arguments: args });
      }
    }
  }

  const events = [];
  for (const msg of messages) {
    if (msg?.role !== "tool") continue;
    const callId = msg.toolResult?.toolCallId ?? msg.tool_call_id ?? `tool_${events.length + 1}`;
    const matched = callById.get(callId);
    const name = msg.toolResult?.name ?? msg.name ?? matched?.name ?? "unknown";
    const result = msg.toolResult?.result ?? extractMessageText(msg.content);
    const status = msg.toolResult?.status ?? "completed";
    events.push({
      callId,
      name,
      arguments: matched?.arguments ?? {},
      result,
      status,
      durationMs: null,
      errors: status === "error" || status === "failed" ? [String(result).slice(0, 300)] : [],
    });
  }
  return events;
}

/**
 * Normalizes a parsed DuoFlow JSON object (any supported format) into `NormalizedTrajectory`.
 * @param {unknown} raw
 * @param {{ id?: string; title?: string; origin?: string | null; replayMode?: "live" | "offline" }} [hints]
 */
export function normalizeTrajectoryData(raw, hints = {}) {
  if (!raw || typeof raw !== "object") {
    throw new Error("Invalid trajectory input: expected JSON object or message array");
  }

  // Already normalized?
  if (
    !Array.isArray(raw) &&
    raw.schemaVersion === 1 &&
    raw.kind === "duoflow-normalized-trajectory" &&
    Array.isArray(raw.userTurns)
  ) {
    return {
      ...raw,
      id: hints.id ?? raw.id,
      title: hints.title ?? raw.title,
      origin: hints.origin !== undefined ? hints.origin : raw.origin,
      replayMode: hints.replayMode ?? raw.replayMode,
    };
  }

  // Format 1: duoflow-trajectory-report (version 1)
  if (
    !Array.isArray(raw) &&
    raw.format === "duoflow-trajectory-report" &&
    Array.isArray(raw.runs)
  ) {
    const runs = raw.runs;
    const origin =
      hints.origin !== undefined
        ? hints.origin
        : (runs.find((r) => typeof r?.origin === "string" && r.origin.length > 0)?.origin ?? null);

    const userTurns = [];
    const seenUserKeys = new Set();
    const assistantTurns = [];
    const toolEvents = [];
    const rawCallSnapshots = [];

    for (const run of runs) {
      // Primary user prompt on run.input
      const inputPrompt =
        typeof run?.input === "string"
          ? run.input.trim()
          : typeof run?.input?.prompt === "string"
            ? run.input.prompt.trim()
            : "";
      if (inputPrompt && !isSyntheticRuntimeUserMessage(inputPrompt)) {
        const key = `${userTurns.length}:${inputPrompt}`;
        if (!seenUserKeys.has(key)) {
          seenUserKeys.add(key);
          userTurns.push({
            index: userTurns.length,
            content: inputPrompt,
            createdAt: run.startedAt ?? null,
            isSteering: userTurns.length > 0,
          });
        }
      }

      // Also scan request messages of the final call in each run to capture mid-run steering user messages
      const calls = Array.isArray(run?.calls) ? run.calls : [];
      const lastCallWithMessages = [...calls]
        .reverse()
        .find(
          (c) => Array.isArray(c?.request?.messages) || Array.isArray(c?.request?.body?.messages),
        );
      const reqMessages =
        lastCallWithMessages?.request?.messages ??
        lastCallWithMessages?.request?.body?.messages ??
        [];
      for (const extracted of extractUserTurnsFromMessages(reqMessages)) {
        if (!userTurns.some((existing) => existing.content === extracted.content)) {
          userTurns.push({
            ...extracted,
            index: userTurns.length,
            isSteering: userTurns.length > 0,
          });
        }
      }

      for (const call of calls) {
        const resp = call?.response;
        const toolCalls = Array.isArray(resp?.toolCalls)
          ? resp.toolCalls.map((tc) => ({
              id: tc?.id ?? null,
              name: tc?.name ?? tc?.function?.name ?? "unknown",
              arguments: tc?.arguments ?? tc?.function?.arguments ?? {},
            }))
          : [];
        if (resp && (resp.text || toolCalls.length > 0)) {
          assistantTurns.push({
            index: assistantTurns.length,
            content: typeof resp.text === "string" ? resp.text : "",
            reasoning: typeof resp.reasoning === "string" ? resp.reasoning : "",
            toolCalls,
            createdAt: call.endedAt ?? call.startedAt ?? null,
          });
        }
        rawCallSnapshots.push({
          requestId: call?.requestId ?? null,
          model: call?.model ?? null,
          durationMs: asNumberOrNull(call?.durationMs),
          usage: call?.response?.usage ?? null,
          requestMessagesCount: Array.isArray(call?.request?.messages)
            ? call.request.messages.length
            : Array.isArray(call?.request?.body?.messages)
              ? call.request.body.messages.length
              : null,
        });
      }

      const tools = Array.isArray(run?.tools) ? run.tools : [];
      for (const t of tools) {
        toolEvents.push({
          callId: t?.callId ?? `tool_${toolEvents.length + 1}`,
          name: t?.name ?? "unknown",
          arguments: t?.arguments ?? {},
          result: t?.result ?? null,
          status: t?.status ?? "completed",
          durationMs: asNumberOrNull(t?.durationMs),
          errors: Array.isArray(t?.errors) ? t.errors : [],
        });
      }
    }

    const inputTokens = sumNullable(
      runs.flatMap((r) =>
        [
          r?.metrics?.inputTokens,
          ...(Array.isArray(r?.calls)
            ? r.calls.map(
                (c) => c?.response?.usage?.inputTokens ?? c?.response?.usage?.prompt_tokens,
              )
            : []),
        ].slice(0, r?.metrics?.inputTokens != null ? 1 : undefined),
      ),
    );
    const outputTokens = sumNullable(
      runs.flatMap((r) =>
        [
          r?.metrics?.outputTokens,
          ...(Array.isArray(r?.calls)
            ? r.calls.map(
                (c) => c?.response?.usage?.outputTokens ?? c?.response?.usage?.completion_tokens,
              )
            : []),
        ].slice(0, r?.metrics?.outputTokens != null ? 1 : undefined),
      ),
    );
    const cacheReadTokens = sumNullable(
      runs.flatMap((r) =>
        (Array.isArray(r?.calls) ? r.calls : []).map(
          (c) =>
            c?.response?.usage?.cacheReadTokens ??
            c?.response?.usage?.prompt_tokens_details?.cached_tokens ??
            c?.response?.usage?.cache_read_input_tokens ??
            null,
        ),
      ),
    );
    const totalTokens = sumNullable(runs.map((r) => r?.metrics?.totalTokens ?? null));
    const durationMs = sumNullable(
      runs.map((r) => r?.metrics?.durationMs ?? r?.durationMs ?? null),
    );
    const modelWorkMs = sumNullable(runs.map((r) => r?.metrics?.modelWorkMs ?? null));
    const modelCalls = runs.reduce(
      (sum, r) =>
        sum +
        (typeof r?.metrics?.modelCalls === "number"
          ? r.metrics.modelCalls
          : (r?.calls?.length ?? 0)),
      0,
    );

    const id = hints.id ?? runs[0]?.runId ?? "trajectory-report";
    const title = hints.title ?? userTurns[0]?.content.slice(0, 80) ?? id;
    const replayMode = hints.replayMode ?? inferReplayMode({ origin, toolEvents });

    return {
      schemaVersion: 1,
      kind: "duoflow-normalized-trajectory",
      id,
      sourceFormat: "duoflow-trajectory-report",
      title,
      origin,
      replayMode,
      extensionVersion: runs[0]?.scriptVersion ?? null,
      model: rawCallSnapshots.find((c) => c.model)?.model ?? null,
      userTurns,
      assistantTurns,
      toolEvents,
      telemetry: buildTelemetry({
        taskOutcome:
          raw.taskOutcome ?? runs.at(-1)?.taskOutcome ?? runs.at(-1)?.outcome ?? "unknown",
        durationMs,
        modelWorkMs,
        modelCalls,
        toolEvents,
        inputTokens,
        outputTokens,
        cacheReadTokens,
        totalTokens,
      }),
      metadata: {
        runCount: runs.length,
        hasToolTrace: toolEvents.length > 0,
      },
    };
  }

  // Format 2 & 3: Conversation JSON (`{ title, exportedAt, messages }`) or raw `{ messages, tools }` or `Message[]`
  const messages = Array.isArray(raw)
    ? raw
    : Array.isArray(raw.messages)
      ? raw.messages
      : Array.isArray(raw.body?.messages)
        ? raw.body.messages
        : null;

  if (!messages) {
    throw new Error(
      "Unsupported DuoFlow JSON format: expected `format: 'duoflow-trajectory-report'` or a `messages` array",
    );
  }

  const isConversationExport =
    !Array.isArray(raw) && typeof raw.exportedAt === "string" && typeof raw.title === "string";
  const sourceFormat = isConversationExport ? "conversation-json" : "messages-array";
  const userTurns = extractUserTurnsFromMessages(messages);
  const assistantTurns = extractAssistantTurnsFromMessages(messages);
  const toolEvents = extractToolEventsFromMessages(messages);
  const origin =
    hints.origin !== undefined
      ? hints.origin
      : typeof raw.origin === "string"
        ? raw.origin
        : typeof raw.url === "string"
          ? raw.url
          : null;
  const id = hints.id ?? "trajectory-messages";
  const title =
    hints.title ??
    (!Array.isArray(raw) && typeof raw.title === "string"
      ? raw.title
      : (userTurns[0]?.content.slice(0, 80) ?? id));
  const replayMode = hints.replayMode ?? inferReplayMode({ origin, toolEvents });

  return {
    schemaVersion: 1,
    kind: "duoflow-normalized-trajectory",
    id,
    sourceFormat,
    title,
    origin,
    replayMode,
    extensionVersion:
      !Array.isArray(raw) && typeof raw.extensionVersion === "string" ? raw.extensionVersion : null,
    model: !Array.isArray(raw) && typeof raw.model === "string" ? raw.model : null,
    userTurns,
    assistantTurns,
    toolEvents,
    telemetry: buildTelemetry({
      taskOutcome: assistantTurns.length > 0 ? "completed" : "unknown",
      durationMs: null,
      modelWorkMs: null,
      modelCalls: assistantTurns.length,
      toolEvents,
      inputTokens: null,
      outputTokens: null,
      cacheReadTokens: null,
      totalTokens: null,
    }),
    metadata: {
      messageCount: messages.length,
      hasToolTrace: toolEvents.length > 0,
    },
  };
}

/**
 * Loads a trajectory from either a JSON file path or an extracted session directory
 * containing `report.json` (plus optional sidecar `<name>.meta.json` for origin/mode overrides).
 * @param {string} inputPath
 */
export async function loadTrajectory(inputPath) {
  const abs = resolve(inputPath);
  const info = await stat(abs);
  let jsonPath = abs;
  let id = basename(abs, extname(abs));

  if (info.isDirectory()) {
    const entries = await readdir(abs);
    const reportFile =
      entries.find((f) => f === "report.json") ?? entries.find((f) => f.endsWith(".json"));
    if (!reportFile) {
      throw new Error(`No report.json or .json file found inside trajectory directory: ${abs}`);
    }
    jsonPath = join(abs, reportFile);
    id = basename(abs);
  }

  const rawText = await readFile(jsonPath, "utf8");
  const parsed = JSON.parse(rawText);

  // Optional sidecar `<file>.meta.json` for overriding origin / replayMode / rubricNotes
  let sidecar = {};
  const sidecarPath = info.isDirectory()
    ? join(abs, "eval.meta.json")
    : jsonPath.replace(/\.json$/iu, ".meta.json");
  try {
    sidecar = JSON.parse(await readFile(sidecarPath, "utf8"));
  } catch {
    // No sidecar metadata file; totally fine.
  }

  const normalized = normalizeTrajectoryData(parsed, {
    id: sidecar.id ?? id,
    title: sidecar.title,
    origin: sidecar.origin,
    replayMode: sidecar.replayMode,
  });

  if (sidecar.rubricNotes || sidecar.expectedCriteria) {
    normalized.metadata = {
      ...normalized.metadata,
      ...(sidecar.rubricNotes ? { rubricNotes: sidecar.rubricNotes } : {}),
      ...(sidecar.expectedCriteria ? { expectedCriteria: sidecar.expectedCriteria } : {}),
    };
  }
  return normalized;
}

/**
 * Discovers all trajectory JSON files / extracted directories under a root directory.
 * Skips `*.meta.json`, `*.judge.json`, and `*.candidate.json` helper files.
 * @param {string} dirPath
 */
export async function discoverTrajectories(dirPath) {
  const abs = resolve(dirPath);
  const entries = await readdir(abs, { withFileTypes: true });
  const results = [];
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (entry.name.startsWith(".")) continue;
    const full = join(abs, entry.name);
    if (entry.isDirectory()) {
      try {
        results.push(await loadTrajectory(full));
      } catch {
        // Ignore subdirectories without valid trajectory JSONs
      }
    } else if (
      entry.isFile() &&
      entry.name.endsWith(".json") &&
      !entry.name.endsWith(".meta.json") &&
      !entry.name.endsWith(".judge.json") &&
      !entry.name.endsWith(".candidate.json") &&
      !entry.name.endsWith(".report.json")
    ) {
      results.push(await loadTrajectory(full));
    }
  }
  return results;
}
