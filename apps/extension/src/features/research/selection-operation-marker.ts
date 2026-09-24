export type SelectionOperationAction =
  | "translation"
  | "explanation"
  | "highlight"
  | "note"
  | "conversation"
  | "tts";

export interface SelectionOperationMarker {
  clear(): void;
}

function rectsForRange(range: Range): DOMRect[] {
  try {
    const rects = [...range.getClientRects()].filter((rect) => rect.width > 0 && rect.height > 0);
    if (rects.length > 0) return rects;
    const rect = range.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 ? [rect] : [];
  } catch {
    return [];
  }
}

const colors: Record<SelectionOperationAction, { background: string; color: string }> = {
  translation: { background: "rgba(13, 148, 136, .2)", color: "#0d9488" },
  explanation: { background: "rgba(13, 148, 136, .2)", color: "#0d9488" },
  highlight: { background: "rgba(37, 99, 235, .22)", color: "#2563eb" },
  note: { background: "rgba(124, 58, 237, .2)", color: "#7c3aed" },
  conversation: { background: "rgba(8, 145, 178, .2)", color: "#0891b2" },
  tts: { background: "rgba(217, 119, 6, .2)", color: "#d97706" },
};

/**
 * Draws a temporary Light DOM marker over the selected text while a page
 * operation is running. The marker is independent from the Shadow DOM UI and
 * never captures pointer events.
 */
export function beginSelectionOperationMarker(
  sourceRange: Range | undefined,
  action: SelectionOperationAction,
  ownerDocument: Document = document,
): SelectionOperationMarker | undefined {
  if (!sourceRange || sourceRange.collapsed) return undefined;
  let range: Range;
  try {
    range = sourceRange.cloneRange();
  } catch {
    return undefined;
  }
  if (rectsForRange(range).length === 0) return undefined;

  const view = ownerDocument.defaultView;
  const layer = ownerDocument.createElement("div");
  layer.dataset.webAssistSelectionOperationLayer = "true";
  Object.assign(layer.style, {
    position: "fixed",
    inset: "0",
    zIndex: "2147482999",
    pointerEvents: "none",
    overflow: "visible",
  });
  const nodes: HTMLSpanElement[] = [];
  const { background, color } = colors[action];
  const layout = () => {
    const rects = rectsForRange(range);
    while (nodes.length < rects.length) {
      const node = ownerDocument.createElement("span");
      node.setAttribute("aria-hidden", "true");
      Object.assign(node.style, {
        position: "fixed",
        display: "block",
        pointerEvents: "none",
        boxSizing: "border-box",
        boxShadow: `inset 0 -2px 0 ${color}`,
        background,
        borderRadius: "2px",
        transition: "opacity 120ms ease",
      });
      node.dataset.webAssistSelectionOperation = action;
      layer.append(node);
      nodes.push(node);
    }
    nodes.forEach((node, index) => {
      const rect = rects[index];
      if (!rect) {
        node.hidden = true;
        return;
      }
      node.hidden = false;
      node.style.left = `${rect.left}px`;
      node.style.top = `${rect.top}px`;
      node.style.width = `${rect.width}px`;
      node.style.height = `${rect.height}px`;
    });
  };

  (ownerDocument.documentElement ?? ownerDocument.body).append(layer);
  layout();
  const onViewportChange = () => layout();
  view?.addEventListener("resize", onViewportChange);
  view?.addEventListener("scroll", onViewportChange, true);
  return {
    clear() {
      view?.removeEventListener("resize", onViewportChange);
      view?.removeEventListener("scroll", onViewportChange, true);
      layer.remove();
    },
  };
}
