import {
  type AgentRun,
  createId,
  DomainErrorSchema,
  type PageTarget,
  type RunId,
} from "@duoflow/contracts";
import { z } from "zod";

import {
  type BackgroundTabTaskEnvelope,
  BackgroundTabTaskEnvelopeSchema,
  type DuoFlowDatabase,
} from "../../platform/storage/database";
import { type DocumentBinding, pageTargetFromDocument } from "../supervisor/document-registry";

import { type BackgroundState, backgroundState } from "./background-run";

const terminalStatuses = new Set<AgentRun["status"]>(["completed", "failed", "aborted"]);
const terminalEnvelopeStatuses = new Set<BackgroundTabTaskEnvelope["status"]>([
  "completed",
  "failed",
  "closed",
  "cancelled",
]);

export const BACKGROUND_TAB_TASK_SWEEP_ALARM = "duoflow:background-tab-task-sweep";
export const BACKGROUND_TAB_TASK_PREPARING_TTL_MS = 30 * 60 * 1_000;
export const BACKGROUND_TAB_TASK_RUNNING_TTL_MS = 7 * 24 * 60 * 60 * 1_000;
export const BACKGROUND_TAB_DOCUMENT_READY_TIMEOUT_MS = 30_000;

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
    failureReason?: string,
  ): Promise<boolean>;
  expireEnvelope(
    id: string,
    failureReason: string,
    now: number,
  ): Promise<BackgroundTabTaskEnvelope | undefined>;
  deleteEnvelope(id: string): Promise<void>;
  scheduleExpiryAlarm?(when: number): Promise<void>;
  clearExpiryAlarm?(): Promise<void>;
  claimDelivery(id: string, owner: string): Promise<BackgroundTabTaskEnvelope | undefined>;
  finalizeDelivery(id: string, owner: string): Promise<boolean>;
  /**
   * 后台投递失败的统一出口。旧实现用 .catch(() => undefined) 静默吞掉，
   * 失败只剩「什么都没发生」；这里把阶段与错误交给调用方写进 runtimeEvents / 诊断包。
   */
  reportDiagnostic?(stage: string, error: unknown): void;
  /** 将后台子任务的实时阶段透传到主会话的 activity detail，避免主界面长时间黑盒等待。 */
  reportProgress?(sourceRunId: RunId, detail: string): void;
}

/** 把 fire-and-forget 的失败收敛成一条可追溯的诊断，而不是静默丢弃。 */
function ignore(stage: string, report?: (stage: string, error: unknown) => void) {
  return (error: unknown): void => {
    report?.(stage, error);
  };
}

export function createBackgroundTabTaskPersistence(database: DuoFlowDatabase) {
  return {
    async saveEnvelope(envelope: BackgroundTabTaskEnvelope): Promise<void> {
      await database.transaction("rw", database.backgroundTabTasks, async () => {
        const current = await database.backgroundTabTasks.get(envelope.id);
        if (current !== undefined && current.status !== "preparing") throw abortError();
        await database.backgroundTabTasks.put(BackgroundTabTaskEnvelopeSchema.parse(envelope));
      });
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
      failureReason?: string,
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
            ...(failureReason === undefined ? {} : { failureReason }),
            settledAt: now,
            updatedAt: now,
          }),
        );
        return true;
      });
    },
    async expireEnvelope(
      id: string,
      failureReason: string,
      now: number,
    ): Promise<BackgroundTabTaskEnvelope | undefined> {
      return database.transaction("rw", database.backgroundTabTasks, async () => {
        const current = await database.backgroundTabTasks.get(id);
        if (current === undefined || !["preparing", "active"].includes(current.status)) {
          return undefined;
        }
        const next = BackgroundTabTaskEnvelopeSchema.parse({
          ...current,
          status: "failed",
          phase: "terminal",
          delivery: "pending",
          deliveryClaim: undefined,
          failureReason,
          settledAt: now,
          updatedAt: now,
        });
        await database.backgroundTabTasks.put(next);
        return next;
      });
    },
    async deleteEnvelope(id: string): Promise<void> {
      await database.backgroundTabTasks.delete(id);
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
  private readonly dispatchControllers = new Map<string, AbortController>();
  private readonly silentCancelledIds = new Set<string>();

  constructor(
    private readonly dependencies: BackgroundTabTaskDependencies,
    private readonly now: () => number = Date.now,
    private readonly documentReadyTimeoutMs: number = BACKGROUND_TAB_DOCUMENT_READY_TIMEOUT_MS,
  ) {}

  private readonly report = (stage: string, error: unknown): void => {
    this.dependencies.reportDiagnostic?.(stage, error);
  };

  private async waitForTabDocument(tabId: number, signal: AbortSignal): Promise<DocumentBinding> {
    signal.throwIfAborted();
    const localController = new AbortController();
    let timedOut = false;
    const onParentAbort = () => localController.abort();
    signal.addEventListener("abort", onParentAbort, { once: true });
    const timer = setTimeout(() => {
      timedOut = true;
      localController.abort();
    }, this.documentReadyTimeoutMs);
    try {
      return await abortable(
        this.dependencies.waitForDocument(tabId, localController.signal),
        localController.signal,
      );
    } catch (error) {
      if (timedOut && !signal.aborted) {
        const seconds = Math.max(1, Math.round(this.documentReadyTimeoutMs / 1_000));
        throw new Error(`后台标签页在 ${seconds} 秒内未就绪（可能目标网站无法访问或页面被拦截）`);
      }
      throw error;
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", onParentAbort);
    }
  }

  async dispatch(
    sourceRunId: RunId,
    input: BackgroundTabTaskInput,
    signal: AbortSignal = new AbortController().signal,
  ): Promise<Record<string, unknown>> {
    const parsed = InputSchema.parse(input);
    signal.throwIfAborted();
    const now = this.now();
    const envelope = BackgroundTabTaskEnvelopeSchema.parse({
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
    await this.scheduleNextExpiry();

    const dispatchController = new AbortController();
    const onParentAbort = () => dispatchController.abort();
    signal.addEventListener("abort", onParentAbort, { once: true });
    if (signal.aborted) dispatchController.abort();
    this.dispatchControllers.set(envelope.id, dispatchController);
    try {
      return await this.dispatchPreparedTask(envelope, parsed, dispatchController.signal);
    } finally {
      this.dispatchControllers.delete(envelope.id);
      signal.removeEventListener("abort", onParentAbort);
    }
  }

  private async dispatchPreparedTask(
    initialEnvelope: BackgroundTabTaskEnvelope,
    parsed: z.infer<typeof InputSchema>,
    signal: AbortSignal,
  ): Promise<Record<string, unknown>> {
    let envelope = initialEnvelope;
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
    const host = new URL(parsed.url).host;
    if (parsed.wait) {
      this.dependencies.reportProgress?.(envelope.sourceRunId, `open_tab · ${host} · 等待页面就绪`);
    }

    let target: PageTarget;
    try {
      target = pageTargetFromDocument(await this.waitForTabDocument(tab.id, signal));
    } catch (error) {
      if (!signal.aborted) {
        const reason = error instanceof Error ? error.message : String(error);
        await this.settle(envelope, "failed", "failed", reason);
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
    if (parsed.wait) {
      this.dependencies.reportProgress?.(envelope.sourceRunId, `open_tab · ${host} · 启动后台任务`);
    }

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
    await this.scheduleNextExpiry();
    let timedOut = false;
    const completion = this.watch(active, signal, {
      shouldAppendOutcome: () => !parsed.wait || parsed.awaitTerminal || timedOut,
      forwardProgress: parsed.wait ? () => !timedOut : undefined,
    });
    if (!parsed.wait) {
      void completion.catch(() => undefined);
      return { status: "dispatched", runId: child.id, tabId: tab.id };
    }
    if (parsed.awaitTerminal) return completion;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        completion,
        new Promise<Record<string, unknown>>((resolve) => {
          timer = setTimeout(() => {
            timedOut = true;
            resolve({
              status: "timeout",
              runId: child.id,
              message: "等待超时，任务仍在后台执行",
            });
          }, 4 * 60_000);
        }),
      ]);
    } finally {
      // completion 先胜出时也要清掉竞速定时器，否则它会把 Worker 多留 5 分钟。
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  async restore(): Promise<void> {
    await this.expireStaleTasks();
    for (const envelope of await this.dependencies.listRecoverableEnvelopes()) {
      if (envelope.status === "preparing")
        void this.resumePrepared(envelope).catch(ignore("background-tab:resume", this.report));
      else if (envelope.status === "active")
        void this.watch(envelope).catch(ignore("background-tab:watch", this.report));
      else void this.deliver(envelope).catch(ignore("background-tab:deliver", this.report));
    }
    await this.scheduleNextExpiry();
  }

  async expireStaleTasks(now = this.now()): Promise<void> {
    const envelopes = await (this.dependencies.listEnvelopes?.() ??
      this.dependencies.listRecoverableEnvelopes());
    const failures: unknown[] = [];
    for (const envelope of envelopes) {
      try {
        if (terminalEnvelopeStatuses.has(envelope.status)) {
          if (
            envelope.delivery === "finalized" &&
            now - envelope.createdAt > BACKGROUND_TAB_TASK_RUNNING_TTL_MS
          ) {
            await this.dependencies.deleteEnvelope(envelope.id);
            continue;
          }
          if (
            envelope.delivery === "pending" ||
            (envelope.delivery === "claimed" && (envelope.deliveryClaim?.expiresAt ?? 0) <= now)
          ) {
            await this.deliver(envelope);
          }
          continue;
        }
        if (envelope.status !== "preparing" && envelope.status !== "active") continue;
        const ttl =
          envelope.status === "preparing"
            ? BACKGROUND_TAB_TASK_PREPARING_TTL_MS
            : BACKGROUND_TAB_TASK_RUNNING_TTL_MS;
        if (now - envelope.createdAt <= ttl) continue;
        const ageLabel = envelope.status === "preparing" ? "30 分钟" : "7 天";
        const failureReason = `后台任务超过 ${ageLabel} 执行期限，未收到完成结果`;
        const expired = await this.dependencies.expireEnvelope(envelope.id, failureReason, now);
        if (!expired) continue;
        this.dispatchControllers.get(envelope.id)?.abort();
        if (expired.childRunId !== undefined) {
          await this.dependencies.stopRun(expired.childRunId).catch(() => undefined);
        }
        await this.deliver(expired);
      } catch (error) {
        failures.push(error);
      }
    }
    try {
      await this.scheduleNextExpiry();
    } catch (error) {
      failures.push(error);
    }
    if (failures.length === 1) throw failures[0];
    if (failures.length > 1) {
      throw new AggregateError(failures, "一个或多个后台标签任务清理步骤失败");
    }
  }

  private async scheduleNextExpiry(): Promise<void> {
    const schedule = this.dependencies.scheduleExpiryAlarm;
    const clear = this.dependencies.clearExpiryAlarm;
    if (schedule === undefined || clear === undefined) return;
    const now = this.now();
    const envelopes = await (this.dependencies.listEnvelopes?.() ??
      this.dependencies.listRecoverableEnvelopes());
    const deadlines = envelopes.flatMap((envelope) => {
      if (envelope.status === "preparing") {
        return [envelope.createdAt + BACKGROUND_TAB_TASK_PREPARING_TTL_MS];
      }
      if (envelope.status === "active") {
        return [envelope.createdAt + BACKGROUND_TAB_TASK_RUNNING_TTL_MS];
      }
      if (terminalEnvelopeStatuses.has(envelope.status)) {
        if (envelope.delivery === "finalized") {
          return [envelope.createdAt + BACKGROUND_TAB_TASK_RUNNING_TTL_MS];
        }
        return [envelope.deliveryClaim?.expiresAt ?? now];
      }
      return [];
    });
    const next = deadlines.length === 0 ? undefined : Math.min(...deadlines);
    if (next === undefined) {
      await clear();
      return;
    }
    await schedule(Math.max(next, now + 1_000));
  }

  async handleTabClosed(tabId: number): Promise<void> {
    const envelopes = await (this.dependencies.listEnvelopes?.() ??
      this.dependencies.listRecoverableEnvelopes());
    await Promise.all(
      envelopes
        .filter((envelope) => envelope.tabId === tabId)
        .map(async (envelope) => {
          if (["preparing", "active"].includes(envelope.status)) {
            this.dispatchControllers.get(envelope.id)?.abort();
            await this.settleClosed(envelope);
            return;
          }
          if (envelope.childRunId !== undefined && envelope.delivery === "finalized") {
            await this.dependencies.deleteChildConversation?.(envelope.childRunId);
          }
        }),
    );
    await this.scheduleNextExpiry();
  }

  async listActive(): Promise<
    Array<{
      id: string;
      sourceRunId: RunId;
      childRunId?: RunId;
      tabId?: number;
      url: string;
      host: string;
      status: "preparing" | "active";
      phase: BackgroundTabTaskEnvelope["phase"];
      state?: BackgroundState;
      createdAt: number;
    }>
  > {
    const envelopes = await this.dependencies.listRecoverableEnvelopes();
    return Promise.all(
      envelopes
        .filter(
          (envelope): envelope is BackgroundTabTaskEnvelope & { status: "preparing" | "active" } =>
            envelope.status === "preparing" || envelope.status === "active",
        )
        .map(async (envelope) => {
          const run = envelope.childRunId
            ? await this.dependencies.getRun(envelope.childRunId)
            : undefined;
          const state = run && backgroundState(run);
          let host = envelope.url;
          try {
            host = new URL(envelope.url).host;
          } catch {
            // keep raw url fallback
          }
          return {
            id: envelope.id,
            sourceRunId: envelope.sourceRunId,
            ...(envelope.childRunId === undefined ? {} : { childRunId: envelope.childRunId }),
            ...(envelope.tabId === undefined ? {} : { tabId: envelope.tabId }),
            url: envelope.url,
            host,
            status: envelope.status,
            phase: envelope.phase,
            ...(state ? { state } : {}),
            createdAt: envelope.createdAt,
          };
        }),
    );
  }

  async cancel(sourceRunId: RunId, options?: { appendOutcome?: boolean }): Promise<void> {
    const envelopes = await this.dependencies.listRecoverableEnvelopes();
    await Promise.all(
      envelopes
        .filter(
          (envelope) =>
            envelope.sourceRunId === sourceRunId &&
            ["preparing", "active"].includes(envelope.status),
        )
        .map((envelope) => this.cancelEnvelope(envelope, options)),
    );
  }

  async cancelById(envelopeId: string, options?: { appendOutcome?: boolean }): Promise<boolean> {
    const envelope = await this.dependencies.getEnvelope(envelopeId);
    if (!envelope || !["preparing", "active"].includes(envelope.status)) return false;
    await this.cancelEnvelope(envelope, options);
    return true;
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
    options?: { appendOutcome?: boolean },
  ): Promise<Record<string, unknown>> {
    if (options?.appendOutcome === false) {
      this.silentCancelledIds.add(envelope.id);
    }
    const cancelled = await this.dependencies.settleEnvelope(envelope.id, "cancelled");
    if (cancelled) this.dispatchControllers.get(envelope.id)?.abort();
    const current = await this.dependencies.getEnvelope(envelope.id);
    if (!current) throw new Error("后台标签页任务信封不存在");
    if (cancelled && envelope.childRunId !== undefined) {
      await this.dependencies.stopRun(envelope.childRunId).catch(() => undefined);
    }
    return this.deliver(current, undefined, options);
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
      await this.settle(
        envelope,
        run.status === "completed"
          ? "completed"
          : run.status === "aborted"
            ? "cancelled"
            : "failed",
        run.status,
      );
      return;
    }
    if (run.status === "created") {
      const signal = new AbortController().signal;
      try {
        const target = pageTargetFromDocument(
          await this.waitForTabDocument(envelope.tabId, signal),
        );
        await this.dependencies.continueChild(
          { runId: envelope.childRunId, prompt: envelope.instruction, target },
          signal,
        );
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        await this.settle(envelope, "failed", "failed", reason);
        return;
      }
    }
    const active = await this.dependencies.activateEnvelope(envelope.id);
    if (active) await this.watch(active);
  }

  private async watch(
    envelope: BackgroundTabTaskEnvelope,
    signal: AbortSignal = new AbortController().signal,
    options?: {
      shouldAppendOutcome?: () => boolean;
      forwardProgress?: (() => boolean) | undefined;
    },
  ): Promise<Record<string, unknown>> {
    if (envelope.childRunId === undefined || envelope.tabId === undefined) {
      return this.settle(envelope, "failed");
    }
    const childRunId = envelope.childRunId;
    const tabId = envelope.tabId;
    const host = new URL(envelope.url).host;
    let lastProgress = "";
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
      const reportChildActivity = (run: AgentRun) => {
        if (!options?.forwardProgress?.() || !this.dependencies.reportProgress) return;
        const phase = run.activity?.phase;
        const detail = run.activity?.detail?.trim();
        const stage =
          detail ||
          (phase === "requesting"
            ? "等待模型响应"
            : phase === "streaming"
              ? "正在生成回复"
              : phase === "preparing"
                ? "准备上下文"
                : phase === "tool"
                  ? "执行工具"
                  : "");
        if (!stage) return;
        const nextProgress = `open_tab · ${host} · ${stage}`;
        if (nextProgress === lastProgress) return;
        lastProgress = nextProgress;
        this.dependencies.reportProgress(envelope.sourceRunId, nextProgress);
      };
      const finish = (run: AgentRun) => {
        if (settled || run.id !== childRunId) return;
        if (!terminalStatuses.has(run.status)) {
          reportChildActivity(run);
          return;
        }
        settled = true;
        cleanup();
        const appendOutcome = options?.shouldAppendOutcome ? options.shouldAppendOutcome() : true;
        void this.settle(
          envelope,
          run.status === "completed"
            ? "completed"
            : run.status === "aborted"
              ? "cancelled"
              : "failed",
          run.status,
          undefined,
          { appendOutcome },
        )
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
    failureReason?: string,
    deliveryOptions?: { appendOutcome?: boolean },
  ): Promise<Record<string, unknown>> {
    await this.dependencies.settleEnvelope(envelope.id, status, failureReason);
    const current = await this.dependencies.getEnvelope(envelope.id);
    if (!current) throw new Error("后台标签页任务信封不存在");
    return this.deliver(
      current,
      current.status === status ? resultStatus : current.status,
      deliveryOptions,
    );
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
    options?: { appendOutcome?: boolean },
  ): Promise<Record<string, unknown>> {
    let deliveryError: unknown;
    let hasDeliveryError = false;
    let result: Record<string, unknown> | undefined;
    try {
      const owner = `worker:${crypto.randomUUID()}`;
      const claimed = await this.dependencies.claimDelivery(envelope.id, owner);
      if (claimed === undefined) {
        result = { status: resultStatus, runId: envelope.childRunId };
      } else {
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
          const taskResult = await this.dependencies.getResult(claimed.childRunId);
          if (options?.appendOutcome !== false) {
            await this.dependencies.appendOutcome(
              claimed.sourceRunId,
              `后台任务完成 · \`${host}\`：${taskResult || "（无结果内容）"}`,
              claimed.outcomeMessageId,
            );
          }
          await this.cleanupChildConversation(claimed.childRunId);
          await this.dependencies.finalizeDelivery(claimed.id, owner);
          result = { status: resultStatus, runId: claimed.childRunId, result: taskResult };
        } else {
          const message =
            claimed.status === "closed"
              ? `后台任务中止 · \`${host}\`：任务标签页已被手动关闭`
              : claimed.status === "cancelled"
                ? `后台任务中止 · \`${host}\`：任务已取消，标签页已关闭`
                : `后台任务失败 · \`${host}\`：${claimed.failureReason || "任务已终止"}`;
          const suppressOutcome =
            options?.appendOutcome === false || this.silentCancelledIds.has(claimed.id);
          if (!suppressOutcome) {
            await this.dependencies.appendOutcome(
              claimed.sourceRunId,
              message,
              claimed.outcomeMessageId,
            );
          }
          if (claimed.childRunId !== undefined) {
            await this.cleanupChildConversation(claimed.childRunId);
          }
          await this.dependencies.finalizeDelivery(claimed.id, owner);
          this.silentCancelledIds.delete(claimed.id);
          result = { status: resultStatus, runId: claimed.childRunId };
        }
      }
    } catch (error) {
      hasDeliveryError = true;
      deliveryError = error;
    }
    let scheduleError: unknown;
    let hasScheduleError = false;
    try {
      await this.scheduleNextExpiry();
    } catch (error) {
      hasScheduleError = true;
      scheduleError = error;
    }
    if (hasDeliveryError && hasScheduleError) {
      throw new AggregateError(
        [deliveryError, scheduleError],
        "后台任务结果投递和下一次期限调度均失败",
      );
    }
    if (hasDeliveryError) throw deliveryError;
    if (hasScheduleError) throw scheduleError;
    return result ?? { status: resultStatus, runId: envelope.childRunId };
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
