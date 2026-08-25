import { describe, expect, it, vi } from "vitest";

import { recoverConfiguredRuns, recoverDocumentRuns } from "./runtime-recovery";

describe("recoverConfiguredRuns", () => {
  it("leaves interrupted runs paused when automatic recovery is disabled", async () => {
    const recover = vi.fn(async () => undefined);

    await recoverConfiguredRuns(async () => ({ resumeInterruptedRuns: false }), { recover });

    expect(recover).not.toHaveBeenCalled();
  });

  it("recovers interrupted runs when automatic recovery is enabled", async () => {
    const recover = vi.fn(async () => undefined);

    await recoverConfiguredRuns(async () => ({ resumeInterruptedRuns: true }), { recover });

    expect(recover).toHaveBeenCalledOnce();
  });

  it("resumes navigation runs after the replacement document binds even when automatic recovery is disabled", async () => {
    const recoverRun = vi.fn(async () => undefined);

    await recoverDocumentRuns({ recoverRun }, [{ id: "run-1" }, { id: "run-2" }]);

    expect(recoverRun).toHaveBeenCalledTimes(2);
    expect(recoverRun).toHaveBeenNthCalledWith(1, "run-1");
    expect(recoverRun).toHaveBeenNthCalledWith(2, "run-2");
  });

  it("resumes each rebound document run when automatic recovery is enabled", async () => {
    const recoverRun = vi.fn(async () => undefined);

    await recoverDocumentRuns({ recoverRun }, [{ id: "run-1" }, { id: "run-2" }]);

    expect(recoverRun).toHaveBeenCalledTimes(2);
    expect(recoverRun).toHaveBeenNthCalledWith(1, "run-1");
    expect(recoverRun).toHaveBeenNthCalledWith(2, "run-2");
  });
});
