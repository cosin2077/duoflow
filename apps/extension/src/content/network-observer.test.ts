import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  installPageNetworkObserver,
  NetworkObserver,
  PAGE_OBSERVER_CHANNEL,
  redactNetworkUrl,
  redactObservationSummary,
} from "./network-observer";

beforeEach(() => {
  vi.spyOn(window, "postMessage").mockImplementation((message) => {
    queueMicrotask(() => {
      window.dispatchEvent(
        new MessageEvent("message", {
          data: message,
          origin: window.location.origin,
          source: window,
        }),
      );
    });
  });
});

describe("passive network observation boundaries", () => {
  afterEach(async () => {
    vi.restoreAllMocks();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

  it("returns the original fetch response without waiting for a kept-open body", async () => {
    let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
    const body = new ReadableStream<Uint8Array>({
      start(value) {
        controller = value;
        value.enqueue(new TextEncoder().encode("pending"));
      },
    });
    const response = new Response(body, { headers: { "content-type": "text/plain" } });
    const fetch = vi.spyOn(window, "fetch").mockResolvedValue(response);
    const dispose = installPageNetworkObserver(window);
    let returned: Response | undefined;
    const request = window.fetch("https://fixture.test/open-body").then((value) => {
      returned = value;
    });
    try {
      await vi.waitFor(() => expect(returned).toBe(response), { timeout: 100 });
      expect(fetch).toHaveBeenCalledOnce();
    } finally {
      dispose.dispose();
      controller?.close();
      await request;
      await response.body?.cancel();
    }
  });

  it("does not let a failed observation channel prevent the page request", async () => {
    const response = new Response("ok");
    const fetch = vi.spyOn(window, "fetch").mockResolvedValue(response);
    vi.spyOn(window, "postMessage").mockImplementation(() => {
      throw new Error("fixture channel failed");
    });
    const dispose = installPageNetworkObserver(window);
    try {
      await expect(window.fetch("https://fixture.test/channel-failure")).resolves.toBe(response);
      expect(fetch).toHaveBeenCalledOnce();
    } finally {
      dispose.dispose();
    }
  });

  it("preserves the newTarget prototype when a page subclasses its observed WebSocket", () => {
    class Socket extends window.EventTarget {
      constructor(readonly url: string) {
        super();
      }
      send() {}
    }
    vi.stubGlobal("WebSocket", Socket);
    const descriptor = Object.getOwnPropertyDescriptor(window, "WebSocket");
    Object.defineProperty(window, "WebSocket", {
      configurable: true,
      writable: true,
      value: Socket,
    });
    const dispose = installPageNetworkObserver(window);
    try {
      class Derived extends window.WebSocket {}
      const socket = new Derived("wss://fixture.test/socket");
      expect(socket).toBeInstanceOf(Derived);
      expect(socket).toBeInstanceOf(Socket);
    } finally {
      dispose.dispose();
      if (descriptor) Object.defineProperty(window, "WebSocket", descriptor);
      vi.unstubAllGlobals();
    }
  });
});

describe("bounded sampling and DOM history", () => {
  afterEach(async () => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  function messages() {
    return vi.spyOn(window, "postMessage").mockImplementation((message) => {
      if (message?.direction === "ready-request")
        window.dispatchEvent(
          new window.MessageEvent("message", {
            source: window,
            origin: window.location.origin,
            data: { channel: PAGE_OBSERVER_CHANNEL, direction: "ready" },
          }),
        );
    });
  }

  it("caps unknown-length samples while preserving the caller bytes", async () => {
    const bytes = new Uint8Array(5 * 1024 * 1024 + 1);
    const original = new Response(bytes);
    vi.spyOn(window, "fetch").mockResolvedValue(original);
    const post = messages();
    const capture = installPageNetworkObserver(window);
    try {
      expect(await window.fetch("https://fixture.test/large")).toBe(original);
      await vi.waitFor(() =>
        expect(
          post.mock.calls.some(([message]) =>
            Reflect.get(message as object, "entry")?.note?.includes("5 MiB"),
          ),
        ).toBe(true),
      );
      expect(original.bodyUsed).toBe(false);
      const actual = new Uint8Array(await original.arrayBuffer());
      expect(actual.byteLength).toBe(bytes.byteLength);
      expect(actual.every((value, index) => value === bytes[index])).toBe(true);
    } finally {
      capture.dispose();
    }
  });

  it.each(["declared-large", "event-stream"])("does not clone %s responses", async (kind) => {
    const response = new Response("body", {
      headers:
        kind === "event-stream"
          ? { "content-type": "text/event-stream" }
          : { "content-length": String(6 * 1024 * 1024) },
    });
    const clone = vi.spyOn(response, "clone");
    vi.spyOn(window, "fetch").mockResolvedValue(response);
    messages();
    const capture = installPageNetworkObserver(window);
    try {
      expect(await window.fetch("https://fixture.test/skipped")).toBe(response);
      await Promise.resolve();
      expect(clone).not.toHaveBeenCalled();
    } finally {
      capture.dispose();
    }
  });

  it("preserves a failed original fetch and sends it only once", async () => {
    const failure = new Error("fixture fetch rejected");
    const fetch = vi.spyOn(window, "fetch").mockRejectedValue(failure);
    messages();
    const capture = installPageNetworkObserver(window);
    try {
      await expect(window.fetch("https://fixture.test/failure")).rejects.toBe(failure);
      expect(fetch).toHaveBeenCalledOnce();
    } finally {
      capture.dispose();
    }
  });

  it("cancels pending sampling on dispose even when cancel never acknowledges", async () => {
    const cancellation = Promise.withResolvers<void>();
    const cancelled = vi.fn(() => cancellation.promise);
    const body = new ReadableStream<Uint8Array>({ cancel: cancelled });
    const response = new Response(body);
    vi.spyOn(window, "fetch").mockResolvedValue(response);
    const post = messages();
    const capture = installPageNetworkObserver(window);
    await window.fetch("https://fixture.test/dispose");
    const cancelOriginal = response.body?.cancel();
    capture.dispose();
    try {
      await vi.waitFor(() => expect(response.body?.locked).toBe(false));
      expect(cancelled).toHaveBeenCalledOnce();
      expect(
        post.mock.calls.filter(
          ([message]) => (message as { direction?: string }).direction === "observation",
        ),
      ).toHaveLength(1);
    } finally {
      cancellation.resolve();
      await cancelOriginal;
    }
  });

  it("bounds concurrent samples and settles a stalled body after the deadline", async () => {
    vi.useFakeTimers();
    const bodies: ReadableStream<Uint8Array>[] = [];
    const controllers: ReadableStreamDefaultController<Uint8Array>[] = [];
    const responses = Array.from({ length: 3 }, () => {
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controllers.push(controller);
        },
      });
      bodies.push(body);
      return new Response(body);
    });
    vi.spyOn(window, "fetch").mockImplementation(
      async () => responses.shift() ?? new Response("unexpected"),
    );
    const post = messages();
    const capture = installPageNetworkObserver(window);
    try {
      await Promise.all(
        [0, 1, 2].map((index) => window.fetch(`https://fixture.test/stalled-${index}`)),
      );
      expect(
        post.mock.calls.some(
          ([message]) =>
            Reflect.get(message as object, "entry")?.note === "response sampling concurrency limit",
        ),
      ).toBe(true);
      await vi.advanceTimersByTimeAsync(1000);
      expect(
        post.mock.calls.filter(
          ([message]) =>
            Reflect.get(message as object, "entry")?.note === "response sampling stopped",
        ),
      ).toHaveLength(2);
    } finally {
      capture.dispose();
      for (const controller of controllers) controller.close();
      vi.useRealTimers();
    }
  });

  it("clears pending DOM changes so an old batch cannot reappear", async () => {
    document.body.innerHTML = "";
    vi.spyOn(performance, "getEntriesByType").mockReturnValue([]);
    const observer = new NetworkObserver(performance, window, document);
    document.body.append(document.createElement("article"));
    await new Promise((resolve) => setTimeout(resolve, 0));
    observer.snapshot({ clear: true });
    await new Promise((resolve) => setTimeout(resolve, 350));
    expect(observer.snapshot({ type: "dom" }).entries).toEqual([]);
    observer.dispose();
  });

  it("keeps only five DOM summaries, includes added text, and excludes removed extension UI", async () => {
    document.body.innerHTML = "<div data-web-assist-root><span>private UI</span></div>";
    vi.spyOn(performance, "getEntriesByType").mockReturnValue([]);
    const observer = new NetworkObserver(performance, window, document);
    document.querySelector("[data-web-assist-root]")?.remove();
    for (let index = 0; index < 8; index++) {
      const article = document.createElement("article");
      article.textContent = `added-${index}`;
      document.body.append(article);
    }
    await new Promise((resolve) => setTimeout(resolve, 350));
    const snapshot = observer.snapshot({ type: "dom" });
    expect(snapshot.entries).toHaveLength(1);
    expect(JSON.stringify(snapshot)).toContain("added-0");
    expect(JSON.stringify(snapshot)).toContain("added-4");
    expect(JSON.stringify(snapshot)).not.toMatch(/private UI|移除 <div>|added-5/);
    observer.dispose();
  });
});

describe("XHR reuse and bounded field redaction", () => {
  afterEach(async () => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  it("cleans all previous completion listeners and header state when an XHR is reused", async () => {
    class Xhr extends window.EventTarget {
      status = 200;
      responseText = "reuse response";
      open() {}
      send() {}
      setRequestHeader() {}
      getResponseHeader() {
        return "text/plain";
      }
    }
    const original = Object.getOwnPropertyDescriptor(window, "XMLHttpRequest");
    Object.defineProperty(window, "XMLHttpRequest", {
      configurable: true,
      writable: true,
      value: Xhr,
    });
    vi.spyOn(performance, "getEntriesByType").mockReturnValue([]);
    const capture = installPageNetworkObserver(window);
    const observer = new NetworkObserver(performance, window, document);
    try {
      const xhr = new window.XMLHttpRequest();
      xhr.open("POST", "https://fixture.test/first");
      xhr.setRequestHeader("x-trace-id", "first-only");
      xhr.send();
      xhr.dispatchEvent(new window.Event("load"));
      xhr.open("GET", "https://fixture.test/second");
      xhr.send();
      xhr.dispatchEvent(new window.Event("error"));
      xhr.dispatchEvent(new window.Event("load"));
      await vi.waitFor(() => expect(observer.snapshot({ type: "xhr" }).entries).toHaveLength(4));
      const entries = observer.snapshot({ type: "xhr" }).entries;
      expect(
        entries.filter((entry) => "phase" in entry && ["response", "error"].includes(entry.phase)),
      ).toHaveLength(2);
      const second = entries.find(
        (entry) =>
          "phase" in entry &&
          entry.phase === "request" &&
          "url" in entry &&
          entry.url.endsWith("second"),
      );
      expect(second).toBeDefined();
      expect(second).not.toHaveProperty("headers");
    } finally {
      observer.dispose();
      capture.dispose();
      if (original) Object.defineProperty(window, "XMLHttpRequest", original);
    }
  });
  it("does not read a declared oversized XHR response body", async () => {
    let responseTextReads = 0;
    class Xhr extends window.EventTarget {
      status = 200;
      get responseText() {
        responseTextReads++;
        return "fixture-large-response";
      }
      open() {}
      send() {}
      setRequestHeader() {}
      getResponseHeader(name: string) {
        if (name === "content-type") return "text/plain";
        if (name === "content-length") return String(5 * 1024 * 1024 + 1);
        return null;
      }
    }
    const original = Object.getOwnPropertyDescriptor(window, "XMLHttpRequest");
    Object.defineProperty(window, "XMLHttpRequest", {
      configurable: true,
      writable: true,
      value: Xhr,
    });
    vi.spyOn(performance, "getEntriesByType").mockReturnValue([]);
    const capture = installPageNetworkObserver(window);
    const observer = new NetworkObserver(performance, window, document);
    try {
      const xhr = new window.XMLHttpRequest();
      xhr.open("GET", "https://fixture.test/large-xhr");
      xhr.send();
      xhr.dispatchEvent(new window.Event("load"));
      await vi.waitFor(() =>
        expect(
          observer
            .snapshot({ type: "xhr" })
            .entries.some((entry) => "phase" in entry && entry.phase === "response"),
        ).toBe(true),
      );
      const response = observer
        .snapshot({ type: "xhr" })
        .entries.find((entry) => "phase" in entry && entry.phase === "response");
      expect(response).toMatchObject({
        phase: "response",
        responseBytes: 5 * 1024 * 1024 + 1,
        note: "response exceeds 5 MiB; body not sampled",
      });
      expect(responseTextReads).toBe(0);
    } finally {
      observer.dispose();
      capture.dispose();
      if (original) Object.defineProperty(window, "XMLHttpRequest", original);
    }
  });
  it("preserves a specific XHR body note when another response field is unavailable", async () => {
    class Xhr extends window.EventTarget {
      get status(): number {
        throw new Error("fixture status unavailable");
      }
      get responseText() {
        throw new Error("event-stream body must not be read");
      }
      open() {}
      send() {}
      setRequestHeader() {}
      getResponseHeader(name: string) {
        return name === "content-type" ? "text/event-stream" : null;
      }
    }
    const original = Object.getOwnPropertyDescriptor(window, "XMLHttpRequest");
    Object.defineProperty(window, "XMLHttpRequest", {
      configurable: true,
      writable: true,
      value: Xhr,
    });
    vi.spyOn(performance, "getEntriesByType").mockReturnValue([]);
    const capture = installPageNetworkObserver(window);
    const observer = new NetworkObserver(performance, window, document);
    try {
      const xhr = new window.XMLHttpRequest();
      xhr.open("GET", "https://fixture.test/event-stream");
      xhr.send();
      xhr.dispatchEvent(new window.Event("load"));
      await vi.waitFor(() =>
        expect(
          observer
            .snapshot({ type: "xhr" })
            .entries.some((entry) => "phase" in entry && entry.phase === "response"),
        ).toBe(true),
      );
      const response = observer
        .snapshot({ type: "xhr" })
        .entries.find((entry) => "phase" in entry && entry.phase === "response");
      expect(response).toMatchObject({
        phase: "response",
        note: "event-stream body not sampled",
      });
      expect(response).not.toHaveProperty("status");
      expect(response).not.toHaveProperty("summary");
    } finally {
      observer.dispose();
      capture.dispose();
      if (original) Object.defineProperty(window, "XMLHttpRequest", original);
    }
  });
  it("observes legal prototype.call XHR methods on existing instances", async () => {
    const send = vi.fn();
    class Xhr extends window.EventTarget {
      status = 200;
      responseText = "prototype response";
      open() {}
      setRequestHeader() {}
      getResponseHeader() {
        return "text/plain";
      }
      send() {
        send();
        this.dispatchEvent(new window.Event("load"));
      }
    }
    const descriptor = Object.getOwnPropertyDescriptor(window, "XMLHttpRequest");
    Object.defineProperty(window, "XMLHttpRequest", {
      configurable: true,
      writable: true,
      value: Xhr,
    });
    const xhr = new window.XMLHttpRequest();
    vi.spyOn(performance, "getEntriesByType").mockReturnValue([]);
    const capture = installPageNetworkObserver(window);
    const observer = new NetworkObserver(performance, window, document);
    try {
      window.XMLHttpRequest.prototype.open.call(
        xhr,
        "POST",
        "https://fixture.test/prototype",
        true,
      );
      window.XMLHttpRequest.prototype.setRequestHeader.call(xhr, "x-trace-id", "prototype-trace");
      window.XMLHttpRequest.prototype.send.call(xhr, "prototype body");
      await vi.waitFor(() => expect(observer.snapshot({ type: "xhr" }).entries).toHaveLength(2));
      expect(observer.snapshot({ type: "xhr" }).entries[0]).toMatchObject({
        method: "POST",
        headers: { "x-trace-id": "prototype-trace" },
      });
      expect(send).toHaveBeenCalledOnce();
    } finally {
      observer.dispose();
      capture.dispose();
      if (descriptor) Object.defineProperty(window, "XMLHttpRequest", descriptor);
    }
  });
  it("omits incomplete sensitive JSON arrays instead of leaking their later values", () => {
    const summary = redactObservationSummary(
      '{"tokens":["fixture-first-secret","fixture-second-secret"',
    );
    expect(summary).toBe("[incomplete JSON omitted]");
    expect(summary).not.toContain("fixture-second-secret");
  });
  it.each([
    "api_key",
    "api-key",
    "apiKey",
    "token",
    "access_token",
    "accessToken",
    "auth",
    "authorization",
    "cookie",
    "credential",
    "password",
    "secret",
    "session",
    "sessionId",
  ])("does not expose %s values when a JSON response is incomplete", (key) => {
    const secret = "fixture-incomplete-json-secret";
    const text = `{"${key}":["${secret}","second-${secret}"],"items":[1`;
    expect(redactObservationSummary(text)).toBe("[incomplete JSON omitted]");
    expect(redactObservationSummary(text)).not.toContain(secret);
  });
  it("bounds deeply nested sensitive fields without returning raw fallback JSON", () => {
    const value = `${'{"nested":'.repeat(100)}{"password":"fixture-deep-secret"}${"}".repeat(100)}`;
    const summary = redactObservationSummary(value);
    expect(summary).not.toContain("fixture-deep-secret");
    expect(summary).toContain("nested value omitted");
  });
  it("recovers resource observations after performance timing buffers are reset", () => {
    let entries: PerformanceEntry[] = [];
    vi.spyOn(performance, "getEntriesByType").mockImplementation(() => entries);
    vi.spyOn(performance, "now").mockReturnValue(50);
    const resource = (startTime: number) =>
      ({
        name: "https://fixture.test/resource",
        entryType: "resource",
        startTime,
        duration: 1,
        initiatorType: "fetch",
        transferSize: 1,
      }) as PerformanceResourceTiming;
    entries = [resource(10), resource(20)];
    const observer = new NetworkObserver(performance, window, document);
    observer.snapshot({ clear: true });
    entries = [resource(60)];
    expect(observer.snapshot({ type: "resource" }).entries).toHaveLength(1);
    observer.dispose();
  });
});

describe("network observation ownership and failures", () => {
  afterEach(async () => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  it("does not sample a cached fetch wrapper after its owner disposes", async () => {
    const response = new Response("original");
    const clone = vi.spyOn(response, "clone");
    vi.spyOn(window, "fetch").mockResolvedValue(response);
    const capture = installPageNetworkObserver(window);
    const cached = window.fetch;
    capture.dispose();
    expect(await cached("https://fixture.test/after-dispose")).toBe(response);
    expect(clone).not.toHaveBeenCalled();
  });
  it("deduplicates only trusted matching clicks inside 500 ms and resolves onclick/testid targets", () => {
    vi.useFakeTimers();
    vi.setSystemTime(1000);
    vi.spyOn(performance, "getEntriesByType").mockReturnValue([]);
    document.body.innerHTML =
      '<div onclick="fixture()" data-testid="click-owner"><span>Nested action</span></div><div data-web-assist-root><button>Private UI</button></div>';
    const observer = new NetworkObserver(performance, window, document);
    const onClick = Reflect.get(observer, "onClick") as (
      event: Pick<MouseEvent, "isTrusted" | "target">,
    ) => void;
    const target = document.querySelector("span");
    onClick({ isTrusted: false, target });
    onClick({ isTrusted: true, target });
    onClick({ isTrusted: true, target });
    onClick({ isTrusted: true, target: document.querySelector("button") });
    expect(observer.snapshot({ type: "click" }).entries).toHaveLength(1);
    expect(observer.snapshot({ type: "click" }).entries[0]).toMatchObject({
      tag: "div",
      selector: '[data-testid="click-owner"]',
      text: "Nested action",
    });
    vi.advanceTimersByTime(500);
    onClick({ isTrusted: true, target });
    expect(observer.snapshot({ type: "click" }).entries).toHaveLength(2);
    observer.dispose();
  });
  it.each([false, true])(
    "keeps original XHR send usable with listener failure=%s and settles timeout",
    async (failListener) => {
      const send = vi.fn();
      class Xhr extends window.EventTarget {
        status = 0;
        responseText = "";
        open() {}
        setRequestHeader() {}
        getResponseHeader() {
          return "text/plain";
        }
        send() {
          send();
        }
        override addEventListener(...args: Parameters<EventTarget["addEventListener"]>) {
          if (failListener) throw new Error("fixture listener failed");
          super.addEventListener(...args);
        }
      }
      const original = Object.getOwnPropertyDescriptor(window, "XMLHttpRequest");
      Object.defineProperty(window, "XMLHttpRequest", {
        configurable: true,
        writable: true,
        value: Xhr,
      });
      vi.spyOn(performance, "getEntriesByType").mockReturnValue([]);
      const capture = installPageNetworkObserver(window);
      const observer = new NetworkObserver(performance, window, document);
      try {
        const xhr = new window.XMLHttpRequest();
        xhr.open("GET", "https://fixture.test/timeout");
        expect(() => xhr.send()).not.toThrow();
        expect(send).toHaveBeenCalledOnce();
        xhr.dispatchEvent(new window.Event("timeout"));
        xhr.dispatchEvent(new window.Event("load"));
        await vi.waitFor(() =>
          expect(observer.snapshot({ type: "xhr" }).entries).toHaveLength(failListener ? 1 : 2),
        );
        if (!failListener)
          expect(
            observer
              .snapshot({ type: "xhr" })
              .entries.map((entry) => "phase" in entry && entry.phase),
          ).toEqual(["request", "error"]);
      } finally {
        observer.dispose();
        capture.dispose();
        if (original) Object.defineProperty(window, "XMLHttpRequest", original);
      }
    },
  );
});

describe("NetworkObserver", () => {
  it("redacts sensitive parameters in OAuth-style URL fragments", () => {
    const result = new URL(
      redactNetworkUrl(
        "https://example.test/callback#/finish?access_token=fixture-fragment-secret&id_token=fixture-id-secret&state=public",
      ),
    );
    const query = new URLSearchParams(result.hash.slice(result.hash.indexOf("?") + 1));
    expect(result.hash).not.toContain("fixture-fragment-secret");
    expect(result.hash).not.toContain("fixture-id-secret");
    expect(query.get("access_token")).toBe("[redacted]");
    expect(query.get("id_token")).toBe("[redacted]");
    expect(query.get("state")).toBe("public");
  });

  it("preserves hash routes while redacting bare OAuth parameter fragments", () => {
    for (const fragment of ["#password-reset", "#/sessions", "#/auth/login"]) {
      expect(redactNetworkUrl(`https://example.test/${fragment}`)).toBe(
        `https://example.test/${fragment}`,
      );
    }
    const result = new URL(
      redactNetworkUrl("https://example.test/callback#access_token=fixture-secret&state=public"),
    );
    const params = new URLSearchParams(result.hash.slice(1));
    expect(params.get("access_token")).toBe("[redacted]");
    expect(params.get("state")).toBe("public");
    expect(result.hash).not.toContain("fixture-secret");
  });

  it.each([
    ["#access_token=fixture/secret&state=public", "public"],
    ["#access_token=fixture-secret&state=/finish", "/finish"],
  ])(
    "redacts bare OAuth parameters when a fragment value contains a slash: %s",
    (fragment, state) => {
      const result = new URL(redactNetworkUrl(`https://example.test/callback${fragment}`));
      const params = new URLSearchParams(result.hash.slice(1));

      expect(params.get("access_token")).toBe("[redacted]");
      expect(params.get("state")).toBe(state);
      expect(result.hash).not.toContain("fixture");
    },
  );

  beforeEach(() => {
    document.documentElement.innerHTML = "<head></head><body></body>";
  });

  it("redacts sensitive fields in long JSON before limiting the summary", () => {
    const summary = redactObservationSummary(
      JSON.stringify({ nested: { password: "LEAK-ME" }, padding: "x".repeat(2_100) }),
    );

    expect(summary).toContain('"password":"[redacted]"');
    expect(summary).not.toContain("LEAK-ME");
    expect(summary.length).toBeLessThanOrEqual(2_000);
  });

  it("redacts credential assignments in form-encoded and plain-text summaries", () => {
    const form = redactObservationSummary(
      "grant_type=refresh_token&access_token=FORM-SECRET&x-trace-id=trace-1",
    );
    const plain = redactObservationSummary(
      "api_key: TEXT-SECRET; authorization=Bearer HEADER-SECRET",
    );

    expect(form).toContain("access_token=[redacted]");
    expect(form).toContain("x-trace-id=trace-1");
    expect(form).not.toContain("FORM-SECRET");
    expect(plain).toContain("api_key: [redacted]");
    expect(plain).not.toContain("TEXT-SECRET");
    expect(plain).not.toContain("HEADER-SECRET");
  });

  it("combines redacted page requests with resource timing and supports filtering", async () => {
    const resource = {
      name: "https://cdn.example.test/app.js?token=resource-secret",
      entryType: "resource",
      startTime: 12,
      duration: 8,
      initiatorType: "script",
      transferSize: 120,
      responseStatus: 200,
    } as PerformanceResourceTiming;
    const getEntries = vi.spyOn(performance, "getEntriesByType").mockReturnValue([resource]);
    const observer = new NetworkObserver(performance, window, document);

    window.postMessage(
      {
        channel: PAGE_OBSERVER_CHANNEL,
        direction: "observation",
        sequence: 1,
        entry: {
          type: "fetch",
          phase: "response",
          method: "POST",
          url: "https://api.example.test/run?api_key=request-secret",
          status: 201,
          contentType: "application/json",
          summary: '{"token":"response-secret","result":"ok"}',
          timestamp: 100,
        },
      },
      "*",
    );
    await new Promise((resolve) => setTimeout(resolve, 0));

    const result = observer.snapshot({ type: "fetch", limit: 10 });

    expect(result).toEqual({
      entries: [
        expect.objectContaining({
          type: "fetch",
          method: "POST",
          status: 201,
          url: "https://api.example.test/run?api_key=%5Bredacted%5D",
          summary: '{"token":"[redacted]","result":"ok"}',
        }),
      ],
      total: 2,
      shown: 1,
    });
    expect(JSON.stringify(result)).not.toContain("request-secret");
    expect(JSON.stringify(result)).not.toContain("response-secret");

    observer.dispose();
    getEntries.mockRestore();
  });

  it("clears buffered page observations without returning stale entries", async () => {
    const getEntries = vi.spyOn(performance, "getEntriesByType").mockReturnValue([]);
    const observer = new NetworkObserver(performance, window, document);
    window.postMessage(
      {
        channel: PAGE_OBSERVER_CHANNEL,
        direction: "observation",
        sequence: 1,
        entry: {
          type: "xhr",
          phase: "request",
          method: "GET",
          url: "https://api.example.test/items",
          timestamp: 100,
        },
      },
      "*",
    );
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(observer.snapshot({ clear: true })).toEqual({ cleared: 1 });
    expect(observer.snapshot({ limit: 10 })).toEqual({ entries: [], total: 0, shown: 0 });

    observer.dispose();
    getEntries.mockRestore();
  });

  it("starts observing after document_start when the body is created later", async () => {
    document.body.remove();
    const getEntries = vi.spyOn(performance, "getEntriesByType").mockReturnValue([]);
    const observer = new NetworkObserver(performance, window, document);
    const body = document.createElement("body");
    document.documentElement.append(body);
    const article = document.createElement("article");
    article.textContent = "ready";
    body.append(article);

    await new Promise((resolve) => setTimeout(resolve, 350));
    expect(observer.snapshot({ type: "dom" }).entries).toEqual([
      expect.objectContaining({ type: "dom", summary: expect.stringContaining("新增 <article>") }),
    ]);

    observer.dispose();
    getEntries.mockRestore();
  });

  it("retains early MAIN-world requests until the isolated observer announces readiness", async () => {
    const getEntries = vi.spyOn(performance, "getEntriesByType").mockReturnValue([]);
    const original = window.fetch;
    Object.defineProperty(window, "fetch", {
      configurable: true,
      writable: true,
      value: vi.fn(async () => new Response("early response")),
    });
    const capture = installPageNetworkObserver(window);
    await window.fetch("/early-fixture?token=fixture-early-secret");
    await new Promise((resolve) => setTimeout(resolve, 20));
    const observer = new NetworkObserver(performance, window, document);
    try {
      await vi.waitFor(() => expect(observer.snapshot({ type: "fetch" }).entries).toHaveLength(2));
      expect(JSON.stringify(observer.snapshot({ type: "fetch" }))).toContain("early response");
      expect(JSON.stringify(observer.snapshot({ type: "fetch" }))).not.toContain(
        "fixture-early-secret",
      );
    } finally {
      observer.dispose();
      capture.dispose();
      Object.defineProperty(window, "fetch", {
        configurable: true,
        writable: true,
        value: original,
      });
      getEntries.mockRestore();
    }
  });

  it("observes page-world fetch without exposing request credentials", async () => {
    const getEntries = vi.spyOn(performance, "getEntriesByType").mockReturnValue([]);
    const originalFetch = window.fetch;
    const fetch = vi.fn(
      async () =>
        new Response('{"accessToken":"response-secret"}', {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    );
    Object.defineProperty(window, "fetch", { configurable: true, writable: true, value: fetch });
    const pageObserver = installPageNetworkObserver(window);
    const observer = new NetworkObserver(performance, window, document);

    await window.fetch("https://api.example.test/run?token=query-secret", {
      method: "POST",
      headers: { authorization: "Bearer header-secret", "x-trace-id": "trace-123" },
      body: '{"password":"body-secret"}',
    });
    await new Promise((resolve) => setTimeout(resolve, 0));

    await vi.waitFor(() =>
      expect(observer.snapshot({ type: "fetch", limit: 10 }).entries).toHaveLength(2),
    );
    const result = observer.snapshot({ type: "fetch", limit: 10 });
    expect(result.entries).toEqual([
      expect.objectContaining({
        phase: "request",
        url: "https://api.example.test/run?token=%5Bredacted%5D",
        note: "request method, headers, body unavailable",
      }),
      expect.objectContaining({
        phase: "response",
        status: 200,
        summary: '{"accessToken":"[redacted]"}',
      }),
    ]);
    expect(JSON.stringify(result)).not.toMatch(
      /query-secret|header-secret|body-secret|response-secret/,
    );

    observer.dispose();
    pageObserver.dispose();
    Object.defineProperty(window, "fetch", {
      configurable: true,
      writable: true,
      value: originalFetch,
    });
    getEntries.mockRestore();
  });

  it("observes XHR request and response metadata with redacted bodies", async () => {
    class FakeXMLHttpRequest extends window.EventTarget {
      status = 202;
      responseText = '{"token":"xhr-response-secret"}';
      requestHeaders: Record<string, string> = {};

      open(_method: string, _url: string): void {}
      setRequestHeader(name: string, value: string): void {
        this.requestHeaders[name] = value;
      }
      getResponseHeader(name: string): string | null {
        return name.toLowerCase() === "content-type" ? "application/json" : null;
      }
      send(_body?: Document | XMLHttpRequestBodyInit | null): void {
        this.dispatchEvent(new window.Event("load"));
      }
    }
    const getEntries = vi.spyOn(performance, "getEntriesByType").mockReturnValue([]);
    const originalXhr = window.XMLHttpRequest;
    Object.defineProperty(window, "XMLHttpRequest", {
      configurable: true,
      writable: true,
      value: FakeXMLHttpRequest,
    });
    const pageObserver = installPageNetworkObserver(window);
    const observer = new NetworkObserver(performance, window, document);
    try {
      const xhr = new window.XMLHttpRequest();
      xhr.open("POST", "https://api.example.test/items?auth=xhr-query-secret");
      xhr.setRequestHeader("authorization", "Bearer xhr-header-secret");
      xhr.setRequestHeader("x-trace-id", "xhr-trace-123");
      xhr.send('{"password":"xhr-body-secret"}');
      await new Promise((resolve) => setTimeout(resolve, 0));

      await vi.waitFor(() =>
        expect(observer.snapshot({ type: "xhr", limit: 10 }).entries).toHaveLength(2),
      );
      const result = observer.snapshot({ type: "xhr", limit: 10 });
      expect(result.entries).toEqual([
        expect.objectContaining({
          phase: "request",
          method: "POST",
          headers: { authorization: "[redacted]", "x-trace-id": "xhr-trace-123" },
          summary: '{"password":"[redacted]"}',
        }),
        expect.objectContaining({
          phase: "response",
          status: 202,
          summary: '{"token":"[redacted]"}',
        }),
      ]);
      expect(JSON.stringify(result)).not.toMatch(
        /xhr-query-secret|xhr-header-secret|xhr-body-secret|xhr-response-secret/,
      );
    } finally {
      observer.dispose();
      pageObserver.dispose();
      Object.defineProperty(window, "XMLHttpRequest", {
        configurable: true,
        writable: true,
        value: originalXhr,
      });
      getEntries.mockRestore();
    }
  });

  it("observes WebSocket and EventSource lifecycle messages with redaction", async () => {
    class FakeWebSocket extends window.EventTarget {
      constructor(readonly url: string) {
        super();
      }
      send(_data: string | ArrayBufferLike | Blob | ArrayBufferView): void {}
      close(): void {
        this.dispatchEvent(new window.Event("close"));
      }
    }
    class FakeEventSource extends window.EventTarget {
      constructor(readonly url: string) {
        super();
      }
      close(): void {}
    }
    const getEntries = vi.spyOn(performance, "getEntriesByType").mockReturnValue([]);
    const originalWebSocket = window.WebSocket;
    const originalEventSource = window.EventSource;
    Object.defineProperty(window, "WebSocket", {
      configurable: true,
      writable: true,
      value: FakeWebSocket,
    });
    Object.defineProperty(window, "EventSource", {
      configurable: true,
      writable: true,
      value: FakeEventSource,
    });
    const pageObserver = installPageNetworkObserver(window);
    const observer = new NetworkObserver(performance, window, document);
    try {
      const socket = new window.WebSocket("wss://stream.example.test/ws?token=socket-secret");
      socket.dispatchEvent(new window.Event("open"));
      socket.send('{"apiKey":"socket-out-secret"}');
      socket.dispatchEvent(
        new window.MessageEvent("message", { data: '{"token":"socket-in-secret"}' }),
      );
      socket.close();
      const source = new window.EventSource("https://stream.example.test/sse?token=sse-secret");
      source.dispatchEvent(new window.Event("open"));
      source.dispatchEvent(
        new window.MessageEvent("message", { data: '{"token":"sse-message-secret"}' }),
      );
      await new Promise((resolve) => setTimeout(resolve, 0));

      await vi.waitFor(() =>
        expect(observer.snapshot({ type: "ws", limit: 10 }).entries).toHaveLength(4),
      );
      await vi.waitFor(() =>
        expect(observer.snapshot({ type: "sse", limit: 10 }).entries).toHaveLength(2),
      );
      const socketResult = observer.snapshot({ type: "ws", limit: 10 });
      const sourceResult = observer.snapshot({ type: "sse", limit: 10 });
      expect(socketResult.entries.map((entry) => "phase" in entry && entry.phase)).toEqual([
        "open",
        "message",
        "message",
        "close",
      ]);
      expect(sourceResult.entries.map((entry) => "phase" in entry && entry.phase)).toEqual([
        "open",
        "message",
      ]);
      expect(JSON.stringify([socketResult, sourceResult])).not.toMatch(
        /socket-secret|socket-out-secret|socket-in-secret|sse-secret|sse-message-secret/,
      );
    } finally {
      observer.dispose();
      pageObserver.dispose();
      Object.defineProperty(window, "WebSocket", {
        configurable: true,
        writable: true,
        value: originalWebSocket,
      });
      Object.defineProperty(window, "EventSource", {
        configurable: true,
        writable: true,
        value: originalEventSource,
      });
      getEntries.mockRestore();
    }
  });
});
