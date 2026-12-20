import { describe, expect, it, vi } from "vitest";
import {
  drawCoordinateGridOverlay,
  drawMacroRegionsOverlay,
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
  it("scopes Level 0 coordinate grid cleanly inside detected <canvas> rects and draws 0.1 viewport ticks", () => {
    const { ctx, calls } = createFake2dContext();
    const res = drawCoordinateGridOverlay(ctx, 1280, 840, {
      canvasRects: [{ x: 320, y: 120, width: 860, height: 520 }],
      viewportWidth: 1280,
      viewportHeight: 840,
    });
    expect(res.gridStep).toBe(0.1);
    const labels = calls.filter((c) => c.op === "fillText").map((c) => c.args[0]);
    // Only ticks spanning the canvas viewport range (x: 0.25..0.92 -> 0.3..0.9; y: 0.14..0.76 -> 0.2..0.7)
    expect(labels).toContain("0.3");
    expect(labels).toContain("0.7");
    expect(labels).not.toContain("0.1");
    expect(calls.some((c) => c.op === "strokeRect")).toBe(true);
  });

  it("draws Level 1 fine 0.05 exact full-viewport coordinate ticks on zoomed region crops", () => {
    const { ctx, calls } = createFake2dContext();
    const res = drawCoordinateGridOverlay(ctx, 800, 600, {
      cropViewportRect: { x: 640, y: 336, width: 512, height: 420 },
      viewportWidth: 1280,
      viewportHeight: 840,
    });
    expect(res.gridStep).toBe(0.05);
    const labels = calls.filter((c) => c.op === "fillText").map((c) => c.args[0]);
    expect(labels).toContain("0.55");
    expect(labels).toContain("0.75");
    expect(labels).toContain("0.60");
  });

  it("draws Level 0 macro region outlines with R1..Rn labels and mark counts", () => {
    const { ctx, calls } = createFake2dContext();
    drawMacroRegionsOverlay(ctx, 1280, 840, 1280, 840, [
      { id: "R1", label: "顶部栏", x: 0, y: 0, width: 1280, height: 84, markCount: 14 },
      { id: "R2", label: "主内容区", x: 240, y: 84, width: 1040, height: 756, markCount: 38 },
    ]);
    const labels = calls.filter((c) => c.op === "fillText").map((c) => c.args[0]);
    expect(labels).toEqual(["R1 顶部栏 · 14", "R2 主内容区 · 38"]);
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
    expect(badgeTexts[0]?.x !== badgeTexts[1]?.x || badgeTexts[0]?.y !== badgeTexts[1]?.y).toBe(
      true,
    );
  });

  it("composites macro regions, coordinate grid, and Set-of-Marks cleanly", () => {
    const { ctx, calls } = createFake2dContext();
    const res = drawVisualGroundingOverlays(ctx, 1280, 840, {
      drawCoordinateGrid: true,
      regions: [{ id: "R1", label: "顶部栏", x: 0, y: 0, width: 1280, height: 80, markCount: 9 }],
      marks: [{ idx: 7, x: 100, y: 100, width: 32, height: 32, category: "button" }],
      viewportWidth: 1280,
      viewportHeight: 840,
    });
    expect(res.gridStep).toBe(0.1);
    const labels = calls.filter((c) => c.op === "fillText").map((c) => c.args[0]);
    expect(labels).toContain("R1 顶部栏 · 9");
    expect(labels).toContain("0.5");
    expect(labels).toContain("7");
  });

  it("moves macro region pills away from colliding top-left SoM badges and canvas top ticks", () => {
    const { ctx, calls } = createFake2dContext();
    drawVisualGroundingOverlays(ctx, 1280, 840, {
      drawCoordinateGrid: true,
      canvasRects: [{ x: 320, y: 120, width: 860, height: 520 }],
      regions: [
        { id: "R1", label: "顶部栏", x: 0, y: 0, width: 1280, height: 80, markCount: 6 },
        { id: "R2", label: "画板区", x: 320, y: 120, width: 860, height: 520, markCount: 0 },
      ],
      marks: [{ idx: 1, x: 8, y: 8, width: 64, height: 32, category: "link" }],
      viewportWidth: 1280,
      viewportHeight: 840,
    });
    const r1Call = calls.find((c) => c.op === "fillText" && c.args[0] === "R1 顶部栏 · 6");
    const r2Call = calls.find((c) => c.op === "fillText" && c.args[0] === "R2 画板区");
    expect(r1Call).toBeDefined();
    expect(r2Call).toBeDefined();
    // R1 should avoid the top-left corner occupied by mark #1 (x=8,y=8)
    expect((r1Call!.args[1] as number) > 70 || (r1Call!.args[2] as number) > 45).toBe(true);
    // R2 canvas pill should sit near bottom edge of canvas (y=640), far from top coordinate ticks (y=120)
    expect((r2Call!.args[2] as number) > 580).toBe(true);
  });
});
