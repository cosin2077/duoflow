import {
  type ArtifactId,
  type ConversationDraft,
  ConversationDraftSchema,
  type ConversationId,
  domainError,
} from "@duoflow/contracts";

import type { DuoFlowDatabase } from "../../platform/storage/database";
import { MAX_USER_ATTACHMENT_BYTES } from "../artifacts/limits";

export const maximumDraftAttachmentCount = 20;
export const maximumDraftAttachmentBytes = MAX_USER_ATTACHMENT_BYTES;
export const maximumDraftBytes = 50 * 1024 * 1024;

export interface ConversationDraftPatch {
  text?: string;
  artifactIds?: ArtifactId[];
}

export interface ConsumedConversationDraft {
  text: string;
  artifactIds: ArtifactId[];
}

type DraftListener = (draft: ConversationDraft) => void;

export class ConversationDraftRepository {
  private readonly listeners = new Map<ConversationId, Set<DraftListener>>();

  constructor(
    private readonly database: DuoFlowDatabase,
    private readonly now: () => number = Date.now,
  ) {}

  async get(conversationId: ConversationId): Promise<ConversationDraft> {
    const stored = await this.database.conversationDrafts.get(conversationId);
    if (stored !== undefined) return ConversationDraftSchema.parse(stored);
    return this.database.transaction("rw", this.database.conversationDrafts, async () => {
      const existing = await this.database.conversationDrafts.get(conversationId);
      if (existing !== undefined) return ConversationDraftSchema.parse(existing);
      const created = ConversationDraftSchema.parse({
        conversationId,
        text: "",
        artifactIds: [],
        revision: 0,
        updatedAt: this.now(),
      });
      await this.database.conversationDrafts.put(created);
      return created;
    });
  }

  async update(
    conversationId: ConversationId,
    expectedRevision: number,
    patch: ConversationDraftPatch,
  ): Promise<ConversationDraft> {
    this.validatePatch(patch);
    const next = await this.database.transaction(
      "rw",
      this.database.conversationDrafts,
      this.database.artifacts,
      async () => {
        const current = await this.requireCurrent(conversationId);
        this.assertRevision(current, expectedRevision);
        const candidate = ConversationDraftSchema.parse({
          ...current,
          ...patch,
          revision: current.revision + 1,
          updatedAt: this.now(),
        });
        await this.validateArtifacts(candidate.artifactIds);
        await this.database.conversationDrafts.put(candidate);
        return candidate;
      },
    );
    this.emit(next);
    return next;
  }

  async consume(
    conversationId: ConversationId,
    expectedRevision: number,
    consumed: ConsumedConversationDraft,
  ): Promise<ConversationDraft> {
    const next = await this.database.transaction(
      "rw",
      this.database.conversationDrafts,
      async () => {
        const current = await this.requireCurrent(conversationId);
        this.assertRevision(current, expectedRevision);
        if (current.text !== consumed.text) {
          throw domainError("STALE_TARGET", "Draft text changed before it was consumed");
        }
        const currentIds = new Set(current.artifactIds);
        if (consumed.artifactIds.some((id) => !currentIds.has(id))) {
          throw domainError("STALE_TARGET", "Draft attachments changed before they were consumed");
        }
        const consumedIds = new Set(consumed.artifactIds);
        const candidate = ConversationDraftSchema.parse({
          ...current,
          text: "",
          artifactIds: current.artifactIds.filter((id) => !consumedIds.has(id)),
          revision: current.revision + 1,
          updatedAt: this.now(),
        });
        await this.database.conversationDrafts.put(candidate);
        return candidate;
      },
    );
    this.emit(next);
    return next;
  }

  subscribe(conversationId: ConversationId, listener: DraftListener): () => void {
    const listeners = this.listeners.get(conversationId) ?? new Set<DraftListener>();
    listeners.add(listener);
    this.listeners.set(conversationId, listeners);
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0) this.listeners.delete(conversationId);
    };
  }

  private async requireCurrent(conversationId: ConversationId): Promise<ConversationDraft> {
    const stored = await this.database.conversationDrafts.get(conversationId);
    if (stored !== undefined) return ConversationDraftSchema.parse(stored);
    const created = ConversationDraftSchema.parse({
      conversationId,
      text: "",
      artifactIds: [],
      revision: 0,
      updatedAt: this.now(),
    });
    await this.database.conversationDrafts.put(created);
    return created;
  }

  private assertRevision(current: ConversationDraft, expectedRevision: number): void {
    if (current.revision !== expectedRevision) {
      throw domainError("STALE_TARGET", "Draft revision is stale");
    }
  }

  private async validateArtifacts(ids: ArtifactId[]): Promise<void> {
    if (ids.length > maximumDraftAttachmentCount) {
      throw domainError("INVALID_MESSAGE", "A draft can contain at most 20 attachments");
    }
    const artifacts = await this.database.artifacts.bulkGet(ids);
    if (artifacts.some((artifact) => artifact === undefined)) {
      throw domainError("INVALID_MESSAGE", "A draft attachment does not exist");
    }
    const present = artifacts.filter((artifact) => artifact !== undefined);
    if (present.some(({ size }) => size > maximumDraftAttachmentBytes)) {
      throw domainError("INVALID_MESSAGE", "A draft attachment exceeds 30 MiB");
    }
    const total = present.reduce((sum, { size }) => sum + size, 0);
    if (total > maximumDraftBytes) {
      throw domainError("INVALID_MESSAGE", "Draft attachments exceed 50 MB");
    }
  }

  private validatePatch(patch: ConversationDraftPatch): void {
    if ((patch.artifactIds?.length ?? 0) > maximumDraftAttachmentCount) {
      throw domainError("INVALID_MESSAGE", "A draft can contain at most 20 attachments");
    }
    if (
      patch.artifactIds !== undefined &&
      new Set(patch.artifactIds).size !== patch.artifactIds.length
    ) {
      throw domainError("INVALID_MESSAGE", "Draft attachments must be unique");
    }
    if ((patch.text?.length ?? 0) > 100_000) {
      throw domainError("INVALID_MESSAGE", "Draft text exceeds 100000 characters");
    }
  }

  private emit(draft: ConversationDraft): void {
    for (const listener of this.listeners.get(draft.conversationId) ?? []) listener(draft);
  }
}
