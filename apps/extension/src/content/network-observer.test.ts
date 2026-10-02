import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  installPageNetworkObserver,
  NetworkObserver,
  PAGE_OBSERVER_CHANNEL,
  redactObservationSummary,
} from "./network-observer";

describe("NetworkObserver", () => {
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

  it("observes page-world fetch without exposing request credentials", async () => {
    const getEntries = vi.spyOn(performance, "getEntriesByType").mockReturnValue([]);
    const originalFetch = window.fetch;
    const fetch = vi.fn(async () => ({
      status: 200,
      headers: new Headers({ "content-type": "application/json", "content-length": "30" }),
      clone: () => ({ text: async () => '{"accessToken":"response-secret"}' }),
    }));
    Object.defineProperty(window, "fetch", { configurable: true, writable: true, value: fetch });
    const pageObserver = installPageNetworkObserver(window);
    const observer = new NetworkObserver(performance, window, document);

    await window.fetch("https://api.example.test/run?token=query-secret", {
      method: "POST",
      headers: { authorization: "Bearer header-secret", "x-trace-id": "trace-123" },
      body: '{"password":"body-secret"}',
    });
    await new Promise((resolve) => setTimeout(resolve, 0));

    const result = observer.snapshot({ type: "fetch", limit: 10 });
    expect(result.entries).toEqual([
      expect.objectContaining({
        phase: "request",
        method: "POST",
        url: "https://api.example.test/run?token=%5Bredacted%5D",
        headers: { authorization: "[redacted]", "x-trace-id": "trace-123" },
        summary: '{"password":"[redacted]"}',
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
