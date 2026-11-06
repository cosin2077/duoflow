import { afterEach, describe, expect, it, vi } from "vitest";

import { abortableDelay } from "./abortable-delay";

afterEach(() => vi.useRealTimers());

describe("abortableDelay", () => {
  it("rejects an already aborted signal without scheduling a timer", async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const reason = new DOMException("Stopped", "AbortError");
    controller.abort(reason);

    await expect(abortableDelay(100, controller.signal)).rejects.toBe(reason);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("cancels the pending timer when the signal aborts", async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const reason = new DOMException("Stopped", "AbortError");
    const pending = abortableDelay(100, controller.signal);

    expect(vi.getTimerCount()).toBe(1);
    controller.abort(reason);

    await expect(pending).rejects.toBe(reason);
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(200);
  });

  it("settles once when the delay finishes before a later abort", async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const pending = abortableDelay(100, controller.signal);

    await vi.advanceTimersByTimeAsync(100);
    await expect(pending).resolves.toBeUndefined();

    controller.abort();
    expect(vi.getTimerCount()).toBe(0);
  });
});
