import { describe, expect, it } from "vitest";
import { trimSelectionRange } from "./selection-range";

describe("trimSelectionRange", () => {
  it("stops a triple-click selection at the end of the clicked paragraph", () => {
    document.body.innerHTML = "<p id=a>First paragraph.\n</p><p id=b>Second one.</p>";
    const a = document.getElementById("a")!;
    const b = document.getElementById("b")!;
    const range = document.createRange();
    range.setStart(a.firstChild!, 0);
    range.setEnd(b, 0);
    const trimmed = trimSelectionRange(range);
    expect(trimmed.toString()).toBe("First paragraph.");
  });

  it("keeps ordinary selections unchanged", () => {
    document.body.innerHTML = "<p>Hello brave world</p>";
    const text = document.querySelector("p")!.firstChild!;
    const range = document.createRange();
    range.setStart(text, 6);
    range.setEnd(text, 11);
    expect(trimSelectionRange(range).toString()).toBe("brave");
  });
});
