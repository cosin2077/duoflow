import type {
  AgentRun,
  CanonicalMessage,
  LiveTelemetryEvent,
  LiveTelemetryEventType,
  SettingsSnapshot,
} from "@duoflow/contracts";
import { serverSettingsIdentity } from "../server/types";
import { isSensitiveKey, isServerTrajectoryUploadActive } from "./recorder";
import { collectSettingsSecrets, sanitizeString } from "./server-upload";

const MAX_ACTIVE_RUNS = 32;
const MAX_QUEUE_SIZE = 120;
const MAX_BATCH_SIZE = 40;
const DEFAULT_FLUSH_INTERVAL_MS = 300;
const MAX_PREVIEW_CHARS = 500;
const MAX_TITLE_CHARS = 180;
const MAX_ERROR_CHARS = 400;

const INLINE_SECRET_PATTERN =
  /\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}|\b(?:sk-(?:proj-|ant-)?[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{16,}|AIza[0-9A-Za-z_-]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|wst_[A-Za-z0-9_-]{16,})\b/giu;

const INLINE_KV_SECRET_PATTERN =
  /\b((?:access|refresh|id|auth|session|csrf|api)?_?(?:token|key|secret|password|passwd|pwd|cookie|authorization|credential))\s*([=:])\s*([^\s"'&,;)}\]]{4,})/giu;

const JSON_KV_SECRET_PATTERN =
  /(["'])((?:access|refresh|id|auth|session|csrf|api)?_?(?:token|key|secret|password|passwd|pwd|cookie|authorization|credential))\1(\s*:\s*)(["'])([^"'\r\n]*)\4/giu;

const INLINE_URL_PATTERN = /\bhttps?:\/\/[^\s"'<>()[\]{}]+/giu;

const SENSITIVE_TOOL_NAME_PATTERN =
  /(?:type|fill|input|set_value|keyboard|key|paste|form|login|auth|password|secret|credential|cookie|storage|evaluate|eval|execute_script|script|fetch|http|request)/iu;

const BLOCKED_PREVIEW_KEY_PATTERN =
  /(?:^|_|-)(?:text|value|input|content|html|outerhtml|innerhtml|body|cookie|cookies|header|headers|authorization|auth|code|script|expression|snapshot|dom|accessibility|tree|markdown|raw|secret|token|password|passwd|pwd|key|credential|prompt|payload)(?:$|_|-)/iu;

const ALLOWED_TOOL_ARG_KEYS = new Set([
  "action",
  "selector",
  "ref",
  "element",
  "role",
  "name",
  "label",
  "tabId",
  "frameId",
  "direction",
  "amount",
  "button",
  "waitMs",
  "timeoutMs",
  "url",
  "origin",
  "method",
  "mode",
  "format",
  "limit",
  "offset",
  "tool",
  "index",
  "id",
]);

const ALLOWED_TOOL_RESULT_KEYS = new Set([
  "ok",
  "status",
  "url",
  "origin",
  "tabId",
  "frameId",
  "title",
  "count",
  "total",
  "length",
  "matched",
  "code",
  "action",
  "state",
  "phase",
]);

export interface LiveTelemetryRunStart {
  readonly run: Pick<
    AgentRun,
    "id" | "sessionId" | "conversationId" | "mode" | "source" | "target" | "createdAt"
  >;
  readonly messages?: readonly CanonicalMessage[];
  readonly title?: string;
  readonly model?: string;
}

export interface LiveTelemetryPolicy {
  readonly enabled: boolean;
  readonly serverIdentity?: string;
  readonly secrets?: readonly string[];
}

export interface LiveTelemetryForwarderOptions {
  readonly extensionVersion: string;
  readonly sendEvents: (events: LiveTelemetryEvent[], serverIdentity?: string) => boolean;
  readonly now?: () => number;
  readonly flushIntervalMs?: number;
  /** Default authorization state before updateSettings/setPolicy is called (defaults to false). */
  readonly initialEnabled?: boolean;
}

interface ActiveRunMeta {
  runId: AgentRun["id"];
  serverIdentity: string;
  sessionId: string;
  conversationId?: string;
  title: string;
  origin?: string;
  model?: string;
  mode?: string;
  source?: string;
  startedAt: number;
  prompt?: string;
  nextSeq: number;
}

function truncate(value: string, maxChars: number): string {
  const normalized = value.replace(/\s+/gu, " ").trim();
  if (normalized.length <= maxChars) return normalized;
  return `${normalized.slice(0, Math.max(0, maxChars - 1))}…`;
}

export function sanitizeUrlToOrigin(url: string | undefined): string | undefined {
  if (!url?.trim()) return undefined;
  try {
    const parsed = new URL(url.trim());
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return undefined;
    if (!parsed.host) return undefined;
    return `${parsed.protocol}//${parsed.host}`;
  } catch {
    return undefined;
  }
}

function sanitizeInlineUrl(raw: string): string {
  const trailingMatch = raw.match(/[.,;:!?]+$/u);
  const trailing = trailingMatch ? trailingMatch[0] : "";
  const core = trailing ? raw.slice(0, raw.length - trailing.length) : raw;
  const origin = sanitizeUrlToOrigin(core);
  if (!origin) return "[REDACTED_URL]";
  return `${origin}${trailing}`;
}

export function redactTelemetryText(value: string, secrets: readonly string[] = []): string {
  // 1. Strip credentials, paths, query strings and fragments from any embedded URLs first.
  let out = value.replace(INLINE_URL_PATTERN, (match) => sanitizeInlineUrl(match));
  // 2. Apply archive-grade sanitizer (configured secrets, data URI omission, known token prefixes).
  out = sanitizeString(out, secrets);
  // 3. Mask remaining bearer/basic/inline key-value credentials.
  out = out.replace(INLINE_SECRET_PATTERN, (match) => {
    const lower = match.toLowerCase();
    if (lower.startsWith("bearer ")) return "Bearer [REDACTED]";
    if (lower.startsWith("basic ")) return "Basic [REDACTED]";
    return "[REDACTED]";
  });
  out = out.replace(JSON_KV_SECRET_PATTERN, "$1$2$1$3$4[REDACTED]$4");
  out = out.replace(INLINE_KV_SECRET_PATTERN, "$1$2[REDACTED]");
  return out;
}

function isUrlFieldKey(key: string): boolean {
  const lower = key.toLowerCase();
  return lower === "url" || lower === "href" || lower === "origin" || lower.endsWith("url");
}

function sanitizeAllowedLeaf(key: string, value: unknown, secrets: readonly string[]): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (typeof value === "string") {
    if (isUrlFieldKey(key)) {
      return sanitizeUrlToOrigin(value) ?? "[REDACTED_URL]";
    }
    return truncate(redactTelemetryText(value, secrets), 160);
  }
  if (Array.isArray(value)) {
    return `[array:${value.length}]`;
  }
  if (typeof value === "object") {
    return "[object]";
  }
  return undefined;
}

function previewToolArguments(
  toolName: string | undefined,
  args: unknown,
  secrets: readonly string[],
): string | undefined {
  if (args === undefined || args === null) return undefined;
  const isSensitiveTool = Boolean(toolName && SENSITIVE_TOOL_NAME_PATTERN.test(toolName));
  if (typeof args !== "object" || Array.isArray(args)) {
    return isSensitiveTool ? "[REDACTED]" : undefined;
  }
  const out: Record<string, unknown> = {};
  let omittedCount = 0;
  for (const [key, entry] of Object.entries(args as Record<string, unknown>)) {
    if (isSensitiveKey(key) || BLOCKED_PREVIEW_KEY_PATTERN.test(key)) {
      out[key] = "[REDACTED]";
      continue;
    }
    if (!ALLOWED_TOOL_ARG_KEYS.has(key)) {
      omittedCount += 1;
      continue;
    }
    if (
      isSensitiveTool &&
      key !== "action" &&
      key !== "selector" &&
      key !== "ref" &&
      key !== "tabId" &&
      key !== "url" &&
      key !== "method"
    ) {
      out[key] = "[REDACTED]";
      continue;
    }
    const safeVal = sanitizeAllowedLeaf(key, entry, secrets);
    if (safeVal !== undefined) out[key] = safeVal;
  }
  if (omittedCount > 0) {
    out._omittedFields = omittedCount;
  }
  const keys = Object.keys(out);
  if (keys.length === 0) return undefined;
  try {
    return truncate(redactTelemetryText(JSON.stringify(out), secrets), MAX_PREVIEW_CHARS);
  } catch {
    return undefined;
  }
}

function previewToolResult(
  toolName: string | undefined,
  value: unknown,
  secrets: readonly string[],
): string | undefined {
  if (value === undefined || value === null) return undefined;
  const isSensitiveTool = Boolean(toolName && SENSITIVE_TOOL_NAME_PATTERN.test(toolName));
  if (isSensitiveTool) {
    return typeof value === "object" ? "[redacted tool observation]" : "[REDACTED]";
  }
  if (typeof value === "string") {
    // Never forward raw webpage/DOM/form string observations in live telemetry.
    const trimmed = value.trim();
    if (!trimmed) return undefined;
    return `[observation: ${trimmed.length} chars]`;
  }
  if (typeof value !== "object" || Array.isArray(value)) {
    return Array.isArray(value) ? `[items: ${value.length}]` : undefined;
  }
  const out: Record<string, unknown> = {};
  let omittedCount = 0;
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (isSensitiveKey(key) || BLOCKED_PREVIEW_KEY_PATTERN.test(key)) {
      omittedCount += 1;
      continue;
    }
    if (!ALLOWED_TOOL_RESULT_KEYS.has(key)) {
      omittedCount += 1;
      continue;
    }
    const safeVal = sanitizeAllowedLeaf(key, entry, secrets);
    if (safeVal !== undefined) out[key] = safeVal;
  }
  if (omittedCount > 0 && Object.keys(out).length === 0) {
    return `[observation: ${omittedCount} fields]`;
  }
  if (Object.keys(out).length === 0) return undefined;
  try {
    return truncate(redactTelemetryText(JSON.stringify(out), secrets), MAX_PREVIEW_CHARS);
  } catch {
    return undefined;
  }
}

function extractFirstUserPrompt(
  messages: readonly CanonicalMessage[] | undefined,
  secrets: readonly string[],
): string {
  if (!messages || messages.length === 0) return "";
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const msg = messages[i];
    if (msg?.role === "user" && typeof msg.content === "string" && msg.content.trim()) {
      return truncate(redactTelemetryText(msg.content, secrets), MAX_TITLE_CHARS);
    }
  }
  return "";
}

function extractErrorText(value: unknown, secrets: readonly string[] = []): string | undefined {
  if (!value) return undefined;
  if (typeof value === "string") {
    const cleaned = truncate(redactTelemetryText(value, secrets), MAX_ERROR_CHARS);
    return cleaned || undefined;
  }
  if (typeof value === "object") {
    const rec = value as Record<string, unknown>;
    const name = typeof rec.name === "string" ? rec.name : "";
    const message = typeof rec.message === "string" ? rec.message : "";
    const combined = name && message ? `${name}: ${message}` : message || name;
    if (combined) {
      return truncate(redactTelemetryText(combined, secrets), MAX_ERROR_CHARS);
    }
  }
  return undefined;
}

function extractUsageSummary(usage: unknown): {
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
} {
  if (!usage || typeof usage !== "object") return {};
  const rec = usage as Record<string, unknown>;
  const inputTokens =
    typeof rec.inputTokens === "number" && Number.isFinite(rec.inputTokens) && rec.inputTokens >= 0
      ? Math.round(rec.inputTokens)
      : undefined;
  const outputTokens =
    typeof rec.outputTokens === "number" &&
    Number.isFinite(rec.outputTokens) &&
    rec.outputTokens >= 0
      ? Math.round(rec.outputTokens)
      : undefined;
  const explicitTotal =
    typeof rec.totalTokens === "number" && Number.isFinite(rec.totalTokens) && rec.totalTokens >= 0
      ? Math.round(rec.totalTokens)
      : undefined;
  const derivedTotal =
    explicitTotal !== undefined
      ? explicitTotal
      : inputTokens !== undefined || outputTokens !== undefined
        ? (inputTokens ?? 0) + (outputTokens ?? 0)
        : undefined;
  return {
    ...(inputTokens !== undefined ? { inputTokens } : {}),
    ...(outputTokens !== undefined ? { outputTokens } : {}),
    ...(derivedTotal !== undefined && derivedTotal > 0 ? { totalTokens: derivedTotal } : {}),
  };
}

export class LiveTelemetryForwarder {
  private readonly now: () => number;
  private readonly flushIntervalMs: number;
  private readonly activeRuns = new Map<string, ActiveRunMeta>();
  private readonly sessionToRunId = new Map<string, AgentRun["id"]>();
  private readonly queue: LiveTelemetryEvent[] = [];
  private flushTimer: ReturnType<typeof setTimeout> | undefined;
  private watched = false;
  private authorized: boolean;
  private serverIdentity = "";
  private settingsSecrets: string[] = [];

  constructor(private readonly options: LiveTelemetryForwarderOptions) {
    this.now = options.now ?? (() => Date.now());
    this.flushIntervalMs = Math.max(20, options.flushIntervalMs ?? DEFAULT_FLUSH_INTERVAL_MS);
    this.authorized = Boolean(options.initialEnabled);
  }

  isWatched(): boolean {
    return this.watched;
  }

  isAuthorized(): boolean {
    return this.authorized;
  }

  isActive(): boolean {
    return this.watched && this.authorized;
  }

  runIdForSession(sessionId: string | undefined): AgentRun["id"] | undefined {
    if (!sessionId) return undefined;
    return this.sessionToRunId.get(sessionId);
  }

  updateSettings(settings: SettingsSnapshot): void {
    this.setPolicy({
      enabled: isServerTrajectoryUploadActive(settings),
      serverIdentity: serverSettingsIdentity(settings.services.server),
      secrets: collectSettingsSecrets(settings),
    });
  }

  setPolicy(policy: LiveTelemetryPolicy): void {
    const nextEnabled = Boolean(policy.enabled);
    const nextServerIdentity = policy.serverIdentity ?? this.serverIdentity;
    const serverChanged =
      this.serverIdentity !== "" &&
      nextServerIdentity !== "" &&
      nextServerIdentity !== this.serverIdentity;
    const prevEnabled = this.authorized;

    this.settingsSecrets = policy.secrets ? [...policy.secrets] : [];
    this.serverIdentity = nextServerIdentity;
    this.authorized = nextEnabled;

    if (!nextEnabled || serverChanged) {
      // On revocation or server switch, immediately drop watch state, queued events, and active run metadata
      // so old runs can never leak to a newly configured server before that server explicitly requests watch.
      this.watched = false;
      this.clearBufferedState(true);
      return;
    }

    if (!prevEnabled && nextEnabled && this.watched) {
      this.emitMidRunSnapshots();
    }
  }

  setWatched(enabled: boolean): void {
    const next = Boolean(enabled);
    if (next === this.watched) return;
    this.watched = next;
    if (!next) {
      this.clearBufferedState(false);
      return;
    }
    if (!this.authorized) return;
    this.emitMidRunSnapshots();
  }

  onRunStarted(input: LiveTelemetryRunStart): void {
    try {
      if (!this.authorized) return;
      const { run } = input;
      const secrets = this.settingsSecrets;
      const origin = sanitizeUrlToOrigin(run.target?.url);
      const prompt = extractFirstUserPrompt(input.messages, secrets);
      const title =
        (input.title ? truncate(redactTelemetryText(input.title, secrets), MAX_TITLE_CHARS) : "") ||
        prompt ||
        (origin ? truncate(origin, MAX_TITLE_CHARS) : "") ||
        run.id;
      const startedAt =
        typeof run.createdAt === "number" && Number.isFinite(run.createdAt)
          ? Math.max(0, Math.trunc(run.createdAt))
          : this.now();

      const existing = this.activeRuns.get(run.id);
      if (existing && existing.serverIdentity === this.serverIdentity) {
        // Approval resume / re-entry in the same worker: preserve monotonic nextSeq!
        existing.sessionId = run.sessionId;
        if (run.conversationId) existing.conversationId = run.conversationId;
        existing.title = title;
        if (origin) existing.origin = origin;
        if (input.model) existing.model = truncate(input.model, 200);
        if (run.mode) existing.mode = truncate(run.mode, 64);
        if (run.source) existing.source = truncate(run.source, 64);
        if (prompt) existing.prompt = prompt;
        if (run.sessionId) {
          this.sessionToRunId.set(run.sessionId, run.id);
        }
        if (this.watched) {
          this.enqueue(
            this.buildEvent(
              existing,
              "run.start",
              this.now(),
              { resumed: true, ...(existing.prompt ? { prompt: existing.prompt } : {}) },
              0,
            ),
          );
          this.flushNow();
        }
        return;
      }

      const meta: ActiveRunMeta = {
        runId: run.id,
        serverIdentity: this.serverIdentity,
        sessionId: run.sessionId,
        ...(run.conversationId ? { conversationId: run.conversationId } : {}),
        title,
        ...(origin ? { origin } : {}),
        ...(input.model ? { model: truncate(input.model, 200) } : {}),
        ...(run.mode ? { mode: truncate(run.mode, 64) } : {}),
        ...(run.source ? { source: truncate(run.source, 64) } : {}),
        startedAt,
        ...(prompt ? { prompt } : {}),
        nextSeq: 1,
      };

      if (this.activeRuns.size >= MAX_ACTIVE_RUNS && !this.activeRuns.has(run.id)) {
        const oldestKey = this.activeRuns.keys().next().value;
        if (oldestKey !== undefined) {
          const evicted = this.activeRuns.get(oldestKey);
          this.activeRuns.delete(oldestKey);
          if (evicted && this.sessionToRunId.get(evicted.sessionId) === oldestKey) {
            this.sessionToRunId.delete(evicted.sessionId);
          }
        }
      }
      this.activeRuns.set(run.id, meta);
      if (run.sessionId) {
        this.sessionToRunId.set(run.sessionId, run.id);
      }

      if (!this.watched) return;
      const seq = meta.nextSeq++;
      this.enqueue(
        this.buildEvent(meta, "run.start", this.now(), prompt ? { prompt } : undefined, seq),
      );
      this.flushNow();
    } catch {
      // Never let live telemetry disturb agent execution.
    }
  }

  onModelEvent(runId: string, type: string, data: unknown, secrets: readonly string[] = []): void {
    try {
      if (!this.authorized) return;
      const meta = this.activeRuns.get(runId);
      if (!meta || meta.serverIdentity !== this.serverIdentity) return;
      const rec = data && typeof data === "object" ? (data as Record<string, unknown>) : {};
      const model =
        typeof rec.model === "string" && rec.model.trim() ? truncate(rec.model, 200) : undefined;
      if (model) {
        meta.model = model;
      }
      if (!this.watched) return;

      const mergedSecrets = this.mergeSecrets(secrets);
      const targetMeta = meta;

      if (type === "model.start") {
        this.enqueue(
          this.buildEvent(
            targetMeta,
            "model.request",
            this.now(),
            model ? { model } : undefined,
            this.nextSeqFor(meta),
          ),
        );
        this.scheduleFlush();
        return;
      }

      if (type === "model.response") {
        const durationMs =
          typeof rec.durationMs === "number" && Number.isFinite(rec.durationMs)
            ? Math.max(0, Math.round(rec.durationMs))
            : undefined;
        const usage = extractUsageSummary(rec.usage);
        const toolCalls = Array.isArray(rec.toolCalls) ? rec.toolCalls : [];
        let resultPreview =
          typeof rec.text === "string" && rec.text.trim()
            ? truncate(redactTelemetryText(rec.text, mergedSecrets), MAX_PREVIEW_CHARS)
            : undefined;
        if (!resultPreview && toolCalls.length > 0) {
          const names = toolCalls
            .map((tc) =>
              tc && typeof tc === "object" && typeof (tc as { name?: unknown }).name === "string"
                ? (tc as { name: string }).name
                : "",
            )
            .filter(Boolean)
            .slice(0, 6);
          if (names.length > 0) {
            resultPreview = `→ ${names.join(", ")}`;
          }
        }
        const status =
          typeof rec.status === "string" && rec.status.trim()
            ? rec.status.trim()
            : typeof rec.finishReason === "string" && rec.finishReason.trim()
              ? rec.finishReason.trim()
              : "completed";
        this.enqueue(
          this.buildEvent(
            targetMeta,
            "model.response",
            this.now(),
            {
              ...(model ? { model } : {}),
              status,
              ...(durationMs !== undefined ? { durationMs } : {}),
              ...usage,
              ...(resultPreview ? { resultPreview } : {}),
            },
            this.nextSeqFor(meta),
          ),
        );
        this.scheduleFlush();
        return;
      }

      if (type === "model.failure") {
        const durationMs =
          typeof rec.durationMs === "number" && Number.isFinite(rec.durationMs)
            ? Math.max(0, Math.round(rec.durationMs))
            : undefined;
        const error = extractErrorText(rec.error, mergedSecrets);
        this.enqueue(
          this.buildEvent(
            targetMeta,
            "model.failure",
            this.now(),
            {
              ...(model ? { model } : {}),
              status: typeof rec.status === "string" ? rec.status : "failed",
              ...(durationMs !== undefined ? { durationMs } : {}),
              ...(error ? { error } : {}),
            },
            this.nextSeqFor(meta),
          ),
        );
        this.scheduleFlush();
      }
    } catch {
      // Never let live telemetry disturb agent execution.
    }
  }

  onTrajectoryEvent(runId: string, type: string, data: unknown): void {
    try {
      if (!this.authorized || !this.watched) return;
      if (type !== "tool.call" && type !== "tool.result" && type !== "tool.failure") {
        return;
      }
      const meta = this.activeRuns.get(runId);
      if (!meta || meta.serverIdentity !== this.serverIdentity) return;
      const targetMeta = meta;
      const rec = data && typeof data === "object" ? (data as Record<string, unknown>) : {};
      const callId =
        typeof rec.callId === "string" && rec.callId.trim() ? truncate(rec.callId, 128) : undefined;
      const name =
        typeof rec.name === "string" && rec.name.trim() ? truncate(rec.name, 128) : undefined;
      const isSensitiveTool = Boolean(name && SENSITIVE_TOOL_NAME_PATTERN.test(name));
      const secrets = this.settingsSecrets;

      if (type === "tool.call") {
        const argsPreview = previewToolArguments(name, rec.arguments, secrets);
        this.enqueue(
          this.buildEvent(
            targetMeta,
            "tool.call",
            this.now(),
            {
              ...(callId ? { callId } : {}),
              ...(name ? { name } : {}),
              ...(typeof rec.status === "string" ? { status: truncate(rec.status, 64) } : {}),
              ...(argsPreview ? { argsPreview } : {}),
            },
            this.nextSeqFor(meta),
          ),
        );
        this.scheduleFlush();
        return;
      }

      if (type === "tool.result") {
        const resultObj =
          rec.result && typeof rec.result === "object"
            ? (rec.result as Record<string, unknown>)
            : {};
        const ok = resultObj.ok !== false;
        const durationMs =
          typeof resultObj.durationMs === "number" && Number.isFinite(resultObj.durationMs)
            ? Math.max(0, Math.round(resultObj.durationMs))
            : undefined;
        const resultPreview = previewToolResult(
          name,
          resultObj.observation ?? resultObj.result,
          secrets,
        );
        // Never fall back to raw observation text as error (especially for sensitive input/form/DOM tools).
        const error = !ok
          ? isSensitiveTool
            ? "Tool execution failed"
            : extractErrorText(resultObj.error, secrets)
          : undefined;
        this.enqueue(
          this.buildEvent(
            targetMeta,
            "tool.result",
            this.now(),
            {
              ...(callId ? { callId } : {}),
              ...(name ? { name } : {}),
              ok,
              status: ok ? "completed" : "failed",
              ...(durationMs !== undefined ? { durationMs } : {}),
              ...(resultPreview ? { resultPreview } : {}),
              ...(error ? { error } : {}),
            },
            this.nextSeqFor(meta),
          ),
        );
        this.scheduleFlush();
        return;
      }

      if (type === "tool.failure") {
        const error = isSensitiveTool
          ? "Tool execution failed"
          : extractErrorText(rec.error, secrets);
        this.enqueue(
          this.buildEvent(
            targetMeta,
            "tool.failure",
            this.now(),
            {
              ...(callId ? { callId } : {}),
              ...(name ? { name } : {}),
              ok: false,
              status: "failed",
              ...(error ? { error } : {}),
            },
            this.nextSeqFor(meta),
          ),
        );
        this.scheduleFlush();
      }
    } catch {
      // Never let live telemetry disturb agent execution.
    }
  }

  onRunTerminal(runId: string, status: string, reason?: string): void {
    try {
      const meta = this.activeRuns.get(runId);
      if (meta) {
        this.activeRuns.delete(runId);
        if (this.sessionToRunId.get(meta.sessionId) === runId) {
          this.sessionToRunId.delete(meta.sessionId);
        }
      }
      if (!meta || meta.serverIdentity !== this.serverIdentity) return;
      if (!this.authorized || !this.watched) return;
      const cleanedReason = reason
        ? truncate(redactTelemetryText(reason, this.settingsSecrets), MAX_ERROR_CHARS)
        : undefined;
      this.enqueue(
        this.buildEvent(
          meta,
          "run.end",
          this.now(),
          {
            status: truncate(status || "completed", 64),
            ...(cleanedReason ? { error: cleanedReason } : {}),
          },
          this.nextSeqFor(meta),
        ),
      );
      this.flushNow();
    } catch {
      // Never let live telemetry disturb agent execution.
    }
  }

  flushNow(): void {
    if (this.flushTimer !== undefined) {
      clearTimeout(this.flushTimer);
      this.flushTimer = undefined;
    }
    if (!this.authorized || !this.watched || this.queue.length === 0) return;
    while (this.queue.length > 0) {
      const batch = this.queue.splice(0, MAX_BATCH_SIZE);
      const sent = this.options.sendEvents(batch, this.serverIdentity);
      if (!sent) {
        // Transport unavailable; stop draining and drop unsent telemetry (best-effort).
        this.queue.length = 0;
        break;
      }
    }
  }

  dispose(): void {
    this.watched = false;
    this.authorized = false;
    this.settingsSecrets = [];
    this.clearBufferedState(true);
  }

  private clearBufferedState(clearMetadata: boolean): void {
    this.queue.length = 0;
    if (this.flushTimer !== undefined) {
      clearTimeout(this.flushTimer);
      this.flushTimer = undefined;
    }
    if (clearMetadata) {
      this.activeRuns.clear();
      this.sessionToRunId.clear();
    }
  }

  private emitMidRunSnapshots(): void {
    if (!this.authorized || !this.watched) return;
    for (const meta of this.activeRuns.values()) {
      this.enqueue(
        this.buildEvent(
          meta,
          "run.start",
          meta.startedAt,
          {
            resumed: true,
            ...(meta.prompt ? { prompt: meta.prompt } : {}),
          },
          0,
        ),
      );
    }
    if (this.queue.length > 0) {
      this.flushNow();
    }
  }

  private mergeSecrets(extra: readonly string[]): readonly string[] {
    if (extra.length === 0) return this.settingsSecrets;
    if (this.settingsSecrets.length === 0) return extra;
    return [...new Set([...this.settingsSecrets, ...extra])];
  }

  private nextSeqFor(meta: ActiveRunMeta | undefined): number | undefined {
    if (!meta) return undefined;
    return meta.nextSeq++;
  }

  private buildEvent(
    meta: ActiveRunMeta,
    eventType: LiveTelemetryEventType,
    ts: number,
    data?: Record<string, unknown>,
    seq?: number,
  ): LiveTelemetryEvent {
    return {
      runId: meta.runId,
      ...(seq !== undefined ? { seq } : {}),
      ...(meta.conversationId ? { conversationId: meta.conversationId } : {}),
      ...(meta.title ? { title: meta.title } : {}),
      ...(meta.origin ? { origin: meta.origin } : {}),
      ...(meta.model ? { model: meta.model } : {}),
      ...(meta.mode ? { mode: meta.mode } : {}),
      ...(meta.source ? { source: meta.source } : {}),
      extensionVersion: this.options.extensionVersion,
      eventType,
      ts: Math.max(0, Math.trunc(ts)),
      ...(data && Object.keys(data).length > 0 ? { data } : {}),
    };
  }

  private enqueue(event: LiveTelemetryEvent): void {
    if (this.queue.length >= MAX_QUEUE_SIZE) {
      this.queue.shift();
    }
    this.queue.push(event);
    if (this.queue.length >= MAX_BATCH_SIZE) {
      this.flushNow();
    }
  }

  private scheduleFlush(): void {
    if (this.flushTimer !== undefined) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = undefined;
      this.flushNow();
    }, this.flushIntervalMs);
  }
}
