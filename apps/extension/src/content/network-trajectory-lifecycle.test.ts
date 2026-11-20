import { createHash } from "node:crypto";
import vm from "node:vm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { tryReadUpstreamFile } from "../../../../scripts/upstream-snapshot.mjs";
import {
  installPageNetworkObserver,
  type NetworkObservation,
  NetworkObserver,
} from "./network-observer";
import { PageTrajectoryObserver } from "./trajectory-observer";

const source = (
  await tryReadUpstreamFile(
    "userscript/tampermonkey.web-assist.js",
    process.cwd(),
    "8dcf9eecec288abcf55e9ce8f3055e094d0535aa",
  )
)?.toString("utf8");
let region = "";
if (source) {
  const start = source.indexOf("  // ---------- D2.5. 网络/DOM");
  const end = source.indexOf("  // ---------- D2. DOM 编辑工具辅助", start);
  if (start < 0 || end < start) throw Error("Fixed latest network region missing");
  region = source.slice(start, end);
}
function functionSource(name: string) {
  if (!source) throw Error(`Fixed latest ${name} missing`);
  const start = source.indexOf(`  function ${name}(`),
    end = source.indexOf("\n  }", start);
  if (start < 0 || end < start) throw Error(`Fixed latest ${name} missing`);
  return source.slice(start, end + 4);
}
interface Row {
  owner: { runId: string; callId?: string | undefined };
  data: Record<string, unknown>;
}
const cleanup: Array<() => void> = [];
afterEach(() => {
  for (const fn of cleanup.splice(0)) fn();
  vi.restoreAllMocks();
  vi.useRealTimers();
});
function harness(
  kind: "upstream" | "native",
  options: {
    length?: string;
    failure?: Error;
    held?: boolean;
    xhrEvent?: "load" | "error" | "abort" | "timeout";
  } = {},
) {
  const rows: Row[] = [],
    inbound: Promise<unknown>[] = [];
  const fixtureDocument = document.implementation.createHTMLDocument("network metrics");
  let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
  let response: Response | undefined;
  const reply = "响应😀";
  const original = vi.fn<typeof fetch>(async () => {
    vi.setSystemTime(Date.now() + 25);
    if (options.failure) throw options.failure;
    const headers = new Headers({ "content-type": "text/plain" });
    if (options.length !== undefined) headers.set("content-length", options.length);
    const body = options.held
      ? new ReadableStream<Uint8Array>({
          start(value) {
            controller = value;
            value.enqueue(new TextEncoder().encode(reply));
          },
        })
      : reply;
    response = new Response(body, { status: 201, headers });
    return response;
  });
  const xhrCalls: unknown[][] = [];
  class FixtureXhr extends EventTarget {
    status = 201;
    responseText = reply;
    open(...args: unknown[]) {
      xhrCalls.push(args);
      return "open-result";
    }
    setRequestHeader(...args: unknown[]) {
      xhrCalls.push(args);
      return "header-result";
    }
    getResponseHeader(name: string) {
      return name === "content-type" ? "text/plain" : null;
    }
    send(...args: unknown[]) {
      xhrCalls.push(args);
      vi.setSystemTime(Date.now() + 25);
      this.dispatchEvent(new Event(options.xhrEvent ?? "load"));
      return "send-result";
    }
  }
  const target = Object.assign(new EventTarget(), {
    fetch: original,
    XMLHttpRequest: FixtureXhr,
    document: fixtureDocument,
    performance,
    location: { href: "https://metrics.test/page", origin: "https://metrics.test" },
    postMessage(data: unknown) {
      inbound.push(
        Promise.resolve().then(() =>
          target.dispatchEvent(
            new MessageEvent("message", {
              source: target as unknown as MessageEventSource,
              origin: target.location.origin,
              data,
            }),
          ),
        ),
      );
    },
  });
  const contextFor = (runId: string) => ({
    storageScope: "scope",
    traceId: runId,
    runId,
    writerId: "writer",
    convId: runId,
    callId: "call",
  });
  let contexts = [contextFor("one")],
    generation = 1,
    toolOwner = "one";
  let observer: PageTrajectoryObserver | undefined, network: NetworkObserver | undefined;
  let upstream:
    | { flush(ctx: unknown, ending: boolean): void; network(data: unknown): void }
    | undefined;
  let dispose = () => {};
  if (kind === "upstream") {
    let id = 0;
    const context = vm.createContext({
      window: target,
      unsafeWindow: target,
      location: target.location,
      document: fixtureDocument,
      URL,
      TextEncoder,
      TextDecoder,
      Date,
      setTimeout,
      clearTimeout,
      console: { log() {} },
      uid: (prefix: string) => prefix + ++id,
      chatSettings: { trajectoryEnabled: true },
      deps: {
        getContexts: () => contexts,
        getToolOwners: () => contexts.filter((context) => context.runId === toolOwner),
        getForegroundId: () => contexts[0]?.convId,
        record: (owner: Row["owner"], category: string, data: Row["data"]) => {
          if (category === "browser.network") rows.push({ owner, data });
          return true;
        },
      },
    });
    vm.runInContext(
      `${functionSource("createTrajectoryBrowserObserver")}\nconst trajectoryBrowserObserver=createTrajectoryBrowserObserver(deps);\n${functionSource("captureTrajectoryNetwork")}\n${region}\ninstallNetHook();globalThis.metricObserver=trajectoryBrowserObserver;`,
      context,
    );
    upstream = vm.runInContext("metricObserver", context);
    dispose = () => upstream?.flush(null, true);
  } else {
    const capture = installPageNetworkObserver(target as unknown as Window);
    network = new NetworkObserver(performance, target as unknown as Window, fixtureDocument);
    observer = new PageTrajectoryObserver(
      fixtureDocument,
      target as unknown as Window,
      "doc",
      async (packet) => {
        for (const row of packet.rows) if (row.category === "network") rows.push(row);
        return { accepted: packet.rows.length };
      },
    );
    network.observe((entry) => observer?.network(entry));
    dispose = () => {
      observer?.dispose();
      network?.dispose();
      capture.dispose();
    };
  }
  cleanup.push(() => {
    try {
      controller?.close();
    } catch {}
    dispose();
  });
  return {
    target,
    original,
    xhrCalls,
    rows,
    async begin(runId = "one") {
      contexts = [contextFor(runId)];
      toolOwner = runId;
      await observer?.configure({
        documentId: "doc",
        generation: generation++,
        owners: [{ runId, callId: "call", foreground: true }],
      });
    },
    async owners(runIds: string[], activeTool: string) {
      contexts = runIds.map(contextFor);
      toolOwner = activeTool;
      await observer?.configure({
        documentId: "doc",
        generation: generation++,
        owners: runIds.map((runId) => ({
          runId,
          foreground: runId === activeTool,
          ...(runId === activeTool ? { callId: "call" } : {}),
        })),
      });
    },
    async settle() {
      await Promise.all(inbound.splice(0));
      upstream?.flush(null, false);
      if (network) await network.read();
      await observer?.flush();
    },
    async stop() {
      upstream?.flush(null, true);
      await observer?.configure({ documentId: "doc", generation: generation++, owners: [] });
      contexts = [];
    },
    release() {
      try {
        controller?.close();
      } catch {}
      controller = undefined;
    },
    response: () => response,
    history: () => network?.snapshot(),
    signal(entry: NetworkObservation) {
      if ("timestamp" in entry) vi.setSystemTime(entry.timestamp);
      if (upstream)
        upstream.network({
          ...entry,
          protocol: entry.type,
          phase:
            "phase" in entry
              ? entry.phase === "request"
                ? "req"
                : entry.phase === "response"
                  ? "res"
                  : entry.phase === "message"
                    ? "msg"
                    : entry.phase
              : "",
        });
      else observer?.network(entry);
    },
  };
}
function normalized(rows: Row[]) {
  return rows.map(({ owner, data }) => ({
    runId: owner.runId,
    phase: data.phase === "req" ? "request" : data.phase === "res" ? "response" : data.phase,
    status: data.status ?? null,
    contentType: data.contentType ?? "",
    durationMs: data.durationMs ?? 0,
    requestBytes: data.requestBytes,
    responseBytes: data.responseBytes,
    error: data.error,
  }));
}
describe.skipIf(!source)("fixed latest network metrics and capture timing", () => {
  it("pins the complete 367-line region, actual observer and capture adapter", () => {
    expect(createHash("sha256").update(region).digest("hex")).toBe(
      "203de16ec28d68fa28b8a70c652120783758745a15ea121278c0c4733c4aa687",
    );
    expect(
      createHash("sha256").update(functionSource("createTrajectoryBrowserObserver")).digest("hex"),
    ).toBe("9c7fa3417a321439556e2ee7c712cb1e044d51d34f79a209d12f8dde30f742aa");
    expect(
      createHash("sha256").update(functionSource("captureTrajectoryNetwork")).digest("hex"),
    ).toBe("58912f28cc876eecc193d49b6bdde9368d17ffafc55e74a9381c2ee55985be4d");
  });
  it("records response arrival before a kept-open diagnostic clone finishes and never moves its late body to the next run", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1000);
    vi.spyOn(performance, "getEntriesByType").mockReturnValue([]);
    const oracle = harness("upstream", { length: "10", held: true }),
      native = harness("native", { length: "10", held: true });
    for (const h of [oracle, native]) {
      await h.begin();
      const response = await h.target.fetch("/held", { method: "POST", body: "你😀" });
      expect(response).toBe(h.response());
      await h.settle();
      await h.stop();
    }
    expect(normalized(oracle.rows).map(({ phase }) => phase)).toEqual(["request", "response"]);
    expect(normalized(native.rows).map(({ phase }) => phase)).toEqual(["request", "response"]);
    // MAIN no longer reflects opaque init dictionaries; exact bytes come from native HTTP.
    expect(normalized(native.rows)).toEqual(
      normalized(oracle.rows).map((row) => ({ ...row, requestBytes: undefined })),
    );
    expect(native.history()?.entries).toHaveLength(1);
    for (const h of [oracle, native]) {
      await h.begin("two");
      h.release();
      expect(await h.response()?.text()).toBe("响应😀");
      await h.settle();
    }
    expect(normalized(native.rows).map(({ runId }) => runId)).toEqual(["one", "one"]);
    expect(native.original).toHaveBeenCalledOnce();
  });
  it.each(["", "ASCII", "你😀", "\ud800", "a\udc00z"])(
    "omits opaque request bytes for %j while preserving response timing and owner",
    async (body) => {
      vi.useFakeTimers();
      vi.setSystemTime(1000);
      vi.spyOn(performance, "getEntriesByType").mockReturnValue([]);
      const oracle = harness("upstream", { length: "10" }),
        native = harness("native", { length: "10" });
      for (const h of [oracle, native]) {
        await h.begin();
        await h.target.fetch("/bytes", { method: "POST", body });
        await h.settle();
      }
      // MAIN no longer reflects opaque init dictionaries; exact bytes come from native HTTP.
      expect(normalized(native.rows)).toEqual(
        normalized(oracle.rows).map((row) => ({ ...row, requestBytes: undefined })),
      );
      expect(oracle.rows[0]?.data.requestBytes).toBe(new TextEncoder().encode(body).byteLength);
      expect(native.rows[0]?.data.requestBytes).toBeUndefined();
    },
  );
  it.each(["ws", "sse"] as const)(
    "keeps %s activity and terminal ownership bound while another run becomes the active tool",
    async (type) => {
      vi.useFakeTimers();
      vi.setSystemTime(1000);
      vi.spyOn(performance, "getEntriesByType").mockReturnValue([]);
      const oracle = harness("upstream"),
        native = harness("native");
      for (const h of [oracle, native]) {
        await h.begin("one");
        h.signal({
          type,
          phase: "open",
          networkId: "connection",
          url: "https://metrics.test/stream",
          timestamp: 1000,
        });
        await h.owners(["one", "two"], "two");
        h.signal({
          type,
          phase: "message",
          direction: "in",
          bodyChars: 4,
          networkId: "connection",
          url: "https://metrics.test/stream",
          timestamp: 1020,
        });
        h.signal({
          type,
          phase: "message",
          direction: "out",
          bodyChars: 7,
          networkId: "connection",
          url: "https://metrics.test/stream",
          timestamp: 1025,
        });
        h.signal({
          type,
          phase: type === "ws" ? "close" : "error",
          networkId: "connection",
          url: "https://metrics.test/stream",
          timestamp: 1030,
        });
        await h.settle();
      }
      for (const h of [oracle, native]) {
        expect(h.rows.map(({ owner }) => owner.runId)).toEqual(["one", "one", "one"]);
        expect(h.rows.find(({ data }) => data.phase === "activity")?.data).toMatchObject({
          networkId: "connection",
          incoming: 1,
          outgoing: 1,
          incomingChars: 4,
          outgoingChars: 7,
        });
      }
    },
  );

  it.each(["ws", "sse"] as const)(
    "preserves native %s connection ownership across a recoverable error until actual close",
    async (type) => {
      vi.useFakeTimers();
      vi.setSystemTime(1000);
      vi.spyOn(performance, "getEntriesByType").mockReturnValue([]);
      const oracle = harness("upstream"),
        native = harness("native");
      for (const h of [oracle, native]) {
        await h.begin("one");
        h.signal({
          type,
          phase: "open",
          networkId: "reconnect",
          url: "https://metrics.test/stream",
          timestamp: 1000,
        });
        await h.owners(["one", "two"], "two");
        h.signal({
          type,
          phase: "error",
          networkId: "reconnect",
          url: "https://metrics.test/stream",
          timestamp: 1010,
        });
        h.signal({
          type,
          phase: "message",
          direction: "in",
          bodyChars: 4,
          networkId: "reconnect",
          url: "https://metrics.test/stream",
          timestamp: 1020,
        });
        h.signal({
          type,
          phase: "close",
          networkId: "reconnect",
          url: "https://metrics.test/stream",
          timestamp: 1030,
        });
        await h.settle();
      }
      expect(oracle.rows.find(({ data }) => data.phase === "activity")?.owner.runId).toBe("two");
      expect(native.rows.find(({ data }) => data.phase === "activity")?.owner.runId).toBe("one");
      expect(native.rows.find(({ data }) => data.phase === "close")?.owner.runId).toBe("one");
    },
  );

  it("marks a connection observed after recording starts as midstream rather than inventing an open event", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1000);
    vi.spyOn(performance, "getEntriesByType").mockReturnValue([]);
    const oracle = harness("upstream"),
      native = harness("native");
    for (const h of [oracle, native]) {
      await h.begin("one");
      h.signal({
        type: "ws",
        phase: "message",
        direction: "in",
        bodyChars: 5,
        networkId: "midstream",
        url: "wss://metrics.test/stream",
        timestamp: 1010,
      });
      await h.settle();
      expect(h.rows).toHaveLength(1);
      expect(h.rows[0]?.data).toMatchObject({
        phase: "activity",
        networkId: "midstream",
        observedMidstream: true,
        incoming: 1,
        incomingChars: 5,
      });
    }
  });

  it.each([undefined, "0", "10", "not-a-size", "-1", "1.5", "9007199254740992"])(
    "keeps declared response size %j distinct from unknown",
    async (length) => {
      vi.useFakeTimers();
      vi.setSystemTime(1000);
      vi.spyOn(performance, "getEntriesByType").mockReturnValue([]);
      const h = harness("native", length === undefined ? {} : { length });
      await h.begin();
      await h.target.fetch("/declared");
      await h.settle();
      const result = h.rows.find(({ data }) => data.phase === "response")?.data;
      if (length === "0" || length === "10") expect(result?.responseBytes).toBe(Number(length));
      else expect(result).not.toHaveProperty("responseBytes");
      expect(h.rows.find(({ data }) => data.phase === "request")?.data).not.toHaveProperty(
        "requestBytes",
      );
    },
  );

  it("does not consume a streaming request body to estimate its byte count", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1000);
    vi.spyOn(performance, "getEntriesByType").mockReturnValue([]);
    const body = new ReadableStream(),
      reader = vi.spyOn(body, "getReader");
    const h = harness("native");
    await h.begin();
    await h.target.fetch("/streaming-request", { method: "POST", body });
    await h.settle();
    expect(reader).not.toHaveBeenCalled();
    expect(h.rows.find(({ data }) => data.phase === "request")?.data).not.toHaveProperty(
      "requestBytes",
    );
  });

  it.each(["load", "error", "abort", "timeout"] as const)(
    "matches latest XHR %s terminal timing and event name without duplicate callbacks",
    async (xhrEvent) => {
      vi.useFakeTimers();
      vi.setSystemTime(1000);
      vi.spyOn(performance, "getEntriesByType").mockReturnValue([]);
      const oracle = harness("upstream", { xhrEvent }),
        native = harness("native", { xhrEvent });
      for (const h of [oracle, native]) {
        await h.begin();
        const xhr = new h.target.XMLHttpRequest();
        expect(xhr.open("POST", "/xhr-metrics")).toBe("open-result");
        expect(xhr.send("payload")).toBe("send-result");
        xhr.dispatchEvent(new Event("load"));
        await h.settle();
        expect(h.xhrCalls).toHaveLength(2);
      }
      // MAIN no longer reflects opaque init dictionaries; exact bytes come from native HTTP.
      expect(normalized(native.rows)).toEqual(
        normalized(oracle.rows).map((row) => ({ ...row, requestBytes: undefined })),
      );
    },
  );

  it("preserves the original failure identity, timing and canonical error name without retaining its message", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1000);
    vi.spyOn(performance, "getEntriesByType").mockReturnValue([]);
    const failure = new TypeError("fixture-private-error-message");
    const oracle = harness("upstream", { failure }),
      native = harness("native", { failure });
    for (const h of [oracle, native]) {
      await h.begin();
      await expect(h.target.fetch("/failed", { body: "你😀", method: "POST" })).rejects.toBe(
        failure,
      );
      await h.settle();
    }
    // MAIN no longer reflects opaque init dictionaries; exact bytes come from native HTTP.
    expect(normalized(native.rows)).toEqual(
      normalized(oracle.rows).map((row) => ({ ...row, requestBytes: undefined })),
    );
    expect(native.rows.at(-1)?.data.error).toBe("TypeError");
    expect(JSON.stringify(native.rows)).not.toContain("fixture-private-error-message");
    expect(native.original).toHaveBeenCalledOnce();
  });
});
