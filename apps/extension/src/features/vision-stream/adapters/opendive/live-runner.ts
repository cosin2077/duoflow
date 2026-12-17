import type {
  AgentCheckpoint,
  LiveAgentRunInput,
  LiveAgentRunner,
  MaskedVisionFrame,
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
import type { Frame } from "@opendive/stream";
import {
  buildGeminiLiveConfig,
  createLiveInteraction,
  createRollingCaptions,
  GEMINI_LIVE_DUPLEX_1_MODEL,
  geminiLiveInteractions,
  type LiveInteractionEvent,
  type LiveInteractionSocket,
  type LiveInteractionTool,
} from "@opendive/stream/gemini";
import type { ProviderEvent } from "@opendive/stream/session";
import { resolveLiveInteractionsUrls } from "@opendive/stream/sidecar";

import { LIVE_VISION_PROMPT_SECTION } from "./advisor";
import { resolveDuplexVisionCredentials } from "./duplex-config";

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
const SELF_ACTION_COOLDOWN_MS = 1_000;

export function normalizeGeminiModelId(model: string): string {
  return model.trim().replace(/^models\//iu, "");
}

/**
 * Models in the `gemini-live-*` family (e.g. `gemini-live-1`, `gemini-live-duplex-1`)
 * speak Google's v1beta Live Interactions API rather than legacy `BidiGenerateContent`.
 */
export function isLiveInteractionsModel(model: string): boolean {
  return /^gemini-live-/iu.test(normalizeGeminiModelId(model));
}

export function isLiveDuplexModel(model: string): boolean {
  return normalizeGeminiModelId(model).toLowerCase() === GEMINI_LIVE_DUPLEX_1_MODEL;
}

function redactSecret(text: string, secret: string | undefined): string {
  const clean = secret?.trim();
  if (!clean) return text;
  return text.split(clean).join("[REDACTED]").split(encodeURIComponent(clean)).join("[REDACTED]");
}

function redactSecrets(text: string, secrets: readonly (string | undefined)[]): string {
  let result = text;
  for (const secret of secrets) {
    result = redactSecret(result, secret);
  }
  return result;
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
        parts: [{ text: `${systemPrompt}\n\n${LIVE_VISION_PROMPT_SECTION}` }],
      },
      tools: functionDeclarations.length > 0 ? [{ functionDeclarations }] : [],
      ...(liveConfig.contextWindowCompression
        ? { contextWindowCompression: liveConfig.contextWindowCompression }
        : {}),
      ...(liveConfig.sessionResumption ? { sessionResumption: liveConfig.sessionResumption } : {}),
    },
  };
}

/**
 * Decode any WebSocket `ev.data` payload (string, ArrayBuffer, ArrayBufferView, or Blob)
 * into a parsed JSON wire message. Chrome MV3 `new WebSocket()` ignores nothing and uses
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

function base64ToUint8Array(base64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(base64);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

interface PreEncodedOpenDiveFrame extends Frame {
  readonly __duoflowPreEncodedBase64: string;
  readonly __duoflowPreEncodedMediaType: string;
}

function toPreEncodedOpenDiveFrame(
  frame: MaskedVisionFrame,
  signal: AbortSignal,
): PreEncodedOpenDiveFrame {
  return {
    id: frame.frameId,
    sourceId: `tab:${frame.documentId || "unknown"}`,
    capturedAt: frame.capturedAt,
    epoch: frame.epoch,
    width: frame.viewportWidth,
    height: frame.viewportHeight,
    rgba: new Uint8ClampedArray(0),
    changed: frame.changedRect ?? {
      x: 0,
      y: 0,
      width: frame.viewportWidth,
      height: frame.viewportHeight,
    },
    changedAreaRatio: frame.changedAreaRatio,
    salient: frame.salient,
    signal,
    __duoflowPreEncodedBase64: frame.dataBase64,
    __duoflowPreEncodedMediaType: frame.mediaType || "image/jpeg",
  };
}

async function encodePreEncodedFrame(frame: Frame): Promise<Blob> {
  const pre = frame as Partial<PreEncodedOpenDiveFrame>;
  if (typeof pre.__duoflowPreEncodedBase64 === "string" && pre.__duoflowPreEncodedBase64.length) {
    const bytes = base64ToUint8Array(pre.__duoflowPreEncodedBase64);
    const blob = new Blob([bytes], { type: pre.__duoflowPreEncodedMediaType || "image/jpeg" });
    if (typeof blob.arrayBuffer !== "function") {
      Object.defineProperty(blob, "arrayBuffer", {
        value: async () => bytes.buffer,
      });
    }
    return blob;
  }
  throw new Error("Expected pre-encoded JPEG frame from HostVisionFrameSource");
}

/**
 * Wrap a `LiveWebSocketLike` (which uses DOM level-0 `on*` handlers, e.g. unit test mocks)
 * into `@opendive/stream/gemini`'s `LiveInteractionSocket` (`addEventListener` contract).
 */
export function wrapLiveWebSocketForInteractions(ws: LiveWebSocketLike): LiveInteractionSocket {
  try {
    ws.binaryType = "arraybuffer";
  } catch {
    // Ignore read-only mock sockets.
  }
  const maybeEventTarget = ws as LiveWebSocketLike & {
    addEventListener?: LiveInteractionSocket["addEventListener"];
  };
  if (typeof maybeEventTarget.addEventListener === "function") {
    return maybeEventTarget as LiveInteractionSocket;
  }
  const listeners: Record<"open" | "message" | "error" | "close", Array<(ev: unknown) => void>> = {
    open: [],
    message: [],
    error: [],
    close: [],
  };
  ws.onopen = (ev) => {
    for (const fn of listeners.open) fn(ev);
  };
  ws.onmessage = (ev) => {
    for (const fn of listeners.message) fn(ev);
  };
  ws.onerror = (ev) => {
    for (const fn of listeners.error) fn(ev);
  };
  ws.onclose = (ev) => {
    for (const fn of listeners.close) fn(ev);
  };
  return {
    get readyState() {
      return ws.readyState;
    },
    send(data: string) {
      ws.send(data);
    },
    close(code?: number, reason?: string) {
      ws.close(code, reason);
    },
    addEventListener(type, listener) {
      listeners[type].push(listener);
    },
  };
}

function extractInteractionsUsage(usage: Record<string, unknown> | undefined): {
  inputTokens: number | null;
  outputTokens: number | null;
  totalTokens: number | null;
} | null {
  if (!usage || typeof usage !== "object") return null;
  const pickNumber = (...keys: string[]): number | null => {
    for (const key of keys) {
      const value = usage[key];
      if (typeof value === "number" && Number.isFinite(value)) return value;
    }
    return null;
  };
  const inputTokens = pickNumber("total_input_tokens", "input_tokens", "prompt_token_count");
  const outputTokens = pickNumber("total_output_tokens", "output_tokens", "candidates_token_count");
  const totalTokens = pickNumber("total_tokens", "total_token_count");
  if (inputTokens === null && outputTokens === null && totalTokens === null) return null;
  return { inputTokens, outputTokens, totalTokens };
}

/**
 * Run a turn over Google's v1beta Live Interactions API (`gemini-live-1`, etc.)
 * via `@opendive/stream/gemini`'s `createLiveInteraction` + `geminiLiveInteractions`.
 */
async function runLiveInteractions(
  input: LiveAgentRunInput,
  deps: {
    config: VisionStreamSettings;
    createWebSocket?: LiveWebSocketFactory;
    fetch?: typeof fetch;
  },
): Promise<RunAgentResult> {
  const model = normalizeGeminiModelId(input.profile.model);
  if (isLiveDuplexModel(model)) {
    throw new LiveSetupFallbackError(
      `${GEMINI_LIVE_DUPLEX_1_MODEL} requires full-duplex audio/video collaboration (billed per minute) and does not support discrete text turns; falling back to Hybrid stream. Use gemini-live-1 for text + vision Live sessions.`,
    );
  }

  const startedAt = Date.now();
  const { baseUrl, wsUrl } = resolveLiveInteractionsUrls(input.profile.baseUrl);
  const fetchImpl = deps.fetch ?? fetch;
  const interactionTools: LiveInteractionTool[] = input.tools.map((tool) => {
    const sanitized = sanitizeToolSchema(tool.parameters);
    return {
      type: "function",
      name: tool.name,
      description: tool.description,
      ...(sanitized && typeof sanitized === "object"
        ? { parameters: sanitized as Record<string, unknown> }
        : {}),
    };
  });

  const setupController = new AbortController();
  const abortSetupOnParent = () => setupController.abort(input.signal.reason);
  if (input.signal.aborted) {
    throw new DOMException("Aborted", "AbortError");
  }
  input.signal.addEventListener("abort", abortSetupOnParent, { once: true });
  const setupTimer = setTimeout(() => {
    setupController.abort(new Error("Gemini Live Interactions setup timed out"));
  }, LIVE_SETUP_TIMEOUT_MS);

  let created: Awaited<ReturnType<typeof createLiveInteraction>>;
  try {
    created = await createLiveInteraction({
      apiKey: input.profile.apiKey ?? "",
      model,
      systemInstruction: `${input.systemPrompt}\n\n${LIVE_VISION_PROMPT_SECTION}`,
      tools: interactionTools,
      mintAuthToken: true,
      baseUrl,
      fetch: fetchImpl,
      signal: setupController.signal,
    });
  } catch (err) {
    clearTimeout(setupTimer);
    input.signal.removeEventListener("abort", abortSetupOnParent);
    if (input.signal.aborted) {
      throw new DOMException("Aborted", "AbortError");
    }
    const rawMsg = err instanceof Error ? err.message : "Live Interactions create failed";
    throw new LiveSetupFallbackError(redactSecret(rawMsg, input.profile.apiKey));
  }

  const secrets = [input.profile.apiKey, created.authToken];
  const captions = createRollingCaptions({ maxRows: 3, silenceSplitMs: 900 });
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
  let selfActionCooldownUntil = 0;

  const sessionController = new AbortController();
  const frameStreamController = new AbortController();
  const toolMap = new Map(input.tools.map((tool) => [tool.name, tool]));

  let frameSub: Awaited<ReturnType<NonNullable<typeof input.frameSource.openStream>>> | undefined;
  let framePumpPromise: Promise<void> | undefined;

  const provider = geminiLiveInteractions({
    interactionId: created.interactionId,
    model,
    ...(created.authToken ? { authToken: created.authToken } : {}),
    wsUrl,
    ...(deps.createWebSocket
      ? {
          openSocket: (url) => wrapLiveWebSocketForInteractions(deps.createWebSocket!(url)),
        }
      : {}),
    encode: encodePreEncodedFrame,
    minFrameIntervalMs: 1_000,
    onRawEvent: (event: LiveInteractionEvent) => {
      captions.handleEvent(event);
      const usage = extractInteractionsUsage(event.usage);
      if (usage) {
        totalInputTokens = usage.inputTokens ?? totalInputTokens;
        totalOutputTokens = usage.outputTokens ?? totalOutputTokens;
        totalTokens = usage.totalTokens ?? totalTokens;
      }
    },
  });

  let resolveDone!: () => void;
  let rejectDone!: (err: Error) => void;
  const donePromise = new Promise<void>((resolve, reject) => {
    resolveDone = resolve;
    rejectDone = reject;
  });

  let liveSession: Awaited<ReturnType<typeof provider.connect>> | undefined;
  let eventChain = Promise.resolve();
  const cancelledIds = new Set<string>();

  const finish = (err?: Error) => {
    if (closed) return;
    closed = true;
    frameStreamController.abort();
    try {
      liveSession?.close();
    } catch {
      // Ignore close failures during teardown.
    }
    if (err) rejectDone(err);
    else resolveDone();
  };

  const onParentAbort = () => {
    sessionController.abort(input.signal.reason);
    frameStreamController.abort(input.signal.reason);
    finish(new DOMException("Aborted", "AbortError"));
  };
  input.signal.addEventListener("abort", onParentAbort, { once: true });

  const handleProviderEvent = async (event: ProviderEvent) => {
    if (closed || input.signal.aborted) return;

    if (event.type === "error") {
      const rawError = event.error instanceof Error ? event.error.message : String(event.error);
      const safeMessage = redactSecrets(rawError, secrets);
      const zeroSideEffects = toolCallsCount === 0 && messages.length === 0 && turns === 0;
      finish(zeroSideEffects ? new LiveSetupFallbackError(safeMessage) : new Error(safeMessage));
      return;
    }

    if (event.type === "cancel") {
      for (const id of event.ids) cancelledIds.add(id);
      return;
    }

    if (event.type === "text") {
      assistantText += event.text;
      return;
    }

    if (event.type === "toolCall") {
      const wireId = event.call.id || createId("tool");
      const name = event.call.name ?? "";
      const def = toolMap.get(name);
      if (!def) {
        liveSession?.respond(
          { id: wireId, name, args: event.call.args },
          { error: "unknown_tool" },
        );
        return;
      }

      const now = Date.now();
      const callId = /^tool_[0-9a-f-]{36}$/iu.test(wireId) ? wireId : createId("tool");
      const digest = await toolDefinitionDigest(def);
      const call = ToolCallSchema.parse({
        id: callId,
        runId: input.runId,
        name: def.name,
        arguments: event.call.args ?? {},
        capability: def.capability,
        definitionDigest: digest,
        status: "planned",
        idempotencyKey: `${input.runId}:${callId}`,
        createdAt: now,
        updatedAt: now,
      });

      emittedToolTurn = true;
      const assistantCallMsg: CanonicalMessage = CanonicalMessageSchema.parse({
        id: createId("message"),
        conversationId: input.conversationId,
        role: "assistant",
        content: assistantText.trim(),
        toolCallIds: [call.id],
        toolCalls: [
          {
            id: call.id,
            name: call.name,
            arguments: call.arguments,
            status: "planned",
          },
        ],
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

      if (closed || input.signal.aborted || cancelledIds.has(wireId) || cancelledIds.has(call.id)) {
        return;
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
          ...(result.observationTrust ? { observationTrust: result.observationTrust } : {}),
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

      if (!closed && !input.signal.aborted) {
        liveSession?.respond(
          { id: wireId, name: call.name, args: call.arguments },
          result.ok
            ? { output: result.observation ?? "ok" }
            : { error: result.error?.message ?? "tool_failed" },
        );
      }
      return;
    }

    if (event.type === "turnComplete") {
      if (closed) return;
      turns += 1;
      if (emittedToolTurn) {
        emittedToolTurn = false;
        return;
      }
      const fallbackCaption = captions.rows
        .filter((row) => row.source === "model")
        .map((row) => row.text.trim())
        .filter(Boolean)
        .join("\n");
      const content = assistantText.trim() || fallbackCaption;
      const doneAt = Date.now();
      const assistantMsg: CanonicalMessage = CanonicalMessageSchema.parse({
        id: createId("message"),
        conversationId: input.conversationId,
        role: "assistant",
        content,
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

  try {
    try {
      const connectAbort = new AbortController();
      const forwardSetupAbort = () => connectAbort.abort(setupController.signal.reason);
      setupController.signal.addEventListener("abort", forwardSetupAbort, { once: true });
      const forwardSessionAbort = () => connectAbort.abort(sessionController.signal.reason);
      sessionController.signal.addEventListener("abort", forwardSessionAbort, { once: true });
      try {
        liveSession = await provider.connect((event) => {
          eventChain = eventChain
            .then(() => handleProviderEvent(event))
            .catch((err) => finish(err instanceof Error ? err : new Error(String(err))));
        }, connectAbort.signal);
      } finally {
        setupController.signal.removeEventListener("abort", forwardSetupAbort);
        sessionController.signal.removeEventListener("abort", forwardSessionAbort);
      }
    } catch (err) {
      if (input.signal.aborted) {
        throw new DOMException("Aborted", "AbortError");
      }
      const rawMsg = err instanceof Error ? err.message : "Live Interactions connection failed";
      throw new LiveSetupFallbackError(redactSecrets(rawMsg, secrets));
    } finally {
      clearTimeout(setupTimer);
      input.signal.removeEventListener("abort", abortSetupOnParent);
    }

    if (closed || input.signal.aborted) {
      throw new DOMException("Aborted", "AbortError");
    }

    // Prefer atomic paired frame + instruction (`input` event) on `gemini-live-1` to avoid
    // any race between initial video ingest and the user turn.
    let sentPairedInitialTurn = false;
    if (liveSession.pairedInput && input.target.documentId) {
      try {
        const initialFrame = await input.frameSource.captureOnce({
          tabId: input.target.tabId,
          documentId: input.target.documentId,
          jpegQuality: deps.config.jpegQuality,
          signal: input.signal,
        });
        if (initialFrame && !closed && !input.signal.aborted) {
          await liveSession.video(
            toPreEncodedOpenDiveFrame(initialFrame, frameStreamController.signal),
            input.userText,
          );
          sentPairedInitialTurn = true;
        }
      } catch {
        // Fall back to text-only turn below if initial frame capture is unavailable.
      }
    }

    if (!sentPairedInitialTurn && !closed && !input.signal.aborted) {
      liveSession.text(input.userText);
    }

    if (input.frameSource.openStream && input.target.documentId && !closed) {
      frameSub = await input.frameSource.openStream({
        tabId: input.target.tabId,
        documentId: input.target.documentId,
        maxFps: Math.min(1, deps.config.maxFps),
        idleFps: 1,
        jpegQuality: deps.config.jpegQuality,
        maxWidth: 1280,
        signal: frameStreamController.signal,
      });
      framePumpPromise = (async () => {
        let lastSentAt = sentPairedInitialTurn ? Date.now() : 0;
        let activeEpoch = 0;
        try {
          for await (const frame of frameSub) {
            if (closed || frameStreamController.signal.aborted) break;
            if (activeEpoch === 0) activeEpoch = frame.epoch;
            if (frame.epoch < activeEpoch) continue;
            activeEpoch = frame.epoch;
            const now = Date.now();
            if (now < selfActionCooldownUntil && !frame.salient) continue;
            if (now - lastSentAt < 950) continue;
            lastSentAt = now;
            await liveSession?.video(
              toPreEncodedOpenDiveFrame(frame, frameStreamController.signal),
            );
          }
        } catch {
          // Stream closed or aborted.
        }
      })();
    }

    await donePromise;
  } finally {
    clearTimeout(setupTimer);
    input.signal.removeEventListener("abort", abortSetupOnParent);
    input.signal.removeEventListener("abort", onParentAbort);
    frameStreamController.abort();
    try {
      liveSession?.close();
    } catch {
      // Ignore.
    }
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
}

/**
 * Legacy Gemini Live `BidiGenerateContent` WebSocket runner
 * (for `gemini-2.5-flash-native-audio-preview`, `gemini-2.0-flash-live-001`, etc.).
 */
async function runLegacyBidiLive(
  input: LiveAgentRunInput,
  deps: {
    config: VisionStreamSettings;
    createWebSocket: LiveWebSocketFactory;
  },
): Promise<RunAgentResult> {
  const startedAt = Date.now();
  let ws: LiveWebSocketLike;
  try {
    ws = deps.createWebSocket(buildGeminiLiveWsUrl(input.profile));
    // Request ArrayBuffer frames in real Chrome MV3 (default is "blob").
    try {
      ws.binaryType = "arraybuffer";
    } catch {
      // Ignore read-only mock sockets.
    }
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : "Gemini Live WebSocket creation failed";
    throw new LiveSetupFallbackError(redactSecret(rawMsg, input.profile.apiKey));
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

  let frameSub: Awaited<ReturnType<NonNullable<typeof input.frameSource.openStream>>> | undefined;
  let framePumpPromise: Promise<void> | undefined;
  let selfActionCooldownUntil = 0;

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
        const safeMessage = redactSecret(message, input.profile.apiKey);
        const zeroSideEffects = !setupDone && toolCallsCount === 0 && messages.length === 0;
        finish(zeroSideEffects ? new LiveSetupFallbackError(safeMessage) : new Error(safeMessage));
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
                redactSecret(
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
                  ...(result.observationTrust ? { observationTrust: result.observationTrust } : {}),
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
}

/**
 * OpenDive Lane-2 Gemini Live bidirectional video-stream runner.
 *
 * Implements the neutral `LiveAgentRunner` port with automatic protocol routing:
 * - `gemini-live-1` / `gemini-live-*` → Google v1beta Live Interactions API via
 *   `@opendive/stream/gemini`'s `createLiveInteraction` + `geminiLiveInteractions`
 *   (atomic paired initial frame+prompt, 1 FPS masked video stream, Rolling Captions)
 * - `gemini-live-duplex-1` → guarded with zero-cost fallback to Hybrid stream for
 *   discrete text chat turns (prevents per-minute billing & unsupported text-turn errors)
 * - Legacy Live models (`gemini-2.5-flash-native-audio-preview`, `gemini-2.0-flash-live-001`, ...)
 *   → backward-compatible `BidiGenerateContent` WebSocket transport
 */
function resolveEffectiveLiveProfile(
  activeProfile: ProviderProfile,
  config: VisionStreamSettings,
  profiles?: readonly ProviderProfile[],
): ProviderProfile | null {
  const resolved = resolveDuplexVisionCredentials(config, profiles, activeProfile);
  const normalizedProvider = resolved.provider.trim().toLowerCase();
  if (
    !resolved.apiKey ||
    (normalizedProvider !== "gemini" &&
      normalizedProvider !== "google" &&
      normalizedProvider !== "google-gemini")
  ) {
    return null;
  }
  return {
    ...activeProfile,
    kind: "gemini",
    apiKey: resolved.apiKey,
    baseUrl: resolved.baseUrl,
    model: resolved.model,
  };
}

export function createOpenDiveGeminiLiveRunner(deps: {
  config: VisionStreamSettings;
  profiles?: readonly ProviderProfile[];
  createWebSocket?: LiveWebSocketFactory;
  fetch?: typeof fetch;
}): LiveAgentRunner {
  const createWs: LiveWebSocketFactory =
    deps.createWebSocket ?? ((url) => new WebSocket(url) as unknown as LiveWebSocketLike);

  return {
    id: "opendive-gemini-live",

    supports(profile: ProviderProfile): boolean {
      return resolveEffectiveLiveProfile(profile, deps.config, deps.profiles) !== null;
    },

    async run(input: LiveAgentRunInput): Promise<RunAgentResult> {
      const effectiveProfile = resolveEffectiveLiveProfile(
        input.profile,
        deps.config,
        deps.profiles,
      );
      if (!effectiveProfile) {
        throw new LiveSetupFallbackError(
          "No valid Google Gemini credentials available for Gemini Live; falling back to Hybrid stream.",
        );
      }
      const effectiveInput: LiveAgentRunInput =
        effectiveProfile === input.profile ? input : { ...input, profile: effectiveProfile };
      if (isLiveInteractionsModel(effectiveInput.profile.model)) {
        return runLiveInteractions(effectiveInput, {
          config: deps.config,
          ...(deps.createWebSocket ? { createWebSocket: deps.createWebSocket } : {}),
          ...(deps.fetch ? { fetch: deps.fetch } : {}),
        });
      }
      return runLegacyBidiLive(effectiveInput, {
        config: deps.config,
        createWebSocket: createWs,
      });
    },
  };
}
