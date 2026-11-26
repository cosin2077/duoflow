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
  title?: string | undefined;
  color?: string | undefined;
}

export interface AgentTabGroupDependencies {
  tabs: {
    get(tabId: number): Promise<TabSummary>;
    query(queryInfo: { groupId?: number }): Promise<TabSummary[]>;
    group(options: {
      tabIds: number;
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
 * Automatically groups Agent-controlled tabs into a dedicated branded Chrome Tab Group
 * while runs are active. Respects pinned tabs and existing user-created tab groups.
 * When a single-tab run finishes and no other tabs share the group, ungroups it cleanly;
 * multi-tab workspaces stay grouped so the user can review or close them together.
 */
export class AgentTabGroupService {
  private readonly activeRunsByTab = new Map<number, Set<RunId>>();
  private readonly runTab = new Map<RunId, number>();
  private readonly autoGroupedTabs = new Set<number>();
  private readonly title: string;
  private readonly color: NonNullable<AgentTabGroupDependencies["groupColor"]>;
  private tail: Promise<void> = Promise.resolve();

  constructor(private readonly deps: AgentTabGroupDependencies) {
    this.title = deps.groupTitle ?? PRODUCT_NAME;
    this.color = deps.groupColor ?? "purple";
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

    if (!(await this.deps.isEnabled().catch(() => false))) return;
    await this.ensureTabGrouped(nextTabId);
  }

  private async ensureTabGrouped(tabId: number): Promise<void> {
    let tab: TabSummary;
    try {
      tab = await this.deps.tabs.get(tabId);
    } catch {
      return;
    }
    if (tab.pinned || tab.windowId === undefined) return;

    let existingGroups: TabGroupSummary[] = [];
    try {
      existingGroups = await this.deps.tabGroups.query({
        windowId: tab.windowId,
        title: this.title,
      });
    } catch {
      return;
    }
    const existingGroup = existingGroups[0];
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
