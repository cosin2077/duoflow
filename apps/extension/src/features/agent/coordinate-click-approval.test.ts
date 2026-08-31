import {
  createId,
  ToolCallSchema,
  ToolDefinitionSchema,
  toolDefinitionDigest,
} from "@web-assist/contracts";
import { describe, expect, it, vi } from "vitest";
import { evaluateCoordinateClickApproval } from "./coordinate-click-approval";
import type { PageCommandSender } from "./page-tools";

const definition = ToolDefinitionSchema.parse({
  name: "click_at",
  description: "Click a coordinate",
  parameters: { type: "object" },
  capability: {
    scope: "page",
    effect: "reversible-write",
    risk: "medium",
    executor: "content",
    replay: "reconcile",
    permissions: [],
  },
  runtime: { outputTrust: "page", timeoutMs: 30_000, surfaces: ["agent"] },
});

describe("evaluateCoordinateClickApproval", () => {
  it("requires guarded approval for a commit target and captures its exact identity", async () => {
    const send = vi.fn<PageCommandSender>(async () => ({
      hit: "button#submit",
      risk: "page-commit",
      targetToken: "target-token-1",
    }));
    const call = ToolCallSchema.parse({
      id: createId("tool"),
      runId: createId("run"),
      name: "click_at",
      arguments: { x: 20, y: 30 },
      capability: definition.capability,
      definitionDigest: await toolDefinitionDigest(definition),
      status: "planned",
      idempotencyKey: "coordinate-approval",
      createdAt: 1,
      updatedAt: 1,
    });
    const target = {
      tabId: 7,
      frameId: 0,
      documentId: "document-1",
      url: "https://example.test/checkout",
    };

    await expect(
      evaluateCoordinateClickApproval(send, call, { mode: "guarded", site: target.url, target }),
    ).resolves.toEqual({
      context: {
        kind: "click_at_target",
        documentId: "document-1",
        targetToken: "target-token-1",
        hit: "button#submit",
      },
    });
    expect(send).toHaveBeenCalledWith(target, {
      type: "resolveClickAt",
      x: 20,
      y: 30,
      space: "viewport",
    });
  });
});
