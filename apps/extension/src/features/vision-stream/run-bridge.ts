import type {
  AgentCheckpoint,
  AgentToolDispatcher,
  FastLanePlanner,
  LiveAgentRunner,
  ModelMessage,
  ObservationAdvisor,
  PageSurfaceMetrics,
  RunAgentResult,
  SnapshotElementLite,
  VisionFrameSource,
  VisionSidecarToolProvider,
  VisionSidecarToolResult,
  VisionStreamPlugin,
} from "@duoflow/agent-core";
import {
  type CanonicalMessage,
  CanonicalMessageSchema,
  createId,
  type PageTarget,
  type ProviderProfile,
  type ToolCall,
  ToolCallSchema,
  type ToolDefinition,
  toolDefinitionDigest,
  type VisionStreamSettings,
} from "@duoflow/contracts";

import { isLiveSetupFallbackError } from "./adapters/opendive/live-runner";
import { normalizeVisionStreamSettings, type VisionPluginRegistry } from "./registry";

export interface VisionStreamRunBridgeOptions {
  registry: VisionPluginRegistry;
  loadSettings(): Promise<Partial<VisionStreamSettings> | undefined>;
  loadProviderProfiles?: () => Promise<readonly ProviderProfile[]>;
  createFrameSource(runId: string): VisionFrameSource;
  /** Optional lightweight DOM element reader for Lane-0 zero-LLM fast-lane matching. */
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

function extractSurfaceMetricsFromObservation(
  observation?: string,
): PageSurfaceMetrics | undefined {
  if (!observation || !observation.includes("surfaceMetrics")) return undefined;
  try {
    const parsed = JSON.parse(observation) as {
      surfaceMetrics?: {
        domCoverage?: unknown;
        hasCanvas?: unknown;
        domSignature?: unknown;
      };
    };
    const m = parsed?.surfaceMetrics;
    if (
      m &&
      typeof m.domCoverage === "number" &&
      typeof m.hasCanvas === "boolean" &&
      typeof m.domSignature === "string"
    ) {
      return {
        domCoverage: m.domCoverage,
        hasCanvas: m.hasCanvas,
        domSignature: m.domSignature,
      };
    }
  } catch {
    // Observation may be wrapped in untrusted text envelope; best-effort JSON match.
    const match = observation.match(
      /"surfaceMetrics"\s*:\s*\{"domCoverage"\s*:\s*([0-9.]+)\s*,\s*"hasCanvas"\s*:\s*(true|false)\s*,\s*"domSignature"\s*:\s*"([a-f0-9]+)"\}/u,
    );
    if (match) {
      return {
        domCoverage: Number(match[1]),
        hasCanvas: match[2] === "true",
        domSignature: match[3]!,
      };
    }
  }
  return undefined;
}

/**
 * Creates a per-run vision stream session when enabled in settings and a matching plugin is
 * registered. Returns `undefined` when `mode === "off"` (guaranteeing 0 overhead when disabled).
 */
export async function createVisionStreamRunSession(
  runId: string,
  options: VisionStreamRunBridgeOptions,
): Promise<VisionStreamRunSession | undefined> {
  const raw = await options.loadSettings().catch(() => undefined);
  const config = normalizeVisionStreamSettings(raw);
  if (config.mode === "off") return undefined;

  const plugin = options.registry.resolve(config);
  if (!plugin) return undefined;

  const frameSource = options.createFrameSource(runId);
  const profiles = await options.loadProviderProfiles?.().catch(() => undefined);
  const advisor = plugin.createAdvisor?.({ frameSource, config });
  const fastLane = config.instantActionEnabled
    ? plugin.createFastLane?.({ frameSource, config })
    : undefined;
  const liveRunner =
    config.mode === "live"
      ? plugin.createLiveRunner?.({ config, ...(profiles ? { profiles } : {}) })
      : undefined;
  const sidecar = plugin.createSidecar?.({
    frameSource,
    config,
    ...(profiles ? { profiles } : {}),
  });
  const sidecarTools = sidecar?.getTools() ?? [];
  const sidecarToolNames = new Set(sidecarTools.map((tool) => tool.name));
  let liveFallenBackToHybrid = false;

  return {
    mode: config.mode,
    plugin,
    config,
    ...(advisor ? { advisor } : {}),
    ...(fastLane ? { fastLane } : {}),
    ...(liveRunner ? { liveRunner } : {}),
    ...(sidecar ? { sidecar } : {}),
    frameSource,

    getPromptSection(hasPageTarget) {
      if (!hasPageTarget) return undefined;
      const basePrompt = advisor?.getPromptSection?.({
        mode: config.mode === "live" && !liveFallenBackToHybrid ? "live" : "hybrid",
        hasPageTarget,
      });
      const sidecarPrompt = sidecar?.getPromptHint?.();
      if (basePrompt && sidecarPrompt) return `${basePrompt}\n\n${sidecarPrompt}`;
      return basePrompt ?? sidecarPrompt;
    },

    getSidecarTools() {
      return [...sidecarTools];
    },

    hasSidecarTool(name) {
      return sidecarToolNames.has(name);
    },

    async executeSidecarTool(call, target, signal) {
      if (!sidecar || !sidecarToolNames.has(call.name)) return null;
      return sidecar.executeTool(call.name, call.arguments, { target, signal });
    },

    observeToolResult(toolName, ok, observation) {
      const surfaceMetrics =
        toolName === "page_snapshot"
          ? extractSurfaceMetricsFromObservation(observation)
          : undefined;
      advisor?.observeToolResult?.({
        toolName,
        ok,
        ...(surfaceMetrics ? { surfaceMetrics } : {}),
        isCoordinateAction: toolName === "click_at" || toolName === "drag_path",
      });
    },

    async enrichMessages(messages, ctx) {
      if (!advisor) return messages;
      return advisor.enrichMessages(messages, ctx);
    },

    async tryFastLane(input) {
      if (!fastLane || !options.loadSnapshotElements) return null;
      const snap = await options.loadSnapshotElements(input.target, input.signal).catch(() => null);
      if (!snap || input.signal.aborted) return null;

      const plan = await fastLane
        .tryPlan({
          userText: input.userText,
          target: input.target,
          elements: snap.elements,
          viewportWidth: snap.viewportWidth,
          viewportHeight: snap.viewportHeight,
        })
        .catch(() => null);
      if (!plan) return null;

      const def = input.tools.find((t) => t.name === plan.toolName);
      if (!def) return null;

      const now = Date.now();
      const callId = createId("tool");
      const definitionDigest = await toolDefinitionDigest(def);
      const call: ToolCall = ToolCallSchema.parse({
        id: callId,
        runId: input.runId,
        name: def.name,
        arguments: plan.arguments,
        capability: def.capability,
        definitionDigest,
        status: "planned",
        idempotencyKey: `${input.runId}:${callId}`,
        createdAt: now,
        updatedAt: now,
      });

      const assistantCallMsg: CanonicalMessage = CanonicalMessageSchema.parse({
        id: createId("message"),
        conversationId: input.conversationId,
        role: "assistant",
        content: "",
        toolCalls: [
          {
            id: call.id,
            name: call.name,
            arguments: call.arguments,
            status: "planned",
          },
        ],
        toolCallIds: [call.id],
        createdAt: now,
        updatedAt: now,
      });

      await input.checkpoint({
        type: "assistant",
        message: assistantCallMsg,
        estimatedPromptTokens: 0,
        durationMs: 0,
      });
      await input.checkpoint({ type: "tool-planned", call });

      const actionStartedAt = Date.now();
      const toolResult = await input.dispatcher.dispatch(call);
      const toolFinishedAt = Date.now();
      const toolMsg: CanonicalMessage = CanonicalMessageSchema.parse({
        id: createId("message"),
        conversationId: input.conversationId,
        role: "tool",
        content: toolResult.observation ?? toolResult.error?.message ?? "",
        toolResult: {
          toolCallId: call.id,
          name: call.name,
          result: toolResult.observation ?? toolResult.error?.message ?? "",
          outputTrust: def.runtime.outputTrust,
          ...(toolResult.observationTrust ? { observationTrust: toolResult.observationTrust } : {}),
          status: toolResult.ok ? "completed" : "failed",
          durationMs: toolFinishedAt - actionStartedAt,
        },
        toolCallIds: [call.id],
        artifactIds: toolResult.artifactIds ?? [],
        modelArtifactIds: toolResult.modelArtifactIds ?? [],
        createdAt: toolFinishedAt,
        updatedAt: toolFinishedAt,
      });

      await input.checkpoint({
        type: "tool-result",
        call,
        message: toolMsg,
        result: toolResult,
        durationMs: toolFinishedAt - actionStartedAt,
      });

      if (toolResult.awaitingUser) {
        return {
          status: "completed",
          messages: [assistantCallMsg, toolMsg],
          turns: 1,
          toolCalls: 1,
          awaitingUser: true,
        };
      }
      if (!toolResult.ok) {
        // Fallback cleanly to standard runAgent if fast-lane action failed.
        return null;
      }

      if (fastLane.waitForSettle && input.target.documentId) {
        await fastLane
          .waitForSettle({
            tabId: input.target.tabId,
            documentId: input.target.documentId,
            afterCapturedAt: actionStartedAt,
            timeoutMs: 800,
            signal: input.signal,
          })
          .catch(() => false);
      }

      const doneAt = Date.now();
      const finalMsg: CanonicalMessage = CanonicalMessageSchema.parse({
        id: createId("message"),
        conversationId: input.conversationId,
        role: "assistant",
        content: plan.summary,
        toolCallIds: [],
        createdAt: doneAt,
        updatedAt: doneAt,
      });
      await input.checkpoint({
        type: "assistant",
        message: finalMsg,
        estimatedPromptTokens: 0,
        durationMs: doneAt - actionStartedAt,
      });

      return {
        status: "completed",
        messages: [assistantCallMsg, toolMsg, finalMsg],
        turns: 1,
        toolCalls: 1,
      };
    },

    async tryLiveRun(input) {
      if (config.mode !== "live" || !liveRunner || !liveRunner.supports(input.profile)) {
        return null;
      }
      // Non-invasive sidecar guarantee: when the user's primary chat model is NOT Gemini
      // (e.g. Claude / OpenAI / DeepSeek / Qwen / local) and an independent Duplex Video
      // Stream sidecar is mounted, keep the primary model completely in charge and let it
      // call the sidecar tools instead of replacing the main model with Gemini Live.
      if (sidecar && input.profile.kind !== "gemini") {
        liveFallenBackToHybrid = true;
        return null;
      }
      try {
        return await liveRunner.run({
          runId: input.runId,
          conversationId: input.conversationId,
          sessionId: input.sessionId,
          systemPrompt: input.systemPrompt,
          userText: input.userText,
          tools: input.tools,
          profile: input.profile,
          target: input.target,
          dispatcher: input.dispatcher,
          checkpoint: input.checkpoint,
          frameSource,
          signal: input.signal,
        });
      } catch (error) {
        if (!input.signal.aborted && isLiveSetupFallbackError(error)) {
          // Zero-side-effect connect/setup failure (e.g. non-Live REST Gemini model):
          // downgrade cleanly to Lane 1 Hybrid-REST.
          liveFallenBackToHybrid = true;
          return null;
        }
        throw error;
      }
    },

    invalidate(reason) {
      frameSource.invalidate(reason);
    },

    async dispose() {
      await sidecar?.dispose().catch(() => undefined);
      await advisor?.dispose().catch(() => undefined);
      if (frameSource.dispose) {
        await frameSource.dispose().catch(() => undefined);
      } else {
        frameSource.invalidate("session-disposed");
      }
    },
  };
}
