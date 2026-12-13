import { afterEach, describe, expect, it, vi } from "vitest";
import { flashRange, revealTextInDocument } from "./reveal-text";
import { resolveQuoteRangeForReveal } from "./text-quote";

describe("webpage quote reveal matching and highlighting", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    document.body.innerHTML = "";
    for (const el of document.head.querySelectorAll("style[data-duoflow-reveal-style]")) {
      el.remove();
    }
  });

  it("matches selections spanning multiple block elements and <br> tags", () => {
    document.body.innerHTML =
      "<article><h2>Run Apple's ecosystem</h2><p>at near-native speed on Linux,<br>zero-VM iOS/iPadOS/watchOS/tvOS 27.2</p></article>";

    const range = resolveQuoteRangeForReveal({
      text: "Run Apple's ecosystem at near-native speed on Linux, zero-VM iOS/iPadOS/watchOS/tvOS 27.2",
    });

    expect(range).toBeDefined();
    expect(range?.startContainer.textContent).toContain("Run Apple's ecosystem");
    expect(range?.endContainer.textContent).toContain("zero-VM iOS/iPadOS/watchOS/tvOS 27.2");
  });

  it("disambiguates repeated phrases using prefix and suffix context", () => {
    document.body.innerHTML =
      '<article><p id="p1">First section mentions Context Caching before details.</p><p id="p2">Second section discusses Context Caching after benchmarks.</p></article>';

    const range = resolveQuoteRangeForReveal({
      text: "Context Caching",
      prefix: "Second section discusses",
      suffix: "after benchmarks.",
    });

    expect(range).toBeDefined();
    expect(range?.startContainer.parentElement?.id).toBe("p2");
  });

  it("falls back to head+tail anchoring when a long excerpt has a minor dynamic middle change", () => {
    document.body.innerHTML =
      "<article><p>Alpha architecture overview explains how persistent disk caching works. Updated 5 minutes ago. Benchmark results confirm lower prefill latency across sessions.</p></article>";

    const range = resolveQuoteRangeForReveal({
      text: "Alpha architecture overview explains how persistent disk caching works. Updated 2 minutes ago. Benchmark results confirm lower prefill latency across sessions.",
    });

    expect(range).toBeDefined();
    expect(range?.toString()).toContain("Alpha architecture overview");
    expect(range?.toString()).toContain("prefill latency across sessions.");
  });

  it("pulses CSS.highlights with a two-stage fade without mutating window.getSelection()", () => {
    vi.useFakeTimers();
    document.body.innerHTML = "<article><p>Important benchmark result.</p></article>";
    const setSpy = vi.fn();
    const deleteSpy = vi.fn();
    const prevCss = (globalThis as { CSS?: unknown }).CSS;
    const prevHighlight = (globalThis as { Highlight?: unknown }).Highlight;
    class FakeHighlight {
      ranges: Range[];
      constructor(...ranges: Range[]) {
        this.ranges = ranges;
      }
    }
    (globalThis as { CSS?: unknown }).CSS = {
      highlights: { set: setSpy, delete: deleteSpy },
    };
    (globalThis as { Highlight?: unknown }).Highlight = FakeHighlight;

    try {
      const found = revealTextInDocument(document, { text: "Important benchmark result." });
      expect(found).toBe(true);
      expect(window.getSelection()?.toString() ?? "").toBe("");
      expect(setSpy).toHaveBeenCalledWith("duoflow-reveal-strong", expect.any(FakeHighlight));

      vi.advanceTimersByTime(1_000);
      expect(deleteSpy).toHaveBeenCalledWith("duoflow-reveal-strong");
      expect(setSpy).toHaveBeenCalledWith("duoflow-reveal-soft", expect.any(FakeHighlight));

      vi.advanceTimersByTime(900);
      expect(deleteSpy).toHaveBeenCalledWith("duoflow-reveal-soft");
    } finally {
      (globalThis as { CSS?: unknown }).CSS = prevCss;
      (globalThis as { Highlight?: unknown }).Highlight = prevHighlight;
    }
  });

  it("reveals matched text inside a textarea when not found in body text nodes", () => {
    document.body.innerHTML = '<textarea id="notes">Draft note about Postiz growth</textarea>';
    const textarea = document.querySelector<HTMLTextAreaElement>("#notes");
    if (!textarea) throw new Error("Missing textarea");
    const selectSpy = vi.spyOn(textarea, "setSelectionRange");

    expect(revealTextInDocument(document, { text: "Postiz growth" })).toBe(true);
    expect(selectSpy).toHaveBeenCalledWith(17, 30);
    expect(revealTextInDocument(document, { text: "nonexistent excerpt" })).toBe(false);
  });

  it("scrolls using range client rect when available instead of commonAncestorContainer", () => {
    document.body.innerHTML = '<div id="big"><p id="target">Matched excerpt</p></div>';
    const target = document.querySelector("#target")?.firstChild;
    if (!(target instanceof Text)) throw new Error("Missing text");
    const range = document.createRange();
    range.setStart(target, 0);
    range.setEnd(target, target.length);
    Object.defineProperty(range, "getClientRects", {
      configurable: true,
      value: () => [
        { top: 1200, bottom: 1220, left: 0, right: 120, width: 120, height: 20 } as DOMRect,
      ],
    });
    const scrollBySpy = vi.spyOn(window, "scrollBy").mockImplementation(() => undefined);

    flashRange(range);

    expect(scrollBySpy).toHaveBeenCalledOnce();
    expect(scrollBySpy.mock.calls[0]?.[0]).toMatchObject({ behavior: "smooth" });
  });
});
