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

  it("isolates host sizing and clamps dragged positions inside the visible viewport across resizes", () => {
    const bar = createSkillRecordingBar({
      document,
      onPause: vi.fn(),
      onResume: vi.fn(),
      onFinish: vi.fn(),
      onCancel: vi.fn(),
    });
    const originalInnerWidth = window.innerWidth;
    const originalInnerHeight = window.innerHeight;
    try {
      vi.stubGlobal("innerWidth", 1200);
      vi.stubGlobal("innerHeight", 800);
      bar.update(makeState());

      const styleText = bar.root.shadowRoot?.querySelector("style")?.textContent ?? "";
      expect(styleText).toContain("all:initial!important");
      expect(styleText).toContain("box-sizing:border-box!important");
      expect(styleText).toContain("max-width:calc(100vw - 16px)!important");
      expect(styleText).toContain(':host([data-positioned="1"]){left:var(--wa-rec-left)!important');

      const innerBar = bar.root.shadowRoot?.querySelector<HTMLElement>(".bar");
      if (!innerBar) throw new Error("missing bar element");
      vi.spyOn(bar.root, "getBoundingClientRect").mockReturnValue(new DOMRect(400, 740, 380, 40));
      vi.spyOn(innerBar, "getBoundingClientRect").mockReturnValue(new DOMRect(400, 740, 380, 40));

      // Drag far past the bottom-right corner.
      innerBar.dispatchEvent(
        new MouseEvent("pointerdown", { clientX: 450, clientY: 750, bubbles: true }),
      );
      window.dispatchEvent(new MouseEvent("pointermove", { clientX: 2000, clientY: 1800 }));
      window.dispatchEvent(new MouseEvent("pointerup"));

      expect(bar.root.dataset.positioned).toBe("1");
      expect(bar.root.style.getPropertyValue("--wa-rec-left")).toBe(`${1200 - 380 - 8}px`);
      expect(bar.root.style.getPropertyValue("--wa-rec-top")).toBe(`${800 - 40 - 8}px`);
      expect(Number.parseFloat(bar.root.style.left)).toBe(1200 - 380 - 8);
      expect(Number.parseFloat(bar.root.style.top)).toBe(800 - 40 - 8);

      // Shrink viewport (e.g. Chrome SidePanel opens) -> bar must re-clamp inside visible area.
      vi.stubGlobal("innerWidth", 600);
      vi.stubGlobal("innerHeight", 500);
      window.dispatchEvent(new Event("resize"));

      expect(Number.parseFloat(bar.root.style.left)).toBe(600 - 380 - 8);
      expect(Number.parseFloat(bar.root.style.top)).toBe(500 - 40 - 8);
    } finally {
      vi.stubGlobal("innerWidth", originalInnerWidth);
      vi.stubGlobal("innerHeight", originalInnerHeight);
      bar.dispose();
    }
  });
});
