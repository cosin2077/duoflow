import {
  domainError,
  type PageSourceOverlay,
  type PageSourceReadRequest,
  type PageSourceReadResult,
  type PageSourceResource,
  type PageSourceSearchHit,
  type PageSourceSearchQuery,
} from "@web-assist/contracts";
import type { WebAssistDatabase } from "../../platform/storage/database";
import type { ArtifactService } from "../artifacts/service";
import type { CdpPageController } from "../page-control/cdp/controller";
import type { DocumentBinding } from "../supervisor/document-registry";
import { PageSourceCollector } from "./collector";
import { PageSourceIndexer } from "./indexer";
import { type ApplyPageSourceOverlayInput, PageSourceOverlayService } from "./overlay";
import { fetchSameOriginSourceMap } from "./source-map-fetch";

export interface PageSourceWorkspaceApi {
  capture(input: {
    tabId: number;
    documentId: string;
    signal?: AbortSignal;
  }): Promise<PageSourceResource[]>;
  list(input: { tabId: number; documentId?: string }): Promise<PageSourceResource[]>;
  search(input: PageSourceSearchQuery): Promise<PageSourceSearchHit[]>;
  read(input: PageSourceReadRequest): Promise<PageSourceReadResult>;
  applyOverlay(input: ApplyPageSourceOverlayInput): Promise<PageSourceOverlay>;
  removeOverlay(id: string): Promise<boolean>;
  listOverlays(input?: { tabId?: number; origin?: string }): Promise<PageSourceOverlay[]>;
  setOverlayEnabled(id: string, enabled: boolean): Promise<PageSourceOverlay>;
  replayOverlays(tabId: number, documentId: string, url: string): Promise<PageSourceOverlay[]>;
  releaseOverlayTab(tabId: number): Promise<void>;
  revokeJavaScriptOverlays(): Promise<void>;
  revoke(): Promise<void>;
}

export class PageSourceWorkspace implements PageSourceWorkspaceApi {
  private readonly activeCaptures = new Set<AbortController>();

  constructor(
    private readonly collector: PageSourceCollector,
    private readonly indexer: PageSourceIndexer,
    private readonly overlays: PageSourceOverlayService,
  ) {}

  async capture(input: { tabId: number; documentId: string; signal?: AbortSignal }) {
    const controller = new AbortController();
    this.activeCaptures.add(controller);
    const signal = input.signal
      ? AbortSignal.any([input.signal, controller.signal])
      : controller.signal;
    try {
      return await this.collector.capture({ ...input, signal });
    } finally {
      this.activeCaptures.delete(controller);
    }
  }

  list(input: { tabId: number; documentId?: string }) {
    return this.indexer.list(input);
  }

  search(input: PageSourceSearchQuery) {
    return this.indexer.search(input);
  }

  read(input: PageSourceReadRequest) {
    return this.indexer.read(input);
  }

  applyOverlay(input: ApplyPageSourceOverlayInput) {
    return this.overlays.apply(input);
  }

  removeOverlay(id: string) {
    return this.overlays.remove(id);
  }

  listOverlays(input: { tabId?: number; origin?: string } = {}) {
    return this.overlays.list(input);
  }

  setOverlayEnabled(id: string, enabled: boolean) {
    return this.overlays.setEnabled(id, enabled);
  }

  replayOverlays(tabId: number, documentId: string, url: string) {
    return this.overlays.replay(tabId, documentId, url);
  }

  releaseOverlayTab(tabId: number) {
    return this.overlays.releaseTab(tabId);
  }

  revokeJavaScriptOverlays() {
    return this.overlays.revokeAll("javascript");
  }

  async revoke() {
    for (const controller of this.activeCaptures) {
      controller.abort(new DOMException("Page Source permission was revoked", "AbortError"));
    }
    await this.overlays.revokeAll();
  }
}

function executeDomCapture(): string {
  return document.documentElement.outerHTML;
}

export function createChromePageSourceWorkspace(
  database: WebAssistDatabase,
  artifacts: ArtifactService,
  cdp: CdpPageController,
  authorizeJavaScript: () => Promise<void>,
  getDocument: (tabId: number) => DocumentBinding | undefined,
): PageSourceWorkspace {
  const indexer = new PageSourceIndexer(database, artifacts);
  const overlays = new PageSourceOverlayService(
    database,
    {
      insertCSS: (tabId, css) =>
        chrome.scripting.insertCSS({ target: { tabId, frameIds: [0] }, css, origin: "USER" }),
      removeCSS: (tabId, css) =>
        chrome.scripting.removeCSS({ target: { tabId, frameIds: [0] }, css, origin: "USER" }),
      async executeUserScript(tabId, code) {
        const results = await chrome.userScripts.execute({
          target: { tabId, frameIds: [0] },
          world: "MAIN",
          injectImmediately: true,
          js: [{ code }],
        });
        const failure = results.find(({ error }) => error !== undefined);
        if (failure?.error) throw new Error(failure.error);
      },
      registerUserScript: (id, matches, code) =>
        chrome.userScripts.register([
          { id, matches, js: [{ code }], runAt: "document_start", world: "MAIN" },
        ]),
      unregisterUserScript: (id) => chrome.userScripts.unregister({ ids: [id] }),
      async userScriptsAvailable() {
        try {
          await chrome.userScripts.getScripts();
          return true;
        } catch {
          return false;
        }
      },
      async currentTarget(tabId) {
        const binding = getDocument(tabId);
        const frame = await chrome.webNavigation.getFrame({ tabId, frameId: 0 });
        const latest = getDocument(tabId);
        if (
          !binding?.chromeDocumentId ||
          !frame?.documentId ||
          !frame.url ||
          binding.chromeDocumentId !== frame.documentId ||
          latest?.documentId !== binding.documentId ||
          latest.chromeDocumentId !== binding.chromeDocumentId
        ) {
          throw domainError("STALE_TARGET", "The current Tab document is unavailable");
        }
        return { documentId: binding.documentId, url: frame.url };
      },
      now: Date.now,
    },
    authorizeJavaScript,
  );
  const collector = new PageSourceCollector({
    cdp,
    async getTab(tabId) {
      const tab = await chrome.tabs.get(tabId);
      return tab.url === undefined ? {} : { url: tab.url };
    },
    async captureDom(tabId) {
      const result = await chrome.scripting.executeScript({
        target: { tabId, frameIds: [0] },
        func: executeDomCapture,
      });
      const html = result[0]?.result;
      if (typeof html !== "string") throw new Error("The current DOM could not be serialized");
      return html;
    },
    fetchSourceMap: fetchSameOriginSourceMap,
    store: (input, signal) => indexer.store(input, signal),
  });
  return new PageSourceWorkspace(collector, indexer, overlays);
}
