import { afterEach, describe, expect, it, vi } from "vitest";
import type { SkillRecordingState } from "./skill-recording";
import { createSkillRecordingBar } from "./skill-recording-bar";

function makeState(overrides: Partial<SkillRecordingState> = {}): SkillRecordingState {
  return {
    schemaVersion: 1,
    id: "skill_demo_1",
    conversationId: "conv_1",
    goal: "导出日报",
    status: "recording",
    origin: "https://example.test",
    pageUrl: "https://example.test/dashboard",
    startedAt: 1,
    updatedAt: 2,
    steps: [
      {
        action: "click",
        instruction: "点击“导出”",
        at: 2,
      },
    ],
    incomplete: false,
    droppedSteps: 0,
    warnings: [],
    ...overrides,
  };
}

describe("createSkillRecordingBar", () => {
  afterEach(() => {
    document.getElementById("webassist-skill-recording-bar")?.remove();
  });

  it("shows live step count, toggles pause/resume, finishes, and hides on stop/null", () => {
    const onPause = vi.fn();
    const onResume = vi.fn();
    const onFinish = vi.fn();
    const onCancel = vi.fn();
    const bar = createSkillRecordingBar({ document, onPause, onResume, onFinish, onCancel });
    try {
      expect(bar.root.hidden).toBe(true);
      const recording = makeState();
      bar.update(recording);
      expect(bar.root.hidden).toBe(false);
      expect(bar.root.dataset.waOwned).toBe("duoflow");
      const shadow = bar.root.shadowRoot;
      expect(shadow).not.toBeNull();
      expect(shadow?.querySelector(".label")?.textContent).toBe(
        "演示录制中 · 已记录 1 步 · 导出日报",
      );

      shadow?.querySelector<HTMLButtonElement>(".toggle")?.click();
      expect(onPause).toHaveBeenCalledOnce();

      bar.update(makeState({ steps: [] }));
      const finishBtn = shadow?.querySelector<HTMLButtonElement>(".finish");
      expect(finishBtn?.disabled).toBe(true);
      finishBtn?.click();
      expect(onFinish).not.toHaveBeenCalled();

      const paused = makeState({ status: "paused" });
      bar.update(paused);
      expect(finishBtn?.disabled).toBe(false);
      expect(shadow?.querySelector(".label")?.textContent).toContain("录制已暂停");
      shadow?.querySelector<HTMLButtonElement>(".toggle")?.click();
      expect(onResume).toHaveBeenCalledOnce();

      finishBtn?.click();
      expect(onFinish).toHaveBeenCalledWith(paused);

      shadow?.querySelector<HTMLButtonElement>(".cancel")?.click();
      expect(onCancel).toHaveBeenCalledOnce();

      bar.update(makeState({ status: "stopped" }));
      expect(bar.root.hidden).toBe(true);
    } finally {
      bar.dispose();
    }
  });
});
