import { type AgentRun, createId, type PageTarget, type RunId } from "@web-assist/contracts";
import { z } from "zod";

import {
  type BackgroundTabTaskEnvelope,
  BackgroundTabTaskEnvelopeSchema,
  type WebAssistDatabase,
} from "../../platform/storage/database";

const terminalStatuses = new Set<AgentRun["status"]>(["completed", "failed", "aborted"]);
const terminalEnvelopeStatuses = new Set<BackgroundTabTaskEnvelope["status"]>([
  "completed",
  "failed",
  "closed",
]);

export interface BackgroundTabTaskInput {
  url: string;
  instruction: string;
  wait: boolean;
  closeOnDone: boolean;
}

interface BackgroundTabTaskDependencies {
  openTab(url: string, active: boolean): Promise<{ id: number | undefined }>;
  closeTab(tabId: number): Promise<void>;
  waitForDocument(tabId: number): Promise<PageTarget>;
  createChildDraft(target: PageTarget): Promise<AgentRun>;
  continueChild(input: { runId: RunId; prompt: string; target: PageTarget }): Promise<AgentRun>;
  getRun(runId: RunId): Promise<AgentRun | undefined>;
  getResult(runId: RunId): Promise<string>;
  appendOutcome(
    sourceRunId: RunId,
    message: string,
    messageId: BackgroundTabTaskEnvelope["outcomeMessageId"],
  ): Promise<void>;
  subscribe(listener: (run: AgentRun) => void): () => void;
  watchTabClosed(tabId: number, listener: () => void): () => void;
  saveEnvelope(envelope: BackgroundTabTaskEnvelope): Promise<void>;
  listRecoverableEnvelopes(): Promise<BackgroundTabTaskEnvelope[]>;
  activateEnvelope(id: string): Promise<BackgroundTabTaskEnvelope | undefined>;
  settleEnvelope(id: string, status: "completed" | "failed" | "closed"): Promise<boolean>;
  claimDelivery(id: string, owner: string): Promise<BackgroundTabTaskEnvelope | undefined>;
  finalizeDelivery(id: string, owner: string): Promise<boolean>;
}

export function createBackgroundTabTaskPersistence(database: WebAssistDatabase) {
  return {
    async saveEnvelope(envelope: BackgroundTabTaskEnvelope): Promise<void> {
      await database.backgroundTabTasks.put(BackgroundTabTaskEnvelopeSchema.parse(envelope));
    },
    async listRecoverableEnvelopes(): Promise<BackgroundTabTaskEnvelope[]> {
      return (await database.backgroundTabTasks.toArray())
        .map((envelope) => BackgroundTabTaskEnvelopeSchema.parse(envelope))
        .filter((envelope) => envelope.delivery !== "finalized");
    },
    async activateEnvelope(id: string): Promise<BackgroundTabTaskEnvelope | undefined> {
      return database.transaction("rw", database.backgroundTabTasks, async () => {
        const current = await database.backgroundTabTasks.get(id);
        if (current === undefined || current.status !== "preparing") return current;
        const next = BackgroundTabTaskEnvelopeSchema.parse({
          ...current,
          status: "active",
          updatedAt: Date.now(),
        });
        await database.backgroundTabTasks.put(next);
        return next;
      });
    },
    async settleEnvelope(id: string, status: "completed" | "failed" | "closed"): Promise<boolean> {
      return database.transaction("rw", database.backgroundTabTasks, async () => {
        const current = await database.backgroundTabTasks.get(id);
        if (current === undefined || !["preparing", "active"].includes(current.status))
          return false;
        const now = Date.now();
        await database.backgroundTabTasks.put(
          BackgroundTabTaskEnvelopeSchema.parse({
            ...current,
            status,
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
    closeOnDone: z.boolean().default(true),
  })
  .strict();

export class BackgroundTabTaskService {
  constructor(private readonly dependencies: BackgroundTabTaskDependencies) {}

  async dispatch(
    sourceRunId: RunId,
    input: BackgroundTabTaskInput,
  ): Promise<Record<string, unknown>> {
    const parsed = InputSchema.parse(input);
    const tab = await this.dependencies.openTab(parsed.url, false);
    if (tab.id === undefined) throw new Error("Chrome 未返回后台标签页 ID");
    const target = await this.dependencies.waitForDocument(tab.id);
    const child = await this.dependencies.createChildDraft(target);
    const now = Date.now();
    const envelope = BackgroundTabTaskEnvelopeSchema.parse({
      id: `background-tab-task:${child.id}`,
      sourceRunId,
      childRunId: child.id,
      outcomeMessageId: createId("message"),
      instruction: parsed.instruction,
      tabId: tab.id,
      url: parsed.url,
      closeOnDone: parsed.closeOnDone,
      status: "preparing",
      delivery: "pending",
      createdAt: now,
      updatedAt: now,
    });
    await this.dependencies.saveEnvelope(envelope);
    await this.dependencies.continueChild({ runId: child.id, prompt: parsed.instruction, target });
    const active = await this.dependencies.activateEnvelope(envelope.id);
    if (!active) throw new Error("后台标签页任务信封激活失败");
    const completion = this.watch(active);
    if (!parsed.wait) {
      void completion.catch(() => undefined);
      return { status: "dispatched", runId: child.id, tabId: tab.id };
    }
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
    const envelopes = await this.dependencies.listRecoverableEnvelopes();
    await Promise.all(
      envelopes
        .filter(
          (envelope) =>
            envelope.tabId === tabId && ["preparing", "active"].includes(envelope.status),
        )
        .map((envelope) => this.settle(envelope, "closed")),
    );
  }

  private async resumePrepared(envelope: BackgroundTabTaskEnvelope): Promise<void> {
    const run = await this.dependencies.getRun(envelope.childRunId);
    if (!run) return;
    if (terminalStatuses.has(run.status)) {
      await this.settle(envelope, run.status === "completed" ? "completed" : "failed", run.status);
      return;
    }
    if (run.status === "created") {
      const target = await this.dependencies.waitForDocument(envelope.tabId);
      await this.dependencies.continueChild({
        runId: envelope.childRunId,
        prompt: envelope.instruction,
        target,
      });
    }
    const active = await this.dependencies.activateEnvelope(envelope.id);
    if (active) await this.watch(active);
  }

  private async watch(envelope: BackgroundTabTaskEnvelope): Promise<Record<string, unknown>> {
    return new Promise((resolve) => {
      let settled = false;
      let unsubscribeRun: () => void = () => undefined;
      let unsubscribeTab: () => void = () => undefined;
      const cleanup = () => {
        unsubscribeRun();
        unsubscribeTab();
      };
      const finish = (run: AgentRun) => {
        if (settled || run.id !== envelope.childRunId || !terminalStatuses.has(run.status)) return;
        settled = true;
        cleanup();
        void this.settle(envelope, run.status === "completed" ? "completed" : "failed", run.status)
          .then(resolve)
          .catch(() => resolve({ status: "failed", runId: envelope.childRunId }));
      };
      unsubscribeRun = this.dependencies.subscribe(finish);
      unsubscribeTab = this.dependencies.watchTabClosed(envelope.tabId, () => {
        if (settled) return;
        settled = true;
        cleanup();
        void this.settle(envelope, "closed").then(resolve);
      });
      void this.dependencies.getRun(envelope.childRunId).then((run) => {
        if (run) finish(run);
      });
    });
  }

  private async settle(
    envelope: BackgroundTabTaskEnvelope,
    status: "completed" | "failed" | "closed",
    resultStatus: string = status,
  ): Promise<Record<string, unknown>> {
    await this.dependencies.settleEnvelope(envelope.id, status);
    return this.deliver({ ...envelope, status, delivery: "pending" }, resultStatus);
  }

  private async deliver(
    envelope: BackgroundTabTaskEnvelope,
    resultStatus: string = envelope.status,
  ): Promise<Record<string, unknown>> {
    const owner = `worker:${crypto.randomUUID()}`;
    const claimed = await this.dependencies.claimDelivery(envelope.id, owner);
    if (!claimed) return { status: resultStatus, runId: envelope.childRunId };
    const host = new URL(claimed.url).host;
    if (claimed.status === "completed") {
      const result = await this.dependencies.getResult(claimed.childRunId);
      if (claimed.closeOnDone) await this.dependencies.closeTab(claimed.tabId);
      await this.dependencies.appendOutcome(
        claimed.sourceRunId,
        `🪟 后台任务完成 · ${host}：${result || "（无结果内容）"}`,
        claimed.outcomeMessageId,
      );
      await this.dependencies.finalizeDelivery(claimed.id, owner);
      return { status: resultStatus, runId: claimed.childRunId, result };
    }
    const message =
      claimed.status === "closed"
        ? `🪟 后台任务中止 · ${host}：任务标签页已被手动关闭`
        : `🪟 后台任务失败 · ${host}（标签页保留，可切换过去排查现场）`;
    await this.dependencies.appendOutcome(claimed.sourceRunId, message, claimed.outcomeMessageId);
    await this.dependencies.finalizeDelivery(claimed.id, owner);
    return { status: resultStatus, runId: claimed.childRunId };
  }
}
