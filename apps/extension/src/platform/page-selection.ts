export const PAGE_SELECTION_CHANGED_MESSAGE = "duoflow.page.selection.changed" as const;
export const PAGE_SELECTION_READ_MESSAGE = "duoflow.page.selection.read" as const;
export const MAX_LIVE_SELECTION_CHARS = 4_000;
const MAX_SELECTION_CONTEXT_CHARS = 48;

export interface PageSelectionChangedMessage {
  type: typeof PAGE_SELECTION_CHANGED_MESSAGE;
  text: string;
  url: string;
  title?: string;
  prefix?: string;
  suffix?: string;
}

export interface PageSelectionSnapshot {
  text: string;
  url: string;
  title?: string;
  prefix?: string;
  suffix?: string;
}

export interface LivePageSelection extends PageSelectionSnapshot {
  tabId: number;
}

export function isPageSelectionChangedMessage(
  value: unknown,
): value is PageSelectionChangedMessage {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return (
    candidate.type === PAGE_SELECTION_CHANGED_MESSAGE &&
    typeof candidate.text === "string" &&
    typeof candidate.url === "string" &&
    (candidate.title === undefined || typeof candidate.title === "string") &&
    (candidate.prefix === undefined || typeof candidate.prefix === "string") &&
    (candidate.suffix === undefined || typeof candidate.suffix === "string")
  );
}

export function isPageSelectionReadMessage(
  value: unknown,
): value is { type: typeof PAGE_SELECTION_READ_MESSAGE } {
  return (
    typeof value === "object" &&
    value !== null &&
    (value as Record<string, unknown>).type === PAGE_SELECTION_READ_MESSAGE
  );
}

export function normalizeSelectionText(raw: string): string {
  const normalized = raw.replace(/\s+/gu, " ").trim();
  if (!normalized) return "";
  return normalized.length > MAX_LIVE_SELECTION_CHARS
    ? normalized.slice(0, MAX_LIVE_SELECTION_CHARS)
    : normalized;
}

function normalizeContextSnippet(raw: string, side: "prefix" | "suffix"): string | undefined {
  const normalized = raw.replace(/\s+/gu, " ").trim();
  if (!normalized) return undefined;
  if (normalized.length <= MAX_SELECTION_CONTEXT_CHARS) return normalized;
  return side === "prefix"
    ? normalized.slice(-MAX_SELECTION_CONTEXT_CHARS)
    : normalized.slice(0, MAX_SELECTION_CONTEXT_CHARS);
}

const MAX_CONTEXT_SCAN_CHARS = 160;
const EXCLUDED_CONTEXT_PARENT =
  "script, style, noscript, textarea, option, select, svg, [data-duoflow-root], [data-duoflow-owned]";

function firstTextDescendant(node: Node, doc: Document): Text | null {
  if (node.nodeType === Node.TEXT_NODE) return node as Text;
  const walker = doc.createTreeWalker(node, NodeFilter.SHOW_TEXT);
  return walker.nextNode() as Text | null;
}

function lastTextDescendant(node: Node, doc: Document): Text | null {
  if (node.nodeType === Node.TEXT_NODE) return node as Text;
  const walker = doc.createTreeWalker(node, NodeFilter.SHOW_TEXT);
  let last: Text | null = null;
  for (let next = walker.nextNode(); next; next = walker.nextNode()) {
    last = next as Text;
  }
  return last;
}

function extractRangeContext(range: Range, doc: Document): { prefix?: string; suffix?: string } {
  const root = doc.body;
  if (!root) return {};
  try {
    const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        const parent = node.parentElement;
        if (!parent || parent.closest(EXCLUDED_CONTEXT_PARENT)) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      },
    });

    let beforeText = "";
    if (range.startContainer.nodeType === Node.TEXT_NODE) {
      const startNode = range.startContainer as Text;
      beforeText = startNode.data.slice(0, range.startOffset);
      walker.currentNode = startNode;
    } else {
      const childBefore =
        range.startOffset > 0 ? range.startContainer.childNodes[range.startOffset - 1] : undefined;
      const anchor = childBefore ? lastTextDescendant(childBefore, doc) : null;
      if (anchor) {
        beforeText = anchor.data;
        walker.currentNode = anchor;
      } else {
        walker.currentNode = range.startContainer;
      }
    }
    while (beforeText.length < MAX_CONTEXT_SCAN_CHARS) {
      const prev = walker.previousNode();
      if (!(prev instanceof Text)) break;
      beforeText = `${prev.data} ${beforeText}`;
    }

    let afterText = "";
    if (range.endContainer.nodeType === Node.TEXT_NODE) {
      const endNode = range.endContainer as Text;
      afterText = endNode.data.slice(range.endOffset);
      walker.currentNode = endNode;
    } else {
      const childAfter = range.endContainer.childNodes[range.endOffset];
      const anchor = childAfter ? firstTextDescendant(childAfter, doc) : null;
      if (anchor) {
        afterText = anchor.data;
        walker.currentNode = anchor;
      } else {
        walker.currentNode = range.endContainer;
      }
    }
    while (afterText.length < MAX_CONTEXT_SCAN_CHARS) {
      const next = walker.nextNode();
      if (!(next instanceof Text)) break;
      afterText = `${afterText} ${next.data}`;
    }

    const prefix = normalizeContextSnippet(beforeText, "prefix");
    const suffix = normalizeContextSnippet(afterText, "suffix");
    return {
      ...(prefix ? { prefix } : {}),
      ...(suffix ? { suffix } : {}),
    };
  } catch {
    return {};
  }
}

/**
 * Reads the current user text selection from the host document, ignoring selections inside
 * DuoFlow's own overlay UI or password inputs.
 */
export function readHostPageSelection(doc: Document): PageSelectionSnapshot {
  const url = doc.defaultView?.location?.href ?? "";
  const title = doc.title?.trim() || undefined;
  const active = doc.activeElement;
  if (active instanceof HTMLInputElement && active.type.toLowerCase() === "password") {
    return { text: "", url, ...(title ? { title } : {}) };
  }
  if (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement) {
    const start = active.selectionStart;
    const end = active.selectionEnd;
    if (
      typeof start === "number" &&
      typeof end === "number" &&
      end > start &&
      !active.closest("[data-duoflow-root], [data-duoflow-owned]")
    ) {
      const text = normalizeSelectionText(active.value.slice(start, end));
      const prefix = normalizeContextSnippet(
        active.value.slice(Math.max(0, start - 160), start),
        "prefix",
      );
      const suffix = normalizeContextSnippet(active.value.slice(end, end + 160), "suffix");
      return {
        text,
        url,
        ...(title ? { title } : {}),
        ...(prefix ? { prefix } : {}),
        ...(suffix ? { suffix } : {}),
      };
    }
  }
  const selection = doc.getSelection();
  if (!selection || selection.rangeCount === 0 || selection.isCollapsed) {
    return { text: "", url, ...(title ? { title } : {}) };
  }
  const range = selection.getRangeAt(0);
  const anchorNode = range.commonAncestorContainer;
  const anchorElement =
    anchorNode.nodeType === Node.ELEMENT_NODE ? (anchorNode as Element) : anchorNode.parentElement;
  if (anchorElement?.closest("[data-duoflow-root], [data-duoflow-owned]")) {
    return { text: "", url, ...(title ? { title } : {}) };
  }
  const text = normalizeSelectionText(selection.toString());
  const context = text ? extractRangeContext(range, doc) : {};
  return { text, url, ...(title ? { title } : {}), ...context };
}
