import "fake-indexeddb/auto";
import {
  CustomToolSchema,
  SettingsSnapshotSchema,
  StoredSkillSchema,
  ToolCallSchema,
  toolDefinitionDigest,
} from "@web-assist/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WebAssistDatabase } from "../../platform/storage/database";
import { SettingsStore } from "../../platform/storage/settings";
import { ToolDispatcher } from "../tools/dispatcher";
import { type ToolExecutionContext, ToolRegistry } from "../tools/registry";
import type { AgentConfigSettingsAdapter } from "./agent-config-tools";
import { registerExtensionManagementTools } from "./extension-management-tools";
import { FileSystemService } from "./file-system";
import { buildAgentRuntimeCustomization } from "./runtime-customization";

const secret = "fixture-private-value";
const sample = () =>
  CustomToolSchema.parse({
    name: "fixture_tool",
    description: "Sample",
    implementation: `async args => { const token='${secret}'; return args.value; }`,
    runtime: "page",
    connectOrigins: [],
  });
const databases: WebAssistDatabase[] = [];
afterEach(async () => {
  for (const database of databases.splice(0)) await database.delete();
});
function setup(withDatabase = false) {
  let current = SettingsSnapshotSchema.parse({
    providers: { profiles: [] },
    extensions: {
      globalToolsRaw: JSON.stringify([sample()]),
      systemPrompt: "global prompt",
      sitePrompts: { "example.test": "site prompt" },
      systemPromptOverrides: { "example.test": "legacy prompt" },
    },
  });
  let fail = false;
  const store = new SettingsStore({
    get: async (key) => ({ [key]: current }),
    set: async (items) => {
      if (fail) throw new Error("save failed");
      current = SettingsSnapshotSchema.parse(Object.values(items)[0]);
    },
    remove: async () => undefined,
    setAccessLevel: async () => undefined,
  });
  const adapter: AgentConfigSettingsAdapter = {
    load: () => store.getSnapshot(),
    updateSnapshot: (update) => store.updateSnapshotForAgentConfig(update),
    saveProvider: vi.fn(),
    saveAgent: vi.fn(),
    saveCapabilities: vi.fn(),
    saveExtensions: vi.fn(),
    saveServices: vi.fn(),
  };
  const database = withDatabase
    ? new WebAssistDatabase(`tool-manager-${crypto.randomUUID()}`)
    : undefined;
  if (database) databases.push(database);
  const filesystem = database ? new FileSystemService(database) : undefined;
  const registry = registerExtensionManagementTools(
    new ToolRegistry(),
    adapter,
    filesystem,
    database,
  );
  const context: ToolExecutionContext = {
    site: "https://example.test/path",
    source: "user",
    surface: "agent",
    approvalGranted: true,
  };
  const run = async (
    name: string,
    arguments_: Record<string, unknown>,
    override: Partial<ToolExecutionContext> = {},
  ) => {
    const tool = registry.get(name);
    if (!tool) throw new Error("not registered");
    const call = ToolCallSchema.parse({
      id: `tool_${crypto.randomUUID()}`,
      runId: `run_${crypto.randomUUID()}`,
      status: "planned",
      createdAt: Date.now(),
      updatedAt: Date.now(),
      name,
      arguments: arguments_,
      definitionDigest: await toolDefinitionDigest(tool.definition),
      capability: tool.definition.capability,
      idempotencyKey: "key",
    });
    return JSON.parse((await tool.execute(call, { ...context, ...override })).observation);
  };
  return {
    run,
    database,
    filesystem,
    current: () => current,
    fail: () => {
      fail = true;
    },
    registry,
    context,
  };
}

describe("independent extension managers", () => {
  it("lists metadata and returns a protected editable definition", async () => {
    const { run } = setup();
    const listed = await run("manage_tools", { action: "list" });
    expect(listed.tools).toHaveLength(1);
    expect(JSON.stringify(listed)).not.toContain(secret);
    expect(JSON.stringify(listed)).not.toContain("implementation");
    const got = await run("manage_tools", {
      action: "get",
      name: "fixture_tool",
      scope: "global",
      view: "source",
    });
    expect(got.implementation).toContain("__WA_KEEP_");
    expect(JSON.stringify(got)).not.toContain(secret);
  });
  it("updates preserved credentials and rejects stale versions and missing/duplicated markers", async () => {
    const { run, current } = setup();
    const got = await run("manage_tools", {
      action: "get",
      name: "fixture_tool",
      scope: "global",
      view: "source",
    });
    const request = {
      action: "update",
      scope: "global",
      name: got.name,
      expectedVersion: got.version,
      expectedRevision: got.revision,
      sourceEditToken: got.sourceEditToken,
      changes: { implementation: got.implementation.replace("args.value", "args.value + 1") },
    };
    await run("manage_tools", request);
    expect(current().extensions.globalToolsRaw).toContain(secret);
    expect(current().extensions.globalToolsRaw).toContain("args.value + 1");
    await expect(run("manage_tools", request)).rejects.toThrow("版本");
    const fresh = await run("manage_tools", {
      action: "get",
      scope: "global",
      name: got.name,
      view: "source",
    });
    await expect(
      run("manage_tools", {
        ...request,
        expectedVersion: fresh.version,
        expectedRevision: fresh.revision,
        sourceEditToken: fresh.sourceEditToken,
        changes: { implementation: "async()=>1" },
      }),
    ).rejects.toThrow("一次");
  });
  it("serializes same-revision writers, preserves other domains, and retains old data when storage fails", async () => {
    const { run, current, fail } = setup();
    const got = await run("manage_tools", {
      action: "get",
      name: "fixture_tool",
      scope: "global",
      view: "metadata",
    });
    const request = {
      action: "disable",
      name: got.name,
      scope: "global",
      expectedVersion: got.version,
      expectedRevision: got.revision,
    };
    const results = await Promise.allSettled([
      run("manage_tools", request),
      run("manage_tools", request),
    ]);
    expect(results.filter(({ status }) => status === "fulfilled")).toHaveLength(1);
    expect(current().extensions.systemPrompt).toBe("global prompt");
    const disabled = await run("manage_tools", {
      action: "get",
      name: got.name,
      scope: "global",
      view: "metadata",
    });
    const before = current();
    fail();
    await expect(
      run("manage_tools", {
        ...request,
        action: "enable",
        expectedVersion: disabled.version,
        expectedRevision: disabled.revision,
      }),
    ).rejects.toThrow("save failed");
    expect(current()).toEqual(before);
  });
  it("does not execute validation code and excludes disabled tools from runtime", async () => {
    const { run, current } = setup();
    expect(
      await run("manage_tools", {
        action: "validate",
        scope: "global",
        tool: { ...sample(), implementation: "(()=>{throw Error('evaluated')})()" },
      }),
    ).toMatchObject({ valid: false, executed: false });
    const got = await run("manage_tools", {
      action: "get",
      name: "fixture_tool",
      scope: "global",
      view: "metadata",
    });
    await run("manage_tools", {
      action: "disable",
      name: got.name,
      scope: "global",
      expectedVersion: got.version,
      expectedRevision: got.revision,
    });
    const snapshot = current();
    snapshot.permissions.enhancedControl.enabled = true;
    expect(
      buildAgentRuntimeCustomization(snapshot, "https://example.test", new Set()).tools,
    ).toHaveLength(0);
  });
  it("reads and updates legacy stored Tools in their original transaction without treating them as guides", async () => {
    const { run, database } = setup(true);
    if (!database) throw new Error("missing database");
    await database.skills.put(
      StoredSkillSchema.parse({
        ...sample(),
        name: "legacy_tool",
        id: "global:legacy_tool",
        scope: "global",
        createdAt: 1,
        updatedAt: 1,
      }),
    );
    expect(JSON.stringify(await run("manage_tools", { action: "list" }))).toContain("legacy_tool");
    const got = await run("manage_tools", {
      action: "get",
      scope: "global",
      name: "legacy_tool",
      view: "source",
    });
    const request = {
      action: "update",
      scope: "global",
      name: "legacy_tool",
      expectedVersion: got.version,
      expectedRevision: got.revision,
      sourceEditToken: got.sourceEditToken,
      changes: { implementation: got.implementation.replace("args.value", "args.value + 3") },
    };
    const result = await Promise.allSettled([
      run("manage_tools", request),
      run("manage_tools", request),
    ]);
    expect(result.filter(({ status }) => status === "fulfilled")).toHaveLength(1);
    const stored = await database.skills.get("global:legacy_tool");
    expect(stored?.implementation).toContain(secret);
    expect(stored?.implementation).toContain("args.value + 3");
  });
  it("manages historical hostname records from a site URL containing a port", async () => {
    const { run, database } = setup(true);
    if (!database) throw new Error("missing database");
    await database.skills.put(
      StoredSkillSchema.parse({
        ...sample(),
        name: "port_tool",
        id: "site:example.test:port_tool",
        scope: "site",
        site: "example.test",
        createdAt: 1,
        updatedAt: 1,
      }),
    );
    const got = await run(
      "manage_tools",
      { action: "get", scope: "site", name: "port_tool", view: "metadata" },
      { site: "https://example.test:8443/path" },
    );
    await run(
      "manage_tools",
      {
        action: "disable",
        scope: "site",
        name: "port_tool",
        expectedVersion: got.version,
        expectedRevision: got.revision,
      },
      {
        site: "https://example.test:8443/path",
        verifyLease: async () => {
          await database.conversationLeases.toArray();
          return true;
        },
      },
    );
    expect((await database.skills.get("site:example.test:port_tool"))?.enabled).toBe(false);
  });
  it("returns large protected source as a complete paged FileSystem artifact with edit token", async () => {
    const { run, filesystem } = setup(true);
    if (!filesystem) throw new Error("missing filesystem");
    const source = `async args => { const token='${secret}'; const route='/v1/files';\n${"// ordinary logic\n".repeat(1000)}return route+args.path; }`;
    await run("manage_tools", {
      action: "create",
      scope: "site",
      tool: { ...sample(), name: "large_tool", implementation: source },
    });
    const context = { conversationId: "fixture" };
    const got = await run(
      "manage_tools",
      { action: "get", scope: "site", name: "large_tool", view: "source" },
      context,
    );
    expect(got.fileRef).toMatch(/^fileRef/u);
    expect(got.sourceEditToken).toBeTruthy();
    expect(got.implementation).toBeUndefined();
    let content = "";
    let cursor: string | undefined;
    for (let page = 0; page < 100; page++) {
      const read = (await filesystem.execute(
        {
          action: "read",
          fileRef: got.fileRef,
          maxOutputTokens: 2000,
          ...(cursor === undefined ? {} : { cursor }),
        },
        { workspaceId: "origin:https://example.test:conversation:fixture", ownerConvId: "fixture" },
      )) as { content: string; nextCursor?: string };
      content += read.content;
      cursor = read.nextCursor;
      if (!cursor) break;
    }
    const masked = JSON.parse(content).implementation;
    expect(masked).not.toContain(secret);
    expect(masked).toContain("/v1/files");
    await run("manage_tools", {
      action: "update",
      scope: "site",
      name: got.name,
      expectedVersion: got.version,
      expectedRevision: got.revision,
      sourceEditToken: got.sourceEditToken,
      changes: { implementation: masked.replace("/v1/files", "/v2/files") },
    });
  });
  it("create never replaces an existing row through a separately supplied name", async () => {
    const { run, current } = setup();
    const before = current();
    await expect(
      run("manage_tools", {
        action: "create",
        scope: "global",
        name: "fixture_tool",
        tool: sample(),
      }),
    ).rejects.toThrow("已存在");
    await expect(
      run("manage_tools", {
        action: "create",
        scope: "global",
        name: "fixture_tool",
        tool: { ...sample(), name: "other" },
      }),
    ).rejects.toThrow("一致");
    expect(current()).toEqual(before);
  });
  it("requires approval, main surface, live lease, and uncancelled context", async () => {
    const { run } = setup();
    const request = { action: "create", scope: "site", tool: { ...sample(), name: "site_tool" } };
    await expect(run("manage_tools", request, { approvalGranted: false })).rejects.toThrow(
      "明确审批",
    );
    await expect(run("manage_tools", { action: "list" }, { surface: "subagent" })).rejects.toThrow(
      "主 Agent",
    );
    await expect(run("manage_tools", { action: "list" }, { source: "runtime" })).rejects.toThrow(
      "主 Agent",
    );
    await expect(run("manage_tools", request, { verifyLease: async () => false })).rejects.toThrow(
      "租约",
    );
    await expect(run("manage_tools", request, { signal: AbortSignal.abort() })).rejects.toThrow();
  });
  it("honors frozen user-autonomous mode for management writes while preserving guarded and non-main boundaries", async () => {
    const { registry, context } = setup();
    const tool = registry.get("manage_tools");
    if (!tool) throw new Error("missing tool");
    const call = ToolCallSchema.parse({
      id: `tool_${crypto.randomUUID()}`,
      runId: `run_${crypto.randomUUID()}`,
      status: "planned",
      createdAt: Date.now(),
      updatedAt: Date.now(),
      name: "manage_tools",
      arguments: { action: "create", scope: "global", tool: { ...sample(), name: "other" } },
      definitionDigest: await toolDefinitionDigest(tool.definition),
      capability: tool.definition.capability,
      idempotencyKey: "key",
    });
    const dispatcher = new ToolDispatcher(registry, { verify: async () => false } as never);
    for (const fullAccessEnabled of [false, true]) {
      const autonomous = { ...context, mode: "autonomous" as const, fullAccessEnabled };
      expect(await dispatcher.requiresApproval(call, autonomous)).toBe(false);
      expect(await dispatcher.prepare(call, autonomous)).toMatchObject({
        ok: true,
        value: { approvalGranted: true, approvalRequired: false },
      });
    }
    const guarded = { ...context, mode: "guarded" as const };
    expect(await dispatcher.requiresApproval(call, guarded)).toBe(true);
    expect(await dispatcher.prepare(call, guarded)).toMatchObject({
      ok: false,
      error: { error: { code: "APPROVAL_REQUIRED" } },
    });
    expect(
      await dispatcher.prepare(
        { ...call, arguments: { action: "list" } },
        { ...context, surface: "subagent", mode: "read_only" },
      ),
    ).toMatchObject({ ok: false, error: { error: { code: "PERMISSION_DENIED" } } });
  });
  it("keeps global/site Prompt paths independent, migrates legacy overrides, and prevents stale writes", async () => {
    const { run, current } = setup();
    const listed = await run("manage_system_prompt", { action: "list" });
    expect(listed.prompts).toHaveLength(2);
    expect(JSON.stringify(listed)).not.toContain("global prompt");
    const site = await run("manage_system_prompt", { action: "get", scope: "site" });
    expect(site.legacyContent).toBe("legacy prompt");
    const saved = await run("manage_system_prompt", {
      action: "update",
      scope: "site",
      content: "new site",
      expectedVersion: site.version,
    });
    expect(current().extensions.systemPrompt).toBe("global prompt");
    expect(current().extensions.systemPromptOverrides).toEqual({});
    const prompt = buildAgentRuntimeCustomization(
      current(),
      "https://example.test",
      new Set(),
    ).systemPrompt;
    expect(prompt).toContain("global prompt");
    expect(prompt).toContain("new site");
    expect(prompt).not.toContain("legacy prompt");
    await expect(
      run("manage_system_prompt", {
        action: "delete",
        scope: "site",
        expectedVersion: site.version,
      }),
    ).rejects.toThrow("版本");
    await run("manage_system_prompt", {
      action: "delete",
      scope: "site",
      expectedVersion: saved.version,
    });
    expect(current().extensions.sitePrompts["example.test"]).toBe("");
  });
});

describe("0.78.13 Tool validation and preflight", () => {
  it("returns concrete validation errors without source values or evaluation", async () => {
    const { run, current } = setup();
    const before = JSON.stringify(current());
    const result = await run("manage_tools", {
      action: "validate",
      scope: "global",
      tool: {
        ...sample(),
        name: "bad",
        parameters: { type: "object", properties: { value: { format: "email" } } },
        implementation: "async()=>1",
      },
    });
    expect(result).toMatchObject({
      ok: true,
      valid: false,
      executed: false,
      code: "invalid_schema",
      errors: [expect.stringContaining("format")],
    });
    const syntax = await run("manage_tools", {
      action: "test",
      scope: "global",
      tool: {
        ...sample(),
        name: "bad",
        implementation: "(()=>{globalThis.validationMutation=true;return ()=>1})()",
      },
    });
    expect(syntax).toMatchObject({ valid: false, code: "invalid_function_expression" });
    expect(Reflect.get(globalThis, "validationMutation")).toBeUndefined();
    expect(JSON.stringify(current())).toBe(before);
  });
  it("rejects invalid create/update before approval and rechecks stale revisions after valid preflight", async () => {
    const { run, current, registry, context } = setup();
    const definition = registry.get("manage_tools")?.definition;
    if (!definition) throw Error("missing manager");
    const grants = { verify: vi.fn(async () => false) };
    const dispatcher = new ToolDispatcher(registry, grants as never);
    const make = async (arguments_: Record<string, unknown>) =>
      ToolCallSchema.parse({
        id: `tool_${crypto.randomUUID()}`,
        runId: `run_${crypto.randomUUID()}`,
        name: "manage_tools",
        arguments: arguments_,
        status: "planned",
        createdAt: 1,
        updatedAt: 1,
        definitionDigest: await toolDefinitionDigest(definition),
        capability: definition.capability,
        idempotencyKey: crypto.randomUUID(),
      });
    const before = JSON.stringify(current());
    const bad = await make({
      action: "create",
      scope: "global",
      tool: { ...sample(), name: "invalid", implementation: "async()=>{" },
    });
    expect(
      await dispatcher.prepare(bad, {
        ...context,
        mode: "guarded",
        approvalGranted: undefined,
      } as never),
    ).toMatchObject({
      ok: false,
      error: {
        error: { code: "INVALID_CONFIGURATION", details: { validationCode: "js_syntax_error" } },
      },
    });
    expect(grants.verify).not.toHaveBeenCalled();
    expect(JSON.stringify(current())).toBe(before);
    const got = await run("manage_tools", { action: "get", scope: "global", name: "fixture_tool" });
    const input = {
      action: "update",
      scope: "global",
      name: got.name,
      expectedVersion: got.version,
      expectedRevision: got.revision,
      changes: { description: "Updated description" },
    };
    const call = await make(input);
    expect(await dispatcher.preflight(call, { ...context, mode: "guarded" })).toBeUndefined();
    await run("manage_tools", {
      action: "disable",
      scope: "global",
      name: got.name,
      expectedVersion: got.version,
      expectedRevision: got.revision,
    });
    await expect(run("manage_tools", input)).rejects.toMatchObject({ code: "STALE_TARGET" });
  });
});
