import { afterEach, describe, expect, it, vi } from "vitest";
import type { BackgroundMessageSender } from "../../platform/messaging/background-handler";
import type { ResearchCompletionResult } from "./completion";
import {
  registerTranslationStream,
  streamTranslation,
  TRANSLATION_STREAM_PORT,
} from "./translation-stream";

function event<T extends (...args: never[]) => unknown>() {
  const listeners = new Set<T>();
  return {
    addListener: (listener: T) => {
      listeners.add(listener);
    },
    removeListener: (listener: T) => {
      listeners.delete(listener);
    },
    emit: (...args: Parameters<T>) => {
      for (const listener of [...listeners]) listener(...args);
    },
    size: () => listeners.size,
  };
}
const input = {
  kind: "translate" as const,
  text: "selected",
  targetLanguage: "zh-CN",
  pageUrl: "https://example.test/article",
};
const explanationInput = {
  kind: "explain" as const,
  text: "selected term",
  pageUrl: "https://example.test/article",
};
function ports(
  sender: BackgroundMessageSender = {
    id: "extension",
    tab: { id: 7 },
    frameId: 0,
    documentId: crypto.randomUUID(),
    url: input.pageUrl,
  },
) {
  const clientMessages = event<(message: unknown) => void>(),
    serverMessages = event<(message: unknown) => void>(),
    clientDisconnect = event<() => void>(),
    serverDisconnect = event<() => void>();
  let closed = false;
  const disconnect = vi.fn(() => {
    if (closed) return;
    closed = true;
    clientDisconnect.emit();
    serverDisconnect.emit();
  });
  const client = {
    name: TRANSLATION_STREAM_PORT,
    onMessage: clientMessages,
    onDisconnect: clientDisconnect,
    postMessage: vi.fn((message: unknown) => serverMessages.emit(message)),
    disconnect,
  };
  const server = {
    name: TRANSLATION_STREAM_PORT,
    sender,
    onMessage: serverMessages,
    onDisconnect: serverDisconnect,
    postMessage: vi.fn((message: unknown) => clientMessages.emit(message)),
    disconnect,
  };
  return { client, server, clientMessages, serverMessages, disconnect };
}
afterEach(() => vi.useRealTimers());
describe("translation stream transport", () => {
  it("delivers incremental content before final results and releases listeners", async () => {
    vi.useFakeTimers();
    const p = ports();
    const gate = Promise.withResolvers<ResearchCompletionResult>();
    const content = vi.fn();
    const complete = vi.fn(
      async (_input: unknown, _signal: AbortSignal, progress: (text: string) => void) => {
        progress("译文：初始");
        return gate.promise;
      },
    );
    registerTranslationStream(p.server, "extension", complete, () => "failed");
    const pending = streamTranslation(input, content, () => p.client);
    // First chunk flushes immediately without waiting for the coalesce interval.
    await Promise.resolve();
    await Promise.resolve();
    expect(content).toHaveBeenCalledWith("译文：初始");
    expect(complete).toHaveBeenCalledOnce();
    gate.resolve({ text: "译文：完成", model: "fixture" });
    await expect(pending).resolves.toMatchObject({ text: "译文：完成" });
    expect(p.clientMessages.size()).toBe(0);
    expect(p.serverMessages.size()).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });
  it("authenticates the native top-level sender and rejects another origin", async () => {
    const complete = vi.fn(async () => ({ text: "result", model: "fixture" }));
    for (const sender of [
      { id: "other", tab: { id: 7 }, frameId: 0, documentId: "doc", url: input.pageUrl },
      { id: "extension", tab: { id: 7 }, frameId: 1, documentId: "doc", url: input.pageUrl },
      { id: "extension", tab: { id: 7 }, frameId: 0, url: input.pageUrl },
    ]) {
      const p = ports(sender);
      registerTranslationStream(p.server, "extension", complete, () => "failed");
      expect(p.disconnect).toHaveBeenCalledOnce();
    }
    const p = ports();
    registerTranslationStream(p.server, "extension", complete, () => "failed");
    await expect(
      streamTranslation(
        { ...input, pageUrl: "https://other.test/" },
        () => undefined,
        () => p.client,
      ),
    ).rejects.toThrow("不属于当前页面");
    expect(complete).not.toHaveBeenCalled();
  });
  it("fences unrelated responses and cancels model work on disconnect", async () => {
    const p = ports();
    let signal: AbortSignal | undefined;
    const gate = Promise.withResolvers<ResearchCompletionResult>();
    registerTranslationStream(
      p.server,
      "extension",
      async (_input, current) => {
        signal = current;
        return gate.promise;
      },
      () => "failed",
    );
    const pending = streamTranslation(
      input,
      () => undefined,
      () => p.client,
    );
    const rejected = expect(pending).rejects.toThrow("消息无效");
    await Promise.resolve();
    await Promise.resolve();
    p.clientMessages.emit({ id: crypto.randomUUID(), type: "content", text: "wrong request" });
    await rejected;
    expect(signal?.aborted).toBe(true);
    gate.resolve({ text: "late", model: "fixture" });
    await Promise.resolve();
    expect(p.server.postMessage).not.toHaveBeenCalled();
  });
  it("streams and aborts a hold-to-explain request when its cancel signal fires", async () => {
    const p = ports();
    const gate = Promise.withResolvers<ResearchCompletionResult>();
    let providerSignal: AbortSignal | undefined;
    const complete = vi.fn(async (request: unknown, signal: AbortSignal) => {
      expect(request).toMatchObject({ kind: "explain", text: "selected term" });
      providerSignal = signal;
      return gate.promise;
    });
    registerTranslationStream(p.server, "extension", complete, () => "failed");
    const controller = new AbortController();
    const pending = streamTranslation(
      explanationInput,
      () => undefined,
      () => p.client,
      controller.signal,
    );
    await Promise.resolve();
    await Promise.resolve();
    expect(complete).toHaveBeenCalledOnce();

    controller.abort(new DOMException("User cancelled", "AbortError"));
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(providerSignal?.aborted).toBe(true);
    gate.resolve({ text: "late explanation", model: "fixture", kind: "explanation" });
    await Promise.resolve();
    expect(p.server.postMessage).not.toHaveBeenCalled();
  });
  it("returns structured explanation results through the shared stream port", async () => {
    const p = ports();
    registerTranslationStream(
      p.server,
      "extension",
      async (request) => {
        expect(request).toMatchObject({ kind: "explain", text: "selected term" });
        return {
          text: "释义：结合上下文后的含义。",
          model: "fixture",
          kind: "explanation",
          explanation: "结合上下文后的含义。",
          sources: [{ title: "Reference", url: "https://docs.example.test/term" }],
        };
      },
      () => "failed",
    );

    await expect(
      streamTranslation(
        explanationInput,
        () => undefined,
        () => p.client,
      ),
    ).resolves.toMatchObject({
      kind: "explanation",
      explanation: "结合上下文后的含义。",
      sources: [{ title: "Reference", url: "https://docs.example.test/term" }],
    });
  });
  it("limits concurrent requests in a document and cancels all disconnected work", async () => {
    const sender = {
      id: "extension",
      tab: { id: 8 },
      frameId: 0,
      documentId: crypto.randomUUID(),
      url: input.pageUrl,
    };
    const signals: AbortSignal[] = [];
    const gates: Array<ReturnType<typeof Promise.withResolvers<ResearchCompletionResult>>> = [];
    const complete = vi.fn(async (_input: unknown, signal: AbortSignal) => {
      signals.push(signal);
      const gate = Promise.withResolvers<ResearchCompletionResult>();
      gates.push(gate);
      return gate.promise;
    });
    const pending: Promise<unknown>[] = [];
    const all: ReturnType<typeof ports>[] = [];
    for (let i = 0; i < 3; i++) {
      const p = ports(sender);
      all.push(p);
      registerTranslationStream(p.server, "extension", complete, () => "failed");
      pending.push(
        streamTranslation(
          input,
          () => undefined,
          () => p.client,
        ).catch(() => undefined),
      );
    }
    await Promise.resolve();
    await Promise.resolve();
    const extra = ports(sender);
    registerTranslationStream(extra.server, "extension", complete, () => "failed");
    await expect(
      streamTranslation(
        input,
        () => undefined,
        () => extra.client,
      ),
    ).rejects.toThrow("过于频繁");
    expect(complete).toHaveBeenCalledTimes(3);
    all.forEach((p) => {
      p.disconnect();
    });
    await Promise.all(pending);
    expect(signals.every((signal) => signal.aborted)).toBe(true);
    gates.forEach((gate) => {
      gate.resolve({ text: "late", model: "fixture" });
    });
  });
  it("aborts at the absolute deadline and ignores late results", async () => {
    vi.useFakeTimers();
    const p = ports();
    let signal: AbortSignal | undefined;
    const gate = Promise.withResolvers<ResearchCompletionResult>();
    registerTranslationStream(
      p.server,
      "extension",
      async (_input, current) => {
        signal = current;
        return gate.promise;
      },
      () => "failed",
    );
    const pending = streamTranslation(
      input,
      () => undefined,
      () => p.client,
    );
    const rejected = expect(pending).rejects.toThrow("超时");
    await vi.advanceTimersByTimeAsync(60_001);
    await rejected;
    expect(signal?.aborted).toBe(true);
    gate.resolve({ text: "late", model: "fixture" });
    await Promise.resolve();
    expect(vi.getTimerCount()).toBe(0);
  });
});
