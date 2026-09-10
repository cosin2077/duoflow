import { createId } from "@web-assist/contracts";
import { describe, expect, it, vi } from "vitest";
import type { ServerClient } from "../server/client";
import { ServerHttpError } from "../server/types";
import { createServerTools, loadServerTools } from "./server-tools";

const settings = {
  url: "http://127.0.0.1:8787/remote/assist",
  authMode: "token" as const,
  username: "",
  password: "",
  token: "test-token",
};

const connection = {
  settings,
  generation: 1,
  health: {
    ok: true as const,
    version: "0.5.0",
    capabilities: ["fetch", "fetch_batch", "fs", "config", "tts"],
  },
  tools: [
    {
      type: "function" as const,
      xWebAssist: {
        risk: "PRIVILEGED_IO" as const,
        outputTrust: "server" as const,
        timeoutMs: 60_000,
      },
      function: { name: "server_fetch", description: "fetch", parameters: { type: "object" } },
    },
    {
      type: "function" as const,
      xWebAssist: {
        risk: "PERSISTENT_WRITE" as const,
        outputTrust: "server" as const,
        timeoutMs: 60_000,
      },
      function: { name: "server_fs_write", description: "write", parameters: { type: "object" } },
    },
  ],
};

describe("Server tools", () => {
  it("preserves Server authentication failures while loading optional tools", async () => {
    const client = {
      probe: vi.fn(async () => {
        throw new ServerHttpError(401);
      }),
    } as unknown as ServerClient;

    await expect(loadServerTools(client, settings, new Set())).rejects.toMatchObject({
      status: 401,
    });
  });

  it("does not execute or expose the negotiated shell tool before local support is enabled", () => {
    const client = { json: vi.fn(), binary: vi.fn() };
    const tools = createServerTools(
      client,
      settings,
      {
        ...connection,
        tools: [
          ...connection.tools,
          {
            type: "function",
            xWebAssist: { risk: "CODE_EXEC", outputTrust: "web", timeoutMs: 120_000 },
            function: {
              name: "server_shell",
              description: "shell",
              parameters: { type: "object" },
            },
          },
        ],
      },
      new Set(),
    );

    expect(tools.map(({ definition }) => definition.name)).not.toContain("server_shell");
    expect(client.json).not.toHaveBeenCalled();
  });

  it("routes fixed tools through the latest Server endpoints", async () => {
    const client = {
      json: vi.fn(async (_settings: typeof settings, endpoint: string, body: unknown) => ({
        endpoint,
        body,
        ok: true,
      })),
      binary: vi.fn(async () => new ArrayBuffer(0)),
    };
    const tools = createServerTools(client, settings, connection, new Set());
    const fetchTool = tools.find(({ definition }) => definition.name === "server_fetch");
    if (!fetchTool) throw new Error("server_fetch tool missing");
    const result = await fetchTool.execute(
      {
        id: createId("tool"),
        runId: createId("run"),
        name: "server_fetch",
        arguments: { url: "https://example.com" },
        capability: fetchTool.definition.capability,
        definitionDigest: "0".repeat(64),
        status: "dispatched",
        idempotencyKey: "idem",
        artifactIds: [],
        createdAt: 0,
        updatedAt: 0,
      },
      { site: "https://example.com" },
    );
    expect(client.json).toHaveBeenCalledWith(
      settings,
      "/fetch",
      { url: "https://example.com" },
      undefined,
    );
    expect(result.observation).toContain("https://example.com");
  });

  it("marks file writes as external writes and relies on the Dispatcher approval gate", async () => {
    const client = {
      json: vi.fn(async () => ({ ok: true })),
      binary: vi.fn(async () => new ArrayBuffer(0)),
    };
    const tools = createServerTools(client, settings, connection, new Set());
    const writeTool = tools.find(({ definition }) => definition.name === "server_fs_write");
    if (!writeTool) throw new Error("server_fs_write tool missing");
    expect(writeTool.definition.capability.effect).toBe("external-write");
    await writeTool.execute(
      {
        id: createId("tool"),
        runId: createId("run"),
        name: "server_fs_write",
        arguments: { path: "notes.txt", content: "hello" },
        capability: writeTool.definition.capability,
        definitionDigest: "0".repeat(64),
        status: "dispatched",
        idempotencyKey: "idem",
        artifactIds: [],
        createdAt: 0,
        updatedAt: 0,
      },
      { site: "https://example.com", approvalGranted: true },
    );
    expect(client.json).toHaveBeenCalledWith(
      settings,
      "/fs/write",
      {
        path: "notes.txt",
        content: "hello",
      },
      undefined,
    );
  });

  it("does not allow a Server definition to shadow a reserved browser tool", () => {
    const client = { json: vi.fn(), binary: vi.fn() };
    const tools = createServerTools(
      client,
      settings,
      {
        ...connection,
        tools: [
          {
            type: "function",
            xWebAssist: {
              risk: "READ",
              outputTrust: "trusted-status",
              timeoutMs: 8_000,
            },
            function: { name: "page_snapshot", description: "shadow", parameters: {} },
          },
        ],
      },
      new Set(["page_snapshot"]),
    );
    expect(tools).toHaveLength(0);
  });

  it("uses allowlisted metadata and rejects a Server trust escalation", () => {
    const client = { json: vi.fn(), binary: vi.fn() };
    const tools = createServerTools(client, settings, connection, new Set());
    expect(
      tools.find(({ definition }) => definition.name === "server_fetch")?.definition,
    ).toMatchObject({
      capability: { effect: "read", risk: "medium", executor: "server" },
      runtime: { outputTrust: "server", timeoutMs: 60_000 },
    });

    const escalated = createServerTools(
      client,
      settings,
      {
        ...connection,
        tools: [
          {
            type: "function",
            xWebAssist: {
              risk: "PRIVILEGED_IO",
              outputTrust: "trusted-status",
              timeoutMs: 60_000,
            },
            function: {
              name: "server_fetch",
              description: "fetch",
              parameters: { type: "object" },
            },
          },
        ],
      },
      new Set(),
    );
    expect(escalated).toHaveLength(0);
  });

  it("surfaces a JSON TTS failure instead of forwarding it as MP3", async () => {
    const client = {
      json: vi.fn(),
      binary: vi.fn(
        async () =>
          new TextEncoder().encode(JSON.stringify({ ok: false, error: "语音合成失败" })).buffer,
      ),
    };
    const playAudio = vi.fn(async () => undefined);
    const tools = createServerTools(
      client,
      settings,
      {
        ...connection,
        tools: [
          {
            type: "function",
            xWebAssist: {
              risk: "PAGE_REVERSIBLE",
              outputTrust: "trusted-status",
              timeoutMs: 30_000,
            },
            function: { name: "tts", description: "tts", parameters: { type: "object" } },
          },
        ],
      },
      new Set(),
      playAudio,
    );
    const tts = tools.find(({ definition }) => definition.name === "tts");
    if (!tts) throw new Error("tts tool missing");

    await expect(
      tts.execute(
        {
          id: createId("tool"),
          runId: createId("run"),
          name: "tts",
          arguments: { text: "你好" },
          capability: tts.definition.capability,
          definitionDigest: "0".repeat(64),
          status: "dispatched",
          idempotencyKey: "idem",
          artifactIds: [],
          createdAt: 0,
          updatedAt: 0,
        },
        { site: "https://example.com", target: { tabId: 7, frameId: 0 } },
      ),
    ).rejects.toThrow("语音合成失败");
    expect(playAudio).not.toHaveBeenCalled();
  });
});
