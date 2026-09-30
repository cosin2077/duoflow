import { domainError } from "@web-assist/contracts";
import type { OffscreenLease } from "../../platform/offscreen/host";

interface ClipboardServiceDependencies {
  offscreenHost: { acquire(purpose: "clipboard"): Promise<OffscreenLease> };
  permissions: {
    contains(input: { permissions: string[] }): Promise<boolean>;
  };
  runtime: {
    getURL(path: string): string;
    sendMessage(message: {
      type: "web-assist.offscreen.clipboard.write";
      requestId: string;
      text: string;
    }): Promise<unknown>;
  };
}

export class OffscreenClipboardService {
  private tail: Promise<void> = Promise.resolve();

  constructor(private readonly dependencies: ClipboardServiceDependencies) {}

  writeText(text: string, signal?: AbortSignal): Promise<void> {
    const task = this.tail.then(() => this.performWrite(text, signal));
    this.tail = task.catch(() => undefined);
    return task;
  }

  private async performWrite(text: string, signal?: AbortSignal): Promise<void> {
    throwIfAborted(signal);
    if (!(await this.dependencies.permissions.contains({ permissions: ["clipboardWrite"] }))) {
      throw domainError("PERMISSION_DENIED", "Clipboard permission is disabled");
    }
    throwIfAborted(signal);

    const lease = await this.dependencies.offscreenHost.acquire("clipboard");
    try {
      const response = await withAbort(
        this.dependencies.runtime.sendMessage({
          type: "web-assist.offscreen.clipboard.write",
          requestId: crypto.randomUUID(),
          text,
        }),
        signal,
      );
      if (!isClipboardSuccess(response)) {
        throw new Error(clipboardFailureMessage(response));
      }
    } finally {
      await lease.release();
    }
  }
}

function isClipboardSuccess(value: unknown): value is { ok: true } {
  return typeof value === "object" && value !== null && "ok" in value && value.ok === true;
}

function clipboardFailureMessage(value: unknown): string {
  if (
    typeof value === "object" &&
    value !== null &&
    "error" in value &&
    typeof value.error === "string"
  ) {
    return value.error;
  }
  return "Offscreen clipboard write failed";
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw signal.reason ?? new DOMException("Aborted", "AbortError");
}

function withAbort<T>(operation: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (signal === undefined) return operation;
  throwIfAborted(signal);
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
    signal.addEventListener("abort", onAbort, { once: true });
    operation.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
  });
}
