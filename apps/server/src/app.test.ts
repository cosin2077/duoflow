import { mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { createWebAssistServer, type ServerDependencies } from "./app";
import type { ServerConfig } from "./config";
import { storagePaths } from "./storage";

const temporaryDirectories: string[] = [];
const servers: ReturnType<typeof createWebAssistServer>[] = [];

afterEach(async () => {
  await Promise.all(
    servers
      .splice(0)
      .map((server) => new Promise<void>((resolve) => server.close(() => resolve()))),
  );
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) => rm(directory, { recursive: true })),
  );
});

async function setup(dependencies: ServerDependencies = {}) {
  const root = await mkdtemp(path.join(tmpdir(), "web-assist-server-app-"));
  temporaryDirectories.push(root);
  const config: ServerConfig = {
    host: "127.0.0.1",
    port: 0,
    root,
    authFile: path.join(root, "wa_auth_users.env"),
    authUsers: [
      { username: "alice", password: "alice-pass", token: "alice-token" },
      { username: "bob", password: "bob-pass", token: "bob-token" },
    ],
  };
  const server = createWebAssistServer(config, dependencies);
  servers.push(server);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address() as AddressInfo;
  return { root, base: `http://127.0.0.1:${address.port}/remote/assist/api` };
}

function request(base: string, endpoint: string, token?: string, body?: unknown) {
  return fetch(`${base}${endpoint}`, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

function basicRequest(base: string, endpoint: string, username: string, password: string) {
  return fetch(`${base}${endpoint}`, {
    headers: {
      authorization: `Basic ${Buffer.from(`${username}:${password}`, "utf8").toString("base64")}`,
    },
  });
}

describe("Web Assist Server", () => {
  it("serves the complete non-Remote-Control 0.7 route matrix", async () => {
    const { base } = await setup({
      httpFetcher: {
        fetch: async ({ url }: { url: unknown }) => ({
          ok: true,
          url: String(url),
          status: 200,
          contentType: "text/plain",
          truncated: false,
          content: "ok",
        }),
        fetchBatch: async ({ urls }: { urls: unknown }) => ({
          ok: true,
          count: Array.isArray(urls) ? urls.length : 0,
          results: [],
        }),
      } as never,
      synthesizeSpeech: async () => Buffer.from("mp3"),
    });
    const routes: Array<{
      endpoint: string;
      body?: unknown;
      shape?: Record<string, unknown>;
      contentType?: string;
    }> = [
      { endpoint: "/health", shape: { ok: true, version: "0.7.0" } },
      { endpoint: "/tools", shape: { ok: true, tools: expect.any(Array) } },
      {
        endpoint: "/config/dump",
        body: { payload: { chatSettings: {}, siteData: {} } },
        shape: { ok: true },
      },
      { endpoint: "/config/load", body: {}, shape: { ok: true, found: true } },
      {
        endpoint: "/fetch",
        body: { url: "https://example.com" },
        shape: { ok: true },
      },
      {
        endpoint: "/fetch-batch",
        body: { urls: ["https://example.com"] },
        shape: { ok: true, count: 1 },
      },
      {
        endpoint: "/fs/write",
        body: { path: "matrix.txt", content: "matrix" },
        shape: { ok: true },
      },
      {
        endpoint: "/fs/read",
        body: { path: "matrix.txt" },
        shape: { ok: true, content: "matrix" },
      },
      {
        endpoint: "/state/dump",
        body: { origin: "https://example.com", payload: { annotations: [] } },
        shape: { ok: true },
      },
      {
        endpoint: "/state/load",
        body: { origin: "https://example.com" },
        shape: { ok: true, found: true },
      },
      {
        endpoint: "/conversations/dump",
        body: { origin: "https://example.com", conversations: {}, ts: "2026-08-28T00:00:00Z" },
        shape: { ok: true },
      },
      {
        endpoint: "/conversations/search",
        body: { origin: "https://example.com", query: "test" },
        shape: { ok: true, count: 0 },
      },
      {
        endpoint: "/conversations/get",
        body: { origin: "https://example.com", convId: "missing" },
        shape: { ok: true, found: false },
      },
      {
        endpoint: "/tts/edge",
        body: { text: "你好" },
        contentType: "audio/mpeg",
      },
    ];

    for (const route of routes) {
      const response = await request(base, route.endpoint, "alice-token", route.body);
      expect(response.status, route.endpoint).toBe(200);
      if (route.shape)
        await expect(response.json(), route.endpoint).resolves.toMatchObject(route.shape);
      if (route.contentType)
        expect(response.headers.get("content-type"), route.endpoint).toBe(route.contentType);
    }
  });

  it("marks successful and unauthorized JSON API responses as no-store", async () => {
    const { base } = await setup();
    const health = await request(base, "/health", "alice-token");
    const unauthorized = await request(base, "/health");

    expect(health.headers.get("cache-control")).toBe("no-store");
    expect(unauthorized.headers.get("cache-control")).toBe("no-store");
  });

  it("publishes strict runtime metadata for every dynamic tool", async () => {
    const { base } = await setup();
    const response = await request(base, "/tools", "alice-token");
    expect(response.status).toBe(200);
    const payload = (await response.json()) as {
      tools: Array<{ function: { name: string }; xWebAssist: unknown }>;
    };

    expect(
      Object.fromEntries(payload.tools.map((tool) => [tool.function.name, tool.xWebAssist])),
    ).toEqual({
      server_info: { risk: "READ", outputTrust: "trusted-status", timeoutMs: 8_000 },
      server_fetch: { risk: "PRIVILEGED_IO", outputTrust: "server", timeoutMs: 60_000 },
      server_fetch_batch: {
        risk: "PRIVILEGED_IO",
        outputTrust: "server",
        timeoutMs: 120_000,
      },
      server_fs_read: { risk: "PRIVILEGED_IO", outputTrust: "server", timeoutMs: 60_000 },
      server_fs_write: { risk: "PERSISTENT_WRITE", outputTrust: "server", timeoutMs: 60_000 },
      tts: { risk: "PAGE_REVERSIBLE", outputTrust: "trusted-status", timeoutMs: 30_000 },
    });
    expect(
      payload.tools.find((tool) => tool.function.name === "server_fs_write")?.function,
    ).toMatchObject({
      parameters: { required: ["path", "content"] },
    });
  });

  it("accepts Basic authentication and rejects an invalid password", async () => {
    const { base } = await setup();

    await expect(basicRequest(base, "/health", "alice", "alice-pass")).resolves.toMatchObject({
      status: 200,
    });
    await expect(basicRequest(base, "/health", "alice", "wrong-pass")).resolves.toMatchObject({
      status: 401,
    });
  });

  it("requires authentication and isolates config by authenticated user", async () => {
    const { root, base } = await setup();
    await expect(request(base, "/health")).resolves.toMatchObject({ status: 401 });

    const payload = {
      app: "web-assist",
      version: 3,
      ts: 10,
      chatSettings: {
        model: "alice-model",
        serverToken: "must-strip",
        searchApiKey: "must-strip-search-key",
        Authorization: "Bearer must-strip-authorization",
        accessToken: "must-strip-access-token",
        clientSecret: "must-strip-client-secret",
        providerProfiles: {
          profiles: [
            {
              id: "primary",
              name: "Primary",
              kind: "openai-compatible",
              baseUrl: "https://provider.example/v1",
              model: "agent-model",
              apiKey: "must-strip-provider-key",
              customHeaders: { Authorization: "Bearer must-strip-header" },
            },
          ],
          activeProfileId: "primary",
        },
      },
      siteData: {
        "example.com": {
          memory: "alice-only",
          refreshToken: "must-strip-refresh-token",
        },
      },
    };
    const dumped = await request(base, "/config/dump", "alice-token", { payload });
    expect(dumped.status).toBe(200);
    expect(await (await request(base, "/config/load", "bob-token", {})).json()).toMatchObject({
      ok: true,
      found: false,
    });
    const loaded = (await (await request(base, "/config/load", "alice-token", {})).json()) as {
      payload: { chatSettings: Record<string, unknown>; siteData: unknown };
    };
    expect(loaded.payload.chatSettings).toEqual({
      model: "alice-model",
      providerProfiles: {
        profiles: [
          {
            id: "primary",
            name: "Primary",
            kind: "openai-compatible",
            baseUrl: "https://provider.example/v1",
            model: "agent-model",
          },
        ],
        activeProfileId: "primary",
      },
    });
    expect(loaded.payload.siteData).toEqual({
      "example.com": { memory: "alice-only" },
    });

    const aliceFile = storagePaths(root, "alice").configFile;
    expect(JSON.parse(await readFile(aliceFile, "utf8"))).toMatchObject({
      chatSettings: { model: "alice-model" },
    });
    expect(await readFile(aliceFile, "utf8")).not.toContain("must-strip");
  });

  it("confines filesystem tools to the authenticated user root and writes private files", async () => {
    const { root, base } = await setup();
    expect(
      (
        await request(base, "/fs/write", "alice-token", {
          path: "../escape.txt",
          content: "x",
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await request(base, "/fs/write", "alice-token", {
          path: "notes/a.txt",
          content: "hello",
        })
      ).status,
    ).toBe(200);
    const storedFile = path.join(storagePaths(root, "alice").base, "notes", "a.txt");
    expect(await readFile(storedFile, "utf8")).toBe("hello");
    expect((await stat(storedFile)).mode & 0o777).toBe(0o600);
    await expect(
      request(base, "/fs/read", "bob-token", { path: "notes/a.txt" }),
    ).resolves.toMatchObject({ status: 404 });
  });

  it("rejects the authentication file as a sensitive Server file", async () => {
    const { root, base } = await setup();
    const authFile = path.join(root, "wa_auth_users.env");
    await writeFile(authFile, "alice|alice-pass|alice-token\n", { mode: 0o600 });

    for (const [endpoint, body] of [
      ["/fs/read", { path: authFile }],
      ["/fs/write", { path: authFile, content: "replaced" }],
    ] as const) {
      const response = await request(base, endpoint, "alice-token", body);
      expect(response.status).toBe(403);
      await expect(response.json()).resolves.toMatchObject({
        ok: false,
        error: expect.stringMatching(/敏感文件/u),
      });
    }
  });

  it("rejects localhost, loopback, and link-local fetch targets at the API boundary", async () => {
    const { base } = await setup();

    for (const target of [
      "http://localhost:8787/private",
      "http://127.0.0.1/private",
      "http://169.254.169.254/latest/meta-data/",
    ]) {
      const response = await request(base, "/fetch", "alice-token", { url: target });
      expect(response.status, target).toBe(400);
      await expect(response.json(), target).resolves.toMatchObject({
        ok: false,
        error: expect.stringMatching(/禁止访问本机、私网或保留地址/u),
      });
    }
  });

  it("does not emit file bodies or configuration secrets to process logs", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const { base } = await setup();
      const fileSecret = "file-secret-value-7f2a";
      const modelSecret = "model-secret-value-91cc";
      expect(
        (
          await request(base, "/fs/write", "alice-token", {
            path: "notes.txt",
            content: fileSecret,
          })
        ).status,
      ).toBe(200);
      expect(
        (
          await request(base, "/config/dump", "alice-token", {
            payload: { chatSettings: { apiKey: modelSecret }, siteData: {} },
          })
        ).status,
      ).toBe(200);

      const output = [...log.mock.calls, ...error.mock.calls].flat().join(" ");
      expect(output).not.toContain(fileSecret);
      expect(output).not.toContain(modelSecret);
    } finally {
      log.mockRestore();
      error.mockRestore();
    }
  });

  it("bounds file reads and rejects symlink escapes for reads and writes", async () => {
    const { root, base } = await setup();
    const aliceRoot = storagePaths(root, "alice").base;
    await mkdir(aliceRoot, { recursive: true });
    const largeFile = path.join(aliceRoot, "large.txt");
    await writeFile(largeFile, Buffer.alloc(500 * 1024 + 32, "a"));

    const read = await request(base, "/fs/read", "alice-token", { path: "large.txt" });
    expect(read.status).toBe(200);
    await expect(read.json()).resolves.toMatchObject({
      ok: true,
      size: 500 * 1024 + 32,
      truncated: true,
      content: "a".repeat(500 * 1024),
    });

    const outside = await mkdtemp(path.join(tmpdir(), "web-assist-server-outside-"));
    temporaryDirectories.push(outside);
    await writeFile(path.join(outside, "secret.txt"), "outside");
    await symlink(outside, path.join(aliceRoot, "outside-link"));

    expect(
      (await request(base, "/fs/read", "alice-token", { path: "outside-link/secret.txt" })).status,
    ).toBe(400);
    expect(
      (
        await request(base, "/fs/write", "alice-token", {
          path: "outside-link/written.txt",
          content: "outside",
        })
      ).status,
    ).toBe(400);

    const danglingTarget = path.join(outside, "not-created.txt");
    await symlink(danglingTarget, path.join(aliceRoot, "dangling-link.txt"));
    expect(
      (
        await request(base, "/fs/write", "alice-token", {
          path: "dangling-link.txt",
          content: "outside",
        })
      ).status,
    ).toBe(400);
    await expect(readFile(danglingTarget, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("maps schema-invalid API input to a client error", async () => {
    const { base } = await setup();

    const response = await request(base, "/fetch", "alice-token", {
      url: "not-a-url",
      max_bytes: -1,
    });

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({ ok: false });
  });

  it("redacts unknown internal errors from HTTP responses", async () => {
    const secret = "admin-token-at-/private/server/root";
    const { base } = await setup({
      httpFetcher: {
        fetch: async () => {
          throw new Error(secret);
        },
        fetchBatch: async () => ({ ok: true, count: 0, results: [] }),
      } as never,
    });

    const response = await request(base, "/fetch", "alice-token", {
      url: "https://example.com",
    });
    const payload = (await response.json()) as { error: string };

    expect(response.status).toBe(500);
    expect(payload.error).toBe("Server 请求失败");
    expect(JSON.stringify(payload)).not.toContain(secret);
  });

  it("stops Remote Control long polling when the HTTP client disconnects", async () => {
    const { root, base } = await setup();
    const controller = new AbortController();
    const pending = fetch(`${base}/remote-control/pull`, {
      method: "POST",
      headers: {
        authorization: "Bearer alice-token",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        client: {
          clientId: "disconnecting-client",
          clientName: "Disconnecting client",
          leaderTabId: "tab-1",
          tabs: [],
        },
        waitMs: 100,
      }),
      signal: controller.signal,
    });
    const stateFile = path.join(storagePaths(root, "alice").base, "remote-control", "state.json");

    await expect
      .poll(async () =>
        readFile(stateFile, "utf8").then(
          () => true,
          () => false,
        ),
      )
      .toBe(true);
    const beforeAbort = await readFile(stateFile, "utf8");
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    await new Promise((resolve) => setTimeout(resolve, 150));

    expect(await readFile(stateFile, "utf8")).toBe(beforeAbort);
  });

  it("isolates state and conversations by user and origin", async () => {
    const { base } = await setup();
    const origin = "https://example.com/a:b";
    expect(
      (
        await request(base, "/state/dump", "alice-token", {
          origin,
          payload: { host: "example.com", annotations: "[1]" },
        })
      ).status,
    ).toBe(200);
    expect(
      await (await request(base, "/state/load", "bob-token", { origin })).json(),
    ).toMatchObject({ ok: true, found: false });
    expect(
      await (await request(base, "/state/load", "alice-token", { origin })).json(),
    ).toMatchObject({
      ok: true,
      found: true,
      payload: { host: "example.com", annotations: "[1]" },
    });

    const conversations = {
      "conversation-1": {
        title: "研究记录",
        messages: [{ role: "user", content: "查找 Runtime Scheduler" }],
      },
    };
    expect(
      (
        await request(base, "/conversations/dump", "alice-token", {
          origin,
          conversations,
          ts: "2026-08-25T00:00:00.000Z",
        })
      ).status,
    ).toBe(200);
    expect(
      await (
        await request(base, "/conversations/get", "alice-token", {
          origin,
          convId: "conversation-1",
        })
      ).json(),
    ).toMatchObject({ ok: true, found: true, title: "研究记录", messageCount: 1 });
    expect(
      await (
        await request(base, "/conversations/search", "alice-token", {
          origin,
          query: "scheduler",
        })
      ).json(),
    ).toMatchObject({ ok: true, count: 1 });
    expect(
      await (
        await request(base, "/conversations/get", "bob-token", {
          origin,
          convId: "conversation-1",
        })
      ).json(),
    ).toMatchObject({ ok: true, found: false });
  });

  it("returns synthesized audio from the injected TTS adapter", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "web-assist-server-tts-"));
    temporaryDirectories.push(root);
    const server = createWebAssistServer(
      {
        host: "127.0.0.1",
        port: 0,
        root,
        authFile: path.join(root, "wa_auth_users.env"),
        authUsers: [{ username: "alice", password: "pass", token: "token" }],
      },
      { synthesizeSpeech: async () => Buffer.from("mp3") },
    );
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address() as AddressInfo;
    const response = await request(
      `http://127.0.0.1:${address.port}/remote/assist/api`,
      "/tts/edge",
      "token",
      { text: "你好" },
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("audio/mpeg");
    expect(Buffer.from(await response.arrayBuffer()).toString("utf8")).toBe("mp3");
  });
});
