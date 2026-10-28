import { afterEach, describe, expect, it, vi } from "vitest";
import { onPortDisconnect } from "./port-disconnect";

afterEach(() => vi.unstubAllGlobals());

describe("onPortDisconnect", () => {
  it("consumes lastError before invoking cleanup and returns the removable listener", () => {
    const order: string[] = [];
    vi.stubGlobal("chrome", {
      runtime: {
        get lastError() {
          order.push("error");
          return {};
        },
      },
    });
    const listeners = new Set<() => void>();
    const port = {
      onDisconnect: {
        addListener: (listener: () => void) => {
          listeners.add(listener);
        },
        removeListener: (listener: () => void) => {
          listeners.delete(listener);
        },
      },
    };
    const listener = onPortDisconnect(port, () => {
      order.push("cleanup");
    });
    for (const disconnect of listeners) disconnect();
    expect(order).toEqual(["error", "cleanup"]);
    port.onDisconnect.removeListener(listener);
    expect(listeners.size).toBe(0);
  });

  it("still cleans up after the extension context is invalidated", () => {
    vi.stubGlobal("chrome", {
      get runtime() {
        throw new Error("context invalidated");
      },
    });
    const cleanup = vi.fn();
    const listener = onPortDisconnect(
      { onDisconnect: { addListener: vi.fn(), removeListener: vi.fn() } },
      cleanup,
    );
    expect(listener).not.toThrow();
    expect(cleanup).toHaveBeenCalledOnce();
  });
});
