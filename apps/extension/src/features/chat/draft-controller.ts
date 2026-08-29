import {
  type ArtifactId,
  type ConversationDraft,
  type ConversationId,
  domainError,
} from "@web-assist/contracts";
import type { StoredArtifact } from "../../platform/storage/database";
import type { ArtifactSource } from "../artifacts/source";
import type { ConversationDraftSource } from "./draft-source";
import {
  type ConsumedConversationDraft,
  maximumDraftAttachmentBytes,
  maximumDraftAttachmentCount,
  maximumDraftBytes,
} from "./drafts";

export interface ConversationDraftView {
  draft: ConversationDraft;
  attachments: StoredArtifact[];
}

type DraftViewListener = (view: ConversationDraftView) => void;

export class ConversationDraftController {
  private readonly views = new Map<ConversationId, ConversationDraftView>();
  private readonly listeners = new Map<ConversationId, Set<DraftViewListener>>();
  private readonly mutations = new Map<ConversationId, Promise<void>>();
  private readonly optimisticText = new Map<ConversationId, { revision: number; text: string }>();
  private optimisticRevision = 0;

  constructor(
    private readonly source: ConversationDraftSource,
    private readonly artifacts: Pick<ArtifactSource, "create" | "list">,
  ) {}

  async load(conversationId: ConversationId): Promise<ConversationDraftView> {
    const [draft, artifacts] = await Promise.all([
      this.source.get(conversationId),
      this.artifacts.list(),
    ]);
    return this.commitView(draft, artifacts);
  }

  setText(conversationId: ConversationId, text: string): Promise<ConversationDraftView> {
    const revision = ++this.optimisticRevision;
    this.optimisticText.set(conversationId, { revision, text });
    const current = this.views.get(conversationId);
    if (current !== undefined) {
      this.commitResolvedView({ ...current.draft, text }, current.attachments);
    }
    return this.mutate(conversationId, async (draft) =>
      this.source.update(conversationId, draft.revision, { text }),
    ).then(
      (view) => {
        if (this.optimisticText.get(conversationId)?.revision !== revision) return view;
        this.optimisticText.delete(conversationId);
        return this.commitResolvedView(view.draft, view.attachments);
      },
      async (error: unknown) => {
        if (this.optimisticText.get(conversationId)?.revision === revision) {
          this.optimisticText.delete(conversationId);
          await this.load(conversationId).catch(() => undefined);
        }
        throw error;
      },
    );
  }

  async addFiles(
    conversationId: ConversationId,
    files: readonly File[],
  ): Promise<ConversationDraftView> {
    if (files.some(({ size }) => size > maximumDraftAttachmentBytes)) {
      throw domainError("INVALID_MESSAGE", "单个附件不能超过 10 MB");
    }
    return this.serialize(conversationId, async () => {
      const [current, artifacts] = await Promise.all([
        this.source.get(conversationId),
        this.artifacts.list(),
      ]);
      const byId = new Map(artifacts.map((artifact) => [artifact.id, artifact]));
      const currentAttachments = current.artifactIds.map((id) => {
        const artifact = byId.get(id);
        if (artifact === undefined) throw domainError("NOT_FOUND", "Draft attachment is missing");
        return artifact;
      });
      if (currentAttachments.length + files.length > maximumDraftAttachmentCount) {
        throw domainError("INVALID_MESSAGE", "最多只能添加 20 个附件");
      }
      const total =
        currentAttachments.reduce((sum, { size }) => sum + size, 0) +
        files.reduce((sum, { size }) => sum + size, 0);
      if (total > maximumDraftBytes) {
        throw domainError("INVALID_MESSAGE", "附件总大小不能超过 50 MB");
      }
      const created = await Promise.all(files.map((file) => this.artifacts.create(file)));
      const updated = await this.source.update(conversationId, current.revision, {
        artifactIds: [...current.artifactIds, ...created.map(({ id }) => id)],
      });
      return this.refreshView(updated);
    });
  }

  removeAttachment(
    conversationId: ConversationId,
    artifactId: ArtifactId,
  ): Promise<ConversationDraftView> {
    return this.mutate(conversationId, async (current) =>
      this.source.update(conversationId, current.revision, {
        artifactIds: current.artifactIds.filter((id) => id !== artifactId),
      }),
    );
  }

  prepareSubmission(conversationId: ConversationId, text: string): Promise<ConversationDraftView> {
    return this.serialize(conversationId, async () => {
      const current = await this.source.get(conversationId);
      if (current.text === text) return this.refreshView(current);
      return this.refreshView(await this.source.update(conversationId, current.revision, { text }));
    });
  }

  consume(
    conversationId: ConversationId,
    expectedRevision: number,
    consumed: ConsumedConversationDraft,
  ): Promise<ConversationDraftView> {
    return this.serialize(conversationId, async () => {
      const draft = await this.source.consume(conversationId, expectedRevision, consumed);
      return this.refreshView(draft);
    });
  }

  subscribe(conversationId: ConversationId, listener: DraftViewListener): () => void {
    const listeners = this.listeners.get(conversationId) ?? new Set<DraftViewListener>();
    listeners.add(listener);
    this.listeners.set(conversationId, listeners);
    const current = this.views.get(conversationId);
    if (current !== undefined) listener(current);
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0) this.listeners.delete(conversationId);
    };
  }

  private mutate(
    conversationId: ConversationId,
    update: (current: ConversationDraft) => Promise<ConversationDraft>,
  ): Promise<ConversationDraftView> {
    return this.serialize(conversationId, async () => {
      const current = await this.source.get(conversationId);
      return this.refreshView(await update(current));
    });
  }

  private async refreshView(draft: ConversationDraft): Promise<ConversationDraftView> {
    return this.commitView(draft, await this.artifacts.list());
  }

  private commitView(
    draft: ConversationDraft,
    artifacts: readonly StoredArtifact[],
  ): ConversationDraftView {
    const byId = new Map(artifacts.map((artifact) => [artifact.id, artifact]));
    const attachments = draft.artifactIds.map((id) => {
      const artifact = byId.get(id);
      if (artifact === undefined) throw domainError("NOT_FOUND", "Draft attachment is missing");
      return artifact;
    });
    return this.commitResolvedView(draft, attachments);
  }

  private commitResolvedView(
    draft: ConversationDraft,
    attachments: StoredArtifact[],
  ): ConversationDraftView {
    const projected = this.optimisticText.get(draft.conversationId);
    const view = {
      draft: projected === undefined ? draft : { ...draft, text: projected.text },
      attachments,
    };
    this.views.set(draft.conversationId, view);
    for (const listener of this.listeners.get(draft.conversationId) ?? []) listener(view);
    return view;
  }

  private serialize(
    conversationId: ConversationId,
    operation: () => Promise<ConversationDraftView>,
  ): Promise<ConversationDraftView> {
    const previous = this.mutations.get(conversationId) ?? Promise.resolve();
    const result = previous.then(operation, operation);
    const settled = result.then(
      () => undefined,
      () => undefined,
    );
    this.mutations.set(conversationId, settled);
    void settled.finally(() => {
      if (this.mutations.get(conversationId) === settled) this.mutations.delete(conversationId);
    });
    return result;
  }
}
