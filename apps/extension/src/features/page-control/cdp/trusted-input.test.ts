import { afterEach, describe, expect, it, vi } from "vitest";
import { PageCommandSchema } from "../types";

const pageVerificationMock = vi.hoisted(() => vi.fn());
vi.mock("../../../platform/messaging/page-command-port", () => ({
  chromePageVerification: (...args: unknown[]) => pageVerificationMock(...args),
}));

import type {
  CdpDebuggerAdapter,
  CdpDebuggerEventListener,
  CdpDetachListener,
  CdpTarget,
} from "./client";
import { CdpPageController } from "./controller";
import { createTrustedPageCommandSender } from "./trusted-input";

class FakeDebugger implements CdpDebuggerAdapter {
  readonly commands: Array<{ method: string; params?: Record<string, unknown> }> = [];
  failAfterMousePress = false;
  onCommand?: (method: string, params?: Record<string, unknown>) => Promise<void>;
  private readonly detachListeners = new Set<CdpDetachListener>();
  private readonly eventListeners = new Set<CdpDebuggerEventListener>();

  async attach(_target: CdpTarget): Promise<void> {}
  async detach(_target: CdpTarget): Promise<void> {}
  async sendCommand(
    _target: CdpTarget,
    method: string,
    params?: Record<string, unknown>,
  ): Promise<unknown> {
    this.commands.push({ method, ...(params === undefined ? {} : { params }) });
    await this.onCommand?.(method, params);
    if (
      this.failAfterMousePress &&
      method === "Input.dispatchMouseEvent" &&
      params?.type === "mouseReleased"
    ) {
      throw new Error("released failed");
    }
    if (method === "Page.getLayoutMetrics") {
      return {
        cssVisualViewport: { pageX: 0, pageY: 0, clientWidth: 1200, clientHeight: 800 },
        visualViewport: { pageX: 0, pageY: 0, clientWidth: 1200, clientHeight: 800 },
      };
    }
    return {};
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
  emitEvent(tabId: number, method: string, params?: Record<string, unknown>): void {
    for (const listener of this.eventListeners) {
      listener({ tabId }, method, params);
    }
  }
}

const target = { tabId: 7, frameId: 0, documentId: "doc-7", url: "https://fixture.test/" };

afterEach(() => {
  vi.unstubAllGlobals();
  pageVerificationMock.mockReset();
});

function installPageRpc(
  rect: Record<string, unknown> = {
    viewportX: 20,
    viewportY: 30,
    width: 100,
    height: 40,
    disabled: false,
    sensitive: false,
    editable: true,
  },
) {
  const sendMessage = vi.fn(
    async (
      _tabId: number,
      request: { id: string; params: { command: { type: string } } },
    ): Promise<unknown> => ({
      version: 1,
      id: request.id,
      ok: true,
      value:
        request.params.command.type === "getElementRect"
          ? rect
          : { scrolled: true, verified: true },
    }),
  );
  vi.stubGlobal("chrome", { tabs: { sendMessage } });
  return sendMessage;
}

describe("trusted page input", () => {
  it("routes screenshot scrolling through the cancellable document-bound command port", async () => {
    const rpc = installPageRpc();
    const controller = new AbortController();
    const reason = new Error("Screenshot stopped");
    pageVerificationMock.mockImplementation(
      (_target: unknown, _command: unknown, signal: AbortSignal) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(signal.reason), { once: true });
        }),
    );
    const scroll = {
      type: "scrollVerification" as const,
      id: "preview-1",
      left: 0,
      top: 300,
    };
    const pending = createTrustedPageCommandSender(new CdpPageController(new FakeDebugger()))(
      target,
      scroll,
      controller.signal,
    );

    expect(pageVerificationMock).toHaveBeenCalledWith(target, scroll, controller.signal);
    expect(rpc).not.toHaveBeenCalled();
    controller.abort(reason);
    await expect(pending).rejects.toBe(reason);
    expect(controller.signal.aborted).toBe(true);
  });

  it("serializes input sequences in one tab and refuses a cancelled queued write", async () => {
    installPageRpc();
    const firstPress = Promise.withResolvers<void>(),
      release = Promise.withResolvers<void>();
    const adapter = new FakeDebugger(),
      controller = new CdpPageController(adapter, 60000);
    let held = false;
    adapter.onCommand = async (method, params) => {
      if (!held && method === "Input.dispatchMouseEvent" && params?.type === "mousePressed") {
        held = true;
        firstPress.resolve();
        await release.promise;
      }
    };
    const send = createTrustedPageCommandSender(controller),
      cancel = new AbortController();
    try {
      const first = send(target, { type: "input", index: 2, value: "first" });
      await firstPress.promise;
      const before = adapter.commands.length;
      const queued = send(target, { type: "input", index: 2, value: "cancelled" }, cancel.signal);
      const rejection = expect(queued).rejects.toMatchObject({ name: "AbortError" });
      cancel.abort();
      await Promise.resolve();
      expect(adapter.commands).toHaveLength(before);
      release.resolve();
      await first;
      await rejection;
      expect(
        adapter.commands.filter((c) => c.method === "Input.insertText").map((c) => c.params?.text),
      ).toEqual(["first"]);
    } finally {
      release.resolve();
      controller.dispose();
    }
  });
  it("selects the entire editable value with a browser editing command before inserting", async () => {
    const rpc = installPageRpc();
    const adapter = new FakeDebugger(),
      controller = new CdpPageController(adapter, 60000);
    try {
      await expect(
        createTrustedPageCommandSender(controller)(target, {
          type: "input",
          index: 2,
          value: "replacement",
        }),
      ).resolves.toMatchObject({ input: true, inputTrust: "trusted" });
      const key = adapter.commands.find(
        (c) => c.method === "Input.dispatchKeyEvent" && c.params?.type === "keyDown",
      );
      expect(key?.params?.commands).toEqual(["selectAll"]);
      expect(key?.params).not.toHaveProperty("text");
      expect(
        rpc.mock.calls.filter(([, r]) => r.params.command.type === "verifyElementFocus"),
      ).toHaveLength(2);
    } finally {
      controller.dispose();
    }
  });
  it("rejects changed focus before selecting or inserting text", async () => {
    const rpc = installPageRpc();
    const original = rpc.getMockImplementation();
    if (!original) throw new Error("fixture RPC missing");
    rpc.mockImplementation(async (tab, request) =>
      request.params.command.type === "verifyElementFocus"
        ? {
            version: 1,
            id: request.id,
            ok: false,
            error: { code: "STALE_TARGET", message: "focus changed", retryable: false },
          }
        : original(tab, request),
    );
    const adapter = new FakeDebugger(),
      controller = new CdpPageController(adapter, 60000);
    try {
      await expect(
        createTrustedPageCommandSender(controller)(target, {
          type: "input",
          index: 2,
          value: "replacement",
        }),
      ).rejects.toMatchObject({ code: "STALE_TARGET" });
      expect(
        adapter.commands.some(
          (c) => c.method.startsWith("Input.") && c.method !== "Input.dispatchMouseEvent",
        ),
      ).toBe(false);
    } finally {
      controller.dispose();
    }
  });
  it("uses browser input events and reports trusted status", async () => {
    installPageRpc();
    const debuggerAdapter = new FakeDebugger();
    const controller = new CdpPageController(debuggerAdapter, 60_000);
    const send = createTrustedPageCommandSender(controller);

    await expect(
      send(target, { type: "click", index: 2, button: "left", clickCount: 1, modifiers: [] }),
    ).resolves.toMatchObject({
      clicked: true,
      inputTrust: "trusted",
      eventTrust: "browser",
    });
    expect(debuggerAdapter.commands.map(({ method }) => method)).toEqual(
      expect.arrayContaining(["Input.dispatchMouseEvent"]),
    );
    controller.dispose();
  });

  it("refuses sensitive text before submitting any browser input", async () => {
    installPageRpc({
      viewportX: 20,
      viewportY: 30,
      width: 100,
      height: 40,
      disabled: false,
      sensitive: true,
    });
    const debuggerAdapter = new FakeDebugger();
    const controller = new CdpPageController(debuggerAdapter, 60_000);
    const send = createTrustedPageCommandSender(controller);

    await expect(send(target, { type: "input", index: 2, value: "secret" })).rejects.toMatchObject({
      code: "PERMISSION_DENIED",
    });
    expect(
      debuggerAdapter.commands.filter(({ method }) => method.startsWith("Input.")).length,
    ).toBe(0);
    controller.dispose();
  });

  it("returns UNCERTAIN_SIDE_EFFECT after a partially submitted sequence", async () => {
    installPageRpc();
    const debuggerAdapter = new FakeDebugger();
    debuggerAdapter.failAfterMousePress = true;
    const controller = new CdpPageController(debuggerAdapter, 60_000);
    const send = createTrustedPageCommandSender(controller);

    await expect(
      send(target, { type: "click", index: 2, button: "left", clickCount: 1, modifiers: [] }),
    ).rejects.toMatchObject({
      code: "UNCERTAIN_SIDE_EFFECT",
    });
    controller.dispose();
  });

  it.each([
    ["Input.dispatchMouseEvent", "mousePressed", { type: "click", index: 2 }],
    ["Input.dispatchKeyEvent", "keyDown", { type: "pressKey", key: "Enter" }],
  ] as const)("does not replay a lost %s %s receipt", async (method, type, command) => {
    installPageRpc();
    const adapter = new FakeDebugger();
    adapter.onCommand = async (sentMethod, params) => {
      if (sentMethod === method && params?.type === type) throw new Error("receipt lost");
    };
    const controller = new CdpPageController(adapter, 60000);
    try {
      await expect(
        createTrustedPageCommandSender(controller)(target, PageCommandSchema.parse(command)),
      ).rejects.toMatchObject({ code: "UNCERTAIN_SIDE_EFFECT" });
      expect(
        adapter.commands.filter((c) => c.method === method && c.params?.type === type),
      ).toHaveLength(1);
    } finally {
      controller.dispose();
    }
  });

  it("routes indexed subframe actions to the exact document without claiming trusted input", async () => {
    const rpc = installPageRpc();
    const debuggerAdapter = new FakeDebugger();
    const controller = new CdpPageController(debuggerAdapter, 60_000);
    const send = createTrustedPageCommandSender(controller);
    const frame = { ...target, frameId: 2 };
    for (const command of [
      { type: "click" as const, index: 2, button: "left" as const, clickCount: 1, modifiers: [] },
      { type: "input" as const, index: 1, value: "safe" },
      { type: "pressKey" as const, index: 1, key: "Enter", modifiers: [] },
    ]) {
      await expect(send(frame, command)).resolves.toMatchObject({
        inputTrust: "synthetic",
        eventTrust: "untrusted",
      });
      expect(rpc).toHaveBeenLastCalledWith(
        frame.tabId,
        expect.objectContaining({ params: { documentId: frame.documentId, command } }),
        { frameId: 2 },
      );
    }
    await expect(
      send(frame, {
        type: "clickAt",
        x: 10,
        y: 10,
        space: "viewport",
        button: "left",
        clickCount: 1,
        modifiers: [],
      }),
    ).rejects.toMatchObject({ code: "UNSUPPORTED_PAGE" });
    expect(rpc).toHaveBeenCalledTimes(3);
    expect(debuggerAdapter.commands).toEqual([]);
    controller.dispose();
  });

  it("fails closed for modifier coordinate clicks instead of reporting a false commit", async () => {
    installPageRpc();
    const debuggerAdapter = new FakeDebugger();
    const controller = new CdpPageController(debuggerAdapter, 60_000);
    const send = createTrustedPageCommandSender(controller);

    await expect(
      send(target, {
        type: "clickAt",
        x: 20,
        y: 30,
        space: "viewport",
        button: "left",
        clickCount: 1,
        modifiers: ["ctrl"],
      }),
    ).rejects.toMatchObject({ code: "UNSUPPORTED_PAGE" });
    expect(
      debuggerAdapter.commands.filter(({ method }) => method.startsWith("Input.")).length,
    ).toBe(0);
    controller.dispose();
  });

  it("dispatches pointerCue with pulse and dwell before trusted click, clickAt, input, and pressKey", async () => {
    const rpc = installPageRpc();
    const adapter = new FakeDebugger();
    const controller = new CdpPageController(adapter, 60_000);
    const send = createTrustedPageCommandSender(controller);
    try {
      await send(target, {
        type: "click",
        index: 3,
        button: "left",
        clickCount: 1,
        modifiers: [],
      });
      await send(target, {
        type: "clickAt",
        x: 320,
        y: 240,
        space: "viewport",
        button: "left",
        clickCount: 1,
        modifiers: [],
      });
      await send(target, {
        type: "pressKey",
        key: "Enter",
        modifiers: [],
      });
      const pointerCues = rpc.mock.calls
        .map(([, req]) => req.params.command)
        .filter((cmd) => cmd.type === "pointerCue");
      expect(pointerCues).toEqual([
        { type: "pointerCue", index: 3, action: "点击", effect: "click", pulse: true, dwell: true },
        {
          type: "pointerCue",
          x: 320,
          y: 240,
          action: "点击",
          effect: "click",
          pulse: true,
          dwell: true,
        },
        {
          type: "pointerCue",
          action: "⌨ Enter",
          effect: "key",
          detail: "Enter",
          pulse: true,
          dwell: true,
        },
      ]);
    } finally {
      controller.dispose();
    }
  });

  it("uses resolved hitX/hitY coordinates from getElementRect for verifyElementHit and trusted click/input", async () => {
    const rpc = installPageRpc({
      viewportX: 100,
      viewportY: 20,
      width: 200,
      height: 40,
      hitX: 140,
      hitY: 40,
      disabled: false,
      sensitive: false,
      editable: true,
    });
    const adapter = new FakeDebugger();
    const controller = new CdpPageController(adapter, 60_000);
    const send = createTrustedPageCommandSender(controller);
    try {
      await send(target, { type: "input", index: 2, value: "user@example.com" });
      const verifyCmd = rpc.mock.calls
        .map(([, req]) => req.params.command)
        .find((cmd) => cmd.type === "verifyElementHit");
      expect(verifyCmd).toMatchObject({ type: "verifyElementHit", x: 140, y: 40 });
      const mousePress = adapter.commands.find(
        (c) => c.method === "Input.dispatchMouseEvent" && c.params?.type === "mousePressed",
      );
      expect(mousePress?.params).toMatchObject({ x: 140, y: 40 });
    } finally {
      controller.dispose();
    }
  });

  it("allows clicking a readOnly input (e.g. datepicker trigger) while still blocking text input on it", async () => {
    installPageRpc({
      viewportX: 20,
      viewportY: 30,
      width: 100,
      height: 40,
      disabled: false,
      readOnly: true,
      sensitive: false,
      editable: true,
    });
    const adapter = new FakeDebugger();
    const controller = new CdpPageController(adapter, 60_000);
    const send = createTrustedPageCommandSender(controller);
    try {
      await expect(
        send(target, {
          type: "click",
          index: 2,
          button: "left",
          clickCount: 1,
          modifiers: [],
        }),
      ).resolves.toMatchObject({ clicked: true, inputTrust: "trusted" });

      await expect(
        send(target, { type: "input", index: 2, value: "2026-12-20" }),
      ).rejects.toMatchObject({
        code: "PERMISSION_DENIED",
        message: expect.stringContaining("只读控件"),
      });
    } finally {
      controller.dispose();
    }
  });

  it("maps clickAt space='normalized' using viewport dimensions and returns observeClickDiff domDiff", async () => {
    const rpc = vi.fn(
      async (
        _tabId: number,
        request: { id: string; params: { command: { type: string; phase?: string } } },
      ) => {
        const cmd = request.params.command;
        if (cmd.type === "resolveClickAt") {
          return {
            version: 1,
            id: request.id,
            ok: true,
            value: {
              hit: "div.rbc-events-container",
              risk: "page-reversible",
              targetToken: "tok-1",
            },
          };
        }
        if (cmd.type === "observeClickDiff" && cmd.phase === "collect") {
          return {
            version: 1,
            id: request.id,
            ok: true,
            value: { added: ["1 of 20 times selected"] },
          };
        }
        return { version: 1, id: request.id, ok: true, value: { ok: true } };
      },
    );
    vi.stubGlobal("chrome", { tabs: { sendMessage: rpc } });
    const adapter = new FakeDebugger();
    const controller = new CdpPageController(adapter, 60_000);
    const send = createTrustedPageCommandSender(controller);
    try {
      const res = await send(target, {
        type: "clickAt",
        x: 0.5,
        y: 0.25,
        space: "normalized",
        button: "left",
        clickCount: 1,
        modifiers: [],
      });
      expect(res).toMatchObject({
        clicked: true,
        coordinates: { x: 600, y: 200 },
        domDiff: { added: ["1 of 20 times selected"] },
      });
      const mousePress = adapter.commands.find(
        (c) => c.method === "Input.dispatchMouseEvent" && c.params?.type === "mousePressed",
      );
      expect(mousePress?.params).toMatchObject({ x: 600, y: 200 });
    } finally {
      controller.dispose();
    }
  });

  it("supports focused-element input when index is omitted and passes standard CDP editing commands on pressKey shortcuts", async () => {
    const rpc = installPageRpc();
    const adapter = new FakeDebugger();
    const controller = new CdpPageController(adapter, 60_000);
    const send = createTrustedPageCommandSender(controller);
    try {
      const res = await send(target, {
        type: "input",
        value: "Rich text body",
      });
      expect(res).toMatchObject({ input: true, inputTrust: "trusted", eventTrust: "browser" });
      const verifyFocusCmd = rpc.mock.calls
        .map(([, req]) => req.params.command)
        .find((cmd) => cmd.type === "verifyElementFocus");
      expect(verifyFocusCmd).toEqual({ type: "verifyElementFocus" });
      const insertText = adapter.commands.find((c) => c.method === "Input.insertText");
      expect(insertText?.params).toEqual({ text: "Rich text body" });

      await send(target, { type: "pressKey", key: "c", modifiers: ["ctrl"] });
      await send(target, { type: "pressKey", key: "v", modifiers: ["ctrl"] });
      const keyDowns = adapter.commands.filter(
        (c) => c.method === "Input.dispatchKeyEvent" && c.params?.type === "keyDown",
      );
      expect(
        keyDowns.some(
          (c) => Array.isArray(c.params?.commands) && c.params.commands.includes("copy"),
        ),
      ).toBe(true);
      expect(
        keyDowns.some(
          (c) => Array.isArray(c.params?.commands) && c.params.commands.includes("paste"),
        ),
      ).toBe(true);
    } finally {
      controller.dispose();
    }
  });

  it("supports mode='append' without selectAll, chunks large Input.insertText payloads, and handles beforeunload dialogs", async () => {
    installPageRpc();
    const adapter = new FakeDebugger();
    const controller = new CdpPageController(adapter, 60_000);
    const send = createTrustedPageCommandSender(controller);
    try {
      // 1. mode="append" when already focused: NO click, NO selectAll, preserves caret!
      await send(target, {
        type: "input",
        index: 3,
        value: "\n## 致谢",
        mode: "append",
      });
      expect(
        adapter.commands.some(
          (c) =>
            c.method === "Input.dispatchKeyEvent" &&
            Array.isArray(c.params?.commands) &&
            c.params.commands.includes("selectAll"),
        ),
      ).toBe(false);
      expect(adapter.commands.some((c) => c.method === "Input.dispatchMouseEvent")).toBe(false);
      expect(adapter.commands.filter((c) => c.method === "Input.insertText")).toEqual([
        { method: "Input.insertText", params: { text: "\n## 致谢" } },
      ]);

      // 2. Large payload (>2000 chars) is chunked into UTF-16-safe Input.insertText slices
      adapter.commands.length = 0;
      const longBody = "A".repeat(4500);
      await send(target, { type: "input", value: longBody });
      const insertChunks = adapter.commands
        .filter((c) => c.method === "Input.insertText")
        .map((c) => String(c.params?.text ?? ""));
      expect(insertChunks.length).toBe(3);
      expect(insertChunks.join("")).toBe(longBody);

      // 3. CdpPageController tracks Page.javascriptDialogOpening (including beforeunload) and dismissPendingDialog clears it
      adapter.commands.length = 0;
      const lease = await controller.acquire(target.tabId);
      adapter.emitEvent(target.tabId, "Page.javascriptDialogOpening", {
        type: "beforeunload",
        message: "Leave site? Changes you made may not be saved.",
      });
      lease.release();
      const dismissed = await controller.dismissPendingDialog(target.tabId, { accept: true });
      expect(dismissed).toEqual({
        dismissed: true,
        type: "beforeunload",
        message: "Leave site? Changes you made may not be saved.",
      });
      expect(
        adapter.commands.some(
          (c) => c.method === "Page.handleJavaScriptDialog" && c.params?.accept === true,
        ),
      ).toBe(true);
    } finally {
      controller.dispose();
    }
  });

  it("skips pointerCue and observeClickDiff IPC round-trips when clicking on a hidden background tab", async () => {
    const seenCommands: string[] = [];
    const rpc = vi.fn(
      async (_tabId: number, request: { id: string; params: { command: { type: string } } }) => {
        const cmd = request.params.command;
        seenCommands.push(cmd.type);
        if (cmd.type === "getElementRect") {
          return {
            version: 1,
            id: request.id,
            ok: true,
            value: {
              viewportX: 20,
              viewportY: 40,
              width: 120,
              height: 36,
              editable: false,
              backgroundTab: true,
            },
          };
        }
        return { version: 1, id: request.id, ok: true, value: { ok: true } };
      },
    );
    vi.stubGlobal("chrome", { tabs: { sendMessage: rpc } });
    const adapter = new FakeDebugger();
    const controller = new CdpPageController(adapter, 60_000);
    const send = createTrustedPageCommandSender(controller);
    try {
      const res = await send(target, {
        type: "click",
        index: 1,
        button: "left",
        clickCount: 1,
        modifiers: [],
      });
      expect(res).toMatchObject({
        clicked: true,
        backgroundTab: true,
        inputTrust: "trusted",
      });
      expect(seenCommands).not.toContain("pointerCue");
      expect(seenCommands).not.toContain("observeClickDiff");
      expect(
        adapter.commands.some(
          (c) => c.method === "Input.dispatchMouseEvent" && c.params?.type === "mousePressed",
        ),
      ).toBe(true);
    } finally {
      controller.dispose();
    }
  });
});
