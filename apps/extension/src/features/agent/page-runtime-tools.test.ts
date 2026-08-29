import { createId, ToolCallSchema } from "@web-assist/contracts";
import { describe, expect, it, vi } from "vitest";
import { DynamicExtensionGateway } from "../extensions/gateway";
import { createPageRuntimeTools } from "./page-runtime-tools";

describe("page runtime tools", () => {
  it("filters reserved names and dispatches through the bound document bridge", async () => {
    const execute = vi.fn(async () => ({ observation: '{"value":3}' }));
    const target = {
      tabId: 4,
      frameId: 0,
      documentId: "document-4",
      url: "https://example.test/page",
      navigationEpoch: 1,
    };
    const manifest = {
      dom: "write" as const,
      connectOrigins: [] as string[],
      storage: "none" as const,
      surfaces: ["agent" as const, "page-ui" as const],
      timeoutMs: 60_000,
    };
    const gateway = new DynamicExtensionGateway();
    const tools = await createPageRuntimeTools(
      gateway,
      target,
      gateway.captureRegistrationLease({
        origin: "https://example.test",
        tabId: target.tabId,
        frameId: target.frameId,
        documentId: target.documentId,
      }),
      [
        {
          name: "page_snapshot",
          description: "不得覆盖内置工具",
          parameters: { type: "object", properties: {} },
          manifest,
        },
        {
          name: "site_sum",
          description: "调用页面站点工具",
          parameters: {
            type: "object",
            properties: { a: { type: "number" }, b: { type: "number" } },
            required: ["a", "b"],
          },
          manifest,
        },
      ],
      new Set(["page_snapshot"]),
      execute,
    );
    expect(tools.map(({ definition }) => definition.name)).toEqual(["site_sum"]);
    const tool = tools[0];
    if (!tool) throw new Error("page runtime tool fixture missing");
    const call = ToolCallSchema.parse({
      id: createId("tool"),
      runId: createId("run"),
      name: tool.definition.name,
      arguments: { a: 1, b: 2 },
      capability: tool.definition.capability,
      definitionDigest: "0".repeat(64),
      status: "planned",
      idempotencyKey: crypto.randomUUID(),
      createdAt: 1,
      updatedAt: 1,
    });
    await expect(
      tool.execute(call, { approvalGranted: true, site: target.url, target }),
    ).resolves.toEqual({ observation: '{"value":3}' });
    expect(execute).toHaveBeenCalledWith(
      target,
      "site_sum",
      { a: 1, b: 2 },
      expect.any(AbortSignal),
    );
    expect(tool.definition.capability).toEqual({
      scope: "page",
      effect: "external-write",
      risk: "critical",
      executor: "page",
      replay: "never",
      permissions: [],
    });
  });

  it("rejects a deferred page tool list after its capability lease is revoked", async () => {
    let resolveList: ((tools: unknown) => void) | undefined;
    const list = new Promise((resolve) => {
      resolveList = resolve;
    });
    const execute = vi.fn(async () => ({ observation: "late" }));
    const target = {
      tabId: 4,
      frameId: 0,
      documentId: "document-4",
      url: "https://example.test/page",
      navigationEpoch: 1,
    };
    const identity = {
      origin: "https://example.test",
      tabId: target.tabId,
      frameId: target.frameId,
      documentId: target.documentId,
    };
    const gateway = new DynamicExtensionGateway();
    const pending = createPageRuntimeTools(
      gateway,
      target,
      gateway.captureRegistrationLease(identity),
      list,
      new Set(),
      execute,
    );

    gateway.unregisterAll();
    resolveList?.([
      {
        name: "late_page_tool",
        description: "不得在撤权后注册",
        parameters: { type: "object", properties: {} },
        manifest: {
          dom: "read",
          connectOrigins: [],
          storage: "none",
          surfaces: ["agent"],
          timeoutMs: 10_000,
        },
      },
    ]);

    await expect(pending).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
    expect(execute).not.toHaveBeenCalled();
  });
});
