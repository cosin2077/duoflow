import { ToolDefinitionSchema } from "@web-assist/contracts";
import { describe, expect, it, vi } from "vitest";
import { ToolRegistry } from "./registry";

function definition(name: string) {
  return ToolDefinitionSchema.parse({
    name,
    description: `Run ${name}`,
    parameters: { type: "object", properties: {}, additionalProperties: false },
    capability: {
      scope: "local",
      effect: "read",
      risk: "low",
      executor: "background",
      replay: "safe",
      permissions: [],
    },
    runtime: { outputTrust: "trusted-status", timeoutMs: 10_000, surfaces: ["agent"] },
  });
}

describe("ToolRegistry", () => {
  it("rejects duplicate names without replacing the original executor or catalog order", () => {
    const firstDefinition = definition("first_tool");
    const secondDefinition = definition("second_tool");
    const firstExecutor = vi.fn(async () => ({ observation: "first" }));
    const secondExecutor = vi.fn(async () => ({ observation: "second" }));
    const replacementExecutor = vi.fn(async () => ({ observation: "replacement" }));
    const registry = new ToolRegistry()
      .register(firstDefinition, firstExecutor)
      .register(secondDefinition, secondExecutor);

    expect(() => registry.register(firstDefinition, replacementExecutor)).toThrow(
      "Tool already registered: first_tool",
    );
    expect(registry.definitions()).toEqual([firstDefinition, secondDefinition]);
    expect(registry.get("first_tool")?.execute).toBe(firstExecutor);
    expect(registry.get("second_tool")?.execute).toBe(secondExecutor);
    expect(replacementExecutor).not.toHaveBeenCalled();
  });
});
