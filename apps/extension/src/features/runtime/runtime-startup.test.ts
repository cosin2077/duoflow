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
    const gate = new RuntimeStartupGate(reconcile, startScheduler, scheduleRetry);

    await expect(gate.ensureReady()).rejects.toThrow("temporary storage failure");
    expect(scheduleRetry).toHaveBeenCalledOnce();
    await expect(gate.ensureReady()).resolves.toBeUndefined();

    expect(reconcile).toHaveBeenCalledTimes(2);
    expect(startScheduler).toHaveBeenCalledOnce();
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
