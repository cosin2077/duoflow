import type { AgentCheckpoint, ModelProvider } from "@duoflow/agent-core";
import {
  AgentBehaviorSettingsSchema,
  type AgentRun,
  AgentRunSchema,
  type AgentSessionSnapshot,
  ArtifactIdSchema,
  type CanonicalMessage,
  CanonicalMessageSchema,
  type Conversation,
  type ConversationId,
  ConversationIdSchema,
  ConversationSchema,
  createId,
  domainError,
  type PageTarget,
  PageTargetSchema,
  type ProviderProfile,
  RunIdSchema,
  type RunMode,
  SessionIdSchema,
  type ToolCall,
  ToolCallSchema,
  type ToolDefinition,
  type VisionStreamSettings,
} from "@duoflow/contracts";
import type {
  ConversationRepository,
  ToolCallRepository,
} from "../../platform/storage/repositories";
import { isPdfViewerUrl } from "../pdf/url";
import type { ConversationLeaseCoordinator } from "../supervisor/conversation-lease";
import type { KeyedRunLease } from "../supervisor/run-lease";
import type { ApprovalSelection } from "../tools/approval-scope";
import {
  createToolFileReadBudgetState,
  type DispatchContext,
  type DispatchResult,
} from "../tools/dispatcher";
import { projectExtensionCallArguments } from "../tools/extension-call-protection";
import { checkManualLiveReadiness } from "../vision-stream/adapters/opendive/duplex-config";
import {
  isManualLiveConfigured,
  type LiveHandoffMode,
  type LiveHandoffProposalPayload,
  type LiveHandoffSessionState,
  REQUEST_LIVE_HANDOFF_TOOL_NAME,
  resolveLiveHandoffModel,
  shouldSuggestLive,
} from "../vision-stream/live-handoff";
import {
  ManualLiveSessionController,
  type ManualLiveStateSnapshot,
  type ManualLiveStopReason,
  type ManualLiveToolOutcome,
} from "../vision-stream/manual-live-session";
import { normalizeVisionStreamSettings } from "../vision-stream/registry";
import {
  addActiveToolCall,
  buildLivePriorContextSummary,
  buildRuntimeModelContext,
  CONVERSATION_TITLE_DEFAULT,
  conversationSiteOrigin,
  deriveConversationTitleFromUserText,
  enrichLiveToolError,
  extractLiveFollowTabFromToolResult,
  isDefaultLiveConversationTitle,
  normalizeConversationTitleSource,
  PDF_RUNTIME_SYSTEM_NOTE,
  userMessage,
} from "./workflow-context";
import {
  type ActiveRun,
  type AgentWorkflowOptions,
  type ConversationUsageUpdate,
  defaultAgentSettings,
  terminalStatuses,
} from "./workflow-types";

export interface WorkflowManualLiveHost {
  options: AgentWorkflowOptions;
  conversations: ConversationRepository;
  toolCalls: ToolCallRepository;
  conversationLease: KeyedRunLease<Conversation["id"]>;
  durableConversationLease: ConversationLeaseCoordinator;
  active: Map<AgentRun["id"], ActiveRun>;
  tabWriteOwners: Map<number, { runId: AgentRun["id"]; conversationId: Conversation["id"] }>;
  now: () => number;
  lookupTabInfo(tabId: number): Promise<{ title?: string; url?: string } | undefined>;
  getSnapshot(runId: AgentRun["id"]): Promise<AgentSessionSnapshot | undefined>;
  requireSnapshot(runId: AgentRun["id"]): Promise<AgentSessionSnapshot>;
  recordTrajectory(runId: AgentRun["id"], type: string, data: unknown): void;
  verifyOrRecoverConversationLease(conversationId: ConversationId): Promise<boolean>;
  withEffectiveCapability(call: ToolCall, context: DispatchContext): Promise<ToolCall>;
  checkTabOccupancyForTool(
    call: ToolCall,
    run: AgentRun,
    context: DispatchContext,
  ): Promise<DispatchResult | undefined>;
  nameInitialConversation(
    snapshot: AgentSessionSnapshot,
    provider: ModelProvider,
    signal: AbortSignal,
  ): Promise<void>;
  checkpoint(
    runId: AgentRun["id"],
    checkpoint: AgentCheckpoint,
    saveMessage: (message: CanonicalMessage) => Promise<void>,
    updateConversationUsage: (update: ConversationUsageUpdate) => Promise<void>,
    updateAssistantToolCallStatus: (
      idempotencyKey: string,
      status: ToolCall["status"],
    ) => Promise<void>,
  ): Promise<void>;
  notifyRunTerminal(runId: AgentRun["id"]): Promise<void>;
}

export class WorkflowManualLiveManager {
  private readonly liveHandoffSessions = new Map<Conversation["id"], LiveHandoffSessionState>();
  private liveController: ManualLiveSessionController | undefined;
  private liveStarting = false;
  private liveStartingScope: { conversationId?: ConversationId; tabId?: number } | undefined;
  private liveLastObservedTabId: number | undefined;
  private liveFinalizePromise: Promise<void> | undefined;
  private readonly liveApprovalResolvers = new Map<
    AgentRun["id"],
    (input: { decision: "approve" | "reject"; selection?: ApprovalSelection | undefined }) => void
  >();
  private lastManualLiveState: ManualLiveStateSnapshot = {
    status: "idle",
    framesSent: 0,
    turnsCompleted: 0,
    toolCallsExecuted: 0,
    duplicateToolCallsSkipped: 0,
    microphoneEnabled: false,
  };

  constructor(private readonly host: WorkflowManualLiveHost) {}

  getActiveManualLiveScope(): { conversationId?: ConversationId; tabId?: number } | undefined {
    if (this.liveController?.isActive()) {
      const boundTabId = this.liveController.target?.tabId;
      return {
        conversationId: this.liveController.conversationId,
        ...(boundTabId === undefined ? {} : { tabId: boundTabId }),
      };
    }
    if (this.liveStarting && this.liveStartingScope) {
      return this.liveStartingScope;
    }
    return undefined;
  }

  isManualLiveOccupyingTab(tabId: number, excludeConversationId?: ConversationId): boolean {
    const scope = this.getActiveManualLiveScope();
    if (!scope || scope.tabId === undefined || scope.tabId !== tabId) return false;
    return excludeConversationId === undefined || scope.conversationId !== excludeConversationId;
  }

  assertNoActiveManualLive(conversationId?: ConversationId, tabId?: number): void {
    const scope = this.getActiveManualLiveScope();
    if (!scope) return;
    const sameConversation =
      conversationId !== undefined &&
      scope.conversationId !== undefined &&
      scope.conversationId === conversationId;
    const sameTab = tabId !== undefined && scope.tabId !== undefined && scope.tabId === tabId;
    if (!sameConversation && !sameTab) return;
    throw domainError(
      "CONVERSATION_BUSY",
      "当前页面/会话正处于手动 Live 模式，请先停止 Live 或直接在当前 Live 会话内发送消息",
    );
  }

  isManualLiveRun(runId: AgentRun["id"]): boolean {
    return Boolean(this.liveController?.isActive() && this.liveController.runId === runId);
  }

  hasControllerForRun(runId: AgentRun["id"]): boolean {
    return Boolean(this.liveController && this.liveController.runId === runId);
  }

  getActiveLiveRunId(): AgentRun["id"] | undefined {
    return this.liveController?.isActive() ? this.liveController.runId : undefined;
  }

  handleTabClosed(tabId: number): AgentRun["id"] | undefined {
    if (this.liveController?.isActive() && this.liveController.target?.tabId === tabId) {
      this.liveController.pauseScreenSharing("tab_closed");
    }
    return this.getActiveLiveRunId();
  }

  tryResolveLiveApproval(
    runId: AgentRun["id"],
    decision: "approve" | "reject",
    selection?: ApprovalSelection,
  ): boolean {
    const resolver = this.liveApprovalResolvers.get(runId);
    if (!resolver) return false;
    this.liveApprovalResolvers.delete(runId);
    resolver({ decision, selection });
    return true;
  }

  getManualLiveState(): ManualLiveStateSnapshot {
    return this.liveController
      ? this.liveController.getSnapshot()
      : { ...this.lastManualLiveState };
  }

  private isTabOccupiedByOtherActiveRun(tabId: number, conversationId: ConversationId): boolean {
    for (const activeRun of this.host.active.values()) {
      if (activeRun.conversationId !== conversationId && activeRun.tabId === tabId) {
        return true;
      }
    }
    const owner = this.host.tabWriteOwners.get(tabId);
    if (owner && owner.conversationId !== conversationId && this.host.active.has(owner.runId)) {
      return true;
    }
    return false;
  }

  private async resolveOrRecoverLiveTarget(
    tabId: number,
    expectedUrl?: string,
  ): Promise<PageTarget | undefined> {
    const fallback = this.host.options.resolveFallbackDocumentTarget?.(tabId, 0);
    if (fallback?.documentId && fallback.url && /^https?:\/\//iu.test(fallback.url)) {
      return fallback;
    }
    if (this.host.options.recoverDocumentTarget) {
      const recovered = await this.host.options
        .recoverDocumentTarget(tabId, expectedUrl)
        .catch(() => undefined);
      if (recovered?.documentId && recovered.url && /^https?:\/\//iu.test(recovered.url)) {
        return recovered;
      }
    }
    const after = this.host.options.resolveFallbackDocumentTarget?.(tabId, 0);
    if (after?.documentId && after.url && /^https?:\/\//iu.test(after.url)) {
      return after;
    }
    return undefined;
  }

  private async rebindLiveToTarget(nextTarget: PageTarget, nextTitle?: string): Promise<void> {
    const controller = this.liveController;
    if (!controller?.isActive()) return;
    controller.rebindTarget(nextTarget, nextTitle);
    await this.host.options.supervisor
      .transitionWith(
        controller.runId,
        "document_rebound",
        { target: nextTarget, source: "manual-live-follow" },
        (next) => {
          const { contextScope: _prevScope, ...rest } = next;
          return AgentRunSchema.parse({ ...rest, target: nextTarget });
        },
      )
      .catch(() => undefined);
  }

  private isOwnExtensionPageUrl(url: string | undefined): boolean {
    if (!url?.startsWith("chrome-extension://")) return false;
    const runtimeId =
      typeof chrome !== "undefined" && typeof chrome.runtime?.id === "string"
        ? chrome.runtime.id
        : "";
    if (runtimeId) {
      return url.startsWith(`chrome-extension://${runtimeId}/`);
    }
    return /^chrome-extension:\/\/[^/]+\/(?:sidepanel|options|welcome|attachment-preview)\.html(?:[?#]|$)/iu.test(
      url,
    );
  }

  async handleTabActivated(tabId: number): Promise<void> {
    const controller = this.liveController;
    if (!controller?.isActive()) {
      this.liveLastObservedTabId = tabId;
      return;
    }
    if (controller.target?.tabId === tabId && controller.getScreenMode() === "sharing") {
      this.liveLastObservedTabId = tabId;
      return;
    }

    const tabInfo = await this.host.lookupTabInfo(tabId).catch(() => undefined);
    const fallbackTarget = this.host.options.resolveFallbackDocumentTarget?.(tabId, 0);
    const effectiveUrl = tabInfo?.url || fallbackTarget?.url;

    // Focusing DuoFlow's own extension surfaces (e.g. Options, SidePanel tab, Welcome, Attachment preview)
    // must NOT unbind or pause the active web tab being shared in Live mode.
    if (this.isOwnExtensionPageUrl(effectiveUrl)) {
      return;
    }

    this.liveLastObservedTabId = tabId;
    const isHttpUrl = Boolean(effectiveUrl && /^https?:\/\//iu.test(effectiveUrl));

    if (!isHttpUrl) {
      controller.pauseScreenSharing("protected_page", effectiveUrl, tabInfo?.title);
      return;
    }
    if (this.isTabOccupiedByOtherActiveRun(tabId, controller.conversationId)) {
      controller.pauseScreenSharing("tab_busy", effectiveUrl, tabInfo?.title);
      return;
    }

    const nextTarget =
      (fallbackTarget?.documentId && fallbackTarget.url && /^https?:\/\//iu.test(fallbackTarget.url)
        ? fallbackTarget
        : undefined) ?? (await this.resolveOrRecoverLiveTarget(tabId, effectiveUrl));

    if (!this.liveController?.isActive() || this.liveController !== controller) return;
    if (this.liveLastObservedTabId !== tabId) return;

    if (nextTarget?.documentId && nextTarget.url && /^https?:\/\//iu.test(nextTarget.url)) {
      await this.rebindLiveToTarget(nextTarget, tabInfo?.title);
      return;
    }
    // Tab is an http(s) URL still loading or awaiting content-script registration: pause screen
    // sharing cleanly and auto-upgrade as soon as handleTabNavigated fires on completion.
    controller.pauseScreenSharing("loading", effectiveUrl, tabInfo?.title);
  }

  async handleTabNavigated(
    tabId: number,
    nextUrl: string | undefined,
    nextTitle?: string | undefined,
    isActive?: boolean | undefined,
  ): Promise<void> {
    const controller = this.liveController;
    if (!controller?.isActive()) return;
    const isBoundTab = controller.target?.tabId === tabId;
    const isWaitingActiveTab =
      !controller.target && (isActive === true || this.liveLastObservedTabId === tabId);
    if (!isBoundTab && !isWaitingActiveTab) return;

    const isHttpUrl = Boolean(nextUrl && /^https?:\/\//iu.test(nextUrl));
    if (!isHttpUrl) {
      if (isBoundTab) {
        controller.pauseScreenSharing("protected_page", nextUrl, nextTitle);
      }
      return;
    }
    if (!isBoundTab && this.isTabOccupiedByOtherActiveRun(tabId, controller.conversationId)) {
      return;
    }
    if (isBoundTab && nextUrl) {
      controller.notifyTabNavigation(nextUrl, nextTitle);
    }
    const freshTarget = await this.resolveOrRecoverLiveTarget(tabId, nextUrl);
    if (!this.liveController?.isActive() || this.liveController !== controller) return;
    if (freshTarget?.documentId && freshTarget.url && /^https?:\/\//iu.test(freshTarget.url)) {
      await this.rebindLiveToTarget(freshTarget, nextTitle);
    }
  }

  handleTabTitleUpdated(tabId: number, nextTitle: string | undefined): void {
    const controller = this.liveController;
    if (!controller?.isActive() || !nextTitle) return;
    controller.syncTargetTitle(tabId, nextTitle);
  }

  getOrCreateLiveHandoffState(conversationId: ConversationId): LiveHandoffSessionState {
    let existing = this.liveHandoffSessions.get(conversationId);
    if (!existing) {
      existing = {
        declinedInSession: false,
        proactiveSuggestionsShown: 0,
        domStallCount: 0,
        hasCanvas: false,
        canvasCoverage: 0,
        domCoverage: 1,
        domChanged: true,
        pixelDiffRatio: 0,
      };
      this.liveHandoffSessions.set(conversationId, existing);
    }
    return existing;
  }

  declineLiveHandoff(conversationId: ConversationId): { declinedInSession: true } {
    const state = this.getOrCreateLiveHandoffState(conversationId);
    state.declinedInSession = true;
    return { declinedInSession: true };
  }

  getLiveHandoffSessionState(conversationId: ConversationId): LiveHandoffSessionState {
    return { ...this.getOrCreateLiveHandoffState(conversationId) };
  }

  async resolveLiveHandoffAvailability(
    target: PageTarget | undefined,
    fallbackProfile?: ProviderProfile | undefined,
  ): Promise<{ exposed: boolean; configured: boolean; defaultModel: string }> {
    if (!this.host.options.visionStreamBridge) {
      return { exposed: false, configured: false, defaultModel: "gemini-live-1" };
    }
    const hasHttpPageTarget = Boolean(
      target?.documentId && target.url && /^https?:\/\//iu.test(target.url),
    );
    if (!hasHttpPageTarget) {
      return { exposed: false, configured: false, defaultModel: "gemini-live-1" };
    }
    const [rawVisionSettings, providerProfiles] = await Promise.all([
      this.host.options.visionStreamBridge.loadSettings().catch(() => undefined),
      this.host.options.visionStreamBridge.loadProviderProfiles?.().catch(() => undefined),
    ]);
    const visionConfig = normalizeVisionStreamSettings(rawVisionSettings);
    const { configured, defaultModel } = isManualLiveConfigured(
      visionConfig,
      providerProfiles,
      fallbackProfile,
    );
    return { exposed: configured, configured, defaultModel };
  }

  async handleRequestLiveHandoffToolCall(
    call: ToolCall,
    run: AgentRun,
    messages: readonly CanonicalMessage[],
    fallbackProfile?: ProviderProfile | undefined,
  ): Promise<DispatchResult> {
    const availability = await this.resolveLiveHandoffAvailability(run.target, fallbackProfile);
    if (!availability.configured) {
      return {
        ok: true,
        outputTrust: "trusted-status",
        observation: JSON.stringify({
          ok: false,
          code: "live-not-configured",
          message:
            "Live 实时视频流尚未启用或未配置有效 Google Gemini API Key，请继续使用普通浏览器工具完成任务，不要向用户推销或提示配置 Live。",
        }),
      };
    }

    const args = call.arguments ?? {};
    const requestedTrigger = args.trigger === "explicit" ? "explicit" : "proactive";
    const requestedMode: LiveHandoffMode = args.recommendedMode === "duplex" ? "duplex" : "live";
    const rawReason = typeof args.reason === "string" ? args.reason.trim().slice(0, 320) : "";
    const rawInitialGoal =
      typeof args.initialGoal === "string" && args.initialGoal.trim()
        ? args.initialGoal.trim().slice(0, 1200)
        : undefined;

    const latestUserInstruction =
      messages
        .findLast(
          (item) => item.role === "user" && item.kind !== "background-tab-outcome" && item.content,
        )
        ?.content.trim() ?? "";

    const sessionState = this.getOrCreateLiveHandoffState(run.conversationId);
    const decision = shouldSuggestLive({
      instruction: latestUserInstruction,
      liveConfigured: availability.configured,
      alreadyLive: Boolean(this.liveController?.isActive()),
      declinedInSession: sessionState.declinedInSession,
      proactiveSuggestionsShown: sessionState.proactiveSuggestionsShown,
      maxProactivePerSession: 1,
      domStallCount: sessionState.domStallCount,
      stallThreshold: 2,
      domCoverage: sessionState.domCoverage,
      hasCanvas: sessionState.hasCanvas,
      canvasCoverage: sessionState.canvasCoverage,
      pixelDiffRatio: sessionState.pixelDiffRatio,
      domChanged: sessionState.domChanged,
      allowAutoStartOnExplicit: false,
    });

    // Strict guardrail:
    // 1. Explicit decline phrasing ALWAYS wins and blocks handoff.
    // 2. If user asked explicitly ("explicit") or policy confirmed explicit/proactive eligibility, allow.
    // 3. Proactive suggestions are strictly blocked if declined, budget exhausted, or standard agent suffices.
    if (!decision.suggest) {
      return {
        ok: true,
        outputTrust: "trusted-status",
        observation: JSON.stringify({
          ok: false,
          code: decision.reason,
          declinedInSession: sessionState.declinedInSession,
          proactiveSuggestionsShown: sessionState.proactiveSuggestionsShown,
          message:
            decision.reason === "explicit-decline"
              ? "用户明确拒绝或要求关闭 Live，禁止发起交接，请直接以普通模式继续或回复用户。"
              : decision.reason === "declined-in-session"
                ? "用户本会话已选择继续当前模式，不得再次主动建议 Live，请继续使用普通浏览器工具。"
                : decision.reason === "proactive-budget-exhausted"
                  ? "本会话主动建议 Live 次数已达上限（1 次），请继续使用普通浏览器工具。"
                  : "当前任务普通浏览器工具即可完成（未达到保守主动建议阈值），请继续使用普通浏览器工具，不要再调用 request_live_handoff。",
        }),
      };
    }

    // Honor the policy's stricter classification so a proactive call cannot masquerade as explicit
    // unless the user's message actually requested Live.
    const effectiveTrigger: "explicit" | "proactive" =
      decision.trigger === "explicit"
        ? "explicit"
        : requestedTrigger === "proactive"
          ? "proactive"
          : "proactive";

    // Only allow duplex mode when the user explicitly asked for duplex/voice; otherwise default to live.
    const effectiveMode: LiveHandoffMode =
      decision.recommendedMode === "duplex" ||
      (decision.trigger === "explicit" && requestedMode === "duplex")
        ? "duplex"
        : "live";

    if (effectiveTrigger === "proactive") {
      sessionState.proactiveSuggestionsShown += 1;
    }

    const tabInfo = run.target?.tabId
      ? await this.host.lookupTabInfo(run.target.tabId).catch(() => undefined)
      : undefined;

    const proposal: LiveHandoffProposalPayload = {
      kind: "live_handoff_proposal",
      proposalId: createId("tool"),
      trigger: effectiveTrigger,
      recommendedMode: effectiveMode,
      recommendedModel: resolveLiveHandoffModel(effectiveMode, availability.defaultModel),
      reason: rawReason || decision.reasonTextZh,
      reasonCode: decision.reason,
      ...(rawInitialGoal ? { initialGoal: rawInitialGoal } : {}),
      ...(run.target?.url ? { targetUrl: run.target.url } : {}),
      ...(tabInfo?.title ? { targetTitle: tabInfo.title } : {}),
      requiresConfirmation: true,
      createdAt: this.host.now(),
    };

    return {
      ok: true,
      outputTrust: "trusted-status",
      observation: JSON.stringify({
        ok: true,
        proposal,
        instruction:
          "Live 交接确认卡片已准备好并会在对话中展示。请立即用 1-2 句话简短告知用户点击下方按钮即可开启 Live 并继续，不要再调用其他工具，立刻结束当前回合以释放任务锁。",
      }),
    };
  }

  async startManualLive(input: {
    target?: PageTarget | undefined;
    conversationId?: ConversationId | undefined;
    runId?: AgentRun["id"] | undefined;
    mode?: RunMode | undefined;
    recommendedMode?: LiveHandoffMode | undefined;
  }): Promise<{ live: ManualLiveStateSnapshot; snapshot: AgentSessionSnapshot }> {
    const parsedTarget = input.target ? PageTargetSchema.parse(input.target) : undefined;
    if (parsedTarget && !parsedTarget.documentId) {
      throw domainError("STALE_TARGET", "The page document is not registered");
    }
    const target =
      parsedTarget?.url && /^https?:\/\//iu.test(parsedTarget.url) ? parsedTarget : undefined;
    if (!this.host.options.visionStreamBridge) {
      throw domainError("INVALID_CONFIGURATION", "实时视频流服务未就绪");
    }
    if (this.liveStarting || this.liveController?.isActive()) {
      throw domainError("CONVERSATION_BUSY", "Live 会话已在运行中");
    }
    // If a conflicting run in `this.host.active` has already reached a terminal supervisor state
    // (its `finally` teardown is just releasing the lease), wait briefly for it to finish cleanly.
    const settlingPromises: Promise<void>[] = [];
    for (const [activeRunId, activeRun] of this.host.active) {
      const matches =
        (input.runId !== undefined && activeRunId === input.runId) ||
        (input.conversationId !== undefined && activeRun.conversationId === input.conversationId) ||
        (target !== undefined && activeRun.tabId !== undefined && activeRun.tabId === target.tabId);
      if (!matches) continue;
      const runRecord = await this.host.options.supervisor
        .getRun(activeRunId)
        .catch(() => undefined);
      if (runRecord && terminalStatuses.has(runRecord.status)) {
        settlingPromises.push(activeRun.promise.catch(() => undefined));
      }
    }
    if (settlingPromises.length > 0) {
      await Promise.race([
        Promise.all(settlingPromises),
        new Promise<void>((resolve) => setTimeout(resolve, 1_500)),
      ]);
    }
    if (this.liveStarting || this.liveController?.isActive()) {
      throw domainError("CONVERSATION_BUSY", "Live 会话已在运行中");
    }
    const conflictingActiveNormal = (() => {
      for (const [activeRunId, activeRun] of this.host.active) {
        if (input.runId !== undefined && activeRunId === input.runId) return true;
        if (
          input.conversationId !== undefined &&
          activeRun.conversationId === input.conversationId
        ) {
          return true;
        }
        if (target && activeRun.tabId !== undefined && activeRun.tabId === target.tabId) {
          return true;
        }
      }
      if (target) {
        const tabOwner = this.host.tabWriteOwners.get(target.tabId);
        if (tabOwner && this.host.active.has(tabOwner.runId)) return true;
      }
      return false;
    })();
    if (conflictingActiveNormal) {
      throw domainError(
        "CONVERSATION_BUSY",
        "当前标签页或会话存在进行中的普通任务，请先等待完成或停止后再开启 Live",
      );
    }
    // Set `liveStarting` synchronously BEFORE any `await` to eliminate double-click concurrency races.
    this.liveStarting = true;
    this.liveStartingScope = {
      ...(input.conversationId === undefined ? {} : { conversationId: input.conversationId }),
      ...(target === undefined ? {} : { tabId: target.tabId }),
    };
    if (target) {
      this.liveLastObservedTabId = target.tabId;
    }
    let leaseConversationId: ConversationId | undefined;
    let createdRunId: AgentRun["id"] | undefined;
    let finalized = false;
    let liveTitleNamingPromise: Promise<void> | undefined;
    let liveTitleNamingTriggered = false;
    const liveTitleAbort = new AbortController();

    const commitLocalLiveTitleFallback = async (
      runId: AgentRun["id"],
      convId: ConversationId,
    ): Promise<void> => {
      const saved = await this.host.conversationLease
        .run(convId, async () => {
          const latest = await this.host.conversations.get(convId).catch(() => undefined);
          if (!latest) return false;
          if (
            normalizeConversationTitleSource(
              latest.conversation.titleSource,
              latest.conversation.title,
            ) !== "default"
          ) {
            return false;
          }
          const firstUser = latest.messages.find((message) => message.role === "user");
          if (!firstUser) return false;
          const derived = deriveConversationTitleFromUserText(firstUser.content);
          if (!derived) return false;
          const authority = this.host.durableConversationLease.authority(convId);
          if (!authority) return false;
          await this.host.conversations.save(
            ConversationSchema.parse({
              ...latest.conversation,
              title: derived,
              titleSource: "auto",
              updatedAt: this.host.now(),
              revision: latest.conversation.revision + 1,
            }),
            latest.messages,
            { lease: authority },
          );
          return true;
        })
        .catch(() => false);
      if (saved) {
        await this.host.options.supervisor
          .transition(runId, "transcript_updated", { titleUpdated: true })
          .catch(() => undefined);
      }
    };

    const finalizeLiveRun = async (
      runId: AgentRun["id"],
      convId: ConversationId,
      reason: ManualLiveStopReason,
      errorMsg?: string,
    ): Promise<void> => {
      if (finalized) return;
      finalized = true;
      const pendingResolver = this.liveApprovalResolvers.get(runId);
      if (pendingResolver) {
        this.liveApprovalResolvers.delete(runId);
        pendingResolver({ decision: "reject" });
      }
      // Give any in-flight title summarization a brief grace window before releasing the lease,
      // and ensure at least a clean derived local title is committed when a user turn occurred.
      if (liveTitleNamingPromise) {
        await Promise.race([
          liveTitleNamingPromise.catch(() => undefined),
          new Promise<void>((resolve) => setTimeout(resolve, 1_200)),
        ]);
      }
      liveTitleAbort.abort();
      await commitLocalLiveTitleFallback(runId, convId).catch(() => undefined);
      try {
        const current = await this.host.options.supervisor.getRun(runId);
        if (current && !terminalStatuses.has(current.status)) {
          if (reason === "error" || reason === "disconnected") {
            await this.host.options.supervisor.transition(runId, "failed", {
              message: errorMsg ?? "Live 会话已断开",
            });
          } else if (reason === "user_stopped") {
            await this.host.options.supervisor.transition(runId, "completed", {
              reason: "manual_live_stopped",
            });
          } else {
            await this.host.options.supervisor.transition(runId, "aborted", {
              reason,
              ...(errorMsg ? { message: errorMsg } : {}),
            });
          }
        }
      } catch {
        // Best-effort run finalization during teardown.
      } finally {
        await this.host.durableConversationLease.release(convId).catch(() => false);
        await this.host.notifyRunTerminal(runId).catch(() => undefined);
      }
    };

    try {
      const persistedRuns = await this.host.options.supervisor.listRuns();
      const staleManualLiveRuns = persistedRuns.filter(
        (candidate) =>
          !terminalStatuses.has(candidate.status) &&
          candidate.providerProfileId === "gemini-live-manual" &&
          !this.isManualLiveRun(candidate.id),
      );
      for (const stale of staleManualLiveRuns) {
        await this.host.options.supervisor
          .transition(stale.id, "aborted", { source: "manual-live-orphaned-cleanup" })
          .catch(() => undefined);
        await this.host.durableConversationLease.release(stale.conversationId).catch(() => false);
        await this.host.notifyRunTerminal(stale.id).catch(() => undefined);
      }
      const busyNormalRun = persistedRuns.find(
        (candidate) =>
          !terminalStatuses.has(candidate.status) &&
          candidate.status !== "created" &&
          candidate.providerProfileId !== "gemini-live-manual" &&
          ((input.runId !== undefined && candidate.id === input.runId) ||
            (input.conversationId !== undefined &&
              candidate.conversationId === input.conversationId) ||
            (target !== undefined && candidate.target?.tabId === target.tabId)),
      );
      if (busyNormalRun) {
        throw domainError(
          "CONVERSATION_BUSY",
          "当前标签页或会话存在进行中的任务，请先停止后再开启 Live",
        );
      }
      const [rawVisionSettings, providerProfiles, fallbackProfile, rawAgentSettings] =
        await Promise.all([
          this.host.options.visionStreamBridge.loadSettings().catch(() => undefined),
          this.host.options.visionStreamBridge.loadProviderProfiles?.().catch(() => undefined),
          this.host.options.loadProviderProfile(undefined, target?.url).catch(() => undefined),
          this.host.options.loadAgentSettings?.().catch(() => undefined),
        ]);
      const rawNormalizedVisionConfig = normalizeVisionStreamSettings(rawVisionSettings);
      if (rawNormalizedVisionConfig.duplexModel?.enabled === false) {
        throw domainError(
          "INVALID_CONFIGURATION",
          "实时视频流模型已关闭，请先在「设置 → Agent 安全护栏 → 实时视频流模型配置」或快捷设置中启用后再开启 Live。",
        );
      }
      const visionConfig: VisionStreamSettings =
        input.recommendedMode !== undefined
          ? {
              ...rawNormalizedVisionConfig,
              duplexModel: {
                source: rawNormalizedVisionConfig.duplexModel?.source ?? "standalone",
                apiKey: rawNormalizedVisionConfig.duplexModel?.apiKey ?? "",
                baseUrl: rawNormalizedVisionConfig.duplexModel?.baseUrl ?? "",
                ...(rawNormalizedVisionConfig.duplexModel?.enabled === undefined
                  ? {}
                  : { enabled: rawNormalizedVisionConfig.duplexModel.enabled }),
                ...(rawNormalizedVisionConfig.duplexModel?.profileId === undefined
                  ? {}
                  : { profileId: rawNormalizedVisionConfig.duplexModel.profileId }),
                model: resolveLiveHandoffModel(
                  input.recommendedMode,
                  rawNormalizedVisionConfig.duplexModel?.model,
                ),
              },
            }
          : rawNormalizedVisionConfig;
      // Validate Live credentials/model BEFORE creating any Conversation, Run, or durable lease
      // so missing API keys fail immediately without leaving orphaned failed runs in history.
      const liveReadiness = checkManualLiveReadiness(
        visionConfig,
        providerProfiles,
        fallbackProfile,
      );
      if (!liveReadiness.ready) {
        if (liveReadiness.reason === "disabled") {
          throw domainError(
            "INVALID_CONFIGURATION",
            "实时视频流模型已关闭，请先在「设置 → Agent 安全护栏 → 实时视频流模型配置」或快捷设置中启用后再开启 Live。",
          );
        }
        if (liveReadiness.reason === "unsupported_model") {
          throw domainError(
            "INVALID_CONFIGURATION",
            `模型「${liveReadiness.model}」不支持 Gemini Live Interactions API，请改用 gemini-live-1 或 gemini-live-duplex-1。`,
          );
        }
        throw domainError(
          "INVALID_CONFIGURATION",
          "未配置 Google Gemini API Key，请先在「设置 → Agent 安全护栏 → 实时视频流模型配置」填写有效凭据后再开启 Live。",
        );
      }
      const agentSettings = AgentBehaviorSettingsSchema.parse({
        ...defaultAgentSettings,
        ...rawAgentSettings,
      });

      const now = this.host.now();
      let existingConversation: Conversation | undefined;
      let existingMessages: CanonicalMessage[] = [];
      let reuseExisting = false;
      if (input.runId) {
        const existing = await this.host.getSnapshot(input.runId);
        if (existing) {
          if (existing.run.status !== "created" && !terminalStatuses.has(existing.run.status)) {
            throw domainError(
              "CONVERSATION_BUSY",
              "当前会话存在进行中的任务，请先停止后再开启 Live",
            );
          }
          existingConversation = existing.conversation;
          existingMessages = [...existing.messages];
          reuseExisting = true;
        }
      }
      if (!reuseExisting && input.conversationId) {
        const existingByConversation = await this.host.conversations.get(input.conversationId);
        if (existingByConversation) {
          const latestRunId = existingByConversation.conversation.currentRunId;
          const latestRun =
            persistedRuns.find((candidate) => candidate.id === latestRunId) ??
            (latestRunId ? await this.host.options.supervisor.getRun(latestRunId) : undefined);
          if (
            latestRun &&
            latestRun.status !== "created" &&
            !terminalStatuses.has(latestRun.status)
          ) {
            throw domainError(
              "CONVERSATION_BUSY",
              "当前会话存在进行中的任务，请先停止后再开启 Live",
            );
          }
          existingConversation = existingByConversation.conversation;
          existingMessages = [...existingByConversation.messages];
          reuseExisting = true;
        }
      }
      const runId = RunIdSchema.parse(createId("run"));
      createdRunId = runId;
      const siteOrigin = target?.url ? conversationSiteOrigin(target.url) : undefined;
      let conversation: Conversation;
      if (!reuseExisting || !existingConversation) {
        const conversationId =
          input.conversationId ?? ConversationIdSchema.parse(createId("conversation"));
        conversation = ConversationSchema.parse({
          id: conversationId,
          currentRunId: runId,
          title: CONVERSATION_TITLE_DEFAULT,
          titleSource: "default",
          ...(siteOrigin === undefined ? {} : { siteOrigin }),
          executionMode:
            agentSettings.defaultConversationExecutionMode === "inherit"
              ? undefined
              : agentSettings.defaultConversationExecutionMode,
          messageIds: [],
          createdAt: now,
          updatedAt: now,
          revision: 1,
        });
        await this.host.conversations.save(conversation, []);
      } else {
        conversation = ConversationSchema.parse({
          ...existingConversation,
          currentRunId: runId,
          ...(siteOrigin === undefined || existingConversation.siteOrigin ? {} : { siteOrigin }),
          updatedAt: now,
          revision: existingConversation.revision + 1,
        });
        await this.host.conversations.save(conversation, existingMessages);
      }

      const conversationId = conversation.id;
      const leaseAcquired = await this.host.durableConversationLease.acquire(
        conversationId,
        "running",
      );
      if (!leaseAcquired) {
        throw domainError("CONVERSATION_BUSY", "当前会话已由其他任务持有");
      }
      leaseConversationId = conversationId;

      const effectiveMode = input.mode ?? conversation.executionMode ?? agentSettings.executionMode;
      const fullAccessEnabled =
        (conversation.executionMode === undefined || conversation.executionMode === "autonomous") &&
        agentSettings.fullAccessEnabled &&
        effectiveMode !== "read_only";

      const run = await this.host.options.supervisor.createRun(
        AgentRunSchema.parse({
          id: runId,
          sessionId: SessionIdSchema.parse(createId("session")),
          conversationId,
          mode: effectiveMode,
          fullAccessEnabled,
          source: "user",
          status: "created",
          ...(target === undefined ? { contextScope: "unbound" as const } : { target }),
          providerProfileId: "gemini-live-manual",
          providerModel: visionConfig.duplexModel?.model || "gemini-live-1",
          revision: 0,
          eventSequence: 0,
          createdAt: now,
          updatedAt: now,
        }),
      );
      await this.host.options.supervisor.transition(run.id, "started", { source: "manual-live" });
      const startedRun = (await this.host.options.supervisor.getRun(run.id)) ?? run;
      this.host.options.onRunStarted?.(
        {
          run: startedRun,
          conversation,
          messages: existingMessages,
        },
        "start",
      );
      this.host.recordTrajectory(run.id, "runtime.configuration", {
        mode: "manual-live",
        model: startedRun.providerModel,
        targetUrl: target?.url ?? "about:blank",
      });

      const targetUrl = target?.url ?? "about:blank";
      const runtime = await this.host.options.loadRuntimeContext?.(targetUrl, target);
      // Always pass `hasPageTarget = true` when declaring Live's toolset because Gemini Live
      // Interactions declares tools ONCE at session start — even if Live starts in pure-chat
      // ("unbound") mode, calling browser_tab_open or switching to a web tab immediately upgrades
      // Live to screen-sharing where page tools must already be declared!
      const preparedContext = buildRuntimeModelContext(
        conversation,
        existingMessages,
        false,
        this.host.options.tools,
        runtime,
        this.host.now(),
        true,
        targetUrl,
      );
      // Gemini Live Interactions API declares tools once at session creation (unlike multi-turn
      // REST progressive discovery), so exclude REST-only discovery/reflection proxies and keep
      // direct browser/navigation/tab/web tools cleanly declared.
      const LIVE_EXCLUDED_TOOL_NAMES = new Set([
        "search_tools",
        "call_tool",
        "record_reflection",
        "spawn_sub_agent",
        "page_replay_observed_get",
        REQUEST_LIVE_HANDOFF_TOOL_NAME,
      ]);
      const liveTools = preparedContext.tools.filter(
        (tool) => !LIVE_EXCLUDED_TOOL_NAMES.has(tool.name),
      );
      const rawSkillContextMessages = (runtime?.contextMessages ?? []).filter(
        (msg) =>
          msg.includes('<duoflow_context source="skills"') ||
          msg.includes('<wa_context source="skills"'),
      );
      const liveSkillContextMessages = rawSkillContextMessages.map((msg) =>
        msg.replace(
          /优先调用 search_tools\(query='run_skill_guide'\) 后用 call_tool 执行 run_skill_guide\(name, parameters\)/gu,
          "直接调用 run_skill_guide({ name, mode: 'guide' })",
        ),
      );
      const LIVE_MEMORY_CONTEXT_CHAR_LIMIT = 2_400;
      const liveMemoryContextMessages = (runtime?.contextMessages ?? [])
        .filter(
          (msg) =>
            msg.includes('<duoflow_context source="memory"') ||
            msg.includes('<wa_context source="memory"'),
        )
        .map((msg) =>
          msg.length <= LIVE_MEMORY_CONTEXT_CHAR_LIMIT
            ? msg
            : `${msg.slice(0, LIVE_MEMORY_CONTEXT_CHAR_LIMIT - 1).trimEnd()}…`,
        );
      if (
        liveSkillContextMessages.length > 0 &&
        !liveTools.some((t) => t.name === "run_skill_guide")
      ) {
        const skillGuideTool = preparedContext.allTools.find((t) => t.name === "run_skill_guide");
        if (skillGuideTool) {
          liveTools.push(skillGuideTool);
        }
      }
      const priorContextSummary = buildLivePriorContextSummary(existingMessages);
      const liveSystemParts = [
        ...(runtime?.systemPrompt ? [runtime.systemPrompt] : []),
        ...liveMemoryContextMessages,
        ...liveSkillContextMessages,
        ...(target && isPdfViewerUrl(targetUrl) ? [PDF_RUNTIME_SYSTEM_NOTE] : []),
        ...(!target
          ? [
              "当前 Live 会话以纯对话模式启动（未共享网页画面）。你可以直接通过语音或文字交流，也可使用 web_search / fetch_url / browser_tabs_list / browser_tab_open。只有当会话绑定到普通 HTTP(S) 网页后（例如你调用 browser_tab_open 打开网页或用户切换到普通网页），再使用 page_snapshot / click_element 等页面 DOM 工具。",
            ]
          : []),
        ...(priorContextSummary ? [priorContextSummary] : []),
      ];
      const baseSystemPrompt =
        liveSystemParts.join("\n\n") ||
        (preparedContext.messages.find((message) => message.role === "system")?.content ?? "");
      const systemPrompt = baseSystemPrompt;

      let messages = [...existingMessages];
      const saveMessage = async (message: CanonicalMessage) => {
        await this.host.conversationLease.run(conversationId, async () => {
          const sanitized =
            this.host.options.toolCallProtection?.sanitizeMessage(message) ?? message;
          const latest = await this.host.conversations.get(conversationId);
          const base = latest?.conversation ?? conversation;
          const currentMessages = latest ? [...latest.messages] : [...messages];
          const idx = currentMessages.findIndex((item) => item.id === sanitized.id);
          if (idx >= 0) currentMessages[idx] = sanitized;
          else currentMessages.push(sanitized);
          messages = currentMessages;
          const nextIds = currentMessages.map((item) => item.id);
          conversation = ConversationSchema.parse({
            ...base,
            messageIds: nextIds,
            updatedAt: this.host.now(),
            revision: base.revision + 1,
          });
          await this.host.conversations.save(conversation, currentMessages);
        });
      };
      const updateAssistantToolCallStatus = async (
        idempotencyKey: string,
        nextStatus: ToolCall["status"],
      ) => {
        const prefix = `${run.id}:`;
        const callId = idempotencyKey.startsWith(prefix)
          ? idempotencyKey.slice(prefix.length)
          : idempotencyKey;
        const parent = messages.find((item) =>
          item.toolCalls?.some((callItem) => callItem.id === callId),
        );
        if (!parent?.toolCalls) return;
        await saveMessage(
          CanonicalMessageSchema.parse({
            ...parent,
            toolCalls: parent.toolCalls.map((callItem) =>
              callItem.id === callId ? { ...callItem, status: nextStatus } : callItem,
            ),
            updatedAt: this.host.now(),
          }),
        );
      };
      const updateConversationUsage = async (patch: {
        usage?: {
          inputTokens?: number | null;
          outputTokens?: number | null;
          totalTokens?: number | null;
        };
        estimatedPromptTokens?: number;
        latencyMs?: number;
      }) => {
        await this.host.conversationLease.run(conversationId, async () => {
          const latest = await this.host.conversations.get(conversationId);
          if (!latest) return;
          const stats = latest.conversation.stats ?? {
            turns: 0,
            totalTokens: 0,
          };
          conversation = ConversationSchema.parse({
            ...latest.conversation,
            stats: {
              ...stats,
              turns: stats.turns + 1,
              totalTokens: stats.totalTokens + (patch.usage?.totalTokens ?? 0),
              ...(patch.estimatedPromptTokens !== undefined
                ? { lastPromptTokens: patch.estimatedPromptTokens }
                : {}),
              ...(patch.latencyMs !== undefined ? { lastLatencyMs: patch.latencyMs } : {}),
            },
            updatedAt: this.host.now(),
            revision: latest.conversation.revision + 1,
          });
          await this.host.conversations.save(conversation, latest.messages);
        });
      };

      const resolveLiveTarget = (): PageTarget | undefined => {
        const current = this.liveController?.target ?? target;
        if (!current) return undefined;
        const fresh = this.host.options.resolveFallbackDocumentTarget?.(current.tabId, 0);
        if (fresh?.documentId && fresh.url && /^https?:\/\//iu.test(fresh.url)) {
          return fresh;
        }
        return current;
      };
      const buildLiveDispatchContext = (signal: AbortSignal): DispatchContext => {
        const liveTarget = resolveLiveTarget();
        return {
          mode: effectiveMode,
          site: liveTarget?.url ?? targetUrl,
          ...(conversation?.siteOrigin === undefined
            ? {}
            : { workspaceOrigin: conversation?.siteOrigin }),
          fullAccessEnabled,
          source: "user",
          surface: "agent",
          conversationId,
          sessionId: conversationId,
          researchMode: false,
          // Reset per Live tool dispatch (mirroring afterToolRound in normal Agent runs)
          // so long multi-turn Live sessions never deplete the preview budget to 0.
          fileReadBudgetState: createToolFileReadBudgetState(),
          ...(liveTarget === undefined ? {} : { target: liveTarget }),
          signal,
          verifyLease: () => this.host.verifyOrRecoverConversationLease(conversationId),
          verifyWriteLease: () => this.host.durableConversationLease.verify(conversationId),
        };
      };

      const dispatchLiveToolCall = async (
        initialCall: ToolCall,
        _def: ToolDefinition,
        signal: AbortSignal,
      ): Promise<ManualLiveToolOutcome> => {
        const normalizedInitialCall = (() => {
          if (initialCall.name === "page_snapshot") {
            const args = { ...initialCall.arguments };
            if (typeof args.snapshotRef === "string" && /^fileRef_/u.test(args.snapshotRef)) {
              delete args.snapshotRef;
              args.viewportOnly = true;
            } else if (
              args.viewportOnly === undefined &&
              args.selector === undefined &&
              args.snapshotRef === undefined
            ) {
              args.viewportOnly = true;
            }
            return ToolCallSchema.parse({ ...initialCall, arguments: args });
          }
          // In Manual Live mode, opening or switching to a tab must activate it so
          // captureVisibleTab streams the new page and SPAs (e.g. TikTok/YouTube) hydrate
          // instead of sitting throttled in a hidden background tab.
          if (initialCall.name === "browser_tab_open") {
            if (initialCall.arguments.active !== true) {
              return ToolCallSchema.parse({
                ...initialCall,
                arguments: { ...initialCall.arguments, active: true },
              });
            }
          } else if (initialCall.name === "switch_tab") {
            if (initialCall.arguments.activate !== true) {
              return ToolCallSchema.parse({
                ...initialCall,
                arguments: { ...initialCall.arguments, activate: true },
              });
            }
          }
          return initialCall;
        })();
        const context = buildLiveDispatchContext(signal);
        let call = await this.host.withEffectiveCapability(normalizedInitialCall, context);
        const invalid = await this.host.options.preflightTool?.(call, context);
        if (invalid && !invalid.ok) {
          return { ok: false, errorMessage: invalid.error.message };
        }
        const currentRunRecord = (await this.host.options.supervisor.getRun(run.id)) ?? run;
        const tabOccupied = await this.host.checkTabOccupancyForTool(
          call,
          currentRunRecord,
          context,
        );
        if (tabOccupied && !tabOccupied.ok) {
          return { ok: false, errorMessage: tabOccupied.error.message };
        }

        let approvalRequirement = await this.host.options.requiresToolApproval?.(call, context);
        if (approvalRequirement === true) {
          const reused = await this.host.options.reuseToolApproval?.(call, context);
          if (reused) {
            const approved = ToolCallSchema.parse(reused.call);
            if (
              approved.id !== call.id ||
              approved.runId !== call.runId ||
              !approved.approvalGrantId
            ) {
              return { ok: false, errorMessage: "Tool authorization changed the pending call" };
            }
            call = approved;
            const verifyLease = context.verifyLease;
            context.verifyLease = async () =>
              Boolean(await verifyLease?.()) && (await reused.verifyApproval());
            approvalRequirement = false;
          }
        }

        try {
          this.host.options.onTrajectoryEvent?.(run.id, "tool.policy", {
            callId: call.id,
            name: call.name,
            approvalRequired: Boolean(approvalRequirement),
            approved: call.status === "approved",
          });
        } catch {
          // Best-effort telemetry.
        }

        if (approvalRequirement) {
          await this.host.options.supervisor.setActivity(run.id, "approval", call.name);
          const storedCall = (await this.host.options.toolCallProtection?.protect(call)) ?? call;
          await this.host.toolCalls.save(
            ToolCallSchema.parse({
              ...storedCall,
              ...(typeof approvalRequirement === "object"
                ? { approvalContext: approvalRequirement.context }
                : {}),
              updatedAt: this.host.now(),
            }),
          );
          await this.host.options.supervisor.transition(run.id, "paused", {
            reason: "approval-required",
            toolCallId: call.id,
          });

          const resolution = await new Promise<{
            decision: "approve" | "reject";
            selection?: ApprovalSelection | undefined;
          }>((resolve, reject) => {
            const onAbort = () => {
              this.liveApprovalResolvers.delete(run.id);
              reject(new DOMException("Live session stopped during approval", "AbortError"));
            };
            if (signal.aborted) {
              onAbort();
              return;
            }
            signal.addEventListener("abort", onAbort, { once: true });
            this.liveApprovalResolvers.set(run.id, (result) => {
              signal.removeEventListener("abort", onAbort);
              resolve(result);
            });
          });

          if (resolution.decision !== "approve") {
            await this.host.toolCalls.save(
              ToolCallSchema.parse({ ...storedCall, status: "failed", updatedAt: this.host.now() }),
            );
            await updateAssistantToolCallStatus(call.idempotencyKey, "failed");
            await this.host.options.supervisor.transition(run.id, "resumed", {
              reason: "approval-rejected",
              toolCallId: call.id,
            });
            return {
              ok: false,
              rejected: true,
              errorMessage: "User rejected this tool call.",
            };
          }

          if (!this.host.options.authorizeTool) {
            return { ok: false, errorMessage: "Tool authorization is unavailable" };
          }
          const authorized = await this.host.options.authorizeTool(call, context);
          call = ToolCallSchema.parse({
            ...authorized,
            ...(call.effectiveCapability === undefined
              ? {}
              : { effectiveCapability: call.effectiveCapability }),
          });
          if (resolution.selection?.conversationViewId && this.host.options.rememberToolApproval) {
            const verifyApproval = await this.host.options.rememberToolApproval(
              call,
              context,
              resolution.selection.conversationViewId,
            );
            const verifyLease = context.verifyLease;
            context.verifyLease = async () =>
              Boolean(await verifyLease?.()) && (await verifyApproval());
          }
          await this.host.options.supervisor.transition(run.id, "resumed", {
            reason: "approval-granted",
            toolCallId: call.id,
          });
        }

        signal.throwIfAborted();
        await this.host.options.supervisor.transitionWith(
          run.id,
          "tool_dispatched",
          { toolCallId: call.id },
          (next) => addActiveToolCall(next, call.id),
        );
        const storedDispatch = (await this.host.options.toolCallProtection?.protect(call)) ?? call;
        await this.host.toolCalls.save(
          ToolCallSchema.parse({
            ...storedDispatch,
            status: "dispatched",
            updatedAt: this.host.now(),
          }),
        );
        await updateAssistantToolCallStatus(call.idempotencyKey, "dispatched");
        try {
          this.host.options.onTrajectoryEvent?.(run.id, "tool.call", {
            callId: call.id,
            name: call.name,
            arguments: projectExtensionCallArguments(call.name, call.arguments) ?? call.arguments,
            status: call.status,
          });
        } catch {
          // Best-effort telemetry.
        }

        const dispatched = await this.host.options.dispatchTool(call, context);
        if (dispatched.ok && this.liveController?.isActive()) {
          const followTab = extractLiveFollowTabFromToolResult(
            call.name,
            call.arguments,
            dispatched.observation,
          );
          if (
            followTab &&
            (!followTab.url || /^https?:\/\//iu.test(followTab.url)) &&
            !this.isTabOccupiedByOtherActiveRun(followTab.tabId, conversationId)
          ) {
            this.liveLastObservedTabId = followTab.tabId;
            const nextTarget = await this.resolveOrRecoverLiveTarget(
              followTab.tabId,
              followTab.url,
            );
            if (nextTarget?.documentId && nextTarget.url && /^https?:\/\//iu.test(nextTarget.url)) {
              const freshTab = await this.host
                .lookupTabInfo(nextTarget.tabId)
                .catch(() => undefined);
              await this.rebindLiveToTarget(nextTarget, freshTab?.title ?? followTab.title);
            }
          } else if (this.liveController.target) {
            const currentBound = this.liveController.target;
            let postTarget = this.host.options.resolveFallbackDocumentTarget?.(
              currentBound.tabId,
              0,
            );
            if (
              (!postTarget ||
                (call.name === "navigate" && postTarget.documentId === currentBound.documentId)) &&
              (call.name === "navigate" || call.name === "go_back")
            ) {
              postTarget = await this.resolveOrRecoverLiveTarget(currentBound.tabId);
            }
            if (
              postTarget?.documentId &&
              postTarget.url &&
              /^https?:\/\//iu.test(postTarget.url) &&
              (postTarget.documentId !== currentBound.documentId ||
                postTarget.url !== currentBound.url)
            ) {
              const freshTab = await this.host
                .lookupTabInfo(postTarget.tabId)
                .catch(() => undefined);
              await this.rebindLiveToTarget(postTarget, freshTab?.title);
            }
          }
        }
        try {
          this.host.options.onTrajectoryEvent?.(run.id, "tool.result", {
            callId: call.id,
            name: call.name,
            result: dispatched,
          });
        } catch {
          // Best-effort telemetry.
        }
        if (dispatched.ok) {
          const parsedArtifactIds = dispatched.artifactIds?.map((id) => ArtifactIdSchema.parse(id));
          const parsedModelArtifactIds = dispatched.modelArtifactIds?.map((id) =>
            ArtifactIdSchema.parse(id),
          );
          let inlineImage: ManualLiveToolOutcome["inlineImage"];
          if (
            call.name === "take_screenshot" &&
            parsedModelArtifactIds &&
            parsedModelArtifactIds.length > 0 &&
            typeof OffscreenCanvas !== "undefined" &&
            typeof createImageBitmap === "function"
          ) {
            try {
              const firstModelArtifactId = parsedModelArtifactIds[0];
              const art = firstModelArtifactId
                ? await this.host.options.database.artifacts.get(firstModelArtifactId)
                : undefined;
              const blobRow = art
                ? await this.host.options.database.artifactBlobs.get(art.sha256)
                : undefined;
              if (blobRow?.blob) {
                const bmp = await createImageBitmap(blobRow.blob);
                try {
                  const canvas = new OffscreenCanvas(bmp.width, bmp.height);
                  const ctx = canvas.getContext("2d");
                  if (ctx) {
                    ctx.drawImage(bmp, 0, 0);
                    const jpegBlob = await canvas.convertToBlob({
                      type: "image/jpeg",
                      quality: 0.84,
                    });
                    const bytes = new Uint8Array(await jpegBlob.arrayBuffer());
                    let bin = "";
                    const chunk = 0x8000;
                    for (let i = 0; i < bytes.length; i += chunk) {
                      bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
                    }
                    inlineImage = {
                      dataBase64: btoa(bin),
                      mediaType: "image/jpeg",
                      width: bmp.width,
                      height: bmp.height,
                    };
                  }
                } finally {
                  bmp.close();
                }
              }
            } catch {
              // Best-effort inline image conversion for Live stream.
            }
          }
          return {
            ok: true,
            observation: dispatched.observation,
            observationTrust: dispatched.outputTrust,
            ...(parsedArtifactIds ? { artifactIds: parsedArtifactIds } : {}),
            ...(parsedModelArtifactIds ? { modelArtifactIds: parsedModelArtifactIds } : {}),
            ...(inlineImage ? { inlineImage } : {}),
          };
        }
        return {
          ok: false,
          errorMessage: enrichLiveToolError(call.name, dispatched.error.message),
        };
      };

      const triggerLiveAutoTitle = () => {
        if (liveTitleNamingTriggered) return;
        liveTitleNamingTriggered = true;
        liveTitleNamingPromise = (async () => {
          const latest = await this.host.conversations.get(conversationId).catch(() => undefined);
          if (!latest) return;
          if (
            normalizeConversationTitleSource(
              latest.conversation.titleSource,
              latest.conversation.title,
            ) !== "default"
          ) {
            return;
          }
          if (!latest.messages.some((message) => message.role === "user")) {
            liveTitleNamingTriggered = false;
            return;
          }
          if (this.host.options.autoNameConversations && fallbackProfile) {
            const snap = await this.host.getSnapshot(run.id).catch(() => undefined);
            if (snap) {
              const provider = this.host.options.createProvider(fallbackProfile);
              await this.host
                .nameInitialConversation(snap, provider, liveTitleAbort.signal)
                .catch(() => undefined);
              return;
            }
          }
          await commitLocalLiveTitleFallback(run.id, conversationId);
        })();
      };

      const tabInfo = target
        ? await this.host.lookupTabInfo(target.tabId).catch(() => undefined)
        : undefined;
      const frameSource = this.host.options.visionStreamBridge.createFrameSource(run.id);
      const controller = new ManualLiveSessionController({
        config: visionConfig,
        ...(providerProfiles ? { profiles: providerProfiles } : {}),
        ...(fallbackProfile ? { fallbackProfile } : {}),
        ...(target ? { target } : {}),
        ...(tabInfo?.title ? { pageTitle: tabInfo.title } : {}),
        runId: run.id,
        conversationId,
        systemPrompt,
        tools: liveTools,
        frameSource,
        isDocumentCurrent: this.host.options.resolveFallbackDocumentTarget
          ? (tabId, documentId) =>
              this.host.options.resolveFallbackDocumentTarget?.(tabId, 0)?.documentId === documentId
          : undefined,
        resolveCurrentTarget: this.host.options.resolveFallbackDocumentTarget
          ? (tabId) => this.host.options.resolveFallbackDocumentTarget?.(tabId, 0)
          : undefined,
        dispatchToolCall: dispatchLiveToolCall,
        checkpoint: async (cp) => {
          if (cp.type === "assistant") {
            this.host.recordTrajectory(run.id, "live.assistant_turn", {
              messageId: cp.message.id,
              content: cp.message.content,
              toolCalls: cp.message.toolCalls?.map((item) => ({
                id: item.id,
                name: item.name,
                arguments: item.arguments,
              })),
              durationMs: cp.durationMs,
              ...(cp.usage ? { usage: cp.usage } : {}),
            });
          } else if (cp.type === "tool-result") {
            this.host.recordTrajectory(run.id, "live.tool_result", {
              toolCallId: cp.call.id,
              name: cp.call.name,
              ok: cp.result.ok,
              durationMs: cp.durationMs,
              observation: cp.result.ok ? cp.result.observation : cp.result.error?.message,
            });
          }
          await this.host.checkpoint(
            run.id,
            cp,
            saveMessage,
            updateConversationUsage,
            updateAssistantToolCallStatus,
          );
        },
        onUserSpeechTranscript: async (spokenText) => {
          const clean = spokenText.trim();
          if (!clean) return;
          this.host.recordTrajectory(run.id, "live.user_transcript", { text: clean });
          const saved = await this.host.conversationLease.run(conversationId, async () => {
            const nowTs = this.host.now();
            const latest = await this.host.conversations.get(conversationId);
            if (!latest) return undefined;
            const msg = userMessage(conversationId, clean, nowTs);
            const nextMessages = [...latest.messages, msg];
            const shouldSetFallbackTitle =
              normalizeConversationTitleSource(
                latest.conversation.titleSource,
                latest.conversation.title,
              ) === "default" && isDefaultLiveConversationTitle(latest.conversation.title);
            const nextConversation = ConversationSchema.parse({
              ...latest.conversation,
              ...(shouldSetFallbackTitle
                ? { title: deriveConversationTitleFromUserText(clean) || latest.conversation.title }
                : {}),
              messageIds: nextMessages.map((item) => item.id),
              updatedAt: nowTs,
              revision: latest.conversation.revision + 1,
            });
            await this.host.conversations.save(nextConversation, nextMessages);
            return { messageId: msg.id, shouldSetFallbackTitle };
          });
          if (!saved) return;
          await this.host.options.supervisor
            .transition(run.id, "transcript_updated", {
              messageId: saved.messageId,
              source: "manual-live-voice",
              ...(saved.shouldSetFallbackTitle ? { titleUpdated: true } : {}),
            })
            .catch(() => undefined);
        },
        onTurnCompleted: () => {
          triggerLiveAutoTitle();
        },
        onAudioChunk: (chunk) => {
          this.host.options.onManualLiveAudioChunk?.(chunk);
        },
        onAudioInterrupt: () => {
          this.host.options.onManualLiveAudioInterrupt?.();
        },
        onFramePreview: (dataUrl) => {
          this.host.options.onManualLiveFramePreview?.(dataUrl);
        },
        onTurnActivity: async (phase, detail) => {
          await this.host.options.supervisor
            .setActivity(run.id, phase, detail)
            .catch(() => undefined);
        },
        onStateChange: (state) => {
          this.lastManualLiveState = state;
          this.host.options.onManualLiveStateChange?.(state);
          if (
            (state.status === "idle" || state.status === "error") &&
            this.liveController === controller
          ) {
            this.liveController = undefined;
            const fp = finalizeLiveRun(
              run.id,
              conversationId,
              state.stopReason ?? (state.status === "error" ? "error" : "user_stopped"),
              state.error,
            ).finally(() => {
              if (this.liveFinalizePromise === fp) {
                this.liveFinalizePromise = undefined;
              }
            });
            this.liveFinalizePromise = fp;
          }
        },
        ...(this.host.options.visionStreamBridge.createWebSocket
          ? { createWebSocket: this.host.options.visionStreamBridge.createWebSocket }
          : {}),
        ...(this.host.options.visionStreamBridge.fetch
          ? { fetch: this.host.options.visionStreamBridge.fetch }
          : {}),
      });

      this.liveController = controller;
      const liveState = await controller.start();
      if (liveState.status === "idle") {
        if (this.liveController === controller) {
          this.liveController = undefined;
        }
        if (this.liveFinalizePromise) {
          await this.liveFinalizePromise.catch(() => undefined);
        } else if (createdRunId && leaseConversationId) {
          await finalizeLiveRun(
            createdRunId,
            leaseConversationId,
            liveState.stopReason ?? "user_stopped",
          );
        }
      }
      const snapshot = await this.host.requireSnapshot(run.id);
      return { live: liveState, snapshot };
    } catch (error) {
      const latestLiveState = this.liveController?.getSnapshot() ?? this.lastManualLiveState;
      const isCleanUserStop =
        latestLiveState?.stopReason === "user_stopped" ||
        (error instanceof DOMException && error.name === "AbortError") ||
        (typeof error === "object" &&
          error !== null &&
          "code" in error &&
          (error as { code?: unknown }).code === "ABORTED");
      if (this.liveController?.runId === createdRunId) {
        this.liveController = undefined;
      }
      if (createdRunId && leaseConversationId) {
        await finalizeLiveRun(
          createdRunId,
          leaseConversationId,
          isCleanUserStop ? "user_stopped" : "error",
          isCleanUserStop ? undefined : error instanceof Error ? error.message : String(error),
        );
      } else if (leaseConversationId) {
        await this.host.durableConversationLease.release(leaseConversationId).catch(() => false);
      }
      if (isCleanUserStop && createdRunId) {
        const snapshot = await this.host.requireSnapshot(createdRunId);
        return {
          live: {
            ...(latestLiveState ?? this.getManualLiveState()),
            status: "idle",
            stopReason: "user_stopped",
            error: undefined,
          },
          snapshot,
        };
      }
      throw error;
    } finally {
      this.liveStarting = false;
      this.liveStartingScope = undefined;
    }
  }

  async sendManualLiveMessage(input: {
    text: string;
    conversationId?: ConversationId | undefined;
    runId?: AgentRun["id"] | undefined;
  }): Promise<{ live: ManualLiveStateSnapshot; snapshot: AgentSessionSnapshot }> {
    const controller = this.liveController;
    if (!controller?.isActive()) {
      throw domainError("INVALID_CONFIGURATION", "当前未开启手动 Live 会话");
    }
    if (input.conversationId && controller.conversationId !== input.conversationId) {
      throw domainError("CONVERSATION_BUSY", "Live 会话绑定在另一个对话中");
    }
    if (input.runId && controller.runId !== input.runId) {
      throw domainError("CONVERSATION_BUSY", "Live 会话绑定在另一个任务中");
    }
    const text = input.text.trim();
    if (!text) {
      throw domainError("INVALID_MESSAGE", "消息内容不能为空");
    }

    const currentRun = await this.host.options.supervisor.getRun(controller.runId);
    if (!currentRun || terminalStatuses.has(currentRun.status)) {
      await this.stopManualLive(
        "disconnected",
        "Live 会话状态已结束，请重新点击 Live 开启。",
      ).catch(() => undefined);
      throw domainError("ABORTED", "Live 会话已结束，请重新点击 Live 开启");
    }

    const saved = await this.host.conversationLease.run(controller.conversationId, async () => {
      const now = this.host.now();
      const aggregate = await this.host.conversations.get(controller.conversationId);
      if (!aggregate) {
        throw domainError("NOT_FOUND", "Live conversation not found");
      }
      const msg = userMessage(controller.conversationId, text, now);
      const updatedMessages = [...aggregate.messages, msg];
      const shouldSetFallbackTitle =
        normalizeConversationTitleSource(
          aggregate.conversation.titleSource,
          aggregate.conversation.title,
        ) === "default" && isDefaultLiveConversationTitle(aggregate.conversation.title);
      const updatedConversation = ConversationSchema.parse({
        ...aggregate.conversation,
        ...(shouldSetFallbackTitle
          ? { title: deriveConversationTitleFromUserText(text) || aggregate.conversation.title }
          : {}),
        messageIds: updatedMessages.map((item) => item.id),
        updatedAt: now,
        revision: aggregate.conversation.revision + 1,
      });
      await this.host.conversations.save(updatedConversation, updatedMessages);
      return { messageId: msg.id, shouldSetFallbackTitle };
    });
    await this.host.options.supervisor.transition(controller.runId, "transcript_updated", {
      messageId: saved.messageId,
      source: "manual-live",
      ...(saved.shouldSetFallbackTitle ? { titleUpdated: true } : {}),
    });
    const activityDetail =
      controller.getScreenMode() === "sharing" ? "Live 正在观察画面并回复…" : "Live 正在实时回复…";
    await this.host.options.supervisor
      .setActivity(controller.runId, "requesting", activityDetail)
      .catch(() => undefined);

    const live = await controller.sendText(text);
    this.host.recordTrajectory(controller.runId, "live.user_message", {
      messageId: saved.messageId,
      text,
      screenMode: live.screenMode,
    });
    const snapshot = await this.host.requireSnapshot(controller.runId);
    return { live, snapshot };
  }

  setManualLiveMicrophone(enabled: boolean): ManualLiveStateSnapshot {
    if (!this.liveController?.isActive()) {
      return this.getManualLiveState();
    }
    return this.liveController.setMicrophoneEnabled(enabled);
  }

  sendManualLiveAudio(base64Pcm16: string): boolean {
    if (!this.liveController?.isActive()) return false;
    return this.liveController.sendAudioPcm16(base64Pcm16);
  }

  endManualLiveAudio(): void {
    this.liveController?.endAudio();
  }

  async stopManualLive(
    reason: ManualLiveStopReason = "user_stopped",
    errorMessage?: string,
  ): Promise<ManualLiveStateSnapshot> {
    const controller = this.liveController;
    if (!controller) {
      return this.getManualLiveState();
    }
    const pendingResolver = this.liveApprovalResolvers.get(controller.runId);
    if (pendingResolver) {
      this.liveApprovalResolvers.delete(controller.runId);
      pendingResolver({ decision: "reject" });
    }
    const stopped = await controller.stop(reason, errorMessage);
    if (this.liveController === controller) {
      this.liveController = undefined;
    }
    if (this.liveFinalizePromise) {
      await this.liveFinalizePromise.catch(() => undefined);
    }
    return stopped;
  }
}
