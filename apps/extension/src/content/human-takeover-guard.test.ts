import { afterEach, describe, expect, it, vi } from "vitest";
import { COACH_STEP_EXECUTE_EVENT, type CoachStepExecuteDetail } from "./coach-overlay";
import { ContentPageExecutor } from "./executor";
import { createHumanTakeoverGuard } from "./human-takeover-guard";

describe("HumanTakeoverGuard", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    document.body.innerHTML = "";
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      value: "visible",
    });
  });

  it("pauses on deliberate foreground mouse movement and resumes when clicking 继续执行", async () => {
    const onStop = vi.fn();
    const guard = createHumanTakeoverGuard({
      document,
      window,
      onEmergencyStop: onStop,
      allowUntrustedEventsForTest: true,
      moveThresholdPx: 40,
    });
    try {
      guard.setActive(true);
      // Small jitter (< 40px) should not pause
      window.dispatchEvent(new MouseEvent("mousemove", { clientX: 100, clientY: 100 }));
      window.dispatchEvent(new MouseEvent("mousemove", { clientX: 115, clientY: 105 }));
      expect(guard.isPaused()).toBe(false);

      // Large movement (>= 40px) pauses
      window.dispatchEvent(new MouseEvent("mousemove", { clientX: 180, clientY: 120 }));
      expect(guard.isPaused()).toBe(true);

      let resumed = false;
      const waitPromise = guard.waitIfPaused().then(() => {
        resumed = true;
      });
      await Promise.resolve();
      expect(resumed).toBe(false);

      const resumeBtn = guard.root.shadowRoot?.querySelector<HTMLButtonElement>(".btn-resume");
      expect(resumeBtn).toBeTruthy();
      resumeBtn?.click();
      await waitPromise;
      expect(resumed).toBe(true);
      expect(guard.isPaused()).toBe(false);
      expect(onStop).not.toHaveBeenCalled();
    } finally {
      guard.dispose();
    }
  });

  it("stays 100% unblocked on hidden/background tabs", async () => {
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      value: "hidden",
    });
    const guard = createHumanTakeoverGuard({
      document,
      window,
      allowUntrustedEventsForTest: true,
    });
    try {
      guard.setActive(true);
      window.dispatchEvent(new MouseEvent("mousemove", { clientX: 10, clientY: 10 }));
      window.dispatchEvent(new MouseEvent("mousemove", { clientX: 300, clientY: 300 }));
      expect(guard.isPaused()).toBe(false);

      const target = document.createElement("button");
      document.body.appendChild(target);
      const started = Date.now();
      const proceed = await guard.previewAction(target, "点击", { durationMs: 600 });
      expect(proceed).toBe(true);
      expect(Date.now() - started).toBeLessThan(100);
    } finally {
      guard.dispose();
    }
  });

  it("aborts immediately on double Escape within 600ms and cancels in-flight ghost preview", async () => {
    const onStop = vi.fn();
    const guard = createHumanTakeoverGuard({
      document,
      window,
      onEmergencyStop: onStop,
      allowUntrustedEventsForTest: true,
      doubleEscWindowMs: 600,
    });
    try {
      guard.setActive(true);
      const target = document.createElement("button");
      target.getBoundingClientRect = () => new DOMRect(40, 60, 120, 36);
      document.body.appendChild(target);

      const previewPromise = guard.previewAction(target, "点击保存", { durationMs: 500 });
      // First Escape cancels ghost preview immediately
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
      await expect(previewPromise).resolves.toBe(false);
      expect(onStop).not.toHaveBeenCalled();

      // Second Escape triggers emergency stop
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
      expect(onStop).toHaveBeenCalledOnce();
      expect(guard.root.shadowRoot?.querySelector(".toast")?.textContent).toContain("已急停");
    } finally {
      guard.dispose();
    }
  });

  it("ignores agent-suppressed trusted pointer events while keeping double-Escape emergency stop live", () => {
    vi.useFakeTimers();
    const onStop = vi.fn();
    const guard = createHumanTakeoverGuard({
      document,
      window,
      onEmergencyStop: onStop,
      allowUntrustedEventsForTest: true,
      moveThresholdPx: 30,
    });
    try {
      guard.setActive(true);
      guard.suppressFor(2_000);

      // Simulated CDP pointerdown + mousemove must NOT pause the guard
      window.dispatchEvent(new MouseEvent("pointerdown", { clientX: 50, clientY: 50 }));
      window.dispatchEvent(new MouseEvent("mousemove", { clientX: 50, clientY: 50 }));
      window.dispatchEvent(new MouseEvent("mousemove", { clientX: 250, clientY: 250 }));
      expect(guard.isPaused()).toBe(false);

      // Once CDP input ends and trailing grace elapses, real human input pauses normally
      guard.endSuppression(200);
      vi.advanceTimersByTime(250);
      window.dispatchEvent(new MouseEvent("pointerdown", { clientX: 300, clientY: 300 }));
      expect(guard.isPaused()).toBe(true);

      // Double-Escape emergency stop still works even when suppressed
      guard.suppressFor(2_000);
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
      expect(onStop).toHaveBeenCalledOnce();
    } finally {
      guard.dispose();
      vi.useRealTimers();
    }
  });
});

describe("CoachOverlay via ContentPageExecutor guideOverlay command", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("renders numbered rings, dispatches coach execute event, and clears cleanly", async () => {
    document.body.innerHTML = `
      <button id="export-btn" type="button">导出报表</button>
      <button id="filter-btn" type="button">高级筛选</button>
    `;
    const exportBtn = document.getElementById("export-btn")!;
    exportBtn.getBoundingClientRect = () => new DOMRect(50, 80, 110, 36);
    const filterBtn = document.getElementById("filter-btn")!;
    filterBtn.getBoundingClientRect = () => new DOMRect(200, 80, 110, 36);

    const executor = new ContentPageExecutor(document, "coach-doc-1");
    const received: CoachStepExecuteDetail[] = [];
    const onExec = (event: Event) => {
      received.push((event as CustomEvent<CoachStepExecuteDetail>).detail);
    };
    window.addEventListener(COACH_STEP_EXECUTE_EVENT, onExec);
    try {
      const snap = executor.snapshot();
      const exportIdx = snap.nodes.find((n) => n.name === "导出报表")!.index;
      const filterIdx = snap.nodes.find((n) => n.name === "高级筛选")!.index;

      const shown = (await executor.execute({
        type: "guideOverlay",
        action: "show",
        title: "导出数据步骤",
        revision: snap.revision,
        steps: [
          { idx: filterIdx, label: "打开筛选", note: "先选择本月时间范围", allowExecute: true },
          { idx: exportIdx, label: "点击导出", note: "生成 CSV 下载", allowExecute: false },
        ],
      })) as { shown: number };
      expect(shown.shown).toBe(2);

      const overlayHost = document.getElementById("webassist-coach-overlay");
      expect(overlayHost).not.toBeNull();
      const rings = overlayHost?.shadowRoot?.querySelectorAll(".ring") ?? [];
      expect(rings.length).toBe(2);

      const execBtn = overlayHost?.shadowRoot?.querySelector<HTMLButtonElement>(".exec-btn");
      expect(execBtn).toBeTruthy();
      execBtn?.click();
      expect(received).toEqual([
        {
          stepNumber: 1,
          idx: filterIdx,
          label: "打开筛选",
          note: "先选择本月时间范围",
        },
      ]);

      const cleared = (await executor.execute({
        type: "guideOverlay",
        action: "clear",
      })) as { cleared: boolean };
      expect(cleared.cleared).toBe(true);
      expect(overlayHost?.shadowRoot?.querySelectorAll(".ring").length).toBe(0);
    } finally {
      window.removeEventListener(COACH_STEP_EXECUTE_EVENT, onExec);
      executor.dispose();
    }
  });
});
