import { afterEach, describe, expect, it, vi } from "vitest";
import {
  installPageConsoleCaptureBridge,
  PAGE_CONSOLE_ACK_TIMEOUT_MS,
} from "../features/page-control/cdp/console-capture";
import { installPageConsoleCapture } from "./page-console-capture";
import { PAGE_CONSOLE_CLEAR_CHANNEL } from "./page-console-channel";

function createPageWindow(
  options: {
    delayClearAck?: boolean;
    dropAck?: "cleared" | "flushed";
    afterClearRequest?: () => void;
  } = {},
): Parameters<typeof installPageConsoleCapture>[0] {
  const events = new EventTarget();
  const page = Object.assign(events, {
    location: { href: "https://example.test/page" },
    console: {
      log: vi.fn(),
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
      debug: vi.fn(),
    },
    postMessage(message: unknown) {
      const dispatch = () =>
        events.dispatchEvent(
          new MessageEvent("message", {
            data: message,
            source: page as unknown as MessageEventSource,
          }),
        );
      if (
        options.dropAck !== undefined &&
        typeof message === "object" &&
        message !== null &&
        "direction" in message &&
        message.direction === options.dropAck
      ) {
        return;
      }
      if (
        options.delayClearAck &&
        typeof message === "object" &&
        message !== null &&
        "direction" in message &&
        message.direction === "cleared"
      ) {
        setTimeout(dispatch, 20);
      } else {
        dispatch();
        if (
          typeof message === "object" &&
          message !== null &&
          "channel" in message &&
          message.channel === PAGE_CONSOLE_CLEAR_CHANNEL &&
          "direction" in message &&
          message.direction === "clear"
        ) {
          options.afterClearRequest?.();
        }
      }
    },
    setTimeout,
    clearTimeout,
  });
  return page as unknown as Parameters<typeof installPageConsoleCapture>[0];
}

describe("page console capture", () => {
  afterEach(() => vi.useRealTimers());

  it("leaves every native console method untouched by default", () => {
    const page = createPageWindow();
    const originals = { ...page.console };
    const dispose = installPageConsoleCapture(page);
    for (const level of ["log", "info", "warn", "error", "debug"] as const) {
      expect(page.console[level]).toBe(originals[level]);
    }
    dispose();
  });

  it("keeps disabled-capture flush and clear barriers usable without wrapping the page", async () => {
    vi.useFakeTimers();
    const page = createPageWindow();
    const originalWarn = page.console.warn;
    const dispose = installPageConsoleCapture(page);
    const bridge = installPageConsoleCaptureBridge(
      page,
      "document-1",
      async () => undefined,
      async () => undefined,
    );
    try {
      await vi.advanceTimersByTimeAsync(0);
      page.console.warn("site warning");
      expect(await bridge.flush()).toEqual({ sequence: 0, entries: [] });
      await bridge.clearPending();
      expect((await bridge.flush()).entries).toEqual([]);
      expect(page.console.warn).toBe(originalWarn);
    } finally {
      bridge.dispose();
      dispose();
    }
  });

  it("captures from document start, preserves page console calls, and filters extension diagnostics", async () => {
    vi.useFakeTimers();
    const page = createPageWindow();
    const batches: unknown[][] = [];
    const send = vi.fn(async (entries: unknown[]) => {
      batches.push(entries);
    });
    const onMainWorldReady = vi.fn(async () => undefined);
    const disposePage = installPageConsoleCapture(page, { enabled: true });
    page.console.log("before bridge", { ok: true });
    page.console.warn("%c[duoflow] internal diagnostic");
    page.console.error("page failure", { code: 7 });
    const bridge = installPageConsoleCaptureBridge(
      page,
      "document-1",
      async () => undefined,
      send,
      onMainWorldReady,
    );
    await Promise.resolve();

    await vi.advanceTimersByTimeAsync(200);
    await vi.advanceTimersByTimeAsync(0);

    expect(page.console.log).toBeDefined();
    expect(send).toHaveBeenCalledTimes(1);
    expect(onMainWorldReady).toHaveBeenCalledOnce();
    expect(batches[0]).toEqual([
      {
        sequence: 1,
        level: "log",
        text: 'before bridge {"ok":true}',
        timestamp: expect.any(Number),
      },
      {
        sequence: 2,
        level: "error",
        text: 'page failure {"code":7}',
        timestamp: expect.any(Number),
      },
    ]);

    bridge.dispose();
    disposePage();
    expect(page.console.log).toBeDefined();
  });

  it("retains a complete page-owned snapshot after batches have already been delivered", async () => {
    vi.useFakeTimers();
    const page = createPageWindow();
    const dispose = installPageConsoleCapture(page, { enabled: true });
    const send = vi.fn(async () => undefined);
    const bridge = installPageConsoleCaptureBridge(
      page,
      "snapshot-document",
      async () => undefined,
      send,
    );
    await Promise.resolve();
    page.console.log("before worker stops");
    await vi.advanceTimersByTimeAsync(200);
    const snapshot = await bridge.flush();
    expect(send).toHaveBeenCalledOnce();
    expect(snapshot).toMatchObject({
      sequence: 1,
      entries: [{ sequence: 1, text: "before worker stops" }],
    });
    expect((await bridge.flush()).entries).toEqual(snapshot.entries);
    const cleared = await bridge.clearPending();
    expect(cleared).toBeGreaterThan(snapshot.sequence);
    expect((await bridge.flush()).entries).toEqual([]);
    page.console.warn("after clear");
    expect((await bridge.flush()).entries).toMatchObject([
      { sequence: cleared + 1, text: "after clear" },
    ]);
    bridge.dispose();
    dispose();
  });

  it("preserves page text whose diagnostic-like prefix occurs after an empty first argument", async () => {
    vi.useFakeTimers();
    const page = createPageWindow();
    const dispose = installPageConsoleCapture(page, { enabled: true });
    const delivered: unknown[] = [];
    const bridge = installPageConsoleCaptureBridge(
      page,
      "second-argument-document",
      async () => undefined,
      async (entries) => {
        delivered.push(...entries);
      },
    );
    page.console.log("", "[duoflow] page text");
    const snapshot = await bridge.flush();
    expect(delivered).toMatchObject([{ text: " [duoflow] page text" }]);
    expect(snapshot.entries).toMatchObject([{ text: " [duoflow] page text" }]);
    bridge.dispose();
    dispose();
  });

  it("keeps only the newest 500 queued page messages", async () => {
    vi.useFakeTimers();
    const page = createPageWindow();
    const dispose = installPageConsoleCapture(page, { enabled: true });
    const delivered: unknown[] = [];
    for (let index = 0; index < 501; index += 1) page.console.log(`line-${index}`);
    const bridge = installPageConsoleCaptureBridge(
      page,
      "document-2",
      async () => undefined,
      async (entries) => {
        delivered.push(...entries);
      },
    );
    await Promise.resolve();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(delivered).toHaveLength(500);
    expect(delivered[0]).toMatchObject({ text: "line-1" });
    expect(delivered.at(-1)).toMatchObject({ text: "line-500" });
    bridge.dispose();
    dispose();
  });

  it("flushes pending document-start entries before a console read returns", async () => {
    vi.useFakeTimers();
    const page = createPageWindow();
    const dispose = installPageConsoleCapture(page, { enabled: true });
    const delivered: unknown[] = [];
    const bridge = installPageConsoleCaptureBridge(
      page,
      "document-flush",
      async () => undefined,
      async (entries) => {
        delivered.push(...entries);
      },
    );
    await Promise.resolve();
    page.console.error("flush-barrier-marker");

    await bridge.flush();

    expect(delivered).toEqual([
      { sequence: 1, level: "error", text: "flush-barrier-marker", timestamp: expect.any(Number) },
    ]);
    bridge.dispose();
    dispose();
  });

  it.each([
    ["flush", "flushed"],
    ["clear", "cleared"],
  ] as const)(
    "rejects a %s barrier when the MAIN-world acknowledgement is missing",
    async (kind, ack) => {
      vi.useFakeTimers();
      const page = createPageWindow({ dropAck: ack });
      const dispose = installPageConsoleCapture(page, { enabled: true });
      const bridge = installPageConsoleCaptureBridge(
        page,
        `document-missing-${ack}`,
        async () => undefined,
        async () => undefined,
      );
      await Promise.resolve();

      const pending = kind === "flush" ? bridge.flush() : bridge.clearPending();
      const rejected = expect(pending).rejects.toThrow("屏障确认超时");
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(PAGE_CONSOLE_ACK_TIMEOUT_MS);
      await rejected;

      bridge.dispose();
      dispose();
    },
  );

  it("retries the ready handshake when the main-world entry installs later", async () => {
    vi.useFakeTimers();
    const page = createPageWindow();
    const delivered: unknown[] = [];
    const onMainWorldReady = vi.fn(async () => undefined);
    const bridge = installPageConsoleCaptureBridge(
      page,
      "document-late-main",
      async () => undefined,
      async (entries) => {
        delivered.push(...entries);
      },
      onMainWorldReady,
    );
    await Promise.resolve();
    await vi.advanceTimersByTimeAsync(1_000);

    const dispose = installPageConsoleCapture(page, { enabled: true });
    page.console.error("captured after late installation");
    await vi.advanceTimersByTimeAsync(1_200);

    expect(delivered).toHaveLength(1);
    expect(onMainWorldReady).toHaveBeenCalledOnce();
    expect(delivered[0]).toMatchObject({
      level: "error",
      text: "captured after late installation",
    });
    bridge.dispose();
    dispose();
  });

  it("clears pending main-world entries and acknowledges the clear request", async () => {
    vi.useFakeTimers();
    const page = createPageWindow();
    const dispose = installPageConsoleCapture(page, { enabled: true });
    const delivered: unknown[] = [];
    const bridge = installPageConsoleCaptureBridge(
      page,
      "document-3",
      async () => undefined,
      async (entries) => {
        delivered.push(...entries);
      },
    );
    await Promise.resolve();
    page.console.log("before clear");
    await bridge.clearPending();
    page.console.log("after clear");
    await vi.advanceTimersByTimeAsync(400);
    expect(delivered).toHaveLength(1);
    expect(delivered[0]).toMatchObject({ text: "after clear" });
    bridge.dispose();
    dispose();
  });

  it("retains entries produced after the main-world clear barrier while its ack is pending", async () => {
    vi.useFakeTimers();
    let afterClearRequest: (() => void) | undefined;
    const page = createPageWindow({
      delayClearAck: true,
      afterClearRequest: () => afterClearRequest?.(),
    });
    const dispose = installPageConsoleCapture(page, { enabled: true });
    const delivered: unknown[] = [];
    const bridge = installPageConsoleCaptureBridge(
      page,
      "document-clear-barrier",
      async () => undefined,
      async (entries) => {
        delivered.push(...entries);
      },
    );
    await Promise.resolve();

    afterClearRequest = () => page.console.log("after main-world clear barrier");
    const clearing = bridge.clearPending();
    await vi.advanceTimersByTimeAsync(20);
    await clearing;
    await vi.advanceTimersByTimeAsync(500);

    expect(delivered).toHaveLength(1);
    expect(delivered[0]).toMatchObject({ text: "after main-world clear barrier" });
    bridge.dispose();
    dispose();
  });
});
