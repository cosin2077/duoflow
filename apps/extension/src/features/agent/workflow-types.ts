import type {
  ModelMessage,
  ModelProvider,
  RunAgentResult,
  SteeringQueue,
} from "@duoflow/agent-core";
import {
  type AgentBehaviorSettings,
  AgentBehaviorSettingsSchema,
  type AgentEnvironmentContext,
  AgentEnvironmentContextSchema,
  type AgentRun,
  type AgentSessionSnapshot,
  ArtifactIdSchema,
  type AutoSteeringContinueReason,
  type CanonicalMessage,
  type Conversation,
  ConversationIdSchema,
  type PageTarget,
  PageTargetSchema,
  type ProviderProfile,
  type QueuedInstructionId,
  type ReasoningEffort,
  type RunMode,
  RunModeSchema,
  type ToolApprovalContext,
  type ToolCall,
  type ToolCallStatus,
  type ToolCapability,
  type ToolDefinition,
} from "@duoflow/contracts";
import { z } from "zod";
import type { DuoFlowDatabase } from "../../platform/storage/database";
import type { AgentSupervisor } from "../supervisor/supervisor";
import type { DispatchContext, DispatchResult } from "../tools/dispatcher";
import type {
  ManualLiveAudioOutChunk,
  ManualLiveStateSnapshot,
} from "../vision-stream/manual-live-session";
import type { VisionStreamRunBridgeOptions } from "../vision-stream/run-bridge";
import type { UsageCounters } from "./usage-counters";

export const StartAgentInputSchema = z
  .object({
    prompt: z.string().trim().min(1).max(100_000),
    target: PageTargetSchema.optional(),
    mode: RunModeSchema.optional(),
    source: z.enum(["user", "server-remote", "runtime", "system"]).default("user"),
    researchMode: z.boolean().optional(),
    timeBudgetMs: z.number().int().min(10_000).max(86_400_000).optional(),
    conversationId: ConversationIdSchema.optional(),
    artifactIds: z.array(ArtifactIdSchema).max(20).default([]),
    environment: AgentEnvironmentContextSchema.optional(),
  })
  .strict();

export const defaultAgentSettings = AgentBehaviorSettingsSchema.parse({});
export const RUNTIME_TURN_SAFETY_LIMIT = 300;
export const MODEL_RETRY_MAX_RETRIES = 3;
export const MODEL_RETRY_BUDGET_MS = 5 * 60 * 1000;
export const MODEL_RESPONSE_START_TIMEOUT_MS = 90_000;
export const MODEL_RESPONSE_START_TIMEOUT_RETRIES = 2;
export const MODEL_PRE_OUTPUT_TIMEOUT_RETRIES = 2;
export const MODEL_ESTABLISHED_TRANSPORT_FAILURE_RETRIES = 3;

export const USER_STEERING_INTERRUPTED_JUDGE = Symbol("user-steering-interrupted-judge");

export class ApprovalPause extends Error {
  constructor() {
    super("Tool approval is pending");
    this.name = "ApprovalPause";
  }
}

export const terminalStatuses = new Set(["completed", "failed", "aborted"]);

// A stop aborts whatever the executor was working on. Calls that never reached a terminal state
// (never dispatched, dispatched but unresolved, ...) can no longer be resolved by a later step.
export const interruptedToolCallStatuses: ReadonlySet<ToolCallStatus> = new Set<ToolCallStatus>([
  "planned",
  "approved",
  "dispatched",
  "acknowledged",
]);

export const PARALLEL_TOOL_NAMES = new Set([
  "web_search",
  "web_extract",
  "fetch_url",
  "spawn_sub_agent",
]);

export interface ConversationUsageUpdate {
  requestStarted?: boolean;
  accumulateWhilePending?: boolean;
  contextWindow?: number;
  estimatedPromptTokens: number;
  latencyMs: number;
  usage?: UsageCounters;
}

export interface AutoSteeringContinuation {
  evidence: string;
  instruction: string;
  reasonCode: AutoSteeringContinueReason;
  stopReason: RunAgentResult["status"];
}

export interface AutoSteeringDiagnostic {
  runId: AgentRun["id"];
  conversationId: Conversation["id"];
  stage: "judge";
  reason: "judge_context_changed" | "judge_failed" | "judge_invalid_output" | "judge_timeout";
  message?: string;
}

export interface StartAgentInput {
  prompt: string;
  target?: PageTarget | undefined;
  mode?: RunMode;
  conversationId?: Conversation["id"];
  artifactIds?: CanonicalMessage["artifactIds"];
  environment?: AgentEnvironmentContext;
  researchMode?: boolean;
  timeBudgetMs?: number;
}

export interface AgentWorkflowOptions {
  onAssistantProgress?(runId: AgentRun["id"], message: CanonicalMessage): void;
  readPdf?: import("../pdf/attachment").PdfReader;
  resolveDiscoveredTool?(
    input: Record<string, unknown>,
    context: DispatchContext & { parentRunId: string },
  ): Promise<{ name: string; arguments: Record<string, unknown> }>;

  database: DuoFlowDatabase;
  supervisor: AgentSupervisor;
  onResearchAnchorsRemoved?: (
    anchors: readonly { id: string; pageKey: string }[],
  ) => Promise<void> | void;
  maxToolCalls?: number | undefined;
  autoNameConversations?: boolean;
  loadProviderProfile(profileId?: string, site?: string): Promise<ProviderProfile>;
  loadAgentSettings?(): Promise<Partial<AgentBehaviorSettings>>;
  saveDefaultConversationExecutionMode?(mode: RunMode | "inherit"): Promise<void>;
  loadRuntimeContext?(
    site: string,
    target?: PageTarget,
    options?: { estimateOnly?: boolean; query?: string; conversationId?: string },
  ): Promise<{
    contextMessages?: string[];
    transientContextMessages?: string[];
    systemPrompt?: string;
    tools?: ToolDefinition[];
  }>;
  getTabInfo?(tabId: number): Promise<{ title?: string; url?: string } | undefined>;
  resolveFallbackDocumentTarget?(tabId: number, frameId: number): PageTarget | undefined;
  recoverDocumentTarget?(tabId: number, expectedUrl?: string): Promise<PageTarget | undefined>;
  bindUnboundTab?(
    runId: AgentRun["id"],
    tabId: number,
    signal?: AbortSignal,
  ): Promise<{ tabId: number; documentId: string; url: string; title?: string } | undefined>;
  createProvider(profile: ProviderProfile): ModelProvider;
  prepareModelMessages?(
    messages: CanonicalMessage[],
    context: {
      profile: ProviderProfile;
      sessionId: string;
      signal: AbortSignal;
      currentMessageId?: CanonicalMessage["id"];
      estimateOnly?: boolean;
      reasoningEffort?: ReasoningEffort;
    },
  ): Promise<ModelMessage[]>;
  recoverModelInput?(
    error: unknown,
    messages: CanonicalMessage[],
    context: {
      profile: ProviderProfile;
      sessionId: string;
      signal: AbortSignal;
      currentMessageId?: CanonicalMessage["id"];
    },
  ): Promise<CanonicalMessage[] | undefined>;
  tools: ToolDefinition[];
  dispatchTool(call: ToolCall, context: DispatchContext): Promise<DispatchResult>;
  preflightTool?(call: ToolCall, context: DispatchContext): Promise<DispatchResult | undefined>;
  classifyToolCapability?(
    call: ToolCall,
    context: DispatchContext,
  ): ToolCapability | undefined | Promise<ToolCapability | undefined>;
  requiresToolApproval?(
    call: ToolCall,
    context: DispatchContext,
  ):
    | boolean
    | { context: ToolApprovalContext }
    | Promise<boolean | { context: ToolApprovalContext }>;
  authorizeTool?(call: ToolCall, context: DispatchContext): Promise<ToolCall>;
  rememberToolApproval?(
    call: ToolCall,
    context: DispatchContext,
    viewId: string,
  ): Promise<() => Promise<boolean>>;
  reuseToolApproval?(
    call: ToolCall,
    context: DispatchContext,
  ): Promise<
    | {
        call: ToolCall;
        verifyApproval(): Promise<boolean>;
      }
    | undefined
  >;
  onToolApprovalRejected?(call: ToolCall): Promise<void>;
  reconcileTool?(call: ToolCall, context: DispatchContext): Promise<DispatchResult | undefined>;
  onRunStarted?(
    snapshot: AgentSessionSnapshot,
    mode: "start" | "recover" | "continue",
    partialStart?: boolean,
  ): boolean | undefined;
  isTrajectoryRecording?(runId: AgentRun["id"]): boolean;
  onTrajectoryEvent?(runId: AgentRun["id"], type: string, data: unknown): void;
  toolCallProtection?: {
    protect(call: ToolCall): Promise<ToolCall>;
    restore(call: ToolCall): Promise<ToolCall>;
    sanitizeMessage(message: CanonicalMessage): CanonicalMessage;
    clear(toolCallId: ToolCall["id"]): Promise<void>;
  };
  reflectOnFailure?(
    run: AgentRun,
    messages: readonly CanonicalMessage[],
    errorMessage: string,
    profile: ProviderProfile,
  ): Promise<void>;
  onRunCompleted?(
    run: AgentRun,
    messages: readonly CanonicalMessage[],
    profile: ProviderProfile,
  ): Promise<void>;
  onRunTerminal?(runId: AgentRun["id"], status: "completed" | "failed" | "aborted"): Promise<void>;
  onAutoSteeringDiagnostic?(diagnostic: AutoSteeringDiagnostic): Promise<void>;
  /** Optional pluggable vision-stream bridge (used exclusively for explicit manual Live sessions). */
  visionStreamBridge?: VisionStreamRunBridgeOptions;
  /** Broadcast callback whenever the manual Live session state changes. */
  onManualLiveStateChange?(state: ManualLiveStateSnapshot): void;
  /** Real-time 24 kHz PCM16 audio chunk emitted by Gemini Live / Duplex. */
  onManualLiveAudioChunk?(chunk: ManualLiveAudioOutChunk): void;
  /** Interrupt signal (barge-in) instructing the Side Panel audio player to flush immediately. */
  onManualLiveAudioInterrupt?(): void;
  /** Throttled masked JPEG dataUrl preview for the Live watching stage (never persisted). */
  onManualLiveFramePreview?(dataUrl: string | undefined): void;
  leaseOwner?: string;
  leaseTtlMs?: number;
  now?: () => number;
}

export interface ActiveRun {
  conversationId: Conversation["id"];
  tabId?: number;
  controller: AbortController;
  steering: SteeringQueue;
  promise: Promise<void>;
  transientMessages: CanonicalMessage[];
  timeBudgetMs?: number;
  autoSteeringJudge?: AbortController;
}

export type RestartConversationInput =
  | { action: "edit"; prompt: string }
  | { action: "regenerate" };

export interface QueuedContinuationClaim {
  runId: AgentRun["id"];
  instructionId: QueuedInstructionId;
  claimId: string;
}
