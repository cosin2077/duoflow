import { describe, expect, it, vi } from "vitest";

import type { CdpLease, CdpLeaseEventListener } from "../page-control/cdp/controller";
import { PageSourceCollector } from "./collector";

function sourceResponses(method: string, params?: Record<string, unknown>) {
  if (method === "Page.getResourceTree") {
    return {
      frameTree: {
        frame: { id: "frame-1", url: "https://example.test/" },
        resources: [
          { url: "https://example.test/app.js", type: "Script", mimeType: "text/javascript" },
          { url: "https://example.test/site.css", type: "Stylesheet", mimeType: "text/css" },
        ],
      },
    };
  }
  if (method === "Page.getResourceContent") {
    return {
      content: String(params?.url).endsWith(".css")
        ? "body { color: red; }"
        : "window.fixture = true;",
      base64Encoded: false,
    };
  }
  if (method === "Debugger.getScriptSource")
    return { scriptSource: "window.debuggerSource = true;" };
  if (method === "CSS.getStyleSheetText") return { text: ".fixture { color: blue; }" };
  if (method === "Network.getResponseBody") throw new Error("No resource with given identifier");
  return {};
}

describe("PageSourceCollector", () => {
  it("captures child target scripts through their own CDP session", async () => {
    let listener: CdpLeaseEventListener | undefined;
    const send = vi.fn(async (method: string, params?: Record<string, unknown>) => {
      if (method === "Debugger.enable") {
        listener?.("Target.attachedToTarget", {
          sessionId: "child-session",
          targetInfo: { targetId: "child-target", type: "iframe", url: "https://frame.test/" },
        });
        listener?.("Debugger.scriptParsed", { scriptId: "1", url: "https://example.test/main.js" });
        listener?.(
          "Debugger.scriptParsed",
          { scriptId: "1", url: "https://frame.test/child.js" },
          {
            tabId: 16,
            sessionId: "child-session",
          },
        );
      }
      if (method === "Page.getResourceTree") return {};
      return sourceResponses(method, params);
    });
    const store = vi.fn(async (input) => ({ ...input, id: crypto.randomUUID() }));
    const collector = new PageSourceCollector({
      cdp: {
        acquire: async () => ({
          send,
          sendToTarget: vi.fn(),
          release: vi.fn(),
          subscribe: (callback) => {
            listener = callback;
            return () => {
              listener = undefined;
            };
          },
        }),
      },
      getTab: async () => ({ url: "https://example.test/" }),
      captureDom: async () => "<html></html>",
      store,
    });
    await collector.capture({ tabId: 16, documentId: "document-child-target" });
    expect(store).toHaveBeenCalledWith(
      expect.objectContaining({
        url: "https://example.test/main.js",
        text: "window.debuggerSource = true;",
      }),
      undefined,
    );
    expect(store).not.toHaveBeenCalledWith(
      expect.objectContaining({
        url: "https://frame.test/child.js",
        text: expect.any(String),
      }),
      undefined,
    );
    expect(store).toHaveBeenCalledWith(
      expect.objectContaining({
        url: "https://frame.test/child.js",
        unavailableReason: "capture_failed",
      }),
      undefined,
    );
  });

  it("stores child target source from the matching session", async () => {
    let listener: CdpLeaseEventListener | undefined;
    const send = vi.fn(async (method: string, params?: Record<string, unknown>) => {
      if (method === "Debugger.enable") {
        listener?.("Target.attachedToTarget", {
          sessionId: "child-session",
          targetInfo: { targetId: "child-target", type: "iframe", url: "https://frame.test/" },
        });
      }
      if (method === "Page.getResourceTree") return {};
      return sourceResponses(method, params);
    });
    const sendToTarget = vi.fn(async (targetId: string, method: string) => {
      if (method === "Debugger.enable") {
        listener?.(
          "Debugger.scriptParsed",
          { scriptId: "child-script", url: "https://frame.test/child.js" },
          { tabId: 17, sessionId: "child-session" },
        );
        return {};
      }
      if (method === "Debugger.getScriptSource" && targetId === "child-target") {
        return { scriptSource: "window.childFixture = true;" };
      }
      return {};
    });
    const store = vi.fn(async (input) => ({ ...input, id: crypto.randomUUID() }));
    const collector = new PageSourceCollector({
      cdp: {
        acquire: async () => ({
          send,
          sendToTarget,
          release: vi.fn(),
          subscribe: (callback) => {
            listener = callback;
            return () => {
              listener = undefined;
            };
          },
        }),
      },
      getTab: async () => ({ url: "https://example.test/" }),
      captureDom: async () => "<html></html>",
      store,
    });
    await collector.capture({ tabId: 17, documentId: "document-child-session" });
    expect(store).toHaveBeenCalledWith(
      expect.objectContaining({
        url: "https://frame.test/child.js",
        text: "window.childFixture = true;",
      }),
      undefined,
    );
  });

  it("releases a lease that arrives after cancellation while attaching", async () => {
    let finishAttach!: (lease: CdpLease) => void;
    const attached = new Promise<CdpLease>((resolve) => {
      finishAttach = resolve;
    });
    const acquire = vi.fn(() => attached);
    const release = vi.fn();
    const send = vi.fn();
    const store = vi.fn(async (input) => ({ ...input, id: crypto.randomUUID() }));
    const collector = new PageSourceCollector({
      cdp: { acquire },
      getTab: async () => ({ url: "https://example.test/" }),
      captureDom: async () => "<html></html>",
      store,
    });
    const controller = new AbortController();
    const capture = collector.capture({
      tabId: 15,
      documentId: "document-cancelled-attach",
      signal: controller.signal,
    });
    const reason = new Error("Capture cancelled while attaching");
    const rejected = expect(capture).rejects.toBe(reason);
    await vi.waitFor(() => expect(acquire).toHaveBeenCalledOnce());
    controller.abort(reason);
    await rejected;

    finishAttach({ send, sendToTarget: vi.fn(), subscribe: vi.fn(), release });
    await vi.waitFor(() => expect(release).toHaveBeenCalledOnce());
    expect(send).not.toHaveBeenCalled();
    expect(store).toHaveBeenCalledOnce();
  });

  it("collects DOM, Page, Debugger, CSS and unavailable Network resources and always releases", async () => {
    let eventListener: ((method: string, params: unknown) => void) | undefined;
    const release = vi.fn();
    const send = vi.fn(async (method: string, params?: Record<string, unknown>) => {
      if (method === "Debugger.enable")
        eventListener?.("Debugger.scriptParsed", {
          scriptId: "script-1",
          url: "https://example.test/debug.js",
        });
      if (method === "CSS.enable")
        eventListener?.("CSS.styleSheetAdded", {
          header: { styleSheetId: "style-1", sourceURL: "https://example.test/debug.css" },
        });
      if (method === "Network.enable")
        eventListener?.("Network.responseReceived", {
          requestId: "request-1",
          response: { url: "https://example.test/api", mimeType: "application/json" },
        });
      return sourceResponses(method, params);
    });
    const stored: Array<Record<string, unknown>> = [];
    const collector = new PageSourceCollector({
      cdp: {
        acquire: vi.fn(async () => ({
          send,
          sendToTarget: vi.fn(),
          subscribe(listener: typeof eventListener) {
            eventListener = listener;
            return () => {
              eventListener = undefined;
            };
          },
          release,
        })),
      },
      getTab: vi.fn(async () => ({ url: "https://example.test/" })),
      captureDom: vi.fn(async () => "<html><body><input type=password value=secret></body></html>"),
      store: vi.fn(async (input) => {
        stored.push(input);
        return { ...input, id: `source-${stored.length}` };
      }),
    });

    const resources = await collector.capture({ tabId: 8, documentId: "document-1" });

    expect(resources.map(({ kind }) => kind)).toEqual(
      expect.arrayContaining(["dom", "script", "stylesheet", "response"]),
    );
    expect(stored.find(({ kind }) => kind === "dom")?.text).not.toContain("secret");
    expect(stored.find(({ source }) => source === "network")).toMatchObject({
      unavailableReason: "response_body_evicted",
    });
    expect(send.mock.calls.slice(0, 5).map(([method]) => method)).toEqual([
      "Debugger.enable",
      "DOM.enable",
      "CSS.enable",
      "Network.enable",
      "Page.getResourceTree",
    ]);
    expect(release).toHaveBeenCalledOnce();
  });

  it("rejects protected targets before attaching", async () => {
    const acquire = vi.fn();
    const collector = new PageSourceCollector({
      cdp: { acquire },
      getTab: vi.fn(async () => ({ url: "chrome://extensions/" })),
      captureDom: vi.fn(),
      store: vi.fn(),
    });

    await expect(collector.capture({ tabId: 9, documentId: "document-2" })).rejects.toMatchObject({
      code: "PROTECTED_TARGET",
    });
    expect(acquire).not.toHaveBeenCalled();
  });

  it("does not persist capture results after its run is aborted", async () => {
    const controller = new AbortController();
    controller.abort(new DOMException("stopped", "AbortError"));
    const store = vi.fn();
    const acquire = vi.fn();
    const collector = new PageSourceCollector({
      cdp: { acquire },
      getTab: vi.fn(async () => ({ url: "https://example.test/" })),
      captureDom: vi.fn(async () => "<html>late</html>"),
      store,
    });

    await expect(
      collector.capture({
        tabId: 10,
        documentId: "document-aborted",
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(store).not.toHaveBeenCalled();
    expect(acquire).not.toHaveBeenCalled();
  });

  it("caps one capture at 200 stored resources", async () => {
    const resources = Array.from({ length: 250 }, (_, index) => ({
      url: `https://example.test/${index}.js`,
      type: "Script",
      mimeType: "text/javascript",
    }));
    const store = vi.fn(async (input) => ({ ...input, id: crypto.randomUUID() }));
    const collector = new PageSourceCollector({
      cdp: {
        acquire: vi.fn(async () => ({
          send: vi.fn(async (method: string) =>
            method === "Page.getResourceTree"
              ? { frameTree: { frame: { id: "frame-1" }, resources } }
              : method === "Page.getResourceContent"
                ? { content: "small", base64Encoded: false }
                : {},
          ),
          sendToTarget: vi.fn(),
          subscribe: () => () => undefined,
          release: vi.fn(),
        })),
      },
      getTab: vi.fn(async () => ({ url: "https://example.test/" })),
      captureDom: vi.fn(async () => "<html></html>"),
      store,
    });

    const captured = await collector.capture({ tabId: 11, documentId: "document-bounded" });

    expect(captured).toHaveLength(200);
    expect(store).toHaveBeenCalledTimes(200);
  });

  it("aborts a pending CDP body read without waiting for the command to finish", async () => {
    let finishBody: (value: unknown) => void = () => undefined;
    const body = new Promise<unknown>((resolve) => {
      finishBody = resolve;
    });
    const release = vi.fn();
    const store = vi.fn(async (input) => ({ ...input, id: crypto.randomUUID() }));
    const collector = new PageSourceCollector({
      cdp: {
        acquire: vi.fn(async () => ({
          send: vi.fn(async (method: string) => {
            if (method === "Page.getResourceTree") {
              return {
                frameTree: {
                  frame: { id: "frame-1" },
                  resources: [
                    {
                      url: "https://example.test/slow.js",
                      type: "Script",
                      mimeType: "text/javascript",
                    },
                  ],
                },
              };
            }
            if (method === "Page.getResourceContent") return body;
            return {};
          }),
          sendToTarget: vi.fn(),
          subscribe: () => () => undefined,
          release,
        })),
      },
      getTab: vi.fn(async () => ({ url: "https://example.test/" })),
      captureDom: vi.fn(async () => "<html></html>"),
      store,
    });
    const controller = new AbortController();
    const capture = collector.capture({
      tabId: 12,
      documentId: "document-aborted-cdp",
      signal: controller.signal,
    });
    await vi.waitFor(() => expect(store).toHaveBeenCalledOnce());
    controller.abort(new DOMException("revoked", "AbortError"));

    const outcome = await Promise.race([
      capture.then(
        () => "resolved",
        (error: unknown) => (error instanceof DOMException ? error.name : "rejected"),
      ),
      new Promise<string>((resolve) => setTimeout(() => resolve("pending"), 50)),
    ]);
    expect(outcome).toBe("AbortError");
    expect(release).toHaveBeenCalledOnce();

    finishBody({ content: "window.late = true;", base64Encoded: false });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(store).toHaveBeenCalledOnce();
  });

  it("rejects oversized base64 resources before decoding them", async () => {
    const atob = vi.spyOn(globalThis, "atob");
    const store = vi.fn(async (input) => ({ ...input, id: crypto.randomUUID() }));
    const collector = new PageSourceCollector({
      cdp: {
        acquire: vi.fn(async () => ({
          send: vi.fn(async (method: string) => {
            if (method === "Page.getResourceTree") {
              return {
                frameTree: {
                  frame: { id: "frame-1" },
                  resources: [
                    {
                      url: "https://example.test/large.js",
                      type: "Script",
                      mimeType: "text/javascript",
                    },
                  ],
                },
              };
            }
            if (method === "Page.getResourceContent") {
              return { content: "A".repeat(1_500_000), base64Encoded: true };
            }
            return {};
          }),
          sendToTarget: vi.fn(),
          subscribe: () => () => undefined,
          release: vi.fn(),
        })),
      },
      getTab: vi.fn(async () => ({ url: "https://example.test/" })),
      captureDom: vi.fn(async () => "<html></html>"),
      store,
    });

    await collector.capture({ tabId: 13, documentId: "document-large" });

    expect(atob).not.toHaveBeenCalled();
    expect(store).toHaveBeenCalledWith(
      expect.objectContaining({
        url: "https://example.test/large.js",
        unavailableReason: "resource_too_large",
      }),
      undefined,
    );
    atob.mockRestore();
  });

  it("records an oversized DOM as unavailable and continues the capture", async () => {
    const store = vi.fn(async (input) => ({ ...input, id: crypto.randomUUID() }));
    const collector = new PageSourceCollector({
      cdp: {
        acquire: vi.fn(async () => ({
          send: vi.fn(async (method: string) =>
            method === "Page.getResourceTree"
              ? { frameTree: { frame: { id: "frame-1" }, resources: [] } }
              : {},
          ),
          sendToTarget: vi.fn(),
          subscribe: () => () => undefined,
          release: vi.fn(),
        })),
      },
      getTab: vi.fn(async () => ({ url: "https://example.test/" })),
      captureDom: vi.fn(async () => `<html>${"x".repeat(1_100_000)}</html>`),
      store,
    });

    await expect(
      collector.capture({ tabId: 14, documentId: "document-large-dom" }),
    ).resolves.toHaveLength(1);
    expect(store).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "dom", unavailableReason: "resource_too_large" }),
      undefined,
    );
  });
});
