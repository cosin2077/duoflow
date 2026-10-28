import {
  type CompanionHealth,
  CompanionHealthSchema,
  createId,
  domainError,
  NativeChunkSchema,
  type NativeMethod,
  type NativeRequest,
  NativeRequestSchema,
  NativeResponseSchema,
  nativeCapabilityForMethod,
} from "@web-assist/contracts";
import { RpcClientError } from "../../platform/messaging/client";
import { onPortDisconnect } from "../../platform/messaging/port-disconnect";

interface Listener<T extends (...args: never[]) => void> {
  addListener(listener: T): void;
  removeListener(listener: T): void;
}

export interface NativePort {
  postMessage(message: unknown): void;
  disconnect(): void;
  onMessage: Listener<(message: unknown) => void>;
  onDisconnect: Listener<() => void>;
}

interface PendingRequest {
  resolve(value: unknown): void;
  reject(error: Error): void;
  timer: ReturnType<typeof setTimeout>;
  cleanup(): void;
}

interface PendingChunks {
  total: number;
  parts: Map<number, Uint8Array>;
}

const DEFAULT_HOST_NAME = "com.web_assist.companion";

export interface CompanionCallOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
}

export class CompanionClient {
  private port: NativePort | undefined;
  private disconnectListener: (() => void) | undefined;
  private healthPromise: Promise<CompanionHealth> | undefined;
  private hostName: string;
  private readonly pending = new Map<string, PendingRequest>();
  private readonly chunks = new Map<string, PendingChunks>();

  constructor(
    private readonly connectPort: (hostName?: string) => NativePort = connectChromeNativePort,
    private readonly requestTimeoutMs = 10_000,
    hostName = DEFAULT_HOST_NAME,
  ) {
    this.hostName = hostName;
  }

  setHostName(hostName: string): void {
    const next = hostName.trim();
    if (!next || next === this.hostName) return;
    this.disconnect();
    this.hostName = next;
  }

  connect(): void {
    if (this.port) return;
    const port = this.connectPort(this.hostName);
    port.onMessage.addListener(this.handleMessage);
    this.disconnectListener = onPortDisconnect(port, this.handleDisconnect);
    this.port = port;
  }

  disconnect(): void {
    const port = this.port;
    if (!port) return;
    port.onMessage.removeListener(this.handleMessage);
    if (this.disconnectListener) port.onDisconnect.removeListener(this.disconnectListener);
    this.disconnectListener = undefined;
    this.port = undefined;
    this.healthPromise = undefined;
    port.disconnect();
    this.rejectPending("Native Companion disconnected");
  }

  async health(): Promise<CompanionHealth> {
    this.healthPromise ??= this.send("health", {})
      .then((value) => CompanionHealthSchema.parse(value))
      .catch((error: unknown) => {
        this.healthPromise = undefined;
        throw error;
      });
    return this.healthPromise;
  }

  async call<T = unknown>(
    method: Exclude<NativeMethod, "cancel" | "health">,
    params: unknown,
    options: CompanionCallOptions = {},
  ): Promise<T> {
    const capability = nativeCapabilityForMethod(method);
    if (capability) {
      const health = await this.health();
      if (health.capabilities[capability] !== 1) {
        throw new RpcClientError(
          domainError("NOT_FOUND", `Native Companion capability is unavailable: ${capability}`),
        );
      }
    }
    options.signal?.throwIfAborted();
    return this.send<T>(method, params, options);
  }

  private send<T = unknown>(
    method: NativeMethod,
    params: unknown,
    options: CompanionCallOptions = {},
  ): Promise<T> {
    try {
      this.connect();
    } catch {
      return Promise.reject(
        new RpcClientError(
          domainError("COMPANION_UNAVAILABLE", "Native Companion is unavailable", true),
        ),
      );
    }
    const request: NativeRequest = NativeRequestSchema.parse({
      version: 1,
      id: createId("request"),
      method,
      params,
    });
    return new Promise<T>((resolve, reject) => {
      const timeoutMs = options.timeoutMs ?? this.requestTimeoutMs;
      const timer = setTimeout(() => this.timeoutRequest(request.id), timeoutMs);
      const abort = () => this.abortRequest(request.id, options.signal?.reason);
      this.pending.set(request.id, {
        resolve: (value) => resolve(value as T),
        reject,
        timer,
        cleanup: () => options.signal?.removeEventListener("abort", abort),
      });
      options.signal?.addEventListener("abort", abort, { once: true });
      try {
        this.port?.postMessage(request);
      } catch {
        clearTimeout(timer);
        this.pending.delete(request.id);
        options.signal?.removeEventListener("abort", abort);
        reject(
          new RpcClientError(
            domainError("COMPANION_UNAVAILABLE", "Native Companion is unavailable", true),
          ),
        );
      }
    });
  }

  private readonly handleMessage = (message: unknown): void => {
    const chunk = NativeChunkSchema.safeParse(message);
    if (chunk.success) {
      this.handleChunk(chunk.data);
      return;
    }
    const response = NativeResponseSchema.safeParse(message);
    if (!response.success) return;
    const pending = this.pending.get(response.data.id);
    if (!pending) return;
    clearTimeout(pending.timer);
    pending.cleanup();
    this.pending.delete(response.data.id);
    if (response.data.ok) pending.resolve(response.data.value);
    else pending.reject(new RpcClientError(response.data.error));
  };

  private readonly handleDisconnect = (): void => {
    const port = this.port;
    if (port) {
      port.onMessage.removeListener(this.handleMessage);
      if (this.disconnectListener) port.onDisconnect.removeListener(this.disconnectListener);
      this.disconnectListener = undefined;
    }
    this.port = undefined;
    this.healthPromise = undefined;
    this.rejectPending("Native Companion is unavailable");
  };

  private rejectPending(message: string): void {
    const error = new RpcClientError(domainError("COMPANION_UNAVAILABLE", message, true));
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.cleanup();
      pending.reject(error);
    }
    this.pending.clear();
    this.chunks.clear();
  }

  private handleChunk(chunk: ReturnType<typeof NativeChunkSchema.parse>): void {
    if (!this.pending.has(chunk.id)) return;
    const existing = this.chunks.get(chunk.id);
    if (existing && existing.total !== chunk.total) {
      this.rejectRequest(chunk.id, "Native Companion returned inconsistent chunks");
      return;
    }
    const assembly = existing ?? { total: chunk.total, parts: new Map<number, Uint8Array>() };
    try {
      assembly.parts.set(chunk.index, base64ToBytes(chunk.data));
    } catch {
      this.rejectRequest(chunk.id, "Native Companion returned an invalid chunk");
      return;
    }
    this.chunks.set(chunk.id, assembly);
    if (assembly.parts.size !== assembly.total) return;
    const ordered = Array.from({ length: assembly.total }, (_, index) => assembly.parts.get(index));
    if (ordered.some((part) => part === undefined)) return;
    this.chunks.delete(chunk.id);
    try {
      const length = ordered.reduce((total, part) => total + (part?.byteLength ?? 0), 0);
      const payload = new Uint8Array(length);
      let offset = 0;
      for (const part of ordered) {
        if (!part) return;
        payload.set(part, offset);
        offset += part.byteLength;
      }
      this.handleMessage(JSON.parse(new TextDecoder().decode(payload)) as unknown);
    } catch {
      this.rejectRequest(chunk.id, "Native Companion returned invalid chunked JSON");
    }
  }

  private rejectRequest(id: string, message: string): void {
    const pending = this.pending.get(id);
    if (!pending) return;
    clearTimeout(pending.timer);
    pending.cleanup();
    this.pending.delete(id);
    this.chunks.delete(id);
    pending.reject(new RpcClientError(domainError("INVALID_MESSAGE", message)));
  }

  private timeoutRequest(id: string): void {
    const pending = this.pending.get(id);
    if (!pending) return;
    this.pending.delete(id);
    this.chunks.delete(id);
    pending.cleanup();
    this.cancelNativeRequest(id);
    pending.reject(
      new RpcClientError(
        domainError("COMPANION_UNAVAILABLE", "Native Companion request timed out", true),
      ),
    );
  }

  private abortRequest(id: string, reason: unknown): void {
    const pending = this.pending.get(id);
    if (!pending) return;
    clearTimeout(pending.timer);
    pending.cleanup();
    this.pending.delete(id);
    this.chunks.delete(id);
    this.cancelNativeRequest(id);
    pending.reject(
      reason instanceof Error
        ? reason
        : new DOMException("Companion request aborted", "AbortError"),
    );
  }

  private cancelNativeRequest(requestId: string): void {
    if (!this.port) return;
    try {
      this.port.postMessage(
        NativeRequestSchema.parse({
          version: 1,
          id: createId("request"),
          method: "cancel",
          params: { requestId },
        }),
      );
    } catch {
      // The local request is already settled; a disconnected host has no remaining work to cancel.
    }
  }
}

export function connectChromeNativePort(hostName = DEFAULT_HOST_NAME): NativePort {
  return chrome.runtime.connectNative(hostName);
}

function base64ToBytes(value: string): Uint8Array {
  const binary = atob(value);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}
