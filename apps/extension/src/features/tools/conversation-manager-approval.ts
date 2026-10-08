import {
  ApprovalGrantIdSchema,
  domainError,
  RunIdSchema,
  type ToolCall,
  ToolCallIdSchema,
} from "@web-assist/contracts";
import { z } from "zod";
import { isConversationManager } from "./approval-scope";
import type { DispatchContext } from "./dispatcher";
import type { SessionStorageArea } from "./grants";

const Id = z.string().min(1).max(500);
const ViewSchema = z
  .object({
    id: Id,
    uiDocumentId: Id,
    tabId: z.number().int().nonnegative().optional(),
    extensionPage: z.boolean().optional(),
    conversationId: Id.optional(),
    revision: z.number().int().nonnegative(),
  })
  .strict();
export type ConversationApprovalView = z.infer<typeof ViewSchema>;
const StoredViewSchema = ViewSchema.extend({
  verifiedRevision: z.number().int().min(-1),
  revokedAtRevision: z.number().int().nonnegative(),
  retired: z.boolean(),
});
type StoredView = z.infer<typeof StoredViewSchema>;
const PermitSchema = z
  .object({
    viewId: Id,
    approvedViewRevision: z.number().int().nonnegative(),
    conversationId: Id,
    origin: z.string().url(),
    tabId: z.number().int().nonnegative(),
    frameId: z.literal(0),
    documentId: Id,
    chromeDocumentId: Id,
    tool: z.string().refine(isConversationManager),
    definitionDigest: z.string().regex(/^[a-f0-9]{64}$/u),
    consentToolCallId: ToolCallIdSchema,
    consentRunId: RunIdSchema,
    consentGrantId: ApprovalGrantIdSchema,
  })
  .strict();
type Permit = z.infer<typeof PermitSchema>;
export type ConversationApprovalConsent = Pick<
  Permit,
  | "consentToolCallId"
  | "consentRunId"
  | "consentGrantId"
  | "conversationId"
  | "origin"
  | "tool"
  | "definitionDigest"
  | "documentId"
  | "chromeDocumentId"
>;
const StateSchema = z
  .object({
    views: z.array(StoredViewSchema).max(500),
    permits: z.array(PermitSchema).max(500),
  })
  .strict();
type State = z.infer<typeof StateSchema>;
type Descriptor = Omit<
  Permit,
  "viewId" | "approvedViewRevision" | "consentToolCallId" | "consentRunId" | "consentGrantId"
>;
const KEY = "webAssist.conversationManagerApprovals";

export class ConversationManagerApproval {
  private queue = Promise.resolve();
  private readonly intentions = new Map<string, ConversationApprovalView>();
  private readonly revocations = new Map<string, number>();
  constructor(
    private readonly storage: SessionStorageArea,
    private readonly isCurrentTarget: (context: DispatchContext) => Promise<boolean>,
    private readonly isCurrentView: (view: ConversationApprovalView) => Promise<boolean>,
    private readonly isConfirmedConsent: (consent: ConversationApprovalConsent) => Promise<boolean>,
  ) {}
  private serial<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.queue.then(operation);
    this.queue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
  private async read(): Promise<State> {
    const parsed = StateSchema.safeParse((await this.storage.get(KEY))[KEY]);
    return parsed.success ? parsed.data : { views: [], permits: [] };
  }
  private async write(state: State): Promise<void> {
    await this.storage.set({ [KEY]: state });
  }
  private trim(state: State): void {
    state.views = state.views.slice(-500);
    state.permits = state.permits
      .filter((permit) =>
        state.views.some(
          (view) =>
            view.id === permit.viewId &&
            !view.retired &&
            permit.approvedViewRevision >= view.revokedAtRevision,
        ),
      )
      .slice(-500);
  }
  /** Revoke synchronously, then persist pending state before any asynchronous sender validation. */
  noteView(input: ConversationApprovalView): Promise<void> {
    const view = ViewSchema.parse(input);
    const previous = this.intentions.get(view.id);
    // Late close/switch reports still advance revocation, without restoring old view state.
    if (!view.conversationId || (previous && previous.conversationId !== view.conversationId))
      this.revocations.set(view.id, Math.max(this.revocations.get(view.id) ?? 0, view.revision));
    if (!previous || previous.revision < view.revision) {
      this.intentions.set(view.id, view);
      if (this.intentions.size > 500) {
        const oldest = this.intentions.keys().next().value;
        if (oldest !== undefined) {
          this.intentions.delete(oldest);
          this.revocations.delete(oldest);
        }
      }
    }
    return this.serial(async () => {
      const state = await this.read();
      const old = state.views.find(({ id }) => id === view.id);
      if (old && old.revision >= view.revision) {
        const revoked = Math.max(
          this.revocations.get(view.id) ?? 0,
          old.conversationId !== view.conversationId ? view.revision : 0,
        );
        if (revoked > old.revokedAtRevision) {
          old.revokedAtRevision = revoked;
          this.revocations.set(view.id, revoked);
          this.trim(state);
          await this.write(state);
        }
        // After Worker recreation, a late report may be the first in-memory intent.
        // Keep the latest validated view while preserving the late report's revocation.
        const intent = this.intentions.get(view.id);
        if (!intent || intent.revision < old.revision) this.intentions.set(view.id, old);
        return;
      }
      const revokedAtRevision = Math.max(
        old?.revokedAtRevision ?? 0,
        this.revocations.get(view.id) ?? 0,
        old?.conversationId !== view.conversationId ? view.revision : 0,
      );
      const pending: StoredView = {
        ...view,
        verifiedRevision: old?.verifiedRevision ?? -1,
        revokedAtRevision,
        retired: old?.retired ?? false,
      };
      // Preserve the former active conversation only as pending state; it cannot authorize.
      if (old?.conversationId && view.conversationId) pending.conversationId = old.conversationId;
      else delete pending.conversationId;
      state.views = state.views.filter(({ id }) => id !== view.id);
      state.views.push(pending);
      this.trim(state);
      await this.write(state);
    });
  }
  activateView(input: ConversationApprovalView): Promise<void> {
    const view = ViewSchema.parse(input);
    const recorded = this.noteView(view);
    return recorded.then(() =>
      this.serial(async () => {
        const state = await this.read();
        const current = state.views.find(({ id }) => id === view.id);
        if (!current || current.revision !== view.revision || current.retired) return;
        current.verifiedRevision = view.revision;
        if (view.conversationId) current.conversationId = view.conversationId;
        else delete current.conversationId;
        current.revokedAtRevision = Math.max(
          current.revokedAtRevision,
          this.revocations.get(view.id) ?? 0,
        );
        // Only a validated open view supersedes its previous UI instance.
        if (view.conversationId)
          for (const sibling of state.views)
            if (sibling.id !== view.id && sibling.uiDocumentId === view.uiDocumentId)
              sibling.retired = true;
        this.trim(state);
        await this.write(state);
      }),
    );
  }
  private descriptor(call: ToolCall, context: DispatchContext): Descriptor | undefined {
    const target = context.target;
    if (
      !isConversationManager(call.name) ||
      context.source !== "user" ||
      context.surface !== "agent" ||
      context.mode === "read_only" ||
      !context.conversationId ||
      !target?.documentId ||
      !target.chromeDocumentId ||
      target.frameId !== 0
    )
      return;
    let origin: string;
    try {
      const url = new URL(context.site);
      if (!/^https?:$/u.test(url.protocol)) return;
      origin = url.origin;
    } catch {
      return;
    }
    return {
      conversationId: context.conversationId,
      origin,
      tabId: target.tabId,
      frameId: 0,
      documentId: target.documentId,
      chromeDocumentId: target.chromeDocumentId,
      tool: call.name,
      definitionDigest: call.definitionDigest,
    };
  }
  private active(view: StoredView, conversationId: string): boolean {
    const intent = this.intentions.get(view.id);
    return (
      !view.retired &&
      view.verifiedRevision === view.revision &&
      view.conversationId === conversationId &&
      (!intent || (intent.revision <= view.revision && intent.conversationId === conversationId))
    );
  }
  private permitActive(permit: Permit, view: StoredView, conversationId: string): boolean {
    return (
      this.active(view, conversationId) &&
      permit.approvedViewRevision >=
        Math.max(view.revokedAtRevision, this.revocations.get(view.id) ?? 0)
    );
  }
  allow(call: ToolCall, context: DispatchContext, viewId: string): Promise<void> {
    return this.serial(async () => {
      const descriptor = this.descriptor(call, context);
      if (
        !descriptor ||
        call.status !== "approved" ||
        !call.approvalGrantId ||
        !(await this.isCurrentTarget(context))
      )
        throw domainError("PERMISSION_DENIED", "本会话审批仅允许已明确批准的主 Agent 管理调用");
      const state = await this.read();
      const view = state.views.find(({ id }) => id === viewId);
      if (
        !view ||
        !this.active(view, descriptor.conversationId) ||
        !(await this.isCurrentView(view))
      )
        throw domainError("STALE_TARGET", "审批界面已关闭或切换对话，请重新确认");
      context.signal?.throwIfAborted();
      if (!this.active(view, descriptor.conversationId))
        throw domainError("STALE_TARGET", "审批界面已切换对话，请重新确认");
      const permit: Permit = {
        ...descriptor,
        viewId,
        approvedViewRevision: view.revision,
        consentToolCallId: call.id,
        consentRunId: call.runId,
        consentGrantId: call.approvalGrantId,
      };
      state.permits = state.permits.filter(
        (old) => !(old.viewId === viewId && old.tool === call.name),
      );
      state.permits.push(permit);
      this.trim(state);
      await this.write(state);
      if (context.signal?.aborted || !this.permitActive(permit, view, descriptor.conversationId)) {
        // Confirmation also requires the exact approved call to enter execution.
        // If this compensating write fails, an unconfirmed permit still cannot authorize.
        state.permits = state.permits.filter((item) => item !== permit);
        await this.write(state);
        context.signal?.throwIfAborted();
        throw domainError("STALE_TARGET", "审批界面已切换对话，请重新确认");
      }
    });
  }
  permits(call: ToolCall, context: DispatchContext): Promise<boolean> {
    return this.serial(async () => {
      const descriptor = this.descriptor(call, context);
      if (!descriptor || !(await this.isCurrentTarget(context))) return false;
      const state = await this.read();
      for (const permit of state.permits) {
        if (
          !Object.entries(descriptor).every(([key, value]) => permit[key as keyof Permit] === value)
        )
          continue;
        const view = state.views.find(({ id }) => id === permit.viewId);
        if (!view || !this.permitActive(permit, view, descriptor.conversationId)) continue;
        if (!(await this.isConfirmedConsent(permit)) || !(await this.isCurrentView(view))) continue;
        if (!(await this.isCurrentTarget(context))) continue;
        context.signal?.throwIfAborted();
        if (this.permitActive(permit, view, descriptor.conversationId)) return true;
      }
      return false;
    });
  }
}
