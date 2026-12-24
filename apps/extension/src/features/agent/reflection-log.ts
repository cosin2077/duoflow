import { domainError, type SettingsSnapshot } from "@duoflow/contracts";
import { z } from "zod";
import type { DuoFlowDatabase } from "../../platform/storage/database";
import type { ToolExecutionContext, ToolRegistry } from "../tools/registry";
import { sanitizeDiagnosticData } from "../trajectory/recorder";
import { defineTool } from "./tool-definition";

const limits = {
  title: 160,
  context: 2000,
  attempts: 4000,
  errors: 4000,
  possibleCause: 2000,
  outcome: 2000,
};
const text = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    .refine((v) => v.trim().length > 0);
export const ReflectionReportSchema = z
  .object({
    title: text(limits.title),
    context: text(limits.context),
    attempts: text(limits.attempts),
    errors: text(limits.errors),
    possibleCause: text(limits.possibleCause).optional(),
    outcome: text(limits.outcome).optional(),
    occurrences: z.number().int().min(2).max(10000),
    toolNames: z
      .array(text(64))
      .max(16)
      .refine((v) => new Set(v).size === v.length)
      .optional(),
  })
  .strict();
const SourceSchema = z
  .object({
    origin: z.string().max(256),
    conversationId: z.string().max(256),
    sessionId: z.string().max(256),
    taskCycleId: z.string().max(256),
    toolCallId: z.string().max(256),
  })
  .strict();
export const ReflectionRecordSchema = ReflectionReportSchema.extend({
  id: z.string().min(1),
  createdAt: z.string(),
  author: z.literal("agent"),
  source: SourceSchema,
  fingerprint: z.string(),
}).strict();
const RecordSchema = ReflectionRecordSchema;
export type ReflectionRecord = z.infer<typeof RecordSchema>;

export function sanitizeReflectionData(value: unknown, settings?: SettingsSnapshot): unknown {
  const clean = (data: unknown): unknown => {
    if (typeof data === "string")
      return data
        .replace(/\b(?:Bearer|Basic)\s+[^\s,;"'<>]+/gi, "[认证值已省略]")
        .replace(
          /((?:password|passwd|passcode|token|secret|api[ _-]?key|cookie|authorization|验证码|密码|令牌|密钥)[\s"'`]*[:=：]\s*)(?:"[^"\n]*"|'[^'\n]*'|[^\s,;，；<>]+)/gi,
          "$1[敏感值已省略]",
        )
        .replace(
          /-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?-----END [^-]*PRIVATE KEY-----/g,
          "[私钥已省略]",
        );
    if (Array.isArray(data)) return data.map(clean);
    if (data && typeof data === "object")
      return Object.fromEntries(Object.entries(data).map(([key, child]) => [key, clean(child)]));
    return data;
  };
  return clean(sanitizeDiagnosticData(value, settings));
}

const MAX_RECORDS = 200,
  MAX_BYTES = 1024 * 1024;
const serialized = (records: ReflectionRecord[]) => JSON.stringify({ version: 1, records });

/**
 * 一次本地 IndexedDB 写入曾耗时 118.7s，把主任务时间线拖住。租约复核与写入都限制在 3s 内，
 * 超时按「放弃并记录」处理：反思是诊断附属物，不能阻塞交付。
 */
export const REFLECTION_WRITE_TIMEOUT_MS = 3_000;

export interface ReflectionTiming {
  runId?: string;
  phase: "lease" | "write";
  ms: number;
  outcome: "ok" | "timeout" | "error";
}

export interface ReflectionSaveResult {
  ok: true;
  saved: boolean;
  duplicate?: boolean;
  id?: string;
  count?: number;
  dropped?: number;
  skipped?: "timeout";
  reason?: string;
  hint?: string;
}

export interface ReflectionLogOptions {
  timeoutMs?: number;
  now?: () => number;
  /** 计时出口：接入 trajectory 或测试。反思超时不影响任务，只做诊断记录。 */
  onTiming?: (timing: ReflectionTiming) => void;
}

class ReflectionTimeoutError extends Error {
  constructor(readonly phase: ReflectionTiming["phase"]) {
    super(`反思写入超时（${phase === "lease" ? "租约复核" : "写入"}）`);
    this.name = "ReflectionTimeoutError";
  }
}

/**
 * 只在事务外挂一个定时器。IndexedDB 事务一旦等待定时器等非 IDB promise 就会自动提交，
 * 所以超时判定不能放进事务内部；超时时由调用方 abort 事务。
 */
function withDeadline<T>(
  operation: Promise<T>,
  timeoutMs: number,
  phase: () => ReflectionTiming["phase"],
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new ReflectionTimeoutError(phase())), timeoutMs);
    operation.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

export class ReflectionLog {
  private readonly timeoutMs: number;
  private readonly now: () => number;
  constructor(
    private readonly database: DuoFlowDatabase,
    private readonly loadSettings?: () => Promise<SettingsSnapshot>,
    private readonly options: ReflectionLogOptions = {},
  ) {
    this.timeoutMs = options.timeoutMs ?? REFLECTION_WRITE_TIMEOUT_MS;
    this.now = options.now ?? Date.now;
  }
  private async records(): Promise<ReflectionRecord[]> {
    const rows = await this.database.reflectionLogs.orderBy("createdAt").toArray();
    if (
      rows.length > MAX_RECORDS ||
      new TextEncoder().encode(serialized(rows)).byteLength > MAX_BYTES
    )
      throw domainError("INVALID_CONFIGURATION", "反思记录格式异常，已保留原数据");
    return rows.map((row) => RecordSchema.parse(row));
  }
  async count(): Promise<number> {
    return (await this.records()).length;
  }
  async export(): Promise<{ version: 1; records: ReflectionRecord[] }> {
    return {
      version: 1,
      records: z
        .array(RecordSchema)
        .parse(sanitizeReflectionData(await this.records(), await this.loadSettings?.())),
    };
  }
  async record(
    input: unknown,
    context: ToolExecutionContext,
    meta: { runId?: string } = {},
  ): Promise<ReflectionSaveResult> {
    if (
      (context.surface ?? "agent") !== "agent" ||
      !["user", "server-remote"].includes(context.source ?? "") ||
      !context.conversationId
    )
      throw domainError("PERMISSION_DENIED", "反思记录仅供主 Agent 记录实际任务经过");
    context.signal?.throwIfAborted();
    const settings = await this.loadSettings?.();
    const report = ReflectionReportSchema.parse(
      sanitizeReflectionData(ReflectionReportSchema.parse(input), settings),
    );
    const source = SourceSchema.parse(
      sanitizeReflectionData(
        {
          origin: new URL(context.site).origin.slice(0, 256),
          conversationId: context.conversationId.slice(0, 256),
          sessionId: (context.sessionId ?? "").slice(0, 256),
          taskCycleId: (context.taskCycleId ?? "").slice(0, 256),
          toolCallId: (context.toolCallId ?? "").slice(0, 256),
        },
        settings,
      ),
    );
    const fingerprint = JSON.stringify({
      report,
      origin: source.origin,
      conversationId: source.conversationId,
    });
    let activeTransaction: { abort(): void } | undefined;
    const abort = () => activeTransaction?.abort();
    const writeStartedAt = this.now();
    // 事务内不挂定时器（会让 IDB 事务自动提交），只标记当前阶段供超时归因。
    let phase: ReflectionTiming["phase"] = "write";
    const timings: ReflectionTiming[] = [];
    const verifyLease = async (): Promise<void> => {
      if (context.verifyWriteLease === undefined) return;
      const startedAt = this.now();
      phase = "lease";
      try {
        const valid = await context.verifyWriteLease();
        timings.push({ phase: "lease", ms: Math.max(0, this.now() - startedAt), outcome: "ok" });
        if (!valid) throw domainError("REVISION_CONFLICT", "会话租约已变化");
      } finally {
        phase = "write";
      }
    };
    context.signal?.throwIfAborted();
    context.signal?.addEventListener("abort", abort, { once: true });
    try {
      const written = await withDeadline(
        this.database.transaction(
          "rw",
          [this.database.reflectionLogs, this.database.conversationLeases],
          async (transaction) => {
            activeTransaction = transaction;
            context.signal?.throwIfAborted();
            await verifyLease();
            phase = "write";
            const records = await this.records();
            const existing = records.find((row) => row.fingerprint === fingerprint);
            if (existing)
              return {
                ok: true as const,
                saved: true,
                duplicate: true,
                id: existing.id,
                count: records.length,
              };
            const entry: ReflectionRecord = {
              ...report,
              id: `reflection_${crypto.randomUUID()}`,
              createdAt: new Date().toISOString(),
              author: "agent",
              source,
              fingerprint,
            };
            records.push(entry);
            const dropped: string[] = [];
            while (
              records.length > MAX_RECORDS ||
              new TextEncoder().encode(serialized(records)).byteLength > MAX_BYTES
            ) {
              const first = records.shift();
              if (first) dropped.push(first.id);
            }
            context.signal?.throwIfAborted();
            await verifyLease();
            phase = "write";
            await this.database.reflectionLogs.bulkDelete(dropped);
            await this.database.reflectionLogs.add(entry);
            context.signal?.throwIfAborted();
            await verifyLease();
            phase = "write";
            context.signal?.throwIfAborted();
            return {
              ok: true as const,
              saved: true,
              id: entry.id,
              count: records.length,
              dropped: dropped.length,
            };
          },
        ),
        this.timeoutMs,
        () => phase,
      );
      for (const timing of timings) this.report(timing, meta.runId);
      this.report(
        { phase: "write", ms: Math.max(0, this.now() - writeStartedAt), outcome: "ok" },
        meta.runId,
      );
      return written;
    } catch (error) {
      for (const timing of timings) this.report(timing, meta.runId);
      if (error instanceof ReflectionTimeoutError) {
        // 超时即放弃：中止仍在跑的事务，避免「已返回放弃、之后又落盘」的分叉。
        activeTransaction?.abort();
        this.report(
          {
            phase: error.phase,
            ms: Math.max(0, this.now() - writeStartedAt),
            outcome: "timeout",
          },
          meta.runId,
        );
        // 反思是诊断附属物：超时就放弃，并明确告知不要重试，避免再耗一轮主任务时间。
        return {
          ok: true as const,
          saved: false,
          skipped: "timeout" as const,
          reason: `反思写入超过 ${this.timeoutMs}ms（${error.phase}），已放弃`,
          hint: "记录反思已超时放弃，不要重试；请继续完成用户任务。",
        };
      }
      this.report(
        { phase: "write", ms: Math.max(0, this.now() - writeStartedAt), outcome: "error" },
        meta.runId,
      );
      throw error;
    } finally {
      context.signal?.removeEventListener("abort", abort);
    }
  }

  private report(timing: ReflectionTiming, runId?: string): void {
    const payload: ReflectionTiming = runId === undefined ? timing : { runId, ...timing };
    if (this.options.onTiming !== undefined) {
      this.options.onTiming(payload);
      return;
    }
    if (timing.outcome === "ok" && timing.ms < this.timeoutMs / 2) return;
    console.warn("[duoflow] 反思写入计时", payload);
  }
}

const definition = defineTool(
  "record_reflection",
  "同一问题实际受阻至少2次后，集中记录目标、尝试顺序、实际错误、可能原因（标明未验证）与处理结果。只保存必要脱敏摘要，禁止密码、Token、验证码、完整源码和完整请求。日志不自动进入长期记忆或后续上下文，无额外模型调用。正常成功流程与单次可恢复错误无需记录；不要为了记录重复失败调用。",
  {
    type: "object",
    additionalProperties: false,
    properties: {
      ...Object.fromEntries(
        Object.entries(limits).map(([name, maxLength]) => [
          name,
          { type: "string", minLength: 1, maxLength },
        ]),
      ),
      occurrences: { type: "integer", minimum: 2, maximum: 10000 },
      toolNames: {
        type: "array",
        maxItems: 16,
        uniqueItems: true,
        items: { type: "string", minLength: 1, maxLength: 64 },
      },
    },
    required: ["title", "context", "attempts", "errors", "occurrences"],
  },
  {
    scope: "local",
    effect: "reversible-write",
    risk: "low",
    executor: "background",
    replay: "reconcile",
    permissions: [],
    runtime: { outputTrust: "generated-data", timeoutMs: 10000, surfaces: ["agent"] },
  },
);

export function registerReflectionTool(registry: ToolRegistry, log: ReflectionLog) {
  return registry.register(definition, async (call, context) => ({
    observation: JSON.stringify(await log.record(call.arguments, context, { runId: call.runId })),
  }));
}
