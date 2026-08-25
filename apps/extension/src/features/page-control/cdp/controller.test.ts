import { describe, expect, it, vi } from "vitest";

import type {
  CdpDebuggerAdapter,
  CdpDebuggerEventListener,
  CdpDetachListener,
  CdpTarget,
} from "./client";
import { CdpPageController } from "./controller";
import { redactCdpValue } from "./redaction";

class FakeDebugger implements CdpDebuggerAdapter {
  readonly attached: CdpTarget[] = [];
  readonly detached: CdpTarget[] = [];
  readonly commands: Array<{
    target: CdpTarget;
    method: string;
    params?: Record<string, unknown>;
  }> = [];
  readonly detachListeners = new Set<CdpDetachListener>();
  readonly eventListeners = new Set<CdpDebuggerEventListener>();

  async attach(target: CdpTarget): Promise<void> {
    this.attached.push(target);
  }

  async detach(target: CdpTarget): Promise<void> {
    this.detached.push(target);
  }

  async sendCommand(
    target: CdpTarget,
    method: string,
    params?: Record<string, unknown>,
  ): Promise<unknown> {
    this.commands.push({ target, method, ...(params ? { params } : {}) });
    return { ok: true };
  }

  addDetachListener(listener: CdpDetachListener): void {
    this.detachListeners.add(listener);
  }

  removeDetachListener(listener: CdpDetachListener): void {
    this.detachListeners.delete(listener);
  }

  addEventListener(listener: CdpDebuggerEventListener): void {
    this.eventListeners.add(listener);
  }

  removeEventListener(listener: CdpDebuggerEventListener): void {
    this.eventListeners.delete(listener);
  }

  emitDetach(tabId: number, reason: string): void {
    for (const listener of this.detachListeners) listener({ tabId }, reason);
  }

  emitEvent(tabId: number, method: string, params: unknown): void {
    for (const listener of this.eventListeners) listener({ tabId }, method, params);
  }
}

describe("CdpPageController", () => {
  it("shares one attachment across leases and detaches after idle", async () => {
    vi.useFakeTimers();
    const debuggerAdapter = new FakeDebugger();
    const controller = new CdpPageController(debuggerAdapter, 100);

    const first = await controller.acquire(7);
    const second = await controller.acquire(7);
    expect(debuggerAdapter.attached).toEqual([{ tabId: 7 }]);
    expect(debuggerAdapter.commands[0]).toMatchObject({
      target: { tabId: 7 },
      method: "Target.setAutoAttach",
      params: { autoAttach: true, waitForDebuggerOnStart: false, flatten: true },
    });

    first.release();
    await vi.advanceTimersByTimeAsync(100);
    expect(debuggerAdapter.detached).toEqual([]);
    second.release();
    await vi.advanceTimersByTimeAsync(99);
    expect(debuggerAdapter.detached).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(debuggerAdapter.detached).toEqual([{ tabId: 7 }]);
    expect(controller.status(7)).toEqual({ attached: false, reason: "idle" });
    controller.dispose();
    vi.useRealTimers();
  });

  it("reports when DevTools cancels the debugger session", async () => {
    const debuggerAdapter = new FakeDebugger();
    const controller = new CdpPageController(debuggerAdapter);
    await controller.acquire(3);

    debuggerAdapter.emitDetach(3, "canceled_by_user");

    expect(controller.status(3)).toEqual({ attached: false, reason: "canceled_by_user" });
    controller.dispose();
  });

  it("routes approved commands to a flattened OOPIF session", async () => {
    const debuggerAdapter = new FakeDebugger();
    const controller = new CdpPageController(debuggerAdapter);
    const lease = await controller.acquire(9);
    debuggerAdapter.emitEvent(9, "Target.attachedToTarget", {
      sessionId: "session-frame-1",
      targetInfo: {
        targetId: "target-frame-1",
        type: "iframe",
        url: "https://frame.example/",
      },
    });

    await lease.sendToTarget("target-frame-1", "DOMSnapshot.captureSnapshot", {
      computedStyles: [],
    });

    expect(debuggerAdapter.commands.at(-1)).toMatchObject({
      target: { tabId: 9, sessionId: "session-frame-1" },
      method: "DOMSnapshot.captureSnapshot",
    });
    controller.dispose();
  });

  it("rejects non-approved CDP methods at runtime", async () => {
    const controller = new CdpPageController(new FakeDebugger());
    const lease = await controller.acquire(1);

    await expect(
      lease.send("Runtime.evaluate" as never, { expression: "document.cookie" }),
    ).rejects.toThrow("CDP method is not approved");
    controller.dispose();
  });

  it("captures, filters, and clears bounded page console messages", async () => {
    const debuggerAdapter = new FakeDebugger();
    const controller = new CdpPageController(debuggerAdapter);
    const lease = await controller.acquire(4);
    await lease.send("Console.enable");
    debuggerAdapter.emitEvent(4, "Console.messageAdded", {
      message: {
        source: "javascript",
        level: "error",
        text: "Uncaught fixture failure",
        url: "https://example.test/app.js",
        line: 18,
        column: 7,
        timestamp: 1_725_000_000_000,
      },
    });
    debuggerAdapter.emitEvent(4, "Console.messageAdded", {
      message: { source: "console-api", level: "log", text: "ready", timestamp: 2 },
    });

    expect(controller.consoleLogs(4, { level: "error", limit: 20 })).toEqual([
      {
        source: "javascript",
        level: "error",
        text: "Uncaught fixture failure",
        url: "https://example.test/app.js",
        line: 18,
        column: 7,
        timestamp: 1_725_000_000_000,
      },
    ]);
    expect(controller.consoleLogs(4, { limit: 1 })).toMatchObject([{ text: "ready" }]);
    expect(controller.consoleLogs(4, { clear: true, limit: 20 })).toEqual([]);
    expect(controller.consoleLogs(4, { limit: 20 })).toEqual([]);
    lease.release();
    controller.dispose();
  });
});

describe("redactCdpValue", () => {
  it("redacts credentials recursively without changing public fields", () => {
    expect(
      redactCdpValue({
        request: {
          headers: { Authorization: "Bearer secret", Accept: "application/json" },
          postData: { password: "hunter2", query: "public" },
        },
        cookies: [{ name: "session", value: "cookie-secret" }],
      }),
    ).toEqual({
      request: {
        headers: { Authorization: "[redacted]", Accept: "application/json" },
        postData: { password: "[redacted]", query: "public" },
      },
      cookies: "[redacted]",
    });
  });
});
