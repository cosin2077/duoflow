import { describe, expect, it } from "vitest";

import { DocumentRegistry } from "../supervisor/document-registry";
import { authorizePageRuntimePlugin } from "./page-plugin-access";

function registry() {
  const documents = new DocumentRegistry();
  documents.register({
    tabId: 7,
    frameId: 0,
    documentId: "document-1",
    url: "https://example.com/article",
    navigationEpoch: 1,
    registeredAt: 1,
  });
  return documents;
}

describe("page runtime plugin access", () => {
  it("authorizes an exact live document only when Enhanced Page Control is enabled", () => {
    expect(
      authorizePageRuntimePlugin(
        { documentId: "document-1" },
        { tabId: 7, frameId: 0 },
        registry(),
        { enhancedControl: true, runJs: true, pageRuntimePlugins: true },
      ),
    ).toEqual({
      origin: "https://example.com",
      tabId: 7,
      frameId: 0,
      documentId: "document-1",
    });
  });

  it("rejects a stale document identity and a disabled enhanced-control boundary", () => {
    expect(() =>
      authorizePageRuntimePlugin(
        { documentId: "stale-document" },
        { tabId: 7, frameId: 0 },
        registry(),
        { enhancedControl: true, runJs: true, pageRuntimePlugins: true },
      ),
    ).toThrow("文档身份");
    expect(() =>
      authorizePageRuntimePlugin(
        { documentId: "document-1" },
        { tabId: 7, frameId: 0 },
        registry(),
        { enhancedControl: false, runJs: true, pageRuntimePlugins: true },
      ),
    ).toThrow("Enhanced Page Control");
    expect(() =>
      authorizePageRuntimePlugin(
        { documentId: "document-1" },
        { tabId: 7, frameId: 0 },
        registry(),
        { enhancedControl: true, runJs: true, pageRuntimePlugins: false },
      ),
    ).toThrow("独立授权");
  });
});
