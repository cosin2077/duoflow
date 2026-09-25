import {
  type AgentRun,
  createId,
  DomainErrorSchema,
  type PageTarget,
  type RunId,
} from "@web-assist/contracts";
import { z } from "zod";

import {
  type BackgroundTabTaskEnvelope,
  BackgroundTabTaskEnvelopeSchema,
  type WebAssistDatabase,
} from "../../platform/storage/database";
import { type DocumentBinding, pageTargetFromDocument } from "../supervisor/document-registry";

const terminalStatuses = new Set<AgentRun["status"]>(["completed", "failed", "aborted"]);
const terminalEnvelopeStatuses = new Set<BackgroundTabTaskEnvelope["status"]>([
  "completed",
  "failed",
  "closed",
  "cancelled",
]);

interface PersistedRunCancellationDependencies {
  getRun(runId: RunId): Promise<AgentRun | undefined>;
  persistAbort(runId: RunId): Promise<void>;
  stopActiveRun(runId: RunId): Promise<void>;
}

export async function cancelPersistedRun(
  runId: RunId,
  dependencies: PersistedRunCancellationDependencies,
): Promise<void> {
  const run = await dependencies.getRun(runId);
  if (!run || terminalStatuses.has(run.status)) return;
  await dependencies.persistAbort(runId);
  try {
    await dependencies.stopActiveRun(runId);
  } catch (error) {
    const domainError = DomainErrorSchema.safeParse(error);
    if (domainError.success && domainError.data.code === "NOT_FOUND") return;
    throw error;
  }
}

export interface BackgroundTabTaskInput {
  url: string;
  instruction: string;
  wait: boolean;
  awaitTerminal?: boolean;
  remoteTaskId?: string;
}

interface BackgroundTabTaskDependencies {
  openTab(url: string, active: boolean): Promise<{ id: number | undefined }>;
  closeTab(tabId: number): Promise<void>;
  stopRun(runId: RunId): Promise<void>;
  waitForDocument(tabId: number, signal: AbortSignal): Promise<DocumentBinding>;
  createChildDraft(target: PageTarget, signal: AbortSignal): Promise<AgentRun>;
  createEphemeralChildDraft?(target: PageTarget, signal: AbortSignal): Promise<AgentRun>;
  continueChild(
    input: { runId: RunId; prompt: string; target: PageTarget },
    signal: AbortSignal,
  ): Promise<AgentRun>;
  getRun(runId: RunId): Promise<AgentRun | undefined>;
  waitForRunIdle(runId: RunId): Promise<void>;
  getResult(runId: RunId): Promise<string>;
  deleteChildConversation?(runId: RunId): Promise<void>;
  appendOutcome(
    sourceRunId: RunId,
    message: string,
    messageId: BackgroundTabTaskEnvelope["outcomeMessageId"],
  ): Promise<void>;
  reportRemoteTerminal(
    remoteTaskId: string,
    status: "completed" | "failed" | "cancelled",
  ): Promise<void>;
  subscribe(listener: (run: AgentRun) => void): () => void;
  watchTabClosed(tabId: number, listener: () => void): () => void;
  saveEnvelope(envelope: BackgroundTabTaskEnvelope): Promise<void>;
  getEnvelope(id: string): Promise<BackgroundTabTaskEnvelope | undefined>;
  listRecoverableEnvelopes(): Promise<BackgroundTabTaskEnvelope[]>;
  listEnvelopes?(): Promise<BackgroundTabTaskEnvelope[]>;
  activateEnvelope(id: string): Promise<BackgroundTabTaskEnvelope | undefined>;
  settleEnvelope(
    id: string,
    status: "completed" | "failed" | "closed" | "cancelled",
  ): Promise<boolean>;
  claimDelivery(id: string, owner: string): Promise<BackgroundTabTaskEnvelope | undefined>;
  finalizeDelivery(id: string, owner: string): Promise<boolean>;
}

export function createBackgroundTabTaskPersistence(database: WebAssistDatabase) {
  return {
    async saveEnvelope(envelope: BackgroundTabTaskEnvelope): Promise<void> {
      await database.backgroundTabTasks.put(BackgroundTabTaskEnvelopeSchema.parse(envelope));
    },
    async getEnvelope(id: string): Promise<BackgroundTabTaskEnvelope | undefined> {
      const envelope = await database.backgroundTabTasks.get(id);
      return envelope === undefined ? undefined : BackgroundTabTaskEnvelopeSchema.parse(envelope);
    },
    async listRecoverableEnvelopes(): Promise<BackgroundTabTaskEnvelope[]> {
      return (await database.backgroundTabTasks.toArray())
        .map((envelope) => BackgroundTabTaskEnvelopeSchema.parse(envelope))
        .filter((envelope) => envelope.delivery !== "finalized");
    },
    async listEnvelopes(): Promise<BackgroundTabTaskEnvelope[]> {
      return (await database.backgroundTabTasks.toArray()).map((envelope) =>
        BackgroundTabTaskEnvelopeSchema.parse(envelope),
      );
    },
    async activateEnvelope(id: string): Promise<BackgroundTabTaskEnvelope | undefined> {
      return database.transaction("rw", database.backgroundTabTasks, async () => {
        const current = await database.backgroundTabTasks.get(id);
        if (current === undefined || current.status !== "preparing") return current;
        const next = BackgroundTabTaskEnvelopeSchema.parse({
          ...current,
          status: "active",
          phase: "monitoring",
          updatedAt: Date.now(),
        });
        await database.backgroundTabTasks.put(next);
        return next;
      });
    },
    async settleEnvelope(
      id: string,
      status: "completed" | "failed" | "closed" | "cancelled",
    ): Promise<boolean> {
      return database.transaction("rw", database.backgroundTabTasks, async () => {
        const current = await database.backgroundTabTasks.get(id);
        if (current === undefined || !["preparing", "active"].includes(current.status))
          return false;
        const now = Date.now();
        await database.backgroundTabTasks.put(
          BackgroundTabTaskEnvelopeSchema.parse({
            ...current,
            status,
            phase: "terminal",
            delivery: "pending",
            deliveryClaim: undefined,
            settledAt: now,
            updatedAt: now,
          }),
        );
        return true;
      });
    },
    async claimDelivery(id: string, owner: string): Promise<BackgroundTabTaskEnvelope | undefined> {
      return database.transaction("rw", database.backgroundTabTasks, async () => {
        const current = await database.backgroundTabTasks.get(id);
        const now = Date.now();
        if (
          current === undefined ||
          !terminalEnvelopeStatuses.has(current.status) ||
          current.delivery === "finalized" ||
          (current.delivery === "claimed" && (current.deliveryClaim?.expiresAt ?? 0) > now)
        )
          return undefined;
        const next = BackgroundTabTaskEnvelopeSchema.parse({
          ...current,
          delivery: "claimed",
          deliveryClaim: { owner, claimedAt: now, expiresAt: now + 30_000 },
          updatedAt: now,
        });
        await database.backgroundTabTasks.put(next);
        return next;
      });
    },
    async finalizeDelivery(id: string, owner: string): Promise<boolean> {
      return database.transaction("rw", database.backgroundTabTasks, async () => {
        const current = await database.backgroundTabTasks.get(id);
        if (current?.deliveryClaim?.owner !== owner) return false;
        await database.backgroundTabTasks.put(
          BackgroundTabTaskEnvelopeSchema.parse({
            ...current,
            delivery: "finalized",
            deliveryClaim: undefined,
            updatedAt: Date.now(),
          }),
        );
        return true;
      });
    },
  };
}

const InputSchema = z
  .object({
    url: z.url().refine((url) => /^https?:\/\//iu.test(url), "HTTP(S) required"),
    instruction: z.string().trim().min(1).max(32_000),
    wait: z.boolean().default(false),
    awaitTerminal: z.boolean().default(false),
    remoteTaskId: z.string().min(1).optional(),
  })
  .strict();

function abortError(): DOMException {
  return new DOMException("Background task phase aborted", "AbortError");
}

async function abortable<T>(operation: Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted();
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(abortError());
    signal.addEventListener("abort", abort, { once: true });
    operation.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

export class BackgroundTabTaskService {
  constructor(private readonly dependencies: BackgroundTabTaskDependencies) {}

  async dispatch(
    sourceRunId: RunId,
    input: BackgroundTabTaskInput,
    signal: AbortSignal = new AbortController().signal,
  ): Promise<Record<string, unknown>> {
    const parsed = InputSchema.parse(input);
    signal.throwIfAborted();
    const now = Date.now();
    let envelope = BackgroundTabTaskEnvelopeSchema.parse({
      id: `background-tab-task:${parsed.remoteTaskId ?? crypto.randomUUID()}`,
      sourceRunId,
      outcomeMessageId: createId("message"),
      instruction: parsed.instruction,
      ...(parsed.remoteTaskId === undefined ? {} : { remoteTaskId: parsed.remoteTaskId }),
      url: parsed.url,
      closeOnDone: true,
      status: "preparing",
      phase: "opening",
      delivery: "pending",
      createdAt: now,
      updatedAt: now,
    });
    await this.dependencies.saveEnvelope(envelope);

    const opening = this.dependencies.openTab(parsed.url, false);
    let tab: { id: number | undefined };
    try {
      tab = await abortable(opening, signal);
    } catch (error) {
      if (signal.aborted) {
        void opening
          .then((lateTab) =>
            lateTab.id === undefined
              ? undefined
              : this.dependencies.closeTab(lateTab.id).catch(() => undefined),
          )
          .catch(() => undefined);
        return this.settle(envelope, "cancelled");
      }
      await this.settle(envelope, "failed");
      throw error;
    }
    if (tab.id === undefined) {
      await this.settle(envelope, "failed");
      throw new Error("Chrome 未返回后台标签页 ID");
    }
    envelope = BackgroundTabTaskEnvelopeSchema.parse({
      ...envelope,
      tabId: tab.id,
      phase: "waiting-document",
      updatedAt: Date.now(),
    });
    await this.dependencies.saveEnvelope(envelope);

    let target: PageTarget;
    try {
      target = pageTargetFromDocument(
        await abortable(this.dependencies.waitForDocument(tab.id, signal), signal),
      );
    } catch (error) {
      if (!signal.aborted) {
        await this.settle(envelope, "failed");
        throw error;
      }
      return this.settle(envelope, "cancelled");
    }

    envelope = BackgroundTabTaskEnvelopeSchema.parse({
      ...envelope,
      phase: "creating-draft",
      updatedAt: Date.now(),
    });
    await this.dependencies.saveEnvelope(envelope);

    const creating = (
      this.dependencies.createEphemeralChildDraft ?? this.dependencies.createChildDraft
    )(target, signal);
    let child: AgentRun;
    try {
      child = await abortable(creating, signal);
    } catch (error) {
      if (!signal.aborted) {
        await this.settle(envelope, "failed");
        throw error;
      }
      void creating
        .then((lateChild) => this.dependencies.stopRun(lateChild.id).catch(() => undefined))
        .catch(() => undefined);
      return this.settle(envelope, "cancelled");
    }
    envelope = BackgroundTabTaskEnvelopeSchema.parse({
      ...envelope,
      childRunId: child.id,
      phase: "continuing",
      updatedAt: Date.now(),
    });
    await this.dependencies.saveEnvelope(envelope);

    const continuation = this.dependencies.continueChild(
      { runId: child.id, prompt: parsed.instruction, target },
      signal,
    );
    try {
      await abortable(continuation, signal);
    } catch (error) {
      if (!signal.aborted) {
        await this.settle(envelope, "failed");
        throw error;
      }
      await this.dependencies.stopRun(child.id).catch(() => undefined);
      void continuation
        .then((lateRun) => this.dependencies.stopRun(lateRun.id).catch(() => undefined))
        .catch(() => undefined);
      return this.settle(envelope, "cancelled");
    }
    const active = await this.dependencies.activateEnvelope(envelope.id);
    if (!active) {
      await this.settle(envelope, "failed");
      throw new Error("后台标签页任务信封激活失败");
    }
    const completion = this.watch(active, signal);
    if (!parsed.wait) {
      void completion.catch(() => undefined);
      return { status: "dispatched", runId: child.id, tabId: tab.id };
    }
    if (parsed.awaitTerminal) return completion;
    return Promise.race([
      completion,
      new Promise<Record<string, unknown>>((resolve) =>
        setTimeout(
          () =>
            resolve({ status: "timeout", runId: child.id, message: "等待超时，任务仍在后台执行" }),
          5 * 60_000,
        ),
      ),
    ]);
  }

  async restore(): Promise<void> {
    for (const envelope of await this.dependencies.listRecoverableEnvelopes()) {
      if (envelope.status === "preparing")
        void this.resumePrepared(envelope).catch(() => undefined);
      else if (envelope.status === "active") void this.watch(envelope).catch(() => undefined);
      else void this.deliver(envelope).catch(() => undefined);
    }
  }

  async handleTabClosed(tabId: number): Promise<void> {
    const envelopes = await (this.dependencies.listEnvelopes?.() ??
      this.dependencies.listRecoverableEnvelopes());
    await Promise.all(
      envelopes
        .filter((envelope) => envelope.tabId === tabId)
        .map(async (envelope) => {
          if (["preparing", "active"].includes(envelope.status)) {
            await this.settleClosed(envelope);
            return;
          }
          if (envelope.childRunId !== undefined && envelope.delivery === "finalized") {
            await this.dependencies.deleteChildConversation?.(envelope.childRunId);
          }
        }),
    );
  }

  async cancel(sourceRunId: RunId): Promise<void> {
    const envelopes = await this.dependencies.listRecoverableEnvelopes();
    await Promise.all(
      envelopes
        .filter(
          (envelope) =>
            envelope.sourceRunId === sourceRunId &&
            ["preparing", "active"].includes(envelope.status),
        )
        .map((envelope) => this.cancelEnvelope(envelope)),
    );
  }

  async cancelRemoteTask(remoteTaskId: string): Promise<void> {
    const envelopes = await this.dependencies.listRecoverableEnvelopes();
    await Promise.all(
      envelopes
        .filter(
          (envelope) =>
            envelope.remoteTaskId === remoteTaskId &&
            ["preparing", "active"].includes(envelope.status),
        )
        .map((envelope) => this.cancelEnvelope(envelope)),
    );
  }

  private async cancelEnvelope(
    envelope: BackgroundTabTaskEnvelope,
  ): Promise<Record<string, unknown>> {
    const cancelled = await this.dependencies.settleEnvelope(envelope.id, "cancelled");
    const current = await this.dependencies.getEnvelope(envelope.id);
    if (!current) throw new Error("后台标签页任务信封不存在");
    if (cancelled && envelope.childRunId !== undefined) {
      await this.dependencies.stopRun(envelope.childRunId).catch(() => undefined);
    }
    return this.deliver(current);
  }

  private async resumePrepared(envelope: BackgroundTabTaskEnvelope): Promise<void> {
    if (envelope.childRunId === undefined || envelope.tabId === undefined) {
      if (envelope.childRunId !== undefined) {
        await this.dependencies.stopRun(envelope.childRunId).catch(() => undefined);
      }
      if (envelope.tabId !== undefined) {
        await this.dependencies.closeTab(envelope.tabId).catch(() => undefined);
      }
      await this.settle(envelope, "failed");
      return;
    }
    const run = await this.dependencies.getRun(envelope.childRunId);
    if (!run) return;
    if (terminalStatuses.has(run.status)) {
      await this.settle(envelope, run.status === "completed" ? "completed" : "failed", run.status);
      return;
    }
    if (run.status === "created") {
      const signal = new AbortController().signal;
      try {
        const target = pageTargetFromDocument(
          await this.dependencies.waitForDocument(envelope.tabId, signal),
        );
        await this.dependencies.continueChild(
          { runId: envelope.childRunId, prompt: envelope.instruction, target },
          signal,
        );
      } catch {
        await this.settle(envelope, "failed");
        return;
      }
    }
    const active = await this.dependencies.activateEnvelope(envelope.id);
    if (active) await this.watch(active);
  }

  private async watch(
    envelope: BackgroundTabTaskEnvelope,
    signal: AbortSignal = new AbortController().signal,
  ): Promise<Record<string, unknown>> {
    if (envelope.childRunId === undefined || envelope.tabId === undefined) {
      return this.settle(envelope, "failed");
    }
    const childRunId = envelope.childRunId;
    const tabId = envelope.tabId;
    return new Promise((resolve, reject) => {
      let settled = false;
      let unsubscribeRun: () => void = () => undefined;
      let unsubscribeTab: () => void = () => undefined;
      const abort = () => {
        if (settled) return;
        settled = true;
        cleanup();
        void this.dependencies.stopRun(childRunId).catch(() => undefined);
        void this.settle(envelope, "cancelled").then(resolve, reject);
      };
      const cleanup = () => {
        unsubscribeRun();
        unsubscribeTab();
        signal.removeEventListener("abort", abort);
      };
      const finish = (run: AgentRun) => {
        if (settled || run.id !== childRunId || !terminalStatuses.has(run.status)) return;
        settled = true;
        cleanup();
        void this.settle(envelope, run.status === "completed" ? "completed" : "failed", run.status)
          .then(resolve)
          .catch(reject);
      };
      unsubscribeRun = this.dependencies.subscribe(finish);
      unsubscribeTab = this.dependencies.watchTabClosed(tabId, () => {
        if (settled) return;
        settled = true;
        cleanup();
        void this.settleClosed(envelope).then(resolve, reject);
      });
      signal.addEventListener("abort", abort, { once: true });
      if (signal.aborted) abort();
      void this.dependencies.getRun(childRunId).then((run) => {
        if (run) finish(run);
      });
    });
  }

  private async settle(
    envelope: BackgroundTabTaskEnvelope,
    status: "completed" | "failed" | "closed" | "cancelled",
    resultStatus: string = status,
  ): Promise<Record<string, unknown>> {
    await this.dependencies.settleEnvelope(envelope.id, status);
    const current = await this.dependencies.getEnvelope(envelope.id);
    if (!current) throw new Error("后台标签页任务信封不存在");
    return this.deliver(current, current.status === status ? resultStatus : current.status);
  }

  private async settleClosed(
    envelope: BackgroundTabTaskEnvelope,
  ): Promise<Record<string, unknown>> {
    const settled = await this.dependencies.settleEnvelope(envelope.id, "closed");
    const current = await this.dependencies.getEnvelope(envelope.id);
    if (!current) throw new Error("后台标签页任务信封不存在");
    if (settled && envelope.childRunId !== undefined) {
      await this.dependencies.stopRun(envelope.childRunId).catch(() => undefined);
    }
    return this.deliver(current, current.status);
  }

  private async deliver(
    envelope: BackgroundTabTaskEnvelope,
    resultStatus: string = envelope.status,
  ): Promise<Record<string, unknown>> {
    const owner = `worker:${crypto.randomUUID()}`;
    const claimed = await this.dependencies.claimDelivery(envelope.id, owner);
    if (!claimed) return { status: resultStatus, runId: envelope.childRunId };
    if (claimed.status !== "closed" && claimed.tabId !== undefined) {
      await this.dependencies.closeTab(claimed.tabId).catch(() => undefined);
    }
    if (claimed.remoteTaskId !== undefined) {
      await this.dependencies.reportRemoteTerminal(
        claimed.remoteTaskId,
        claimed.status === "completed"
          ? "completed"
          : claimed.status === "cancelled" || claimed.status === "closed"
            ? "cancelled"
            : "failed",
      );
    }
    const host = new URL(claimed.url).host;
    if (claimed.status === "completed") {
      if (claimed.childRunId === undefined) {
        throw new Error("后台标签页任务缺少 child Run");
      }
      const result = await this.dependencies.getResult(claimed.childRunId);
      await this.dependencies.appendOutcome(
        claimed.sourceRunId,
        `🪟 后台任务完成 · ${host}：${result || "（无结果内容）"}`,
        claimed.outcomeMessageId,
      );
      await this.cleanupChildConversation(claimed.childRunId);
      await this.dependencies.finalizeDelivery(claimed.id, owner);
      return { status: resultStatus, runId: claimed.childRunId, result };
    }
    const message =
      claimed.status === "closed"
        ? `🪟 后台任务中止 · ${host}：任务标签页已被手动关闭`
        : claimed.status === "cancelled"
          ? `🪟 后台任务中止 · ${host}：任务已取消，标签页已关闭`
          : `🪟 后台任务失败 · ${host}（任务已终止）`;
    await this.dependencies.appendOutcome(claimed.sourceRunId, message, claimed.outcomeMessageId);
    if (claimed.childRunId !== undefined) {
      await this.cleanupChildConversation(claimed.childRunId);
    }
    await this.dependencies.finalizeDelivery(claimed.id, owner);
    return { status: resultStatus, runId: claimed.childRunId };
  }

  private async cleanupChildConversation(runId: RunId): Promise<void> {
    const cleanup = this.dependencies.deleteChildConversation;
    if (cleanup === undefined) return;
    await this.dependencies.waitForRunIdle(runId);
    if (!(await this.dependencies.getRun(runId))) return;
    try {
      await cleanup(runId);
    } catch (error) {
      const domainError = DomainErrorSchema.safeParse(error);
      if (!domainError.success || domainError.data.code !== "NOT_FOUND") throw error;
    }
  }
}
