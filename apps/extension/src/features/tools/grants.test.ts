import {
  ApprovalGrantIdSchema,
  createId,
  domainError,
  ToolCallSchema,
  ToolDefinitionSchema,
} from "@web-assist/contracts";
import { describe, expect, it, vi } from "vitest";

import { ToolDispatcher } from "./dispatcher";
import { GrantService, type SessionStorageArea } from "./grants";
import { ToolRegistry } from "./registry";

function memoryStorage(): SessionStorageArea {
  const values: Record<string, unknown> = {};
  return {
    async get(key) {
      return key in values ? { [key]: values[key] } : {};
    },
    async set(items) {
      Object.assign(values, items);
    },
    async remove(key) {
      delete values[key];
    },
  };
}

const submitDefinition = ToolDefinitionSchema.parse({
  name: "form_submit",
  description: "Submit the current form",
  parameters: { type: "object", properties: {} },
  capability: {
    scope: "network",
    effect: "external-write",
    risk: "high",
    executor: "content",
    replay: "never",
    permissions: [],
  },
});

function call(approvalGrantId?: string) {
  return ToolCallSchema.parse({
    id: createId("tool"),
    runId: createId("run"),
    name: "form_submit",
    arguments: { confirmed: true },
    capability: submitDefinition.capability,
    status: "planned",
    idempotencyKey: crypto.randomUUID(),
    ...(approvalGrantId ? { approvalGrantId: ApprovalGrantIdSchema.parse(approvalGrantId) } : {}),
    createdAt: 1,
    updatedAt: 1,
  });
}

describe("ToolDispatcher grants", () => {
  it("resolves a configured dynamic tool without allowing it to shadow the registry", async () => {
    const dynamicDefinition = ToolDefinitionSchema.parse({
      ...submitDefinition,
      name: "custom_submit",
      capability: { ...submitDefinition.capability, risk: "critical", executor: "user-script" },
    });
    const storage = memoryStorage();
    const grants = new GrantService(storage, () => 100);
    const original = ToolCallSchema.parse({
      ...call(),
      name: dynamicDefinition.name,
      capability: dynamicDefinition.capability,
    });
    const grant = await grants.issue({
      runId: original.runId,
      sitePattern: "https://example.test",
      capabilities: [original.name],
      toolCallId: original.id,
      ttlMs: 1_000,
      replayAllowed: false,
    });
    const approved = ToolCallSchema.parse({ ...original, approvalGrantId: grant.id });
    const execute = vi.fn(async () => ({ observation: "dynamic result" }));
    const resolve = vi.fn(async () => ({ definition: dynamicDefinition, execute }));
    const dispatcher = new ToolDispatcher(new ToolRegistry(), grants, resolve);

    await expect(
      dispatcher.dispatch(approved, {
        mode: "autonomous",
        site: "https://example.test/page",
      }),
    ).resolves.toEqual({ ok: true, observation: "dynamic result" });
    expect(resolve).toHaveBeenCalledWith("custom_submit", {
      mode: "autonomous",
      site: "https://example.test/page",
    });
    expect(execute).toHaveBeenCalledWith(approved, {
      approvalGranted: true,
      site: "https://example.test/page",
    });
  });

  it("rejects a model-authored confirmation value", async () => {
    const execute = vi.fn(async () => ({ observation: "submitted" }));
    const registry = new ToolRegistry().register(submitDefinition, execute);
    const dispatcher = new ToolDispatcher(registry, new GrantService(memoryStorage()));

    const result = await dispatcher.dispatch(call(), {
      mode: "autonomous",
      site: "https://example.test",
    });

    expect(result).toMatchObject({ ok: false, error: { code: "APPROVAL_REQUIRED" } });
    expect(execute).not.toHaveBeenCalled();
  });

  it("rejects a random grant ID that is absent from trusted storage", async () => {
    const registry = new ToolRegistry().register(submitDefinition, async () => ({
      observation: "submitted",
    }));
    const dispatcher = new ToolDispatcher(registry, new GrantService(memoryStorage()));

    const result = await dispatcher.dispatch(call(createId("grant")), {
      mode: "autonomous",
      site: "https://example.test",
    });

    expect(result).toMatchObject({ ok: false, error: { code: "APPROVAL_REQUIRED" } });
  });

  it("accepts a signed run, site, capability, and tool-scoped grant", async () => {
    const storage = memoryStorage();
    const grants = new GrantService(storage, () => 100);
    const original = call();
    const grant = await grants.issue({
      runId: original.runId,
      sitePattern: "https://example.test",
      capabilities: [original.name],
      toolCallId: original.id,
      ttlMs: 1_000,
      replayAllowed: false,
    });
    const approved = ToolCallSchema.parse({ ...original, approvalGrantId: grant.id });
    const execute = vi.fn(async () => ({ observation: "submitted" }));
    const registry = new ToolRegistry().register(submitDefinition, execute);
    const dispatcher = new ToolDispatcher(registry, grants);

    const result = await dispatcher.dispatch(approved, {
      mode: "autonomous",
      site: "https://example.test/path",
    });

    expect(result).toEqual({ ok: true, observation: "submitted" });
    expect(execute).toHaveBeenCalledWith(approved, {
      approvalGranted: true,
      site: "https://example.test/path",
    });
  });

  it("rejects an expired or wrong-site grant", async () => {
    let now = 100;
    const grants = new GrantService(memoryStorage(), () => now);
    const original = call();
    const grant = await grants.issue({
      runId: original.runId,
      sitePattern: "https://allowed.test",
      capabilities: [original.name],
      ttlMs: 10,
      replayAllowed: false,
    });
    const approved = ToolCallSchema.parse({ ...original, approvalGrantId: grant.id });
    now = 200;

    await expect(grants.verify(grant.id, approved, "https://allowed.test")).resolves.toBe(false);
    now = 105;
    await expect(grants.verify(grant.id, approved, "https://other.test")).resolves.toBe(false);
  });

  it("preserves a typed execution failure for the agent to recover from", async () => {
    const definition = ToolDefinitionSchema.parse({
      ...submitDefinition,
      name: "page_snapshot",
      capability: {
        ...submitDefinition.capability,
        effect: "read",
        risk: "low",
        replay: "safe",
      },
    });
    const registry = new ToolRegistry().register(definition, async () => {
      throw domainError("STALE_TARGET", "The document was replaced", true);
    });
    const dispatcher = new ToolDispatcher(registry, new GrantService(memoryStorage()));
    const tool = ToolCallSchema.parse({
      ...call(),
      name: definition.name,
      capability: definition.capability,
    });

    await expect(
      dispatcher.dispatch(tool, { mode: "autonomous", site: "https://example.test" }),
    ).resolves.toEqual({
      ok: false,
      error: domainError("STALE_TARGET", "The document was replaced", true),
    });
  });
});
