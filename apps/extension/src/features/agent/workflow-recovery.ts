import { type ModelProvider, type RunAgentResult, SteeringQueue } from "@duoflow/agent-core";
import {
  type AgentRun,
  type AgentSessionSnapshot,
  type CanonicalMessage,
  CanonicalMessageSchema,
  type Conversation,
  ConversationSchema,
  createId,
  domainError,
  MessageIdSchema,
  type ProviderProfile,
  type ToolCall,
  ToolCallSchema,
  type ToolCapability,
  toolDefinitionDigest,
} from "@duoflow/contracts";
import type {
  ConversationAutomationRepository,
  ConversationRepository,
  ToolCallRepository,
} from "../../platform/storage/repositories";
import type { ConversationLeaseCoordinator } from "../supervisor/conversation-lease";
import { KeyedRunLease } from "../supervisor/run-lease";
import {
  createToolFileReadBudgetState,
  type DispatchContext,
  type DispatchResult,
} from "../tools/dispatcher";
import type { ManualLiveStopReason } from "../vision-stream/manual-live-session";
import { selectCanonicalRunsByConversation } from "./canonical-run";
import type { RunQueueRepository } from "./run-queue";
import { currentTaskCycleId } from "./task-usage";
import { pendingAutoSteeringContinuation } from "./workflow-auto-steering";
import {
  activeToolCallIds,
  addActiveToolCall,
  canonicalToolCallTrace,
  failureNotice,
  isConversationRevisionConflict,
  recoveredCanonicalToolCall,
  recoveredToolMessage,
  removeActiveToolCall,
  sanitizeTaskErrorMessage,
} from "./workflow-context";
import {
  type ActiveRun,
  type AgentWorkflowOptions,
  type AutoSteeringContinuation,
  PARALLEL_TOOL_NAMES,
  terminalStatuses,
  USER_STEERING_INTERRUPTED_JUDGE,
} from "./workflow-types";

export interface WorkflowRecoveryHost {
  options: AgentWorkflowOptions;
  conversations: ConversationRepository;
  automation: ConversationAutomationRepository;
  toolCalls: ToolCallRepository;
  queue: RunQueueRepository;
  conversationLease: KeyedRunLease<Conversation["id"]>;
  durableConversationLease: ConversationLeaseCoordinator;
  active: Map<AgentRun["id"], ActiveRun>;
  now: () => number;
  isManualLiveRun(runId: AgentRun["id"]): boolean;
  stopManualLive(reason?: ManualLiveStopReason, errorMessage?: string): Promise<unknown>;
  getSnapshot(runId: AgentRun["id"]): Promise<AgentSessionSnapshot | undefined>;
  requireSnapshot(runId: AgentRun["id"]): Promise<AgentSessionSnapshot>;
  getPendingApproval(runId: AgentRun["id"]): Promise<ToolCall | undefined>;
  lookupTabInfo(tabId: number): Promise<{ title?: string; url?: string } | undefined>;
  loadRunProviderProfile(run: AgentRun): Promise<ProviderProfile>;
  resumeAutomation(conversationId: Conversation["id"]): Promise<void>;
  runRequestedCompaction(
    runId: AgentRun["id"],
    runningSignal?: AbortSignal,
  ): Promise<AgentSessionSnapshot | undefined>;
  continueQueuedInstruction(runId: AgentRun["id"]): Promise<unknown>;
  decideAutoSteering(
    run: AgentRun,
    messages: readonly CanonicalMessage[],
    profile: ProviderProfile,
    signal: AbortSignal,
    stopReason: RunAgentResult["status"],
    registerJudgeController?: (controller: AbortController | undefined) => void,
  ): Promise<AutoSteeringContinuation | typeof USER_STEERING_INTERRUPTED_JUDGE | undefined>;
  persistAutoSteering(
    runId: AgentRun["id"],
    continuation: AutoSteeringContinuation,
  ): Promise<AgentRun>;
  clearPendingAutoSteering(runId: AgentRun["id"]): Promise<AgentRun>;
  launch(
    snapshot: AgentSessionSnapshot,
    provider: ModelProvider,
    mode: "start" | "recover" | "continue",
    initialAutoSteering?: AutoSteeringContinuation,
  ): void;
  recordTrajectory(runId: AgentRun["id"], type: string, data: unknown): void;
  verifyOrRecoverConversationLease(conversationId: Conversation["id"]): Promise<boolean>;
  notifyRunTerminal(runId: AgentRun["id"]): Promise<void>;
}

export class WorkflowRecoveryManager {
  private readonly recovering = new Set<AgentRun["id"]>();
  private readonly recoveryLease = new KeyedRunLease<AgentRun["id"]>();

  constructor(private readonly host: WorkflowRecoveryHost) {}

  async recover(): Promise<void> {
    await this.host.queue.recoverClaims();
    const canonicalRuns = [
      ...selectCanonicalRunsByConversation(await this.host.options.supervisor.listRuns()).values(),
    ];
    await Promise.all(
      canonicalRuns
        .filter((run) => !terminalStatuses.has(run.status))
        .map((run) => this.recoverRun(run.id)),
    );
    for (const run of canonicalRuns
      .filter((candidate) => terminalStatuses.has(candidate.status))
      .sort((left, right) => left.updatedAt - right.updatedAt)) {
      await this.host.runRequestedCompaction(run.id);
      if (run.status === "completed") await this.host.continueQueuedInstruction(run.id);
    }
  }

  async recoveryPending(runId: AgentRun["id"]): Promise<boolean> {
    if (
      this.host.active.has(runId) ||
      this.recovering.has(runId) ||
      this.host.isManualLiveRun(runId)
    ) {
      return false;
    }
    const run = await this.host.options.supervisor.getRun(runId);
    if (!run || terminalStatuses.has(run.status) || run.providerProfileId === "gemini-live-manual")
      return false;
    if (await this.host.automation.isFrozen(run.conversationId)) return false;
    if (run.status === "paused") {
      return (await this.host.getPendingApproval(runId)) === undefined;
    }
    if (run.status !== "created")
      return !!(await this.host.conversations.getHeader(run.conversationId));
    const tail = await this.host.conversations.loadMessagePage(run.conversationId, {
      limit: 1,
      hydrateBlobs: false,
    });
    return tail.messages.at(-1)?.role === "user";
  }

  async resolveRecovery(
    runId: AgentRun["id"],
    decision: "resume" | "discard",
  ): Promise<AgentSessionSnapshot> {
    if (this.host.isManualLiveRun(runId)) {
      if (decision === "discard") {
        await this.host.stopManualLive("user_stopped");
      }
      return this.host.requireSnapshot(runId);
    }
    if (!(await this.recoveryPending(runId))) {
      // Idempotent handling: if the run already resumed (e.g. startup auto-recovery or
      // double-click raced the stale UI banner), returning the live snapshot is the right UX.
      if (decision === "resume" && (this.host.active.has(runId) || this.recovering.has(runId))) {
        return this.host.requireSnapshot(runId);
      }
      if (decision === "discard") {
        const current = await this.host.getSnapshot(runId);
        if (current && terminalStatuses.has(current.run.status)) return current;
      }
      throw domainError("INVALID_CONFIGURATION", "The run is not waiting for recovery");
    }
    const snapshot = await this.host.requireSnapshot(runId);
    if (
      (snapshot.run.status === "uncertain" || snapshot.run.status === "paused") &&
      decision === "resume"
    ) {
      throw domainError(
        "INVALID_CONFIGURATION",
        snapshot.run.status === "paused"
          ? "An interrupted approval cannot be resumed safely"
          : "An uncertain tool result cannot be resumed safely",
      );
    }
    if (decision === "discard") {
      await this.host.options.supervisor.transition(runId, "aborted", {
        source: "recovery-discarded",
      });
      await this.host.notifyRunTerminal(runId);
    } else {
      await this.host.resumeAutomation(snapshot.conversation.id);
      await this.recoverRun(runId);
    }
    return this.host.requireSnapshot(runId);
  }

  async recoverRun(runId: AgentRun["id"]): Promise<void> {
    return this.recoveryLease.run(runId, async () => {
      this.recovering.add(runId);
      try {
        await this.recoverRunLocked(runId);
      } finally {
        this.recovering.delete(runId);
      }
    });
  }

  private async recoverRunLocked(runId: AgentRun["id"]): Promise<void> {
    if (this.host.active.has(runId) || this.host.isManualLiveRun(runId)) return;
    const snapshot = await this.host.getSnapshot(runId);
    if (!snapshot || terminalStatuses.has(snapshot.run.status)) return;
    if (snapshot.run.providerProfileId === "gemini-live-manual") {
      // Manual Live sessions are ephemeral WebSocket streams; after a service worker restart
      // without an active liveController, finalize the orphaned Live run cleanly instead of
      // launching a normal REST agent run or leaving it stuck.
      await this.host.options.supervisor
        .transition(snapshot.run.id, "aborted", {
          source: "manual-live-sw-restarted",
        })
        .catch(() => undefined);
      await this.host.notifyRunTerminal(snapshot.run.id).catch(() => undefined);
      return;
    }
    if (await this.host.automation.isFrozen(snapshot.conversation.id)) return;
    const lastMessage = snapshot.messages.at(-1);
    if (snapshot.run.status === "created" && lastMessage?.role !== "user") return;
    // `paused` (awaiting user approval), `uncertain` (awaiting user recovery choice), and
    // `waiting_document` (awaiting navigation rebind) do not launch a model turn on SW restart;
    // skip before loading provider profiles so startup recovery never crashes on them.
    if (snapshot.run.status === "paused" || snapshot.run.status === "uncertain") {
      return;
    }
    if (snapshot.run.status === "waiting_document") {
      if (snapshot.run.target?.tabId !== undefined) {
        const tabInfo = await this.host.lookupTabInfo(snapshot.run.target.tabId);
        const tabUrl = tabInfo?.url;
        const stillWebPage =
          tabInfo !== undefined && (tabUrl === undefined || /^https?:\/\//iu.test(tabUrl));
        if (!stillWebPage) {
          await this.host.options.supervisor
            .transition(snapshot.run.id, "uncertain", {
              recovery: true,
              reason: "waiting-document-tab-unavailable",
            })
            .catch(() => undefined);
        }
      }
      return;
    }
    try {
      const profile = await this.host.loadRunProviderProfile(snapshot.run);
      const provider = this.host.options.createProvider(profile);
      const pendingAutoSteering = pendingAutoSteeringContinuation(snapshot.run);
      if (snapshot.run.status === "running" && pendingAutoSteering !== undefined) {
        const recovered = await this.host.options.supervisor.transition(
          snapshot.run.id,
          "runtime_recovered",
          { source: "service-worker", checkpoint: "auto-steering-pending" },
        );
        if (
          lastMessage?.role === "user" &&
          lastMessage.content === pendingAutoSteering.instruction
        ) {
          const applied = await this.host.clearPendingAutoSteering(recovered.id);
          this.host.launch({ ...snapshot, run: applied }, provider, "continue");
        } else {
          this.host.launch(
            { ...snapshot, run: recovered },
            provider,
            "continue",
            pendingAutoSteering,
          );
        }
        return;
      }
      if (
        snapshot.run.status === "running" &&
        lastMessage?.role === "assistant" &&
        lastMessage.toolCallIds.length === 0
      ) {
        let recovered = await this.host.options.supervisor.transition(
          snapshot.run.id,
          "runtime_recovered",
          { source: "service-worker", checkpoint: "assistant-complete" },
        );

        const continuation = await this.host.decideAutoSteering(
          recovered,
          snapshot.messages,
          profile,
          new AbortController().signal,
          "completed",
        );
        if (continuation && continuation !== USER_STEERING_INTERRUPTED_JUDGE) {
          recovered = await this.host.persistAutoSteering(recovered.id, continuation);
          this.host.launch({ ...snapshot, run: recovered }, provider, "continue", continuation);
          return;
        }
        await this.host.options.supervisor.transition(snapshot.run.id, "completed", {
          recovered: true,
        });
        await this.host.notifyRunTerminal(snapshot.run.id);
        return;
      }
      if (snapshot.run.activeToolCallId !== undefined) {
        const call = await this.host.toolCalls.get(snapshot.run.activeToolCallId);
        if (
          call &&
          this.recoveryReplayPolicy(call) === "reconcile" &&
          (await this.currentToolDefinitionMatches(call)) &&
          (call.name === "navigate" || call.name === "go_back") &&
          snapshot.run.status === "running" &&
          snapshot.run.target?.documentId
        ) {
          await this.host.options.supervisor.transition(snapshot.run.id, "runtime_recovered", {
            source: "service-worker",
            toolCallId: call.id,
            reconciled: true,
          });
          await this.commitRecoveredTool(snapshot, provider, call, {
            ok: true,
            observation: "Navigation reconciled after document binding",
            outputTrust: "trusted-status",
          });
          return;
        }
      }
      if (snapshot.run.status === "waiting_tool") {
        await this.recoverTool(snapshot, provider);
        return;
      }
      if (!["created", "running", "waiting_model"].includes(snapshot.run.status)) return;
      this.host.launch(snapshot, provider, snapshot.run.status === "created" ? "start" : "recover");
    } catch (cause) {
      const current = await this.host.options.supervisor.getRun(runId);
      if (
        !current ||
        terminalStatuses.has(current.status) ||
        current.status === "paused" ||
        current.status === "uncertain"
      ) {
        return;
      }
      await this.host.options.supervisor.transition(current.id, "failed", {
        recovery: true,
        message: cause instanceof Error ? cause.message : "Agent recovery failed",
      });
      await this.host.notifyRunTerminal(current.id);
    }
  }

  private async recoverTool(
    snapshot: AgentSessionSnapshot,
    provider: ModelProvider,
  ): Promise<void> {
    const activeIds = activeToolCallIds(snapshot.run);
    if (activeIds.length > 1) {
      await this.recoverToolBatch(snapshot, provider, activeIds);
      return;
    }
    const callId = snapshot.run.activeToolCallId;
    const call = callId === undefined ? undefined : await this.host.toolCalls.get(callId);
    if (
      call &&
      ["ask_user", "render_ui"].includes(call.name) &&
      snapshot.run.source === "user" &&
      (await this.currentToolDefinitionMatches(call))
    ) {
      const executionCall = (await this.host.options.toolCallProtection?.restore(call)) ?? call;
      if (!(await this.host.durableConversationLease.acquire(snapshot.conversation.id, "running")))
        throw domainError("CONVERSATION_BUSY", "交互恢复无法取得会话租约");
      let followup: AgentSessionSnapshot | undefined;
      let inputWaitCompleted = false;
      try {
        await this.host.options.supervisor.transition(snapshot.run.id, "runtime_recovered", {
          source: "service-worker",
          toolCallId: call.id,
        });
        const persisted = snapshot.messages.find(
          (m) =>
            m.userInput?.id === call.id &&
            m.userInput.runId === call.runId &&
            m.userInput.taskCycleId === currentTaskCycleId(snapshot.messages) &&
            m.userInput.status === "pending",
        )?.userInput;
        const recoveryTaskCycleId = currentTaskCycleId(snapshot.messages);
        const result: DispatchResult = persisted
          ? {
              ok: true,
              observation: JSON.stringify({
                ok: true,
                resultType: "user_input",
                placement: "conversation",
                status: "awaiting_user",
                requestId: persisted.id,
              }),
              outputTrust: "trusted-status",
              awaitingUser: true,
            }
          : await this.host.options.dispatchTool(executionCall, {
              mode: snapshot.run.mode,
              site: snapshot.run.target?.url ?? "about:blank",
              conversationId: snapshot.conversation.id,
              fileReadBudgetState: createToolFileReadBudgetState(),
              surface: "agent",
              source: "user",
              ...(recoveryTaskCycleId ? { taskCycleId: recoveryTaskCycleId } : {}),
              ...(snapshot.run.target ? { target: snapshot.run.target } : {}),
              verifyLease: () =>
                this.host.durableConversationLease.verify(snapshot.conversation.id),
              verifyWriteLease: () =>
                this.host.durableConversationLease.verify(snapshot.conversation.id),
            });
        await this.commitRecoveredTool(snapshot, provider, executionCall, result, false);
        if (result.ok && result.awaitingUser) {
          const authority = this.host.durableConversationLease.authority(snapshot.conversation.id);
          if (!authority) throw domainError("CONVERSATION_BUSY", "交互恢复租约失效");
          const completed = await this.host.options.supervisor.transitionWithConversationLease(
            snapshot.run.id,
            snapshot.conversation.id,
            authority,
            "completed",
            { awaitingUser: true },
          );
          inputWaitCompleted = completed?.status === "completed";
        } else followup = await this.host.requireSnapshot(snapshot.run.id);
      } finally {
        try {
          await this.host.durableConversationLease.release(snapshot.conversation.id);
        } finally {
          if (inputWaitCompleted) await this.host.notifyRunTerminal(snapshot.run.id);
        }
      }
      if (followup) this.host.launch(followup, provider, "continue");
      return;
    }
    const replayPolicy = call ? this.recoveryReplayPolicy(call) : undefined;
    if (call && replayPolicy === "reconcile" && (await this.currentToolDefinitionMatches(call))) {
      const executionCall = (await this.host.options.toolCallProtection?.restore(call)) ?? call;
      const taskCycleId = currentTaskCycleId(snapshot.messages);
      let result: DispatchResult | undefined;
      try {
        result = await this.host.options.reconcileTool?.(executionCall, {
          mode: snapshot.run.mode,
          site: snapshot.run.target?.url ?? "about:blank",
          ...(snapshot.conversation.siteOrigin === undefined
            ? {}
            : { workspaceOrigin: snapshot.conversation.siteOrigin }),
          conversationId: snapshot.conversation.id,
          source: "system",
          surface: "agent",
          ...(taskCycleId === undefined ? {} : { taskCycleId }),
          ...(snapshot.run.target === undefined ? {} : { target: snapshot.run.target }),
        });
      } catch {
        this.host.recordTrajectory(snapshot.run.id, "tool.reconciliation", {
          callId: call.id,
          name: call.name,
          status: "unknown",
        });
      }
      if (result?.ok) {
        await this.host.options.supervisor.transition(snapshot.run.id, "runtime_recovered", {
          source: "service-worker",
          toolCallId: call.id,
          reconciled: true,
        });
        await this.commitRecoveredTool(snapshot, provider, executionCall, result);
        return;
      }
    }
    if (!call || replayPolicy !== "safe" || !(await this.currentToolDefinitionMatches(call))) {
      await this.host.options.supervisor.transition(snapshot.run.id, "uncertain", {
        recovery: true,
        ...(callId === undefined ? {} : { toolCallId: callId }),
        ...(call === undefined ? {} : { definitionMatched: false }),
      });
      return;
    }
    await this.host.options.supervisor.transition(snapshot.run.id, "runtime_recovered", {
      source: "service-worker",
      toolCallId: call.id,
    });
    await this.host.options.supervisor.transitionWith(
      snapshot.run.id,
      "tool_planned",
      { toolCallId: call.id, replay: true },
      (next) => addActiveToolCall(next, call.id),
    );
    const dispatchedAt = this.host.now();
    await this.host.toolCalls.save(
      ToolCallSchema.parse({ ...call, status: "dispatched", updatedAt: dispatchedAt }),
    );
    const dispatchedRun = await this.host.options.supervisor.transition(
      snapshot.run.id,
      "tool_dispatched",
      { toolCallId: call.id, replay: true },
    );
    const executionCall = (await this.host.options.toolCallProtection?.restore(call)) ?? call;
    const taskCycleId = currentTaskCycleId(snapshot.messages);
    const recoveryController = new AbortController();
    const recoveryActive: ActiveRun = {
      conversationId: snapshot.run.conversationId,
      ...(snapshot.run.target?.tabId === undefined ? {} : { tabId: snapshot.run.target.tabId }),
      controller: recoveryController,
      steering: new SteeringQueue(),
      transientMessages: [],
      promise: Promise.resolve(),
    };
    let leaseHeld = false;
    try {
      leaseHeld = await this.host.durableConversationLease.acquire(
        snapshot.run.conversationId,
        "running",
      );
    } catch {
      leaseHeld = false;
    }
    this.host.active.set(snapshot.run.id, recoveryActive);
    const startedAt = this.host.now();
    let result: DispatchResult;
    try {
      result = await this.host.options.dispatchTool(executionCall, {
        mode: dispatchedRun.mode,
        site: dispatchedRun.target?.url ?? "about:blank",
        ...(snapshot.conversation.siteOrigin === undefined
          ? {}
          : { workspaceOrigin: snapshot.conversation.siteOrigin }),
        conversationId: snapshot.run.conversationId,
        fileReadBudgetState: createToolFileReadBudgetState(),
        fullAccessEnabled: false,
        surface: "agent",
        source: "system",
        signal: recoveryController.signal,
        ...(snapshot.run.researchMode === undefined
          ? {}
          : { researchMode: snapshot.run.researchMode }),
        ...(taskCycleId === undefined ? {} : { taskCycleId }),
        ...(dispatchedRun.target === undefined ? {} : { target: dispatchedRun.target }),
      });
    } catch (error) {
      await this.finalizeUncertainToolFailure(
        snapshot,
        executionCall,
        error,
        Math.max(0, this.host.now() - startedAt),
      );
      return;
    } finally {
      if (this.host.active.get(snapshot.run.id) === recoveryActive) {
        this.host.active.delete(snapshot.run.id);
      }
      if (leaseHeld) {
        await this.host.durableConversationLease
          .release(snapshot.run.conversationId)
          .catch(() => false);
      }
    }
    if (recoveryController.signal.aborted) return;
    const timedResult = { ...result, durationMs: Math.max(0, this.host.now() - startedAt) };
    await this.commitRecoveredTool(snapshot, provider, executionCall, timedResult);
  }

  private async recoverToolBatch(
    snapshot: AgentSessionSnapshot,
    provider: ModelProvider,
    callIds: readonly ToolCall["id"][],
  ): Promise<void> {
    const calls = await Promise.all(callIds.map((id) => this.host.toolCalls.get(id)));
    if (
      calls.some(
        (call) =>
          call === undefined ||
          this.recoveryReplayPolicy(call) !== "safe" ||
          !PARALLEL_TOOL_NAMES.has(call.name),
      ) ||
      !(
        await Promise.all(calls.map((call) => call && this.currentToolDefinitionMatches(call)))
      ).every(Boolean)
    ) {
      await this.host.options.supervisor.transition(snapshot.run.id, "uncertain", {
        recovery: true,
        toolCallIds: callIds,
        definitionMatched: false,
      });
      return;
    }
    const validCalls = calls.filter((call): call is ToolCall => call !== undefined);
    await this.host.options.supervisor.transition(snapshot.run.id, "runtime_recovered", {
      source: "service-worker",
      toolCallIds: callIds,
      replay: true,
    });
    for (const call of validCalls) {
      await this.host.options.supervisor.transitionWith(
        snapshot.run.id,
        "tool_planned",
        { toolCallId: call.id, replay: true },
        (next) => addActiveToolCall(next, call.id),
      );
      await this.host.toolCalls.save(
        ToolCallSchema.parse({ ...call, status: "dispatched", updatedAt: this.host.now() }),
      );
      await this.host.options.supervisor.transitionWith(
        snapshot.run.id,
        "tool_dispatched",
        { toolCallId: call.id, replay: true },
        (next) => addActiveToolCall(next, call.id),
      );
    }
    const dispatchedRun = await this.host.options.supervisor.getRun(snapshot.run.id);
    if (!dispatchedRun) throw domainError("NOT_FOUND", "Run disappeared during recovery");
    const taskCycleId = currentTaskCycleId(snapshot.messages);
    const fileReadBudgetState = createToolFileReadBudgetState();
    const recoveryController = new AbortController();
    const recoveryActive: ActiveRun = {
      conversationId: snapshot.run.conversationId,
      ...(dispatchedRun.target?.tabId === undefined ? {} : { tabId: dispatchedRun.target.tabId }),
      controller: recoveryController,
      steering: new SteeringQueue(),
      transientMessages: [],
      promise: Promise.resolve(),
    };
    let leaseHeld = false;
    try {
      leaseHeld = await this.host.durableConversationLease.acquire(
        snapshot.run.conversationId,
        "running",
      );
    } catch {
      leaseHeld = false;
    }
    this.host.active.set(snapshot.run.id, recoveryActive);
    let results: DispatchResult[];
    try {
      results = await Promise.all(
        validCalls.map(async (call) => {
          const executionCall = (await this.host.options.toolCallProtection?.restore(call)) ?? call;
          const startedAt = this.host.now();
          try {
            const result = await this.host.options.dispatchTool(executionCall, {
              mode: dispatchedRun.mode,
              site: dispatchedRun.target?.url ?? "about:blank",
              ...(snapshot.conversation.siteOrigin === undefined
                ? {}
                : { workspaceOrigin: snapshot.conversation.siteOrigin }),
              conversationId: snapshot.run.conversationId,
              fileReadBudgetState,
              fullAccessEnabled: false,
              surface: "agent",
              source: "system",
              signal: recoveryController.signal,
              ...(snapshot.run.researchMode === undefined
                ? {}
                : { researchMode: snapshot.run.researchMode }),
              ...(taskCycleId === undefined ? {} : { taskCycleId }),
              ...(dispatchedRun.target === undefined ? {} : { target: dispatchedRun.target }),
            });
            return { ...result, durationMs: Math.max(0, this.host.now() - startedAt) };
          } catch {
            return {
              ok: false as const,
              error: domainError("INTERNAL", "Recovered read tool failed", true),
              durationMs: Math.max(0, this.host.now() - startedAt),
            };
          }
        }),
      );
    } finally {
      if (this.host.active.get(snapshot.run.id) === recoveryActive) {
        this.host.active.delete(snapshot.run.id);
      }
      if (leaseHeld) {
        await this.host.durableConversationLease
          .release(snapshot.run.conversationId)
          .catch(() => false);
      }
    }
    if (recoveryController.signal.aborted) return;
    for (const [index, call] of validCalls.entries()) {
      const result = results[index];
      if (result === undefined) throw domainError("INTERNAL", "Recovered tool result is missing");
      const executionCall = (await this.host.options.toolCallProtection?.restore(call)) ?? call;
      await this.commitRecoveredTool(snapshot, provider, executionCall, result, false);
    }
    const recovered = await this.host.requireSnapshot(snapshot.run.id);
    this.host.launch(recovered, provider, "continue");
  }

  async withEffectiveCapability(call: ToolCall, context: DispatchContext): Promise<ToolCall> {
    if (call.effectiveCapability !== undefined || !this.host.options.classifyToolCapability) {
      return call;
    }
    try {
      const effectiveCapability = await this.host.options.classifyToolCapability(call, context);
      if (effectiveCapability === undefined) return call;
      return ToolCallSchema.parse({ ...call, effectiveCapability });
    } catch {
      return call;
    }
  }

  recoveryReplayPolicy(call: ToolCall): ToolCapability["replay"] {
    return call.effectiveCapability?.replay ?? call.capability.replay;
  }

  async currentToolDefinitionMatches(call: ToolCall): Promise<boolean> {
    const definition = this.host.options.tools.find(({ name }) => name === call.name);
    return (
      definition !== undefined && (await toolDefinitionDigest(definition)) === call.definitionDigest
    );
  }

  async commitRecoveredTool(
    snapshot: AgentSessionSnapshot,
    provider: ModelProvider,
    call: ToolCall,
    result: DispatchResult,
    resume = true,
  ): Promise<void> {
    const completedAt = this.host.now();
    const recorded = (await this.host.requireSnapshot(snapshot.run.id)).messages.findLast(
      (item) => item.role === "tool" && item.toolCallIds.includes(call.id),
    );
    if (
      recorded &&
      (recorded.toolResult?.status === "failed" || recorded.status === "error") === result.ok
    )
      throw domainError("UNCERTAIN_SIDE_EFFECT", "已保存的工具结果与对账结论不一致");
    const storedCall = (await this.host.options.toolCallProtection?.protect(call)) ?? call;
    const resultContent =
      result.observation ?? (result.ok ? "Tool completed" : result.error.message);
    await this.host.toolCalls.save(
      ToolCallSchema.parse({
        ...storedCall,
        status: result.ok ? "committed" : "failed",
        observation: resultContent,
        ...(result.ok && result.artifactIds !== undefined
          ? { artifactIds: result.artifactIds }
          : {}),
        updatedAt: completedAt,
      }),
    );
    await this.host.conversationLease.run(snapshot.conversation.id, async () => {
      let current = await this.host.requireSnapshot(snapshot.run.id);
      let committed: { conversation: Conversation; messages: CanonicalMessage[] } | undefined;
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const message = recoveredToolMessage(current.conversation.id, call, result, completedAt);
        const existingResult = current.messages.findLast(
          (item) => item.role === "tool" && item.toolCallIds.includes(call.id),
        );
        const linkedAssistantCallIndex = current.messages.findIndex(
          (item) => item.role === "assistant" && item.toolCallIds.includes(call.id),
        );
        const finalizedMessages = current.messages.map((item, index) => {
          if (index !== linkedAssistantCallIndex || item.role !== "assistant") return item;
          const existingCall = item.toolCalls?.some(({ id }) => id === call.idempotencyKey);
          const canonicalCall = recoveredCanonicalToolCall(call, result);
          const updated = CanonicalMessageSchema.parse({
            ...item,
            toolCallIds: [...new Set([...item.toolCallIds, call.id])],
            toolCalls: existingCall
              ? item.toolCalls?.map((toolCall) =>
                  toolCall.id !== call.idempotencyKey
                    ? toolCall
                    : { ...toolCall, ...canonicalCall },
                )
              : [...(item.toolCalls ?? []), canonicalCall],
            updatedAt: completedAt,
          });
          return this.host.options.toolCallProtection?.sanitizeMessage(updated) ?? updated;
        });
        const assistantCall =
          linkedAssistantCallIndex >= 0
            ? undefined
            : CanonicalMessageSchema.parse({
                id: MessageIdSchema.parse(createId("message")),
                conversationId: current.conversation.id,
                role: "assistant",
                content: "",
                toolCallIds: [call.id],
                toolCalls: [recoveredCanonicalToolCall(call, result)],
                status: "complete",
                createdAt: call.createdAt,
                updatedAt: completedAt,
              });
        const storedAssistantCall =
          assistantCall === undefined
            ? undefined
            : (this.host.options.toolCallProtection?.sanitizeMessage(assistantCall) ??
              assistantCall);
        const messages = [
          ...finalizedMessages,
          ...(storedAssistantCall === undefined ? [] : [storedAssistantCall]),
          ...(existingResult ? [] : [message]),
        ];
        const conversation = ConversationSchema.parse({
          ...current.conversation,
          messageIds: messages.map(({ id }) => id),
          updatedAt: completedAt,
          revision: current.conversation.revision + 1,
        });
        try {
          await this.host.conversations.save(conversation, messages, {
            expectedRevision: current.conversation.revision,
          });
          committed = { conversation, messages };
          break;
        } catch (error) {
          if (!isConversationRevisionConflict(error) || attempt === 2) throw error;
          current = await this.host.requireSnapshot(snapshot.run.id);
        }
      }
      if (committed === undefined)
        throw domainError("INTERNAL", "Recovered tool result could not be committed");
      const run = await this.host.options.supervisor.transitionWith(
        snapshot.run.id,
        "tool_committed",
        { toolCallId: call.id, ok: result.ok, replay: true },
        (next) => removeActiveToolCall(next, call.id),
      );
      if (resume) this.host.launch({ run, ...committed }, provider, "continue");
    });
    await this.host.options.toolCallProtection?.clear(call.id);
  }

  async finalizeUncertainToolFailure(
    snapshot: AgentSessionSnapshot,
    call: ToolCall,
    error: unknown,
    durationMs: number,
  ): Promise<void> {
    const failure = sanitizeTaskErrorMessage(error, "工具执行结果未确认");
    const updatedAt = this.host.now();
    let tracePersistenceFailed = false;
    let acquiredLeaseHere = false;
    let failedRunCommitted = false;
    try {
      await this.host.conversationLease.run(snapshot.conversation.id, async () => {
        if (!(await this.host.verifyOrRecoverConversationLease(snapshot.conversation.id))) {
          this.host.durableConversationLease.abandon(snapshot.conversation.id);
          if (
            !(await this.host.durableConversationLease.acquire(snapshot.conversation.id, "running"))
          ) {
            return undefined;
          }
          acquiredLeaseHere = true;
        }
        const authority = this.host.durableConversationLease.authority(snapshot.conversation.id);
        if (!authority) return undefined;
        const currentRun = await this.host.options.supervisor.getRun(snapshot.run.id);
        if (!currentRun || terminalStatuses.has(currentRun.status)) return undefined;

        let aggregate: Awaited<ReturnType<ConversationRepository["get"]>>;
        try {
          const uncertainCall = await this.host.toolCalls.markUncertainWithLease(
            call.id,
            snapshot.conversation.id,
            authority,
            updatedAt,
          );
          if (!uncertainCall) return undefined;
        } catch {
          tracePersistenceFailed = true;
        }

        try {
          aggregate = await this.host.conversations.get(snapshot.conversation.id);
          if (!aggregate) throw new Error("Run conversation is missing");
          const assistantIndex = aggregate.messages.findIndex(
            (message) =>
              message.role === "assistant" &&
              ((message.toolCalls?.some(({ id }) => id === call.idempotencyKey) ?? false) ||
                message.toolCallIds.includes(call.id)),
          );
          const assistant = aggregate.messages[assistantIndex];
          const canonicalCall = canonicalToolCallTrace(call, "uncertain", durationMs);
          const assistantBase =
            assistant?.role === "assistant"
              ? assistant
              : CanonicalMessageSchema.parse({
                  id: MessageIdSchema.parse(createId("message")),
                  conversationId: snapshot.conversation.id,
                  role: "assistant",
                  content: "",
                  toolCallIds: [],
                  createdAt: call.createdAt,
                  updatedAt,
                });
          const toolCalls = assistantBase.toolCalls ?? [];
          const hasCall = toolCalls.some(({ id }) => id === call.idempotencyKey);
          const updatedAssistant = CanonicalMessageSchema.parse({
            ...assistantBase,
            toolCallIds: [...new Set([...assistantBase.toolCallIds, call.id])],
            toolCalls: hasCall
              ? toolCalls.map((item) =>
                  item.id === call.idempotencyKey ? { ...item, ...canonicalCall } : item,
                )
              : [...toolCalls, canonicalCall],
            runOutcome: "error",
            traceError: failure,
            runDurationMs: Math.min(
              86_400_000,
              Math.max(assistantBase.runDurationMs ?? 0, updatedAt - snapshot.run.createdAt),
            ),
            status: "complete",
            updatedAt,
          });
          const storedAssistant =
            this.host.options.toolCallProtection?.sanitizeMessage(updatedAssistant) ??
            updatedAssistant;
          const notice = failureNotice(snapshot.conversation.id, failure, updatedAt);
          const messages = aggregate.messages.filter(({ id }) => id !== storedAssistant.id);
          if (assistantIndex >= 0) messages.splice(assistantIndex, 0, storedAssistant);
          else messages.push(storedAssistant);
          messages.push(notice);
          await this.host.conversations.save(
            ConversationSchema.parse({
              ...aggregate.conversation,
              messageIds: messages.map(({ id }) => id),
              updatedAt,
              revision: aggregate.conversation.revision + 1,
            }),
            messages,
            { lease: authority },
          );
        } catch {
          tracePersistenceFailed = true;
          aggregate = undefined;
        }

        const failedRun = await this.host.options.supervisor.transitionWithConversationLease(
          snapshot.run.id,
          snapshot.conversation.id,
          authority,
          "failed",
          {
            message: failure,
            ...(tracePersistenceFailed ? { tracePersistenceFailed: true } : {}),
          },
          (run) => removeActiveToolCall(run, call.id),
          updatedAt,
        );
        if (!failedRun) return undefined;
        failedRunCommitted = true;
        const latestUser = aggregate?.messages.findLast((message) => message.role === "user");
        await this.host.options.supervisor.transitionWithConversationLease(
          snapshot.run.id,
          snapshot.conversation.id,
          authority,
          "task_error_recorded",
          {
            taskError: {
              message: failure,
              at: updatedAt,
              retry:
                latestUser === undefined
                  ? { kind: "source" }
                  : { kind: "rerun", messageId: latestUser.id },
            },
          },
          undefined,
          updatedAt,
        );
      });
    } catch {
      tracePersistenceFailed = true;
    } finally {
      if (acquiredLeaseHere) {
        await this.host.durableConversationLease
          .release(snapshot.conversation.id)
          .catch(() => false);
      }
    }
    if (failedRunCommitted) {
      await this.host.options.toolCallProtection?.clear(call.id).catch(() => undefined);
      await this.host.notifyRunTerminal(snapshot.run.id);
    }
  }
}
