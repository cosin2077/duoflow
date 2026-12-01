// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createSkillRecordingTelemetry,
  type SkillRecordingTelemetryBatch,
} from "./skill-recording-telemetry";

afterEach(() => {
  document.body.innerHTML = "";
  vi.useRealTimers();
});

function mockRect(el: Element, rect: { left: number; top: number; width: number; height: number }) {
  vi.spyOn(el, "getBoundingClientRect").mockReturnValue({
    x: rect.left,
    y: rect.top,
    left: rect.left,
    top: rect.top,
    width: rect.width,
    height: rect.height,
    right: rect.left + rect.width,
    bottom: rect.top + rect.height,
    toJSON: () => ({}),
  } as DOMRect);
}

describe("createSkillRecordingTelemetry", () => {
  it("assigns stable element IDs across snapshots, marks sensitive inputs, and captures clicks/hover/right-click", () => {
    vi.useFakeTimers();
    const batches: SkillRecordingTelemetryBatch[] = [];
    document.body.innerHTML = `
      <button id="export-btn">导出</button>
      <input id="pwd" type="password" value="secret123" />
    `;
    const btn = document.getElementById("export-btn");
    const pwd = document.getElementById("pwd");
    if (!btn || !pwd) throw new Error("missing test elements");
    mockRect(btn, { left: 100, top: 80, width: 120, height: 36 });
    mockRect(pwd, { left: 100, top: 150, width: 200, height: 32 });

    const telemetry = createSkillRecordingTelemetry({
      document,
      window,
      onFlush: (batch) => batches.push(batch),
      now: () => Date.now(),
    });

    const startTime = Date.now();
    telemetry.start(startTime);

    // Initial DOM Set snapshot emitted immediately
    const snap1 = batches.find((b) => b.domSnapshot)?.domSnapshot;
    expect(snap1).toBeDefined();
    const btnEntry1 = snap1?.elements.find((el) => el.selector === "#export-btn");
    const pwdEntry1 = snap1?.elements.find((el) => el.selector === "#pwd");
    expect(btnEntry1?.id).toBeGreaterThan(0);
    expect(pwdEntry1?.sensitive).toBe(true);

    // Simulate pointer move + hover dwell >= 350ms
    const moveEv = new MouseEvent("pointermove", { bubbles: true, clientX: 140, clientY: 96 });
    btn.dispatchEvent(moveEv);
    vi.advanceTimersByTime(420);

    // Simulate click & right-click
    btn.dispatchEvent(
      new MouseEvent("click", { bubbles: true, clientX: 140, clientY: 96, button: 0 }),
    );
    btn.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, clientX: 140, clientY: 96, button: 2 }),
    );

    telemetry.captureSnapshotNow();
    telemetry.dispose();

    const allEvents = batches.flatMap((b) => b.pointerEvents ?? []);
    expect(allEvents.some((ev) => ev.kind === "hover" && ev.elementId === btnEntry1?.id)).toBe(
      true,
    );
    expect(allEvents.some((ev) => ev.kind === "click" && ev.elementId === btnEntry1?.id)).toBe(
      true,
    );
    expect(
      allEvents.some((ev) => ev.kind === "right_click" && ev.elementId === btnEntry1?.id),
    ).toBe(true);

    // Same DOM element retained identical ID in later snapshots
    const lastSnap = [...batches].reverse().find((b) => b.domSnapshot)?.domSnapshot;
    const btnEntry2 = lastSnap?.elements.find((el) => el.selector === "#export-btn");
    expect(btnEntry2?.id).toBe(btnEntry1?.id);
  });
});
