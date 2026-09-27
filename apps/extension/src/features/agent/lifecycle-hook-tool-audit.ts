import { z } from "zod";

const STORAGE_KEY = "lifecycle-hook-tool-audit.v1";
const AuditEntrySchema = z
  .object({
    at: z.number().int().positive(),
    hookId: z.string().min(1).max(64),
    hookName: z.string().min(1).max(100),
    toolName: z.string().min(1).max(64),
    outcome: z.enum(["approved", "denied", "succeeded", "failed"]),
    detail: z.string().max(120).optional(),
  })
  .strict();

export type LifecycleHookToolAuditEntry = z.infer<typeof AuditEntrySchema>;

export interface LifecycleHookToolAuditStorage {
  get(key: string): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
}

/** Stores only call identity and outcome; tool arguments and results are deliberately omitted. */
export class LifecycleHookToolAudit {
  private writes: Promise<void> = Promise.resolve();

  constructor(
    private readonly storage: LifecycleHookToolAuditStorage,
    private readonly now: () => number = Date.now,
  ) {}

  async append(entry: Omit<LifecycleHookToolAuditEntry, "at"> & { at?: number }): Promise<void> {
    const parsed = AuditEntrySchema.parse({
      ...entry,
      ...(entry.detail === undefined ? {} : { detail: entry.detail.slice(0, 120) }),
      at: entry.at ?? this.now(),
    });
    this.writes = this.writes
      .catch(() => undefined)
      .then(async () => {
        const stored = await this.storage.get(STORAGE_KEY);
        const previous = z.array(AuditEntrySchema).safeParse(stored[STORAGE_KEY]);
        const entries = previous.success ? previous.data : [];
        await this.storage.set({ [STORAGE_KEY]: [...entries, parsed].slice(-500) });
      });
    await this.writes;
  }

  async list(hookId: string, limit = 30): Promise<LifecycleHookToolAuditEntry[]> {
    await this.writes;
    const stored = await this.storage.get(STORAGE_KEY);
    const parsed = z.array(AuditEntrySchema).safeParse(stored[STORAGE_KEY]);
    if (!parsed.success) return [];
    return parsed.data
      .filter((entry) => entry.hookId === hookId)
      .slice(-Math.max(1, Math.min(100, limit)))
      .reverse();
  }
}
