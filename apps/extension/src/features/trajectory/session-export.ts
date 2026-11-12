import { summarizeTaskOutcomes } from "../agent/task-outcome";
import { decodeTrajectoryValue, hasMissingMarker, modelCaptureIncomplete } from "./analysis";
import { encodeRequestBody, type InputDefinition } from "./input-codec";
import { OFFLINE_EXPAND_SCRIPT, RECORDING_FORMAT } from "./offline-expand";
import type { TrajectorySnapshot } from "./recorder";
import { createResponseAccumulator } from "./response";
import { textChunks, type ZipInput } from "./zip";

type Category = "session" | "tools" | "dom" | "mouse" | "network";
type Row = Record<string, unknown>;
function record(value: unknown): Row {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Row) : {};
}
function pathPart(value: string) {
  return value.replace(/[^a-zA-Z0-9_.-]/gu, "-").replace(/^\.+/u, "-") || "session";
}
const category = (type: string): Category =>
  type.startsWith("tool.")
    ? "tools"
    : type === "browser.mouse"
      ? "mouse"
      : type === "browser.network"
        ? "network"
        : type === "browser.dom" || type.startsWith("page.") || type.startsWith("navigation.")
          ? "dom"
          : "session";

export async function* sessionZipFiles(
  snapshots: readonly TrajectorySnapshot[],
  signal?: AbortSignal,
): AsyncGenerator<ZipInput> {
  if (!snapshots.length) throw new Error("没有已保存的会话执行记录");
  const groups = new Map<string, TrajectorySnapshot[]>();
  for (const snapshot of snapshots) {
    const id = snapshot.manifest.conversationId;
    groups.set(id, [...(groups.get(id) ?? []), snapshot]);
  }
  for (const [sessionId, inputs] of groups) {
    signal?.throwIfAborted();
    const prefix = pathPart(sessionId);
    const taskOutcomes = inputs.flatMap((input) => input.taskOutcomes ?? []);
    const taskOutcome = summarizeTaskOutcomes(
      taskOutcomes,
      inputs.flatMap((input) => input.events.map((event) => event.taskCycleId).filter(Boolean)),
    );
    const definitions = new Map<string, InputDefinition>();
    const projectedRequests = new Map<string, Row>();
    const payloads = new Map(
      inputs.flatMap((input) =>
        input.payloads.map((row) => [`${input.manifest.traceId}:${row.hash}`, row.text] as const),
      ),
    );
    const events = inputs
      .flatMap((input) => input.events)
      .sort(
        (a, b) => a.timestamp - b.timestamp || a.sequence - b.sequence || a.id.localeCompare(b.id),
      );
    const assets = new Map<string, Uint8Array>();
    const assetNames = new Map<string, string>();
    let missing = false;
    const assetize = async (value: unknown, depth = 0): Promise<unknown> => {
      signal?.throwIfAborted();
      if (depth > 64) {
        missing = true;
        return { $missing: true, reason: "export_depth_limit" };
      }
      if (typeof value === "string") {
        const match = value.match(/^data:([a-zA-Z0-9.+/-]+);base64,([A-Za-z0-9+/=\r\n]+)$/u);
        if (!match?.[1] || !match[2]) return value;
        let bytes: Uint8Array;
        try {
          bytes = Uint8Array.from(atob(match[2].replace(/\s/gu, "")), (character) =>
            character.charCodeAt(0),
          );
        } catch {
          missing = true;
          return { $missing: true, reason: "invalid_asset" };
        }
        const hash = [
          ...new Uint8Array(
            await crypto.subtle.digest("SHA-256", bytes.slice().buffer as ArrayBuffer),
          ),
        ]
          .map((n) => n.toString(16).padStart(2, "0"))
          .join("");
        const extension: Record<string, string> = {
          "image/png": "png",
          "image/jpeg": "jpg",
          "image/webp": "webp",
          "image/gif": "gif",
          "image/svg+xml": "svg",
          "application/pdf": "pdf",
        };
        const name = assetNames.get(hash) ?? `assets/${hash}.${extension[match[1]] ?? "bin"}`;
        assetNames.set(hash, name);
        assets.set(name, bytes);
        return name;
      }
      if (Array.isArray(value)) {
        const out = [];
        for (const child of value) out.push(await assetize(child, depth + 1));
        return out;
      }
      if (!value || typeof value !== "object") return value;
      const input = record(value);
      if (input.$missing === true) missing = true;
      const out: Row = {};
      const mime =
        typeof input.media_type === "string"
          ? input.media_type
          : typeof input.mimeType === "string"
            ? input.mimeType
            : undefined;
      for (const [key, child] of Object.entries(input)) {
        const item =
          key === "data" &&
          mime &&
          typeof child === "string" &&
          /^[A-Za-z0-9+/=\r\n]+$/u.test(child)
            ? `data:${mime};base64,${child}`
            : child;
        Object.defineProperty(out, key, {
          value: await assetize(item, depth + 1),
          enumerable: true,
          writable: true,
          configurable: true,
        });
      }
      return out;
    };
    // 每个事件重建一次全量 payload Map 会让导出成本变成 O(事件 × 载荷)；
    // 按 traceId 预建一次并缓存，decodeTrajectoryValue 只拿该 trace 的切片。
    const payloadsByTrace = new Map<string, Map<string, string>>();
    for (const [key, value] of payloads) {
      const separator = key.indexOf(":");
      if (separator < 0) continue;
      const traceId = key.slice(0, separator);
      const bucket = payloadsByTrace.get(traceId) ?? new Map<string, string>();
      bucket.set(key.slice(separator + 1), value);
      payloadsByTrace.set(traceId, bucket);
    }
    const decodedCache = new Map<string, Row>();
    const decoded = (event: (typeof events)[number]): Row => {
      const cached = decodedCache.get(event.id);
      if (cached !== undefined) return cached;
      const value = record(
        decodeTrajectoryValue(
          event.data,
          payloadsByTrace.get(event.traceId) ?? new Map<string, string>(),
        ),
      );
      decodedCache.set(event.id, value);
      return value;
    };
    const terminalRequests = new Set(
      events
        .filter((e) => ["model.response", "model.failure"].includes(e.type))
        .map((e) => String(decoded(e).requestId ?? "")),
    );
    const latestLegacyFrames = new Map<string, ReturnType<typeof createResponseAccumulator>>();
    for (const event of events)
      if (event.type === "model.sse") {
        const data = decoded(event),
          id = String(data.requestId ?? "");
        let accumulator = latestLegacyFrames.get(id);
        if (!accumulator) {
          accumulator = createResponseAccumulator("openai-compatible");
          latestLegacyFrames.set(id, accumulator);
        }
        try {
          if (typeof data.data === "string" && data.data.trim() !== "[DONE]")
            accumulator.add(JSON.parse(data.data));
        } catch {
          missing = true;
        }
      }
    // project 对同一事件会被调用两次（冻结引用阶段 + 各 stream 输出阶段），按 event.id 记忆化。
    const projectedByEvent = new Map<string, Row | undefined>();
    const project = (event: (typeof events)[number]): Row | undefined => {
      const cached = projectedByEvent.get(event.id);
      if (cached !== undefined || projectedByEvent.has(event.id)) return cached;
      const value = projectInner(event);
      projectedByEvent.set(event.id, value);
      return value;
    };
    const projectInner = (event: (typeof events)[number]): Row | undefined => {
      const data = decoded(event);
      const base = {
        sessionId,
        runId: event.runId,
        ...(event.parentRunId ? { parentRunId: event.parentRunId } : {}),
        timestamp: new Date(event.timestamp).toISOString(),
      };
      const captureIncomplete =
        ["model.response", "model.failure"].includes(event.type) && modelCaptureIncomplete(data);
      if (event.missing || data.incomplete === true || captureIncomplete || hasMissingMarker(data))
        missing = true;
      if (["model.sse", "model.checkpoint", "model.start"].includes(event.type)) return undefined;
      if (event.type === "model.http_request") {
        let body: unknown;
        try {
          if (data.body === undefined) throw new Error("request payload missing");
          body = typeof data.body === "string" ? JSON.parse(data.body) : data.body;
        } catch {
          missing = true;
          body = { $missing: true, reason: "invalid_body_json" };
        }
        return {
          ...base,
          type: "request",
          id: data.requestId,
          logicalRequestId: data.logicalRequestId,
          attempt: data.attempt,
          data: body,
          ...(event.missing ? { incomplete: true } : {}),
        };
      }
      if (event.type === "model.request")
        return {
          ...base,
          type: "legacy_model_request",
          id: data.requestId,
          data: data.request,
          legacy: true,
          actualBodyAvailable: false,
        };
      if (event.type === "model.http_request_missing")
        return {
          ...base,
          type: "error",
          requestId: data.requestId,
          data,
          reason: "request_capture_missing",
        };
      if (event.type === "model.http_headers")
        return {
          ...base,
          type: "response_headers",
          requestId: data.requestId,
          status: data.status,
        };
      if (event.type === "model.http_error")
        return {
          ...base,
          type: "error",
          requestId: data.requestId,
          logicalRequestId: data.logicalRequestId,
          data,
        };
      if (["model.response", "model.failure"].includes(event.type)) {
        const response = record(data.response);
        const choice = record(Array.isArray(response.choices) ? response.choices[0] : undefined);
        const finish =
          choice.finish_reason ??
          response.stop_reason ??
          record(Array.isArray(response.candidates) ? response.candidates[0] : undefined)
            .finishReason;
        const status = ["length", "max_tokens", "MAX_TOKENS"].includes(String(finish))
          ? "truncated"
          : ["content_filter", "SAFETY"].includes(String(finish))
            ? "filtered"
            : event.type === "model.failure"
              ? "interrupted"
              : "completed";
        return {
          ...base,
          type: "response",
          requestId: data.requestId,
          logicalRequestId: data.logicalRequestId,
          status,
          ...(captureIncomplete ? { incomplete: true } : {}),
          durationMs: data.durationMs,
          data: data.response ??
            latestLegacyFrames.get(String(data.requestId))?.snapshot() ?? {
              text: data.text,
              reasoning: data.reasoning,
              toolCalls: data.toolCalls,
              usage: data.usage,
              finishReason: data.finishReason,
            },
          ...(data.error ? { error: data.error } : {}),
        };
      }
      if (event.type === "tool.call")
        return {
          ...base,
          type: "tool_call",
          id: data.callId,
          name: data.name,
          data: data.arguments,
        };
      if (event.type === "tool.result")
        return {
          ...base,
          type: "tool_result",
          callId: data.callId,
          name: data.name,
          data: data.result,
        };
      if (event.type === "tool.failure")
        return { ...base, type: "error", callId: data.callId, name: data.name, data: data.error };
      if (event.type.startsWith("browser."))
        return {
          ...base,
          type: event.type.slice(8),
          callId: data.callId,
          logicalRequestId: data.logicalRequestId,
          source: data.source ?? "page",
          data,
        };
      return {
        ...base,
        type:
          event.type === "run_start" ||
          event.type === "run_end" ||
          event.type === "recording_stopped"
            ? event.type
            : event.type === "compaction.commit"
              ? "compact"
              : "observation",
        ...(event.type.includes(".") ? { kind: event.type } : {}),
        data,
      };
    };
    // Freeze projected references before emitting the dictionary or completeness footer.
    for (const event of events) {
      const row = project(event);
      if (row) {
        const projected = record(await assetize(row));
        if (projected.type === "request") {
          if (!hasMissingMarker(projected.data))
            Object.assign(projected, await encodeRequestBody(record(projected.data), definitions));
          projectedRequests.set(event.id, projected);
        }
      }
    }
    yield {
      path: `${prefix}/inputs.jsonl`,
      chunks: (async function* () {
        for (const definition of definitions.values())
          yield* textChunks(`${JSON.stringify(definition)}\n`);
      })(),
    };
    yield { path: `${prefix}/FORMAT.md`, chunks: textChunks(RECORDING_FORMAT) };
    yield { path: `${prefix}/expand-requests.mjs`, chunks: textChunks(OFFLINE_EXPAND_SCRIPT) };
    for (const stream of ["session", "tools", "dom", "mouse", "network"] as const) {
      const rows = events.filter(
        (event) =>
          category(event.type) === stream &&
          !["model.sse", "model.checkpoint", "model.start"].includes(event.type),
      );
      if (stream !== "session" && !rows.length) continue;
      const chunks = async function* () {
        if (stream === "session")
          yield* textChunks(
            `${JSON.stringify({
              type: "session",
              version: 3,
              sessionId,
              captureModes: [...new Set(inputs.map((i) => i.manifest.captureMode ?? "full"))],
              startedAt: new Date(
                Math.min(...inputs.map((i) => i.manifest.startedAt)),
              ).toISOString(),
              taskOutcome,
            })}\n`,
          );
        for (const event of rows) {
          const raw = project(event);
          const row = projectedRequests.get(event.id) ?? (raw ? await assetize(raw) : undefined);
          if (row) yield* textChunks(`${JSON.stringify(row)}\n`);
        }
        if (stream === "session") {
          for (const outcome of taskOutcomes)
            yield* textChunks(
              `${JSON.stringify({
                type: "task_outcome",
                sessionId,
                data: outcome,
                scope: "declared-conditions",
                observedAt: outcome.updatedAt,
              })}\n`,
            );
          for (const [requestId, accumulator] of latestLegacyFrames)
            if (!terminalRequests.has(requestId))
              yield* textChunks(
                `${JSON.stringify({
                  type: "response",
                  sessionId,
                  requestId,
                  status: "interrupted",
                  legacy: true,
                  data: await assetize(accumulator.snapshot()),
                })}\n`,
              );
          const responded = new Set(
            events
              .filter(
                (e) =>
                  e.type === "model.http_error" ||
                  terminalRequests.has(String(decoded(e).requestId)),
              )
              .map((e) => String(decoded(e).requestId ?? "")),
          );
          for (const event of rows.filter((e) => e.type === "model.http_request"))
            if (!responded.has(String(decoded(event).requestId)))
              yield* textChunks(
                `${JSON.stringify({
                  type: "request_state",
                  sessionId,
                  runId: event.runId,
                  requestId: decoded(event).requestId,
                  phase: "pending",
                  reason: "recording_ended",
                })}\n`,
              );
        }
        yield* textChunks(
          `${JSON.stringify({
            type: stream === "session" ? "session_end" : "stream_end",
            sessionId,
            stream,
            complete: !missing && inputs.every((input) => input.manifest.complete),
            pending: inputs.some((input) => input.manifest.status === "pending"),
            taskOutcome,
          })}\n`,
        );
      };
      yield { path: `${prefix}/${stream}.jsonl`, chunks: chunks() };
    }
    for (const [path, bytes] of assets)
      yield {
        path: `${prefix}/${path}`,
        chunks: (async function* () {
          yield bytes;
        })(),
      };
  }
}
