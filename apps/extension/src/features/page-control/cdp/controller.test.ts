import { describe, expect, it, vi } from "vitest";

import type {
  CdpDebuggerAdapter,
  CdpDebuggerEventListener,
  CdpDetachListener,
  CdpTarget,
} from "./client";
import { CdpPageController } from "./controller";
import { redactCdpValue, redactSourceText } from "./redaction";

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
  failCommand: string | undefined;
  detachGate: Promise<void> | undefined;

  async attach(target: CdpTarget): Promise<void> {
    this.attached.push(target);
  }

  async detach(target: CdpTarget): Promise<void> {
    this.detached.push(target);
    await this.detachGate;
  }

  async sendCommand(
    target: CdpTarget,
    method: string,
    params?: Record<string, unknown>,
  ): Promise<unknown> {
    this.commands.push({ target, method, ...(params ? { params } : {}) });
    if (method === this.failCommand) throw new Error(`Command failed: ${method}`);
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

  emitEvent(tabId: number, method: string, params: unknown, sessionId?: string): void {
    const source = { tabId, ...(sessionId === undefined ? {} : { sessionId }) };
    for (const listener of this.eventListeners) listener(source, method, params);
  }
}

describe("CdpPageController", () => {
  it("keeps CDP console-api logs after an empty disabled-capture snapshot", async () => {
    const adapter = new FakeDebugger();
    const controller = new CdpPageController(adapter);
    try {
      const lease = await controller.acquire(7);
      controller.replacePageConsoleLogs(7, { sequence: 0, entries: [] });
      await lease.send("Console.enable");
      adapter.emitEvent(7, "Console.messageAdded", {
        message: {
          source: "console-api",
          level: "warning",
          text: "site warning",
          timestamp: 1,
        },
      });
      expect(controller.consoleLogs(7, { limit: 20 })).toMatchObject([
        { text: "site warning", level: "warn" },
      ]);
      lease.release();
    } finally {
      controller.dispose();
    }
  });
  it("defaults to 30 seconds idle, resets on reuse, and never detaches an active lease", async () => {
    vi.useFakeTimers();
    const adapter = new FakeDebugger();
    const controller = new CdpPageController(adapter);
    try {
      const first = await controller.acquire(7);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(adapter.detached).toEqual([]);
      first.release();
      first.release();
      await vi.advanceTimersByTimeAsync(29_999);
      expect(adapter.detached).toEqual([]);
      const next = await controller.acquire(7);
      await vi.advanceTimersByTimeAsync(30_000);
      expect(adapter.detached).toEqual([]);
      next.release();
      await vi.advanceTimersByTimeAsync(29_999);
      expect(adapter.detached).toEqual([]);
      await vi.advanceTimersByTimeAsync(1);
      expect(adapter.detached).toEqual([{ tabId: 7 }]);
    } finally {
      controller.dispose();
      vi.useRealTimers();
    }
  });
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

  it("detaches when CDP session initialization fails", async () => {
    const debuggerAdapter = new FakeDebugger();
    debuggerAdapter.failCommand = "Target.setAutoAttach";
    const controller = new CdpPageController(debuggerAdapter);

    await expect(controller.acquire(5)).rejects.toThrow("Command failed: Target.setAutoAttach");

    expect(debuggerAdapter.attached).toEqual([{ tabId: 5 }]);
    expect(debuggerAdapter.detached).toEqual([{ tabId: 5 }]);
    expect(controller.status(5)).toEqual({ attached: false });
    controller.dispose();
  });

  it("reattaches when a lease is acquired during idle detach", async () => {
    vi.useFakeTimers();
    const debuggerAdapter = new FakeDebugger();
    const detachGate = Promise.withResolvers<void>();
    debuggerAdapter.detachGate = detachGate.promise;
    const controller = new CdpPageController(debuggerAdapter, 100);
    const first = await controller.acquire(8);
    first.release();
    await vi.advanceTimersByTimeAsync(100);

    let acquired = false;
    const secondLease = controller.acquire(8).then((lease) => {
      acquired = true;
      return lease;
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(acquired).toBe(false);

    detachGate.resolve();
    const second = await secondLease;
    expect(debuggerAdapter.attached).toEqual([{ tabId: 8 }, { tabId: 8 }]);
    expect(controller.status(8)).toEqual({ attached: true });
    second.release();
    controller.dispose();
    vi.useRealTimers();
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

  it("retains child targets attached before a lease subscribes and removes detached sessions", async () => {
    const debuggerAdapter = new FakeDebugger();
    const controller = new CdpPageController(debuggerAdapter);
    const lease = await controller.acquire(10);
    debuggerAdapter.emitEvent(10, "Target.attachedToTarget", {
      sessionId: "session-before-subscribe",
      targetInfo: {
        targetId: "target-before-subscribe",
        type: "iframe",
        url: "https://frame.test/",
      },
    });
    expect(lease.attachedTargets?.()).toEqual([
      {
        targetId: "target-before-subscribe",
        sessionId: "session-before-subscribe",
        type: "iframe",
        url: "https://frame.test/",
      },
    ]);

    debuggerAdapter.emitEvent(10, "Target.detachedFromTarget", {
      sessionId: "session-before-subscribe",
    });

    expect(lease.attachedTargets?.()).toEqual([]);
    await expect(lease.sendToTarget("target-before-subscribe", "Debugger.enable")).rejects.toThrow(
      "CDP target is not attached",
    );
    lease.release();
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

  it("enables focus emulation on attach and disables it before idle detach", async () => {
    vi.useFakeTimers();
    const adapter = new FakeDebugger();
    const controller = new CdpPageController(adapter, 50);
    const lease = await controller.acquire(7);

    expect(adapter.commands).toContainEqual({
      target: { tabId: 7 },
      method: "Emulation.setFocusEmulationEnabled",
      params: { enabled: true },
    });

    lease.release();
    await vi.advanceTimersByTimeAsync(60);

    expect(adapter.commands).toContainEqual({
      target: { tabId: 7 },
      method: "Emulation.setFocusEmulationEnabled",
      params: { enabled: false },
    });
    expect(controller.status(7)).toEqual({ attached: false, reason: "idle" });
    controller.dispose();
    vi.useRealTimers();
  });

  it("allows only the typed source commands and scopes events to the lease tab", async () => {
    const debuggerAdapter = new FakeDebugger();
    const controller = new CdpPageController(debuggerAdapter);
    const lease = await controller.acquire(12);
    const events: string[] = [];
    const unsubscribe = lease.subscribe((method) => events.push(method));

    await lease.send("Debugger.enable");
    await lease.send("Debugger.getScriptSource", { scriptId: "script-1" });
    await lease.send("CSS.enable");
    await lease.send("CSS.getStyleSheetText", { styleSheetId: "style-1" });
    await lease.send("Network.getResponseBody", { requestId: "request-1" });
    await lease.send("Page.enable");
    await lease.send("Page.getResourceTree");
    await lease.send("Page.getResourceContent", {
      frameId: "frame-1",
      url: "https://example.test/app.js",
    });
    debuggerAdapter.emitEvent(13, "Debugger.scriptParsed", { scriptId: "ignored" });
    debuggerAdapter.emitEvent(12, "Debugger.scriptParsed", { scriptId: "script-1" });

    expect(debuggerAdapter.commands.map(({ method }) => method)).toEqual(
      expect.arrayContaining([
        "Debugger.enable",
        "Debugger.getScriptSource",
        "CSS.enable",
        "CSS.getStyleSheetText",
        "Network.getResponseBody",
        "Page.enable",
        "Page.getResourceTree",
        "Page.getResourceContent",
      ]),
    );
    expect(events).toEqual(["Debugger.scriptParsed"]);
    unsubscribe();
    lease.release();
    controller.dispose();
  });

  it("preserves the source session identity for lease events", async () => {
    const adapter = new FakeDebugger();
    const controller = new CdpPageController(adapter);
    const lease = await controller.acquire(12);
    const listener = vi.fn();
    lease.subscribe(listener);
    const source = { tabId: 12, sessionId: "child-session" };
    for (const emit of adapter.eventListeners) {
      emit(source, "Debugger.scriptParsed", { scriptId: "1" });
    }
    expect(listener).toHaveBeenCalledWith("Debugger.scriptParsed", { scriptId: "1" }, source);
    lease.release();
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
    debuggerAdapter.emitEvent(4, "Console.messageAdded", {
      message: {
        source: "console-api",
        level: "log",
        text: "%c[duoflow] 导航恢复 · 保存完成",
        timestamp: 3,
      },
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
    expect(controller.consoleLogs(4, { limit: 20 })).toMatchObject([
      { text: "Uncaught fixture failure" },
      { text: "ready" },
    ]);
    expect(controller.consoleLogs(4, { clear: true, limit: 20 })).toEqual([]);
    expect(controller.consoleLogs(4, { limit: 20 })).toEqual([]);
    lease.release();
    controller.dispose();
  });

  it("keeps document-start console API records and avoids CDP duplicates", () => {
    const debuggerAdapter = new FakeDebugger();
    const controller = new CdpPageController(debuggerAdapter);
    controller.markPageConsoleCaptureReady(4);
    controller.recordConsoleLogs(4, [
      { sequence: 1, level: "warn", text: "page warning", timestamp: 123 },
    ]);
    debuggerAdapter.emitEvent(4, "Console.messageAdded", {
      message: { source: "console-api", level: "warning", text: "page warning", timestamp: 123 },
    });
    debuggerAdapter.emitEvent(4, "Console.messageAdded", {
      message: {
        source: "javascript",
        level: "error",
        text: "Uncaught page failure",
        timestamp: 124,
      },
    });
    debuggerAdapter.emitEvent(
      4,
      "Console.messageAdded",
      {
        message: { source: "console-api", level: "warning", text: "frame warning", timestamp: 125 },
      },
      "subframe-session",
    );

    expect(controller.consoleLogs(4, { limit: 20 })).toEqual([
      {
        source: "console-api",
        level: "warn",
        text: "page warning",
        timestamp: 123,
      },
      { source: "javascript", level: "error", text: "Uncaught page failure", timestamp: 124 },
      { source: "console-api", level: "warn", text: "frame warning", timestamp: 125 },
    ]);

    controller.clearConsoleLogs(4);
    debuggerAdapter.emitEvent(4, "Console.messageAdded", {
      message: { source: "console-api", level: "log", text: "duplicate", timestamp: 125 },
    });
    expect(controller.consoleLogs(4, { limit: 20 })).toEqual([]);
    controller.dispose();
  });

  it("restores page snapshots while preserving newer rows and supplemental CDP events", () => {
    const adapter = new FakeDebugger();
    const controller = new CdpPageController(adapter);
    const first = { sequence: 1, level: "log" as const, text: "first", timestamp: 1 };
    const second = { sequence: 2, level: "warn" as const, text: "second", timestamp: 2 };
    const newer = { sequence: 3, level: "error" as const, text: "newer", timestamp: 3 };
    controller.recordConsoleLogs(4, [newer, newer]);
    adapter.emitEvent(4, "Console.messageAdded", {
      message: { source: "javascript", level: "error", text: "exception", timestamp: 4 },
    });
    controller.replacePageConsoleLogs(4, { sequence: 2, entries: [first, second] });
    controller.recordConsoleLogs(4, [first, second, newer]);
    expect(controller.consoleLogs(4, { limit: 500 }).map(({ text }) => text)).toEqual([
      "first",
      "second",
      "newer",
      "exception",
    ]);
    controller.replacePageConsoleLogs(4, { sequence: 1, entries: [first] });
    expect(controller.consoleLogs(4, { limit: 500 })).toHaveLength(4);
    controller.clearConsoleLogs(4);
    controller.clearConsoleLogs(4, 4);
    controller.recordConsoleLogs(4, [newer]);
    controller.replacePageConsoleLogs(4, { sequence: 3, entries: [first, second, newer] });
    expect(controller.consoleLogs(4, { limit: 500 })).toEqual([]);
    controller.forgetConsoleLogs(4);
    controller.recordConsoleLogs(4, [first]);
    expect(controller.consoleLogs(4, { limit: 500 }).map(({ text }) => text)).toEqual(["first"]);
    controller.dispose();
  });

  it("preserves rows newer than a delayed clear barrier", () => {
    const controller = new CdpPageController(new FakeDebugger());
    controller.recordConsoleLogs(4, [
      { sequence: 3, level: "log", text: "before clear", timestamp: 1 },
      { sequence: 5, level: "warn", text: "after clear", timestamp: 2 },
    ]);
    controller.clearConsoleLogs(4, 4);
    expect(controller.consoleLogs(4, { limit: 500 }).map(({ text }) => text)).toEqual([
      "after clear",
    ]);
    controller.dispose();
  });

  it("ignores a clear acknowledgement older than an already restored page snapshot", () => {
    const controller = new CdpPageController(new FakeDebugger());
    controller.replacePageConsoleLogs(4, {
      sequence: 10,
      entries: [
        { sequence: 6, level: "log", text: "after older clear", timestamp: 1 },
        { sequence: 10, level: "warn", text: "latest", timestamp: 2 },
      ],
    });
    controller.clearConsoleLogs(4, 5);
    expect(controller.consoleLogs(4, { limit: 500 }).map(({ text }) => text)).toEqual([
      "after older clear",
      "latest",
    ]);
    controller.dispose();
  });

  it("clears console history for a replaced document without affecting another tab", async () => {
    const debuggerAdapter = new FakeDebugger();
    const controller = new CdpPageController(debuggerAdapter);
    for (const tabId of [4, 5]) {
      const lease = await controller.acquire(tabId);
      debuggerAdapter.emitEvent(tabId, "Console.messageAdded", {
        message: { source: "console-api", level: "log", text: `tab-${tabId}`, timestamp: tabId },
      });
      lease.release();
    }

    controller.clearConsoleLogs(4);

    expect(controller.consoleLogs(4, { limit: 20 })).toEqual([]);
    expect(controller.consoleLogs(5, { limit: 20 })).toMatchObject([{ text: "tab-5" }]);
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

  it("treats a repeated sibling reference as shared data, not a cycle", () => {
    const shared = { query: "public" };
    expect(redactCdpValue({ first: shared, second: shared })).toEqual({
      first: { query: "public" },
      second: { query: "public" },
    });
  });

  it("still reports a genuine cycle", () => {
    const cyclic: Record<string, unknown> = { query: "public" };
    cyclic.self = cyclic;
    expect(redactCdpValue(cyclic)).toEqual({ query: "public", self: "[circular]" });
  });

  it("redacts multi-word credentials and form values before source persistence", () => {
    const source = `
      token: "alpha beta gamma"
      csrf_token = 'csrf secret value'
      <input type="text" name="email" value="person@example.com">
      <input type="hidden" name="nonce" value="hidden-secret">
      <input type="password" value="password-secret">
      <textarea name="notes">private draft</textarea>
      <input type="submit" value="Save">
    `;

    const result = redactSourceText(source);

    expect(result.redacted).toBe(true);
    for (const secret of [
      "alpha beta gamma",
      "csrf secret value",
      "person@example.com",
      "hidden-secret",
      "password-secret",
      "private draft",
    ]) {
      expect(result.text).not.toContain(secret);
    }
    expect(result.text).toContain('type="submit" value="Save"');
  });
});
