import { describe, expect, it, vi } from "vitest";

import { finalizeRunStorageWithin } from "./run-finalization";

describe("finalizeRunStorageWithin", () => {
  it("runs verify, persist, flush, and release in strict order", async () => {
    const calls: string[] = [];
    await expect(
      finalizeRunStorageWithin({
        verifyLease: async () => {
          calls.push("verify");
          return true;
        },
        persist: async () => {
          calls.push("persist");
          return true;
        },
        flush: async () => {
          calls.push("flush");
          return true;
        },
        releaseLease: async () => {
          calls.push("release");
          return true;
        },
      }),
    ).resolves.toMatchObject({ ok: true, persisted: true, released: true });
    expect(calls).toEqual(["verify", "persist", "flush", "release"]);
  });

  it("skips every write when the conversation lease is no longer valid", async () => {
    const calls: string[] = [];
    await expect(
      finalizeRunStorageWithin({
        verifyLease: async () => {
          calls.push("verify");
          return false;
        },
        persist: async () => {
          calls.push("persist");
          return true;
        },
        flush: async () => {
          calls.push("flush");
          return true;
        },
        releaseLease: async () => {
          calls.push("release");
          return true;
        },
      }),
    ).resolves.toEqual({
      ok: false,
      stage: "verify",
      leaseValid: false,
      persisted: false,
      released: false,
      timedOut: false,
    });
    expect(calls).toEqual(["verify"]);
  });

  it("shares one deadline and never releases after a flush timeout", async () => {
    vi.useFakeTimers();
    const calls: string[] = [];
    const pending = finalizeRunStorageWithin({
      timeoutMs: 30,
      verifyLease: async () => {
        calls.push("verify");
        return true;
      },
      persist: async () => {
        calls.push("persist");
        return true;
      },
      flush: async () => {
        calls.push("flush");
        return new Promise<boolean>(() => undefined);
      },
      releaseLease: async () => {
        calls.push("release");
        return true;
      },
    });
    await vi.advanceTimersByTimeAsync(30);

    await expect(pending).resolves.toMatchObject({
      ok: false,
      stage: "flush",
      timedOut: true,
      persisted: false,
    });
    expect(calls).toEqual(["verify", "persist", "flush"]);
    vi.useRealTimers();
  });

  it("stops when a required persistence step explicitly rejects", async () => {
    const calls: string[] = [];
    await expect(
      finalizeRunStorageWithin({
        verifyLease: async () => {
          calls.push("verify");
          return true;
        },
        persist: async () => {
          calls.push("persist");
          return false;
        },
        flush: async () => {
          calls.push("flush");
          return true;
        },
        releaseLease: async () => {
          calls.push("release");
          return true;
        },
      }),
    ).resolves.toMatchObject({ ok: false, stage: "persist", timedOut: false });
    expect(calls).toEqual(["verify", "persist"]);
  });

  it("preserves a storage exception and does not flush or release", async () => {
    const calls: string[] = [];
    const storageError = new Error("storage unavailable");
    await expect(
      finalizeRunStorageWithin({
        verifyLease: async () => {
          calls.push("verify");
          return true;
        },
        persist: async () => {
          calls.push("persist");
          throw storageError;
        },
        flush: async () => {
          calls.push("flush");
          return true;
        },
        releaseLease: async () => {
          calls.push("release");
          return true;
        },
      }),
    ).resolves.toMatchObject({
      ok: false,
      stage: "persist",
      leaseValid: true,
      persisted: false,
      released: false,
      timedOut: false,
      error: storageError,
    });
    expect(calls).toEqual(["verify", "persist"]);
  });

  it("reports release failure as persisted without retrying the database delete", async () => {
    await expect(
      finalizeRunStorageWithin({
        verifyLease: async () => true,
        persist: async () => true,
        flush: async () => true,
        releaseLease: async () => false,
      }),
    ).resolves.toMatchObject({
      ok: false,
      stage: "release",
      persisted: true,
      released: false,
    });
  });
});
