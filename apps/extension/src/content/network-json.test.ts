import { afterEach, describe, expect, it, vi } from "vitest";
import { ContentPageExecutor } from "./executor";
import { inspectJsonPayload, projectFields, resolveJsonPath } from "./network-json";
import { NetworkObserver, PAGE_OBSERVER_CHANNEL } from "./network-observer";

function dispatchObservedFetch(entry: Record<string, unknown>, sequence: number): void {
  window.dispatchEvent(
    new MessageEvent("message", {
      origin: window.location.origin,
      source: window,
      data: {
        channel: PAGE_OBSERVER_CHANNEL,
        direction: "observation",
        sequence,
        entry,
      },
    }),
  );
}

describe("network-json helpers", () => {
  it("resolves nested jsonPath, blocks prototype keys, and projects selected fields", () => {
    const payload = {
      data: {
        items: [
          { id: 1, title: "Alpha", meta: { price: 19 }, secret: "hide" },
          { id: 2, title: "Beta", meta: { price: 29 }, secret: "hide2" },
        ],
      },
    };
    expect(resolveJsonPath(payload, "data.items[1].meta.price")).toBe(29);
    expect(resolveJsonPath(payload, "__proto__.polluted")).toBeUndefined();
    expect(
      projectFields(resolveJsonPath(payload, "data.items"), ["id", "title", "meta.price"]),
    ).toEqual([
      { id: 1, title: "Alpha", "meta.price": 19 },
      { id: 2, title: "Beta", "meta.price": 29 },
    ]);

    const { inspection } = inspectJsonPayload(payload, { fields: ["id", "title"] });
    expect(inspection.topLevelType).toBe("object");
    expect(inspection.targetPath).toBe("data.items");
    expect(inspection.totalItems).toBe(2);
    expect(inspection.sample).toEqual([
      { id: 1, title: "Alpha" },
      { id: 2, title: "Beta" },
    ]);
  });
});

describe("NetworkObserver Network-First read & observed GET replay", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    document.body.innerHTML = "";
  });

  it("filters network snapshots, inspects JSON responses, and surfaces observedJsonApis in page_snapshot", async () => {
    document.body.innerHTML = `<main><h1>Catalog</h1><button>Next</button></main>`;
    const executor = new ContentPageExecutor(
      document,
      "net-first-doc",
      undefined,
      undefined,
      undefined,
      {
        isPageNetworkHookEnabled: () => false,
      },
    );
    try {
      const origin = window.location.origin;
      dispatchObservedFetch(
        {
          type: "fetch",
          phase: "response",
          networkId: "fetch-catalog-1",
          method: "GET",
          url: `${origin}/api/catalog?page=1`,
          status: 200,
          contentType: "application/json",
          summary: JSON.stringify({
            total: 40,
            items: [
              { id: "p1", name: "Desk", price: 199 },
              { id: "p2", name: "Chair", price: 299 },
            ],
          }),
          timestamp: Date.now(),
        },
        1,
      );
      dispatchObservedFetch(
        {
          type: "fetch",
          phase: "response",
          networkId: "fetch-err-2",
          method: "POST",
          url: `${origin}/api/telemetry`,
          status: 500,
          summary: "internal error",
          timestamp: Date.now(),
        },
        2,
      );

      const snapshot = executor.snapshot();
      expect(snapshot.observedJsonApis).toEqual([
        {
          networkId: "fetch-catalog-1",
          method: "GET",
          path: "/api/catalog?page=1",
          status: 200,
          arrayPath: "items",
          itemCount: 2,
          itemKeys: ["id", "name", "price"],
        },
      ]);

      const filtered = (await executor.execute({
        type: "networkLog",
        action: "snapshot",
        urlIncludes: "/api/catalog",
        method: "GET",
        statusRange: "2xx",
        hasJsonBody: true,
        limit: 10,
      })) as { entries: Array<{ networkId?: string }> };
      expect(filtered.entries).toHaveLength(1);
      expect(filtered.entries[0]?.networkId).toBe("fetch-catalog-1");

      const inspected = (await executor.execute({
        type: "networkLog",
        action: "inspect",
        networkId: "fetch-catalog-1",
        jsonPath: "items",
        fields: ["id", "price"],
      })) as {
        found: boolean;
        inspection?: { totalItems?: number; sample?: unknown };
      };
      expect(inspected.found).toBe(true);
      expect(inspected.inspection?.totalItems).toBe(2);
      expect(inspected.inspection?.sample).toEqual([
        { id: "p1", price: 199 },
        { id: "p2", price: 299 },
      ]);
    } finally {
      executor.dispose();
    }
  });

  it("replays observed same-origin GET pagination, redacts sensitive fields, and circuit-breaks on 429", async () => {
    const observer = new NetworkObserver(performance, window, document, undefined, () => false);
    const origin = window.location.origin;
    const fetchSpy = vi.spyOn(window, "fetch").mockImplementation(async (input) => {
      const url = new URL(String(input));
      const page = url.searchParams.get("page");
      if (page === "3") {
        return new Response("rate limited", { status: 429 });
      }
      return new Response(
        JSON.stringify({
          data: [
            { id: `item-${page}-a`, name: `Row ${page}A`, accessToken: "secret-should-redact" },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });

    try {
      dispatchObservedFetch(
        {
          type: "fetch",
          phase: "response",
          networkId: "fetch-list-1",
          method: "GET",
          url: `${origin}/api/items?page=1&sort=asc`,
          status: 200,
          summary: '{"data":[{"id":"1"},{"id":"2"}]}',
          timestamp: Date.now(),
        },
        1,
      );

      const replayed = await observer.replayObservedGet({
        networkId: "fetch-list-1",
        queryVariants: [{ page: 2 }, { page: 3 }, { page: 4 }],
        jsonPath: "data",
        maxConcurrency: 1,
        includeFullMerged: true,
      });

      expect(fetchSpy).toHaveBeenCalledTimes(2);
      expect(replayed.circuitBroken).toEqual({ status: 429, atVariantIndex: 1 });
      expect(replayed.completedVariants).toBe(1);
      expect(replayed.fullMerged).toEqual([
        { id: "item-2-a", name: "Row 2A", accessToken: "[redacted]" },
      ]);
    } finally {
      observer.dispose();
    }
  });

  it("rejects unobserved IDs, non-GET methods, and cross-origin endpoints in replayObservedGet", async () => {
    const observer = new NetworkObserver(performance, window, document, undefined, () => false);
    const origin = window.location.origin;
    try {
      dispatchObservedFetch(
        {
          type: "fetch",
          phase: "response",
          networkId: "fetch-post",
          method: "POST",
          url: `${origin}/api/submit`,
          status: 200,
          summary: '{"ok":true}',
          timestamp: Date.now(),
        },
        1,
      );
      dispatchObservedFetch(
        {
          type: "fetch",
          phase: "response",
          networkId: "fetch-cross",
          method: "GET",
          url: "https://other-origin.example/api/items",
          status: 200,
          summary: '{"items":[1,2]}',
          timestamp: Date.now(),
        },
        2,
      );

      dispatchObservedFetch(
        {
          type: "fetch",
          phase: "response",
          networkId: "fetch-unknown-method",
          url: `${origin}/api/mutate`,
          status: 200,
          summary: '{"ok":true}',
          timestamp: Date.now(),
        },
        3,
      );

      await expect(
        observer.replayObservedGet({ networkId: "missing-id", queryVariants: [{ page: 2 }] }),
      ).rejects.toThrow(/未在当前文档捕获/);
      await expect(
        observer.replayObservedGet({ networkId: "fetch-post", queryVariants: [{ page: 2 }] }),
      ).rejects.toThrow(/仅允许只读复用 GET/);
      await expect(
        observer.replayObservedGet({
          networkId: "fetch-unknown-method",
          queryVariants: [{ page: 2 }],
        }),
      ).rejects.toThrow(/无法确认该请求的 HTTP 方法为只读 GET/);
      await expect(
        observer.replayObservedGet({ networkId: "fetch-cross", queryVariants: [{ page: 2 }] }),
      ).rejects.toThrow(/拒绝跨域复用/);
    } finally {
      observer.dispose();
    }
  });

  it("sends JSON Accept and X-Requested-With headers during replayObservedGet for content-negotiated endpoints", async () => {
    const observer = new NetworkObserver(performance, window, document, undefined, () => false);
    const origin = window.location.origin;
    const fetchSpy = vi.spyOn(window, "fetch").mockImplementation(async (_input, init) => {
      const headers = new Headers(init?.headers);
      if (
        headers.get("accept")?.includes("application/json") &&
        headers.get("x-requested-with") === "XMLHttpRequest"
      ) {
        return new Response(JSON.stringify({ results: [{ name: "AI", count: 26 }] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response("<html><body>Not JSON</body></html>", {
        status: 200,
        headers: { "content-type": "text/html" },
      });
    });

    try {
      dispatchObservedFetch(
        {
          type: "fetch",
          phase: "response",
          networkId: "fetch-discourse-tags",
          method: "GET",
          url: `${origin}/tags/filter/search?q=&limit=8&categoryId=4`,
          status: 200,
          summary: '{"results":[]}',
          timestamp: Date.now(),
        },
        1,
      );

      const replayed = await observer.replayObservedGet({
        networkId: "fetch-discourse-tags",
        queryVariants: [{ q: "ai" }],
        jsonPath: "results",
        includeFullMerged: true,
      });

      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(replayed.completedVariants).toBe(1);
      expect(replayed.variants[0]?.error).toBeUndefined();
      expect(replayed.fullMerged).toEqual([{ name: "AI", count: 26 }]);
    } finally {
      observer.dispose();
    }
  });
});
