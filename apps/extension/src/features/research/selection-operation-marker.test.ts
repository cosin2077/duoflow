import "@testing-library/jest-dom/vitest";

import { describe, expect, it } from "vitest";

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
});
