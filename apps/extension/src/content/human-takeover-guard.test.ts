import { afterEach, describe, expect, it, vi } from "vitest";
import { COACH_STEP_EXECUTE_EVENT, type CoachStepExecuteDetail } from "./coach-overlay";
import { ContentPageExecutor } from "./executor";
import { createHumanTakeoverGuard } from "./human-takeover-guard";

describe("HumanTakeoverGuard (coexistence-first + conflict-triggered modal)", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    document.body.innerHTML = "";
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      value: "visible",
    });
  });

  it("allows concurrent user mouse, click, wheel, and keyboard input without pausing or showing a bar", async () => {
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
      window.dispatchEvent(new MouseEvent("mousemove", { clientX: 50, clientY: 50 }));
      window.dispatchEvent(new MouseEvent("mousemove", { clientX: 250, clientY: 200 }));
      window.dispatchEvent(new MouseEvent("pointerdown", { clientX: 250, clientY: 200 }));
      window.dispatchEvent(new WheelEvent("wheel", { deltaY: 120 }));
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "a" }));

      expect(guard.isPaused()).toBe(false);
      expect(guard.getMode()).toBe("coexisting");
      expect(guard.hasRecentHumanActivity()).toBe(true);
      expect(guard.root.shadowRoot?.querySelector(".modal-backdrop.is-shown")).toBeNull();
      expect(guard.root.shadowRoot?.querySelector(".exclusive-wrap.is-shown")).toBeNull();

      await expect(guard.waitIfPaused()).resolves.toBeUndefined();
      expect(onStop).not.toHaveBeenCalled();
    } finally {
      guard.dispose();
    }
  });

  it("opens the exclusive-handover modal on human-interference failures and enters exclusive mode on 交给 Agent", async () => {
    vi.useFakeTimers();
    const onStop = vi.fn();
    const guard = createHumanTakeoverGuard({
      document,
      window,
      onEmergencyStop: onStop,
      allowUntrustedEventsForTest: true,
      interferenceThreshold: 2,
      failureDedupeWindowMs: 500,
    });
    try {
      guard.setActive(true);

      // 1st human interaction + failure: no premature popup
      window.dispatchEvent(new MouseEvent("pointerdown", { clientX: 120, clientY: 120 }));
      const first = guard.recordActionFailure({
        action: "click",
        code: "STALE_TARGET",
        message: "目标元素被遮挡",
      });
      expect(first).toEqual({
        humanInterference: true,
        promptOpened: false,
        mode: "coexisting",
      });
      expect(guard.isPaused()).toBe(false);

      // Deduplicated internal retry (120ms later) must NOT count as a second failure
      vi.advanceTimersByTime(120);
      const deduped = guard.recordActionFailure({
        action: "verifyElementHit",
        code: "STALE_TARGET",
        message: "目标元素被遮挡",
      });
      expect(deduped.promptOpened).toBe(false);
      expect(guard.isPaused()).toBe(false);

      // 2nd distinct human-interference failure triggers the modal
      vi.advanceTimersByTime(1_000);
      window.dispatchEvent(new WheelEvent("wheel", { deltaY: 180 }));
      const second = guard.recordActionFailure({
        action: "verifyElementFocus",
        code: "STALE_TARGET",
        message: "输入焦点已变化",
      });
      expect(second).toEqual({
        humanInterference: true,
        promptOpened: true,
        reason: "human_interference",
        mode: "prompting",
      });
      expect(guard.isPaused()).toBe(true);

      const modal = guard.root.shadowRoot?.querySelector(".modal-backdrop");
      expect(modal?.classList.contains("is-shown")).toBe(true);
      expect(guard.root.shadowRoot?.querySelector(".modal-title")?.textContent).toContain(
        "需要暂时独占当前页面",
      );
      expect(guard.root.shadowRoot?.querySelector(".modal-detail")?.textContent).toContain(
        "输入焦点已变化",
      );

      let resumed = false;
      const waitPromise = guard.waitIfPaused().then(() => {
        resumed = true;
      });
      await Promise.resolve();
      expect(resumed).toBe(false);

      // Accept handover -> enters exclusive mode and resumes Agent
      const handoverBtn = guard.root.shadowRoot?.querySelector<HTMLButtonElement>(".btn-handover");
      expect(handoverBtn).toBeTruthy();
      handoverBtn?.click();
      await waitPromise;
      expect(resumed).toBe(true);
      expect(guard.isPaused()).toBe(false);
      expect(guard.getMode()).toBe("exclusive");
      expect(modal?.classList.contains("is-shown")).toBe(false);
      expect(
        guard.root.shadowRoot?.querySelector(".exclusive-wrap")?.classList.contains("is-shown"),
      ).toBe(true);

      // Accidental click during exclusive mode shows gentle reminder toast without pausing
      window.dispatchEvent(new MouseEvent("pointerdown", { clientX: 80, clientY: 80 }));
      expect(guard.isPaused()).toBe(false);
      expect(guard.root.shadowRoot?.querySelector(".toast")?.textContent).toContain(
        "页面已交给 Agent",
      );

      // Clicking 退出独占 returns cleanly to coexisting mode
      const exitBtn =
        guard.root.shadowRoot?.querySelector<HTMLButtonElement>(".btn-exit-exclusive");
      exitBtn?.click();
      expect(guard.getMode()).toBe("coexisting");
      expect(
        guard.root.shadowRoot?.querySelector(".exclusive-wrap")?.classList.contains("is-shown"),
      ).toBe(false);
      expect(onStop).not.toHaveBeenCalled();
    } finally {
      guard.dispose();
    }
  });

  it("opens the modal after repeated failures even without detected human DOM events, and resets on success", () => {
    vi.useFakeTimers();
    const guard = createHumanTakeoverGuard({
      document,
      window,
      allowUntrustedEventsForTest: true,
      repeatedFailureThreshold: 3,
      failureDedupeWindowMs: 500,
    });
    try {
      guard.setActive(true);

      // PERMISSION_DENIED should never count toward interference/failure prompts
      expect(
        guard.recordActionFailure({ code: "PERMISSION_DENIED", message: "需要审批" }).promptOpened,
      ).toBe(false);

      // 2 failures followed by a clean write success resets the counter
      expect(guard.recordActionFailure({ code: "STALE_TARGET", message: "f1" }).promptOpened).toBe(
        false,
      );
      vi.advanceTimersByTime(1_000);
      expect(guard.recordActionFailure({ code: "STALE_TARGET", message: "f2" }).promptOpened).toBe(
        false,
      );
      guard.recordActionSuccess();

      // Now requires 3 fresh failures to trigger repeated_failures modal
      vi.advanceTimersByTime(1_000);
      expect(guard.recordActionFailure({ code: "NOT_FOUND", message: "r1" }).promptOpened).toBe(
        false,
      );
      vi.advanceTimersByTime(1_000);
      expect(guard.recordActionFailure({ code: "STALE_TARGET", message: "r2" }).promptOpened).toBe(
        false,
      );
      vi.advanceTimersByTime(1_000);
      const third = guard.recordActionFailure({ code: "STALE_TARGET", message: "r3" });
      expect(third).toEqual({
        humanInterference: false,
        promptOpened: true,
        reason: "repeated_failures",
        mode: "prompting",
      });
      expect(guard.root.shadowRoot?.querySelector(".modal-title")?.textContent).toContain(
        "当前页面需要完全交给 Agent",
      );
    } finally {
      guard.dispose();
    }
  });

  it("dismisses modal via Escape or 继续共同操作 with cooldown, and supports explicit requestExclusiveControl", async () => {
    vi.useFakeTimers();
    const guard = createHumanTakeoverGuard({
      document,
      window,
      allowUntrustedEventsForTest: true,
      repeatedFailureThreshold: 1,
      dismissCooldownMs: 15_000,
    });
    try {
      guard.setActive(true);

      // Trigger modal then dismiss with Escape
      expect(
        guard.recordActionFailure({ code: "STALE_TARGET", message: "fail" }).promptOpened,
      ).toBe(true);
      expect(guard.isPaused()).toBe(true);
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
      expect(guard.isPaused()).toBe(false);
      expect(guard.getMode()).toBe("coexisting");

      // During cooldown, failures do not spam the modal
      vi.advanceTimersByTime(2_000);
      expect(
        guard.recordActionFailure({ code: "STALE_TARGET", message: "fail2" }).promptOpened,
      ).toBe(false);

      // Explicit requestExclusiveControl opens modal and resolves with user choice
      const reqPromise = guard.requestExclusiveControl({
        reason: "agent_requested",
        detail: "表单焦点频繁丢失",
      });
      expect(guard.isPaused()).toBe(true);
      expect(guard.root.shadowRoot?.querySelector(".modal-detail")?.textContent).toContain(
        "表单焦点频繁丢失",
      );
      guard.root.shadowRoot?.querySelector<HTMLButtonElement>(".btn-handover")?.click();
      await expect(reqPromise).resolves.toEqual({
        granted: true,
        mode: "exclusive",
        reason: "agent_requested",
      });

      // Clearing active run exits exclusive mode cleanly
      guard.setActive(false);
      expect(guard.getMode()).toBe("coexisting");
      expect(
        guard.root.shadowRoot?.querySelector(".exclusive-wrap")?.classList.contains("is-shown"),
      ).toBe(false);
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
      repeatedFailureThreshold: 1,
    });
    try {
      guard.setActive(true);
      window.dispatchEvent(new MouseEvent("pointerdown", { clientX: 50, clientY: 50 }));
      const outcome = guard.recordActionFailure({ code: "STALE_TARGET", message: "hidden" });
      expect(outcome.promptOpened).toBe(false);
      expect(guard.isPaused()).toBe(false);

      await expect(guard.requestExclusiveControl({ reason: "agent_requested" })).resolves.toEqual({
        granted: true,
        mode: "background_tab",
        reason: "agent_requested",
      });
    } finally {
      guard.dispose();
    }
  });

  it("ignores agent-suppressed CDP events while keeping double-Escape emergency stop live", () => {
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

      // Simulated CDP pointerdown + mousemove must NOT count as human activity
      window.dispatchEvent(new MouseEvent("pointerdown", { clientX: 50, clientY: 50 }));
      window.dispatchEvent(new MouseEvent("mousemove", { clientX: 50, clientY: 50 }));
      window.dispatchEvent(new MouseEvent("mousemove", { clientX: 250, clientY: 250 }));
      expect(guard.hasRecentHumanActivity()).toBe(false);
      expect(guard.isPaused()).toBe(false);

      // Once CDP suppression ends and grace elapses, real human input is tracked passively
      guard.endSuppression(200);
      vi.advanceTimersByTime(250);
      window.dispatchEvent(new MouseEvent("pointerdown", { clientX: 300, clientY: 300 }));
      expect(guard.hasRecentHumanActivity()).toBe(true);
      expect(guard.isPaused()).toBe(false);

      // Double-Escape emergency stop still works even when suppressed
      guard.suppressFor(2_000);
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
      expect(onStop).toHaveBeenCalledOnce();
      expect(guard.root.shadowRoot?.querySelector(".toast")?.textContent).toContain("已急停");
    } finally {
      guard.dispose();
    }
  });
});

describe("ContentPageExecutor conflict-triggered exclusive control integration", () => {
  afterEach(() => {
    vi.useRealTimers();
    document.body.innerHTML = "";
  });

  it("opens exclusive-control modal after repeated action failures even with interleaved snapshots, and pauses next snapshot until handed over", async () => {
    vi.useFakeTimers();
    document.body.innerHTML = `<button id="btn" type="button">保存</button>`;
    const executor = new ContentPageExecutor(document, "exclusive-doc-1");
    try {
      executor.operationPointerSource.update({ active: true, phase: "tool" }, {});

      // 3 repeated failures with interleaved snapshots (snapshots must NOT reset the failure counter)
      for (let i = 0; i < 3; i += 1) {
        await executor.execute({ type: "snapshot" });
        await expect(
          executor.execute({ type: "click", index: 999, revision: 1 }),
        ).rejects.toThrow();
        if (i < 2) vi.advanceTimersByTime(1_000);
      }

      const guardHost = document.getElementById("webassist-human-takeover-guard");
      expect(guardHost).not.toBeNull();
      const modalBackdrop = guardHost?.shadowRoot?.querySelector(".modal-backdrop");
      expect(modalBackdrop?.classList.contains("is-shown")).toBe(true);

      // Next snapshot waits while the exclusive-control modal is open
      let snapshotDone = false;
      const snapPromise = executor.execute({ type: "snapshot" }).then(() => {
        snapshotDone = true;
      });
      await Promise.resolve();
      await Promise.resolve();
      expect(snapshotDone).toBe(false);

      // Clicking 交给 Agent closes the modal and lets the snapshot proceed
      guardHost?.shadowRoot?.querySelector<HTMLButtonElement>(".btn-handover")?.click();
      await snapPromise;
      expect(snapshotDone).toBe(true);
      expect(
        guardHost?.shadowRoot?.querySelector(".exclusive-wrap")?.classList.contains("is-shown"),
      ).toBe(true);
    } finally {
      executor.dispose();
    }
  });

  it("handles explicit exclusiveControl request command via executor", async () => {
    const executor = new ContentPageExecutor(document, "exclusive-doc-2");
    try {
      executor.operationPointerSource.update({ active: true, phase: "tool" }, {});
      const reqPromise = executor.execute({
        type: "exclusiveControl",
        action: "request",
        reason: "agent_requested",
        detail: "用户正在连续滚动页面",
      });
      await Promise.resolve();
      const guardHost = document.getElementById("webassist-human-takeover-guard");
      expect(
        guardHost?.shadowRoot?.querySelector(".modal-backdrop")?.classList.contains("is-shown"),
      ).toBe(true);
      guardHost?.shadowRoot?.querySelector<HTMLButtonElement>(".btn-coexist")?.click();
      await expect(reqPromise).resolves.toEqual({
        granted: false,
        mode: "coexisting",
        reason: "agent_requested",
      });
    } finally {
      executor.dispose();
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
