export const ENHANCED_PAGE_SCRIPT_ID = "web-assist-enhanced-page-control";

const PAGE_SCRIPT_PATH = "page-tools.js";

/**
 * HTTP(S) only. The wrapper needs a real page document with an origin, so matching <all_urls> also
 * covered chrome://, the webstore and every extension page where it could never run usefully.
 */
export const ENHANCED_PAGE_SCRIPT_MATCHES = ["http://*/*", "https://*/*"];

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
    [key]?: { dispose?: unknown };
  };
  // Symbol.for is a global registry, so a page can pre-seed this key before injection with a
  // non-function or a throwing dispose. Verify the wrapper is ours before calling into it instead
  // of letting the failure disappear into Promise.allSettled.
  const installed = target[key];
  if (!installed || typeof installed.dispose !== "function") {
    throw new Error("Enhanced page control wrapper is missing or was replaced");
  }
  installed.dispose();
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
          // Only where the feature can actually do anything: the MAIN-world wrapper is useless on
          // privileged Chrome pages and on extension pages, so it must not be injected there.
          matches: ENHANCED_PAGE_SCRIPT_MATCHES,
          allFrames: true,
          runAt: "document_start",
          world: "MAIN",
          // Do not survive a browser restart: the registration is re-derived from the permission
          // setting at every startup, so a stale persisted script would outlive a revoked grant.
          persistAcrossSessions: false,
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
