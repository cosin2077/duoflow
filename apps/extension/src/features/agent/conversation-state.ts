import {
  type ToolVariableRecord,
  toolVariableRecordId,
  type WebAssistDatabase,
} from "../../platform/storage/database";

export const CONVERSATION_STATE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const CONVERSATION_STATE_MAX_VALUE_CHARS = 256 * 1024;
export const CONVERSATION_STATE_MAX_SIZE_CHARS = 1024 * 1024;
export const CONVERSATION_STATE_RESERVED_NAMES = new Set(["__proto__", "prototype", "constructor"]);

export interface ConversationStateRecord {
  conversationId: string;
  name: string;
  value: unknown;
  savedAt: number;
  size: number;
}

export type SaveConversationStateResult =
  | { ok: true; name: string; size: number; evicted: string[] }
  | { ok: false; error: string; evicted?: string[] };

function valueSize(value: unknown): number {
  try {
    const serialized = JSON.stringify(value);
    return serialized === undefined ? 0 : serialized.length;
  } catch {
    return 0;
  }
}

function toStateRecord(record: ToolVariableRecord): ConversationStateRecord {
  return {
    conversationId: record.conversationId,
    name: record.key,
    value: record.value,
    savedAt: record.updatedAt,
    size: valueSize(record.value),
  };
}

export class ConversationStateStore {
  constructor(
    private readonly database: WebAssistDatabase,
    private readonly now: () => number = Date.now,
  ) {}

  async save(
    conversationId: string,
    name: string,
    value: unknown,
    maxConversationSize = CONVERSATION_STATE_MAX_SIZE_CHARS,
    savedAt = this.now(),
  ): Promise<SaveConversationStateResult> {
    if (!conversationId) return { ok: false, error: "无当前对话" };
    if (CONVERSATION_STATE_RESERVED_NAMES.has(name)) {
      return { ok: false, error: `变量名 ${name} 为保留名，无法保存` };
    }

    let serialized: string | undefined;
    try {
      serialized = JSON.stringify(value);
    } catch {
      return { ok: false, error: "值必须 JSON 可序列化（不含函数/循环引用）" };
    }
    if (serialized === undefined) {
      return { ok: false, error: "值必须 JSON 可序列化（不含函数/循环引用）" };
    }

    const size = serialized.length;
    if (size > CONVERSATION_STATE_MAX_VALUE_CHARS) {
      return {
        ok: false,
        error: `值过大(${size} 字符 > ${CONVERSATION_STATE_MAX_VALUE_CHARS} 字符)`,
      };
    }

    return this.database.transaction("rw", this.database.toolVariables, async () => {
      const rows = await this.database.toolVariables
        .where("conversationId")
        .equals(conversationId)
        .toArray();
      const existing = rows.find((row) => row.key === name);
      let total = rows.reduce((sum, row) => sum + valueSize(row.value), 0);
      total = total - (existing === undefined ? 0 : valueSize(existing.value)) + size;
      const candidates = rows
        .filter((row) => row.key !== name)
        .sort((left, right) => left.updatedAt - right.updatedAt);
      const evicted: string[] = [];
      const evictedRecords: ToolVariableRecord[] = [];

      for (const row of candidates) {
        if (total <= maxConversationSize) break;
        total -= valueSize(row.value);
        evicted.push(row.key);
        evictedRecords.push(row);
      }
      if (total > maxConversationSize) {
        return { ok: false, error: "会话状态超出容量限制" };
      }

      await this.database.toolVariables.bulkDelete(evictedRecords.map(({ id }) => id));
      await this.database.toolVariables.put({
        id: toolVariableRecordId(conversationId, name),
        conversationId,
        key: name,
        value: JSON.parse(serialized) as unknown,
        updatedAt: savedAt,
      });
      return { ok: true, name, size, evicted };
    });
  }

  async get(
    conversationId: string,
    name: string,
    now = this.now(),
    ttlMs = CONVERSATION_STATE_TTL_MS,
  ): Promise<ConversationStateRecord | undefined> {
    const id = toolVariableRecordId(conversationId, name);
    const record = await this.database.toolVariables.get(id);
    if (!record) return undefined;
    if (now - record.updatedAt > ttlMs) {
      await this.database.toolVariables.delete(id);
      return undefined;
    }
    return toStateRecord(record);
  }

  async load(
    conversationId: string,
    name?: string,
    now = this.now(),
    ttlMs = CONVERSATION_STATE_TTL_MS,
  ): Promise<
    | { ok: true; found: boolean; name: string; value?: unknown }
    | { ok: true; found: boolean; keys: string[]; values: Record<string, unknown> }
    | { ok: false; error: string }
  > {
    if (!conversationId) return { ok: false, error: "无当前对话" };
    if (name !== undefined && name !== "") {
      const record = await this.get(conversationId, name, now, ttlMs);
      return record
        ? { ok: true, found: true, name, value: record.value }
        : { ok: true, found: false, name };
    }

    const rows = await this.database.toolVariables
      .where("conversationId")
      .equals(conversationId)
      .toArray();
    const expired = rows.filter((row) => now - row.updatedAt > ttlMs);
    if (expired.length > 0) {
      await this.database.toolVariables.bulkDelete(expired.map((row) => row.id));
    }
    const active = rows.filter((row) => now - row.updatedAt <= ttlMs);
    const values = Object.fromEntries(active.map((row) => [row.key, row.value]));
    const keys = active.map((row) => row.key);
    return { ok: true, found: keys.length > 0, keys, values };
  }

  async list(
    conversationId: string,
    now = this.now(),
    ttlMs = CONVERSATION_STATE_TTL_MS,
  ): Promise<ConversationStateRecord[]> {
    const rows = await this.database.toolVariables
      .where("conversationId")
      .equals(conversationId)
      .toArray();
    const expired = rows.filter((row) => now - row.updatedAt > ttlMs);
    if (expired.length > 0) {
      await this.database.toolVariables.bulkDelete(expired.map((row) => row.id));
    }
    return rows.filter((row) => now - row.updatedAt <= ttlMs).map(toStateRecord);
  }

  async clear(conversationId: string, name?: string): Promise<number> {
    if (name !== undefined) {
      const id = toolVariableRecordId(conversationId, name);
      const exists = await this.database.toolVariables.get(id);
      await this.database.toolVariables.delete(id);
      return exists === undefined ? 0 : 1;
    }
    return this.database.toolVariables.where("conversationId").equals(conversationId).delete();
  }
}
