import { afterEach, describe, expect, it, vi } from "vitest";
import type { PageCommand } from "../../features/page-control/types";
import {
  PAGE_COMMAND_PORT,
  registerPageCommandPort,
  sendPageVerification,
} from "./page-command-port";
import type { ClientRuntimePort } from "./streams";

function events<T extends (...args: never[]) => void>() {
  const listeners = new Set<T>();
  return {
    addListener: (listener: T) => {
      listeners.add(listener);
    },
    removeListener: (listener: T) => {
      listeners.delete(listener);
    },
    emit: (...args: Parameters<T>) => {
      for (const listener of [...listeners]) listener(...args);
    },
    count: () => listeners.size,
  };
}
function pair() {
  const leftMessages = events<(value: unknown) => void>(),
    rightMessages = events<(value: unknown) => void>();
  const leftDisconnect = events<() => void>(),
    rightDisconnect = events<() => void>();
  let closed = false;
  const disconnect = () => {
    if (closed) return;
    closed = true;
    leftDisconnect.emit();
    rightDisconnect.emit();
  };
  const left: ClientRuntimePort = {
    name: PAGE_COMMAND_PORT,
    onMessage: leftMessages,
    onDisconnect: leftDisconnect,
    disconnect,
    postMessage: (value) => {
      if (!closed) rightMessages.emit(value);
    },
  };
  const right: ClientRuntimePort = {
    name: PAGE_COMMAND_PORT,
    onMessage: rightMessages,
    onDisconnect: rightDisconnect,
    disconnect,
    postMessage: (value) => {
      if (!closed) leftMessages.emit(value);
    },
  };
  return {
    left,
    right,
    leftMessages,
    rightMessages,
    leftDisconnect,
    rightDisconnect,
    closed: () => closed,
  };
}
const target = { tabId: 1, frameId: 0, documentId: "fixture-doc" };
const command: PageCommand = {
  type: "verifyCode",
  kind: "javascript",
  source: "void 0;",
  timeout: 8000,
  visual: false,
};
afterEach(() => vi.useRealTimers());

describe("document-bound cancellable verification port", () => {
  it("cancels the exact in-flight operation by disconnect and ignores late completion", async () => {
    vi.useFakeTimers();
    const ports = pair();
    const controller = new AbortController();
    const reason = new Error("Fixture stopped");
    let executionSignal: AbortSignal | undefined;
    let complete: ((value: unknown) => void) | undefined;
    const execute = vi.fn(async (_command, signal: AbortSignal) => {
      executionSignal = signal;
      return new Promise((resolve) => {
        complete = resolve;
      });
    });
    registerPageCommandPort(ports.right, target.documentId, execute);
    const pending = sendPageVerification(
      () => ports.left,
      target,
      command,
      controller.signal,
    ).catch((error) => error);
    expect(executionSignal?.aborted).toBe(false);
    controller.abort(reason);
    expect(await pending).toBe(reason);
    expect(executionSignal?.aborted).toBe(true);
    complete?.({ success: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(execute).toHaveBeenCalledOnce();
    expect(ports.closed()).toBe(true);
    expect(ports.leftMessages.count() + ports.rightMessages.count()).toBe(0);
    expect(ports.leftDisconnect.count() + ports.rightDisconnect.count()).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });
  it("returns an actual result and closes the connection without leaking listeners", async () => {
    vi.useFakeTimers();
    const ports = pair();
    registerPageCommandPort(ports.right, target.documentId, async () => ({
      errors: [],
      timedOut: false,
    }));
    expect(await sendPageVerification(() => ports.left, target, command)).toEqual({
      errors: [],
      timedOut: false,
    });
    expect(ports.closed()).toBe(true);
    expect(ports.leftMessages.count() + ports.rightMessages.count()).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });
  it("allows cancellable sandbox capture scrolling on its dedicated command port", async () => {
    vi.useFakeTimers();
    const ports = pair();
    const scroll: PageCommand = {
      type: "scrollVerification",
      id: "preview-1",
      left: 0,
      top: 300,
    };
    const execute = vi.fn(async (command: PageCommand) => ({ type: command.type }));
    registerPageCommandPort(ports.right, target.documentId, execute);
    await expect(sendPageVerification(() => ports.left, target, scroll)).resolves.toEqual({
      type: "scrollVerification",
    });
    expect(execute).toHaveBeenCalledWith(scroll, expect.any(AbortSignal));
    expect(ports.closed()).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });
  it("acknowledges a successful preview before closing without cancelling it", async () => {
    const ports = pair();
    let executionSignal: AbortSignal | undefined;
    registerPageCommandPort(ports.right, target.documentId, async (_command, signal) => {
      executionSignal = signal;
      return {
        errors: [],
        timedOut: false,
        preview: { id: "preview", rect: { x: 0, y: 0, width: 10, height: 10 } },
      };
    });
    await expect(sendPageVerification(() => ports.left, target, command)).resolves.toMatchObject({
      preview: { id: "preview" },
    });
    expect(ports.closed()).toBe(true);
    expect(executionSignal?.aborted).toBe(false);
  });
  it("rejects stale documents and write commands before execution", async () => {
    for (const input of [
      { target: { ...target, documentId: "old" }, command },
      { target, command: { type: "input", index: 1, value: "should not write" } as PageCommand },
    ]) {
      const ports = pair();
      const execute = vi.fn(async () => undefined);
      registerPageCommandPort(ports.right, target.documentId, execute);
      await expect(
        sendPageVerification(() => ports.left, input.target, input.command),
      ).rejects.toMatchObject({ code: "STALE_TARGET" });
      expect(execute).not.toHaveBeenCalled();
    }
  });
  it("does not open a connection for pre-cancelled requests", () => {
    const controller = new AbortController();
    const connect = vi.fn();
    controller.abort(new Error("Already stopped"));
    expect(() => sendPageVerification(connect, target, command, controller.signal)).toThrow(
      "Already stopped",
    );
    expect(connect).not.toHaveBeenCalled();
  });
  it("times out stalled operations and cancels the content executor", async () => {
    vi.useFakeTimers();
    const ports = pair();
    let executionSignal: AbortSignal | undefined;
    registerPageCommandPort(ports.right, target.documentId, async (_command, signal) => {
      executionSignal = signal;
      return new Promise(() => undefined);
    });
    const outcome = sendPageVerification(() => ports.left, target, command).catch((error) => error);
    await vi.advanceTimersByTimeAsync(15000);
    expect(await outcome).toMatchObject({ name: "TimeoutError" });
    expect(executionSignal?.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });
});
