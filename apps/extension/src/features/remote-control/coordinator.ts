import {
  type AgentRun,
  ConversationIdSchema,
  isRemoteAgentTabId,
  MessageIdSchema,
  REMOTE_AGENT_TAB_ID,
  type RemoteEndpoint,
  type RemotePublicTask,
  type RemoteTask,
  type RemoteWsRpcMethod,
  type RunEvent,
  type RunId,
  type SettingsSnapshot,
} from "@duoflow/contracts";
import type {
  DuoFlowDatabase,
  RemoteOutboxRecord,
  StoredRemoteTask,
} from "../../platform/storage/database";
import type {
  ConversationRepository,
  RemoteControlTaskRepository,
} from "../../platform/storage/repositories";
import { remoteControlConnectionFingerprint } from "../../platform/storage/settings";
import { hydrateStoredMessage, type StoredMessageRecord } from "../../platform/storage/text-blobs";
import type { AgentWorkflow } from "../agent/workflow";
import { type BackgroundState, backgroundState } from "../runtime/background-run";
import { cancelPersistedRun } from "../runtime/background-tab-task";
import type { RuntimeEventBus } from "../runtime/event-bus";
import {
  type DocumentBinding,
  type DocumentRegistry,
  pageTargetFromDocument,
} from "../supervisor/document-registry";
import type { AgentSupervisor } from "../supervisor/supervisor";
import {
  getOrCreateRemoteClientId,
  getRemoteDocumentSequence,
  type RemoteClientIdStorage,
  type RemoteControlClientOptions,
} from "./client";
import { RemoteTaskExecutor } from "./executor";
import { PreparedRemoteTargetStore, type PreparedRunOwnership } from "./prepared-targets";
import { recoverRemoteControlState, reportRecoveredRunTerminal } from "./recovery";
import { executeRemoteAgentRun } from "./run-execution";
import { RemoteControlWsClient } from "./ws-client";

type RemoteTerminalType = "completed" | "failed" | "cancelled";

const MAX_REMOTE_ENDPOINTS = 100;
const MAX_REMOTE_CLIENT_NAME_CHARS = 200;
const MAX_REMOTE_HOST_CHARS = 512;
const MAX_REMOTE_URL_CHARS = 4_096;
const MAX_REMOTE_TITLE_CHARS = 1_000;
const MAX_REMOTE_CONVERSATION_TITLE_CHARS = 300;
const MAX_REMOTE_STATE_CHARS = 32;
const MAX_REMOTE_CONV_ID_CHARS = 200;

function truncateText(value: string, maxChars: number): string {
  return value.length <= maxChars ? value : value.slice(0, maxChars);
}

function safeHostFromUrl(rawUrl: string): string {
  try {
    return truncateText(new URL(rawUrl).host.toLowerCase(), MAX_REMOTE_HOST_CHARS);
  } catch {
    return "";
  }
}

function isMissingTabError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? "");
  return /no tab with id/i.test(message) || /tab.*not found/i.test(message);
}

function isActiveRunStatus(status: string): boolean {
  return !["created", "completed", "failed", "aborted"].includes(status);
}

function sanitizeConversationSummaries(
  conversations: Array<{ id: string; title: string; updatedAt: number } | undefined>,
) {
  return conversations.flatMap((conversation) => {
    if (conversation === undefined) return [];
    const id = conversation.id.trim();
    if (!id || id.length > MAX_REMOTE_CONV_ID_CHARS) return [];
    return [
      {
        id,
        title: truncateText(conversation.title ?? "", MAX_REMOTE_CONVERSATION_TITLE_CHARS),
        updatedAt: Math.max(0, Math.trunc(Number(conversation.updatedAt) || 0)),
      },
    ];
  });
}

/**
 * 远程任务里的 URL 一律先过这一道：只放行不带凭据的 HTTP(S)。
 * 导航授权与建标签页两条入口共用，避免策略分叉（file:// 的 origin 都是 "null"，
 * 后续按 origin 兜底对这类 URL 完全失效）。
 */
function assertRemoteHttpUrl(value: string): URL {
  const url = new URL(value);
  if (!["http:", "https:"].includes(url.protocol)) {
    throw new Error("Remote navigation only supports HTTP(S) URLs");
  }
  if (url.username !== "" || url.password !== "") {
    throw new Error("Remote navigation rejects URLs with embedded credentials");
  }
  return url;
}

function sameNavigationUrl(expectedValue: string, actualValue: string): boolean {
  try {
    const expected = new URL(expectedValue);
    const actual = new URL(actualValue);
    expected.hash = "";
    actual.hash = "";
    return expected.href === actual.href;
  } catch {
    return false;
  }
}

interface RemoteControlTransport {
  start(beforePull?: () => Promise<void>): Promise<void>;
  stop(): void;
  isStopped?(): boolean;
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
  pull(): Promise<void>;
  upsertEndpoint?(endpoint: RemoteEndpoint): Promise<void>;
  removeTab?(tabId: number, documentId?: string): void;
  prepareNavigation?(task: RemoteTask, url: string): Promise<RemoteTask>;
  resumeExecution?(task: RemoteTask, endpoint: RemoteEndpoint): Promise<RemoteTask>;
  emitDelta?(
    taskId: string,
    executionToken: string,
    delta: { kind: "text" | "tool" | "status"; text?: string; detail?: Record<string, unknown> },
  ): void;
}

interface RemoteControlTabs {
  create(properties: { url: string; active: boolean }): Promise<{ id: number | undefined }>;
  remove(tabId: number): Promise<void>;
  get(tabId: number): Promise<{
    title: string | undefined;
    url?: string | undefined;
    windowId?: number | undefined;
  }>;
  queryActive(): Promise<Array<{ id: number | undefined }>>;
  clearOpeningTaskId?(tabId: number, taskId: string): Promise<void>;
  update?(tabId: number, properties: { url?: string; active?: boolean }): Promise<void>;
  capture?(
    tabId: number,
    options: { format: "jpeg" | "png"; quality: number },
  ): Promise<{ dataUrl: string; format: "jpeg" | "png" }>;
  extractContent?(
    tabId: number,
    options: {
      selector?: string;
      maxItems: number;
      maxChars: number;
      includeLinks: boolean;
      includeAria: boolean;
      scrollBy?: number;
    },
  ): Promise<{
    url: string;
    title: string;
    items: Array<{
      text: string;
      links?: Array<{ text: string; href: string }>;
      aria?: string[];
    }>;
    text: string;
    truncated: boolean;
  }>;
  evalExpression?(tabId: number, expression: string): Promise<{ value: unknown }>;
}

interface RemoteControlCoordinatorOptions {
  database: DuoFlowDatabase;
  documents: DocumentRegistry;
  recoverDocuments?(): Promise<void>;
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
    | "setNavigationIntent"
  >;
  runtimeEvents: Pick<RuntimeEventBus, "emit">;
  supervisor: Promise<Pick<AgentSupervisor, "getRun" | "transition" | "subscribeSnapshots">>;
  loadWorkflow(): Promise<AgentWorkflow>;
  tabs: RemoteControlTabs;
  createConversationRepository(database: DuoFlowDatabase): Pick<ConversationRepository, "get">;
  createClient?(options: RemoteControlClientOptions): RemoteControlTransport;
  /** 后台失败的统一出口；默认写一条 runtimeEvent，便于排障而不改变控制流。 */
  reportDiagnostic?(stage: string, error: unknown): void;
}

export class RemoteControlCoordinator {
  private readonly preparedTargets: PreparedRemoteTargetStore;
  private readonly executor: RemoteTaskExecutor;
  private transport: RemoteControlTransport | undefined;
  private readonly recoveredExecutions = new Map<string, AbortController>();
  private readonly activeRemoteRuns = new Map<RunId, { taskId: string; executionToken: string }>();
  private readonly nonRemoteRuns = new Set<string>();
  private readonly publishedStates = new Map<
    string,
    { state: BackgroundState; revision: number }
  >();
  private readonly deltaOffsets = new Map<string, number>();
  private pendingRecoveryTaskIds = new Set<string>();
  private pendingRecoveryPromise: Promise<void> | undefined;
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
      steer: (task, signal) => this.steerTask(task, signal),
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
    void this.reconcile().catch((error: unknown) => this.report("remote-control:reconcile", error));
    void this.options.supervisor
      .then((supervisor) =>
        supervisor.subscribeSnapshots((run, event) => {
          const owner = this.activeRemoteRuns.get(run.id);
          if (owner) this.publishState(owner, run);
          void this.forwardRunDelta(run, event).catch(() => undefined);
          void reportRecoveredRunTerminal(run, {
            listRecoverable: () => this.options.remoteTasks.listRecoverable(),
            reportTerminal: (taskId, status, payload) =>
              this.recordTerminal(taskId, status, payload),
          }).catch((error) => {
            console.warn("[duoflow] Remote Run terminal bridge failed", {
              runId: run.id,
              error: error instanceof Error ? error.message : "unknown error",
            });
          });
        }),
      )
      .catch((error: unknown) => this.report("remote-control:subscribe", error));
  }

  /** 保持既有「失败不改变控制流」语义，但让失败留下可查痕迹。 */
  private report(stage: string, error: unknown): void {
    this.options.reportDiagnostic?.(stage, error);
    void this.options.runtimeEvents
      .emit(
        "runtime.task.changed",
        {
          stage,
          message: error instanceof Error ? error.message : String(error),
        },
        { source: "remote-control", scope: {} },
      )
      .catch(() => undefined);
  }

  isStarted(): boolean {
    return this.transport !== undefined;
  }

  async pull(): Promise<void> {
    if (this.transport === undefined) await this.reconcile();
    const transport = this.transport;
    if (transport === undefined) return;
    await this.recoverPendingTasks(transport);
    await transport.pull();
  }

  async syncTab(tabId: number): Promise<void> {
    if (this.transport === undefined) await this.reconcile();
    const transport = this.transport;
    if (transport === undefined) return;
    await this.recoverPendingTasks(transport);
    if (!transport.upsertEndpoint) {
      await transport.pull();
      return;
    }
    const clientId = await getOrCreateRemoteClientId(
      this.options.clientIdStorage,
      this.options.extensionId,
    );
    const endpoint = await this.buildEndpointForTab(clientId, tabId);
    if (!endpoint) return;
    await transport.upsertEndpoint(endpoint);
  }

  async prepareNavigation(runId: RunId, url?: string): Promise<void> {
    const stored = (await this.options.remoteTasks.listRecoverable()).find(
      (record) =>
        record.runId === runId &&
        record.executionStatus === "executing" &&
        (record.task.action === "agent.run" || record.task.action === "tab.open_run"),
    );
    if (!stored) return;
    if (!url) {
      await this.options.remoteTasks.setNavigationIntent(stored.id, {
        kind: "history-back",
        expiresAt: Date.now() + 120_000,
      });
      return;
    }
    const normalizedUrl = assertRemoteHttpUrl(url);
    await this.options.remoteTasks.setNavigationIntent(stored.id, {
      kind: "navigate",
      url: this.withoutFragment(normalizedUrl.href),
      expiresAt: Date.now() + 120_000,
    });
    if (!this.transport) await this.reconcile();
    if (!this.transport?.prepareNavigation) {
      await this.options.remoteTasks.setNavigationIntent(stored.id, undefined);
      throw new Error("Remote Control navigation authorization is unavailable");
    }
    try {
      const prepared = await this.transport.prepareNavigation(stored.task, normalizedUrl.href);
      await this.options.remoteTasks.refreshAcceptance(prepared);
      const expiresAt = prepared.execution?.navigation?.expiresAt;
      if (expiresAt === undefined)
        throw new Error("Server navigation permit is missing its expiry");
      await this.options.remoteTasks.setNavigationIntent(stored.id, {
        kind: "navigate",
        url: this.withoutFragment(prepared.execution?.navigation?.url ?? normalizedUrl.href),
        expiresAt,
      });
    } catch (error) {
      await this.options.remoteTasks
        .setNavigationIntent(stored.id, undefined)
        .catch(() => undefined);
      throw error;
    }
  }

  async resumeNavigation(
    runId: RunId,
    binding: Pick<DocumentBinding, "tabId" | "documentId" | "chromeDocumentId" | "url">,
  ): Promise<boolean> {
    const stored = (await this.options.remoteTasks.listRecoverable()).find(
      (record) =>
        record.runId === runId &&
        record.executionStatus === "executing" &&
        (record.task.action === "agent.run" || record.task.action === "tab.open_run") &&
        record.task.execution !== null &&
        record.task.execution !== undefined,
    );
    if (!stored) return true;
    const intent = stored.navigationIntent;
    if (intent !== undefined) {
      if (Date.now() >= intent.expiresAt) {
        await this.failNavigationResume(
          stored.task.taskId,
          runId,
          "Remote navigation permit expired",
        );
        return false;
      }
      if (intent.kind === "navigate" && intent.url && !sameNavigationUrl(intent.url, binding.url)) {
        await this.failNavigationResume(
          stored.task.taskId,
          runId,
          "Remote navigation destination did not match",
        );
        return false;
      }
    }
    try {
      if (!this.transport) await this.reconcile();
      if (!this.transport?.resumeExecution) {
        throw new Error("Remote Control resume is unavailable");
      }
      const endpoint = (await this.buildEndpoints(stored.task.resolvedClientId)).find(
        (candidate) =>
          candidate.tab.tabId === String(binding.tabId) &&
          candidate.documentId === (binding.chromeDocumentId ?? binding.documentId),
      );
      if (!endpoint) throw new Error("The resumed Tab document is not registered");
      let task = stored.task;
      if (intent?.kind === "history-back" && task.execution?.navigation == null) {
        if (!this.transport.prepareNavigation) {
          throw new Error("Remote Control navigation authorization is unavailable");
        }
        task = await this.transport.prepareNavigation(task, new URL(binding.url).href);
        await this.options.remoteTasks.refreshAcceptance(task);
      }
      const resumed = await this.transport.resumeExecution(task, endpoint);
      await this.options.remoteTasks.refreshAcceptance(resumed);
      await this.options.remoteTasks.setNavigationIntent(stored.id, undefined);
      return true;
    } catch (error) {
      await this.failNavigationResume(
        stored.task.taskId,
        runId,
        error instanceof Error ? error.message : "Remote navigation resume was rejected",
      );
      return false;
    }
  }

  private async failNavigationResume(taskId: string, runId: RunId, reason: string): Promise<void> {
    try {
      await this.recordTerminal(taskId, "failed", { error: reason });
    } finally {
      await this.options
        .loadWorkflow()
        .then((workflow) =>
          workflow.stop(runId, { kind: "programmatic", code: "REMOTE_RESUME_REJECTED" }),
        )
        .catch(() => undefined);
    }
  }

  private withoutFragment(value: string): string {
    const url = new URL(value);
    url.hash = "";
    return url.href;
  }

  removeTab(tabId: number, documentId?: string): void {
    this.transport?.removeTab?.(tabId, documentId);
  }

  async handleAlarm(): Promise<void> {
    await this.reconcile();
    const transport = this.transport;
    if (transport !== undefined) await this.recoverPendingTasks(transport);
    await this.replayOutbox();
    await transport?.heartbeat();
    if (transport?.emitDelta) await this.refreshRunStates(transport);
    await transport?.pull();
  }

  private publishState(
    owner: { taskId: string; executionToken: string },
    run: AgentRun,
    force = false,
  ) {
    const state = backgroundState(run);
    const previous = this.publishedStates.get(owner.taskId);
    if (!state || !this.transport?.emitDelta || (previous && previous.revision > run.revision))
      return;
    this.publishedStates.set(owner.taskId, { state, revision: run.revision });
    if (!force && (previous?.state ?? "working") === state) return;
    this.transport.emitDelta(owner.taskId, owner.executionToken, {
      kind: "status",
      detail: { event: "run.state", state, revision: run.revision },
    });
  }

  // Repair missed WS notifications after a reconnect or worker restart. Only
  // recover records belonging to the current accepted transport.
  private async refreshRunStates(transport: RemoteControlTransport) {
    const supervisor = await this.options.supervisor;
    for (const [runId, owner] of this.activeRemoteRuns) {
      const run = await supervisor.getRun(runId);
      if (run && this.transport === transport && this.activeRemoteRuns.get(runId) === owner)
        this.publishState(owner, run, true);
    }
  }

  private async recoverPendingTasks(transport: RemoteControlTransport): Promise<void> {
    if (this.pendingRecoveryPromise !== undefined) {
      await this.pendingRecoveryPromise;
      return;
    }
    if (this.pendingRecoveryTaskIds.size === 0) return;
    const taskIds = new Set(this.pendingRecoveryTaskIds);
    const recovery = this.recoverState(transport, taskIds).then((failedTaskIds) => {
      if (this.transport === transport) this.pendingRecoveryTaskIds = new Set(failedTaskIds);
    });
    this.pendingRecoveryPromise = recovery;
    try {
      await recovery;
    } finally {
      if (this.pendingRecoveryPromise === recovery) this.pendingRecoveryPromise = undefined;
    }
  }

  async recordTerminal(
    taskId: string,
    type: RemoteTerminalType,
    payload: Record<string, unknown>,
  ): Promise<void> {
    const stored = await this.options.database.remoteTasks.get(taskId);
    if (!stored?.task.executionToken) throw new Error("Remote execution token is missing");
    const key = `remote-report:${taskId}:${type}`;
    if (type === "completed" && typeof payload.result !== "string") {
      const convId = stored.task.resolvedConvId || stored.task.execution?.convId || "";
      if (convId) {
        const resultText = await this.extractLatestAssistantResult(convId).catch(() => "");
        if (resultText) payload = { ...payload, result: resultText };
      }
    }
    if (typeof payload.result === "string") {
      const bytes = new TextEncoder().encode(payload.result);
      payload = {
        ...payload,
        result: new TextDecoder().decode(bytes.subarray(0, 64 * 1024), { stream: true }),
      };
    }
    if (typeof payload.error === "string") {
      // Bound UTF-8 bytes before persisting: an invalid event would otherwise be
      // retried forever by the durable outbox. Streaming decode drops a cut code point.
      const bytes = new TextEncoder().encode(payload.error);
      payload = {
        ...payload,
        error: new TextDecoder().decode(bytes.subarray(0, 64 * 1024), { stream: true }),
      };
    }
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
      this.activeRemoteRuns.clear();
      this.publishedStates.clear();
      this.nonRemoteRuns.clear();
      this.deltaOffsets.clear();
      previous?.stop();
      for (const controller of this.recoveredExecutions.values()) controller.abort();
      this.recoveredExecutions.clear();
      return;
    }
    if (this.transport !== undefined && !this.transport.isStopped?.()) return;
    if (this.transport?.isStopped?.()) {
      this.transport = undefined;
    }
    const clientId = await getOrCreateRemoteClientId(
      this.options.clientIdStorage,
      this.options.extensionId,
    );
    if (generation !== this.generation) return;
    await this.options.recoverDocuments?.();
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
        // A concurrent settings refresh can observe and reuse this transport
        // while start() is replaying its outbox. Ownership, not the number
        // of refresh attempts, determines whether this connection is current.
        this.transport === transport &&
        current.permissions.remoteControl.enabled &&
        current.permissions.remoteControl.connectionFingerprint ===
          snapshot.permissions.remoteControl.connectionFingerprint &&
        current.permissions.remoteControl.connectionFingerprint ===
          (await remoteControlConnectionFingerprint(current.services.server))
      ) {
        return;
      }
    } catch {
      // Startup is retried by the alarm or the next settings reconciliation.
    }
    if (this.transport === transport) {
      this.transport = undefined;
      transport.stop();
    }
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

  private async buildEndpointFromBinding(
    clientId: string,
    clientName: string,
    binding: DocumentBinding,
    runs: AgentRun[],
  ): Promise<RemoteEndpoint> {
    const tab = await this.options.tabs.get(binding.tabId);
    const sorted = [...runs].sort((left, right) => right.updatedAt - left.updatedAt);
    const conversationIds = [...new Set(sorted.map(({ conversationId }) => conversationId))].slice(
      0,
      20,
    );
    const conversations = await this.options.database.conversations.bulkGet(conversationIds);
    const latest = sorted[0];
    const safeClientName = truncateText(clientName, MAX_REMOTE_CLIENT_NAME_CHARS);
    const state =
      latest && !["completed", "failed", "aborted"].includes(latest.status)
        ? latest.status
        : "idle";
    return {
      clientId,
      clientName: safeClientName,
      documentId: binding.chromeDocumentId ?? binding.documentId,
      a2aVersion: "1.0",
      documentSequence: await getRemoteDocumentSequence(
        this.options.clientIdStorage,
        String(binding.tabId),
        binding.chromeDocumentId ?? binding.documentId,
      ),
      tab: {
        tabId: String(binding.tabId),
        host: safeHostFromUrl(binding.url),
        url: truncateText(binding.url, MAX_REMOTE_URL_CHARS),
        title: truncateText(tab.title ?? "", MAX_REMOTE_TITLE_CHARS),
        state: truncateText(state, MAX_REMOTE_STATE_CHARS),
        activeConvId: truncateText(latest?.conversationId ?? "", MAX_REMOTE_CONV_ID_CHARS),
        recentConversations: sanitizeConversationSummaries(conversations),
      },
    };
  }

  private async buildEndpointForTab(
    clientId: string,
    tabId: number,
  ): Promise<RemoteEndpoint | undefined> {
    const binding = this.options.documents.get(tabId, 0);
    if (!binding) return undefined;
    const [allRuns, snapshot] = await Promise.all([
      this.options.database.runs.toArray(),
      this.options.loadSettings(),
    ]);
    const tabRuns = allRuns.filter((run) => run.target?.tabId === tabId);
    try {
      return await this.buildEndpointFromBinding(
        clientId,
        snapshot.permissions.remoteControl.clientName,
        binding,
        tabRuns,
      );
    } catch (error) {
      if (isMissingTabError(error)) {
        this.options.documents.removeTab(tabId);
      }
      this.report("remote-control:build-endpoint", error);
      return undefined;
    }
  }

  private async buildAgentEndpoint(
    clientId: string,
    clientName: string,
    allRuns: AgentRun[],
  ): Promise<RemoteEndpoint> {
    const tablessRuns = allRuns
      .filter((run) => run.target?.tabId === undefined)
      .sort((left, right) => right.updatedAt - left.updatedAt);
    const conversationIds = [
      ...new Set(tablessRuns.map(({ conversationId }) => conversationId)),
    ].slice(0, 20);
    const conversations = await this.options.database.conversations.bulkGet(conversationIds);
    const activeRun = tablessRuns.find((run) => isActiveRunStatus(run.status));
    const latest = activeRun ?? tablessRuns[0];
    return {
      clientId,
      clientName: truncateText(clientName, MAX_REMOTE_CLIENT_NAME_CHARS),
      documentId: `agent:${clientId}`,
      a2aVersion: "1.0",
      capabilities: ["direct-chat", "a2a-context"],
      documentSequence: 1,
      tab: {
        tabId: REMOTE_AGENT_TAB_ID,
        host: "",
        url: "",
        title: "Agent",
        state: truncateText(activeRun ? activeRun.status : "idle", MAX_REMOTE_STATE_CHARS),
        activeConvId: truncateText(latest?.conversationId ?? "", MAX_REMOTE_CONV_ID_CHARS),
        recentConversations: sanitizeConversationSummaries(conversations),
      },
    };
  }

  private async buildEndpoints(clientId: string) {
    const bindings = this.options.documents.list().filter(({ frameId }) => frameId === 0);
    const unique = [...new Map(bindings.map((binding) => [binding.tabId, binding])).values()];
    const [allRuns, snapshot] = await Promise.all([
      this.options.database.runs.toArray(),
      this.options.loadSettings(),
    ]);
    const runsByTab = new Map<number, AgentRun[]>();
    for (const run of allRuns) {
      const tabId = run.target?.tabId;
      if (tabId === undefined) continue;
      let list = runsByTab.get(tabId);
      if (!list) {
        list = [];
        runsByTab.set(tabId, list);
      }
      list.push(run);
    }
    const maxTabEndpoints = MAX_REMOTE_ENDPOINTS - 1;
    const prioritizedBindings =
      unique.length <= maxTabEndpoints
        ? unique
        : [...unique]
            .sort((left, right) => {
              const leftRuns = runsByTab.get(left.tabId) ?? [];
              const rightRuns = runsByTab.get(right.tabId) ?? [];
              const leftActive = leftRuns.some((run) => isActiveRunStatus(run.status)) ? 1 : 0;
              const rightActive = rightRuns.some((run) => isActiveRunStatus(run.status)) ? 1 : 0;
              if (leftActive !== rightActive) return rightActive - leftActive;
              const leftLatest = leftRuns.reduce((max, run) => Math.max(max, run.updatedAt), 0);
              const rightLatest = rightRuns.reduce((max, run) => Math.max(max, run.updatedAt), 0);
              if (leftLatest !== rightLatest) return rightLatest - leftLatest;
              return right.registeredAt - left.registeredAt;
            })
            .slice(0, maxTabEndpoints);

    const clientName = snapshot.permissions.remoteControl.clientName;
    const [agentEndpoint, ...rawTabEndpoints] = await Promise.all([
      this.buildAgentEndpoint(clientId, clientName, allRuns),
      ...prioritizedBindings.map(async (binding) => {
        try {
          return await this.buildEndpointFromBinding(
            clientId,
            clientName,
            binding,
            runsByTab.get(binding.tabId) ?? [],
          );
        } catch (error) {
          if (isMissingTabError(error)) {
            this.options.documents.removeTab(binding.tabId);
          }
          this.report("remote-control:build-endpoint", error);
          return undefined;
        }
      }),
    ]);
    const tabEndpoints = rawTabEndpoints.filter(
      (endpoint): endpoint is RemoteEndpoint => endpoint !== undefined,
    );
    return [...tabEndpoints, agentEndpoint];
  }

  private async resolveTarget(
    task: RemotePublicTask,
    clientId: string,
    claimToken: string,
    endpoint: RemoteEndpoint,
  ): Promise<{ tabId: string; convId: string; rollback?: () => Promise<void> }> {
    const workflow = await this.options.loadWorkflow();
    const stored = await this.options.database.remoteTasks.get(task.taskId);
    if (isRemoteAgentTabId(endpoint.tab.tabId)) {
      if (
        endpoint.clientId !== clientId ||
        endpoint.documentId !== `agent:${clientId}` ||
        (task.claim?.tabId !== undefined && task.claim.tabId !== REMOTE_AGENT_TAB_ID) ||
        (task.claim?.documentId !== undefined && task.claim.documentId !== endpoint.documentId)
      ) {
        throw new Error("Remote claim does not belong to the current registered Tab document");
      }
      if (stored?.runId !== undefined) {
        const run = await this.options.supervisor.then((supervisor) =>
          supervisor.getRun(stored.runId as NonNullable<StoredRemoteTask["runId"]>),
        );
        if (!run) throw new Error("Recovered Remote Run is unavailable");
        return this.persistResolvedTarget(
          task,
          clientId,
          claimToken,
          { runId: run.id, tabId: undefined, createdTab: false },
          { tabId: REMOTE_AGENT_TAB_ID, convId: run.conversationId },
          stored.runOwnership ?? "none",
        );
      }
      if (task.target.tabId && !isRemoteAgentTabId(task.target.tabId)) {
        throw new Error("Remote target Tab does not match the endpoint that claimed it");
      }
      const isA2a = task.taskId.startsWith("a2a_");
      const origin = isA2a ? ("a2a" as const) : ("remote" as const);
      if (task.action === "agent.steer") {
        const latestTabless = (await this.options.database.runs.toArray())
          .filter(
            (run) =>
              run.target?.tabId === undefined &&
              !["created", "completed", "failed", "aborted"].includes(run.status),
          )
          .sort((left, right) => right.updatedAt - left.updatedAt)[0];
        const requestedConversation = ConversationIdSchema.parse(
          task.target.conversation.mode === "id"
            ? task.target.conversation.id
            : latestTabless?.conversationId,
        );
        const activeRun = await this.latestRunForConversation(requestedConversation);
        if (
          !activeRun ||
          ["created", "completed", "failed", "aborted"].includes(activeRun.status)
        ) {
          throw new Error("Remote steer requires an active conversation Run");
        }
        return this.persistResolvedTarget(
          task,
          clientId,
          claimToken,
          { runId: activeRun.id, tabId: undefined, createdTab: false },
          { tabId: REMOTE_AGENT_TAB_ID, convId: requestedConversation },
          "none",
        );
      }
      let draft: Awaited<ReturnType<AgentWorkflow["createDraft"]>>;
      let runOwnership: PreparedRunOwnership;
      if (task.target.conversation.mode === "new") {
        draft = await workflow.createDraft(undefined, undefined, { origin });
        runOwnership = "conversation";
      } else {
        const latestTabless = (await this.options.database.runs.toArray())
          .filter((run) => run.target?.tabId === undefined)
          .sort((left, right) => right.updatedAt - left.updatedAt)[0];
        const requested =
          task.target.conversation.mode === "id"
            ? ConversationIdSchema.parse(task.target.conversation.id)
            : latestTabless?.conversationId;
        if (requested === undefined) {
          draft = await workflow.createDraft(undefined, undefined, { origin });
          runOwnership = "conversation";
        } else {
          const existingConv = await this.options.database.conversations.get(requested);
          if (!existingConv) throw new Error("Conversation not found");
          if (isA2a && existingConv.origin !== "a2a") {
            throw new Error("A2A can only continue conversations created via A2A");
          }
          const existing = await this.latestRunForConversation(requested);
          if (existing?.status === "created" && existing.target === undefined) {
            const repository = this.options.createConversationRepository(this.options.database);
            const aggregate = await repository.get(requested);
            if (!aggregate) throw new Error("Remote conversation is unavailable");
            draft = { run: existing, ...aggregate };
            runOwnership = "none";
          } else {
            draft = await workflow.createConversationDraft(requested, undefined);
            runOwnership = "draft";
          }
        }
      }
      return this.persistResolvedTarget(
        task,
        clientId,
        claimToken,
        { runId: draft.run.id, tabId: undefined, createdTab: false },
        { tabId: REMOTE_AGENT_TAB_ID, convId: draft.conversation.id },
        runOwnership,
      );
    }
    const bindingTabId = Number(endpoint.tab.tabId);
    const binding = this.options.documents.get(bindingTabId, 0);
    if (
      endpoint.clientId !== clientId ||
      !Number.isInteger(bindingTabId) ||
      !binding ||
      (binding.chromeDocumentId ?? binding.documentId) !== endpoint.documentId ||
      (task.claim?.tabId !== undefined && task.claim.tabId !== endpoint.tab.tabId) ||
      (task.claim?.documentId !== undefined && task.claim.documentId !== endpoint.documentId)
    ) {
      throw new Error("Remote claim does not belong to the current registered Tab document");
    }
    if (stored?.runId !== undefined) {
      const run = await this.options.supervisor.then((supervisor) =>
        supervisor.getRun(stored.runId as NonNullable<StoredRemoteTask["runId"]>),
      );
      const tabId = bindingTabId;
      if (!run) throw new Error("Recovered Remote Run is unavailable");
      if (
        !Number.isInteger(tabId) ||
        tabId < 0 ||
        stored.tabId !== tabId ||
        run.target?.tabId !== tabId ||
        run.target.documentId !== binding.documentId
      ) {
        throw new Error("Recovered Remote Run no longer matches the current Tab document");
      }
      return this.persistResolvedTarget(
        task,
        clientId,
        claimToken,
        { runId: run.id, tabId, createdTab: stored.createdTab },
        { tabId: String(tabId), convId: run.conversationId },
        stored.runOwnership ?? "none",
      );
    }

    if (task.action === "tab.open_run") {
      const requested = assertRemoteHttpUrl(task.input.url);
      if (new URL(binding.url).origin !== requested.origin) {
        throw new Error("Remote handoff Tab origin does not match tab.open_run target");
      }
      const tabId = bindingTabId;
      await this.options.remoteTasks.savePreparedTab(task.taskId, tabId, true);
      try {
        const draft = await workflow.createDraft(pageTargetFromDocument(binding), undefined, {
          origin: task.taskId.startsWith("a2a_") ? "a2a" : "remote",
        });
        return this.persistResolvedTarget(
          task,
          clientId,
          claimToken,
          { runId: draft.run.id, tabId, createdTab: true },
          { tabId: String(tabId), convId: draft.conversation.id },
          "conversation",
        );
      } catch (error) {
        await this.options.remoteTasks.discardPrepared(task.taskId).catch(() => undefined);
        throw error;
      }
    }

    if (task.target.tabId && task.target.tabId !== endpoint.tab.tabId) {
      throw new Error("Remote target Tab does not match the endpoint that claimed it");
    }
    if (task.target.host && new URL(binding.url).host.toLowerCase() !== task.target.host) {
      throw new Error("Remote target host does not match the registered Tab");
    }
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
    const remoteOrigin = task.taskId.startsWith("a2a_") ? ("a2a" as const) : ("remote" as const);
    if (task.target.conversation.mode === "new") {
      draft = await workflow.createDraft(pageTarget, undefined, { origin: remoteOrigin });
      runOwnership = "conversation";
    } else {
      const requested =
        task.target.conversation.mode === "id"
          ? ConversationIdSchema.parse(task.target.conversation.id)
          : (await this.latestRunForTab(binding.tabId))?.conversationId;
      if (requested === undefined) {
        draft = await workflow.createDraft(pageTarget, undefined, { origin: remoteOrigin });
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
    if (prepared.tabId !== undefined && !this.options.documents.get(prepared.tabId, 0)) {
      throw new Error("Remote Agent document is unavailable");
    }
    if (task.executionToken) {
      this.nonRemoteRuns.delete(prepared.runId);
      this.activeRemoteRuns.set(prepared.runId, {
        taskId: task.taskId,
        executionToken: task.executionToken,
      });
    }
    try {
      const supervisor = await this.options.supervisor;
      await executeRemoteAgentRun(prepared.runId, task.input.text, signal, {
        subscribe: (listener) => supervisor.subscribeSnapshots(listener),
        getRun: (id) => supervisor.getRun(id),
        continueDraft: (id, prompt, target) => workflow.continueDraft(id, prompt, target),
        continueDraftFromRemote: (id, prompt, target) =>
          workflow.continueDraftFromRemote(
            id,
            prompt,
            target,
            task.taskId.startsWith("a2a_") ? "a2a" : undefined,
          ),
        waitForIdle: (id) => workflow.waitForIdle(id),
        stop: (id) => workflow.stop(id, { kind: "programmatic", code: "REMOTE_CONTROL_CANCELLED" }),
      });
    } finally {
      this.activeRemoteRuns.delete(prepared.runId);
    }
  }

  private async steerTask(task: RemoteTask, signal: AbortSignal): Promise<void> {
    const prepared = await this.preparedTarget(task.taskId);
    const run =
      prepared === undefined
        ? undefined
        : await this.options.supervisor.then((supervisor) => supervisor.getRun(prepared.runId));
    if (!run || ["created", "completed", "failed", "aborted"].includes(run.status)) {
      throw new Error("Remote steer requires an active conversation Run");
    }
    // 远程 steer 可能在等待 supervisor/workflow 期间被取消，投递前必须检查。
    signal.throwIfAborted();
    await (await this.options.loadWorkflow()).steer(run.id, task.input.text);
  }

  private async openRun(
    taskId: string,
    input: { url: string; instruction: string; closeOnDone: boolean },
    signal: AbortSignal,
  ): Promise<{ status: "completed" | "failed" | "closed" | "cancelled" }> {
    const prepared = await this.preparedTarget(taskId);
    if (!prepared) throw new Error("Remote background Tab was not prepared");
    const storedOpenTask = await this.options.database.remoteTasks.get(taskId);
    if (storedOpenTask?.task.executionToken) {
      this.nonRemoteRuns.delete(prepared.runId);
      this.activeRemoteRuns.set(prepared.runId, {
        taskId,
        executionToken: storedOpenTask.task.executionToken,
      });
    }
    try {
      const supervisor = await this.options.supervisor;
      await executeRemoteAgentRun(prepared.runId, input.instruction, signal, {
        subscribe: (listener) => supervisor.subscribeSnapshots(listener),
        getRun: (id) => supervisor.getRun(id),
        continueDraft: (id, prompt, target) =>
          this.options
            .loadWorkflow()
            .then((workflow) => workflow.continueDraft(id, prompt, target)),
        continueDraftFromRemote: (id, prompt, target) =>
          this.options
            .loadWorkflow()
            .then((workflow) =>
              workflow.continueDraftFromRemote(
                id,
                prompt,
                target,
                taskId.startsWith("a2a_") ? "a2a" : undefined,
              ),
            ),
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
      return {
        status:
          run?.status === "aborted" ? "cancelled" : run?.status === "failed" ? "failed" : "closed",
      };
    } finally {
      this.activeRemoteRuns.delete(prepared.runId);
      if (input.closeOnDone && prepared.createdTab && prepared.tabId !== undefined) {
        await this.options.tabs.remove(prepared.tabId).catch(() => undefined);
      }
    }
  }

  private createTransport(clientId: string): RemoteControlTransport {
    const options: RemoteControlClientOptions = {
      clientId,
      settings: async () => (await this.options.loadSettings()).services.server,
      endpoints: () => this.buildEndpoints(clientId),
      persistClaim: (task, claimToken, endpoint) =>
        this.options.remoteTasks.receiveClaim({
          ...task,
          claimToken,
          resolvedClientId: clientId,
          resolvedTabId: endpoint.tab.tabId,
        }),
      prepareTarget: (task, endpoint, claimToken) =>
        this.resolveTarget(task, clientId, claimToken, endpoint),
      openTarget: async (task) => {
        const url = assertRemoteHttpUrl(task.input.url);
        const marker = `_wa_remote_task=${encodeURIComponent(task.taskId)}`;
        const hash = url.hash.slice(1);
        if (!hash.split("&").includes(marker)) url.hash = hash ? `${hash}&${marker}` : marker;
        const created = await this.options.tabs.create({ url: url.href, active: false });
        if (created.id === undefined) throw new Error("Chrome did not return a tab id");
        try {
          await this.options.remoteTasks.savePreparedTab(task.taskId, created.id, true);
        } catch (error) {
          await this.options.tabs.remove(created.id).catch(() => undefined);
          throw error;
        }
      },
      openingTaskId: (endpoint) => {
        try {
          const hash = new URL(endpoint.tab.url).hash;
          return hash.match(/(?:^#|&)_wa_remote_task=([A-Za-z0-9_-]{1,200})(?:&|$)/u)?.[1] ?? "";
        } catch {
          return "";
        }
      },
      clearOpeningTaskId: (endpoint, taskId) => {
        const tabId = Number(endpoint.tab.tabId);
        return Number.isInteger(tabId) && tabId >= 0 && this.options.tabs.clearOpeningTaskId
          ? this.options.tabs.clearOpeningTaskId(tabId, taskId)
          : Promise.resolve();
      },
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
    return (
      this.options.createClient?.(options) ??
      new RemoteControlWsClient({
        ...options,
        onReconnect: () => this.replayOutbox(),
        onConnectError: (error) => {
          console.warn("[duoflow:remote-control] ws connect/handshake failed:", error);
          this.report("remote-control:ws-connect", error);
        },
        onFatalAuthError: (reason) => this.report("remote-control:auth-failed", new Error(reason)),
        handleRpc: (method, params) => this.handleClientRpc(method, params),
      })
    );
  }

  private async resolveRpcTabBinding(
    rawTabId: unknown,
    conversation?: { id: string; siteOrigin?: string | undefined },
  ): Promise<DocumentBinding> {
    if (rawTabId !== undefined && rawTabId !== null && rawTabId !== "") {
      const numericTabId =
        typeof rawTabId === "number" ? rawTabId : Number(String(rawTabId).trim());
      if (!Number.isInteger(numericTabId) || numericTabId < 0) {
        throw new Error("Invalid tabId");
      }
      const explicit = this.options.documents.get(numericTabId, 0);
      if (!explicit) {
        throw new Error("Target tab is not registered");
      }
      return explicit;
    }
    const topLevel = this.options.documents.list().filter(({ frameId }) => frameId === 0);
    if (conversation) {
      const latestRun = await this.latestRunForConversation(conversation.id);
      if (latestRun?.target?.tabId !== undefined) {
        const bound = this.options.documents.get(latestRun.target.tabId, 0);
        if (bound) return bound;
      }
      if (conversation.siteOrigin) {
        const sameOrigin = topLevel.find((binding) => {
          try {
            return new URL(binding.url).origin === conversation.siteOrigin;
          } catch {
            return false;
          }
        });
        if (sameOrigin) return sameOrigin;
      }
    }
    const activeTabs = await this.options.tabs.queryActive().catch(() => []);
    for (const active of activeTabs) {
      if (active.id === undefined) continue;
      const bound = this.options.documents.get(active.id, 0);
      if (bound) return bound;
    }
    const first = topLevel[0];
    if (!first) {
      throw new Error("No registered tab available");
    }
    return first;
  }

  private async handleClientRpc(
    method: RemoteWsRpcMethod,
    params: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    if (method === "conversations.list") {
      const limit =
        typeof params.limit === "number" && Number.isFinite(params.limit)
          ? Math.min(200, Math.max(1, Math.floor(params.limit)))
          : 50;
      const conversations = (await this.options.database.conversations.toArray())
        .sort((left, right) => right.updatedAt - left.updatedAt)
        .slice(0, limit)
        .map((conv) => ({
          id: conv.id,
          title: conv.title,
          origin: conv.origin ?? "user",
          siteOrigin: conv.siteOrigin ?? "",
          messageCount: conv.messageIds?.length ?? 0,
          createdAt: conv.createdAt,
          updatedAt: conv.updatedAt,
        }));
      return { conversations };
    }
    if (method === "conversations.create") {
      const workflow = await this.options.loadWorkflow();
      const wantAgentDirect = isRemoteAgentTabId(
        typeof params.tabId === "string" ? params.tabId.trim() : undefined,
      );
      let binding: DocumentBinding | undefined;
      if (!wantAgentDirect) {
        try {
          binding = await this.resolveRpcTabBinding(params.tabId);
        } catch (error) {
          if (params.tabId !== undefined && params.tabId !== null && params.tabId !== "") {
            throw error;
          }
          // Fall back to a tabless direct-chat conversation when no webpage tab is registered.
          binding = undefined;
        }
      }
      const draft = await workflow.createDraft(
        binding ? pageTargetFromDocument(binding) : undefined,
        undefined,
        { origin: "remote" },
      );
      let conversation = draft.conversation;
      const rawTitle = typeof params.title === "string" ? params.title.trim().slice(0, 200) : "";
      if (rawTitle) {
        conversation = await workflow.renameConversationById(
          conversation.id,
          rawTitle,
          conversation.revision,
        );
      }
      if (this.transport) {
        if (binding) void this.syncTab(binding.tabId).catch(() => undefined);
        else void this.transport.pull().catch(() => undefined);
      }
      return {
        conversation: {
          id: conversation.id,
          title: conversation.title,
          origin: conversation.origin ?? "remote",
          siteOrigin: conversation.siteOrigin ?? "",
          createdAt: conversation.createdAt,
          updatedAt: conversation.updatedAt,
        },
        tabId: binding ? String(binding.tabId) : REMOTE_AGENT_TAB_ID,
        runId: draft.run.id,
      };
    }
    if (method === "conversations.rename") {
      const parsedId = ConversationIdSchema.safeParse(params.convId);
      if (!parsedId.success) {
        throw new Error("Invalid conversation id");
      }
      const normalizedTitle =
        typeof params.title === "string" ? params.title.trim().slice(0, 200) : "";
      if (!normalizedTitle) {
        throw new Error("Conversation title cannot be empty");
      }
      const existing = await this.options.database.conversations.get(parsedId.data);
      if (!existing) {
        throw new Error("Conversation not found");
      }
      const workflow = await this.options.loadWorkflow();
      const renamed = await workflow.renameConversationById(
        parsedId.data,
        normalizedTitle,
        existing.revision,
      );
      void this.transport?.pull().catch(() => undefined);
      return {
        conversation: {
          id: renamed.id,
          title: renamed.title,
          siteOrigin: renamed.siteOrigin ?? "",
          createdAt: renamed.createdAt,
          updatedAt: renamed.updatedAt,
        },
      };
    }
    if (method === "conversations.delete") {
      const parsedId = ConversationIdSchema.safeParse(params.convId);
      if (!parsedId.success) {
        throw new Error("Invalid conversation id");
      }
      const existing = await this.options.database.conversations.get(parsedId.data);
      if (!existing) {
        throw new Error("Conversation not found");
      }
      const workflow = await this.options.loadWorkflow();
      await workflow.deleteConversationById(parsedId.data, existing.revision);
      void this.transport?.pull().catch(() => undefined);
      return {
        deleted: true,
        convId: parsedId.data,
      };
    }
    if (method === "conversations.select") {
      const parsedId = ConversationIdSchema.safeParse(params.convId);
      if (!parsedId.success) {
        throw new Error("Invalid conversation id");
      }
      const existing = await this.options.database.conversations.get(parsedId.data);
      if (!existing) {
        throw new Error("Conversation not found");
      }
      const binding = await this.resolveRpcTabBinding(params.tabId, existing);
      const latestOnTab = await this.latestRunForTab(binding.tabId);
      if (
        latestOnTab &&
        latestOnTab.conversationId !== parsedId.data &&
        !["created", "completed", "failed", "aborted"].includes(latestOnTab.status)
      ) {
        throw new Error("Target tab currently has an active running conversation");
      }
      if (latestOnTab?.conversationId !== parsedId.data) {
        const workflow = await this.options.loadWorkflow();
        await workflow.createConversationDraft(parsedId.data, pageTargetFromDocument(binding));
      }
      if (this.transport) void this.syncTab(binding.tabId).catch(() => undefined);
      return {
        selected: true,
        tabId: String(binding.tabId),
        conversation: {
          id: existing.id,
          title: existing.title,
          siteOrigin: existing.siteOrigin ?? "",
          createdAt: existing.createdAt,
          updatedAt: existing.updatedAt,
        },
      };
    }
    if (method === "tabs.open") {
      const rawUrl = typeof params.url === "string" ? params.url.trim() : "";
      const url = assertRemoteHttpUrl(rawUrl);
      const active = params.active === true;
      const created = await this.options.tabs.create({ url: url.href, active });
      if (typeof created.id !== "number") {
        throw new Error("Failed to open tab");
      }
      return { tabId: String(created.id), url: url.href, active };
    }
    if (method === "tabs.close") {
      const tabId = Number(params.tabId);
      if (!Number.isInteger(tabId) || tabId <= 0) {
        throw new Error("Invalid tabId");
      }
      if (params.force !== true) {
        const latestOnTab = await this.latestRunForTab(tabId);
        if (
          latestOnTab &&
          !["created", "completed", "failed", "aborted"].includes(latestOnTab.status)
        ) {
          throw new Error("TAB_BUSY: Target tab currently has an active running conversation");
        }
      }
      await this.options.tabs.remove(tabId);
      this.removeTab(tabId);
      return { closed: true, tabId: String(tabId) };
    }
    if (method === "tabs.navigate") {
      const tabId = Number(params.tabId);
      if (!Number.isInteger(tabId) || tabId <= 0) {
        throw new Error("Invalid tabId");
      }
      const rawUrl = typeof params.url === "string" ? params.url.trim() : "";
      const url = assertRemoteHttpUrl(rawUrl);
      const latestOnTab = await this.latestRunForTab(tabId);
      if (
        latestOnTab &&
        !["created", "completed", "failed", "aborted"].includes(latestOnTab.status)
      ) {
        throw new Error("TAB_BUSY: Target tab currently has an active running conversation");
      }
      if (!this.options.tabs.update) {
        throw new Error("Tab navigation is not available in this runtime");
      }
      await this.options.tabs.update(tabId, { url: url.href });
      return { navigated: true, tabId: String(tabId), url: url.href };
    }
    if (method === "tabs.screenshot") {
      const tabId = Number(params.tabId);
      if (!Number.isInteger(tabId) || tabId <= 0) {
        throw new Error("Invalid tabId");
      }
      if (!this.options.tabs.capture) {
        throw new Error("Tab screenshot is not available in this runtime");
      }
      const format = params.format === "png" ? "png" : "jpeg";
      const quality =
        typeof params.quality === "number" && Number.isFinite(params.quality)
          ? Math.min(100, Math.max(10, Math.floor(params.quality)))
          : 75;
      const shot = await this.options.tabs.capture(tabId, { format, quality });
      return {
        tabId: String(tabId),
        format: shot.format,
        dataUrl: shot.dataUrl,
        bytes: shot.dataUrl.length,
      };
    }
    if (method === "tabs.content") {
      const tabId = Number(params.tabId);
      if (!Number.isInteger(tabId) || tabId <= 0) {
        throw new Error("Invalid tabId");
      }
      if (!this.options.tabs.extractContent) {
        throw new Error("Tab content extraction is not available in this runtime");
      }
      const selector =
        typeof params.selector === "string" && params.selector.trim()
          ? params.selector.trim().slice(0, 500)
          : undefined;
      const maxItems =
        typeof params.maxItems === "number" && Number.isFinite(params.maxItems)
          ? Math.min(100, Math.max(1, Math.floor(params.maxItems)))
          : 20;
      const maxChars =
        typeof params.maxChars === "number" && Number.isFinite(params.maxChars)
          ? Math.min(120_000, Math.max(500, Math.floor(params.maxChars)))
          : 40_000;
      const includeLinks = params.includeLinks !== false;
      const includeAria = params.includeAria !== false;
      const scrollBy =
        typeof params.scrollBy === "number" && Number.isFinite(params.scrollBy)
          ? Math.max(-20_000, Math.min(20_000, Math.round(params.scrollBy)))
          : undefined;
      const extracted = await this.options.tabs.extractContent(tabId, {
        ...(selector ? { selector } : {}),
        maxItems,
        maxChars,
        includeLinks,
        includeAria,
        ...(scrollBy !== undefined ? { scrollBy } : {}),
      });
      return { tabId: String(tabId), ...extracted };
    }
    if (method === "tabs.eval") {
      const tabId = Number(params.tabId);
      if (!Number.isInteger(tabId) || tabId <= 0) {
        throw new Error("Invalid tabId");
      }
      const expression = typeof params.expression === "string" ? params.expression.trim() : "";
      if (!expression || expression.length > 16_000) {
        throw new Error("Expression must be 1-16000 characters");
      }
      const snapshot = await this.options.loadSettings();
      if (!snapshot.permissions.enhancedControl.enabled) {
        throw new Error("PERMISSION_DENIED: tabs.eval requires enhancedControl permission");
      }
      if (!this.options.tabs.evalExpression) {
        throw new Error("Tab eval is not available in this runtime");
      }
      const evaluated = await this.options.tabs.evalExpression(tabId, expression);
      return { tabId: String(tabId), value: evaluated.value };
    }
    if (method !== "conversations.get") {
      throw new Error(`Unsupported RPC method: ${String(method)}`);
    }
    const parsedId = ConversationIdSchema.safeParse(params.convId);
    if (!parsedId.success) {
      throw new Error("Invalid conversation id");
    }
    const repository = this.options.createConversationRepository(this.options.database);
    const aggregate = await repository.get(parsedId.data);
    if (!aggregate) {
      throw new Error("Conversation not found");
    }
    const typed = aggregate as {
      conversation: {
        id: string;
        title: string;
        origin?: string;
        siteOrigin?: string;
        createdAt: number;
        updatedAt: number;
      };
      messages?: Array<{
        id: string;
        role: string;
        content: string;
        status?: string;
        toolCalls?: unknown[];
        toolResult?: unknown;
        usage?: unknown;
        traceDurationMs?: number;
        runDurationMs?: number;
        traceError?: string;
        incompleteReason?: string;
        createdAt: number;
        updatedAt: number;
      }>;
    };
    const limit =
      typeof params.limit === "number" && Number.isFinite(params.limit)
        ? Math.min(500, Math.max(1, Math.floor(params.limit)))
        : 100;
    const includeToolCalls = params.includeToolCalls !== false;
    const allMessages = (typed.messages ?? []).map((msg) => ({
      id: msg.id,
      role: msg.role,
      content: msg.content,
      status: msg.status ?? "complete",
      ...(includeToolCalls && msg.toolCalls !== undefined ? { toolCalls: msg.toolCalls } : {}),
      ...(includeToolCalls && msg.toolResult !== undefined ? { toolResult: msg.toolResult } : {}),
      ...(includeToolCalls && msg.usage !== undefined ? { usage: msg.usage } : {}),
      ...(includeToolCalls && msg.traceDurationMs !== undefined
        ? { traceDurationMs: msg.traceDurationMs }
        : {}),
      ...(includeToolCalls && msg.runDurationMs !== undefined
        ? { runDurationMs: msg.runDurationMs }
        : {}),
      ...(includeToolCalls && msg.traceError !== undefined ? { traceError: msg.traceError } : {}),
      ...(includeToolCalls && msg.incompleteReason !== undefined
        ? { incompleteReason: msg.incompleteReason }
        : {}),
      createdAt: msg.createdAt,
      updatedAt: msg.updatedAt,
    }));
    const totalMessages = allMessages.length;
    const endIndex =
      typeof params.beforeIndex === "number" && Number.isFinite(params.beforeIndex)
        ? Math.min(totalMessages, Math.max(0, Math.floor(params.beforeIndex)))
        : totalMessages;
    const sliceStart = Math.max(0, endIndex - limit);
    const sliced = allMessages.slice(sliceStart, endIndex);
    const MAX_RPC_MESSAGES_BYTES = 192 * 1024;
    const encoder = new TextEncoder();
    const decoder = new TextDecoder();
    const bounded: typeof allMessages = [];
    let usedBytes = 0;
    let truncated = sliceStart > 0;

    for (let i = sliced.length - 1; i >= 0; i -= 1) {
      const msg = sliced[i];
      if (!msg) continue;
      const serializedBytes = encoder.encode(JSON.stringify(msg)).byteLength;
      if (usedBytes + serializedBytes <= MAX_RPC_MESSAGES_BYTES) {
        bounded.push(msg);
        usedBytes += serializedBytes;
        continue;
      }
      truncated = true;
      if (bounded.length === 0) {
        const overheadBytes = encoder.encode(JSON.stringify({ ...msg, content: "" })).byteLength;
        const remaining = Math.max(0, MAX_RPC_MESSAGES_BYTES - overheadBytes);
        const contentBytes = encoder.encode(msg.content);
        const trimmedContent = decoder.decode(contentBytes.subarray(0, remaining), {
          stream: true,
        });
        bounded.push({ ...msg, content: trimmedContent });
      }
      break;
    }
    bounded.reverse();
    const startIndex = Math.max(0, endIndex - bounded.length);
    const hasMore = startIndex > 0;

    return {
      conversation: {
        id: typed.conversation.id,
        title: typed.conversation.title,
        origin: typed.conversation.origin ?? "user",
        siteOrigin: typed.conversation.siteOrigin ?? "",
        createdAt: typed.conversation.createdAt,
        updatedAt: typed.conversation.updatedAt,
      },
      messages: bounded,
      totalMessages,
      startIndex,
      nextBeforeIndex: hasMore ? startIndex : null,
      hasMore,
      truncated,
    };
  }

  private async forwardRunDelta(run: AgentRun, event?: RunEvent): Promise<void> {
    const emitDelta = this.transport?.emitDelta?.bind(this.transport);
    if (!emitDelta || !event) return;
    if (
      event.type !== "activity_changed" &&
      event.type !== "tool_dispatched" &&
      event.type !== "tool_committed" &&
      event.type !== "transcript_updated"
    ) {
      return;
    }
    const tracked = this.activeRemoteRuns.get(run.id);
    if (!tracked && this.nonRemoteRuns.has(run.id)) return;
    let matching: Array<{ task: { taskId: string; executionToken: string } }>;
    if (tracked) {
      matching = [{ task: tracked }];
    } else {
      const records = await this.options.remoteTasks.listRecoverable();
      const found = records.filter(
        ({ task, runId, executionStatus }) =>
          (task.action === "agent.run" || task.action === "tab.open_run") &&
          runId === run.id &&
          executionStatus === "executing" &&
          Boolean(task.executionToken),
      );
      if (found.length === 0) {
        if (this.nonRemoteRuns.size >= 200) {
          const oldest = this.nonRemoteRuns.values().next().value;
          if (oldest !== undefined) this.nonRemoteRuns.delete(oldest);
        }
        this.nonRemoteRuns.add(run.id);
        return;
      }
      matching = found.map(({ task }) => ({
        task: { taskId: task.taskId, executionToken: task.executionToken as string },
      }));
      const first = matching[0];
      if (first) this.activeRemoteRuns.set(run.id, first.task);
    }

    if (event.type === "activity_changed") {
      const phase = typeof event.payload.phase === "string" ? event.payload.phase : "";
      const detail = typeof event.payload.detail === "string" ? event.payload.detail : "";
      if (!phase) return;
      const delta =
        phase === "tool"
          ? {
              kind: "tool" as const,
              ...(detail ? { text: detail.slice(0, 16 * 1024) } : {}),
              detail: { phase, detail },
            }
          : {
              kind: "status" as const,
              text: (detail || phase).slice(0, 16 * 1024),
              detail: { phase, detail },
            };
      for (const { task } of matching) {
        if (task.executionToken) emitDelta(task.taskId, task.executionToken, delta);
      }
      return;
    }

    if (event.type === "tool_dispatched" || event.type === "tool_committed") {
      const delta = {
        kind: "tool" as const,
        detail: { event: event.type, ...event.payload },
      };
      for (const { task } of matching) {
        if (task.executionToken) emitDelta(task.taskId, task.executionToken, delta);
      }
      return;
    }

    const parsedMessageId = MessageIdSchema.safeParse(event.payload.messageId);
    if (!parsedMessageId.success) return;
    const messageId = parsedMessageId.data;
    const storedMessage = (await this.options.database.messages.get(messageId)) as
      | StoredMessageRecord
      | undefined;
    if (storedMessage?.role !== "assistant" || typeof storedMessage.content !== "string") return;
    const message = await hydrateStoredMessage(this.options.database, storedMessage);
    const MAX_DELTA_CHARS = 16 * 1024;
    for (const { task } of matching) {
      if (!task.executionToken) continue;
      const key = `${task.taskId}:${messageId}`;
      const previousOffset = this.deltaOffsets.get(key) ?? 0;
      if (message.content.length <= previousOffset) continue;
      const appended = message.content.slice(previousOffset);
      this.deltaOffsets.set(key, message.content.length);
      for (let offset = 0; offset < appended.length; offset += MAX_DELTA_CHARS) {
        emitDelta(task.taskId, task.executionToken, {
          kind: "text",
          text: appended.slice(offset, offset + MAX_DELTA_CHARS),
          detail: { messageId },
        });
      }
    }
  }

  private clearDeltaOffsets(taskId: string): void {
    const prefix = `${taskId}:`;
    for (const key of this.deltaOffsets.keys()) {
      if (key.startsWith(prefix)) this.deltaOffsets.delete(key);
    }
  }

  private async extractLatestAssistantResult(convId: string): Promise<string> {
    const parsed = ConversationIdSchema.safeParse(convId);
    if (!parsed.success) return "";
    const repository = this.options.createConversationRepository(this.options.database);
    const aggregate = await repository.get(parsed.data);
    const messages = (
      aggregate as { messages?: Array<{ role?: string; content?: string }> } | undefined
    )?.messages;
    if (!Array.isArray(messages)) return "";
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const msg = messages[i];
      if (msg?.role === "assistant" && typeof msg.content === "string" && msg.content.trim()) {
        return msg.content;
      }
    }
    return "";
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
        const endpoint = (await this.buildEndpoints(clientId)).find(
          (item) => item.tab.tabId === String(record.tabId ?? record.task.resolvedTabId),
        );
        if (!endpoint) throw new Error("Recovered Remote endpoint is offline");
        await this.resolveTarget(record.task, clientId, claimToken, endpoint);
        const prepared = await this.options.database.remoteTasks.get(record.id);
        if (!prepared?.runId) throw new Error("Recovered Remote target was not persisted");
        return prepared;
      },
      recoverAcceptance: (task) => transport.recoverAcceptance(task),
      refreshAcceptance: async (task) => {
        await this.options.remoteTasks.refreshAcceptance(task);
        if (task.action === "agent.steer" || !task.executionToken || transport !== this.transport)
          return;
        const stored = await this.options.database.remoteTasks.get(task.taskId);
        if (!stored?.runId || stored.executionStatus !== "executing") return;
        const run = await (await this.options.supervisor).getRun(stored.runId);
        if (!run || transport !== this.transport || !backgroundState(run)) return;
        const owner = { taskId: task.taskId, executionToken: task.executionToken };
        this.activeRemoteRuns.set(run.id, owner);
        this.publishState(owner, run, true);
      },
      getRunForTask: (task) => {
        const runId = task.runId;
        if (!runId) return Promise.resolve(undefined);
        return this.options.supervisor.then((supervisor) => supervisor.getRun(runId));
      },
      resumeTask: (record, task) => this.resumeRecoveredTask(record, task),
      recoverActiveRun: (runId) =>
        this.options.loadWorkflow().then((workflow) => workflow.recoverRun(runId)),
      reportTerminal: (taskId, type, payload) => this.recordTerminal(taskId, type, payload),
    });
  }

  async listBackgroundTasks() {
    const supervisor = await this.options.supervisor;
    const items = [];
    for (const [runId, owner] of [...this.activeRemoteRuns]) {
      const stored = await this.options.database.remoteTasks.get(owner.taskId);
      if (!stored || stored.runId !== runId || stored.executionStatus !== "executing") continue;
      const isOpenedTabTask =
        stored.createdTab && stored.task.action === "tab.open_run" && stored.tabId !== undefined;
      const isDirectChatTask =
        stored.task.action === "agent.run" &&
        stored.tabId === undefined &&
        (isRemoteAgentTabId(stored.task.resolvedTabId) ||
          isRemoteAgentTabId(stored.task.target.tabId));
      if (!isOpenedTabTask && !isDirectChatTask) continue;
      const run = await supervisor.getRun(runId);
      const state = run && backgroundState(run);
      if (!state || this.activeRemoteRuns.get(runId) !== owner) continue;
      let urlOrigin = "";
      let host = "";
      if (isOpenedTabTask && stored.task.input.url) {
        try {
          const parsedUrl = new URL(stored.task.input.url);
          urlOrigin = parsedUrl.origin;
          host = parsedUrl.host;
        } catch {
          urlOrigin = "";
          host = "";
        }
      } else if (run?.target?.url) {
        try {
          const parsedUrl = new URL(run.target.url);
          urlOrigin = parsedUrl.origin;
          host = parsedUrl.host;
        } catch {
          urlOrigin = "";
          host = "";
        }
      }
      const effectiveTabId = isOpenedTabTask ? stored.tabId : run?.target?.tabId;
      items.push({
        id: `remote:${owner.taskId}`,
        sourceRunId: runId,
        childRunId: runId,
        ...(effectiveTabId === undefined ? {} : { tabId: effectiveTabId }),
        url: urlOrigin,
        host,
        status: "active" as const,
        phase: "monitoring",
        state,
        createdAt: stored.receivedAt,
        channel: owner.taskId.startsWith("a2a_") ? ("a2a" as const) : ("remote" as const),
      });
    }
    return items;
  }

  async stopBackgroundTask(id: string): Promise<boolean> {
    const item = (await this.listBackgroundTasks()).find((task) => task.id === id);
    if (!item || this.activeRemoteRuns.get(item.childRunId)?.taskId !== id.slice("remote:".length))
      return false;
    await this.cancelRun(item.childRunId);
    return true;
  }

  private async cancelTask(taskId: string): Promise<void> {
    this.recoveredExecutions
      .get(taskId)
      ?.abort(new DOMException("Remote task cancelled", "AbortError"));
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
    if (
      stored.tabId === undefined &&
      (isRemoteAgentTabId(stored.task.resolvedTabId) ||
        isRemoteAgentTabId(stored.task.target.tabId))
    ) {
      return { runId: stored.runId, tabId: undefined, createdTab: false };
    }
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
    this.clearDeltaOffsets(pending.taskId);
    this.publishedStates.delete(pending.taskId);
    for (const [id, owner] of this.activeRemoteRuns)
      if (owner.taskId === pending.taskId) this.activeRemoteRuns.delete(id);
  }
}
