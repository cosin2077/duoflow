import {
  createId,
  ToolCallSchema,
  ToolDefinitionSchema,
  toolDefinitionDigest,
} from "@web-assist/contracts";
import { describe, expect, it } from "vitest";

import { RpcClientError } from "../../platform/messaging/client";
import { resolveToolTimeoutMs, ToolDispatcher } from "./dispatcher";
import { GrantService } from "./grants";
import { ToolRegistry } from "./registry";

function definition(name: string, effect: "read" | "reversible-write" = "reversible-write") {
  return ToolDefinitionSchema.parse({
    name,
    description: "fixture",
    parameters: { type: "object", properties: {}, additionalProperties: false },
    capability: {
      scope: "page",
      effect,
      risk: effect === "read" ? "low" : "high",
      executor: "background",
      replay: "safe",
      permissions: [],
    },
    runtime: { outputTrust: "generated-data", timeoutMs: 10_000, surfaces: ["agent"] },
  });
}

async function callFor(definitionInput: ReturnType<typeof definition>, argumentsInput = {}) {
  return ToolCallSchema.parse({
    id: createId("tool"),
    runId: createId("run"),
    name: definitionInput.name,
    arguments: argumentsInput,
    capability: definitionInput.capability,
    definitionDigest: await toolDefinitionDigest(definitionInput),
    status: "planned",
    idempotencyKey: crypto.randomUUID(),
    createdAt: 1,
    updatedAt: 1,
  });
}

describe("RPC tool error propagation", () => {
  it("preserves the stale-document code without returning page error payloads", async () => {
    const tool = definition("page_snapshot", "read");
    const registry = new ToolRegistry().register(tool, async () => {
      throw new RpcClientError({
        code: "STALE_TARGET",
        message: "fixture-private-message",
        retryable: true,
        details: { body: "fixture-private-body" },
      });
    });
    const dispatcher = new ToolDispatcher(registry, new GrantService(memoryStorage()));
    await expect(
      dispatcher.dispatch(await callFor(tool), { site: "https://fixture.test", mode: "guarded" }),
    ).resolves.toMatchObject({
      ok: false,
      error: { code: "STALE_TARGET", message: "页面文档已更新，请重新读取", retryable: true },
    });
    const outcome = await dispatcher.dispatch(await callFor(tool), {
      site: "https://fixture.test",
      mode: "guarded",
    });
    expect(JSON.stringify(outcome)).not.toContain("fixture-private");
  });
});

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

  it("passes host-owned research task cycle identity to tool execution", async () => {
    const tool = definition("task_cycle_reader", "read");
    const registry = new ToolRegistry();
    let observedTaskCycleId: string | undefined;
    registry.register(tool, async (_call, context) => {
      observedTaskCycleId = context.taskCycleId;
      return { observation: "ok" };
    });
    const dispatcher = new ToolDispatcher(registry, new GrantService(memoryStorage()));

    await expect(
      dispatcher.dispatch(await callFor(tool), {
        mode: "autonomous",
        site: "https://example.test",
        surface: "agent",
        researchMode: true,
        taskCycleId: createId("message"),
      }),
    ).resolves.toMatchObject({ ok: true });
    expect(observedTaskCycleId).toMatch(/^message_/u);
  });
});

describe("explicit failure receipts", () => {
  it("reports returned ok:false as a failure while retaining its original receipt", async () => {
    const tool = definition("receipt", "read");
    const registry = new ToolRegistry();
    const receipt = JSON.stringify({
      ok: false,
      code: "not_found",
      error: "目标不存在",
      fileRef: "ref-original",
    });
    registry.register(tool, async () => ({ observation: receipt }));
    const dispatcher = new ToolDispatcher(registry, new GrantService(memoryStorage()));
    const result = await dispatcher.dispatch(await callFor(tool), {
      mode: "read_only",
      site: "https://example.test",
    });
    expect(result).toMatchObject({
      ok: false,
      observation: receipt,
      error: { message: "目标不存在" },
    });
  });
});

describe("full access policy", () => {
  it("bypasses ordinary guarded write approval only for the user main run", async () => {
    const write = definition("write_fixture");
    const registry = new ToolRegistry();
    let approvalGranted = false;
    registry.register(write, async (_call, context) => {
      approvalGranted = context.approvalGranted === true;
      return { observation: "ok" };
    });
    const dispatcher = new ToolDispatcher(registry, new GrantService(memoryStorage()));
    const call = await callFor(write);

    expect(
      dispatcher.requiresApproval(call, {
        mode: "guarded",
        site: "https://example.test",
        fullAccessEnabled: true,
        source: "user",
        surface: "agent",
      }),
    ).toBe(false);
    await expect(
      dispatcher.dispatch(call, {
        mode: "guarded",
        site: "https://example.test",
        fullAccessEnabled: true,
        source: "user",
        surface: "agent",
      }),
    ).resolves.toMatchObject({ ok: true });
    expect(approvalGranted).toBe(true);
  });

  it("keeps read-only and remote runs outside full access", async () => {
    const write = definition("write_fixture");
    const registry = new ToolRegistry();
    registry.register(write, async () => ({ observation: "unexpected" }));
    const dispatcher = new ToolDispatcher(registry, new GrantService(memoryStorage()));
    const call = await callFor(write);

    expect(
      dispatcher.requiresApproval(call, {
        mode: "read_only",
        site: "https://example.test",
        fullAccessEnabled: true,
        source: "user",
        surface: "agent",
      }),
    ).toBe(false);
    await expect(
      dispatcher.dispatch(call, {
        mode: "read_only",
        site: "https://example.test",
        fullAccessEnabled: true,
        source: "user",
        surface: "agent",
      }),
    ).resolves.toMatchObject({ ok: false, error: { code: "PERMISSION_DENIED" } });

    expect(
      dispatcher.requiresApproval(call, {
        mode: "guarded",
        site: "https://example.test",
        fullAccessEnabled: true,
        source: "server-remote",
        surface: "agent",
      }),
    ).toBe(true);

    expect(
      dispatcher.requiresApproval(call, {
        mode: "guarded",
        site: "https://example.test",
        fullAccessEnabled: true,
        surface: "agent",
      }),
    ).toBe(true);
  });

  it("always requires approval for manage_agent_config writes", async () => {
    const config = definition("manage_agent_config");
    const registry = new ToolRegistry();
    registry.register(config, async () => ({ observation: "unexpected" }));
    const dispatcher = new ToolDispatcher(registry, new GrantService(memoryStorage()));
    const call = await callFor(config, { action: "set", scope: "global", changes: {} });
    const context = {
      mode: "autonomous" as const,
      site: "https://example.test",
      fullAccessEnabled: true,
      source: "user" as const,
      surface: "agent" as const,
    };
    expect(dispatcher.requiresApproval(call, context)).toBe(true);
    await expect(dispatcher.dispatch(call, context)).resolves.toMatchObject({
      ok: false,
      error: { code: "APPROVAL_REQUIRED" },
    });
  });
});

function memoryStorage(): chrome.storage.StorageArea {
  const values = new Map<string, unknown>();
  return {
    get: async (keys?: string | string[] | object | null) => {
      if (typeof keys === "string") return { [keys]: values.get(keys) };
      if (Array.isArray(keys)) return Object.fromEntries(keys.map((key) => [key, values.get(key)]));
      return Object.fromEntries(values.entries());
    },
    set: async (items) => {
      for (const [key, value] of Object.entries(items)) values.set(key, value);
    },
    remove: async (keys) => {
      const list: string[] =
        typeof keys === "string" ? [keys] : Array.isArray(keys) ? (keys as string[]) : [];
      for (const key of list) values.delete(key);
    },
    clear: async () => values.clear(),
    getBytesInUse: async () => 0,
  } as chrome.storage.StorageArea;
}
