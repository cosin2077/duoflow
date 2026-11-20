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
  attachmentWarnings?: string[];
}

type DraftViewListener = (view: ConversationDraftView) => void;

export class ConversationDraftController {
  private readonly views = new Map<ConversationId, ConversationDraftView>();
  private readonly listeners = new Map<ConversationId, Set<DraftViewListener>>();
  private readonly mutations = new Map<ConversationId, Promise<void>>();
  private readonly writeErrors = new Map<ConversationId, unknown>();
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
          await this.load(conversationId).catch(() => undefined);
        }
        throw error;
      },
    );
  }

  /** Consume only the acknowledged command; a late receipt cannot erase newer typing. */
  clearCommand(
    conversationId: ConversationId,
    submittedText: string,
  ): Promise<ConversationDraftView> {
    return this.serialize(conversationId, async () => {
      const draft = await this.source.get(conversationId);
      const visible = this.optimisticText.get(conversationId)?.text ?? draft.text;
      if (visible.trim() !== submittedText.trim() || draft.text.trim() !== submittedText.trim())
        return this.refreshView(draft);
      try {
        return this.refreshView(
          await this.source.consume(conversationId, draft.revision, {
            text: draft.text,
            artifactIds: [],
          }),
        );
      } catch (error) {
        if (error && typeof error === "object" && "code" in error && error.code === "STALE_TARGET")
          return this.load(conversationId);
        throw error;
      }
    });
  }

  async addFiles(
    conversationId: ConversationId,
    files: readonly File[],
  ): Promise<ConversationDraftView> {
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
      let count = currentAttachments.length;
      let total = currentAttachments.reduce((sum, { size }) => sum + size, 0);
      const accepted: File[] = [];
      const warnings: string[] = [];
      for (const file of files) {
        if (file.size > maximumDraftAttachmentBytes) {
          warnings.push(`${file.name}：单个附件不能超过 30 MiB`);
        } else if (count >= maximumDraftAttachmentCount) {
          warnings.push(`${file.name}：草稿最多只能添加 20 个附件`);
        } else if (total + file.size > maximumDraftBytes) {
          warnings.push(`${file.name}：附件总大小不能超过 50 MB`);
        } else {
          accepted.push(file);
          count += 1;
          total += file.size;
        }
      }
      if (accepted.length === 0) {
        if (warnings.length > 0) throw domainError("INVALID_MESSAGE", warnings.join("；"));
        return this.refreshView(current);
      }
      const settled = await Promise.allSettled(accepted.map((file) => this.artifacts.create(file)));
      const created = settled.flatMap((result, index) => {
        if (result.status === "fulfilled") return [result.value];
        const reason = result.reason;
        warnings.push(
          `${accepted[index]?.name ?? "附件"}：${
            reason instanceof Error ? reason.message : "保存失败"
          }`,
        );
        return [];
      });
      if (created.length === 0) {
        throw new Error(warnings.join("；") || "所有附件均未能保存");
      }
      const updated = await this.source.update(conversationId, current.revision, {
        artifactIds: [...current.artifactIds, ...created.map(({ id }) => id)],
      });
      const view = await this.refreshView(updated);
      return warnings.length === 0 ? view : { ...view, attachmentWarnings: warnings };
    });
  }

  addArtifactId(
    conversationId: ConversationId,
    artifactId: ArtifactId,
  ): Promise<ConversationDraftView> {
    return this.mutate(conversationId, async (current) => {
      if (current.artifactIds.includes(artifactId)) return current;
      return this.source.update(conversationId, current.revision, {
        artifactIds: [...current.artifactIds, artifactId],
      });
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
    const submitted = this.optimisticText.get(conversationId);
    return this.serialize(conversationId, async () => {
      const current = await this.source.get(conversationId);
      const draft =
        current.text === text
          ? current
          : await this.source.update(conversationId, current.revision, { text });
      if (submitted && this.optimisticText.get(conversationId)?.revision === submitted.revision)
        this.optimisticText.delete(conversationId);
      const view = await this.refreshView(draft);
      // Send the saved command, while the UI may already project newer typing.
      return { ...view, draft };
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

  hasPendingChanges(conversationId: ConversationId): boolean {
    return this.mutations.has(conversationId) || this.optimisticText.has(conversationId);
  }

  /** Wait for queued text and attachment writes before handing a draft to another view. */
  async flush(conversationId: ConversationId): Promise<ConversationDraftView> {
    for (;;) {
      while (this.mutations.has(conversationId)) {
        await this.mutations.get(conversationId);
      }
      // Attachment writes cannot acknowledge an earlier failed text write.
      const unsaved = this.optimisticText.get(conversationId);
      if (unsaved) {
        await this.setText(conversationId, unsaved.text);
        continue;
      }
      if (this.writeErrors.has(conversationId)) throw this.writeErrors.get(conversationId);
      const view = await this.load(conversationId);
      if (!this.hasPendingChanges(conversationId)) return view;
    }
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
      () => {
        this.writeErrors.delete(conversationId);
      },
      (error: unknown) => {
        this.writeErrors.set(conversationId, error);
      },
    );
    this.mutations.set(conversationId, settled);
    void settled.finally(() => {
      if (this.mutations.get(conversationId) === settled) this.mutations.delete(conversationId);
    });
    return result;
  }
}
