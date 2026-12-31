import type { ServerSettings } from "@duoflow/contracts";
import { describe, expect, it, vi } from "vitest";

import {
  MIN_GZIP_REQUEST_BYTES,
  requireServerCapabilities,
  ServerClient,
  type ServerFetcher,
  type ServerFetchResponse,
  serverRequestHeaders,
} from "./client";
import {
  ServerCapabilityError,
  ServerHttpError,
  ServerToolRuntimeMetadataSchema,
  serverApiUrl,
} from "./types";

const settings = {
  url: "http://127.0.0.1:8787/remote/assist/",
  authMode: "basic" as const,
  username: "用户",
  password: "密 码",
  token: "",
};

function response(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("ServerClient", () => {
  it("uses authenticated GET for archive pages", async () => {
    const fetcher = vi.fn<ServerFetcher>().mockResolvedValue(response({ ok: true, snapshots: [] }));
    await new ServerClient({ fetch: fetcher }).getJson(settings, "/backups/snapshots?limit=10");
    expect(fetcher).toHaveBeenCalledWith(
      "http://127.0.0.1:8787/remote/assist/api/backups/snapshots?limit=10",
      expect.objectContaining({ method: "GET", credentials: "omit", redirect: "error" }),
    );
    expect(new Headers(fetcher.mock.calls[0]?.[1]?.headers).has("authorization")).toBe(true);
  });

  it("does not accept a late successful body after cancellation", async () => {
    const controller = new AbortController();
    const reason = new Error("Cancelled during response decoding");
    const value = response({ ok: true });
    vi.spyOn(value, "json").mockImplementation(async () => {
      controller.abort(reason);
      return { ok: true };
    });
    const fetcher = vi.fn<ServerFetcher>().mockResolvedValue(value);
    await expect(
      new ServerClient({ fetch: fetcher }).json(settings, "/config/dump", {}, controller.signal),
    ).rejects.toBe(reason);
  });

  it("discards an in-flight response after the configured Server identity changes", async () => {
    let current = settings;
    let releaseResponse!: (value: ServerFetchResponse) => void;
    let markRequestStarted!: () => void;
    const requestStarted = new Promise<void>((resolve) => {
      markRequestStarted = resolve;
    });
    const fetcher = vi.fn<ServerFetcher>(() => {
      markRequestStarted();
      return new Promise((resolve) => {
        releaseResponse = resolve;
      });
    });
    const identity = (value: ServerSettings) =>
      JSON.stringify([value.url, value.authMode, value.username, value.password, value.token]);
    const client = new ServerClient({
      fetch: fetcher,
      isCurrentSettings: (captured) => identity(captured) === identity(current),
    });
    const pending = client.json(settings, "/fs/read", { path: "notes.txt" });
    await requestStarted;
    current = { ...settings, url: "https://next-server.example" };
    const staleResponse = response({ ok: true, content: "from previous Server" });
    const readBody = vi.spyOn(staleResponse, "json");

    releaseResponse(staleResponse);

    await expect(pending).rejects.toThrow("Server connection changed; retry");
    expect(readBody).not.toHaveBeenCalled();
  });

  it("preserves an external abort that arrives while a timed-out response body is cancelled", async () => {
    vi.useFakeTimers();
    try {
      const controller = new AbortController();
      const reason = new DOMException("cancelled by user", "AbortError");
      let releaseCancel!: () => void;
      let markCancelStarted!: () => void;
      let requestSignal: AbortSignal | undefined;
      const cancelStarted = new Promise<void>((resolve) => {
        markCancelStarted = resolve;
      });
      const cancelPending = new Promise<void>((resolve) => {
        releaseCancel = resolve;
      });
      const value = {
        ok: true,
        status: 200,
        headers: new Headers(),
        body: {
          cancel: vi.fn(() => {
            markCancelStarted();
            return cancelPending;
          }),
        },
        json: vi.fn(
          () =>
            new Promise<unknown>((_resolve, reject) => {
              requestSignal?.addEventListener("abort", () => reject(requestSignal?.reason), {
                once: true,
              });
            }),
        ),
        arrayBuffer: async () => new ArrayBuffer(0),
      };
      const fetcher = vi.fn<ServerFetcher>(async (_input, init) => {
        requestSignal = init?.signal ?? undefined;
        return value;
      });
      const pending = new ServerClient({ fetch: fetcher, timeoutMs: 100 }).json(
        settings,
        "/fetch",
        { url: "https://example.test" },
        controller.signal,
      );
      const rejection = expect(pending).rejects.toBe(reason);

      await vi.advanceTimersByTimeAsync(100);
      await cancelStarted;
      controller.abort(reason);
      releaseCancel();

      await rejection;
    } finally {
      vi.useRealTimers();
    }
  });

  it("honors a per-request deadline without shortening subsequent requests", async () => {
    vi.useFakeTimers();
    try {
      const fetcher = vi.fn<ServerFetcher>(
        (_url, init) =>
          new Promise((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), {
              once: true,
            });
          }),
      );
      const client = new ServerClient({ fetch: fetcher, timeoutMs: 8_000 });
      const pending = client.json(settings, "/vps/exec", {}, undefined, { timeoutMs: 120_000 });
      const rejection = expect(pending).rejects.toThrow("Server 请求超时");
      await vi.advanceTimersByTimeAsync(8_000);
      expect(fetcher.mock.calls[0]?.[1]?.signal?.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(112_000);
      await rejection;
      const normal = client.json(settings, "/config/dump", {});
      const normalRejection = expect(normal).rejects.toThrow("Server 请求超时");
      await vi.advanceTimersByTimeAsync(8_000);
      await normalRejection;
    } finally {
      vi.useRealTimers();
    }
  });

  it("rejects unknown or out-of-range Server tool runtime metadata", () => {
    const valid = { risk: "PRIVILEGED_IO", outputTrust: "server", timeoutMs: 60_000 };
    expect(ServerToolRuntimeMetadataSchema.safeParse(valid).success).toBe(true);
    expect(ServerToolRuntimeMetadataSchema.safeParse({ ...valid, timeoutMs: 100 }).success).toBe(
      true,
    );
    expect(
      ServerToolRuntimeMetadataSchema.safeParse({ ...valid, timeoutMs: 300_000 }).success,
    ).toBe(true);
    expect(
      ServerToolRuntimeMetadataSchema.safeParse({
        risk: "CODE_EXEC",
        outputTrust: "web",
        timeoutMs: 120_000,
      }).success,
    ).toBe(true);
    expect(ServerToolRuntimeMetadataSchema.safeParse({ ...valid, risk: "ROOT" }).success).toBe(
      false,
    );
    expect(
      ServerToolRuntimeMetadataSchema.safeParse({ ...valid, outputTrust: "trusted" }).success,
    ).toBe(false);
    expect(ServerToolRuntimeMetadataSchema.safeParse({ ...valid, timeoutMs: 99 }).success).toBe(
      false,
    );
    expect(
      ServerToolRuntimeMetadataSchema.safeParse({ ...valid, timeoutMs: 300_001 }).success,
    ).toBe(false);
  });

  it("normalizes the configured base path and encodes Unicode Basic credentials", () => {
    expect(serverApiUrl(settings.url, "/health")).toBe(
      "http://127.0.0.1:8787/remote/assist/api/health",
    );
    const headers = serverRequestHeaders(settings);
    expect(headers.get("authorization")).toBe(
      `Basic ${Buffer.from("用户:密 码", "utf8").toString("base64")}`,
    );
  });

  it("probes health and loads the latest dynamic tool declarations", async () => {
    const fetcher = vi
      .fn<ServerFetcher>()
      .mockResolvedValueOnce(
        response({ ok: true, version: "0.5.0", capabilities: ["fetch", "config"] }),
      )
      .mockResolvedValueOnce(
        response({
          ok: true,
          tools: [
            {
              type: "function",
              xDuoFlow: {
                risk: "PRIVILEGED_IO",
                outputTrust: "server",
                timeoutMs: 60_000,
              },
              function: { name: "server_fetch", description: "fetch", parameters: {} },
            },
          ],
        }),
      );
    const connection = await new ServerClient({ fetch: fetcher }).probe({
      ...settings,
      authMode: "token",
      token: "secret",
      username: "",
      password: "",
    });
    expect(connection.health.version).toBe("0.5.0");
    expect(connection.tools).toHaveLength(1);
    const requestInit = fetcher.mock.calls[0]?.[1];
    expect(requestInit?.headers).toBeInstanceOf(Headers);
    if (!(requestInit?.headers instanceof Headers)) throw new Error("missing request headers");
    expect(requestInit.headers.get("authorization")).toBe("Bearer secret");
    expect(requestInit.redirect).toBe("error");
  });

  it("negotiates each tool independently and reports the unsupported shell safely", async () => {
    const fetcher = vi
      .fn<ServerFetcher>()
      .mockResolvedValueOnce(
        response({
          ok: true,
          version: "0.12.0",
          capabilities: ["fetch", "fetch_batch", "fs", "tts", "vps"],
        }),
      )
      .mockResolvedValueOnce(
        response({
          ok: true,
          tools: [
            {
              type: "function",
              xDuoFlow: { risk: "READ", outputTrust: "trusted-status", timeoutMs: 8_000 },
              function: { name: "server_info", description: "info", parameters: {} },
            },
            {
              type: "function",
              xDuoFlow: { risk: "PRIVILEGED_IO", outputTrust: "server", timeoutMs: 60_000 },
              function: { name: "server_fetch", description: "fetch", parameters: {} },
            },
            {
              type: "function",
              xDuoFlow: {
                risk: "PRIVILEGED_IO",
                outputTrust: "server",
                timeoutMs: 120_000,
              },
              function: { name: "server_fetch_batch", description: "batch", parameters: {} },
            },
            {
              type: "function",
              xDuoFlow: { risk: "PRIVILEGED_IO", outputTrust: "server", timeoutMs: 60_000 },
              function: { name: "server_fs_read", description: "read", parameters: {} },
            },
            {
              type: "function",
              xDuoFlow: {
                risk: "PERSISTENT_WRITE",
                outputTrust: "server",
                timeoutMs: 60_000,
              },
              function: { name: "server_fs_write", description: "write", parameters: {} },
            },
            {
              type: "function",
              xDuoFlow: {
                risk: "PAGE_REVERSIBLE",
                outputTrust: "trusted-status",
                timeoutMs: 30_000,
              },
              function: { name: "tts", description: "tts", parameters: {} },
            },
            {
              type: "function",
              xDuoFlow: { risk: "CODE_EXEC", outputTrust: "web", timeoutMs: 120_000 },
              function: { name: "server_shell", description: "do not expose", parameters: {} },
            },
          ],
        }),
      );

    const connection = await new ServerClient({ fetch: fetcher }).probe({
      ...settings,
      authMode: "token",
      token: "secret",
      username: "",
      password: "",
    });

    expect(connection.tools.map(({ function: tool }) => tool.name)).toEqual([
      "server_info",
      "server_fetch",
      "server_fetch_batch",
      "server_fs_read",
      "server_fs_write",
      "tts",
      "server_shell",
    ]);
    expect(connection.toolDiagnostics).toEqual([]);
  });

  it("keeps valid tools when one item has unsupported metadata and rejects duplicates", async () => {
    const fetcher = vi
      .fn<ServerFetcher>()
      .mockResolvedValueOnce(response({ ok: true, version: "0.12.0", capabilities: ["fetch"] }))
      .mockResolvedValueOnce(
        response({
          ok: true,
          tools: [
            {
              type: "function",
              xDuoFlow: { risk: "FUTURE_RISK", outputTrust: "server", timeoutMs: 60_000 },
              function: { name: "server_fs_read", description: "invalid metadata", parameters: {} },
            },
            {
              type: "function",
              xDuoFlow: { risk: "PRIVILEGED_IO", outputTrust: "server", timeoutMs: 60_000 },
              function: { name: "server_fetch", description: "first valid", parameters: {} },
            },
            {
              type: "function",
              xDuoFlow: { risk: "PRIVILEGED_IO", outputTrust: "server", timeoutMs: 60_000 },
              function: { name: "server_fetch", description: "duplicate", parameters: {} },
            },
            {
              type: "function",
              xDuoFlow: { risk: "READ", outputTrust: "trusted-status", timeoutMs: 8_000 },
              function: { name: "server_info", description: "info", parameters: {} },
            },
          ],
        }),
      );

    const connection = await new ServerClient({ fetch: fetcher }).probe(settings);

    expect(connection.tools.map(({ function: tool }) => tool.name)).toEqual([
      "server_fetch",
      "server_info",
    ]);
    expect(connection.toolDiagnostics).toEqual([
      { code: "unsupported_metadata", toolName: "server_fs_read" },
      { code: "duplicate_tool", toolName: "server_fetch" },
    ]);
  });

  it("fails closed on missing and valid-but-mismatched native runtime metadata", async () => {
    const fetcher = vi
      .fn<ServerFetcher>()
      .mockResolvedValueOnce(response({ ok: true, version: "0.12.0", capabilities: ["fetch"] }))
      .mockResolvedValueOnce(
        response({
          ok: true,
          tools: [
            {
              type: "function",
              xDuoFlow: { risk: "READ", outputTrust: "trusted-status", timeoutMs: 100 },
              function: { name: "server_info", description: "mismatched deadline", parameters: {} },
            },
            {
              type: "function",
              function: { name: "server_fetch", description: "missing metadata", parameters: {} },
            },
            {
              type: "function",
              xDuoFlow: { risk: "PRIVILEGED_IO", outputTrust: "server", timeoutMs: 60_000 },
              function: { name: "server_fetch", description: "valid", parameters: {} },
            },
          ],
        }),
      );

    const connection = await new ServerClient({ fetch: fetcher }).probe(settings);

    expect(connection.tools.map(({ function: tool }) => tool.name)).toEqual(["server_fetch"]);
    expect(connection.toolDiagnostics).toEqual([
      { code: "metadata_mismatch", toolName: "server_info" },
      { code: "invalid_tool", toolName: "server_fetch" },
    ]);
  });

  it("keeps health connected and exposes a controlled diagnostic when tool listing fails", async () => {
    const fetcher = vi
      .fn<ServerFetcher>()
      .mockResolvedValueOnce(response({ ok: true, version: "0.12.0", capabilities: [] }))
      .mockRejectedValueOnce(new Error("network details must not escape"));

    const connection = await new ServerClient({ fetch: fetcher }).probe(settings);

    expect(connection.health.version).toBe("0.12.0");
    expect(connection.tools).toEqual([]);
    expect(connection.toolDiagnostics).toEqual([{ code: "request_failed" }]);
  });

  it("surfaces authentication failure as a typed HTTP error", async () => {
    const fetcher = vi.fn<ServerFetcher>().mockResolvedValue(response({}, 401));
    await expect(new ServerClient({ fetch: fetcher }).health(settings)).rejects.toBeInstanceOf(
      ServerHttpError,
    );
    await expect(new ServerClient({ fetch: fetcher }).health(settings)).rejects.toMatchObject({
      status: 401,
    });
  });

  it("propagates an external abort through the Server request", async () => {
    const fetcher = vi.fn<ServerFetcher>(
      (_input, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), {
            once: true,
          });
        }),
    );
    const controller = new AbortController();
    const request = new ServerClient({ fetch: fetcher, timeoutMs: 50 }).json(
      settings,
      "/fetch",
      { url: "https://example.test" },
      controller.signal,
    );
    controller.abort(new DOMException("cancelled", "AbortError"));

    await expect(request).rejects.toMatchObject({ name: "AbortError", message: "cancelled" });
  });

  it("does not turn a custom cancellation reason into a connected probe", async () => {
    const controller = new AbortController();
    const reason = new Error("User switched server");
    const fetcher = vi.fn<ServerFetcher>(async (input) => {
      if (String(input).endsWith("/health")) {
        return response({ ok: true, version: "0.12.0" });
      }
      controller.abort(reason);
      throw reason;
    });
    await expect(
      new ServerClient({ fetch: fetcher }).probe(settings, controller.signal),
    ).rejects.toBe(reason);
  });

  it("allows overlapping probes for the same Server connection", async () => {
    const fetcher = vi.fn<ServerFetcher>(async (input) =>
      String(input).endsWith("/health")
        ? response({ ok: true, version: "0.12.0", capabilities: [] })
        : response({ ok: true, tools: [] }),
    );
    const client = new ServerClient({ fetch: fetcher });

    const [first, second] = await Promise.all([client.probe(settings), client.probe(settings)]);

    expect(first.generation).toBeGreaterThan(0);
    expect(second.generation).toBe(first.generation);
  });

  it("keeps the same Server connection generation after Worker reconstruction", async () => {
    const fetcher = vi.fn<ServerFetcher>(async (input) =>
      String(input).endsWith("/health")
        ? response({ ok: true, version: "0.12.0", capabilities: [] })
        : response({ ok: true, tools: [] }),
    );
    const client = new ServerClient({ fetch: fetcher });
    const original = await client.probe(settings);
    const changedSettings = { ...settings, token: "updated-token" };
    const changed = await client.probe(changedSettings);
    const restarted = await new ServerClient({ fetch: fetcher }).probe(changedSettings);

    expect(changed.generation).not.toBe(original.generation);
    expect(restarted.generation).toBe(changed.generation);
  });

  it("rejects an old probe after the configured Server connection changes", async () => {
    let releaseFirstHealth!: (value: ServerFetchResponse) => void;
    const firstHealth = new Promise<ServerFetchResponse>((resolve) => {
      releaseFirstHealth = resolve;
    });
    const fetcher = vi
      .fn<ServerFetcher>()
      .mockImplementationOnce(() => firstHealth)
      .mockResolvedValueOnce(response({ ok: true, version: "0.12.0", capabilities: [] }))
      .mockResolvedValueOnce(response({ ok: true, tools: [] }))
      .mockResolvedValueOnce(response({ ok: true, tools: [] }));
    const client = new ServerClient({ fetch: fetcher });

    const staleProbe = client.probe(settings);
    await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1));
    const currentProbe = client.probe({ ...settings, url: "https://next-server.example" });
    await expect(currentProbe).resolves.toMatchObject({ generation: expect.any(Number) });

    releaseFirstHealth(response({ ok: true, version: "0.12.0", capabilities: [] }));
    await expect(staleProbe).rejects.toThrow("Server connection changed; retry");
  });

  it("requires explicit negotiated capabilities", async () => {
    const client = new ServerClient({
      fetch: vi
        .fn<ServerFetcher>()
        .mockImplementation(async () =>
          response({ ok: true, version: "0.21.0", capabilities: ["archive_v5"] }),
        ),
    });
    await expect(
      requireServerCapabilities(client, settings, ["archive_v5"]),
    ).resolves.toBeUndefined();
    await expect(
      requireServerCapabilities(client, settings, ["agent_home_v1"]),
    ).rejects.toBeInstanceOf(ServerCapabilityError);
    await expect(
      requireServerCapabilities(client, settings, ["agent_home_v1"]),
    ).rejects.toMatchObject({
      code: "SERVER_CAPABILITY_UNAVAILABLE",
      missing: ["agent_home_v1"],
    });
  });

  it("gzip-compresses large JSON request bodies when compress: 'gzip' is requested", async () => {
    const fetcher = vi.fn<ServerFetcher>().mockResolvedValue(response({ ok: true }));
    const client = new ServerClient({ fetch: fetcher });
    const largePayload = {
      format: "duoflow-trajectory-report",
      repeated: "trajectory-diagnostic-entry ".repeat(400),
    };
    const rawJson = JSON.stringify(largePayload);
    expect(rawJson.length).toBeGreaterThanOrEqual(MIN_GZIP_REQUEST_BYTES);

    await client.json(settings, "/trajectories", largePayload, undefined, { compress: "gzip" });

    expect(fetcher).toHaveBeenCalledTimes(1);
    const init = fetcher.mock.calls[0]?.[1];
    const headers = new Headers(init?.headers);
    expect(headers.get("content-type")).toBe("application/json");
    expect(headers.get("content-encoding")).toBe("gzip");
    expect(init?.body).toBeInstanceOf(Uint8Array);
    const compressedBytes = init?.body as Uint8Array;
    expect(compressedBytes.byteLength).toBeLessThan(new TextEncoder().encode(rawJson).byteLength);

    const stream = new DecompressionStream("gzip");
    const writer = stream.writable.getWriter();
    const reader = stream.readable.getReader();
    const copy = new Uint8Array(compressedBytes.byteLength);
    copy.set(compressedBytes);
    const writePromise = writer.write(copy).then(() => writer.close());
    const chunks: Uint8Array[] = [];
    let total = 0;
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value) {
        chunks.push(value);
        total += value.byteLength;
      }
    }
    await writePromise;
    const merged = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    expect(JSON.parse(new TextDecoder().decode(merged))).toEqual(largePayload);
  });

  it("leaves small or non-compressed JSON request bodies uncompressed", async () => {
    const fetcher = vi.fn<ServerFetcher>().mockImplementation(async () => response({ ok: true }));
    const client = new ServerClient({ fetch: fetcher });

    await client.json(settings, "/trajectories", { tiny: true }, undefined, { compress: "gzip" });
    const smallInit = fetcher.mock.calls[0]?.[1];
    expect(new Headers(smallInit?.headers).get("content-encoding")).toBeNull();
    expect(typeof smallInit?.body).toBe("string");

    await client.json(settings, "/trajectories", {
      repeated: "plain-json ".repeat(600),
    });
    const defaultInit = fetcher.mock.calls[1]?.[1];
    expect(new Headers(defaultInit?.headers).get("content-encoding")).toBeNull();
    expect(typeof defaultInit?.body).toBe("string");
  });
});
