import { createId, RpcRequestSchema } from "@web-assist/contracts";
import { describe, expect, it, vi } from "vitest";
import { assertPageConsoleCommandAck, createPageConsoleCaptureRoute } from "./console-capture";

const entry = { level: "warn", text: "page warning", timestamp: 123 };
const binding = {
  documentId: "document-1",
  chromeDocumentId: "chrome-document-1",
  url: "https://example.test/page?token=secret#section",
};

function request(params: unknown, method = "console.capture") {
  return RpcRequestSchema.parse({
    version: 1,
    id: createId("request"),
    method,
    params,
  });
}

function createRoute() {
  const record = vi.fn();
  const ready = vi.fn();
  const route = createPageConsoleCaptureRoute({
    extensionId: "extension-id",
    getDocument: () => binding,
    record,
    ready,
  });
  return { route, record, ready };
}

describe("page console capture RPC", () => {
  it.each([
    [{ cleared: true }, "clear"],
    [{ flushed: true }, "flush"],
  ] as const)("accepts a successful %s command acknowledgement", (response, command) => {
    expect(() => assertPageConsoleCommandAck(response, command)).not.toThrow();
  });

  it.each([
    [{ cleared: false }, "clear"],
    [{ flushed: false }, "flush"],
    [undefined, "flush"],
  ] as const)("rejects an unsuccessful %s command acknowledgement", (response, command) => {
    expect(() => assertPageConsoleCommandAck(response, command)).toThrow("屏障未确认");
  });

  it("accepts bounded batches only from the registered top-level document", () => {
    const { route, record } = createRoute();
    const message = request({ documentId: "document-1", entries: [entry] });
    const response = route(message, {
      id: "extension-id",
      documentId: "chrome-document-1",
      frameId: 0,
      tab: { id: 9 },
    });

    expect(response).toMatchObject({ ok: true, value: { accepted: 1 } });
    expect(record).toHaveBeenCalledWith(9, [entry]);
  });

  it("marks continuous capture ready only for the registered document", () => {
    const { route, ready, record } = createRoute();
    const response = route(request({ documentId: "document-1" }, "console.capture.ready"), {
      id: "extension-id",
      documentId: "chrome-document-1",
      frameId: 0,
      tab: { id: 9 },
    });

    expect(response).toMatchObject({ ok: true, value: { ready: true } });
    expect(ready).toHaveBeenCalledWith(9);
    expect(record).not.toHaveBeenCalled();
  });

  it("supports file pages when Chrome grants file access", () => {
    const { ready } = createRoute();
    const route = createPageConsoleCaptureRoute({
      extensionId: "extension-id",
      getDocument: () => ({ ...binding, url: "file:///tmp/fixture.html" }),
      record: vi.fn(),
      ready,
    });
    const response = route(request({ documentId: "document-1" }, "console.capture.ready"), {
      id: "extension-id",
      documentId: "chrome-document-1",
      frameId: 0,
      tab: { id: 9 },
    });

    expect(response).toMatchObject({ ok: true, value: { ready: true } });
    expect(ready).toHaveBeenCalledWith(9);
  });

  it.each([
    [
      "subframe",
      { id: "extension-id", documentId: "chrome-document-1", frameId: 2, tab: { id: 9 } },
    ],
    [
      "stale Chrome document",
      { id: "extension-id", documentId: "old-document", frameId: 0, tab: { id: 9 } },
    ],
    [
      "non-extension sender",
      { id: "hostile-id", documentId: "chrome-document-1", frameId: 0, tab: { id: 9 } },
    ],
  ])("rejects %s", (_label, sender) => {
    const { route, record } = createRoute();
    const response = route(request({ documentId: "document-1", entries: [entry] }), sender);
    expect(response).toMatchObject({ ok: false });
    expect(record).not.toHaveBeenCalled();
  });

  it("rejects malformed and oversized batches", () => {
    const { route, record } = createRoute();
    const oversized = Array.from({ length: 21 }, () => entry);
    const response = route(request({ documentId: "document-1", entries: oversized }), {
      id: "extension-id",
      documentId: "chrome-document-1",
      frameId: 0,
      tab: { id: 9 },
    });
    expect(response).toMatchObject({ ok: false });
    expect(record).not.toHaveBeenCalled();
  });
});
