import { describe, expect, it, vi } from "vitest";
import { KeyedRunLease } from "./run-lease";

describe("KeyedRunLease", () => {
  it("serializes operations per key and keeps other keys independent", async () => {
    const lease = new KeyedRunLease<string>();
    const order: string[] = [];
    const slow = lease.run("a", async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      order.push("a1");
      return 1;
    });
    const next = lease.run("a", async () => {
      order.push("a2");
      return 2;
    });
    const other = lease.run("b", async () => {
      order.push("b1");
      return 3;
    });
    await expect(Promise.all([slow, next, other])).resolves.toEqual([1, 2, 3]);
    expect(order).toEqual(["b1", "a1", "a2"]);
  });

  it("reports queue depth so a stalled operation is observable instead of silent", async () => {
    const depths: number[] = [];
    const lease = new KeyedRunLease<string>({
      queueDepthWarnAt: 2,
      onQueueDepth: (_key, depth) => depths.push(depth),
    });
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    // The first operation never settles until the gate opens, which is exactly the stall
    // that used to block every later call for this key with no signal at all.
    const stalled = lease.run("k", async () => {
      await gate;
      return "first";
    });
    const queued = [1, 2].map((index) => lease.run("k", async () => index));
    expect(lease.depth("k")).toBe(3);
    expect(depths).toEqual([3]);
    release();
    await expect(Promise.all([stalled, ...queued])).resolves.toEqual(["first", 1, 2]);
    expect(lease.depth("k")).toBe(0);
  });

  it("keeps the chain alive after a rejected operation", async () => {
    const lease = new KeyedRunLease<string>();
    await expect(
      lease.run("k", async () => {
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    await expect(lease.run("k", async () => "ok")).resolves.toBe("ok");
    expect(lease.depth("k")).toBe(0);
  });

  it("does not warn at or below the default threshold", async () => {
    const onQueueDepth = vi.fn();
    const lease = new KeyedRunLease<string>({ onQueueDepth });
    await Promise.all([1, 2, 3].map((n) => lease.run("k", async () => n)));
    expect(onQueueDepth).not.toHaveBeenCalled();
  });
});
