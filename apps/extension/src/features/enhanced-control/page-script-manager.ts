export const ENHANCED_PAGE_SCRIPT_ID = "web-assist-enhanced-page-control";

const PAGE_SCRIPT_PATH = "page-tools.js";

interface ScriptingGateway {
  getRegisteredContentScripts(
    filter: chrome.scripting.ContentScriptFilter,
  ): Promise<Array<{ id: string }>>;
  registerContentScripts(scripts: chrome.scripting.RegisteredContentScript[]): Promise<void>;
  unregisterContentScripts(filter: chrome.scripting.ContentScriptFilter): Promise<void>;
  executeScript(injection: chrome.scripting.ScriptInjection<[], void>): Promise<unknown>;
}

interface TabsGateway {
  query(queryInfo: chrome.tabs.QueryInfo): Promise<Array<{ id?: number | undefined }>>;
}

function disposeEnhancedPageControl(): void {
  const key = Symbol.for("web-assist.enhanced-page-control.v1");
  const target = window as Window & {
    [key]?: { dispose(): void };
  };
  target[key]?.dispose();
  delete target[key];
}

export class EnhancedPageScriptManager {
  private pending = Promise.resolve();

  constructor(
    private readonly scripting: ScriptingGateway,
    private readonly tabs: TabsGateway,
  ) {}

  reconcile(enabled: boolean): Promise<void> {
    const operation = this.pending.then(() => this.apply(enabled));
    this.pending = operation.catch(() => undefined);
    return operation;
  }

  private async apply(enabled: boolean): Promise<void> {
    const registered = await this.scripting.getRegisteredContentScripts({
      ids: [ENHANCED_PAGE_SCRIPT_ID],
    });
    const isRegistered = registered.some(({ id }) => id === ENHANCED_PAGE_SCRIPT_ID);
    if (enabled === isRegistered) return;

    if (enabled) {
      await this.scripting.registerContentScripts([
        {
          id: ENHANCED_PAGE_SCRIPT_ID,
          js: [PAGE_SCRIPT_PATH],
          matches: ["<all_urls>"],
          allFrames: true,
          runAt: "document_start",
          world: "MAIN",
          persistAcrossSessions: true,
        },
      ]);
      await this.executeInOpenTabs({
        files: [PAGE_SCRIPT_PATH],
        world: "MAIN",
        injectImmediately: true,
      });
      return;
    }

    await this.scripting.unregisterContentScripts({ ids: [ENHANCED_PAGE_SCRIPT_ID] });
    await this.executeInOpenTabs({
      func: disposeEnhancedPageControl,
      world: "MAIN",
      injectImmediately: true,
    });
  }

  private async executeInOpenTabs(
    injection: Omit<chrome.scripting.ScriptInjection<[], void>, "target">,
  ): Promise<void> {
    const tabs = await this.tabs.query({});
    await Promise.allSettled(
      tabs.flatMap(({ id }) =>
        id === undefined
          ? []
          : [
              this.scripting.executeScript({
                ...injection,
                target: { tabId: id, allFrames: true },
              } as chrome.scripting.ScriptInjection<[], void>),
            ],
      ),
    );
  }
}
