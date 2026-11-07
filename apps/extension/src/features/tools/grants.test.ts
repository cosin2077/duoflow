import {
  ApprovalGrantIdSchema,
  canonicalSha256Digest,
  createId,
  domainError,
  RunModeSchema,
  ToolCallSchema,
  ToolDefinitionSchema,
  toolDefinitionDigest,
} from "@web-assist/contracts";
import { describe, expect, it, vi } from "vitest";

import { ToolDispatcher } from "./dispatcher";
import { approvalSitePattern, GrantService, type SessionStorageArea } from "./grants";
import { ToolRegistry, toolAbortSignal } from "./registry";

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
  runtime: { outputTrust: "page", timeoutMs: 30_000, surfaces: ["agent"] },
});
const submitDefinitionDigest = await toolDefinitionDigest(submitDefinition);

function call(approvalGrantId?: string) {
  return ToolCallSchema.parse({
    id: createId("tool"),
    runId: createId("run"),
    name: "form_submit",
    arguments: { confirmed: true },
    capability: submitDefinition.capability,
    definitionDigest: submitDefinitionDigest,
    status: "planned",
    idempotencyKey: crypto.randomUUID(),
    ...(approvalGrantId ? { approvalGrantId: ApprovalGrantIdSchema.parse(approvalGrantId) } : {}),
    createdAt: 1,
    updatedAt: 1,
  });
}

describe("ToolDispatcher grants", () => {
  it("binds exact approvals to parameters and the prepared snapshot", async () => {
    const grants = new GrantService(memoryStorage());
    const planned = call();
    const grant = await grants.issue({
      runId: planned.runId,
      sitePattern: "https://fixture.test/*",
      capabilities: [planned.name],
      definitionDigest: planned.definitionDigest,
      toolCallId: planned.id,
      requestDigest: await canonicalSha256Digest({
        arguments: planned.arguments,
        approvalContext: null,
      }),
      ttlMs: 10000,
      replayAllowed: false,
    });
    expect(await grants.verify(grant.id, planned, "https://fixture.test/page")).toBe(true);
    expect(await grants.verify(grant.id, planned, "https://fixture.test")).toBe(true);
    expect(await grants.verify(grant.id, planned, "https://fixture.test.evil.test/page")).toBe(
      false,
    );
    expect(
      await grants.verify(
        grant.id,
        { ...planned, arguments: { confirmed: false } },
        "https://fixture.test/page",
      ),
    ).toBe(false);
  });
  it("requires an exact-call grant for parameter-sensitive tools in autonomous mode", async () => {
    const execute = vi.fn(async () => ({ observation: "must not run" }));
    const registry = new ToolRegistry().register(
      submitDefinition,
      execute,
      undefined,
      (planned, context) =>
        context.mode === "autonomous" &&
        planned.arguments.destination === "cross-origin" &&
        planned.arguments.hasSecrets === true,
    );
    const dispatcher = new ToolDispatcher(registry, new GrantService(memoryStorage()));
    const sensitiveCall = ToolCallSchema.parse({
      ...call(),
      arguments: { destination: "cross-origin", hasSecrets: true },
    });

    expect(
      await dispatcher.requiresApproval(sensitiveCall, {
        mode: "autonomous",
        site: "https://example.test",
      }),
    ).toBe(true);
    await expect(
      dispatcher.dispatch(sensitiveCall, {
        mode: "autonomous",
        site: "https://example.test",
      }),
    ).resolves.toMatchObject({ ok: false, error: { code: "APPROVAL_REQUIRED" } });
    expect(execute).not.toHaveBeenCalled();
  });

  it("classifies each invocation before enforcing guarded and read-only policy", async () => {
    const dynamicDefinition = ToolDefinitionSchema.parse({
      ...submitDefinition,
      name: "manage_cookies",
      capability: {
        ...submitDefinition.capability,
        effect: "read",
        risk: "low",
        executor: "background",
        replay: "safe",
        permissions: ["cookies"],
      },
    });
    const execute = vi.fn(async (_call, context) => ({
      observation: context.approvalGranted ? "approved" : "read",
    }));
    const registry = new ToolRegistry().register(dynamicDefinition, execute, (planned) => {
      const action = String(planned.arguments.action ?? "list");
      if (action === "list" && planned.arguments.reveal !== true) {
        return dynamicDefinition.capability;
      }
      return {
        ...dynamicDefinition.capability,
        effect: action === "list" ? "read" : "external-write",
        risk: "high",
        replay: "never",
      };
    });
    const dispatcher = new ToolDispatcher(registry, new GrantService(memoryStorage()));
    const dynamicDigest = await toolDefinitionDigest(dynamicDefinition);
    const dynamicCall = (arguments_: Record<string, unknown>) =>
      ToolCallSchema.parse({
        ...call(),
        name: dynamicDefinition.name,
        arguments: arguments_,
        capability: dynamicDefinition.capability,
        definitionDigest: dynamicDigest,
      });

    expect(
      await dispatcher.requiresApproval(dynamicCall({ action: "list", reveal: true }), {
        mode: "read_only",
        site: "https://example.test",
      }),
    ).toBe(true);
    expect(
      await dispatcher.requiresApproval(
        dynamicCall({ action: "set", name: "sid", value: "secret" }),
        {
          mode: "read_only",
          site: "https://example.test",
        },
      ),
    ).toBe(false);

    await expect(
      dispatcher.dispatch(dynamicCall({ action: "list" }), {
        mode: "guarded",
        site: "https://example.test",
      }),
    ).resolves.toMatchObject({ ok: true, observation: "read" });
    await expect(
      dispatcher.dispatch(dynamicCall({ action: "list", reveal: true }), {
        mode: "guarded",
        site: "https://example.test",
      }),
    ).resolves.toMatchObject({ ok: false, error: { code: "APPROVAL_REQUIRED" } });
    await expect(
      dispatcher.dispatch(dynamicCall({ action: "set", name: "sid", value: "secret" }), {
        mode: "read_only",
        site: "https://example.test",
      }),
    ).resolves.toMatchObject({ ok: false, error: { code: "PERMISSION_DENIED" } });
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it("denies writes in read-only mode instead of turning them into approval requests", async () => {
    const execute = vi.fn(async () => ({ observation: "must not run" }));
    const dispatcher = new ToolDispatcher(
      new ToolRegistry().register(submitDefinition, execute),
      new GrantService(memoryStorage()),
    );

    await expect(
      dispatcher.dispatch(call(), {
        mode: RunModeSchema.parse("read_only"),
        site: "https://example.test",
      }),
    ).resolves.toMatchObject({ ok: false, error: { code: "PERMISSION_DENIED" } });
    expect(execute).not.toHaveBeenCalled();
  });

  it("allows the internal Agent status notebook exception in read-only and guarded modes", async () => {
    const statusDefinition = ToolDefinitionSchema.parse({
      name: "update_agent_status",
      description: "Update the current conversation status notebook",
      parameters: { type: "object", properties: {} },
      capability: {
        scope: "local",
        effect: "reversible-write",
        risk: "low",
        executor: "background",
        replay: "reconcile",
        permissions: [],
      },
      runtime: { outputTrust: "trusted-status", timeoutMs: 10_000, surfaces: ["agent"] },
    });
    const execute = vi.fn(async () => ({ observation: "ack" }));
    const registry = new ToolRegistry().register(statusDefinition, execute);
    const dispatcher = new ToolDispatcher(registry, new GrantService(memoryStorage()));
    const statusCall = ToolCallSchema.parse({
      ...call(),
      name: statusDefinition.name,
      capability: statusDefinition.capability,
      definitionDigest: await toolDefinitionDigest(statusDefinition),
    });

    expect(
      await dispatcher.requiresApproval(statusCall, {
        mode: RunModeSchema.parse("guarded"),
        site: "https://example.test",
      }),
    ).toBe(false);
    await expect(
      dispatcher.dispatch(statusCall, {
        mode: RunModeSchema.parse("read_only"),
        site: "https://example.test",
      }),
    ).resolves.toMatchObject({ ok: true, observation: "ack" });
    await expect(
      dispatcher.dispatch(statusCall, {
        mode: RunModeSchema.parse("guarded"),
        site: "https://example.test",
      }),
    ).resolves.toMatchObject({ ok: true, observation: "ack" });
    expect(execute).toHaveBeenCalledTimes(2);
  });

  it("still requires a grant for other guarded local reversible writes", async () => {
    const localDefinition = ToolDefinitionSchema.parse({
      name: "local_state_write",
      description: "Update local state",
      parameters: { type: "object", properties: {} },
      capability: {
        scope: "local",
        effect: "reversible-write",
        risk: "low",
        executor: "background",
        replay: "reconcile",
        permissions: [],
      },
      runtime: { outputTrust: "trusted-status", timeoutMs: 10_000, surfaces: ["agent"] },
    });
    const execute = vi.fn(async () => ({ observation: "must not run" }));
    const registry = new ToolRegistry().register(localDefinition, execute);
    const dispatcher = new ToolDispatcher(registry, new GrantService(memoryStorage()));
    const localCall = ToolCallSchema.parse({
      ...call(),
      name: localDefinition.name,
      capability: localDefinition.capability,
      definitionDigest: await toolDefinitionDigest(localDefinition),
    });

    await expect(
      dispatcher.dispatch(localCall, {
        mode: RunModeSchema.parse("guarded"),
        site: "https://example.test",
      }),
    ).resolves.toMatchObject({ ok: false, error: { code: "APPROVAL_REQUIRED" } });
    expect(execute).not.toHaveBeenCalled();
  });

  it("allows reversible writes but confirms external writes in guarded mode", async () => {
    const reversibleDefinition = ToolDefinitionSchema.parse({
      ...submitDefinition,
      name: "input_text",
      capability: {
        ...submitDefinition.capability,
        effect: "reversible-write",
        risk: "medium",
        replay: "reconcile",
      },
    });
    const reversibleCall = ToolCallSchema.parse({
      ...call(),
      name: reversibleDefinition.name,
      capability: reversibleDefinition.capability,
      definitionDigest: await toolDefinitionDigest(reversibleDefinition),
    });
    const reversibleExecute = vi.fn(async () => ({ observation: "typed" }));
    const registry = new ToolRegistry()
      .register(reversibleDefinition, reversibleExecute)
      .register(submitDefinition, async () => ({ observation: "submitted" }));
    const dispatcher = new ToolDispatcher(registry, new GrantService(memoryStorage()));
    const guarded = RunModeSchema.parse("guarded");

    await expect(
      dispatcher.dispatch(reversibleCall, { mode: guarded, site: "https://example.test" }),
    ).resolves.toMatchObject({ ok: true, observation: "typed" });
    await expect(
      dispatcher.dispatch(call(), { mode: guarded, site: "https://example.test" }),
    ).resolves.toMatchObject({ ok: false, error: { code: "APPROVAL_REQUIRED" } });
  });

  it("allows an acknowledged permission domain to execute without per-call approval in autonomous mode", async () => {
    const execute = vi.fn(async (_call, context) => ({
      observation: context.approvalGranted ? "authorized" : "missing policy authorization",
    }));
    const dispatcher = new ToolDispatcher(
      new ToolRegistry().register(submitDefinition, execute),
      new GrantService(memoryStorage()),
    );

    await expect(
      dispatcher.dispatch(call(), {
        mode: RunModeSchema.parse("autonomous"),
        site: "https://example.test",
      }),
    ).resolves.toMatchObject({ ok: true, observation: "authorized" });
  });

  it("passes the active run signal into tool execution", async () => {
    const registry = new ToolRegistry();
    const execute = vi.fn(async () => ({ observation: "ok" }));
    registry.register(submitDefinition, execute);
    const signal = new AbortController().signal;
    const dispatcher = new ToolDispatcher(registry, new GrantService(memoryStorage()));

    await dispatcher.dispatch(call(), {
      mode: "autonomous",
      site: "https://example.test",
      signal,
    });

    expect(execute).toHaveBeenCalledWith(
      expect.any(Object),
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
  });

  it("rejects a planned built-in tool after its permission domain is revoked", async () => {
    const execute = vi.fn(async () => ({ observation: "submitted" }));
    const registry = new ToolRegistry().register(submitDefinition, execute);
    const dispatcher = new ToolDispatcher(
      registry,
      new GrantService(memoryStorage()),
      undefined,
      async () => false,
    );

    const result = await dispatcher.dispatch(call(), {
      mode: "autonomous",
      site: "https://example.test",
    });

    expect(result).toMatchObject({ ok: false, error: { code: "PERMISSION_DENIED" } });
    expect(execute).not.toHaveBeenCalled();
  });

  it("aborts a pending visual request when the active run stops before its timeout", async () => {
    const controller = new AbortController();
    const signal = toolAbortSignal(
      { site: "https://example.test", signal: controller.signal },
      60_000,
    );
    const pending = new Promise<void>((_resolve, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    });

    controller.abort(new DOMException("Run stopped", "AbortError"));

    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(signal.aborted).toBe(true);
  });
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
      definitionDigest: await toolDefinitionDigest(dynamicDefinition),
    });
    const grant = await grants.issue({
      runId: original.runId,
      sitePattern: "https://example.test",
      capabilities: [original.name],
      definitionDigest: original.definitionDigest,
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
        mode: "guarded",
        site: "https://example.test/page",
      }),
    ).resolves.toEqual({ ok: true, observation: "dynamic result", outputTrust: "page" });
    expect(resolve).toHaveBeenCalledWith("custom_submit", {
      mode: "guarded",
      site: "https://example.test/page",
      signal: expect.any(AbortSignal),
    });
    expect(execute).toHaveBeenCalledWith(
      approved,
      expect.objectContaining({
        approvalGranted: true,
        site: "https://example.test/page",
        signal: expect.any(AbortSignal),
      }),
    );
  });

  it("rejects a model-authored confirmation value", async () => {
    const execute = vi.fn(async () => ({ observation: "submitted" }));
    const registry = new ToolRegistry().register(submitDefinition, execute);
    const dispatcher = new ToolDispatcher(registry, new GrantService(memoryStorage()));

    const result = await dispatcher.dispatch(call(), {
      mode: "guarded",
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
      mode: "guarded",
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
      definitionDigest: original.definitionDigest,
      toolCallId: original.id,
      ttlMs: 1_000,
      replayAllowed: false,
    });
    const approved = ToolCallSchema.parse({ ...original, approvalGrantId: grant.id });
    const execute = vi.fn(async () => ({ observation: "submitted" }));
    const registry = new ToolRegistry().register(submitDefinition, execute);
    const dispatcher = new ToolDispatcher(registry, grants);

    const result = await dispatcher.dispatch(approved, {
      mode: "guarded",
      site: "https://example.test/path",
    });

    expect(result).toEqual({ ok: true, observation: "submitted", outputTrust: "page" });
    expect(execute).toHaveBeenCalledWith(
      approved,
      expect.objectContaining({
        approvalGranted: true,
        site: "https://example.test/path",
        signal: expect.any(AbortSignal),
      }),
    );
  });

  it("rejects an expired or wrong-site grant", async () => {
    let now = 100;
    const grants = new GrantService(memoryStorage(), () => now);
    const original = call();
    const grant = await grants.issue({
      runId: original.runId,
      sitePattern: "https://allowed.test",
      capabilities: [original.name],
      definitionDigest: original.definitionDigest,
      ttlMs: 10,
      replayAllowed: false,
    });
    const approved = ToolCallSchema.parse({ ...original, approvalGrantId: grant.id });
    now = 200;

    await expect(grants.verify(grant.id, approved, "https://allowed.test")).resolves.toBe(false);
    now = 105;
    await expect(grants.verify(grant.id, approved, "https://other.test")).resolves.toBe(false);
  });

  it("binds about:blank approval grants to that exact opaque URL", async () => {
    const grants = new GrantService(memoryStorage(), () => 100);
    const original = call();
    const grant = await grants.issue({
      runId: original.runId,
      sitePattern: approvalSitePattern("about:blank"),
      capabilities: [original.name],
      definitionDigest: original.definitionDigest,
      toolCallId: original.id,
      ttlMs: 10_000,
      replayAllowed: false,
    });
    const approved = ToolCallSchema.parse({ ...original, approvalGrantId: grant.id });

    await expect(grants.verify(grant.id, approved, "about:blank")).resolves.toBe(true);
    await expect(grants.verify(grant.id, approved, "about:srcdoc")).resolves.toBe(false);
    expect(() => approvalSitePattern("data:text/html,opaque")).toThrow();
  });

  it("consumes a one-shot grant on dispatch and never reuses it", async () => {
    const grants = new GrantService(memoryStorage(), () => 100);
    const original = call();
    const grant = await grants.issue({
      runId: original.runId,
      sitePattern: "https://example.test",
      capabilities: [original.name],
      definitionDigest: original.definitionDigest,
      toolCallId: original.id,
      ttlMs: 10_000,
      replayAllowed: false,
    });
    const approved = ToolCallSchema.parse({ ...original, approvalGrantId: grant.id });
    const execute = vi.fn(async () => ({ observation: "submitted" }));
    const registry = new ToolRegistry().register(submitDefinition, execute);
    const dispatcher = new ToolDispatcher(registry, grants);

    await expect(
      dispatcher.dispatch(approved, { mode: "guarded", site: "https://example.test/path" }),
    ).resolves.toMatchObject({ ok: true });
    // 一次性授权用掉即失效：session storage 里不再留着，第二次调用拿不到授权。
    await expect(grants.verify(grant.id, approved, "https://example.test/path")).resolves.toBe(
      false,
    );
    await expect(
      dispatcher.dispatch(approved, { mode: "guarded", site: "https://example.test/path" }),
    ).resolves.toMatchObject({ ok: false, error: { code: "APPROVAL_REQUIRED" } });
  });

  it("does not execute when one-shot grant removal fails", async () => {
    const storage = memoryStorage();
    const remove = storage.remove.bind(storage);
    let failRemoval = true;
    storage.remove = async (key) => {
      if (failRemoval && key.startsWith("web-assist.grant.")) {
        failRemoval = false;
        throw new Error("session storage is unavailable");
      }
      await remove(key);
    };
    const grants = new GrantService(storage, () => 100);
    const original = call();
    const grant = await grants.issue({
      runId: original.runId,
      sitePattern: "https://example.test",
      capabilities: [original.name],
      definitionDigest: original.definitionDigest,
      toolCallId: original.id,
      ttlMs: 10_000,
      replayAllowed: false,
    });
    const approved = ToolCallSchema.parse({ ...original, approvalGrantId: grant.id });
    const execute = vi.fn(async () => ({ observation: "submitted" }));
    const dispatcher = new ToolDispatcher(
      new ToolRegistry().register(submitDefinition, execute),
      grants,
    );

    await expect(
      dispatcher.dispatch(approved, { mode: "guarded", site: "https://example.test" }),
    ).resolves.toMatchObject({ ok: false, error: { code: "APPROVAL_REQUIRED" } });
    expect(execute).not.toHaveBeenCalled();

    await expect(
      dispatcher.dispatch(approved, { mode: "guarded", site: "https://example.test" }),
    ).resolves.toMatchObject({ ok: true });
    expect(execute).toHaveBeenCalledOnce();
  });

  it("atomically allows only one concurrent dispatch to consume a one-shot grant", async () => {
    const storage = memoryStorage();
    const grants = new GrantService(storage, () => 100);
    const original = call();
    const grant = await grants.issue({
      runId: original.runId,
      sitePattern: "https://example.test",
      capabilities: [original.name],
      definitionDigest: original.definitionDigest,
      toolCallId: original.id,
      ttlMs: 10_000,
      replayAllowed: false,
    });
    const approved = ToolCallSchema.parse({ ...original, approvalGrantId: grant.id });
    const get = storage.get.bind(storage);
    let grantReads = 0;
    let releaseReads: (() => void) | undefined;
    const bothVerified = new Promise<void>((resolve) => {
      releaseReads = resolve;
    });
    storage.get = async (key) => {
      if (key.startsWith("web-assist.grant.")) {
        grantReads += 1;
        if (grantReads === 2) releaseReads?.();
        await bothVerified;
      }
      return get(key);
    };
    const execute = vi.fn(async () => ({ observation: "submitted" }));
    const dispatcher = new ToolDispatcher(
      new ToolRegistry().register(submitDefinition, execute),
      grants,
    );

    const results = await Promise.all([
      dispatcher.dispatch(approved, { mode: "guarded", site: "https://example.test" }),
      dispatcher.dispatch(approved, { mode: "guarded", site: "https://example.test" }),
    ]);

    expect(results.filter((result) => result.ok)).toHaveLength(1);
    expect(results.filter((result) => !result.ok)).toMatchObject([
      { ok: false, error: { code: "APPROVAL_REQUIRED" } },
    ]);
    expect(execute).toHaveBeenCalledOnce();
  });

  it("keeps a replayable grant after it authorizes a call", async () => {
    const grants = new GrantService(memoryStorage(), () => 100);
    const original = call();
    const grant = await grants.issue({
      runId: original.runId,
      sitePattern: "https://example.test",
      capabilities: [original.name],
      definitionDigest: original.definitionDigest,
      ttlMs: 10_000,
      replayAllowed: true,
    });
    const approved = ToolCallSchema.parse({ ...original, approvalGrantId: grant.id });

    await grants.consume(grant.id);
    await expect(grants.verify(grant.id, approved, "https://example.test/path")).resolves.toBe(
      true,
    );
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
      definitionDigest: await toolDefinitionDigest(definition),
    });

    await expect(
      dispatcher.dispatch(tool, { mode: "guarded", site: "https://example.test" }),
    ).resolves.toEqual({
      ok: false,
      error: domainError("STALE_TARGET", "The document was replaced", true),
    });
  });

  it.each([
    ["description", { ...submitDefinition, description: "Submit the current checkout form" }],
    [
      "parameters",
      {
        ...submitDefinition,
        parameters: { type: "object", properties: { confirmed: { type: "boolean" } } },
      },
    ],
    [
      "capability",
      {
        ...submitDefinition,
        capability: { ...submitDefinition.capability, risk: "critical" as const },
      },
    ],
    [
      "runtime",
      {
        ...submitDefinition,
        runtime: { ...submitDefinition.runtime, timeoutMs: 31_000 },
      },
    ],
  ])("rejects a planned call after the registered %s changes", async (_field, changed) => {
    const execute = vi.fn(async () => ({ observation: "must not run" }));
    const registry = new ToolRegistry().register(ToolDefinitionSchema.parse(changed), execute);
    const dispatcher = new ToolDispatcher(registry, new GrantService(memoryStorage()));

    await expect(
      dispatcher.dispatch(call(), { mode: "autonomous", site: "https://example.test" }),
    ).resolves.toMatchObject({
      ok: false,
      error: { code: "STALE_TOOL_DEFINITION" },
    });
    expect(execute).not.toHaveBeenCalled();
  });

  it("rejects replaying an exact-call grant against a different definition digest", async () => {
    const storage = memoryStorage();
    const grants = new GrantService(storage, () => 100);
    const original = call();
    const grant = await grants.issue({
      runId: original.runId,
      sitePattern: "https://example.test",
      capabilities: [original.name],
      toolCallId: original.id,
      definitionDigest: original.definitionDigest,
      ttlMs: 1_000,
      replayAllowed: false,
    });
    const changedDefinition = ToolDefinitionSchema.parse({
      ...submitDefinition,
      description: "Submit a changed form",
    });
    const replay = ToolCallSchema.parse({
      ...original,
      approvalGrantId: grant.id,
      definitionDigest: await toolDefinitionDigest(changedDefinition),
    });

    await expect(grants.verify(grant.id, replay, "https://example.test")).resolves.toBe(false);
  });

  it("returns TOOL_TIMEOUT and ignores an executor result that arrives after the deadline", async () => {
    const definition = ToolDefinitionSchema.parse({
      ...submitDefinition,
      capability: { ...submitDefinition.capability, effect: "read", risk: "low" },
      runtime: { ...submitDefinition.runtime, timeoutMs: 100 },
    });
    const execute = vi.fn(
      async () =>
        new Promise<{ observation: string }>((resolve) => {
          setTimeout(() => resolve({ observation: "late success" }), 150);
        }),
    );
    const dispatcher = new ToolDispatcher(
      new ToolRegistry().register(definition, execute),
      new GrantService(memoryStorage()),
    );
    const planned = ToolCallSchema.parse({
      ...call(),
      capability: definition.capability,
      definitionDigest: await toolDefinitionDigest(definition),
    });

    await expect(
      dispatcher.dispatch(planned, { mode: "guarded", site: "https://example.test" }),
    ).resolves.toMatchObject({ ok: false, error: { code: "TOOL_TIMEOUT" } });
  });

  it("returns ABORTED when an executor catches run abort and resolves late", async () => {
    const controller = new AbortController();
    const definition = ToolDefinitionSchema.parse({
      ...submitDefinition,
      capability: { ...submitDefinition.capability, effect: "read", risk: "low" },
    });
    const execute = vi.fn(
      async (_call, context) =>
        new Promise<{ observation: string }>((resolve) => {
          context.signal?.addEventListener(
            "abort",
            () => setTimeout(() => resolve({ observation: "ignored late success" }), 5),
            { once: true },
          );
        }),
    );
    const dispatcher = new ToolDispatcher(
      new ToolRegistry().register(definition, execute),
      new GrantService(memoryStorage()),
    );
    const planned = ToolCallSchema.parse({
      ...call(),
      capability: definition.capability,
      definitionDigest: await toolDefinitionDigest(definition),
    });
    const pending = dispatcher.dispatch(planned, {
      mode: "guarded",
      site: "https://example.test",
      signal: controller.signal,
    });

    controller.abort(new DOMException("Run stopped", "AbortError"));

    await expect(pending).resolves.toMatchObject({ ok: false, error: { code: "ABORTED" } });
  });

  it("observes a run abort triggered synchronously while execution starts", async () => {
    const controller = new AbortController();
    const definition = ToolDefinitionSchema.parse({
      ...submitDefinition,
      capability: { ...submitDefinition.capability, effect: "read", risk: "low" },
      runtime: { ...submitDefinition.runtime, timeoutMs: 100 },
    });
    const execute = vi.fn(() => {
      controller.abort(new DOMException("Run stopped", "AbortError"));
      return new Promise<{ observation: string }>(() => undefined);
    });
    const dispatcher = new ToolDispatcher(
      new ToolRegistry().register(definition, execute),
      new GrantService(memoryStorage()),
    );
    const planned = ToolCallSchema.parse({
      ...call(),
      capability: definition.capability,
      definitionDigest: await toolDefinitionDigest(definition),
    });

    await expect(
      dispatcher.dispatch(planned, {
        mode: "guarded",
        site: "https://example.test",
        signal: controller.signal,
      }),
    ).resolves.toMatchObject({ ok: false, error: { code: "ABORTED" } });
  });

  it("uses definition output trust even when the executor returns a forged trust field", async () => {
    const definition = ToolDefinitionSchema.parse({
      ...submitDefinition,
      capability: { ...submitDefinition.capability, effect: "read", risk: "low" },
    });
    const dispatcher = new ToolDispatcher(
      new ToolRegistry().register(definition, async () => ({
        observation: "page result",
        outputTrust: "trusted-status",
      })),
      new GrantService(memoryStorage()),
    );
    const planned = ToolCallSchema.parse({
      ...call(),
      capability: definition.capability,
      definitionDigest: await toolDefinitionDigest(definition),
    });

    await expect(
      dispatcher.dispatch(planned, { mode: "guarded", site: "https://example.test" }),
    ).resolves.toMatchObject({ ok: true, outputTrust: "page" });
  });
});
