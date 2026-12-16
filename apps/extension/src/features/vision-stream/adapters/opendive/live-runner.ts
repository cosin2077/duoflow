import type {
  AgentCheckpoint,
  LiveAgentRunInput,
  LiveAgentRunner,
  RunAgentResult,
} from "@duoflow/agent-core";
import { sanitizeToolSchema } from "@duoflow/agent-core";
import {
  type CanonicalMessage,
  CanonicalMessageSchema,
  createId,
  type ProviderProfile,
  type ToolCall,
  ToolCallSchema,
  type ToolDefinition,
  toolDefinitionDigest,
  type VisionStreamSettings,
} from "@duoflow/contracts";
import { buildGeminiLiveConfig } from "@opendive/stream/gemini";

import { LIVE_VISION_PROMPT_SECTION } from "./advisor";

interface GeminiLiveWireMessage {
  setupComplete?: Record<string, unknown>;
  serverContent?: {
    interrupted?: boolean;
    turnComplete?: boolean;
    outputTranscription?: { text?: string };
    modelTurn?: { parts?: { text?: string; thought?: boolean }[] };
  };
  toolCall?: {
    functionCalls?: { id?: string; name?: string; args?: Record<string, unknown> }[];
  };
  toolCallCancellation?: { ids?: string[] };
  sessionResumptionUpdate?: { newHandle?: string; resumable?: boolean };
  usageMetadata?: {
    promptTokenCount?: number;
    candidatesTokenCount?: number;
    totalTokenCount?: number;
  };
}

export interface LiveWebSocketLike {
  readonly readyState: number;
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onerror: ((ev: unknown) => void) | null;
  onclose: ((ev: { code?: number; reason?: string }) => void) | null;
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

export type LiveWebSocketFactory = (url: string) => LiveWebSocketLike;

const WS_OPEN = 1;

function buildGeminiLiveWsUrl(profile: ProviderProfile): string {
  const apiKey = encodeURIComponent(profile.apiKey ?? "");
  const base = profile.baseUrl?.trim();
  if (base && (base.startsWith("wss://") || base.startsWith("ws://"))) {
    const sep = base.includes("?") ? "&" : "?";
    return apiKey ? `${base}${sep}key=${apiKey}` : base;
  }
  const host = base
    ? new URL(base).host
    : "generativelanguage.googleapis.com";
  return `wss://${host}/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=${apiKey}`;
}

function buildGeminiLiveSetupPayload(
  profile: ProviderProfile,
  systemPrompt: string,
  tools: ToolDefinition[],
  resumptionHandle?: string,
) {
  const modelName = profile.model.startsWith("models/") ? profile.model : `models/${profile.model}`;
  const functionDeclarations = tools.map((tool) => ({
    name: tool.name,
    description: tool.description,
    parameters: sanitizeToolSchema(tool.parameters),
  }));
  const liveConfig = buildGeminiLiveConfig({
    mediaResolution: "MEDIA_RESOLUTION_LOW",
    contextCompression: true,
    sessionResumption: true,
    ...(resumptionHandle ? { resumptionHandle } : {}),
  });
  return {
    setup: {
      model: modelName,
      generationConfig: {
        responseModalities: ["TEXT"],
        mediaResolution: liveConfig.mediaResolution,
      },
      systemInstruction: {
        parts: [{ text: `${systemPrompt}\n\n${LIVE_VISION_PROMPT_SECTION}`.trim() }],
      },
      ...(functionDeclarations.length > 0
        ? { tools: [{ functionDeclarations }] }
        : {}),
      ...(liveConfig.contextWindowCompression
        ? { contextWindowCompression: liveConfig.contextWindowCompression }
        : {}),
      ...(liveConfig.sessionResumption ? { sessionResumption: liveConfig.sessionResumption } : {}),
    },
  };
}

function decodeWsMessage(raw: unknown): GeminiLiveWireMessage | null {
  if (typeof raw === "string") {
    try {
      return JSON.parse(raw) as GeminiLiveWireMessage;
    } catch {
      return null;
    }
  }
  if (raw instanceof ArrayBuffer) {
    try {
      const text = new TextDecoder().decode(new Uint8Array(raw));
      return JSON.parse(text) as GeminiLiveWireMessage;
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * OpenDive Lane-2 Gemini Live bidirectional video-stream runner.
 *
 * Implements the neutral `LiveAgentRunner` port:
 * - Connects via native MV3 WebSocket (zero Node dependencies)
 * - Streams host-masked JPEG frames from `input.frameSource.openStream(...)`
 * - Dispatches every model tool call through DuoFlow's `input.dispatcher` (preserving approval/security)
 * - Emits standard `AgentCheckpoint` events so IndexedDB persistence & Side Panel UI work unchanged
 */
export function createOpenDiveGeminiLiveRunner(deps: {
  config: VisionStreamSettings;
  createWebSocket?: LiveWebSocketFactory;
}): LiveAgentRunner {
  const createWs: LiveWebSocketFactory =
    deps.createWebSocket ?? ((url) => new WebSocket(url) as unknown as LiveWebSocketLike);

  return {
    id: "opendive-gemini-live",

    supports(profile: ProviderProfile): boolean {
      return profile.kind === "gemini" && Boolean(profile.apiKey?.trim());
    },

    async run(input: LiveAgentRunInput): Promise<RunAgentResult> {
      const startedAt = Date.now();
      const ws = createWs(buildGeminiLiveWsUrl(input.profile));
      const messages: CanonicalMessage[] = [];
      let turns = 0;
      let toolCallsCount = 0;
      let awaitingUser = false;
      let assistantText = "";
      let activeTurnCalls: ToolCall[] = [];
      let totalInputTokens: number | null = null;
      let totalOutputTokens: number | null = null;
      let totalTokens: number | null = null;
      let closed = false;

      const sendJson = (payload: unknown) => {
        if (closed || ws.readyState !== WS_OPEN) return;
        ws.send(JSON.stringify(payload));
      };

      const frameStreamController = new AbortController();
      const onParentAbort = () => {
        frameStreamController.abort(input.signal.reason);
        if (!closed) {
          closed = true;
          try {
            ws.close(1000, "aborted");
          } catch {
            // Ignore close failure.
          }
        }
      };
      input.signal.addEventListener("abort", onParentAbort, { once: true });

      let frameSub: Awaited<ReturnType<NonNullable<typeof input.frameSource.openStream>>> | undefined;
      let framePumpPromise: Promise<void> | undefined;
      // Self-action cooldown (matches OpenDive Orchestrator): suppress self-induced pointer/ripple
      // pixel jitter immediately after dispatching a tool action so we don't spam stale frames.
      let selfActionCooldownUntil = 0;
      const SELF_ACTION_COOLDOWN_MS = 1_000;

      const startFramePump = async () => {
        if (!input.frameSource.openStream || !input.target.documentId) return;
        frameSub = await input.frameSource.openStream({
          tabId: input.target.tabId,
          documentId: input.target.documentId,
          maxFps: Math.min(2, deps.config.maxFps),
          idleFps: 1,
          jpegQuality: deps.config.jpegQuality,
          maxWidth: 1280,
          signal: frameStreamController.signal,
        });
        framePumpPromise = (async () => {
          let lastSentAt = 0;
          let activeEpoch = 0;
          try {
            for await (const frame of frameSub) {
              if (closed || frameStreamController.signal.aborted) break;
              if (activeEpoch === 0) activeEpoch = frame.epoch;
              if (frame.epoch < activeEpoch) continue;
              activeEpoch = frame.epoch;
              const now = Date.now();
              if (now < selfActionCooldownUntil && !frame.salient) continue;
              const elapsed = now - lastSentAt;
              if (elapsed < 900) continue;
              lastSentAt = now;
              sendJson({
                realtimeInput: {
                  video: {
                    mimeType: frame.mediaType,
                    data: frame.dataBase64,
                  },
                },
              });
            }
          } catch {
            // Stream closed or aborted.
          }
        })();
      };

      try {
        await new Promise<void>((resolve, reject) => {
          let setupDone = false;
          let toolChain = Promise.resolve();
          const cancelledIds = new Set<string>();

          const finish = (err?: Error) => {
            if (closed) return;
            closed = true;
            frameStreamController.abort();
            try {
              ws.close(1000, err ? "error" : "done");
            } catch {
              // Ignore.
            }
            if (err) reject(err);
            else resolve();
          };

          ws.onopen = () => {
            sendJson(
              buildGeminiLiveSetupPayload(input.profile, input.systemPrompt, input.tools),
            );
          };

          ws.onerror = () => {
            finish(new Error("Gemini Live WebSocket connection failed"));
          };

          ws.onclose = () => {
            if (!closed) {
              finish(setupDone ? undefined : new Error("Gemini Live WebSocket closed before setup"));
            }
          };

          ws.onmessage = (ev) => {
            const msg = decodeWsMessage(ev.data);
            if (!msg || closed) return;

            if (msg.setupComplete && !setupDone) {
              setupDone = true;
              void startFramePump().then(() => {
                sendJson({
                  clientContent: {
                    turns: [{ role: "user", parts: [{ text: input.userText }] }],
                    turnComplete: true,
                  },
                });
              });
              return;
            }

            if (msg.usageMetadata) {
              totalInputTokens = msg.usageMetadata.promptTokenCount ?? totalInputTokens;
              totalOutputTokens = msg.usageMetadata.candidatesTokenCount ?? totalOutputTokens;
              totalTokens = msg.usageMetadata.totalTokenCount ?? totalTokens;
            }

            if (msg.toolCallCancellation?.ids) {
              for (const id of msg.toolCallCancellation.ids) cancelledIds.add(id);
            }

            const sc = msg.serverContent;
            if (sc?.outputTranscription?.text) {
              assistantText += sc.outputTranscription.text;
            }
            for (const part of sc?.modelTurn?.parts ?? []) {
              if (part.text && !part.thought) {
                assistantText += part.text;
              }
            }

            const fcs = msg.toolCall?.functionCalls;
            if (fcs && fcs.length > 0) {
              const now = Date.now();
              const toolMap = new Map(input.tools.map((t) => [t.name, t]));
              const plannedFcs = fcs
                .map((fc) => {
                  const def = toolMap.get(fc.name ?? "");
                  if (!def) return null;
                  const wireId = fc.id || createId("tool");
                  const callId = /^tool_[0-9a-f-]{36}$/iu.test(wireId) ? wireId : createId("tool");
                  return { fc, def, wireId, callId };
                })
                .filter((item): item is NonNullable<typeof item> => item !== null);

              toolChain = toolChain.then(async () => {
                const calls: { wireId: string; call: ToolCall }[] = [];
                for (const item of plannedFcs) {
                  const digest = await toolDefinitionDigest(item.def);
                  const call = ToolCallSchema.parse({
                    id: item.callId,
                    runId: input.runId,
                    name: item.def.name,
                    arguments: item.fc.args ?? {},
                    capability: item.def.capability,
                    definitionDigest: digest,
                    status: "planned",
                    idempotencyKey: `${input.runId}:${item.callId}`,
                    createdAt: now,
                    updatedAt: now,
                  });
                  calls.push({ wireId: item.wireId, call });
                }
                activeTurnCalls = [...activeTurnCalls, ...calls.map((c) => c.call)];

                const responses: {
                  id: string;
                  name: string;
                  response: Record<string, unknown>;
                }[] = [];
                for (const { wireId, call } of calls) {
                  if (closed || input.signal.aborted || cancelledIds.has(wireId) || cancelledIds.has(call.id)) {
                    continue;
                  }
                  await input.checkpoint({ type: "tool-planned", call });
                  const toolStart = Date.now();
                  selfActionCooldownUntil = toolStart + SELF_ACTION_COOLDOWN_MS;
                  const result = await input.dispatcher.dispatch(call);
                  selfActionCooldownUntil = Date.now() + SELF_ACTION_COOLDOWN_MS;
                  toolCallsCount += 1;
                  const doneAt = Date.now();
                  const def = toolMap.get(call.name);
                  const toolMsg: CanonicalMessage = CanonicalMessageSchema.parse({
                    id: createId("message"),
                    conversationId: input.conversationId,
                    role: "tool",
                    content: result.observation ?? result.error?.message ?? "",
                    toolResult: {
                      toolCallId: call.id,
                      name: call.name,
                      result: result.observation ?? result.error?.message ?? "",
                      outputTrust: def?.runtime.outputTrust ?? "page",
                      ...(result.observationTrust
                        ? { observationTrust: result.observationTrust }
                        : {}),
                      status: result.ok ? "completed" : "failed",
                      durationMs: doneAt - toolStart,
                    },
                    toolCallIds: [call.id],
                    artifactIds: result.artifactIds ?? [],
                    modelArtifactIds: result.modelArtifactIds ?? [],
                    createdAt: doneAt,
                    updatedAt: doneAt,
                  });
                  messages.push(toolMsg);
                  await input.checkpoint({
                    type: "tool-result",
                    call,
                    message: toolMsg,
                    result,
                    durationMs: doneAt - toolStart,
                  });
                  if (result.awaitingUser) {
                    awaitingUser = true;
                    finish();
                    return;
                  }
                  responses.push({
                    id: wireId,
                    name: call.name,
                    response: result.ok
                      ? { output: result.observation ?? "ok" }
                      : { error: result.error?.message ?? "tool_failed" },
                  });
                }
                if (responses.length > 0 && !closed && !input.signal.aborted) {
                  sendJson({ toolResponse: { functionResponses: responses } });
                }
              }).catch((err) => finish(err instanceof Error ? err : new Error(String(err))));
            }

            if (sc?.turnComplete) {
              toolChain = toolChain.then(async () => {
                if (closed) return;
                turns += 1;
                const doneAt = Date.now();
                const assistantMsg: CanonicalMessage = CanonicalMessageSchema.parse({
                  id: createId("message"),
                  conversationId: input.conversationId,
                  role: "assistant",
                  content: assistantText.trim(),
                  toolCallIds: activeTurnCalls.map((c) => c.id),
                  ...(activeTurnCalls.length > 0
                    ? {
                        toolCalls: activeTurnCalls.map((c) => ({
                          id: c.id,
                          name: c.name,
                          arguments: c.arguments,
                          status: c.status,
                        })),
                      }
                    : {}),
                  createdAt: doneAt,
                  updatedAt: doneAt,
                });
                messages.push(assistantMsg);
                const cp: AgentCheckpoint = {
                  type: "assistant",
                  message: assistantMsg,
                  ...(totalTokens !== null
                    ? {
                        usage: {
                          inputTokens: totalInputTokens,
                          outputTokens: totalOutputTokens,
                          totalTokens,
                        },
                      }
                    : {}),
                  estimatedPromptTokens: totalInputTokens ?? 0,
                  durationMs: doneAt - startedAt,
                };
                await input.checkpoint(cp);
                const hadToolCalls = activeTurnCalls.length > 0;
                assistantText = "";
                activeTurnCalls = [];
                if (!hadToolCalls) {
                  finish();
                }
              }).catch((err) => finish(err instanceof Error ? err : new Error(String(err))));
            }
          };
        });
      } finally {
        input.signal.removeEventListener("abort", onParentAbort);
        frameStreamController.abort();
        await frameSub?.close().catch(() => undefined);
        await framePumpPromise?.catch(() => undefined);
      }

      return {
        status: "completed",
        messages,
        turns: Math.max(1, turns),
        toolCalls: toolCallsCount,
        ...(awaitingUser ? { awaitingUser: true } : {}),
      };
    },
  };
}
