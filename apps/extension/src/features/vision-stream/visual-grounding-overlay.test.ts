import { describe, expect, it, vi } from "vitest";
import {
  drawCoordinateGridOverlay,
  drawSetOfMarksOverlay,
  drawVisualGroundingOverlays,
} from "./visual-grounding-overlay";

function createFake2dContext() {
  const calls: Array<{ op: string; args: unknown[] }> = [];
  const ctx = {
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 1,
    font: "",
    textBaseline: "alphabetic",
    textAlign: "start",
    save: vi.fn(() => calls.push({ op: "save", args: [] })),
    restore: vi.fn(() => calls.push({ op: "restore", args: [] })),
    setLineDash: vi.fn((d: number[]) => calls.push({ op: "setLineDash", args: [d] })),
    beginPath: vi.fn(() => calls.push({ op: "beginPath", args: [] })),
    closePath: vi.fn(() => calls.push({ op: "closePath", args: [] })),
    moveTo: vi.fn((x: number, y: number) => calls.push({ op: "moveTo", args: [x, y] })),
    lineTo: vi.fn((x: number, y: number) => calls.push({ op: "lineTo", args: [x, y] })),
    quadraticCurveTo: vi.fn((...args: number[]) => calls.push({ op: "quadraticCurveTo", args })),
    stroke: vi.fn(() => calls.push({ op: "stroke", args: [] })),
    fill: vi.fn(() => calls.push({ op: "fill", args: [] })),
    strokeRect: vi.fn((...args: number[]) => calls.push({ op: "strokeRect", args })),
    fillRect: vi.fn((...args: number[]) => calls.push({ op: "fillRect", args })),
    fillText: vi.fn((text: string, x: number, y: number) =>
      calls.push({ op: "fillText", args: [text, x, y] }),
    ),
    measureText: vi.fn((text: string) => ({ width: text.length * 7 })),
  };
  return { ctx: ctx as unknown as CanvasRenderingContext2D, calls };
}

describe("visual-grounding-overlay", () => {
  it("draws 0.1..0.9 normalized coordinate grid lines and edge ruler labels", () => {
    const { ctx, calls } = createFake2dContext();
    drawCoordinateGridOverlay(ctx, 1280, 840, {
      canvasRects: [{ x: 300, y: 120, width: 860, height: 520 }],
      viewportWidth: 1280,
      viewportHeight: 840,
    });
    const labels = calls.filter((c) => c.op === "fillText").map((c) => c.args[0]);
    expect(labels).toContain("0.1");
    expect(labels).toContain("0.5");
    expect(labels).toContain("0.9");
    // 9 top labels + 9 left labels + 9 right labels = 27 ruler tick labels
    expect(labels).toHaveLength(27);
    expect(calls.some((c) => c.op === "strokeRect")).toBe(true);
  });

  it("draws color-coded Set-of-Marks boxes and numbered #idx badges with collision avoidance", () => {
    const { ctx, calls } = createFake2dContext();
    drawSetOfMarksOverlay(ctx, 1280, 840, 1280, 840, [
      { idx: 1, x: 830, y: 330, width: 26, height: 26, category: "close", label: "关闭图标" },
      { idx: 2, x: 834, y: 332, width: 26, height: 26, category: "button", label: "图标" },
      { idx: 3, x: 200, y: 40, width: 320, height: 36, category: "input", label: "搜索" },
    ]);
    const badgeTexts = calls
      .filter((c) => c.op === "fillText")
      .map((c) => ({ text: c.args[0], x: c.args[1], y: c.args[2] }));
    expect(badgeTexts.map((b) => b.text)).toEqual(["1", "2", "3"]);
    // Overlapping nearby marks 1 and 2 must resolve to distinct badge positions
    expect(badgeTexts[0]?.x !== badgeTexts[1]?.x || badgeTexts[0]?.y !== badgeTexts[1]?.y).toBe(
      true,
    );
  });

  it("composites both coordinate grid and Set-of-Marks together cleanly", () => {
    const { ctx, calls } = createFake2dContext();
    drawVisualGroundingOverlays(ctx, 1280, 840, {
      drawCoordinateGrid: true,
      marks: [{ idx: 7, x: 100, y: 100, width: 32, height: 32, category: "button" }],
      viewportWidth: 1280,
      viewportHeight: 840,
    });
    const labels = calls.filter((c) => c.op === "fillText").map((c) => c.args[0]);
    expect(labels).toContain("0.5");
    expect(labels).toContain("7");
  });
});
