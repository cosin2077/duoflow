import { domainError, ModelBindingTargetSchema } from "@web-assist/contracts";
import { z } from "zod";
import type { WebAssistDatabase } from "../../platform/storage/database";
import type { ModelResultStorage, StoredModelResult } from "./model-processing";

export const MODEL_RESULT_CACHE_PREFIX = "model-result-cache:v1:";
const MAX_RECORD_BYTES = 2 * 1024 * 1024;
const MAX_TOTAL_BYTES = 32 * 1024 * 1024;
const MAX_RECORDS = 200;
const schema = z
  .object({
    resultRef: z.string().min(1).max(512),
    ownerConvId: z.string().max(256),
    documentId: z.string().min(1).max(256).optional(),
    pageKey: z.string().min(1).max(8000).optional(),
    expiresAt: z.number().finite(),
    status: z.enum(["completed", "partial", "failed", "cancelled"]),
    items: z
      .array(
        z
          .object({
            id: z.string().min(1).max(128),
            status: z.enum(["pending", "completed", "failed", "cancelled"]),
            attempts: z.number().int().min(0).max(3),
            value: z.unknown().optional(),
            error: z
              .object({ code: z.string().max(128), message: z.string().max(8192) })
              .strict()
              .optional(),
            inputRefs: z.array(z.string()).max(40),
            binding: z.object({ target: ModelBindingTargetSchema }).strict().optional(),
          })
          .strict(),
      )
      .max(20),
    counts: z
      .object({
        requested: z.number().int().min(1).max(20),
        completed: z.number().int().min(0).max(20),
        failed: z.number().int().min(0).max(20),
        cancelled: z.number().int().min(0).max(20),
      })
      .strict(),
    usage: z
      .object({
        promptTokens: z.number().nonnegative(),
        completionTokens: z.number().nonnegative(),
        totalTokens: z.number().nonnegative(),
        estimated: z.boolean(),
      })
      .strict(),
    output: z.unknown().optional(),
  })
  .strict();
const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).byteLength;

/** Temporary result storage is separate from user files and is excluded from backup. */
export class IndexedDbModelResultStore implements ModelResultStorage {
  constructor(
    private readonly db: WebAssistDatabase,
    private readonly now = Date.now,
  ) {}
  async get(resultRef: string): Promise<StoredModelResult | undefined> {
    const row = await this.db.globalState.get(`${MODEL_RESULT_CACHE_PREFIX}${resultRef}`);
    if (!row) return undefined;
    const parsed = schema.safeParse(row.value);
    if (
      !parsed.success ||
      parsed.data.resultRef !== resultRef ||
      parsed.data.expiresAt <= this.now() ||
      bytes(row.value) > MAX_RECORD_BYTES
    )
      return undefined;
    return structuredClone(parsed.data);
  }
  async put(result: StoredModelResult): Promise<void> {
    const value = schema.parse(result);
    const size = bytes(value);
    if (size > MAX_RECORD_BYTES) throw domainError("QUOTA_EXCEEDED", "临时模型结果超过2MiB上限");
    await this.db.transaction("rw", this.db.globalState, async () => {
      const rows = await this.db.globalState
        .where("key")
        .startsWith(MODEL_RESULT_CACHE_PREFIX)
        .toArray();
      const key = `${MODEL_RESULT_CACHE_PREFIX}${value.resultRef}`;
      const existing = rows.find((row) => row.key === key);
      if (existing) {
        const old = schema.parse(existing.value);
        if (
          old.ownerConvId !== value.ownerConvId ||
          old.documentId !== value.documentId ||
          old.pageKey !== value.pageKey
        )
          throw domainError("PERMISSION_DENIED", "模型结果引用不能变更归属");
      }
      const retained = rows
        .filter(
          (row) =>
            row.key !== key &&
            schema.safeParse(row.value).success &&
            (row.value as StoredModelResult).expiresAt > this.now(),
        )
        .sort((a, b) => a.updatedAt - b.updatedAt);
      let total = retained.reduce((sum, row) => sum + bytes(row.value), size);
      while (retained.length >= MAX_RECORDS || total > MAX_TOTAL_BYTES) {
        const oldest = retained.shift();
        if (!oldest) break;
        total -= bytes(oldest.value);
      }
      const retainedKeys = new Set(retained.map((row) => row.key));
      await this.db.globalState.bulkDelete(
        rows.filter((row) => row.key !== key && !retainedKeys.has(row.key)).map((row) => row.key),
      );
      await this.db.globalState.put({ key, value, updatedAt: this.now() });
    });
  }
}
