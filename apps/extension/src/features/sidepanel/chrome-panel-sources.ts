import {
  isPageSelectionChangedMessage,
  type LivePageSelection,
  PAGE_SELECTION_READ_MESSAGE,
  type PageSelectionSnapshot,
} from "../../platform/page-selection";
import { chromeExtensionSource } from "../shell/source";

export const chromePanelReadiness = {
  async load() {
    const readiness = await chromeExtensionSource.readiness();
    return {
      status: { providerConfigured: readiness.providerConfigured },
      defaultModel: readiness.defaultModel,
      availableModels: readiness.availableModels,
      starterTemplates: readiness.starterTemplates,
      executionMode:
        readiness.defaultConversationExecutionMode &&
        readiness.defaultConversationExecutionMode !== "inherit"
          ? readiness.defaultConversationExecutionMode
          : readiness.executionMode,
      runningSendMode: readiness.runningSendMode,
      historyDisplayMode: readiness.historyDisplayMode,
      attachActivePageByDefault: readiness.attachActivePageByDefault,
      showUsageStats: readiness.showUsageStats,
      liveVideoEnabled: readiness.liveVideoEnabled,
      liveConfigured: readiness.liveConfigured,
      liveReadinessReason: readiness.liveReadinessReason,
      maxTurns: readiness.maxTurns,
      contextWindow: readiness.contextWindow,
      compactTimeoutSec: readiness.compactTimeoutSec,
    };
  },
  listModels: chromeExtensionSource.listModels,
};

export interface PageSelectionSource {
  read(tabId: number): Promise<PageSelectionSnapshot | undefined>;
  subscribe(listener: (selection: LivePageSelection) => void): () => void;
}

export const chromePageSelectionSource: PageSelectionSource = {
  async read(tabId) {
    if (typeof chrome === "undefined" || !chrome.tabs?.sendMessage) return undefined;
    try {
      const response = (await chrome.tabs.sendMessage(
        tabId,
        { type: PAGE_SELECTION_READ_MESSAGE },
        { frameId: 0 },
      )) as PageSelectionSnapshot | undefined;
      if (
        response &&
        typeof response === "object" &&
        typeof response.text === "string" &&
        typeof response.url === "string"
      ) {
        return response;
      }
      return undefined;
    } catch {
      return undefined;
    }
  },
  subscribe(listener) {
    if (typeof chrome === "undefined" || !chrome.runtime?.onMessage) {
      return () => undefined;
    }
    const handleMessage = (message: unknown, sender: chrome.runtime.MessageSender) => {
      if (
        sender.id !== chrome.runtime.id ||
        sender.tab?.id === undefined ||
        (sender.frameId !== undefined && sender.frameId !== 0) ||
        !isPageSelectionChangedMessage(message)
      ) {
        return;
      }
      listener({
        tabId: sender.tab.id,
        text: message.text,
        url: message.url,
        ...(message.title === undefined ? {} : { title: message.title }),
        ...(message.prefix === undefined ? {} : { prefix: message.prefix }),
        ...(message.suffix === undefined ? {} : { suffix: message.suffix }),
      });
    };
    chrome.runtime.onMessage.addListener(handleMessage);
    return () => chrome.runtime.onMessage.removeListener(handleMessage);
  },
};
