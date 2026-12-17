import type {
  MaskedVisionFrame,
  VisionFrameSource,
  VisionSidecarToolExecutionContext,
  VisionSidecarToolProvider,
  VisionSidecarToolResult,
} from "@duoflow/agent-core";
import {
  domainError,
  type ProviderProfile,
  type ToolDefinition,
  ToolDefinitionSchema,
  type VisionStreamSettings,
} from "@duoflow/contracts";
import type { Frame, Pixels } from "@opendive/stream";
import {
  createDuplexVisionSidecar,
  DUPLEX_VISION_TOOL_DEFINITIONS,
  type DuplexVisionSidecar,
} from "@opendive/stream/sidecar";

import { validateDuoFlowDuplexVision } from "./duplex-config";
import { type LiveWebSocketFactory, wrapLiveWebSocketForInteractions } from "./live-runner";

export type FrameToPixelsDecoder = (frame: MaskedVisionFrame) => Promise<Pixels>;

export const SIDECAR_VISION_PROMPT_HINT = [
  "## 双工视频流视觉侧车已就绪（OpenDive Sidecar）",
  "- 当前主对话模型保持不变；当页面包含 Canvas、图表、地图、动画或 DOM 无法覆盖的视觉元素时，可按需调用 `opendive_observe_screen` 获取精炼视觉结论，或调用 `opendive_locate_visual_target` 直接获取精确视口坐标 `(x, y)` 再配合 `click_at` 执行操作。",
  "- 所有视觉帧均已在离屏物理涂黑敏感表单区域后才送入侧车，无需在主上下文堆叠大尺寸截图。",
].join("\n");

function base64ToUint8Array(base64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(base64);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/**
 * Decode a host-masked JPEG/PNG `MaskedVisionFrame` into RGBA `Pixels` using MV3's native
 * `createImageBitmap` + `OffscreenCanvas` so OpenDive's coordinate grid overlay and ROI crop
 * operate directly on already privacy-masked pixels.
 */
async function defaultDecodeFrameToPixels(frame: MaskedVisionFrame): Promise<Pixels> {
  if (typeof createImageBitmap !== "function" || typeof OffscreenCanvas !== "function") {
    throw new Error(
      "OffscreenCanvas/createImageBitmap unavailable for OpenDive sidecar frame decoding",
    );
  }
  const bytes = base64ToUint8Array(frame.dataBase64);
  const blob = new Blob([bytes], { type: frame.mediaType || "image/jpeg" });
  const bitmap = await createImageBitmap(blob);
  try {
    const width = Math.max(1, bitmap.width || frame.viewportWidth);
    const height = Math.max(1, bitmap.height || frame.viewportHeight);
    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) throw new Error("Failed to create 2D OffscreenCanvas context");
    ctx.drawImage(bitmap, 0, 0, width, height);
    const imageData = ctx.getImageData(0, 0, width, height);
    return {
      width,
      height,
      rgba: new Uint8ClampedArray(imageData.data),
    };
  } finally {
    bitmap.close();
  }
}

function redactKey(text: string, apiKey: string): string {
  const secret = apiKey.trim();
  if (!secret) return text;
  return text.split(secret).join("[REDACTED]").split(encodeURIComponent(secret)).join("[REDACTED]");
}

function buildDuoFlowSidecarToolDefinitions(): ToolDefinition[] {
  return DUPLEX_VISION_TOOL_DEFINITIONS.map((def) =>
    ToolDefinitionSchema.parse({
      name: def.name,
      description: def.description,
      parameters: def.parameters,
      capability: {
        scope: "page",
        effect: "read",
        risk: "low",
        executor: "background",
        replay: "safe",
        permissions: [],
      },
      runtime: {
        outputTrust: "page",
        timeoutMs: 30_000,
        surfaces: ["agent"],
      },
    }),
  );
}

const SIDECAR_TOOL_DEFINITIONS: readonly ToolDefinition[] = buildDuoFlowSidecarToolDefinitions();

export interface OpenDiveDuplexSidecarDeps {
  frameSource: VisionFrameSource;
  config: VisionStreamSettings;
  profiles?: readonly ProviderProfile[];
  createWebSocket?: LiveWebSocketFactory;
  fetch?: typeof fetch;
  encode?: (frame: Frame) => Promise<Blob>;
  decodeFrameToPixels?: FrameToPixelsDecoder;
  turnTimeoutMs?: number;
  idleCloseMs?: number;
}

/**
 * Non-invasive OpenDive Duplex Video Stream Sidecar adapter.
 *
 * Mounts `opendive_observe_screen` and `opendive_locate_visual_target` onto ANY primary LLM
 * (Claude / OpenAI / DeepSeek / Qwen / local) whenever the user configures a valid
 * "Duplex Video Stream Model" (`双工视频流模型配置`) using a Google Gemini API key.
 *
 * Lazily opens the Gemini Live Interactions session only on first tool call, enforces
 * host-side fail-closed sensitive masking via `VisionFrameSource.captureOnce`, and tears
 * down the sidecar deterministically on `dispose()`.
 */
export function createOpenDiveDuplexSidecar(
  deps: OpenDiveDuplexSidecarDeps,
): VisionSidecarToolProvider | undefined {
  if (!deps.config.duplexModel) return undefined;

  const { resolved, validation } = validateDuoFlowDuplexVision(deps.config, deps.profiles, {
    requiresTextQueries: true,
  });
  if (!validation.valid || !resolved.apiKey) {
    return undefined;
  }

  const decodePixels = deps.decodeFrameToPixels ?? defaultDecodeFrameToPixels;
  let sidecar: DuplexVisionSidecar | undefined;
  let disposed = false;

  const ensureSidecar = (): DuplexVisionSidecar => {
    if (disposed) {
      throw new Error("OpenDive duplex sidecar has been disposed");
    }
    if (!sidecar) {
      sidecar = createDuplexVisionSidecar({
        apiKey: resolved.apiKey,
        model: resolved.model,
        ...(resolved.baseUrl ? { baseUrl: resolved.baseUrl } : {}),
        maxFps: Math.min(1, deps.config.maxFps),
        ...(deps.createWebSocket
          ? {
              openSocket: (url) => wrapLiveWebSocketForInteractions(deps.createWebSocket!(url)),
            }
          : {}),
        ...(deps.fetch ? { fetch: deps.fetch } : {}),
        ...(deps.encode ? { encode: deps.encode } : {}),
        turnTimeoutMs: deps.turnTimeoutMs ?? 15_000,
        idleCloseMs: deps.idleCloseMs ?? 120_000,
      });
    }
    return sidecar;
  };

  const captureMaskedPixels = async (
    ctx: VisionSidecarToolExecutionContext,
  ): Promise<{ frame: MaskedVisionFrame; pixels: Pixels } | null> => {
    if (!ctx.target.documentId) return null;
    const frame = await deps.frameSource.captureOnce({
      tabId: ctx.target.tabId,
      documentId: ctx.target.documentId,
      jpegQuality: deps.config.jpegQuality,
      signal: ctx.signal,
    });
    if (!frame) return null;
    const pixels = await decodePixels(frame);
    return { frame, pixels };
  };

  return {
    id: "opendive-duplex-sidecar",
    model: resolved.model,

    getTools(): ToolDefinition[] {
      return [...SIDECAR_TOOL_DEFINITIONS];
    },

    getPromptHint(): string {
      return SIDECAR_VISION_PROMPT_HINT;
    },

    async executeTool(
      name: string,
      args: Record<string, unknown>,
      ctx: VisionSidecarToolExecutionContext,
    ): Promise<VisionSidecarToolResult | null> {
      if (name !== "opendive_observe_screen" && name !== "opendive_locate_visual_target") {
        return null;
      }

      if (!ctx.target.documentId) {
        return {
          ok: false,
          error: domainError(
            "UNSUPPORTED_PAGE",
            "Current conversation is not bound to an inspectable webpage.",
            false,
          ),
        };
      }

      try {
        const captured = await captureMaskedPixels(ctx);
        if (!captured) {
          return {
            ok: false,
            error: domainError(
              "STALE_TARGET",
              "Failed to capture a privacy-masked viewport frame for OpenDive sidecar.",
              true,
            ),
          };
        }

        const client = ensureSidecar();
        if (name === "opendive_observe_screen") {
          const question = typeof args.question === "string" ? args.question.trim() : "";
          if (!question) {
            return {
              ok: false,
              error: domainError("INVALID_MESSAGE", "Missing required parameter: question", false),
            };
          }
          const result = await client.observe(question, {
            pixels: captured.pixels,
            signal: ctx.signal,
          });
          return {
            ok: true,
            observation: JSON.stringify({
              ...result,
              viewport: {
                width: captured.frame.viewportWidth,
                height: captured.frame.viewportHeight,
              },
            }),
            outputTrust: "page",
          };
        }

        const target = typeof args.target === "string" ? args.target.trim() : "";
        if (!target) {
          return {
            ok: false,
            error: domainError("INVALID_MESSAGE", "Missing required parameter: target", false),
          };
        }
        const result = await client.locate(target, {
          pixels: captured.pixels,
          signal: ctx.signal,
        });
        return {
          ok: true,
          observation: JSON.stringify({
            found: result.found,
            ...(result.point ? { point: result.point } : {}),
            confidence: result.confidence,
            ...(result.reason ? { reason: result.reason } : {}),
            latencyMs: result.latencyMs,
            model: result.model,
            viewport: {
              width: captured.frame.viewportWidth,
              height: captured.frame.viewportHeight,
            },
          }),
          outputTrust: "page",
        };
      } catch (err) {
        const rawMsg = err instanceof Error ? err.message : String(err);
        const safeMsg = redactKey(rawMsg, resolved.apiKey);
        return {
          ok: false,
          error: domainError("PROVIDER_ERROR", `OpenDive sidecar failed: ${safeMsg}`, true),
        };
      }
    },

    async dispose(): Promise<void> {
      disposed = true;
      sidecar?.close();
      sidecar = undefined;
    },
  };
}
