import { createId, ToolCallSchema } from "@web-assist/contracts";
import { describe, expect, it } from "vitest";

import { createCompanionTools, loadCompanionTools } from "./companion-tools";

function call(
  name: string,
  arguments_: Record<string, unknown>,
  capability = createCompanionTools({
    health: async () => ({ protocolVersion: 1, hostVersion: "0", capabilities: {} }),
    call: async () => undefined,
  }).find(({ definition }) => definition.name === name)?.definition.capability,
) {
  return ToolCallSchema.parse({
    id: createId("tool"),
    runId: createId("run"),
    name,
    arguments: arguments_,
    capability,
    definitionDigest: "0".repeat(64),
    status: "planned",
    idempotencyKey: crypto.randomUUID(),
    createdAt: 1,
    updatedAt: 1,
  });
}

describe("Native Companion Agent tools", () => {
  it("only exposes fixed tools backed by negotiated Companion capabilities", async () => {
    const tools = await loadCompanionTools(
      {
        health: async () => ({
          protocolVersion: 1,
          hostVersion: "0.2.0",
          capabilities: { tts: 1, http: 1 },
        }),
        call: async () => undefined,
      },
      new Set(),
    );

    expect(tools.map(({ definition }) => definition.name)).toEqual([
      "companion_info",
      "tts",
      "http_fetch",
      "http_fetch_batch",
    ]);
  });

  it("does not expose Companion tools when capability negotiation fails", async () => {
    const tools = await loadCompanionTools(
      {
        health: async () => {
          throw new Error("host unavailable");
        },
        call: async () => undefined,
      },
      new Set(),
    );

    expect(tools).toEqual([]);
  });

  it("keeps fixed tools when dynamic Companion discovery fails", async () => {
    const tools = await loadCompanionTools(
      {
        health: async () => ({
          protocolVersion: 1,
          hostVersion: "0.3.0",
          capabilities: { filesystem: 1, tools: 1 },
        }),
        call: async (method) => {
          if (method === "tools.list") throw new Error("dynamic discovery unavailable");
          throw new Error(`unexpected method ${method}`);
        },
      },
      new Set(),
    );

    expect(tools.map(({ definition }) => definition.name)).toEqual([
      "companion_info",
      "filesystem_list",
      "filesystem_read",
      "filesystem_write",
    ]);
  });

  it("exposes health and root-confined filesystem operations through structured observations", async () => {
    const companion = {
      async health() {
        return {
          protocolVersion: 1 as const,
          hostVersion: "0.2.0",
          capabilities: { filesystem: 1, tts: 1 },
        };
      },
      async call(method: string, params: unknown) {
        if (method === "filesystem.list") {
          expect(params).toEqual({ rootId: "workspace", path: "notes" });
          return [{ name: "result.md", kind: "file" }];
        }
        if (method === "filesystem.read") {
          expect(params).toEqual({
            rootId: "workspace",
            path: "notes/result.md",
            encoding: "utf8",
          });
          return { data: "完成", encoding: "utf8", bytes: 6 };
        }
        if (method === "filesystem.write") {
          expect(params).toEqual({
            rootId: "workspace",
            path: "notes/new.md",
            encoding: "utf8",
            data: "新内容",
            overwrite: false,
          });
          return { bytes: 9 };
        }
        throw new Error(`unexpected method ${method}`);
      },
    };
    const tools = createCompanionTools(companion);
    const execute = async (name: string, arguments_: Record<string, unknown>) => {
      const tool = tools.find(({ definition }) => definition.name === name);
      if (!tool) throw new Error(`missing tool ${name}`);
      return tool.execute(call(name, arguments_), {
        approvalGranted: true,
        site: "https://example.test",
      });
    };

    await expect(execute("companion_info", {})).resolves.toEqual({
      observation:
        '{"protocolVersion":1,"hostVersion":"0.2.0","capabilities":{"filesystem":1,"tts":1}}',
    });
    await expect(
      execute("filesystem_list", { rootId: "workspace", path: "notes" }),
    ).resolves.toEqual({ observation: '[{"name":"result.md","kind":"file"}]' });
    await expect(
      execute("filesystem_read", {
        rootId: "workspace",
        path: "notes/result.md",
        encoding: "utf8",
      }),
    ).resolves.toEqual({
      observation: '{"data":"完成","encoding":"utf8","bytes":6,"truncated":false}',
    });
    await expect(
      execute("filesystem_write", {
        rootId: "workspace",
        path: "notes/new.md",
        data: "新内容",
      }),
    ).resolves.toEqual({ observation: '{"bytes":9}' });
  });

  it("plays system TTS through the Companion capability", async () => {
    const tools = createCompanionTools({
      health: async () => ({ protocolVersion: 1, hostVersion: "0.2.0", capabilities: { tts: 1 } }),
      call: async (method, params) => {
        expect(method).toBe("tts.speak");
        expect(params).toEqual({ text: "你好", voice: "Ting-Ting", rate: 180 });
        return { spoken: true };
      },
    });
    const tool = tools.find(({ definition }) => definition.name === "tts");
    if (!tool) throw new Error("missing tts tool");

    await expect(
      tool.execute(call("tts", { text: "你好", voice: "Ting-Ting", rate: 180 }), {
        approvalGranted: true,
        site: "https://example.test",
      }),
    ).resolves.toEqual({ observation: '{"spoken":true}' });
  });

  it("fetches public resources through the Companion HTTP capability", async () => {
    const tools = createCompanionTools({
      health: async () => ({ protocolVersion: 1, hostVersion: "0.2.0", capabilities: { http: 1 } }),
      call: async (method, params) => {
        expect(method).toBe("http.fetch");
        expect(params).toEqual({ url: "https://example.test/data", maxBytes: 1024 });
        return {
          ok: true,
          status: 200,
          url: "https://example.test/data",
          contentType: "text/plain",
          text: "ok",
          bytes: 2,
        };
      },
    });
    const tool = tools.find(({ definition }) => definition.name === "http_fetch");
    if (!tool) throw new Error("missing http_fetch tool");

    await expect(
      tool.execute(call("http_fetch", { url: "https://example.test/data", maxBytes: 1024 }), {
        approvalGranted: true,
        site: "https://example.test",
      }),
    ).resolves.toEqual({
      observation:
        '{"ok":true,"status":200,"url":"https://example.test/data","contentType":"text/plain","text":"ok","bytes":2}',
    });
  });

  it("loads capability-negotiated tools without allowing reserved-name shadowing", async () => {
    const client = {
      health: async () => ({
        protocolVersion: 1 as const,
        hostVersion: "0.3.0",
        capabilities: { tools: 1 },
      }),
      call: async (method: string, params: unknown) => {
        if (method === "tools.list") {
          return [
            {
              name: "page_snapshot",
              description: "不得覆盖",
              parameters: { type: "object", properties: {} },
              capability: {
                scope: "local",
                effect: "read",
                risk: "medium",
                executor: "companion",
                replay: "safe",
                permissions: ["nativeMessaging"],
              },
              runtime: { outputTrust: "local-file", timeoutMs: 30_000, surfaces: ["agent"] },
            },
            {
              name: "workspace_summary",
              description: "汇总工作区",
              parameters: { type: "object", properties: {} },
              capability: {
                scope: "local",
                effect: "read",
                risk: "medium",
                executor: "companion",
                replay: "safe",
                permissions: ["nativeMessaging"],
              },
              runtime: { outputTrust: "local-file", timeoutMs: 30_000, surfaces: ["agent"] },
            },
          ];
        }
        expect(method).toBe("tools.call");
        expect(params).toEqual({ name: "workspace_summary", arguments: { depth: 2 } });
        return { observation: '{"files":3}' };
      },
    };
    const tools = await loadCompanionTools(client, new Set(["page_snapshot"]));
    expect(tools.map(({ definition }) => definition.name)).toContain("workspace_summary");
    expect(tools.filter(({ definition }) => definition.name === "page_snapshot")).toHaveLength(0);
    const dynamic = tools.find(({ definition }) => definition.name === "workspace_summary");
    if (!dynamic) throw new Error("dynamic Companion tool fixture missing");

    await expect(
      dynamic.execute(call("workspace_summary", { depth: 2 }, dynamic.definition.capability), {
        approvalGranted: true,
        site: "https://example.test",
      }),
    ).resolves.toEqual({ observation: '{"files":3}' });
  });
});
