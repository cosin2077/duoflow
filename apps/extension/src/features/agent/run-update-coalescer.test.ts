import { describe, expect, it, vi } from "vitest";
import { createRunUpdateCoalescer } from "./run-update-coalescer";

describe("createRunUpdateCoalescer", () => {
  it("delivers at most one update per run id within the coalesce window", async () => {
    vi.useFakeTimers();
    try {
      const seen: string[] = [];
      const coalescer = createRunUpdateCoalescer(120, (runs) => {
        seen.push(...runs.map(({ run }) => run.id));
      });
      coalescer.push({ id: "run-a" } as never);
      coalescer.push({ id: "run-a" } as never, "transcript_updated");
      coalescer.push({ id: "run-b" } as never);
      expect(seen).toEqual([]);
      await vi.advanceTimersByTimeAsync(120);
      expect(seen).toEqual(["run-a", "run-b"]);
      coalescer.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps delivering after the first window and drops the timer on dispose", async () => {
    vi.useFakeTimers();
    try {
      const seen: string[] = [];
      const coalescer = createRunUpdateCoalescer(120, (runs) => {
        seen.push(...runs.map(({ run }) => run.id));
      });
      coalescer.push({ id: "run-a" } as never);
      await vi.advanceTimersByTimeAsync(120);
      expect(seen).toEqual(["run-a"]);
      coalescer.push({ id: "run-a" } as never);
      await vi.advanceTimersByTimeAsync(120);
      expect(seen).toEqual(["run-a", "run-a"]);
      coalescer.dispose();
      coalescer.push({ id: "run-a" } as never);
      await vi.advanceTimersByTimeAsync(120);
      expect(seen).toEqual(["run-a", "run-a"]);
    } finally {
      vi.useRealTimers();
    }
  });
});
