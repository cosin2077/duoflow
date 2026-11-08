import { PageTargetSchema } from "@web-assist/contracts";
import { describe, expect, it, vi } from "vitest";

import { clearRemovedResearchAnchors } from "./anchor-page-cleanup";

function target(tabId: number, url: string) {
  return PageTargetSchema.parse({
    tabId,
    frameId: 0,
    documentId: `document-${tabId}`,
    url,
  });
}

describe("clearRemovedResearchAnchors", () => {
  it("notifies all registered pages on matching origins using normalized page identity", async () => {
    const anchors = [
      { id: "research-one", pageKey: "https://example.test/article?_wa_task=run#section" },
      { id: "research-two", pageKey: "https://other.test/article" },
    ];
    const send = vi.fn<Parameters<typeof clearRemovedResearchAnchors>[2]>(async () => undefined);

    await clearRemovedResearchAnchors(
      anchors,
      [
        target(1, "https://example.test/article"),
        target(2, "https://example.test/another?page=2"),
        target(3, "https://other.test/elsewhere"),
        target(4, "https://unrelated.test/article"),
      ],
      send,
    );

    expect(send).toHaveBeenCalledTimes(3);
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ tabId: 1 }), {
      type: "clearReadingAid",
      ids: ["research-one"],
    });
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ tabId: 2 }), {
      type: "clearReadingAid",
      ids: ["research-one"],
    });
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ tabId: 3 }), {
      type: "clearReadingAid",
      ids: ["research-two"],
    });
  });

  it("continues clearing other documents when one registered page is stale", async () => {
    const send = vi
      .fn<Parameters<typeof clearRemovedResearchAnchors>[2]>()
      .mockRejectedValueOnce(new Error("stale document"))
      .mockResolvedValue(undefined);

    await clearRemovedResearchAnchors(
      [{ id: "research-one", pageKey: "https://example.test/article" }],
      [target(1, "https://example.test/article"), target(2, "https://example.test/article")],
      send,
    );

    expect(send).toHaveBeenCalledTimes(2);
  });

  it("chunks removed ids to the page-command limit", async () => {
    const ids = Array.from({ length: 31 }, (_, index) => `research-${index}`);
    const send = vi.fn<Parameters<typeof clearRemovedResearchAnchors>[2]>(async () => undefined);

    await clearRemovedResearchAnchors(
      ids.map((id) => ({ id, pageKey: "https://example.test/article" })),
      [target(1, "https://example.test/article")],
      send,
    );

    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls.map(([, command]) => command.ids.map((id) => id))).toEqual([
      ids.slice(0, 30),
      ids.slice(30),
    ]);
  });
});
