import "fake-indexeddb/auto";
import { createId, ToolDefinitionSchema } from "@web-assist/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { WebAssistDatabase } from "../../platform/storage/database";
import { ToolDiscoveryService } from "./tool-discovery";

const databases: WebAssistDatabase[] = [];
afterEach(async () => {
  await Promise.all(databases.splice(0).map((database) => database.delete()));
});
const definition = ToolDefinitionSchema.parse({
  name: "write_report",
  description: "Write a report",
  parameters: {
    type: "object",
    properties: { content: { type: "string" } },
    required: ["content"],
  },
  capability: {
    scope: "local",
    effect: "external-write",
    risk: "critical",
    executor: "background",
    replay: "never",
    permissions: [],
  },
  runtime: { outputTrust: "generated-data", timeoutMs: 30000, surfaces: ["agent"] },
});
function fixture() {
  const database = new WebAssistDatabase(`discovery-${crypto.randomUUID()}`);
  databases.push(database);
  const context = {
    parentRunId: createId("run"),
    site: "https://example.test",
    surface: "agent" as const,
    source: "user" as const,
    target: {
      tabId: 1,
      frameId: 0,
      documentId: "doc-1",
      navigationEpoch: 1,
      url: "https://example.test",
    },
  };
  return { database, context };
}
describe("ToolDiscoveryService", () => {
  it("persists discovery across Worker service recreation without granting execution", async () => {
    const { database, context } = fixture();
    const first = new ToolDiscoveryService(database, async () => [definition]);
    await expect(
      first.resolve({ name: "write_report", arguments: {} }, context),
    ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
    expect(await first.search({ query: "write_report" }, context)).toMatchObject({
      tools: [definition],
    });
    const recreated = new ToolDiscoveryService(database, async () => [definition]);
    await expect(
      recreated.resolve({ name: "write_report", arguments: { content: "fixture" } }, context),
    ).resolves.toEqual({ name: "write_report", arguments: { content: "fixture" } });
  });
  it("rejects a different run, document or current definition", async () => {
    const { database, context } = fixture();
    const service = new ToolDiscoveryService(database, async () => [definition]);
    await service.search({ query: "write_report" }, context);
    const input = { name: "write_report", arguments: {} };
    await expect(
      service.resolve(input, { ...context, parentRunId: createId("run") }),
    ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
    await expect(
      service.resolve(input, { ...context, target: { ...context.target, documentId: "doc-2" } }),
    ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
    const changed = new ToolDiscoveryService(database, async () => [
      { ...definition, description: "changed" },
    ]);
    await expect(changed.resolve(input, context)).rejects.toMatchObject({
      code: "STALE_TOOL_DEFINITION",
    });
  });
  it("blocks non-main callers and recursive proxy discovery", async () => {
    const { database, context } = fixture();
    const service = new ToolDiscoveryService(database, async () => [
      { ...definition, name: "call_tool" },
    ]);
    await expect(
      service.search({ query: "call_tool" }, { ...context, source: "runtime" }),
    ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
    expect(await service.search({ query: "call_tool" }, context)).toMatchObject({ count: 0 });
  });
});
