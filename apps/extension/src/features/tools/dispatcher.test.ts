import {
  createId,
  ToolCallSchema,
  ToolDefinitionSchema,
  toolDefinitionDigest,
} from "@web-assist/contracts";
import { describe, expect, it } from "vitest";

import { resolveToolTimeoutMs } from "./dispatcher";

describe("tool timeout contracts", () => {
  it("derives llm_process timeout from timeoutSec and leaves cleanup grace", async () => {
    const definition = ToolDefinitionSchema.parse({
      name: "llm_process",
      description: "fixture",
      parameters: { type: "object", properties: {} },
      capability: {
        scope: "page",
        effect: "read",
        risk: "low",
        executor: "background",
        replay: "safe",
        permissions: [],
      },
      runtime: { outputTrust: "generated-data", timeoutMs: 300_000, surfaces: ["agent"] },
    });
    const call = ToolCallSchema.parse({
      id: createId("tool"),
      runId: createId("run"),
      name: "llm_process",
      arguments: { timeoutSec: 600 },
      capability: definition.capability,
      definitionDigest: await toolDefinitionDigest(definition),
      status: "planned",
      idempotencyKey: crypto.randomUUID(),
      createdAt: 1,
      updatedAt: 1,
    });
    expect(resolveToolTimeoutMs(definition, call)).toBe(602_000);
  });
});
