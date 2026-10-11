import { domainError, type SettingsSnapshot } from "@web-assist/contracts";
import { z } from "zod";
import type { WebAssistDatabase } from "../../platform/storage/database";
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
const RecordSchema = ReflectionReportSchema.extend({
  id: z.string().min(1),
  createdAt: z.string(),
  author: z.literal("agent"),
  source: SourceSchema,
  fingerprint: z.string(),
}).strict();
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
export class ReflectionLog {
  constructor(
    private readonly database: WebAssistDatabase,
    private readonly loadSettings?: () => Promise<SettingsSnapshot>,
  ) {}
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
  async record(input: unknown, context: ToolExecutionContext) {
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
    context.signal?.throwIfAborted();
    context.signal?.addEventListener("abort", abort, { once: true });
    try {
      return await this.database.transaction(
        "rw",
        [this.database.reflectionLogs, this.database.conversationLeases],
        async (transaction) => {
          activeTransaction = transaction;
          context.signal?.throwIfAborted();
          if (context.verifyWriteLease && !(await context.verifyWriteLease()))
            throw domainError("REVISION_CONFLICT", "会话租约已变化");
          const records = await this.records();
          const existing = records.find((row) => row.fingerprint === fingerprint);
          if (existing)
            return {
              ok: true,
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
          if (context.verifyWriteLease && !(await context.verifyWriteLease()))
            throw domainError("REVISION_CONFLICT", "会话租约已变化");
          await this.database.reflectionLogs.bulkDelete(dropped);
          await this.database.reflectionLogs.add(entry);
          context.signal?.throwIfAborted();
          if (context.verifyWriteLease && !(await context.verifyWriteLease()))
            throw domainError("REVISION_CONFLICT", "会话租约已变化");
          context.signal?.throwIfAborted();
          return {
            ok: true,
            saved: true,
            id: entry.id,
            count: records.length,
            dropped: dropped.length,
          };
        },
      );
    } finally {
      context.signal?.removeEventListener("abort", abort);
    }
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
    observation: JSON.stringify(await log.record(call.arguments, context)),
  }));
}
