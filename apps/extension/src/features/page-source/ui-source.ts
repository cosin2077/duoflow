import {
  type PageSourceKind,
  type PageSourceOverlay,
  PageSourceOverlaySchema,
  type PageSourceReadResult,
  PageSourceReadResultSchema,
  type PageSourceResource,
  PageSourceResourceSchema,
  type PageSourceSearchHit,
  PageSourceSearchHitSchema,
} from "@web-assist/contracts";
import { createChromeRpcClient } from "../../platform/messaging/client";
import { chromeArtifactSource } from "../artifacts/source";
import { downloadBlob } from "./download";

export interface PageSourceUiSource {
  activeTab(): Promise<{ id: number; url: string; title: string }>;
  capture(tabId: number): Promise<PageSourceResource[]>;
  list(tabId: number): Promise<PageSourceResource[]>;
  search(input: {
    tabId: number;
    text: string;
    regex?: boolean;
    kinds?: PageSourceKind[];
  }): Promise<PageSourceSearchHit[]>;
  read(input: {
    resourceId: string;
    startLine: number;
    lineCount: number;
  }): Promise<PageSourceReadResult>;
  listOverlays(tabId: number): Promise<PageSourceOverlay[]>;
  applyOverlay(input: {
    tabId: number;
    kind: "css" | "javascript";
    code: string;
    persistent: boolean;
  }): Promise<PageSourceOverlay>;
  removeOverlay(id: string): Promise<boolean>;
  setOverlayEnabled(id: string, enabled: boolean): Promise<PageSourceOverlay>;
  downloadArtifact(id: string, name?: string): Promise<void>;
}

const rpc = () => createChromeRpcClient();

export const chromePageSourceUiSource: PageSourceUiSource = {
  async activeTab() {
    const tab = (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
    if (tab?.id === undefined) throw new Error("找不到当前标签页");
    return { id: tab.id, url: tab.url ?? "", title: tab.title ?? "当前标签页" };
  },
  async capture(tabId) {
    return PageSourceResourceSchema.array().parse(
      await rpc().call("page.source.capture", { tabId }),
    );
  },
  async list(tabId) {
    return PageSourceResourceSchema.array().parse(await rpc().call("page.source.list", { tabId }));
  },
  async search(input) {
    return PageSourceSearchHitSchema.array().parse(
      await rpc().call("page.source.search", { ...input, limit: 50 }),
    );
  },
  async read(input) {
    return PageSourceReadResultSchema.parse(await rpc().call("page.source.read", input));
  },
  async listOverlays(tabId) {
    return PageSourceOverlaySchema.array().parse(
      await rpc().call("page.source.overlay.list", { tabId }),
    );
  },
  async applyOverlay(input) {
    return PageSourceOverlaySchema.parse(await rpc().call("page.source.overlay.apply", input));
  },
  async removeOverlay(id) {
    return Boolean(await rpc().call("page.source.overlay.remove", { id }));
  },
  async setOverlayEnabled(id, enabled) {
    return PageSourceOverlaySchema.parse(
      await rpc().call("page.source.overlay.toggle", { id, enabled }),
    );
  },
  async downloadArtifact(id, name) {
    const artifact = await chromeArtifactSource.get(id);
    // A page-source dump can be several megabytes; revoking synchronously after click() races the
    // browser's read of the blob and can cancel the download, so revoke on a deferred tick like the
    // capture download path already does.
    downloadBlob(artifact.blob, name ?? artifact.name ?? "page-source.txt");
  },
};
