import "fake-indexeddb/auto";
import {
  createId,
  MemoryEntrySchema,
  SettingsSnapshotSchema,
  ToolCallSchema,
} from "@web-assist/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WebAssistDatabase } from "../../platform/storage/database";
import { SettingsStore } from "../../platform/storage/settings";
import { MemoryService } from "../research/memory";
import { ToolRegistry } from "../tools/registry";
import { FileSystemService } from "./file-system";
import { registerMemoryTools } from "./memory-tools";

const databases: WebAssistDatabase[] = [];
afterEach(async () => {
  for (const database of databases.splice(0)) await database.delete();
});
function setup(legacy = false) {
  const database = new WebAssistDatabase(`memory-manager-${crypto.randomUUID()}`);
  databases.push(database);
  const memories = new MemoryService(database);
  let snapshot = SettingsSnapshotSchema.parse({
    providers: { profiles: [] },
    extensions: { globalMemory: "old raw fact" },
  });
  const store = new SettingsStore({
    get: async (key) => ({ [key]: snapshot }),
    set: async (items) => {
      snapshot = SettingsSnapshotSchema.parse(Object.values(items)[0]);
    },
    remove: async () => undefined,
    setAccessLevel: async () => undefined,
  });
  const filesystem = new FileSystemService(database);
  const registry = registerMemoryTools(
    new ToolRegistry(),
    memories,
    legacy
      ? {
          load: () => store.getSnapshot(),
          updateSnapshot: (update, beforeCommit) =>
            store.updateSnapshotForAgentConfig(update, beforeCommit),
          saveAgent: async () => snapshot,
          saveProvider: async () => snapshot,
          saveCapabilities: async () => snapshot,
          saveExtensions: async () => snapshot,
          saveServices: async () => snapshot,
        }
      : undefined,
    filesystem,
  );
  const context = {
    site: "https://example.test:8443/page",
    source: "user" as const,
    surface: "agent" as const,
    approvalGranted: true,
  };
  const run = async (args: Record<string, unknown>, override = {}) => {
    const tool = registry.get("manage_memory");
    if (!tool) throw new Error("missing tool");
    const call = ToolCallSchema.parse({
      id: createId("tool"),
      runId: createId("run"),
      name: "manage_memory",
      arguments: args,
      definitionDigest: "a".repeat(64),
      capability: tool.definition.capability,
      status: "planned",
      idempotencyKey: crypto.randomUUID(),
      createdAt: 1,
      updatedAt: 1,
    });
    return JSON.parse((await tool.execute(call, { ...context, ...override })).observation);
  };
  return { database, memories, run, context, filesystem, snapshot: () => snapshot };
}
describe("structured Memory management", () => {
  it("creates, edits content, disables/re-enables and deletes with revision checks", async () => {
    const { run, memories } = setup();
    const created = await run({
      action: "create",
      scope: "global",
      content: "old fact",
      title: "Fact",
    });
    const input = { id: created.record.id, scope: "global" };
    const updated = await run({
      action: "update",
      ...input,
      expected_revision: created.record.revision,
      content: "new fact",
    });
    expect(updated.record.content).toBe("new fact");
    await expect(
      run({ action: "disable", ...input, expected_revision: created.record.revision }),
    ).rejects.toThrow("revision");
    const disabled = await run({
      action: "disable",
      ...input,
      expected_revision: updated.record.revision,
    });
    expect(await memories.relevantTo("https://example.test")).toEqual([]);
    expect(await run({ action: "get", ...input })).toMatchObject({
      record: { active: false, content: "new fact" },
    });
    expect(await run({ action: "list" })).toMatchObject({
      records: [expect.objectContaining({ active: false, revision: disabled.record.revision })],
    });
    const enabled = await run({
      action: "enable",
      ...input,
      expected_revision: disabled.record.revision,
    });
    expect((await memories.relevantTo("https://example.test"))[0]?.content).toBe("new fact");
    expect(
      await run({ action: "delete", ...input, expected_revision: enabled.record.revision }),
    ).toMatchObject({ deleted: true });
  });
  it("requires real approval/main surface and rolls back a failed live lease check", async () => {
    const { run, database } = setup();
    await expect(
      run(
        { action: "create", scope: "global", content: "blocked", confirmed: true },
        { approvalGranted: false },
      ),
    ).rejects.toThrow("审批");
    await expect(run({ action: "list" }, { source: "runtime" })).rejects.toThrow("主 Agent");
    let checks = 0;
    await expect(
      run(
        { action: "create", scope: "global", content: "rollback" },
        {
          verifyLease: async () => {
            await database.conversationLeases.toArray();
            return ++checks < 3;
          },
        },
      ),
    ).rejects.toThrow("租约");
    expect(await database.memories.count()).toBe(0);
  });
  it("accepts one full-budget item and blocks the old active alias from bypassing scope limits", async () => {
    const { run, memories } = setup();
    const full = await run({ action: "create", scope: "global", content: "x".repeat(4000) });
    const disabled = await run({
      action: "disable",
      scope: "global",
      id: full.record.id,
      expected_revision: 1,
    });
    expect(
      await run({
        action: "enable",
        scope: "global",
        id: full.record.id,
        expected_revision: disabled.record.revision,
      }),
    ).toMatchObject({ ok: true });
    await run({ action: "disable", scope: "global", id: full.record.id, expected_revision: 3 });
    await run({ action: "create", scope: "global", content: "active".repeat(500) });
    await expect(
      run({
        action: "update",
        id: full.record.id,
        expected_revision: 4,
        active: true,
        confirmed: true,
      }),
    ).rejects.toThrow("预算");
    expect((await memories.relevantTo("https://example.test")).length).toBe(1);
  });
  it("finds a disabled record beyond the overview directory through management search", async () => {
    const { run } = setup();
    let lastId = "";
    for (let i = 0; i < 21; i++) {
      const created = await run({ action: "create", scope: "global", content: `fact-${i}` });
      lastId = created.record.id;
      await run({ action: "disable", scope: "global", id: lastId, expected_revision: 1 });
    }
    expect(
      (await run({ action: "search", scope: "global", query: "fact-20", includeInactive: true }))
        .items,
    ).toContainEqual(expect.objectContaining({ id: lastId, active: false }));
  });
  it("keeps disabled memory out of summaries when later additions compact active content", async () => {
    const { memories, run, database } = setup();
    const secret = await run({
      action: "create",
      scope: "global",
      content: "disabled fact must stay hidden",
    });
    await run({ action: "disable", scope: "global", id: secret.record.id, expected_revision: 1 });
    await memories.remember({
      scope: "global",
      content: "active ".repeat(800),
      provenance: "fixture",
    });
    expect(
      (await memories.relevantTo("https://example.test")).map(({ content }) => content).join("\n"),
    ).not.toContain("disabled fact");
    expect((await database.memories.get(secret.record.id))?.active).toBe(false);
  });
  it("uses the visible raw/index store for new Memory and paginates a combined directory", async () => {
    const { run, snapshot, memories } = setup(true);
    const raw = await run({ action: "list", limit: 1 });
    expect(raw.records).toHaveLength(1);
    const created = await run({ action: "create", scope: "global", content: "new visible fact" });
    expect(snapshot().extensions.globalMemory).toContain("new visible fact");
    await memories.remember({ scope: "global", content: "structured fact", provenance: "fixture" });
    const first = await run({ action: "list", limit: 1 });
    expect(first).toMatchObject({ count: 3, nextOffset: 1 });
    const second = await run({ action: "list", limit: 1, offset: first.nextOffset });
    expect(second.records[0].id).not.toBe(first.records[0].id);
    const hits = await run({ action: "search", query: "fact", limit: 1, offset: 1 });
    expect(hits).toMatchObject({ count: 3, nextOffset: 2 });
    expect(hits.items).toHaveLength(1);
    await run({ action: "disable", id: created.record.id, expected_revision: 1 });
    expect(snapshot().extensions.globalMemory).not.toContain("new visible fact");
    expect(await run({ action: "get", id: created.record.id })).toMatchObject({
      record: { active: false },
    });
    expect((await run({ action: "search", query: "new visible fact" })).items).not.toContainEqual(
      expect.objectContaining({ id: created.record.id }),
    );
    expect(
      (await run({ action: "search", query: "new visible fact", includeInactive: true })).items,
    ).toContainEqual(expect.objectContaining({ id: created.record.id, active: false }));
    await run({ action: "delete", contains: "fact" });
    expect(snapshot().extensions.globalMemory).toBe("");
    expect((await run({ action: "list" })).records).toEqual([]);
  });
  it("guards the legacy metadata and contains-delete paths with runtime approval and live lease", async () => {
    const { run, memories } = setup();
    const memory = await memories.remember({
      scope: "global",
      content: "retained fact",
      provenance: "fixture",
    });
    for (const args of [
      { action: "update", id: memory.id, title: "changed", expected_revision: 1 },
      { action: "delete", contains: "fact" },
    ]) {
      await expect(run({ ...args, confirmed: true }, { approvalGranted: false })).rejects.toThrow(
        "审批",
      );
      let count = 0;
      await expect(
        run({ ...args, confirmed: true }, { verifyLease: async () => ++count < 3 }),
      ).rejects.toThrow("租约");
      expect((await memories.get(memory.id, "https://example.test"))?.revision).toBe(1);
    }
  });

  it("reports committed legacy deletions if the second store fails without leaking the error", async () => {
    const { run, memories, snapshot } = setup(true);
    await memories.remember({ scope: "global", content: "structured fact", provenance: "fixture" });
    const removal = vi
      .spyOn(memories, "removeMatching")
      .mockRejectedValueOnce(new Error("private storage details"));
    const result = await run({ action: "delete", scope: "global", contains: "fact" });
    expect(result).toMatchObject({
      ok: false,
      code: "memory_partial_delete",
      deleted: 1,
      committedStore: "legacy-settings",
      pendingStore: "structured-memory",
    });
    expect(JSON.stringify(result)).not.toContain("private storage details");
    expect(snapshot().extensions.globalMemory).toBe("");
    expect((await memories.relevantTo("https://example.test"))[0]?.content).toBe("structured fact");
    removal.mockRestore();
  });
  it("keeps long Memory bodies in a complete conversation FileSystem artifact", async () => {
    const { run, database, filesystem } = setup();
    const content = "long memory body ".repeat(1000);
    const row = MemoryEntrySchema.parse({
      id: createId("memory"),
      scope: "global",
      content,
      title: "Long",
      active: true,
      revision: 7,
      provenance: "fixture",
      createdAt: 1,
      updatedAt: 1,
    });
    await database.memories.put(row);
    const result = await run({ action: "get", id: row.id }, { conversationId: "fixture" });
    expect(result).toMatchObject({ ok: true, fileRef: expect.stringMatching(/^fileRef/u) });
    expect(result.record).toBeUndefined();
    let text = "",
      cursor: string | undefined;
    for (let page = 0; page < 100; page++) {
      const response = await filesystem.execute(
        {
          action: "read",
          fileRef: result.fileRef,
          maxOutputTokens: 2000,
          ...(cursor ? { cursor } : {}),
        },
        {
          workspaceId: "origin:https://example.test:8443:conversation:fixture",
          ownerConvId: "fixture",
        },
      );
      if (!response || typeof response !== "object" || !("content" in response))
        throw new Error("Missing artifact page");
      text += String(response.content);
      cursor =
        "nextCursor" in response && typeof response.nextCursor === "string"
          ? response.nextCursor
          : undefined;
      if (!cursor) break;
    }
    expect(JSON.parse(text).record).toEqual(row);
  });
});
