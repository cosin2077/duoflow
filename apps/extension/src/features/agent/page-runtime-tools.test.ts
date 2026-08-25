import { createId, ToolCallSchema } from "@web-assist/contracts";
import { describe, expect, it, vi } from "vitest";

import { createPageRuntimeTools } from "./page-runtime-tools";

describe("page runtime tools", () => {
  it("filters reserved names and dispatches through the bound document bridge", async () => {
    const execute = vi.fn(async () => ({ observation: '{"value":3}' }));
    const tools = createPageRuntimeTools(
      [
        {
          name: "page_snapshot",
          description: "不得覆盖内置工具",
          parameters: { type: "object", properties: {} },
        },
        {
          name: "site_sum",
          description: "调用页面站点工具",
          parameters: {
            type: "object",
            properties: { a: { type: "number" }, b: { type: "number" } },
            required: ["a", "b"],
          },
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
      status: "planned",
      idempotencyKey: crypto.randomUUID(),
      createdAt: 1,
      updatedAt: 1,
    });
    const target = {
      tabId: 4,
      frameId: 0,
      documentId: "document-4",
      url: "https://example.test/page",
      navigationEpoch: 1,
    };

    await expect(
      tool.execute(call, { approvalGranted: true, site: target.url, target }),
    ).resolves.toEqual({ observation: '{"value":3}' });
    expect(execute).toHaveBeenCalledWith(target, "site_sum", { a: 1, b: 2 });
    expect(tool.definition.capability).toEqual({
      scope: "page",
      effect: "external-write",
      risk: "critical",
      executor: "page",
      replay: "never",
      permissions: [],
    });
  });
});
