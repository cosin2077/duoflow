import { createHash } from "node:crypto";
import vm from "node:vm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { tryReadUpstreamFile } from "../../../../scripts/upstream-snapshot.mjs";
import { installPageNetworkObserver, PAGE_OBSERVER_CHANNEL } from "./network-observer";

const source = (
  await tryReadUpstreamFile(
    "userscript/tampermonkey.web-assist.js",
    process.cwd(),
    "8dcf9eecec288abcf55e9ce8f3055e094d0535aa",
  )
)?.toString("utf8");
const currentSource = (
  await tryReadUpstreamFile(undefined, undefined, "7ad6548e6678b47423d71118936c59d99dd37b89")
)?.toString("utf8");
const hasUpstream = Boolean(source && currentSource);
let region = "";
if (source) {
  const start = source.indexOf("  // ---------- D2.5. 网络/DOM");
  const end = source.indexOf("  // ---------- D2. DOM 编辑工具辅助", start);
  if (start < 0 || end < start) throw Error("Fixed network region missing");
  region = source.slice(start, end);
}
const currentRegion = currentSource ? currentSource.split("\n").slice(27675, 28043).join("\n") : "";
const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  vi.restoreAllMocks();
});
function harness(kind: "original" | "native" | "upstream") {
  const rows: Array<Record<string, unknown>> = [];
  const calls: Array<unknown[]> = [];
  const original = vi.fn<typeof fetch>(async (input, init) => {
    const request = new Request(
      typeof input === "string" ? new URL(input, "https://passive.test") : input,
      init,
    );
    return new Response(
      JSON.stringify({
        method: request.method,
        body: await request.text(),
        header: request.headers.get("x-fixture"),
      }),
      { headers: { "content-type": "application/json" } },
    );
  });
  class Xhr extends EventTarget {
    open() {
      return "opened";
    }
    setRequestHeader(...args: unknown[]) {
      calls.push(args);
      return "header-result";
    }
    send() {
      return "sent";
    }
  }
  const target = Object.assign(new EventTarget(), {
    location: { origin: "https://passive.test", href: "https://passive.test/page" },
    fetch: original,
    XMLHttpRequest: Xhr,
    postMessage(message: Record<string, unknown>) {
      if (message.direction === "observation") rows.push(message.entry as Record<string, unknown>);
      if (message.webAssistNetwork) rows.push(message);
    },
  });
  if (kind === "native") {
    const capture = installPageNetworkObserver(target as unknown as Window);
    cleanups.push(capture.dispose);
    target.dispatchEvent(
      new MessageEvent("message", {
        source: target as unknown as MessageEventSource,
        origin: target.location.origin,
        data: { channel: PAGE_OBSERVER_CHANNEL, direction: "ready" },
      }),
    );
  } else if (kind === "upstream") {
    let nextId = 0;
    vm.runInNewContext(`${region}\ninstallNetHook();`, {
      window: target,
      unsafeWindow: target,
      location: target.location,
      URL,
      Date,
      TextEncoder,
      TextDecoder,
      setTimeout,
      clearTimeout,
      console: { log() {} },
      uid: () => `fixture-${++nextId}`,
      captureTrajectoryNetwork() {},
      trajectoryBrowserObserver: { resolve: () => null },
    });
  }
  return { target, rows, calls, original };
}
function getterInit(field: "method" | "headers" | "body") {
  let reads = 0;
  const init: RequestInit = {
    method: "POST",
    body: "fixture body",
    headers: { "x-fixture": "first" },
  };
  Object.defineProperty(init, field, {
    get() {
      ++reads;
      return field === "method"
        ? reads === 1
          ? "POST"
          : "GET"
        : field === "body"
          ? reads === 1
            ? "fixture body"
            : "changed body"
          : { "x-fixture": reads === 1 ? "first" : "changed" };
    },
    enumerable: true,
  });
  return { init, reads: () => reads };
}
describe.skipIf(!hasUpstream)(
  "passive network hooks preserve original argument consumption",
  () => {
    it("pins the current 0.83.0 ledger slice", () => {
      expect(createHash("sha256").update(currentRegion).digest("hex")).toBe(
        "744f627db5f4858d89b787dcd749cddc66102f62a885211fc92d01d2307fa749",
      );
    });

    it("never invokes descriptor or prototype Proxy traps after native argument consumption", async () => {
      const native = harness("native");
      let reflection = 0;
      // Node's Request implementation reflects dictionaries; this host stub isolates
      // the observer's additional reflection. Real Chrome is covered by the E2E.
      native.original.mockImplementationOnce(
        async (_url, init) =>
          new Response(JSON.stringify({ method: init?.method, body: init?.body }), {
            headers: { "content-type": "application/json" },
          }),
      );
      const init = new Proxy(
        { method: "POST", body: "fixture body" },
        {
          getOwnPropertyDescriptor() {
            reflection++;
            throw Error("observer must not reflect");
          },
          getPrototypeOf() {
            reflection++;
            throw Error("observer must not reflect");
          },
        },
      );
      expect(await (await native.target.fetch("/proxy", init)).json()).toMatchObject({
        method: "POST",
        body: "fixture body",
      });
      expect(reflection).toBe(0);
      expect(native.rows.find((row) => row.phase === "request")?.method).toBeUndefined();
    });
    it("pins the complete latest source for the differential", () => {
      expect(createHash("sha256").update(region).digest("hex")).toBe(
        "203de16ec28d68fa28b8a70c652120783758745a15ea121278c0c4733c4aa687",
      );
    });
    it.each(["method", "headers", "body"] as const)(
      "does not evaluate an init.%s getter before or after the original fetch",
      async (field) => {
        const base = harness("original"),
          native = harness("native");
        const baseline = getterInit(field),
          observed = getterInit(field);
        const expected = await (await base.target.fetch("/data", baseline.init)).json();
        const response = await native.target.fetch("/data", observed.init);
        expect(await response.json()).toEqual(expected);
        expect(observed.reads()).toBe(baseline.reads());
        if (field !== "body") expect(observed.reads()).toBe(1);
        expect(native.original).toHaveBeenCalledOnce();
        expect(native.original).toHaveBeenCalledWith("/data", observed.init);
        const request = native.rows.find((row) => row.phase === "request");
        expect(request?.note).toBe("request method, headers, body unavailable");
        if (field === "method") expect(request?.method).toBeUndefined();
        if (field === "headers") expect(request?.headers).toBeUndefined();
        if (field === "body") {
          expect(request?.summary).toBeUndefined();
          expect(request?.requestBytes).toBeUndefined();
        }
      },
    );
    it("records the native fix to upstream's getter-induced invalid method", async () => {
      const upstream = harness("upstream"),
        params = getterInit("method");
      await expect(upstream.target.fetch("/data", params.init)).rejects.toThrow();
      expect(params.reads()).toBe(2);
      expect(upstream.original).toHaveBeenCalledOnce();
    });
    it("preserves the original thrown getter error and invokes it exactly once", async () => {
      const native = harness("native");
      let reads = 0;
      const failure = new TypeError("fixture-only getter failure");
      const init: RequestInit = {};
      Object.defineProperty(init, "method", {
        get() {
          reads++;
          throw failure;
        },
      });
      await expect(native.target.fetch("/error", init)).rejects.toBe(failure);
      expect(reads).toBe(1);
      expect(native.original).toHaveBeenCalledOnce();
      expect(JSON.stringify(native.rows)).not.toContain(failure.message);
    });
    it("retains standard Request method and headers without consuming its input body", async () => {
      const native = harness("native");
      const input = new Request("https://passive.test/request", {
        method: "POST",
        headers: { "x-fixture": "request" },
        body: "request body",
      });
      const response = await native.target.fetch(input);
      expect(await response.json()).toMatchObject({ method: "POST", header: "request" });
      const row = native.rows.find((row) => row.phase === "request");
      expect(row).toMatchObject({
        phase: "request",
        method: "POST",
        headers: Object.fromEntries(input.headers.entries()),
      });
      expect(row?.requestBytes).toBeUndefined();
    });
    it("forwards XHR header receiver, extra arguments and the original return exactly", () => {
      const base = harness("original"),
        native = harness("native"),
        upstream = harness("upstream");
      const marker = { fixture: "extra argument" };
      for (const h of [base, native, upstream]) {
        const xhr = new h.target.XMLHttpRequest();
        expect(
          Reflect.apply(h.target.XMLHttpRequest.prototype.setRequestHeader, xhr, [
            "x-fixture",
            "value",
            marker,
          ]),
        ).toBe("header-result");
        expect(h.calls).toEqual([["x-fixture", "value", marker]]);
        expect(h.calls[0]?.[2]).toBe(marker);
      }
    });
    it("does not coerce XHR header objects a second time solely for diagnostics", () => {
      let reads = 0;
      const value = {
        toString() {
          reads++;
          return "fixture value";
        },
      };
      class OriginalXhr extends EventTarget {
        open() {}
        send() {}
        setRequestHeader(_name: unknown, header: unknown) {
          String(header);
          return "ok";
        }
      }
      const target = Object.assign(new EventTarget(), {
        location: { href: "https://passive.test", origin: "https://passive.test" },
        XMLHttpRequest: OriginalXhr,
        postMessage() {},
      });
      const capture = installPageNetworkObserver(target as unknown as Window);
      cleanups.push(capture.dispose);
      const xhr = new target.XMLHttpRequest();
      expect(
        Reflect.apply(target.XMLHttpRequest.prototype.setRequestHeader, xhr, ["x-fixture", value]),
      ).toBe("ok");
      expect(reads).toBe(1);
    });
    it("does not re-read header dictionary accessors or coerce their object values for diagnostics", async () => {
      const native = harness("native");
      let accessors = 0,
        coercions = 0;
      const headers = { "x-public": "public" };
      Object.defineProperty(headers, "x-fixture", {
        enumerable: true,
        get() {
          accessors++;
          return {
            toString() {
              coercions++;
              return "first";
            },
          };
        },
      });
      expect(
        await (await native.target.fetch("/headers", { method: "POST", headers })).json(),
      ).toMatchObject({ header: "first" });
      expect(accessors).toBe(1);
      expect(coercions).toBe(1);
      const row = native.rows.find((row) => row.phase === "request");
      expect(row?.headers).toBeUndefined();
      expect(row?.note).toBe("request method, headers, body unavailable");
    });
    it("does not call a method object's coercion again", async () => {
      const native = harness("native");
      let calls = 0;
      const method = {
        toString() {
          calls++;
          return "POST";
        },
      };
      const params: RequestInit = { body: "fixture body", headers: { "x-fixture": "first" } };
      Object.defineProperty(params, "method", { value: method, enumerable: true });
      expect(await (await native.target.fetch("/method", params)).json()).toMatchObject({
        method: "POST",
        body: "fixture body",
        header: "first",
      });
      expect(calls).toBe(1);
      const row = native.rows.find((row) => row.phase === "request");
      expect(row?.method).toBeUndefined();
      expect(row?.note).toBe("request method, headers, body unavailable");
      expect(row?.summary).toBeUndefined();
    });
    it("leaves Map headers consumption solely to the original fetch", async () => {
      const native = harness("native");
      const headers = new Map([["x-fixture", "first"]]);
      let custom = 0;
      Object.defineProperty(headers, "forEach", {
        value: () => {
          custom++;
          throw Error("fixture override");
        },
      });
      const init: RequestInit = { method: "POST", headers: headers as unknown as HeadersInit };
      expect(await (await native.target.fetch("/map", init)).json()).toMatchObject({
        header: "first",
      });
      expect(custom).toBe(0);
      expect(native.rows.find((row) => row.phase === "request")?.headers).toBeUndefined();
    });
    it("leaves an unknown custom header iterator solely to the original request", async () => {
      const native = harness("native");
      let iterations = 0;
      const headers = {
        *[Symbol.iterator]() {
          iterations++;
          yield ["x-fixture", "first"] as [string, string];
        },
      };
      const init: RequestInit = { method: "POST", headers: headers as unknown as HeadersInit };
      expect(await (await native.target.fetch("/iterator", init)).json()).toMatchObject({
        header: "first",
      });
      expect(iterations).toBe(1);
      const row = native.rows.find((row) => row.phase === "request");
      expect(row?.headers).toBeUndefined();
      expect(row?.note).toBe("request method, headers, body unavailable");
    });
    it.each(["map", "array", "headers", "accessor"])(
      "marks %s custom header iteration as unknown rather than recording stored values",
      async (kind) => {
        const native = harness("native");
        let count = 0;
        const values =
          kind === "map"
            ? new Map([["x-fixture", "stored"]])
            : kind === "array"
              ? [["x-fixture", "stored"]]
              : kind === "headers"
                ? new Headers({ "x-fixture": "stored" })
                : { "x-fixture": "stored" };
        const iterator = function* () {
          count++;
          yield ["x-fixture", "actual"] as [string, string];
        };
        if (kind === "accessor")
          Object.defineProperty(values, Symbol.iterator, {
            get() {
              return iterator;
            },
          });
        else Object.defineProperty(values, Symbol.iterator, { value: iterator });
        expect(
          await (
            await native.target.fetch("/custom", {
              method: "POST",
              headers: values as unknown as HeadersInit,
            })
          ).json(),
        ).toMatchObject({ header: "actual" });
        const row = native.rows.find((row) => row.phase === "request");
        expect(row?.headers).toBeUndefined();
        expect(row?.note).toBe("request method, headers, body unavailable");
        expect(count).toBe(1);
      },
    );
    it("does not coerce XHR.open method/url objects after the original open", () => {
      let conversions = 0,
        aborted = false;
      class Xhr extends EventTarget {
        open(method: unknown, url: unknown) {
          String(method);
          String(url);
          return "opened";
        }
        send() {
          if (aborted) throw new DOMException("invalid", "InvalidStateError");
          return "sent";
        }
        setRequestHeader() {}
      }
      const target = Object.assign(new EventTarget(), {
        XMLHttpRequest: Xhr,
        location: { href: "https://passive.test", origin: "https://passive.test" },
        postMessage() {},
      });
      const capture = installPageNetworkObserver(target as unknown as Window);
      cleanups.push(capture.dispose);
      const method = {
        toString() {
          if (++conversions > 1) aborted = true;
          return "POST";
        },
      };
      const xhr = new target.XMLHttpRequest();
      expect(xhr.open(method, "/xhr")).toBe("opened");
      expect(xhr.send()).toBe("sent");
      expect(conversions).toBe(1);
    });
  },
);
