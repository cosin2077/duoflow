import { createId, SettingsSnapshotSchema } from "@web-assist/contracts";
import { describe, expect, it, vi } from "vitest";
import { RpcRouter } from "../../platform/messaging/router";
import type { ServerClient } from "./client";
import { registerServerRoutes } from "./routes";
import { ServerHttpError } from "./types";

describe("Server routes", () => {
  it("returns health and safe tool negotiation diagnostics without declarations", async () => {
    const settings = {
      getSnapshot: vi.fn(async () =>
        SettingsSnapshotSchema.parse({
          providers: { profiles: [] },
          services: { server: { url: "https://server.example" } },
        }),
      ),
      replaceSnapshot: vi.fn(),
    };
    const client = {
      probe: vi.fn(async () => ({
        settings: settings,
        health: { ok: true as const, version: "0.12.0", capabilities: ["vps"] },
        tools: [
          {
            type: "function" as const,
            xWebAssist: {
              risk: "READ" as const,
              outputTrust: "trusted-status" as const,
              timeoutMs: 8_000,
            },
            function: { name: "server_info", description: "secret description", parameters: {} },
          },
        ],
        toolDiagnostics: [{ code: "unsupported_tool" as const, toolName: "server_shell" }],
        generation: 1,
      })),
      health: vi.fn(),
      json: vi.fn(),
      binary: vi.fn(),
    } as unknown as ServerClient;
    const router = registerServerRoutes(new RpcRouter(), client, settings);

    const result = await router.dispatch({
      version: 1,
      id: createId("request"),
      method: "server.status",
      params: {},
    });

    expect(result).toMatchObject({
      ok: true,
      value: {
        health: { version: "0.12.0" },
        toolCount: 1,
        toolDiagnostics: [{ code: "unsupported_tool", toolName: "server_shell" }],
        generation: 1,
      },
    });
    expect(JSON.stringify(result)).not.toContain("secret description");
  });

  it("preserves an authentication failure as a controlled RPC error", async () => {
    const settings = {
      getSnapshot: vi.fn(async () =>
        SettingsSnapshotSchema.parse({
          providers: { profiles: [] },
          services: { server: { url: "https://server.example" } },
        }),
      ),
      replaceSnapshot: vi.fn(),
    };
    const client = {
      probe: vi.fn(async () => {
        throw new ServerHttpError(401);
      }),
      health: vi.fn(),
      json: vi.fn(),
      binary: vi.fn(),
    } as unknown as ServerClient;
    const router = registerServerRoutes(new RpcRouter(), client, settings);

    const result = await router.dispatch({
      version: 1,
      id: createId("request"),
      method: "server.status",
      params: {},
    });

    expect(result).toMatchObject({
      ok: false,
      error: { code: "PERMISSION_DENIED", message: "Server authentication failed" },
    });
  });

  it("returns Server TTS audio as a data URL and forwards only accepted fields", async () => {
    const settings = {
      getSnapshot: vi.fn(async () =>
        SettingsSnapshotSchema.parse({
          providers: { profiles: [] },
          services: { server: { url: "https://server.example" } },
        }),
      ),
      replaceSnapshot: vi.fn(),
    };
    const audio = new Uint8Array([0x49, 0x44, 0x33, 0x01]).buffer;
    const client = {
      probe: vi.fn(),
      health: vi.fn(),
      json: vi.fn(),
      binary: vi.fn(async () => audio),
    } as unknown as ServerClient;
    const router = registerServerRoutes(new RpcRouter(), client, settings);

    const result = await router.dispatch({
      version: 1,
      id: createId("request"),
      method: "server.tts",
      params: { text: "你好", voice: "Edge", rate: 180 },
    });

    expect(result).toMatchObject({
      ok: true,
      value: { dataUrl: "data:audio/mpeg;base64,SUQzAQ==" },
    });
    expect(client.binary).toHaveBeenCalledWith(
      expect.objectContaining({ url: "https://server.example" }),
      "/tts/edge",
      { text: "你好", voice: "Edge", rate: 180 },
      undefined,
      { timeoutMs: 15_000 },
    );
  });

  it("turns a Server JSON error body into a failed TTS route", async () => {
    const settings = {
      getSnapshot: vi.fn(async () =>
        SettingsSnapshotSchema.parse({
          providers: { profiles: [] },
          services: { server: { url: "https://server.example" } },
        }),
      ),
      replaceSnapshot: vi.fn(),
    };
    const client = {
      probe: vi.fn(),
      health: vi.fn(),
      json: vi.fn(),
      binary: vi.fn(async () => new TextEncoder().encode('{"ok":false,"error":"quota"}').buffer),
    } as unknown as ServerClient;
    const router = registerServerRoutes(new RpcRouter(), client, settings);

    const result = await router.dispatch({
      version: 1,
      id: createId("request"),
      method: "server.tts",
      params: { text: "quota" },
    });

    expect(result).toMatchObject({ ok: false, error: { message: "The RPC handler failed" } });
    expect(JSON.stringify(result)).not.toContain("quota");
  });

  it("rejects storage paths and conditional writes outside the Agent Storage contract", async () => {
    const settings = {
      getSnapshot: vi.fn(async () =>
        SettingsSnapshotSchema.parse({
          providers: { profiles: [] },
          services: { server: { url: "https://server.example" } },
        }),
      ),
      replaceSnapshot: vi.fn(),
    };
    const client = {
      getJson: vi.fn(),
      requestJson: vi.fn(),
      probe: vi.fn(),
      health: vi.fn(),
      binary: vi.fn(),
    } as unknown as ServerClient;
    const router = registerServerRoutes(new RpcRouter(), client, settings);

    const invalidGet = await router.dispatch({
      version: 1,
      id: createId("request"),
      method: "server.storage.get",
      params: { path: "../secrets" },
    });
    const invalidPut = await router.dispatch({
      version: 1,
      id: createId("request"),
      method: "server.storage.put",
      params: {
        path: "notes/today.json",
        content: "{}",
        contentType: "application/json",
        ifMatch: "not-an-etag",
        ifNoneMatch: true,
      },
    });

    expect(invalidGet).toMatchObject({ ok: false, error: { code: "INVALID_MESSAGE" } });
    expect(invalidPut).toMatchObject({ ok: false, error: { code: "INVALID_MESSAGE" } });
    expect(client.getJson).not.toHaveBeenCalled();
    expect(client.requestJson).not.toHaveBeenCalled();
  });
});
