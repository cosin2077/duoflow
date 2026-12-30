import type {
  AgentRun,
  CanonicalMessage,
  LiveTelemetryEvent,
  LiveTelemetryEventType,
} from "@duoflow/contracts";
import { isSensitiveKey } from "./recorder";

const MAX_ACTIVE_RUNS = 32;
const MAX_QUEUE_SIZE = 120;
const MAX_BATCH_SIZE = 40;
const DEFAULT_FLUSH_INTERVAL_MS = 300;
const MAX_PREVIEW_CHARS = 500;
const MAX_TITLE_CHARS = 180;
const MAX_ERROR_CHARS = 400;

const INLINE_SECRET_PATTERN =
  /\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}|\b(?:sk-[A-Za-z0-9_-]{12,}|gh[po]_[A-Za-z0-9]{16,}|AIza[0-9A-Za-z_-]{20,}|xox[bp]-[A-Za-z0-9-]{16,}|wst_[A-Za-z0-9_-]{16,})/giu;

export interface LiveTelemetryRunStart {
  readonly run: Pick<
    AgentRun,
    "id" | "sessionId" | "conversationId" | "mode" | "source" | "target" | "createdAt"
  >;
  readonly messages?: readonly CanonicalMessage[];
  readonly title?: string;
  readonly model?: string;
}

export interface LiveTelemetryForwarderOptions {
  readonly extensionVersion: string;
  readonly sendEvents: (events: LiveTelemetryEvent[]) => boolean;
  readonly now?: () => number;
  readonly flushIntervalMs?: number;
}

interface ActiveRunMeta {
  runId: AgentRun["id"];
  sessionId: string;
  conversationId?: string;
  title: string;
  origin?: string;
  siteUrl?: string;
  model?: string;
  mode?: string;
  source?: string;
  startedAt: number;
  prompt?: string;
}

function truncate(value: string, maxChars: number): string {
  const normalized = value.replace(/\s+/gu, " ").trim();
  if (normalized.length <= maxChars) return normalized;
  return `${normalized.slice(0, Math.max(0, maxChars - 1))}…`;
}

export function redactTelemetryText(value: string, secrets: readonly string[] = []): string {
  let out = value.replace(INLINE_SECRET_PATTERN, (match) => {
    const lower = match.toLowerCase();
    if (lower.startsWith("bearer ")) return "Bearer [REDACTED]";
    if (lower.startsWith("basic ")) return "Basic [REDACTED]";
    return "[REDACTED]";
  });
  for (const secret of secrets) {
    if (secret && secret.length >= 6 && out.includes(secret)) {
      out = out.split(secret).join("[REDACTED]");
    }
  }
  return out;
}

function redactStructuredValue(value: unknown, secrets: readonly string[], depth = 0): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === "string") {
    return truncate(redactTelemetryText(value, secrets), MAX_PREVIEW_CHARS);
  }
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (depth >= 4) return "[…]";
  if (Array.isArray(value)) {
    return value.slice(0, 12).map((item) => redactStructuredValue(item, secrets, depth + 1));
  }
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    let count = 0;
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      if (count >= 16) {
        out._truncated = true;
        break;
      }
      if (isSensitiveKey(key)) {
        out[key] = "[REDACTED]";
      } else {
        out[key] = redactStructuredValue(entry, secrets, depth + 1);
      }
      count += 1;
    }
    return out;
  }
  return String(value);
}

function previewStructured(
  value: unknown,
  secrets: readonly string[] = [],
  maxChars = MAX_PREVIEW_CHARS,
): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value === "string") {
    const cleaned = truncate(redactTelemetryText(value, secrets), maxChars);
    return cleaned || undefined;
  }
  try {
    const redacted = redactStructuredValue(value, secrets);
    const json = JSON.stringify(redacted);
    if (!json || json === "{}" || json === "[]") return undefined;
    return truncate(redactTelemetryText(json, secrets), maxChars);
  } catch {
    return undefined;
  }
}

function extractFirstUserPrompt(messages: readonly CanonicalMessage[] | undefined): string {
  if (!messages || messages.length === 0) return "";
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const msg = messages[i];
    if (msg?.role === "user" && typeof msg.content === "string" && msg.content.trim()) {
      return truncate(redactTelemetryText(msg.content), MAX_TITLE_CHARS);
    }
  }
  return "";
}

function extractOrigin(url: string | undefined): string | undefined {
  if (!url) return undefined;
  try {
    const parsed = new URL(url);
    return parsed.origin && parsed.origin !== "null" ? parsed.origin : undefined;
  } catch {
    return undefined;
  }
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
  return previewStructured(value, secrets, MAX_ERROR_CHARS);
}

function extractUsageTokens(usage: unknown): number | undefined {
  if (!usage || typeof usage !== "object") return undefined;
  const rec = usage as Record<string, unknown>;
  if (
    typeof rec.totalTokens === "number" &&
    Number.isFinite(rec.totalTokens) &&
    rec.totalTokens >= 0
  ) {
    return Math.round(rec.totalTokens);
  }
  const input =
    typeof rec.inputTokens === "number" && Number.isFinite(rec.inputTokens) ? rec.inputTokens : 0;
  const output =
    typeof rec.outputTokens === "number" && Number.isFinite(rec.outputTokens)
      ? rec.outputTokens
      : 0;
  const sum = input + output;
  return sum > 0 ? Math.round(sum) : undefined;
}

export class LiveTelemetryForwarder {
  private readonly now: () => number;
  private readonly flushIntervalMs: number;
  private readonly activeRuns = new Map<string, ActiveRunMeta>();
  private readonly sessionToRunId = new Map<string, AgentRun["id"]>();
  private readonly queue: LiveTelemetryEvent[] = [];
  private flushTimer: ReturnType<typeof setTimeout> | undefined;
  private watched = false;

  constructor(private readonly options: LiveTelemetryForwarderOptions) {
    this.now = options.now ?? (() => Date.now());
    this.flushIntervalMs = Math.max(20, options.flushIntervalMs ?? DEFAULT_FLUSH_INTERVAL_MS);
  }

  isWatched(): boolean {
    return this.watched;
  }

  runIdForSession(sessionId: string | undefined): AgentRun["id"] | undefined {
    if (!sessionId) return undefined;
    return this.sessionToRunId.get(sessionId);
  }

  setWatched(enabled: boolean): void {
    const next = Boolean(enabled);
    if (next === this.watched) return;
    this.watched = next;
    if (!next) {
      this.queue.length = 0;
      if (this.flushTimer !== undefined) {
        clearTimeout(this.flushTimer);
        this.flushTimer = undefined;
      }
      return;
    }
    for (const meta of this.activeRuns.values()) {
      this.enqueue(
        this.buildEvent(
          meta,
          "run.start",
          meta.startedAt,
          meta.prompt ? { prompt: meta.prompt } : undefined,
        ),
      );
    }
    if (this.queue.length > 0) {
      this.flushNow();
    }
  }

  onRunStarted(input: LiveTelemetryRunStart): void {
    try {
      const { run } = input;
      const siteUrl = run.target?.url
        ? truncate(redactTelemetryText(run.target.url), 1000)
        : undefined;
      const origin = extractOrigin(run.target?.url);
      const prompt = extractFirstUserPrompt(input.messages);
      const title =
        (input.title ? truncate(redactTelemetryText(input.title), MAX_TITLE_CHARS) : "") ||
        prompt ||
        (origin ? truncate(origin, MAX_TITLE_CHARS) : "") ||
        run.id;
      const startedAt =
        typeof run.createdAt === "number" && Number.isFinite(run.createdAt)
          ? Math.max(0, Math.trunc(run.createdAt))
          : this.now();

      const meta: ActiveRunMeta = {
        runId: run.id,
        sessionId: run.sessionId,
        ...(run.conversationId ? { conversationId: run.conversationId } : {}),
        title,
        ...(origin ? { origin } : {}),
        ...(siteUrl ? { siteUrl } : {}),
        ...(input.model ? { model: truncate(input.model, 200) } : {}),
        ...(run.mode ? { mode: truncate(run.mode, 64) } : {}),
        ...(run.source ? { source: truncate(run.source, 64) } : {}),
        startedAt,
        ...(prompt ? { prompt } : {}),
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
      this.enqueue(this.buildEvent(meta, "run.start", this.now(), prompt ? { prompt } : undefined));
      this.flushNow();
    } catch {
      // Never let live telemetry disturb agent execution.
    }
  }

  onModelEvent(runId: string, type: string, data: unknown, secrets: readonly string[] = []): void {
    try {
      const rec = data && typeof data === "object" ? (data as Record<string, unknown>) : {};
      const model =
        typeof rec.model === "string" && rec.model.trim() ? truncate(rec.model, 200) : undefined;
      const meta = this.activeRuns.get(runId);
      if (meta && model) {
        meta.model = model;
      }
      if (!this.watched) return;

      if (type === "model.start") {
        this.enqueue(
          this.buildEvent(
            meta ?? this.fallbackMeta(runId, model),
            "model.request",
            this.now(),
            model ? { model } : undefined,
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
        const tokens = extractUsageTokens(rec.usage);
        const toolCalls = Array.isArray(rec.toolCalls) ? rec.toolCalls : [];
        let resultPreview =
          typeof rec.text === "string" && rec.text.trim()
            ? truncate(redactTelemetryText(rec.text, secrets), MAX_PREVIEW_CHARS)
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
          this.buildEvent(meta ?? this.fallbackMeta(runId, model), "model.response", this.now(), {
            ...(model ? { model } : {}),
            status,
            ...(durationMs !== undefined ? { durationMs } : {}),
            ...(tokens !== undefined ? { tokens } : {}),
            ...(resultPreview ? { resultPreview } : {}),
          }),
        );
        this.scheduleFlush();
        return;
      }

      if (type === "model.failure") {
        const durationMs =
          typeof rec.durationMs === "number" && Number.isFinite(rec.durationMs)
            ? Math.max(0, Math.round(rec.durationMs))
            : undefined;
        const error = extractErrorText(rec.error, secrets);
        this.enqueue(
          this.buildEvent(meta ?? this.fallbackMeta(runId, model), "model.failure", this.now(), {
            ...(model ? { model } : {}),
            status: typeof rec.status === "string" ? rec.status : "failed",
            ...(durationMs !== undefined ? { durationMs } : {}),
            ...(error ? { error } : {}),
          }),
        );
        this.scheduleFlush();
      }
    } catch {
      // Never let live telemetry disturb agent execution.
    }
  }

  onTrajectoryEvent(runId: string, type: string, data: unknown): void {
    try {
      if (!this.watched) return;
      if (type !== "tool.call" && type !== "tool.result" && type !== "tool.failure") {
        return;
      }
      const meta = this.activeRuns.get(runId) ?? this.fallbackMeta(runId);
      const rec = data && typeof data === "object" ? (data as Record<string, unknown>) : {};
      const callId =
        typeof rec.callId === "string" && rec.callId.trim() ? truncate(rec.callId, 128) : undefined;
      const name =
        typeof rec.name === "string" && rec.name.trim() ? truncate(rec.name, 128) : undefined;

      if (type === "tool.call") {
        const argsPreview = previewStructured(rec.arguments);
        this.enqueue(
          this.buildEvent(meta, "tool.call", this.now(), {
            ...(callId ? { callId } : {}),
            ...(name ? { name } : {}),
            ...(typeof rec.status === "string" ? { status: truncate(rec.status, 64) } : {}),
            ...(argsPreview ? { argsPreview } : {}),
          }),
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
        const resultPreview = previewStructured(resultObj.observation ?? resultObj.result);
        const error = !ok ? extractErrorText(resultObj.error ?? resultObj.observation) : undefined;
        this.enqueue(
          this.buildEvent(meta, "tool.result", this.now(), {
            ...(callId ? { callId } : {}),
            ...(name ? { name } : {}),
            ok,
            status: ok ? "completed" : "failed",
            ...(durationMs !== undefined ? { durationMs } : {}),
            ...(resultPreview ? { resultPreview } : {}),
            ...(error ? { error } : {}),
          }),
        );
        this.scheduleFlush();
        return;
      }

      if (type === "tool.failure") {
        const error = extractErrorText(rec.error);
        this.enqueue(
          this.buildEvent(meta, "tool.failure", this.now(), {
            ...(callId ? { callId } : {}),
            ...(name ? { name } : {}),
            ok: false,
            status: "failed",
            ...(error ? { error } : {}),
          }),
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
      if (!this.watched) return;
      const cleanedReason = reason
        ? truncate(redactTelemetryText(reason), MAX_ERROR_CHARS)
        : undefined;
      this.enqueue(
        this.buildEvent(meta ?? this.fallbackMeta(runId), "run.end", this.now(), {
          status: truncate(status || "completed", 64),
          ...(cleanedReason ? { error: cleanedReason } : {}),
        }),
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
    if (!this.watched || this.queue.length === 0) return;
    while (this.queue.length > 0) {
      const batch = this.queue.splice(0, MAX_BATCH_SIZE);
      const sent = this.options.sendEvents(batch);
      if (!sent) {
        // Transport unavailable; stop draining and drop unsent telemetry (best-effort).
        this.queue.length = 0;
        break;
      }
    }
  }

  dispose(): void {
    this.setWatched(false);
    this.activeRuns.clear();
    this.sessionToRunId.clear();
  }

  private fallbackMeta(runId: string, model?: string): ActiveRunMeta {
    return {
      runId: runId as AgentRun["id"],
      sessionId: "",
      title: runId,
      ...(model ? { model } : {}),
      startedAt: this.now(),
    };
  }

  private buildEvent(
    meta: ActiveRunMeta,
    eventType: LiveTelemetryEventType,
    ts: number,
    data?: Record<string, unknown>,
  ): LiveTelemetryEvent {
    return {
      runId: meta.runId,
      ...(meta.conversationId ? { conversationId: meta.conversationId } : {}),
      ...(meta.title ? { title: meta.title } : {}),
      ...(meta.origin ? { origin: meta.origin } : {}),
      ...(meta.siteUrl ? { siteUrl: meta.siteUrl } : {}),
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
