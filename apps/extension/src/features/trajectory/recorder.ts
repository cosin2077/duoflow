import type { AgentRun, CanonicalMessage, SettingsSnapshot } from "@duoflow/contracts";
import { domainError, SettingsSnapshotSchema } from "@duoflow/contracts";
import Dexie from "dexie";
import type {
  DuoFlowDatabase,
  TrajectoryEventRecord,
  TrajectoryPayloadRecord,
  TrajectoryTraceRecord,
} from "../../platform/storage/database";
import { DUOFLOW_VERSION } from "../../version";
import { ExtensionSourceProtection } from "../agent/extension-source-protection";
import {
  summarizeTaskOutcomes,
  type TaskOutcome,
  TaskOutcomeSchema,
  type TaskOutcomeStatus,
  taskOutcomeConversationPrefix,
} from "../agent/task-outcome";
import { parseAnySearchKeys } from "../search/anysearch";
import { decodeTrajectoryValue, hasMissingMarker, modelCaptureIncomplete } from "./analysis";
import {
  encodeRequestBody,
  expandRequestBody,
  type InputDefinition,
  inputDefinitions,
  isEncodedRequestBody,
} from "./input-codec";
import {
  assertPayloadExpansionBudget,
  packTrajectoryPayload,
  unpackTrajectoryPayload,
} from "./payload-codec";

export type TrajectoryContext = {
  traceId: string;
  traceRecordId: string;
  runId: string;
  parentRunId: string;
  sessionId: string;
  conversationId: string;
  taskCycleId: string;
  scope: "site" | "global";
  storageOrigin: string;
  origin: string;
  rootOrigin: string;
  startedAt: number;
  partialStart: boolean;
  captureMode: "full" | "requests";
  target?: AgentRun["target"];
};

export type TrajectorySnapshot = {
  manifest: {
    schemaVersion: 1;
    traceId: string;
    scope: "site" | "global";
    captureMode?: "full" | "requests";
    origin: string;
    origins: string[];
    conversationId: string;
    title: string;
    startedAt: number;
    updatedAt: number;
    status: "complete" | "incomplete" | "pending";
    complete: boolean;
    integrity: { complete: boolean; failureReasons: string[]; truncated: boolean };
    coverage: "origin-only" | "trace-global";
    partial: boolean;
    taskOutcome: TaskOutcomeStatus;
    runCount: number;
    bytes: number;
  };
  events: TrajectoryEventRecord[];
  payloads: TrajectoryPayloadRecord[];
  taskOutcomes?: TaskOutcome[];
};

export type TrajectoryRunStart = {
  run: AgentRun;
  messages: readonly CanonicalMessage[];
  parentRunId?: string;
  taskCycleId?: string;
  partialStart?: boolean;
};

type EncodedValue = {
  data: unknown;
  payloads: Map<string, string>;
  missing: boolean;
  redacted: boolean;
};
type TrajectoryRunEnd = {
  status?: string;
  reason?: string;
  result?: unknown;
  auxiliaryPending?: number;
};

export interface TrajectoryRunFinalizedEvent {
  runId: string;
  parentRunId?: string;
  traceId: string;
  traceRecordId: string;
  conversationId: string;
  origin: string;
  status: string;
}

export function isServerTrajectoryUploadActive(settings: SettingsSnapshot): boolean {
  return (
    settings.agent.trajectoryServerUploadEnabled && settings.services.server.url.trim().length > 0
  );
}

export function isFullTrajectoryCaptureActive(settings: SettingsSnapshot): boolean {
  return settings.agent.trajectoryEnabled || isServerTrajectoryUploadActive(settings);
}

export function isAnyTrajectoryCaptureActive(settings: SettingsSnapshot): boolean {
  return isFullTrajectoryCaptureActive(settings) || settings.agent.llmRequestRecordingEnabled;
}

const MAX_EVENT_BYTES = 128 * 1024;
const MAX_PAYLOAD_BYTES = 256 * 1024;
const MAX_PENDING_PER_TRACE = 64 * 1024 * 1024;
const MAX_PENDING_TOTAL = 128 * 1024 * 1024;
/**
 * Consecutive event-persist failures a trace survives before recording stops for this Worker.
 * IndexedDB hiccups last seconds, so five attempts back off far enough (30s..240s) to ride out
 * a real outage while keeping the user-visible failure signals per conversation bounded.
 */
const MAX_RECORDING_FAILURES = 5;
const RECORDING_FAILURE_BACKOFF_MS = 30_000;
const RECORDING_FAILURE_BACKOFF_MAX_MS = 5 * 60_000;
const MAX_DEPTH = 64;
const MAX_NODES = 200_000;
const LARGE_STRING_BYTES = 512;
const MAX_INPUT_STRING_BYTES = 32 * 1024 * 1024;
const SENSITIVE_KEYS = new Set([
  "authorization",
  "proxyauthorization",
  "cookie",
  "setcookie",
  "password",
  "passwd",
  "secret",
  "token",
  "claimtoken",
  "clientsecret",
  "apikey",
  "xapikey",
  "accesstoken",
  "refreshtoken",
  "idtoken",
  "credentials",
  "credential",
  "approval",
  "approvalid",
  "commandhash",
  "remoteexecutiontoken",
  "servertoken",
  "serverpassword",
  "searchapikey",
]);

export function isSensitiveKey(key: string): boolean {
  return SENSITIVE_KEYS.has(key.replace(/[_-]/gu, "").toLowerCase());
}

function utf8CodePointSize(codePoint: number): number {
  if (codePoint <= 0x7f) return 1;
  if (codePoint <= 0x7ff) return 2;
  if (codePoint <= 0xffff) return 3;
  return 4;
}

function utf8Size(value: string): number {
  let bytes = 0;
  for (let i = 0; i < value.length; ) {
    const cp = value.codePointAt(i)!;
    bytes += utf8CodePointSize(cp);
    i += cp > 0xffff ? 2 : 1;
  }
  return bytes;
}

function splitUtf8(value: string, limit: number): string[] {
  if (value.length === 0) return [""];
  const output: string[] = [];
  let start = 0;
  let bytes = 0;
  for (let i = 0; i < value.length; ) {
    const cp = value.codePointAt(i)!;
    const step = cp > 0xffff ? 2 : 1;
    const size = utf8CodePointSize(cp);
    if (i > start && bytes + size > limit) {
      output.push(value.slice(start, i));
      start = i;
      bytes = 0;
    }
    bytes += size;
    i += step;
  }
  output.push(value.slice(start));
  return output;
}

function textSecrets(settings: SettingsSnapshot): string[] {
  const values = new Set<string>();
  for (const profile of settings.providers.profiles) {
    if (profile.apiKey) values.add(profile.apiKey);
    for (const [name, value] of Object.entries(profile.customHeaders ?? {})) {
      if (isSensitiveKey(name) && value) values.add(value);
    }
  }
  for (const override of Object.values(settings.providers.siteOverrides ?? {})) {
    if (override.apiKey) values.add(override.apiKey);
    for (const [name, value] of Object.entries(override.customHeaders ?? {})) {
      if (isSensitiveKey(name) && value) values.add(value);
    }
  }
  for (const value of [
    settings.services.search.apiKey,
    ...parseAnySearchKeys(settings.services.search.apiKeys?.anysearch).keys,
    ...(settings.services.search.provider === "anysearch"
      ? parseAnySearchKeys(settings.services.search.apiKey).keys
      : []),
    ...Object.values(settings.services.search.apiKeys ?? {}),
    settings.services.server.token,
    settings.services.server.password,
    settings.capabilities.visionStream?.duplexModel?.apiKey,
  ]) {
    if (value) values.add(value);
  }
  return [...values].sort((left, right) => right.length - left.length);
}

/** Reuses the bounded credential scanner for independent local diagnostic logs. */
export function sanitizeDiagnosticData(value: unknown, settings?: SettingsSnapshot): unknown {
  const result = encodeValue(value, settings ? textSecrets(settings) : [], true);
  if (result.missing) throw domainError("INVALID_MESSAGE", "诊断内容无法完整脱敏");
  return result.data;
}

export function redactSensitiveText(
  input: string,
  secrets: readonly string[],
): { value: string; redacted: boolean } {
  return redactText(input, secrets);
}

function redactText(
  input: string,
  secrets: readonly string[],
): { value: string; redacted: boolean } {
  let value = input;
  for (const secret of secrets) {
    let escaped = secret;
    for (let level = 0; level < 4; level++) {
      value = value.split(escaped).join("[REDACTED]");
      escaped = JSON.stringify(escaped).slice(1, -1);
    }
  }
  value = value
    .replace(/\b([a-z][a-z\d+.-]{0,31}:\/\/)[^\s/@]{1,512}:[^\s/@]{1,512}@/giu, "$1[REDACTED]@")
    .replace(
      /([?&#](?:api[-_]?key|access[-_]?token|refresh[-_]?token|id[-_]?token|token|auth(?:orization)?|password|passwd|secret|client_secret|signature|sig)=)[^&#\s]*/giu,
      "$1[REDACTED]",
    )
    .replace(/\b(?:bearer|basic)\s+[a-z\d._~+/-]+=*/giu, "[REDACTED]")
    .replace(/\beyJ[a-z\d_-]*\.[a-z\d_-]+\.[a-z\d_-]+\b/giu, "[REDACTED]")
    .replace(
      /(\b(?:api[_-]?key|access[_-]?token|refresh[_-]?token|id[_-]?token|token|password|passwd|secret|authorization)\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;&}]+)/giu,
      "$1[REDACTED]",
    )
    .replace(/(\b(?:set[-_]?cookie|cookie)\s*:\s*)[^\r\n]+/giu, "$1[REDACTED]");
  return { value, redacted: value !== input };
}

function traceRecordId(scope: "site" | "global", origin: string, traceId: string): string {
  return JSON.stringify([scope, scope === "global" ? "*" : origin, traceId]);
}

function originOf(run: AgentRun): string {
  try {
    return new URL(run.target?.url ?? "").origin;
  } catch {
    return "unknown";
  }
}

function safeTitle(messages: readonly CanonicalMessage[], secrets: readonly string[]): string {
  const first = messages.find((message) => message.role === "user")?.content ?? "未命名任务";
  const projected = encodeValue({ text: first }, secrets, true);
  const value =
    projected.data && typeof projected.data === "object" && "text" in projected.data
      ? projected.data.text
      : undefined;
  return typeof value === "string"
    ? value.replace(/\s+/gu, " ").trim().slice(0, 180) || "未命名任务"
    : "未命名任务";
}

const SAFE_ENVELOPE_ID_RE = /^[a-zA-Z0-9._:-]{1,160}$/u;
const SAFE_ENVELOPE_MODEL_RE = /^[a-zA-Z0-9._:@/-]{1,160}$/u;
const SAFE_ENVELOPE_STATUS_RE =
  /^(?:pending|dispatched|running|completed|failed|error|interrupted|uncertain|aborted)$/u;
const SAFE_ENVELOPE_FINISH_RE = /^[a-zA-Z0-9_-]{1,64}$/u;

function extractSafeEventEnvelope(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== "object" || Array.isArray(input)) return {};
  const record = input as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  const copyString = (key: string, pattern: RegExp) => {
    const val = record[key];
    if (typeof val === "string" && pattern.test(val)) out[key] = val;
  };
  const copyNumber = (key: string) => {
    const val = record[key];
    if (typeof val === "number" && Number.isFinite(val)) out[key] = val;
  };
  copyString("requestId", SAFE_ENVELOPE_ID_RE);
  copyString("logicalRequestId", SAFE_ENVELOPE_ID_RE);
  copyString("callId", SAFE_ENVELOPE_ID_RE);
  copyString("name", SAFE_ENVELOPE_ID_RE);
  copyString("model", SAFE_ENVELOPE_MODEL_RE);
  copyString("status", SAFE_ENVELOPE_STATUS_RE);
  copyString("finishReason", SAFE_ENVELOPE_FINISH_RE);
  copyNumber("attempt");
  copyNumber("startedAt");
  copyNumber("endedAt");
  copyNumber("durationMs");
  if (record.usage && typeof record.usage === "object" && !Array.isArray(record.usage)) {
    const safeUsage: Record<string, number> = {};
    for (const key of [
      "inputTokens",
      "outputTokens",
      "totalTokens",
      "cacheReadTokens",
      "cacheWriteTokens",
      "reasoningTokens",
      "prompt_tokens",
      "completion_tokens",
      "total_tokens",
    ]) {
      const val = (record.usage as Record<string, unknown>)[key];
      if (typeof val === "number" && Number.isFinite(val)) safeUsage[key] = val;
    }
    if (Object.keys(safeUsage).length > 0) out.usage = safeUsage;
  }
  return out;
}

function encodeHttpRequestWithFieldFallback(
  rawData: Record<string, unknown>,
  secrets: readonly string[],
): { data: Record<string, unknown>; missing: boolean; redacted: boolean } {
  const full = encodeValue(rawData, secrets, true);
  if (!full.missing && full.data && typeof full.data === "object" && !Array.isArray(full.data)) {
    return {
      data: full.data as Record<string, unknown>,
      missing: false,
      redacted: full.redacted,
    };
  }
  // Fail-closed per-field fallback: preserve clean system prompt, tool definitions, params,
  // and clean messages while failing closed ONLY on individual items that exceed scan limits
  // (e.g. a single historical run_js tool_call with dynamic computed properties).
  const safeEnvelope = extractSafeEventEnvelope(rawData);
  const out: Record<string, unknown> = { ...safeEnvelope };
  let redacted = full.redacted;
  const missing = true;

  for (const metaKey of ["url", "method"]) {
    if (typeof rawData[metaKey] === "string") {
      const enc = encodeValue(rawData[metaKey], secrets, true);
      if (!enc.missing) {
        out[metaKey] = enc.data;
        redacted ||= enc.redacted;
      }
    }
  }

  const rawBody = rawData.body;
  if (!rawBody || typeof rawBody !== "object" || Array.isArray(rawBody)) {
    out.body = { $missing: true, reason: "redaction_scan_limit" };
    return { data: out, missing, redacted };
  }

  const bodyRec = rawBody as Record<string, unknown>;
  const safeBody: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(bodyRec)) {
    if ((k === "messages" || k === "contents" || k === "input") && Array.isArray(v)) {
      safeBody[k] = v.map((entry) => {
        const enc = encodeValue(entry, secrets, true);
        redacted ||= enc.redacted;
        if (!enc.missing) return enc.data;
        const role =
          entry &&
          typeof entry === "object" &&
          typeof (entry as Record<string, unknown>).role === "string"
            ? ((entry as Record<string, unknown>).role as string).slice(0, 32)
            : undefined;
        return {
          ...(role ? { role } : {}),
          $missing: true,
          reason: "redaction_scan_limit",
        };
      });
      continue;
    }
    const enc = encodeValue(v, secrets, true);
    redacted ||= enc.redacted;
    if (!enc.missing) {
      safeBody[k] = enc.data;
    } else {
      safeBody[k] = { $missing: true, reason: "redaction_scan_limit" };
    }
  }
  out.body = safeBody;
  return { data: out, missing, redacted };
}

function encodeValue(input: unknown, secrets: readonly string[], inline = false): EncodedValue {
  const payloads = new Map<string, string>();
  const payloadKeys = new Map<string, string>();
  const storeText = (text: string) => {
    let key = payloadKeys.get(text);
    if (key === undefined) {
      key = `part_${payloads.size}`;
      payloadKeys.set(text, key);
      payloads.set(key, text);
    }
    return key;
  };
  let nodes = 0;
  let missing = false;
  let redacted = false;
  let secretDiscoveryIncomplete = false;
  const discoveredSecrets = new Set(secrets);
  const rememberSecret = (value: unknown) => {
    if (typeof value === "string" && value) {
      discoveredSecrets.add(value);
      const credential = /^(?:bearer|basic)\s+(.+)$/iu.exec(value.trim())?.[1];
      if (credential) discoveredSecrets.add(credential);
    }
  };
  const findEmbeddedJson = (text: string): unknown => {
    const start = text.search(/[[{]/u);
    if (start < 0) return null;
    const stack: string[] = [];
    let inString = false;
    let escaped = false;
    for (
      let index = start;
      index < text.length && index - start <= MAX_INPUT_STRING_BYTES;
      index += 1
    ) {
      const character = text[index];
      if (inString) {
        if (escaped) escaped = false;
        else if (character === "\\") escaped = true;
        else if (character === '"') inString = false;
        continue;
      }
      if (character === '"') inString = true;
      else if (character === "{" || character === "[") stack.push(character === "{" ? "}" : "]");
      else if (character === "}" || character === "]") {
        if (stack.pop() !== character) return null;
        if (stack.length === 0) {
          try {
            return JSON.parse(text.slice(start, index + 1)) as unknown;
          } catch {
            return null;
          }
        }
      }
    }
    return null;
  };
  const discoverSecrets = (value: unknown, key = "", depth = 0, budget = { nodes: 0 }): void => {
    if (secretDiscoveryIncomplete) return;
    if (depth > MAX_DEPTH || ++budget.nodes > MAX_NODES) {
      secretDiscoveryIncomplete = true;
      return;
    }
    if (isSensitiveKey(key)) {
      const scan = (item: unknown, level: number) => {
        if (level > MAX_DEPTH || ++budget.nodes > MAX_NODES) {
          secretDiscoveryIncomplete = true;
          return;
        }
        if (typeof item === "string") rememberSecret(item);
        else if (Array.isArray(item)) for (const child of item) scan(child, level + 1);
        else if (item && typeof item === "object")
          for (const child of Object.values(item)) scan(child, level + 1);
      };
      scan(value, depth);
      return;
    }
    if (
      ["source", "implementation", "newImplementation", "code"].includes(key) &&
      typeof value === "string"
    ) {
      try {
        const analysisSource = value.replace(
          /__WA_KEEP_[a-z0-9-]+_\d+__/giu,
          "__SAFE_REDACTION_MARKER__",
        );
        let protectedSource: ReturnType<ExtensionSourceProtection["source"]>;
        try {
          protectedSource = new ExtensionSourceProtection().source(
            analysisSource,
            "record",
            "record",
          );
        } catch {
          protectedSource = new ExtensionSourceProtection().source(
            `async function __capture__(){\n${analysisSource}\n}`,
            "record",
            "record",
          );
        }
        for (const secret of protectedSource.secrets)
          if (secret !== "__SAFE_REDACTION_MARKER__") rememberSecret(secret);
      } catch {
        secretDiscoveryIncomplete = true;
        return;
      }
    }
    if (typeof value === "string") {
      if (utf8Size(value) > MAX_INPUT_STRING_BYTES) {
        secretDiscoveryIncomplete = true;
        return;
      }
      let parsed: unknown = null;
      if (/^[[{]/u.test(value.trim())) {
        try {
          parsed = JSON.parse(value.trim()) as unknown;
        } catch {
          parsed = null;
        }
      } else {
        parsed = findEmbeddedJson(value);
      }
      if (parsed !== null) discoverSecrets(parsed, "", depth + 1, budget);
      return;
    }
    if (!value || typeof value !== "object") return;
    if (Array.isArray(value)) {
      for (const child of value) discoverSecrets(child, "", depth + 1, budget);
      return;
    }
    let entries: Array<[string, unknown]>;
    try {
      entries = Object.entries(value);
    } catch {
      secretDiscoveryIncomplete = true;
      return;
    }
    for (const [childKey, child] of entries) discoverSecrets(child, childKey, depth + 1, budget);
  };
  discoverSecrets(input);
  if (secretDiscoveryIncomplete) {
    return {
      data: { ...extractSafeEventEnvelope(input), $missing: true, reason: "redaction_scan_limit" },
      payloads,
      missing: true,
      redacted: false,
    };
  }
  const allSecrets = [...discoveredSecrets].sort((left, right) => right.length - left.length);
  const visit = (value: unknown, key: string, depth: number, binary = false): unknown => {
    nodes += 1;
    if (isSensitiveKey(key)) {
      if (value === null || value === undefined || value === "") return value;
      redacted = true;
      return "[REDACTED]";
    }
    if (depth > MAX_DEPTH || nodes > MAX_NODES) {
      missing = true;
      return { $missing: true, reason: depth > MAX_DEPTH ? "depth_limit" : "node_limit" };
    }
    if (typeof value === "string") {
      const imageData = /^data:image\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=\r\n]+$/iu.test(value);
      const cleaned =
        (binary || imageData) && !allSecrets.includes(value)
          ? { value, redacted: false }
          : redactText(value, allSecrets);
      redacted ||= cleaned.redacted;
      if (utf8Size(cleaned.value) > 32 * 1024 * 1024) {
        missing = true;
        return { $missing: true, reason: "string_limit", originalBytes: utf8Size(cleaned.value) };
      }
      if (inline || utf8Size(cleaned.value) <= LARGE_STRING_BYTES) return cleaned.value;
      const chunks = splitUtf8(cleaned.value, MAX_PAYLOAD_BYTES);
      return { $payloadText: chunks.map(storeText) };
    }
    if (value === null || typeof value === "boolean" || typeof value === "number") return value;
    if (typeof value === "undefined") return null;
    if (typeof value === "bigint") return String(value);
    if (typeof value === "function" || typeof value === "symbol") {
      missing = true;
      return { $missing: true, reason: "unsupported_value" };
    }
    if (value instanceof Error) {
      return {
        name: value.name.slice(0, 120),
        message: visit(value.message, "message", depth + 1),
      };
    }
    if (Array.isArray(value)) {
      const length = Math.min(value.length, 10_000);
      const result = value.slice(0, length).map((child) => visit(child, "", depth + 1));
      if (value.length > length) {
        missing = true;
        result.push({ $missing: true, reason: "array_limit", omitted: value.length - length });
      }
      return result;
    }
    if (typeof value === "object") {
      let entries: Array<[string, unknown]>;
      try {
        entries = Object.entries(value);
      } catch {
        missing = true;
        return { $missing: true, reason: "unreadable_object" };
      }
      const result: Record<string, unknown> = {};
      for (const [childKey, child] of entries.slice(0, 5_000)) {
        const cleanedKey = redactText(childKey, allSecrets);
        redacted ||= cleanedKey.redacted;
        const safeKey = cleanedKey.value.slice(0, 160);
        if (Object.hasOwn(result, safeKey)) {
          missing = true;
          result.$missing = { reason: "object_key_collision" };
          continue;
        }
        Object.defineProperty(result, safeKey, {
          value: visit(
            child,
            childKey,
            depth + 1,
            childKey === "data" &&
              entries.some(
                ([key, value]) =>
                  ["media_type", "mimeType"].includes(key) &&
                  typeof value === "string" &&
                  value.startsWith("image/"),
              ),
          ),
          enumerable: true,
          configurable: true,
          writable: true,
        });
      }
      if (entries.length > 5_000) {
        missing = true;
        result.$missing = { reason: "object_key_limit", omitted: entries.length - 5_000 };
      }
      return result;
    }
    return null;
  };
  const data = visit(input, "", 0);
  return { data, payloads, missing, redacted };
}

async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

const KNOWN_RUNS_LIMIT = 500;

export class LatestRequestError extends Error {
  override name = "LatestRequestError";
}

export interface TrajectorySnapshotOptions {
  /**
   * Controls how `model.http_request` bodies stored in `input_refs_v1` are expanded:
   * - `"all"` (default): expands every HTTP request body (subject to the 256 MiB expansion budget).
   * - `"latest-only"`: expands only the most recent HTTP request body while keeping earlier requests
   *   in compact `input_refs_v1` form so `buildTrajectoryReport` can compute full `contextStats`
   *   and `latestRequestPayload` without ever hitting the 256 MiB expansion budget on 200+ turn runs.
   * - `"none"`: leaves all HTTP request bodies in `input_refs_v1` form.
   */
  expandRequestBodies?: "all" | "latest-only" | "none";
}

class MissingSkippedPayloadsError extends Error {
  constructor(readonly missingIds: readonly string[]) {
    super("missing_skipped_payload");
    this.name = "MissingSkippedPayloadsError";
  }
}

export class TrajectoryRecorder {
  private settings: SettingsSnapshot;
  private readonly contexts = new Map<string, TrajectoryContext>();
  private readonly parentByRun = new Map<string, TrajectoryContext>();
  private readonly chains = new Map<string, Promise<void>>();
  private readonly pendingByTrace = new Map<string, number>();
  private readonly leaseTimers = new Map<string, ReturnType<typeof setInterval>>();
  private pendingTotal = 0;
  private disposed = false;
  private readonly writerId = crypto.randomUUID();
  private readonly sequences = new Map<string, number>();
  /** Traces that exhausted the retry budget; only a new Worker may record them again. */
  private readonly haltedTraceIds = new Set<string>();
  /** Parked traces: how many recovery attempts already failed and when the next one may start. */
  private readonly recordingFailures = new Map<string, { attempts: number; retryAt: number }>();
  private readonly logicalIds = new Map<string, string>();
  private readonly knownRuns = new Map<
    string,
    {
      runId: AgentRun["id"];
      sessionId: string;
      conversationId: string;
      requestSequence?: number | undefined;
    }
  >();
  private readonly latestAttempts = new Map<string, string>();
  private readonly watermarkFailures = new Set<string>();
  private watermarkChain: Promise<void> = Promise.resolve();
  private readonly auxiliaryCounts = new Map<string, number>();
  private readonly finalizationTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly closingRuns = new Map<string, TrajectoryRunEnd>();

  constructor(
    private readonly database: DuoFlowDatabase,
    settings: unknown,
    private readonly now: () => number = Date.now,
    private readonly onFailure?: (traceId: string, reason: string) => void,
    private readonly onRunFinalized?: (event: TrajectoryRunFinalizedEvent) => void,
  ) {
    this.settings = SettingsSnapshotSchema.parse(settings);
  }

  updateSettings(input: unknown): void {
    const next = SettingsSnapshotSchema.parse(input);
    const wasFull = isFullTrajectoryCaptureActive(this.settings);
    const nextFull = isFullTrajectoryCaptureActive(next);
    this.settings = next;
    if (!isAnyTrajectoryCaptureActive(next)) {
      this.stopRecording("disabled");
      return;
    }
    if (wasFull && !nextFull) {
      for (const context of this.contexts.values()) {
        this.recordEvent(context, "recording_stopped", { reason: "full_capture_disabled" }, true);
        context.captureMode = "requests";
      }
    }
    if (!wasFull && nextFull) {
      for (const context of this.contexts.values()) this.upgradeFullCapture(context);
    }
  }

  logicalRequestId(runId: string): string | undefined {
    return this.logicalIds.get(runId);
  }
  bindTarget(runId: string, target: NonNullable<AgentRun["target"]>): void {
    const context = this.contexts.get(runId);
    if (!context) return;
    context.target = target;
    try {
      context.origin = new URL(target.url ?? "").origin;
    } catch {
      /* Preserve known document origin. */
    }
    this.enqueue(context, 128, async () => {
      await this.database.trajectoryTraces.update(context.traceRecordId, (trace) => {
        trace.activeRuns = trace.activeRuns.map((active) =>
          active.runId === runId ? { ...active, target } : active,
        );
      });
    });
  }
  noteGap(runId: string, reason: string): void {
    const context = this.contexts.get(runId);
    if (!context) return;
    this.enqueue(context, 128, async () => {
      await this.database.trajectoryTraces.update(context.traceRecordId, (trace) => {
        trace.failureReasons = [...new Set([...trace.failureReasons, reason])];
        trace.complete = false;
      });
    });
  }
  activeContexts(): readonly TrajectoryContext[] {
    return [...this.contexts.values()].filter((context) => !this.closingRuns.has(context.runId));
  }
  private upgradeFullCapture(context: TrajectoryContext): void {
    if (context.captureMode === "full") return;
    context.captureMode = "full";
    context.partialStart = true;
    this.record(context, "run.partial_start", { reason: "full_capture_started_mid_run" });
    this.enqueue(context, 128, async () => {
      await this.database.trajectoryTraces.update(context.traceRecordId, (trace) => {
        trace.captureMode = "full";
        trace.partialStartRunIds = [...new Set([...trace.partialStartRunIds, context.runId])];
        trace.activeRuns = trace.activeRuns.map((run) =>
          run.runId === context.runId ? { ...run, captureMode: "full" } : run,
        );
      });
    });
  }

  startRun(input: TrajectoryRunStart): TrajectoryContext | null {
    if (!this.disposed) {
      this.knownRuns.delete(input.run.id);
      this.knownRuns.set(input.run.id, {
        runId: input.run.id,
        sessionId: input.run.sessionId,
        conversationId: input.run.conversationId,
        requestSequence: input.run.eventSequence,
      });
      this.trimKnownRuns();
    }
    if (this.disposed || !isAnyTrajectoryCaptureActive(this.settings)) return null;
    const runId = String(input.run.id);
    const existing = this.contexts.get(runId);
    if (existing) {
      if (isFullTrajectoryCaptureActive(this.settings)) this.upgradeFullCapture(existing);
      return existing;
    }
    const parentRunId = input.parentRunId ?? "";
    const parent = parentRunId ? this.parentByRun.get(parentRunId) : undefined;
    const scope = parent?.scope ?? this.settings.agent.trajectoryScope;
    const origin = originOf(input.run);
    const storageOrigin = scope === "global" ? "*" : origin;
    const currentUserMessage = input.messages.findLast((message) => message.role === "user");
    const taskCycleId =
      input.taskCycleId ?? currentUserMessage?.taskCycleId ?? currentUserMessage?.id ?? "";
    const traceId = parent?.traceId ?? `trace_${input.run.conversationId}`;
    const recordId = traceRecordId(scope, storageOrigin, traceId);
    // A parked trace keeps its remaining run out, and a halted one never comes back, so no run
    // starts with nothing able to persist its first event.
    if (this.blockedByFailure(recordId)) return null;
    const context: TrajectoryContext = {
      traceId,
      traceRecordId: recordId,
      runId,
      parentRunId,
      sessionId: input.run.sessionId,
      conversationId: input.run.conversationId,
      taskCycleId,
      scope,
      storageOrigin,
      origin,
      rootOrigin: parent?.rootOrigin ?? origin,
      startedAt: this.now(),
      partialStart: input.partialStart === true,
      captureMode: isFullTrajectoryCaptureActive(this.settings) ? "full" : "requests",
      ...(input.run.target ? { target: input.run.target } : {}),
    };
    this.contexts.set(runId, context);
    this.parentByRun.set(runId, context);
    this.sequences.set(recordId, this.sequences.get(recordId) ?? 0);
    const secrets = textSecrets(this.settings);
    const title = safeTitle(input.messages, secrets);
    const leaseUntil = this.now() + 60_000;
    const row: TrajectoryTraceRecord = {
      id: recordId,
      traceId,
      scope,
      storageOrigin,
      rootOrigin: context.rootOrigin,
      origins: [origin],
      conversationId: input.run.conversationId,
      title,
      status: "running",
      complete: false,
      captureMode: context.captureMode,
      startedAt: context.startedAt,
      updatedAt: context.startedAt,
      runCount: 1,
      eventCount: 0,
      bytes: 0,
      activeRuns: [
        {
          runId,
          leaseUntil,
          startedAt: context.startedAt,
          parentRunId: context.parentRunId,
          sessionId: context.sessionId,
          conversationId: context.conversationId,
          taskCycleId: context.taskCycleId,
          origin: context.origin,
          partialStart: context.partialStart,
          captureMode: context.captureMode,
          ...(context.target ? { target: context.target } : {}),
        },
      ],
      failureReasons: [],
      partialStartRunIds: input.partialStart ? [runId] : [],
    };
    this.enqueue(context, 512, async () => {
      await this.database.transaction("rw", this.database.trajectoryTraces, async () => {
        const current = await this.database.trajectoryTraces.get(recordId);
        if (!current) {
          await this.database.trajectoryTraces.add(row);
          return;
        }
        if (current.failureReasons.includes("quota")) throw Error("trajectory_storage_limit");
        current.activeRuns = [
          ...current.activeRuns.filter((item) => item.runId !== runId),
          {
            runId,
            leaseUntil,
            startedAt: context.startedAt,
            parentRunId: context.parentRunId,
            sessionId: context.sessionId,
            conversationId: context.conversationId,
            taskCycleId: context.taskCycleId,
            origin: context.origin,
            partialStart: context.partialStart,
            captureMode: context.captureMode,
            ...(context.target ? { target: context.target } : {}),
          },
        ];
        current.origins = [...new Set([...current.origins, origin])];
        current.runCount += 1;
        if (context.captureMode === "full") current.captureMode = "full";
        current.status = "running";
        current.complete = false;
        current.updatedAt = this.now();
        if (current.title === "未命名任务" && title !== "未命名任务") current.title = title;
        if (input.partialStart && !current.partialStartRunIds.includes(runId))
          current.partialStartRunIds.push(runId);
        await this.database.trajectoryTraces.put(current);
      });
    });
    const lastUserMessage = [...input.messages]
      .reverse()
      .find((message) => message.role === "user");
    this.record(context, "run_start", {
      run: {
        runId,
        traceId,
        parentRunId,
        sessionId: context.sessionId,
        conversationId: context.conversationId,
        taskCycleId,
        origin,
        scope,
        startedAt: context.startedAt,
        mode: input.run.mode,
        source: input.run.source,
        status: input.run.status,
        scriptVersion: DUOFLOW_VERSION,
        partialStart: context.partialStart,
        ...(context.target ? { target: context.target } : {}),
      },
      input: {
        messageCount: input.messages.length,
        ...(lastUserMessage
          ? {
              userMessageId: lastUserMessage.id,
              userPrompt: lastUserMessage.content,
              attachmentCount: lastUserMessage.artifactIds.length,
            }
          : {}),
        ...(context.target?.url ? { targetUrl: context.target.url } : {}),
      },
      captureMode: context.captureMode,
    });
    if (context.partialStart) {
      this.record(context, "run.partial_start", { reason: "recording_started_mid_run" });
    }
    if (parent && parent.origin !== origin) {
      this.record(context, "external_origin", {
        origin: parent.origin,
        direction: "upstream",
        runId,
        parentRunId,
        coverage: "origin-only",
      });
    }
    const timer = setInterval(() => this.renewLease(context), 20_000);
    this.leaseTimers.set(runId, timer);
    return context;
  }

  contextForRun(runId: string): TrajectoryContext | undefined {
    return this.contexts.get(runId);
  }

  runIdForSession(sessionId: string | undefined): AgentRun["id"] | undefined {
    if (!sessionId) return undefined;
    return [...this.knownRuns.values()].findLast(
      (owner) => owner.sessionId === sessionId || owner.conversationId === sessionId,
    )?.runId;
  }

  record(
    contextOrRunId: TrajectoryContext | string,
    type: string,
    data: unknown,
    redactionSecrets: readonly string[] = [],
  ): boolean {
    const runId = typeof contextOrRunId === "string" ? contextOrRunId : contextOrRunId.runId;
    const owner = this.knownRuns.get(runId);
    if (!this.disposed && owner && data && typeof data === "object") {
      if (
        type === "model.request_prepared" &&
        "sequence" in data &&
        typeof data.sequence === "number"
      )
        owner.requestSequence = data.sequence;
      if (
        ["model.actual_request", "model.http_request", "model.http_request_missing"].includes(
          type,
        ) &&
        "requestId" in data &&
        typeof data.requestId === "string"
      ) {
        this.observeActualRequest(owner, data.requestId);
      }
    }
    if (type === "run.auxiliary.start" && this.contexts.has(runId))
      this.auxiliaryCounts.set(runId, (this.auxiliaryCounts.get(runId) ?? 0) + 1);
    if (type === "run.auxiliary.end") {
      const remaining = Math.max(0, (this.auxiliaryCounts.get(runId) ?? 0) - 1);
      this.auxiliaryCounts.set(runId, remaining);
      if (remaining === 0) {
        const closing = this.closingRuns.get(runId);
        if (closing) {
          this.recordEvent(contextOrRunId, type, data, false, redactionSecrets);
          this.closingRuns.delete(runId);
          this.endRun(runId, closing);
          return true;
        }
      }
    }
    if (["model.actual_request", "model.request_prepared"].includes(type)) return false;
    return this.recordEvent(contextOrRunId, type, data, false, redactionSecrets);
  }

  private observeActualRequest(
    owner: { runId: AgentRun["id"]; conversationId: string; requestSequence?: number | undefined },
    requestId: string,
  ): void {
    if (this.latestAttempts.get(owner.conversationId) === requestId) return;
    this.latestAttempts.set(owner.conversationId, requestId);
    const checkpoints = Object.fromEntries(
      [...this.knownRuns.values()]
        .filter((run) => run.conversationId === owner.conversationId)
        .map((run) => [run.runId, run.requestSequence ?? 0]),
    );
    const watermark = { requestId, runId: owner.runId, checkpoints };
    this.watermarkChain = this.watermarkChain
      .then(async () => {
        await this.database.globalState.put({
          key: `trajectory:latest-request:${owner.conversationId}`,
          value: watermark,
          updatedAt: this.now(),
        });
        this.watermarkFailures.delete(owner.conversationId);
      })
      .catch(() => {
        this.watermarkFailures.add(owner.conversationId);
      });
  }

  private recordEvent(
    contextOrRunId: TrajectoryContext | string,
    type: string,
    data: unknown,
    internal: boolean,
    redactionSecrets: readonly string[] = [],
  ): boolean {
    if (this.disposed) return false;
    const context =
      typeof contextOrRunId === "string" ? this.contexts.get(contextOrRunId) : contextOrRunId;
    if (
      !context ||
      this.blockedByFailure(context.traceRecordId) ||
      !this.contexts.has(context.runId)
    )
      return false;
    if (!internal) {
      if (
        this.closingRuns.has(context.runId) &&
        !type.startsWith("model.") &&
        !type.startsWith("run.auxiliary.")
      )
        return false;
      const lifecycle = ["run_start", "run_end", "recording_stopped"].includes(type);
      if (
        context.captureMode === "requests" &&
        !lifecycle &&
        !(
          this.settings.agent.llmRequestRecordingEnabled &&
          (type.startsWith("model.http_request") || type === "model.response")
        )
      )
        return false;
      if (context.captureMode === "full" && !isFullTrajectoryCaptureActive(this.settings))
        return false;
      if (["model.sse", "model.checkpoint"].includes(type)) return false;
    }
    if (
      type === "model.http_request" &&
      data &&
      typeof data === "object" &&
      "logicalRequestId" in data &&
      typeof data.logicalRequestId === "string"
    )
      this.logicalIds.set(context.runId, data.logicalRequestId);
    const sequence = (this.sequences.get(context.traceRecordId) ?? 0) + 1;
    this.sequences.set(context.traceRecordId, sequence);
    const approximateBytes = estimateSize(data, MAX_PENDING_TOTAL + 1) + 256;
    const secrets = [...textSecrets(this.settings), ...redactionSecrets];
    const capturedAt = this.now();
    const capturedContext = { ...context };
    this.enqueue(context, approximateBytes, async () => {
      let captured = data;
      let requestIncomplete = false;
      let requestRedacted = false;
      const definitions = new Map<string, InputDefinition>();
      if (type === "model.http_request" && data && typeof data === "object" && "body" in data) {
        const eventProjection = encodeHttpRequestWithFieldFallback(
          data as Record<string, unknown>,
          secrets,
        );
        requestRedacted = eventProjection.redacted;
        const projectedBody = eventProjection.data.body;
        requestIncomplete = eventProjection.missing;
        const body =
          projectedBody && typeof projectedBody === "object" && !Array.isArray(projectedBody)
            ? await encodeRequestBody(projectedBody as Record<string, unknown>, definitions)
            : { $missing: true, reason: "invalid_request_body" };
        captured = {
          ...eventProjection.data,
          body,
          incomplete: requestIncomplete,
        };
      }
      const safe = encodeValue(captured, secrets);
      safe.missing ||= requestIncomplete;
      safe.redacted ||= requestRedacted;
      const payloadRecords = await Promise.all(
        [...safe.payloads.values()].map(async (text): Promise<TrajectoryPayloadRecord> => {
          const hash = await sha256(text);
          return {
            id: `${context.traceRecordId}:${hash}`,
            traceRecordId: context.traceRecordId,
            hash,
            text,
            bytes: utf8Size(text),
          };
        }),
      );
      for (const definition of definitions.values()) {
        const text = JSON.stringify(definition);
        payloadRecords.push({
          id: `${context.traceRecordId}:${definition.id}`,
          traceRecordId: context.traceRecordId,
          hash: definition.id,
          text,
          bytes: utf8Size(text),
        });
      }
      const payloadByText = new Map(
        [...safe.payloads.keys()].map((key, index) => [key, payloadRecords[index]?.hash ?? ""]),
      );
      let dataWithRefs = replacePayloadText(safe.data, payloadByText);
      const encoded = JSON.stringify(dataWithRefs);
      if (utf8Size(encoded) > MAX_EVENT_BYTES) {
        if (utf8Size(encoded) > MAX_INPUT_STRING_BYTES) {
          dataWithRefs = {
            ...extractSafeEventEnvelope(safe.data),
            $missing: true,
            reason: "event_data_limit",
          };
          safe.missing = true;
        } else {
          const chunks = splitUtf8(encoded, MAX_PAYLOAD_BYTES);
          const refs: string[] = [];
          for (const text of chunks) {
            const hash = await sha256(text);
            refs.push(hash);
            payloadRecords.push({
              id: `${context.traceRecordId}:${hash}`,
              traceRecordId: context.traceRecordId,
              hash,
              text,
              bytes: utf8Size(text),
            });
          }
          dataWithRefs = { $jsonChunks: refs, encoding: "json" };
        }
      }
      const event: TrajectoryEventRecord = {
        id: `${capturedContext.traceRecordId}:${this.writerId}:${String(sequence).padStart(12, "0")}`,
        traceRecordId: capturedContext.traceRecordId,
        traceId: capturedContext.traceId,
        scope: capturedContext.scope,
        storageOrigin: capturedContext.storageOrigin,
        origin: capturedContext.origin,
        runId: capturedContext.runId,
        parentRunId: capturedContext.parentRunId,
        sessionId: capturedContext.sessionId,
        conversationId: capturedContext.conversationId,
        taskCycleId: capturedContext.taskCycleId,
        writerId: this.writerId,
        sequence,
        timestamp: capturedAt,
        type: type.slice(0, 120),
        data: dataWithRefs,
        missing: safe.missing,
        redacted: safe.redacted,
      };
      // Check IndexedDB primary keys (authoritative across instances, deletions, and rollbacks)
      // to avoid re-gzipping already-persisted payloads while NEVER relying on stale in-memory state.
      const existingIds =
        payloadRecords.length > 0
          ? new Set(
              (await this.database.trajectoryPayloads
                .where("id")
                .anyOf(payloadRecords.map((payload) => payload.id))
                .primaryKeys()) as string[],
            )
          : new Set<string>();
      const packedById = new Map<string, TrajectoryPayloadRecord>();
      const initialToPack = payloadRecords.filter((payload) => !existingIds.has(payload.id));
      for (const record of await Promise.all(initialToPack.map(packTrajectoryPayload))) {
        packedById.set(record.id, record);
      }
      for (let attempt = 0; ; attempt++) {
        try {
          await this.persistEvent(context, event, payloadRecords, packedById);
          break;
        } catch (error) {
          if (error instanceof MissingSkippedPayloadsError && attempt < 2) {
            const missingSet = new Set(error.missingIds);
            const missingRecords = payloadRecords.filter(
              (payload) => missingSet.has(payload.id) && !packedById.has(payload.id),
            );
            for (const record of await Promise.all(missingRecords.map(packTrajectoryPayload))) {
              packedById.set(record.id, record);
            }
            continue;
          }
          const name = error instanceof Error ? error.name : "";
          if (
            attempt >= 2 ||
            !["AbortError", "UnknownError", "InvalidStateError", "DatabaseClosedError"].includes(
              name,
            )
          )
            throw error;
          if (!this.database.isOpen()) await this.database.open();
        }
      }
    });
    return true;
  }

  endRun(runId: string, result: TrajectoryRunEnd = {}): void {
    const context = this.contexts.get(runId);
    if (!context) return;
    if ((this.auxiliaryCounts.get(runId) ?? 0) > 0) {
      this.closingRuns.set(runId, result);
      if (!this.finalizationTimers.has(runId))
        this.finalizationTimers.set(
          runId,
          setTimeout(() => {
            const closing = this.closingRuns.get(runId);
            if (!closing) return;
            const pending = this.auxiliaryCounts.get(runId) ?? 0;
            this.noteGap(runId, "auxiliary_timeout");
            this.auxiliaryCounts.delete(runId);
            this.endRun(runId, { ...closing, auxiliaryPending: pending });
          }, 5000),
        );
      return;
    }
    const finalizationTimer = this.finalizationTimers.get(runId);
    if (finalizationTimer) clearTimeout(finalizationTimer);
    this.finalizationTimers.delete(runId);
    this.closingRuns.delete(runId);
    this.auxiliaryCounts.delete(runId);
    this.record(context, "run_end", {
      status: result.status ?? "completed",
      reason: result.reason ?? result.status ?? "completed",
      result: result.result,
      endedAt: this.now(),
      ...(result.auxiliaryPending
        ? { auxiliaryPending: result.auxiliaryPending, recordingIncomplete: true }
        : {}),
    });
    this.enqueue(context, 256, async () => {
      await this.database.trajectoryTraces.update(context.traceRecordId, (trace) => {
        if (!trace) return;
        trace.activeRuns = trace.activeRuns.filter((active) => active.runId !== runId);
        trace.updatedAt = this.now();
        if (trace.activeRuns.length === 0) {
          trace.status =
            trace.failureReasons.length || trace.partialStartRunIds.length
              ? "incomplete"
              : "complete";
          trace.complete = trace.status === "complete";
        }
      });
    });
    const finalizedEvent: TrajectoryRunFinalizedEvent = {
      runId,
      ...(context.parentRunId ? { parentRunId: context.parentRunId } : {}),
      traceId: context.traceId,
      traceRecordId: context.traceRecordId,
      conversationId: context.conversationId,
      origin: context.origin,
      status: result.status ?? "completed",
    };
    const finalizedChain = this.chains.get(context.traceRecordId) ?? Promise.resolve();
    this.contexts.delete(runId);
    const timer = this.leaseTimers.get(runId);
    if (timer) clearInterval(timer);
    this.leaseTimers.delete(runId);
    this.forgetRun(runId);
    if (this.onRunFinalized) {
      const notify = this.onRunFinalized;
      void finalizedChain.then(() => {
        if (this.disposed) return;
        try {
          notify(finalizedEvent);
        } catch {
          /* Finalization observers cannot break the recorder. */
        }
      });
    }
  }

  /**
   * 父 run 结束后，子 run 不再需要它的上下文，logicalRequestId 也不会再被引用。
   * knownRuns 保留（runIdForSession 还要用），由 trimKnownRuns 按活跃 + 最近 N 个会话兜底。
   */
  private forgetRun(runId: string): void {
    this.parentByRun.delete(runId);
    this.logicalIds.delete(runId);
  }

  /** knownRuns 只保留仍在录制的 run 与最近 N 个 run，避免长时间使用后单调增长。 */
  private trimKnownRuns(): void {
    if (this.knownRuns.size <= KNOWN_RUNS_LIMIT) return;
    const excess = this.knownRuns.size - KNOWN_RUNS_LIMIT;
    let removed = 0;
    for (const runId of this.knownRuns.keys()) {
      if (removed >= excess) break;
      if (this.contexts.has(runId)) continue;
      this.knownRuns.delete(runId);
      removed += 1;
    }
  }

  stopRecording(reason = "stopped"): void {
    for (const context of [...this.contexts.values()]) {
      this.recordInternal(context, "recording_stopped", { reason, stoppedAt: this.now() });
      this.enqueue(context, 256, async () => {
        await this.database.trajectoryTraces.update(context.traceRecordId, (trace) => {
          if (!trace) return;
          trace.activeRuns = trace.activeRuns.filter((active) => active.runId !== context.runId);
          trace.failureReasons = [...new Set([...trace.failureReasons, `recording_${reason}`])];
          trace.updatedAt = this.now();
          trace.status = "incomplete";
          trace.complete = false;
        });
      });
      this.contexts.delete(context.runId);
      this.forgetRun(context.runId);
      this.closingRuns.delete(context.runId);
      const closingTimer = this.finalizationTimers.get(context.runId);
      if (closingTimer) clearTimeout(closingTimer);
      this.finalizationTimers.delete(context.runId);
      this.auxiliaryCounts.delete(context.runId);
      const timer = this.leaseTimers.get(context.runId);
      if (timer) clearInterval(timer);
      this.leaseTimers.delete(context.runId);
    }
  }

  async list(scope?: "site" | "global"): Promise<TrajectoryTraceRecord[]> {
    await this.flush();
    const rows = await this.database.trajectoryTraces.toArray();
    const selected = rows.filter((row) => scope === undefined || row.scope === scope);
    const now = this.now();
    const retentionCutoff = now - this.settings.agent.trajectoryRetentionDays * 24 * 60 * 60 * 1000;
    for (const row of selected) {
      const activeRuns = row.activeRuns.filter((active) => active.leaseUntil > now);
      if (row.updatedAt < retentionCutoff && activeRuns.length === 0) {
        await this.remove(row.id);
        continue;
      }
      if (activeRuns.length !== row.activeRuns.length) {
        row.activeRuns = activeRuns;
        row.updatedAt = now;
        if (activeRuns.length === 0 && row.status === "running") {
          row.status = "incomplete";
          row.complete = false;
        }
        await this.database.trajectoryTraces.put(row);
      }
    }
    return selected
      .filter((row) => row.updatedAt >= retentionCutoff || row.activeRuns.length > 0)
      .sort((left, right) => right.startedAt - left.startedAt);
  }

  async restoreActiveRuns(): Promise<void> {
    // 只读一次：旧实现连读两次全表，第一次还把全部历史 run 灌进 knownRuns。
    const storedRuns = await this.database.runs.toArray();
    const now = this.now();
    const runs = new Map(storedRuns.map((run) => [String(run.id), run]));
    for (const run of storedRuns) {
      if (this.knownRuns.has(run.id)) continue;
      this.knownRuns.set(run.id, {
        runId: run.id,
        sessionId: run.sessionId,
        conversationId: run.conversationId,
        requestSequence: run.eventSequence,
      });
    }
    this.trimKnownRuns();
    const traces = await this.database.trajectoryTraces.toArray();
    for (const trace of traces) {
      if (trace.activeRuns.length) {
        await this.database.transaction(
          "rw",
          this.database.trajectoryTraces,
          this.database.globalState,
          async () => {
            trace.failureReasons = [
              ...new Set([...trace.failureReasons, "worker_interrupted_recording"]),
            ];
            trace.complete = false;
            trace.partialStartRunIds = [
              ...new Set([
                ...trace.partialStartRunIds,
                ...trace.activeRuns.map((active) => active.runId),
              ]),
            ];
            trace.activeRuns = trace.activeRuns.filter(
              (active) =>
                active.leaseUntil > now &&
                !["completed", "failed", "cancelled", "uncertain"].includes(
                  runs.get(active.runId)?.status ?? "",
                ),
            );
            if (!trace.activeRuns.length) trace.status = "incomplete";
            await this.database.trajectoryTraces.put(trace);
            await this.database.globalState.put({
              key: `trajectory:latest-request:${trace.conversationId}`,
              value: { unconfirmed: true },
              updatedAt: now,
            });
          },
        );
      }
      if (!isAnyTrajectoryCaptureActive(this.settings)) continue;
      this.sequences.set(trace.id, trace.eventCount);
      for (const active of trace.activeRuns) {
        if (active.leaseUntil <= now) continue;
        const context: TrajectoryContext = {
          traceId: trace.traceId,
          traceRecordId: trace.id,
          runId: active.runId,
          parentRunId: active.parentRunId,
          sessionId: active.sessionId,
          conversationId: active.conversationId,
          taskCycleId: active.taskCycleId,
          scope: trace.scope,
          storageOrigin: trace.storageOrigin,
          origin: active.origin,
          rootOrigin: trace.rootOrigin,
          startedAt: active.startedAt,
          partialStart: true,
          captureMode: isFullTrajectoryCaptureActive(this.settings) ? "full" : "requests",
          ...(active.target ? { target: active.target } : {}),
        };
        if (!this.knownRuns.has(context.runId))
          this.knownRuns.set(context.runId, {
            runId: active.runId as AgentRun["id"],
            sessionId: active.sessionId,
            conversationId: active.conversationId,
          });
        this.contexts.set(context.runId, context);
        this.parentByRun.set(context.runId, context);
        const timer = setInterval(() => this.renewLease(context), 20_000);
        this.leaseTimers.set(context.runId, timer);
      }
    }
  }

  async snapshots(
    traceRecordIds: readonly string[],
    options?: TrajectorySnapshotOptions,
  ): Promise<TrajectorySnapshot[]> {
    await this.flush();
    return this.database.transaction(
      "r",
      this.database.trajectoryTraces,
      this.database.trajectoryEvents,
      this.database.trajectoryPayloads,
      this.database.globalState,
      () => Promise.all(traceRecordIds.map((id) => this.readSnapshot(id, options))),
    );
  }

  async snapshot(
    traceRecordId: string,
    options?: TrajectorySnapshotOptions,
  ): Promise<TrajectorySnapshot> {
    const snapshot = (await this.snapshots([traceRecordId], options))[0];
    if (!snapshot) throw new Error("执行轨迹不存在");
    return snapshot;
  }

  private async readSnapshot(
    traceRecordId: string,
    options?: TrajectorySnapshotOptions,
  ): Promise<TrajectorySnapshot> {
    const trace = await this.database.trajectoryTraces.get(traceRecordId);
    if (!trace) throw new Error("执行轨迹不存在");
    const [events, storedPayloads, outcomeRows] = await Promise.all([
      this.database.trajectoryEvents
        .where("traceRecordId")
        .equals(traceRecordId)
        .sortBy("sequence"),
      this.database.trajectoryPayloads.where("traceRecordId").equals(traceRecordId).toArray(),
      this.database.globalState
        .where("key")
        .startsWith(taskOutcomeConversationPrefix(trace.conversationId))
        .sortBy("updatedAt"),
    ]);
    assertPayloadExpansionBudget(storedPayloads);
    const payloads = await Dexie.waitFor(Promise.all(storedPayloads.map(unpackTrajectoryPayload)));
    // Historical evaluations precede the current configuration when timestamps
    // tie, so reconfiguration correctly changes the latest status to unknown.
    outcomeRows.sort(
      (a, b) =>
        a.updatedAt - b.updatedAt ||
        Number(a.key.split(":").length === 3) - Number(b.key.split(":").length === 3),
    );
    const outcomesByEvaluation = new Map<string, TaskOutcome>();
    for (const row of outcomeRows) {
      const parsed = TaskOutcomeSchema.safeParse(row.value);
      if (
        !parsed.success ||
        !events.some(
          (event) =>
            event.runId === parsed.data.runId &&
            event.taskCycleId === parsed.data.taskCycleId &&
            event.origin === parsed.data.origin,
        )
      )
        continue;
      const projected = encodeValue(parsed.data, textSecrets(this.settings), true);
      const safe = TaskOutcomeSchema.safeParse(projected.data);
      if (safe.success && !projected.missing)
        outcomesByEvaluation.set(safe.data.evaluationId ?? safe.data.configurationId, safe.data);
    }
    const taskOutcomes = [...outcomesByEvaluation.values()];
    const active = trace.activeRuns.some((run) => run.leaseUntil > this.now());
    const payloadByHash = new Map(payloads.map((row) => [row.hash, row.text]));
    const expandMode = options?.expandRequestBodies ?? "all";
    const latestHttpRequestIndex =
      expandMode === "latest-only"
        ? events.findLastIndex((event) => event.type === "model.http_request")
        : -1;
    const definitions =
      expandMode === "none" ? new Map<string, InputDefinition>() : inputDefinitions(payloadByHash);
    let expandedRequestBytes = 0;
    for (let eventIndex = 0; eventIndex < events.length; eventIndex += 1) {
      const event = events[eventIndex]!;
      if (event.type !== "model.http_request") continue;
      if (expandMode === "none") continue;
      if (expandMode === "latest-only" && eventIndex !== latestHttpRequestIndex) continue;
      const value = decodeTrajectoryValue(event.data, payloadByHash);
      if (
        !value ||
        typeof value !== "object" ||
        !("body" in value) ||
        !isEncodedRequestBody(value.body)
      )
        continue;
      try {
        const body = JSON.stringify(
          await Dexie.waitFor(expandRequestBody(value.body, (id) => definitions.get(id))),
        );
        expandedRequestBytes += utf8Size(body);
        if (expandedRequestBytes > 256 * 1024 * 1024) throw Error("recording_expansion_budget");
        event.data = { ...value, body };
      } catch (error) {
        event.data = {
          ...value,
          body: {
            $missing: true,
            reason:
              error instanceof Error && error.message === "recording_expansion_budget"
                ? "export_expansion_budget"
                : "recording_input_invalid",
          },
          incomplete: true,
        };
        event.missing = true;
      }
    }
    const truncated = events.some((event) => {
      const data = decodeTrajectoryValue(event.data, payloadByHash);
      return (
        event.missing ||
        hasMissingMarker(data) ||
        (["model.response", "model.failure"].includes(event.type) && modelCaptureIncomplete(data))
      );
    });
    const complete = trace.complete && !active && !truncated && trace.failureReasons.length === 0;
    return {
      manifest: {
        schemaVersion: 1,
        traceId: trace.traceId,
        scope: trace.scope,
        captureMode: trace.captureMode ?? "full",
        origin: trace.rootOrigin || trace.storageOrigin,
        origins: trace.origins,
        conversationId: trace.conversationId,
        title: trace.title,
        startedAt: trace.startedAt,
        updatedAt: trace.updatedAt,
        status: active ? "pending" : complete ? "complete" : "incomplete",
        complete,
        integrity: { complete, failureReasons: trace.failureReasons, truncated },
        coverage: trace.scope === "site" ? "origin-only" : "trace-global",
        partial:
          !complete ||
          (trace.scope === "site" && trace.origins.length > 1) ||
          trace.partialStartRunIds.length > 0,
        taskOutcome: summarizeTaskOutcomes(
          taskOutcomes,
          events.map((event) => event.taskCycleId).filter(Boolean),
        ),
        runCount: trace.runCount,
        bytes: trace.bytes,
      },
      events,
      payloads,
      taskOutcomes,
    };
  }

  async latestRequest(
    conversationId: string,
  ): Promise<{ record: Record<string, unknown>; title: string; messageCount: number }> {
    await this.flush();
    return this.database.transaction(
      "r",
      [
        this.database.trajectoryTraces,
        this.database.trajectoryEvents,
        this.database.trajectoryPayloads,
        this.database.globalState,
        this.database.runs,
        this.database.runEvents,
      ],
      async () => {
        const traces = (await this.database.trajectoryTraces.toArray()).filter(
          (trace) => trace.conversationId === conversationId,
        );
        const ids = new Set(traces.map((trace) => trace.id));
        const requests = (
          await this.database.trajectoryEvents
            .where("traceRecordId")
            .anyOf([...ids])
            .toArray()
        )
          .filter(
            (event) =>
              ids.has(event.traceRecordId) &&
              event.conversationId === conversationId &&
              ["model.http_request", "model.http_request_missing"].includes(event.type),
          )
          .sort(
            (a, b) =>
              (a.recordedOrder ?? a.timestamp) - (b.recordedOrder ?? b.timestamp) ||
              a.sequence - b.sequence ||
              a.id.localeCompare(b.id),
          );
        let latest = requests.at(-1);
        const state = await this.database.globalState.get(
          `trajectory:latest-request:${conversationId}`,
        );
        const watermark =
          state?.value && typeof state.value === "object" && !Array.isArray(state.value)
            ? (state.value as Record<string, unknown>)
            : undefined;
        if (this.watermarkFailures.has(conversationId))
          throw new LatestRequestError("最新实际请求水位保存失败，无法确认最新快照");
        if (!latest)
          throw new LatestRequestError(
            "该会话没有已保存的实际LLM请求，请启用请求记录后运行Agent；旧聊天内容无法还原实际请求",
          );
        const payloadCache = new Map<string, Map<string, string>>();
        const payloadsFor = async (recordId: string) => {
          let found = payloadCache.get(recordId);
          if (!found) {
            const rows = await this.database.trajectoryPayloads
              .where("traceRecordId")
              .equals(recordId)
              .toArray();
            const metadataRows = rows.filter((row) => !/^([mt])_[a-f0-9]{64}$/u.test(row.hash));
            assertPayloadExpansionBudget(metadataRows);
            const decodedRows = await Dexie.waitFor(
              Promise.all(metadataRows.map(unpackTrajectoryPayload)),
            );
            found = new Map(decodedRows.map((row) => [row.hash, row.text]));
            payloadCache.set(recordId, found);
          }
          return found;
        };
        const expectedId = this.latestAttempts.get(conversationId) ?? watermark?.requestId;
        if (typeof expectedId === "string") {
          let matched: TrajectoryEventRecord | undefined;
          for (const candidate of requests.toReversed()) {
            const data = decodeTrajectoryValue(
              candidate.data,
              await payloadsFor(candidate.traceRecordId),
            );
            if (
              data &&
              typeof data === "object" &&
              "requestId" in data &&
              data.requestId === expectedId
            ) {
              matched = candidate;
              break;
            }
          }
          if (!matched)
            throw new LatestRequestError(
              "最新实际LLM请求未被保存，不能回退导出旧请求；请启用请求记录后再次运行Agent",
            );
          latest = matched;
        }
        if (
          latest.type !== "model.http_request" ||
          traces.some(
            (trace) =>
              trace.id === latest.traceRecordId &&
              trace.failureReasons.some(
                (reason) =>
                  !["page_observer_unavailable", "worker_interrupted_recording"].includes(reason),
              ) &&
              (trace.recordingFailedAt ?? trace.updatedAt) >= latest.timestamp,
          ) ||
          this.blockedByFailure(latest.traceRecordId)
        )
          throw new LatestRequestError("最新LLM请求记录失败，不能回退导出旧请求");
        if (latest.missing) throw new LatestRequestError("最新LLM请求记录不完整，不能导出完整快照");
        const value = decodeTrajectoryValue(
          latest.data,
          await payloadsFor(latest.traceRecordId),
        ) as Record<string, unknown>;
        const observedRequestId = this.latestAttempts.get(conversationId);
        if (
          (observedRequestId && observedRequestId !== value.requestId) ||
          (state &&
            (!watermark ||
              typeof watermark.requestId !== "string" ||
              watermark.requestId !== value.requestId))
        )
          throw new LatestRequestError(
            "最新实际LLM请求未被保存，不能回退导出旧请求；请启用请求记录后再次运行Agent",
          );
        const runs = await this.database.runs
          .filter((run) => run.conversationId === conversationId)
          .toArray();
        for (const run of runs) {
          const checkpoints = (
            await this.database.runEvents.where("runId").equals(run.id).toArray()
          ).filter(
            (event) =>
              event.type === "transcript_updated" && event.payload.usage === "request-started",
          );
          const boundaries =
            watermark?.checkpoints && typeof watermark.checkpoints === "object"
              ? (watermark.checkpoints as Record<string, unknown>)
              : {};
          const capturedSequence = boundaries[run.id];
          if (
            checkpoints.some(
              (event) => typeof capturedSequence !== "number" || event.sequence > capturedSequence,
            )
          )
            throw new LatestRequestError("最新模型请求缺少可确认的实际快照，不能回退导出旧请求");
        }
        if (isEncodedRequestBody(value.body)) {
          try {
            const ids = [
              ...new Set([
                ...(value.body.messageIds ?? []),
                ...(value.body.toolsId ? [value.body.toolsId] : []),
              ]),
            ];
            const stored = await this.database.trajectoryPayloads.bulkGet(
              ids.map((id) => `${latest.traceRecordId}:${id}`),
            );
            const rows = stored.filter((row): row is TrajectoryPayloadRecord => row !== undefined);
            assertPayloadExpansionBudget(rows);
            const decoded = await Dexie.waitFor(Promise.all(rows.map(unpackTrajectoryPayload)));
            const definitions = inputDefinitions(
              new Map(decoded.map((row) => [row.hash, row.text])),
            );
            value.body = JSON.stringify(
              await Dexie.waitFor(expandRequestBody(value.body, (id) => definitions.get(id))),
            );
          } catch {
            throw new LatestRequestError("最新LLM请求输入定义缺失或损坏");
          }
        }
        if (typeof value.body !== "string" || value.incomplete === true)
          throw new LatestRequestError("最新LLM请求正文缺失或不完整");
        let body: Record<string, unknown>;
        try {
          body = JSON.parse(value.body);
        } catch {
          throw new LatestRequestError("最新LLM请求正文无法恢复");
        }
        if (!body || typeof body !== "object" || Array.isArray(body))
          throw new LatestRequestError("最新LLM请求正文不是对象");
        const responses = await this.database.trajectoryEvents
          .where("traceRecordId")
          .equals(latest.traceRecordId)
          .toArray();
        const completed = responses
          .filter((event) => event.type === "model.response" && event.runId === latest.runId)
          .sort((a, b) => a.sequence - b.sequence)
          .findLast((event) => {
            const data = decodeTrajectoryValue(
              event.data,
              payloadCache.get(event.traceRecordId) ?? new Map(),
            );
            return (
              data &&
              typeof data === "object" &&
              "requestId" in data &&
              data.requestId === value.requestId
            );
          });
        const response = completed
          ? decodeTrajectoryValue(completed.data, await payloadsFor(completed.traceRecordId))
          : undefined;
        return {
          record: {
            timestamp: new Date(latest.timestamp).toISOString(),
            storageScope: latest.scope,
            traceId: latest.traceId,
            runId: latest.runId,
            requestId: value.requestId,
            logicalRequestId: value.logicalRequestId,
            attempt: value.attempt,
            body,
            ...(response && typeof response === "object" ? { response } : {}),
          },
          title: traces.find((trace) => trace.id === latest.traceRecordId)?.title ?? "conversation",
          messageCount: Array.isArray(body.messages)
            ? body.messages.length
            : Array.isArray(body.contents)
              ? body.contents.length
              : 0,
        };
      },
    );
  }

  async remove(traceRecordId: string): Promise<boolean> {
    await this.flush(traceRecordId);
    const trace = await this.database.trajectoryTraces.get(traceRecordId);
    if (!trace) return false;
    if (trace.activeRuns.some((active) => active.leaseUntil > this.now())) return false;
    await this.database.transaction(
      "rw",
      this.database.trajectoryTraces,
      this.database.trajectoryEvents,
      this.database.trajectoryPayloads,
      async () => {
        await this.database.trajectoryEvents.where("traceRecordId").equals(traceRecordId).delete();
        await this.database.trajectoryPayloads
          .where("traceRecordId")
          .equals(traceRecordId)
          .delete();
        await this.database.trajectoryTraces.delete(traceRecordId);
      },
    );
    return true;
  }

  async flush(traceRecordId?: string): Promise<void> {
    const chains = traceRecordId ? [this.chains.get(traceRecordId)] : [...this.chains.values()];
    await Promise.all([
      ...chains.filter((chain): chain is Promise<void> => chain !== undefined),
      this.watermarkChain,
    ]);
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    for (const timer of this.leaseTimers.values()) clearInterval(timer);
    this.leaseTimers.clear();
    for (const timer of this.finalizationTimers.values()) clearTimeout(timer);
    this.finalizationTimers.clear();
    await this.flush();
  }

  private recordInternal(context: TrajectoryContext, type: string, data: unknown): void {
    this.recordEvent(context, type, data, true);
  }

  private enqueue(context: TrajectoryContext, bytes: number, operation: () => Promise<void>): void {
    const key = context.traceRecordId;
    const pending = (this.pendingByTrace.get(key) ?? 0) + bytes;
    if (pending > MAX_PENDING_PER_TRACE || this.pendingTotal + bytes > MAX_PENDING_TOTAL) {
      this.fail(context, "pending_queue_limit");
      return;
    }
    this.pendingByTrace.set(key, pending);
    this.pendingTotal += bytes;
    const chain = (this.chains.get(key) ?? Promise.resolve())
      .then(operation)
      .catch((error: unknown) =>
        this.fail(
          context,
          error instanceof Error && error.message === "trajectory_storage_limit"
            ? "quota"
            : "storage_write_failed",
        ),
      )
      .finally(() => {
        this.pendingByTrace.set(key, Math.max(0, (this.pendingByTrace.get(key) ?? 0) - bytes));
        this.pendingTotal = Math.max(0, this.pendingTotal - bytes);
      });
    this.chains.set(key, chain);
  }

  private async persistEvent(
    context: TrajectoryContext,
    event: TrajectoryEventRecord,
    payloadRecords: readonly TrajectoryPayloadRecord[],
    packedById: ReadonlyMap<string, TrajectoryPayloadRecord>,
  ): Promise<void> {
    const eventBytes = utf8Size(safeJson(event));
    await this.database.transaction(
      "rw",
      this.database.trajectoryTraces,
      this.database.trajectoryEvents,
      this.database.trajectoryPayloads,
      this.database.globalState,
      async () => {
        const trace = await this.database.trajectoryTraces.get(context.traceRecordId);
        if (!trace) throw new Error("trajectory trace missing");
        if (await this.database.trajectoryEvents.get(event.id)) return;
        const existingPayloads =
          payloadRecords.length > 0
            ? await this.database.trajectoryPayloads.bulkGet(
                payloadRecords.map((payload) => payload.id),
              )
            : [];
        const missingSkippedIds: string[] = [];
        const payloadsToInsert: TrajectoryPayloadRecord[] = [];
        let newPayloadBytes = 0;
        for (let index = 0; index < payloadRecords.length; index++) {
          const previous = existingPayloads[index],
            rawPayload = payloadRecords[index];
          if (!rawPayload) continue;
          if (previous) {
            if (previous.bytes !== rawPayload.bytes) {
              const before = await Dexie.waitFor(unpackTrajectoryPayload(previous));
              if (before.text !== rawPayload.text) throw Error("recording_input_collision");
            }
          } else {
            const packed = packedById.get(rawPayload.id);
            if (!packed) {
              missingSkippedIds.push(rawPayload.id);
            } else {
              payloadsToInsert.push(packed);
              newPayloadBytes += packed.bytes;
            }
          }
        }
        if (missingSkippedIds.length > 0) {
          throw new MissingSkippedPayloadsError(missingSkippedIds);
        }
        const requiredBytes = eventBytes + newPayloadBytes;
        const retentionMs = this.settings.agent.trajectoryRetentionDays * 24 * 60 * 60 * 1000;
        const maxBytes = this.settings.agent.trajectoryMaxMiB * 1024 * 1024;
        const now = this.now();
        const bucket = (
          await this.database.trajectoryTraces.where("scope").equals(context.scope).toArray()
        )
          .filter((item) => item.storageOrigin === context.storageOrigin)
          .sort((left, right) => left.updatedAt - right.updatedAt);
        let bucketBytes = bucket.reduce((sum, item) => sum + item.bytes, 0);
        for (const item of bucket) {
          const active = item.activeRuns.some((run) => run.leaseUntil > now);
          if (active || item.id === context.traceRecordId) continue;
          if (item.updatedAt < now - retentionMs || bucketBytes + requiredBytes > maxBytes) {
            await this.database.trajectoryEvents.where("traceRecordId").equals(item.id).delete();
            await this.database.trajectoryPayloads.where("traceRecordId").equals(item.id).delete();
            await this.database.trajectoryTraces.delete(item.id);
            bucketBytes -= item.bytes;
          }
          if (bucketBytes + requiredBytes <= maxBytes) break;
        }
        if (bucketBytes + requiredBytes > maxBytes) throw new Error("trajectory_storage_limit");
        if (payloadsToInsert.length > 0) {
          await this.database.trajectoryPayloads.bulkPut(payloadsToInsert);
        }
        const counter = await this.database.globalState.get("trajectory:capture-order");
        const order = typeof counter?.value === "number" ? counter.value + 1 : 1;
        event.recordedOrder = order;
        await this.database.globalState.put({
          key: "trajectory:capture-order",
          value: order,
          updatedAt: this.now(),
        });
        await this.database.trajectoryEvents.put(event);
        trace.bytes += eventBytes + newPayloadBytes;
        trace.eventCount += 1;
        trace.updatedAt = event.timestamp;
        trace.origins = [...new Set([...trace.origins, event.origin])];
        trace.activeRuns = trace.activeRuns.map((active) =>
          active.runId === context.runId ? { ...active, leaseUntil: this.now() + 60_000 } : active,
        );
        if (event.missing) {
          trace.complete = false;
          trace.failureReasons = [...new Set([...trace.failureReasons, "truncated_data"])];
        }
        await this.database.trajectoryTraces.put(trace);
      },
    );
  }

  private renewLease(context: TrajectoryContext): void {
    if (!this.contexts.has(context.runId)) return;
    this.enqueue(context, 128, async () => {
      await this.database.trajectoryTraces.update(context.traceRecordId, (trace) => {
        if (!trace) return;
        trace.activeRuns = trace.activeRuns.map((active) =>
          active.runId === context.runId ? { ...active, leaseUntil: this.now() + 60_000 } : active,
        );
        trace.updatedAt = this.now();
      });
    });
  }

  private fail(context: TrajectoryContext, reason: string): void {
    const traceRecordId = context.traceRecordId;
    if (this.haltedTraceIds.has(traceRecordId)) return;
    const now = this.now();
    const previous = this.recordingFailures.get(traceRecordId);
    // Queued writes fail in bursts; counting one attempt per backoff window keeps a single outage
    // from spending the whole retry budget before any retry could have run.
    if (previous && previous.retryAt > now) return;
    const attempts = (previous?.attempts ?? 0) + 1;
    const halted = attempts >= MAX_RECORDING_FAILURES;
    if (halted) this.haltedTraceIds.add(traceRecordId);
    else
      this.recordingFailures.set(traceRecordId, {
        attempts,
        retryAt: now + failureBackoff(attempts),
      });
    for (const [runId, active] of this.contexts) {
      if (active.traceRecordId !== context.traceRecordId) continue;
      this.contexts.delete(runId);
      const closingTimer = this.finalizationTimers.get(runId);
      if (closingTimer) clearTimeout(closingTimer);
      this.finalizationTimers.delete(runId);
      this.closingRuns.delete(runId);
      this.auxiliaryCounts.delete(runId);
      const timer = this.leaseTimers.get(runId);
      if (timer) clearInterval(timer);
      this.leaseTimers.delete(runId);
    }
    this.onFailure?.(context.traceId, reason);
    void this.database.trajectoryTraces.update(traceRecordId, (trace) => {
      if (!trace) return;
      trace.recordingFailedAt = now;
      trace.failureReasons = [
        ...new Set([
          ...trace.failureReasons,
          reason,
          ...(halted ? ["recording_stopped_after_failures"] : []),
        ]),
      ];
      trace.status = "incomplete";
      trace.complete = false;
      trace.updatedAt = now;
    });
  }

  /** True while no event of this trace may be written: parked in backoff, or given up on. */
  private blockedByFailure(traceRecordId: string): boolean {
    if (this.haltedTraceIds.has(traceRecordId)) return true;
    const failure = this.recordingFailures.get(traceRecordId);
    return failure !== undefined && failure.retryAt > this.now();
  }
}

function failureBackoff(attempts: number): number {
  return Math.min(
    RECORDING_FAILURE_BACKOFF_MS * 2 ** (attempts - 1),
    RECORDING_FAILURE_BACKOFF_MAX_MS,
  );
}

function safeJson(value: unknown): string {
  try {
    return JSON.stringify(value);
  } catch {
    return "";
  }
}

function estimateSize(input: unknown, limit: number): number {
  const seen = new WeakSet<object>();
  let total = 0;
  let nodes = 0;
  const visit = (value: unknown): void => {
    if (total >= limit) return;
    if (++nodes > MAX_NODES) {
      total = limit;
      return;
    }
    if (typeof value === "string") {
      total += utf8Size(value);
      return;
    }
    if (value === null || typeof value !== "object") {
      total += 12;
      return;
    }
    if (seen.has(value)) {
      total += 16;
      return;
    }
    seen.add(value);
    if (Array.isArray(value)) {
      for (const child of value) visit(child);
      return;
    }
    try {
      for (const [key, child] of Object.entries(value)) {
        total += utf8Size(key);
        visit(child);
        if (total >= limit) return;
      }
    } catch {
      total += 32;
    }
  };
  visit(input);
  return Math.min(total, limit);
}

function replacePayloadText(value: unknown, payloadByText: Map<string, string>): unknown {
  if (Array.isArray(value)) return value.map((child) => replacePayloadText(child, payloadByText));
  if (!value || typeof value !== "object") return value;
  const record = value as Record<string, unknown>;
  if (Array.isArray(record.$payloadText)) {
    return {
      $chunks: record.$payloadText.map((chunk) => payloadByText.get(String(chunk)) ?? ""),
      encoding: "text",
    };
  }
  return Object.fromEntries(
    Object.entries(record).map(([key, child]) => [key, replacePayloadText(child, payloadByText)]),
  );
}
