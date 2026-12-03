import { PRODUCT_NAME } from "@duoflow/brand";
import type { AgentRun, RunId } from "@duoflow/contracts";

const ACTIVE_RUN_STATUSES = new Set<AgentRun["status"]>([
  "running",
  "waiting_model",
  "waiting_tool",
  "waiting_document",
]);

const UNGROUPED_ID = -1;

interface TabSummary {
  id?: number | undefined;
  windowId?: number | undefined;
  groupId?: number | undefined;
  pinned?: boolean | undefined;
}

interface TabGroupSummary {
  id: number;
  windowId?: number | undefined;
  title?: string | undefined;
  color?: string | undefined;
}

export interface AgentTabGroupDependencies {
  tabs: {
    get(tabId: number): Promise<TabSummary>;
    query(queryInfo: { groupId?: number }): Promise<TabSummary[]>;
    group(options: {
      tabIds: number | [number, ...number[]];
      groupId?: number;
      createProperties?: { windowId?: number };
    }): Promise<number>;
    ungroup(tabIds: number): Promise<void>;
  };
  tabGroups: {
    query(queryInfo: { windowId?: number; title?: string }): Promise<TabGroupSummary[]>;
    update(groupId: number, updateProperties: { title?: string; color?: string }): Promise<unknown>;
  };
  isEnabled(): Promise<boolean>;
  groupTitle?: string;
  groupColor?: "purple" | "blue" | "cyan" | "grey" | "green" | "orange" | "pink" | "red" | "yellow";
}

/**
 * Restrained tab-grouping manager (Direction A):
 * - Only groups tabs explicitly opened by the Agent (never hijacks user-opened tabs).
 * - Guarantees at most ONE branded `DuoFlow` group per browser window by reusing and
 *   automatically consolidating any duplicate `DuoFlow` groups in the same window.
 * - Respects pinned tabs and existing user-created tab groups.
 */
export class AgentTabGroupService {
  private readonly activeRunsByTab = new Map<number, Set<RunId>>();
  private readonly runTab = new Map<RunId, number>();
  private readonly agentOpenedTabs = new Set<number>();
  private readonly autoGroupedTabs = new Set<number>();
  private readonly title: string;
  private readonly color: NonNullable<AgentTabGroupDependencies["groupColor"]>;
  private tail: Promise<void> = Promise.resolve();

  constructor(private readonly deps: AgentTabGroupDependencies) {
    this.title = deps.groupTitle ?? PRODUCT_NAME;
    this.color = deps.groupColor ?? "purple";
  }

  /** Mark a tab as opened by DuoFlow itself and group it into the window's single DuoFlow group. */
  registerAgentTab(tabId: number): Promise<void> {
    const task = this.tail.then(async () => {
      this.agentOpenedTabs.add(tabId);
      if (!(await this.deps.isEnabled().catch(() => false))) return;
      await this.ensureTabGrouped(tabId);
    });
    this.tail = task.catch(() => undefined);
    return task;
  }

  /** Merge any duplicate same-titled DuoFlow tab groups within one window into a single group. */
  consolidateWindow(windowId: number): Promise<void> {
    const task = this.tail.then(() => this.consolidateWindowGroups(windowId).then(() => undefined));
    this.tail = task.catch(() => undefined);
    return task;
  }

  /** Merge duplicate same-titled DuoFlow tab groups across all windows (e.g. on startup). */
  consolidateAllWindows(): Promise<void> {
    const task = this.tail.then(async () => {
      let groups: TabGroupSummary[] = [];
      try {
        groups = await this.deps.tabGroups.query({ title: this.title });
      } catch {
        return;
      }
      const windowIds = new Set<number>();
      for (const group of groups) {
        if (group.windowId !== undefined) windowIds.add(group.windowId);
      }
      for (const windowId of windowIds) {
        await this.consolidateWindowGroups(windowId);
      }
    });
    this.tail = task.catch(() => undefined);
    return task;
  }

  handleSnapshot(run: AgentRun): Promise<void> {
    const task = this.tail.then(() => this.processSnapshot(run));
    this.tail = task.catch(() => undefined);
    return task;
  }

  handleTabRemoved(tabId: number): Promise<void> {
    const task = this.tail.then(() => {
      const runs = this.activeRunsByTab.get(tabId);
      if (runs) {
        for (const runId of runs) {
          if (this.runTab.get(runId) === tabId) this.runTab.delete(runId);
        }
        this.activeRunsByTab.delete(tabId);
      }
      this.agentOpenedTabs.delete(tabId);
      this.autoGroupedTabs.delete(tabId);
    });
    this.tail = task.catch(() => undefined);
    return task;
  }

  private async processSnapshot(run: AgentRun): Promise<void> {
    const prevTabId = this.runTab.get(run.id);
    const nextTabId = run.target?.tabId;
    const isActive = ACTIVE_RUN_STATUSES.has(run.status);

    if (prevTabId !== undefined && (prevTabId !== nextTabId || !isActive)) {
      const set = this.activeRunsByTab.get(prevTabId);
      if (set) {
        set.delete(run.id);
        if (set.size === 0) {
          this.activeRunsByTab.delete(prevTabId);
          await this.maybeUngroupTab(prevTabId);
        }
      }
      if (!isActive || prevTabId !== nextTabId) {
        this.runTab.delete(run.id);
      }
    }

    if (!isActive || nextTabId === undefined) return;

    let set = this.activeRunsByTab.get(nextTabId);
    if (!set) {
      set = new Set<RunId>();
      this.activeRunsByTab.set(nextTabId, set);
    }
    set.add(run.id);
    this.runTab.set(run.id, nextTabId);

    // Direction A (restrained): only auto-group tabs opened by Agent, never user-opened tabs.
    if (!this.agentOpenedTabs.has(nextTabId)) return;
    if (!(await this.deps.isEnabled().catch(() => false))) return;
    await this.ensureTabGrouped(nextTabId);
  }

  private async consolidateWindowGroups(windowId: number): Promise<TabGroupSummary | undefined> {
    let existingGroups: TabGroupSummary[] = [];
    try {
      existingGroups = await this.deps.tabGroups.query({
        windowId,
        title: this.title,
      });
    } catch {
      return undefined;
    }
    const primary = existingGroups[0];
    if (!primary || existingGroups.length <= 1) return primary;

    for (const duplicate of existingGroups.slice(1)) {
      try {
        const members = await this.deps.tabs.query({ groupId: duplicate.id });
        const tabIds = members
          .map((member) => member.id)
          .filter((id): id is number => id !== undefined);
        if (tabIds.length === 0) continue;
        const [first, ...rest] = tabIds;
        if (first === undefined) continue;
        await this.deps.tabs.group({
          tabIds: rest.length === 0 ? first : [first, ...rest],
          groupId: primary.id,
        });
      } catch {
        /* Best-effort consolidation; never fail a run. */
      }
    }
    return primary;
  }

  private async ensureTabGrouped(tabId: number): Promise<void> {
    let tab: TabSummary;
    try {
      tab = await this.deps.tabs.get(tabId);
    } catch {
      return;
    }
    if (tab.pinned || tab.windowId === undefined) return;

    const existingGroup = await this.consolidateWindowGroups(tab.windowId);
    try {
      tab = await this.deps.tabs.get(tabId);
    } catch {
      return;
    }
    if (tab.pinned || tab.windowId === undefined) return;
    const currentGroupId = tab.groupId ?? UNGROUPED_ID;

    if (currentGroupId !== UNGROUPED_ID) {
      // Already in our DuoFlow group -> nothing to do; in another user group -> do not hijack.
      return;
    }

    try {
      if (existingGroup) {
        await this.deps.tabs.group({ tabIds: tabId, groupId: existingGroup.id });
      } else {
        const createdGroupId = await this.deps.tabs.group({
          tabIds: tabId,
          createProperties: { windowId: tab.windowId },
        });
        await this.deps.tabGroups.update(createdGroupId, {
          title: this.title,
          color: this.color,
        });
      }
      this.autoGroupedTabs.add(tabId);
    } catch {
      /* Grouping is a visual/workspace enhancement and must never fail a run. */
    }
  }

  private async maybeUngroupTab(tabId: number): Promise<void> {
    if (!this.autoGroupedTabs.has(tabId)) return;
    this.autoGroupedTabs.delete(tabId);

    try {
      const tab = await this.deps.tabs.get(tabId);
      const groupId = tab.groupId ?? UNGROUPED_ID;
      if (groupId === UNGROUPED_ID || tab.windowId === undefined) return;

      const matching = await this.deps.tabGroups.query({
        windowId: tab.windowId,
        title: this.title,
      });
      if (!matching.some((group) => group.id === groupId)) return;

      const members = await this.deps.tabs.query({ groupId });
      // Keep multi-tab workspaces grouped so the user can review or close all temporary tabs together.
      if (members.length === 1 && members[0]?.id === tabId) {
        await this.deps.tabs.ungroup(tabId);
      }
    } catch {
      /* Tab may have been closed or ungrouped by the user already. */
    }
  }
}
