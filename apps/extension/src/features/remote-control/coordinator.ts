import {
  ConversationIdSchema,
  type RemotePublicTask,
  type RemoteTask,
  type SettingsSnapshot,
} from "@web-assist/contracts";
import type {
  RemoteOutboxRecord,
  StoredRemoteTask,
  WebAssistDatabase,
} from "../../platform/storage/database";
import type {
  ConversationRepository,
  RemoteControlTaskRepository,
} from "../../platform/storage/repositories";
import { remoteControlConnectionFingerprint } from "../../platform/storage/settings";
import type { AgentWorkflow } from "../agent/workflow";
import { cancelPersistedRun } from "../runtime/background-tab-task";
import type { RuntimeEventBus } from "../runtime/event-bus";
import { type DocumentRegistry, pageTargetFromDocument } from "../supervisor/document-registry";
import type { AgentSupervisor } from "../supervisor/supervisor";
import {
  getOrCreateRemoteClientId,
  type RemoteClientIdStorage,
  RemoteControlClient,
  type RemoteControlClientOptions,
} from "./client";
import { RemoteTaskExecutor } from "./executor";
import { PreparedRemoteTargetStore, type PreparedRunOwnership } from "./prepared-targets";
import { recoverRemoteControlState, reportRecoveredRunTerminal } from "./recovery";
import { executeRemoteAgentRun } from "./run-execution";

type RemoteTerminalType = "completed" | "failed" | "cancelled";

interface RemoteControlTransport {
  start(beforePull?: () => Promise<void>): Promise<void>;
  stop(): void;
  report(
    taskId: string,
    executionToken: string,
    type: RemoteTerminalType,
    payload: Record<string, unknown>,
    sequence?: number,
  ): Promise<number>;
  release(taskId: string): void;
  recoverAcceptance(input: unknown): Promise<RemoteTask>;
  heartbeat(): Promise<void>;
  pull(waitMs?: number): Promise<void>;
}

interface RemoteControlTabs {
  create(properties: { url: string; active: boolean }): Promise<{ id: number | undefined }>;
  remove(tabId: number): Promise<void>;
  get(tabId: number): Promise<{ title: string | undefined }>;
  queryActive(): Promise<Array<{ id: number | undefined }>>;
}

interface RemoteControlCoordinatorOptions {
  database: WebAssistDatabase;
  documents: DocumentRegistry;
  extensionId: string;
  clientIdStorage: RemoteClientIdStorage;
  loadSettings(): Promise<SettingsSnapshot>;
  remoteTasks: Pick<
    RemoteControlTaskRepository,
    | "receive"
    | "receiveClaim"
    | "savePreparedTab"
    | "prepare"
    | "discardPrepared"
    | "claimExecution"
    | "listRecoverable"
    | "refreshAcceptance"
    | "allocateSequence"
    | "recordTerminal"
    | "acknowledgeTerminal"
  >;
  runtimeEvents: Pick<RuntimeEventBus, "emit">;
  supervisor: Promise<Pick<AgentSupervisor, "getRun" | "transition" | "subscribeSnapshots">>;
  loadWorkflow(): Promise<AgentWorkflow>;
  tabs: RemoteControlTabs;
  createConversationRepository(database: WebAssistDatabase): Pick<ConversationRepository, "get">;
  createClient?(options: RemoteControlClientOptions): RemoteControlTransport;
}

export class RemoteControlCoordinator {
  private readonly preparedTargets: PreparedRemoteTargetStore;
  private readonly executor: RemoteTaskExecutor;
  private transport: RemoteControlTransport | undefined;
  private readonly recoveredExecutions = new Map<string, AbortController>();
  private pendingRecoveryTaskIds = new Set<string>();
  private generation = 0;
  private started = false;

  constructor(private readonly options: RemoteControlCoordinatorOptions) {
    this.preparedTargets = new PreparedRemoteTargetStore({
      deleteConversation: (runId) =>
        this.options.loadWorkflow().then((workflow) => workflow.deleteConversation(runId)),
      discardDraft: (runId) =>
        this.options.loadWorkflow().then((workflow) => workflow.discardDraft(runId)),
      closeTab: (tabId) => this.options.tabs.remove(tabId),
    });
    this.executor = new RemoteTaskExecutor({
      run: (task, signal) => this.runTask(task, signal),
      steer: (task) => this.steerTask(task),
      openRun: (taskId, input, signal) => this.openRun(taskId, input, signal),
      claimExecution: (taskId) => this.options.remoteTasks.claimExecution(taskId),
      completeExecution: (taskId) => this.recordTerminal(taskId, "completed", {}),
      failExecution: (taskId, error) => this.recordTerminal(taskId, "failed", { error }),
      cancelExecution: (taskId) => this.recordTerminal(taskId, "cancelled", {}),
    });
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    void this.reconcile().catch(() => undefined);
    void this.options.supervisor
      .then((supervisor) =>
        supervisor.subscribeSnapshots((run) => {
          void reportRecoveredRunTerminal(run, {
            listRecoverable: () => this.options.remoteTasks.listRecoverable(),
            reportTerminal: (taskId, status, payload) =>
              this.recordTerminal(taskId, status, payload),
          }).catch((error) => {
            console.warn("[web-assist] Remote Run terminal bridge failed", {
              runId: run.id,
              error: error instanceof Error ? error.message : "unknown error",
            });
          });
        }),
      )
      .catch(() => undefined);
  }

  isStarted(): boolean {
    return this.transport !== undefined;
  }

  pull(): Promise<void> | undefined {
    return this.transport?.pull();
  }

  async handleAlarm(): Promise<void> {
    await this.reconcile();
    if (this.transport !== undefined && this.pendingRecoveryTaskIds.size > 0) {
      this.pendingRecoveryTaskIds = new Set(
        await this.recoverState(this.transport, this.pendingRecoveryTaskIds),
      );
    }
    await this.replayOutbox();
    await this.transport?.heartbeat();
    await this.transport?.pull();
  }

  async recordTerminal(
    taskId: string,
    type: RemoteTerminalType,
    payload: Record<string, unknown>,
  ): Promise<void> {
    const stored = await this.options.database.remoteTasks.get(taskId);
    if (!stored?.task.executionToken) throw new Error("Remote execution token is missing");
    const key = `remote-report:${taskId}:${type}`;
    await this.options.remoteTasks.recordTerminal(
      taskId,
      stored.task.executionToken,
      type,
      payload,
      key,
    );
    if (this.transport === undefined) return;
    try {
      const pending = await this.options.database.remoteOutbox.get(key);
      if (!pending) throw new Error("Remote terminal Outbox record is missing");
      await this.deliverTerminal(pending);
    } catch {
      // The durable Outbox owns transport retry; execution truth must not be reclassified.
    }
  }

  async reconcile(): Promise<void> {
    const generation = ++this.generation;
    const snapshot = await this.options.loadSettings();
    const authorized =
      snapshot.permissions.remoteControl.enabled &&
      snapshot.permissions.remoteControl.connectionFingerprint ===
        (await remoteControlConnectionFingerprint(snapshot.services.server));
    if (!authorized) {
      const previous = this.transport;
      this.transport = undefined;
      this.pendingRecoveryTaskIds.clear();
      previous?.stop();
      for (const controller of this.recoveredExecutions.values()) controller.abort();
      this.recoveredExecutions.clear();
      return;
    }
    if (this.transport !== undefined) return;
    const clientId = await getOrCreateRemoteClientId(
      this.options.clientIdStorage,
      this.options.extensionId,
    );
    if (generation !== this.generation) return;
    const transport = this.createTransport(clientId);
    this.transport = transport;
    try {
      await transport.start(async () => {
        this.pendingRecoveryTaskIds = new Set(await this.recoverState(transport));
        await this.replayOutbox();
      });
      const current = await this.options.loadSettings();
      if (
        generation === this.generation &&
        current.permissions.remoteControl.enabled &&
        current.permissions.remoteControl.connectionFingerprint ===
          (await remoteControlConnectionFingerprint(current.services.server))
      ) {
        return;
      }
    } catch {
      // Startup is retried by the alarm or the next settings reconciliation.
    }
    if (this.transport === transport) this.transport = undefined;
    transport.stop();
  }

  private async latestRunForConversation(conversationId: string, tabId?: number) {
    const runs = (await this.options.database.runs.toArray())
      .filter(
        (run) =>
          run.conversationId === conversationId &&
          (tabId === undefined || run.target?.tabId === tabId),
      )
      .sort((left, right) => right.updatedAt - left.updatedAt);
    return runs[0];
  }

  private async latestRunForTab(tabId: number) {
    return (await this.options.database.runs.toArray())
      .filter((run) => run.target?.tabId === tabId)
      .sort((left, right) => right.updatedAt - left.updatedAt)[0];
  }

  private async buildClientSnapshot() {
    const bindings = this.options.documents.list().filter(({ frameId }) => frameId === 0);
    const unique = [...new Map(bindings.map((binding) => [binding.tabId, binding])).values()];
    const allRuns = await this.options.database.runs.toArray();
    const tabs = await Promise.all(
      unique.map(async (binding) => {
        const tab = await this.options.tabs.get(binding.tabId);
        const runs = allRuns
          .filter((run) => run.target?.tabId === binding.tabId)
          .sort((left, right) => right.updatedAt - left.updatedAt);
        const conversationIds = [
          ...new Set(runs.map(({ conversationId }) => conversationId)),
        ].slice(0, 20);
        const conversations = await this.options.database.conversations.bulkGet(conversationIds);
        const latest = runs[0];
        return {
          tabId: String(binding.tabId),
          host: new URL(binding.url).host.toLowerCase(),
          url: binding.url,
          title: tab.title ?? "",
          state:
            latest && !["completed", "failed", "aborted"].includes(latest.status)
              ? latest.status
              : "idle",
          activeConvId: latest?.conversationId ?? "",
          recentConversations: conversations.flatMap((conversation) =>
            conversation === undefined
              ? []
              : [
                  {
                    id: conversation.id,
                    title: conversation.title,
                    updatedAt: conversation.updatedAt,
                  },
                ],
          ),
        };
      }),
    );
    const active = await this.options.tabs.queryActive();
    const leaderTabId = String(
      active.find(({ id }) => id !== undefined && tabs.some((tab) => tab.tabId === String(id)))
        ?.id ??
        tabs[0]?.tabId ??
        "background",
    );
    const snapshot = await this.options.loadSettings();
    return { clientName: snapshot.permissions.remoteControl.clientName, leaderTabId, tabs };
  }

  private async resolveTarget(
    task: RemotePublicTask,
    clientId: string,
    claimToken: string,
  ): Promise<{ tabId: string; convId: string; rollback?: () => Promise<void> }> {
    const workflow = await this.options.loadWorkflow();
    const stored = await this.options.database.remoteTasks.get(task.taskId);
    if (stored?.runId !== undefined) {
      const run = await this.options.supervisor.then((supervisor) =>
        supervisor.getRun(stored.runId as NonNullable<StoredRemoteTask["runId"]>),
      );
      const tabId = stored.tabId ?? Number(stored.task.resolvedTabId);
      if (run && Number.isInteger(tabId) && tabId >= 0) {
        return this.persistResolvedTarget(
          task,
          clientId,
          claimToken,
          { runId: run.id, tabId, createdTab: stored.createdTab },
          { tabId: String(tabId), convId: run.conversationId },
          stored.runOwnership ?? "none",
        );
      }
    }

    if (task.action === "tab.open_run") {
      let tabId = stored?.tabId;
      if (tabId === undefined) {
        const tab = await this.options.tabs.create({ url: task.input.url, active: false });
        if (tab.id === undefined) throw new Error("Chrome did not return a tab id");
        tabId = tab.id;
        try {
          await this.options.remoteTasks.savePreparedTab(task.taskId, tabId, true);
        } catch (error) {
          await this.options.tabs.remove(tabId).catch(() => undefined);
          throw error;
        }
      }
      try {
        const binding =
          this.options.documents.get(tabId, 0) ?? (await this.options.documents.waitFor(tabId, 0));
        const draft = await workflow.createDraft(pageTargetFromDocument(binding));
        return this.persistResolvedTarget(
          task,
          clientId,
          claimToken,
          { runId: draft.run.id, tabId, createdTab: true },
          { tabId: String(tabId), convId: draft.conversation.id },
          "conversation",
        );
      } catch (error) {
        await this.options.tabs.remove(tabId).catch(() => undefined);
        await this.options.remoteTasks.discardPrepared(task.taskId).catch(() => undefined);
        throw error;
      }
    }

    const candidates = this.options.documents.list().filter(({ frameId }) => frameId === 0);
    const numericTarget = Number(task.target.tabId);
    const binding =
      (Number.isInteger(numericTarget)
        ? this.options.documents.get(numericTarget, 0)
        : undefined) ??
      candidates.find((candidate) => new URL(candidate.url).host === task.target.host);
    if (!binding) throw new Error("Remote target Tab is not registered");
    await this.options.remoteTasks.savePreparedTab(task.taskId, binding.tabId, false);
    const pageTarget = pageTargetFromDocument(binding);

    if (task.action === "agent.steer") {
      const requestedConversation = ConversationIdSchema.parse(
        task.target.conversation.mode === "id"
          ? task.target.conversation.id
          : (await this.latestRunForTab(binding.tabId))?.conversationId,
      );
      const activeRun = await this.latestRunForConversation(requestedConversation, binding.tabId);
      if (!activeRun || ["created", "completed", "failed", "aborted"].includes(activeRun.status)) {
        throw new Error("Remote steer requires an active conversation Run");
      }
      return this.persistResolvedTarget(
        task,
        clientId,
        claimToken,
        { runId: activeRun.id, tabId: binding.tabId, createdTab: false },
        { tabId: String(binding.tabId), convId: requestedConversation },
        "none",
      );
    }

    let draft: Awaited<ReturnType<AgentWorkflow["createDraft"]>>;
    let runOwnership: PreparedRunOwnership;
    if (task.target.conversation.mode === "new") {
      draft = await workflow.createDraft(pageTarget);
      runOwnership = "conversation";
    } else {
      const requested =
        task.target.conversation.mode === "id"
          ? ConversationIdSchema.parse(task.target.conversation.id)
          : (await this.latestRunForTab(binding.tabId))?.conversationId;
      if (requested === undefined) {
        draft = await workflow.createDraft(pageTarget);
        runOwnership = "conversation";
      } else {
        const existing = await this.latestRunForConversation(requested, binding.tabId);
        if (existing?.status === "created") {
          const repository = this.options.createConversationRepository(this.options.database);
          const aggregate = await repository.get(requested);
          if (!aggregate) throw new Error("Remote conversation is unavailable");
          draft = { run: existing, ...aggregate };
          runOwnership = "none";
        } else {
          draft = await workflow.createConversationDraft(requested, pageTarget);
          runOwnership = "draft";
        }
      }
    }
    return this.persistResolvedTarget(
      task,
      clientId,
      claimToken,
      { runId: draft.run.id, tabId: binding.tabId, createdTab: false },
      { tabId: String(binding.tabId), convId: draft.conversation.id },
      runOwnership,
    );
  }

  private async persistResolvedTarget(
    task: RemotePublicTask,
    clientId: string,
    claimToken: string,
    prepared: Parameters<PreparedRemoteTargetStore["set"]>[1],
    resolved: Parameters<PreparedRemoteTargetStore["set"]>[2],
    runOwnership: PreparedRunOwnership,
  ) {
    const target = this.preparedTargets.set(task.taskId, prepared, resolved, runOwnership);
    try {
      await this.options.remoteTasks.prepare(
        {
          ...task,
          claimToken,
          resolvedClientId: clientId,
          resolvedTabId: resolved.tabId,
          resolvedConvId: resolved.convId,
        },
        prepared.runId,
        prepared.createdTab,
        runOwnership,
      );
      return target;
    } catch (error) {
      await target.rollback?.().catch(() => undefined);
      await this.options.remoteTasks.discardPrepared(task.taskId).catch(() => undefined);
      throw error;
    }
  }

  private async runTask(task: RemoteTask, signal: AbortSignal): Promise<void> {
    const workflow = await this.options.loadWorkflow();
    const prepared = await this.preparedTarget(task.taskId);
    if (!prepared?.runId) throw new Error("Remote Agent draft Run is unavailable");
    if (!this.options.documents.get(prepared.tabId, 0)) {
      throw new Error("Remote Agent document is unavailable");
    }
    await executeRemoteAgentRun(prepared.runId, task.input.text, signal, {
      getRun: (id) => this.options.supervisor.then((supervisor) => supervisor.getRun(id)),
      continueDraft: (id, prompt, target) => workflow.continueDraft(id, prompt, target),
      continueDraftFromRemote: (id, prompt, target) =>
        workflow.continueDraftFromRemote(id, prompt, target),
      waitForIdle: (id) => workflow.waitForIdle(id),
      stop: (id) => workflow.stop(id, { kind: "programmatic", code: "REMOTE_CONTROL_CANCELLED" }),
    });
  }

  private async steerTask(task: RemoteTask): Promise<void> {
    const prepared = await this.preparedTarget(task.taskId);
    const run =
      prepared === undefined
        ? undefined
        : await this.options.supervisor.then((supervisor) => supervisor.getRun(prepared.runId));
    if (!run || ["created", "completed", "failed", "aborted"].includes(run.status)) {
      throw new Error("Remote steer requires an active conversation Run");
    }
    await (await this.options.loadWorkflow()).steer(run.id, task.input.text);
  }

  private async openRun(
    taskId: string,
    input: { url: string; instruction: string; closeOnDone: boolean },
    signal: AbortSignal,
  ): Promise<{ status: "completed" | "failed" | "closed" | "cancelled" }> {
    const prepared = await this.preparedTarget(taskId);
    if (!prepared) throw new Error("Remote background Tab was not prepared");
    try {
      await executeRemoteAgentRun(prepared.runId, input.instruction, signal, {
        getRun: (id) => this.options.supervisor.then((supervisor) => supervisor.getRun(id)),
        continueDraft: (id, prompt, target) =>
          this.options
            .loadWorkflow()
            .then((workflow) => workflow.continueDraft(id, prompt, target)),
        continueDraftFromRemote: (id, prompt, target) =>
          this.options
            .loadWorkflow()
            .then((workflow) => workflow.continueDraftFromRemote(id, prompt, target)),
        waitForIdle: (id) =>
          this.options.loadWorkflow().then((workflow) => workflow.waitForIdle(id)),
        stop: (id) =>
          this.options
            .loadWorkflow()
            .then((workflow) =>
              workflow.stop(id, { kind: "programmatic", code: "REMOTE_CONTROL_CANCELLED" }),
            ),
      });
      return { status: "completed" };
    } catch {
      if (signal.aborted) return { status: "cancelled" };
      const run = await this.options.supervisor.then((supervisor) =>
        supervisor.getRun(prepared.runId),
      );
      return { status: run?.status === "failed" ? "failed" : "closed" };
    } finally {
      if (input.closeOnDone && prepared.createdTab) {
        await this.options.tabs.remove(prepared.tabId).catch(() => undefined);
      }
    }
  }

  private createTransport(clientId: string): RemoteControlTransport {
    const options: RemoteControlClientOptions = {
      clientId,
      settings: async () => (await this.options.loadSettings()).services.server,
      client: () => this.buildClientSnapshot(),
      persistClaim: (task, claimToken) =>
        this.options.remoteTasks.receiveClaim({
          ...task,
          claimToken,
          resolvedClientId: clientId,
        }),
      prepareTarget: (task, _client, claimToken) => this.resolveTarget(task, clientId, claimToken),
      commitAcceptance: (task) => this.options.remoteTasks.receive(task).then(() => undefined),
      discardPrepared: (taskId) => this.options.remoteTasks.discardPrepared(taskId),
      allocateSequence: (taskId, observedSequence) =>
        this.options.remoteTasks.allocateSequence(taskId, observedSequence),
      execute: async (task, signal) => {
        await this.options.runtimeEvents.emit(
          "server.task.received",
          { taskId: task.taskId },
          { source: "remote-control", scope: {} },
        );
        await this.executor.execute(task, signal);
      },
      cancel: (taskId) => {
        void this.cancelTask(taskId).catch(() => undefined);
      },
    };
    return this.options.createClient?.(options) ?? new RemoteControlClient(options);
  }

  private recoverState(
    transport: RemoteControlTransport,
    taskIds?: ReadonlySet<string>,
  ): Promise<string[]> {
    return recoverRemoteControlState({
      listRecoverable: async () => {
        const records = await this.options.remoteTasks.listRecoverable();
        return taskIds === undefined
          ? records
          : records.filter(({ task }) => taskIds.has(task.taskId));
      },
      prepareTarget: async (record) => {
        const claimToken = record.task.claimToken;
        const clientId = record.task.resolvedClientId || record.task.claim?.clientId;
        if (!claimToken || !clientId) {
          throw new Error("Recovered Remote claim is missing its local identity");
        }
        await this.resolveTarget(record.task, clientId, claimToken);
        const prepared = await this.options.database.remoteTasks.get(record.id);
        if (!prepared?.runId) throw new Error("Recovered Remote target was not persisted");
        return prepared;
      },
      recoverAcceptance: (task) => transport.recoverAcceptance(task),
      refreshAcceptance: (task) => this.options.remoteTasks.refreshAcceptance(task),
      getRunForTask: (task) => {
        const runId = task.runId;
        if (!runId) return Promise.resolve(undefined);
        return this.options.supervisor.then((supervisor) => supervisor.getRun(runId));
      },
      resumeTask: (record, task) => this.resumeRecoveredTask(record, task),
      reportTerminal: (taskId, type, payload) => this.recordTerminal(taskId, type, payload),
    });
  }

  private async cancelTask(taskId: string): Promise<void> {
    const stored = await this.options.database.remoteTasks.get(taskId);
    if (stored) {
      const runId = stored.runId;
      const run = runId
        ? await this.options.supervisor.then((supervisor) => supervisor.getRun(runId))
        : undefined;
      switch (stored.task.action) {
        case "agent.run":
          if (!run) break;
          await this.cancelRun(run.id);
          await this.recordTerminal(taskId, "cancelled", {});
          break;
        case "agent.steer":
          await this.recordTerminal(taskId, "cancelled", {});
          break;
        case "tab.open_run":
          if (run) await this.cancelRun(run.id);
          await this.recordTerminal(taskId, "cancelled", {});
          break;
      }
    }
    await this.options.runtimeEvents.emit(
      "server.task.cancel.requested",
      { taskId },
      { source: "remote-control", scope: {} },
    );
  }

  private cancelRun(runId: Parameters<typeof cancelPersistedRun>[0]): Promise<void> {
    return cancelPersistedRun(runId, {
      getRun: (id) => this.options.supervisor.then((supervisor) => supervisor.getRun(id)),
      persistAbort: async (id) => {
        await this.options.supervisor.then((supervisor) =>
          supervisor.transition(id, "aborted", { source: "remote-cancelled" }),
        );
      },
      stopActiveRun: (id) =>
        this.options
          .loadWorkflow()
          .then((workflow) =>
            workflow.stop(id, { kind: "programmatic", code: "REMOTE_CONTROL_CANCELLED" }),
          ),
    });
  }

  private async preparedTarget(taskId: string) {
    const inMemory = this.preparedTargets.get(taskId);
    if (inMemory) return inMemory;
    const stored = await this.options.database.remoteTasks.get(taskId);
    if (!stored?.runId) return undefined;
    const tabId = stored.tabId ?? Number(stored.task.resolvedTabId);
    if (!Number.isInteger(tabId) || tabId < 0) return undefined;
    return { runId: stored.runId, tabId, createdTab: stored.createdTab };
  }

  private async resumeRecoveredTask(record: StoredRemoteTask, task: RemoteTask): Promise<void> {
    if (this.recoveredExecutions.has(task.taskId)) return;
    const controller = new AbortController();
    this.recoveredExecutions.set(task.taskId, controller);
    const execution =
      record.executionStatus === "executing"
        ? this.executor.resume(task, controller.signal)
        : this.executor.execute(task, controller.signal);
    void execution
      .finally(() => {
        if (this.recoveredExecutions.get(task.taskId) === controller) {
          this.recoveredExecutions.delete(task.taskId);
        }
      })
      .catch(() => undefined);
  }

  private async replayOutbox(): Promise<void> {
    if (!this.transport) return;
    for (const pending of await this.options.database.remoteOutbox.toArray()) {
      try {
        await this.deliverTerminal(pending);
      } catch {
        // Each durable event is retried independently on the next alarm.
      }
    }
  }

  private async deliverTerminal(pending: RemoteOutboxRecord): Promise<void> {
    if (!this.transport) return;
    await this.transport.report(
      pending.taskId,
      pending.executionToken,
      pending.type,
      pending.payload,
      pending.sequence,
    );
    await this.options.remoteTasks.acknowledgeTerminal(pending.id);
    this.transport.release(pending.taskId);
    this.preparedTargets.delete(pending.taskId);
  }
}
