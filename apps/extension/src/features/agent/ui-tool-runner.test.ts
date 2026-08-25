import {
  AgentRunSchema,
  createId,
  type ToolCall,
  ToolDefinitionSchema,
} from "@web-assist/contracts";
import { describe, expect, it, vi } from "vitest";

import { UiToolRunner } from "./ui-tool-runner";

function fixtureRun(tabId = 7) {
  return AgentRunSchema.parse({
    id: createId("run"),
    sessionId: createId("session"),
    conversationId: createId("conversation"),
    mode: "autonomous",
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
});

describe("UiToolRunner", () => {
  it("dispatches a same-tab UI action and persists its terminal ToolCall", async () => {
    const run = fixtureRun();
    const saved: ToolCall[] = [];
    const dispatch = vi.fn(async () => ({ ok: true as const, observation: "search result" }));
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
      { mode: "autonomous", site: "https://example.test/article", target: run.target },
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
      runner.run({ runId: run.id, tabId: 8, name: "web_search", arguments: {} }),
    ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
    expect(resolveDefinition).not.toHaveBeenCalled();
  });
});
