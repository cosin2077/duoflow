import { afterEach, describe, expect, it } from "vitest";
import {
  isPageSelectionChangedMessage,
  isPageSelectionReadMessage,
  MAX_LIVE_SELECTION_CHARS,
  PAGE_SELECTION_CHANGED_MESSAGE,
  PAGE_SELECTION_READ_MESSAGE,
  readHostPageSelection,
} from "./page-selection";

afterEach(() => {
  document.getSelection()?.removeAllRanges();
  document.body.replaceChildren();
});

describe("page-selection", () => {
  it("reads regular host DOM selections and ignores DuoFlow overlay selections", () => {
    const paragraph = document.createElement("p");
    paragraph.textContent = "Parametric Memory stores knowledge in weights.";
    const overlay = document.createElement("div");
    overlay.setAttribute("data-duoflow-root", "true");
    overlay.textContent = "DuoFlow UI text";
    document.body.append(paragraph, overlay);

    const range = document.createRange();
    const textNode = paragraph.firstChild;
    if (!textNode) throw new Error("Missing text node");
    range.setStart(textNode, 0);
    range.setEnd(textNode, 17);
    document.getSelection()?.addRange(range);

    const snapshot = readHostPageSelection(document);
    expect(snapshot.text).toBe("Parametric Memory");
    expect(snapshot.suffix).toContain("stores knowledge in weights.");

    // Selection inside DuoFlow's own root must be ignored.
    document.getSelection()?.removeAllRanges();
    const uiRange = document.createRange();
    const uiNode = overlay.firstChild;
    if (!uiNode) throw new Error("Missing UI text node");
    uiRange.setStart(uiNode, 0);
    uiRange.setEnd(uiNode, 7);
    document.getSelection()?.addRange(uiRange);

    expect(readHostPageSelection(document).text).toBe("");
  });

  it("never reads selections from password inputs and truncates overly long text", () => {
    const pw = document.createElement("input");
    pw.type = "password";
    pw.value = "super-secret-password";
    document.body.append(pw);
    pw.focus();
    pw.setSelectionRange(0, pw.value.length);
    expect(readHostPageSelection(document).text).toBe("");

    const area = document.createElement("textarea");
    area.value = "A".repeat(MAX_LIVE_SELECTION_CHARS + 500);
    document.body.append(area);
    area.focus();
    area.setSelectionRange(0, area.value.length);
    expect(readHostPageSelection(document).text).toHaveLength(MAX_LIVE_SELECTION_CHARS);
  });

  it("validates page selection runtime messages", () => {
    expect(
      isPageSelectionChangedMessage({
        type: PAGE_SELECTION_CHANGED_MESSAGE,
        text: "hello",
        url: "https://example.test/page",
        title: "Example",
      }),
    ).toBe(true);
    expect(isPageSelectionChangedMessage({ type: PAGE_SELECTION_CHANGED_MESSAGE })).toBe(false);
    expect(isPageSelectionReadMessage({ type: PAGE_SELECTION_READ_MESSAGE })).toBe(true);
    expect(isPageSelectionReadMessage({ type: "other" })).toBe(false);
  });
});
