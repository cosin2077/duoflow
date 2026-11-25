import {
  domainError,
  RpcRequestSchema,
  type RpcResponse,
  RpcResponseSchema,
} from "@duoflow/contracts";
import { z } from "zod";
import {
  MAX_PAGE_CONSOLE_BATCH_SIZE,
  MAX_PAGE_CONSOLE_TEXT_LENGTH,
  PAGE_CONSOLE_BATCH_DELAY_MS,
  PAGE_CONSOLE_CAPTURE_CHANNEL,
  PAGE_CONSOLE_CLEAR_CHANNEL,
  PAGE_CONSOLE_FLUSH_CHANNEL,
} from "../../../content/page-console-channel";

const PAGE_CONSOLE_RETRY_DELAY_MS = 1_000;
export const PAGE_CONSOLE_ACK_TIMEOUT_MS = 5_000;

export {
  MAX_PAGE_CONSOLE_BATCH_SIZE,
  PAGE_CONSOLE_BATCH_DELAY_MS,
  PAGE_CONSOLE_CAPTURE_CHANNEL,
  PAGE_CONSOLE_CLEAR_CHANNEL,
  PAGE_CONSOLE_FLUSH_CHANNEL,
} from "../../../content/page-console-channel";

export const PageConsoleCaptureEntrySchema = z
  .object({
    sequence: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    level: z.enum(["log", "info", "warn", "error", "debug"]),
    text: z.string().max(MAX_PAGE_CONSOLE_TEXT_LENGTH),
    timestamp: z.number().finite().nonnegative(),
  })
  .strict();

export const PageConsoleCaptureRequestSchema = z
  .object({
    documentId: z.string().min(1).max(256),
    entries: z.array(PageConsoleCaptureEntrySchema).min(1).max(MAX_PAGE_CONSOLE_BATCH_SIZE),
  })
  .strict();

export const PageConsoleCaptureSnapshotSchema = z
  .object({
    sequence: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    entries: z.array(PageConsoleCaptureEntrySchema).max(500),
  })
  .strict()
  .refine(
    ({ sequence, entries }) =>
      entries.every(
        (entry, index) =>
          entry.sequence <= sequence &&
          (index === 0 || entry.sequence > (entries[index - 1]?.sequence ?? 0)),
      ),
    "Console history must contain increasing sequences within its barrier",
  );

export const PageConsoleCaptureSnapshotRequestSchema = z
  .object({ documentId: z.string().min(1).max(256), snapshot: PageConsoleCaptureSnapshotSchema })
  .strict();

export type PageConsoleCaptureSnapshot = z.infer<typeof PageConsoleCaptureSnapshotSchema>;

export const PageConsoleCaptureReadyRequestSchema = z
  .object({ documentId: z.string().min(1).max(256) })
  .strict();

export type PageConsoleCaptureEntry = z.infer<typeof PageConsoleCaptureEntrySchema>;

export function assertPageConsoleCommandAck(response: unknown, command: "clear" | "flush"): void {
  const field = command === "clear" ? "cleared" : "flushed";
  if (
    typeof response !== "object" ||
    response === null ||
    !(field in response) ||
    Reflect.get(response, field) !== true
  ) {
    throw new Error(`页面控制台${command === "clear" ? "清空" : "读取"}屏障未确认`);
  }
}

export async function executePageConsoleCommand(
  tabId: number,
  command: "clear" | "flush",
  dependencies: {
    getDocument(tabId: number): PageConsoleDocumentBinding | undefined;
    isCurrentDocument(tabId: number, document: PageConsoleDocumentBinding): Promise<boolean>;
    send(
      tabId: number,
      command: "clear" | "flush",
      document: PageConsoleDocumentBinding,
    ): Promise<unknown>;
    clear(tabId: number, sequence?: number): void;
  },
): Promise<void> {
  const binding = dependencies.getDocument(tabId);
  if (!binding) throw domainError("STALE_TARGET", "页面文档尚未注册，无法操作控制台缓冲区");
  const document = { ...binding };
  const assertCurrent = async () => {
    if (!(await dependencies.isCurrentDocument(tabId, document)))
      throw domainError("STALE_TARGET", "页面物理文档在控制台操作期间切换");
    const current = dependencies.getDocument(tabId);
    if (
      current?.documentId !== document.documentId ||
      current.chromeDocumentId !== document.chromeDocumentId
    )
      throw domainError("STALE_TARGET", "页面文档在控制台操作期间切换");
  };
  await assertCurrent();
  if (command === "clear") dependencies.clear(tabId);
  const response = await dependencies.send(tabId, command, document);
  await assertCurrent();
  assertPageConsoleCommandAck(response, command);
  if (command === "clear") {
    const snapshot = PageConsoleCaptureSnapshotSchema.parse({
      entries: [],
      sequence:
        typeof response === "object" && response !== null && "sequence" in response
          ? response.sequence
          : undefined,
    });
    dependencies.clear(tabId, snapshot.sequence);
  }
}

interface AckWaiter {
  resolve(value: unknown): void;
  reject(error: Error): void;
  timer: number;
}

interface MessageTarget extends EventTarget {
  postMessage(message: unknown, targetOrigin: string): void;
  setTimeout(handler: TimerHandler, timeout?: number): number;
  clearTimeout(handle: number): void;
}

function isMessageFromTarget(source: MessageEventSource | null, target: MessageTarget): boolean {
  return source === (target as unknown as MessageEventSource);
}

export function installPageConsoleCaptureBridge(
  target: MessageTarget,
  documentId: string,
  ensureReady: () => Promise<void>,
  send: (entries: PageConsoleCaptureEntry[]) => Promise<unknown>,
  onMainWorldReady: () => Promise<unknown> = async () => undefined,
): {
  flush(): Promise<PageConsoleCaptureSnapshot>;
  clearPending(): Promise<number>;
  dispose(): void;
} {
  const queue: PageConsoleCaptureEntry[] = [];
  let timer: number | undefined;
  let sending: Promise<void> | undefined;
  let disposed = false;
  let clearing = false;
  let mainWorldReady = false;
  let retryTimer: number | undefined;
  let readyTimer: number | undefined;
  let clearSequence = 0;
  let flushSequence = 0;
  const clearWaiters = new Map<string, AckWaiter>();
  const flushWaiters = new Map<string, AckWaiter>();
  const readyWaiters = new Set<() => void>();

  const waitForMainWorldAck = (
    channel: string,
    direction: "clear" | "flush",
    waiters: Map<string, AckWaiter>,
    requestId: string,
  ) =>
    new Promise<unknown>((resolve, reject) => {
      const timer = target.setTimeout(() => {
        waiters.delete(requestId);
        reject(new Error(`页面控制台${direction === "clear" ? "清空" : "读取"}屏障确认超时`));
      }, PAGE_CONSOLE_ACK_TIMEOUT_MS);
      waiters.set(requestId, { resolve, reject, timer });
      try {
        target.postMessage({ channel, direction, documentId, requestId }, "*");
      } catch (error) {
        target.clearTimeout(timer);
        waiters.delete(requestId);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });

  const waitForReady = () => {
    if (mainWorldReady || disposed) return Promise.resolve();
    return new Promise<void>((resolve) => {
      const finish = () => {
        target.clearTimeout(timeout);
        readyWaiters.delete(finish);
        resolve();
      };
      const timeout = target.setTimeout(finish, PAGE_CONSOLE_RETRY_DELAY_MS);
      readyWaiters.add(finish);
    });
  };

  const sendReady = () => {
    if (disposed) return;
    target.postMessage(
      { channel: PAGE_CONSOLE_CAPTURE_CHANNEL, direction: "ready", documentId },
      "*",
    );
  };

  const schedule = () => {
    if (disposed || clearing || timer !== undefined || sending !== undefined) return;
    timer = target.setTimeout(() => {
      timer = undefined;
      void flush();
    }, PAGE_CONSOLE_BATCH_DELAY_MS);
  };

  const flush = async () => {
    if (!mainWorldReady || clearing) return;
    if (timer !== undefined) {
      target.clearTimeout(timer);
      timer = undefined;
    }
    if (sending !== undefined) {
      await sending;
      if (queue.length > 0 && retryTimer === undefined) await flush();
      return;
    }
    if (queue.length === 0) return;
    const entries = queue.slice(0, MAX_PAGE_CONSOLE_BATCH_SIZE);
    const sentEntries = new Set(entries);
    const activeSend = send(entries)
      .then(() => {
        for (let index = queue.length - 1; index >= 0; index -= 1) {
          const entry = queue[index];
          if (entry !== undefined && sentEntries.has(entry)) queue.splice(index, 1);
        }
      })
      .catch(() => {
        if (!disposed && retryTimer === undefined) {
          retryTimer = target.setTimeout(() => {
            retryTimer = undefined;
            void flush().catch(() => undefined);
          }, PAGE_CONSOLE_RETRY_DELAY_MS);
        }
      })
      .finally(() => {
        sending = undefined;
      });
    sending = activeSend;
    await sending;
    if (queue.length > 0 && retryTimer === undefined) await flush();
  };

  const onMessage = (event: Event) => {
    const messageEvent = event as MessageEvent<unknown>;
    if (!isMessageFromTarget(messageEvent.source, target)) return;
    const message = messageEvent.data;
    if (!message || typeof message !== "object") return;
    const value = message as Record<string, unknown>;
    if (
      value.channel === PAGE_CONSOLE_CAPTURE_CHANNEL &&
      value.direction === "ready-ack" &&
      value.documentId === documentId
    ) {
      if (readyTimer !== undefined) target.clearTimeout(readyTimer);
      readyTimer = undefined;
      if (!mainWorldReady) {
        void onMainWorldReady()
          .then(() => {
            mainWorldReady = true;
            for (const resolve of [...readyWaiters]) resolve();
            void flush().catch(() => undefined);
          })
          .catch(() => announceReady());
      }
      return;
    }
    if (
      value.channel === PAGE_CONSOLE_CLEAR_CHANNEL &&
      value.direction === "cleared" &&
      value.documentId === documentId &&
      typeof value.requestId === "string"
    ) {
      const pending = clearWaiters.get(value.requestId);
      if (pending) {
        target.clearTimeout(pending.timer);
        clearWaiters.delete(value.requestId);
        pending.resolve(value.sequence);
      }
      return;
    }
    if (
      value.channel === PAGE_CONSOLE_FLUSH_CHANNEL &&
      value.direction === "flushed" &&
      value.documentId === documentId &&
      typeof value.requestId === "string"
    ) {
      const pending = flushWaiters.get(value.requestId);
      if (pending) {
        target.clearTimeout(pending.timer);
        flushWaiters.delete(value.requestId);
        pending.resolve(value.snapshot);
      }
      return;
    }
    if (value.channel !== PAGE_CONSOLE_CAPTURE_CHANNEL || value.direction !== "batch") return;
    if (value.documentId !== documentId || !Array.isArray(value.entries)) return;
    for (const candidate of value.entries.slice(0, MAX_PAGE_CONSOLE_BATCH_SIZE)) {
      const entry = PageConsoleCaptureEntrySchema.safeParse(candidate);
      if (!entry.success) continue;
      queue.push(entry.data);
      if (queue.length > 500) queue.shift();
    }
    if (queue.length >= MAX_PAGE_CONSOLE_BATCH_SIZE && !clearing)
      void flush().catch(() => undefined);
    else schedule();
  };

  target.addEventListener("message", onMessage);
  let readyAttempts = 0;
  const MAX_READY_ATTEMPTS = 12;
  const announceReady = () => {
    if (disposed || mainWorldReady || readyAttempts >= MAX_READY_ATTEMPTS) return;
    readyAttempts += 1;
    const retryDelay =
      readyAttempts <= 5
        ? PAGE_CONSOLE_RETRY_DELAY_MS
        : Math.min(PAGE_CONSOLE_RETRY_DELAY_MS * 2 ** (readyAttempts - 5), 15_000);
    void ensureReady()
      .then(() => {
        if (disposed || mainWorldReady) return;
        if (readyAttempts < MAX_READY_ATTEMPTS) {
          readyTimer = target.setTimeout(() => {
            readyTimer = undefined;
            announceReady();
          }, retryDelay);
        }
        sendReady();
      })
      .catch(() => {
        if (
          disposed ||
          mainWorldReady ||
          readyTimer !== undefined ||
          readyAttempts >= MAX_READY_ATTEMPTS
        )
          return;
        readyTimer = target.setTimeout(() => {
          readyTimer = undefined;
          announceReady();
        }, retryDelay);
      });
  };
  announceReady();
  return {
    async flush() {
      if (disposed) throw new Error("页面控制台采集桥已释放");
      await waitForReady();
      if (!mainWorldReady || disposed) throw new Error("页面控制台采集尚未就绪");
      flushSequence += 1;
      const requestId = `${documentId}:${flushSequence}`;
      const snapshot = PageConsoleCaptureSnapshotSchema.parse(
        await waitForMainWorldAck(PAGE_CONSOLE_FLUSH_CHANNEL, "flush", flushWaiters, requestId),
      );
      await flush();
      if (queue.length > 0) throw new Error("页面控制台缓冲区未能刷新");
      return snapshot;
    },
    async clearPending() {
      if (disposed) throw new Error("页面控制台采集桥已释放");
      await waitForReady();
      if (!mainWorldReady || disposed) throw new Error("页面控制台采集尚未就绪");
      clearing = true;
      try {
        queue.length = 0;
        if (timer !== undefined) target.clearTimeout(timer);
        if (retryTimer !== undefined) target.clearTimeout(retryTimer);
        timer = undefined;
        retryTimer = undefined;
        if (sending !== undefined) await sending;
        if (retryTimer !== undefined) target.clearTimeout(retryTimer);
        retryTimer = undefined;
        queue.length = 0;
        clearSequence += 1;
        const requestId = `${documentId}:${clearSequence}`;
        return z
          .number()
          .int()
          .nonnegative()
          .max(Number.MAX_SAFE_INTEGER)
          .parse(
            await waitForMainWorldAck(PAGE_CONSOLE_CLEAR_CHANNEL, "clear", clearWaiters, requestId),
          );
      } finally {
        clearing = false;
        if (!disposed) {
          if (queue.length >= MAX_PAGE_CONSOLE_BATCH_SIZE) void flush().catch(() => undefined);
          else schedule();
        }
      }
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      target.removeEventListener("message", onMessage);
      if (timer !== undefined) target.clearTimeout(timer);
      if (retryTimer !== undefined) target.clearTimeout(retryTimer);
      if (readyTimer !== undefined) target.clearTimeout(readyTimer);
      const error = new Error("页面控制台采集桥已释放");
      for (const pending of clearWaiters.values()) {
        target.clearTimeout(pending.timer);
        pending.reject(error);
      }
      clearWaiters.clear();
      for (const pending of flushWaiters.values()) {
        target.clearTimeout(pending.timer);
        pending.reject(error);
      }
      flushWaiters.clear();
      for (const resolve of [...readyWaiters]) resolve();
      readyWaiters.clear();
    },
  };
}

export interface PageConsoleDocumentBinding {
  documentId: string;
  chromeDocumentId?: string;
  url: string;
}

export function createPageConsoleCaptureRoute(dependencies: {
  extensionId: string;
  getDocument(tabId: number, frameId: number): PageConsoleDocumentBinding | undefined;
  record(tabId: number, entries: PageConsoleCaptureEntry[]): void;
  replace(tabId: number, snapshot: PageConsoleCaptureSnapshot): void;
  ready(tabId: number): void;
}) {
  return (
    request: unknown,
    sender: {
      id?: string;
      documentId?: string;
      frameId?: number;
      tab?: { id?: number };
    },
    authoritativeChromeDocumentId: string | undefined,
  ): RpcResponse | undefined => {
    const parsedRequest = RpcRequestSchema.safeParse(request);
    if (
      !parsedRequest.success ||
      (parsedRequest.data.method !== "console.capture" &&
        parsedRequest.data.method !== "console.capture.ready" &&
        parsedRequest.data.method !== "console.capture.snapshot")
    ) {
      return undefined;
    }
    const isReadyRequest = parsedRequest.data.method === "console.capture.ready";
    const isSnapshotRequest = parsedRequest.data.method === "console.capture.snapshot";
    const params = isSnapshotRequest
      ? PageConsoleCaptureSnapshotRequestSchema.safeParse(parsedRequest.data.params)
      : isReadyRequest
        ? PageConsoleCaptureReadyRequestSchema.safeParse(parsedRequest.data.params)
        : PageConsoleCaptureRequestSchema.safeParse(parsedRequest.data.params);
    const tabId = sender.tab?.id;
    if (
      !params.success ||
      tabId === undefined ||
      sender.id !== dependencies.extensionId ||
      sender.frameId !== 0 ||
      sender.documentId === undefined
    ) {
      return {
        version: 1 as const,
        id: parsedRequest.data.id,
        ok: false as const,
        error: domainError("PERMISSION_DENIED", "控制台记录来源无效"),
      };
    }
    const binding = dependencies.getDocument(tabId, 0);
    let isHttpDocument = false;
    try {
      isHttpDocument = /^(?:https?|file):$/iu.test(new URL(binding?.url ?? "").protocol);
    } catch {
      isHttpDocument = false;
    }
    if (
      binding === undefined ||
      authoritativeChromeDocumentId !== sender.documentId ||
      binding.documentId !== params.data.documentId ||
      binding.chromeDocumentId !== sender.documentId ||
      !isHttpDocument
    ) {
      return {
        version: 1 as const,
        id: parsedRequest.data.id,
        ok: false as const,
        error: domainError("STALE_TARGET", "控制台记录文档已切换"),
      };
    }
    let accepted: number | undefined;
    // A bridge handshake alone does not mean console methods are wrapped.
    // Production leaves them untouched; keep CDP console-api entries enabled.
    if (isReadyRequest)
      return RpcResponseSchema.parse({
        version: 1,
        id: parsedRequest.data.id,
        ok: true,
        value: { ready: true },
      });
    if (isSnapshotRequest) {
      const { snapshot } = PageConsoleCaptureSnapshotRequestSchema.parse(params.data);
      dependencies.replace(tabId, snapshot);
      accepted = snapshot.entries.length;
    } else {
      const captureParams = PageConsoleCaptureRequestSchema.parse(params.data);
      accepted = captureParams.entries.length;
      dependencies.record(tabId, captureParams.entries);
    }
    const response = {
      version: 1,
      id: parsedRequest.data.id,
      ok: true,
      value: accepted === undefined ? { ready: true } : { accepted },
    };
    return RpcResponseSchema.parse(response);
  };
}
