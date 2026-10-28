import {
  MAX_PAGE_CONSOLE_BATCH_SIZE,
  MAX_PAGE_CONSOLE_TEXT_LENGTH,
  PAGE_CONSOLE_BATCH_DELAY_MS,
  PAGE_CONSOLE_CAPTURE_CHANNEL,
  PAGE_CONSOLE_CLEAR_CHANNEL,
  PAGE_CONSOLE_FLUSH_CHANNEL,
  WEB_ASSIST_CONSOLE_PREFIX,
} from "./page-console-channel";

type ConsoleLevel = "log" | "info" | "warn" | "error" | "debug";

const MAX_CONSOLE_ARGUMENT_LENGTH = 2_000;

function serializeConsoleArgument(value: unknown): string {
  if (typeof value === "string") return value.slice(0, MAX_CONSOLE_ARGUMENT_LENGTH);
  try {
    const serialized = JSON.stringify(value);
    return (serialized ?? String(value)).slice(0, MAX_CONSOLE_ARGUMENT_LENGTH);
  } catch {
    try {
      return String(value).slice(0, MAX_CONSOLE_ARGUMENT_LENGTH);
    } catch {
      return "[unserializable]";
    }
  }
}

function isWebAssistLog(args: unknown[]): boolean {
  try {
    return WEB_ASSIST_CONSOLE_PREFIX.test(String(args[0] ?? "").trim());
  } catch {
    return false;
  }
}

interface MainWorldTarget extends EventTarget {
  console: Console;
  postMessage(message: unknown, targetOrigin: string): void;
  setTimeout(handler: TimerHandler, timeout?: number): number;
  clearTimeout(handle: number): void;
}

interface CapturedConsoleEntry {
  sequence: number;
  level: ConsoleLevel;
  text: string;
  timestamp: number;
}

export interface InstalledPageConsoleCapture {
  (): void;
  clear(): void;
}

function isMessageFromTarget(source: MessageEventSource | null, target: MainWorldTarget): boolean {
  return source === (target as unknown as MessageEventSource);
}

export function installPageConsoleCapture(
  target: MainWorldTarget,
  options: { enabled?: boolean } = {},
): InstalledPageConsoleCapture {
  // Production uses CDP on demand. Keep the bridge available for clear/flush
  // barriers, without attributing the host's warnings to an extension frame.
  const levels: ConsoleLevel[] = options.enabled ? ["log", "info", "warn", "error", "debug"] : [];
  const queue: CapturedConsoleEntry[] = [];
  const history: CapturedConsoleEntry[] = [];
  let sequence = 0;
  const wrappedMethods = new Map<ConsoleLevel, Console[ConsoleLevel]>();
  const originalMethods = new Map<ConsoleLevel, Console[ConsoleLevel]>();
  let ready = false;
  let documentId: string | undefined;
  let timer: number | undefined;
  const clearQueue = () => {
    queue.length = 0;
    if (timer !== undefined) target.clearTimeout(timer);
    timer = undefined;
  };
  const clearHistory = () => {
    clearQueue();
    history.length = 0;
    sequence += 1;
  };
  const flush = () => {
    if (!ready || queue.length === 0) return;
    if (timer !== undefined) {
      target.clearTimeout(timer);
      timer = undefined;
    }
    const entries = queue.splice(0, MAX_PAGE_CONSOLE_BATCH_SIZE);
    try {
      target.postMessage(
        {
          channel: PAGE_CONSOLE_CAPTURE_CHANNEL,
          direction: "batch",
          documentId,
          entries,
        },
        "*",
      );
    } catch {
      queue.unshift(...entries);
    }
    if (queue.length > 0) schedule();
  };
  const schedule = () => {
    if (!ready || timer !== undefined || queue.length === 0) return;
    timer = target.setTimeout(flush, PAGE_CONSOLE_BATCH_DELAY_MS);
  };
  const onMessage = (event: Event) => {
    const messageEvent = event as MessageEvent<unknown>;
    const message = messageEvent.data;
    if (
      !isMessageFromTarget(messageEvent.source, target) ||
      !message ||
      typeof message !== "object"
    )
      return;
    const value = message as Record<string, unknown>;
    if (
      value.channel === PAGE_CONSOLE_CLEAR_CHANNEL &&
      value.direction === "clear" &&
      value.documentId === documentId &&
      typeof value.requestId === "string"
    ) {
      clearHistory();
      target.postMessage(
        {
          channel: PAGE_CONSOLE_CLEAR_CHANNEL,
          direction: "cleared",
          sequence,
          documentId,
          requestId: value.requestId,
        },
        "*",
      );
      return;
    }
    if (
      value.channel === PAGE_CONSOLE_FLUSH_CHANNEL &&
      value.direction === "flush" &&
      value.documentId === documentId &&
      typeof value.requestId === "string"
    ) {
      while (queue.length > 0) {
        const previousLength = queue.length;
        flush();
        if (queue.length >= previousLength) break;
      }
      target.postMessage(
        {
          channel: PAGE_CONSOLE_FLUSH_CHANNEL,
          direction: "flushed",
          snapshot: { sequence, entries: history.slice() },
          documentId,
          requestId: value.requestId,
        },
        "*",
      );
      return;
    }
    if (
      value.channel !== PAGE_CONSOLE_CAPTURE_CHANNEL ||
      value.direction !== "ready" ||
      typeof value.documentId !== "string" ||
      value.documentId.length === 0 ||
      value.documentId.length > 256
    ) {
      return;
    }
    documentId = value.documentId;
    ready = true;
    target.postMessage(
      {
        channel: PAGE_CONSOLE_CAPTURE_CHANNEL,
        direction: "ready-ack",
        documentId,
      },
      "*",
    );
    flush();
  };
  target.addEventListener("message", onMessage);

  for (const level of levels) {
    const original = target.console[level];
    if (typeof original !== "function") continue;
    originalMethods.set(level, original);
    const wrapped = function (this: Console, ...args: unknown[]) {
      if (!isWebAssistLog(args)) {
        try {
          const text = args
            .slice(0, 32)
            .map(serializeConsoleArgument)
            .join(" ")
            .slice(0, MAX_PAGE_CONSOLE_TEXT_LENGTH);
          sequence += 1;
          const entry = { sequence, level, text, timestamp: Date.now() };
          history.push(entry);
          if (history.length > 500) history.shift();
          queue.push(entry);
          if (queue.length > 500) queue.shift();
          schedule();
        } catch {
          // Diagnostic capture must not change page console behavior.
        }
      }
      return Reflect.apply(original, target.console, args);
    };
    try {
      target.console[level] = wrapped as (typeof target.console)[typeof level];
      wrappedMethods.set(level, wrapped as (typeof target.console)[typeof level]);
    } catch {
      // Frozen or host-provided console methods remain usable without capture.
    }
  }

  const dispose = (() => {
    target.removeEventListener("message", onMessage);
    clearQueue();
    history.length = 0;
    for (const [level, wrapped] of wrappedMethods) {
      if (target.console[level] === wrapped) {
        const original = originalMethods.get(level);
        if (original) target.console[level] = original;
      }
    }
  }) as InstalledPageConsoleCapture;
  dispose.clear = clearHistory;
  return dispose;
}
