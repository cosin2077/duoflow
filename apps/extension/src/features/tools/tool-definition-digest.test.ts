import type { ToolDefinition } from "@web-assist/contracts";
import { describe, expect, it } from "vitest";

const definition: ToolDefinition = {
  name: "page_snapshot",
  description: "读取页面快照",
  parameters: {
    type: "object",
    properties: {
      depth: { type: "integer", minimum: 1 },
      includeHidden: { type: "boolean" },
    },
    additionalProperties: false,
  },
  capability: {
    scope: "page",
    effect: "read",
    risk: "low",
    executor: "content",
    replay: "safe",
    permissions: [],
  },
  runtime: {
    outputTrust: "page",
    timeoutMs: 8_000,
    surfaces: ["agent", "page-ui"],
  },
};

async function digest(value: ToolDefinition): Promise<string> {
  const module = await import("@web-assist/contracts");
  return module.toolDefinitionDigest(value);
}

describe("toolDefinitionDigest", () => {
  it("produces the same full SHA-256 for equivalent definitions with different object key order", async () => {
    const reordered = {
      runtime: {
        surfaces: ["agent", "page-ui"],
        timeoutMs: 8_000,
        outputTrust: "page",
      },
      capability: {
        permissions: [],
        replay: "safe",
        executor: "content",
        risk: "low",
        effect: "read",
        scope: "page",
      },
      parameters: {
        additionalProperties: false,
        properties: {
          includeHidden: { type: "boolean" },
          depth: { minimum: 1, type: "integer" },
        },
        type: "object",
      },
      description: "读取页面快照",
      name: "page_snapshot",
    } as ToolDefinition;

    const first = await digest(definition);
    const second = await digest(reordered);

    expect(first).toMatch(/^[0-9a-f]{64}$/u);
    expect(second).toBe(first);
  });

  it.each([
    ["description", { ...definition, description: "读取当前页面快照" }],
    [
      "parameters",
      {
        ...definition,
        parameters: { ...definition.parameters, required: ["depth"] },
      },
    ],
    [
      "capability",
      {
        ...definition,
        capability: { ...definition.capability, risk: "medium" as const },
      },
    ],
    ["timeout", { ...definition, runtime: { ...definition.runtime, timeoutMs: 9_000 } }],
    ["trust", { ...definition, runtime: { ...definition.runtime, outputTrust: "web" as const } }],
    [
      "surface",
      { ...definition, runtime: { ...definition.runtime, surfaces: ["agent" as const] } },
    ],
  ])("changes when %s changes", async (_field, changed) => {
    await expect(digest(changed)).resolves.not.toBe(await digest(definition));
  });
});
