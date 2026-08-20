import {
  type CompanionHealth,
  CompanionHealthSchema,
  createId,
  domainError,
  NativeChunkSchema,
  type NativeRequest,
  NativeResponseSchema,
} from "@web-assist/contracts";

import { RpcClientError } from "../../platform/messaging/client";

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
}

interface PendingChunks {
  total: number;
  parts: Map<number, Uint8Array>;
}

const HOST_NAME = "com.web_assist.companion";

export class CompanionClient {
  private port: NativePort | undefined;
  private readonly pending = new Map<string, PendingRequest>();
  private readonly chunks = new Map<string, PendingChunks>();

  constructor(private readonly connectPort: () => NativePort = connectChromeNativePort) {}

  connect(): void {
    if (this.port) return;
    const port = this.connectPort();
    port.onMessage.addListener(this.handleMessage);
    port.onDisconnect.addListener(this.handleDisconnect);
    this.port = port;
  }

  disconnect(): void {
    const port = this.port;
    if (!port) return;
    port.onMessage.removeListener(this.handleMessage);
    port.onDisconnect.removeListener(this.handleDisconnect);
    this.port = undefined;
    port.disconnect();
    this.rejectPending("Native Companion disconnected");
  }

  async health(): Promise<CompanionHealth> {
    return CompanionHealthSchema.parse(await this.call("health", {}));
  }

  call<T = unknown>(method: string, params: unknown): Promise<T> {
    try {
      this.connect();
    } catch {
      return Promise.reject(
        new RpcClientError(
          domainError("COMPANION_UNAVAILABLE", "Native Companion is unavailable", true),
        ),
      );
    }
    const request: NativeRequest = {
      version: 1,
      id: createId("request"),
      method,
      params,
    };
    return new Promise<T>((resolve, reject) => {
      this.pending.set(request.id, {
        resolve: (value) => resolve(value as T),
        reject,
      });
      try {
        this.port?.postMessage(request);
      } catch {
        this.pending.delete(request.id);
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
    this.pending.delete(response.data.id);
    if (response.data.ok) pending.resolve(response.data.value);
    else pending.reject(new RpcClientError(response.data.error));
  };

  private readonly handleDisconnect = (): void => {
    const port = this.port;
    if (port) {
      port.onMessage.removeListener(this.handleMessage);
      port.onDisconnect.removeListener(this.handleDisconnect);
    }
    this.port = undefined;
    this.rejectPending("Native Companion is unavailable");
  };

  private rejectPending(message: string): void {
    const error = new RpcClientError(domainError("COMPANION_UNAVAILABLE", message, true));
    for (const pending of this.pending.values()) pending.reject(error);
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
    this.pending.delete(id);
    this.chunks.delete(id);
    pending.reject(new RpcClientError(domainError("INVALID_MESSAGE", message)));
  }
}

export function connectChromeNativePort(): NativePort {
  return chrome.runtime.connectNative(HOST_NAME);
}

function base64ToBytes(value: string): Uint8Array {
  const binary = atob(value);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}
