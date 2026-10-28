import { createId, RpcRequestSchema } from "@web-assist/contracts";
import { describe, expect, it, vi } from "vitest";
import {
  assertPageConsoleCommandAck,
  createPageConsoleCaptureRoute,
  executePageConsoleCommand,
} from "./console-capture";

const entry = { sequence: 1, level: "warn", text: "page warning", timestamp: 123 };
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
  const replace = vi.fn();
  const capture = createPageConsoleCaptureRoute({
    extensionId: "extension-id",
    getDocument: () => binding,
    record,
    replace,
    ready,
  });
  const route = (
    message: unknown,
    sender: Parameters<typeof capture>[1],
    physicalDocumentId = "chrome-document-1",
  ) => capture(message, sender, physicalDocumentId);
  return { route, record, replace, ready };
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

  it("accepts a bounded complete snapshot only from the current document", () => {
    const { route, replace, record } = createRoute();
    const snapshot = { sequence: 1, entries: [entry] };
    const sender = {
      id: "extension-id",
      documentId: "chrome-document-1",
      frameId: 0,
      tab: { id: 9 },
    };
    expect(
      route(request({ documentId: "document-1", snapshot }, "console.capture.snapshot"), sender),
    ).toMatchObject({ ok: true, value: { accepted: 1 } });
    expect(replace).toHaveBeenCalledWith(9, snapshot);
    expect(record).not.toHaveBeenCalled();
    replace.mockClear();
    expect(
      route(request({ documentId: "document-1", snapshot }, "console.capture.snapshot"), {
        ...sender,
        documentId: "old-document",
      }),
    ).toMatchObject({ ok: false });
    expect(replace).not.toHaveBeenCalled();
  });

  it.each([
    { sequence: 1, entries: [{ ...entry, sequence: 2 }] },
    { sequence: 2, entries: [{ ...entry, sequence: 2 }, entry] },
    { sequence: 1, entries: [entry, entry] },
    {
      sequence: 501,
      entries: Array.from({ length: 501 }, (_, index) => ({ ...entry, sequence: index + 1 })),
    },
  ])("rejects invalid console history snapshot sequences or bounds", (snapshot) => {
    const { route, replace } = createRoute();
    expect(
      route(request({ documentId: "document-1", snapshot }, "console.capture.snapshot"), {
        id: "extension-id",
        documentId: "chrome-document-1",
        frameId: 0,
        tab: { id: 9 },
      }),
    ).toMatchObject({ ok: false });
    expect(replace).not.toHaveBeenCalled();
  });

  it("rejects a late batch when the physical Chrome document already differs from the registry", () => {
    const { route, record } = createRoute();
    expect(
      route(
        request({ documentId: "document-1", entries: [entry] }),
        { id: "extension-id", documentId: "chrome-document-1", frameId: 0, tab: { id: 9 } },
        "new-chrome-document",
      ),
    ).toMatchObject({ ok: false, error: { code: "STALE_TARGET" } });
    expect(record).not.toHaveBeenCalled();
  });

  it.each(["clear", "flush"] as const)(
    "rejects an old-document %s acknowledgement after navigation",
    async (command) => {
      const response = Promise.withResolvers<unknown>();
      let current = { ...binding };
      const clear = vi.fn();
      const sent = Promise.withResolvers<void>();
      const result = executePageConsoleCommand(9, command, {
        getDocument: () => current,
        isCurrentDocument: async () => true,
        clear,
        send: () => {
          sent.resolve();
          return response.promise;
        },
      });
      await sent.promise;
      current = { ...binding, documentId: "new-document", chromeDocumentId: "new-chrome-document" };
      response.resolve({ cleared: true, flushed: true, sequence: 500 });
      await expect(result).rejects.toMatchObject({ code: "STALE_TARGET" });
      expect(clear.mock.calls).toEqual(command === "clear" ? [[9]] : []);
    },
  );

  it("commits a current-document clear acknowledgement using its sequence barrier", async () => {
    const clear = vi.fn();
    await executePageConsoleCommand(9, "clear", {
      getDocument: () => binding,
      isCurrentDocument: async () => true,
      clear,
      send: async () => ({ cleared: true, sequence: 4 }),
    });
    expect(clear.mock.calls).toEqual([[9], [9, 4]]);
  });

  it("rejects a changed physical document before clearing even when the registry is stale", async () => {
    const clear = vi.fn();
    const send = vi.fn();
    await expect(
      executePageConsoleCommand(9, "clear", {
        getDocument: () => binding,
        isCurrentDocument: async () => false,
        clear,
        send,
      }),
    ).rejects.toMatchObject({ code: "STALE_TARGET" });
    expect(clear).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it("acknowledges the registered bridge without claiming console methods are wrapped", () => {
    const { route, ready, record } = createRoute();
    const response = route(request({ documentId: "document-1" }, "console.capture.ready"), {
      id: "extension-id",
      documentId: "chrome-document-1",
      frameId: 0,
      tab: { id: 9 },
    });

    expect(response).toMatchObject({ ok: true, value: { ready: true } });
    expect(ready).not.toHaveBeenCalled();
    expect(record).not.toHaveBeenCalled();
  });

  it("supports file pages when Chrome grants file access", () => {
    const { ready } = createRoute();
    const route = createPageConsoleCaptureRoute({
      extensionId: "extension-id",
      getDocument: () => ({ ...binding, url: "file:///tmp/fixture.html" }),
      record: vi.fn(),
      replace: vi.fn(),
      ready,
    });
    const response = route(
      request({ documentId: "document-1" }, "console.capture.ready"),
      {
        id: "extension-id",
        documentId: "chrome-document-1",
        frameId: 0,
        tab: { id: 9 },
      },
      "chrome-document-1",
    );

    expect(response).toMatchObject({ ok: true, value: { ready: true } });
    expect(ready).not.toHaveBeenCalled();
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
