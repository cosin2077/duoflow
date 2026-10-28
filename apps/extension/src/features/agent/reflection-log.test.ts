import "fake-indexeddb/auto";
import {
  createId,
  SettingsSnapshotSchema,
  ToolCallSchema,
  toolDefinitionDigest,
} from "@web-assist/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WebAssistDatabase } from "../../platform/storage/database";
import { ToolDispatcher } from "../tools/dispatcher";
import { GrantService } from "../tools/grants";
import { ToolRegistry } from "../tools/registry";
import { createSessionToolCallProtection } from "../tools/tool-call-protection";
import { ReflectionLog, type ReflectionTiming, registerReflectionTool } from "./reflection-log";

const databases: WebAssistDatabase[] = [];
const database = () => {
  const db = new WebAssistDatabase(`reflection-${crypto.randomUUID()}`);
  databases.push(db);
  return db;
};
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(databases.splice(0).map((db) => db.delete()));
});
const report = {
  title: "Repeated failure",
  context: "User goal",
  attempts: "Tried twice",
  errors: "Observed failure",
  occurrences: 2,
};
const context = {
  site: "https://fixture.test/page",
  conversationId: "conversation_fixture",
  source: "user" as const,
  surface: "agent" as const,
};
const settings = SettingsSnapshotSchema.parse({
  providers: { profiles: [] },
  services: { server: { token: "configured-fixture-secret" } },
});
const memoryStorage = () => ({
  get: async () => ({}),
  set: async (_items: Record<string, unknown>) => {},
  remove: async (_key: string) => {},
});

describe("independent reflection diagnostics", () => {
  it("serializes concurrent writes, deduplicates, and survives reopening without creating memories", async () => {
    const db = database(),
      log = new ReflectionLog(db);
    const results = await Promise.all(Array.from({ length: 4 }, () => log.record(report, context)));
    expect(results.filter((result) => result.duplicate)).toHaveLength(3);
    expect(await new ReflectionLog(db).count()).toBe(1);
    expect(await db.memories.count()).toBe(0);
    await log.record(report, { ...context, conversationId: "conversation_other" });
    expect(await log.count()).toBe(2);
  });
  it("redacts configured, textual and multiline credentials in storage, call history and export", async () => {
    const db = database(),
      log = new ReflectionLog(db, async () => settings);
    const secretReport = {
      ...report,
      attempts:
        "configured-fixture-secret\npassword: local-fixture-secret\n验证码=123456\nBearer fixture-token",
      errors: "-----BEGIN PRIVATE KEY-----\nfixture-body\n-----END PRIVATE KEY-----",
    };
    await log.record(secretReport, context);
    for (const data of [await db.reflectionLogs.toArray(), await log.export()]) {
      expect(JSON.stringify(data)).not.toMatch(
        /configured-fixture-secret|local-fixture-secret|123456|fixture-token|fixture-body/,
      );
    }
    const registry = registerReflectionTool(new ToolRegistry(), log),
      definition = registry.get("record_reflection")?.definition;
    if (!definition) throw new Error("reflection definition missing");
    const call = ToolCallSchema.parse({
      id: createId("tool"),
      runId: createId("run"),
      name: definition.name,
      arguments: secretReport,
      capability: definition.capability,
      definitionDigest: await toolDefinitionDigest(definition),
      status: "planned",
      idempotencyKey: "reflection",
      createdAt: 1,
      updatedAt: 1,
    });
    const protectedCall = await createSessionToolCallProtection(
      memoryStorage(),
      () => settings,
    ).protect(call);
    expect(JSON.stringify(protectedCall)).not.toMatch(
      /configured-fixture-secret|local-fixture-secret|123456|fixture-token|fixture-body/,
    );
  });
  it("allows main diagnostics in all modes and blocks subagents, page UI and runtime", async () => {
    const db = database(),
      registry = registerReflectionTool(new ToolRegistry(), new ReflectionLog(db));
    const definition = registry.get("record_reflection")?.definition;
    const dispatcher = new ToolDispatcher(registry, new GrantService(memoryStorage()));
    if (!definition) throw new Error("reflection definition missing");
    const call = ToolCallSchema.parse({
      id: createId("tool"),
      runId: createId("run"),
      name: definition.name,
      arguments: report,
      capability: definition.capability,
      definitionDigest: await toolDefinitionDigest(definition),
      status: "planned",
      idempotencyKey: "reflection",
      createdAt: 1,
      updatedAt: 1,
    });
    for (const mode of ["read_only", "guarded", "autonomous"] as const)
      expect(await dispatcher.dispatch(call, { ...context, mode })).toMatchObject({ ok: true });
    for (const source of ["page-ui", "subagent", "runtime", "apps-ui", "system"] as const)
      expect(
        await dispatcher.dispatch(call, { ...context, source, mode: "autonomous" }),
      ).toMatchObject({ ok: false });
    expect(
      await dispatcher.dispatch(call, { ...context, surface: "subagent", mode: "read_only" }),
    ).toMatchObject({ ok: false });
  });
  it("preserves corrupt data and rejects invalid reports, expired leases, cancellation and write failures", async () => {
    const db = database(),
      log = new ReflectionLog(db);
    await expect(log.record({ ...report, occurrences: 1 }, context)).rejects.toThrow();
    await expect(log.record({ ...report, title: " " }, context)).rejects.toThrow();
    await expect(
      log.record(report, { ...context, verifyWriteLease: async () => false }),
    ).rejects.toMatchObject({ code: "REVISION_CONFLICT" });
    await expect(
      log.record(report, { ...context, signal: AbortSignal.abort() }),
    ).rejects.toMatchObject({ name: "AbortError" });
    const write = vi
      .spyOn(db.reflectionLogs, "add")
      .mockRejectedValueOnce(new Error("write failed"));
    await expect(log.record(report, context)).rejects.toThrow("write failed");
    write.mockRestore();
    expect(await log.count()).toBe(0);
    const row = {
      ...report,
      id: "corrupt",
      createdAt: "bad",
      author: "agent" as const,
      fingerprint: "x",
      source: { origin: "", conversationId: "", sessionId: "", taskCycleId: "", toolCallId: "" },
      occurrences: 1,
    };
    await db.reflectionLogs.add(row);
    await expect(log.record(report, context)).rejects.toThrow();
    expect(await db.reflectionLogs.get("corrupt")).toEqual(row);
  });
  it.each(["abort", "lease"] as const)(
    "rolls back the diagnostic if %s changes after the IDB add",
    async (failure) => {
      const db = database(),
        log = new ReflectionLog(db),
        controller = new AbortController();
      await log.record(report, context);
      const original = db.reflectionLogs.add.bind(db.reflectionLogs);
      let validLease = true;
      vi.spyOn(db.reflectionLogs, "add").mockImplementationOnce((entry) =>
        original(entry).then((key) => {
          if (failure === "abort") controller.abort();
          else validLease = false;
          return key;
        }),
      );
      await expect(
        log.record(
          { ...report, title: "new report" },
          { ...context, signal: controller.signal, verifyWriteLease: async () => validLease },
        ),
      ).rejects.toBeDefined();
      expect(await log.count()).toBe(1);
      expect((await log.export()).records[0]?.title).toBe(report.title);
    },
  );
  it("enforces UTF-8 capacity and the 200 record cap", async () => {
    const db = database(),
      log = new ReflectionLog(db);
    for (let index = 0; index < 201; index++)
      await log.record({ ...report, title: `${index}` }, context);
    expect(await log.count()).toBe(200);
    expect((await log.export()).records.some((row) => row.title === "0")).toBe(false);
    for (let index = 0; index < 30; index++)
      await log.record(
        {
          ...report,
          title: `large-${index}`,
          attempts: "中".repeat(4000),
          errors: "文".repeat(4000),
        },
        context,
      );
    const exported = await log.export();
    expect(new TextEncoder().encode(JSON.stringify(exported)).byteLength).toBeLessThanOrEqual(
      1024 * 1024,
    );
    expect(await log.count()).toBeLessThan(200);
  });

  it("returns within the 3s budget when the lease check hangs, and gives up writing", async () => {
    const db = database(),
      timings: ReflectionTiming[] = [],
      log = new ReflectionLog(db, undefined, {
        timeoutMs: 3_000,
        onTiming: (timing) => timings.push(timing),
      });
    const startedAt = Date.now();
    const result = await log.record(report, {
      ...context,
      // A lease check that never settles is exactly the 118.7s shape of the bug.
      verifyWriteLease: () => new Promise<boolean>(() => undefined),
    });
    const elapsed = Date.now() - startedAt;

    expect(elapsed).toBeLessThan(3_500);
    expect(result).toMatchObject({ ok: true, saved: false, skipped: "timeout" });
    expect(timings.some((timing) => timing.phase === "lease" && timing.outcome === "timeout")).toBe(
      true,
    );
    // The abandoned transaction must not leave a half-written record behind.
    expect(await log.count()).toBe(0);
  });

  it("returns within the budget when the database transaction never settles", async () => {
    const db = database(),
      timings: ReflectionTiming[] = [],
      log = new ReflectionLog(db, undefined, {
        timeoutMs: 3_000,
        onTiming: (timing) => timings.push(timing),
      });
    // A blocked IndexedDB transaction is the other shape the 118.7s stall could take.
    const hang = vi
      .spyOn(db, "transaction")
      .mockImplementationOnce(() => new Promise<never>(() => undefined) as never);

    const startedAt = Date.now();
    const result = await log.record(report, context);

    expect(Date.now() - startedAt).toBeLessThan(3_500);
    expect(result).toMatchObject({ ok: true, saved: false, skipped: "timeout" });
    expect(timings).toContainEqual(expect.objectContaining({ phase: "write", outcome: "timeout" }));

    hang.mockRestore();
    // The log still works once the stall clears.
    expect(await log.record(report, context)).toMatchObject({ ok: true, saved: true });
  });

  it("records per-phase timing for a normal write", async () => {
    const db = database(),
      timings: ReflectionTiming[] = [],
      log = new ReflectionLog(db, undefined, { onTiming: (timing) => timings.push(timing) });

    const result = await log.record(report, {
      ...context,
      verifyWriteLease: async () => true,
    });

    expect(result).toMatchObject({ ok: true, saved: true });
    expect(timings.filter((timing) => timing.phase === "lease")).toHaveLength(3);
    expect(timings).toContainEqual(expect.objectContaining({ phase: "write", outcome: "ok" }));
    expect(timings.every((timing) => timing.ms < 3_000)).toBe(true);
  });

  it("still reports lease conflicts and write failures as before", async () => {
    const db = database(),
      timings: ReflectionTiming[] = [],
      log = new ReflectionLog(db, undefined, { onTiming: (timing) => timings.push(timing) });

    await expect(
      log.record(report, { ...context, verifyWriteLease: async () => false }),
    ).rejects.toMatchObject({ code: "REVISION_CONFLICT" });
    expect(timings).toContainEqual(expect.objectContaining({ phase: "lease", outcome: "ok" }));

    vi.spyOn(db.reflectionLogs, "add").mockRejectedValueOnce(new Error("write failed"));
    await expect(log.record(report, context)).rejects.toThrow("write failed");
    expect(timings).toContainEqual(expect.objectContaining({ phase: "write", outcome: "error" }));
  });
});
