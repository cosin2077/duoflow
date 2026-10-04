import { SettingsSnapshotSchema } from "@web-assist/contracts";
import { describe, expect, it } from "vitest";
import { SettingsStore } from "../../platform/storage/settings";
import type { AgentConfigSettingsAdapter } from "../agent/agent-config-tools";
import { legacyMemoryRevision, reconcileLegacyMemorySettings } from "./legacy-memory";
import { LegacyMemoryManager } from "./legacy-memory-manager";

function setup() {
  let current = SettingsSnapshotSchema.parse({
    providers: { profiles: [] },
    extensions: {
      globalMemory: "old fact\nother fact",
      siteMemory: { "example.test": "site fact" },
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
  const settings: AgentConfigSettingsAdapter = {
    load: () => store.getSnapshot(),
    updateSnapshot: (update, beforeCommit) =>
      store.updateSnapshotForAgentConfig(update, beforeCommit),
    saveAgent: async () => current,
    saveProvider: async () => current,
    saveCapabilities: async () => current,
    saveExtensions: async () => current,
    saveServices: async () => current,
  };
  return {
    manager: new LegacyMemoryManager(settings),
    store,
    current: () => current,
    fail: () => {
      fail = true;
    },
  };
}
const context = {
  site: "http://example.test:8443/page",
  source: "user" as const,
  surface: "agent" as const,
  approvalGranted: true,
};
describe("legacy text memory index", () => {
  it("roundtrips content update, disable/enable and delete in one raw/index snapshot", async () => {
    const { manager, current } = setup();
    const fact = (await manager.list(context.site)).find(({ content }) => content === "old fact");
    if (!fact) throw new Error("missing fact");
    const changed = await manager.mutate(fact.id, context, {
      action: "update",
      scope: "global",
      expectedRevision: 1,
      content: "new fact",
    });
    expect(current().extensions.globalMemory).toBe("new fact\nother fact");
    const disabled = await manager.mutate(fact.id, context, {
      action: "disable",
      scope: "global",
      expectedRevision: changed?.record?.revision ?? 2,
    });
    expect(current().extensions.globalMemory).toBe("other fact");
    expect((await manager.list(context.site)).find(({ id }) => id === fact.id)).toMatchObject({
      active: false,
      content: "new fact",
    });
    const enabled = await manager.mutate(fact.id, context, {
      action: "enable",
      scope: "global",
      expectedRevision: disabled?.record?.revision ?? 3,
    });
    expect(current().extensions.globalMemory).toContain("new fact");
    await manager.mutate(fact.id, context, {
      action: "delete",
      scope: "global",
      expectedRevision: enabled?.record?.revision ?? 4,
    });
    expect(current().extensions.globalMemory).toBe("other fact");
    expect(current().extensions.siteMemory["example.test"]).toBe("site fact");
  });
  it("rejects stale revisions and retains raw plus index after failed saves", async () => {
    const { manager, current, fail } = setup();
    const fact = (await manager.list(context.site))[0];
    if (!fact) throw new Error("missing fact");
    await manager.mutate(fact.id, context, {
      action: "disable",
      scope: fact.scope,
      expectedRevision: 1,
    });
    await expect(
      manager.mutate(fact.id, context, {
        action: "enable",
        scope: fact.scope,
        expectedRevision: 1,
      }),
    ).rejects.toThrow("revision");
    const before = current();
    fail();
    await expect(
      manager.mutate(fact.id, context, {
        action: "delete",
        scope: fact.scope,
        expectedRevision: 2,
      }),
    ).rejects.toThrow("save failed");
    expect(current()).toEqual(before);
  });
  it("preserves multiline identity and never reactivates disabled content during text reconciliation", async () => {
    const { manager, current, store } = setup();
    const created = await manager.create(context, {
      scope: "global",
      content: "line one\nline two",
      provenance: "fixture",
    });
    await store.saveDomain("extensions", {
      ...current().extensions,
      globalMemory: `${current().extensions.globalMemory}\nmanual fact`,
    });
    expect(
      (await manager.list(context.site)).find(({ id }) => id === created.record.id)?.content,
    ).toBe("line one\nline two");
    await manager.mutate(created.record.id, context, {
      action: "disable",
      scope: "global",
      expectedRevision: 1,
    });
    await store.saveDomain("extensions", {
      ...current().extensions,
      globalMemory: `${current().extensions.globalMemory}\nline one\nline two`,
    });
    expect(current().extensions.globalMemory).not.toContain("line one");
    expect(
      (await manager.list(context.site)).find(({ id }) => id === created.record.id)?.active,
    ).toBe(false);
  });
  it("rejects stale settings drafts, deleted inactive records stay absent, and archive replacement clears the index", async () => {
    const { manager, current, store } = setup();
    const old = current().extensions;
    const expected = await legacyMemoryRevision(old);
    const created = await manager.create(context, {
      scope: "global",
      content: "inactive",
      active: false,
      provenance: "fixture",
    });
    await expect(
      store.saveDomain("extensions", { ...old, globalMemory: "stale draft" }, expected),
    ).rejects.toThrow("其他页面");
    await manager.mutate(created.record.id, context, {
      action: "delete",
      scope: "global",
      expectedRevision: 1,
    });
    expect(
      current().extensions.globalMemoryRecords.some(({ id }) => id === created.record.id),
    ).toBe(false);
    const empty = await reconcileLegacyMemorySettings(
      SettingsSnapshotSchema.parse({ providers: { profiles: [] }, extensions: {} }).extensions,
    );
    expect(empty.globalMemoryRecords).toEqual([]);
    expect(empty.siteMemoryRecords).toEqual({});
  });
  it("retains both body and index when a batch save or live lease check fails", async () => {
    const { manager, current, fail } = setup();
    const original = current();
    let calls = 0;
    await expect(
      manager.removeMatching(
        { ...context, verifyLease: async () => ++calls < 2 },
        ["global", "site"],
        "fact",
      ),
    ).rejects.toThrow("租约");
    expect(current()).toEqual(original);
    fail();
    await expect(manager.removeMatching(context, ["global", "site"], "fact")).rejects.toThrow(
      "save failed",
    );
    expect(current()).toEqual(original);
  });

  it("keeps oversized legacy text valid and does not migrate it while saving unrelated settings", async () => {
    let value = SettingsSnapshotSchema.parse({
      providers: { profiles: [] },
      extensions: {
        globalMemory: Array.from({ length: 201 }, (_, i) => `old fact ${i}`).join("\n"),
      },
    });
    const store = new SettingsStore({
      get: async (key) => ({ [key]: value }),
      set: async (items) => {
        value = SettingsSnapshotSchema.parse(Object.values(items)[0]);
      },
      remove: async () => undefined,
      setAccessLevel: async () => undefined,
    });
    const raw = value.extensions.globalMemory;
    await store.saveDomain("agent", { ...value.agent, showAdvancedSettings: true });
    expect(value.agent.showAdvancedSettings).toBe(true);
    expect(value.extensions.globalMemory).toBe(raw);
    expect(value.extensions.globalMemoryRecords).toEqual([]);
    await store.saveDomain("extensions", { ...value.extensions, systemPrompt: "unrelated edit" });
    expect(value.extensions.globalMemory).toBe(raw);
    expect(value.extensions.globalMemoryRecords).toEqual([]);
  });
});
