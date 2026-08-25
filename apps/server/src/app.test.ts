import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { createWebAssistServer } from "./app";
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

async function setup() {
  const root = await mkdtemp(path.join(tmpdir(), "web-assist-server-app-"));
  temporaryDirectories.push(root);
  const config: ServerConfig = {
    host: "127.0.0.1",
    port: 0,
    root,
    authUsers: [
      { username: "alice", password: "alice-pass", token: "alice-token" },
      { username: "bob", password: "bob-pass", token: "bob-token" },
    ],
  };
  const server = createWebAssistServer(config);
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

describe("Web Assist Server", () => {
  it("requires authentication and isolates config by authenticated user", async () => {
    const { root, base } = await setup();
    await expect(request(base, "/health")).resolves.toMatchObject({ status: 401 });

    const payload = {
      app: "web-assist",
      version: 3,
      ts: 10,
      chatSettings: { model: "alice-model", serverToken: "must-strip" },
      siteData: { "example.com": { memory: "alice-only" } },
    };
    const dumped = await request(base, "/config/dump", "alice-token", { payload });
    expect(dumped.status).toBe(200);
    expect(await (await request(base, "/config/load", "bob-token", {})).json()).toMatchObject({
      ok: true,
      found: false,
    });
    const loaded = (await (await request(base, "/config/load", "alice-token", {})).json()) as {
      payload: { chatSettings: Record<string, unknown> };
    };
    expect(loaded.payload.chatSettings).toEqual({ model: "alice-model" });

    const aliceFile = storagePaths(root, "alice").configFile;
    expect(JSON.parse(await readFile(aliceFile, "utf8"))).toMatchObject({
      chatSettings: { model: "alice-model" },
    });
  });

  it("requires write approval and confines filesystem tools to the configured root", async () => {
    const { root, base } = await setup();
    expect(
      (await request(base, "/fs/write", "alice-token", { path: "notes/a.txt", content: "x" }))
        .status,
    ).toBe(403);
    expect(
      (
        await request(base, "/fs/write", "alice-token", {
          path: "../escape.txt",
          content: "x",
          confirmed: true,
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await request(base, "/fs/write", "alice-token", {
          path: "notes/a.txt",
          content: "hello",
          confirmed: true,
        })
      ).status,
    ).toBe(200);
    expect(await readFile(path.join(root, "notes", "a.txt"), "utf8")).toBe("hello");
  });

  it("bounds file reads and rejects symlink escapes for reads and writes", async () => {
    const { root, base } = await setup();
    const largeFile = path.join(root, "large.txt");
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
    await symlink(outside, path.join(root, "outside-link"));

    expect(
      (await request(base, "/fs/read", "alice-token", { path: "outside-link/secret.txt" })).status,
    ).toBe(400);
    expect(
      (
        await request(base, "/fs/write", "alice-token", {
          path: "outside-link/written.txt",
          content: "outside",
          confirmed: true,
        })
      ).status,
    ).toBe(400);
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
