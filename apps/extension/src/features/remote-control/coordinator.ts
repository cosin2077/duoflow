import {
  type AgentRun,
  type CanonicalMessage,
  type ConversationId,
  ConversationIdSchema,
  isRemoteAgentTabId,
  type LiveTelemetryEvent,
  MessageIdSchema,
  matchesExcludedSitePattern,
  REMOTE_AGENT_TAB_ID,
  type RemoteEndpoint,
  type RemotePublicTask,
  type RemoteTask,
  type RemoteWsRpcMethod,
  type RunEvent,
  type RunId,
  type SettingsSnapshot,
  ToolCallIdSchema,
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
import { serverSettingsIdentity } from "../server/types";
import {
  type DocumentBinding,
  type DocumentRegistry,
  pageTargetFromDocument,
} from "../supervisor/document-registry";
import type { AgentSupervisor } from "../supervisor/supervisor";
import {
  getOrCreateRemoteClientId,
  getRemoteDocumentSequence,
  getRemoteSessionConversationId,
  type RemoteClientIdStorage,
  type RemoteControlClientOptions,
  setRemoteSessionConversationId,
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

const MAX_TOOL_DELTA_SUMMARY_CHARS = 160;
const MAX_TOOL_DELTA_PREVIEW_CHARS = 2_048;

function summarizeToolArgsForDelta(args: unknown): {
  argsSummary?: string;
  argsPreview?: string;
} {
  if (!args || typeof args !== "object") return {};
  const record = args as Record<string, unknown>;
  let argsSummary: string | undefined;
  const preferredKeys = [
    "url",
    "query",
    "command",
    "selector",
    "path",
    "filePath",
    "text",
    "title",
    "action",
    "name",
  ];
  for (const key of preferredKeys) {
    const val = record[key];
    if (typeof val === "string" && val.trim()) {
      const compact = val.trim().replace(/\s+/g, " ");
      argsSummary = truncateText(`${key}: ${compact}`, MAX_TOOL_DELTA_SUMMARY_CHARS);
      break;
    }
  }
  let argsPreview: string | undefined;
  try {
    const json = JSON.stringify(record);
    if (json && json !== "{}") {
      argsPreview = truncateText(json, MAX_TOOL_DELTA_PREVIEW_CHARS);
      if (!argsSummary) {
        argsSummary = truncateText(json, MAX_TOOL_DELTA_SUMMARY_CHARS);
      }
    }
  } catch {
    // Best-effort preview only.
  }
  return {
    ...(argsSummary ? { argsSummary } : {}),
    ...(argsPreview ? { argsPreview } : {}),
  };
}

function summarizeToolObservationForDelta(observation: unknown): string | undefined {
  if (typeof observation !== "string") return undefined;
  const trimmed = observation.trim();
  if (!trimmed) return undefined;
  return truncateText(trimmed, MAX_TOOL_DELTA_PREVIEW_CHARS);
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
  conversations: Array<
    | { id: string; title: string; updatedAt: number; ephemeralTask?: boolean | undefined }
    | undefined
  >,
) {
  return conversations.flatMap((conversation) => {
    if (conversation === undefined || conversation.ephemeralTask === true) return [];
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

function remoteSessionStorageKey(origin: "remote" | "a2a", sessionKey: string): string {
  return `${origin}:${sessionKey.trim()}`;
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
    delta: {
      kind: "text" | "thinking" | "tool" | "status";
      text?: string;
      detail?: Record<string, unknown>;
    },
  ): void;
  sendTelemetryEvents?(events: readonly LiveTelemetryEvent[]): boolean;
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
  executePageCommand?(tabId: number, command: Record<string, unknown>): Promise<unknown>;
  waitForTabLoad?(
    tabId: number,
    waitUntil: "domcontentloaded" | "load",
    timeoutMs: number,
  ): Promise<{ loaded: boolean; url?: string; title?: string; elapsed: number }>;
  historyAction?(
    tabId: number,
    action: "back" | "forward" | "reload" | "activate",
    options?: { bypassCache?: boolean },
  ): Promise<{ url?: string; title?: string }>;
  readConsoleLogs?(
    tabId: number,
    options: {
      level?: "error" | "warn" | "info" | "log";
      limit: number;
      clear?: boolean;
    },
  ): Promise<{ logs: Array<Record<string, unknown>>; cleared?: boolean }>;
  checkWaitCondition?(
    tabId: number,
    condition: { text?: string; textGone?: string; urlIncludes?: string },
  ): Promise<{ matched: boolean; url: string }>;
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
  onTelemetryWatchChange?(enabled: boolean): void;
  /** 后台失败的统一出口；默认写一条 runtimeEvent，便于排障而不改变控制流。 */
  reportDiagnostic?(stage: string, error: unknown): void;
}

export class RemoteControlCoordinator {
  private readonly preparedTargets: PreparedRemoteTargetStore;
  private readonly executor: RemoteTaskExecutor;
  private transport: RemoteControlTransport | undefined;
  private transportFingerprint: string | undefined;
  private transportServerIdentity: string | undefined;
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

  sendTelemetryEvents(
    events: readonly LiveTelemetryEvent[],
    expectedServerIdentity?: string,
  ): boolean {
    if (
      expectedServerIdentity &&
      this.transportServerIdentity &&
      expectedServerIdentity !== this.transportServerIdentity
    ) {
      return false;
    }
    return this.transport?.sendTelemetryEvents?.(events) ?? false;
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
    const currentFingerprint = await remoteControlConnectionFingerprint(snapshot.services.server);
    const currentServerIdentity = serverSettingsIdentity(snapshot.services.server);
    const authorized =
      snapshot.permissions.remoteControl.enabled &&
      snapshot.permissions.remoteControl.connectionFingerprint === currentFingerprint;
    if (!authorized) {
      const previous = this.transport;
      this.transport = undefined;
      this.transportFingerprint = undefined;
      this.transportServerIdentity = undefined;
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
    if (
      this.transport !== undefined &&
      !this.transport.isStopped?.() &&
      this.transportFingerprint === currentFingerprint &&
      this.transportServerIdentity === currentServerIdentity
    ) {
      return;
    }
    if (this.transport !== undefined) {
      const previous = this.transport;
      this.transport = undefined;
      this.transportFingerprint = undefined;
      this.transportServerIdentity = undefined;
      previous.stop();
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
    this.transportFingerprint = currentFingerprint;
    this.transportServerIdentity = currentServerIdentity;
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
        const sessionConvId =
          task.target.conversation.mode === "session" && task.target.conversation.sessionKey
            ? await this.lookupSessionConversationId(origin, task.target.conversation.sessionKey)
            : undefined;
        const requestedConversation = ConversationIdSchema.parse(
          task.target.conversation.mode === "id"
            ? task.target.conversation.id
            : task.target.conversation.mode === "session"
              ? sessionConvId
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
      const { draft, runOwnership } = await this.resolveOrCreateRemoteDraft(
        workflow,
        task,
        undefined,
        origin,
        true,
      );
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
      const remoteOrigin = task.taskId.startsWith("a2a_") ? ("a2a" as const) : ("remote" as const);
      await this.options.remoteTasks.savePreparedTab(task.taskId, tabId, true);
      try {
        const { draft, runOwnership } = await this.resolveOrCreateRemoteDraft(
          workflow,
          task,
          pageTargetFromDocument(binding),
          remoteOrigin,
          false,
        );
        return this.persistResolvedTarget(
          task,
          clientId,
          claimToken,
          { runId: draft.run.id, tabId, createdTab: true },
          { tabId: String(tabId), convId: draft.conversation.id },
          runOwnership,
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
    const remoteOrigin = task.taskId.startsWith("a2a_") ? ("a2a" as const) : ("remote" as const);

    if (task.action === "agent.steer") {
      const sessionConvId =
        task.target.conversation.mode === "session" && task.target.conversation.sessionKey
          ? await this.lookupSessionConversationId(
              remoteOrigin,
              task.target.conversation.sessionKey,
            )
          : undefined;
      const requestedConversation = ConversationIdSchema.parse(
        task.target.conversation.mode === "id"
          ? task.target.conversation.id
          : task.target.conversation.mode === "session"
            ? sessionConvId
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

    const { draft, runOwnership } = await this.resolveOrCreateRemoteDraft(
      workflow,
      task,
      pageTarget,
      remoteOrigin,
      true,
    );
    return this.persistResolvedTarget(
      task,
      clientId,
      claimToken,
      { runId: draft.run.id, tabId: binding.tabId, createdTab: false },
      { tabId: String(binding.tabId), convId: draft.conversation.id },
      runOwnership,
    );
  }

  private async lookupSessionConversationId(
    origin: "remote" | "a2a",
    sessionKey: string,
  ): Promise<ReturnType<typeof ConversationIdSchema.parse> | undefined> {
    const stored = await getRemoteSessionConversationId(
      this.options.clientIdStorage,
      remoteSessionStorageKey(origin, sessionKey),
    );
    if (!stored) return undefined;
    const parsed = ConversationIdSchema.safeParse(stored);
    if (!parsed.success) return undefined;
    const existingConv = await this.options.database.conversations.get(parsed.data);
    if (!existingConv) return undefined;
    if (origin === "a2a" && existingConv.origin !== "a2a") return undefined;
    return parsed.data;
  }

  private async latestReusableConversationId(
    origin: "remote" | "a2a",
    tabId?: number,
  ): Promise<ReturnType<typeof ConversationIdSchema.parse> | undefined> {
    const runs = (await this.options.database.runs.toArray())
      .filter((run) =>
        tabId === undefined ? run.target?.tabId === undefined : run.target?.tabId === tabId,
      )
      .sort((left, right) => right.updatedAt - left.updatedAt);
    const seen = new Set<string>();
    for (const run of runs) {
      if (seen.has(run.conversationId)) continue;
      seen.add(run.conversationId);
      const conv = await this.options.database.conversations.get(run.conversationId);
      if (!conv || conv.ephemeralTask === true) continue;
      if (origin === "a2a" && conv.origin !== "a2a") continue;
      return run.conversationId;
    }
    return undefined;
  }

  private async resolveOrCreateRemoteDraft(
    workflow: AgentWorkflow,
    task: RemotePublicTask,
    pageTarget: ReturnType<typeof pageTargetFromDocument> | undefined,
    origin: "remote" | "a2a",
    allowLastFallback: boolean,
  ): Promise<{
    draft: Awaited<ReturnType<AgentWorkflow["createDraft"]>>;
    runOwnership: PreparedRunOwnership;
  }> {
    const { mode, id, sessionKey, ephemeral } = task.target.conversation;
    const createOptions = {
      origin,
      ...(ephemeral === true ? { ephemeralTask: true } : {}),
    };

    if (mode === "new") {
      return {
        draft: await workflow.createDraft(pageTarget, undefined, createOptions),
        runOwnership: "conversation",
      };
    }

    let requested: ReturnType<typeof ConversationIdSchema.parse> | undefined;
    if (mode === "id") {
      requested = ConversationIdSchema.parse(id);
    } else if (mode === "session") {
      requested = sessionKey
        ? await this.lookupSessionConversationId(origin, sessionKey)
        : undefined;
    } else if (allowLastFallback) {
      requested = await this.latestReusableConversationId(origin, pageTarget?.tabId);
    }

    if (requested === undefined) {
      return {
        draft: await workflow.createDraft(pageTarget, undefined, createOptions),
        runOwnership: "conversation",
      };
    }

    const existingConv = await this.options.database.conversations.get(requested);
    if (mode === "id" && !existingConv && pageTarget === undefined) {
      throw new Error("Conversation not found");
    }
    if (origin === "a2a" && existingConv && existingConv.origin !== "a2a") {
      throw new Error("A2A can only continue conversations created via A2A");
    }
    if (mode === "session" && !existingConv) {
      return {
        draft: await workflow.createDraft(pageTarget, undefined, createOptions),
        runOwnership: "conversation",
      };
    }

    const conversationRuns = (await this.options.database.runs.toArray()).filter(
      (run) => run.conversationId === requested,
    );
    if (conversationRuns.some((run) => isActiveRunStatus(run.status))) {
      throw new Error("The conversation already has an active run");
    }

    const existing = await this.latestRunForConversation(requested, pageTarget?.tabId);
    const matchesTarget =
      existing?.status === "created" &&
      (pageTarget === undefined
        ? existing.target === undefined
        : existing.target?.tabId === pageTarget.tabId &&
          existing.target?.documentId === pageTarget.documentId);
    if (existing && matchesTarget) {
      const repository = this.options.createConversationRepository(this.options.database);
      const aggregate = await repository.get(requested);
      if (!aggregate) throw new Error("Remote conversation is unavailable");
      return {
        draft: { run: existing, ...aggregate },
        runOwnership: "none",
      };
    }

    // Self-heal stale unstarted draft runs (e.g. left behind after an interrupted attempt or
    // older extension version) before creating a fresh draft so they cannot lock the conversation.
    const recoverable = await this.options.remoteTasks.listRecoverable();
    const activeOwnedRunIds = new Set(
      recoverable
        .filter((record) => record.id !== task.taskId && record.runId !== undefined)
        .map((record) => record.runId),
    );
    for (const staleDraft of conversationRuns) {
      if (staleDraft.status !== "created") continue;
      if (activeOwnedRunIds.has(staleDraft.id)) continue;
      await workflow.discardDraft(staleDraft.id).catch(() => undefined);
    }

    return {
      draft: await workflow.createConversationDraft(requested, pageTarget),
      runOwnership: "draft",
    };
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
      const sessionKey = task.target.conversation.sessionKey;
      if (sessionKey && task.action !== "agent.steer") {
        const origin = task.taskId.startsWith("a2a_") ? ("a2a" as const) : ("remote" as const);
        await setRemoteSessionConversationId(
          this.options.clientIdStorage,
          remoteSessionStorageKey(origin, sessionKey),
          resolved.convId,
        ).catch(() => undefined);
      }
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
    } catch (error) {
      // Never leave an unstarted draft Run behind if execution failed before leaving "created".
      const stored = await this.options.database.remoteTasks
        .get(task.taskId)
        .catch(() => undefined);
      const currentRun = await this.options.supervisor
        .then((supervisor) => supervisor.getRun(prepared.runId))
        .catch(() => undefined);
      if (currentRun?.status === "created") {
        if (stored?.runOwnership === "draft") {
          await workflow.discardDraft(prepared.runId).catch(() => undefined);
        } else if (stored?.runOwnership === "conversation") {
          await workflow.deleteConversation(prepared.runId).catch(() => undefined);
        }
      }
      throw error;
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
        onTelemetryWatchChange: (enabled) => this.options.onTelemetryWatchChange?.(enabled),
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
      const snapshot = await this.options.loadSettings();
      await this.assertTabAllowedByPolicy(undefined, snapshot, url.href);
      const active = params.active === true;
      const created = await this.options.tabs.create({ url: url.href, active });
      if (typeof created.id !== "number") {
        throw new Error("Failed to open tab");
      }
      return { tabId: String(created.id), url: url.href, active };
    }
    if (method === "tabs.close") {
      const tabId = this.parsePositiveTabId(params.tabId);
      if (params.force !== true) {
        await this.assertTabNotBusy(tabId);
      }
      await this.options.tabs.remove(tabId);
      this.removeTab(tabId);
      return { closed: true, tabId: String(tabId) };
    }
    if (method === "tabs.navigate") {
      const tabId = this.parsePositiveTabId(params.tabId);
      const rawUrl = typeof params.url === "string" ? params.url.trim() : "";
      const url = assertRemoteHttpUrl(rawUrl);
      const snapshot = await this.options.loadSettings();
      await this.assertTabAllowedByPolicy(tabId, snapshot, url.href);
      await this.assertTabNotBusy(tabId);
      if (!this.options.tabs.update) {
        throw new Error("Tab navigation is not available in this runtime");
      }
      const waitUntil =
        params.waitUntil === "domcontentloaded" || params.waitUntil === "load"
          ? params.waitUntil
          : "none";
      const timeoutMs =
        typeof params.timeoutMs === "number" && Number.isFinite(params.timeoutMs)
          ? Math.min(30_000, Math.max(500, Math.floor(params.timeoutMs)))
          : 15_000;
      await this.options.tabs.update(tabId, { url: url.href });
      if (waitUntil !== "none" && this.options.tabs.waitForTabLoad) {
        const waited = await this.options.tabs.waitForTabLoad(tabId, waitUntil, timeoutMs);
        return {
          navigated: true,
          tabId: String(tabId),
          url: waited.url ?? url.href,
          ...(waited.title ? { title: waited.title } : {}),
          loaded: waited.loaded,
          elapsed: waited.elapsed,
        };
      }
      return { navigated: true, tabId: String(tabId), url: url.href };
    }
    if (method === "tabs.screenshot") {
      const tabId = this.parsePositiveTabId(params.tabId);
      const snapshot = await this.options.loadSettings();
      await this.assertTabAllowedByPolicy(tabId, snapshot);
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
      const tabId = this.parsePositiveTabId(params.tabId);
      const snapshot = await this.options.loadSettings();
      await this.assertTabAllowedByPolicy(tabId, snapshot);
      const selector =
        typeof params.selector === "string" && params.selector.trim()
          ? params.selector.trim().slice(0, 500)
          : undefined;
      const maxChars =
        typeof params.maxChars === "number" && Number.isFinite(params.maxChars)
          ? Math.min(120_000, Math.max(500, Math.floor(params.maxChars)))
          : 40_000;
      if (params.mode === "readable") {
        if (!this.options.tabs.executePageCommand) {
          throw new Error("Readable content extraction is not available in this runtime");
        }
        const scope =
          params.scope === "article" ||
          params.scope === "page" ||
          params.scope === "selection" ||
          params.scope === "selector" ||
          params.scope === "element"
            ? params.scope
            : selector
              ? "selector"
              : "article";
        const index = this.parseOptionalPositiveInt(params.index);
        const revision = this.parseOptionalPositiveInt(params.revision);
        const readable = (await this.options.tabs.executePageCommand(tabId, {
          type: "extractReadableContent",
          scope,
          ...(selector ? { selector } : {}),
          ...(index !== undefined ? { index } : {}),
          ...(revision !== undefined ? { revision } : {}),
          embedImages: false,
          maxPendingImages: 0,
        })) as {
          title?: string;
          url?: string;
          siteName?: string;
          author?: string;
          publishedTime?: string;
          excerpt?: string;
          lang?: string;
          scope?: string;
          resolvedScope?: string;
          markdownBody?: string;
          plainTextBody?: string;
          charCount?: number;
        };
        const rawMarkdown = typeof readable.markdownBody === "string" ? readable.markdownBody : "";
        const rawText = typeof readable.plainTextBody === "string" ? readable.plainTextBody : "";
        const truncated = rawMarkdown.length > maxChars || rawText.length > maxChars;
        return {
          tabId: String(tabId),
          mode: "readable",
          url: readable.url ?? "",
          title: readable.title ?? "",
          ...(readable.siteName ? { siteName: readable.siteName } : {}),
          ...(readable.author ? { author: readable.author } : {}),
          ...(readable.publishedTime ? { publishedTime: readable.publishedTime } : {}),
          ...(readable.excerpt ? { excerpt: readable.excerpt } : {}),
          ...(readable.lang ? { lang: readable.lang } : {}),
          scope: readable.scope ?? scope,
          ...(readable.resolvedScope ? { resolvedScope: readable.resolvedScope } : {}),
          markdown: rawMarkdown.slice(0, maxChars),
          text: rawText.slice(0, maxChars),
          charCount: readable.charCount ?? rawText.length,
          truncated,
        };
      }
      if (!this.options.tabs.extractContent) {
        throw new Error("Tab content extraction is not available in this runtime");
      }
      const maxItems =
        typeof params.maxItems === "number" && Number.isFinite(params.maxItems)
          ? Math.min(100, Math.max(1, Math.floor(params.maxItems)))
          : 20;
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
      return { tabId: String(tabId), mode: "text", ...extracted };
    }
    if (method === "tabs.eval") {
      const tabId = this.parsePositiveTabId(params.tabId);
      const expression = typeof params.expression === "string" ? params.expression.trim() : "";
      if (!expression || expression.length > 16_000) {
        throw new Error("Expression must be 1-16000 characters");
      }
      const snapshot = await this.options.loadSettings();
      await this.assertTabAllowedByPolicy(tabId, snapshot);
      this.assertWritableExecutionMode(snapshot);
      if (!snapshot.permissions.enhancedControl.enabled) {
        throw new Error("PERMISSION_DENIED: tabs.eval requires enhancedControl permission");
      }
      if (!this.options.tabs.evalExpression) {
        throw new Error("Tab eval is not available in this runtime");
      }
      const evaluated = await this.options.tabs.evalExpression(tabId, expression);
      return { tabId: String(tabId), value: evaluated.value };
    }
    if (method === "tabs.snapshot") {
      const tabId = this.parsePositiveTabId(params.tabId);
      const snapshot = await this.options.loadSettings();
      await this.assertTabAllowedByPolicy(tabId, snapshot);
      if (!this.options.tabs.executePageCommand) {
        throw new Error("Tab snapshot is not available in this runtime");
      }
      const viewportOnly = params.viewportOnly === true;
      const selector =
        typeof params.selector === "string" && params.selector.trim()
          ? params.selector.trim().slice(0, 4_000)
          : undefined;
      const maxNodes =
        typeof params.maxNodes === "number" && Number.isFinite(params.maxNodes)
          ? Math.min(250, Math.max(1, Math.floor(params.maxNodes)))
          : 250;
      const includeOutline = params.includeOutline !== false;
      const raw = (await this.options.tabs.executePageCommand(tabId, {
        type: "snapshot",
        ...(viewportOnly ? { viewportOnly: true } : {}),
        ...(selector ? { selector } : {}),
      })) as Record<string, unknown>;
      const nodes = Array.isArray(raw.nodes) ? raw.nodes : [];
      const clippedNodes = nodes.length > maxNodes ? nodes.slice(0, maxNodes) : nodes;
      const result: Record<string, unknown> = {
        ...raw,
        tabId: String(tabId),
        nodes: clippedNodes,
        ...(nodes.length > maxNodes ? { truncated: true } : {}),
      };
      if (!includeOutline) {
        delete result.outline;
      }
      return result;
    }
    if (method === "tabs.act") {
      const tabId = this.parsePositiveTabId(params.tabId);
      const snapshot = await this.options.loadSettings();
      await this.assertTabAllowedByPolicy(tabId, snapshot);
      this.assertWritableExecutionMode(snapshot);
      await this.assertTabNotBusy(tabId);
      if (!this.options.tabs.executePageCommand) {
        throw new Error("Tab actions are not available in this runtime");
      }
      const action = typeof params.action === "string" ? params.action : "";
      const allowCommit = params.allowCommit === true;
      const command = this.buildFastPathActCommand(action, params, allowCommit);
      const outcome = await this.options.tabs.executePageCommand(tabId, command);
      return {
        tabId: String(tabId),
        action,
        result: outcome ?? { ok: true },
      };
    }
    if (method === "tabs.wait") {
      const tabId = this.parsePositiveTabId(params.tabId);
      const snapshot = await this.options.loadSettings();
      await this.assertTabAllowedByPolicy(tabId, snapshot);
      const timeoutMs =
        typeof params.timeoutMs === "number" && Number.isFinite(params.timeoutMs)
          ? Math.min(30_000, Math.max(0, Math.floor(params.timeoutMs)))
          : 10_000;
      const pollMs =
        typeof params.pollMs === "number" && Number.isFinite(params.pollMs)
          ? Math.min(2_000, Math.max(50, Math.floor(params.pollMs)))
          : 150;
      const load =
        params.load === "domcontentloaded" || params.load === "load" ? params.load : undefined;
      const selector =
        typeof params.selector === "string" && params.selector.trim()
          ? params.selector.trim().slice(0, 4_000)
          : undefined;
      const text =
        typeof params.text === "string" && params.text.trim()
          ? params.text.trim().slice(0, 1_000)
          : undefined;
      const textGone =
        typeof params.textGone === "string" && params.textGone.trim()
          ? params.textGone.trim().slice(0, 1_000)
          : undefined;
      const urlIncludes =
        typeof params.urlIncludes === "string" && params.urlIncludes.trim()
          ? params.urlIncludes.trim().slice(0, 1_000)
          : undefined;
      const ms =
        typeof params.ms === "number" && Number.isFinite(params.ms)
          ? Math.min(30_000, Math.max(0, Math.floor(params.ms)))
          : undefined;

      if (load) {
        if (!this.options.tabs.waitForTabLoad) {
          throw new Error("Tab load waiting is not available in this runtime");
        }
        const waited = await this.options.tabs.waitForTabLoad(tabId, load, timeoutMs);
        return {
          tabId: String(tabId),
          condition: "load",
          state: load,
          matched: waited.loaded,
          elapsed: waited.elapsed,
          ...(waited.url ? { url: waited.url } : {}),
        };
      }
      if (selector) {
        if (!this.options.tabs.executePageCommand) {
          throw new Error("Tab waitFor is not available in this runtime");
        }
        const state =
          params.state === "present" ||
          params.state === "gone" ||
          params.state === "visible" ||
          params.state === "hidden" ||
          params.state === "clickable"
            ? params.state
            : "visible";
        const waited = (await this.options.tabs.executePageCommand(tabId, {
          type: "waitFor",
          selector,
          state,
          timeout: timeoutMs,
          poll: pollMs,
        })) as { matched?: boolean; state?: string; elapsed?: number };
        return {
          tabId: String(tabId),
          condition: "selector",
          selector,
          state: waited.state ?? state,
          matched: waited.matched === true,
          elapsed: waited.elapsed ?? 0,
        };
      }
      if (text || textGone || urlIncludes) {
        if (!this.options.tabs.checkWaitCondition) {
          throw new Error("Tab condition waiting is not available in this runtime");
        }
        const started = Date.now();
        let lastUrl = "";
        let matched = false;
        while (true) {
          const check = await this.options.tabs.checkWaitCondition(tabId, {
            ...(text ? { text } : {}),
            ...(textGone ? { textGone } : {}),
            ...(urlIncludes ? { urlIncludes } : {}),
          });
          lastUrl = check.url;
          if (check.matched) {
            matched = true;
            break;
          }
          const remaining = timeoutMs - (Date.now() - started);
          if (remaining <= 0) break;
          await new Promise((resolve) => setTimeout(resolve, Math.min(pollMs, remaining)));
        }
        return {
          tabId: String(tabId),
          condition: text ? "text" : textGone ? "textGone" : "urlIncludes",
          matched,
          elapsed: Date.now() - started,
          ...(lastUrl ? { url: lastUrl } : {}),
        };
      }
      if (ms !== undefined) {
        const started = Date.now();
        if (this.options.tabs.executePageCommand) {
          await this.options.tabs.executePageCommand(tabId, { type: "wait", milliseconds: ms });
        } else {
          await new Promise((resolve) => setTimeout(resolve, ms));
        }
        return {
          tabId: String(tabId),
          condition: "delay",
          matched: true,
          elapsed: Date.now() - started,
        };
      }
      throw new Error(
        "tabs.wait requires one of: selector, text, textGone, urlIncludes, load, or ms",
      );
    }
    if (method === "tabs.batch") {
      const tabId = this.parsePositiveTabId(params.tabId);
      const snapshot = await this.options.loadSettings();
      await this.assertTabAllowedByPolicy(tabId, snapshot);
      this.assertWritableExecutionMode(snapshot);
      await this.assertTabNotBusy(tabId);
      if (!this.options.tabs.executePageCommand) {
        throw new Error("Tab batch actions are not available in this runtime");
      }
      if (!Array.isArray(params.steps) || params.steps.length === 0 || params.steps.length > 16) {
        throw new Error("tabs.batch requires 1-16 steps");
      }
      const revision = this.parseOptionalPositiveInt(params.revision);
      const onError = params.onError === "skip" ? "skip" : "abort";
      const stopOnUrlChange = params.stopOnUrlChange !== false;
      const settleMs =
        typeof params.settleMs === "number" && Number.isFinite(params.settleMs)
          ? Math.min(2_000, Math.max(0, Math.floor(params.settleMs)))
          : 320;
      const allowCommit = params.allowCommit === true;
      const outcome = (await this.options.tabs.executePageCommand(tabId, {
        type: "batchActions",
        ...(revision !== undefined ? { revision } : {}),
        steps: params.steps,
        onError,
        stopOnUrlChange,
        settleMs,
        commitApproved: allowCommit,
        allowSensitive: false,
      })) as Record<string, unknown>;
      return {
        tabId: String(tabId),
        ...outcome,
      };
    }
    if (method === "tabs.history") {
      const tabId = this.parsePositiveTabId(params.tabId);
      const action =
        params.action === "back" ||
        params.action === "forward" ||
        params.action === "reload" ||
        params.action === "activate"
          ? params.action
          : undefined;
      if (!action) {
        throw new Error("tabs.history action must be one of: back, forward, reload, activate");
      }
      const snapshot = await this.options.loadSettings();
      await this.assertTabAllowedByPolicy(tabId, snapshot);
      if (action !== "activate") {
        await this.assertTabNotBusy(tabId);
      }
      if (!this.options.tabs.historyAction) {
        throw new Error("Tab history control is not available in this runtime");
      }
      const bypassCache = params.bypassCache === true;
      const waitUntil =
        params.waitUntil === "domcontentloaded" || params.waitUntil === "load"
          ? params.waitUntil
          : "none";
      const timeoutMs =
        typeof params.timeoutMs === "number" && Number.isFinite(params.timeoutMs)
          ? Math.min(30_000, Math.max(500, Math.floor(params.timeoutMs)))
          : 15_000;
      const info = await this.options.tabs.historyAction(tabId, action, { bypassCache });
      if (action !== "activate" && waitUntil !== "none" && this.options.tabs.waitForTabLoad) {
        const waited = await this.options.tabs.waitForTabLoad(tabId, waitUntil, timeoutMs);
        return {
          tabId: String(tabId),
          action,
          ...(waited.url || info.url ? { url: waited.url ?? info.url } : {}),
          ...(waited.title || info.title ? { title: waited.title ?? info.title } : {}),
          loaded: waited.loaded,
          elapsed: waited.elapsed,
        };
      }
      return {
        tabId: String(tabId),
        action,
        ...(info.url ? { url: info.url } : {}),
        ...(info.title ? { title: info.title } : {}),
      };
    }
    if (method === "tabs.network") {
      const tabId = this.parsePositiveTabId(params.tabId);
      const snapshot = await this.options.loadSettings();
      await this.assertTabAllowedByPolicy(tabId, snapshot);
      const action =
        params.action === "inspect" || params.action === "clear" ? params.action : "snapshot";
      if (action === "clear") {
        this.assertWritableExecutionMode(snapshot);
      }
      if (!this.options.tabs.executePageCommand) {
        throw new Error("Tab network log is not available in this runtime");
      }
      const limit =
        typeof params.limit === "number" && Number.isFinite(params.limit)
          ? Math.min(100, Math.max(1, Math.floor(params.limit)))
          : 30;
      const command: Record<string, unknown> = {
        type: "networkLog",
        action,
        limit,
      };
      if (
        params.entryType === "resource" ||
        params.entryType === "fetch" ||
        params.entryType === "xhr" ||
        params.entryType === "ws" ||
        params.entryType === "sse" ||
        params.entryType === "click" ||
        params.entryType === "dom"
      ) {
        command.entryType = params.entryType;
      }
      if (typeof params.urlIncludes === "string" && params.urlIncludes.trim()) {
        command.urlIncludes = params.urlIncludes.trim().slice(0, 500);
      }
      if (typeof params.method === "string" && params.method.trim()) {
        command.method = params.method.trim().slice(0, 20);
      }
      if (
        params.statusRange === "2xx" ||
        params.statusRange === "3xx" ||
        params.statusRange === "4xx" ||
        params.statusRange === "5xx" ||
        params.statusRange === "4xx-5xx"
      ) {
        command.statusRange = params.statusRange;
      }
      if (
        typeof params.sinceMs === "number" &&
        Number.isFinite(params.sinceMs) &&
        params.sinceMs >= 1
      ) {
        command.sinceMs = Math.min(86_400_000, Math.floor(params.sinceMs));
      }
      if (typeof params.hasJsonBody === "boolean") {
        command.hasJsonBody = params.hasJsonBody;
      }
      if (typeof params.networkId === "string" && params.networkId.trim()) {
        command.networkId = params.networkId.trim().slice(0, 160);
      }
      if (typeof params.jsonPath === "string" && params.jsonPath.trim()) {
        command.jsonPath = params.jsonPath.trim().slice(0, 200);
      }
      if (Array.isArray(params.fields)) {
        const cleanFields = params.fields
          .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
          .slice(0, 24)
          .map((item) => item.trim().slice(0, 100));
        if (cleanFields.length > 0) command.fields = cleanFields;
      }
      if (
        typeof params.sampleLimit === "number" &&
        Number.isFinite(params.sampleLimit) &&
        params.sampleLimit >= 1
      ) {
        command.sampleLimit = Math.min(20, Math.floor(params.sampleLimit));
      }
      if (typeof params.includeFullProjected === "boolean") {
        command.includeFullProjected = params.includeFullProjected;
      }
      const outcome = (await this.options.tabs.executePageCommand(tabId, command)) as Record<
        string,
        unknown
      >;
      return {
        tabId: String(tabId),
        action,
        ...outcome,
      };
    }
    if (method === "tabs.console") {
      const tabId = this.parsePositiveTabId(params.tabId);
      const snapshot = await this.options.loadSettings();
      await this.assertTabAllowedByPolicy(tabId, snapshot);
      const clear = params.clear === true;
      if (clear) {
        this.assertWritableExecutionMode(snapshot);
      }
      if (!this.options.tabs.readConsoleLogs) {
        throw new Error("Tab console logs are not available in this runtime");
      }
      const level =
        params.level === "error" ||
        params.level === "warn" ||
        params.level === "info" ||
        params.level === "log"
          ? params.level
          : undefined;
      const limit =
        typeof params.limit === "number" && Number.isFinite(params.limit)
          ? Math.min(200, Math.max(1, Math.floor(params.limit)))
          : 50;
      const result = await this.options.tabs.readConsoleLogs(tabId, {
        ...(level ? { level } : {}),
        limit,
        clear,
      });
      return {
        tabId: String(tabId),
        logs: result.logs,
        total: result.logs.length,
        ...(result.cleared ? { cleared: true } : {}),
      };
    }
    if (method === "conversations.message.get") {
      const parsedId = ConversationIdSchema.safeParse(params.convId);
      if (!parsedId.success) {
        throw new Error("Invalid conversation id");
      }
      const messageId =
        typeof params.messageId === "string" && params.messageId.trim()
          ? params.messageId.trim()
          : "";
      if (!messageId) {
        throw new Error("Invalid message id");
      }
      const repository = this.options.createConversationRepository(this.options.database) as {
        get(id: ConversationId): Promise<unknown>;
        getMessageDetail?: (
          id: ConversationId,
          msgId: string,
        ) => Promise<
          | {
              conversation: {
                id: string;
                title: string;
                origin?: string;
                siteOrigin?: string;
                revision?: number;
                activeStartSeq?: number;
                createdAt: number;
                updatedAt: number;
              };
              index: number;
              message: Record<string, unknown>;
              toolResults: Array<Record<string, unknown>>;
            }
          | undefined
        >;
      };
      let detail:
        | {
            conversation: {
              id: string;
              title: string;
              origin?: string;
              siteOrigin?: string;
              revision?: number;
              activeStartSeq?: number;
              createdAt: number;
              updatedAt: number;
            };
            index: number;
            message: Record<string, unknown>;
            toolResults: Array<Record<string, unknown>>;
          }
        | undefined;
      if (typeof repository.getMessageDetail === "function") {
        detail = await repository.getMessageDetail(parsedId.data, messageId);
      } else {
        const aggregate = (await repository.get(parsedId.data)) as
          | {
              conversation: {
                id: string;
                title: string;
                origin?: string;
                siteOrigin?: string;
                revision?: number;
                activeStartSeq?: number;
                createdAt: number;
                updatedAt: number;
              };
              messages?: Array<Record<string, unknown>>;
            }
          | undefined;
        if (aggregate) {
          const all = aggregate.messages ?? [];
          const idx = all.findIndex((m) => String(m.id ?? "") === messageId);
          if (idx >= 0) {
            const target = all[idx]!;
            const wantedIds = new Set(
              Array.isArray(target.toolCalls)
                ? target.toolCalls
                    .map((tc) =>
                      tc &&
                      typeof tc === "object" &&
                      typeof (tc as { id?: unknown }).id === "string"
                        ? (tc as { id: string }).id
                        : "",
                    )
                    .filter(Boolean)
                : [],
            );
            const toolResults =
              wantedIds.size > 0
                ? all.slice(idx + 1, idx + 49).filter((cand) => {
                    const tr = cand.toolResult as { toolCallId?: unknown } | undefined;
                    return (
                      cand.role === "tool" &&
                      typeof tr?.toolCallId === "string" &&
                      wantedIds.has(tr.toolCallId)
                    );
                  })
                : [];
            detail = {
              conversation: aggregate.conversation,
              index: idx,
              message: target,
              toolResults,
            };
          }
        }
      }
      if (!detail) {
        throw new Error("Conversation message not found");
      }
      const MAX_SINGLE_MESSAGE_RPC_BYTES = 512 * 1024;
      const ENVELOPE_MARGIN_BYTES = 2 * 1024;
      const HARD_DATA_BUDGET_BYTES = MAX_SINGLE_MESSAGE_RPC_BYTES - ENVELOPE_MARGIN_BYTES;
      const encoder = new TextEncoder();
      const utf8Bytes = (value: string): number => encoder.encode(value).byteLength;
      const jsonBytes = (value: unknown): number => utf8Bytes(JSON.stringify(value));
      let truncated = false;

      // Trim a string by binary-searching its UTF-16 length so its JSON-serialized representation
      // (including quotes and any escaping such as `\"`, `\n`, `\uXXXX`) fits within `maxJsonBytes`.
      const trimStringToJsonBytes = (str: string, maxJsonBytes: number): string => {
        if (jsonBytes(str) <= maxJsonBytes) return str;
        truncated = true;
        if (maxJsonBytes <= 2) return "";
        let lo = 0;
        let hi = str.length;
        while (lo < hi) {
          const mid = (lo + hi + 1) >> 1;
          // Avoid splitting a UTF-16 surrogate pair.
          let end = mid;
          const code = str.charCodeAt(end - 1);
          if (code >= 0xd800 && code <= 0xdbff) end -= 1;
          if (jsonBytes(str.slice(0, end)) <= maxJsonBytes) {
            lo = mid;
          } else {
            hi = mid - 1;
          }
        }
        let finalEnd = lo;
        if (finalEnd > 0) {
          const code = str.charCodeAt(finalEnd - 1);
          if (code >= 0xd800 && code <= 0xdbff) finalEnd -= 1;
        }
        return str.slice(0, finalEnd);
      };

      const cloneToolResult = (raw: unknown): Record<string, unknown> | undefined => {
        if (!raw || typeof raw !== "object") return undefined;
        return { ...(raw as Record<string, unknown>) };
      };
      const cloneToolCalls = (raw: unknown): Array<Record<string, unknown>> | undefined => {
        if (!Array.isArray(raw)) return undefined;
        return raw.map((item) =>
          item && typeof item === "object" ? { ...(item as Record<string, unknown>) } : {},
        );
      };

      const formatFullMsg = (raw: Record<string, unknown>, idx?: number) => {
        const clonedToolCalls = cloneToolCalls(raw.toolCalls);
        const clonedToolResult = cloneToolResult(raw.toolResult);
        return {
          id: String(raw.id ?? ""),
          ...(idx !== undefined ? { index: idx } : {}),
          role: String(raw.role ?? "assistant"),
          content: typeof raw.content === "string" ? raw.content : "",
          ...(typeof raw.reasoning === "string" && raw.reasoning
            ? { reasoning: raw.reasoning }
            : {}),
          status: typeof raw.status === "string" ? raw.status : "complete",
          ...(raw.runOutcome !== undefined ? { runOutcome: raw.runOutcome } : {}),
          ...(clonedToolCalls !== undefined ? { toolCalls: clonedToolCalls } : {}),
          ...(clonedToolResult !== undefined ? { toolResult: clonedToolResult } : {}),
          ...(raw.contextSummary !== undefined ? { contextSummary: raw.contextSummary } : {}),
          ...(raw.usage !== undefined ? { usage: raw.usage } : {}),
          ...(raw.traceDurationMs !== undefined ? { traceDurationMs: raw.traceDurationMs } : {}),
          ...(raw.runDurationMs !== undefined ? { runDurationMs: raw.runDurationMs } : {}),
          ...(raw.traceError !== undefined ? { traceError: raw.traceError } : {}),
          ...(raw.incompleteReason !== undefined ? { incompleteReason: raw.incompleteReason } : {}),
          createdAt: typeof raw.createdAt === "number" ? raw.createdAt : 0,
          updatedAt: typeof raw.updatedAt === "number" ? raw.updatedAt : 0,
        };
      };

      const conversationHeader = {
        id: detail.conversation.id,
        title: detail.conversation.title,
        origin: detail.conversation.origin ?? "user",
        siteOrigin: detail.conversation.siteOrigin ?? "",
        ...(typeof detail.conversation.revision === "number"
          ? { revision: detail.conversation.revision }
          : {}),
        ...(typeof detail.conversation.activeStartSeq === "number"
          ? { activeStartSeq: detail.conversation.activeStartSeq }
          : {}),
        createdAt: detail.conversation.createdAt,
        updatedAt: detail.conversation.updatedAt,
      };
      const formattedMessage = formatFullMsg(detail.message, detail.index);
      const formattedToolResults = detail.toolResults.map((tr) => formatFullMsg(tr));

      const buildResponse = () => ({
        conversation: conversationHeader,
        index: detail.index,
        message: formattedMessage,
        toolResults: formattedToolResults,
        truncated,
      });

      const currentSize = () => jsonBytes(buildResponse());

      if (currentSize() > HARD_DATA_BUDGET_BYTES) {
        // 1. Trim paired toolResults payloads first.
        for (const tr of formattedToolResults) {
          if (currentSize() <= HARD_DATA_BUDGET_BYTES) break;
          if (tr.toolResult && typeof tr.toolResult.result === "string") {
            tr.toolResult.result = trimStringToJsonBytes(tr.toolResult.result, 4_000);
          }
          if (tr.content.length > 0) {
            tr.content = trimStringToJsonBytes(tr.content, 4_000);
          }
        }
        // 2. If still over budget, drop trailing paired toolResults until within budget.
        while (formattedToolResults.length > 0 && currentSize() > HARD_DATA_BUDGET_BYTES) {
          formattedToolResults.pop();
          truncated = true;
        }
        // 3. Trim target message's own toolResult (e.g., when expanding a standalone tool message).
        if (
          currentSize() > HARD_DATA_BUDGET_BYTES &&
          formattedMessage.toolResult &&
          typeof formattedMessage.toolResult.result === "string"
        ) {
          const prevResult = formattedMessage.toolResult.result;
          formattedMessage.toolResult.result = "";
          const overhead = currentSize();
          const remaining = Math.max(0, HARD_DATA_BUDGET_BYTES - overhead);
          formattedMessage.toolResult.result = trimStringToJsonBytes(prevResult, remaining);
        }
        // 4. Trim oversized toolCalls arguments on the target message.
        if (currentSize() > HARD_DATA_BUDGET_BYTES && Array.isArray(formattedMessage.toolCalls)) {
          for (const tc of formattedMessage.toolCalls) {
            if (currentSize() <= HARD_DATA_BUDGET_BYTES) break;
            if (tc.arguments !== undefined && jsonBytes(tc.arguments) > 2_000) {
              const rawArgs =
                typeof tc.arguments === "string" ? tc.arguments : JSON.stringify(tc.arguments);
              tc.arguments = {
                _truncated: true,
                preview: trimStringToJsonBytes(rawArgs, 1_500),
              };
              truncated = true;
            }
          }
        }
        // 5. Trim reasoning if still over budget.
        if (
          currentSize() > HARD_DATA_BUDGET_BYTES &&
          typeof formattedMessage.reasoning === "string"
        ) {
          const prevReasoning = formattedMessage.reasoning;
          formattedMessage.reasoning = "";
          const overhead = currentSize();
          const cap = Math.min(64 * 1024, Math.max(0, HARD_DATA_BUDGET_BYTES - overhead));
          formattedMessage.reasoning = trimStringToJsonBytes(prevReasoning, cap);
        }
        // 6. Trim message.content to fit remaining JSON byte budget strictly.
        if (currentSize() > HARD_DATA_BUDGET_BYTES) {
          const prevContent = formattedMessage.content;
          formattedMessage.content = "";
          const overhead = currentSize();
          const remaining = Math.max(0, HARD_DATA_BUDGET_BYTES - overhead);
          formattedMessage.content = trimStringToJsonBytes(prevContent, remaining);
        }
        // 7. Final safety valve if toolCalls array itself still exceeds budget.
        if (currentSize() > HARD_DATA_BUDGET_BYTES && Array.isArray(formattedMessage.toolCalls)) {
          while (formattedMessage.toolCalls.length > 0 && currentSize() > HARD_DATA_BUDGET_BYTES) {
            formattedMessage.toolCalls.pop();
            truncated = true;
          }
        }
        // 8. Hard fallback if oversized metadata fields (e.g. toolCallId/name/title) still exceed budget.
        if (currentSize() > HARD_DATA_BUDGET_BYTES) {
          truncated = true;
          if (formattedMessage.toolResult) {
            if (typeof formattedMessage.toolResult.toolCallId === "string") {
              formattedMessage.toolResult.toolCallId = trimStringToJsonBytes(
                formattedMessage.toolResult.toolCallId,
                256,
              );
            }
            if (typeof formattedMessage.toolResult.name === "string") {
              formattedMessage.toolResult.name = trimStringToJsonBytes(
                formattedMessage.toolResult.name,
                256,
              );
            }
          }
          if (typeof formattedMessage.traceError === "string") {
            formattedMessage.traceError = trimStringToJsonBytes(formattedMessage.traceError, 2_048);
          }
          if (currentSize() > HARD_DATA_BUDGET_BYTES) {
            const safeTitle = trimStringToJsonBytes(String(detail.conversation.title || ""), 256);
            const minimalShell = {
              conversation: {
                id: detail.conversation.id,
                title: safeTitle,
                createdAt: detail.conversation.createdAt,
                updatedAt: detail.conversation.updatedAt,
              },
              index: detail.index,
              message: {
                id: detail.message.id,
                index: detail.index,
                role: detail.message.role,
                content: "",
                status: detail.message.status ?? "complete",
                createdAt: detail.message.createdAt,
                updatedAt: detail.message.updatedAt,
              },
              toolResults: [],
              truncated: true,
            };
            const overhead = jsonBytes(minimalShell);
            const remaining = Math.max(0, HARD_DATA_BUDGET_BYTES - overhead);
            minimalShell.message.content = trimStringToJsonBytes(
              String(detail.message.content || ""),
              remaining,
            );
            return minimalShell;
          }
        }
      }
      return buildResponse();
    }
    if (method !== "conversations.get") {
      throw new Error(`Unsupported RPC method: ${String(method)}`);
    }
    const parsedId = ConversationIdSchema.safeParse(params.convId);
    if (!parsedId.success) {
      throw new Error("Invalid conversation id");
    }
    const limit =
      typeof params.limit === "number" && Number.isFinite(params.limit)
        ? Math.min(500, Math.max(1, Math.floor(params.limit)))
        : 100;
    const includeToolCalls = params.includeToolCalls !== false;
    const mode = params.mode === "summary" ? "summary" : "full";
    const filter =
      params.filter === "errors" || params.filter === "compactions" ? params.filter : "all";
    const beforeIndex =
      typeof params.beforeIndex === "number" && Number.isFinite(params.beforeIndex)
        ? Math.max(0, Math.floor(params.beforeIndex))
        : undefined;
    const afterIndex =
      typeof params.afterIndex === "number" && Number.isFinite(params.afterIndex)
        ? Math.max(0, Math.floor(params.afterIndex))
        : undefined;
    const aroundIndex =
      typeof params.aroundIndex === "number" && Number.isFinite(params.aroundIndex)
        ? Math.max(0, Math.floor(params.aroundIndex))
        : undefined;

    type RawConvMessage = {
      id: string;
      role: string;
      content: string;
      reasoning?: string;
      status?: string;
      runOutcome?: string;
      noticeLevel?: string;
      toolCalls?: Array<{ id?: string; name?: string; status?: string; [k: string]: unknown }>;
      toolResult?: {
        toolCallId?: string;
        name?: string;
        result?: string;
        status?: string;
        durationMs?: number;
        [k: string]: unknown;
      };
      contextSummary?: Record<string, unknown>;
      usage?: unknown;
      traceDurationMs?: number;
      runDurationMs?: number;
      traceError?: string;
      incompleteReason?: string;
      createdAt: number;
      updatedAt: number;
    };
    type RawConvHeader = {
      id: string;
      title: string;
      origin?: string;
      siteOrigin?: string;
      revision?: number;
      activeStartSeq?: number;
      createdAt: number;
      updatedAt: number;
    };

    const repository = this.options.createConversationRepository(this.options.database) as {
      get(id: ConversationId): Promise<unknown>;
      loadMessageSlice?: (
        id: ConversationId,
        options: {
          beforeIndex?: number;
          afterIndex?: number;
          aroundIndex?: number;
          limit?: number;
          filter?: "all" | "errors" | "compactions";
          hydrateBlobs?: boolean;
          hydrateToolBlobs?: boolean;
        },
      ) => Promise<
        | {
            conversation: RawConvHeader;
            items: Array<{
              index: number;
              message: RawConvMessage;
              contentBlobBytes?: number;
              toolResultBlobBytes?: number;
            }>;
            totalMessages: number;
            startIndex: number;
            endIndex: number;
            nextBeforeIndex: number | null;
            nextAfterIndex: number | null;
            hasMore: boolean;
            hasNewer: boolean;
            filter: "all" | "errors" | "compactions";
          }
        | undefined
      >;
    };

    let convHeader: RawConvHeader;
    let sliceItems: Array<{
      index: number;
      message: RawConvMessage;
      contentBlobBytes?: number;
      toolResultBlobBytes?: number;
    }>;
    let totalMessages: number;
    let sliceStart: number;
    let sliceEnd: number;
    let baseHasMore: boolean;
    let baseHasNewer: boolean;
    let baseNextBefore: number | null;
    let baseNextAfter: number | null;

    if (typeof repository.loadMessageSlice === "function") {
      const slice = await repository.loadMessageSlice(parsedId.data, {
        ...(beforeIndex !== undefined ? { beforeIndex } : {}),
        ...(afterIndex !== undefined ? { afterIndex } : {}),
        ...(aroundIndex !== undefined ? { aroundIndex } : {}),
        limit,
        filter,
        hydrateBlobs: true,
        hydrateToolBlobs: mode !== "summary",
      });
      if (!slice) {
        throw new Error("Conversation not found");
      }
      convHeader = slice.conversation;
      sliceItems = slice.items;
      totalMessages = slice.totalMessages;
      sliceStart = slice.startIndex;
      sliceEnd = slice.endIndex;
      baseHasMore = slice.hasMore;
      baseHasNewer = slice.hasNewer;
      baseNextBefore = slice.nextBeforeIndex;
      baseNextAfter = slice.nextAfterIndex;
    } else {
      const aggregate = await repository.get(parsedId.data);
      if (!aggregate) {
        throw new Error("Conversation not found");
      }
      const typed = aggregate as {
        conversation: RawConvHeader;
        messages?: RawConvMessage[];
      };
      convHeader = typed.conversation;
      const all = typed.messages ?? [];
      totalMessages = all.length;
      const indexed = all.map((message, index) => ({ index, message }));
      if (filter !== "all") {
        const endExclusive =
          beforeIndex !== undefined ? Math.min(totalMessages, beforeIndex) : totalMessages;
        const matched = indexed.slice(0, endExclusive).filter(({ message }) => {
          if (filter === "compactions") return message.contextSummary !== undefined;
          return (
            message.status === "error" ||
            message.status === "aborted" ||
            message.runOutcome === "error" ||
            message.runOutcome === "aborted" ||
            Boolean(message.traceError) ||
            Boolean(message.incompleteReason) ||
            message.toolResult?.status === "failed" ||
            message.noticeLevel === "error"
          );
        });
        sliceItems = matched.slice(-limit);
        sliceStart = sliceItems[0]?.index ?? 0;
        sliceEnd =
          sliceItems.length > 0 ? sliceItems[sliceItems.length - 1]!.index + 1 : endExclusive;
        baseHasMore = matched.length > sliceItems.length;
        baseHasNewer = endExclusive < totalMessages;
        baseNextBefore = baseHasMore ? sliceStart : null;
        baseNextAfter = baseHasNewer ? endExclusive : null;
      } else {
        let start = 0;
        let endExclusive = totalMessages;
        if (aroundIndex !== undefined) {
          const target = Math.min(Math.max(0, totalMessages - 1), aroundIndex);
          start = Math.max(0, target - Math.floor(limit / 3));
          endExclusive = Math.min(totalMessages, start + limit);
          if (endExclusive - start < limit) start = Math.max(0, endExclusive - limit);
        } else if (afterIndex !== undefined) {
          start = Math.min(totalMessages, afterIndex);
          endExclusive = Math.min(totalMessages, start + limit);
        } else {
          endExclusive =
            beforeIndex !== undefined ? Math.min(totalMessages, beforeIndex) : totalMessages;
          start = Math.max(0, endExclusive - limit);
        }
        sliceItems = indexed.slice(start, endExclusive);
        sliceStart = start;
        sliceEnd = endExclusive;
        baseHasMore = start > 0;
        baseHasNewer = endExclusive < totalMessages;
        baseNextBefore = baseHasMore ? start : null;
        baseNextAfter = baseHasNewer ? endExclusive : null;
      }
    }

    const SUMMARY_CONTENT_PREVIEW_CHARS = 3600;
    const toolResultStatusByCallId = new Map<string, string>();
    for (const item of sliceItems) {
      const tr = item.message.toolResult;
      if (item.message.role === "tool" && tr?.toolCallId && typeof tr.status === "string") {
        toolResultStatusByCallId.set(tr.toolCallId, tr.status);
      }
    }

    const projectMessage = (item: (typeof sliceItems)[number]) => {
      const msg = item.message;
      if (mode === "summary") {
        const rawContent = typeof msg.content === "string" ? msg.content : "";
        const contentLength = Math.max(rawContent.length, item.contentBlobBytes ?? 0);
        const contentTruncated = rawContent.length > SUMMARY_CONTENT_PREVIEW_CHARS;
        const previewContent = contentTruncated
          ? rawContent.slice(0, SUMMARY_CONTENT_PREVIEW_CHARS)
          : rawContent;
        const toolCallsArr = Array.isArray(msg.toolCalls) ? msg.toolCalls : [];
        const toolNames = toolCallsArr
          .map((tc) => (typeof tc?.name === "string" ? tc.name : ""))
          .filter(Boolean)
          .slice(0, 12);
        const toolCallIds = toolCallsArr
          .map((tc) => (typeof tc?.id === "string" ? tc.id : ""))
          .filter(Boolean);
        let toolErrorCount = 0;
        for (const tc of toolCallsArr) {
          const cid = typeof tc?.id === "string" ? tc.id : "";
          const pairedStatus = cid ? toolResultStatusByCallId.get(cid) : undefined;
          if (tc?.status === "failed" || pairedStatus === "failed") {
            toolErrorCount += 1;
          }
        }
        const reasoningLength = typeof msg.reasoning === "string" ? msg.reasoning.length : 0;
        const isToolRow = msg.role === "tool";
        return {
          id: msg.id,
          index: item.index,
          role: msg.role,
          content: isToolRow ? "" : previewContent,
          ...(contentTruncated ? { contentTruncated: true, contentLength } : { contentLength }),
          status: msg.status ?? "complete",
          ...(msg.runOutcome !== undefined ? { runOutcome: msg.runOutcome } : {}),
          ...(msg.contextSummary !== undefined ? { contextSummary: msg.contextSummary } : {}),
          ...(isToolRow && msg.toolResult
            ? {
                toolResult: {
                  toolCallId: msg.toolResult.toolCallId,
                  name: msg.toolResult.name,
                  status: msg.toolResult.status,
                  ...(msg.toolResult.durationMs !== undefined
                    ? { durationMs: msg.toolResult.durationMs }
                    : {}),
                },
              }
            : {}),
          ...(includeToolCalls && msg.usage !== undefined ? { usage: msg.usage } : {}),
          ...(includeToolCalls && msg.traceDurationMs !== undefined
            ? { traceDurationMs: msg.traceDurationMs }
            : {}),
          ...(includeToolCalls && msg.runDurationMs !== undefined
            ? { runDurationMs: msg.runDurationMs }
            : {}),
          ...(includeToolCalls && msg.traceError !== undefined
            ? { traceError: msg.traceError }
            : {}),
          ...(includeToolCalls && msg.incompleteReason !== undefined
            ? { incompleteReason: msg.incompleteReason }
            : {}),
          summaryMeta: {
            hasReasoning: reasoningLength > 0,
            reasoningLength,
            hasToolCalls: toolCallsArr.length > 0,
            toolCallCount: toolCallsArr.length,
            ...(toolNames.length > 0 ? { toolNames } : {}),
            ...(toolCallIds.length > 0 ? { toolCallIds } : {}),
            ...(toolErrorCount > 0 ? { toolErrorCount } : {}),
            ...(isToolRow
              ? {
                  hasToolResult: true,
                  resultLength: Math.max(
                    typeof msg.toolResult?.result === "string" ? msg.toolResult.result.length : 0,
                    item.toolResultBlobBytes ?? 0,
                  ),
                }
              : {}),
          },
          createdAt: msg.createdAt,
          updatedAt: msg.updatedAt,
        };
      }
      return {
        id: msg.id,
        index: item.index,
        role: msg.role,
        content: msg.content,
        ...(includeToolCalls && typeof msg.reasoning === "string" && msg.reasoning
          ? { reasoning: msg.reasoning }
          : {}),
        status: msg.status ?? "complete",
        ...(msg.runOutcome !== undefined ? { runOutcome: msg.runOutcome } : {}),
        ...(msg.contextSummary !== undefined ? { contextSummary: msg.contextSummary } : {}),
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
      };
    };

    const projected = sliceItems.map(projectMessage);
    const MAX_RPC_MESSAGES_BYTES = 192 * 1024;
    const encoder = new TextEncoder();
    const decoder = new TextDecoder();
    const bounded: Array<ReturnType<typeof projectMessage>> = [];
    let usedBytes = 0;
    let truncated = baseHasMore;

    const forwardScan = afterIndex !== undefined && filter === "all";
    const aroundScan = aroundIndex !== undefined && filter === "all";
    let didDropFromFront = false;
    let didDropFromBack = false;
    if (aroundScan && projected.length > 0) {
      // Expand outward symmetrically from aroundIndex so the jumped target is ALWAYS preserved!
      let anchorPos = 0;
      let bestDist = Number.POSITIVE_INFINITY;
      for (let i = 0; i < projected.length; i += 1) {
        const idxVal = projected[i]?.index ?? i;
        const dist = Math.abs(idxVal - aroundIndex);
        if (dist < bestDist) {
          bestDist = dist;
          anchorPos = i;
        }
      }
      const chosen: Array<{ pos: number; msg: ReturnType<typeof projectMessage> }> = [];
      const anchorMsg = projected[anchorPos];
      if (anchorMsg) {
        const anchorBytes = encoder.encode(JSON.stringify(anchorMsg)).byteLength;
        if (anchorBytes <= MAX_RPC_MESSAGES_BYTES) {
          chosen.push({ pos: anchorPos, msg: anchorMsg });
          usedBytes += anchorBytes;
        } else {
          truncated = true;
          const overheadBytes = encoder.encode(
            JSON.stringify({ ...anchorMsg, content: "" }),
          ).byteLength;
          const remaining = Math.max(0, MAX_RPC_MESSAGES_BYTES - overheadBytes);
          const contentBytes = encoder.encode(anchorMsg.content);
          const trimmedContent = decoder.decode(contentBytes.subarray(0, remaining), {
            stream: true,
          });
          chosen.push({ pos: anchorPos, msg: { ...anchorMsg, content: trimmedContent } });
          usedBytes = MAX_RPC_MESSAGES_BYTES;
        }
      }
      let left = anchorPos - 1;
      let right = anchorPos + 1;
      let takeRight = true;
      while (left >= 0 || right < projected.length) {
        let pos: number | null = null;
        if (takeRight && right < projected.length) {
          pos = right;
          right += 1;
        } else if (!takeRight && left >= 0) {
          pos = left;
          left -= 1;
        } else if (right < projected.length) {
          pos = right;
          right += 1;
        } else if (left >= 0) {
          pos = left;
          left -= 1;
        }
        takeRight = !takeRight;
        if (pos === null) break;
        const candidate = projected[pos];
        if (!candidate) continue;
        const serializedBytes = encoder.encode(JSON.stringify(candidate)).byteLength;
        if (usedBytes + serializedBytes <= MAX_RPC_MESSAGES_BYTES) {
          chosen.push({ pos, msg: candidate });
          usedBytes += serializedBytes;
        } else {
          truncated = true;
          if (pos < anchorPos) {
            didDropFromFront = true;
            left = -1;
          } else {
            didDropFromBack = true;
            right = projected.length;
          }
        }
      }
      chosen.sort((a, b) => a.pos - b.pos);
      for (const item of chosen) bounded.push(item.msg);
      if ((chosen[0]?.pos ?? 0) > 0) didDropFromFront = true;
      if ((chosen[chosen.length - 1]?.pos ?? projected.length - 1) < projected.length - 1) {
        didDropFromBack = true;
      }
    } else if (forwardScan) {
      for (let i = 0; i < projected.length; i += 1) {
        const msg = projected[i];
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
      didDropFromBack = bounded.length < projected.length;
    } else {
      for (let i = projected.length - 1; i >= 0; i -= 1) {
        const msg = projected[i];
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
      didDropFromFront = bounded.length < projected.length;
    }
    const startIndex =
      bounded.length > 0 && typeof bounded[0]?.index === "number" ? bounded[0].index : sliceStart;
    const endIndex =
      bounded.length > 0 && typeof bounded[bounded.length - 1]?.index === "number"
        ? bounded[bounded.length - 1]!.index + 1
        : sliceEnd;
    const hasMore = didDropFromFront ? startIndex > 0 : baseHasMore;
    const hasNewer = didDropFromBack ? endIndex < totalMessages : baseHasNewer;
    const nextBeforeIndex = hasMore
      ? didDropFromFront
        ? startIndex
        : (baseNextBefore ?? startIndex)
      : null;
    const nextAfterIndex = hasNewer
      ? didDropFromBack
        ? endIndex
        : (baseNextAfter ?? endIndex)
      : null;

    return {
      conversation: {
        id: convHeader.id,
        title: convHeader.title,
        origin: convHeader.origin ?? "user",
        siteOrigin: convHeader.siteOrigin ?? "",
        ...(typeof convHeader.revision === "number" ? { revision: convHeader.revision } : {}),
        ...(typeof convHeader.activeStartSeq === "number"
          ? { activeStartSeq: convHeader.activeStartSeq }
          : {}),
        createdAt: convHeader.createdAt,
        updatedAt: convHeader.updatedAt,
      },
      messages: bounded,
      totalMessages,
      startIndex,
      endIndex,
      nextBeforeIndex,
      nextAfterIndex,
      hasMore,
      hasNewer,
      truncated,
      mode,
      filter,
    };
  }

  forwardAssistantProgress(runId: RunId, message: CanonicalMessage): void {
    if (!this.transport?.emitDelta) return;
    if (message.role !== "assistant" || typeof message.content !== "string") return;
    const tracked = this.activeRemoteRuns.get(runId);
    if (tracked) {
      this.emitMessageTextDeltas(
        [{ task: tracked }],
        message.id,
        message.reasoning,
        message.content,
      );
      return;
    }
    if (this.nonRemoteRuns.has(runId)) return;
    void this.resolveRemoteTasksForRun(runId)
      .then((matching) => {
        if (matching.length > 0) {
          this.emitMessageTextDeltas(matching, message.id, message.reasoning, message.content);
        }
      })
      .catch(() => undefined);
  }

  private async resolveRemoteTasksForRun(
    runId: RunId,
  ): Promise<Array<{ task: { taskId: string; executionToken: string } }>> {
    const tracked = this.activeRemoteRuns.get(runId);
    if (tracked) return [{ task: tracked }];
    if (this.nonRemoteRuns.has(runId)) return [];
    const records = await this.options.remoteTasks.listRecoverable();
    const found = records.filter(
      ({ task, runId: recordRunId, executionStatus }) =>
        (task.action === "agent.run" || task.action === "tab.open_run") &&
        recordRunId === runId &&
        executionStatus === "executing" &&
        Boolean(task.executionToken),
    );
    if (found.length === 0) {
      if (this.nonRemoteRuns.size >= 200) {
        const oldest = this.nonRemoteRuns.values().next().value;
        if (oldest !== undefined) this.nonRemoteRuns.delete(oldest);
      }
      this.nonRemoteRuns.add(runId);
      return [];
    }
    const matching = found.map(({ task }) => ({
      task: { taskId: task.taskId, executionToken: task.executionToken as string },
    }));
    const first = matching[0];
    if (first) this.activeRemoteRuns.set(runId, first.task);
    return matching;
  }

  private emitMessageTextDeltas(
    matching: ReadonlyArray<{ task: { taskId: string; executionToken: string } }>,
    messageId: string,
    reasoning: string | undefined,
    content: string,
  ): void {
    const emitDelta = this.transport?.emitDelta?.bind(this.transport);
    if (!emitDelta) return;
    const MAX_DELTA_CHARS = 16 * 1024;
    for (const { task } of matching) {
      if (!task.executionToken) continue;
      if (typeof reasoning === "string" && reasoning.length > 0) {
        const reasoningKey = `${task.taskId}:${messageId}:reasoning`;
        const prevReasoningOffset = this.deltaOffsets.get(reasoningKey) ?? 0;
        if (reasoning.length > prevReasoningOffset) {
          const appendedReasoning = reasoning.slice(prevReasoningOffset);
          this.deltaOffsets.set(reasoningKey, reasoning.length);
          for (let offset = 0; offset < appendedReasoning.length; offset += MAX_DELTA_CHARS) {
            emitDelta(task.taskId, task.executionToken, {
              kind: "thinking",
              text: appendedReasoning.slice(offset, offset + MAX_DELTA_CHARS),
              detail: { messageId },
            });
          }
        }
      }
      const key = `${task.taskId}:${messageId}`;
      const previousOffset = this.deltaOffsets.get(key) ?? 0;
      if (content.length > previousOffset) {
        const appended = content.slice(previousOffset);
        this.deltaOffsets.set(key, content.length);
        for (let offset = 0; offset < appended.length; offset += MAX_DELTA_CHARS) {
          emitDelta(task.taskId, task.executionToken, {
            kind: "text",
            text: appended.slice(offset, offset + MAX_DELTA_CHARS),
            detail: { messageId },
          });
        }
      }
    }
  }

  private async forwardRunDelta(run: AgentRun, event?: RunEvent): Promise<void> {
    const emitDelta = this.transport?.emitDelta?.bind(this.transport);
    if (!emitDelta || !event) return;
    if (
      event.type !== "activity_changed" &&
      event.type !== "tool_dispatched" &&
      event.type !== "tool_committed" &&
      event.type !== "transcript_updated" &&
      event.type !== "model_completed"
    ) {
      return;
    }
    const matching = await this.resolveRemoteTasksForRun(run.id);
    if (matching.length === 0) return;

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
      const detail: Record<string, unknown> = { event: event.type, ...event.payload };
      const parsedToolCallId = ToolCallIdSchema.safeParse(event.payload.toolCallId);
      if (parsedToolCallId.success) {
        const storedCall = await this.options.database.toolCalls
          .get(parsedToolCallId.data)
          .catch(() => undefined);
        if (storedCall) {
          detail.toolName = storedCall.name;
          const argInfo = summarizeToolArgsForDelta(storedCall.arguments);
          if (argInfo.argsSummary) detail.argsSummary = argInfo.argsSummary;
          if (argInfo.argsPreview) detail.argsPreview = argInfo.argsPreview;
          if (event.type === "tool_committed") {
            if (typeof detail.ok !== "boolean") {
              detail.ok = storedCall.status === "committed";
            }
            const resultSummary = summarizeToolObservationForDelta(storedCall.observation);
            if (resultSummary) detail.resultSummary = resultSummary;
          }
        }
      }
      const deltaText =
        typeof detail.toolName === "string" && detail.toolName
          ? typeof detail.argsSummary === "string" && detail.argsSummary
            ? truncateText(`${detail.toolName} · ${detail.argsSummary}`, 240)
            : detail.toolName
          : undefined;
      const delta = {
        kind: "tool" as const,
        ...(deltaText ? { text: deltaText } : {}),
        detail,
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
    this.emitMessageTextDeltas(matching, messageId, message.reasoning, message.content);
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

  private parsePositiveTabId(value: unknown): number {
    const tabId = Number(value);
    if (!Number.isInteger(tabId) || tabId <= 0) {
      throw new Error("Invalid tabId");
    }
    return tabId;
  }

  private parseOptionalPositiveInt(value: unknown): number | undefined {
    if (value === undefined || value === null) return undefined;
    const num = Number(value);
    if (!Number.isInteger(num) || num <= 0) {
      throw new Error("Expected positive integer");
    }
    return num;
  }

  private parseModifiers(value: unknown): Array<"shift" | "ctrl" | "alt" | "meta"> {
    if (!Array.isArray(value)) return [];
    const allowed = new Set(["shift", "ctrl", "alt", "meta"]);
    return value
      .filter(
        (item): item is "shift" | "ctrl" | "alt" | "meta" =>
          typeof item === "string" && allowed.has(item),
      )
      .slice(0, 4);
  }

  private async assertTabAllowedByPolicy(
    tabId: number | undefined,
    snapshot: SettingsSnapshot,
    explicitUrl?: string,
  ): Promise<void> {
    const patterns = snapshot.agent.excludedSitePatterns;
    if (!patterns || patterns.length === 0) return;
    if (explicitUrl && matchesExcludedSitePattern(explicitUrl, patterns)) {
      throw new Error("PERMISSION_DENIED: Target site is excluded by extension policy");
    }
    if (tabId === undefined) return;
    let currentUrl = this.options.documents.get(tabId, 0)?.url;
    if (!currentUrl) {
      try {
        currentUrl = (await this.options.tabs.get(tabId)).url;
      } catch {
        currentUrl = undefined;
      }
    }
    if (currentUrl && matchesExcludedSitePattern(currentUrl, patterns)) {
      throw new Error("PERMISSION_DENIED: Target site is excluded by extension policy");
    }
  }

  private assertWritableExecutionMode(snapshot: SettingsSnapshot): void {
    if (snapshot.agent.executionMode === "read_only") {
      throw new Error("PERMISSION_DENIED: Extension is in read_only execution mode");
    }
  }

  private async assertTabNotBusy(tabId: number): Promise<void> {
    const latestOnTab = await this.latestRunForTab(tabId);
    if (
      latestOnTab &&
      !["created", "completed", "failed", "aborted"].includes(latestOnTab.status)
    ) {
      throw new Error("TAB_BUSY: Target tab currently has an active running conversation");
    }
  }

  private buildFastPathActCommand(
    action: string,
    params: Record<string, unknown>,
    allowCommit: boolean,
  ): Record<string, unknown> {
    const revision = this.parseOptionalPositiveInt(params.revision);
    if (action === "click") {
      const index = this.parseOptionalPositiveInt(params.index);
      if (index === undefined) throw new Error("tabs.act click requires positive integer index");
      const button =
        params.button === "right" || params.button === "middle" ? params.button : "left";
      const clickCount =
        typeof params.clickCount === "number" && Number.isFinite(params.clickCount)
          ? Math.min(3, Math.max(1, Math.floor(params.clickCount)))
          : 1;
      return {
        type: "click",
        index,
        ...(revision !== undefined ? { revision } : {}),
        button,
        clickCount,
        modifiers: this.parseModifiers(params.modifiers),
        commitApproved: allowCommit,
      };
    }
    if (action === "clickAt") {
      if (typeof params.x !== "number" || !Number.isFinite(params.x)) {
        throw new Error("tabs.act clickAt requires finite x coordinate");
      }
      if (typeof params.y !== "number" || !Number.isFinite(params.y)) {
        throw new Error("tabs.act clickAt requires finite y coordinate");
      }
      const space =
        params.space === "document" || params.space === "element" || params.space === "normalized"
          ? params.space
          : "viewport";
      const button =
        params.button === "right" || params.button === "middle" ? params.button : "left";
      const clickCount =
        typeof params.clickCount === "number" && Number.isFinite(params.clickCount)
          ? Math.min(3, Math.max(1, Math.floor(params.clickCount)))
          : 1;
      return {
        type: "clickAt",
        x: params.x,
        y: params.y,
        space,
        ...(typeof params.originX === "number" && Number.isFinite(params.originX)
          ? { originX: params.originX }
          : {}),
        ...(typeof params.originY === "number" && Number.isFinite(params.originY)
          ? { originY: params.originY }
          : {}),
        button,
        clickCount,
        modifiers: this.parseModifiers(params.modifiers),
      };
    }
    if (action === "input") {
      if (typeof params.value !== "string") {
        throw new Error("tabs.act input requires string value");
      }
      const index = this.parseOptionalPositiveInt(params.index);
      const mode =
        params.mode === "append" ? "append" : params.mode === "replace" ? "replace" : undefined;
      return {
        type: "input",
        ...(index !== undefined ? { index } : {}),
        ...(revision !== undefined ? { revision } : {}),
        value: params.value.slice(0, 200_000),
        ...(mode ? { mode } : {}),
      };
    }
    if (action === "pressKey") {
      const key = typeof params.key === "string" ? params.key.trim() : "";
      if (!key || key.length > 64) {
        throw new Error("tabs.act pressKey requires key (1-64 chars)");
      }
      const index = this.parseOptionalPositiveInt(params.index);
      return {
        type: "pressKey",
        ...(index !== undefined ? { index } : {}),
        ...(revision !== undefined ? { revision } : {}),
        key,
        modifiers: this.parseModifiers(params.modifiers),
        commitApproved: allowCommit,
      };
    }
    if (action === "selectOption") {
      const index = this.parseOptionalPositiveInt(params.index);
      if (index === undefined) {
        throw new Error("tabs.act selectOption requires positive integer index");
      }
      if (!Array.isArray(params.values) || params.values.length === 0) {
        throw new Error("tabs.act selectOption requires non-empty values array");
      }
      const values = params.values
        .filter((item): item is string => typeof item === "string")
        .slice(0, 100);
      if (values.length === 0) {
        throw new Error("tabs.act selectOption values must be strings");
      }
      return {
        type: "selectOption",
        index,
        ...(revision !== undefined ? { revision } : {}),
        values,
      };
    }
    if (action === "check") {
      const index = this.parseOptionalPositiveInt(params.index);
      if (index === undefined) throw new Error("tabs.act check requires positive integer index");
      return {
        type: "check",
        index,
        ...(revision !== undefined ? { revision } : {}),
        ...(typeof params.checked === "boolean" ? { checked: params.checked } : {}),
      };
    }
    if (action === "hover") {
      const index = this.parseOptionalPositiveInt(params.index);
      if (index === undefined) throw new Error("tabs.act hover requires positive integer index");
      return {
        type: "hover",
        index,
        ...(revision !== undefined ? { revision } : {}),
      };
    }
    if (action === "hoverAt") {
      if (typeof params.x !== "number" || !Number.isFinite(params.x)) {
        throw new Error("tabs.act hoverAt requires finite x coordinate");
      }
      if (typeof params.y !== "number" || !Number.isFinite(params.y)) {
        throw new Error("tabs.act hoverAt requires finite y coordinate");
      }
      const space =
        params.space === "document" || params.space === "element" || params.space === "normalized"
          ? params.space
          : "viewport";
      return {
        type: "hoverAt",
        x: params.x,
        y: params.y,
        space,
        ...(typeof params.originX === "number" && Number.isFinite(params.originX)
          ? { originX: params.originX }
          : {}),
        ...(typeof params.originY === "number" && Number.isFinite(params.originY)
          ? { originY: params.originY }
          : {}),
      };
    }
    if (action === "scroll") {
      const index = this.parseOptionalPositiveInt(params.index);
      const direction =
        params.direction === "up" ||
        params.direction === "down" ||
        params.direction === "left" ||
        params.direction === "right" ||
        params.direction === "top" ||
        params.direction === "bottom"
          ? params.direction
          : undefined;
      const x = typeof params.x === "number" && Number.isFinite(params.x) ? params.x : 0;
      const y = typeof params.y === "number" && Number.isFinite(params.y) ? params.y : 0;
      return {
        type: "scroll",
        ...(index !== undefined ? { index } : {}),
        ...(revision !== undefined ? { revision } : {}),
        ...(direction ? { direction } : {}),
        x,
        y,
      };
    }
    throw new Error(
      `Unsupported tabs.act action: ${action || "(empty)"}. Supported: click, clickAt, input, pressKey, selectOption, check, hover, hoverAt, scroll`,
    );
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
