import { createHash } from "node:crypto";
import vm from "node:vm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { tryReadUpstreamFile } from "../../../../scripts/upstream-snapshot.mjs";
import {
  installPageNetworkObserver,
  NetworkObserver,
  PAGE_OBSERVER_CHANNEL,
} from "./network-observer";

const source = (
  await tryReadUpstreamFile(undefined, undefined, "c2c8c4798c513d6bd58f08a476cbc8f98bc539c8")
)?.toString("utf8");
const region = source ? source.split("\n").slice(27981, 28311).join("\n") : "";
function upstreamFunction(name: string) {
  if (!source) throw new Error(`Pinned helper ${name} missing`);
  const start = source.indexOf(`  function ${name}(`);
  const end = source.indexOf("\n  }", start);
  if (start < 0 || end < 0) throw new Error(`Pinned helper ${name} missing`);
  return source.slice(start, end + 4);
}
interface Entry {
  type: string;
  phase?: string;
  method?: string;
  url?: string;
  body?: string;
  summary?: string;
  headers?: Record<string, unknown>;
  status?: number;
  ct?: string;
  contentType?: string;
  direction?: string;
  text?: string;
  tag?: string;
  selector?: string;
}
interface XhrFixture extends EventTarget {
  open(method: string, url: string): unknown;
  send(body?: unknown): unknown;
  setRequestHeader(name: string, value: string): unknown;
  status: number;
  responseText: string;
  contentType: string;
}
interface StreamFixture extends EventTarget {
  send(data: unknown): unknown;
  close(): unknown;
}
function harness(
  kind: "upstream" | "native",
  options: {
    fetchFailure?: boolean;
    rejectInstallation?: boolean;
    rejectRead?: boolean;
    reentrantReady?: boolean;
    constructorFailure?: boolean;
    xhrFailure?: "open" | "send" | "header";
    apiDescriptor?: "data" | "accessor" | "bound-accessor" | "normalized-accessor";
    lockedApi?:
      | "fetch"
      | "XMLHttpRequest"
      | "WebSocket"
      | "EventSource"
      | "xhr-open"
      | "xhr-send"
      | "xhr-header"
      | "ws-send";
  } = {},
) {
  const rows: Entry[] = [];
  const calls: { name: string; args: unknown[]; receiver: unknown }[] = [];
  const nativeCall = (name: string, receiver: unknown, args: unknown[]) => {
    calls.push({ name, args, receiver });
    if (
      name === options.xhrFailure ||
      (options.constructorFailure && (name === "ws-construct" || name === "sse-construct"))
    )
      throw new Error("fixture original failure");
    return `${name}-result`;
  };
  class Xhr extends EventTarget implements XhrFixture {
    status = 202;
    responseText = "response fixture";
    contentType = "text/plain";
    open(...args: unknown[]) {
      return nativeCall("open", this, args);
    }
    send(...args: unknown[]) {
      return nativeCall("send", this, args);
    }
    setRequestHeader(...args: unknown[]) {
      return nativeCall("header", this, args);
    }
    getResponseHeader() {
      return this.contentType;
    }
  }
  class Socket extends EventTarget implements StreamFixture {
    constructor(
      readonly url: string,
      ...args: unknown[]
    ) {
      super();
      nativeCall("ws-construct", this, [url, ...args]);
    }
    send(...args: unknown[]) {
      return nativeCall("ws-send", this, args);
    }
    close() {
      this.dispatchEvent(new Event("close"));
      return "closed";
    }
  }
  class Events extends EventTarget {
    constructor(
      readonly url: string,
      ...args: unknown[]
    ) {
      super();
      nativeCall("sse-construct", this, [url, ...args]);
    }
    close() {
      return "closed";
    }
  }
  const documentFixture = document.implementation.createHTMLDocument("network parity");
  const clickListeners: Array<(event: Partial<MouseEvent>) => void> = [];
  let mutationCallback: ((records: MutationRecord[]) => void) | undefined;
  const fetch = vi.fn<typeof globalThis.fetch>(async (...args) => {
    nativeCall("fetch", target, args);
    if (options.fetchFailure) throw new Error("fixture failure");
    return new Response("response fixture", {
      status: 202,
      headers: { "content-type": "text/plain" },
    });
  });
  const target = Object.assign(new EventTarget(), {
    location: { href: "https://region.test/page", origin: "https://region.test" },
    document: documentFixture,
    performance,
    fetch,
    XMLHttpRequest: Xhr,
    WebSocket: Socket,
    EventSource: Events,
    postMessage(message: Record<string, unknown>) {
      if (kind === "upstream" && message.webAssistNetwork) rows.push(message as unknown as Entry);
      if (kind === "native" && message.direction === "observation")
        rows.push(message.entry as Entry);
    },
  });
  let apiRestored = () => true;
  let rejectInstallation = options.rejectInstallation ?? false;
  let rejectRead = options.rejectRead ?? false;
  let acceptedSets = 0;
  if (options.lockedApi) {
    const [owner, name] =
      options.lockedApi === "xhr-open"
        ? [Xhr.prototype, "open"]
        : options.lockedApi === "xhr-send"
          ? [Xhr.prototype, "send"]
          : options.lockedApi === "xhr-header"
            ? [Xhr.prototype, "setRequestHeader"]
            : options.lockedApi === "ws-send"
              ? [Socket.prototype, "send"]
              : [target, options.lockedApi];
    const originalValue = Reflect.get(owner, name);
    let currentValue = originalValue;
    let assignedValue = originalValue;
    Object.defineProperty(
      owner,
      name,
      options.apiDescriptor && options.apiDescriptor !== "data"
        ? {
            configurable: false,
            get() {
              if (rejectRead) throw Error("fixture temporary API getter failure");
              return options.apiDescriptor === "bound-accessor"
                ? currentValue.bind(target)
                : currentValue;
            },
            set(value: unknown) {
              if (rejectInstallation && value !== originalValue)
                throw Error("fixture temporary install failure");
              if (value !== originalValue) {
                acceptedSets++;
                if (options.reentrantReady && acceptedSets <= 4)
                  target.dispatchEvent(
                    new MessageEvent("message", {
                      source: target as unknown as MessageEventSource,
                      origin: target.location.origin,
                      data: { channel: PAGE_OBSERVER_CHANNEL, direction: "ready" },
                    }),
                  );
              }
              assignedValue = value;
              currentValue =
                options.apiDescriptor === "normalized-accessor" && typeof value === "function"
                  ? new Proxy(value, {})
                  : value;
            },
          }
        : { configurable: false, writable: true, value: originalValue },
    );
    const descriptor = Object.getOwnPropertyDescriptor(owner, name);
    apiRestored = () => {
      const current = Object.getOwnPropertyDescriptor(owner, name);
      return (
        (options.apiDescriptor === "data"
          ? Reflect.get(owner, name) === originalValue
          : assignedValue === originalValue) &&
        current?.get === descriptor?.get &&
        current?.set === descriptor?.set
      );
    };
  }
  let context: vm.Context | undefined;
  let observer: NetworkObserver | undefined;
  let dispose = () => {};
  const requireContext = () => {
    if (!context) throw new Error("Upstream context is not initialized");
    return context;
  };
  const requireObserver = () => {
    if (!observer) throw new Error("Native DOM observer is not initialized");
    return observer;
  };
  const install = () => {
    if (kind === "upstream") vm.runInContext("installNetHook();", requireContext());
    else {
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
  };
  if (kind === "upstream") {
    const originalAdd = documentFixture.addEventListener.bind(documentFixture);
    documentFixture.addEventListener = ((
      type: string,
      listener: EventListenerOrEventListenerObject | null,
      ...rest: unknown[]
    ) => {
      if (type === "click" && typeof listener === "function")
        clickListeners.push(listener as (event: Partial<MouseEvent>) => void);
      else Reflect.apply(originalAdd, documentFixture, [type, listener, ...rest]);
    }) as typeof documentFixture.addEventListener;
    context = vm.createContext({
      window: target,
      unsafeWindow: target,
      location: target.location,
      document: documentFixture,
      URL,
      Date,
      console: { log() {} },
      setTimeout,
      clearTimeout,
      CSS: { escape: (value: string) => value.replace(/[^a-zA-Z0-9_-]/gu, (char) => `\\${char}`) },
      MutationObserver: class {
        constructor(callback: (records: MutationRecord[]) => void) {
          mutationCallback = callback;
        }
        observe() {}
      },
    });
    vm.runInContext(
      `${upstreamFunction("debounce")}\n${upstreamFunction("uniqueSelector")}\n${region}\nglobalThis.regionRead=()=>netLog;globalThis.regionPush=netLogPush;globalThis.regionObserver=installNetObserver;`,
      context,
    );
  }
  let installationError: unknown;
  try {
    install();
  } catch (cause) {
    installationError = cause;
  }
  const installDom = () => {
    if (kind === "upstream") vm.runInContext("regionObserver()", requireContext());
    else {
      observer = new NetworkObserver(performance, target as unknown as Window, documentFixture);
      (Reflect.get(observer, "mutationObserver") as MutationObserver | undefined)?.disconnect();
    }
  };
  const read = (): Entry[] =>
    kind === "upstream" && observer === undefined
      ? (JSON.parse(JSON.stringify(vm.runInContext("regionRead()", requireContext()))) as Entry[])
      : kind === "native" && observer
        ? (observer.snapshot().entries as Entry[])
        : rows;
  return {
    target,
    calls,
    rows,
    apiRestored,
    installationError,
    acceptedSets: () => acceptedSets,
    recoverRead() {
      rejectRead = false;
    },
    recoverInstallation() {
      rejectInstallation = false;
    },
    document: documentFixture,
    install,
    installDom,
    read,
    snapshot: () => observer?.snapshot({ limit: 100 }),
    mutate(records: MutationRecord[]) {
      if (kind === "upstream") mutationCallback?.(records);
      else
        (Reflect.get(requireObserver(), "onMutations") as (records: MutationRecord[]) => void)(
          records,
        );
    },
    click(event: Partial<MouseEvent>) {
      if (kind === "upstream") for (const listener of clickListeners) listener(event);
      else
        (Reflect.get(requireObserver(), "onClick") as (event: Partial<MouseEvent>) => void)(event);
    },
    push(entry: Entry) {
      if (kind === "upstream") vm.runInContext("regionPush", requireContext())(entry);
      else Reflect.apply(Reflect.get(requireObserver(), "push"), observer, [entry]);
    },
    message(
      data: Record<string, unknown>,
      origin = target.location.origin,
      messageSource: MessageEventSource = target as unknown as MessageEventSource,
    ) {
      target.dispatchEvent(
        new MessageEvent("message", {
          source: messageSource,
          origin,
          data,
        }),
      );
    },
    dispose() {
      observer?.dispose();
      dispose();
    },
  };
}
function normalized(rows: Entry[]) {
  return rows.map((row) => ({
    type: row.type,
    phase:
      row.phase === "req"
        ? "request"
        : row.phase === "res"
          ? "response"
          : row.phase === "msg"
            ? "message"
            : row.phase,
    url: row.url ? new URL(row.url, "https://region.test/page").href : undefined,
    method: row.method,
    status: row.status,
    contentType: row.contentType ?? row.ct,
    body: row.body ?? row.summary ?? "",
    headers: row.headers ?? {},
    direction: row.direction,
  }));
}
function record(
  target: Node,
  kind: "childList" | "characterData",
  added: Node[] = [],
  removed: Node[] = [],
): MutationRecord {
  return {
    target,
    type: kind,
    addedNodes: added,
    removedNodes: removed,
  } as unknown as MutationRecord;
}

describe.skipIf(!source)("remaining complete pinned network region behaviors", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });
  it("pins every one of the 330 source lines", () =>
    expect(createHash("sha256").update(region).digest("hex")).toBe(
      "02b291f628237c5dc909f0e25ed9efcafc03c96376e02cfba02faac36c304a62",
    ));
  it.each(["load", "error", "abort"])(
    "records one XHR %s terminal and preserves prototype calls/returns",
    (terminal) => {
      const oracle = harness("upstream");
      const native = harness("native");
      try {
        for (const h of [oracle, native]) {
          const xhr = new h.target.XMLHttpRequest();
          expect(h.target.XMLHttpRequest.prototype.open.call(xhr, "post", "/xhr")).toBe(
            "open-result",
          );
          expect(
            h.target.XMLHttpRequest.prototype.setRequestHeader.call(xhr, "x-fixture", "value"),
          ).toBe("header-result");
          expect(h.target.XMLHttpRequest.prototype.send.call(xhr, "body fixture")).toBe(
            "send-result",
          );
          xhr.dispatchEvent(new Event(terminal));
          xhr.dispatchEvent(new Event("load"));
        }
        const upstream = normalized(oracle.rows);
        const result = normalized(native.rows);
        if (terminal === "load") expect(result).toEqual(upstream);
        else {
          expect(upstream[1]?.phase).toBe("response");
          expect(result[1]?.phase).toBe("error");
          // Native diagnostics distinguish an error terminal; all other metadata stays aligned.
          const withoutPhase = (rows: ReturnType<typeof normalized>) =>
            rows.map(({ phase: _phase, ...row }) => row);
          expect(withoutPhase(result)).toEqual(withoutPhase(upstream));
        }
        expect(native.calls.map(({ name }) => name)).toEqual(["open", "header", "send"]);
      } finally {
        oracle.dispose();
        native.dispose();
      }
    },
  );
  it("cleans reused XHR header state as an explicit native fix to stale upstream headers", () => {
    const oracle = harness("upstream");
    const native = harness("native");
    try {
      for (const h of [oracle, native]) {
        const xhr = new h.target.XMLHttpRequest();
        xhr.open("GET", "/first");
        xhr.setRequestHeader("x-first", "one");
        xhr.send();
        xhr.dispatchEvent(new Event("load"));
        xhr.open("GET", "/second");
        xhr.send();
        xhr.dispatchEvent(new Event("load"));
      }
      expect(oracle.rows[2]?.headers).toEqual({ "x-first": "one" });
      expect(native.rows[2]?.headers).toBeUndefined();
      expect(native.rows).toHaveLength(4);
    } finally {
      oracle.dispose();
      native.dispose();
    }
  });
  for (const protocol of ["ws", "sse"] as const) {
    it.each(["text", "error"])(
      `${protocol}: preserves construction, inbound ${"%s"} and protocol metadata`,
      (event) => {
        const oracle = harness("upstream");
        const native = harness("native");
        try {
          for (const h of [oracle, native]) {
            const stream =
              protocol === "ws"
                ? new h.target.WebSocket("wss://region.test/stream", ["fixture"])
                : new h.target.EventSource("/events", { withCredentials: true });
            stream.dispatchEvent(
              event === "text"
                ? new MessageEvent("message", { data: "message fixture" })
                : new Event("error"),
            );
          }
          const upstream = normalized(oracle.rows);
          const result = normalized(native.rows);
          if (protocol === "sse" && event === "text") {
            expect(upstream[1]?.direction).toBeUndefined();
            expect(result[1]?.direction).toBe("in");
            // The native SSE diagnostic explicitly names the inbound direction.
            const withoutDirection = (rows: ReturnType<typeof normalized>) =>
              rows.map(({ direction: _direction, ...row }) => row);
            expect(withoutDirection(result)).toEqual(withoutDirection(upstream));
          } else expect(result).toEqual(upstream);
        } finally {
          oracle.dispose();
          native.dispose();
        }
      },
    );
  }
  it("preserves outbound WebSocket send and close without changing page arguments", () => {
    const oracle = harness("upstream");
    const native = harness("native");
    try {
      for (const h of [oracle, native]) {
        const stream = new h.target.WebSocket("wss://region.test/ws");
        expect(stream.send("outbound")).toBe("ws-send-result");
        stream.close();
      }
      expect(normalized(native.rows)).toEqual(normalized(oracle.rows));
    } finally {
      oracle.dispose();
      native.dispose();
    }
  });
  it("captures legal WebSocket prototype calls and attributes borrowed sends to their actual receiver", () => {
    const oracle = harness("upstream");
    const native = harness("native");
    try {
      for (const h of [oracle, native]) {
        const first = new h.target.WebSocket("wss://region.test/first");
        const second = new h.target.WebSocket("wss://region.test/second");
        h.target.WebSocket.prototype.send.call(first, "prototype body");
        first.send.call(second, "borrowed body");
      }
      expect(normalized(native.rows)).toEqual(normalized(oracle.rows));
      expect(
        native.rows.filter(({ direction }) => direction === "out").map(({ url }) => url),
      ).toEqual(["wss://region.test/first", "wss://region.test/second"]);
    } finally {
      oracle.dispose();
      native.dispose();
    }
  });
  for (const apiDescriptor of ["data", "accessor"] as const) {
    it.each([
      "fetch",
      "WebSocket",
      "EventSource",
      "xhr-open",
      "xhr-send",
      "xhr-header",
      "ws-send",
    ] as const)(
      `observes a writable non-configurable ${apiDescriptor} %s without changing its descriptor`,
      async (lockedApi) => {
        const oracle = harness("upstream", { lockedApi, apiDescriptor });
        const native = harness("native", { lockedApi, apiDescriptor });
        try {
          for (const h of [oracle, native]) {
            if (lockedApi === "fetch") await h.target.fetch("https://region.test/locked");
            else if (lockedApi === "EventSource") new h.target.EventSource("/locked");
            else if (lockedApi === "WebSocket" || lockedApi === "ws-send") {
              const socket = new h.target.WebSocket("wss://region.test/locked");
              socket.send("locked fixture");
            } else {
              const xhr = new h.target.XMLHttpRequest();
              xhr.open("GET", "/locked");
              xhr.setRequestHeader("x-fixture", "locked");
              xhr.send("locked fixture");
              xhr.dispatchEvent(new Event("load"));
            }
          }
          await vi.waitFor(() => expect(native.rows).toHaveLength(oracle.rows.length));
          expect(normalized(native.rows)).toEqual(normalized(oracle.rows));
          const [owner, name] =
            lockedApi === "xhr-open"
              ? [native.target.XMLHttpRequest.prototype, "open"]
              : lockedApi === "xhr-send"
                ? [native.target.XMLHttpRequest.prototype, "send"]
                : lockedApi === "xhr-header"
                  ? [native.target.XMLHttpRequest.prototype, "setRequestHeader"]
                  : lockedApi === "ws-send"
                    ? [native.target.WebSocket.prototype, "send"]
                    : [native.target, lockedApi];
          expect(Object.getOwnPropertyDescriptor(owner, name)).toMatchObject({
            configurable: false,
            ...(apiDescriptor === "data"
              ? { writable: true }
              : { get: expect.any(Function), set: expect.any(Function) }),
          });
          native.dispose();
          expect(native.apiRestored()).toBe(true);
        } finally {
          oracle.dispose();
          native.dispose();
        }
      },
    );
  }
  it.each(["bound-accessor", "normalized-accessor"] as const)(
    "does not leave an observer behind when %s cannot prove ownership",
    async (apiDescriptor) => {
      const native = harness("native", { lockedApi: "fetch", apiDescriptor });
      try {
        expect(native.apiRestored()).toBe(true);
        const response = await native.target.fetch("https://region.test/unowned");
        expect(await response.text()).toBe("response fixture");
        native.dispose();
        expect(native.apiRestored()).toBe(true);
        expect(native.rows).toEqual([]);
        expect(native.calls.filter(({ name }) => name === "fetch")).toHaveLength(1);
      } finally {
        native.dispose();
      }
    },
  );
  it.each([
    "fetch",
    "WebSocket",
    "EventSource",
    "xhr-open",
    "xhr-send",
    "xhr-header",
    "ws-send",
  ] as const)(
    "retries a temporarily rejected %s slot without stacking already installed wrappers",
    async (lockedApi) => {
      const oracle = harness("upstream", {
        lockedApi,
        apiDescriptor: "accessor",
        rejectInstallation: true,
      });
      const native = harness("native", {
        lockedApi,
        apiDescriptor: "accessor",
        rejectInstallation: true,
      });
      try {
        for (const h of [oracle, native]) {
          h.recoverInstallation();
          h.install();
          h.install();
          if (lockedApi === "fetch") await h.target.fetch("https://region.test/recovered");
          else if (lockedApi === "EventSource") {
            const stream = new h.target.EventSource("/recovered");
            stream.dispatchEvent(new MessageEvent("message", { data: "recovered" }));
          } else if (lockedApi === "WebSocket" || lockedApi === "ws-send") {
            const socket = new h.target.WebSocket("wss://region.test/recovered");
            socket.send("recovered");
          } else {
            const xhr = new h.target.XMLHttpRequest();
            xhr.open("GET", "/recovered");
            xhr.setRequestHeader("x-fixture", "recovered");
            xhr.send("recovered");
            xhr.dispatchEvent(new Event("load"));
          }
        }
        await vi.waitFor(() => expect(native.rows).toHaveLength(2));
        expect(oracle.rows.length).toBeGreaterThanOrEqual(2);
        expect(native.calls.map(({ name }) => name)).toEqual(oracle.calls.map(({ name }) => name));
        expect(native.rows[0]?.url).toContain("recovered");
        if (lockedApi.startsWith("xhr-"))
          expect(native.rows[0]?.headers).toEqual({ "x-fixture": "recovered" });
        native.dispose();
        expect(native.apiRestored()).toBe(true);
      } finally {
        native.dispose();
        oracle.dispose();
      }
    },
  );

  it.each([
    "fetch",
    "XMLHttpRequest",
    "WebSocket",
    "EventSource",
    "xhr-open",
    "xhr-send",
    "xhr-header",
    "ws-send",
  ] as const)(
    "isolates an initially unreadable %s API and recovers it without stacking successful groups",
    async (lockedApi) => {
      const oracle = harness("upstream", {
        lockedApi,
        apiDescriptor: "accessor",
        rejectRead: true,
      });
      const native = harness("native", { lockedApi, apiDescriptor: "accessor", rejectRead: true });
      try {
        expect(oracle.installationError).toBeUndefined();
        expect(native.installationError).toBeUndefined();
        if (lockedApi !== "fetch") {
          await native.target.fetch("https://region.test/unaffected");
          await vi.waitFor(() => expect(native.rows).toHaveLength(2));
        }
        const installedFetch = lockedApi === "fetch" ? undefined : native.target.fetch;
        for (const h of [oracle, native]) {
          h.rows.length = 0;
          h.calls.length = 0;
          h.recoverRead();
          h.install();
          if (lockedApi === "fetch") await h.target.fetch("https://region.test/getter-recovery");
          else if (lockedApi === "EventSource") {
            const stream = new h.target.EventSource("/getter-recovery");
            stream.dispatchEvent(new MessageEvent("message", { data: "recovered" }));
          } else if (lockedApi === "WebSocket" || lockedApi === "ws-send") {
            const stream = new h.target.WebSocket("wss://region.test/getter-recovery");
            stream.send("recovered");
          } else {
            const xhr = new h.target.XMLHttpRequest();
            xhr.open("GET", "/getter-recovery");
            xhr.send();
            xhr.dispatchEvent(new Event("load"));
          }
        }
        await vi.waitFor(() => expect(native.rows).toHaveLength(2));
        expect(native.rows[0]?.url).toContain("getter-recovery");
        expect(oracle.rows.length).toBeGreaterThanOrEqual(2);
        if (installedFetch) expect(native.target.fetch).toBe(installedFetch);
        native.dispose();
        expect(native.apiRestored()).toBe(true);
      } finally {
        native.dispose();
        oracle.dispose();
      }
    },
  );

  it("ignores synchronous ready reentry from the host setter while installing a failed slot", async () => {
    const native = harness("native", {
      lockedApi: "fetch",
      apiDescriptor: "accessor",
      rejectInstallation: true,
      reentrantReady: true,
    });
    try {
      native.recoverInstallation();
      native.message({ channel: PAGE_OBSERVER_CHANNEL, direction: "ready" });
      expect(native.acceptedSets()).toBe(1);
      await native.target.fetch("https://region.test/reentry");
      await vi.waitFor(() => expect(native.rows).toHaveLength(2));
      expect(native.calls).toHaveLength(1);
      native.dispose();
      expect(native.apiRestored()).toBe(true);
    } finally {
      native.dispose();
    }
  });

  it("retries the unchanged failed fetch slot on a receiver readiness handshake", async () => {
    const native = harness("native", {
      lockedApi: "fetch",
      apiDescriptor: "accessor",
      rejectInstallation: true,
    });
    try {
      native.recoverInstallation();
      native.message({ channel: PAGE_OBSERVER_CHANNEL, direction: "ready" });
      const recovered = native.target.fetch;
      native.install();
      expect(native.target.fetch).toBe(recovered);
      await native.target.fetch("https://region.test/ready-recovery");
      await vi.waitFor(() => expect(native.rows).toHaveLength(2));
      expect(native.calls).toHaveLength(1);
    } finally {
      native.dispose();
    }
  });

  it("does not reclaim a failed slot after the page replaces its API", async () => {
    const native = harness("native", {
      lockedApi: "fetch",
      apiDescriptor: "accessor",
      rejectInstallation: true,
    });
    const host = vi.fn<typeof fetch>(async () => new Response("host replacement"));
    try {
      native.recoverInstallation();
      native.target.fetch = host;
      native.install();
      native.message({ channel: PAGE_OBSERVER_CHANNEL, direction: "ready" });
      expect(native.target.fetch).toBe(host);
      expect(await (await native.target.fetch("https://region.test/replacement")).text()).toBe(
        "host replacement",
      );
      expect(host).toHaveBeenCalledOnce();
      expect(native.rows).toEqual([]);
      native.dispose();
      expect(native.target.fetch).toBe(host);
    } finally {
      native.dispose();
    }
  });

  it.each(["data-web-assist-pointer-root", "data-web-assist-hook-approval"])(
    "excludes owned %s controls from page click diagnostics",
    (attribute) => {
      vi.spyOn(performance, "getEntriesByType").mockReturnValue([]);
      const native = harness("native");
      try {
        native.installDom();
        const host = native.document.createElement("div");
        host.setAttribute(attribute, "");
        const button = native.document.createElement("button");
        button.textContent = "Owned control";
        host.append(button);
        native.document.body.append(host);
        native.click({ isTrusted: true, target: host });
        native.click({ isTrusted: true, target: button });
        expect(native.read()).toEqual([]);
      } finally {
        native.dispose();
      }
    },
  );

  it("documents the top-document source boundary against same-origin iframe diagnostics", () => {
    vi.spyOn(performance, "getEntriesByType").mockReturnValue([]);
    const oracle = harness("upstream"),
      native = harness("native");
    try {
      const frameSource = new EventTarget() as unknown as MessageEventSource;
      for (const h of [oracle, native]) {
        h.installDom();
        h.message(
          {
            webAssistNetwork: 1,
            channel: PAGE_OBSERVER_CHANNEL,
            direction: "observation",
            sequence: 1,
            type: "fetch",
            phase: "req",
            url: "/iframe",
            timestamp: 1,
            entry: { type: "fetch", phase: "request", url: "/iframe", timestamp: 1 },
          },
          h.target.location.origin,
          frameSource,
        );
      }
      expect(oracle.read()).toHaveLength(1);
      expect(native.read()).toEqual([]);
    } finally {
      oracle.dispose();
      native.dispose();
    }
  });

  it("makes repeated installation idempotent", () => {
    const oracle = harness("upstream");
    const native = harness("native");
    try {
      for (const h of [oracle, native]) {
        h.install();
        h.install();
        new h.target.WebSocket("wss://region.test/ws");
      }
      expect(native.rows).toHaveLength(1);
      expect(oracle.rows).toHaveLength(1);
    } finally {
      oracle.dispose();
      native.dispose();
    }
  });
  it.each(["ws", "sse"] as const)(
    "preserves a failed original %s constructor without a second attempt",
    (protocol) => {
      const oracle = harness("upstream", { constructorFailure: true });
      const native = harness("native", { constructorFailure: true });
      try {
        for (const h of [oracle, native]) {
          expect(() =>
            protocol === "ws"
              ? new h.target.WebSocket("wss://region.test/fail")
              : new h.target.EventSource("/fail"),
          ).toThrow("fixture original failure");
          expect(h.calls).toHaveLength(1);
          expect(h.rows).toEqual([]);
        }
      } finally {
        oracle.dispose();
        native.dispose();
      }
    },
  );
  it.each(["open", "send", "header"] as const)(
    "does not repeat or replace a failed original XHR %s",
    (method) => {
      const oracle = harness("upstream", { xhrFailure: method });
      const native = harness("native", { xhrFailure: method });
      try {
        for (const h of [oracle, native]) {
          const xhr = new h.target.XMLHttpRequest();
          if (method !== "open") xhr.open("POST", "/fail");
          expect(() =>
            method === "open"
              ? xhr.open("POST", "/fail")
              : method === "header"
                ? xhr.setRequestHeader("x-fixture", "value")
                : xhr.send("body"),
          ).toThrow("fixture original failure");
          expect(h.calls.filter(({ name }) => name === method)).toHaveLength(1);
        }
      } finally {
        oracle.dispose();
        native.dispose();
      }
    },
  );
  it.each(["event-stream", "unreadable"])(
    "records XHR %s metadata without inventing a response body",
    (kind) => {
      const oracle = harness("upstream");
      const native = harness("native");
      try {
        for (const h of [oracle, native]) {
          const xhr = new h.target.XMLHttpRequest();
          xhr.open("GET", "/body");
          xhr.contentType = kind === "event-stream" ? "text/event-stream" : "text/plain";
          if (kind === "unreadable")
            Object.defineProperty(xhr, "responseText", {
              get() {
                throw new Error("unreadable");
              },
            });
          xhr.send();
          xhr.dispatchEvent(new Event("load"));
        }
        expect(native.rows[1]?.summary).toBeUndefined();
        expect(oracle.rows[1]?.body).toBe("");
        expect(native.rows[1]?.status).toBe(oracle.rows[1]?.status);
      } finally {
        oracle.dispose();
        native.dispose();
      }
    },
  );
  it("enforces the same last-20 minimum under the 4M character buffer budget", () => {
    vi.spyOn(performance, "getEntriesByType").mockReturnValue([]);
    const oracle = harness("upstream");
    const native = harness("native");
    try {
      for (const h of [oracle, native]) {
        h.installDom();
        for (let index = 0; index < 22; index++)
          h.push({
            type: "fetch",
            url: `https://region.test/${index}`,
            summary: "x".repeat(300000),
            body: "x".repeat(300000),
          });
      }
      expect(oracle.read()).toHaveLength(20);
      expect(native.snapshot()?.total).toBe(20);
      const last = native.snapshot()?.entries.at(-1);
      expect(last && "url" in last ? last.url : undefined).toBe(oracle.read().at(-1)?.url);
    } finally {
      oracle.dispose();
      native.dispose();
    }
  });
  it("rejects cross-origin messages in both source listeners", () => {
    vi.spyOn(performance, "getEntriesByType").mockReturnValue([]);
    const oracle = harness("upstream");
    const native = harness("native");
    try {
      for (const h of [oracle, native]) {
        h.installDom();
        h.message(
          {
            webAssistNetwork: 1,
            channel: PAGE_OBSERVER_CHANNEL,
            direction: "observation",
            sequence: 1,
            type: "fetch",
            phase: "req",
            url: "/forged",
            timestamp: 1,
            entry: { type: "fetch", phase: "request", url: "/forged", timestamp: 1 },
          },
          "https://hostile.test",
        );
      }
      expect(oracle.read()).toEqual([]);
      expect(native.read()).toEqual([]);
    } finally {
      oracle.dispose();
      native.dispose();
    }
  });
  it("keeps the native DOM batch deadline when the five-event batch is full", async () => {
    vi.useFakeTimers();
    vi.spyOn(performance, "getEntriesByType").mockReturnValue([]);
    const oracle = harness("upstream");
    const native = harness("native");
    try {
      for (const h of [oracle, native]) {
        h.installDom();
        const added = Array.from({ length: 5 }, () => h.document.createElement("article"));
        h.mutate([record(h.document.body, "childList", added)]);
      }
      await vi.advanceTimersByTimeAsync(200);
      for (const h of [oracle, native])
        h.mutate([record(h.document.body, "childList", [h.document.createElement("section")])]);
      await vi.advanceTimersByTimeAsync(100);
      expect(oracle.read().filter(({ type }) => type === "dom")).toHaveLength(1);
      expect(native.read().filter(({ type }) => type === "dom")).toHaveLength(1);
    } finally {
      oracle.dispose();
      native.dispose();
    }
  });
  it("ignores extension UI changes without moving an existing page batch deadline", async () => {
    vi.useFakeTimers();
    vi.spyOn(performance, "getEntriesByType").mockReturnValue([]);
    const oracle = harness("upstream");
    const native = harness("native");
    try {
      for (const h of [oracle, native]) {
        h.installDom();
        const ui = h.document.createElement("div");
        ui.id = "webassist-root";
        h.document.body.append(ui);
        h.mutate([record(h.document.body, "childList", [h.document.createElement("article")])]);
      }
      await vi.advanceTimersByTimeAsync(200);
      for (const h of [oracle, native]) {
        const root = h.document.getElementById("webassist-root");
        if (!root) throw new Error("Fixture extension root missing");
        h.mutate([record(root, "childList", [h.document.createElement("span")])]);
      }
      await vi.advanceTimersByTimeAsync(100);
      expect(native.read().filter(({ type }) => type === "dom")).toHaveLength(1);
      expect(oracle.read().filter(({ type }) => type === "dom")).toHaveLength(1);
    } finally {
      oracle.dispose();
      native.dispose();
    }
  });
  it("retains aria-label text when an interactive element has no visible text", () => {
    vi.spyOn(performance, "getEntriesByType").mockReturnValue([]);
    const oracle = harness("upstream");
    const native = harness("native");
    try {
      for (const h of [oracle, native]) {
        h.installDom();
        const button = h.document.createElement("button");
        button.id = "action";
        button.setAttribute("aria-label", "Accessible action");
        h.document.body.append(button);
        Object.defineProperty(button, "innerText", { value: "" });
        h.click({ isTrusted: true, target: button });
      }
      expect(oracle.read().find(({ type }) => type === "click")?.text).toBe("Accessible action");
      expect(native.read().find(({ type }) => type === "click")?.text).toBe("Accessible action");
    } finally {
      oracle.dispose();
      native.dispose();
    }
  });
  it.each(["added", "removed", "text", "empty"] as const)(
    "records the pinned DOM %s branch and preserves its payload",
    async (kind) => {
      vi.useFakeTimers();
      vi.spyOn(performance, "getEntriesByType").mockReturnValue([]);
      const oracle = harness("upstream");
      const native = harness("native");
      try {
        for (const h of [oracle, native]) {
          h.installDom();
          const article = h.document.createElement("article");
          article.textContent = "DOM fixture text";
          Object.defineProperty(article, "innerText", {
            get() {
              return this.textContent;
            },
          });
          if (kind === "added") h.mutate([record(h.document.body, "childList", [article])]);
          else if (kind === "removed")
            h.mutate([record(h.document.body, "childList", [], [article])]);
          else {
            h.document.body.append(article);
            const text = article.firstChild;
            if (!text) throw new Error("Fixture text missing");
            if (kind === "empty") text.nodeValue = "  ";
            h.mutate([record(text, "characterData")]);
          }
        }
        await vi.advanceTimersByTimeAsync(300);
        const old = oracle.read().filter(({ type }) => type === "dom");
        const current = native.read().filter(({ type }) => type === "dom");
        expect(current).toHaveLength(old.length);
        if (kind !== "empty") {
          expect(old[0]?.summary).toContain(kind === "removed" ? "article" : "DOM fixture text");
          expect(current[0]?.summary).toContain(
            kind === "removed" ? "article" : "DOM fixture text",
          );
        }
      } finally {
        oracle.dispose();
        native.dispose();
      }
    },
  );
  it("debounces additional recorded DOM events and ignores non-element child nodes", async () => {
    vi.useFakeTimers();
    vi.spyOn(performance, "getEntriesByType").mockReturnValue([]);
    const oracle = harness("upstream");
    const native = harness("native");
    try {
      for (const h of [oracle, native]) {
        h.installDom();
        h.mutate([
          record(h.document.body, "childList", [
            h.document.createTextNode("ignored"),
            h.document.createElement("article"),
          ]),
        ]);
      }
      await vi.advanceTimersByTimeAsync(200);
      for (const h of [oracle, native])
        h.mutate([record(h.document.body, "childList", [h.document.createElement("section")])]);
      await vi.advanceTimersByTimeAsync(100);
      expect(native.read().filter(({ type }) => type === "dom")).toEqual([]);
      expect(oracle.read().filter(({ type }) => type === "dom")).toEqual([]);
      await vi.advanceTimersByTimeAsync(200);
      expect(native.read().filter(({ type }) => type === "dom")).toHaveLength(1);
      expect(oracle.read().filter(({ type }) => type === "dom")).toHaveLength(1);
      expect(JSON.stringify(native.read())).not.toContain("ignored");
    } finally {
      oracle.dispose();
      native.dispose();
    }
  });
  it("captures only trusted page clicks and coalesces repeated signatures inside 500ms", () => {
    vi.useFakeTimers();
    vi.setSystemTime(1000);
    vi.spyOn(performance, "getEntriesByType").mockReturnValue([]);
    const oracle = harness("upstream");
    const native = harness("native");
    try {
      for (const h of [oracle, native]) {
        h.installDom();
        h.document.body.innerHTML =
          '<button id="action">Action</button><div id="webassist-root"><button id="private">Private</button></div>';
        const button = h.document.getElementById("action");
        const own = h.document.getElementById("private");
        if (!button || !own) throw new Error("Fixture buttons missing");
        Object.defineProperty(button, "innerText", { value: "Action" });
        h.click({ isTrusted: false, target: button });
        h.click({ isTrusted: true, target: own });
        h.click({ isTrusted: true, target: button });
        h.click({ isTrusted: true, target: button });
      }
      expect(native.read().filter(({ type }) => type === "click")).toHaveLength(1);
      expect(oracle.read().filter(({ type }) => type === "click")).toHaveLength(1);
      vi.advanceTimersByTime(500);
      for (const h of [oracle, native])
        h.click({ isTrusted: true, target: h.document.getElementById("action") });
      expect(native.read().filter(({ type }) => type === "click")).toHaveLength(2);
      expect(oracle.read().filter(({ type }) => type === "click")).toHaveLength(2);
    } finally {
      oracle.dispose();
      native.dispose();
    }
  });
  it.each(["id", "testid", "path"] as const)(
    "returns a selector that resolves the same actual clicked element (%s)",
    (selector) => {
      vi.spyOn(performance, "getEntriesByType").mockReturnValue([]);
      const oracle = harness("upstream");
      const native = harness("native");
      try {
        for (const h of [oracle, native]) {
          h.installDom();
          h.document.body.innerHTML =
            "<main><section><button>Other</button><button>Target</button></section></main>";
          const button = h.document.querySelectorAll("button")[1];
          if (!button) throw new Error("Fixture target missing");
          if (selector === "id") button.id = "fixture-action";
          if (selector === "testid") button.setAttribute("data-testid", "fixture-target");
          Object.defineProperty(button, "innerText", { value: "Target" });
          h.click({ isTrusted: true, target: button });
          const row = h.read().find(({ type }) => type === "click");
          if (!row?.selector) throw new Error("Click selector missing");
          expect(h.document.querySelector(row.selector)).toBe(button);
        }
      } finally {
        oracle.dispose();
        native.dispose();
      }
    },
  );
  it.each(["id", "no-id", "duplicate-id"] as const)(
    "resolves the clicked target with duplicate testids (%s)",
    (kind) => {
      vi.spyOn(performance, "getEntriesByType").mockReturnValue([]);
      const native = harness("native");
      try {
        native.installDom();
        native.document.body.innerHTML =
          '<section><button data-testid="action">First</button><button data-testid="action">Second</button></section>';
        const buttons = native.document.querySelectorAll("button");
        const first = buttons[0];
        const clicked = buttons[1];
        if (!first || !clicked) throw new Error("Clicked fixture missing");
        if (kind !== "no-id") {
          first.id = "first";
          clicked.id = kind === "id" ? "second" : "first";
        }
        native.click({ isTrusted: true, target: clicked });
        const selector = native.read().find(({ type }) => type === "click")?.selector;
        if (!selector) throw new Error("Click selector missing");
        expect(native.document.querySelectorAll(selector)).toHaveLength(1);
        expect(native.document.querySelector(selector)).toBe(clicked);
      } finally {
        native.dispose();
      }
    },
  );
  it("matches the fixed source on id priority despite a shared testid", () => {
    vi.spyOn(performance, "getEntriesByType").mockReturnValue([]);
    const oracle = harness("upstream");
    const native = harness("native");
    try {
      for (const h of [oracle, native]) {
        h.installDom();
        h.document.body.innerHTML =
          '<button id="first" data-testid="action">First</button><button id="second" data-testid="action">Second</button>';
        const clicked = h.document.getElementById("second");
        if (!clicked) throw new Error("Clicked fixture missing");
        h.click({ isTrusted: true, target: clicked });
        const selector = h.read().find(({ type }) => type === "click")?.selector;
        if (!selector) throw new Error("Click selector missing");
        expect(h.document.querySelector(selector)).toBe(clicked);
      }
    } finally {
      oracle.dispose();
      native.dispose();
    }
  });
  it.each(["click", "dom"] as const)(
    "uses rendered text in the %s path instead of hidden descendants",
    async (kind) => {
      vi.useFakeTimers();
      vi.spyOn(performance, "getEntriesByType").mockReturnValue([]);
      const oracle = harness("upstream");
      const native = harness("native");
      try {
        for (const h of [oracle, native]) {
          h.installDom();
          const button = h.document.createElement("button");
          button.innerHTML = "Visible fixture<span hidden>Hidden fixture</span>";
          // JSDOM has no layout; model a rendered innerText distinct from textContent.
          Object.defineProperty(button, "innerText", { value: "Visible fixture" });
          h.document.body.append(button);
          if (kind === "click") h.click({ isTrusted: true, target: button });
          else h.mutate([record(h.document.body, "childList", [button])]);
        }
        await vi.advanceTimersByTimeAsync(300);
        for (const h of [oracle, native]) {
          const row = h.read().find(({ type }) => type === kind);
          expect(kind === "click" ? row?.text : row?.summary).toContain("Visible fixture");
          expect(kind === "click" ? row?.text : row?.summary).not.toContain("Hidden fixture");
        }
      } finally {
        oracle.dispose();
        native.dispose();
      }
    },
  );
  it("explicitly omits even nonsensitive input values from native click diagnostics", () => {
    vi.spyOn(performance, "getEntriesByType").mockReturnValue([]);
    const oracle = harness("upstream");
    const native = harness("native");
    try {
      for (const h of [oracle, native]) {
        h.installDom();
        const input = h.document.createElement("input");
        input.value = "Private typed fixture";
        input.setAttribute("aria-label", "Search fixture");
        h.document.body.append(input);
        h.click({ isTrusted: true, target: input });
      }
      expect(oracle.read().find(({ type }) => type === "click")?.text).toBe(
        "Private typed fixture",
      );
      expect(native.read().find(({ type }) => type === "click")?.text).toBe("Search fixture");
    } finally {
      oracle.dispose();
      native.dispose();
    }
  });
  it("keeps the most recent 1000 observations and the same insertion order", () => {
    vi.spyOn(performance, "getEntriesByType").mockReturnValue([]);
    const oracle = harness("upstream");
    const native = harness("native");
    try {
      for (const h of [oracle, native]) {
        h.installDom();
        for (let index = 0; index < 1005; index++)
          h.push({
            type: "fetch",
            url: `https://region.test/${index}`,
            body: "fixture",
            summary: "fixture",
          });
      }
      expect(oracle.read()).toHaveLength(1000);
      expect(native.snapshot()?.total).toBe(1000);
      const stored = native.snapshot()?.entries ?? [];
      expect(stored.map((entry) => ("url" in entry ? entry.url : undefined))).toEqual(
        oracle
          .read()
          .slice(-100)
          .map(({ url }) => url),
      );
    } finally {
      oracle.dispose();
      native.dispose();
    }
  });
});
