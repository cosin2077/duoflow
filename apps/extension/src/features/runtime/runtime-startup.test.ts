import { describe, expect, it, vi } from "vitest";

import { RuntimeStartupGate } from "./runtime-startup";

describe("RuntimeStartupGate", () => {
  it("retries reconciliation after a transient startup failure", async () => {
    const reconcile = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(new Error("temporary storage failure"))
      .mockResolvedValue(undefined);
    const startScheduler = vi.fn(async () => undefined);
    const scheduleRetry = vi.fn(async () => undefined);
    const onError = vi.fn();
    const gate = new RuntimeStartupGate(reconcile, startScheduler, scheduleRetry, onError);

    await expect(gate.ensureReady()).rejects.toThrow("temporary storage failure");
    expect(scheduleRetry).toHaveBeenCalledOnce();
    expect(onError).toHaveBeenCalledWith(expect.any(Error), "startup");
    await expect(gate.ensureReady()).resolves.toBeUndefined();

    expect(reconcile).toHaveBeenCalledTimes(2);
    expect(startScheduler).toHaveBeenCalledOnce();
  });

  it("reports retry scheduling failures without replacing the startup error", async () => {
    const startupError = new Error("storage unavailable");
    const retryError = new Error("alarms unavailable");
    const onError = vi.fn();
    const gate = new RuntimeStartupGate(
      async () => Promise.reject(startupError),
      async () => undefined,
      async () => Promise.reject(retryError),
      onError,
    );

    await expect(gate.ensureReady()).rejects.toBe(startupError);
    expect(onError.mock.calls).toEqual([
      [startupError, "startup"],
      [retryError, "retry-schedule"],
    ]);
  });

  it("shares one successful startup across concurrent and later callers", async () => {
    let finishReconciliation: (() => void) | undefined;
    const reconcile = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finishReconciliation = resolve;
        }),
    );
    const startScheduler = vi.fn(async () => undefined);
    const gate = new RuntimeStartupGate(reconcile, startScheduler);

    const first = gate.ensureReady();
    const second = gate.ensureReady();
    finishReconciliation?.();
    await Promise.all([first, second]);
    await gate.ensureReady();

    expect(reconcile).toHaveBeenCalledOnce();
    expect(startScheduler).toHaveBeenCalledOnce();
  });
});
