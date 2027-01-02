import {
  type AgentCheckpoint,
  type AgentToolDispatcher,
  buildAgentStatusSnapshot,
  buildOpenAiRequestBody,
  buildOpenAiResponsesRequestBody,
  collectAgentWorkingSet,
  createModelAgentStatusMessage,
  estimateModelRequestTokens,
  isNormalModelCompletion,
  type ModelProvider,
  ProviderStreamError,
  parseContextWindowUsage,
  projectModelContext,
  projectToolMessages,
  type RunAgentResult,
  RunTransitionError,
  resolveConversationContextCalibrationFactor,
  resolveProviderContextCompactionThreshold,
  resolveProviderContextWindow,
  resolveProviderMaxOutputTokens,
  resolveRecentHistoryProjectionBudget,
  runAgent,
  SteeringQueue,
} from "@duoflow/agent-core";
import {
  AgentBehaviorSettingsSchema,
  type AgentEnvironmentContext,
  type AgentRun,
  AgentRunSchema,
  type AgentRunSource,
  type AgentSessionSnapshot,
  type AgentStopRequest,
  AgentStopRequestSchema,
  type ArtifactId,
  type CanonicalMessage,
  CanonicalMessageSchema,
  ContextCalibrationMapSchema,
  type Conversation,
  type ConversationId,
  ConversationIdSchema,
  ConversationSchema,
  contextCalibrationModelKey,
  createId,
  domainError,
  type MessageId,
  MessageIdSchema,
  type PageTarget,
  PageTargetSchema,
  type ProviderProfile,
  ProviderProfileSchema,
  type QueuedInstruction,
  type QueuedInstructionId,
  RunIdSchema,
  type RunMode,
  recordContextCalibration,
  recordContextOverflowCalibration,
  SessionIdSchema,
  ToolApprovalContextSchema,
  type ToolCall,
  ToolCallIdSchema,
  ToolCallSchema,
  type ToolCallStatus,
  type UserInputCommand,
} from "@duoflow/contracts";
import { safeErrorMessage } from "../../platform/logging/safe-error";
import {
  ConversationAutomationRepository,
  ConversationLeaseRepository,
  ConversationRepository,
  parseStoredCanonicalMessage,
  ToolCallRepository,
} from "../../platform/storage/repositories";
import {
  cachePreparedTextBlobs,
  hydrateStoredMessages,
  hydrateStoredToolCall,
  persistPreparedTextBlobsInTx,
  prepareStoredMessage,
  STORED_MESSAGE_SCHEMA_VERSION,
  type StoredMessageRecord,
  type StoredToolCallRecord,
  stripToolCallStorageFields,
} from "../../platform/storage/text-blobs";
import { BROWSER_TABS_CLOSE_TOOL_NAME } from "../browser-control/tools";
import { pageIdentity } from "../sidepanel/target-identity";
import {
  ConversationLeaseCoordinator,
  classifyConversationLeaseFailure,
} from "../supervisor/conversation-lease";
import { finalizeRunStorageWithin } from "../supervisor/run-finalization";
import { KeyedRunLease } from "../supervisor/run-lease";
import type { ApprovalSelection } from "../tools/approval-scope";
import {
  createToolFileReadBudgetState,
  type DispatchContext,
  type DispatchResult,
} from "../tools/dispatcher";
import { projectExtensionCallArguments } from "../tools/extension-call-protection";
import {
  LIVE_HANDOFF_SYSTEM_PROMPT_NOTE,
  type LiveHandoffMode,
  type LiveHandoffSessionState,
  REQUEST_LIVE_HANDOFF_TOOL_DEFINITION,
  REQUEST_LIVE_HANDOFF_TOOL_NAME,
  updateLiveHandoffMetricsFromToolResult,
} from "../vision-stream/live-handoff";
import type {
  ManualLiveStateSnapshot,
  ManualLiveStopReason,
} from "../vision-stream/manual-live-session";
import {
  pickCanonicalConversationRun,
  selectCanonicalRunsByConversation,
  shouldPreferConversationRun,
} from "./canonical-run";
import { isCanvasWorkspaceActive } from "./canvas-workspace";
import { FileSystemService } from "./file-system";
import { isDeepResearchRequest, stripDeepResearchCommand } from "./research-mode";
import { RunQueueRepository } from "./run-queue";
import { SharedStoreService } from "./shared-store";
import {
  accumulatePendingTaskUsage,
  beginTaskRequest,
  currentTaskCycleId,
  settleTaskRequest,
  taskUsageFor,
} from "./task-usage";
import { usageCounters } from "./usage-counters";
import { expireUserInputMessages, UserInputService, userInputAnswer } from "./user-input";
import {
  autoSteeringPromptEnvelope,
  clearPendingAutoSteeringTransition,
  decideAutoSteeringRun,
  persistAutoSteeringTransition,
} from "./workflow-auto-steering";
import { WorkflowCompactionManager } from "./workflow-compaction";
import {
  addActiveToolCall,
  agentStatusToolFacts,
  buildPinnedPrefixDeltaTransient,
  buildRuntimeModelContext,
  CONVERSATION_TITLE_DEFAULT,
  CONVERSATION_TITLE_PROMPT,
  CONVERSATION_TITLE_RETRY_BUDGET_MS,
  CONVERSATION_TITLE_TIMEOUT_MS,
  computeContextPrefixSignature,
  conversationPinnedPrefixKey,
  conversationSiteOrigin,
  deriveConversationTitleFromUserText,
  emptyResponseNotice,
  environmentMessages,
  extractCustomPromptParts,
  failureNotice,
  filterEphemeralSlashCommandHistory,
  filterToolsForContextScope,
  isCompactionContent,
  isContinuationOnlyUserText,
  latestCompactionAnchorId,
  normalizeConversationTitle,
  normalizeConversationTitleSource,
  parseConversationPinnedPrefix,
  prepareRequestHistoryWithDates,
  removeActiveToolCall,
  runtimeContextMessage,
  sanitizeTaskErrorMessage,
  traceTargetName,
  truncateConversationTitleExcerpt,
  userMessage,
} from "./workflow-context";
import { WorkflowConversationManager } from "./workflow-conversations";
import { WorkflowManualLiveManager } from "./workflow-manual-live";
import { WorkflowRecoveryManager } from "./workflow-recovery";
import {
  type ActiveRun,
  type AgentWorkflowOptions,
  ApprovalPause,
  type AutoSteeringContinuation,
  type AutoSteeringDiagnostic,
  type ConversationUsageUpdate,
  defaultAgentSettings,
  interruptedToolCallStatuses,
  MODEL_ESTABLISHED_TRANSPORT_FAILURE_RETRIES,
  MODEL_PRE_OUTPUT_TIMEOUT_RETRIES,
  MODEL_RESPONSE_START_TIMEOUT_MS,
  MODEL_RESPONSE_START_TIMEOUT_RETRIES,
  MODEL_RETRY_BUDGET_MS,
  MODEL_RETRY_MAX_RETRIES,
  PARALLEL_TOOL_NAMES,
  type QueuedContinuationClaim,
  type RestartConversationInput,
  RUNTIME_TURN_SAFETY_LIMIT,
  type StartAgentInput,
  StartAgentInputSchema,
  terminalStatuses,
  USER_STEERING_INTERRUPTED_JUDGE,
} from "./workflow-types";

export {
  type AgentWorkflowOptions,
  type AutoSteeringDiagnostic,
  deriveConversationTitleFromUserText,
  filterEphemeralSlashCommandHistory,
  filterToolsForContextScope,
  prepareRequestHistoryWithDates,
  type StartAgentInput,
};

export class AgentWorkflow {
  private readonly conversations: ConversationRepository;
  private readonly automation: ConversationAutomationRepository;
  private readonly toolCalls: ToolCallRepository;
  private readonly queue: RunQueueRepository;
  private readonly active = new Map<AgentRun["id"], ActiveRun>();
  private readonly tabWriteOwners = new Map<
    number,
    { runId: AgentRun["id"]; conversationId: Conversation["id"] }
  >();
  private readonly settling = new Map<AgentRun["id"], Promise<void>>();
  private readonly resolvingApprovals = new Set<AgentRun["id"]>();
  private readonly approvalExecutions = new Map<AgentRun["id"], AbortController>();
  private readonly stoppingRuns = new Map<AgentRun["id"], Promise<void>>();
  private readonly conversationLease = new KeyedRunLease<Conversation["id"]>();
  private readonly durableConversationLease: ConversationLeaseCoordinator;
  private readonly now: () => number;
  private readonly sharedStore: SharedStoreService;
  private readonly fileSystem: FileSystemService;
  private readonly manualLive: WorkflowManualLiveManager;
  private readonly compaction: WorkflowCompactionManager;
  private readonly recovery: WorkflowRecoveryManager;
  private readonly conversationOps: WorkflowConversationManager;

  constructor(private readonly options: AgentWorkflowOptions) {
    this.now = options.now ?? Date.now;
    this.sharedStore = new SharedStoreService(options.database, this.now);
    this.fileSystem = new FileSystemService(options.database, { now: this.now });
    this.conversations = new ConversationRepository(options.database, this.now);
    this.automation = new ConversationAutomationRepository(options.database, this.now);
    this.toolCalls = new ToolCallRepository(options.database);
    this.queue = new RunQueueRepository(options.database, this.now);
    this.durableConversationLease = new ConversationLeaseCoordinator(
      new ConversationLeaseRepository(options.database, this.now),
      {
        owner: options.leaseOwner ?? `workflow:${crypto.randomUUID()}`,
        ttlMs: options.leaseTtlMs ?? 15_000,
      },
    );
    this.manualLive = new WorkflowManualLiveManager({
      options: this.options,
      conversations: this.conversations,
      toolCalls: this.toolCalls,
      conversationLease: this.conversationLease,
      durableConversationLease: this.durableConversationLease,
      active: this.active,
      tabWriteOwners: this.tabWriteOwners,
      now: this.now,
      lookupTabInfo: (tabId) => this.lookupTabInfo(tabId),
      getSnapshot: (runId) => this.getSnapshot(runId),
      requireSnapshot: (runId) => this.requireSnapshot(runId),
      recordTrajectory: (runId, type, data) => this.recordTrajectory(runId, type, data),
      verifyOrRecoverConversationLease: (conversationId) =>
        this.verifyOrRecoverConversationLease(conversationId),
      withEffectiveCapability: (call, context) => this.withEffectiveCapability(call, context),
      checkTabOccupancyForTool: (call, run, context) =>
        this.checkTabOccupancyForTool(call, run, context),
      nameInitialConversation: (snapshot, provider, signal) =>
        this.nameInitialConversation(snapshot, provider, signal),
      checkpoint: (
        runId,
        checkpoint,
        saveMessage,
        updateConversationUsage,
        updateAssistantToolCallStatus,
      ) =>
        this.checkpoint(
          runId,
          checkpoint,
          saveMessage,
          updateConversationUsage,
          updateAssistantToolCallStatus,
        ),
      notifyRunTerminal: (runId) => this.notifyRunTerminal(runId),
    });
    this.compaction = new WorkflowCompactionManager({
      options: this.options,
      conversations: this.conversations,
      fileSystem: this.fileSystem,
      conversationLease: this.conversationLease,
      durableConversationLease: this.durableConversationLease,
      active: this.active,
      approvalExecutions: this.approvalExecutions,
      now: this.now,
      waitForIdle: (runId) => this.waitForIdle(runId),
      getSnapshot: (runId) => this.getSnapshot(runId),
      requireSnapshot: (runId) => this.requireSnapshot(runId),
      loadRunProviderProfile: (run) => this.loadRunProviderProfile(run),
      prepareSharedPrefixCompactionContext: async ({
        snapshot,
        projectionMessages,
        profile,
        signal,
      }) => {
        if (
          this.options.prepareModelMessages === undefined &&
          projectionMessages.some((message) => message.artifactIds.length > 0)
        ) {
          return undefined;
        }
        const site = snapshot.run.target?.url ?? "about:blank";
        const runtime = await this.options
          .loadRuntimeContext?.(site, snapshot.run.target, {
            estimateOnly: true,
            conversationId: snapshot.conversation.id,
          })
          .catch(() => undefined);
        const hasPageTarget =
          snapshot.run.contextScope !== "unbound" &&
          Boolean(snapshot.run.target?.documentId || snapshot.run.target?.url);
        const liveHandoffAvailability = await this.resolveLiveHandoffAvailability(
          snapshot.run.target,
          profile,
        ).catch(() => ({ exposed: false }));
        const preparedContext = buildRuntimeModelContext(
          snapshot.conversation,
          projectionMessages,
          snapshot.run.researchMode === true,
          this.options.tools,
          runtime,
          this.now(),
          hasPageTarget,
          snapshot.run.target?.url,
          liveHandoffAvailability.exposed ? [REQUEST_LIVE_HANDOFF_TOOL_DEFINITION] : [],
          liveHandoffAvailability.exposed ? [LIVE_HANDOFF_SYSTEM_PROMPT_NOTE] : [],
        );
        const compactionCanvasWorkspace =
          hasPageTarget && isCanvasWorkspaceActive(snapshot.run.target?.url, projectionMessages);
        const { basePrompt: compactionBasePrompt } = extractCustomPromptParts(
          runtime?.systemPrompt,
        );
        const compactionSignatures = computeContextPrefixSignature(
          preparedContext,
          hasPageTarget,
          snapshot.run.target?.url,
          compactionCanvasWorkspace,
          liveHandoffAvailability.exposed,
          snapshot.run.researchMode === true,
          compactionBasePrompt,
        );
        const storedPinned = parseConversationPinnedPrefix(
          (
            await this.options.database.globalState
              .get(conversationPinnedPrefixKey(snapshot.conversation.id))
              .catch(() => undefined)
          )?.value,
        );
        const compactionAnchorId = latestCompactionAnchorId(projectionMessages);
        const effectiveMessages =
          storedPinned !== undefined &&
          storedPinned.compactionAnchorId === compactionAnchorId &&
          storedPinned.modeSignature === compactionSignatures.mode &&
          storedPinned.toolsSignature === compactionSignatures.tools &&
          storedPinned.basePrompt === compactionSignatures.basePrompt
            ? [
                ...storedPinned.prefixMessages,
                ...prepareRequestHistoryWithDates(
                  snapshot.conversation.id,
                  projectionMessages,
                  this.now(),
                ),
              ]
            : preparedContext.messages;
        const projected = projectModelContext(effectiveMessages, {
          contextWindow: 1_000_000_000,
          calibrationFactor: 1,
          budgetRatio: 1,
          outputReserveTokens: 0,
          completeHistory: true,
        });
        const canonical = projectToolMessages(projected);
        const currentMessageId = projectionMessages.findLast(
          (message) => message.role === "user",
        )?.id;
        const preparedMessages = this.options.prepareModelMessages
          ? await this.options.prepareModelMessages(canonical, {
              profile,
              sessionId: snapshot.conversation.id,
              signal,
              ...(currentMessageId === undefined ? {} : { currentMessageId }),
              ...(snapshot.conversation.reasoningEffort === undefined
                ? {}
                : { reasoningEffort: snapshot.conversation.reasoningEffort }),
            })
          : canonical;
        return {
          messages: preparedMessages,
          tools: preparedContext.tools,
          ...(snapshot.conversation.reasoningEffort === undefined
            ? {}
            : { reasoningEffort: snapshot.conversation.reasoningEffort }),
        };
      },
      recordTrajectory: (runId, type, data) => this.recordTrajectory(runId, type, data),
      verifyOrRecoverConversationLease: (conversationId) =>
        this.verifyOrRecoverConversationLease(conversationId),
    });
    this.recovery = new WorkflowRecoveryManager({
      options: this.options,
      conversations: this.conversations,
      automation: this.automation,
      toolCalls: this.toolCalls,
      queue: this.queue,
      conversationLease: this.conversationLease,
      durableConversationLease: this.durableConversationLease,
      active: this.active,
      now: this.now,
      isManualLiveRun: (runId) => this.isManualLiveRun(runId),
      stopManualLive: (reason, errorMessage) => this.stopManualLive(reason, errorMessage),
      getSnapshot: (runId) => this.getSnapshot(runId),
      requireSnapshot: (runId) => this.requireSnapshot(runId),
      getPendingApproval: (runId) => this.getPendingApproval(runId),
      lookupTabInfo: (tabId) => this.lookupTabInfo(tabId),
      loadRunProviderProfile: (run) => this.loadRunProviderProfile(run),
      resumeAutomation: (conversationId) => this.resumeAutomation(conversationId),
      runRequestedCompaction: (runId, runningSignal) =>
        this.runRequestedCompaction(runId, runningSignal),
      continueQueuedInstruction: (runId) => this.continueQueuedInstruction(runId),
      decideAutoSteering: (run, messages, profile, signal, stopReason, registerJudgeController) =>
        this.decideAutoSteering(
          run,
          messages,
          profile,
          signal,
          stopReason,
          registerJudgeController,
        ),
      persistAutoSteering: (runId, continuation) => this.persistAutoSteering(runId, continuation),
      clearPendingAutoSteering: (runId) => this.clearPendingAutoSteering(runId),
      launch: (snapshot, provider, mode, initialAutoSteering) =>
        this.launch(snapshot, provider, mode, initialAutoSteering),
      recordTrajectory: (runId, type, data) => this.recordTrajectory(runId, type, data),
      verifyOrRecoverConversationLease: (conversationId) =>
        this.verifyOrRecoverConversationLease(conversationId),
      notifyRunTerminal: (runId) => this.notifyRunTerminal(runId),
    });
    this.conversationOps = new WorkflowConversationManager({
      options: this.options,
      conversations: this.conversations,
      fileSystem: this.fileSystem,
      conversationLease: this.conversationLease,
      durableConversationLease: this.durableConversationLease,
      active: this.active,
      now: this.now,
      defaultConversationMode: () => this.defaultConversationMode(),
      getSnapshot: (runId) => this.getSnapshot(runId),
      requireSnapshot: (runId) => this.requireSnapshot(runId),
      requireEditableSnapshot: (runId) => this.requireEditableSnapshot(runId),
      getPendingApproval: (runId) => this.getPendingApproval(runId),
      listConversationRuns: (conversationId) => this.listConversationRuns(conversationId),
      assertNoActiveManualLive: (conversationId, tabId) =>
        this.assertNoActiveManualLive(conversationId, tabId),
      assertAdmissionRevision: (expected) => this.assertAdmissionRevision(expected),
      createDraftRun: (conversationId, target, now, source, runId) =>
        this.createDraftRun(conversationId, target, now, source, runId),
      cloneMessages: (source, conversationId, now) =>
        this.cloneMessages(source, conversationId, now),
      launch: (
        snapshot,
        provider,
        mode,
        initialAutoSteering,
        transientMessages,
        leaseAcquired,
        timeBudgetMs,
      ) =>
        this.launch(
          snapshot,
          provider,
          mode,
          initialAutoSteering,
          transientMessages,
          leaseAcquired,
          timeBudgetMs,
        ),
    });
  }

  async start(input: StartAgentInput): Promise<AgentSessionSnapshot> {
    const parsed = StartAgentInputSchema.parse(input);
    this.assertNoActiveManualLive(parsed.conversationId, parsed.target?.tabId);
    const researchMode = parsed.researchMode === true || isDeepResearchRequest(parsed.prompt);
    if (parsed.target !== undefined && !parsed.target.documentId) {
      throw domainError("STALE_TARGET", "The page document is not registered");
    }
    const profile = await this.options.loadProviderProfile(undefined, parsed.target?.url);
    const provider = this.options.createProvider(profile);
    const settings = AgentBehaviorSettingsSchema.parse({
      ...defaultAgentSettings,
      ...(await this.options.loadAgentSettings?.()),
    });
    const now = this.now();
    const conversationId =
      parsed.conversationId ?? ConversationIdSchema.parse(createId("conversation"));
    const prompt = stripDeepResearchCommand(parsed.prompt);
    const firstMessage = userMessage(
      conversationId,
      prompt || "请先询问我本次研究的主题，不要猜测。",
      now,
      parsed.artifactIds,
      undefined,
      parsed.environment?.references,
    );
    const siteOrigin = conversationSiteOrigin(parsed.target?.url);
    const runId = RunIdSchema.parse(createId("run"));
    const conversation = ConversationSchema.parse({
      id: conversationId,
      currentRunId: runId,
      title:
        deriveConversationTitleFromUserText(firstMessage.content) || CONVERSATION_TITLE_DEFAULT,
      titleSource: "default",
      ...(siteOrigin === undefined ? {} : { siteOrigin }),
      executionMode:
        settings.defaultConversationExecutionMode === "inherit"
          ? undefined
          : settings.defaultConversationExecutionMode,
      messageIds: [firstMessage.id],
      createdAt: now,
      updatedAt: now,
      revision: 1,
    });
    await this.conversations.save(conversation, [firstMessage]);
    const run = await this.options.supervisor.createRun(
      AgentRunSchema.parse({
        id: runId,
        sessionId: SessionIdSchema.parse(createId("session")),
        conversationId,
        mode: parsed.mode ?? conversation.executionMode ?? settings.executionMode,
        fullAccessEnabled:
          (conversation.executionMode === undefined ||
            conversation.executionMode === "autonomous") &&
          settings.fullAccessEnabled &&
          (parsed.mode ?? conversation.executionMode ?? settings.executionMode) === "autonomous",
        source: parsed.source,
        ...(researchMode ? { researchMode: true } : {}),
        status: "created",
        ...(parsed.target === undefined
          ? { contextScope: "unbound" as const }
          : { target: parsed.target }),
        providerProfileId: profile.id,
        providerModel: profile.model,
        revision: 0,
        eventSequence: 0,
        createdAt: now,
        updatedAt: now,
      }),
    );
    const snapshot = { run, conversation, messages: [firstMessage] };
    this.launch(
      snapshot,
      provider,
      "start",
      undefined,
      environmentMessages(conversation.id, parsed.environment, now),
      false,
      parsed.timeBudgetMs,
    );
    await this.pruneConversations(conversation.id);
    return snapshot;
  }

  private async defaultConversationMode(): Promise<RunMode | undefined> {
    const settings = AgentBehaviorSettingsSchema.parse(
      (await this.options.loadAgentSettings?.()) ?? defaultAgentSettings,
    );
    return settings.defaultConversationExecutionMode === "inherit"
      ? undefined
      : settings.defaultConversationExecutionMode;
  }

  async createDraft(
    targetInput: PageTarget | undefined,
    draftConversationId?: Conversation["id"],
    options: {
      reuseEmpty?: boolean;
      origin?: Conversation["origin"];
      ephemeralTask?: boolean;
    } = {},
  ): Promise<AgentSessionSnapshot> {
    const target = targetInput === undefined ? undefined : PageTargetSchema.parse(targetInput);
    if (target !== undefined && !target.documentId)
      throw domainError("STALE_TARGET", "The page document is not registered");
    const now = this.now();
    const siteOrigin = conversationSiteOrigin(target?.url);
    const initialMode = await this.defaultConversationMode();
    if (
      draftConversationId === undefined &&
      options.reuseEmpty === true &&
      options.ephemeralTask !== true
    ) {
      try {
        const candidates = (
          target === undefined
            ? await this.listConversationSnapshots()
            : await this.listForTab(target.tabId)
        ).sort((left, right) => right.conversation.updatedAt - left.conversation.updatedAt);
        for (const candidate of candidates) {
          if (await this.isReusableEmptyDraft(candidate, target, siteOrigin, initialMode))
            return candidate;
        }
      } catch {
        // Reusing an empty draft is best-effort; never block creating a fresh conversation.
      }
    }
    if (draftConversationId !== undefined) {
      const existingConversation =
        await this.options.database.conversations.get(draftConversationId);
      if (existingConversation?.currentRunId) {
        const existingSnapshot = await this.getSnapshot(existingConversation.currentRunId);
        if (existingSnapshot) return existingSnapshot;
      }
    }
    const runId = RunIdSchema.parse(createId("run"));
    const conversation = ConversationSchema.parse({
      id: ConversationIdSchema.parse(draftConversationId ?? createId("conversation")),
      currentRunId: runId,
      executionMode: initialMode,
      title: "新对话",
      titleSource: "default",
      ...(options.origin === undefined ? {} : { origin: options.origin }),
      ...(options.ephemeralTask === true ? { ephemeralTask: true } : {}),
      ...(siteOrigin === undefined ? {} : { siteOrigin }),
      messageIds: [],
      createdAt: now,
      updatedAt: now,
      revision: 0,
    });
    await this.options.database.conversations.add(conversation);
    const run = await this.createDraftRun(conversation.id, target, now, "user", runId);
    await this.pruneConversations(conversation.id);
    return { run, conversation, messages: [] };
  }

  private async isReusableEmptyDraft(
    snapshot: AgentSessionSnapshot,
    target: PageTarget | undefined,
    siteOrigin: string | undefined,
    executionMode: RunMode | undefined,
  ): Promise<boolean> {
    const { conversation, messages, run } = snapshot;
    if (
      run.status !== "created" ||
      this.active.has(run.id) ||
      (target === undefined
        ? run.target !== undefined
        : run.target?.tabId !== target.tabId || run.target?.frameId !== target.frameId) ||
      run.source !== "user" ||
      run.researchMode === true ||
      messages.length > 0 ||
      conversation.ephemeralTask === true ||
      conversation.origin !== undefined ||
      conversation.title !== "新对话" ||
      (conversation.titleSource !== undefined && conversation.titleSource !== "default") ||
      conversation.messageIds.length > 0 ||
      conversation.modelOverride !== undefined ||
      conversation.sharedTaskId !== undefined ||
      conversation.autoSteerPrompt !== undefined ||
      conversation.agentStatus !== undefined ||
      conversation.siteOrigin !== siteOrigin ||
      conversation.executionMode !== executionMode ||
      (conversation.stats?.turns ?? 0) > 0
    )
      return false;
    const [draft, queued] = await Promise.all([
      this.options.database.conversationDrafts.get(conversation.id),
      this.queue.list(conversation.id),
    ]);
    return (
      !(draft && (draft.text.length > 0 || draft.artifactIds.length > 0)) && queued.length === 0
    );
  }

  async createEphemeralDraft(targetInput: PageTarget): Promise<AgentSessionSnapshot> {
    const target = PageTargetSchema.parse(targetInput);
    if (!target.documentId)
      throw domainError("STALE_TARGET", "The page document is not registered");
    const now = this.now();
    const siteOrigin = conversationSiteOrigin(target.url);
    const runId = RunIdSchema.parse(createId("run"));
    const conversation = ConversationSchema.parse({
      id: ConversationIdSchema.parse(`c_tab_task_${crypto.randomUUID()}`),
      currentRunId: runId,
      title: "后台任务",
      titleSource: "system",
      ...(siteOrigin === undefined ? {} : { siteOrigin }),
      messageIds: [],
      createdAt: now,
      updatedAt: now,
      revision: 0,
      ephemeralTask: true,
    });
    await this.conversations.save(conversation, []);
    const run = await this.createDraftRun(conversation.id, target, now, "runtime", runId);
    return { run, conversation, messages: [] };
  }

  async createConversationDraft(
    conversationId: Conversation["id"],
    targetInput: PageTarget | undefined,
  ): Promise<AgentSessionSnapshot> {
    const target = targetInput === undefined ? undefined : PageTargetSchema.parse(targetInput);
    if (target !== undefined && !target.documentId) {
      throw domainError("STALE_TARGET", "The page document is not registered");
    }
    const aggregate = await this.conversations.get(conversationId);
    if (!aggregate) throw domainError("NOT_FOUND", "Conversation not found");
    const run = await this.createDraftRun(conversationId, target, this.now());
    const conversation = ConversationSchema.parse({
      ...aggregate.conversation,
      currentRunId: run.id,
      updatedAt: this.now(),
      revision: aggregate.conversation.revision + 1,
    });
    await this.conversations.save(conversation, aggregate.messages);
    return { run, conversation, messages: aggregate.messages };
  }

  async continueDraft(
    runId: AgentRun["id"],
    prompt: string,
    targetInput: PageTarget | undefined,
    artifactIds: CanonicalMessage["artifactIds"] = [],
    environment?: AgentEnvironmentContext,
    queuedClaim?: QueuedContinuationClaim,
    source: AgentRunSource = "user",
    researchMode?: boolean,
    remoteChannel?: "a2a",
  ): Promise<AgentSessionSnapshot> {
    const run = await this.options.supervisor.getRun(runId);
    if (!run) throw domainError("NOT_FOUND", "Run not found");
    return this.conversationLease.run(run.conversationId, () =>
      this.continueDraftLocked(
        runId,
        prompt,
        targetInput,
        artifactIds,
        environment,
        queuedClaim,
        source,
        researchMode,
        undefined,
        remoteChannel,
      ),
    );
  }

  continueDraftFromUser(
    runId: AgentRun["id"],
    prompt: string,
    target: PageTarget | undefined,
    artifactIds: CanonicalMessage["artifactIds"] = [],
    environment?: AgentEnvironmentContext,
    researchMode?: boolean,
  ): Promise<AgentSessionSnapshot> {
    return this.continueDraft(
      runId,
      prompt,
      target,
      artifactIds,
      environment,
      undefined,
      "user",
      researchMode,
    );
  }

  async continueDraftFromRuntime(
    runId: AgentRun["id"],
    prompt: string,
    targetInput: PageTarget,
  ): Promise<AgentSessionSnapshot> {
    return this.continueDraft(runId, prompt, targetInput, [], undefined, undefined, "runtime");
  }

  async continueDraftFromRemote(
    runId: AgentRun["id"],
    prompt: string,
    targetInput: PageTarget | undefined,
    channel?: "a2a",
  ): Promise<AgentSessionSnapshot> {
    return this.continueDraft(
      runId,
      prompt,
      targetInput,
      [],
      undefined,
      undefined,
      "server-remote",
      undefined,
      channel,
    );
  }

  async appendExternalOutcome(
    sourceRunId: AgentRun["id"],
    content: string,
    messageId: MessageId = MessageIdSchema.parse(createId("message")),
  ): Promise<CanonicalMessage> {
    const sourceRun = await this.options.supervisor.getRun(sourceRunId);
    if (!sourceRun) throw domainError("NOT_FOUND", "Source Run not found");
    return this.conversationLease.run(sourceRun.conversationId, async () => {
      const now = this.now();
      const candidate = CanonicalMessageSchema.parse({
        id: messageId,
        conversationId: sourceRun.conversationId,
        role: "user",
        kind: "background-tab-outcome",
        content,
        createdAt: now,
        updatedAt: now,
      });
      const prepared = await prepareStoredMessage(candidate, { now });
      let wroteBlobs = false;
      const result = await this.options.database.transaction(
        "rw",
        [
          this.options.database.conversations,
          this.options.database.messages,
          this.options.database.textBlobs,
        ],
        async () => {
          const conversation = await this.options.database.conversations.get(
            sourceRun.conversationId,
          );
          if (!conversation) throw domainError("NOT_FOUND", "Source conversation not found");
          const existing = (await this.options.database.messages.get(messageId)) as
            | StoredMessageRecord
            | undefined;
          if (existing) {
            const parsed = parseStoredCanonicalMessage(existing);
            if (
              parsed.conversationId !== conversation.id ||
              !conversation.messageIds.includes(parsed.id)
            ) {
              throw domainError("INVALID_CONFIGURATION", "External outcome ID is already in use");
            }
            return parsed;
          }
          const tailRow = (await this.options.database.messages
            .where("[conversationId+seq]")
            .between([conversation.id, 0], [conversation.id, Number.MAX_SAFE_INTEGER])
            .reverse()
            .first()) as StoredMessageRecord | undefined;
          const nextSeq = Math.max(tailRow?.seq ?? 0, conversation.messageIds.length) + 1;
          if (prepared.blobs.length > 0) {
            await persistPreparedTextBlobsInTx(this.options.database, prepared.blobs);
            wroteBlobs = true;
          }
          await this.options.database.messages.add({
            ...prepared.record,
            seq: nextSeq,
          } as StoredMessageRecord);
          await this.options.database.conversations.put(
            ConversationSchema.parse({
              ...conversation,
              messageIds: [...conversation.messageIds, candidate.id],
              revision: conversation.revision + 1,
              updatedAt: now,
            }),
          );
          return candidate;
        },
      );
      if (wroteBlobs && prepared.blobs.length > 0) {
        cachePreparedTextBlobs(prepared.blobs);
      }
      return result;
    });
  }

  private async continueDraftLocked(
    runId: AgentRun["id"],
    prompt: string,
    targetInput: PageTarget | undefined,
    artifactIds: CanonicalMessage["artifactIds"] = [],
    environment?: AgentEnvironmentContext,
    queuedClaim?: QueuedContinuationClaim,
    source: AgentRunSource = "user",
    researchMode?: boolean,
    interaction?: CanonicalMessage,
    remoteChannel?: "a2a",
  ): Promise<AgentSessionSnapshot> {
    const requestedRun = await this.options.supervisor.getRun(runId);
    if (!requestedRun) throw domainError("NOT_FOUND", "Run not found");
    this.assertNoActiveManualLive(
      requestedRun.conversationId,
      targetInput?.tabId ?? requestedRun.target?.tabId,
    );
    const conversationRuns = await this.listConversationRuns(requestedRun.conversationId);
    const canonicalRun =
      pickCanonicalConversationRun(conversationRuns, requestedRun.conversationId) ?? requestedRun;
    const effectiveRunId = canonicalRun.id;
    const snapshot = await this.requireSnapshot(effectiveRunId);
    const isDraft = snapshot.run.status === "created" && !this.active.has(effectiveRunId);
    const isTerminal = terminalStatuses.has(snapshot.run.status);
    if (!isDraft && !isTerminal) {
      throw domainError(
        "INVALID_CONFIGURATION",
        effectiveRunId === runId
          ? "Only an idle conversation can be continued"
          : "The conversation already has an active run",
      );
    }
    const relatedRuns = conversationRuns.filter((run) => run.id !== effectiveRunId);
    if (relatedRuns.some((run) => this.active.has(run.id) || !terminalStatuses.has(run.status))) {
      throw domainError("INVALID_CONFIGURATION", "The conversation already has an active run");
    }
    const target = targetInput === undefined ? undefined : PageTargetSchema.parse(targetInput);
    const savedTarget = snapshot.run.target;
    const changedPage =
      target?.tabId !== savedTarget?.tabId ||
      (savedTarget?.url !== undefined &&
        target?.url !== undefined &&
        pageIdentity(target.url) !== pageIdentity(savedTarget.url));
    if (
      changedPage &&
      (snapshot.messages.some(
        (message) =>
          message.userInput &&
          ["pending", "filling", "submitted"].includes(message.userInput.status) &&
          !message.userInput.resumedRunId &&
          message.id !== interaction?.id,
      ) ||
        (!queuedClaim && (await this.queue.listPending(snapshot.conversation.id)).length > 0))
    ) {
      throw domainError(
        "INVALID_CONFIGURATION",
        "请先处理原页面的排队指令或待回答问题，再更改目标",
      );
    }
    if (target !== undefined && !target.documentId)
      throw domainError("STALE_TARGET", "The page document is not registered");
    const profile = ProviderProfileSchema.parse({
      ...(await this.options.loadProviderProfile(undefined, target?.url)),
      ...(snapshot.conversation.modelOverride
        ? { model: snapshot.conversation.modelOverride }
        : {}),
    });
    const policySettings = AgentBehaviorSettingsSchema.parse({
      ...defaultAgentSettings,
      ...(await this.options.loadAgentSettings?.()),
    });
    const isRemoteControlRun = source === "server-remote" && remoteChannel !== "a2a";
    const policyMode =
      remoteChannel === "a2a"
        ? policySettings.executionMode === "read_only" ||
          snapshot.conversation.executionMode === "read_only"
          ? "read_only"
          : "guarded"
        : isRemoteControlRun
          ? "autonomous"
          : (snapshot.conversation.executionMode ?? policySettings.executionMode);
    const policyFullAccess = isRemoteControlRun
      ? true
      : source === "user" &&
        (snapshot.conversation.executionMode === undefined ||
          snapshot.conversation.executionMode === "autonomous") &&
        policySettings.fullAccessEnabled &&
        policyMode === "autonomous";
    const taskCycleId = currentTaskCycleId(snapshot.messages);
    const provider = this.options.createProvider(profile);
    const continuesTaskCycle = isContinuationOnlyUserText(stripDeepResearchCommand(prompt));
    const messageTaskCycleId =
      interaction?.userInput?.taskCycleId ?? (continuesTaskCycle ? taskCycleId : undefined);
    const enableResearchMode =
      researchMode === true ||
      isDeepResearchRequest(prompt) ||
      (researchMode === undefined &&
        messageTaskCycleId !== undefined &&
        snapshot.run.researchMode === true);
    const userPrompt = stripDeepResearchCommand(prompt);
    const now = this.now();
    const message = userMessage(
      snapshot.conversation.id,
      userPrompt || "请先询问我本次研究的主题，不要猜测。",
      now,
      artifactIds,
      messageTaskCycleId,
      environment?.references,
    );
    const firstUser = snapshot.messages.find((item) => item.role === "user") ?? message;
    const mayUseFallbackTitle =
      !snapshot.conversation.ephemeralTask &&
      normalizeConversationTitleSource(
        snapshot.conversation.titleSource,
        snapshot.conversation.title,
      ) === "default";
    if (isDraft && queuedClaim) {
      throw domainError("INVALID_CONFIGURATION", "A queued continuation requires a terminal run");
    }
    const nextRunId = isDraft
      ? effectiveRunId
      : (queuedClaim?.runId ?? RunIdSchema.parse(createId("run")));
    const conversation = ConversationSchema.parse({
      ...snapshot.conversation,
      currentRunId: nextRunId,
      title: mayUseFallbackTitle
        ? deriveConversationTitleFromUserText(firstUser.content) || snapshot.conversation.title
        : snapshot.conversation.title,
      messageIds: [...snapshot.conversation.messageIds, message.id],
      updatedAt: now,
      revision: snapshot.conversation.revision + 1,
    });
    const messages = [
      ...(interaction ? snapshot.messages : expireUserInputMessages(snapshot.messages)),
      message,
    ];
    const runSeed = isDraft
      ? undefined
      : AgentRunSchema.parse({
          id: nextRunId,
          sessionId: SessionIdSchema.parse(createId("session")),
          conversationId: conversation.id,
          mode: policyMode,
          ...(queuedClaim ? { queuedInstructionId: queuedClaim.instructionId } : {}),
          fullAccessEnabled: policyFullAccess,
          source,
          ...(enableResearchMode ? { researchMode: true } : {}),
          status: "created",
          ...(target === undefined ? { contextScope: "unbound" as const } : { target }),
          providerProfileId: profile.id,
          providerModel: profile.model,
          revision: 0,
          eventSequence: 0,
          createdAt: now,
          updatedAt: now,
        });
    if (!isDraft && !runSeed) {
      throw domainError("INTERNAL", "Continuation Run seed is missing");
    }
    // Prepare the new user message (and any expired pending userInput notices) OUTSIDE the
    // write transaction so async SHA-256 / gzip externalization never interrupts IDB commits,
    // then persist textBlobs atomically in the SAME rw transaction as message + conversation.
    const preparedNewMessage = await prepareStoredMessage(message, { now });
    const expiredChangedMessages: CanonicalMessage[] = [];
    if (!interaction) {
      for (let i = 0; i < snapshot.messages.length; i += 1) {
        if (messages[i] !== snapshot.messages[i]) {
          expiredChangedMessages.push(messages[i]!);
        }
      }
    }
    let persistedConversation = conversation;
    const run = await this.options.database.transaction(
      "rw",
      [
        this.options.database.conversations,
        this.options.database.messages,
        this.options.database.textBlobs,
        this.options.database.runs,
        this.options.database.runEvents,
        this.options.database.queuedInstructions,
        this.options.database.queueClaims,
        this.options.database.conversationLeases,
      ],
      async () => {
        await this.assertAdmissionRevision(snapshot.conversation);
        if (queuedClaim) {
          // Consume the queued instruction atomically alongside committing the user message and
          // continuation run. If anything inside this transaction fails, Dexie rolls back the
          // deletion so the instruction stays queued; once committed, it is part of the chat
          // transcript and must never resurrect into the queue if the run is later stopped or fails.
          const completed = await this.queue.completeClaim(
            conversation.id,
            queuedClaim.instructionId,
            queuedClaim.claimId,
          );
          if (!completed) {
            throw domainError(
              "INVALID_CONFIGURATION",
              "The queued instruction claim is no longer active",
            );
          }
        }
        const rowsToPut: StoredMessageRecord[] = [];
        if (interaction?.userInput) {
          const stored = (await this.options.database.messages.get(interaction.id)) as
            | StoredMessageRecord
            | undefined;
          const input = stored?.userInput;
          const authority = this.durableConversationLease.authority(conversation.id);
          if (
            !stored ||
            input?.status !== "submitted" ||
            input.revision !== interaction.userInput.revision ||
            input.resumedRunId ||
            !authority ||
            !(await this.durableConversationLease.verify(conversation.id))
          )
            throw domainError("REVISION_CONFLICT", "答案已接纳或会话权限已变化");
          const index = messages.findIndex((m) => m.id === interaction.id);
          const updatedInteraction = CanonicalMessageSchema.parse({
            ...parseStoredCanonicalMessage(stored),
            userInput: {
              ...input,
              answerMessageId: message.id,
              resumedRunId: runSeed?.id ?? effectiveRunId,
              revision: input.revision + 1,
            },
          });
          messages[index] = updatedInteraction;
          rowsToPut.push({
            ...updatedInteraction,
            ...(stored.seq === undefined ? {} : { seq: stored.seq }),
            ...(stored._contentBlob === undefined
              ? {}
              : { content: stored.content, _contentBlob: stored._contentBlob }),
            ...(stored._toolResultBlob === undefined || updatedInteraction.toolResult === undefined
              ? {}
              : {
                  toolResult: {
                    ...updatedInteraction.toolResult,
                    result: stored.toolResult?.result ?? updatedInteraction.toolResult.result,
                  },
                  _toolResultBlob: stored._toolResultBlob,
                }),
            _v: STORED_MESSAGE_SCHEMA_VERSION,
          });
        }
        for (const expired of expiredChangedMessages) {
          const existingExpired = (await this.options.database.messages.get(expired.id)) as
            | StoredMessageRecord
            | undefined;
          rowsToPut.push({
            ...expired,
            ...(existingExpired?.seq === undefined ? {} : { seq: existingExpired.seq }),
            ...(existingExpired?._contentBlob === undefined
              ? {}
              : { content: existingExpired.content, _contentBlob: existingExpired._contentBlob }),
            ...(existingExpired?._toolResultBlob === undefined || expired.toolResult === undefined
              ? {}
              : {
                  toolResult: {
                    ...expired.toolResult,
                    result: existingExpired.toolResult?.result ?? expired.toolResult.result,
                  },
                  _toolResultBlob: existingExpired._toolResultBlob,
                }),
            _v: STORED_MESSAGE_SCHEMA_VERSION,
          });
        }
        const storedConversationRaw = await this.options.database.conversations.get(
          conversation.id,
        );
        const currentConversation =
          storedConversationRaw === undefined
            ? undefined
            : ConversationSchema.parse(storedConversationRaw);
        const tailRow = (await this.options.database.messages
          .where("[conversationId+seq]")
          .between([conversation.id, 0], [conversation.id, Number.MAX_SAFE_INTEGER])
          .reverse()
          .first()) as StoredMessageRecord | undefined;
        const nextSeq = Math.max(tailRow?.seq ?? 0, snapshot.conversation.messageIds.length) + 1;
        rowsToPut.push({
          ...preparedNewMessage.record,
          seq: nextSeq,
        });
        const agentStatus =
          currentConversation?.agentStatus === undefined
            ? conversation.agentStatus
            : conversation.agentStatus === undefined ||
                currentConversation.agentStatus.revision >= conversation.agentStatus.revision
              ? currentConversation.agentStatus
              : conversation.agentStatus;
        const latestUserMessageAt = Math.max(
          conversation.lastUserMessageAt ?? 0,
          currentConversation?.lastUserMessageAt ?? 0,
          message.role === "user" && message.kind === undefined
            ? Math.max(message.updatedAt ?? 0, message.createdAt ?? 0)
            : 0,
        );
        persistedConversation = ConversationSchema.parse({
          ...conversation,
          revision: Math.max(conversation.revision, (currentConversation?.revision ?? 0) + 1),
          updatedAt: Math.max(conversation.updatedAt, currentConversation?.updatedAt ?? 0),
          ...(latestUserMessageAt > 0 ? { lastUserMessageAt: latestUserMessageAt } : {}),
          ...(agentStatus === undefined ? {} : { agentStatus }),
        });
        if (preparedNewMessage.blobs.length > 0) {
          await persistPreparedTextBlobsInTx(this.options.database, preparedNewMessage.blobs);
        }
        await this.options.database.messages.bulkPut(rowsToPut);
        await this.options.database.conversations.put(persistedConversation);
        return isDraft
          ? this.options.supervisor.transitionWith(
              effectiveRunId,
              "document_rebound",
              target === undefined ? { target: null } : { target },
              (next) => {
                const { target: _prevTarget, contextScope: _prevScope, ...rest } = next;
                return AgentRunSchema.parse({
                  ...rest,
                  mode: policyMode,
                  fullAccessEnabled: policyFullAccess,
                  source,
                  ...(target === undefined ? { contextScope: "unbound" as const } : { target }),
                  providerProfileId: profile.id,
                  providerModel: profile.model,
                  ...(enableResearchMode ? { researchMode: true } : {}),
                });
              },
            )
          : this.options.supervisor.createRun(runSeed);
      },
    );
    if (preparedNewMessage.blobs.length > 0) {
      cachePreparedTextBlobs(preparedNewMessage.blobs);
    }
    const started = { run, conversation: persistedConversation, messages };
    if (interaction) await this.durableConversationLease.release(conversation.id);
    const pageTransitionMessages: CanonicalMessage[] = [];
    if (changedPage && savedTarget !== undefined) {
      const prevTabInfo = await this.lookupTabInfo(savedTarget.tabId).catch(() => undefined);
      const prevDesc = `标签页 ${savedTarget.tabId}（${prevTabInfo?.title ? `${prevTabInfo.title} · ` : ""}${savedTarget.url}）`;
      const transitionNote =
        target !== undefined
          ? prevTabInfo
            ? `[页面上下文变更] 本会话上一轮在${prevDesc}（目前仍打开）；用户当前停留在标签页 ${target.tabId}（${target.url}）。请结合用户本轮意图自行判断：若在讨论或操作当前页，直接作用于当前标签页；若在延续上一轮页面的任务，可通过 browser_tab_* 工具切回或操作原标签页；若为纯问答，直接回答即可。`
            : `[页面上下文变更] 本会话上一轮的${prevDesc}已关闭；用户当前停留在标签页 ${target.tabId}（${target.url}）。请结合用户本轮意图自行判断是在当前页继续，还是纯对话回答。`
          : `[页面上下文变更] 本会话上一轮关联了${prevDesc}（${prevTabInfo ? "目前仍打开" : "已关闭"}）；本轮未附带网页，请按纯对话直接回答。`;
      // Keep page transition notes as a tail `user` runtime control envelope instead of
      // `role: "system"` so OpenAI Responses / Anthropic serializers never hoist dynamic tab
      // URLs/IDs into top-level `instructions` and bust Prompt Cache across turns or sessions.
      pageTransitionMessages.push(
        runtimeContextMessage(
          conversation.id,
          `<duoflow_control source="page-transition" trust="runtime" ephemeral="true">${transitionNote}</duoflow_control>`,
          now,
        ),
      );
    }
    this.launch(started, provider, "start", undefined, [
      ...environmentMessages(conversation.id, environment, now),
      ...pageTransitionMessages,
    ]);
    return started;
  }

  /** Titles for every non-ephemeral conversation. Trusted side panel only. */
  async listTaskTitles(): Promise<Array<{ runId: AgentRun["id"]; title?: string }>> {
    return this.conversationOps.listTaskTitles();
  }

  async listForTab(tabId: number): Promise<AgentSessionSnapshot[]> {
    return this.conversationOps.listConversationSnapshots(tabId);
  }

  async getStatusSummary(tabId?: number): Promise<{
    activeCount: number;
    approvalCount: number;
    uncertainCount: number;
    attentionRunId?: AgentRun["id"];
    tabActiveCount: number;
    tabStatus?: AgentRun["status"];
  }> {
    return this.conversationOps.getStatusSummary(tabId);
  }

  async listConversationSnapshots(
    tabId?: number,
    options?: { includeMessages?: boolean },
  ): Promise<AgentSessionSnapshot[]> {
    return this.conversationOps.listConversationSnapshots(tabId, options);
  }

  async searchConversationHistory(
    rawQuery: string,
  ): Promise<
    Array<{ runId: AgentRun["id"]; messageId?: CanonicalMessage["id"]; snippet: string }>
  > {
    return this.conversationOps.searchConversationHistory(rawQuery);
  }

  async respondToUserInput(
    runId: AgentRun["id"],
    messageId: CanonicalMessage["id"],
    revision: number,
    command: UserInputCommand,
    target: PageTarget | undefined,
  ): Promise<AgentSessionSnapshot> {
    await this.waitForIdle(runId);
    const snapshot = await this.requireSnapshot(runId);
    return this.conversationLease.run(snapshot.conversation.id, async () => {
      if (!(await this.durableConversationLease.acquire(snapshot.conversation.id, "running")))
        throw domainError("CONVERSATION_BUSY", "会话正在其他任务处理");
      const authority = this.durableConversationLease.authority(snapshot.conversation.id);
      try {
        let message = await this.options.database.messages.get(messageId);
        if (
          message?.conversationId !== snapshot.conversation.id ||
          message.userInput?.runId !== runId
        )
          throw domainError("PERMISSION_DENIED", "交互组件不属于此任务");
        if (!authority) throw domainError("CONVERSATION_BUSY", "会话租约失效");
        if (command.type !== "resume")
          message = await new UserInputService(this.options.database, this.now).mutate(
            messageId,
            revision,
            command,
            target,
            authority,
          );
        else if (message.userInput?.revision !== revision)
          throw domainError("REVISION_CONFLICT", "组件已更新");
        const request = message.userInput;
        if (request?.target !== undefined && request.target.tabId !== target?.tabId)
          throw domainError("PERMISSION_DENIED", "原任务属于其他页面");
        if (request?.status === "submitted") {
          if (request.resumedRunId) {
            const admitted = await this.requireSnapshot(request.resumedRunId);
            if (admitted.run.status === "created" && !this.active.has(admitted.run.id)) {
              const provider = this.options.createProvider(
                await this.loadRunProviderProfile(admitted.run),
              );
              if (!(await this.durableConversationLease.release(snapshot.conversation.id)))
                throw domainError("CONVERSATION_BUSY", "运行租约释放未确认，请重试");
              this.launch(admitted, provider, "start");
            }
            return admitted;
          }
          if (
            currentTaskCycleId((await this.requireSnapshot(runId)).messages) !== request.taskCycleId
          )
            throw domainError("REVISION_CONFLICT", "原任务已变化");
          await this.automation.clear(snapshot.conversation.id);
          return await this.continueDraftLocked(
            runId,
            userInputAnswer(request),
            target,
            [],
            undefined,
            undefined,
            "user",
            snapshot.run.researchMode,
            message,
          );
        }
        return this.requireSnapshot(runId);
      } finally {
        if (this.durableConversationLease.authority(snapshot.conversation.id) === authority)
          await this.durableConversationLease.release(snapshot.conversation.id);
      }
    });
  }

  async renameConversation(
    runId: AgentRun["id"],
    titleInput: string,
  ): Promise<AgentSessionSnapshot> {
    return this.conversationOps.renameConversation(runId, titleInput);
  }

  async pinConversation(runId: AgentRun["id"], pinned: boolean): Promise<AgentSessionSnapshot> {
    return this.conversationOps.pinConversation(runId, pinned);
  }

  async getAutoSteeringPrompt(
    runId: AgentRun["id"],
  ): Promise<{ text: string; source: "session" | "global" | "builtin" }> {
    return this.conversationOps.getAutoSteeringPrompt(runId);
  }

  async setAutoSteeringPrompt(
    runId: AgentRun["id"],
    promptInput: string | undefined,
  ): Promise<AgentSessionSnapshot> {
    return this.conversationOps.setAutoSteeringPrompt(runId, promptInput);
  }

  async getConversationModel(
    runId: AgentRun["id"],
  ): Promise<{ model: string; defaultModel: string; source: "session" | "default" }> {
    return this.conversationOps.getConversationModel(runId);
  }

  async setConversationPermission(
    runId: AgentRun["id"],
    input: RunMode | undefined,
  ): Promise<AgentSessionSnapshot> {
    return this.conversationOps.setConversationPermission(runId, input);
  }

  async setConversationModel(
    runId: AgentRun["id"],
    modelInput: string | undefined,
  ): Promise<AgentSessionSnapshot> {
    return this.conversationOps.setConversationModel(runId, modelInput);
  }

  async setConversationReasoningEffort(
    runId: AgentRun["id"],
    effortInput: import("@duoflow/contracts").ReasoningEffort | undefined,
  ): Promise<AgentSessionSnapshot> {
    return this.conversationOps.setConversationReasoningEffort(runId, effortInput);
  }

  private async loadRunProviderProfile(run: AgentRun): Promise<ProviderProfile> {
    const profile = await this.options.loadProviderProfile(run.providerProfileId, run.target?.url);
    return run.providerModel
      ? ProviderProfileSchema.parse({ ...profile, model: run.providerModel })
      : profile;
  }

  async retryConversationSave(runId: AgentRun["id"]): Promise<AgentSessionSnapshot> {
    return this.conversationOps.retryConversationSave(runId);
  }

  async dismissTaskError(runId: AgentRun["id"]): Promise<AgentSessionSnapshot> {
    return this.conversationOps.dismissTaskError(runId);
  }

  async forkConversation(
    runId: AgentRun["id"],
    messageId: MessageId,
    targetInput: PageTarget | undefined,
  ): Promise<AgentSessionSnapshot> {
    return this.conversationOps.forkConversation(runId, messageId, targetInput);
  }

  async restartConversation(
    runId: AgentRun["id"],
    messageId: MessageId,
    input: RestartConversationInput,
    targetInput: PageTarget | undefined,
  ): Promise<AgentSessionSnapshot> {
    return this.conversationOps.restartConversation(runId, messageId, input, targetInput);
  }

  async deleteConversation(runId: AgentRun["id"]): Promise<void> {
    return this.conversationOps.deleteConversation(runId);
  }

  async renameConversationById(
    conversationId: Conversation["id"],
    title: string,
    expectedRevision: number,
  ): Promise<Conversation> {
    return this.conversationOps.renameConversationById(conversationId, title, expectedRevision);
  }

  async deleteConversationById(
    conversationId: Conversation["id"],
    expectedRevision: number,
  ): Promise<void> {
    return this.conversationOps.deleteConversationById(conversationId, expectedRevision);
  }

  async deleteAnchoredConversationById(
    anchorId: string,
    conversationId: Conversation["id"],
    expectedRevision: number,
  ): Promise<void> {
    return this.conversationOps.deleteAnchoredConversationById(
      anchorId,
      conversationId,
      expectedRevision,
    );
  }

  async discardDraft(runId: AgentRun["id"]): Promise<void> {
    return this.conversationOps.discardDraft(runId);
  }

  async enforceConversationLimit(
    maxConversations: number,
    protectedConversationId?: Conversation["id"],
  ): Promise<number> {
    return this.conversationOps.enforceConversationLimit(maxConversations, protectedConversationId);
  }

  private async pruneConversations(protectedConversationId: Conversation["id"]): Promise<void> {
    return this.conversationOps.pruneConversations(protectedConversationId);
  }

  private async lookupTabInfo(
    tabId: number,
  ): Promise<{ title?: string; url?: string; active?: boolean; discarded?: boolean } | undefined> {
    if (this.options.getTabInfo) {
      try {
        return await this.options.getTabInfo(tabId);
      } catch {
        return undefined;
      }
    }
    const get = (
      globalThis as {
        chrome?: {
          tabs?: {
            get?: (
              id: number,
            ) => Promise<
              { title?: string; url?: string; active?: boolean; discarded?: boolean } | undefined
            >;
          };
        };
      }
    ).chrome?.tabs?.get;
    if (typeof get !== "function") return undefined;
    try {
      return await get(tabId);
    } catch {
      return undefined;
    }
  }

  private setTabAutoDiscardable(tabId: number | undefined, autoDiscardable: boolean): void {
    if (tabId === undefined) return;
    const update = (
      globalThis as {
        chrome?: {
          tabs?: {
            update?: (
              tabId: number,
              updateProperties: { autoDiscardable: boolean },
            ) => Promise<unknown>;
          };
        };
      }
    ).chrome?.tabs?.update;
    if (typeof update !== "function") return;
    void Promise.resolve(update(tabId, { autoDiscardable })).catch(() => undefined);
  }

  private async findActiveRunOnTab(
    tabId: number,
    excludeConversationId: Conversation["id"],
  ): Promise<AgentRun | undefined> {
    for (const activeRunId of this.active.keys()) {
      const activeRun = await this.options.supervisor.getRun(activeRunId);
      if (
        activeRun &&
        !terminalStatuses.has(activeRun.status) &&
        activeRun.conversationId !== excludeConversationId &&
        activeRun.target?.tabId === tabId
      ) {
        return activeRun;
      }
    }
    return undefined;
  }

  private releaseTabWriteOwnership(runId: AgentRun["id"]): void {
    for (const [tabId, owner] of this.tabWriteOwners) {
      if (owner.runId === runId) this.tabWriteOwners.delete(tabId);
    }
  }

  private async checkTabOccupancyForTool(
    call: ToolCall,
    run: AgentRun,
    context: DispatchContext,
  ): Promise<DispatchResult | undefined> {
    const parseTabId = (value: unknown): number | undefined => {
      const numeric =
        typeof value === "number"
          ? value
          : typeof value === "string" && /^\d+$/u.test(value.trim())
            ? Number(value.trim())
            : Number.NaN;
      return Number.isSafeInteger(numeric) && numeric >= 0 ? numeric : undefined;
    };
    if (call.name === BROWSER_TABS_CLOSE_TOOL_NAME) {
      const closeTabIds = new Set<number>();
      const args = call.arguments as { tab_id?: unknown; tab_ids?: unknown };
      const singleId = parseTabId(args.tab_id);
      if (singleId !== undefined) closeTabIds.add(singleId);
      if (Array.isArray(args.tab_ids)) {
        for (const item of args.tab_ids) {
          const parsedId = parseTabId(item);
          if (parsedId !== undefined) closeTabIds.add(parsedId);
        }
      }
      const ownBoundTabId = context.target?.tabId ?? run.target?.tabId;
      for (const tabId of closeTabIds) {
        if (ownBoundTabId !== undefined && tabId === ownBoundTabId) {
          return {
            ok: false,
            error: domainError(
              "CONVERSATION_BUSY",
              `不能关闭当前任务正在绑定的标签页 ${tabId}（关闭会导致当前任务中止）。如需关闭该标签页，请先调用 switch_tab 切换到其他存活标签页后再关闭。`,
            ),
          };
        }
        const owner = this.tabWriteOwners.get(tabId);
        if (owner && !this.active.has(owner.runId)) {
          this.tabWriteOwners.delete(tabId);
        } else if (owner && owner.conversationId !== run.conversationId) {
          return {
            ok: false,
            error: domainError(
              "CONVERSATION_BUSY",
              `标签页 ${tabId} 正被另一个运行中的任务占用，禁止关闭；请等待其完成。`,
            ),
          };
        }
        const occupying = await this.findActiveRunOnTab(tabId, run.conversationId);
        if (occupying) {
          return {
            ok: false,
            error: domainError(
              "CONVERSATION_BUSY",
              `标签页 ${tabId} 正被另一个运行中的任务占用，禁止关闭；请等待其完成。`,
            ),
          };
        }
        if (this.isManualLiveOccupyingTab(tabId, run.conversationId)) {
          return {
            ok: false,
            error: domainError(
              "CONVERSATION_BUSY",
              `标签页 ${tabId} 正处于 Live 实时会话中，禁止关闭；请等待 Live 结束。`,
            ),
          };
        }
      }
      return undefined;
    }

    const writeTabIds = new Set<number>();
    if (call.name === "browser_tab_update" || call.name === "switch_tab") {
      const args = call.arguments as { tab_id?: unknown; tab_ids?: unknown };
      const singleId = parseTabId(args.tab_id);
      if (singleId !== undefined) writeTabIds.add(singleId);
      if (Array.isArray(args.tab_ids)) {
        for (const item of args.tab_ids) {
          const parsedId = parseTabId(item);
          if (parsedId !== undefined) writeTabIds.add(parsedId);
        }
      }
    } else if (
      (call.effectiveCapability ?? call.capability).effect !== "read" &&
      context.target?.tabId !== undefined
    ) {
      writeTabIds.add(context.target.tabId);
    }

    for (const tabId of writeTabIds) {
      const owner = this.tabWriteOwners.get(tabId);
      if (owner && !this.active.has(owner.runId)) {
        this.tabWriteOwners.delete(tabId);
      } else if (owner && owner.conversationId !== run.conversationId) {
        return {
          ok: false,
          error: domainError(
            "CONVERSATION_BUSY",
            `标签页 ${tabId} 正被另一个运行中的任务执行页面操作，禁止同时修改或导航；如需访问其他网页，请改用 browser_tab_open({ active: false }) 新开后台标签页。`,
          ),
        };
      }
      if (this.isManualLiveOccupyingTab(tabId, run.conversationId)) {
        return {
          ok: false,
          error: domainError(
            "CONVERSATION_BUSY",
            `标签页 ${tabId} 正处于 Live 实时会话中，禁止同时操作或切换绑定；请新开独立标签页或等待 Live 结束。`,
          ),
        };
      }
      if (call.name === "switch_tab") {
        const occupying = await this.findActiveRunOnTab(tabId, run.conversationId);
        if (occupying) {
          return {
            ok: false,
            error: domainError(
              "CONVERSATION_BUSY",
              `标签页 ${tabId} 正被另一个运行中的任务占用，禁止切换绑定；请等待其完成或新开独立标签页。`,
            ),
          };
        }
      }
    }
    for (const tabId of writeTabIds) {
      this.tabWriteOwners.set(tabId, { runId: run.id, conversationId: run.conversationId });
    }
    return undefined;
  }

  private async lookupActiveTabInfo(): Promise<{ title?: string; url?: string } | undefined> {
    const query = (
      globalThis as {
        chrome?: {
          tabs?: {
            query?: (queryInfo: {
              active: boolean;
              lastFocusedWindow: boolean;
            }) => Promise<Array<{ title?: string; url?: string }>>;
          };
        };
      }
    ).chrome?.tabs?.query;
    if (typeof query !== "function") return undefined;
    try {
      const [active] = await query({ active: true, lastFocusedWindow: true });
      if (!active?.url || active.url === "about:blank") return undefined;
      return {
        ...(active.title?.trim() ? { title: active.title.trim() } : {}),
        url: active.url,
      };
    } catch {
      return undefined;
    }
  }

  private async projectAgentStatus(
    run: AgentRun,
    aggregate: { conversation: Conversation; messages: CanonicalMessage[] } | undefined,
    iteration: number,
    toolCalls: number,
    maxIterations = RUNTIME_TURN_SAFETY_LIMIT,
  ) {
    const [queued, persistedToolCalls, tabInfo, conversationRuns] = await Promise.all([
      this.queue.listPending(run.conversationId),
      this.options.database.toolCalls.where("runId").equals(run.id).toArray(),
      run.target?.tabId !== undefined && run.target.url
        ? this.lookupTabInfo(run.target.tabId)
        : Promise.resolve(undefined),
      this.options.database.runs.where("conversationId").equals(run.conversationId).toArray(),
    ]);
    const sharedUpdates = aggregate
      ? await this.sharedStore.projectDirectoryUpdates(aggregate.conversation)
      : [];
    const notebook = aggregate?.conversation.agentStatus;
    const cycle = aggregate ? currentTaskCycleId(aggregate.messages) : undefined;
    const boundUrl = tabInfo?.url || run.target?.url;
    const tabState =
      tabInfo?.discarded === true
        ? ("discarded" as const)
        : tabInfo?.active === false
          ? ("background" as const)
          : tabInfo?.active === true
            ? ("active" as const)
            : undefined;
    // Only expose foreground activeTab when the run has no bound page of its own;
    // background page-bound tasks must stay focused on their own bound tab.
    const activeTab = !boundUrl ? await this.lookupActiveTabInfo() : undefined;
    const previousTargetUrl = conversationRuns
      .filter(
        (entry) => entry.id !== run.id && entry.target?.url && entry.target.url !== "about:blank",
      )
      .sort((a, b) => b.createdAt - a.createdAt)[0]?.target?.url;
    const previousPage =
      previousTargetUrl && previousTargetUrl !== boundUrl ? { url: previousTargetUrl } : undefined;
    const hasBoundPage = Boolean(boundUrl && boundUrl !== "about:blank");
    const pageContext =
      hasBoundPage || activeTab || previousPage
        ? {
            ...(hasBoundPage && boundUrl ? { url: boundUrl } : {}),
            ...(hasBoundPage && tabInfo?.title?.trim() ? { title: tabInfo.title.trim() } : {}),
            ...(hasBoundPage && tabState ? { tabState } : {}),
            ...(activeTab && activeTab.url !== boundUrl ? { activeTab } : {}),
            ...(previousPage ? { previousPage } : {}),
          }
        : undefined;
    return {
      ...(notebook ? { notebook } : {}),
      ...(cycle ? { currentTaskCycleId: cycle } : {}),
      phase: run.activity?.phase ?? run.status,
      ...(run.activity?.detail ? { detail: run.activity.detail } : {}),
      iteration,
      maxIterations,
      queue: queued.length,
      toolCalls: Math.max(toolCalls, persistedToolCalls.length),
      ...(sharedUpdates.length ? { sharedUpdates } : {}),
      ...(aggregate ? { workingSet: collectAgentWorkingSet(aggregate.messages) } : {}),
      ...(pageContext ? { pageContext } : {}),
      ...agentStatusToolFacts(persistedToolCalls),
    };
  }

  async getRunHeader(runId: AgentRun["id"], canonical = false) {
    const run = await this.options.supervisor.getRun(runId);
    if (!run) return undefined;
    const conversation = await this.conversations.getHeader(run.conversationId);
    if (!conversation) return undefined;
    return {
      conversation,
      run: canonical
        ? ((await this.resolveCanonicalRunForConversation(run.conversationId, run)) ?? run)
        : run,
    };
  }

  async getSnapshot(
    runId: AgentRun["id"],
    includeUsageContext = false,
    contextOnly = false,
  ): Promise<AgentSessionSnapshot | undefined> {
    const run = await this.options.supervisor.getRun(runId);
    if (!run) return undefined;
    const aggregate = contextOnly
      ? await this.conversations.loadActiveWindow(run.conversationId)
      : await this.conversations.get(run.conversationId);
    if (!aggregate) throw domainError("INTERNAL", "Run conversation is missing");
    let usageContext = aggregate.conversation.stats?.usageContext;
    if (includeUsageContext && (!this.active.has(runId) || terminalStatuses.has(run.status))) {
      try {
        const profile = ProviderProfileSchema.parse({
          ...(await this.options.loadProviderProfile(undefined, run.target?.url)),
          ...(aggregate.conversation.modelOverride
            ? { model: aggregate.conversation.modelOverride }
            : {}),
        });
        const contextWindow = resolveProviderContextWindow(profile);
        const runtime = await this.options.loadRuntimeContext?.(
          run.target?.url ?? "about:blank",
          run.target,
          { estimateOnly: true },
        );
        const preparedContext = buildRuntimeModelContext(
          aggregate.conversation,
          aggregate.messages,
          run.researchMode === true,
          this.options.tools,
          runtime,
          this.now(),
          Boolean(run.target?.documentId),
          run.target?.url,
        );
        const projected = projectModelContext(preparedContext.messages, {
          contextWindow,
          completeHistory: true,
          calibrationFactor: resolveConversationContextCalibrationFactor(
            aggregate.conversation,
            profile,
          ),
          outputReserveTokens: resolveProviderMaxOutputTokens(
            contextWindow,
            profile.maxOutputTokens,
          ),
        });
        const status = buildAgentStatusSnapshot(
          await this.projectAgentStatus(run, aggregate, 0, 0),
        );
        const statusMessage = createModelAgentStatusMessage(run.conversationId, status);
        const canonical = projectToolMessages([
          ...projected,
          ...(statusMessage ? [statusMessage] : []),
          ...preparedContext.transient,
        ]);
        const currentMessageId = aggregate.messages.findLast(
          (message) => message.role === "user",
        )?.id;
        const request = this.options.prepareModelMessages
          ? await this.options.prepareModelMessages(canonical, {
              profile,
              sessionId: run.conversationId,
              signal: AbortSignal.timeout(10000),
              estimateOnly: true,
              ...(currentMessageId ? { currentMessageId } : {}),
              ...(aggregate.conversation.reasoningEffort === undefined
                ? {}
                : { reasoningEffort: aggregate.conversation.reasoningEffort }),
            })
          : canonical;
        usageContext = {
          tokens: Math.ceil(
            estimateModelRequestTokens({ messages: request, tools: preparedContext.tools }) *
              resolveConversationContextCalibrationFactor(aggregate.conversation, profile),
          ),
          estimated: true,
          contextWindow,
        };
      } catch {
        usageContext = undefined;
      }
    }
    return {
      run,
      conversation: aggregate.conversation,
      messages: aggregate.messages,
      ...(usageContext ? { usageContext } : {}),
    };
  }

  private async listConversationRuns(conversationId: Conversation["id"]): Promise<AgentRun[]> {
    if (typeof this.options.supervisor.listRunsByConversation === "function") {
      return this.options.supervisor.listRunsByConversation(conversationId);
    }
    return (await this.options.supervisor.listRuns()).filter(
      (run) => run.conversationId === conversationId,
    );
  }

  private async resolveCanonicalRunForConversation(
    conversationId: Conversation["id"],
    hintRun?: AgentRun,
  ): Promise<AgentRun | undefined> {
    const conversation = await this.options.database.conversations.get(conversationId);
    const pointerRunId = conversation?.currentRunId;
    if (pointerRunId) {
      const pointerRun =
        hintRun?.id === pointerRunId ? hintRun : await this.options.supervisor.getRun(pointerRunId);
      if (pointerRun && pointerRun.conversationId === conversationId) {
        if (!hintRun || shouldPreferConversationRun(pointerRun, hintRun)) {
          return pointerRun;
        }
        return hintRun;
      }
    }
    const conversationRuns = await this.listConversationRuns(conversationId);
    return pickCanonicalConversationRun(conversationRuns, conversationId) ?? hintRun;
  }

  /**
   * Resolves a potentially stale `runId` (for example from tab storage or a previous
   * interrupt/continue cycle) to the conversation's canonical latest run snapshot.
   * Uses `Conversation.currentRunId` for O(1) resolution when available.
   */
  async getCanonicalSnapshot(
    runId: AgentRun["id"],
    includeUsageContext = false,
    contextOnly = false,
  ): Promise<AgentSessionSnapshot | undefined> {
    const run = await this.options.supervisor.getRun(runId);
    if (!run) return undefined;
    const canonical =
      (await this.resolveCanonicalRunForConversation(run.conversationId, run)) ?? run;
    if (canonical.id !== run.id && shouldPreferConversationRun(canonical, run)) {
      const upgraded = await this.getSnapshot(canonical.id, includeUsageContext, contextOnly);
      if (upgraded) return upgraded;
    }
    return this.getSnapshot(runId, includeUsageContext, contextOnly);
  }

  async buildConversationRequestPreview(conversationIdInput: string): Promise<{
    conversationId: Conversation["id"];
    runId?: AgentRun["id"];
    title: string;
    model: string;
    providerKind: string;
    body: Record<string, unknown>;
    messageCount: number;
  }> {
    const conversationId = ConversationIdSchema.parse(conversationIdInput);
    const aggregate = await this.conversations.loadActiveWindow(conversationId);
    if (!aggregate) throw domainError("NOT_FOUND", "当前会话不存在");
    const runs = await this.options.database.runs
      .where("conversationId")
      .equals(conversationId)
      .toArray();
    const latestRun = runs.sort((a, b) => b.updatedAt - a.updatedAt)[0];
    const profile = ProviderProfileSchema.parse({
      ...(await this.options.loadProviderProfile(undefined, latestRun?.target?.url)),
      ...(aggregate.conversation.modelOverride
        ? { model: aggregate.conversation.modelOverride }
        : {}),
    });
    const contextWindow = resolveProviderContextWindow(profile);
    const previewSite = latestRun?.target?.url ?? "about:blank";
    const runtime = await this.options
      .loadRuntimeContext?.(previewSite, latestRun?.target, { estimateOnly: true })
      .catch(async () =>
        latestRun?.target
          ? await this.options
              .loadRuntimeContext?.(previewSite, undefined, { estimateOnly: true })
              .catch(() => undefined)
          : undefined,
      );
    const preparedContext = buildRuntimeModelContext(
      aggregate.conversation,
      aggregate.messages,
      latestRun?.researchMode === true,
      this.options.tools,
      runtime,
      this.now(),
      latestRun?.contextScope !== "unbound" &&
        Boolean(latestRun?.target?.documentId || latestRun?.target?.url),
      latestRun?.target?.url,
    );
    const projected = projectModelContext(preparedContext.messages, {
      contextWindow,
      completeHistory: true,
      calibrationFactor: resolveConversationContextCalibrationFactor(
        aggregate.conversation,
        profile,
      ),
      outputReserveTokens: resolveProviderMaxOutputTokens(contextWindow, profile.maxOutputTokens),
    });
    const status = latestRun
      ? buildAgentStatusSnapshot(await this.projectAgentStatus(latestRun, aggregate, 0, 0))
      : undefined;
    const statusMessage =
      status && Object.keys(status).length > 0
        ? createModelAgentStatusMessage(conversationId, status)
        : undefined;
    const canonical = projectToolMessages([
      ...projected,
      ...(statusMessage ? [statusMessage] : []),
      ...preparedContext.transient,
    ]);
    const currentMessageId = aggregate.messages.findLast((message) => message.role === "user")?.id;
    const preparedMessages = this.options.prepareModelMessages
      ? await this.options.prepareModelMessages(canonical, {
          profile,
          sessionId: conversationId,
          signal: AbortSignal.timeout(10_000),
          estimateOnly: true,
          ...(currentMessageId ? { currentMessageId } : {}),
          ...(aggregate.conversation.reasoningEffort === undefined
            ? {}
            : { reasoningEffort: aggregate.conversation.reasoningEffort }),
        })
      : canonical;
    const maxOutputTokens = resolveProviderMaxOutputTokens(contextWindow, profile.maxOutputTokens);
    const modelRequest = {
      messages: preparedMessages,
      tools: preparedContext.tools,
      maxOutputTokens,
      ...(profile.kind === "openai-responses" ? { sessionId: conversationId } : {}),
    };
    const body =
      profile.kind === "openai-responses"
        ? buildOpenAiResponsesRequestBody(profile.model, modelRequest)
        : buildOpenAiRequestBody(profile, modelRequest);
    const messageCount = Array.isArray(body.messages)
      ? body.messages.length
      : Array.isArray(body.input)
        ? body.input.length + (typeof body.instructions === "string" && body.instructions ? 1 : 0)
        : 0;
    return {
      conversationId,
      ...(latestRun ? { runId: latestRun.id } : {}),
      title: aggregate.conversation.title,
      model: profile.model,
      providerKind: profile.kind,
      body,
      messageCount,
    };
  }

  async startTrajectoryRecording(runId: AgentRun["id"]): Promise<boolean> {
    if (!this.active.has(runId) || this.options.isTrajectoryRecording?.(runId)) return false;
    if (!this.options.onRunStarted) return false;
    const snapshot = await this.getSnapshot(runId);
    if (
      !snapshot ||
      terminalStatuses.has(snapshot.run.status) ||
      snapshot.run.status === "created"
    ) {
      return false;
    }
    try {
      return this.options.onRunStarted(snapshot, "continue", true) !== false;
    } catch {
      return false;
    }
  }

  async setMessageCollapsed(
    runId: AgentRun["id"],
    messageId: CanonicalMessage["id"],
    collapsed: boolean,
  ): Promise<AgentSessionSnapshot> {
    const snapshot = await this.requireSnapshot(runId);
    if (snapshot.messages.every((message) => message.id !== messageId)) {
      throw domainError("NOT_FOUND", "Message not found in this conversation");
    }
    await this.conversations.setMessageCollapsed(messageId, collapsed);
    return this.requireSnapshot(runId);
  }

  async dismissNoticeMessage(
    runId: AgentRun["id"],
    messageId: CanonicalMessage["id"],
  ): Promise<AgentSessionSnapshot> {
    const snapshot = await this.requireSnapshot(runId);
    return this.conversationLease.run(snapshot.conversation.id, async () => {
      const current = await this.requireSnapshot(runId);
      const target = current.messages.find((message) => message.id === messageId);
      if (!target) {
        return current;
      }
      if (
        target.kind !== "notice" ||
        target.userInput !== undefined ||
        target.contextSummary !== undefined
      ) {
        throw domainError("INVALID_MESSAGE", "Only notice messages can be dismissed");
      }
      await this.conversations.dismissNoticeMessage(current.conversation.id, messageId);
      return this.requireSnapshot(runId);
    });
  }

  async findLatestForTab(tabId: number): Promise<AgentSessionSnapshot | undefined> {
    // The public conversation list hides ephemeral background-tab transcripts,
    // but the owning tab still needs to reopen its live child run after a
    // navigation or reload. Choose the run from metadata only: materializing a
    // snapshot for every run on the tab made each tab switch, and every tab
    // load, pay for that tab's whole history. One snapshot is enough.
    const tabRuns = (await this.options.supervisor.listRuns()).filter(
      (run) => run.target?.tabId === tabId,
    );
    const runs = [...selectCanonicalRunsByConversation(tabRuns).values()];
    const activeRun = runs.find((run) => !terminalStatuses.has(run.status));
    const ordered = activeRun
      ? [activeRun, ...runs.filter((run) => run.id !== activeRun.id)]
      : runs;
    for (const candidate of ordered) {
      const snapshot = await this.getSnapshot(candidate.id).catch(() => undefined);
      if (snapshot) return snapshot;
    }
    return undefined;
  }

  async compact(
    runId: AgentRun["id"],
    modeOrSignal: "normal" | "super" | AbortSignal = "normal",
    signal?: AbortSignal,
  ): Promise<AgentSessionSnapshot> {
    return this.compaction.compact(runId, modeOrSignal, signal);
  }

  async requestCompaction(
    runId: AgentRun["id"],
    mode: "normal" | "super" = "normal",
  ): Promise<{ throughMessageId: MessageId }> {
    return this.compaction.requestCompaction(runId, mode);
  }

  private isCompactedThrough(
    snapshot: AgentSessionSnapshot,
    throughMessageId: MessageId,
    mode: "normal" | "super" = "normal",
    maxSummaryTokens?: number,
  ): boolean {
    return this.compaction.isCompactedThrough(snapshot, throughMessageId, mode, maxSummaryTokens);
  }

  async waitForIdle(runId: AgentRun["id"]): Promise<void> {
    await this.settling.get(runId);
  }

  async listQueuedInstructions(runId: AgentRun["id"]): Promise<QueuedInstruction[]> {
    const run = await this.options.supervisor.getRun(runId);
    if (!run) throw domainError("NOT_FOUND", "Run not found");
    return this.queue.listPending(run.conversationId);
  }

  async enqueueInstruction(
    runId: AgentRun["id"],
    content: string,
    researchMode?: boolean,
    artifactIds: readonly ArtifactId[] = [],
  ): Promise<QueuedInstruction> {
    const snapshot = await this.requireSnapshot(runId);
    if (!this.active.has(runId)) {
      throw domainError("INVALID_CONFIGURATION", "Instructions can only queue for an active run");
    }
    return this.queue.enqueue(snapshot.conversation.id, content, researchMode, artifactIds);
  }

  async enqueueRuntimeInstruction(
    runId: AgentRun["id"],
    content: string,
    runtimeTaskId: string,
    scheduledAt: number,
  ): Promise<boolean> {
    const snapshot = await this.requireSnapshot(runId);
    if (!this.active.has(runId)) {
      throw domainError("INVALID_CONFIGURATION", "Instructions can only queue for an active run");
    }
    return this.queue.enqueueRuntimeOccurrence(
      snapshot.conversation.id,
      content,
      runtimeTaskId,
      scheduledAt,
    );
  }

  async updateQueuedInstruction(
    runId: AgentRun["id"],
    instructionId: QueuedInstructionId,
    content: string,
    researchMode?: boolean,
  ): Promise<QueuedInstruction> {
    const current = await this.requireQueuedInstruction(runId, instructionId);
    return this.queue.update(current.id, content, researchMode);
  }

  async removeQueuedInstruction(
    runId: AgentRun["id"],
    instructionId: QueuedInstructionId,
  ): Promise<void> {
    const snapshot = await this.requireSnapshot(runId);
    const current = (await this.queue.listPending(snapshot.conversation.id)).find(
      ({ id }) => id === instructionId,
    );
    if (!current) return;
    await this.queue.remove(current.id);
  }

  async reorderQueuedInstructions(
    runId: AgentRun["id"],
    instructionIds: readonly QueuedInstructionId[],
  ): Promise<QueuedInstruction[]> {
    const snapshot = await this.requireSnapshot(runId);
    return this.queue.reorder(snapshot.conversation.id, instructionIds);
  }

  async steerQueuedInstruction(
    runId: AgentRun["id"],
    instructionId: QueuedInstructionId,
  ): Promise<void> {
    const active = this.active.get(runId);
    if (!active) throw domainError("NOT_FOUND", "The run is not active");
    const instruction = await this.requireQueuedInstruction(runId, instructionId);
    if (this.active.get(runId) !== active) {
      throw domainError("NOT_FOUND", "The run is no longer active");
    }
    this.recordTrajectory(runId, "user.steer_received", {
      instructionId,
      text: instruction.content,
      queued: true,
      ...(instruction.artifactIds.length === 0
        ? {}
        : { artifactCount: instruction.artifactIds.length }),
    });
    active.steering.push(instruction.content, undefined, instruction.artifactIds);
    active.autoSteeringJudge?.abort(
      new DOMException("User steering interrupted Auto Steering", "AbortError"),
    );
    await this.queue.remove(instruction.id);
  }

  async getPendingApproval(runId: AgentRun["id"]): Promise<ToolCall | undefined> {
    const run = await this.options.supervisor.getRun(runId);
    if (run?.status !== "paused" || run.activeToolCallId === undefined) return undefined;
    const call = await this.toolCalls.get(run.activeToolCallId);
    return call?.status === "planned" ? call : undefined;
  }

  async resolveApproval(
    runId: AgentRun["id"],
    decision: "approve" | "reject",
    selection?: ApprovalSelection,
  ): Promise<void> {
    if (this.manualLive.tryResolveLiveApproval(runId, decision, selection)) {
      return;
    }
    await this.waitForIdle(runId);
    if (this.stoppingRuns.has(runId)) {
      throw domainError("ABORTED", "任务正在停止，不能继续审批");
    }
    if (this.resolvingApprovals.has(runId)) {
      throw domainError("INVALID_CONFIGURATION", "This approval is already being resolved");
    }
    this.resolvingApprovals.add(runId);
    const approvalController = new AbortController();
    this.approvalExecutions.set(runId, approvalController);
    let approvalConversationId: ConversationId | undefined;
    let resumingApproval: ToolCall | undefined;
    try {
      const snapshot = await this.getSnapshot(runId);
      const pending = await this.getPendingApproval(runId);
      if (!snapshot || !pending) {
        throw domainError("NOT_FOUND", "No pending approval exists for this run");
      }
      if (selection && selection.callId !== pending.id)
        throw domainError("STALE_TARGET", "待审批调用已变化，请重新确认");
      if (selection?.conversationViewId && decision !== "approve")
        throw domainError("PERMISSION_DENIED", "仅明确批准可授予本会话许可");
      if (!(await this.durableConversationLease.acquire(snapshot.conversation.id, "running")))
        throw domainError("PERMISSION_DENIED", "当前会话已由其他执行器持有");
      approvalConversationId = snapshot.conversation.id;
      approvalController.signal.throwIfAborted();
      const context: DispatchContext = {
        signal: approvalController.signal,
        verifyLease: () => this.verifyOrRecoverConversationLease(snapshot.conversation.id),
        verifyWriteLease: () => this.durableConversationLease.verify(snapshot.conversation.id),
        mode: snapshot.run.mode,
        site: snapshot.run.target?.url ?? "about:blank",
        ...(snapshot.conversation.siteOrigin === undefined
          ? {}
          : { workspaceOrigin: snapshot.conversation.siteOrigin }),
        source: snapshot.run.source ?? "user",
        surface: "agent",
        conversationId: snapshot.run.conversationId,
        fileReadBudgetState: createToolFileReadBudgetState(),
        ...(snapshot.run.researchMode === undefined
          ? {}
          : { researchMode: snapshot.run.researchMode }),
        ...(() => {
          const taskCycleId = currentTaskCycleId(snapshot.messages);
          return taskCycleId === undefined ? {} : { taskCycleId };
        })(),
        ...(snapshot.run.target === undefined ? {} : { target: snapshot.run.target }),
        ...(pending.approvalContext === undefined
          ? {}
          : { approvalContext: pending.approvalContext }),
      };
      let call = pending;
      let preflightFailure: Extract<DispatchResult, { ok: false }> | undefined;
      if (decision === "approve") {
        if (!this.options.authorizeTool) {
          throw domainError("INVALID_CONFIGURATION", "Tool authorization is unavailable");
        }
        const executionPending = await this.withEffectiveCapability(
          (await this.options.toolCallProtection?.restore(pending)) ?? pending,
          context,
        );
        const invalid = await this.options.preflightTool?.(executionPending, context);
        if (invalid && !invalid.ok) preflightFailure = invalid;
        if (!preflightFailure) {
          const occupied = await this.checkTabOccupancyForTool(
            executionPending,
            snapshot.run,
            context,
          );
          if (occupied && !occupied.ok) preflightFailure = occupied;
        }
        if (!preflightFailure) {
          approvalController.signal.throwIfAborted();
          const authorized = await this.options.authorizeTool(pending, context);
          call = ToolCallSchema.parse({
            ...authorized,
            ...(executionPending.effectiveCapability === undefined
              ? {}
              : { effectiveCapability: executionPending.effectiveCapability }),
          });
          if (call.id !== pending.id || call.runId !== pending.runId || !call.approvalGrantId) {
            throw domainError("INVALID_MESSAGE", "Tool authorization changed the pending call");
          }
          if (selection?.conversationViewId) {
            if (!this.options.rememberToolApproval)
              throw domainError("INVALID_CONFIGURATION", "本会话审批不可用");
            const verifyApproval = await this.options.rememberToolApproval(
              call,
              context,
              selection.conversationViewId,
            );
            const verifyLease = context.verifyLease;
            context.verifyLease = async () =>
              Boolean(await verifyLease?.()) && (await verifyApproval());
          }
          approvalController.signal.throwIfAborted();
          await this.toolCalls.save(call);
        }
      }
      // Both transitions below may lose a race against a concurrent stop. The call cannot have
      // run yet, so keep it identified until the approval has been recorded as planned.
      resumingApproval = call;
      await this.options.supervisor.transition(runId, "resumed", {
        approval: decision,
        toolCallId: call.id,
      });
      await this.options.supervisor.transitionWith(
        runId,
        "tool_planned",
        { toolCallId: call.id, approval: decision },
        (next) => addActiveToolCall(next, call.id),
      );
      resumingApproval = undefined;
      let result: DispatchResult;
      let executionCall = call;
      if (preflightFailure) {
        result = preflightFailure;
        try {
          this.options.onTrajectoryEvent?.(runId, "tool.call", {
            callId: call.id,
            name: call.name,
            arguments: projectExtensionCallArguments(call.name, call.arguments) ?? call.arguments,
            status: call.status,
          });
          this.options.onTrajectoryEvent?.(runId, "tool.result", {
            callId: call.id,
            name: call.name,
            result,
          });
        } catch {
          // Trajectory recording is best-effort.
        }
      } else if (decision === "reject") {
        await this.options.onToolApprovalRejected?.(pending);
        const feedback = selection?.feedback?.trim();
        result = {
          ok: false,
          error: domainError(
            "APPROVAL_REQUIRED",
            feedback
              ? `用户希望先微调再确认，未执行本次保存。用户微调意见：${feedback}。请严格按用户意见修改方案后重新调用 ${pending.name} 提交确认，不要直接放弃。`
              : "用户拒绝了此工具调用。原因：用户拒绝执行该操作。不要重试，也不要用其他工具或方式绕过；向用户说明该操作未执行并结束本轮。",
          ),
        };
      } else {
        approvalController.signal.throwIfAborted();
        await this.toolCalls.save(
          ToolCallSchema.parse({ ...call, status: "dispatched", updatedAt: this.now() }),
        );
        approvalController.signal.throwIfAborted();
        const dispatchedRun = await this.options.supervisor.transition(runId, "tool_dispatched", {
          toolCallId: call.id,
          approved: true,
        });
        const dispatchStartedAt = this.now();
        try {
          executionCall = (await this.options.toolCallProtection?.restore(call)) ?? call;
          approvalController.signal.throwIfAborted();
          const executionContext: DispatchContext = {
            ...context,
            mode: dispatchedRun.mode,
            site: dispatchedRun.target?.url ?? "about:blank",
            conversationId: dispatchedRun.conversationId,
            ...(dispatchedRun.target === undefined ? {} : { target: dispatchedRun.target }),
            ...(executionCall.approvalContext === undefined
              ? {}
              : { approvalContext: executionCall.approvalContext }),
          };
          const occupied = await this.checkTabOccupancyForTool(
            executionCall,
            dispatchedRun,
            executionContext,
          );
          result = occupied ?? (await this.options.dispatchTool(executionCall, executionContext));
        } catch (error) {
          await this.finalizeUncertainToolFailure(
            snapshot,
            executionCall,
            error,
            Math.max(0, this.now() - dispatchStartedAt),
          );
          throw error;
        }
        result = { ...result, durationMs: Math.max(0, this.now() - dispatchStartedAt) };
        const serverShellApproval =
          !result.ok && result.error.code === "APPROVAL_REQUIRED"
            ? result.error.details?.serverShellApproval
            : undefined;
        const parsedServerShellApproval = ToolApprovalContextSchema.safeParse(serverShellApproval);
        if (
          parsedServerShellApproval.success &&
          parsedServerShellApproval.data.kind === "server_shell"
        ) {
          await this.toolCalls.save(
            ToolCallSchema.parse({
              ...executionCall,
              approvalContext: parsedServerShellApproval.data,
              status: "planned",
              updatedAt: this.now(),
            }),
          );
          await this.options.supervisor.transition(runId, "paused", {
            reason: "server-approval-required",
            toolCallId: executionCall.id,
          });
          return;
        }
      }
      if (approvalController.signal.aborted) {
        const protectedCall =
          (await this.options.toolCallProtection?.protect(executionCall)) ?? executionCall;
        await this.toolCalls.save(
          ToolCallSchema.parse({ ...protectedCall, status: "uncertain", updatedAt: this.now() }),
        );
        return;
      }
      const provider = await this.providerFor(snapshot.run);
      const stopAfterRejectedAnnotation =
        decision === "reject" && pending.name === "manage_annotations";
      await this.commitRecoveredTool(snapshot, provider, executionCall, result, false);
      if (stopAfterRejectedAnnotation) {
        await this.stop(runId, { kind: "programmatic", code: "ANNOTATION_APPROVAL_REJECTED" });
      }
      await this.durableConversationLease.release(snapshot.conversation.id);
      approvalConversationId = undefined;
      const committed = await this.requireSnapshot(runId);
      if (!terminalStatuses.has(committed.run.status) && !approvalController.signal.aborted)
        this.launch(committed, provider, "continue");
    } catch (error) {
      if (approvalController.signal.aborted) {
        if (error === approvalController.signal.reason) return;
        // A stop that lands between the abort check and `resumed` makes that single transition
        // illegal. The call never ran, so record it as uncertain and stay quiet for the user.
        if (
          resumingApproval &&
          error instanceof RunTransitionError &&
          (await this.options.supervisor.getRun(runId))?.status === "aborted"
        ) {
          await this.toolCalls
            .save(
              ToolCallSchema.parse({
                ...resumingApproval,
                status: "uncertain",
                updatedAt: this.now(),
              }),
            )
            .catch(() => undefined);
          return;
        }
      }
      throw error;
    } finally {
      this.approvalExecutions.delete(runId);
      if (approvalConversationId !== undefined)
        await this.durableConversationLease.release(approvalConversationId).catch(() => false);
      this.resolvingApprovals.delete(runId);
    }
  }

  async recover(): Promise<void> {
    return this.recovery.recover();
  }

  async recoveryPending(runId: AgentRun["id"]): Promise<boolean> {
    return this.recovery.recoveryPending(runId);
  }

  async resolveRecovery(
    runId: AgentRun["id"],
    decision: "resume" | "discard",
  ): Promise<AgentSessionSnapshot> {
    return this.recovery.resolveRecovery(runId, decision);
  }

  async recoverRun(runId: AgentRun["id"]): Promise<void> {
    return this.recovery.recoverRun(runId);
  }

  steer(runId: AgentRun["id"], message: string, artifactIds: readonly ArtifactId[] = []): void {
    const active = this.active.get(runId);
    if (!active) throw domainError("NOT_FOUND", "The run is not active");
    this.recordTrajectory(runId, "user.steer_received", {
      text: message,
      queued: false,
      ...(artifactIds.length === 0 ? {} : { artifactCount: artifactIds.length }),
    });
    active.steering.push(message, undefined, artifactIds);
    active.autoSteeringJudge?.abort(
      new DOMException("User steering interrupted Auto Steering", "AbortError"),
    );
  }

  interruptForSteering(runId: AgentRun["id"]): boolean {
    const active = this.active.get(runId);
    if (!active) return false;
    active.autoSteeringJudge?.abort(
      new DOMException("User steering interrupted Auto Steering", "AbortError"),
    );
    return active.steering.requestInterrupt();
  }

  async stop(runId: AgentRun["id"], requestInput: AgentStopRequest): Promise<void> {
    if (this.manualLive.hasControllerForRun(runId)) {
      await this.stopManualLive("user_stopped");
      return;
    }
    const existing = this.stoppingRuns.get(runId);
    if (existing) return existing;
    const operation = this.stopOnce(runId, requestInput);
    this.stoppingRuns.set(runId, operation);
    try {
      await operation;
    } finally {
      this.stoppingRuns.delete(runId);
    }
  }

  /**
   * Gracefully stops any non-terminal runs bound to a tab that was just closed so they never
   * remain stuck as orphaned "running" zombie tasks in storage or the Side Panel.
   * Uses `kind: "programmatic"` so the conversation is not user-frozen if reopened later.
   */
  async handleTabClosed(tabId: number): Promise<void> {
    const activeLiveRunId = this.manualLive.handleTabClosed(tabId);
    const runs = await this.options.supervisor.listRuns();
    const orphaned = runs.filter(
      (run) =>
        run.target?.tabId === tabId &&
        run.id !== activeLiveRunId &&
        !terminalStatuses.has(run.status),
    );
    await Promise.all(
      orphaned.map((run) =>
        this.stop(run.id, { kind: "programmatic", code: "TAB_CLOSED" }).catch(() => undefined),
      ),
    );
  }

  private async stopOnce(runId: AgentRun["id"], requestInput: AgentStopRequest): Promise<void> {
    const request = AgentStopRequestSchema.parse(requestInput);
    this.approvalExecutions
      .get(runId)
      ?.abort(new DOMException("审批后的工具执行已停止", "AbortError"));
    const active = this.active.get(runId);
    if (!active && !this.approvalExecutions.has(runId)) {
      const snapshot = await this.requireSnapshot(runId);
      const pending = snapshot.messages.find(
        (m) => m.userInput && ["pending", "filling"].includes(m.userInput.status),
      );
      if (pending?.userInput && (snapshot.run.target || snapshot.run.contextScope === "unbound")) {
        await this.respondToUserInput(
          runId,
          pending.id,
          pending.userInput.revision,
          { type: "cancel" },
          snapshot.run.target,
        );
        if (request.kind === "user")
          await this.automation.freeze(snapshot.conversation.id, request.code);
        return;
      }
      // Nothing is pending on this runId, so check whether a newer non-terminal run exists in
      // the same conversation (for example when the UI still held a superseded runId after an
      // interrupt/continue cycle). If so, stop that canonical run instead of silently no-oping.
      if (terminalStatuses.has(snapshot.run.status)) {
        const canonical = await this.resolveCanonicalRunForConversation(
          snapshot.conversation.id,
          snapshot.run,
        );
        if (canonical && canonical.id !== runId && !terminalStatuses.has(canonical.status)) {
          await this.stop(canonical.id, request);
        }
        return;
      }
      // A service worker restart also loses the active controller. The persisted non-terminal
      // run remains authoritative: stop it durably even before recovery can launch an executor.
    }
    // The stop is written first so the model stream is cut only after the frozen state and the
    // `aborted` event are durable. The abort itself lives in `finally`: a stop must never leave
    // the stream running because the bookkeeping lost a race.
    const recorded = await this.options.supervisor.getRun(runId);
    if (!recorded) throw domainError("NOT_FOUND", "The run is not available");
    this.recordTrajectory(runId, "user.stop_requested", {
      kind: request.kind,
      code: request.code,
      requestedAt: this.now(),
    });
    let settled: AgentRun | undefined;
    let aborted = false;
    try {
      await this.options.database.transaction(
        "rw",
        [
          this.options.database.conversationAutomationStates,
          this.options.database.runs,
          this.options.database.runEvents,
          this.options.database.conversations,
          this.options.database.messages,
        ],
        async () => {
          // Re-read under the same transaction: the run may have completed between the read
          // above and this write, and `completed → aborted` is not a legal transition.
          const run = await this.options.supervisor.getRun(runId);
          if (!run) throw domainError("NOT_FOUND", "The run is not available");
          settled = run;
          // A finished run is a no-op success: the user asked to stop and nothing is running.
          // This must come before every write, including the automation freeze, or a stop that
          // raced the run's own completion would still freeze the conversation.
          if (terminalStatuses.has(run.status)) return;
          if (request.kind === "user") {
            await this.automation.freeze(run.conversationId, request.code);
          }
          await this.options.supervisor.setActivity(runId, "stopping", "正在结束当前任务");
          await this.options.supervisor.transition(runId, "aborted", request);
          aborted = true;
          const storedConv = await this.options.database.conversations.get(run.conversationId);
          if (storedConv) {
            const conv = ConversationSchema.parse(storedConv);
            const expiredRows: StoredMessageRecord[] = [];
            const pending = (await this.options.database.messages
              .where("[conversationId+userInput.status]")
              .anyOf([
                [run.conversationId, "pending"],
                [run.conversationId, "filling"],
              ])
              .toArray()) as StoredMessageRecord[];
            for (const row of pending) {
              if (!conv.messageIds.includes(row.id)) continue;
              if (
                row.userInput &&
                ["pending", "filling"].includes(row.userInput.status) &&
                !row.userInput.resumedRunId
              ) {
                const canonical = parseStoredCanonicalMessage(row);
                const expired = CanonicalMessageSchema.parse({
                  ...canonical,
                  userInput: {
                    ...row.userInput,
                    status: "expired",
                    revision: row.userInput.revision + 1,
                  },
                });
                expiredRows.push({
                  ...expired,
                  ...(row.seq === undefined ? {} : { seq: row.seq }),
                  ...(row._v === undefined ? {} : { _v: row._v }),
                  ...(row._contentBlob === undefined
                    ? {}
                    : { content: row.content, _contentBlob: row._contentBlob }),
                  ...(row._toolResultBlob === undefined || expired.toolResult === undefined
                    ? {}
                    : {
                        toolResult: {
                          ...expired.toolResult,
                          result: row.toolResult?.result ?? expired.toolResult.result,
                        },
                        _toolResultBlob: row._toolResultBlob,
                      }),
                });
              }
            }
            if (expiredRows.length > 0) {
              await this.options.database.messages.bulkPut(expiredRows);
              await this.options.database.conversations.put(
                ConversationSchema.parse({
                  ...conv,
                  revision: conv.revision + 1,
                  updatedAt: this.now(),
                }),
              );
            }
          }
        },
      );
    } catch (error) {
      // The run can still finish while this write waits for the database. An explicit stop
      // must never surface as a request failure, and a run that ended on its own keeps its
      // own outcome.
      if (!(error instanceof RunTransitionError)) throw error;
      const current = await this.options.supervisor.getRun(runId);
      if (!current || !terminalStatuses.has(current.status)) throw error;
    } finally {
      active?.controller.abort(new DOMException(request.code, "AbortError"));
    }
    let settledInTime = !active;
    if (active) {
      const STOP_SETTLE_GRACE_MS = 2_500;
      let graceTimer: ReturnType<typeof setTimeout> | undefined;
      try {
        settledInTime = await Promise.race([
          active.promise.then(
            () => true,
            () => true,
          ),
          new Promise<boolean>((resolve) => {
            graceTimer = setTimeout(() => resolve(false), STOP_SETTLE_GRACE_MS);
          }),
        ]);
      } finally {
        if (graceTimer !== undefined) clearTimeout(graceTimer);
      }
      if (!settledInTime && this.active.get(runId) === active) {
        this.active.delete(runId);
      }
    }
    // Only a run this call actually aborted has interrupted calls to settle.
    if (aborted && settled) {
      await this.settleInterruptedToolCalls(settled).catch((error: unknown) => {
        this.recordTrajectory(runId, "tool.settle_failed", {
          message: sanitizeTaskErrorMessage(error, "停止后的工具轨迹未能收口"),
        });
      });
    }
    if (!active || !settledInTime) await this.notifyRunTerminal(runId);
  }

  /**
   * Mirrors the tool-side effect of a stop: an aborted run never resumes, so a call left in a
   * non-terminal status would otherwise report an unfinished step forever. The tool may or may
   * not have run, so the honest terminal state is `uncertain`. The message that carries the
   * trace also receives the `aborted` outcome an approval pause never wrote, so the trace can
   * render the step instead of waiting on a run that will not continue.
   */
  private async settleInterruptedToolCalls(run: AgentRun): Promise<void> {
    const stored = (await this.options.database.toolCalls
      .where("runId")
      .equals(run.id)
      .toArray()) as StoredToolCallRecord[];
    const interrupted = stored
      .map((call) => ToolCallSchema.parse(stripToolCallStorageFields(call)))
      .filter((call) => interruptedToolCallStatuses.has(call.status));
    if (interrupted.length === 0) return;
    const keys = new Set(interrupted.map((call) => call.idempotencyKey));
    const updatedAt = this.now();
    await this.options.database.transaction(
      "rw",
      [
        this.options.database.toolCalls,
        this.options.database.conversations,
        this.options.database.messages,
      ],
      async () => {
        for (const { id } of interrupted) {
          // Re-read inside the transaction: a dispatch that finished between the read above and
          // this write must keep its real outcome instead of being reported as unverified.
          const current = (await this.options.database.toolCalls.get(id)) as
            | StoredToolCallRecord
            | undefined;
          if (!current) continue;
          const call = ToolCallSchema.parse(stripToolCallStorageFields(current));
          if (!interruptedToolCallStatuses.has(call.status)) continue;
          const uncertain = ToolCallSchema.parse({ ...call, status: "uncertain", updatedAt });
          await this.options.database.toolCalls.put({
            ...uncertain,
            ...(current._v === undefined ? {} : { _v: current._v }),
            ...(current._observationBlob === undefined
              ? {}
              : {
                  observation: current.observation,
                  _observationBlob: current._observationBlob,
                }),
          } as StoredToolCallRecord);
        }
        const storedConv = await this.options.database.conversations.get(run.conversationId);
        if (!storedConv) return;
        const conv = ConversationSchema.parse(storedConv);
        const remainingKeys = new Set(keys);
        const updatedRows: StoredMessageRecord[] = [];
        const chunkSize = 32;
        for (
          let end = conv.messageIds.length;
          end > 0 && remainingKeys.size > 0;
          end -= chunkSize
        ) {
          const start = Math.max(0, end - chunkSize);
          const slice = (await this.options.database.messages.bulkGet(
            conv.messageIds.slice(start, end),
          )) as Array<StoredMessageRecord | undefined>;
          for (let idx = slice.length - 1; idx >= 0 && remainingKeys.size > 0; idx -= 1) {
            const row = slice[idx];
            if (!row || row.role !== "assistant" || !row.toolCalls?.length) continue;
            const matched = row.toolCalls.filter((call) => remainingKeys.has(call.id));
            if (matched.length === 0) continue;
            for (const call of matched) remainingKeys.delete(call.id);
            if (row.runOutcome !== undefined) continue;
            const canonical = parseStoredCanonicalMessage(row);
            const settledMsg = CanonicalMessageSchema.parse({
              ...canonical,
              runOutcome: "aborted",
              updatedAt,
            });
            updatedRows.push({
              ...settledMsg,
              ...(row.seq === undefined ? {} : { seq: row.seq }),
              ...(row._v === undefined ? {} : { _v: row._v }),
              ...(row._contentBlob === undefined
                ? {}
                : { content: row.content, _contentBlob: row._contentBlob }),
              ...(row._toolResultBlob === undefined || settledMsg.toolResult === undefined
                ? {}
                : {
                    toolResult: {
                      ...settledMsg.toolResult,
                      result: row.toolResult?.result ?? settledMsg.toolResult.result,
                    },
                    _toolResultBlob: row._toolResultBlob,
                  }),
            });
          }
        }
        if (updatedRows.length === 0) return;
        await this.options.database.messages.bulkPut(updatedRows);
        await this.options.database.conversations.put(
          ConversationSchema.parse({
            ...conv,
            revision: conv.revision + 1,
            updatedAt,
          }),
        );
      },
    );
  }

  async resumeAutomation(conversationId: Conversation["id"]): Promise<void> {
    await this.conversationLease.run(conversationId, () => this.automation.clear(conversationId));
  }

  async runQueuedInstruction(
    runId: AgentRun["id"],
    targetInput: PageTarget | undefined,
    options: { manual?: boolean; allowRetarget?: boolean; unbound?: boolean } = {},
  ): Promise<AgentSessionSnapshot> {
    const snapshot = await this.requireSnapshot(runId);
    this.assertNoActiveManualLive(
      snapshot.conversation.id,
      targetInput?.tabId ?? snapshot.run.target?.tabId,
    );
    const manualRestart =
      options.manual === true && ["failed", "aborted"].includes(snapshot.run.status);
    if (snapshot.run.status !== "completed" && !manualRestart) {
      throw domainError("INVALID_CONFIGURATION", "Queued work requires a completed run");
    }
    const target = targetInput === undefined ? undefined : PageTargetSchema.parse(targetInput);
    if (
      !options.allowRetarget &&
      !options.unbound &&
      snapshot.run.target !== undefined &&
      target?.tabId !== snapshot.run.target.tabId
    ) {
      throw domainError("PERMISSION_DENIED", "Queued work belongs to another tab");
    }
    await this.resumeAutomation(snapshot.conversation.id);
    const continued = await this.continueQueuedInstruction(runId, {
      manual: options.manual === true,
      ...(target === undefined ? {} : { target }),
      ...(options.unbound === true ? { unbound: true } : {}),
      waitForCompletion: false,
    });
    if (!continued) throw domainError("NOT_FOUND", "No queued instruction is ready");
    return continued;
  }

  private launch(
    snapshot: AgentSessionSnapshot,
    provider: ModelProvider,
    mode: "start" | "recover" | "continue",
    initialSteering?: AutoSteeringContinuation,
    transientMessages: CanonicalMessage[] = [],
    conversationLeaseAcquired = false,
    timeBudgetMs?: number,
  ): void {
    if (this.active.has(snapshot.run.id)) return;
    try {
      this.options.onRunStarted?.(snapshot, mode);
    } catch {
      // Trajectory setup is best-effort and cannot prevent an Agent run.
    }
    const controller = new AbortController();
    const steering = new SteeringQueue();
    if (initialSteering) {
      steering.push(initialSteering.instruction, autoSteeringPromptEnvelope(initialSteering));
    }
    const active: ActiveRun = {
      conversationId: snapshot.conversation.id,
      ...(snapshot.run.target?.tabId === undefined ? {} : { tabId: snapshot.run.target.tabId }),
      controller,
      steering,
      transientMessages,
      ...(timeBudgetMs === undefined ? {} : { timeBudgetMs }),
      promise: Promise.resolve(),
    };
    this.active.set(snapshot.run.id, active);
    const boundTabId = snapshot.run.target?.tabId;
    this.setTabAutoDiscardable(boundTabId, false);
    active.promise = Promise.resolve()
      .then(() => this.execute(snapshot, provider, active, mode, conversationLeaseAcquired))
      .finally(async () => {
        try {
          if (this.active.get(snapshot.run.id) === active) this.active.delete(snapshot.run.id);
          this.releaseTabWriteOwnership(snapshot.run.id);
          const terminal = await this.options.supervisor.getRun(snapshot.run.id);
          const releaseTabId = terminal?.target?.tabId ?? boundTabId;
          if (
            releaseTabId !== undefined &&
            !(await this.findActiveRunOnTab(releaseTabId, snapshot.conversation.id))
          ) {
            this.setTabAutoDiscardable(releaseTabId, true);
          }
          if (terminal) {
            // Clean up any legacy ownerRunId claim without ever resurrecting a committed prompt.
            await this.queue.finishClaimForRun(snapshot.run.id, true);
          }
          await this.runRequestedCompaction(snapshot.run.id);
          await this.continueQueuedInstruction(snapshot.run.id);
        } finally {
          if (this.settling.get(snapshot.run.id) === active.promise) {
            this.settling.delete(snapshot.run.id);
          }
        }
      });
    this.settling.set(snapshot.run.id, active.promise);
  }

  private recordTrajectory(runId: AgentRun["id"], type: string, data: unknown): void {
    try {
      this.options.onTrajectoryEvent?.(runId, type, data);
    } catch {
      // Trajectory recording must not change Agent behavior.
    }
  }

  private async createDraftRun(
    conversationId: Conversation["id"],
    target: PageTarget | undefined,
    now: number,
    source: AgentRun["source"] = "user",
    runId?: AgentRun["id"],
  ): Promise<AgentRun> {
    const settings = AgentBehaviorSettingsSchema.parse({
      ...defaultAgentSettings,
      ...(await this.options.loadAgentSettings?.()),
    });
    return this.options.supervisor.createRun(
      AgentRunSchema.parse({
        id: runId ?? RunIdSchema.parse(createId("run")),
        sessionId: SessionIdSchema.parse(createId("session")),
        conversationId,
        mode: settings.executionMode,
        source,
        status: "created",
        ...(target === undefined ? { contextScope: "unbound" as const } : { target }),
        revision: 0,
        eventSequence: 0,
        createdAt: now,
        updatedAt: now,
      }),
    );
  }

  private async assertAdmissionRevision(expected: Conversation): Promise<void> {
    const current = await this.options.database.conversations.get(expected.id);
    if (!current || current.revision !== expected.revision)
      throw domainError("REVISION_CONFLICT", "会话配置已变化，请重新发送指令");
  }

  private async requireSnapshot(runId: AgentRun["id"]): Promise<AgentSessionSnapshot> {
    const snapshot = await this.getSnapshot(runId);
    if (!snapshot) throw domainError("NOT_FOUND", "Run not found");
    return snapshot;
  }

  private async requireEditableSnapshot(runId: AgentRun["id"]): Promise<AgentSessionSnapshot> {
    const snapshot = await this.requireSnapshot(runId);
    if (this.compaction.isCompacting(snapshot.conversation.id)) {
      throw domainError("CONVERSATION_BUSY", "Conversation history is being compacted");
    }
    if (
      this.active.has(runId) ||
      (!terminalStatuses.has(snapshot.run.status) && snapshot.run.status !== "created")
    ) {
      throw domainError("INVALID_CONFIGURATION", "The active conversation cannot be changed");
    }
    return snapshot;
  }

  private cloneMessages(
    source: readonly CanonicalMessage[],
    conversationId: Conversation["id"],
    now: number,
  ): CanonicalMessage[] {
    return source.map((message, index) =>
      CanonicalMessageSchema.parse({
        ...message,
        id: MessageIdSchema.parse(createId("message")),
        conversationId,
        ...(message.userInput
          ? {
              userInput: {
                ...message.userInput,
                conversationId,
                status: "expired",
                revision: message.userInput.revision + 1,
              },
            }
          : {}),
        createdAt: now + index,
        updatedAt: now + index,
      }),
    );
  }

  private async execute(
    initial: AgentSessionSnapshot,
    provider: ModelProvider,
    active: ActiveRun,
    mode: "start" | "recover" | "continue",
    conversationLeaseAcquired = false,
  ): Promise<void> {
    const conversationId = initial.conversation.id;
    // Freeze access policy when the run starts. Configuration writes only
    // affect later runs and cannot self-escalate the current tool batch.
    // Product semantics (also in the user-facing docs): toggling full access while a run is
    // in flight does NOT change that run — it takes effect on the next run. That is deliberate
    // anti-self-escalation, not a missing refresh.
    const runSettings = AgentBehaviorSettingsSchema.parse({
      ...defaultAgentSettings,
      ...(await this.options.loadAgentSettings?.()),
    });
    const isRemoteFullAccess =
      initial.run.source === "server-remote" &&
      initial.run.mode === "autonomous" &&
      initial.run.fullAccessEnabled === true;
    const fullAccessEnabled =
      isRemoteFullAccess ||
      (initial.run.mode === "autonomous" &&
        (initial.conversation.executionMode === undefined ||
          initial.conversation.executionMode === "autonomous") &&
        (initial.run.fullAccessEnabled ?? runSettings.fullAccessEnabled) === true);
    const acquired =
      conversationLeaseAcquired ||
      (await this.durableConversationLease.acquire(conversationId, "running"));
    if (!acquired) {
      const leaseConflict = classifyConversationLeaseFailure(
        this.durableConversationLease.leaseFailure(conversationId),
      );
      if (mode === "start") {
        await this.options.supervisor.transition(initial.run.id, "failed", {
          leaseConflict,
        });
        await this.notifyRunTerminal(initial.run.id);
      }
      return;
    }

    let failureMessage: string | undefined;
    let run = initial.run;
    let conversation = initial.conversation;
    // The one conversation array for this run. It is replaced, never mutated in place:
    // saveMessage / tool-status updates / compaction / overflow recovery all run as async
    // closures over the same binding, and an in-place splice lets a later reader observe a
    // half-updated array if any of them ever interleaves. Rebinding keeps each writer atomic.
    let messages = [...initial.messages];
    const setMessages = (next: readonly CanonicalMessage[]) => {
      messages = [...next];
    };
    await this.conversationLease.run(conversationId, async () => {
      const storedHeader = await this.options.database.conversations.get(conversationId);
      if (!storedHeader) throw domainError("NOT_FOUND", "Run conversation is missing");
      const latestHeader = ConversationSchema.parse(storedHeader);
      if (latestHeader.revision !== conversation.revision) {
        const current = await this.conversations.loadActiveWindow(conversationId);
        if (!current) throw domainError("NOT_FOUND", "Run conversation is missing");
        conversation = current.conversation;
        setMessages(current.messages);
      } else {
        conversation = latestHeader;
      }
      if (conversation.sharedStoreDirectoryBaseline !== undefined) return;
      const siteOrigin = conversation.siteOrigin ?? conversationSiteOrigin(initial.run.target?.url);
      const sharedBaseline = await this.sharedStore.captureDirectoryBaseline({
        ...(siteOrigin === undefined ? {} : { siteOrigin }),
        ...(conversation.sharedTaskId === undefined
          ? {}
          : { sharedTaskId: conversation.sharedTaskId }),
      });
      if (conversation.ephemeralTask !== true) {
        if (!(await this.verifyOrRecoverConversationLease(conversationId))) {
          throw domainError("INTERNAL", "Conversation lease authority is invalid");
        }
        const authority = this.durableConversationLease.authority(conversationId);
        if (!authority) throw domainError("INTERNAL", "Conversation lease authority is missing");
        const patched = await this.conversations.patchConversation(
          conversationId,
          (currentConversation) => ({
            ...currentConversation,
            ...(siteOrigin === undefined ? {} : { siteOrigin }),
            sharedStoreDirectoryBaseline: sharedBaseline,
          }),
          { lease: authority, bumpRevision: false },
        );
        if (patched) conversation = patched;
      } else {
        conversation = ConversationSchema.parse({
          ...conversation,
          ...(siteOrigin === undefined ? {} : { siteOrigin }),
          sharedStoreDirectoryBaseline: sharedBaseline,
        });
      }
    });
    const initialAssistantMessageIds = new Set(
      messages.filter(({ role }) => role === "assistant").map(({ id }) => id),
    );
    const researchMode = initial.run.researchMode === true;
    const maxTurns = researchMode ? 60 : RUNTIME_TURN_SAFETY_LIMIT;
    let lastStreamingPersistAt = Number.NEGATIVE_INFINITY;
    let lastStreamingMessageId: CanonicalMessage["id"] | undefined;
    const saveMessage = async (message: CanonicalMessage): Promise<boolean> => {
      const storedMessage = this.options.toolCallProtection?.sanitizeMessage(message) ?? message;
      let persisted = true;
      await this.conversationLease.run(initial.conversation.id, async () => {
        if (!(await this.verifyOrRecoverConversationLease(conversationId))) {
          throw domainError("INTERNAL", "Conversation lease authority is invalid");
        }
        const authority = this.durableConversationLease.authority(conversationId);
        if (!authority) throw domainError("INTERNAL", "Conversation lease authority is missing");
        if (storedMessage.status === "streaming") {
          const existingIndex = messages.findIndex(({ id }) => id === storedMessage.id);
          const nowMs = this.now();
          // For very long transcripts (>=500 messages), throttle intermediate streaming header
          // checkpoints while preserving single-source-of-truth revision CAS; the initial
          // streaming bubble and final completed message always persist immediately.
          // UI updates travel separately. Only committed checkpoints survive worker loss.
          const throttleMs =
            conversation.messageIds.length >= 500
              ? Math.min(2_000, Math.round(conversation.messageIds.length * 0.5))
              : 0;
          const shouldSkipIntermediatePersist =
            throttleMs > 0 &&
            existingIndex !== -1 &&
            lastStreamingMessageId === storedMessage.id &&
            nowMs - lastStreamingPersistAt < throttleMs;
          if (!shouldSkipIntermediatePersist) {
            conversation = await this.conversations.upsertStreamingMessage(
              initial.conversation.id,
              storedMessage,
              nowMs,
              { lease: authority },
            );
            lastStreamingPersistAt = nowMs;
            lastStreamingMessageId = storedMessage.id;
          } else {
            persisted = false;
          }
          this.options.onAssistantProgress?.(initial.run.id, storedMessage);
          const nextMessages = [...messages];
          if (existingIndex === -1) nextMessages.push(storedMessage);
          else nextMessages[existingIndex] = storedMessage;
          setMessages(nextMessages);
          return;
        }
        const nextMessages = [...messages];
        if (
          storedMessage.role === "user" &&
          storedMessage.kind !== "background-tab-outcome" &&
          (storedMessage.taskCycleId ?? storedMessage.id) !== currentTaskCycleId(nextMessages) &&
          nextMessages.some(
            (m) => m.userInput !== undefined && ["pending", "filling"].includes(m.userInput.status),
          )
        ) {
          const expired = expireUserInputMessages(nextMessages);
          for (let i = 0; i < expired.length; i += 1) {
            if (expired[i] !== nextMessages[i]) {
              await this.conversations.upsertMessage(initial.conversation.id, expired[i]!, {
                updatedAt: this.now(),
                lease: authority,
              });
            }
          }
          nextMessages.splice(0, nextMessages.length, ...expired);
        }
        const updatedAt = this.now();
        conversation = await this.conversations.upsertMessage(
          initial.conversation.id,
          storedMessage,
          {
            updatedAt,
            lease: authority,
          },
        );
        const existingIndex = nextMessages.findIndex(({ id }) => id === storedMessage.id);
        if (existingIndex === -1) nextMessages.push(storedMessage);
        else nextMessages[existingIndex] = storedMessage;
        setMessages(nextMessages);
      });
      return persisted;
    };
    const updateAssistantToolCallStatus = async (
      toolCallId: string,
      status: ToolCallStatus,
      trace?: { durationMs?: number; targetName?: string },
    ) => {
      await this.conversationLease.run(conversationId, async () => {
        if (!(await this.verifyOrRecoverConversationLease(conversationId))) {
          throw domainError("INTERNAL", "Conversation lease authority is invalid");
        }
        const authority = this.durableConversationLease.authority(conversationId);
        if (!authority) throw domainError("INTERNAL", "Conversation lease authority is missing");
        let assistant = messages.findLast(
          (message) =>
            message.role === "assistant" && message.toolCalls?.some(({ id }) => id === toolCallId),
        );
        if (!assistant) {
          const aggregate = await this.conversations.loadActiveWindow(conversationId);
          if (!aggregate) throw domainError("INTERNAL", "Run conversation is missing");
          setMessages(aggregate.messages);
          assistant = aggregate.messages.findLast(
            (message) =>
              message.role === "assistant" &&
              message.toolCalls?.some(({ id }) => id === toolCallId),
          );
        }
        if (!assistant?.toolCalls) {
          return;
        }
        const hasChanges = assistant.toolCalls.some(
          (call) =>
            call.id === toolCallId &&
            (call.status !== status ||
              (trace?.durationMs !== undefined && call.durationMs !== trace.durationMs) ||
              (trace?.targetName !== undefined && call.targetName !== trace.targetName)),
        );
        if (!hasChanges) return;
        const updatedAt = this.now();
        const patched = await this.conversations.patchMessage(
          conversationId,
          assistant.id,
          (currentAssistant) => {
            if (!currentAssistant.toolCalls) return null;
            return CanonicalMessageSchema.parse({
              ...currentAssistant,
              toolCalls: currentAssistant.toolCalls.map((call) =>
                call.id === toolCallId
                  ? {
                      ...call,
                      status,
                      ...(trace?.durationMs === undefined ? {} : { durationMs: trace.durationMs }),
                      ...(trace?.targetName === undefined ? {} : { targetName: trace.targetName }),
                    }
                  : call,
              ),
              updatedAt,
            });
          },
          { updatedAt, lease: authority },
        );
        if (!patched) return;
        conversation = patched.conversation;
        setMessages(
          messages.map((message) =>
            message.id === patched.message.id ? patched.message : message,
          ),
        );
      });
    };
    const finalizeLatestAssistant = async (
      runOutcome: NonNullable<CanonicalMessage["runOutcome"]>,
      traceError?: string,
      incompleteReason?: string,
    ) => {
      const assistant = [...messages]
        .reverse()
        .find(
          (message) =>
            message.role === "assistant" &&
            (!initialAssistantMessageIds.has(message.id) || message.status === "streaming"),
        );
      if (!assistant) return;
      const persistedCalls = await this.options.database.toolCalls
        .where("runId")
        .equals(initial.run.id)
        .toArray();
      const statusesById = new Map(
        persistedCalls.map(({ idempotencyKey, status }) => [idempotencyKey, status]),
      );
      const toolCalls = assistant.toolCalls?.map((call) => {
        const status = statusesById.get(call.id);
        return status === undefined ? call : { ...call, status };
      });
      await saveMessage({
        ...assistant,
        ...(toolCalls === undefined ? {} : { toolCalls }),
        runOutcome,
        ...(traceError === undefined ? {} : { traceError: sanitizeTaskErrorMessage(traceError) }),
        ...(incompleteReason === undefined ? {} : { incompleteReason }),
        runDurationMs: Math.min(
          86_400_000,
          Math.max(assistant.runDurationMs ?? 0, this.now() - initial.run.createdAt),
        ),
        status: "complete",
        updatedAt: this.now(),
      });
    };
    let contextCalibrationByModel = ContextCalibrationMapSchema.parse(
      conversation.stats?.contextCalibrationByModel ?? {},
    );
    const getContextCalibrationFactor = () =>
      resolveConversationContextCalibrationFactor(
        { stats: { turns: 0, totalTokens: 0, contextCalibrationByModel } },
        provider.profile,
      );
    const updateConversationUsage = async (update: ConversationUsageUpdate) => {
      await this.conversationLease.run(conversationId, async () => {
        if (!(await this.verifyOrRecoverConversationLease(conversationId))) {
          throw domainError("INTERNAL", "Conversation lease authority is invalid");
        }
        const authority = this.durableConversationLease.authority(conversationId);
        if (!authority) throw domainError("INTERNAL", "Conversation lease authority is missing");
        const timestamp = this.now();
        const usage = update.usage;
        let nextCalibration = contextCalibrationByModel;
        const patched = await this.conversations.patchConversation(
          conversationId,
          (currentConversation) => {
            const latestCalibration = currentConversation.stats?.contextCalibrationByModel ?? {};
            const task = taskUsageFor(currentConversation, messages);
            const nextTask = task
              ? update.requestStarted
                ? beginTaskRequest(task)
                : update.accumulateWhilePending && usage && task.pending
                  ? accumulatePendingTaskUsage(task, usage, update.latencyMs)
                  : settleTaskRequest(task, usage, update.latencyMs)
              : undefined;
            nextCalibration =
              usage && (usage.inputTokens ?? 0) > 0 && update.estimatedPromptTokens > 0
                ? recordContextCalibration(
                    latestCalibration,
                    provider.profile,
                    Math.floor(usage.inputTokens ?? 0),
                    Math.floor(update.estimatedPromptTokens),
                    timestamp,
                  )
                : ContextCalibrationMapSchema.parse(latestCalibration);
            return ConversationSchema.parse({
              ...currentConversation,
              stats: {
                ...currentConversation.stats,
                ...(nextTask ? { taskUsage: nextTask } : {}),
                ...(update.requestStarted || usage?.inputTokens !== undefined
                  ? {
                      usageContext: {
                        tokens: update.requestStarted
                          ? Math.ceil(
                              update.estimatedPromptTokens *
                                resolveConversationContextCalibrationFactor(
                                  currentConversation,
                                  provider.profile,
                                ),
                            )
                          : (usage?.inputTokens ?? null),
                        estimated: update.requestStarted === true,
                        contextWindow:
                          update.contextWindow ??
                          currentConversation.stats?.usageContext?.contextWindow ??
                          resolveProviderContextWindow(provider.profile),
                      },
                    }
                  : {}),
                turns: (currentConversation.stats?.turns ?? 0) + (update.requestStarted ? 0 : 1),
                totalTokens:
                  (currentConversation.stats?.totalTokens ?? 0) +
                  Math.max(0, Math.floor(usage?.totalTokens ?? 0)),
                ...(usage?.inputTokens === undefined
                  ? {}
                  : { lastPromptTokens: Math.max(0, Math.floor(usage.inputTokens)) }),
                ...(update.requestStarted
                  ? {}
                  : { lastLatencyMs: Math.max(0, Math.floor(update.latencyMs)) }),
                ...(Object.keys(nextCalibration).length === 0
                  ? {}
                  : { contextCalibrationByModel: nextCalibration }),
              },
              updatedAt: timestamp,
              revision: currentConversation.revision + 1,
            });
          },
          { lease: authority },
        );
        if (!patched) throw domainError("INTERNAL", "Run conversation is missing");
        conversation = patched;
        contextCalibrationByModel = nextCalibration;
      });
    };
    const updateContextOverflowCalibration = async (
      estimatedPromptTokens: number,
      error: unknown,
    ) =>
      this.conversationLease.run(conversationId, async () => {
        if (!(await this.verifyOrRecoverConversationLease(conversationId))) {
          throw domainError("INTERNAL", "Conversation lease authority is invalid");
        }
        const authority = this.durableConversationLease.authority(conversationId);
        if (!authority) throw domainError("INTERNAL", "Conversation lease authority is missing");
        const timestamp = this.now();
        const previousFactor = getContextCalibrationFactor();
        let resolvedFactor = previousFactor;
        let nextCalibration = contextCalibrationByModel;
        const patched = await this.conversations.patchConversation(
          conversationId,
          (currentConversation) => {
            const currentMap = currentConversation.stats?.contextCalibrationByModel ?? {};
            const providerPromptTokens = parseContextWindowUsage(error)?.promptTokens;
            const nextMap =
              providerPromptTokens !== undefined && providerPromptTokens > 0
                ? recordContextCalibration(
                    currentMap,
                    provider.profile,
                    providerPromptTokens,
                    estimatedPromptTokens,
                    timestamp,
                  )
                : recordContextOverflowCalibration(
                    currentMap,
                    provider.profile,
                    estimatedPromptTokens,
                    resolveProviderContextWindow(provider.profile),
                    resolveProviderMaxOutputTokens(
                      resolveProviderContextWindow(provider.profile),
                      provider.profile.maxOutputTokens,
                    ),
                    timestamp,
                  );
            const nextFactor =
              nextMap[contextCalibrationModelKey(provider.profile)]?.factor ?? previousFactor;
            if (nextFactor <= previousFactor) return null;
            resolvedFactor = nextFactor;
            nextCalibration = nextMap;
            return ConversationSchema.parse({
              ...currentConversation,
              stats: {
                ...(currentConversation.stats ?? { turns: 0, totalTokens: 0 }),
                contextCalibrationByModel: nextMap,
              },
              updatedAt: timestamp,
              revision: currentConversation.revision + 1,
            });
          },
          { lease: authority },
        );
        if (!patched) throw domainError("INTERNAL", "Run conversation is missing");
        conversation = patched;
        contextCalibrationByModel = nextCalibration;
        return resolvedFactor;
      });
    const currentRun = async () => {
      const current = await this.options.supervisor.getRun(initial.run.id);
      if (!current) throw domainError("NOT_FOUND", "Run disappeared during execution");
      run = current;
      return current;
    };
    const supervisor = this.options.supervisor;
    const prepareProviderRequest = async () => {
      if ((await supervisor.getRun(initial.run.id))?.status !== "waiting_model") {
        await supervisor.transition(initial.run.id, "model_requested");
      }
      await supervisor.setActivity(initial.run.id, "requesting", "等待模型响应");
    };
    const recordRequestPreparation = (sequence: number | undefined) =>
      this.recordTrajectory(initial.run.id, "model.request_prepared", { sequence });
    const wrappedProvider: ModelProvider = {
      profile: provider.profile,
      async *stream(
        request: Parameters<ModelProvider["stream"]>[0],
        signal: AbortSignal,
        observeFrame?: Parameters<ModelProvider["stream"]>[2],
        onResponseStarted?: Parameters<ModelProvider["stream"]>[3],
      ) {
        let sequence: number | undefined;
        try {
          sequence = (await supervisor.getRun(initial.run.id))?.eventSequence;
        } catch {
          /* Missing provenance must not block the request. */
        }
        recordRequestPreparation(sequence);
        // Single-layer retry: collectRoundWithRetry owns all HTTP 408/429/5xx and transport
        // retries with Retry-After support and accurate (attempt/maxRetries) status reporting.
        // The status must follow what the model is actually producing: reasoning first, then the
        // answer, then tool planning. Publishing only the first delta left "模型正在思考" on
        // screen while the reply was already streaming.
        let publishedDetail: string | undefined;
        for await (const event of provider.stream(
          request,
          signal,
          observeFrame,
          onResponseStarted,
        )) {
          const detail =
            event.type === "reasoning"
              ? "模型正在思考"
              : event.type === "text"
                ? "模型正在生成回复"
                : event.type === "tool-call" || event.type === "tool-call-progress"
                  ? "模型正在规划工具调用"
                  : undefined;
          if (detail !== undefined && detail !== publishedDetail) {
            await supervisor.setActivity(initial.run.id, "streaming", detail);
            publishedDetail = detail;
          }
          yield event;
        }
      },
    };
    let fileReadBudgetState = createToolFileReadBudgetState();
    const dispatchContext = (): DispatchContext => {
      const taskCycleId = currentTaskCycleId(messages);
      return {
        mode: run.mode,
        site: run.target?.url ?? "about:blank",
        ...(initial.conversation.siteOrigin === undefined
          ? {}
          : { workspaceOrigin: initial.conversation.siteOrigin }),
        fullAccessEnabled,
        source: initial.run.source ?? "user",
        surface: "agent",
        conversationId: run.conversationId,
        sessionId: run.conversationId,
        researchMode: run.researchMode === true,
        fileReadBudgetState,
        ...(taskCycleId === undefined ? {} : { taskCycleId }),
        ...(run.target === undefined ? {} : { target: run.target }),
        signal: active.controller.signal,
        verifyLease: () => this.verifyOrRecoverConversationLease(run.conversationId),
        verifyWriteLease: () => this.durableConversationLease.verify(run.conversationId),
      };
    };
    const buildHeadlessRemoteApprovalRejection = (
      callName: string,
      durationMs?: number,
    ): DispatchResult => {
      const message = `工具 ${callName} 需要侧边栏人工审批，但当前为无头远程操控（Remote Control）模式，没有交互式审批界面`;
      return {
        ok: false,
        error: domainError("APPROVAL_REQUIRED", message),
        observation: JSON.stringify({
          ok: false,
          code: "APPROVAL_UNAVAILABLE_IN_REMOTE_MODE",
          tool: callName,
          error: message,
          hint: "当前为无头远程操控（Remote Control）模式，无法弹出侧边栏人工审批。请勿在当前轮或后续轮次重复调用此需要人工审批的工具，请跳过该写操作或改用只读工具/工作区文件（file_system）继续完成任务。",
        }),
        ...(durationMs === undefined ? {} : { durationMs }),
      };
    };
    const recordImmediateToolRejection = (call: ToolCall, result: DispatchResult): void => {
      try {
        this.options.onTrajectoryEvent?.(run.id, "tool.call", {
          callId: call.id,
          name: call.name,
          arguments: projectExtensionCallArguments(call.name, call.arguments) ?? call.arguments,
          status: call.status,
        });
        this.options.onTrajectoryEvent?.(run.id, "tool.result", {
          callId: call.id,
          name: call.name,
          result,
        });
      } catch {
        // Trajectory recording is best-effort.
      }
    };
    const dispatchToolCall = async (call: ToolCall): Promise<DispatchResult> => {
      await currentRun();
      const context = dispatchContext();
      if (call.name !== REQUEST_LIVE_HANDOFF_TOOL_NAME) {
        call = await this.withEffectiveCapability(call, context);
        const invalid = await this.options.preflightTool?.(call, context);
        if (invalid) {
          recordImmediateToolRejection(call, invalid);
          return invalid;
        }
        const tabOccupied = await this.checkTabOccupancyForTool(call, run, context);
        if (tabOccupied) {
          recordImmediateToolRejection(call, tabOccupied);
          return tabOccupied;
        }
      }
      let approvalRequirement =
        call.name === REQUEST_LIVE_HANDOFF_TOOL_NAME
          ? false
          : await this.options.requiresToolApproval?.(call, context);
      if (approvalRequirement === true) {
        const reused = await this.options.reuseToolApproval?.(call, context);
        if (reused) {
          const approved = ToolCallSchema.parse(reused.call);
          if (approved.id !== call.id || approved.runId !== call.runId || !approved.approvalGrantId)
            throw domainError("INVALID_MESSAGE", "Tool authorization changed the pending call");
          call = approved;
          const verifyLease = context.verifyLease;
          context.verifyLease = async () =>
            Boolean(await verifyLease?.()) && (await reused.verifyApproval());
          approvalRequirement = false;
        }
      }
      active.controller.signal.throwIfAborted();
      try {
        this.options.onTrajectoryEvent?.(run.id, "tool.policy", {
          callId: call.id,
          name: call.name,
          approvalRequired: Boolean(approvalRequirement),
          approved: call.status === "approved",
        });
      } catch {
        // Trajectory recording must not change tool policy.
      }
      if (approvalRequirement) {
        if (isRemoteFullAccess) {
          // Standard headless Remote Control runs have no interactive Side Panel approval UI.
          // Fail fast with an actionable tool observation instead of pausing indefinitely so the
          // model can adapt in the same turn and never enters a cross-turn self-retry loop.
          const rejected = buildHeadlessRemoteApprovalRejection(call.name);
          recordImmediateToolRejection(call, rejected);
          return rejected;
        }
        await this.options.supervisor.setActivity(run.id, "approval", call.name);
        const storedCall = (await this.options.toolCallProtection?.protect(call)) ?? call;
        await this.toolCalls.save(
          ToolCallSchema.parse({
            ...storedCall,
            ...(typeof approvalRequirement === "object"
              ? { approvalContext: approvalRequirement.context }
              : {}),
            updatedAt: this.now(),
          }),
        );
        await this.options.supervisor.transition(run.id, "paused", {
          reason: "approval-required",
          toolCallId: call.id,
        });
        throw new ApprovalPause();
      }
      await this.options.supervisor.transitionWith(
        initial.run.id,
        "tool_dispatched",
        { toolCallId: call.id },
        (next) => addActiveToolCall(next, call.id),
      );
      run = await currentRun();
      const storedCall = (await this.options.toolCallProtection?.protect(call)) ?? call;
      await this.toolCalls.save(
        ToolCallSchema.parse({ ...storedCall, status: "dispatched", updatedAt: this.now() }),
      );
      await updateAssistantToolCallStatus(call.idempotencyKey, "dispatched");
      try {
        this.options.onTrajectoryEvent?.(run.id, "tool.call", {
          callId: call.id,
          name: call.name,
          arguments: projectExtensionCallArguments(call.name, call.arguments) ?? call.arguments,
          status: call.status,
        });
      } catch {
        // Trajectory recording must not change tool execution.
      }
      let result: DispatchResult;
      const startedAt = this.now();
      try {
        if (call.name === REQUEST_LIVE_HANDOFF_TOOL_NAME) {
          result = await this.handleRequestLiveHandoffToolCall(
            call,
            run,
            messages,
            provider.profile,
          );
        } else {
          result = await this.options.dispatchTool(call, context);
        }
      } catch (error) {
        const durationMs = Math.max(0, this.now() - startedAt);
        try {
          await this.finalizeUncertainToolFailure(initial, call, error, durationMs);
        } catch {
          // Preserve the original dispatch error if trace persistence also fails.
        }
        try {
          this.options.onTrajectoryEvent?.(run.id, "tool.failure", {
            callId: call.id,
            name: call.name,
            error:
              error instanceof Error ? { name: error.name, message: error.message } : String(error),
          });
        } catch {
          // Preserve the original tool error.
        }
        throw error;
      }
      result = { ...result, durationMs: Math.max(0, this.now() - startedAt) };
      if (result.ok && call.name === "browser_tab_open" && result.observation) {
        const current = await currentRun();
        if (!current.target?.documentId) {
          try {
            const parsed = JSON.parse(result.observation) as Record<string, unknown>;
            const openedTab =
              parsed.tab && typeof parsed.tab === "object"
                ? (parsed.tab as Record<string, unknown>)
                : undefined;
            const openedTabId =
              typeof openedTab?.id === "number" && Number.isInteger(openedTab.id)
                ? openedTab.id
                : undefined;
            const openedUrl = typeof openedTab?.url === "string" ? openedTab.url : undefined;
            const isInjectable =
              openedTab?.targetClass === "injectable" ||
              (openedUrl !== undefined && /^https?:\/\//iu.test(openedUrl));
            if (openedTabId !== undefined && isInjectable) {
              let boundTarget:
                | { tabId: number; documentId: string; url: string; title?: string }
                | undefined;
              if (this.options.bindUnboundTab) {
                boundTarget = await this.options
                  .bindUnboundTab(run.id, openedTabId, active.controller.signal)
                  .catch(() => undefined);
              } else if (this.options.recoverDocumentTarget) {
                const recovered = await this.options
                  .recoverDocumentTarget(openedTabId, openedUrl)
                  .catch(() => undefined);
                if (recovered?.documentId && recovered.url) {
                  await this.options.supervisor.transitionWith(
                    run.id,
                    "document_rebound",
                    { target: recovered, source: "tab-open-auto-bind" },
                    (next) => {
                      const { contextScope: _prevScope, ...rest } = next;
                      return AgentRunSchema.parse({ ...rest, target: recovered });
                    },
                  );
                  boundTarget = {
                    tabId: recovered.tabId,
                    documentId: recovered.documentId,
                    url: recovered.url,
                  };
                }
              }
              if (boundTarget) {
                run = await currentRun();
                active.tabId = boundTarget.tabId;
                this.setTabAutoDiscardable(boundTarget.tabId, false);
                this.tabWriteOwners.set(boundTarget.tabId, {
                  runId: run.id,
                  conversationId: run.conversationId,
                });
                result = {
                  ...result,
                  observation: JSON.stringify({
                    ...parsed,
                    bound: true,
                    boundDocumentId: boundTarget.documentId,
                    note: "当前会话原未绑定网页，已在后台自动绑定到该新标签页；下一轮已解锁 page_snapshot / click_element / input_text / run_js / take_screenshot 等页面工具，无需再调用 switch_tab 或 browser_tab_update(activate)。",
                  }),
                };
              }
            }
          } catch {
            // Preserve the original browser_tab_open observation if parsing or auto-bind fails.
          }
        }
      } else if (result.ok && call.name === "switch_tab") {
        const previousTabId = active.tabId;
        run = await currentRun();
        const nextTabId = run.target?.tabId;
        if (nextTabId !== undefined && nextTabId !== previousTabId) {
          active.tabId = nextTabId;
          this.setTabAutoDiscardable(nextTabId, false);
          if (
            previousTabId !== undefined &&
            !(await this.findActiveRunOnTab(previousTabId, run.conversationId))
          ) {
            this.setTabAutoDiscardable(previousTabId, true);
          }
        }
      }
      if (call.name !== REQUEST_LIVE_HANDOFF_TOOL_NAME) {
        const handoffState = this.getOrCreateLiveHandoffState(run.conversationId);
        updateLiveHandoffMetricsFromToolResult(
          handoffState,
          call.name,
          result.ok,
          result.ok ? result.observation : result.error.message,
        );
      }
      const serverShellApproval =
        !result.ok && result.error.code === "APPROVAL_REQUIRED"
          ? result.error.details?.serverShellApproval
          : undefined;
      const parsedServerShellApproval = ToolApprovalContextSchema.safeParse(serverShellApproval);
      if (
        parsedServerShellApproval.success &&
        parsedServerShellApproval.data.kind === "server_shell"
      ) {
        if (isRemoteFullAccess) {
          const rejected = buildHeadlessRemoteApprovalRejection(call.name, result.durationMs);
          try {
            this.options.onTrajectoryEvent?.(run.id, "tool.result", {
              callId: call.id,
              name: call.name,
              result: rejected,
            });
          } catch {
            // Trajectory recording is best-effort.
          }
          return rejected;
        }
        await this.toolCalls.save(
          ToolCallSchema.parse({
            ...((await this.options.toolCallProtection?.protect(call)) ?? call),
            status: "planned",
            approvalContext: parsedServerShellApproval.data,
            updatedAt: this.now(),
          }),
        );
        await this.options.supervisor.transition(run.id, "paused", {
          reason: "server-approval-required",
          toolCallId: call.id,
        });
        throw new ApprovalPause();
      }
      try {
        this.options.onTrajectoryEvent?.(run.id, "tool.result", {
          callId: call.id,
          name: call.name,
          result,
        });
      } catch {
        // Trajectory recording is best-effort.
      }
      return result;
    };
    const requiresToolApproval = this.options.requiresToolApproval;
    // Missing approval policy is a wiring gap, not a policy decision. It is not a silent
    // fail-open on execution — every tool call still goes through dispatchTool, and the host
    // dispatcher independently refuses unapproved calls with APPROVAL_REQUIRED — but the run
    // can no longer pause, so surface it instead of degrading quietly.
    if (!requiresToolApproval) {
      this.recordTrajectory(initial.run.id, "runtime.configuration", {
        missing: "requiresToolApproval",
        effect: "runs cannot pause for approval",
      });
    }
    const preflightTool = this.options.preflightTool;
    const dispatcher: AgentToolDispatcher = {
      dispatch: dispatchToolCall,
      async canDispatchBatch(calls) {
        // Batching is only a scheduling decision: every call still goes through dispatchToolCall,
        // which consults the approval policy, and the host dispatcher refuses any call whose
        // approval is missing (APPROVAL_REQUIRED). So a missing policy here cannot let a tool
        // execute unapproved — see the wiring-gap signal recorded in execute().
        if (!requiresToolApproval) return true;
        await currentRun();
        const context = dispatchContext();
        for (const call of calls) {
          if (await preflightTool?.(call, context)) continue;
          if (!isRemoteFullAccess && (await requiresToolApproval(call, context))) return false;
        }
        return true;
      },
      async dispatchBatch(calls) {
        const outcomes = await Promise.allSettled(calls.map(dispatchToolCall));
        const approvalFailure = outcomes.find(
          (outcome) => outcome.status === "rejected" && outcome.reason instanceof ApprovalPause,
        );
        if (approvalFailure?.status === "rejected") throw approvalFailure.reason;
        const fatalRejection = outcomes.find((outcome) => outcome.status === "rejected");
        if (fatalRejection?.status === "rejected") {
          const latest = await supervisor.getRun(initial.run.id);
          if (latest && terminalStatuses.has(latest.status)) {
            throw fatalRejection.reason;
          }
        }
        return outcomes.map((outcome) =>
          outcome.status === "fulfilled"
            ? outcome.value
            : {
                ok: false as const,
                error: domainError("INTERNAL", "Tool execution failed", true),
              },
        );
      },
    };

    // The first model response can precede long-running tools. Start naming in parallel
    // while the run still holds its conversation lease; cancel it if the run exits early.
    const titleController = new AbortController();
    const titleSignal = AbortSignal.any([active.controller.signal, titleController.signal]);
    let titlePromise: Promise<void> | undefined;
    const startTitle = () => {
      titlePromise ??= this.nameInitialConversation(initial, provider, titleSignal).catch(
        () => undefined,
      );
      return titlePromise;
    };
    try {
      run =
        mode === "continue"
          ? initial.run
          : await this.options.supervisor.transition(
              initial.run.id,
              mode === "recover" ? "runtime_recovered" : "started",
              mode === "recover" ? { source: "service-worker" } : {},
            );
      await this.options.supervisor.setActivity(run.id, "preparing", "准备上下文");
      let result: Awaited<ReturnType<typeof runAgent>>;
      while (true) {
        const pendingInteraction = messages.find(
          (m) =>
            m.userInput?.runId === initial.run.id &&
            ["pending", "filling"].includes(m.userInput.status),
        );
        if (pendingInteraction?.userInput && !active.steering.hasPending()) {
          const rawCall = (await this.options.database.toolCalls.get(
            ToolCallIdSchema.parse(pendingInteraction.userInput.id),
          )) as StoredToolCallRecord | undefined;
          const call = rawCall
            ? await hydrateStoredToolCall(this.options.database, rawCall)
            : undefined;
          if (
            call &&
            call.runId === initial.run.id &&
            !["committed", "failed"].includes(call.status)
          ) {
            await this.commitRecoveredTool(
              initial,
              provider,
              call,
              {
                ok: true,
                observation: JSON.stringify({
                  ok: true,
                  resultType: "user_input",
                  placement: "conversation",
                  status: "awaiting_user",
                  requestId: pendingInteraction.userInput.id,
                }),
                outputTrust: "trusted-status",
              },
              false,
            );
            setMessages((await this.requireSnapshot(initial.run.id)).messages);
          }
          result = {
            status: "completed",
            messages,
            turns: 0,
            toolCalls: 0,
            independentWait: true,
            awaitingUser: true,
          };
          break;
        }
        const latestUserQuery = [...messages]
          .reverse()
          .find((message) => message.role === "user" && message.content.trim().length > 0)
          ?.content.trim()
          .slice(0, 500);
        let runtime = await this.options.loadRuntimeContext?.(
          run.target?.url ?? "about:blank",
          run.target,
          {
            ...(latestUserQuery ? { query: latestUserQuery } : {}),
            conversationId,
          },
        );
        let runtimeTargetUrl = run.target?.url ?? "about:blank";
        let runtimeDocumentId = run.target?.documentId;
        // Recovery may enter here after tool results committed but before the round callback.
        const pendingCompaction = await this.runRequestedCompaction(
          initial.run.id,
          active.controller.signal,
        );
        if (pendingCompaction) {
          conversation = pendingCompaction.conversation;
          setMessages(pendingCompaction.messages);
          contextCalibrationByModel = ContextCalibrationMapSchema.parse(
            conversation.stats?.contextCalibrationByModel ?? {},
          );
        }
        const hasPageTarget = Boolean(run.target?.documentId);
        let runtimeCanvasWorkspace =
          hasPageTarget && isCanvasWorkspaceActive(run.target?.url, messages);
        const liveHandoffAvailability = await this.resolveLiveHandoffAvailability(
          run.target,
          provider.profile,
        );
        const extraDirectTools = liveHandoffAvailability.exposed
          ? [REQUEST_LIVE_HANDOFF_TOOL_DEFINITION]
          : [];
        const extraSystemNotes = liveHandoffAvailability.exposed
          ? [LIVE_HANDOFF_SYSTEM_PROMPT_NOTE]
          : [];
        const preparedContext = buildRuntimeModelContext(
          conversation,
          messages,
          researchMode,
          this.options.tools,
          runtime,
          this.now(),
          hasPageTarget,
          run.target?.url,
          extraDirectTools,
          extraSystemNotes,
        );
        const initialPromptParts = extractCustomPromptParts(runtime?.systemPrompt);
        const initialSignatures = computeContextPrefixSignature(
          preparedContext,
          hasPageTarget,
          run.target?.url,
          runtimeCanvasWorkspace,
          liveHandoffAvailability.exposed,
          researchMode,
          initialPromptParts.basePrompt,
        );
        const persistPinnedPrefix = async (
          prefixMessages: CanonicalMessage[],
          signatures: { mode: string; tools: string; basePrompt: string },
          customPromptTail: string,
          runtimeContextMessages: readonly string[],
          compactionAnchorId: string | undefined,
        ) => {
          await this.options.database.globalState
            .put({
              key: conversationPinnedPrefixKey(conversationId),
              value: {
                ...(compactionAnchorId === undefined ? {} : { compactionAnchorId }),
                modeSignature: signatures.mode,
                toolsSignature: signatures.tools,
                basePrompt: signatures.basePrompt,
                customPromptTail,
                runtimeContextMessages: [...runtimeContextMessages],
                prefixMessages,
              },
              updatedAt: this.now(),
            })
            .catch(() => {});
        };
        const currentCompactionAnchorId = latestCompactionAnchorId(messages);
        const hasPriorModelTurns = messages.some(
          (message) =>
            (message.role === "assistant" || message.role === "tool") &&
            message.status === "complete",
        );
        const storedPinnedPrefix = hasPriorModelTurns
          ? parseConversationPinnedPrefix(
              (
                await this.options.database.globalState
                  .get(conversationPinnedPrefixKey(conversationId))
                  .catch(() => undefined)
              )?.value,
            )
          : undefined;
        const canReuseStoredPrefix =
          storedPinnedPrefix !== undefined &&
          storedPinnedPrefix.compactionAnchorId === currentCompactionAnchorId &&
          storedPinnedPrefix.modeSignature === initialSignatures.mode &&
          storedPinnedPrefix.toolsSignature === initialSignatures.tools &&
          storedPinnedPrefix.basePrompt === initialSignatures.basePrompt &&
          !(storedPinnedPrefix.customPromptTail && !initialPromptParts.customPromptTail);
        let pinnedPrefixMessages = canReuseStoredPrefix
          ? [...storedPinnedPrefix.prefixMessages]
          : [...preparedContext.prefixMessages];
        let pinnedSignatures = initialSignatures;
        let pinnedCustomPrompt = canReuseStoredPrefix
          ? storedPinnedPrefix.customPromptTail
          : initialPromptParts.customPromptTail;
        let pinnedRuntimeContextSet = new Set(
          canReuseStoredPrefix
            ? storedPinnedPrefix.runtimeContextMessages
            : (runtime?.contextMessages ?? []),
        );
        const followUpDeltaTransient = canReuseStoredPrefix
          ? buildPinnedPrefixDeltaTransient({
              conversationId,
              url: run.target?.url ?? "",
              nextCustomPrompt: initialPromptParts.customPromptTail,
              pinnedCustomPrompt,
              nextContextMessages: runtime?.contextMessages ?? [],
              pinnedRuntimeContextSet,
              now: this.now(),
              source: "context-delta",
            })
          : [];
        const initialRequestMessages = canReuseStoredPrefix
          ? [
              ...pinnedPrefixMessages,
              ...prepareRequestHistoryWithDates(conversation.id, messages, this.now()),
            ]
          : preparedContext.messages;
        if (!canReuseStoredPrefix) {
          await persistPinnedPrefix(
            pinnedPrefixMessages,
            pinnedSignatures,
            pinnedCustomPrompt,
            runtime?.contextMessages ?? [],
            currentCompactionAnchorId,
          );
        }
        const handleCheckpoint = async (checkpoint: AgentCheckpoint) => {
          await this.checkpoint(
            initial.run.id,
            checkpoint,
            saveMessage,
            updateConversationUsage,
            updateAssistantToolCallStatus,
          );
          if (
            mode === "start" &&
            this.options.autoNameConversations &&
            checkpoint.type === "assistant"
          ) {
            void startTitle();
          }
        };
        let directToolNames = new Set(preparedContext.tools.map((tool) => tool.name));
        result = await runAgent({
          runId: initial.run.id,
          sessionId: initial.conversation.id,
          hasQueuedInstructions: async () =>
            (await this.queue.listPending(conversationId)).length > 0,
          messages: initialRequestMessages,
          tools: preparedContext.tools,
          allTools: preparedContext.allTools,
          provider: wrappedProvider,
          ...(conversation.reasoningEffort === undefined
            ? {}
            : { reasoningEffort: conversation.reasoningEffort }),
          ...(this.options.prepareModelMessages === undefined
            ? {}
            : {
                prepareMessages: async (input, context) => {
                  const prepare = this.options.prepareModelMessages;
                  if (!prepare) return input;
                  return prepare(input, {
                    ...context,
                    profile: provider.profile,
                    sessionId: conversationId,
                    ...(conversation.reasoningEffort === undefined
                      ? {}
                      : { reasoningEffort: conversation.reasoningEffort }),
                  });
                },
              }),
          ...(this.options.recoverModelInput === undefined
            ? {}
            : {
                recoverModelInput: async (error, input, context) => {
                  const recovered = await (this.options.recoverModelInput?.(error, input, {
                    ...context,
                    profile: provider.profile,
                    sessionId: conversationId,
                  }) ?? Promise.resolve(undefined));
                  if (recovered !== undefined) {
                    const attachmentIds = messages
                      .filter(
                        (message) =>
                          message.artifactIds.length > 0 || message.modelArtifactIds.length > 0,
                      )
                      .map((message) => message.id);
                    if (attachmentIds.length > 0) {
                      const rawRows = (await this.options.database.messages.bulkGet(
                        attachmentIds,
                      )) as Array<StoredMessageRecord | undefined>;
                      const hydrated = await hydrateStoredMessages(
                        this.options.database,
                        rawRows.filter((row): row is StoredMessageRecord => row !== undefined),
                      );
                      const byId = new Map(hydrated.map((m) => [m.id, m]));
                      setMessages(messages.map((m) => byId.get(m.id) ?? m));
                    }
                  }
                  return recovered;
                },
              }),
          getAgentStatus: async ({ iteration, toolCalls }) => {
            await prepareProviderRequest();
            const current = await currentRun();
            const storedHeader = await this.options.database.conversations.get(conversationId);
            const aggregate = storedHeader
              ? { conversation: ConversationSchema.parse(storedHeader), messages }
              : undefined;
            return this.projectAgentStatus(current, aggregate, iteration, toolCalls, maxTurns);
          },
          dispatcher,
          resolveToolCall: async (call) => {
            if (call.name !== "call_tool" || !this.options.resolveDiscoveredTool) return call;
            try {
              await currentRun();
              return await this.options.resolveDiscoveredTool(call.arguments, {
                ...dispatchContext(),
                parentRunId: initial.run.id,
              });
            } catch {
              const targetName =
                typeof call.arguments.name === "string" ? call.arguments.name.trim() : "";
              const targetArgs = call.arguments.arguments;
              if (
                targetName &&
                targetName !== "call_tool" &&
                targetName !== "search_tools" &&
                directToolNames.has(targetName) &&
                targetArgs !== null &&
                typeof targetArgs === "object" &&
                !Array.isArray(targetArgs)
              ) {
                return { name: targetName, arguments: targetArgs as Record<string, unknown> };
              }
              // Unresolved calls hit the rejecting facade; no target action is executed.
              return call;
            }
          },
          afterToolRound: async ({ signal }) => {
            fileReadBudgetState = createToolFileReadBudgetState();
            const latestRun = await currentRun();
            const nextUrl = latestRun.target?.url ?? "about:blank";
            const nextDocId = latestRun.target?.documentId;
            let runtimeChanged = false;
            if (nextUrl !== runtimeTargetUrl || nextDocId !== runtimeDocumentId) {
              runtime = await this.options.loadRuntimeContext?.(nextUrl, latestRun.target, {
                ...(latestUserQuery ? { query: latestUserQuery } : {}),
                conversationId,
              });
              runtimeTargetUrl = nextUrl;
              runtimeDocumentId = nextDocId;
              runtimeChanged = true;
            }
            const nextCanvasWorkspace =
              Boolean(latestRun.target?.documentId) &&
              isCanvasWorkspaceActive(latestRun.target?.url, messages);
            if (nextCanvasWorkspace !== runtimeCanvasWorkspace) {
              runtimeCanvasWorkspace = nextCanvasWorkspace;
              runtimeChanged = true;
            }
            const compacted = await this.runRequestedCompaction(initial.run.id, signal);
            if (!compacted && !runtimeChanged) return undefined;
            if (compacted) {
              conversation = compacted.conversation;
              setMessages(compacted.messages);
              contextCalibrationByModel = ContextCalibrationMapSchema.parse(
                conversation.stats?.contextCalibrationByModel ?? {},
              );
            }
            const nextHasPageTarget = Boolean(latestRun.target?.documentId);
            const nextLiveHandoffAvailability = await this.resolveLiveHandoffAvailability(
              latestRun.target,
              provider.profile,
            );
            const nextContext = buildRuntimeModelContext(
              conversation,
              messages,
              researchMode,
              this.options.tools,
              runtime,
              this.now(),
              nextHasPageTarget,
              latestRun.target?.url,
              nextLiveHandoffAvailability.exposed ? [REQUEST_LIVE_HANDOFF_TOOL_DEFINITION] : [],
              nextLiveHandoffAvailability.exposed ? [LIVE_HANDOFF_SYSTEM_PROMPT_NOTE] : [],
            );
            const nextPromptParts = extractCustomPromptParts(runtime?.systemPrompt);
            const nextSignatures = computeContextPrefixSignature(
              nextContext,
              nextHasPageTarget,
              latestRun.target?.url,
              nextCanvasWorkspace,
              nextLiveHandoffAvailability.exposed,
              researchMode,
              nextPromptParts.basePrompt,
            );
            const nextRequestHistory = prepareRequestHistoryWithDates(
              conversation.id,
              messages,
              this.now(),
            );
            const structuralPrefixChanged =
              Boolean(compacted) ||
              nextSignatures.mode !== pinnedSignatures.mode ||
              nextSignatures.tools !== pinnedSignatures.tools ||
              nextSignatures.basePrompt !== pinnedSignatures.basePrompt;
            directToolNames = new Set(nextContext.tools.map((tool) => tool.name));
            if (structuralPrefixChanged) {
              pinnedPrefixMessages = [...nextContext.prefixMessages];
              pinnedSignatures = nextSignatures;
              pinnedCustomPrompt = nextPromptParts.customPromptTail;
              pinnedRuntimeContextSet = new Set(runtime?.contextMessages ?? []);
              await persistPinnedPrefix(
                pinnedPrefixMessages,
                pinnedSignatures,
                pinnedCustomPrompt,
                runtime?.contextMessages ?? [],
                latestCompactionAnchorId(messages),
              );
              return {
                messages: nextContext.messages,
                tools: nextContext.tools,
                allTools: nextContext.allTools,
                transientMessages: [...active.transientMessages, ...nextContext.transient],
              };
            }
            // Normal cross-site navigation with unchanged mode & tools: keep the initial system
            // prompt and leading context messages byte-identical for KV Prompt Cache reuse, and
            // append any newly-loaded site-specific prompt/memory as a tail transient envelope.
            const siteDeltaTransient = buildPinnedPrefixDeltaTransient({
              conversationId: conversation.id,
              url: latestRun.target?.url ?? "",
              nextCustomPrompt: nextPromptParts.customPromptTail,
              pinnedCustomPrompt,
              nextContextMessages: runtime?.contextMessages ?? [],
              pinnedRuntimeContextSet,
              now: this.now(),
              source: "site-navigation",
            });
            return {
              messages: [...pinnedPrefixMessages, ...nextRequestHistory],
              tools: nextContext.tools,
              allTools: nextContext.allTools,
              transientMessages: [
                ...active.transientMessages,
                ...nextContext.transient,
                ...siteDeltaTransient,
              ],
            };
          },
          getContextCalibrationFactor,
          onContextOverflow: async (estimatedPromptTokens, error, recoveryContext) => {
            if (
              !(
                error instanceof ProviderStreamError &&
                error.providerCode === "context_window_preflight_overflow"
              )
            )
              await updateContextOverflowCalibration(estimatedPromptTokens, error);
            const snapshot = await this.requireSnapshot(initial.run.id);
            const latestUserIndex = snapshot.messages.findLastIndex(
              (message) =>
                message.role === "user" &&
                message.kind !== "background-tab-outcome" &&
                isCompactionContent(message),
            );
            const isSafeCompactionBoundary = (message: CanonicalMessage) =>
              isCompactionContent(message) &&
              !(message.role === "assistant" && (message.toolCalls?.length ?? 0) > 0);
            let through =
              latestUserIndex > 0
                ? snapshot.messages.slice(0, latestUserIndex).findLast(isSafeCompactionBoundary)
                : undefined;
            if (!through && latestUserIndex >= 0) {
              // First turn (no prior user turns): never split the latest assistant(toolCalls)
              // from its paired tool receipts, and never swallow the only user instruction +
              // active tool batch when there is no earlier settled tool round.
              const tailAfterUser = snapshot.messages.slice(latestUserIndex + 1);
              const lastAssistantToolCallOffset = tailAfterUser.findLastIndex(
                (message) => message.role === "assistant" && (message.toolCalls?.length ?? 0) > 0,
              );
              if (lastAssistantToolCallOffset > 0) {
                through = tailAfterUser
                  .slice(0, lastAssistantToolCallOffset)
                  .findLast(isSafeCompactionBoundary);
              }
            }
            if (!through)
              return {
                calibrationFactor: getContextCalibrationFactor(),
                messages: buildRuntimeModelContext(
                  snapshot.conversation,
                  snapshot.messages,
                  researchMode,
                  this.options.tools,
                  runtime,
                  this.now(),
                  Boolean(snapshot.run.target?.documentId),
                  snapshot.run.target?.url,
                ).messages,
              };
            const preflight =
              error instanceof ProviderStreamError &&
              error.providerCode === "context_window_preflight_overflow";
            const availableHistoryBudget = Math.max(
              0,
              Math.floor(
                resolveProviderContextCompactionThreshold(
                  resolveProviderContextWindow(provider.profile),
                  provider.profile.maxOutputTokens,
                  {
                    compactThresholdTokens: provider.profile.compactThresholdTokens,
                    compactThresholdRatio: provider.profile.compactThresholdRatio,
                  },
                ) / getContextCalibrationFactor(),
              ) - recoveryContext.fixedInputTokens,
            );
            // Use a low-watermark target (~30% of available history budget) so each
            // auto-compaction frees substantial headroom and avoids compacting every turn.
            const targetRecentHistoryBudget = Math.min(
              resolveRecentHistoryProjectionBudget(resolveProviderContextWindow(provider.profile)),
              Math.floor(availableHistoryBudget * 0.3),
            );
            const mode =
              (preflight || parseContextWindowUsage(error)?.promptTokens) &&
              targetRecentHistoryBudget >= 600
                ? "normal"
                : "super";
            await supervisor.transitionWith(
              initial.run.id,
              "compaction_requested",
              { throughMessageId: through.id, reason: "context-overflow" },
              (next) =>
                AgentRunSchema.parse({
                  ...next,
                  compactionRequestedThroughMessageId: through.id,
                  compactionRequestedMode: mode,
                  compactionRequestedReason: "context-overflow",
                  compactionRequestedHistoryBudget:
                    mode === "super" ? 0 : targetRecentHistoryBudget,
                }),
            );
            const compacted = await this.runRequestedCompaction(
              initial.run.id,
              active.controller.signal,
            );
            const recovered = compacted ?? (await this.requireSnapshot(initial.run.id));
            // Failed logical compaction is settled too; it must not be scheduled
            // a second time after a hard-budget-safe main request completes.
            if (!compacted) await this.clearCompactionRequest(initial.run.id);
            conversation = recovered.conversation;
            setMessages(recovered.messages);
            contextCalibrationByModel = ContextCalibrationMapSchema.parse(
              conversation.stats?.contextCalibrationByModel ?? {},
            );
            return {
              calibrationFactor: getContextCalibrationFactor(),
              messages: buildRuntimeModelContext(
                conversation,
                messages,
                researchMode,
                this.options.tools,
                runtime,
                this.now(),
                Boolean(run.target?.documentId),
                run.target?.url,
              ).messages,
            };
          },
          steering: active.steering,
          signal: active.controller.signal,
          retry: {
            maxRetries: MODEL_RETRY_MAX_RETRIES,
            retryBudgetMs: MODEL_RETRY_BUDGET_MS,
            responseStartTimeoutMs: MODEL_RESPONSE_START_TIMEOUT_MS,
            responseStartTimeoutRetries: MODEL_RESPONSE_START_TIMEOUT_RETRIES,
            preOutputTimeoutRetries: MODEL_PRE_OUTPUT_TIMEOUT_RETRIES,
            // A wrong API base fails the same way every attempt, so a cold-start transport failure
            // fails fast after 1 retry; once a model turn succeeds in this run, transient network
            // blips get full backoff retries while DNS failures stay fast-fail.
            transportFailureRetries: 1,
            establishedTransportFailureRetries: MODEL_ESTABLISHED_TRANSPORT_FAILURE_RETRIES,
            onRetry: async (error, delayMs, attempt, maxRetries) => {
              await this.options.supervisor.setActivity(
                initial.run.id,
                "retrying",
                `${safeErrorMessage(error).slice(0, 120)}（${attempt}/${maxRetries}，${Math.max(0, Math.round(delayMs / 1000))} 秒后重试）`,
              );
            },
          },
          onInterruptedUsage: async (usage, durationMs, estimatedPromptTokens) => {
            await updateConversationUsage({
              accumulateWhilePending: true,
              usage: usageCounters(usage),
              latencyMs: durationMs,
              estimatedPromptTokens,
            });
          },
          maxTurns,
          ...(active.timeBudgetMs === undefined ? {} : { timeBudgetMs: active.timeBudgetMs }),
          maxToolCalls: researchMode
            ? maxTurns
            : Math.min(
                RUNTIME_TURN_SAFETY_LIMIT,
                Math.max(1, Math.floor(this.options.maxToolCalls ?? RUNTIME_TURN_SAFETY_LIMIT)),
              ),
          parallelToolNames: PARALLEL_TOOL_NAMES,
          maxParallelTools: 3,
          transientMessages: [
            ...active.transientMessages,
            ...preparedContext.transient,
            ...followUpDeltaTransient,
          ],
          checkpoint: handleCheckpoint,
          verifyAuthority: () => this.verifyOrRecoverConversationLease(conversationId),
        });
        run = await currentRun();
        if (
          (result.status === "completed" || result.status === "empty-response") &&
          (await this.queue.listPending(run.conversationId)).length > 0
        ) {
          break;
        }

        if (
          result.awaitingUser ||
          (result.independentWait && result.status === "completed" && !active.steering.hasPending())
        )
          break;
        const continuation = await this.decideAutoSteering(
          run,
          messages,
          provider.profile,
          active.controller.signal,
          result.status,
          (controller) => {
            if (controller === undefined) delete active.autoSteeringJudge;
            else active.autoSteeringJudge = controller;
          },
        );
        if (continuation === USER_STEERING_INTERRUPTED_JUDGE) continue;
        if (!continuation) break;
        run = await this.persistAutoSteering(run.id, continuation);
        active.steering.push(continuation.instruction, autoSteeringPromptEnvelope(continuation));
      }
      run = await currentRun();
      if (result.status === "completed" || result.status === "empty-response") {
        if (result.status === "completed") await finalizeLatestAssistant("success");
        if (mode === "start" && this.options.autoNameConversations && !result.awaitingUser) {
          await startTitle();
        }
        const authority = this.durableConversationLease.authority(conversationId);
        if (authority) {
          await this.options.supervisor.transitionWithConversationLease(
            run.id,
            conversationId,
            authority,
            "completed",
            {},
            undefined,
            this.now(),
          );
        }
      } else {
        failureMessage = result.incompleteReason ?? result.status;
        await finalizeLatestAssistant(
          result.status === "incomplete-response" ? "error" : "limit",
          undefined,
          result.incompleteReason,
        );
        const authority = this.durableConversationLease.authority(conversationId);
        if (authority) {
          await this.options.supervisor.transitionWithConversationLease(
            run.id,
            conversationId,
            authority,
            "failed",
            result.status === "incomplete-response"
              ? { message: failureMessage }
              : { limit: result.status },
            undefined,
            this.now(),
          );
        }
      }
    } catch (cause) {
      const current = await this.options.supervisor.getRun(initial.run.id);
      if (!current) return;
      if (cause instanceof ApprovalPause) return;
      let leaseValid = false;
      try {
        leaseValid = await this.verifyOrRecoverConversationLease(conversationId);
      } catch {
        leaseValid = false;
      }
      if (!leaseValid) return;
      if (
        active.controller.signal.aborted ||
        (cause instanceof DOMException && cause.name === "AbortError") ||
        (typeof cause === "object" && cause !== null && "code" in cause && cause.code === "ABORTED")
      ) {
        await finalizeLatestAssistant("aborted").catch(() => undefined);
        if (!terminalStatuses.has(current.status)) {
          const authority = this.durableConversationLease.authority(conversationId);
          if (authority) {
            // The stop path may have already moved this run to its terminal state while this
            // catch was waiting on the lease; that stop is authoritative and not a failure.
            await this.options.supervisor
              .transitionWithConversationLease(
                current.id,
                conversationId,
                authority,
                "aborted",
                { source: "user" },
                undefined,
                this.now(),
              )
              .catch((error: unknown) => {
                if (!(error instanceof RunTransitionError)) throw error;
              });
          }
        }
        return;
      }
      if (terminalStatuses.has(current.status)) return;
      failureMessage = sanitizeTaskErrorMessage(cause, "Agent workflow failed");
      await finalizeLatestAssistant("error", failureMessage).catch(() => undefined);
      await saveMessage(failureNotice(initial.conversation.id, failureMessage, this.now())).catch(
        () => undefined,
      );
      const authority = this.durableConversationLease.authority(conversationId);
      if (!authority) return;
      const failedRun = await this.options.supervisor.transitionWithConversationLease(
        current.id,
        conversationId,
        authority,
        "failed",
        { message: failureMessage },
        undefined,
        this.now(),
      );
      if (!failedRun) return;
      const retryMessage = [...messages].reverse().find((message) => message.role === "user");
      await this.options.supervisor.transitionWithConversationLease(
        current.id,
        conversationId,
        authority,
        "task_error_recorded",
        {
          taskError: {
            message: failureMessage,
            at: this.now(),
            retry:
              retryMessage === undefined
                ? { kind: "source" }
                : { kind: "rerun", messageId: retryMessage.id },
          },
        },
        undefined,
        this.now(),
      );
    } finally {
      // Cancel any title generation once the normal run finishes.
      titleController.abort();
      const finalization = await finalizeRunStorageWithin({
        verifyLease: () => this.verifyOrRecoverConversationLease(conversationId),
        persist: async () => {
          const authority = this.durableConversationLease.authority(conversationId);
          if (!authority) return false;
          const settled = await this.conversations.patchConversation(
            conversationId,
            (currentConversation) => {
              const task = currentConversation.stats?.taskUsage;
              if (!task?.pending) return null;
              return ConversationSchema.parse({
                ...currentConversation,
                stats: {
                  ...currentConversation.stats,
                  taskUsage: {
                    ...task,
                    pending: false,
                    tokensComplete: false,
                    lastLatencyMs: null,
                  },
                },
                revision: currentConversation.revision + 1,
                updatedAt: this.now(),
              });
            },
            { lease: authority, bumpRevision: false, alwaysPersist: true },
          );
          if (!settled) return false;
          conversation = settled;
          return true;
        },
        flush: () => true,
        releaseLease: () => this.durableConversationLease.release(conversationId),
      });
      if (!finalization.ok) {
        const authority = this.durableConversationLease.authority(conversationId);
        this.durableConversationLease.abandon(conversationId);
        const message =
          finalization.stage === "release"
            ? "会话已保存，但运行租约释放未确认"
            : finalization.leaseValid === false
              ? "会话租约已失效，最终状态未提交"
              : "会话最终状态未确认保存";
        if (finalization.leaseValid === true && authority) {
          await this.options.supervisor
            .transitionWithConversationLease(
              initial.run.id,
              conversationId,
              authority,
              "task_error_recorded",
              {
                taskError: {
                  message,
                  at: this.now(),
                  retry: { kind: finalization.stage === "release" ? "source" : "save" },
                },
              },
              undefined,
              this.now(),
            )
            .catch(() => undefined);
        }
      }
      const terminal = await this.options.supervisor.getRun(initial.run.id);
      const reflection =
        terminal?.status === "failed" &&
        terminal.researchMode !== true &&
        failureMessage &&
        this.options.reflectOnFailure;
      if (reflection)
        this.recordTrajectory(initial.run.id, "run.auxiliary.start", {
          kind: "failure_reflection",
        });
      if (finalization.persisted) await this.notifyRunTerminal(initial.run.id);
      if (terminal && failureMessage && reflection) {
        try {
          await reflection(terminal, messages, failureMessage, provider.profile).catch(
            () => undefined,
          );
        } finally {
          this.recordTrajectory(initial.run.id, "run.auxiliary.end", {
            kind: "failure_reflection",
          });
        }
      } else if (
        terminal?.status === "completed" &&
        terminal.researchMode !== true &&
        this.options.onRunCompleted
      ) {
        void this.options
          .onRunCompleted(terminal, messages, provider.profile)
          .catch(() => undefined);
      }
    }
  }

  private async nameInitialConversation(
    initial: AgentSessionSnapshot,
    provider: ModelProvider,
    signal: AbortSignal,
  ): Promise<void> {
    if (signal.aborted) return;
    const headPage = await this.conversations.loadMessagePage(initial.conversation.id, {
      beforeSeq: 11,
      limit: 10,
    });
    if (headPage.messages.length === 0) return;
    const firstUser = headPage.messages.find((message) => message.role === "user");
    const firstAssistant = headPage.messages.find(
      (message) =>
        message.role === "assistant" &&
        (message.content.trim().length > 0 ||
          message.reasoning?.trim().length ||
          message.toolCalls?.some((toolCall) => toolCall.name.trim().length)),
    );
    if (!firstUser) return;
    const initialTitle = initial.conversation.title;
    const initialTitleSource = normalizeConversationTitleSource(
      initial.conversation.titleSource,
      initialTitle,
    );
    if (initialTitleSource !== "default") return;
    const assistantParts = firstAssistant
      ? [
          firstAssistant.content.trim()
            ? `Assistant: ${truncateConversationTitleExcerpt(firstAssistant.content, 200)}`
            : "",
          !firstAssistant.content.trim() && firstAssistant.reasoning?.trim()
            ? `Assistant reasoning: ${truncateConversationTitleExcerpt(firstAssistant.reasoning, 200)}`
            : "",
          firstAssistant.toolCalls?.length
            ? `Tools: ${firstAssistant.toolCalls
                .map((toolCall) => toolCall.name.trim())
                .filter(Boolean)
                .slice(0, 8)
                .join(", ")}`
            : "",
        ].filter(Boolean)
      : [];
    const excerpt = `User: ${truncateConversationTitleExcerpt(firstUser.content, 200)}\n${assistantParts.join("\n")}`;
    let generated = "";
    let titleRequestError: unknown;
    const startedAt = this.now();
    for (let attempt = 0; attempt <= 1; attempt += 1) {
      if (signal.aborted) return;
      generated = "";
      let completed = false;
      const timeoutSignal = AbortSignal.timeout(CONVERSATION_TITLE_TIMEOUT_MS);
      const requestSignal = AbortSignal.any([signal, timeoutSignal]);
      try {
        for await (const event of provider.stream(
          {
            messages: [
              { role: "system", content: CONVERSATION_TITLE_PROMPT },
              { role: "user", content: excerpt },
            ],
            tools: [],
            maxOutputTokens: 512,
          },
          requestSignal,
        )) {
          if (event.type === "text") generated += event.delta;
          if (event.type === "finish") completed = isNormalModelCompletion(event.reason);
        }
        if (!completed) throw new Error("Conversation title response was incomplete");
        titleRequestError = undefined;
        break;
      } catch (error) {
        titleRequestError = error;
        if (signal.aborted) return;
        const retryable =
          (error instanceof ProviderStreamError && error.retryable) ||
          (typeof error === "object" &&
            error !== null &&
            "retryable" in error &&
            (error as { retryable?: unknown }).retryable === true) ||
          (timeoutSignal.aborted && !signal.aborted);
        const remaining = CONVERSATION_TITLE_RETRY_BUDGET_MS - (this.now() - startedAt);
        if (attempt >= 1 || !retryable || remaining <= 0) break;
        const waitMs = Math.min(1_000, Math.max(0, remaining));
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(resolve, waitMs);
          const onAbort = () => {
            clearTimeout(timer);
            signal.removeEventListener("abort", onAbort);
            reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
          };
          signal.addEventListener("abort", onAbort, { once: true });
          if (signal.aborted) onAbort();
        });
      }
    }
    if (titleRequestError && !generated) {
      console.info("[duoflow] 自动命名请求失败，将使用本地标题兜底:", {
        runId: initial.run.id,
        message: safeErrorMessage(titleRequestError),
      });
    }
    const title =
      normalizeConversationTitle(generated) ||
      deriveConversationTitleFromUserText(firstUser.content);
    if (!title || signal.aborted) return;
    const saved = await this.conversationLease.run(initial.conversation.id, async () => {
      if (signal.aborted) return false;
      const authority = this.durableConversationLease.authority(initial.conversation.id);
      if (!authority) return false;
      let didUpdate = false;
      await this.conversations.patchConversation(
        initial.conversation.id,
        (currentConversation) => {
          if (
            signal.aborted ||
            normalizeConversationTitleSource(
              currentConversation.titleSource,
              currentConversation.title,
            ) !== "default"
          ) {
            return null;
          }
          didUpdate = true;
          return ConversationSchema.parse({
            ...currentConversation,
            title,
            titleSource: "auto",
            updatedAt: this.now(),
            revision: currentConversation.revision + 1,
          });
        },
        { lease: authority },
      );
      return didUpdate;
    });
    // Notify open surfaces while the current run is waiting on a tool or another model turn.
    // A concurrently completed/paused run already sends its own terminal update.
    if (saved && !signal.aborted) {
      await this.options.supervisor
        .transition(initial.run.id, "transcript_updated", {
          titleUpdated: true,
        })
        .catch(() => undefined);
    }
  }

  private async verifyOrRecoverConversationLease(conversationId: ConversationId): Promise<boolean> {
    try {
      if (await this.durableConversationLease.verify(conversationId)) return true;
      if (await this.durableConversationLease.recover(conversationId, "running")) return true;
      const failure = this.durableConversationLease.leaseFailure(conversationId);
      if (failure?.reason === "storage-error") {
        throw new Error("会话租约恢复时浏览器存储异常", { cause: failure.error });
      }
      return false;
    } catch (error) {
      if (error instanceof Error && error.message === "会话租约恢复时浏览器存储异常") {
        throw error;
      }
      throw new Error("会话租约恢复时浏览器存储异常", { cause: error });
    }
  }

  private async runRequestedCompaction(
    runId: AgentRun["id"],
    runningSignal?: AbortSignal,
  ): Promise<AgentSessionSnapshot | undefined> {
    return this.compaction.runRequestedCompaction(runId, runningSignal);
  }

  private async clearCompactionRequest(runId: AgentRun["id"]): Promise<void> {
    return this.compaction.clearCompactionRequest(runId);
  }

  private async requireQueuedInstruction(
    runId: AgentRun["id"],
    instructionId: QueuedInstructionId,
  ): Promise<QueuedInstruction> {
    const snapshot = await this.requireSnapshot(runId);
    const instruction = (await this.queue.listPending(snapshot.conversation.id)).find(
      ({ id }) => id === instructionId,
    );
    if (!instruction) throw domainError("NOT_FOUND", "Queued instruction not found");
    return instruction;
  }

  private async continueQueuedInstruction(
    runId: AgentRun["id"],
    options: {
      manual?: boolean;
      target?: PageTarget;
      unbound?: boolean;
      waitForCompletion?: boolean;
    } = {},
  ): Promise<AgentSessionSnapshot | undefined> {
    const snapshot = await this.getSnapshot(runId);
    const target = options.unbound === true ? undefined : (options.target ?? snapshot?.run.target);
    if (
      !snapshot ||
      (options.unbound !== true && snapshot.run.contextScope !== "unbound" && !target?.documentId)
    )
      return undefined;
    const manualRestart =
      options.manual === true && ["failed", "aborted"].includes(snapshot.run.status);
    if (snapshot.run.status !== "completed" && !manualRestart) return undefined;
    if (
      snapshot.messages.some(
        (m) => m.userInput && ["pending", "filling"].includes(m.userInput.status),
      )
    )
      return undefined;
    if (await this.automation.isFrozen(snapshot.conversation.id)) return;
    const claim = await this.queue.claimNext(snapshot.conversation.id, crypto.randomUUID());
    if (!claim) return undefined;
    const { instruction: next, claimId } = claim;
    const plannedRunId = RunIdSchema.parse(createId("run"));
    let committed = false;
    try {
      const continued = await this.continueDraft(
        runId,
        next.content,
        target,
        next.artifactIds,
        undefined,
        { runId: plannedRunId, instructionId: next.id, claimId },
        "user",
        next.researchMode,
      );
      committed = true;
      if (options.waitForCompletion === false) return continued;
      await this.waitForIdle(continued.run.id);
      return continued;
    } catch (error) {
      if (!committed) {
        await this.queue.releaseClaim(snapshot.conversation.id, next.id, claimId);
      }
      throw error;
    }
  }

  private async notifyRunTerminal(runId: AgentRun["id"]): Promise<void> {
    if (!this.options.onRunTerminal) return;
    const run = await this.options.supervisor.getRun(runId);
    if (!run || !terminalStatuses.has(run.status)) return;
    await this.options
      .onRunTerminal(run.id, run.status as "completed" | "failed" | "aborted")
      .catch(() => undefined);
  }

  private async decideAutoSteering(
    run: AgentRun,
    messages: readonly CanonicalMessage[],
    profile: ProviderProfile,
    signal: AbortSignal,
    stopReason: RunAgentResult["status"],
    registerJudgeController?: (controller: AbortController | undefined) => void,
  ): Promise<AutoSteeringContinuation | typeof USER_STEERING_INTERRUPTED_JUDGE | undefined> {
    return decideAutoSteeringRun(
      {
        options: this.options,
        conversations: this.conversations,
        queue: this.queue,
        automation: this.automation,
        now: this.now,
      },
      run,
      messages,
      profile,
      signal,
      stopReason,
      registerJudgeController,
    );
  }

  private persistAutoSteering(
    runId: AgentRun["id"],
    continuation: AutoSteeringContinuation,
  ): Promise<AgentRun> {
    return persistAutoSteeringTransition(
      { options: this.options, now: this.now },
      runId,
      continuation,
    );
  }

  private clearPendingAutoSteering(runId: AgentRun["id"]): Promise<AgentRun> {
    return clearPendingAutoSteeringTransition(this.options, runId);
  }

  private async providerFor(run: AgentRun): Promise<ModelProvider> {
    return this.options.createProvider(await this.loadRunProviderProfile(run));
  }

  private async checkpoint(
    runId: AgentRun["id"],
    checkpoint: AgentCheckpoint,
    saveMessage: (message: CanonicalMessage) => Promise<boolean | void>,
    updateConversationUsage: (update: ConversationUsageUpdate) => Promise<void>,
    updateAssistantToolCallStatus: (
      toolCallId: string,
      status: ToolCallStatus,
      trace?: { durationMs?: number; targetName?: string },
    ) => Promise<void>,
  ): Promise<void> {
    const checkpointUsage =
      (checkpoint.type === "assistant" || checkpoint.type === "empty-response") &&
      checkpoint.usage !== undefined
        ? usageCounters(checkpoint.usage)
        : undefined;
    switch (checkpoint.type) {
      case "model-request":
        await updateConversationUsage({
          requestStarted: true,
          estimatedPromptTokens: checkpoint.estimatedPromptTokens,
          contextWindow: checkpoint.contextWindow,
          latencyMs: 0,
        });
        await this.options.supervisor.transition(runId, "transcript_updated", {
          usage: "request-started",
        });
        return;
      case "steering": {
        const currentRun = await this.options.supervisor.getRun(runId);
        if (!currentRun) throw domainError("NOT_FOUND", "Run not found");
        const activeWindow = await this.conversations.loadActiveWindow(currentRun.conversationId);
        const cycle = activeWindow ? currentTaskCycleId(activeWindow.messages) : undefined;
        await saveMessage(
          CanonicalMessageSchema.parse({
            ...checkpoint.message,
            ...(cycle ? { taskCycleId: cycle } : {}),
          }),
        );
        await this.options.supervisor.transition(runId, "transcript_updated", {
          messageId: checkpoint.message.id,
        });
        if ((await this.options.supervisor.getRun(runId))?.pendingAutoSteering) {
          await this.clearPendingAutoSteering(runId);
        }
        return;
      }
      case "assistant-stream": {
        const persisted = await saveMessage(checkpoint.message);
        if (persisted !== false) {
          await this.options.supervisor.notifyTranscriptUpdated(runId, {
            streamingCheckpoint: true,
            messageId: checkpoint.message.id,
          });
        }
        return;
      }
      case "assistant": {
        await saveMessage(
          CanonicalMessageSchema.parse({
            ...checkpoint.message,
            traceDurationMs: checkpoint.durationMs,
          }),
        );
        await updateConversationUsage({
          estimatedPromptTokens: checkpoint.estimatedPromptTokens,
          latencyMs: checkpoint.durationMs,
          ...(checkpointUsage === undefined ? {} : { usage: checkpointUsage }),
        });
        // Lane 0 (zero-LLM fast-lane) and Lane 2 (Live WebSocket) bypass `wrappedProvider`, so
        // the run may still be in `running` rather than `waiting_model`. Emit `model_requested`
        // first so the run-machine transition `running -> waiting_model -> running` stays valid.
        if ((await this.options.supervisor.getRun(runId))?.status === "running") {
          await this.options.supervisor.transition(runId, "model_requested", {
            source: "vision-stream",
          });
        }
        await this.options.supervisor.transitionWith(
          runId,
          "model_completed",
          {
            messageId: checkpoint.message.id,
            ...(checkpointUsage === undefined ? {} : { usage: checkpointUsage }),
            durationMs: checkpoint.durationMs,
          },
          (next) =>
            AgentRunSchema.parse({
              ...next,
              usage: {
                turns: next.usage.turns + 1,
                inputTokens: next.usage.inputTokens + (checkpointUsage?.inputTokens ?? 0),
                outputTokens: next.usage.outputTokens + (checkpointUsage?.outputTokens ?? 0),
                totalTokens: next.usage.totalTokens + (checkpointUsage?.totalTokens ?? 0),
                lastTurnMs: checkpoint.durationMs,
              },
            }),
        );
        return;
      }
      case "empty-response": {
        await saveMessage(
          emptyResponseNotice((await this.requireSnapshot(runId)).conversation.id, this.now()),
        );
        await updateConversationUsage({
          estimatedPromptTokens: checkpoint.estimatedPromptTokens,
          latencyMs: checkpoint.durationMs,
          ...(checkpointUsage === undefined ? {} : { usage: checkpointUsage }),
        });
        if ((await this.options.supervisor.getRun(runId))?.status === "running") {
          await this.options.supervisor.transition(runId, "model_requested", {
            source: "vision-stream",
          });
        }
        await this.options.supervisor.transitionWith(
          runId,
          "model_completed",
          {
            emptyResponse: true,
            ...(checkpointUsage === undefined ? {} : { usage: checkpointUsage }),
            durationMs: checkpoint.durationMs,
          },
          (next) =>
            AgentRunSchema.parse({
              ...next,
              usage: {
                turns: next.usage.turns + 1,
                inputTokens: next.usage.inputTokens + (checkpointUsage?.inputTokens ?? 0),
                outputTokens: next.usage.outputTokens + (checkpointUsage?.outputTokens ?? 0),
                totalTokens: next.usage.totalTokens + (checkpointUsage?.totalTokens ?? 0),
                lastTurnMs: checkpoint.durationMs,
              },
            }),
        );
        return;
      }
      case "notice":
        await saveMessage(checkpoint.message);
        return;
      case "tool-planned": {
        const snapshot = this.options.classifyToolCapability
          ? await this.requireSnapshot(runId)
          : undefined;
        const plannedCall = snapshot
          ? await this.withEffectiveCapability(checkpoint.call, {
              mode: snapshot.run.mode,
              site: snapshot.run.target?.url ?? "about:blank",
              ...(snapshot.conversation.siteOrigin === undefined
                ? {}
                : { workspaceOrigin: snapshot.conversation.siteOrigin }),
              ...(snapshot.run.fullAccessEnabled === undefined
                ? {}
                : { fullAccessEnabled: snapshot.run.fullAccessEnabled }),
              source: snapshot.run.source ?? "user",
              surface: "agent",
              conversationId: snapshot.run.conversationId,
              sessionId: snapshot.run.conversationId,
              researchMode: snapshot.run.researchMode === true,
              ...(snapshot.run.target === undefined ? {} : { target: snapshot.run.target }),
            })
          : checkpoint.call;
        await this.toolCalls.save(
          (await this.options.toolCallProtection?.protect(plannedCall)) ?? plannedCall,
        );
        await this.options.supervisor.transitionWith(
          runId,
          "tool_planned",
          { toolCallId: checkpoint.call.id, name: checkpoint.call.name },
          (next) => addActiveToolCall(next, checkpoint.call.id),
        );
        await this.options.supervisor.setActivity(runId, "tool", checkpoint.call.name);
        return;
      }
      case "tool-result": {
        const result = checkpoint.result;
        const storedCall =
          (await this.options.toolCallProtection?.protect(checkpoint.call)) ?? checkpoint.call;
        const executionRecord = await this.toolCalls.get(checkpoint.call.id);
        const sameExecutionIdentity =
          executionRecord?.runId === checkpoint.call.runId &&
          executionRecord.name === checkpoint.call.name &&
          executionRecord.definitionDigest === checkpoint.call.definitionDigest;
        const grantId = sameExecutionIdentity ? executionRecord?.approvalGrantId : undefined;
        const effectiveCapability =
          storedCall.effectiveCapability ??
          (sameExecutionIdentity ? executionRecord?.effectiveCapability : undefined);
        await this.toolCalls.save(
          ToolCallSchema.parse({
            ...storedCall,
            ...(effectiveCapability === undefined ? {} : { effectiveCapability }),
            ...(grantId === undefined ? {} : { approvalGrantId: grantId }),
            status: result.ok ? "committed" : "failed",
            ...(result.observation === undefined ? {} : { observation: result.observation }),
            ...(result.artifactIds === undefined ? {} : { artifactIds: result.artifactIds }),
            updatedAt: this.now(),
          }),
        );
        await saveMessage(checkpoint.message);
        const targetName = traceTargetName(checkpoint.call);
        await updateAssistantToolCallStatus(
          checkpoint.call.idempotencyKey,
          result.ok ? "committed" : "failed",
          {
            ...(checkpoint.durationMs === undefined ? {} : { durationMs: checkpoint.durationMs }),
            ...(targetName === undefined ? {} : { targetName }),
          },
        );
        const runBeforeCommit = await this.options.supervisor.getRun(runId);
        const recoveryPayload =
          runBeforeCommit?.status === "waiting_document" && !runBeforeCommit.target?.documentId
            ? {
                target:
                  (runBeforeCommit.target
                    ? this.options.resolveFallbackDocumentTarget?.(
                        runBeforeCommit.target.tabId,
                        runBeforeCommit.target.frameId ?? 0,
                      )
                    : undefined) ?? null,
              }
            : {};
        await this.options.supervisor.transitionWith(
          runId,
          "tool_committed",
          { toolCallId: checkpoint.call.id, ok: result.ok, ...recoveryPayload },
          (next) => removeActiveToolCall(next, checkpoint.call.id),
        );
        await this.options.toolCallProtection?.clear(checkpoint.call.id);
        return;
      }
    }
  }

  private async withEffectiveCapability(
    call: ToolCall,
    context: DispatchContext,
  ): Promise<ToolCall> {
    return this.recovery.withEffectiveCapability(call, context);
  }

  private async currentToolDefinitionMatches(call: ToolCall): Promise<boolean> {
    return this.recovery.currentToolDefinitionMatches(call);
  }

  private async commitRecoveredTool(
    snapshot: AgentSessionSnapshot,
    provider: ModelProvider,
    call: ToolCall,
    result: DispatchResult,
    resume = true,
  ): Promise<void> {
    return this.recovery.commitRecoveredTool(snapshot, provider, call, result, resume);
  }

  private async finalizeUncertainToolFailure(
    snapshot: AgentSessionSnapshot,
    call: ToolCall,
    error: unknown,
    durationMs: number,
  ): Promise<void> {
    return this.recovery.finalizeUncertainToolFailure(snapshot, call, error, durationMs);
  }

  private isManualLiveOccupyingTab(tabId: number, excludeConversationId?: ConversationId): boolean {
    return this.manualLive.isManualLiveOccupyingTab(tabId, excludeConversationId);
  }

  private assertNoActiveManualLive(conversationId?: ConversationId, tabId?: number): void {
    this.manualLive.assertNoActiveManualLive(conversationId, tabId);
  }

  private isManualLiveRun(runId: AgentRun["id"]): boolean {
    return this.manualLive.isManualLiveRun(runId);
  }

  getManualLiveState(): ManualLiveStateSnapshot {
    return this.manualLive.getManualLiveState();
  }

  async handleTabActivated(tabId: number): Promise<void> {
    return this.manualLive.handleTabActivated(tabId);
  }

  async handleTabNavigated(
    tabId: number,
    nextUrl: string | undefined,
    nextTitle?: string | undefined,
    isActive?: boolean | undefined,
  ): Promise<void> {
    return this.manualLive.handleTabNavigated(tabId, nextUrl, nextTitle, isActive);
  }

  handleTabTitleUpdated(tabId: number, nextTitle: string | undefined): void {
    this.manualLive.handleTabTitleUpdated(tabId, nextTitle);
  }

  private getOrCreateLiveHandoffState(conversationId: ConversationId): LiveHandoffSessionState {
    return this.manualLive.getOrCreateLiveHandoffState(conversationId);
  }

  declineLiveHandoff(conversationId: ConversationId): { declinedInSession: true } {
    return this.manualLive.declineLiveHandoff(conversationId);
  }

  getLiveHandoffSessionState(conversationId: ConversationId): LiveHandoffSessionState {
    return this.manualLive.getLiveHandoffSessionState(conversationId);
  }

  private async resolveLiveHandoffAvailability(
    target: PageTarget | undefined,
    fallbackProfile?: ProviderProfile | undefined,
  ): Promise<{ exposed: boolean; configured: boolean; defaultModel: string }> {
    return this.manualLive.resolveLiveHandoffAvailability(target, fallbackProfile);
  }

  private async handleRequestLiveHandoffToolCall(
    call: ToolCall,
    run: AgentRun,
    messages: readonly CanonicalMessage[],
    fallbackProfile?: ProviderProfile | undefined,
  ): Promise<DispatchResult> {
    return this.manualLive.handleRequestLiveHandoffToolCall(call, run, messages, fallbackProfile);
  }

  async startManualLive(input: {
    target?: PageTarget | undefined;
    conversationId?: ConversationId | undefined;
    runId?: AgentRun["id"] | undefined;
    mode?: RunMode | undefined;
    recommendedMode?: LiveHandoffMode | undefined;
  }): Promise<{ live: ManualLiveStateSnapshot; snapshot: AgentSessionSnapshot }> {
    return this.manualLive.startManualLive(input);
  }

  async sendManualLiveMessage(input: {
    text: string;
    conversationId?: ConversationId | undefined;
    runId?: AgentRun["id"] | undefined;
  }): Promise<{ live: ManualLiveStateSnapshot; snapshot: AgentSessionSnapshot }> {
    return this.manualLive.sendManualLiveMessage(input);
  }

  setManualLiveMicrophone(enabled: boolean): ManualLiveStateSnapshot {
    return this.manualLive.setManualLiveMicrophone(enabled);
  }

  sendManualLiveAudio(base64Pcm16: string): boolean {
    return this.manualLive.sendManualLiveAudio(base64Pcm16);
  }

  endManualLiveAudio(): void {
    this.manualLive.endManualLiveAudio();
  }

  async stopManualLive(
    reason: ManualLiveStopReason = "user_stopped",
    errorMessage?: string,
  ): Promise<ManualLiveStateSnapshot> {
    return this.manualLive.stopManualLive(reason, errorMessage);
  }
}
