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

interface MarkerEntry {
  range: Range;
  action: SelectionOperationAction;
  nodes: HTMLSpanElement[];
  background: string;
  color: string;
}

interface SelectionOperationRegistry {
  ownerDocument: Document;
  layer: HTMLDivElement;
  markers: Map<symbol, MarkerEntry>;
  frame: number | undefined;
  scheduleLayout(): void;
  dispose(): void;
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

const registries = new WeakMap<Document, SelectionOperationRegistry>();

function layoutMarker(registry: SelectionOperationRegistry, marker: MarkerEntry): void {
  const rects = rectsForRange(marker.range);
  while (marker.nodes.length < rects.length) {
    const node = registry.ownerDocument.createElement("span");
    node.setAttribute("aria-hidden", "true");
    node.dataset.webAssistSelectionOperation = marker.action;
    node.style.setProperty("position", "fixed", "important");
    node.style.setProperty("display", "block", "important");
    node.style.setProperty("pointer-events", "none", "important");
    node.style.setProperty("box-sizing", "border-box", "important");
    node.style.setProperty("border-radius", "2px", "important");
    node.style.setProperty("background", marker.background, "important");
    node.style.setProperty("box-shadow", `inset 0 -2px 0 ${marker.color}`, "important");
    registry.layer.append(node);
    marker.nodes.push(node);
  }
  marker.nodes.forEach((node, index) => {
    const rect = rects[index];
    if (!rect) {
      node.hidden = true;
      node.style.setProperty("display", "none", "important");
      return;
    }
    node.hidden = false;
    node.style.setProperty("display", "block", "important");
    node.style.setProperty("left", `${rect.left}px`, "important");
    node.style.setProperty("top", `${rect.top}px`, "important");
    node.style.setProperty("width", `${rect.width}px`, "important");
    node.style.setProperty("height", `${rect.height}px`, "important");
  });
}

function createRegistry(ownerDocument: Document): SelectionOperationRegistry | undefined {
  const parent = ownerDocument.documentElement ?? ownerDocument.body;
  if (!parent) return undefined;

  const layer = ownerDocument.createElement("div");
  layer.dataset.webAssistSelectionOperationLayer = "true";
  layer.style.setProperty("position", "fixed", "important");
  layer.style.setProperty("inset", "0", "important");
  layer.style.setProperty("z-index", "2147482999", "important");
  layer.style.setProperty("pointer-events", "none", "important");
  layer.style.setProperty("overflow", "visible", "important");
  parent.append(layer);

  let registry: SelectionOperationRegistry;
  const layout = () => {
    registry.frame = undefined;
    for (const marker of registry.markers.values()) layoutMarker(registry, marker);
  };
  const scheduleLayout = () => {
    if (registry.frame !== undefined) return;
    const view = ownerDocument.defaultView;
    if (!view?.requestAnimationFrame) {
      layout();
      return;
    }
    registry.frame = view.requestAnimationFrame(layout);
  };
  const onScroll = () => scheduleLayout();
  const onResize = () => scheduleLayout();
  const view = ownerDocument.defaultView;
  ownerDocument.addEventListener("scroll", onScroll, true);
  view?.addEventListener("resize", onResize, { passive: true });
  view?.visualViewport?.addEventListener("scroll", onResize, { passive: true });
  view?.visualViewport?.addEventListener("resize", onResize, { passive: true });

  registry = {
    ownerDocument,
    layer,
    markers: new Map(),
    frame: undefined,
    scheduleLayout,
    dispose() {
      ownerDocument.removeEventListener("scroll", onScroll, true);
      view?.removeEventListener("resize", onResize);
      view?.visualViewport?.removeEventListener("scroll", onResize);
      view?.visualViewport?.removeEventListener("resize", onResize);
      if (registry.frame !== undefined) view?.cancelAnimationFrame(registry.frame);
      registry.frame = undefined;
      registry.markers.clear();
      layer.remove();
      registries.delete(ownerDocument);
    },
  };
  registries.set(ownerDocument, registry);
  return registry;
}

/**
 * Draws temporary, non-interactive markers over page selections. Concurrent
 * operations share one Light DOM layer and one frame-coalesced layout registry
 * per document.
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

  const registry = registries.get(ownerDocument) ?? createRegistry(ownerDocument);
  if (!registry) return undefined;
  const token = Symbol("selection-operation");
  const { background, color } = colors[action];
  const marker: MarkerEntry = { range, action, nodes: [], background, color };
  registry.markers.set(token, marker);
  layoutMarker(registry, marker);

  return {
    clear() {
      const current = registries.get(ownerDocument);
      if (!current?.markers.has(token)) return;
      const active = current.markers.get(token);
      active?.nodes.forEach((node) => {
        node.remove();
      });
      current.markers.delete(token);
      if (current.markers.size === 0) current.dispose();
      else current.scheduleLayout();
    },
  };
}
