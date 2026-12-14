import type { ToolDefinition } from "@duoflow/contracts";
import { describe, expect, it } from "vitest";
import {
  browserControlToolNames,
  CORE_DIRECT_TOOL_NAMES,
  partitionDirectAndDeferredTools,
} from "./tools";

function fakeTool(name: string): ToolDefinition {
  return {
    name,
    description: `Tool ${name}`,
    parameters: { type: "object", properties: {} },
    capability: {
      scope: "local",
      effect: "read",
      risk: "low",
      executor: "background",
      replay: "safe",
      permissions: [],
    },
    runtime: { outputTrust: "generated-data", timeoutMs: 30_000, surfaces: ["agent"] },
  };
}

describe("partitionDirectAndDeferredTools", () => {
  it("folds non-core tools behind search_tools + call_tool when tool count exceeds threshold", () => {
    const allTools = [
      ...[...CORE_DIRECT_TOOL_NAMES].map(fakeTool),
      ...Array.from({ length: 60 }, (_, idx) => fakeTool(`extra_tool_${idx}`)),
    ];

    const result = partitionDirectAndDeferredTools(allTools);

    expect(result.direct).toHaveLength(CORE_DIRECT_TOOL_NAMES.size);
    expect(result.deferred).toHaveLength(60);
    expect(result.catalogPrompt).toContain("按需发现工具");
    expect(result.catalogPrompt).toContain("extra_tool_0");
    expect(result.catalogPrompt).toContain("search_tools");
    expect(result.catalogPrompt).toContain("call_tool");
  });

  it("keeps all tools direct when search_tools or call_tool is unavailable", () => {
    const allTools = Array.from({ length: 50 }, (_, idx) => fakeTool(`tool_${idx}`));
    const result = partitionDirectAndDeferredTools(allTools);

    expect(result.direct).toHaveLength(50);
    expect(result.deferred).toHaveLength(0);
    expect(result.catalogPrompt).toBeUndefined();
  });

  it("keeps small tool sets direct even when search_tools and call_tool exist", () => {
    const smallTools = [fakeTool("search_tools"), fakeTool("call_tool"), fakeTool("custom_foo")];
    const result = partitionDirectAndDeferredTools(smallTools);

    expect(result.direct.map((t) => t.name)).toEqual(["search_tools", "call_tool", "custom_foo"]);
    expect(result.deferred).toHaveLength(0);
    expect(result.catalogPrompt).toBeUndefined();
  });

  it("keeps CORE_DIRECT_TOOL_NAMES bounded and aligned with registered browserControlToolNames", () => {
    expect(CORE_DIRECT_TOOL_NAMES.size).toBeLessThanOrEqual(36);
    expect(CORE_DIRECT_TOOL_NAMES.has("switch_tab")).toBe(true);
    expect(CORE_DIRECT_TOOL_NAMES.has("browser_tab_create")).toBe(false);
    expect(CORE_DIRECT_TOOL_NAMES.has("browser_tab_close")).toBe(false);
    for (const name of browserControlToolNames) {
      if (name === "browser_capture_visible") continue;
      expect(CORE_DIRECT_TOOL_NAMES.has(name)).toBe(true);
    }
  });
});
