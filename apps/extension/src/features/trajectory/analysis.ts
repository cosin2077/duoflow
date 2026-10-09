import type { TrajectoryEventRecord } from "../../platform/storage/database";
import {
  summarizeTaskOutcomes,
  type TaskOutcome,
  type TaskOutcomeStatus,
} from "../agent/task-outcome";
import type { TrajectorySnapshot } from "./recorder";

export type TrajectoryReportCall = {
  requestId: string;
  ordinal: number;
  model: string | null;
  status: "pending" | "completed" | "error" | "interrupted";
  startedAt: number | null;
  endedAt: number | null;
  durationMs: number | null;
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
  format: "web-assist-trajectory-report";
  version: 1;
  taskOutcome: TaskOutcomeStatus;
  runs: TrajectoryReportRun[];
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
      const legacy = (value: unknown): unknown => {
        if (Array.isArray(value)) return value.map(legacy);
        if (!value || typeof value !== "object") return value;
        const row = value as Record<string, unknown>;
        if (
          Array.isArray(row.$payloadText) &&
          row.$payloadText.every((chunk) => typeof chunk === "string")
        )
          return row.$payloadText.join("");
        return decodeTrajectoryValue(
          Object.fromEntries(Object.entries(row).map(([key, child]) => [key, legacy(child)])),
          payloads,
        );
      };
      return legacy(parsed);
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

export function buildTrajectoryReport(
  snapshots: TrajectorySnapshot | readonly TrajectorySnapshot[],
): TrajectoryReport {
  const inputs: readonly TrajectorySnapshot[] = Array.isArray(snapshots)
    ? (snapshots as readonly TrajectorySnapshot[])
    : [snapshots as TrajectorySnapshot];
  const runs: TrajectoryReportRun[] = [];

  for (const snapshot of inputs) {
    const payloads = new Map<string, string>(
      snapshot.payloads.map((payload) => [payload.hash, payload.text]),
    );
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
      const tools = new Map<string, TrajectoryReportTool>();
      const errors: unknown[] = [];
      let recordingComplete = snapshot.manifest.complete;

      for (const event of events) {
        const data = eventData(event, payloads);
        if (event.missing || hasMissingMarker(data)) recordingComplete = false;
        if (event.type === "model.request") {
          const requestId = asString(data.requestId) ?? `request-${calls.size + 1}`;
          if (!calls.has(requestId)) {
            calls.set(requestId, {
              requestId,
              ordinal: calls.size + 1,
              model: asString(data.model),
              status: "pending",
              startedAt: asFiniteNumber(data.startedAt) ?? event.timestamp,
              endedAt: null,
              durationMs: null,
              request: data.request ?? null,
              response: null,
              errors: [],
            });
          }
        } else if (
          event.type === "model.response" ||
          event.type === "model.failure" ||
          event.type === "model.checkpoint"
        ) {
          const requestId = asString(data.requestId) ?? `request-${calls.size + 1}`;
          let call = calls.get(requestId);
          if (!call) {
            call = {
              requestId,
              ordinal: calls.size + 1,
              model: asString(data.model),
              status: "pending",
              startedAt: asFiniteNumber(data.startedAt),
              endedAt: null,
              durationMs: null,
              request: null,
              response: null,
              errors: [],
            };
            calls.set(requestId, call);
          }
          if (event.type !== "model.checkpoint") {
            call.endedAt = event.timestamp;
            call.durationMs =
              asFiniteNumber(data.durationMs) ??
              (call.startedAt === null ? null : Math.max(0, event.timestamp - call.startedAt));
          }
          call.response = {
            text: asString(data.text) ?? "",
            reasoning: asString(data.reasoning) ?? "",
            toolCalls: Array.isArray(data.toolCalls) ? data.toolCalls : [],
            usage: data.usage && typeof data.usage === "object" ? asRecord(data.usage) : null,
            finishReason: asString(data.finishReason) ?? "",
            truncated: data.truncated === true,
          };
          const error = asRecord(data.error);
          call.status =
            event.type === "model.checkpoint"
              ? "pending"
              : event.type === "model.failure"
                ? error.name === "AbortError"
                  ? "interrupted"
                  : "error"
                : "completed";
          if (event.type === "model.failure") {
            const failure = data.error ?? { message: "模型请求失败" };
            call.errors.push(failure);
            errors.push({ kind: "model", requestId, error: failure });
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
      runs.push({
        runId,
        traceId: events[0]?.traceId ?? snapshot.manifest.traceId,
        scriptVersion: asString(runMeta.scriptVersion),
        origin: asString(runMeta.origin),
        mode: asString(runMeta.mode),
        source: asString(runMeta.source),
        input: startData.messages ?? null,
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

  return {
    format: "web-assist-trajectory-report",
    version: 1,
    taskOutcome: summarizeTaskOutcomes(
      inputs.flatMap((input) => input.taskOutcomes ?? []),
      inputs.flatMap((input) => input.events.map((event) => event.taskCycleId).filter(Boolean)),
    ),
    runs,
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
