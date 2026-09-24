import "@testing-library/jest-dom/vitest";

import { describe, expect, it, vi } from "vitest";

import { beginSelectionOperationMarker } from "./selection-operation-marker";

describe("selection operation marker", () => {
  it("renders a non-interactive Light DOM layer and removes it", () => {
    const paragraph = document.createElement("p");
    paragraph.textContent = "marker text";
    document.body.append(paragraph);
    const text = paragraph.firstChild;
    if (!(text instanceof Text)) throw new Error("fixture");
    const range = document.createRange();
    range.selectNodeContents(text);
    Object.defineProperty(range, "getClientRects", {
      configurable: true,
      value: () => [{ left: 12, top: 20, width: 64, height: 18 }],
    });
    Object.defineProperty(range, "getBoundingClientRect", {
      configurable: true,
      value: () => ({ left: 12, top: 20, width: 64, height: 18 }),
    });
    Object.defineProperty(range, "cloneRange", { configurable: true, value: () => range });

    const marker = beginSelectionOperationMarker(range, "translation");
    const layer = document.querySelector("[data-web-assist-selection-operation-layer]");
    expect(layer).toBeInTheDocument();
    expect(layer).toHaveStyle({ pointerEvents: "none" });
    expect(layer?.querySelector("[data-web-assist-selection-operation='translation']")).toHaveStyle(
      {
        left: "12px",
        top: "20px",
        width: "64px",
        height: "18px",
      },
    );

    marker?.clear();
    expect(document.querySelector("[data-web-assist-selection-operation-layer]")).toBeNull();
    paragraph.remove();
  });

  it("shares one Light DOM layer and one layout listener set across concurrent operations", () => {
    const firstParagraph = document.createElement("p");
    firstParagraph.textContent = "first selection";
    const secondParagraph = document.createElement("p");
    secondParagraph.textContent = "second selection";
    document.body.append(firstParagraph, secondParagraph);

    const makeRange = (paragraph: HTMLParagraphElement, left: number) => {
      const range = document.createRange();
      const text = paragraph.firstChild;
      if (!(text instanceof Text)) throw new Error("fixture");
      range.selectNodeContents(text);
      Object.defineProperty(range, "getClientRects", {
        configurable: true,
        value: () => [{ left, top: 20, right: left + 40, bottom: 38, width: 40, height: 18 }],
      });
      Object.defineProperty(range, "getBoundingClientRect", {
        configurable: true,
        value: () => ({ left, top: 20, right: left + 40, bottom: 38, width: 40, height: 18 }),
      });
      Object.defineProperty(range, "cloneRange", { configurable: true, value: () => range });
      return range;
    };

    const documentListener = vi.spyOn(document, "addEventListener");
    const windowListener = vi.spyOn(window, "addEventListener");
    let first: ReturnType<typeof beginSelectionOperationMarker>;
    let second: ReturnType<typeof beginSelectionOperationMarker>;
    try {
      first = beginSelectionOperationMarker(makeRange(firstParagraph, 12), "translation");
      second = beginSelectionOperationMarker(makeRange(secondParagraph, 72), "note");
      const layer = document.querySelector("[data-web-assist-selection-operation-layer]");

      expect(document.querySelectorAll("[data-web-assist-selection-operation-layer]")).toHaveLength(
        1,
      );
      expect(layer?.children).toHaveLength(2);
      expect(documentListener.mock.calls.filter(([type]) => type === "scroll")).toHaveLength(1);
      expect(windowListener.mock.calls.filter(([type]) => type === "resize")).toHaveLength(1);

      first?.clear();
      expect(document.querySelector("[data-web-assist-selection-operation-layer]")).toBe(layer);
      expect(layer?.children).toHaveLength(1);

      second?.clear();
      expect(document.querySelector("[data-web-assist-selection-operation-layer]")).toBeNull();
    } finally {
      first?.clear();
      second?.clear();
      firstParagraph.remove();
      secondParagraph.remove();
      documentListener.mockRestore();
      windowListener.mockRestore();
    }
  });

  it("coalesces repeated scroll layout into one animation frame", () => {
    const paragraph = document.createElement("p");
    paragraph.textContent = "moving selection";
    document.body.append(paragraph);
    const text = paragraph.firstChild;
    if (!(text instanceof Text)) throw new Error("fixture");
    const range = document.createRange();
    range.selectNodeContents(text);
    let left = 12;
    Object.defineProperty(range, "getClientRects", {
      configurable: true,
      value: () => [{ left, top: 20, right: left + 40, bottom: 38, width: 40, height: 18 }],
    });
    Object.defineProperty(range, "getBoundingClientRect", {
      configurable: true,
      value: () => ({ left, top: 20, right: left + 40, bottom: 38, width: 40, height: 18 }),
    });
    Object.defineProperty(range, "cloneRange", { configurable: true, value: () => range });

    const original = Object.getOwnPropertyDescriptor(window, "requestAnimationFrame");
    const frames: FrameRequestCallback[] = [];
    Object.defineProperty(window, "requestAnimationFrame", {
      configurable: true,
      value: vi.fn((callback: FrameRequestCallback) => {
        frames.push(callback);
        return frames.length;
      }),
    });
    const marker = beginSelectionOperationMarker(range, "translation");
    const node = document.querySelector<HTMLElement>(
      "[data-web-assist-selection-operation='translation']",
    );

    try {
      left = 64;
      document.dispatchEvent(new Event("scroll"));
      document.dispatchEvent(new Event("scroll"));
      expect(frames).toHaveLength(1);
      frames[0]?.(0);
      expect(node).toHaveStyle({ left: "64px" });
    } finally {
      marker?.clear();
      if (original) Object.defineProperty(window, "requestAnimationFrame", original);
      else Reflect.deleteProperty(window, "requestAnimationFrame");
      paragraph.remove();
    }
  });
});
