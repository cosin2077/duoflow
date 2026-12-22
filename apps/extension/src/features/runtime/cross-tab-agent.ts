import {
  type AgentBehaviorSettings,
  type AgentRun,
  type CanonicalMessage,
  type Conversation,
  domainError,
  type PageTarget,
  type QueuedInstructionId,
} from "@duoflow/contracts";
import { z } from "zod";

import {
  type CrossPageEnvelope,
  CrossPageEnvelopeSchema,
  type DuoFlowDatabase,
} from "../../platform/storage/database";
import { parseDiscriminatedActionInput } from "../agent/action-schema";
import { type DocumentBinding, pageTargetFromDocument } from "../supervisor/document-registry";

import { backgroundState } from "./background-run";

const MESSAGE_TTL_MS = 7 * 24 * 60 * 60 * 1_000;

export const CrossTabActionSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("peers") }).strict(),
  z.object({ action: z.literal("inbox") }).strict(),
  z.object({ action: z.literal("status"), id: z.string().min(1) }).strict(),
  z.object({ action: z.literal("mark_read"), id: z.string().min(1) }).strict(),
  z.object({ action: z.literal("clear") }).strict(),
  z
    .object({
      action: z.literal("send"),
      to: z.string().trim().min(1),
      payload: z.string().trim().min(1).max(2_000),
      mode: z.enum(["notify", "run", "steer"]).default("notify"),
      target_tab_id: z
        .union([
          z.number().int().nonnegative(),
          z.string().trim().regex(/^\d+$/u, "target_tab_id 必须是非负整数"),
        ])
        .transform((value) => Number(value))
        .optional(),
      conversation_mode: z.enum(["last", "active", "new", "id"]).default("last"),
      target_conv_id: z.string().trim().optional(),
      wait: z.boolean().default(false),
    })
    .strict(),
]);

const CROSS_TAB_DECLARED_KEYS = new Set([
  "action",
  "to",
  "payload",
  "mode",
  "target_tab_id",
  "conversation_mode",
  "target_conv_id",
  "wait",
  "id",
]);

type CrossTabAction = z.infer<typeof CrossTabActionSchema>;

interface CrossTabWorkflow {
  listForTab(tabId: number): Promise<CrossTabSnapshot[]>;
  createDraft(target: PageTarget): Promise<CrossTabSnapshot>;
  continueDraft(
    runId: AgentRun["id"],
    prompt: string,
    target: PageTarget,
  ): Promise<{ run: Pick<AgentRun, "id"> }>;
  continueDraftFromRuntime?(
    runId: AgentRun["id"],
    prompt: string,
    target: PageTarget,
  ): Promise<{ run: Pick<AgentRun, "id"> }>;
  enqueueInstruction(runId: AgentRun["id"], content: string): Promise<{ id: QueuedInstructionId }>;
  steer(runId: AgentRun["id"], message: string): void;
  waitForIdle(runId: AgentRun["id"]): Promise<void>;
  getSnapshot(runId: AgentRun["id"]): Promise<CrossTabSnapshot | undefined>;
}

interface CrossTabSnapshot {
  run: Pick<AgentRun, "id" | "status" | "activity">;
  conversation: Pick<Conversation, "id" | "currentRunId">;
  messages: Array<Pick<CanonicalMessage, "role" | "content">>;
}

interface CrossTabAgentDependencies {
  database: DuoFlowDatabase;
  documents: { list(): DocumentBinding[] };
  workflow: CrossTabWorkflow;
  loadSettings(): Promise<AgentBehaviorSettings>;
  notify(title: string, message: string): Promise<void>;
  now?: () => number;
}

interface ExecuteContext {
  source?: PageTarget;
}

function hostname(url: string | undefined): string {
  try {
    return url ? new URL(url).hostname : "extension";
  } catch {
    return "extension";
  }
}

export class CrossTabAgentService {
  private readonly now: () => number;

  constructor(private readonly dependencies: CrossTabAgentDependencies) {
    this.now = dependencies.now ?? Date.now;
  }

  async execute(runId: string, raw: unknown, context: ExecuteContext = {}): Promise<unknown> {
    await this.sweep();
    const input = parseDiscriminatedActionInput(CrossTabActionSchema, raw, CROSS_TAB_DECLARED_KEYS);
    if (input.action === "peers") return this.peers();
    if (!context.source) {
      throw domainError(
        "UNSUPPORTED_PAGE",
        '跨标签页邮箱需要当前会话绑定具体网页标签页（纯对话模式下仅支持 action: "peers"）',
        false,
      );
    }
    if (input.action === "status") return this.receipt(input.id, runId, context.source);
    if (input.action === "inbox") return this.inbox(context.source.tabId);
    if (input.action === "mark_read") return this.markRead(input.id, context.source.tabId);
    if (input.action === "clear") return this.clear(context.source.tabId);
    return this.send(runId, input, context.source);
  }

  private async peers(): Promise<unknown> {
    const peers = await Promise.all(
      this.dependencies.documents
        .list()
        .filter(({ frameId }) => frameId === 0)
        .map(async (binding) => {
          const snapshots = await this.dependencies.workflow.listForTab(binding.tabId);
          const active = snapshots.find(({ run }) => backgroundState(run) !== undefined);
          const latest = active ?? snapshots[0];
          return {
            hostname: hostname(binding.url),
            tab_id: String(binding.tabId),
            state: active ? "running" : "idle",
            ...(active ? { runState: backgroundState(active.run) } : {}),
            active_conversation_id: latest?.conversation.id ?? "",
            url: binding.url,
            ts: binding.registeredAt,
          };
        }),
    );
    return { ok: true, peers };
  }

  private async send(
    sourceRunId: string,
    input: Extract<CrossTabAction, { action: "send" }>,
    source: PageTarget,
  ): Promise<unknown> {
    if (input.wait && input.mode !== "run") return { ok: false, error: "wait_only_supports_run" };
    if (input.to === "*" && input.mode !== "notify") {
      return { ok: false, error: "broadcast_only_supports_notify" };
    }
    const targetTabId = input.target_tab_id;
    if (input.mode !== "notify" && targetTabId === undefined) {
      return { ok: false, error: "target_tab_required" };
    }
    const targets = this.dependencies.documents.list().filter((binding) => {
      if (binding.frameId !== 0) return false;
      if (input.to !== "*" && hostname(binding.url) !== input.to) return false;
      return targetTabId === undefined || binding.tabId === targetTabId;
    });
    if (input.mode === "notify") {
      const envelope = await this.persist(
        sourceRunId,
        source,
        {
          targetHost: input.to,
          ...(targetTabId === undefined ? {} : { targetTabId }),
        },
        input,
        "pending",
      );
      return this.deliverNotification(envelope);
    }
    if (targets.length === 0) return { ok: false, error: "target_tab_offline" };
    if (!(await this.dependencies.loadSettings()).crossTabAutoRun) {
      await this.persist(sourceRunId, source, targets[0] as DocumentBinding, input, "rejected", {
        error: "permission_required",
      });
      return { ok: false, error: "permission_required" };
    }
    const results = [];
    for (const target of targets) {
      const envelope = await this.persist(sourceRunId, source, target, input, "pending");
      results.push(await this.deliverAgent(envelope, input, pageTargetFromDocument(target)));
    }
    return results.length === 1
      ? results[0]
      : { ok: true, delivered: results.length, items: results };
  }

  private async persist(
    sourceRunId: string,
    source: PageTarget,
    target: DocumentBinding | { targetHost: string; targetTabId?: number },
    input: Extract<CrossTabAction, { action: "send" }>,
    status: CrossPageEnvelope["status"],
    patch: Partial<CrossPageEnvelope> = {},
  ): Promise<CrossPageEnvelope> {
    const now = this.now();
    const targetTabId = "tabId" in target ? target.tabId : target.targetTabId;
    const envelope = CrossPageEnvelopeSchema.parse({
      id: `cross-message:${crypto.randomUUID()}`,
      sourceRunId,
      sourceTabId: source.tabId,
      sourceHost: hostname(source.url),
      ...(targetTabId === undefined ? {} : { targetTabId }),
      targetHost: "targetHost" in target ? target.targetHost : hostname(target.url),
      mode: input.mode,
      payload: input.payload,
      status,
      createdAt: now,
      updatedAt: now,
      expiresAt: now + MESSAGE_TTL_MS,
      ...patch,
    });
    await this.dependencies.database.crossPageMailbox.put(envelope);
    return envelope;
  }

  private async update(
    envelope: CrossPageEnvelope,
    patch: Partial<CrossPageEnvelope>,
  ): Promise<CrossPageEnvelope> {
    const next = CrossPageEnvelopeSchema.parse({ ...envelope, ...patch, updatedAt: this.now() });
    await this.dependencies.database.crossPageMailbox.put(next);
    return next;
  }

  private async deliverNotification(envelope: CrossPageEnvelope): Promise<unknown> {
    await this.dependencies.notify(`来自 ${envelope.sourceHost} 的跨页面消息`, envelope.payload);
    return { ok: true, id: envelope.id, messageId: envelope.id, status: envelope.status };
  }

  private async deliverAgent(
    envelope: CrossPageEnvelope,
    input: Extract<CrossTabAction, { action: "send" }>,
    target: PageTarget,
  ): Promise<unknown> {
    const snapshots = await this.dependencies.workflow.listForTab(target.tabId);
    const active = snapshots.find(({ run }) => backgroundState(run) !== undefined);
    let selected: CrossTabSnapshot | undefined;
    if (input.conversation_mode === "new") {
      selected = await this.dependencies.workflow.createDraft(target);
    } else if (input.conversation_mode === "active") {
      selected = active;
    } else if (input.conversation_mode === "id") {
      if (!input.target_conv_id) {
        await this.update(envelope, { status: "rejected", error: "target_conversation_required" });
        return { ok: false, error: "target_conversation_required" };
      }
      selected = snapshots.find(({ conversation }) => conversation.id === input.target_conv_id);
      if (!selected) {
        await this.update(envelope, { status: "rejected", error: "conversation_not_found" });
        return { ok: false, error: "conversation_not_found" };
      }
    } else {
      selected = active ?? snapshots[0];
    }
    if (!selected) selected = await this.dependencies.workflow.createDraft(target);
    envelope = await this.update(envelope, { targetConversationId: selected.conversation.id });
    if (input.mode === "steer") {
      if (!active || active.conversation.id !== selected.conversation.id) {
        await this.update(envelope, { status: "rejected", error: "target_not_running" });
        return { ok: false, error: "target_not_running" };
      }
      this.dependencies.workflow.steer(active.run.id, envelope.payload);
      await this.update(envelope, { status: "completed", result: "steer accepted" });
      return { ok: true, id: envelope.id, status: "completed", result: "steer accepted" };
    }
    const prompt = `收到来自 ${envelope.sourceHost} 的跨页面任务：\n${envelope.payload}`;
    let targetRunId: AgentRun["id"];
    let queuedInstructionId: QueuedInstructionId | undefined;
    if (active && active.conversation.id === selected.conversation.id) {
      queuedInstructionId = (
        await this.dependencies.workflow.enqueueInstruction(active.run.id, prompt)
      ).id;
      targetRunId = active.run.id;
    } else {
      targetRunId = (
        await (this.dependencies.workflow.continueDraftFromRuntime
          ? this.dependencies.workflow.continueDraftFromRuntime(selected.run.id, prompt, target)
          : this.dependencies.workflow.continueDraft(selected.run.id, prompt, target))
      ).run.id;
    }
    envelope = await this.update(envelope, {
      status: "running",
      ...(queuedInstructionId ? { queuedInstructionId } : { targetRunId }),
    });
    if (!input.wait)
      return {
        ok: true,
        id: envelope.id,
        ...(queuedInstructionId ? { status: "queued" } : { status: "running", runId: targetRunId }),
      };
    await this.dependencies.workflow.waitForIdle(targetRunId);
    if (queuedInstructionId) {
      const queued = await this.queuedRun(envelope);
      if (!queued) return this.runReceipt(envelope);
      targetRunId = queued.id;
      envelope = await this.update(envelope, { targetRunId });
      await this.dependencies.workflow.waitForIdle(targetRunId);
    }
    const completed = await this.dependencies.workflow.getSnapshot(targetRunId);
    if (completed && backgroundState(completed.run)) {
      return {
        ok: true,
        id: envelope.id,
        status: "running",
        runId: targetRunId,
        runState: backgroundState(completed.run),
      };
    }
    if (
      completed?.conversation.currentRunId &&
      completed.conversation.currentRunId !== targetRunId
    ) {
      // A newer turn owns the conversation transcript. Never return its answer.
      return this.runReceipt(envelope);
    }
    const result =
      completed?.messages.findLast(
        (message) => message.role === "assistant" && Boolean(message.content.trim()),
      )?.content ?? "";
    const status = completed?.run.status === "completed" && result ? "completed" : "failed";
    await this.update(envelope, {
      status,
      ...(result ? { result: result.slice(0, 2_000) } : { error: "agent_result_unavailable" }),
    });
    return { ok: status === "completed", id: envelope.id, status, result };
  }

  private async queuedRun(envelope: CrossPageEnvelope) {
    if (!envelope.queuedInstructionId || !envelope.targetConversationId) return undefined;
    const runs = await this.dependencies.database.runs
      .where("conversationId")
      .equals(envelope.targetConversationId)
      .toArray();
    return runs
      .filter((run) => run.queuedInstructionId === envelope.queuedInstructionId)
      .sort((a, b) => b.createdAt - a.createdAt)[0];
  }

  private async receipt(id: string, sourceRunId: string, source: PageTarget) {
    const envelope = await this.dependencies.database.crossPageMailbox.get(id);
    if (
      !envelope ||
      envelope.sourceRunId !== sourceRunId ||
      envelope.sourceTabId !== source.tabId ||
      envelope.sourceHost !== hostname(source.url)
    ) {
      return { ok: false, error: "receipt_not_found" };
    }
    if (envelope.mode !== "run" || (!envelope.targetRunId && !envelope.queuedInstructionId))
      return { ok: true, id, status: envelope.status };
    if (!(await this.dependencies.loadSettings()).crossTabAutoRun)
      return { ok: false, error: "permission_required" };
    return this.runReceipt(envelope);
  }

  private async runReceipt(envelope: CrossPageEnvelope) {
    const run = envelope.targetRunId
      ? await this.dependencies.database.runs.get(envelope.targetRunId)
      : await this.queuedRun(envelope);
    if (
      !run &&
      envelope.queuedInstructionId &&
      (await this.dependencies.database.queuedInstructions.get(envelope.queuedInstructionId))
    )
      return { ok: true, id: envelope.id, status: "queued" };
    if (!run || run.conversationId !== envelope.targetConversationId)
      return { ok: false, id: envelope.id, error: "target_run_unavailable" };
    const state = backgroundState(run);
    return {
      ok: true,
      id: envelope.id,
      runId: run.id,
      status: state ? "running" : run.status,
      ...(state ? { runState: state } : {}),
    };
  }

  private async inbox(tabId: number): Promise<unknown> {
    const target = this.dependencies.documents
      .list()
      .find((binding) => binding.tabId === tabId && binding.frameId === 0);
    const targetHost = hostname(target?.url);
    const items = await this.dependencies.database.crossPageMailbox
      .filter(
        (item) =>
          (item.targetHost === "*" || item.targetHost === targetHost) &&
          (item.targetTabId === undefined || item.targetTabId === tabId) &&
          item.readAt === undefined,
      )
      .sortBy("createdAt");
    return {
      ok: true,
      unread: items.length,
      items: items.slice(-20).map((item) => ({
        id: item.id,
        from: item.sourceHost,
        from_tab_id: String(item.sourceTabId),
        mode: item.mode,
        payload: item.payload,
        status: item.status,
        error: item.error ?? "",
        ts: item.createdAt,
      })),
    };
  }

  private async markRead(id: string, tabId: number): Promise<unknown> {
    const envelope = await this.dependencies.database.crossPageMailbox.get(id);
    const target = this.dependencies.documents
      .list()
      .find((binding) => binding.tabId === tabId && binding.frameId === 0);
    const targetHost = hostname(target?.url);
    if (
      !envelope ||
      (envelope.targetHost !== "*" && envelope.targetHost !== targetHost) ||
      (envelope.targetTabId !== undefined && envelope.targetTabId !== tabId)
    ) {
      return { ok: true, found: false, id };
    }
    await this.update(envelope, { status: "read", readAt: this.now() });
    return { ok: true, marked: id };
  }

  private async clear(tabId: number): Promise<unknown> {
    const target = this.dependencies.documents
      .list()
      .find((binding) => binding.tabId === tabId && binding.frameId === 0);
    const targetHost = hostname(target?.url);
    const read = await this.dependencies.database.crossPageMailbox
      .filter(
        (item) =>
          (item.targetHost === "*" || item.targetHost === targetHost) &&
          (item.targetTabId === undefined || item.targetTabId === tabId) &&
          item.readAt !== undefined,
      )
      .primaryKeys();
    await this.dependencies.database.crossPageMailbox.bulkDelete(read);
    return { ok: true, cleared: read.length };
  }

  private async sweep(): Promise<void> {
    await this.dependencies.database.crossPageMailbox
      .where("expiresAt")
      .belowOrEqual(this.now())
      .delete();
  }
}
