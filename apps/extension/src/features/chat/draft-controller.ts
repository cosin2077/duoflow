import {
  type ArtifactId,
  type ConversationDraft,
  ConversationDraftSchema,
  type ConversationId,
  domainError,
} from "@duoflow/contracts";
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

interface PendingTextSave {
  timer: ReturnType<typeof setTimeout>;
  revision: number;
  text: string;
  promise: Promise<ConversationDraftView>;
  resolve: (view: ConversationDraftView) => void;
  reject: (error: unknown) => void;
}

function isStaleDraftError(error: unknown): boolean {
  if (error && typeof error === "object" && "code" in error && error.code === "STALE_TARGET") {
    return true;
  }
  return error instanceof Error && /stale/iu.test(error.message);
}

export class ConversationDraftController {
  private readonly views = new Map<ConversationId, ConversationDraftView>();
  private readonly listeners = new Map<ConversationId, Set<DraftViewListener>>();
  private readonly mutations = new Map<ConversationId, Promise<void>>();
  private readonly writeErrors = new Map<ConversationId, unknown>();
  private readonly optimisticText = new Map<ConversationId, { revision: number; text: string }>();
  private readonly pendingTextSaves = new Map<ConversationId, PendingTextSave>();
  private readonly inFlightLoads = new Map<ConversationId, Promise<ConversationDraftView>>();
  private readonly locallySeeded = new Set<ConversationId>();
  private optimisticRevision = 0;

  constructor(
    private readonly source: ConversationDraftSource,
    private readonly artifacts: Pick<ArtifactSource, "create" | "list">,
  ) {}

  getCachedView(conversationId: ConversationId): ConversationDraftView | undefined {
    return this.views.get(conversationId);
  }

  /**
   * Optimistically seed a blank canonical draft for a freshly minted local conversation ID
   * that cannot exist in persisted storage yet, so the composer renders immediately without
   * waiting on a background RPC or IndexedDB write.
   */
  seedEmpty(conversationId: ConversationId): ConversationDraftView {
    const existing = this.views.get(conversationId);
    if (existing !== undefined) return existing;
    const draft = ConversationDraftSchema.parse({
      conversationId,
      text: "",
      artifactIds: [],
      revision: 0,
      updatedAt: Date.now(),
    });
    this.locallySeeded.add(conversationId);
    return this.commitResolvedView(draft, []);
  }

  isLocallySeeded(conversationId: ConversationId): boolean {
    return this.locallySeeded.has(conversationId);
  }

  getCurrentText(conversationId: ConversationId): string | undefined {
    return (
      this.optimisticText.get(conversationId)?.text ?? this.views.get(conversationId)?.draft.text
    );
  }

  load(conversationId: ConversationId): Promise<ConversationDraftView> {
    const inFlight = this.inFlightLoads.get(conversationId);
    if (inFlight !== undefined) return inFlight;
    let settled = false;
    let request: Promise<ConversationDraftView> | undefined;
    request = (async () => {
      try {
        const draft = await this.source.get(conversationId);
        this.locallySeeded.delete(conversationId);
        const existing = this.views.get(conversationId);
        if (existing !== undefined && existing.draft.revision > draft.revision) {
          return existing;
        }
        return await this.refreshView(draft);
      } finally {
        settled = true;
        if (this.inFlightLoads.get(conversationId) === request) {
          this.inFlightLoads.delete(conversationId);
        }
      }
    })();
    if (!settled) {
      this.inFlightLoads.set(conversationId, request);
    }
    return request;
  }

  setText(
    conversationId: ConversationId,
    text: string,
    options?: { debounceMs?: number },
  ): Promise<ConversationDraftView> {
    const revision = ++this.optimisticRevision;
    this.optimisticText.set(conversationId, { revision, text });
    const current = this.views.get(conversationId);
    if (current !== undefined) {
      this.commitResolvedView({ ...current.draft, text }, current.attachments);
    }
    const debounceMs = options?.debounceMs ?? 0;
    if (debounceMs > 0) {
      const existing = this.pendingTextSaves.get(conversationId);
      if (existing) {
        clearTimeout(existing.timer);
        existing.revision = revision;
        existing.text = text;
        existing.timer = setTimeout(() => {
          this.dispatchPendingTextSave(conversationId, existing);
        }, debounceMs);
        return existing.promise;
      }
      let resolve!: (view: ConversationDraftView) => void;
      let reject!: (error: unknown) => void;
      const promise = new Promise<ConversationDraftView>((res, rej) => {
        resolve = res;
        reject = rej;
      });
      const entry: PendingTextSave = {
        timer: setTimeout(() => {
          this.dispatchPendingTextSave(conversationId, entry);
        }, debounceMs),
        revision,
        text,
        promise,
        resolve,
        reject,
      };
      this.pendingTextSaves.set(conversationId, entry);
      return promise;
    }
    const pending = this.takePendingTextSave(conversationId);
    const savePromise = this.persistText(conversationId, revision, text);
    if (pending) {
      void savePromise.then(pending.resolve, pending.reject);
    }
    return savePromise;
  }

  private takePendingTextSave(conversationId: ConversationId): PendingTextSave | undefined {
    const pending = this.pendingTextSaves.get(conversationId);
    if (!pending) return undefined;
    clearTimeout(pending.timer);
    this.pendingTextSaves.delete(conversationId);
    return pending;
  }

  private dispatchPendingTextSave(conversationId: ConversationId, entry: PendingTextSave): void {
    if (this.pendingTextSaves.get(conversationId) !== entry) return;
    this.pendingTextSaves.delete(conversationId);
    void this.persistText(conversationId, entry.revision, entry.text).then(
      entry.resolve,
      entry.reject,
    );
  }

  /**
   * Immediately dispatch any debounced text save(s) without waiting for timers,
   * so closing/switching the Side Panel or losing focus never drops recent typing.
   */
  flushPending(conversationId?: ConversationId): void {
    if (conversationId !== undefined) {
      this.flushPendingTextSaveToQueue(conversationId);
      return;
    }
    for (const id of [...this.pendingTextSaves.keys()]) {
      this.flushPendingTextSaveToQueue(id);
    }
  }

  private flushPendingTextSaveToQueue(conversationId: ConversationId): void {
    const pending = this.takePendingTextSave(conversationId);
    if (!pending) return;
    void this.persistText(conversationId, pending.revision, pending.text).then(
      pending.resolve,
      pending.reject,
    );
  }

  private persistText(
    conversationId: ConversationId,
    revision: number,
    text: string,
  ): Promise<ConversationDraftView> {
    return this.serialize(conversationId, async () => {
      // Latest-wins coalescing: if newer typing arrived while earlier mutations ran, skip this
      // obsolete intermediate write instead of queueing redundant RPCs.
      const latest = this.optimisticText.get(conversationId);
      if (latest !== undefined && latest.revision !== revision) {
        const cached = this.views.get(conversationId);
        if (cached !== undefined) return cached;
      }
      const cached = this.views.get(conversationId);
      let updated: ConversationDraft;
      if (cached !== undefined) {
        try {
          updated = await this.source.update(conversationId, cached.draft.revision, { text });
        } catch (error) {
          if (!isStaleDraftError(error)) throw error;
          const fresh = await this.source.get(conversationId);
          updated = await this.source.update(conversationId, fresh.revision, { text });
        }
      } else {
        const current = await this.source.get(conversationId);
        updated = await this.source.update(conversationId, current.revision, { text });
      }
      return this.refreshView(updated);
    }).then(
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
    this.flushPendingTextSaveToQueue(conversationId);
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
    this.flushPendingTextSaveToQueue(conversationId);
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
    this.flushPendingTextSaveToQueue(conversationId);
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
    this.flushPendingTextSaveToQueue(conversationId);
    return this.mutate(conversationId, async (current) =>
      this.source.update(conversationId, current.revision, {
        artifactIds: current.artifactIds.filter((id) => id !== artifactId),
      }),
    );
  }

  prepareSubmission(conversationId: ConversationId, text: string): Promise<ConversationDraftView> {
    const pending = this.takePendingTextSave(conversationId);
    const submitted = this.optimisticText.get(conversationId);
    const result = this.serialize(conversationId, async () => {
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
    if (pending) {
      void result.then(pending.resolve, pending.reject);
    }
    return result;
  }

  consume(
    conversationId: ConversationId,
    expectedRevision: number,
    consumed: ConsumedConversationDraft,
  ): Promise<ConversationDraftView> {
    this.flushPendingTextSaveToQueue(conversationId);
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
    return (
      this.mutations.has(conversationId) ||
      this.optimisticText.has(conversationId) ||
      this.pendingTextSaves.has(conversationId)
    );
  }

  /** Wait for queued text and attachment writes before handing a draft to another view. */
  async flush(conversationId: ConversationId): Promise<ConversationDraftView> {
    for (;;) {
      this.flushPendingTextSaveToQueue(conversationId);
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
      const cached = this.views.get(conversationId);
      if (cached !== undefined && !this.hasPendingChanges(conversationId)) return cached;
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
    this.locallySeeded.delete(draft.conversationId);
    if (draft.artifactIds.length === 0) {
      return this.commitResolvedView(draft, []);
    }
    const existing = this.views.get(draft.conversationId);
    if (existing !== undefined && existing.attachments.length > 0) {
      const cachedById = new Map(existing.attachments.map((artifact) => [artifact.id, artifact]));
      const resolved: StoredArtifact[] = [];
      let allCached = true;
      for (const id of draft.artifactIds) {
        const artifact = cachedById.get(id);
        if (artifact === undefined) {
          allCached = false;
          break;
        }
        resolved.push(artifact);
      }
      if (allCached) {
        return this.commitResolvedView(draft, resolved);
      }
    }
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
