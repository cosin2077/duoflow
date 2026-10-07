import { describe, expect, it } from "vitest";
import { LIFECYCLE_HOOK_STORAGE_KEY } from "./lifecycle-hooks";
import { ScriptManagementService } from "./script-management";
import { ScriptStore } from "./script-store";

const secret = "fixture-only-script-secret";
function script() {
  return {
    name: "检查任务",
    type: "callable",
    scope: "global",
    description: "检查状态",
    parameters: {
      type: "object",
      properties: { jobId: { type: "string", minLength: 1 } },
      required: ["jobId"],
      additionalProperties: false,
    },
    source: `async (args) => { const token='${secret}'; return {jobId:args.jobId,status:'done'}; }`,
  };
}
function setup() {
  let stored: unknown[] = [];
  let fail = false;
  const storage = {
    get: async (key: string) => ({ [key]: stored }),
    set: async (value: Record<string, unknown>) => {
      if (fail) throw new Error("save failed");
      stored = value[LIFECYCLE_HOOK_STORAGE_KEY] as unknown[];
    },
  };
  const store = new ScriptStore(storage);
  const service = new ScriptManagementService(store);
  const context = {
    site: "https://example.test/path",
    source: "user" as const,
    surface: "agent" as const,
    approvalGranted: true,
  };
  const run = (input: unknown) => service.manage(input, context);
  return {
    run,
    store,
    service,
    context,
    current: () => stored,
    seed: (value: unknown[]) => {
      stored = value;
    },
    fail: () => {
      fail = true;
    },
  };
}
describe("independent Script manager", () => {
  it("returns protected source, exact metadata and roundtrips ordinary edits", async () => {
    const { run, current } = setup();
    const created = await run({ action: "create", hook: script() });
    const hook = created.hook as { id: string; revision: number };
    const list = await run({ action: "list" });
    expect(JSON.stringify(list)).not.toContain(secret);
    expect(JSON.stringify(list)).not.toContain('"source"');
    const got = await run({ action: "get", id: hook.id, view: "source" });
    expect(got.source).not.toContain(secret);
    expect(got.source).toContain("__WA_KEEP_");
    await run({
      action: "update",
      id: hook.id,
      expectedRevision: hook.revision,
      sourceEditToken: got.sourceEditToken,
      hook: { source: String(got.source).replace("'done'", "'ready'") },
    });
    expect(JSON.stringify(current())).toContain(secret);
    expect(JSON.stringify(current())).toContain("ready");
    await expect(
      run({ action: "disable", id: hook.id, expectedRevision: hook.revision }),
    ).rejects.toThrow("版本");
  });
  it("serializes concurrent versions, retains old invalid records and rolls back storage failures", async () => {
    const { run, seed, current, fail } = setup();
    const bad = {
      id: "hook_invalid",
      name: "坏脚本",
      source: "async() => {",
      revision: 3,
      scope: "global",
    };
    seed([bad]);
    const created = await run({ action: "create", hook: script() });
    const hook = created.hook as { id: string; revision: number };
    expect(current()[0]).toEqual(bad);
    const request = { action: "disable", id: hook.id, expectedRevision: hook.revision };
    const results = await Promise.allSettled([run(request), run(request)]);
    expect(results.filter(({ status }) => status === "fulfilled")).toHaveLength(1);
    expect((await run({ action: "get", id: bad.id, view: "metadata" })).hook).toMatchObject({
      unavailable: true,
      revision: 3,
    });
    const before = JSON.stringify(current());
    fail();
    await expect(run({ action: "delete", id: bad.id, expectedRevision: 3 })).rejects.toThrow(
      "save failed",
    );
    expect(JSON.stringify(current())).toBe(before);
  });
  it("filters malformed foreign scripts before metadata projection and prepares lifecycle run_now", async () => {
    const { run, seed, service, context } = setup();
    seed([
      {
        id: "hook_foreign",
        name: "foreign invalid",
        scope: { type: "origin", origin: "https://other.test" },
        revision: 1,
        source: "async()=>{",
      },
    ]);
    expect(await run({ action: "list" })).toMatchObject({ count: 0 });
    await expect(run({ action: "get", id: "hook_foreign", view: "metadata" })).rejects.toThrow(
      "站点",
    );
    const saved = await run({
      action: "create",
      hook: {
        name: "生命周期",
        scope: "https://example.test",
        triggers: ["dom_ready"],
        source: "async()=>1",
      },
    });
    const hook = saved.hook as { id: string; revision: number };
    expect(
      await service.lifecycle({ id: hook.id, expectedRevision: hook.revision }, context),
    ).toMatchObject({ triggers: ["dom_ready"] });
    const callable = await run({ action: "create", hook: script() });
    await expect(
      service.lifecycle({ id: (callable.hook as { id: string }).id, expectedRevision: 1 }, context),
    ).rejects.toThrow("生命周期");
  });
  it("checks main surface, approval, signal and the live lease before committing", async () => {
    const { service, context, current } = setup();
    await expect(
      service.manage({ action: "create", hook: script() }, { ...context, approvalGranted: false }),
    ).rejects.toThrow("审批");
    await expect(
      service.manage({ action: "list" }, { ...context, source: "runtime" }),
    ).rejects.toThrow("主 Agent");
    let checks = 0;
    await expect(
      service.manage(
        { action: "create", hook: script() },
        { ...context, verifyLease: async () => ++checks < 3 },
      ),
    ).rejects.toThrow("租约");
    expect(current()).toEqual([]);
    await expect(
      service.manage(
        { action: "create", hook: script() },
        { ...context, signal: AbortSignal.abort() },
      ),
    ).rejects.toThrow();
  });
  it("validates callable arguments, exact revision, enablement and scope without evaluating source", async () => {
    const { run, service, context } = setup();
    const created = await run({ action: "create", hook: script() });
    const hook = created.hook as { id: string; revision: number };
    const input = { id: hook.id, expectedRevision: hook.revision, args: { jobId: "job-1" } };
    expect(await service.callable(input, context)).toMatchObject({
      type: "callable",
      triggers: [],
    });
    for (const args of [{}, { jobId: 4 }, { jobId: "" }, { jobId: "ok", other: true }])
      await expect(service.callable({ ...input, args }, context)).rejects.toThrow();
    await expect(service.callable({ ...input, expectedRevision: 99 }, context)).rejects.toThrow(
      "版本",
    );
    const disabled = await run({ action: "disable", id: hook.id, expectedRevision: hook.revision });
    await expect(
      service.callable(
        { ...input, expectedRevision: (disabled.hook as { revision: number }).revision },
        context,
      ),
    ).rejects.toThrow("状态");
    expect(
      await run({
        action: "test",
        hook: { ...script(), source: "(()=>{throw Error('side effect')})()" },
      }),
    ).toMatchObject({ valid: false, executed: false });
  });
});

describe("0.78.13 Script validation", () => {
  it("accepts callable number/nullable/combination/ref schemas and rejects invalid values without writes", async () => {
    const { service, run, context, current } = setup();
    const parameters = {
      type: "object",
      properties: {
        ratio: { type: "number", minimum: -1, multipleOf: 0.1 },
        label: { type: ["string", "null"], pattern: "^[a-z]+$" },
        kind: { $ref: "#/$defs/kind" },
      },
      required: ["ratio", "label", "kind"],
      additionalProperties: false,
      $defs: { kind: { anyOf: [{ const: "a" }, { const: "b" }] } },
    };
    const saved = await run({
      action: "create",
      hook: { ...script(), parameters, source: "/* before */ (async(args)=>args) // after" },
    });
    const hook = saved.hook as { id: string; revision: number };
    const input = {
      id: hook.id,
      expectedRevision: hook.revision,
      args: { ratio: -0.3, label: null, kind: "a" },
    };
    await expect(service.callable(input, context)).resolves.toMatchObject({ parameters });
    for (const args of [
      { ...input.args, ratio: 0.25 },
      { ...input.args, label: "1" },
      { ...input.args, kind: "c" },
    ])
      await expect(service.callable({ ...input, args }, context)).rejects.toThrow();
    const before = JSON.stringify(current());
    await expect(
      service.preflight(
        {
          action: "update",
          id: hook.id,
          expectedRevision: hook.revision,
          hook: { source: "async()=>{" },
        },
        context,
      ),
    ).rejects.toMatchObject({ code: "js_syntax_error" });
    expect(JSON.stringify(current())).toBe(before);
  });
  it("returns precise static errors and rejects historical source placeholders", async () => {
    const { run, service, context, current } = setup();
    for (const [source, code] of [
      ["async()=>{", "js_syntax_error"],
      ["[正文已省略]", "source_omitted"],
      ["[历史正文已省略：source]", "source_omitted"],
      ["(()=>1)()", "invalid_function_expression"],
    ]) {
      const result = await run({ action: "test", hook: { ...script(), source } });
      expect(result).toMatchObject({
        ok: true,
        valid: false,
        executed: false,
        code,
        errors: [expect.any(String)],
      });
      await expect(
        service.preflight({ action: "create", hook: { ...script(), source } }, context),
      ).rejects.toMatchObject({ code });
    }
    expect(current()).toEqual([]);
  });
  it("reports invalid parameter fields precisely without exposing schema values", async () => {
    const { run } = setup();
    const result = await run({
      action: "test",
      hook: {
        ...script(),
        parameters: {
          type: "object",
          properties: { value: { format: "email" } },
          additionalProperties: false,
        },
      },
    });
    expect(result).toMatchObject({
      valid: false,
      code: "invalid_parameters",
      errors: [expect.stringContaining("parameters.properties.value.format")],
    });
  });
  it("rechecks revisions when committing after a successful read-only preflight", async () => {
    const { service, run, context, current } = setup();
    const saved = await run({ action: "create", hook: script() });
    const hook = saved.hook as { id: string; revision: number };
    const input = {
      action: "update",
      id: hook.id,
      expectedRevision: hook.revision,
      hook: { name: "Updated" },
    };
    const before = JSON.stringify(current());
    await service.preflight(input, context);
    expect(JSON.stringify(current())).toBe(before);
    await run({ action: "disable", id: hook.id, expectedRevision: hook.revision });
    await expect(service.manage(input, context)).rejects.toMatchObject({ code: "STALE_TARGET" });
  });
});
