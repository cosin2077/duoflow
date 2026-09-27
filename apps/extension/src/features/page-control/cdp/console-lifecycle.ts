export interface ConsoleHistoryController {
  clearConsoleLogs(tabId: number): void;
  forgetConsoleLogs?(tabId: number): void;
}

interface NavigationCommitDetails {
  tabId: number;
  frameId: number;
}

interface ListenerEvent<Details> {
  addListener(listener: (details: Details) => void): void;
  removeListener(listener: (details: Details) => void): void;
}

export function installConsoleHistoryLifecycle(
  events: {
    webNavigation: { onCommitted: ListenerEvent<NavigationCommitDetails> };
    tabs: { onRemoved: ListenerEvent<number> };
  },
  controller: ConsoleHistoryController,
): () => void {
  const onCommitted = ({ tabId, frameId }: NavigationCommitDetails) => {
    if (frameId !== 0 || tabId < 0) return;
    (controller.forgetConsoleLogs ?? controller.clearConsoleLogs).call(controller, tabId);
  };
  const onRemoved = (tabId: number) =>
    (controller.forgetConsoleLogs ?? controller.clearConsoleLogs).call(controller, tabId);
  events.webNavigation.onCommitted.addListener(onCommitted);
  events.tabs.onRemoved.addListener(onRemoved);
  return () => {
    events.webNavigation.onCommitted.removeListener(onCommitted);
    events.tabs.onRemoved.removeListener(onRemoved);
  };
}
