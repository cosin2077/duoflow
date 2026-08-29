import { describe, expect, it, vi } from "vitest";

import { ServerClient, type ServerFetcher, serverRequestHeaders } from "./client";
import { ServerHttpError, ServerToolRuntimeMetadataSchema, serverApiUrl } from "./types";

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
  it("rejects unknown or out-of-range Server tool runtime metadata", () => {
    const valid = { risk: "PRIVILEGED_IO", outputTrust: "server", timeoutMs: 60_000 };
    expect(ServerToolRuntimeMetadataSchema.safeParse(valid).success).toBe(true);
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
              xWebAssist: {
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
});
