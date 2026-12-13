import { resolveQuoteRangeForReveal } from "./text-quote";

const REVEAL_STRONG_NAME = "duoflow-reveal-strong";
const REVEAL_SOFT_NAME = "duoflow-reveal-soft";
const REVEAL_STYLE_ATTR = "data-duoflow-reveal-style";
const REVEAL_STRONG_MS = 950;
const REVEAL_TOTAL_MS = 1_750;

interface RevealTimers {
  soft?: ReturnType<typeof setTimeout>;
  clear?: ReturnType<typeof setTimeout>;
}

const activeTimers = new WeakMap<Document, RevealTimers>();

function ensureRevealHighlightStyles(doc: Document): void {
  if (doc.querySelector(`style[${REVEAL_STYLE_ATTR}]`)) return;
  const host = doc.head ?? doc.documentElement;
  if (!host) return;
  const style = doc.createElement("style");
  style.setAttribute(REVEAL_STYLE_ATTR, "1");
  style.textContent = [
    `::highlight(${REVEAL_STRONG_NAME}) { color: inherit; background: oklch(84% 0.18 86 / 0.62); }`,
    `::highlight(${REVEAL_SOFT_NAME}) { color: inherit; background: oklch(84% 0.14 86 / 0.24); }`,
    `@media (prefers-color-scheme: dark) {`,
    `  ::highlight(${REVEAL_STRONG_NAME}) { background: oklch(76% 0.16 86 / 0.52); }`,
    `  ::highlight(${REVEAL_SOFT_NAME}) { background: oklch(76% 0.12 86 / 0.2); }`,
    `}`,
  ].join("\n");
  host.append(style);
}

function firstVisibleRangeRect(range: Range): DOMRect | undefined {
  if (typeof range.getClientRects === "function") {
    for (const rect of [...range.getClientRects()]) {
      if (rect.width > 0 || rect.height > 0) return rect;
    }
  }
  if (typeof range.getBoundingClientRect === "function") {
    const rect = range.getBoundingClientRect();
    if (rect.width > 0 || rect.height > 0) return rect;
  }
  return undefined;
}

function findScrollableAncestor(element: Element | null, doc: Document): HTMLElement | undefined {
  const view = doc.defaultView;
  if (!view?.getComputedStyle) return undefined;
  let current = element?.parentElement ?? null;
  while (current && current !== doc.body && current !== doc.documentElement) {
    const overflowY = view.getComputedStyle(current).overflowY;
    if (
      (overflowY === "auto" || overflowY === "scroll" || overflowY === "overlay") &&
      current.scrollHeight > current.clientHeight + 2
    ) {
      return current;
    }
    current = current.parentElement;
  }
  return undefined;
}

function scrollRangeToCenter(range: Range): void {
  const doc = range.startContainer.ownerDocument ?? document;
  const view = doc.defaultView;
  const startElement =
    range.startContainer.nodeType === Node.ELEMENT_NODE
      ? (range.startContainer as HTMLElement)
      : range.startContainer.parentElement;
  const rect = firstVisibleRangeRect(range);
  if (!rect || !view) {
    startElement?.scrollIntoView?.({ behavior: "smooth", block: "center", inline: "nearest" });
    return;
  }

  const scroller = findScrollableAncestor(startElement, doc);
  if (scroller) {
    const scrollerRect = scroller.getBoundingClientRect();
    const margin = Math.min(72, scrollerRect.height * 0.2);
    if (rect.top < scrollerRect.top + margin || rect.bottom > scrollerRect.bottom - margin) {
      const targetTop =
        scroller.scrollTop +
        (rect.top - scrollerRect.top) -
        (scrollerRect.height - rect.height) / 2;
      if (typeof scroller.scrollTo === "function") {
        scroller.scrollTo({ top: Math.max(0, targetTop), behavior: "smooth" });
      } else {
        scroller.scrollTop = Math.max(0, targetTop);
      }
    }
    if (scrollerRect.top < 0 || scrollerRect.bottom > view.innerHeight) {
      scroller.scrollIntoView?.({ behavior: "smooth", block: "center", inline: "nearest" });
    }
    return;
  }

  const margin = Math.min(88, view.innerHeight * 0.18);
  if (rect.top < margin || rect.bottom > view.innerHeight - margin) {
    const deltaY = rect.top - (view.innerHeight - rect.height) / 2;
    if (typeof view.scrollBy === "function") {
      view.scrollBy({ top: deltaY, behavior: "smooth" });
    } else {
      startElement?.scrollIntoView?.({ behavior: "smooth", block: "center", inline: "nearest" });
    }
  }
}

function pulseHighlightRange(range: Range): void {
  const doc = range.startContainer.ownerDocument ?? document;
  if (typeof CSS === "undefined" || !CSS.highlights || typeof Highlight !== "function") return;
  const registry = CSS.highlights;
  ensureRevealHighlightStyles(doc);
  const previous = activeTimers.get(doc);
  if (previous?.soft !== undefined) clearTimeout(previous.soft);
  if (previous?.clear !== undefined) clearTimeout(previous.clear);

  const highlight = new Highlight(range);
  registry.delete(REVEAL_SOFT_NAME);
  registry.set(REVEAL_STRONG_NAME, highlight);

  const timers: RevealTimers = {};
  timers.soft = setTimeout(() => {
    registry.delete(REVEAL_STRONG_NAME);
    if (range.startContainer.isConnected && range.endContainer.isConnected) {
      registry.set(REVEAL_SOFT_NAME, new Highlight(range));
    }
  }, REVEAL_STRONG_MS);
  timers.clear = setTimeout(() => {
    registry.delete(REVEAL_STRONG_NAME);
    registry.delete(REVEAL_SOFT_NAME);
    activeTimers.delete(doc);
  }, REVEAL_TOTAL_MS);
  activeTimers.set(doc, timers);
}

/** Scrolls smoothly to the exact matched range and briefly flashes it via CSS Custom Highlights. */
export function flashRange(range: Range): void {
  scrollRangeToCenter(range);
  pulseHighlightRange(range);
}

function revealInEditableField(doc: Document, query: string): boolean {
  const fields = doc.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
    'textarea, input[type="text"], input[type="search"], input[type="url"], input[type="email"], input:not([type])',
  );
  for (const field of fields) {
    if (field.closest("[data-duoflow-root], [data-duoflow-owned]")) continue;
    const value = field.value;
    if (!value) continue;
    const idx = value.indexOf(query);
    if (idx < 0) continue;
    field.scrollIntoView?.({ behavior: "smooth", block: "center", inline: "nearest" });
    try {
      field.focus({ preventScroll: true });
      field.setSelectionRange(idx, idx + query.length);
    } catch {
      // Ignore fields that reject selection ranges.
    }
    return true;
  }
  return false;
}

/**
 * Finds and visually reveals a quoted webpage excerpt inside `doc`.
 * Returns `true` when matched in live DOM text or an editable input/textarea.
 */
export function revealTextInDocument(
  doc: Document,
  input: { text: string; prefix?: string | undefined; suffix?: string | undefined },
): boolean {
  const trimmed = input.text.trim();
  if (!trimmed) return false;
  if (doc.body) {
    const range = resolveQuoteRangeForReveal(
      {
        text: trimmed,
        ...(input.prefix ? { prefix: input.prefix } : {}),
        ...(input.suffix ? { suffix: input.suffix } : {}),
      },
      doc.body,
    );
    if (range) {
      flashRange(range);
      return true;
    }
  }
  return revealInEditableField(doc, trimmed);
}
