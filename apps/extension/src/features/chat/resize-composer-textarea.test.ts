import { describe, expect, it } from "vitest";
import { resizeComposerTextarea } from "./resize-composer-textarea";

function createTextarea(scrollHeight: number) {
  const textarea = document.createElement("textarea");
  textarea.style.cssText =
    "box-sizing: border-box; font-size: 13px; line-height: 20px; padding: 4px 8px; border: 1px solid; max-height: calc(6em + 14px);";
  Object.defineProperty(textarea, "scrollHeight", { configurable: true, value: scrollHeight });
  document.body.append(textarea);
  return textarea;
}

describe("resizeComposerTextarea", () => {
  it("keeps an empty placeholder on one line", () => {
    const textarea = createTextarea(70);
    textarea.placeholder = "a long placeholder that wraps at narrow widths";

    resizeComposerTextarea(textarea);

    expect(textarea.style.height).toBe("38px");
    expect(textarea.style.overflowY).toBe("hidden");
    textarea.remove();
  });

  it("fits short content and hides the vertical scrollbar", () => {
    const textarea = createTextarea(44);
    textarea.value = "x";

    resizeComposerTextarea(textarea);

    expect(textarea.style.height).toBe("46px");
    expect(textarea.style.overflowY).toBe("hidden");
    textarea.remove();
  });

  it("caps content at eight computed lines and enables scrolling", () => {
    // R3-A/Q1: the card holds about 8 lines before scrolling inside itself.
    const textarea = createTextarea(400);
    textarea.value = "x";

    resizeComposerTextarea(textarea);

    expect(textarea.style.height).toBe("170px");
    expect(textarea.style.overflowY).toBe("auto");
    textarea.remove();
  });

  it("grows up to the cap without scrolling while the content fits", () => {
    const textarea = createTextarea(120);
    textarea.value = "x";

    resizeComposerTextarea(textarea);

    expect(textarea.style.height).toBe("122px");
    expect(textarea.style.overflowY).toBe("hidden");
    textarea.remove();
  });

  it("recomputes its cap for responsive font and line-height styles", () => {
    const textarea = createTextarea(400);
    textarea.value = "x";
    textarea.style.fontSize = "16px";
    textarea.style.lineHeight = "24px";

    resizeComposerTextarea(textarea);

    // 8 * 24px line-height + 8px padding + 2px border.
    expect(textarea.style.height).toBe("202px");
    expect(textarea.style.overflowY).toBe("auto");
    textarea.remove();
  });
});
