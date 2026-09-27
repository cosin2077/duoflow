import { domainError } from "@web-assist/contracts";
import type {
  LifecycleHookFileChunkRecord,
  LifecycleHookFileStageRecord,
  LifecycleHookRuntimeGrantRecord,
  LifecycleHookStateRecord,
  WebAssistDatabase,
} from "../../platform/storage/database";

export interface LifecycleHookRuntimePersistence {
  putGrant(record: LifecycleHookRuntimeGrantRecord): Promise<void>;
  getGrant(token: string): Promise<LifecycleHookRuntimeGrantRecord | undefined>;
  deleteGrant(token: string): Promise<void>;
  clearGrants(): Promise<void>;
  createStage(record: LifecycleHookFileStageRecord): Promise<void>;
  getStage(id: string): Promise<LifecycleHookFileStageRecord | undefined>;
  listStages(token: string): Promise<LifecycleHookFileStageRecord[]>;
  appendChunk(
    id: string,
    sequence: number,
    bytes: Uint8Array,
    maxBytes: number,
  ): Promise<LifecycleHookFileStageRecord>;
  getChunks(id: string): Promise<LifecycleHookFileChunkRecord[]>;
  updateStage(record: LifecycleHookFileStageRecord): Promise<void>;
  deleteStage(id: string): Promise<void>;
  cleanupExpired(now: number): Promise<void>;
  saveState(record: LifecycleHookStateRecord, maxConversationSize: number): Promise<string[]>;
  getState(
    conversationId: string,
    name: string,
    now: number,
    ttlMs: number,
  ): Promise<LifecycleHookStateRecord | undefined>;
  listState(
    conversationId: string,
    now: number,
    ttlMs: number,
  ): Promise<LifecycleHookStateRecord[]>;
  deleteState(conversationId: string, name?: string): Promise<number>;
}

export class DexieLifecycleHookRuntimePersistence implements LifecycleHookRuntimePersistence {
  constructor(private readonly database: WebAssistDatabase) {}

  async putGrant(record: LifecycleHookRuntimeGrantRecord): Promise<void> {
    await this.database.lifecycleHookRuntimeGrants.put(record);
  }

  async getGrant(token: string): Promise<LifecycleHookRuntimeGrantRecord | undefined> {
    return this.database.lifecycleHookRuntimeGrants.get(token);
  }

  async deleteGrant(token: string): Promise<void> {
    await this.database.transaction(
      "rw",
      this.database.lifecycleHookRuntimeGrants,
      this.database.lifecycleHookFileStages,
      this.database.lifecycleHookFileChunks,
      async () => {
        const stages = await this.database.lifecycleHookFileStages
          .where("token")
          .equals(token)
          .toArray();
        await this.database.lifecycleHookFileChunks.bulkDelete(
          stages.flatMap((stage) =>
            Array.from(
              { length: stage.nextSequence },
              (_, sequence) => [stage.id, sequence] as [string, number],
            ),
          ),
        );
        await this.database.lifecycleHookFileStages.where("token").equals(token).delete();
        await this.database.lifecycleHookRuntimeGrants.delete(token);
      },
    );
  }

  async clearGrants(): Promise<void> {
    await this.database.transaction(
      "rw",
      this.database.lifecycleHookRuntimeGrants,
      this.database.lifecycleHookFileStages,
      this.database.lifecycleHookFileChunks,
      async () => {
        await this.database.lifecycleHookFileChunks.clear();
        await this.database.lifecycleHookFileStages.clear();
        await this.database.lifecycleHookRuntimeGrants.clear();
      },
    );
  }

  async createStage(record: LifecycleHookFileStageRecord): Promise<void> {
    await this.database.lifecycleHookFileStages.add(record);
  }

  async getStage(id: string): Promise<LifecycleHookFileStageRecord | undefined> {
    return this.database.lifecycleHookFileStages.get(id);
  }

  async listStages(token: string): Promise<LifecycleHookFileStageRecord[]> {
    return this.database.lifecycleHookFileStages.where("token").equals(token).toArray();
  }

  async appendChunk(
    id: string,
    sequence: number,
    bytes: Uint8Array,
    maxBytes: number,
  ): Promise<LifecycleHookFileStageRecord> {
    return this.database.transaction(
      "rw",
      this.database.lifecycleHookFileStages,
      this.database.lifecycleHookFileChunks,
      async () => {
        const stage = await this.database.lifecycleHookFileStages.get(id);
        if (!stage || stage.status !== "receiving") {
            throw domainError("PERMISSION_DENIED", "Lifecycle Hook FileSystem stage sequence changed");
        }
        if (sequence < stage.nextSequence) {
          const previous = await this.database.lifecycleHookFileChunks.get([id, sequence]);
          const previousBytes = previous === undefined ? undefined : new Uint8Array(previous.bytes);
          if (
            previousBytes === undefined ||
            previousBytes.byteLength !== bytes.byteLength ||
            previousBytes.some((byte, index) => byte !== bytes[index])
          ) {
            throw domainError("INVALID_MESSAGE", "FileSystem stream 重试块与已保存内容不一致");
          }
          return stage;
        }
        if (stage.nextSequence !== sequence) {
          throw domainError("PERMISSION_DENIED", "Lifecycle Hook FileSystem stage sequence changed");
        }
        if (stage.bytes + bytes.byteLength > maxBytes) {
          throw domainError("QUOTA_EXCEEDED", "Lifecycle Hook FileSystem stage exceeds its byte limit");
        }
        await this.database.lifecycleHookFileChunks.add({
          streamId: id,
          sequence,
          bytes: bytes.slice().buffer,
        });
        const updated = {
          ...stage,
          bytes: stage.bytes + bytes.byteLength,
          nextSequence: stage.nextSequence + 1,
        };
        await this.database.lifecycleHookFileStages.put(updated);
        return updated;
      },
    );
  }

  async getChunks(id: string): Promise<LifecycleHookFileChunkRecord[]> {
    return this.database.lifecycleHookFileChunks.where("streamId").equals(id).sortBy("sequence");
  }

  async updateStage(record: LifecycleHookFileStageRecord): Promise<void> {
    await this.database.lifecycleHookFileStages.put(record);
  }

  async deleteStage(id: string): Promise<void> {
    await this.database.transaction(
      "rw",
      this.database.lifecycleHookFileStages,
      this.database.lifecycleHookFileChunks,
      async () => {
        await this.database.lifecycleHookFileChunks.where("streamId").equals(id).delete();
        await this.database.lifecycleHookFileStages.delete(id);
      },
    );
  }

  async cleanupExpired(now: number): Promise<void> {
    await this.database.transaction(
      "rw",
      this.database.lifecycleHookRuntimeGrants,
      this.database.lifecycleHookFileStages,
      this.database.lifecycleHookFileChunks,
      async () => {
        const expiredGrants = await this.database.lifecycleHookRuntimeGrants
          .where("expiresAt")
          .belowOrEqual(now)
          .toArray();
        const expiredTokens = new Set(expiredGrants.map((grant) => grant.token));
        const expiredStages = await this.database.lifecycleHookFileStages
          .where("expiresAt")
          .belowOrEqual(now)
          .toArray();
        const expiredStageIds = new Set(expiredStages.map((stage) => stage.id));
        for (const token of expiredTokens) {
          const tokenStages = await this.database.lifecycleHookFileStages
            .where("token")
            .equals(token)
            .toArray();
          for (const stage of tokenStages) expiredStageIds.add(stage.id);
        }
        for (const id of expiredStageIds) {
          await this.database.lifecycleHookFileChunks.where("streamId").equals(id).delete();
        }
        await this.database.lifecycleHookFileStages.bulkDelete([...expiredStageIds]);
        await this.database.lifecycleHookRuntimeGrants.bulkDelete([...expiredTokens]);
      },
    );
  }

  async saveState(
    record: LifecycleHookStateRecord,
    maxConversationSize: number,
  ): Promise<string[]> {
    return this.database.transaction("rw", this.database.lifecycleHookStates, async () => {
      const rows = await this.database.lifecycleHookStates
        .where("conversationId")
        .equals(record.conversationId)
        .toArray();
      const existing = rows.find((row) => row.name === record.name);
      let total =
        rows.reduce((sum, row) => sum + row.size, 0) - (existing?.size ?? 0) + record.size;
      const evicted: string[] = [];
      const candidates = rows
        .filter((row) => row.name !== record.name)
        .sort((left, right) => left.savedAt - right.savedAt);
      for (const row of candidates) {
        if (total <= maxConversationSize) break;
        total -= row.size;
        evicted.push(row.name);
        await this.database.lifecycleHookStates.delete([record.conversationId, row.name]);
      }
      if (total > maxConversationSize)
        throw new Error("Lifecycle Hook state value exceeds conversation budget");
      await this.database.lifecycleHookStates.put(record);
      return evicted;
    });
  }

  async getState(
    conversationId: string,
    name: string,
    now: number,
    ttlMs: number,
  ): Promise<LifecycleHookStateRecord | undefined> {
    const record = await this.database.lifecycleHookStates.get([conversationId, name]);
    if (!record) return undefined;
    if (now - record.savedAt > ttlMs) {
      await this.database.lifecycleHookStates.delete([conversationId, name]);
      return undefined;
    }
    return record;
  }

  async listState(
    conversationId: string,
    now: number,
    ttlMs: number,
  ): Promise<LifecycleHookStateRecord[]> {
    const rows = await this.database.lifecycleHookStates
      .where("conversationId")
      .equals(conversationId)
      .toArray();
    const expired = rows.filter((row) => now - row.savedAt > ttlMs);
    if (expired.length > 0) {
      await this.database.lifecycleHookStates.bulkDelete(
        expired.map((row) => [conversationId, row.name] as [string, string]),
      );
    }
    return rows.filter((row) => now - row.savedAt <= ttlMs);
  }

  async deleteState(conversationId: string, name?: string): Promise<number> {
    if (name !== undefined) {
      const exists = await this.database.lifecycleHookStates.get([conversationId, name]);
      await this.database.lifecycleHookStates.delete([conversationId, name]);
      return exists === undefined ? 0 : 1;
    }
    return this.database.lifecycleHookStates
      .where("conversationId")
      .equals(conversationId)
      .delete();
  }
}
