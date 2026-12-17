import type {
  AgentCheckpoint,
  AgentToolDispatcher,
  FastLanePlanner,
  LiveAgentRunner,
  ModelMessage,
  ObservationAdvisor,
  RunAgentResult,
  SnapshotElementLite,
  VisionFrameSource,
  VisionSidecarToolProvider,
  VisionSidecarToolResult,
  VisionStreamPlugin,
} from "@duoflow/agent-core";
import type {
  PageTarget,
  ProviderProfile,
  ToolCall,
  ToolDefinition,
  VisionStreamSettings,
} from "@duoflow/contracts";

import type { LiveWebSocketFactory } from "./adapters/opendive/live-runner";
import type { VisionPluginRegistry } from "./registry";

export interface VisionStreamRunBridgeOptions {
  registry: VisionPluginRegistry;
  loadSettings(): Promise<Partial<VisionStreamSettings> | undefined>;
  loadProviderProfiles?: () => Promise<readonly ProviderProfile[]>;
  createFrameSource(runId: string): VisionFrameSource;
  /** Optional custom WebSocket factory (used by manual Live tests). */
  createWebSocket?: LiveWebSocketFactory;
  /** Optional custom fetch implementation (used by manual Live tests). */
  fetch?: typeof fetch;
  /** Optional lightweight DOM element reader (unused in normal mode). */
  loadSnapshotElements?: (
    target: PageTarget,
    signal: AbortSignal,
  ) => Promise<{
    elements: SnapshotElementLite[];
    viewportWidth: number;
    viewportHeight: number;
  } | null>;
}

export interface VisionStreamRunSession {
  readonly mode: VisionStreamSettings["mode"];
  readonly plugin: VisionStreamPlugin;
  readonly config: VisionStreamSettings;
  readonly advisor?: ObservationAdvisor;
  readonly fastLane?: FastLanePlanner;
  readonly liveRunner?: LiveAgentRunner;
  readonly sidecar?: VisionSidecarToolProvider;
  readonly frameSource: VisionFrameSource;
  getPromptSection(hasPageTarget: boolean): string | undefined;
  getSidecarTools(): ToolDefinition[];
  hasSidecarTool(name: string): boolean;
  executeSidecarTool(
    call: ToolCall,
    target: PageTarget,
    signal: AbortSignal,
  ): Promise<VisionSidecarToolResult | null>;
  observeToolResult(toolName: string, ok: boolean, observation?: string): void;
  enrichMessages(
    messages: ModelMessage[],
    ctx: {
      runId: string;
      sessionId: string;
      userInstruction: string;
      target?: PageTarget;
      signal: AbortSignal;
      estimateOnly?: boolean;
    },
  ): Promise<ModelMessage[]>;
  tryFastLane(input: {
    runId: string;
    conversationId: string;
    userText: string;
    target: PageTarget;
    tools: readonly ToolDefinition[];
    dispatcher: AgentToolDispatcher;
    checkpoint: (cp: AgentCheckpoint) => Promise<void>;
    signal: AbortSignal;
  }): Promise<RunAgentResult | null>;
  tryLiveRun(input: {
    runId: string;
    conversationId: string;
    sessionId: string;
    systemPrompt: string;
    userText: string;
    tools: ToolDefinition[];
    profile: ProviderProfile;
    target: PageTarget;
    dispatcher: AgentToolDispatcher;
    checkpoint: (cp: AgentCheckpoint) => Promise<void>;
    signal: AbortSignal;
  }): Promise<RunAgentResult | null>;
  invalidate(reason: string): void;
  dispose(): Promise<void>;
}

/**
 * Normal Browser Use runs never auto-activate hybrid, sidecar, fast-lane, or Live vision
 * streams—even if legacy settings stored `mode: "hybrid"` or `mode: "live"`.
 * Live sessions are exclusively started on explicit user action via `ManualLiveSessionController`.
 */
export async function createVisionStreamRunSession(
  _runId: string,
  _options: VisionStreamRunBridgeOptions,
): Promise<VisionStreamRunSession | undefined> {
  return undefined;
}
