import { ToolDefinitionSchema, toolDefinitionDigest } from "@web-assist/contracts";
import { describe, expect, it, vi } from "vitest";

import { ToolRegistry } from "../tools/registry";
import { bindUiToolDefinitions } from "./page-modification-tools";

const definition = ToolDefinitionSchema.parse({
  name: "web_search",
  description: "Search",
  parameters: { type: "object" },
  capability: {
    scope: "network",
    effect: "read",
    risk: "medium",
    executor: "background",
    replay: "safe",
    permissions: [],
  },
  runtime: { outputTrust: "web", timeoutMs: 60_000, surfaces: ["agent", "page-ui"] },
});

describe("bindUiToolDefinitions", () => {
  it("binds nested run_tool actions to the complete current definition", async () => {
    const registry = new ToolRegistry().register(definition, async () => ({ observation: "ok" }));

    await expect(
      bindUiToolDefinitions(
        {
          tag: "section",
          children: [
            {
              tag: "button",
              text: "Search",
              on: { click: { type: "run_tool", name: "web_search", args: { query: "MV3" } } },
            },
          ],
        },
        async (name) => registry.get(name)?.definition,
      ),
    ).resolves.toMatchObject({
      children: [
        {
          on: {
            click: {
              name: "web_search",
              definitionDigest: await toolDefinitionDigest(definition),
            },
          },
        },
      ],
    });
  });

  it("rejects the whole UI for missing or agent-only tools", async () => {
    await expect(
      bindUiToolDefinitions(
        {
          tag: "button",
          on: { click: { type: "run_tool", name: "missing_tool", args: {} } },
        },
        async () => undefined,
      ),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    const agentOnly = ToolDefinitionSchema.parse({
      ...definition,
      runtime: { ...definition.runtime, surfaces: ["agent"] },
    });
    await expect(
      bindUiToolDefinitions(
        {
          tag: "button",
          on: { click: { type: "run_tool", name: agentOnly.name, args: {} } },
        },
        async () => agentOnly,
      ),
    ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
  });

  it("binds a dynamic tool returned by the runtime definition resolver", async () => {
    const resolveDefinition = vi.fn(async (name: string) =>
      name === definition.name ? definition : undefined,
    );

    await expect(
      bindUiToolDefinitions(
        {
          tag: "button",
          text: "Search",
          on: { click: { type: "run_tool", name: definition.name, args: { query: "MV3" } } },
        },
        resolveDefinition,
      ),
    ).resolves.toMatchObject({
      on: {
        click: {
          name: definition.name,
          definitionDigest: await toolDefinitionDigest(definition),
        },
      },
    });
    expect(resolveDefinition).toHaveBeenCalledWith(definition.name);
  });
});
