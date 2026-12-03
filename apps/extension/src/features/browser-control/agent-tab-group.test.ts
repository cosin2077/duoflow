import { type AgentRun, AgentRunSchema, createId } from "@duoflow/contracts";
import { describe, expect, it, vi } from "vitest";
import { AgentTabGroupService } from "./agent-tab-group";

function makeRun(
  status: AgentRun["status"],
  tabId: number,
  overrides: Partial<AgentRun> = {},
): AgentRun {
  return AgentRunSchema.parse({
    id: overrides.id ?? createId("run"),
    conversationId: overrides.conversationId ?? createId("conversation"),
    sessionId: overrides.sessionId ?? createId("session"),
    revision: overrides.revision ?? 1,
    eventSequence: overrides.eventSequence ?? 1,
    status,
    mode: "guarded",
    target: { tabId, frameId: 0, documentId: `doc-${tabId}`, url: "https://example.test/" },
    createdAt: 1_000,
    updatedAt: 1_000,
    ...overrides,
  });
}

function createHarness(enabled = true) {
  let nextGroupId = 100;
  const tabStore = new Map<
    number,
    { id: number; windowId: number; groupId: number; pinned: boolean }
  >();
  const groupStore = new Map<
    number,
    { id: number; windowId: number; title?: string; color?: string }
  >();

  const addTab = (id: number, windowId = 1, opts: { groupId?: number; pinned?: boolean } = {}) => {
    tabStore.set(id, {
      id,
      windowId,
      groupId: opts.groupId ?? -1,
      pinned: opts.pinned ?? false,
    });
  };

  const tabs = {
    get: vi.fn(async (tabId: number) => {
      const tab = tabStore.get(tabId);
      if (!tab) throw new Error("Tab not found");
      return { ...tab };
    }),
    query: vi.fn(async (queryInfo: { groupId?: number }) => {
      return [...tabStore.values()].filter(
        (tab) => queryInfo.groupId === undefined || tab.groupId === queryInfo.groupId,
      );
    }),
    group: vi.fn(
      async (options: {
        tabIds: number | [number, ...number[]];
        groupId?: number;
        createProperties?: { windowId?: number };
      }) => {
        const ids = Array.isArray(options.tabIds) ? options.tabIds : [options.tabIds];
        const firstTab = tabStore.get(ids[0]!);
        if (!firstTab) throw new Error("Tab not found");
        let groupId = options.groupId;
        if (groupId === undefined) {
          groupId = nextGroupId++;
          groupStore.set(groupId, {
            id: groupId,
            windowId: options.createProperties?.windowId ?? firstTab.windowId,
          });
        }
        const affectedOldGroups = new Set<number>();
        for (const id of ids) {
          const tab = tabStore.get(id);
          if (!tab) throw new Error("Tab not found");
          if (tab.groupId !== -1 && tab.groupId !== groupId) affectedOldGroups.add(tab.groupId);
          tab.groupId = groupId;
        }
        // Mirror Chrome's automatic deletion of empty tab groups.
        for (const oldGroupId of affectedOldGroups) {
          const remaining = [...tabStore.values()].some((tab) => tab.groupId === oldGroupId);
          if (!remaining) groupStore.delete(oldGroupId);
        }
        return groupId;
      },
    ),
    ungroup: vi.fn(async (tabIds: number) => {
      const tab = tabStore.get(tabIds);
      if (tab) tab.groupId = -1;
    }),
  };

  const tabGroups = {
    query: vi.fn(async (queryInfo: { windowId?: number; title?: string }) => {
      return [...groupStore.values()].filter(
        (group) =>
          (queryInfo.windowId === undefined || group.windowId === queryInfo.windowId) &&
          (queryInfo.title === undefined || group.title === queryInfo.title),
      );
    }),
    update: vi.fn(async (groupId: number, props: { title?: string; color?: string }) => {
      const existing = groupStore.get(groupId);
      if (existing) {
        if (props.title !== undefined) existing.title = props.title;
        if (props.color !== undefined) existing.color = props.color;
      }
      return existing;
    }),
  };

  const service = new AgentTabGroupService({
    tabs,
    tabGroups,
    isEnabled: async () => enabled,
    groupTitle: "DuoFlow",
    groupColor: "purple",
  });

  return { service, tabs, tabGroups, tabStore, groupStore, addTab };
}

describe("AgentTabGroupService", () => {
  it("does not hijack user-opened tabs on normal single-tab runs", async () => {
    const { service, tabs, tabStore, addTab } = createHarness(true);
    addTab(10, 1);

    await service.handleSnapshot(makeRun("running", 10));
    expect(tabs.group).not.toHaveBeenCalled();
    expect(tabStore.get(10)?.groupId).toBe(-1);
  });

  it("groups an Agent-opened tab into a purple DuoFlow group and ungroups on single-tab completion", async () => {
    const { service, tabs, tabGroups, tabStore, addTab } = createHarness(true);
    addTab(10, 1);

    await service.registerAgentTab(10);
    const active = makeRun("running", 10);
    await service.handleSnapshot(active);

    expect(tabs.group).toHaveBeenCalledWith({ tabIds: 10, createProperties: { windowId: 1 } });
    expect(tabGroups.update).toHaveBeenCalledWith(100, { title: "DuoFlow", color: "purple" });
    expect(tabStore.get(10)?.groupId).toBe(100);

    await service.handleSnapshot({ ...active, status: "completed", revision: 2 });
    expect(tabs.ungroup).toHaveBeenCalledWith(10);
    expect(tabStore.get(10)?.groupId).toBe(-1);
  });

  it("reuses the existing single DuoFlow group for multiple Agent-opened tabs in the same window", async () => {
    const { service, tabs, tabStore, groupStore, addTab } = createHarness(true);
    addTab(10, 1);
    addTab(11, 1);

    await service.registerAgentTab(10);
    await service.registerAgentTab(11);
    const runA = makeRun("running", 10);
    const runB = makeRun("running", 11);
    await service.handleSnapshot(runA);
    await service.handleSnapshot(runB);

    expect(groupStore.size).toBe(1);
    expect(tabStore.get(10)?.groupId).toBe(100);
    expect(tabStore.get(11)?.groupId).toBe(100);

    await service.handleSnapshot({ ...runA, status: "completed", revision: 2 });
    await service.handleSnapshot({ ...runB, status: "completed", revision: 2 });

    // Multi-tab group stays grouped for user review/cleanup.
    expect(tabs.ungroup).not.toHaveBeenCalled();
    expect(tabStore.get(10)?.groupId).toBe(100);
    expect(tabStore.get(11)?.groupId).toBe(100);
  });

  it("consolidates duplicate DuoFlow groups in the same window into a single group", async () => {
    const { service, tabStore, groupStore, addTab } = createHarness(true);
    groupStore.set(201, { id: 201, windowId: 1, title: "DuoFlow", color: "purple" });
    groupStore.set(202, { id: 202, windowId: 1, title: "DuoFlow", color: "purple" });
    groupStore.set(203, { id: 203, windowId: 1, title: "DuoFlow", color: "purple" });
    addTab(1, 1, { groupId: 201 });
    addTab(2, 1, { groupId: 202 });
    addTab(3, 1, { groupId: 203 });

    await service.consolidateAllWindows();

    expect([...groupStore.values()].filter((g) => g.title === "DuoFlow")).toHaveLength(1);
    expect(tabStore.get(1)?.groupId).toBe(201);
    expect(tabStore.get(2)?.groupId).toBe(201);
    expect(tabStore.get(3)?.groupId).toBe(201);
  });

  it("never groups pinned tabs, user-owned tab groups, or when autoTabGroup is disabled", async () => {
    const enabledHarness = createHarness(true);
    enabledHarness.addTab(20, 1, { pinned: true });
    enabledHarness.addTab(21, 1, { groupId: 777 });
    enabledHarness.groupStore.set(777, { id: 777, windowId: 1, title: "Work", color: "blue" });

    await enabledHarness.service.registerAgentTab(20);
    await enabledHarness.service.registerAgentTab(21);
    await enabledHarness.service.handleSnapshot(makeRun("running", 20));
    await enabledHarness.service.handleSnapshot(makeRun("running", 21));
    expect(enabledHarness.tabs.group).not.toHaveBeenCalled();

    const disabledHarness = createHarness(false);
    disabledHarness.addTab(30, 1);
    await disabledHarness.service.registerAgentTab(30);
    await disabledHarness.service.handleSnapshot(makeRun("running", 30));
    expect(disabledHarness.tabs.group).not.toHaveBeenCalled();
  });
});
