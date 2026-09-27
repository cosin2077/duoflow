import { domainError } from "@web-assist/contracts";
import type {
  LifecycleHookFileChunkRecord,
  LifecycleHookFileStageRecord,
  LifecycleHookRuntimeGrantRecord,
  WebAssistDatabase,
} from "../../platform/storage/database";
import {
  type ConversationStateRecord,
  ConversationStateStore,
  type SaveConversationStateResult,
} from "./conversation-state";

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
  saveState(
    record: ConversationStateRecord,
    maxConversationSize: number,
  ): Promise<SaveConversationStateResult>;
  getState(
    conversationId: string,
    name: string,
    now: number,
    ttlMs: number,
  ): Promise<ConversationStateRecord | undefined>;
  listState(conversationId: string, now: number, ttlMs: number): Promise<ConversationStateRecord[]>;
  deleteState(conversationId: string, name?: string): Promise<number>;
}

export class DexieLifecycleHookRuntimePersistence implements LifecycleHookRuntimePersistence {
  private readonly conversationState: ConversationStateStore;

  constructor(private readonly database: WebAssistDatabase) {
    this.conversationState = new ConversationStateStore(database);
  }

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
        if (stage?.status !== "receiving") {
          throw domainError(
            "PERMISSION_DENIED",
            "Lifecycle Hook FileSystem stage sequence changed",
          );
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
          throw domainError(
            "PERMISSION_DENIED",
            "Lifecycle Hook FileSystem stage sequence changed",
          );
        }
        if (stage.bytes + bytes.byteLength > maxBytes) {
          throw domainError(
            "QUOTA_EXCEEDED",
            "Lifecycle Hook FileSystem stage exceeds its byte limit",
          );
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
    record: ConversationStateRecord,
    maxConversationSize: number,
  ): Promise<SaveConversationStateResult> {
    return this.conversationState.save(
      record.conversationId,
      record.name,
      record.value,
      maxConversationSize,
      record.savedAt,
    );
  }

  async getState(
    conversationId: string,
    name: string,
    now: number,
    ttlMs: number,
  ): Promise<ConversationStateRecord | undefined> {
    return this.conversationState.get(conversationId, name, now, ttlMs);
  }

  async listState(
    conversationId: string,
    now: number,
    ttlMs: number,
  ): Promise<ConversationStateRecord[]> {
    return this.conversationState.list(conversationId, now, ttlMs);
  }

  async deleteState(conversationId: string, name?: string): Promise<number> {
    return this.conversationState.clear(conversationId, name);
  }
}
