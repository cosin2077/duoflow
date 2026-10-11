import {
  AgentRunSchema,
  createId,
  type ToolCall,
  ToolDefinitionSchema,
  toolDefinitionDigest,
} from "@web-assist/contracts";
import { describe, expect, it, vi } from "vitest";

import { UiToolRunner } from "./ui-tool-runner";

function fixtureRun(tabId = 7) {
  return AgentRunSchema.parse({
    id: createId("run"),
    sessionId: createId("session"),
    conversationId: createId("conversation"),
    mode: "guarded",
    status: "completed",
    target: {
      tabId,
      frameId: 0,
      documentId: "document-1",
      url: "https://example.test/article",
    },
    revision: 1,
    eventSequence: 1,
    createdAt: 10,
    updatedAt: 20,
  });
}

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
    permissions: ["<all_urls>"],
  },
  runtime: { outputTrust: "web", timeoutMs: 60_000, surfaces: ["agent", "page-ui"] },
});

describe("UiToolRunner", () => {
  it("dispatches a same-tab UI action and persists its terminal ToolCall", async () => {
    const run = fixtureRun();
    const saved: ToolCall[] = [];
    const dispatch = vi.fn(async () => ({
      ok: true as const,
      observation: "search result",
      outputTrust: "web" as const,
    }));
    const runner = new UiToolRunner({
      getRun: vi.fn(async () => run),
      resolveDefinition: vi.fn(async () => definition),
      dispatch,
      save: vi.fn(async (call) => {
        saved.push(call);
      }),
      now: () => 100,
    });

    await expect(
      runner.run({
        runId: run.id,
        tabId: 7,
        name: "web_search",
        definitionDigest: await toolDefinitionDigest(definition),
        arguments: { query: "MV3" },
      }),
    ).resolves.toEqual({ observation: "search result" });
    expect(saved.map(({ status }) => status)).toEqual(["dispatched", "committed"]);
    expect(saved[1]).toMatchObject({
      runId: run.id,
      name: "web_search",
      arguments: { query: "MV3" },
      observation: "search result",
    });
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({ name: "web_search", status: "dispatched" }),
      {
        surface: "page-ui",
        source: "page-ui",
        mode: "guarded",
        site: "https://example.test/article",
        conversationId: run.conversationId,
        target: run.target,
      },
    );
  });

  it("rejects a UI action sent from another tab before tool resolution", async () => {
    const run = fixtureRun();
    const resolveDefinition = vi.fn();
    const runner = new UiToolRunner({
      getRun: vi.fn(async () => run),
      resolveDefinition,
      dispatch: vi.fn(),
      save: vi.fn(),
    });

    await expect(
      runner.run({
        runId: run.id,
        tabId: 8,
        name: "web_search",
        definitionDigest: await toolDefinitionDigest(definition),
        arguments: {},
      }),
    ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
    expect(resolveDefinition).not.toHaveBeenCalled();
  });

  it("rejects a stale UI action after the tool definition changes", async () => {
    const run = fixtureRun();
    const dispatch = vi.fn();
    const save = vi.fn();
    const runner = new UiToolRunner({
      getRun: vi.fn(async () => run),
      resolveDefinition: vi.fn(async () => definition),
      dispatch,
      save,
    });

    await expect(
      runner.run({
        runId: run.id,
        tabId: 7,
        name: "web_search",
        definitionDigest: "0".repeat(64),
        arguments: {},
      }),
    ).rejects.toMatchObject({ code: "STALE_TOOL_DEFINITION" });
    expect(save).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("rejects tools that do not expose the page-ui surface", async () => {
    const run = fixtureRun();
    const agentOnly = ToolDefinitionSchema.parse({
      ...definition,
      runtime: { ...definition.runtime, surfaces: ["agent"] },
    });
    const dispatch = vi.fn();
    const runner = new UiToolRunner({
      getRun: vi.fn(async () => run),
      resolveDefinition: vi.fn(async () => agentOnly),
      dispatch,
      save: vi.fn(),
    });

    await expect(
      runner.run({
        runId: run.id,
        tabId: 7,
        name: agentOnly.name,
        definitionDigest: await toolDefinitionDigest(agentOnly),
        arguments: {},
      }),
    ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
    expect(dispatch).not.toHaveBeenCalled();
  });
});
