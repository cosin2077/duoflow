import { createId, type ToolApprovalContext } from "@web-assist/contracts";
import { describe, expect, it, vi } from "vitest";
import { ServerClient, type ServerFetcher } from "../server/client";
import { ServerHttpError } from "../server/types";
import { createServerTools, denyServerShellApproval, loadServerTools } from "./server-tools";

const settings = {
  url: "http://127.0.0.1:8787/remote/assist",
  authMode: "token" as const,
  username: "",
  password: "",
  token: "test-token",
};

function jsonResponse(value: unknown): Response {
  return new Response(JSON.stringify(value), {
    headers: { "content-type": "application/json" },
  });
}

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
  it("keeps optional Server tools disabled without failing the whole run on authentication failure", async () => {
    const client = {
      probe: vi.fn(async () => {
        throw new ServerHttpError(401);
      }),
    } as unknown as ServerClient;

    await expect(loadServerTools(client, settings, new Set())).resolves.toEqual([]);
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

  it("returns a valid JSON truncation receipt for oversized Server fetch results", async () => {
    const client = {
      json: vi.fn(async () => ({ content: '"\\\n'.repeat(80_000), truncated: false })),
      binary: vi.fn(),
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
        idempotencyKey: "idem-large-fetch",
        artifactIds: [],
        createdAt: 0,
        updatedAt: 0,
      },
      { site: "https://example.com" },
    );
    const observation = JSON.parse(result.observation) as {
      truncated?: boolean;
      preview?: string;
      serializedLength?: number;
    };

    expect(result.observation.length).toBeLessThanOrEqual(200_000);
    expect(observation).toMatchObject({ truncated: true });
    expect(observation.preview).toContain("content");
    expect(observation.serializedLength).toBeGreaterThan(200_000);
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
    expect(client.binary).toHaveBeenCalledWith(settings, "/tts/edge", { text: "你好" }, undefined, {
      timeoutMs: 15_000,
    });
    expect(playAudio).not.toHaveBeenCalled();
  });

  it("approves a Server Shell command by its hash when the preview is redacted and truncated", async () => {
    const command = `curl -H 'Authorization: Bearer ${"local-token-".repeat(20)}' https://example.test ${"x".repeat(500)}`;
    const shellConnection = {
      ...connection,
      generation: 7,
      health: { ...connection.health, capabilities: [...connection.health.capabilities, "vps"] },
      tools: [
        {
          type: "function" as const,
          xWebAssist: {
            risk: "CODE_EXEC" as const,
            outputTrust: "web" as const,
            timeoutMs: 120_000,
          },
          function: { name: "server_shell", description: "shell", parameters: { type: "object" } },
        },
      ],
    };
    const approval = {
      id: "approval-1",
      commandPreview: "curl -H 'Authorization: Bearer ***' https://example.test xxxxxxxxx…",
      cwdPreview: "/srv/workspaces/agent",
      risk: "high" as const,
      reason: "需要确认",
      commandHash: `sha256:${"a".repeat(64)}`,
      expiresAt: Date.now() + 30_000,
    };
    const client = {
      json: vi
        .fn()
        .mockResolvedValueOnce({
          ok: false,
          error: "需要人工确认",
          layer: "judge",
          decision: "confirm",
          need_confirmation: true,
          approval,
        })
        .mockResolvedValueOnce({
          ok: true,
          exit: 0,
          stdout: "hello",
          stderr: "",
          durationMs: 4,
          truncated: false,
          cwd: "/tmp",
        }),
      binary: vi.fn(),
    };
    const tools = createServerTools(client, settings, shellConnection, new Set());
    const shell = tools.find(({ definition }) => definition.name === "server_shell");
    if (!shell) throw new Error("server_shell tool missing");
    expect(
      shell.requiresApproval?.(undefined as never, { mode: "autonomous", site: settings.url }),
    ).toBe(true);
    const call = {
      id: createId("tool"),
      runId: createId("run"),
      name: "server_shell",
      arguments: { command, cwd: "/tmp" },
      capability: shell.definition.capability,
      definitionDigest: "0".repeat(64),
      status: "dispatched" as const,
      idempotencyKey: "idem-shell",
      artifactIds: [],
      createdAt: 0,
      updatedAt: 0,
    };
    await expect(shell.execute(call, { site: settings.url })).rejects.toMatchObject({
      code: "APPROVAL_REQUIRED",
      details: { serverShellApproval: { approvalId: "approval-1", serverGeneration: 7 } },
    });
    const context = {
      kind: "server_shell" as const,
      serverUrl: settings.url,
      serverGeneration: 7,
      approvalId: approval.id,
      commandHash: approval.commandHash,
      commandPreview: approval.commandPreview,
      cwdPreview: approval.cwdPreview,
      risk: approval.risk,
      reason: approval.reason,
      expiresAt: approval.expiresAt,
    };
    await expect(
      shell.execute(call, { site: settings.url, approvalContext: context }),
    ).resolves.toMatchObject({ observation: expect.stringContaining('"exit":0') });
    expect(client.json).toHaveBeenLastCalledWith(
      settings,
      "/vps/approvals/approval-1/approve",
      { commandHash: approval.commandHash },
      undefined,
      { timeoutMs: 120_000 },
    );
  });

  it("resumes a Server Shell approval when a fresh tool resolution normalizes the same URL", async () => {
    const initialSettings = {
      ...settings,
      url: "http://127.0.0.1:8787/remote/assist",
    };
    const resumedSettings = {
      ...initialSettings,
      url: "  http://127.0.0.1:8787/remote/assist///  ",
    };
    const command = `curl -H 'Authorization: Bearer ${"server-secret-".repeat(12)}' https://example.test ${"x".repeat(450)}`;
    const approval = {
      id: "approval-fresh-resolution",
      commandPreview: "curl -H 'Authorization: Bearer ***' https://example.test xxxxxxxxx…",
      cwdPreview: "/srv/workspaces/agent",
      risk: "high" as const,
      reason: "需要确认",
      commandHash: `sha256:${"d".repeat(64)}`,
      expiresAt: Date.now() + 30_000,
    };
    const requests: Array<{ url: string; body: unknown }> = [];
    const fetcher = vi.fn<ServerFetcher>(async (input, init) => {
      const url = String(input);
      const body = init?.body === undefined ? undefined : JSON.parse(String(init.body));
      requests.push({ url, body });
      if (url.endsWith("/api/health")) {
        return jsonResponse({ ok: true, version: "0.5.0", capabilities: ["vps"] });
      }
      if (url.endsWith("/api/tools")) {
        return jsonResponse({
          ok: true,
          tools: [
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
        });
      }
      if (url.endsWith("/api/vps/exec")) {
        return jsonResponse({
          ok: false,
          error: "需要人工确认",
          layer: "judge",
          decision: "confirm",
          need_confirmation: true,
          approval,
        });
      }
      if (url.endsWith("/api/vps/approvals/approval-fresh-resolution/approve")) {
        return jsonResponse({
          ok: true,
          exit: 0,
          stdout: "done",
          stderr: "",
          durationMs: 4,
          truncated: false,
          cwd: "/srv/workspaces/agent",
        });
      }
      throw new Error(`Unexpected Server request: ${url}`);
    });
    const client = new ServerClient({ fetch: fetcher });
    const originalTools = await loadServerTools(client, initialSettings, new Set());
    const originalShell = originalTools.find(
      ({ definition }) => definition.name === "server_shell",
    );
    if (!originalShell) throw new Error("server_shell tool missing");
    const call = {
      id: createId("tool"),
      runId: createId("run"),
      name: "server_shell",
      arguments: { command, cwd: "/tmp" },
      capability: originalShell.definition.capability,
      definitionDigest: "0".repeat(64),
      status: "dispatched" as const,
      idempotencyKey: "idem-fresh-resolution",
      artifactIds: [],
      createdAt: 0,
      updatedAt: 0,
    };
    const initialError = await originalShell.execute(call, { site: initialSettings.url }).then(
      () => {
        throw new Error("Server Shell should pause for confirmation");
      },
      (error: unknown) => error as { details?: { serverShellApproval?: ToolApprovalContext } },
    );
    expect(initialError).toMatchObject({ code: "APPROVAL_REQUIRED" });
    const approvalContext = initialError.details?.serverShellApproval;
    if (approvalContext?.kind !== "server_shell") {
      throw new Error("Server Shell approval context is missing");
    }
    expect(approvalContext.serverUrl).toBe(initialSettings.url);

    const resumedTools = await loadServerTools(client, resumedSettings, new Set());
    const resumedShell = resumedTools.find(({ definition }) => definition.name === "server_shell");
    if (!resumedShell) throw new Error("server_shell tool missing after fresh resolution");
    const result = await resumedShell.execute(call, {
      site: resumedSettings.url,
      approvalContext,
    });

    expect(result.observation).toContain('"exit":0');
    expect(requests.filter(({ url }) => url.endsWith("/api/vps/exec"))).toHaveLength(1);
    expect(
      requests.filter(({ url }) =>
        url.endsWith("/api/vps/approvals/approval-fresh-resolution/approve"),
      ),
    ).toHaveLength(1);
  });

  it("denies a pending Server Shell approval with a short cleanup deadline", async () => {
    const client = { json: vi.fn(async () => ({ ok: true, denied: true })), binary: vi.fn() };
    const context = {
      kind: "server_shell" as const,
      serverUrl: settings.url,
      serverGeneration: 1,
      approvalId: "approval-2",
      commandHash: `sha256:${"b".repeat(64)}`,
      commandPreview: "echo no",
      cwdPreview: "",
      risk: "high" as const,
      reason: "确认",
      expiresAt: Date.now() + 30_000,
    };
    await denyServerShellApproval(client, settings, context);
    expect(client.json).toHaveBeenCalledWith(
      settings,
      "/vps/approvals/approval-2/deny",
      {},
      undefined,
      { timeoutMs: 10_000 },
    );
  });
});
