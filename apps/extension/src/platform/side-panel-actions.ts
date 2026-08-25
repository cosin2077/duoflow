import type { AgentRun } from "@web-assist/contracts";

interface SidePanelBrowserApis {
  tabs: {
    query(query: {
      active: boolean;
      currentWindow: boolean;
    }): Promise<Array<{ id?: number | undefined }>>;
    sendMessage(tabId: number, message: unknown): Promise<unknown>;
    update(tabId: number, properties: { active: boolean }): Promise<unknown>;
  };
  windows: {
    update(windowId: number, properties: { focused: boolean }): Promise<unknown>;
  };
}

export interface SidePanelBrowserActions {
  openPageAgent(): Promise<void>;
  focusRunTarget(run: AgentRun): Promise<void>;
}

export function createSidePanelBrowserActions(apis: SidePanelBrowserApis): SidePanelBrowserActions {
  return {
    async openPageAgent() {
      const tabId = (await apis.tabs.query({ active: true, currentWindow: true }))[0]?.id;
      if (tabId === undefined) throw new Error("找不到可用的当前网页");
      await apis.tabs.sendMessage(tabId, { type: "web-assist.shell.open" });
    },
    async focusRunTarget(run) {
      const target = run.target;
      if (!target) throw new Error("这个任务尚未绑定目标网页");
      if (target.windowId !== undefined) {
        await apis.windows.update(target.windowId, { focused: true });
      }
      await apis.tabs.update(target.tabId, { active: true });
    },
  };
}

export const chromeSidePanelBrowserActions: SidePanelBrowserActions = {
  openPageAgent: () => createSidePanelBrowserActions(chrome).openPageAgent(),
  focusRunTarget: (run) => createSidePanelBrowserActions(chrome).focusRunTarget(run),
};
