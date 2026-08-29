import { afterEach, describe, expect, it, vi } from "vitest";

import { CompanionClient, type NativePort } from "./client";

class Listener<T extends (...args: never[]) => void> {
  private readonly listeners = new Set<T>();

  addListener(listener: T): void {
    this.listeners.add(listener);
  }

  removeListener(listener: T): void {
    this.listeners.delete(listener);
  }

  emit(...args: Parameters<T>): void {
    for (const listener of this.listeners) listener(...args);
  }
}

function port() {
  const onMessage = new Listener<(message: unknown) => void>();
  const onDisconnect = new Listener<() => void>();
  const nativePort: NativePort = {
    postMessage: vi.fn(),
    disconnect: vi.fn(),
    onMessage,
    onDisconnect,
  };
  return { nativePort, onMessage, onDisconnect };
}

afterEach(() => vi.useRealTimers());

describe("CompanionClient", () => {
  it("discovers exact capability versions through health", async () => {
    const connection = port();
    const connect = vi.fn(() => connection.nativePort);
    const client = new CompanionClient(connect, 10_000, "com.example.companion");
    const pending = client.health();
    expect(connect).toHaveBeenCalledWith("com.example.companion");
    const request = vi.mocked(connection.nativePort.postMessage).mock.calls[0]?.[0];
    connection.onMessage.emit({
      version: 1,
      id: (request as { id: string }).id,
      ok: true,
      value: {
        protocolVersion: 1,
        hostVersion: "0.1.0",
        capabilities: { filesystem: 1, tts: 1, backup: 1 },
      },
    });

    await expect(pending).resolves.toEqual({
      protocolVersion: 1,
      hostVersion: "0.1.0",
      capabilities: { filesystem: 1, tts: 1, backup: 1 },
    });
  });

  it("reconnects when the configured Native Messaging host changes", () => {
    const first = port();
    const second = port();
    const connect = vi.fn((hostName?: string) =>
      hostName === "com.second" ? second.nativePort : first.nativePort,
    );
    const client = new CompanionClient(connect);

    client.connect();
    client.setHostName("com.second");
    client.connect();

    expect(first.nativePort.disconnect).toHaveBeenCalledOnce();
    expect(connect).toHaveBeenNthCalledWith(1, "com.web_assist.companion");
    expect(connect).toHaveBeenNthCalledWith(2, "com.second");
  });

  it("normalizes a missing host disconnect and rejects every pending request", async () => {
    const connection = port();
    const client = new CompanionClient(() => connection.nativePort);
    const first = client.health();
    const second = client.health();

    connection.onDisconnect.emit();

    await expect(first).rejects.toMatchObject({ code: "COMPANION_UNAVAILABLE" });
    await expect(second).rejects.toMatchObject({ code: "COMPANION_UNAVAILABLE" });
  });

  it("normalizes a synchronous native connection failure", async () => {
    const client = new CompanionClient(() => {
      throw new TypeError("chrome.runtime.connectNative is not a function");
    });

    await expect(client.health()).rejects.toMatchObject({
      code: "COMPANION_UNAVAILABLE",
      message: "Native Companion is unavailable",
    });
  });

  it("times out a connected native host that never responds", async () => {
    vi.useFakeTimers();
    const connection = port();
    const client = new CompanionClient(() => connection.nativePort, 1_000);

    const pending = expect(client.health()).rejects.toMatchObject({
      code: "COMPANION_UNAVAILABLE",
      message: "Native Companion request timed out",
    });
    await vi.advanceTimersByTimeAsync(1_000);

    await pending;
  });

  it("sends a request-scoped cancel when an active call is aborted", async () => {
    const connection = port();
    const client = new CompanionClient(() => connection.nativePort);
    const controller = new AbortController();
    const pending = client.call(
      "filesystem.read",
      { rootId: "workspace", path: "slow.txt" },
      {
        signal: controller.signal,
        timeoutMs: 60_000,
      },
    );
    const healthRequest = vi.mocked(connection.nativePort.postMessage).mock.calls[0]?.[0] as {
      id: string;
    };
    connection.onMessage.emit({
      version: 1,
      id: healthRequest.id,
      ok: true,
      value: {
        protocolVersion: 1,
        hostVersion: "0.1.0",
        capabilities: { filesystem: 1 },
      },
    });
    await vi.waitFor(() => expect(connection.nativePort.postMessage).toHaveBeenCalledTimes(2));
    const nativeRequest = vi.mocked(connection.nativePort.postMessage).mock.calls[1]?.[0] as {
      id: string;
    };

    controller.abort(new DOMException("stopped", "AbortError"));

    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(connection.nativePort.postMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({
        method: "cancel",
        params: { requestId: nativeRequest.id },
      }),
    );
  });

  it("disconnects an idle port explicitly", () => {
    const connection = port();
    const client = new CompanionClient(() => connection.nativePort);
    client.connect();

    client.disconnect();

    expect(connection.nativePort.disconnect).toHaveBeenCalledOnce();
  });

  it("reassembles a chunked response before resolving the request", async () => {
    const connection = port();
    const client = new CompanionClient(() => connection.nativePort);
    const pending = client.call<{ data: string }>("filesystem.read", {
      rootId: "workspace",
      path: "large.txt",
      encoding: "utf8",
    });
    const healthRequest = vi.mocked(connection.nativePort.postMessage).mock.calls[0]?.[0] as {
      id: string;
    };
    connection.onMessage.emit({
      version: 1,
      id: healthRequest.id,
      ok: true,
      value: {
        protocolVersion: 1,
        hostVersion: "0.1.0",
        capabilities: { filesystem: 1 },
      },
    });
    await vi.waitFor(() => expect(connection.nativePort.postMessage).toHaveBeenCalledTimes(2));
    const request = vi.mocked(connection.nativePort.postMessage).mock.calls[1]?.[0] as {
      id: string;
    };
    const payload = new TextEncoder().encode(
      JSON.stringify({ version: 1, id: request.id, ok: true, value: { data: "large" } }),
    );
    const split = Math.ceil(payload.byteLength / 2);
    connection.onMessage.emit({
      version: 1,
      id: request.id,
      kind: "chunk",
      index: 1,
      total: 2,
      data: bytesToBase64(payload.subarray(split)),
    });
    connection.onMessage.emit({
      version: 1,
      id: request.id,
      kind: "chunk",
      index: 0,
      total: 2,
      data: bytesToBase64(payload.subarray(0, split)),
    });

    await expect(pending).resolves.toEqual({ data: "large" });
  });

  it("rejects a method before dispatch when the host does not advertise its capability", async () => {
    const connection = port();
    const client = new CompanionClient(() => connection.nativePort);
    const pending = client.call("filesystem.read", {
      rootId: "workspace",
      path: "notes.txt",
      encoding: "utf8",
    });
    const healthRequest = vi.mocked(connection.nativePort.postMessage).mock.calls[0]?.[0] as {
      id: string;
    };
    connection.onMessage.emit({
      version: 1,
      id: healthRequest.id,
      ok: true,
      value: { protocolVersion: 1, hostVersion: "0.1.0", capabilities: {} },
    });

    await expect(pending).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(connection.nativePort.postMessage).toHaveBeenCalledOnce();
  });
});

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}
