import { createId, RpcRequestSchema } from "@duoflow/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createNativeHttpObservationPolicy, NativeHttpObserver } from "./native-http-observer";

function harness() {
  const data: Record<string, unknown> = {};
  const storage = {
    get: vi.fn(async (key: string) => ({ [key]: structuredClone(data[key]) })),
    set: vi.fn(async (items: Record<string, unknown>) => {
      Object.assign(data, structuredClone(items));
    }),
  };
  const observer = new NativeHttpObserver(storage);
  return { observer, storage, data };
}
function event(changes: Partial<Parameters<NativeHttpObserver["accept"]>[1]> = {}) {
  return {
    requestId: "one",
    tabId: 1,
    frameId: 0,
    documentId: "doc",
    type: "xmlhttprequest",
    url: "https://page.test/items?token=private",
    method: "POST",
    timeStamp: 1,
    initiator: "https://page.test",
    ...changes,
  };
}
function rpc(method: string) {
  return RpcRequestSchema.parse({
    version: 1,
    id: createId("request"),
    method,
    params: { documentId: "logical" },
  });
}
afterEach(() => {
  vi.useRealTimers();
});
describe("browser-owned HTTP observations", () => {
  it("recovers an initial storage read failure without replacing restored history", async () => {
    const h = harness();
    await h.observer.accept("request", event());
    await h.observer.snapshot(1, "doc", 100);
    const restored = new NativeHttpObserver(h.storage);
    h.storage.get.mockRejectedValueOnce(Error("initial read failed"));
    await expect(restored.snapshot(1, "doc", 100)).rejects.toThrow("initial read failed");
    expect((await restored.snapshot(1, "doc", 100)).total).toBe(1);
    await restored.accept("complete", event({ timeStamp: 2 }));
    expect((await restored.snapshot(1, "doc", 100)).entries.map((row) => row.phase)).toEqual([
      "request",
      "complete",
    ]);
  });
  it("never recreates a new owner from headers after pending eviction", async () => {
    const h = harness();
    let owner = { runId: "A", foreground: false };
    const record = vi.fn();
    const gap = vi.fn();
    const observer = new NativeHttpObserver(h.storage, { owner: () => owner, record, gap });
    await observer.accept("request", event({ requestId: "victim" }));
    for (let i = 0; i < 256; i++)
      await observer.accept("request", event({ requestId: `other-${i}` }));
    owner = { runId: "B", foreground: false };
    await observer.accept(
      "headers",
      event({ requestId: "victim", requestHeaders: [{ name: "x-fixture", value: "first" }] }),
    );
    await observer.accept("response", event({ requestId: "victim", timeStamp: 2 }));
    expect(
      record.mock.calls
        .filter(([, entry]) => entry.requestId === "victim")
        .map(([owner]) => owner.runId),
    ).toEqual(["A"]);
    expect(gap).toHaveBeenCalledWith(expect.objectContaining({ runId: "A" }));
  });
  it("reapplies the global character budget when sent headers grow a request", async () => {
    const h = harness();
    const url = `https://page.test/${"x".repeat(3800)}`;
    for (let i = 0; i < 650; i++) {
      await h.observer.accept("request", event({ requestId: `early-${i}`, url }));
      await h.observer.accept("complete", event({ requestId: `early-${i}`, url, timeStamp: 2 }));
    }
    for (let i = 0; i < 256; i++)
      await h.observer.accept("request", event({ requestId: `pending-${i}`, url }));
    const before = await h.observer.snapshot(1, "doc", 100);
    for (let i = 0; i < 256; i++)
      await h.observer.accept(
        "headers",
        event({
          requestId: `pending-${i}`,
          url,
          requestHeaders: [
            { name: "x-one", value: "a".repeat(450) },
            { name: "x-two", value: "b".repeat(450) },
          ],
        }),
      );
    const after = await h.observer.snapshot(1, "doc", 100);
    const state = Object.values(h.data)[0] as { entries: unknown[] };
    expect(
      state.entries.reduce<number>((sum, row) => sum + JSON.stringify(row).length, 0),
    ).toBeLessThanOrEqual(8_000_000);
    expect(after.bufferDiscarded).toBeGreaterThanOrEqual(before.bufferDiscarded);
  });
  it("bounds history and in-flight state with durable loss counters", async () => {
    const h = harness();
    for (let i = 0; i < 1001; i++)
      await h.observer.accept("request", event({ requestId: `request-${i}` }));
    const log = await h.observer.snapshot(1, "doc", 100);
    expect(log).toMatchObject({
      total: 1000,
      shown: 100,
      bufferDiscarded: 1,
      pendingDiscarded: 745,
    });
    const restored = new NativeHttpObserver(h.storage);
    expect(await restored.snapshot(1, "doc", 100)).toMatchObject({
      bufferDiscarded: 1,
      pendingDiscarded: 745,
    });
  });
  it("pins event-time ownership across a later run and Worker reconstruction", async () => {
    const h = harness();
    let owner = { runId: "one", callId: "call-one", foreground: false };
    const record = vi.fn();
    const first = new NativeHttpObserver(h.storage, { owner: () => owner, record });
    await first.accept("request", event());
    await first.snapshot(1, "doc", 100);
    owner = { runId: "two", callId: "call-two", foreground: false };
    const restored = new NativeHttpObserver(h.storage, { owner: () => owner, record });
    await restored.accept("response", event({ timeStamp: 2, statusCode: 200 }));
    expect(record.mock.calls.map(([owner]) => owner.runId)).toEqual(["one", "one"]);
    expect(record.mock.calls[1]?.[0].callId).toBe("call-one");
  });
  it("records actual metadata, excludes credentials and preserves the browser request identity", async () => {
    const h = harness();
    await h.observer.accept(
      "request",
      event({
        requestBody: {
          raw: [{ bytes: new TextEncoder().encode('{"password":"private","item":"ok"}').buffer }],
        },
      }),
    );
    await h.observer.accept(
      "request",
      event({
        requestHeaders: [
          { name: "Authorization", value: "Bearer private" },
          { name: "x-fixture", value: "first" },
        ],
      }),
    );
    await h.observer.accept(
      "response",
      event({
        timeStamp: 10,
        statusCode: 201,
        responseHeaders: [
          { name: "content-type", value: "application/json" },
          { name: "content-length", value: "7" },
        ],
      }),
    );
    await h.observer.accept("complete", event({ timeStamp: 15, statusCode: 201 }));
    const log = await h.observer.snapshot(1, "doc", 100);
    expect(log).toMatchObject({ source: "chrome.webRequest", api: "unknown", total: 3 });
    expect(log.entries[0]).toMatchObject({
      method: "POST",
      phase: "request",
      summary: '{"password":"[redacted]","item":"ok"}',
      headers: { Authorization: "[redacted]", "x-fixture": "first" },
    });
    expect(log.entries[1]).toMatchObject({
      phase: "response",
      status: 201,
      responseBytes: 7,
      durationMs: 9,
    });
    expect(log.entries[1]).not.toHaveProperty("summary");
    expect(new Set(log.entries.map((row) => row.networkId)).size).toBe(1);
    expect(JSON.stringify(h.data)).not.toContain("private");
  });
  it("waits for authoritative document identity and never assigns unknown or different frames", async () => {
    const h = harness();
    await h.observer.accept("request", event({ documentId: undefined }));
    expect((await h.observer.snapshot(1, "doc", 100)).entries).toEqual([]);
    await h.observer.accept("response", event({ timeStamp: 2 }));
    expect((await h.observer.snapshot(1, "doc", 100)).total).toBe(2);
    await h.observer.accept("request", event({ requestId: "child", frameId: 1 }));
    await h.observer.accept(
      "request",
      event({ requestId: "extension", initiator: "chrome-extension://other" }),
    );
    await h.observer.accept("response", event({ documentId: "new-doc", timeStamp: 3 }));
    expect((await h.observer.snapshot(1, "doc", 100)).total).toBe(2);
    expect((await h.observer.snapshot(1, "new-doc", 100)).total).toBe(0);
  });
  it("preserves inflight completion across clear and Worker recreation without replaying old request rows", async () => {
    const h = harness();
    await h.observer.accept("request", event());
    await h.observer.snapshot(1, "doc", 100);
    const restored = new NativeHttpObserver(h.storage);
    expect((await restored.snapshot(1, "doc", 100)).total).toBe(1);
    await restored.clear(1, "doc");
    await restored.accept("complete", event({ timeStamp: 2, statusCode: 200 }));
    expect((await restored.snapshot(1, "doc", 100)).entries.map((row) => row.phase)).toEqual([
      "complete",
    ]);
  });
  it("keeps redirect hops distinct under the same browser requestId", async () => {
    const h = harness();
    await h.observer.accept("request", event());
    await h.observer.accept("redirect", event({ timeStamp: 2, statusCode: 302 }));
    await h.observer.accept(
      "request",
      event({ url: "https://page.test/next", timeStamp: 3, method: "GET" }),
    );
    await h.observer.accept(
      "complete",
      event({ url: "https://page.test/next", timeStamp: 4, method: "GET", statusCode: 200 }),
    );
    const log = await h.observer.snapshot(1, "doc", 100);
    expect(log.entries.map((row) => row.phase)).toEqual([
      "request",
      "redirect",
      "request",
      "complete",
    ]);
    expect(new Set(log.entries.map((row) => row.networkId)).size).toBe(2);
    expect(new Set(log.entries.map((row) => row.requestId)).size).toBe(1);
  });
  it("omits files, binary and oversized bodies without recording paths or inventing bytes", async () => {
    const h = harness();
    await h.observer.accept(
      "request",
      event({ requestBody: { raw: [{ file: "/private/secret" }] } }),
    );
    await h.observer.accept(
      "request",
      event({ requestId: "large", requestBody: { raw: [{ bytes: new ArrayBuffer(65_537) }] } }),
    );
    const log = await h.observer.snapshot(1, "doc", 100);
    expect(
      log.entries.every((row) => row.summary === undefined && row.requestBytes === undefined),
    ).toBe(true);
    expect(JSON.stringify(h.data)).not.toContain("secret");
  });
  it("fails stale or foreign RPC senders and never discloses another physical document", async () => {
    const h = harness();
    await h.observer.accept("request", event());
    const sender = { id: "ext", tab: { id: 1 }, frameId: 0, documentId: "doc" };
    await expect(
      h.observer.route(rpc("network.native.read"), sender, "ext", async () => "other"),
    ).rejects.toMatchObject({ code: "STALE_TARGET" });
    await expect(
      h.observer.route(
        rpc("network.native.read"),
        { ...sender, id: "foreign" },
        "ext",
        async () => "doc",
      ),
    ).rejects.toMatchObject({ code: "STALE_TARGET" });
    await expect(
      h.observer.route(rpc("network.native.read"), sender, "ext", async () => "doc"),
    ).resolves.toMatchObject({ ok: true, value: { total: 1 } });
  });
  it("retains history if a clear cannot be durably stored", async () => {
    const h = harness();
    await h.observer.accept("request", event());
    await h.observer.snapshot(1, "doc", 100);
    h.storage.set.mockRejectedValueOnce(Error("fixture storage failure"));
    await expect(h.observer.clear(1, "doc")).rejects.toThrow("fixture storage failure");
    expect((await h.observer.snapshot(1, "doc", 100)).total).toBe(1);
  });

  it("skips excluded sites (by url, initiator, or tab url) and paused extension state, and prunes newly disallowed entries", async () => {
    const h = harness();
    const state = {
      extensionEnabled: true,
      excludedSitePatterns: ["*.alipay.com", "bank.example"],
    };
    const tabUrls = new Map<number, string>([
      [1, "https://docs.example/page"],
      [2, "https://portal.alipay.com/home"],
    ]);
    const policy = createNativeHttpObservationPolicy(
      () => state,
      (tabId) => tabUrls.get(tabId),
    );
    const observer = new NativeHttpObserver(h.storage, undefined, policy);

    // Allowed site is recorded.
    await observer.accept("request", event({ requestId: "ok-1", tabId: 1 }));
    // Excluded by request URL -> skipped.
    await observer.accept(
      "request",
      event({
        requestId: "exc-url",
        tabId: 1,
        url: "https://bank.example/api/transfer",
        initiator: "https://docs.example",
      }),
    );
    // Excluded by initiator -> skipped.
    await observer.accept(
      "request",
      event({
        requestId: "exc-init",
        tabId: 1,
        url: "https://cdn.thirdparty.test/metrics",
        initiator: "https://pay.alipay.com",
      }),
    );
    // Excluded by tracked tab URL -> skipped even when request URL & initiator differ.
    await observer.accept(
      "request",
      event({
        requestId: "exc-tab",
        tabId: 2,
        url: "https://api.thirdparty.test/ping",
        initiator: undefined,
      }),
    );

    expect((await observer.snapshot(1, "doc", 100)).entries.map((r) => r.requestId)).toEqual([
      "ok-1",
    ]);
    expect((await observer.snapshot(2, "doc", 100)).entries).toEqual([]);

    // Adding page.test to excludedSitePatterns prunes buffered entries and blocks new ones.
    state.excludedSitePatterns = ["*.alipay.com", "bank.example", "page.test"];
    expect(await observer.pruneDisallowed()).toBe(1);
    expect((await observer.snapshot(1, "doc", 100)).entries).toEqual([]);

    // Re-allowing page.test then pausing the extension blocks observation and prunes all entries.
    state.excludedSitePatterns = [];
    await observer.accept("request", event({ requestId: "ok-2", tabId: 1 }));
    expect((await observer.snapshot(1, "doc", 100)).total).toBe(1);

    state.extensionEnabled = false;
    await observer.accept("request", event({ requestId: "paused-1", tabId: 1 }));
    expect(await observer.pruneDisallowed()).toBe(1);
    expect((await observer.snapshot(1, "doc", 100)).entries).toEqual([]);
  });
});
