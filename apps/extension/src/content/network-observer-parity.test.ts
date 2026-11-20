import { createHash } from "node:crypto";
import vm from "node:vm";
import { describe, expect, it, vi } from "vitest";
import { tryReadUpstreamFile } from "../../../../scripts/upstream-snapshot.mjs";
import { installPageNetworkObserver, PAGE_OBSERVER_CHANNEL } from "./network-observer";

const source = (
  await tryReadUpstreamFile(undefined, undefined, "c2c8c4798c513d6bd58f08a476cbc8f98bc539c8")
)?.toString("utf8");
const region = source ? source.split("\n").slice(27981, 28311).join("\n") : "";
interface Row {
  type: string;
  phase?: string;
  method?: string;
  url?: string;
  status?: number;
  ct?: string;
  contentType?: string;
  body?: string;
  summary?: string;
  note?: string;
  headers?: Record<string, string>;
}
function harness(kind: "upstream" | "native", failure = false, response?: Response) {
  const rows: Row[] = [];
  const original = vi.fn<typeof fetch>(async () => {
    if (failure) throw new Error("fixture network failure");
    return (
      response ??
      new Response("fixture response", {
        status: 201,
        headers: { "content-type": "text/plain" },
      })
    );
  });
  const target = Object.assign(new EventTarget(), {
    fetch: original,
    location: { href: "https://fixture.test/page", origin: "https://fixture.test" },
    postMessage(message: Record<string, unknown>) {
      if (kind === "upstream" && message.webAssistNetwork) rows.push(message as unknown as Row);
      if (kind === "native" && message.direction === "observation") rows.push(message.entry as Row);
    },
  });
  let dispose = () => {};
  if (kind === "upstream") {
    const context = vm.createContext({
      window: target,
      unsafeWindow: target,
      location: target.location,
      URL,
      Date,
      console: { log() {} },
      setTimeout,
      clearTimeout,
      document: { addEventListener() {}, body: null },
      MutationObserver: class {},
      debounce: () => () => {},
      uniqueSelector: () => "fixture",
    });
    vm.runInContext(`${region}\ninstallNetHook();`, context);
  } else {
    const capture = installPageNetworkObserver(target as unknown as Window);
    dispose = capture.dispose;
    target.dispatchEvent(
      new MessageEvent("message", {
        source: target as unknown as MessageEventSource,
        origin: target.location.origin,
        data: { channel: PAGE_OBSERVER_CHANNEL, direction: "ready" },
      }),
    );
  }
  return { target, rows, original, dispose };
}
function normalize(rows: Row[]) {
  return rows.map((row) => ({
    type: row.type,
    phase: row.phase === "req" ? "request" : row.phase === "res" ? "response" : row.phase,
    url: new URL(row.url ?? "", "https://fixture.test/page").href,
    method: row.method,
    status: row.status,
    contentType: row.contentType ?? row.ct,
    summary: row.summary ?? row.body ?? "",
    headers: row.headers ?? {},
  }));
}
describe.skipIf(!source)("fixed complete network observer source and request contract", () => {
  it("pins the entire 330-line region before reading its behavior", () =>
    expect(createHash("sha256").update(region).digest("hex")).toBe(
      "02b291f628237c5dc909f0e25ed9efcafc03c96376e02cfba02faac36c304a62",
    ));
  it.each([
    { label: "absolute GET", url: "https://fixture.test/api" },
    { label: "relative GET", url: "/api" },
    { label: "POST text", url: "/api", init: { method: "post", body: "fixture body" } },
    { label: "POST JSON", url: "/api", init: { method: "POST", body: '{"result":"fixture"}' } },
    { label: "header object", url: "/api", init: { headers: { "x-fixture": "value" } } },
    {
      label: "header tuples",
      url: "/api",
      init: { headers: [["x-fixture", "value"]] as [string, string][] },
    },
    {
      label: "Headers instance",
      url: "/api",
      init: { headers: new Headers({ "x-fixture": "value" }) },
    },
    { label: "non network data", url: "data:text/plain,fixture" },
  ])("preserves pinned fetch metadata and original calls: $label", async ({ url, init }) => {
    const oracle = harness("upstream");
    const native = harness("native");
    try {
      expect((await oracle.target.fetch(url, init)).status).toBe(201);
      expect((await native.target.fetch(url, init)).status).toBe(201);
      if (!url.startsWith("data:")) await vi.waitFor(() => expect(native.rows).toHaveLength(2));
      if (init) {
        // Explicit native difference: opaque page init objects are not reflected.
        // Actual transmitted metadata belongs to the separate browser HTTP channel.
        expect(native.rows[0]?.method).toBeUndefined();
        expect(native.rows[0]?.headers).toBeUndefined();
        expect(native.rows[0]?.summary).toBeUndefined();
        const response = normalize(native.rows)[1];
        const expected = normalize(oracle.rows)[1];
        expect(response).toEqual({ ...expected, method: undefined });
        if (Array.isArray(init.headers))
          expect(oracle.rows[0]?.headers).toEqual({ "0": ["x-fixture", "value"] });
      } else expect(normalize(native.rows)).toEqual(normalize(oracle.rows));
      expect(oracle.original).toHaveBeenCalledOnce();
      expect(native.original).toHaveBeenCalledOnce();
      expect(native.original).toHaveBeenCalledWith(url, init);
    } finally {
      native.dispose();
    }
  });
  it.each([
    "headers-property",
    "content-type",
    "content-length",
    "no-body",
    "clone",
    "body-read",
  ] as const)(
    "preserves the original response across diagnostic %s failures and records explicit native omissions",
    async (mode) => {
      const responseFor = () => {
        const response = new Response(mode === "no-body" ? null : "fixture response", {
          status: mode === "no-body" ? 204 : 201,
          headers: { "content-type": "text/plain" },
        });
        const originalGet = response.headers.get.bind(response.headers);
        if (mode === "headers-property")
          Object.defineProperty(response, "headers", {
            get() {
              throw Error("fixture headers unavailable");
            },
          });
        else if (mode === "content-type" || mode === "content-length")
          vi.spyOn(response.headers, "get").mockImplementation((name) => {
            if (name === mode) throw Error("fixture header unavailable");
            return originalGet(name);
          });
        else if (mode === "clone")
          vi.spyOn(response, "clone").mockImplementation(() => {
            throw Error("fixture clone unavailable");
          });
        else if (mode === "body-read")
          vi.spyOn(response, "clone").mockImplementation(
            () =>
              new Response(
                new ReadableStream({
                  start(controller) {
                    controller.error(Error("fixture sample read unavailable"));
                  },
                }),
              ),
          );
        return response;
      };
      const oracleResponse = responseFor(),
        nativeResponse = responseFor();
      const oracle = harness("upstream", false, oracleResponse),
        native = harness("native", false, nativeResponse);
      try {
        expect(await oracle.target.fetch("/diagnostic")).toBe(oracleResponse);
        expect(await native.target.fetch("/diagnostic")).toBe(nativeResponse);
        await vi.waitFor(() => expect(native.rows).toHaveLength(2));
        // Native intrinsics intentionally bypass caller-defined accessors/methods.
        if (mode === "clone" || mode === "body-read") expect(oracle.rows).toHaveLength(1);
        expect(native.rows[1]).toMatchObject({
          phase: "response",
          status: mode === "no-body" ? 204 : 201,
          summary: mode === "no-body" ? "" : "fixture response",
        });
        expect(native.rows[1]?.contentType).toBe("text/plain");
        expect(await nativeResponse.text()).toBe(mode === "no-body" ? "" : "fixture response");
        expect(native.original).toHaveBeenCalledOnce();
      } finally {
        native.dispose();
      }
    },
  );

  it("keeps request headers getter failures inside observation and still dispatches exactly once", async () => {
    const init = {
      get headers(): HeadersInit {
        throw Error("fixture init headers unavailable");
      },
      body: "fixture body",
      method: "POST",
    };
    const oracle = harness("upstream"),
      native = harness("native");
    try {
      await expect(oracle.target.fetch("/request-header", init)).rejects.toThrow(
        "fixture init headers unavailable",
      );
      expect(oracle.original).not.toHaveBeenCalled();
      expect((await native.target.fetch("/request-header", init)).status).toBe(201);
      await vi.waitFor(() => expect(native.rows).toHaveLength(2));
      expect(native.rows[0]).toMatchObject({
        phase: "request",
        note: "request method, headers, body unavailable",
      });
      expect(native.rows[0]?.headers).toBeUndefined();
      expect(native.original).toHaveBeenCalledOnce();
    } finally {
      native.dispose();
    }
  });

  it("keeps failure identity and performs exactly one original request", async () => {
    const oracle = harness("upstream", true);
    const native = harness("native", true);
    try {
      await expect(oracle.target.fetch("/failure")).rejects.toThrow("fixture network failure");
      await expect(native.target.fetch("/failure")).rejects.toThrow("fixture network failure");
      expect(oracle.original).toHaveBeenCalledOnce();
      expect(native.original).toHaveBeenCalledOnce();
      expect(native.rows.map(({ phase }) => phase)).toEqual(["request", "error"]);
    } finally {
      native.dispose();
    }
  });
});
