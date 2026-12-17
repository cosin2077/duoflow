import type {
  DomainError,
  PageTarget,
  ProviderProfile,
  ToolDefinition,
  VisionStreamSettings,
} from "@duoflow/contracts";
import type { AgentCheckpoint, AgentToolDispatcher, RunAgentResult } from "../agent/run-agent";
import type { ModelMessage } from "../providers/types";

export interface VisionMaskRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PageSurfaceMetrics {
  /** Fraction of visible interactive controls that carry a non-empty semantic label (0..1). */
  domCoverage: number;
  /** True when the page contains a large canvas / WebGL / map surface (>= 40,000 px^2). */
  hasCanvas: boolean;
  /** Lightweight hash over visible interactive nodes + URL path/hash for DOM change detection. */
  domSignature: string;
}

export interface MaskedVisionFrame {
  frameId: number;
  epoch: number;
  tabId: number;
  documentId: string;
  capturedAt: number;
  viewportWidth: number;
  viewportHeight: number;
  mediaType: "image/jpeg" | "image/png";
  dataBase64: string;
  bytes: number;
  changedAreaRatio: number;
  changedRect?: VisionMaskRect;
  salient: boolean;
}

export interface SnapshotElementLite {
  idx: number;
  role: string;
  label?: string;
  placeholder?: string;
  value?: string;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  enabled?: boolean;
}

export interface VisionStreamOpenSpec {
  tabId: number;
  documentId: string;
  maxFps: number;
  idleFps: number;
  jpegQuality: number;
  maxWidth: number;
  signal: AbortSignal;
}

export interface VisionFrameSubscription extends AsyncIterable<MaskedVisionFrame> {
  close(): Promise<void>;
}

/**
 * Host-enforced visual frame source. All masking (passwords, credit cards, DuoFlow overlays),
 * tab/document epoch fencing, and MV3 lease teardown are enforced behind this interface.
 */
export interface VisionFrameSource {
  captureOnce(req: {
    tabId: number;
    documentId: string;
    jpegQuality?: number;
    signal: AbortSignal;
  }): Promise<MaskedVisionFrame | null>;
  openStream?(req: VisionStreamOpenSpec): Promise<VisionFrameSubscription>;
  waitForSettle?(req: {
    tabId: number;
    documentId: string;
    afterCapturedAt: number;
    timeoutMs: number;
    signal?: AbortSignal;
  }): Promise<boolean>;
  invalidate(reason: string): void;
  dispose?(): Promise<void>;
}

export interface VisionToolObservation {
  toolName: string;
  ok: boolean;
  surfaceMetrics?: PageSurfaceMetrics;
  isCoordinateAction?: boolean;
  domChanged?: boolean;
}

export interface VisionEnrichContext {
  runId: string;
  sessionId: string;
  userInstruction: string;
  target?: PageTarget;
  signal: AbortSignal;
  estimateOnly?: boolean;
}

/**
 * Lane 1: Hybrid-REST observation advisor. Decides when to attach an ephemeral viewport frame
 * to the current model request without mutating persisted canonical history.
 */
export interface ObservationAdvisor {
  readonly id: string;
  getPromptSection?(ctx: { mode: "hybrid" | "live"; hasPageTarget: boolean }): string | undefined;
  observeToolResult?(event: VisionToolObservation): void;
  enrichMessages(messages: ModelMessage[], ctx: VisionEnrichContext): Promise<ModelMessage[]>;
  getSummary?(): { framesAttached: number; lastMode?: string; lastReason?: string };
  dispose(): Promise<void>;
}

export interface FastLanePlanResult {
  toolName: string;
  arguments: Record<string, unknown>;
  reason: string;
  summary: string;
}

/**
 * Lane 0: Zero-LLM instant action planner. Strictly emits a planned DuoFlow tool call
 * (`toolName` + `arguments`) which the host builds into a validated `ToolCall` and executes
 * through the host Dispatcher (preserving read_only/guarded approval and audit logging).
 */
export interface FastLanePlanner {
  readonly id: string;
  tryPlan(input: {
    userText: string;
    target: PageTarget;
    elements: readonly SnapshotElementLite[];
    viewportWidth: number;
    viewportHeight: number;
  }): Promise<FastLanePlanResult | null>;
  waitForSettle?(opts: {
    tabId: number;
    documentId: string;
    afterCapturedAt: number;
    timeoutMs: number;
    signal?: AbortSignal;
  }): Promise<boolean>;
}

export interface LiveAgentRunInput {
  runId: string;
  conversationId: string;
  sessionId: string;
  systemPrompt: string;
  userText: string;
  tools: ToolDefinition[];
  profile: ProviderProfile;
  target: PageTarget;
  dispatcher: AgentToolDispatcher;
  checkpoint(cp: AgentCheckpoint): Promise<void>;
  frameSource: VisionFrameSource;
  signal: AbortSignal;
}

/**
 * Lane 2: Optional bidirectional live video-stream runner.
 * Shares DuoFlow's AgentToolDispatcher and AgentCheckpoint contracts so UI, approval, and
 * IndexedDB persistence stay completely agnostic to REST vs Live transport.
 */
export interface LiveAgentRunner {
  readonly id: string;
  supports(profile: ProviderProfile): boolean;
  run(input: LiveAgentRunInput): Promise<RunAgentResult>;
}

export interface VisionSidecarToolExecutionContext {
  target: PageTarget;
  signal: AbortSignal;
}

/**
 * Decoupled visual perception sidecar tool provider.
 * Exposes read-only visual inspection / coordinate grounding tools to ANY primary chat LLM
 * (Claude / OpenAI / DeepSeek / Qwen / local) without replacing the host's main model.
 */
export type VisionSidecarToolResult =
  | {
      ok: true;
      observation: string;
      outputTrust: ToolDefinition["runtime"]["outputTrust"];
      durationMs?: number;
      artifactIds?: string[];
      modelArtifactIds?: string[];
    }
  | {
      ok: false;
      error: DomainError;
      durationMs?: number;
      observation?: string;
    };

export interface VisionSidecarToolProvider {
  readonly id: string;
  readonly model: string;
  getTools(): ToolDefinition[];
  getPromptHint?(): string | undefined;
  executeTool(
    name: string,
    args: Record<string, unknown>,
    ctx: VisionSidecarToolExecutionContext,
  ): Promise<VisionSidecarToolResult | null>;
  dispose(): Promise<void>;
}

/**
 * Pluggable vision-stream adapter contract.
 * Core DuoFlow modules depend only on these interfaces — never directly on `@opendive/stream`.
 */
export interface VisionStreamPlugin {
  readonly id: string;
  readonly version: string;
  createAdvisor?(deps: {
    frameSource: VisionFrameSource;
    config: VisionStreamSettings;
  }): ObservationAdvisor;
  createFastLane?(deps: {
    frameSource: VisionFrameSource;
    config: VisionStreamSettings;
  }): FastLanePlanner;
  createLiveRunner?(deps: {
    config: VisionStreamSettings;
    profiles?: readonly ProviderProfile[];
  }): LiveAgentRunner;
  createSidecar?(deps: {
    frameSource: VisionFrameSource;
    config: VisionStreamSettings;
    profiles?: readonly ProviderProfile[];
  }): VisionSidecarToolProvider | undefined;
}
