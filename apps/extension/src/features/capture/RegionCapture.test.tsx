import "@testing-library/jest-dom/vitest";

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { RegionCapture } from "./RegionCapture";

const frame = {
  dataUrl: "data:image/png;base64,AAAA",
  width: 1_000,
  height: 500,
};

const NativePointerEvent = globalThis.PointerEvent;

class TestPointerEvent extends MouseEvent {
  readonly pointerId: number;

  constructor(type: string, init: PointerEventInit = {}) {
    super(type, init);
    this.pointerId = init.pointerId ?? 0;
  }
}

beforeAll(() => {
  Object.defineProperty(globalThis, "PointerEvent", {
    configurable: true,
    value: TestPointerEvent,
  });
});

afterAll(() => {
  Object.defineProperty(globalThis, "PointerEvent", {
    configurable: true,
    value: NativePointerEvent,
  });
});

function renderCapture(onAttach = vi.fn()) {
  const onCancel = vi.fn();
  const view = render(
    <RegionCapture
      frame={frame}
      onCancel={onCancel}
      onCopy={vi.fn()}
      onDownload={vi.fn()}
      onAttach={onAttach}
    />,
  );
  const stage = view.container.querySelector<HTMLElement>(".wa-capture-stage");
  if (!stage) throw new Error("capture stage missing");
  vi.spyOn(stage, "getBoundingClientRect").mockReturnValue({
    x: 0,
    y: 0,
    left: 0,
    top: 0,
    right: 1_000,
    bottom: 500,
    width: 1_000,
    height: 500,
    toJSON: () => ({}),
  });
  const captured = new Set<number>();
  stage.setPointerCapture = (pointerId) => captured.add(pointerId);
  stage.hasPointerCapture = (pointerId) => captured.has(pointerId);
  stage.releasePointerCapture = (pointerId) => captured.delete(pointerId);
  return { ...view, stage, onAttach, onCancel };
}

function drag(
  target: Element,
  from: readonly [number, number],
  to: readonly [number, number],
  pointerId = 1,
) {
  fireEvent.pointerDown(target, {
    button: 0,
    pointerId,
    clientX: from[0],
    clientY: from[1],
  });
  fireEvent.pointerMove(target, { pointerId, clientX: to[0], clientY: to[1] });
  fireEvent.pointerUp(target, { pointerId, clientX: to[0], clientY: to[1] });
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("RegionCapture", () => {
  it("cancels on Escape without bubbling the key into the page", () => {
    const { onCancel } = renderCapture();
    const onPageKeydown = vi.fn();
    window.addEventListener("keydown", onPageKeydown);

    try {
      fireEvent.keyDown(document, { key: "Escape" });
      expect(onCancel).toHaveBeenCalledOnce();
      expect(onPageKeydown).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener("keydown", onPageKeydown);
    }
  });

  it("moves an existing selection without changing its dimensions", () => {
    const { container, stage, onAttach } = renderCapture();
    drag(stage, [100, 100], [400, 300]);
    const selection = container.querySelector<HTMLElement>(".wa-capture-selection");
    if (!selection) throw new Error("capture selection missing");

    drag(selection, [200, 150], [300, 200], 2);
    fireEvent.click(screen.getByRole("button", { name: /交给 Agent/ }));

    expect(onAttach).toHaveBeenCalledWith({
      x: 0.2,
      y: 0.3,
      width: 0.3,
      height: 0.4,
    });
  });

  it.each([
    ["nw", [50, 50], { x: 0.05, y: 0.1, width: 0.35, height: 0.5 }],
    ["n", [200, 50], { x: 0.1, y: 0.1, width: 0.3, height: 0.5 }],
    ["ne", [450, 50], { x: 0.1, y: 0.1, width: 0.35, height: 0.5 }],
    ["e", [450, 200], { x: 0.1, y: 0.2, width: 0.35, height: 0.4 }],
    ["se", [450, 350], { x: 0.1, y: 0.2, width: 0.35, height: 0.5 }],
    ["s", [200, 350], { x: 0.1, y: 0.2, width: 0.3, height: 0.5 }],
    ["sw", [50, 350], { x: 0.05, y: 0.2, width: 0.35, height: 0.5 }],
    ["w", [50, 200], { x: 0.05, y: 0.2, width: 0.35, height: 0.4 }],
  ] as const)("resizes the selection from the %s handle", (direction, target, expected) => {
    const { container, stage, onAttach } = renderCapture();
    drag(stage, [100, 100], [400, 300]);
    const handle = container.querySelector<HTMLElement>(`[data-resize-handle="${direction}"]`);
    if (!handle) throw new Error(`capture ${direction} handle missing`);

    const starts: Record<string, [number, number]> = {
      nw: [100, 100],
      n: [200, 100],
      ne: [400, 100],
      e: [400, 200],
      se: [400, 300],
      s: [200, 300],
      sw: [100, 300],
      w: [100, 200],
    };
    drag(handle, starts[direction] ?? [100, 100], target, 2);
    fireEvent.click(screen.getByRole("button", { name: /交给 Agent/ }));

    expect(onAttach).toHaveBeenCalledWith(expected);
  });
});
