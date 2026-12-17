import type { ProviderProfile, VisionStreamSettings } from "@duoflow/contracts";
import type { Frame } from "@opendive/stream";
import {
  createLiveInteraction,
  GEMINI_LIVE_1_MODEL,
  geminiLiveInteractions,
  type LiveInteractionTool,
} from "@opendive/stream/gemini";
import type { ProviderEvent } from "@opendive/stream/session";
import { resolveLiveInteractionsUrls } from "@opendive/stream/sidecar";
import { z } from "zod";

import { resolveDuplexVisionCredentials } from "./duplex-config";
import { type LiveWebSocketFactory, wrapLiveWebSocketForInteractions } from "./live-runner";

export const SUBMIT_DEMONSTRATION_TOOL_NAME = "submit_demonstration" as const;

export const DemonstrationStepDraftSchema = z
  .object({
    action: z.string().trim().min(1).max(160),
    target: z.string().trim().min(1).max(320),
    expected: z.string().trim().min(1).max(400),
  })
  .strict();

export const DemonstrationDraftSchema = z
  .object({
    title: z.string().trim().min(1).max(160),
    steps: z.array(DemonstrationStepDraftSchema).min(1).max(32),
  })
  .strict();

export type DemonstrationStepDraft = z.infer<typeof DemonstrationStepDraftSchema>;
export type DemonstrationDraft = z.infer<typeof DemonstrationDraftSchema>;

export interface MaskedDemonstrationFrameSample {
  /** Monotonic or wall-clock capture timestamp in milliseconds (used for chronological ordering). */
  capturedAt: number;
  /** Pre-masked JPEG image bytes encoded as base64 (no data URL prefix). */
  dataBase64: string;
  mediaType?: "image/jpeg" | undefined;
  viewportWidth: number;
  viewportHeight: number;
  changedAreaRatio?: number | undefined;
}

export interface LearnFromDemonstrationInput {
  /** Authorized and privacy-masked screen frames from a user demonstration. */
  frames: readonly MaskedDemonstrationFrameSample[];
  /** Optional user-stated task goal or context hint. */
  goal?: string | undefined;
  /** Optional sanitized page URL where the demonstration took place. */
  pageUrl?: string | undefined;
  signal?: AbortSignal | undefined;
}

export interface LearnFromDemonstrationDeps {
  config: VisionStreamSettings;
  profiles?: readonly ProviderProfile[] | undefined;
  fallbackProfile?: ProviderProfile | undefined;
  createWebSocket?: LiveWebSocketFactory | undefined;
  fetch?: typeof fetch | undefined;
  /** Frame pacing interval over the Live connection (default 1000ms for 1 FPS; override in tests). */
  minFrameIntervalMs?: number | undefined;
  /** Overall timeout in ms (default 60_000). */
  timeoutMs?: number | undefined;
}

export interface LearnFromDemonstrationResult {
  draft: DemonstrationDraft;
  framesSent: number;
  model: string;
}

export const SUBMIT_DEMONSTRATION_TOOL: LiveInteractionTool = {
  type: "function",
  name: SUBMIT_DEMONSTRATION_TOOL_NAME,
  description:
    "Submit a structured, reusable demonstration workflow draft learned passively from the ordered masked screen frames. Does not execute, save, or publish.",
  parameters: {
    type: "object",
    properties: {
      title: {
        type: "string",
        description: "Concise title summarizing the demonstrated workflow.",
      },
      steps: {
        type: "array",
        minItems: 1,
        maxItems: 32,
        description: "Ordered reusable workflow steps (1 to 32 steps).",
        items: {
          type: "object",
          properties: {
            action: {
              type: "string",
              description: "Normalized action verb (e.g. click, input, select, scroll, navigate).",
            },
            target: {
              type: "string",
              description: "Semantic target element or region observed in the frames.",
            },
            expected: {
              type: "string",
              description: "Observable post-condition or UI change confirming the step succeeded.",
            },
          },
          required: ["action", "target", "expected"],
        },
      },
    },
    required: ["title", "steps"],
  },
};

const DEMO_LEARNING_SYSTEM_INSTRUCTION = `You are a passive, read-only demonstration observer.
- You have NO browser control or execution tools. You MUST NOT attempt to click, type, navigate, execute, save, or publish anything.
- Observe the incoming chronological sequence of privacy-masked screen frames from a user demonstration.
- When the user signals that the demonstration frames are complete, respond ONLY by calling the \`${SUBMIT_DEMONSTRATION_TOOL_NAME}\` function with:
  - \`title\`: concise task title
  - \`steps\`: 1 to 32 ordered reusable steps, each with \`action\`, \`target\`, and \`expected\`.
- Omit accidental jitter or redundant no-op frames, and never invent steps not supported by the observed frames.`;

function redactSecrets(text: string, secrets: readonly (string | undefined)[]): string {
  let result = text;
  for (const secret of secrets) {
    const clean = secret?.trim();
    if (!clean) continue;
    result = result
      .split(clean)
      .join("[REDACTED]")
      .split(encodeURIComponent(clean))
      .join("[REDACTED]");
  }
  return result;
}

function base64ToUint8Array(base64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(base64);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

interface PreEncodedDemoFrame extends Frame {
  readonly __demoBase64: string;
  readonly __demoMediaType: string;
}

async function encodePreEncodedDemoFrame(frame: Frame): Promise<Blob> {
  const pre = frame as Partial<PreEncodedDemoFrame>;
  if (typeof pre.__demoBase64 === "string" && pre.__demoBase64.length > 0) {
    const bytes = base64ToUint8Array(pre.__demoBase64);
    const blob = new Blob([bytes], { type: pre.__demoMediaType || "image/jpeg" });
    if (typeof blob.arrayBuffer !== "function") {
      Object.defineProperty(blob, "arrayBuffer", {
        value: async () => bytes.buffer,
      });
    }
    return blob;
  }
  throw new Error("Expected pre-encoded masked demonstration frame");
}

/**
 * Passive, read-only demonstration learning via Google Gemini Live Interactions (`gemini-live-1`).
 *
 * Contract:
 * - Explicit invocation only (never triggered automatically).
 * - Exposes ZERO browser execution tools — only the read-only `submit_demonstration` tool.
 * - Streams authorized, privacy-masked frames in strict chronological order on a single connection.
 * - Sends a final text prompt requiring ONLY `submit_demonstration({ title, steps })` (1–32 steps).
 * - Returns the validated draft object without executing, saving, or publishing.
 */
export async function learnFromDemonstration(
  input: LearnFromDemonstrationInput,
  deps: LearnFromDemonstrationDeps,
): Promise<LearnFromDemonstrationResult> {
  if (!input.frames.length) {
    throw new Error("At least one masked JPEG demonstration frame is required");
  }
  for (const frame of input.frames) {
    if (frame.mediaType !== undefined && frame.mediaType !== "image/jpeg") {
      throw new Error(
        `Unsupported demonstration frame mediaType "${String(frame.mediaType)}"; only masked image/jpeg frames are supported`,
      );
    }
    if (!frame.dataBase64.trim()) {
      throw new Error("Demonstration frame dataBase64 must be non-empty");
    }
  }

  const resolved = resolveDuplexVisionCredentials(deps.config, deps.profiles, deps.fallbackProfile);
  const normalizedProvider = resolved.provider.trim().toLowerCase();
  if (
    !resolved.apiKey ||
    (normalizedProvider !== "gemini" &&
      normalizedProvider !== "google" &&
      normalizedProvider !== "google-gemini")
  ) {
    throw new Error("Google Gemini API key is required for Gemini Live demonstration learning");
  }

  const orderedFrames = [...input.frames].sort((a, b) => a.capturedAt - b.capturedAt);
  const { baseUrl, wsUrl } = resolveLiveInteractionsUrls(resolved.baseUrl);
  const fetchImpl = deps.fetch ?? fetch;
  const timeoutMs = deps.timeoutMs ?? 60_000;
  const controller = new AbortController();
  const onParentAbort = () => controller.abort(input.signal?.reason);
  if (input.signal?.aborted) {
    throw new DOMException("Aborted", "AbortError");
  }
  input.signal?.addEventListener("abort", onParentAbort, { once: true });
  const timer = setTimeout(() => {
    controller.abort(new Error("Demonstration learning timed out"));
  }, timeoutMs);

  let secrets: Array<string | undefined> = [resolved.apiKey];
  let liveSession:
    | Awaited<ReturnType<ReturnType<typeof geminiLiveInteractions>["connect"]>>
    | undefined;

  try {
    const created = await createLiveInteraction({
      apiKey: resolved.apiKey,
      model: GEMINI_LIVE_1_MODEL,
      systemInstruction: DEMO_LEARNING_SYSTEM_INSTRUCTION,
      // Strictly read-only: ONLY submit_demonstration is declared; ZERO browser action tools.
      tools: [SUBMIT_DEMONSTRATION_TOOL],
      mintAuthToken: true,
      baseUrl,
      fetch: fetchImpl,
      signal: controller.signal,
    });
    secrets = [resolved.apiKey, created.authToken];

    const provider = geminiLiveInteractions({
      interactionId: created.interactionId,
      model: GEMINI_LIVE_1_MODEL,
      ...(created.authToken ? { authToken: created.authToken } : {}),
      wsUrl,
      ...(deps.createWebSocket
        ? {
            openSocket: (url) => wrapLiveWebSocketForInteractions(deps.createWebSocket!(url)),
          }
        : {}),
      encode: encodePreEncodedDemoFrame,
      minFrameIntervalMs: Math.max(0, deps.minFrameIntervalMs ?? 1_000),
    });

    let submittedDraft: DemonstrationDraft | undefined;
    let finalPromptSent = false;
    let settled = false;
    let resolveDone!: (draft: DemonstrationDraft) => void;
    let rejectDone!: (error: Error) => void;
    const donePromise = new Promise<DemonstrationDraft>((resolve, reject) => {
      resolveDone = resolve;
      rejectDone = reject;
    });

    const finishSuccess = (draft: DemonstrationDraft) => {
      if (settled) return;
      settled = true;
      resolveDone(draft);
    };
    const finishError = (err: Error) => {
      if (settled) return;
      settled = true;
      rejectDone(err);
    };

    const onAbort = () => {
      finishError(
        controller.signal.reason instanceof Error
          ? controller.signal.reason
          : new DOMException("Aborted", "AbortError"),
      );
    };
    controller.signal.addEventListener("abort", onAbort, { once: true });

    const handleEvent = (event: ProviderEvent) => {
      if (settled) return;
      if (event.type === "error") {
        const raw = event.error instanceof Error ? event.error.message : String(event.error);
        finishError(new Error(redactSecrets(raw, secrets)));
        return;
      }
      if (event.type === "toolCall") {
        const wireId = event.call.id || "submit_demonstration";
        if (event.call.name !== SUBMIT_DEMONSTRATION_TOOL_NAME) {
          liveSession?.respond(
            { id: wireId, name: event.call.name, args: event.call.args },
            { error: "read_only_demonstration_learning" },
          );
          return;
        }
        if (!finalPromptSent) {
          liveSession?.respond(
            { id: wireId, name: event.call.name, args: event.call.args },
            {
              error:
                "wait_for_all_frames_before_submitting: more demonstration frames are still arriving; wait for the final completion prompt",
            },
          );
          return;
        }
        const parsed = DemonstrationDraftSchema.safeParse(event.call.args);
        if (!parsed.success) {
          liveSession?.respond(
            { id: wireId, name: event.call.name, args: event.call.args },
            {
              error:
                "invalid_demonstration_draft: provide non-empty title and 1-32 steps with action, target, expected",
            },
          );
          return;
        }
        submittedDraft = parsed.data;
        liveSession?.respond(
          { id: wireId, name: event.call.name, args: event.call.args },
          { ok: true, accepted: true },
        );
        finishSuccess(parsed.data);
        return;
      }
      if (event.type === "turnComplete" && finalPromptSent && !submittedDraft) {
        finishError(
          new Error(
            `Model completed demonstration learning without calling ${SUBMIT_DEMONSTRATION_TOOL_NAME}`,
          ),
        );
      }
    };

    liveSession = await provider.connect(handleEvent, controller.signal);

    const buildFinalPrompt = (count: number): string =>
      [
        `All ${count} chronological demonstration frames have been sent.`,
        input.goal?.trim() ? `User goal: ${input.goal.trim()}` : undefined,
        input.pageUrl?.trim() ? `Page URL: ${input.pageUrl.trim()}` : undefined,
        `Now call ONLY ${SUBMIT_DEMONSTRATION_TOOL_NAME}({ title, steps: [{ action, target, expected }] }) with 1 to 32 reusable steps. Do not output plain prose without calling ${SUBMIT_DEMONSTRATION_TOOL_NAME}.`,
      ]
        .filter(Boolean)
        .join("\n");

    let framesSent = 0;
    const toDemoFrame = (
      sample: MaskedDemonstrationFrameSample,
      index: number,
    ): PreEncodedDemoFrame => ({
      id: index + 1,
      sourceId: "demonstration",
      capturedAt: sample.capturedAt,
      epoch: 1,
      width: sample.viewportWidth,
      height: sample.viewportHeight,
      rgba: new Uint8ClampedArray(0),
      changed: { x: 0, y: 0, width: sample.viewportWidth, height: sample.viewportHeight },
      changedAreaRatio: sample.changedAreaRatio ?? 1,
      salient: true,
      signal: controller.signal,
      __demoBase64: sample.dataBase64,
      __demoMediaType: sample.mediaType ?? "image/jpeg",
    });

    // Send frames 0..N-2 as sequential video frames, then atomically pair the final frame (N-1)
    // with the completion prompt via `video(lastFrame, prompt)` so Gemini Live 1 never misses
    // the last frame before evaluating `submit_demonstration`.
    for (let i = 0; i < orderedFrames.length - 1; i += 1) {
      if (settled || controller.signal.aborted) break;
      await liveSession.video(toDemoFrame(orderedFrames[i]!, i));
      framesSent += 1;
    }

    if (!settled && !controller.signal.aborted) {
      const lastIndex = orderedFrames.length - 1;
      const lastFrame = toDemoFrame(orderedFrames[lastIndex]!, lastIndex);
      const finalPrompt = buildFinalPrompt(orderedFrames.length);
      finalPromptSent = true;
      if (liveSession.pairedInput) {
        await liveSession.video(lastFrame, finalPrompt);
        framesSent += 1;
      } else {
        await liveSession.video(lastFrame);
        framesSent += 1;
        if (!settled && !controller.signal.aborted) {
          liveSession.text(finalPrompt);
        }
      }
    }

    const draft = await donePromise;
    controller.signal.removeEventListener("abort", onAbort);
    return {
      draft,
      framesSent,
      model: GEMINI_LIVE_1_MODEL,
    };
  } catch (err) {
    if (err instanceof Error) {
      throw new Error(redactSecrets(err.message, secrets));
    }
    throw err;
  } finally {
    clearTimeout(timer);
    input.signal?.removeEventListener("abort", onParentAbort);
    try {
      liveSession?.close();
    } catch {
      // Ignore close errors.
    }
  }
}

/**
 * Formats a structured `DemonstrationDraft` into a reviewable skill synthesis blueprint
 * without executing, saving, or publishing any skill automatically.
 */
export function formatDemonstrationDraftBlueprint(
  draft: DemonstrationDraft,
  goal?: string,
): string {
  const lines = [
    `## 1. 演示学习目标`,
    goal?.trim() ? `${draft.title}（用户目标：${goal.trim()}）` : draft.title,
    "",
    "## 2. 结构化可复用步骤草稿（仅草稿，未执行/未保存/未发布）",
    ...draft.steps.map(
      (step, index) =>
        `${index + 1}. **${step.action}** — 目标：${step.target}；预期结果：${step.expected}`,
    ),
  ];
  return lines.join("\n");
}
