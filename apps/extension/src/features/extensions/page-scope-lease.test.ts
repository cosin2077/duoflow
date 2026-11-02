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

  it("answers isCurrent without allocating scope entries", () => {
    const revocations = new PageScopeRevocations();
    const identity = { tabId: 7, frameId: 0, documentId: "document-a" };
    const lease = revocations.capture(identity);
    const tracked = revocations as unknown as TrackedScopes;
    const before = [
      tracked.tabControllers.size,
      tracked.frameControllers.size,
      tracked.documentControllers.size,
    ];

    for (let index = 0; index < 10; index += 1) {
      revocations.isCurrent({ ...identity, documentId: `document-${index}` }, lease);
    }

    expect([
      tracked.tabControllers.size,
      tracked.frameControllers.size,
      tracked.documentControllers.size,
    ]).toEqual(before);
  });

  it("prunes dead documents of the same frame while keeping the current one", () => {
    const revocations = new PageScopeRevocations();
    revocations.capture({ tabId: 7, frameId: 0, documentId: "document-old" });
    const current = revocations.capture({ tabId: 7, frameId: 0, documentId: "document-new" });
    revocations.capture({ tabId: 8, frameId: 0, documentId: "document-other" });

    revocations.pruneDocuments(7, 0, "document-new");

    const tracked = revocations as unknown as TrackedScopes;
    expect([...tracked.documentControllers.keys()]).toEqual([
      ["7", "0", "document-new"].join("\0"),
      ["8", "0", "document-other"].join("\0"),
    ]);
    expect(
      revocations.isCurrent({ tabId: 7, frameId: 0, documentId: "document-new" }, current),
    ).toBe(true);
  });
});
