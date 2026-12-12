export const PAGE_SELECTION_CHANGED_MESSAGE = "duoflow.page.selection.changed" as const;
export const PAGE_SELECTION_READ_MESSAGE = "duoflow.page.selection.read" as const;
export const MAX_LIVE_SELECTION_CHARS = 4_000;

export interface PageSelectionChangedMessage {
  type: typeof PAGE_SELECTION_CHANGED_MESSAGE;
  text: string;
  url: string;
  title?: string;
}

export interface PageSelectionSnapshot {
  text: string;
  url: string;
  title?: string;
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
    (candidate.title === undefined || typeof candidate.title === "string")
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
      return { text, url, ...(title ? { title } : {}) };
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
  return { text, url, ...(title ? { title } : {}) };
}
