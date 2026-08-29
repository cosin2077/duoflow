import { describe, expect, it } from "vitest";

import { PageScopeRevocations } from "./page-scope-lease";

interface TrackedScopes {
  tabEpochs: Map<string, number>;
  frameEpochs: Map<string, number>;
  documentEpochs: Map<string, number>;
  tabControllers: Map<string, AbortController>;
  frameControllers: Map<string, AbortController>;
  documentControllers: Map<string, AbortController>;
}

describe("Page scope revocations", () => {
  it("releases descendant tracking when an entire tab is revoked", () => {
    const revocations = new PageScopeRevocations();
    const removedLease = revocations.capture({ tabId: 7, frameId: 0, documentId: "document-a" });
    revocations.capture({ tabId: 7, frameId: 2, documentId: "document-b" });
    revocations.capture({ tabId: 8, frameId: 0, documentId: "document-c" });

    revocations.revoke({ tabId: 7 });

    const tracked = revocations as unknown as TrackedScopes;
    expect([...tracked.frameControllers.keys()]).toEqual([["8", "0"].join("\0")]);
    expect([...tracked.documentControllers.keys()]).toEqual([["8", "0", "document-c"].join("\0")]);
    expect([...tracked.frameEpochs.keys()]).toEqual([]);
    expect([...tracked.documentEpochs.keys()]).toEqual([]);
    expect(removedLease.signal.aborted).toBe(true);
    expect(
      revocations.isCurrent({ tabId: 7, frameId: 0, documentId: "document-a" }, removedLease),
    ).toBe(false);
  });
});
