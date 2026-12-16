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
  binaryType?: string;
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onerror: ((ev: unknown) => void) | null;
  onclose: ((ev: { code?: number; reason?: string }) => void) | null;
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

export type LiveWebSocketFactory = (url: string) => LiveWebSocketLike;

/**
 * Thrown when a Gemini Live WebSocket fails during connect/setup with zero side effects
 * (no tools executed, no messages persisted), allowing the host workflow to fall back
 * cleanly to Lane 1 (Hybrid-REST).
 */
export class LiveSetupFallbackError extends Error {
  readonly fallbackToRest = true as const;
  constructor(message: string) {
    super(message);
    this.name = "LiveSetupFallbackError";
  }
}

export function isLiveSetupFallbackError(error: unknown): error is LiveSetupFallbackError {
  return (
    error instanceof LiveSetupFallbackError ||
    (typeof error === "object" &&
      error !== null &&
      "fallbackToRest" in error &&
      (error as { fallbackToRest?: unknown }).fallbackToRest === true)
  );
}

const WS_OPEN = 1;
const LIVE_SETUP_TIMEOUT_MS = 15_000;

function redactApiKey(text: string, apiKey: string | undefined): string {
  const secret = apiKey?.trim();
  if (!secret) return text;
  return text.split(secret).join("[REDACTED]").split(encodeURIComponent(secret)).join("[REDACTED]");
}

function buildGeminiLiveWsUrl(profile: ProviderProfile): string {
  const apiKey = encodeURIComponent(profile.apiKey ?? "");
  const base = profile.baseUrl?.trim();
  if (base && (base.startsWith("wss://") || base.startsWith("ws://"))) {
    const sep = base.includes("?") ? "&" : "?";
    return apiKey ? `${base}${sep}key=${apiKey}` : base;
  }
  const parsed = base ? new URL(base) : undefined;
  const scheme = parsed?.protocol === "http:" ? "ws" : "wss";
  const host = parsed ? parsed.host : "generativelanguage.googleapis.com";
  return `${scheme}://${host}/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=${apiKey}`;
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
      ...(functionDeclarations.length > 0 ? { tools: [{ functionDeclarations }] } : {}),
      ...(liveConfig.contextWindowCompression
        ? { contextWindowCompression: liveConfig.contextWindowCompression }
        : {}),
      ...(liveConfig.sessionResumption ? { sessionResumption: liveConfig.sessionResumption } : {}),
    },
  };
}

/**
 * Decodes Gemini Live WebSocket frames across string, ArrayBuffer, TypedArray, and Chrome's
 * default Blob binaryType so real MV3 WebSocket binary frames are never silently dropped.
 */
async function decodeWsMessage(raw: unknown): Promise<GeminiLiveWireMessage | null> {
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
  if (ArrayBuffer.isView(raw)) {
    try {
      const view = new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
      const text = new TextDecoder().decode(view);
      return JSON.parse(text) as GeminiLiveWireMessage;
    } catch {
      return null;
    }
  }
  if (typeof Blob !== "undefined" && raw instanceof Blob) {
    try {
      let text: string;
      if (typeof raw.text === "function") {
        text = await raw.text();
      } else if (typeof raw.arrayBuffer === "function") {
        text = new TextDecoder().decode(new Uint8Array(await raw.arrayBuffer()));
      } else if (typeof FileReader !== "undefined") {
        text = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : "");
          reader.onerror = () => reject(reader.error ?? new Error("Blob read failed"));
          reader.readAsText(raw);
        });
      } else {
        return null;
      }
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
 * - Connects via native MV3 WebSocket (`binaryType = "arraybuffer"` + Blob fallback)
 * - Streams host-masked JPEG frames from `input.frameSource.openStream(...)`
 * - Persists `assistant(toolCalls)` BEFORE `tool` results so IndexedDB ordering & approval pauses stay valid
 * - Replies `{ error: "unknown_tool" }` for any unrecognized functionCall ID so Gemini Live never stalls
 * - Throws `LiveSetupFallbackError` on zero-side-effect connect/setup failure for clean Lane 1 fallback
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
      let ws: LiveWebSocketLike;
      try {
        ws = createWs(buildGeminiLiveWsUrl(input.profile));
        // Request ArrayBuffer frames in real Chrome MV3 (default is "blob").
        try {
          ws.binaryType = "arraybuffer";
        } catch {
          // Ignore read-only mock sockets.
        }
      } catch (err) {
        const rawMsg = err instanceof Error ? err.message : "Gemini Live WebSocket creation failed";
        throw new LiveSetupFallbackError(redactApiKey(rawMsg, input.profile.apiKey));
      }

      const messages: CanonicalMessage[] = [];
      let turns = 0;
      let toolCallsCount = 0;
      let awaitingUser = false;
      let assistantText = "";
      let emittedToolTurn = false;
      let totalInputTokens: number | null = null;
      let totalOutputTokens: number | null = null;
      let totalTokens: number | null = null;
      let closed = false;

      const sendJson = (payload: unknown) => {
        if (closed || ws.readyState !== WS_OPEN) return;
        ws.send(JSON.stringify(payload));
      };

      const frameStreamController = new AbortController();
      let onParentAbort: () => void = () => {
        frameStreamController.abort(input.signal.reason);
      };

      let frameSub:
        | Awaited<ReturnType<NonNullable<typeof input.frameSource.openStream>>>
        | undefined;
      let framePumpPromise: Promise<void> | undefined;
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
          // Single serialized chain preserves exact frame order even when Blob decoding is async.
          let messageChain = Promise.resolve();
          const cancelledIds = new Set<string>();
          let setupTimer: ReturnType<typeof setTimeout> | undefined;

          const clearSetupTimer = () => {
            if (setupTimer !== undefined) {
              clearTimeout(setupTimer);
              setupTimer = undefined;
            }
          };

          const finish = (err?: Error) => {
            if (closed) return;
            closed = true;
            clearSetupTimer();
            frameStreamController.abort();
            try {
              ws.close(1000, err ? "error" : "done");
            } catch {
              // Ignore.
            }
            if (err) reject(err);
            else resolve();
          };

          const failBeforeSideEffects = (message: string) => {
            const safeMessage = redactApiKey(message, input.profile.apiKey);
            const zeroSideEffects = !setupDone && toolCallsCount === 0 && messages.length === 0;
            finish(
              zeroSideEffects ? new LiveSetupFallbackError(safeMessage) : new Error(safeMessage),
            );
          };

          onParentAbort = () => {
            frameStreamController.abort(input.signal.reason);
            finish(new DOMException("Aborted", "AbortError"));
          };
          if (input.signal.aborted) {
            onParentAbort();
            return;
          }
          input.signal.addEventListener("abort", onParentAbort, { once: true });

          setupTimer = setTimeout(() => {
            if (!setupDone) {
              failBeforeSideEffects("Gemini Live WebSocket setup timed out");
            }
          }, LIVE_SETUP_TIMEOUT_MS);

          ws.onopen = () => {
            sendJson(buildGeminiLiveSetupPayload(input.profile, input.systemPrompt, input.tools));
          };

          ws.onerror = () => {
            failBeforeSideEffects("Gemini Live WebSocket connection failed");
          };

          ws.onclose = (ev) => {
            if (!closed) {
              const detail = ev?.reason ? `: ${ev.reason}` : "";
              if (!setupDone) {
                failBeforeSideEffects(`Gemini Live WebSocket closed before setup${detail}`);
              } else {
                finish(
                  new Error(
                    redactApiKey(
                      `Gemini Live WebSocket disconnected unexpectedly${detail}`,
                      input.profile.apiKey,
                    ),
                  ),
                );
              }
            }
          };

          const handleWireMessage = async (msg: GeminiLiveWireMessage) => {
            if (closed || input.signal.aborted) return;

            if (msg.setupComplete && !setupDone) {
              setupDone = true;
              clearSetupTimer();
              await startFramePump();
              if (closed || input.signal.aborted) return;
              sendJson({
                clientContent: {
                  turns: [{ role: "user", parts: [{ text: input.userText }] }],
                  turnComplete: true,
                },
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
              const knownCalls: { wireId: string; call: ToolCall; def: ToolDefinition }[] = [];
              const responses: {
                id: string;
                name: string;
                response: Record<string, unknown>;
              }[] = [];

              for (const fc of fcs) {
                const wireId = fc.id || createId("tool");
                const name = fc.name ?? "";
                const def = toolMap.get(name);
                if (!def) {
                  // Gemini Live requires a functionResponse for every functionCall.id.
                  responses.push({
                    id: wireId,
                    name,
                    response: { error: "unknown_tool" },
                  });
                  continue;
                }
                const callId = /^tool_[0-9a-f-]{36}$/iu.test(wireId) ? wireId : createId("tool");
                const digest = await toolDefinitionDigest(def);
                const call = ToolCallSchema.parse({
                  id: callId,
                  runId: input.runId,
                  name: def.name,
                  arguments: fc.args ?? {},
                  capability: def.capability,
                  definitionDigest: digest,
                  status: "planned",
                  idempotencyKey: `${input.runId}:${callId}`,
                  createdAt: now,
                  updatedAt: now,
                });
                knownCalls.push({ wireId, call, def });
              }

              emittedToolTurn = true;

              if (knownCalls.length > 0) {
                // Persist parent `assistant(toolCalls)` BEFORE any `tool-planned`/`tool-result`
                // so IndexedDB role ordering stays valid and approval pauses leave no orphan tool rows.
                const assistantCallMsg: CanonicalMessage = CanonicalMessageSchema.parse({
                  id: createId("message"),
                  conversationId: input.conversationId,
                  role: "assistant",
                  content: assistantText.trim(),
                  toolCallIds: knownCalls.map((item) => item.call.id),
                  toolCalls: knownCalls.map((item) => ({
                    id: item.call.id,
                    name: item.call.name,
                    arguments: item.call.arguments,
                    status: "planned",
                  })),
                  createdAt: now,
                  updatedAt: now,
                });
                assistantText = "";
                messages.push(assistantCallMsg);
                await input.checkpoint({
                  type: "assistant",
                  message: assistantCallMsg,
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
                  durationMs: now - startedAt,
                });

                for (const { wireId, call, def } of knownCalls) {
                  if (
                    closed ||
                    input.signal.aborted ||
                    cancelledIds.has(wireId) ||
                    cancelledIds.has(call.id)
                  ) {
                    continue;
                  }
                  await input.checkpoint({ type: "tool-planned", call });
                  const toolStart = Date.now();
                  selfActionCooldownUntil = toolStart + SELF_ACTION_COOLDOWN_MS;
                  const result = await input.dispatcher.dispatch(call);
                  selfActionCooldownUntil = Date.now() + SELF_ACTION_COOLDOWN_MS;
                  toolCallsCount += 1;
                  const doneAt = Date.now();
                  const toolMsg: CanonicalMessage = CanonicalMessageSchema.parse({
                    id: createId("message"),
                    conversationId: input.conversationId,
                    role: "tool",
                    content: result.observation ?? result.error?.message ?? "",
                    toolResult: {
                      toolCallId: call.id,
                      name: call.name,
                      result: result.observation ?? result.error?.message ?? "",
                      outputTrust: def.runtime.outputTrust ?? "page",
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
              }

              if (responses.length > 0 && !closed && !input.signal.aborted) {
                sendJson({ toolResponse: { functionResponses: responses } });
              }
            }

            if (sc?.turnComplete) {
              if (closed) return;
              turns += 1;
              if (emittedToolTurn) {
                // Tool turn already persisted its `assistant(toolCalls)` + `tool` messages;
                // wait for the server's follow-up turn after `toolResponse`.
                emittedToolTurn = false;
                return;
              }
              const doneAt = Date.now();
              const assistantMsg: CanonicalMessage = CanonicalMessageSchema.parse({
                id: createId("message"),
                conversationId: input.conversationId,
                role: "assistant",
                content: assistantText.trim(),
                toolCallIds: [],
                createdAt: doneAt,
                updatedAt: doneAt,
              });
              assistantText = "";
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
              finish();
            }
          };

          ws.onmessage = (ev) => {
            const raw = ev.data;
            messageChain = messageChain
              .then(async () => {
                if (closed) return;
                const msg = await decodeWsMessage(raw);
                if (!msg || closed) return;
                await handleWireMessage(msg);
              })
              .catch((err) => finish(err instanceof Error ? err : new Error(String(err))));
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
