import { afterEach, describe, expect, it, vi } from "vitest";

import { HoldToExplainController } from "./hold-to-explain";

const controllers: HoldToExplainController[] = [];

afterEach(() => {
  for (const controller of controllers.splice(0)) controller.dispose();
});

function event(overrides: Partial<KeyboardEvent & PointerEvent> = {}) {
  return {
    key: "Alt",
    button: 0,
    pointerId: 1,
    pointerType: "mouse",
    isPrimary: true,
    clientX: 10,
    clientY: 10,
    target: document.body,
    ...overrides,
  } as KeyboardEvent & PointerEvent;
}

describe("HoldToExplainController", () => {
  it("arms with Alt, triggers only on a moved fresh selection, and resets on key release", () => {
    const range = document.createRange();
    const text = document.createTextNode("before selected after");
    document.body.append(text);
    range.setStart(text, 7);
    range.setEnd(text, 15);
    const onTrigger = vi.fn();
    let selection: { text: string; range: Range } | undefined;
    const controller = new HoldToExplainController({
      enabled: () => true,
      getSelection: () => selection,
      onTrigger,
    });
    controllers.push(controller);

    expect(controller.handleKeyDown(event())).toBe(true);
    expect(controller.state).toBe("armed");
    expect(controller.handlePointerDown(event({ clientX: 10, clientY: 10 }))).toBe(true);
    expect(controller.state).toBe("selecting");
    selection = { text: "selected", range };
    expect(controller.handlePointerUp(event({ clientX: 30, clientY: 30 }))).toBe(true);
    expect(onTrigger).toHaveBeenCalledWith(expect.objectContaining({ text: "selected" }));
    expect(controller.state).toBe("idle");
    controller.handleKeyDown(event());
    controller.handleKeyUp(event());
    expect(controller.state).toBe("idle");
  });

  it("cancels on blocked targets, modal state, pointer cancellation, blur, and disabled settings", () => {
    const input = document.createElement("input");
    document.body.append(input);
    const onTrigger = vi.fn();
    const controller = new HoldToExplainController({
      enabled: () => true,
      hasBlockingModal: () => false,
      getSelection: () => undefined,
      onTrigger,
    });
    controllers.push(controller);
    expect(controller.handleKeyDown(event())).toBe(true);
    expect(controller.handlePointerDown(event({ target: input }))).toBe(false);
    expect(controller.state).toBe("armed");
    expect(controller.handlePointerDown(event({ target: document.body }))).toBe(true);
    controller.handlePointerCancel(event());
    expect(controller.state).toBe("idle");
    controller.handleKeyDown(event());
    controller.handleBlur();
    expect(controller.state).toBe("idle");
    expect(controller.handleKeyDown(event())).toBe(true);
    controller.setEnabled(false);
    expect(controller.state).toBe("idle");
    expect(controller.handleKeyDown(event())).toBe(false);
    expect(onTrigger).not.toHaveBeenCalled();
  });

  it("does not trigger for touch, unchanged selection, or a selection outside the drag start target", () => {
    const first = document.createElement("span");
    const second = document.createElement("span");
    first.textContent = "first";
    second.textContent = "second";
    document.body.append(first, second);
    const firstRange = document.createRange();
    firstRange.selectNodeContents(first);
    const secondRange = document.createRange();
    secondRange.selectNodeContents(second);
    const onTrigger = vi.fn();
    const controller = new HoldToExplainController({
      enabled: () => true,
      getSelection: () => ({ text: "second", range: secondRange }),
      onTrigger,
    });
    controllers.push(controller);
    controller.handleKeyDown(event());
    expect(controller.handlePointerDown(event({ pointerType: "touch" }))).toBe(false);
    expect(controller.handlePointerDown(event({ target: first }))).toBe(true);
    expect(controller.handlePointerUp(event({ clientX: 30, clientY: 30 }))).toBe(false);
    expect(onTrigger).not.toHaveBeenCalled();
  });
});
