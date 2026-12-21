import { ReadingAidSourceSchema } from "@duoflow/contracts";
import { z } from "zod";
import type { BackgroundMessageSender } from "../../platform/messaging/background-handler";
import { onPortDisconnect } from "../../platform/messaging/port-disconnect";
import type { RuntimePort } from "../../platform/messaging/ports";
import type { ClientRuntimePort } from "../../platform/messaging/streams";
import type { ResearchCompletionInput, ResearchCompletionResult } from "./completion";

export const TRANSLATION_STREAM_PORT = "duoflow.translation-stream";
type StreamableResearchCompletionInput = Exclude<ResearchCompletionInput, { kind: "ask" }>;
const ContextSchema = z
  .object({
    before: z.string().max(500).optional(),
    after: z.string().max(500).optional(),
    paragraph: z.string().max(3_000).optional(),
    title: z.string().max(500).optional(),
  })
  .strict();
const InputSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("translate"),
      text: z.string().trim().min(1).max(100_000),
      targetLanguage: z.string().trim().min(1).max(100),
      pageUrl: z.string().url(),
      context: ContextSchema.optional(),
      bypassCache: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("explain"),
      text: z.string().trim().min(1).max(100_000),
      targetLanguage: z.string().trim().min(1).max(100).optional(),
      pageUrl: z.string().url(),
      context: ContextSchema.optional(),
      bypassCache: z.boolean().optional(),
    })
    .strict(),
]);
const RequestSchema = z.object({ id: z.string().uuid(), input: InputSchema }).strict();
const ResultSchema = z
  .object({
    text: z.string().max(100_000),
    model: z.string().max(200),
    kind: z.enum(["translation", "explanation"]).optional(),
    translation: z.string().max(8_000).optional(),
    explanation: z.string().max(12_000).optional(),
    sources: z.array(ReadingAidSourceSchema).max(5).optional(),
  })
  .strict();
const EventSchema = z.discriminatedUnion("type", [
  z
    .object({ id: z.string().uuid(), type: z.literal("content"), text: z.string().max(100_000) })
    .strict(),
  z.object({ id: z.string().uuid(), type: z.literal("result"), result: ResultSchema }).strict(),
  z
    .object({ id: z.string().uuid(), type: z.literal("error"), message: z.string().max(1000) })
    .strict(),
]);
export interface TranslationPort extends RuntimePort {
  sender?: BackgroundMessageSender;
  disconnect(): void;
}
const rates = new Map<string, { start: number; count: number; active: number }>();

export function streamTranslation(
  input: StreamableResearchCompletionInput,
  onContent: (text: string) => void,
  connect: () => ClientRuntimePort = () =>
    chrome.runtime.connect({ name: TRANSLATION_STREAM_PORT }),
  signal?: AbortSignal,
): Promise<ResearchCompletionResult> {
  const request = RequestSchema.parse({ id: crypto.randomUUID(), input });
  return new Promise((resolve, reject) => {
    const port = connect();
    let settled = false;
    let abortListener: (() => void) | undefined;
    const timeout = setTimeout(() => finish(new Error("翻译请求超时")), 65_000);
    const finish = (error?: Error, result?: ResearchCompletionResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      if (abortListener) signal?.removeEventListener("abort", abortListener);
      port.onMessage.removeListener(message);
      port.onDisconnect.removeListener(disconnected);
      port.disconnect();
      if (error) reject(error);
      else if (result) resolve(result);
    };
    const message = (raw: unknown) => {
      if (settled) return;
      const event = EventSchema.safeParse(raw);
      if (!event.success || event.data.id !== request.id) {
        finish(new Error("翻译流消息无效"));
        return;
      }
      if (event.data.type === "result") {
        const result = event.data.result;
        finish(undefined, {
          text: result.text,
          model: result.model,
          ...(result.kind === undefined ? {} : { kind: result.kind }),
          ...(result.translation === undefined ? {} : { translation: result.translation }),
          ...(result.explanation === undefined ? {} : { explanation: result.explanation }),
          ...(result.sources === undefined ? {} : { sources: result.sources }),
        });
      } else if (event.data.type === "error") finish(new Error(event.data.message));
      else {
        try {
          onContent(event.data.text);
        } catch {
          finish(new Error("翻译预览更新失败"));
        }
      }
    };
    const disconnected = onPortDisconnect(port, () => {
      finish(new Error("翻译连接中断，请重试"));
    });
    abortListener = () =>
      finish(
        signal?.reason instanceof Error
          ? signal.reason
          : new DOMException("用户取消页面理解", "AbortError"),
      );
    signal?.addEventListener("abort", abortListener, { once: true });
    port.onMessage.addListener(message);
    if (signal?.aborted) {
      abortListener();
      return;
    }
    try {
      port.postMessage(request);
    } catch {
      finish(new Error("无法启动翻译"));
    }
  });
}

export function registerTranslationStream(
  port: TranslationPort,
  extensionId: string,
  complete: (
    input: StreamableResearchCompletionInput,
    signal: AbortSignal,
    onContent: (text: string) => void,
  ) => Promise<ResearchCompletionResult>,
  safeError: (error: unknown) => string,
): void {
  // Chrome owns sender identity; request data cannot choose a tab or document.
  const sender = port.sender;
  if (
    sender?.id !== extensionId ||
    sender.tab?.id === undefined ||
    sender.frameId !== 0 ||
    !sender.documentId ||
    !sender.url ||
    !/^https?:/u.test(sender.url)
  ) {
    port.disconnect();
    return;
  }
  const origin = new URL(sender.url).origin;
  const key = `${sender.tab.id}:${sender.documentId}`;
  let connected = true;
  let started = false;
  let sentFirstChunk = false;
  let frame: ReturnType<typeof setTimeout> | undefined;
  let latest = "";
  let deadline: ReturnType<typeof setTimeout> | undefined;
  let rate: { start: number; count: number; active: number } | undefined;
  const abort = new AbortController();
  const idle = setTimeout(() => {
    cleanup();
    port.disconnect();
  }, 10_000);
  const cleanup = onPortDisconnect(port, () => {
    if (!connected) return;
    connected = false;
    clearTimeout(idle);
    if (frame) clearTimeout(frame);
    if (deadline) clearTimeout(deadline);
    if (rate) rate.active = Math.max(0, rate.active - 1);
    port.onMessage.removeListener(message);
    port.onDisconnect.removeListener(cleanup);
    abort.abort();
  });
  const post = (value: unknown) => {
    if (connected) {
      try {
        port.postMessage(value);
      } catch {
        cleanup();
      }
    }
  };
  const message = (raw: unknown) => {
    if (started || !connected) return;
    started = true;
    clearTimeout(idle);
    const parsed = RequestSchema.safeParse(raw);
    if (!parsed.success) {
      cleanup();
      port.disconnect();
      return;
    }
    const { id, input } = parsed.data;
    if (new URL(input.pageUrl).origin !== origin) {
      post({ id, type: "error", message: "翻译请求不属于当前页面" });
      cleanup();
      return;
    }
    const now = Date.now();
    for (const [entry, value] of rates)
      if (!value.active && now - value.start >= 60_000) rates.delete(entry);
    const existing = rates.get(key);
    if (
      (existing &&
        (existing.active >= 3 || (now - existing.start < 60_000 && existing.count >= 12))) ||
      (!existing && rates.size >= 200)
    ) {
      post({ id, type: "error", message: "翻译请求过于频繁，请稍后重试" });
      cleanup();
      return;
    }
    rate = existing ?? { start: now, count: 0, active: 0 };
    if (now - rate.start >= 60_000) {
      rate.start = now;
      rate.count = 0;
    }
    rate.count++;
    rate.active++;
    rates.set(key, rate);
    deadline = setTimeout(() => {
      post({ id, type: "error", message: "翻译请求超时" });
      cleanup();
    }, 60_000);
    void Promise.resolve()
      .then(() =>
        complete(input, abort.signal, (text) => {
          if (!connected || abort.signal.aborted) return;
          // Bounded transport; flush the very first chunk immediately for zero extra TTFT, then
          // coalesce subsequent deltas every 32ms.
          if (text.length > 100_000) throw new Error("翻译流超过传输容量");
          latest = text;
          if (!sentFirstChunk) {
            sentFirstChunk = true;
            post({ id, type: "content", text: latest });
          } else if (!frame) {
            frame = setTimeout(() => {
              frame = undefined;
              post({ id, type: "content", text: latest });
            }, 32);
          }
        }),
      )
      .then((result) => {
        if (connected && !abort.signal.aborted) {
          if (frame) {
            clearTimeout(frame);
            frame = undefined;
            post({ id, type: "content", text: latest });
          }
          post({ id, type: "result", result: ResultSchema.parse(result) });
        }
      })
      .catch((error: unknown) =>
        post({ id, type: "error", message: safeError(error).slice(0, 1000) }),
      )
      .finally(cleanup);
  };
  port.onMessage.addListener(message);
}
