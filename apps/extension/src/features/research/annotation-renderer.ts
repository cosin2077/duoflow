import type {
  AnnotationColor,
  AnnotationRecord,
  PageAnnotationRecord,
  ResearchAnchorRecord,
} from "@web-assist/contracts";
import { HOVER_DISMISS_DELAY_MS } from "./hover-surface";
import { appendSafeMarkdown } from "./safe-markdown";
import { normalizeQuoteText, resolveTextQuote } from "./text-quote";

interface HighlightRegistry {
  set(name: string, highlight: unknown): void;
  delete(name: string): boolean;
}

type HighlightFactory = (...ranges: Range[]) => unknown;

interface WrapResult {
  marks: HTMLElement[];
  /** False when the range no longer intersects live text, so nothing was wrapped. */
  resolved: boolean;
}

/**
 * Wrap only selected text leaves; extracting a cross-element Range clones host ancestors.
 *
 * Ranges are computed up front by the callers, and wrapping an earlier record detaches the text
 * nodes a later record points at, so an empty result is a real outcome rather than a no-op: the
 * caller must surface it instead of dropping the record silently.
 */
function wrapTextRange(range: Range, createMark: () => HTMLElement): WrapResult {
  const document = range.startContainer.ownerDocument;
  if (!document || range.collapsed) return { marks: [], resolved: false };
  const root = range.commonAncestorContainer;
  const nodes: Text[] = [];
  if (root.nodeType === Node.TEXT_NODE) nodes.push(root as Text);
  else {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) nodes.push(walker.currentNode as Text);
  }
  // Snapshot offsets before splitting, since live Range endpoints move with DOM mutations.
  const slices = nodes
    .filter((node) => range.intersectsNode(node))
    .map((node) => ({
      node,
      start: node === range.startContainer ? range.startOffset : 0,
      end: node === range.endContainer ? range.endOffset : node.length,
    }))
    .filter(({ start, end }) => end > start);
  const marks: HTMLElement[] = [];
  for (const { node, start, end } of slices.reverse()) {
    if (end < node.length) node.splitText(end);
    const selected = start ? node.splitText(start) : node;
    const mark = createMark();
    selected.replaceWith(mark);
    mark.append(selected);
    marks.unshift(mark);
  }
  return { marks, resolved: marks.length > 0 };
}

/**
 * Unwrap a highlight without normalizing the parent: normalize() merges the host's own adjacent
 * text nodes, which invalidates references the page framework still holds.
 */
function unwrapMark(mark: HTMLElement): void {
  const parent = mark.parentNode;
  if (!parent) return;
  mark.replaceWith(...mark.childNodes);
}

const colors: AnnotationColor[] = ["yellow", "pink", "red", "blue", "green"];

type HighlightEngine = "mark" | "highlight";

function nativeHighlights() {
  return typeof CSS !== "undefined" && CSS.highlights && typeof Highlight === "function"
    ? { registry: CSS.highlights, create: (...ranges: Range[]) => new Highlight(...ranges) }
    : undefined;
}

function paintHighlightRanges(
  registry: HighlightRegistry,
  createHighlight: HighlightFactory,
  rangesByColor: ReadonlyMap<AnnotationColor, Range[]>,
): void {
  for (const color of colors) {
    const name = `web-assist-${color}`;
    const ranges = rangesByColor.get(color);
    if (ranges?.length) registry.set(name, createHighlight(...ranges));
    else registry.delete(name);
  }
}

function clearHighlightRanges(registry: HighlightRegistry): void {
  for (const color of colors) registry.delete(`web-assist-${color}`);
}

export interface BrowserAnnotationRenderer {
  render(annotations: readonly AnnotationRecord[], root: Node): AnnotationRecord[];
  clear(): void;
}

export class ResearchAnchorRenderer {
  private marks: HTMLElement[] = [];

  private removeExistingRecordMark(root: Node, id: string): void {
    const scope = root instanceof Document || root instanceof HTMLElement ? root : root.parentNode;
    const existing = [
      ...(scope?.querySelectorAll<HTMLElement>("mark[data-web-assist-research]") ?? []),
    ].filter((mark) => mark.dataset.webAssistResearch === id);
    for (const mark of existing) unwrapMark(mark);
  }

  render(records: readonly ResearchAnchorRecord[], root: Node): ResearchAnchorRecord[] {
    this.clear();
    const unresolved: ResearchAnchorRecord[] = [];
    const unique = [...new Map(records.map((record) => [record.id, record])).values()];
    for (const record of unique) this.removeExistingRecordMark(root, record.id);
    // Wrapping an overlapping anchor changes the live Range endpoints. Resolve each quote
    // just before wrapping it, against the current text nodes.
    for (const record of unique.sort((left, right) => right.anchor.start - left.anchor.start)) {
      try {
        const range = resolveTextQuote(record.anchor, root);
        if (!range) {
          unresolved.push(record);
          continue;
        }
        const mark = (root.ownerDocument ?? document).createElement("mark");
        const pending =
          (record.kind === "translation" || record.kind === "explanation") &&
          (record.model === "pending" || record.content?.startsWith("正在"));
        mark.className = `wa-research-text is-${record.kind}${pending ? " is-pending" : ""}`;
        mark.style.backgroundColor = "transparent";
        mark.style.color = "inherit";
        mark.style.textDecoration = `${pending ? "dashed" : "dotted"} underline 1px ${
          record.kind === "agent"
            ? "#278747"
            : record.kind === "explanation"
              ? "#8366ba"
              : "#6658c8"
        }`;
        mark.style.textUnderlineOffset = "0.16em";
        mark.dataset.webAssistResearch = record.id;
        mark.title =
          record.kind === "translation"
            ? "翻译（点击查看）"
            : record.kind === "explanation"
              ? "解释（点击查看）"
              : "Inline 对话（点击继续）";
        const wrapped = wrapTextRange(range, () => mark.cloneNode(false) as HTMLElement);
        if (!wrapped.resolved) {
          unresolved.push(record);
          continue;
        }
        this.marks.push(...wrapped.marks);
      } catch {
        unresolved.push(record);
      }
    }
    return unresolved;
  }

  clear(): void {
    for (const mark of this.marks.splice(0)) unwrapMark(mark);
  }
}

export class AnnotationRenderer {
  constructor(
    private readonly registry: HighlightRegistry,
    private readonly createHighlight: HighlightFactory,
  ) {}

  render(annotations: readonly AnnotationRecord[], root: Node): AnnotationRecord[] {
    const byColor = new Map<AnnotationColor, Range[]>();
    const unresolved: AnnotationRecord[] = [];
    for (const annotation of annotations) {
      const range = resolveTextQuote(annotation.anchor, root);
      if (!range) {
        unresolved.push(annotation);
        continue;
      }
      const ranges = byColor.get(annotation.color) ?? [];
      ranges.push(range);
      byColor.set(annotation.color, ranges);
    }
    paintHighlightRanges(this.registry, this.createHighlight, byColor);
    return unresolved;
  }

  clear(): void {
    clearHighlightRanges(this.registry);
  }
}

export class MarkAnnotationRenderer implements BrowserAnnotationRenderer {
  private marks: HTMLElement[] = [];

  render(annotations: readonly AnnotationRecord[], root: Node): AnnotationRecord[] {
    this.clear();
    const resolved: Array<{ annotation: AnnotationRecord; range: Range }> = [];
    const unresolved: AnnotationRecord[] = [];
    for (const annotation of annotations) {
      const range = resolveTextQuote(annotation.anchor, root);
      if (range) resolved.push({ annotation, range });
      else unresolved.push(annotation);
    }
    resolved.sort((left, right) =>
      right.range.compareBoundaryPoints(Range.START_TO_START, left.range),
    );
    for (const { annotation, range } of resolved) {
      try {
        const mark = (root.ownerDocument ?? document).createElement("mark");
        mark.dataset.webAssistHighlight = annotation.color;
        const wrapped = wrapTextRange(range, () => mark.cloneNode(false) as HTMLElement);
        if (!wrapped.resolved) {
          unresolved.push(annotation);
          continue;
        }
        this.marks.push(...wrapped.marks);
      } catch {
        unresolved.push(annotation);
      }
    }
    return unresolved;
  }

  clear(): void {
    for (const mark of this.marks.splice(0)) unwrapMark(mark);
  }
}

/**
 * The CSS Highlight path only paints ranges and never mutates host text nodes, so it is the default
 * whenever the platform supports it; the mark wrapper rewrites the host DOM and is the fallback.
 */
export function createBrowserAnnotationRenderer(
  engine: HighlightEngine = "highlight",
): BrowserAnnotationRenderer {
  const native = engine === "highlight" ? nativeHighlights() : undefined;
  return native
    ? new AnnotationRenderer(native.registry, native.create)
    : new MarkAnnotationRenderer();
}

export interface PageAnnotationRenderResult {
  id: PageAnnotationRecord["id"];
  status: "rendered" | "unresolved" | "unsupported";
  reason?: string;
}

export type PageAnnotationRetryHandler = (
  record: PageAnnotationRecord,
) => Promise<PageAnnotationRecord>;
export type PageAnnotationMutationHandler = (
  records: readonly PageAnnotationRecord[],
  action: "note" | "removeNote" | "color" | "delete",
  value?: string,
) => Promise<PageAnnotationRecord[]>;
export type PageAnnotationRefreshHandler = (
  record: PageAnnotationRecord,
) => Promise<PageAnnotationRecord>;

export interface PageAnnotationCardActions {
  retry?: PageAnnotationRetryHandler;
  mutate?: PageAnnotationMutationHandler;
  refresh?: PageAnnotationRefreshHandler;
}

const isReadingAid = (record: PageAnnotationRecord) =>
  record.purpose === "translation" || record.purpose === "explanation";

function hasBlockingWebAssistUi(document: Document): boolean {
  const roots: Array<Document | ShadowRoot> = [document];
  for (let index = 0; index < roots.length; index += 1) {
    const root = roots[index];
    if (!root) continue;
    if (root.querySelector(".wa-selection-toolbar,[aria-modal='true']")) return true;
    for (const host of root.querySelectorAll<HTMLElement>("[data-web-assist-root],.wa-root")) {
      if (host.shadowRoot && !roots.includes(host.shadowRoot)) roots.push(host.shadowRoot);
    }
  }
  return false;
}

class PageAnnotationCard {
  private host: HTMLDivElement | undefined;
  private panel: HTMLElement | undefined;
  private anchor: HTMLElement | undefined;
  private records: PageAnnotationRecord[] = [];
  private candidates: PageAnnotationRecord[] = [];
  private activeCandidateId = "";
  private readonly statuses = new Map<string, string>();
  private readonly busy = new Set<string>();
  private editing: { recordId: string; value: string } | undefined;
  private deleteConfirmationId: string | undefined;
  private removeNoteConfirmationId: string | undefined;
  private pinned = false;
  private retryBatchActive = false;
  private visible = false;
  private hideTimer: number | undefined;
  private motion: { animation: Animation; phase: "enter" | "exit" } | undefined;
  private hoverTimer: number | undefined;
  private hoverCandidateKey = "";
  private pointerGesture: { x: number; y: number } | undefined;
  private suppressNextPointerClick = false;
  private suppressedRects: DOMRect[] = [];
  private suppressHoverUntilPointerLeaves = false;
  private layoutFrame = 0;
  private readonly disposers: Array<() => void> = [];

  constructor(
    private readonly document: Document,
    private readonly retry?: PageAnnotationRetryHandler,
    private readonly mutate?: PageAnnotationMutationHandler,
    private readonly refresh?: PageAnnotationRefreshHandler,
    private readonly requireTrustedActions = true,
    private readonly isUiLocked: () => boolean = () => false,
    private readonly onSelectCandidate?: (
      record: PageAnnotationRecord,
      candidates: readonly PageAnnotationRecord[],
    ) => void,
  ) {}

  get isPinned(): boolean {
    return this.pinned;
  }

  get currentAnchor(): HTMLElement | undefined {
    return this.anchor;
  }

  show(
    records: readonly PageAnnotationRecord[],
    anchor: HTMLElement,
    pin: boolean,
    candidates: readonly PageAnnotationRecord[] = records,
  ): void {
    const wasVisible = this.visible;
    this.cancelHide();
    this.cancelHover();
    const sameGroup =
      this.records.length === records.length &&
      this.records.every((record, index) => record.id === records[index]?.id);
    if (!sameGroup) {
      this.statuses.clear();
      this.editing = undefined;
      this.deleteConfirmationId = undefined;
      this.removeNoteConfirmationId = undefined;
    }
    this.records = [...records];
    this.candidates = [...candidates];
    this.activeCandidateId =
      candidates.find((candidate) => records.some((record) => record.id === candidate.id))?.id ??
      records[0]?.id ??
      "";
    this.anchor = anchor;
    if (pin) this.pinned = true;
    this.visible = true;
    this.ensureHost();
    this.render();
    if (!wasVisible) this.runMotion("enter");
  }

  scheduleShow(
    records: readonly PageAnnotationRecord[],
    anchor: HTMLElement,
    pin: boolean,
    candidates: readonly PageAnnotationRecord[],
    event?: { clientX?: number; clientY?: number },
  ): void {
    if (this.isUiLocked() || (!pin && event !== undefined && this.shouldSuppressHover(event)))
      return;
    const recordKey = records
      .map(({ id }) => id)
      .sort()
      .join("\u0000");
    const targetKey = [
      recordKey,
      candidates
        .map(({ id }) => id)
        .sort()
        .join("\u0000"),
    ].join("\u0001");
    if (pin) {
      const currentKey = this.records
        .map(({ id }) => id)
        .sort()
        .join("\u0000");
      if (this.visible && this.pinned && recordKey === currentKey) {
        this.dismiss(true);
      } else {
        this.show(records, anchor, true, candidates);
      }
      return;
    }
    if (this.pinned) return;
    if (
      this.visible &&
      this.candidates
        .map(({ id }) => id)
        .sort()
        .join("\u0000") ===
        candidates
          .map(({ id }) => id)
          .sort()
          .join("\u0000")
    ) {
      this.cancelHide();
      this.anchor = anchor;
      this.position();
      return;
    }
    this.cancelHide();
    if (this.hoverTimer !== undefined && this.hoverCandidateKey === targetKey) return;
    this.cancelHover();
    this.hoverCandidateKey = targetKey;
    const delay = this.visible ? 110 : 180;
    this.hoverTimer = this.document.defaultView?.setTimeout(() => {
      this.hoverTimer = undefined;
      this.hoverCandidateKey = "";
      if (this.isUiLocked() || this.pinned) return;
      this.show(records, anchor, false, candidates);
    }, delay);
  }

  private cancelHover(): void {
    if (this.hoverTimer !== undefined) this.document.defaultView?.clearTimeout(this.hoverTimer);
    this.hoverTimer = undefined;
    this.hoverCandidateKey = "";
  }

  private shouldSuppressHover(event?: { clientX?: number; clientY?: number }): boolean {
    if (!this.suppressHoverUntilPointerLeaves) return false;
    const x = Number(event?.clientX);
    const y = Number(event?.clientY);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return true;
    if (
      this.suppressedRects.some(
        (rect) =>
          x >= rect.left - 3 && x <= rect.right + 3 && y >= rect.top - 3 && y <= rect.bottom + 3,
      )
    )
      return true;
    this.suppressHoverUntilPointerLeaves = false;
    this.suppressedRects = [];
    return false;
  }

  dismiss(suppressHover = false, restoreFocus = false): void {
    if (suppressHover) {
      const rects = [
        this.anchor?.getBoundingClientRect(),
        this.panel?.getBoundingClientRect(),
      ].filter((rect): rect is DOMRect => !!rect && (rect.width > 0 || rect.height > 0));
      this.suppressedRects = rects;
      this.suppressHoverUntilPointerLeaves = true;
    }
    this.cancelHide();
    this.cancelHover();
    this.hide();
    if (restoreFocus) this.anchor?.focus?.();
  }

  hide(): void {
    this.cancelMotion();
    if (this.host) {
      this.host.hidden = true;
      this.host.style.display = "none";
    }
    this.pinned = false;
    this.visible = false;
  }

  scheduleHide(): void {
    if (this.pinned || this.hideTimer !== undefined) return;
    this.cancelHover();
    this.hideTimer = this.document.defaultView?.setTimeout(() => {
      this.hideTimer = undefined;
      if (
        this.panel?.matches(":hover") ||
        this.host?.shadowRoot?.activeElement ||
        this.anchor === this.document.activeElement
      )
        return;
      this.runMotion("exit", () => this.hide());
    }, HOVER_DISMISS_DELAY_MS);
  }

  cancelHide(): void {
    if (this.hideTimer !== undefined) this.document.defaultView?.clearTimeout(this.hideTimer);
    this.hideTimer = undefined;
    this.cancelMotion("exit");
  }

  private cancelMotion(phase?: "enter" | "exit"): void {
    const current = this.motion;
    if (!current || (phase && current.phase !== phase)) return;
    this.motion = undefined;
    current.animation.cancel();
  }

  private runMotion(phase: "enter" | "exit", onComplete: () => void = () => {}): void {
    this.cancelMotion();
    const panel = this.panel;
    const view = this.document.defaultView;
    if (
      !panel ||
      typeof panel.animate !== "function" ||
      view?.matchMedia?.("(prefers-reduced-motion: reduce)").matches
    ) {
      onComplete();
      return;
    }
    let animation: Animation;
    try {
      animation = panel.animate(
        phase === "exit"
          ? [
              { opacity: 1, transform: "translateY(0)" },
              { opacity: 0, transform: "translateY(3px)" },
            ]
          : [{ transform: "translateY(4px)" }, { transform: "translateY(0)" }],
        {
          duration: phase === "exit" ? 120 : 160,
          easing: phase === "exit" ? "cubic-bezier(.7,0,.84,0)" : "cubic-bezier(.16,1,.3,1)",
          fill: "both",
        },
      );
    } catch {
      onComplete();
      return;
    }
    this.motion = { animation, phase };
    animation.onfinish = () => {
      if (this.motion?.animation !== animation) return;
      this.motion = undefined;
      try {
        onComplete();
      } finally {
        animation.cancel();
      }
    };
  }

  clear(): void {
    this.cancelHide();
    this.cancelMotion();
    this.cancelHover();
    if (this.layoutFrame) this.document.defaultView?.cancelAnimationFrame(this.layoutFrame);
    this.layoutFrame = 0;
    for (const dispose of this.disposers.splice(0)) dispose();
    this.host?.remove();
    this.host = undefined;
    this.panel = undefined;
    this.anchor = undefined;
    this.records = [];
    this.candidates = [];
    this.activeCandidateId = "";
    this.statuses.clear();
    this.busy.clear();
    this.editing = undefined;
    this.deleteConfirmationId = undefined;
    this.removeNoteConfirmationId = undefined;
    this.retryBatchActive = false;
    this.pinned = false;
    this.visible = false;
    this.pointerGesture = undefined;
    this.suppressNextPointerClick = false;
    this.suppressedRects = [];
    this.suppressHoverUntilPointerLeaves = false;
  }

  private ensureHost(): void {
    if (this.host?.isConnected) return;
    this.observeUiRoots();
    const host = this.document.createElement("div");
    host.dataset.webAssistAnnotationCard = "true";
    host.dataset.webAssistRoot = "true";
    host.style.cssText =
      "position:fixed;z-index:2147483646;inset:0 auto auto 0;pointer-events:none;max-width:calc(100vw - 16px)";
    const shadow = host.attachShadow({ mode: "open" });
    const style = this.document.createElement("style");
    style.textContent = `
      :host {
        all: initial;
        color-scheme: light dark;
        font: 13px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
        --paper: light-dark(#fdfdff, #222534);
        --muted: light-dark(#f7f8fc, #191b28);
        --ink: light-dark(#202439, #f1f2f7);
        --secondary: light-dark(#6b7084, #a6aabd);
        --line: light-dark(#e2e4ee, #393d4f);
        --accent: light-dark(#5747ee, #9187ff);
        --tint: light-dark(#eeecff, #302c55);
        --danger: light-dark(#b3303a, #ff8792);
      }
      *{box-sizing:border-box}
      .panel{pointer-events:auto;width:min(360px,calc(100vw - 16px));max-height:min(440px,calc(100vh - 16px));overflow:auto;border:1px solid var(--line);border-radius:12px;background:var(--paper);color:var(--ink);box-shadow:0 8px 24px rgba(15,23,42,.16)}
      header{position:sticky;top:0;display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 12px;background:var(--paper);border-bottom:1px solid var(--line);font-weight:650}
      .close{display:grid;place-items:center;width:30px;height:30px;padding:0;border:0;background:transparent;color:var(--secondary);font:20px/1 system-ui;cursor:pointer;border-radius:6px}
      .close:hover{background:var(--muted);color:var(--ink)}
      section{padding:10px 12px;border-bottom:1px solid var(--line)}
      section:last-of-type{border-bottom:0}
      .targets{display:flex;flex-wrap:wrap;gap:4px;padding:8px 12px;border-bottom:1px solid var(--line)}
      button.target{margin:0;max-width:100%;overflow-wrap:anywhere}
      button.target[aria-pressed="true"]{border-color:var(--accent);background:var(--tint);color:var(--accent)}
      strong{display:block;margin-bottom:5px;font-size:13px}
      h4{margin:8px 0 3px;color:var(--secondary);font-size:11px;font-weight:650}
      p{margin:4px 0;white-space:pre-wrap;overflow-wrap:anywhere}
      h1,h2,h3,h4,h5,h6{margin:8px 0 4px;font-size:13px;line-height:1.35}
      pre{margin:6px 0;padding:8px;overflow:auto;border-radius:6px;background:var(--muted);white-space:pre-wrap}
      code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:.92em}
      blockquote{margin:6px 0;padding-left:8px;border-left:2px solid var(--line);color:var(--secondary)}
      ul{margin:4px 0;padding-left:19px}
      a{color:var(--accent);text-decoration:underline;overflow-wrap:anywhere}
      button.action{margin-top:7px;border:1px solid var(--line);border-radius:7px;background:var(--muted);color:var(--ink);padding:4px 8px;font:inherit;cursor:pointer}
      button.action:hover{background:var(--tint);border-color:var(--accent)}
      button{transition:background-color 140ms cubic-bezier(.16,1,.3,1),border-color 140ms cubic-bezier(.16,1,.3,1),color 140ms cubic-bezier(.16,1,.3,1)}
      @media (prefers-reduced-motion:reduce){button{transition:none}}
      button.action:disabled{cursor:wait;opacity:.65}
      .actions{display:flex;align-items:center;flex-wrap:wrap;gap:4px 8px;margin-top:8px}
      .actions button{margin-top:0}
      .actions button.secondary{padding-inline:5px;border-color:transparent;background:transparent;color:var(--secondary)}
      .actions button.secondary:hover{background:var(--muted);color:var(--danger)}
      .colors{display:flex;align-items:center;gap:9px;margin-right:4px}
      .edit-form textarea{width:100%;padding:6px 8px;border:1px solid var(--line);border-radius:6px;background:var(--muted);color:var(--ink);font:inherit}
      button.swatch{width:20px;height:20px;padding:0;border:1px solid rgba(15,23,42,.28);border-radius:50%;background:var(--swatch);cursor:pointer}
      button.swatch[aria-pressed="true"]{outline:2px solid var(--ink);outline-offset:2px}
      button.swatch:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
      .status{margin-top:4px;color:var(--secondary);font-size:12px}
      .status[data-error="true"]{color:var(--danger)}
      footer{padding:8px 12px;background:var(--muted);border-top:1px solid var(--line)}
    `;
    const panel = this.document.createElement("div");
    panel.className = "panel";
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-label", "网页标注详情");
    panel.tabIndex = -1;
    shadow.append(style, panel);
    const pointerEnter = () => this.cancelHide();
    const pointerLeave = (event: PointerEvent) => {
      if (this.isAnnotationTarget(event.relatedTarget)) return;
      this.scheduleHide();
    };
    panel.addEventListener("pointerenter", pointerEnter);
    panel.addEventListener("pointerleave", pointerLeave);
    const focusIn = () => this.cancelHide();
    const focusOut = (event: FocusEvent) => {
      if (
        event.relatedTarget instanceof Node &&
        (panel.contains(event.relatedTarget) || this.isAnnotationTarget(event.relatedTarget))
      )
        return;
      this.scheduleHide();
    };
    panel.addEventListener("focusin", focusIn);
    panel.addEventListener("focusout", focusOut);
    this.disposers.push(() => panel.removeEventListener("pointerenter", pointerEnter));
    this.disposers.push(() => panel.removeEventListener("pointerleave", pointerLeave));
    this.disposers.push(() => panel.removeEventListener("focusin", focusIn));
    this.disposers.push(() => panel.removeEventListener("focusout", focusOut));
    const onPointerDown = (event: PointerEvent) => {
      if (event.button != null && event.button !== 0) return;
      this.pointerGesture = { x: event.clientX, y: event.clientY };
      this.suppressNextPointerClick = false;
      const target = this.eventElement(event.target);
      if (
        this.visible &&
        !target?.closest("[data-web-assist-annotation-card]") &&
        !this.isAnnotationTarget(target)
      )
        this.dismiss(true);
    };
    const onPointerMove = (event: PointerEvent) => {
      if (
        this.pointerGesture &&
        Math.hypot(event.clientX - this.pointerGesture.x, event.clientY - this.pointerGesture.y) > 5
      )
        this.suppressNextPointerClick = true;
      this.shouldSuppressHover(event);
    };
    const onPointerUp = () => {
      this.pointerGesture = undefined;
    };
    const onPointerCancel = () => {
      this.pointerGesture = undefined;
      this.suppressNextPointerClick = false;
    };
    const onClickCapture = (event: MouseEvent) => {
      const target = this.eventElement(event.target);
      if (this.suppressNextPointerClick && event.detail > 0 && this.isAnnotationTarget(target)) {
        event.preventDefault();
        event.stopPropagation();
      }
      this.suppressNextPointerClick = false;
      this.pointerGesture = undefined;
    };
    const onFocusIn = () => {
      if (this.isUiLocked()) this.dismiss(true);
    };
    this.document.addEventListener("pointerdown", onPointerDown, true);
    this.document.addEventListener("pointermove", onPointerMove, true);
    this.document.addEventListener("pointerup", onPointerUp, true);
    this.document.addEventListener("pointercancel", onPointerCancel, true);
    this.document.addEventListener("click", onClickCapture, true);
    this.document.addEventListener("focusin", onFocusIn, true);
    this.disposers.push(() =>
      this.document.removeEventListener("pointerdown", onPointerDown, true),
    );
    this.disposers.push(() =>
      this.document.removeEventListener("pointermove", onPointerMove, true),
    );
    this.disposers.push(() => this.document.removeEventListener("pointerup", onPointerUp, true));
    this.disposers.push(() =>
      this.document.removeEventListener("pointercancel", onPointerCancel, true),
    );
    this.disposers.push(() => this.document.removeEventListener("click", onClickCapture, true));
    this.disposers.push(() => this.document.removeEventListener("focusin", onFocusIn, true));
    const view = this.document.defaultView;
    const schedulePosition = () => {
      if (this.layoutFrame) return;
      const requestFrame =
        view?.requestAnimationFrame?.bind(view) ??
        ((callback: FrameRequestCallback) => view?.setTimeout(() => callback(Date.now()), 16) ?? 0);
      this.layoutFrame = requestFrame(() => {
        this.layoutFrame = 0;
        this.position();
      });
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && this.visible) this.dismiss(true, this.pinned);
    };
    this.document.addEventListener("scroll", schedulePosition, true);
    view?.addEventListener("resize", schedulePosition);
    view?.visualViewport?.addEventListener("scroll", schedulePosition);
    view?.visualViewport?.addEventListener("resize", schedulePosition);
    this.document.addEventListener("keydown", onKeyDown);
    this.disposers.push(() => this.document.removeEventListener("scroll", schedulePosition, true));
    this.disposers.push(() => view?.removeEventListener("resize", schedulePosition));
    this.disposers.push(() =>
      view?.visualViewport?.removeEventListener("scroll", schedulePosition),
    );
    this.disposers.push(() =>
      view?.visualViewport?.removeEventListener("resize", schedulePosition),
    );
    this.disposers.push(() => this.document.removeEventListener("keydown", onKeyDown));
    (this.document.body ?? this.document.documentElement).append(host);
    this.host = host;
    this.panel = panel;
  }

  private observeUiRoots(): void {
    const Observer = this.document.defaultView?.MutationObserver;
    if (!Observer) return;
    for (const rootHost of this.document.querySelectorAll<HTMLElement>(
      "[data-web-assist-root],.wa-root",
    )) {
      const root = rootHost.shadowRoot;
      if (!root) continue;
      const observer = new Observer(() => {
        if (this.isUiLocked()) this.dismiss(true);
      });
      observer.observe(root, {
        attributes: true,
        attributeFilter: ["aria-modal", "class", "hidden"],
        childList: true,
        subtree: true,
      });
      this.disposers.push(() => observer.disconnect());
    }
  }

  private render(): void {
    if (!this.panel) return;
    const header = this.document.createElement("header");
    const title = this.document.createElement("span");
    title.textContent =
      this.records.length > 1 ? `标注详情（${this.records.length} 项）` : "标注详情";
    const close = this.document.createElement("button");
    close.className = "close";
    close.type = "button";
    close.setAttribute("aria-label", "关闭标注详情");
    close.textContent = "×";
    close.addEventListener("click", () => this.dismiss(true, true));
    header.append(title, close);
    this.panel.replaceChildren(header);

    if (this.candidates.length > 1) {
      const targets = this.document.createElement("div");
      targets.className = "targets";
      targets.setAttribute("role", "group");
      targets.setAttribute("aria-label", "重叠标注目标");
      const activeId = this.activeCandidateId;
      for (const candidate of this.candidates) {
        const selector = this.document.createElement("button");
        selector.className = "action target";
        selector.type = "button";
        selector.dataset.waAnnotationTarget = candidate.id;
        selector.setAttribute("aria-pressed", String(candidate.id === activeId));
        const kind =
          candidate.presentation.style === "note" || candidate.purpose === "note"
            ? "注释"
            : candidate.purpose === "translation"
              ? "翻译"
              : candidate.purpose === "explanation"
                ? "解释"
                : "高亮";
        const exact =
          candidate.target.kind === "text"
            ? candidate.target.anchor.exact
            : candidate.content?.title || "标注";
        const preview = exact.length > 36 ? `${exact.slice(0, 35)}…` : exact;
        selector.textContent = `${kind} · ${preview}`;
        selector.addEventListener("click", () =>
          this.onSelectCandidate?.(candidate, this.candidates),
        );
        targets.append(selector);
      }
      this.panel.append(targets);
    }

    const renderedMutationGroups = new Set<string>();
    for (const record of this.records) {
      const section = this.document.createElement("section");
      section.dataset.annotationId = record.id;
      if (record.content?.title) {
        const heading = this.document.createElement("strong");
        heading.textContent = record.content.title;
        section.append(heading);
      }
      for (const item of record.content?.sections ?? []) {
        if (item.title) {
          const subheading = this.document.createElement("h4");
          subheading.textContent = item.title;
          section.append(subheading);
        }
        appendSafeMarkdown(section, item.markdown);
      }
      if (record.content?.sources?.length) {
        const heading = this.document.createElement("h4");
        heading.textContent = "来源";
        const list = this.document.createElement("ul");
        for (const source of record.content.sources) {
          const url = safeSourceUrl(source.url);
          if (!url) continue;
          const item = this.document.createElement("li");
          const link = this.document.createElement("a");
          link.href = url;
          link.target = "_blank";
          link.rel = "noopener noreferrer";
          link.textContent = source.title || source.url;
          item.append(link);
          list.append(item);
        }
        if (list.childNodes.length) section.append(heading, list);
      }
      if (!record.content?.sections?.length && record.target.kind === "text") {
        const quote = this.document.createElement("blockquote");
        quote.textContent = record.target.anchor.exact;
        section.append(quote);
      }
      if (this.retry && isReadingAid(record)) {
        const button = this.document.createElement("button");
        button.className = "action";
        button.type = "button";
        button.dataset.retryAnnotation = record.id;
        button.textContent = record.purpose === "explanation" ? "重新解释" : "重新翻译";
        button.disabled = this.retryBatchActive || this.busy.has(record.id);
        button.addEventListener("click", (event) => {
          if (this.requireTrustedActions && !event.isTrusted) return;
          const group = record.groupId
            ? this.records.filter(
                (candidate) => candidate.groupId === record.groupId && isReadingAid(candidate),
              )
            : [record];
          void this.retryRecords(group);
        });
        section.append(button);
      }
      const mutationGroupKey = record.groupId ? `group:${record.groupId}` : `id:${record.id}`;
      if (!renderedMutationGroups.has(mutationGroupKey)) {
        renderedMutationGroups.add(mutationGroupKey);
        this.appendMutationActions(section, record);
      }
      const statusText = this.statuses.get(record.id);
      if (statusText) {
        const status = this.document.createElement("div");
        status.className = "status";
        status.dataset.annotationStatus = record.id;
        status.dataset.error = statusText.startsWith("失败：") ? "true" : "false";
        status.setAttribute("role", "status");
        status.textContent = statusText;
        section.append(status);
      }
      this.panel.append(section);
    }

    const firstGroupId = this.records[0]?.groupId;
    const retryable = this.records.filter(
      (record) => isReadingAid(record) && (!firstGroupId || record.groupId === firstGroupId),
    );
    if (this.retry && firstGroupId && retryable.length > 1) {
      const footer = this.document.createElement("footer");
      const button = this.document.createElement("button");
      button.className = "action";
      button.type = "button";
      button.textContent = retryable.every((record) => record.purpose === "translation")
        ? "重试同组翻译"
        : retryable.every((record) => record.purpose === "explanation")
          ? "重试同组解释"
          : "重试同组阅读辅助";
      button.disabled = this.retryBatchActive;
      button.addEventListener("click", (event) => {
        if (this.requireTrustedActions && !event.isTrusted) return;
        void this.retryRecords(retryable);
      });
      footer.append(button);
      this.panel.append(footer);
    }
    this.position();
  }

  private eventElement(target: EventTarget | null): Element | undefined {
    if (target instanceof Element) return target;
    if (target instanceof Node) return target.parentElement ?? undefined;
    return undefined;
  }

  private isAnnotationTarget(target: EventTarget | Element | null | undefined): boolean {
    const element = target instanceof Element ? target : null;
    return !!element?.closest("[data-web-assist-annotation-v3]");
  }

  private appendMutationActions(section: HTMLElement, record: PageAnnotationRecord): void {
    if (!this.mutate) return;
    const group = record.groupId
      ? this.records.filter((candidate) => candidate.groupId === record.groupId)
      : [record];
    const actions = this.document.createElement("div");
    actions.className = "actions";
    const actionButton = (
      label: string,
      action: "note" | "removeNote" | "color" | "delete",
      affected = [record],
      value?: string,
    ) => {
      const button = this.document.createElement("button");
      button.className = "action";
      button.type = "button";
      button.textContent = label;
      button.disabled = this.busy.has(record.id);
      if (action === "delete" && this.deleteConfirmationId === record.id) {
        button.dataset.confirmAnnotationDelete = record.id;
      }
      button.addEventListener("click", (event) => {
        if (this.requireTrustedActions && !event.isTrusted) return;
        if (action === "note") {
          const noteSections = record.content?.sections?.filter((item) =>
            /^(注释|note)$/i.test(item.title ?? ""),
          );
          this.editing = {
            recordId: record.id,
            value:
              noteSections?.[0]?.markdown ??
              (record.purpose === "note" || record.presentation.style === "note"
                ? record.content?.sections?.map((item) => item.markdown).join("\n\n")
                : undefined) ??
              "",
          };
          this.render();
        } else if (action === "delete") {
          if (this.deleteConfirmationId === record.id) void this.mutateRecords(affected, action);
          else {
            this.deleteConfirmationId = record.id;
            this.render();
          }
        } else if (action === "removeNote") {
          if (this.removeNoteConfirmationId === record.id) {
            void this.mutateRecords(affected, action, value);
          } else {
            this.removeNoteConfirmationId = record.id;
            this.render();
          }
        } else {
          void this.mutateRecords(affected, action, value);
        }
      });
      if (action === "delete" || action === "removeNote") {
        button.classList.toggle(
          "secondary",
          this.deleteConfirmationId !== record.id && this.removeNoteConfirmationId !== record.id,
        );
      }
      actions.append(button);
    };

    if (isReadingAid(record)) {
      actionButton(
        this.deleteConfirmationId === record.id ? "确认删除" : "删除标注",
        "delete",
        group,
      );
    } else if (record.presentation.style === "note" || record.purpose === "note") {
      actionButton("编辑", "note");
      actionButton(
        this.removeNoteConfirmationId === record.id ? "确认移除注释" : "移除注释",
        "removeNote",
        group,
      );
      actionButton(
        this.deleteConfirmationId === record.id ? "确认删除" : "删除标注",
        "delete",
        group,
      );
    } else if (record.presentation.style === "highlight") {
      actionButton("添加注释", "note", group);
      actionButton(
        this.deleteConfirmationId === record.id ? "确认删除" : "删除标注",
        "delete",
        group,
      );
    } else {
      actionButton(this.deleteConfirmationId === record.id ? "确认删除" : "删除标注", "delete");
    }
    if (
      !isReadingAid(record) &&
      (record.presentation.style === "note" || record.presentation.style === "highlight")
    ) {
      const palette = this.document.createElement("div");
      palette.className = "colors";
      palette.setAttribute("role", "group");
      palette.setAttribute("aria-label", "标注颜色");
      const swatches: Array<{
        color: "yellow" | "green" | "blue" | "pink";
        label: string;
        value: string;
      }> = [
        { color: "yellow", label: "柔黄", value: "#eab308" },
        { color: "green", label: "柔绿", value: "#22c55e" },
        { color: "blue", label: "柔蓝", value: "#38bdf8" },
        { color: "pink", label: "柔粉", value: "#ec4899" },
      ];
      for (const swatch of swatches) {
        const button = this.document.createElement("button");
        button.type = "button";
        button.className = "swatch";
        button.dataset.annotationColor = swatch.color;
        button.title = swatch.label;
        button.setAttribute("aria-label", `设为${swatch.label}`);
        button.setAttribute("aria-pressed", String(record.presentation.color === swatch.color));
        button.style.setProperty("--swatch", swatch.value);
        button.addEventListener("click", (event) => {
          if (this.requireTrustedActions && !event.isTrusted) return;
          void this.mutateRecords(group, "color", swatch.color);
        });
        palette.append(button);
      }
      actions.prepend(palette);
    }
    if (this.deleteConfirmationId === record.id) {
      actions.setAttribute("aria-label", "确认删除这条标注");
      const cancel = this.document.createElement("button");
      cancel.className = "action";
      cancel.type = "button";
      cancel.textContent = "取消";
      cancel.dataset.cancelAnnotationDelete = record.id;
      cancel.addEventListener("click", (event) => {
        if (this.requireTrustedActions && !event.isTrusted) return;
        this.deleteConfirmationId = undefined;
        this.render();
      });
      actions.append(cancel);
    }
    if (this.removeNoteConfirmationId === record.id) {
      actions.setAttribute("aria-label", "确认移除注释并保留标注");
      const cancel = this.document.createElement("button");
      cancel.className = "action";
      cancel.type = "button";
      cancel.textContent = "取消";
      cancel.dataset.cancelAnnotationNoteRemoval = record.id;
      cancel.addEventListener("click", (event) => {
        if (this.requireTrustedActions && !event.isTrusted) return;
        this.removeNoteConfirmationId = undefined;
        this.render();
      });
      actions.append(cancel);
    }
    section.append(actions);

    if (this.editing?.recordId !== record.id) return;
    const form = this.document.createElement("form");
    form.className = "edit-form";
    const textarea = this.document.createElement("textarea");
    textarea.value = this.editing.value;
    textarea.maxLength = 16_384;
    textarea.rows = 3;
    textarea.setAttribute("aria-label", "标注注释");
    const save = this.document.createElement("button");
    save.className = "action";
    save.type = "submit";
    save.textContent = "保存注释";
    const cancel = this.document.createElement("button");
    cancel.className = "action";
    cancel.type = "button";
    cancel.textContent = "取消";
    cancel.addEventListener("click", () => {
      this.editing = undefined;
      this.render();
    });
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      if (this.requireTrustedActions && !event.isTrusted) return;
      const note = textarea.value.trim();
      if (!note) {
        textarea.setCustomValidity("注释内容不能为空");
        textarea.reportValidity();
        return;
      }
      this.editing = { recordId: record.id, value: note };
      void this.mutateRecords(group, "note", note);
    });
    form.append(textarea, save, cancel);
    section.append(form);
  }

  private async refreshAfterConflict(
    records: readonly PageAnnotationRecord[],
    error: unknown,
  ): Promise<boolean> {
    const value = error as { code?: unknown; message?: unknown; detail?: unknown } | null;
    const description = [value?.code, value?.message, value?.detail, error]
      .map((part) => String(part ?? ""))
      .join(" ");
    if (!this.refresh || !/REVISION_CONFLICT|标注已变化|revision conflict/i.test(description)) {
      return false;
    }
    if (records.length === 0) return false;
    const refreshed = await Promise.allSettled(records.map((record) => this.refresh?.(record)));
    let didRefresh = false;
    for (const result of refreshed) {
      if (result.status !== "fulfilled" || !result.value) continue;
      const index = this.records.findIndex(({ id }) => id === result.value?.id);
      if (index < 0 || !result.value) continue;
      this.records[index] = result.value;
      didRefresh = true;
    }
    return didRefresh;
  }

  private async mutateRecords(
    records: readonly PageAnnotationRecord[],
    action: "note" | "removeNote" | "color" | "delete",
    value?: string,
  ): Promise<void> {
    if (!this.mutate || records.length === 0) return;
    const primary = records[0];
    if (!primary) return;
    this.busy.add(primary.id);
    this.render();
    try {
      const updated = await this.mutate(records, action, value);
      const updatedById = new Map(updated.map((record) => [record.id, record]));
      this.records = this.records
        .map((record) => updatedById.get(record.id) ?? record)
        .filter((record) => action !== "delete" || !records.some(({ id }) => record.id === id));
      if (action === "note") this.editing = undefined;
      this.statuses.set(primary.id, action === "delete" ? "已删除" : "已更新");
      this.deleteConfirmationId = undefined;
      this.removeNoteConfirmationId = undefined;
    } catch (error) {
      this.statuses.set(
        primary.id,
        (await this.refreshAfterConflict(records, error))
          ? "记录已更新，请重新操作"
          : `失败：${error instanceof Error ? error.message : String(error || "标注更新失败")}`,
      );
    } finally {
      this.busy.delete(primary.id);
      this.render();
    }
  }

  private async retryRecords(records: readonly PageAnnotationRecord[]): Promise<void> {
    if (!this.retry || this.retryBatchActive) return;
    this.retryBatchActive = true;
    try {
      this.render();
      for (const original of records) {
        const current = this.records.find((record) => record.id === original.id) ?? original;
        this.busy.add(current.id);
        this.statuses.set(current.id, "处理中…");
        this.render();
        try {
          const updated = await this.retry(current);
          if (
            updated.id !== current.id ||
            updated.pageKey !== current.pageKey ||
            updated.revision <= current.revision
          ) {
            throw new Error("重试返回了过期或不匹配的标注记录");
          }
          const index = this.records.findIndex((record) => record.id === updated.id);
          if (index >= 0) this.records[index] = updated;
          this.statuses.set(updated.id, "已更新");
        } catch (error) {
          this.statuses.set(
            current.id,
            (await this.refreshAfterConflict([current], error))
              ? "记录已更新，请重新操作"
              : `失败：${error instanceof Error ? error.message : String(error || "重试失败")}`,
          );
        } finally {
          this.busy.delete(current.id);
          this.render();
        }
      }
    } finally {
      this.retryBatchActive = false;
      this.render();
    }
  }

  private position(): void {
    if (!this.visible || !this.host || !this.anchor?.isConnected) return;
    const rect = this.anchor.getBoundingClientRect();
    const view = this.document.defaultView;
    const width = view?.innerWidth ?? 1024;
    const height = view?.innerHeight ?? 768;
    if (rect.bottom < 0 || rect.top > height || rect.right < 0 || rect.left > width) {
      this.host.hidden = true;
      this.host.style.display = "none";
      return;
    }
    this.host.hidden = false;
    this.host.style.display = "block";
    const cardWidth = Math.min(360, width - 16);
    const cardHeight = this.panel?.getBoundingClientRect().height || 0;
    let left = rect.left;
    if (left + cardWidth > width - 8) left = rect.right - cardWidth;
    left = Math.min(Math.max(8, left), Math.max(8, width - cardWidth - 8));
    let top = rect.bottom + 8;
    if (top + cardHeight > height - 8) top = rect.top - cardHeight - 8;
    top = Math.min(Math.max(8, top), Math.max(8, height - cardHeight - 8));
    this.host.style.left = `${left}px`;
    this.host.style.top = `${top}px`;
  }
}

function safeSourceUrl(value: string): string | undefined {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:" ? url.href : undefined;
  } catch {
    return undefined;
  }
}

function v3Range(record: PageAnnotationRecord, root: Node): Range | undefined {
  if (record.target.kind !== "text") return undefined;
  const { anchor } = record.target;
  return resolveTextQuote(
    {
      exact: anchor.exact,
      prefix: anchor.prefix ?? "",
      suffix: anchor.suffix ?? "",
      start: anchor.startHint ?? 0,
      end: anchor.endHint ?? (anchor.startHint ?? 0) + anchor.exact.length,
    },
    root,
  );
}

/** Light-DOM renderer for the V3 authority model. Storage commits do not depend on rendering. */
export class PageAnnotationRenderer {
  private readonly document: Document;
  private readonly marks: HTMLElement[] = [];
  private readonly outlined = new Map<
    HTMLElement,
    { outline: string; marker: string | null; title: string | null; tabIndex: string | null }
  >();
  private readonly records = new Map<string, PageAnnotationRecord>();
  private readonly renderedIds = new Set<string>();
  private readonly unresolvedIds = new Set<string>();
  private readonly listeners: Array<() => void> = [];
  private readonly card: PageAnnotationCard;
  private interactionLocked = false;
  private highlightEngine: HighlightEngine = "mark";
  private nativeHighlightRegistry: HighlightRegistry | undefined;
  private readonly isExternalUiLocked: () => boolean;
  private observer: MutationObserver | undefined;
  private reconcileTimer: number | undefined;
  private autoRecoveryFingerprint = "";
  private autoRecoveryAttempts = 0;
  private autoRecoveryWindowStart = 0;
  private autoRecoveryWindowAttempts = 0;

  constructor(
    onRetry?: PageAnnotationRetryHandler,
    pageDocument: Document = document,
    requireTrustedActions = true,
    onMutate?: PageAnnotationMutationHandler,
    onRefresh?: PageAnnotationRefreshHandler,
    isExternalUiLocked?: () => boolean,
  ) {
    this.document = pageDocument;
    this.isExternalUiLocked = isExternalUiLocked ?? (() => hasBlockingWebAssistUi(pageDocument));
    const retryAndStore = onRetry
      ? async (record: PageAnnotationRecord) => {
          const updated = await onRetry(record);
          this.records.set(updated.id, updated);
          return updated;
        }
      : undefined;
    const refreshAndStore = onRefresh
      ? async (record: PageAnnotationRecord) => {
          const updated = await onRefresh(record);
          this.records.set(updated.id, updated);
          return updated;
        }
      : undefined;
    const mutateAndStore = onMutate
      ? async (
          records: readonly PageAnnotationRecord[],
          action: "note" | "removeNote" | "color" | "delete",
          value?: string,
        ) => {
          const anchorId = this.card.currentAnchor?.dataset.webAssistAnnotationV3;
          const pinned = this.card.isPinned;
          const groupId = records[0]?.groupId;
          const updated = await onMutate(records, action, value);
          if (action === "delete") {
            for (const record of records) this.records.delete(record.id);
          } else {
            for (const record of updated) this.records.set(record.id, record);
          }
          this.render([...this.records.values()], pageDocument.body);
          const remaining = groupId
            ? [...this.records.values()].filter((record) => record.groupId === groupId)
            : updated;
          const nextAnchor = this.findRenderedAnchor([
            ...(anchorId ? [anchorId] : []),
            ...remaining.map((record) => record.id),
          ]);
          if (remaining.length && nextAnchor) {
            this.card.show(remaining, nextAnchor, pinned || true);
          }
          return updated;
        }
      : undefined;
    this.card = new PageAnnotationCard(
      pageDocument,
      retryAndStore,
      mutateAndStore,
      refreshAndStore,
      requireTrustedActions,
      () => this.interactionLocked || this.isExternalUiLocked(),
      (record, candidates) => this.selectCandidate(record, candidates),
    );
  }

  setHighlightEngine(engine: HighlightEngine): void {
    if (engine === this.highlightEngine) return;
    this.highlightEngine = engine;
    this.applyHighlightEngine();
  }

  private applyHighlightEngine(): void {
    const native = this.highlightEngine === "highlight" ? nativeHighlights() : undefined;
    const rangesByColor = new Map<AnnotationColor, Range[]>();
    for (const mark of this.marks) {
      const record = this.records.get(mark.dataset.webAssistAnnotationV3 ?? "");
      if (record?.presentation.style !== "highlight") continue;
      const color = record.presentation.color === "auto" ? "yellow" : record.presentation.color;
      mark.style.backgroundColor = native ? "transparent" : this.color(color);
      if (!native) continue;
      // The canonical mark remains the click/focus target. The native range only paints it.
      const range = this.document.createRange();
      range.selectNodeContents(mark);
      const colorRanges = rangesByColor.get(color) ?? [];
      colorRanges.push(range);
      rangesByColor.set(color, colorRanges);
    }
    if (native) {
      this.nativeHighlightRegistry = native.registry;
      paintHighlightRanges(native.registry, native.create, rangesByColor);
    } else {
      this.clearNativeHighlights();
    }
  }

  private clearNativeHighlights(): void {
    if (this.nativeHighlightRegistry) clearHighlightRanges(this.nativeHighlightRegistry);
    this.nativeHighlightRegistry = undefined;
  }

  setInteractionLocked(locked: boolean): void {
    this.interactionLocked = locked;
    if (locked) this.card.dismiss(true);
  }

  replaceRecord(record: PageAnnotationRecord): void {
    this.records.set(record.id, record);
    const anchor = this.card.currentAnchor;
    if (!anchor?.isConnected) return;
    const visible = [...this.records.values()].filter((candidate) =>
      record.groupId ? candidate.groupId === record.groupId : candidate.id === record.id,
    );
    this.card.show(visible, anchor, this.card.isPinned);
  }

  render(
    records: readonly PageAnnotationRecord[],
    root: Document | HTMLElement,
  ): PageAnnotationRenderResult[] {
    this.resetAutoRecovery();
    return this.renderRecords(records, root);
  }

  private renderRecords(
    records: readonly PageAnnotationRecord[],
    root: Document | HTMLElement,
  ): PageAnnotationRenderResult[] {
    this.clear();
    const results: PageAnnotationRenderResult[] = [];
    const text: Array<{ record: PageAnnotationRecord; range: Range }> = [];
    for (const record of records) {
      if (record.tombstone) continue;
      this.records.set(record.id, record);
      if (record.target.kind === "element") {
        const element = root.querySelector<HTMLElement>(record.target.selectorHint);
        if (!element) {
          results.push({ id: record.id, status: "unresolved", reason: "element_not_found" });
          continue;
        }
        if (record.presentation.style !== "outline" && record.presentation.style !== "note") {
          results.push({ id: record.id, status: "unsupported", reason: "unsupported_style" });
          continue;
        }
        if (!this.outlined.has(element)) {
          this.outlined.set(element, {
            outline: element.style.outline,
            marker: element.getAttribute("data-web-assist-annotation-v3"),
            title: element.getAttribute("title"),
            tabIndex: element.getAttribute("tabindex"),
          });
        }
        element.dataset.webAssistAnnotationV3 = record.id;
        element.style.outline = `2px solid ${this.color(record.presentation.color)}`;
        this.attachInteractions(element, record);
        results.push({ id: record.id, status: "rendered" });
        continue;
      }
      const range = v3Range(record, root);
      if (!range) {
        results.push({ id: record.id, status: "unresolved", reason: "text_not_found" });
        continue;
      }
      text.push({ record, range });
    }
    text.sort((left, right) => right.range.compareBoundaryPoints(Range.START_TO_START, left.range));
    for (const { record, range } of text) {
      try {
        const mark = (root.ownerDocument ?? root).createElement("mark");
        mark.dataset.webAssistAnnotationV3 = record.id;
        mark.dataset.webAssistAnnotationStyle = record.presentation.style;
        mark.style.color = "inherit";
        const color = this.color(record.presentation.color);
        if (record.presentation.style === "underline") {
          mark.style.backgroundColor = "transparent";
          mark.style.textDecoration = `underline 2px ${color}`;
        }
        if (record.presentation.style === "note") {
          mark.style.backgroundColor = "transparent";
          mark.style.borderBottom = `2px dotted ${color}`;
        }
        const wrapped = wrapTextRange(range, () => mark.cloneNode(false) as HTMLElement);
        if (!wrapped.resolved) {
          results.push({ id: record.id, status: "unresolved", reason: "range_render_failed" });
          continue;
        }
        this.marks.push(...wrapped.marks);
        for (const fragment of wrapped.marks) this.attachInteractions(fragment, record);
        results.push({ id: record.id, status: "rendered" });
      } catch {
        results.push({ id: record.id, status: "unresolved", reason: "range_render_failed" });
      }
    }
    this.applyHighlightEngine();
    this.renderedIds.clear();
    this.unresolvedIds.clear();
    for (const result of results) {
      if (result.status === "rendered") this.renderedIds.add(result.id);
      if (result.status === "unresolved") this.unresolvedIds.add(result.id);
    }
    this.observePageMutations(root);
    return results;
  }

  verify(
    records: readonly PageAnnotationRecord[],
    root: Document | HTMLElement,
  ): PageAnnotationRenderResult[] {
    const results = this.render(records, root);
    this.clear();
    return results;
  }

  clear(): void {
    this.observer?.disconnect();
    this.observer = undefined;
    if (this.reconcileTimer !== undefined) {
      this.document.defaultView?.clearTimeout(this.reconcileTimer);
      this.reconcileTimer = undefined;
    }
    this.clearVisuals();
  }

  private clearVisuals(): void {
    this.clearNativeHighlights();
    this.card.clear();
    for (const dispose of this.listeners.splice(0)) dispose();
    this.records.clear();
    this.renderedIds.clear();
    this.unresolvedIds.clear();
    for (const mark of this.marks.splice(0)) unwrapMark(mark);
    for (const [element, previous] of this.outlined) {
      if (previous.marker === null) delete element.dataset.webAssistAnnotationV3;
      else element.setAttribute("data-web-assist-annotation-v3", previous.marker);
      if (previous.title === null) element.removeAttribute("title");
      else element.setAttribute("title", previous.title);
      if (previous.tabIndex === null) element.removeAttribute("tabindex");
      else element.setAttribute("tabindex", previous.tabIndex);
      element.style.outline = previous.outline;
    }
    this.outlined.clear();
  }

  private observePageMutations(root: Document | HTMLElement): void {
    const Observer = this.document.defaultView?.MutationObserver;
    const pageRoot = root instanceof Document ? root.body : root;
    if (!Observer || !pageRoot) return;
    this.observer?.disconnect();
    this.observer = new Observer((mutations) => {
      if (!this.hasExternalMutation(mutations)) return;
      this.scheduleAutomaticReconcile(pageRoot);
    });
    this.observer.observe(pageRoot, { childList: true, subtree: true, characterData: true });
  }

  private renderedTargetsStillPresent(): boolean {
    if (this.unresolvedIds.size > 0) return false;
    for (const id of this.renderedIds) {
      const record = this.records.get(id);
      if (!record || record.tombstone) continue;
      const target = [
        ...this.document.querySelectorAll<HTMLElement>("[data-web-assist-annotation-v3]"),
      ].find((candidate) => candidate.dataset.webAssistAnnotationV3 === id);
      if (!target?.isConnected) return false;
      if (
        record.target.kind === "text" &&
        normalizeQuoteText(target.textContent ?? "") !==
          normalizeQuoteText(record.target.anchor.exact)
      )
        return false;
    }
    return true;
  }

  private pageTextFingerprint(root: HTMLElement): string {
    const walker = this.document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode: (node) =>
        node.parentElement?.closest(
          "[data-web-assist-root],.wa-root,[data-web-assist-annotation-card],.wa-annotation-card",
        )
          ? NodeFilter.FILTER_REJECT
          : NodeFilter.FILTER_ACCEPT,
    });
    let value = "";
    for (let node = walker.nextNode(); node && value.length < 250_000; node = walker.nextNode()) {
      const remaining = 250_000 - value.length;
      value += (node.textContent ?? "").slice(0, remaining);
    }
    let hash = 2_166_136_261;
    for (let index = 0; index < value.length; index += 1) {
      hash = Math.imul(hash ^ value.charCodeAt(index), 16_777_619);
    }
    return `${value.length}:${hash >>> 0}`;
  }

  private hasExternalMutation(mutations: readonly MutationRecord[]): boolean {
    const isWebAssistUi = (node: Node): boolean => {
      const element = node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
      return Boolean(
        element?.closest(
          "[data-web-assist-root],.wa-root,[data-web-assist-annotation-card],.wa-annotation-card",
        ),
      );
    };
    return mutations.some((mutation) => {
      if (isWebAssistUi(mutation.target)) return false;
      const changedNodes = [...mutation.addedNodes, ...mutation.removedNodes];
      return changedNodes.length === 0 || changedNodes.some((node) => !isWebAssistUi(node));
    });
  }

  private resetAutoRecovery(): void {
    this.autoRecoveryFingerprint = "";
    this.autoRecoveryAttempts = 0;
    this.autoRecoveryWindowStart = 0;
    this.autoRecoveryWindowAttempts = 0;
    if (this.reconcileTimer !== undefined) {
      this.document.defaultView?.clearTimeout(this.reconcileTimer);
      this.reconcileTimer = undefined;
    }
  }

  private scheduleAutomaticReconcile(root: HTMLElement): void {
    if (this.reconcileTimer !== undefined) {
      this.document.defaultView?.clearTimeout(this.reconcileTimer);
    }
    const view = this.document.defaultView;
    if (!view) return;
    this.reconcileTimer = view.setTimeout(() => {
      this.reconcileTimer = undefined;
      if (!root.isConnected || this.renderedTargetsStillPresent()) return;
      const fingerprint = this.pageTextFingerprint(root);
      if (fingerprint !== this.autoRecoveryFingerprint) {
        this.autoRecoveryFingerprint = fingerprint;
        this.autoRecoveryAttempts = 0;
      }
      const now = Date.now();
      if (now - this.autoRecoveryWindowStart >= 10_000) {
        this.autoRecoveryWindowStart = now;
        this.autoRecoveryWindowAttempts = 0;
      }
      if (this.autoRecoveryAttempts >= 3 || this.autoRecoveryWindowAttempts >= 3) return;
      this.autoRecoveryAttempts += 1;
      this.autoRecoveryWindowAttempts += 1;
      void Promise.resolve().then(() => this.renderRecords([...this.records.values()], root));
    }, 150);
  }

  private selectCandidate(
    record: PageAnnotationRecord,
    candidates: readonly PageAnnotationRecord[],
  ): void {
    const anchor = this.findRenderedAnchor([record.id]);
    if (!anchor) return;
    const group = record.groupId
      ? [...this.records.values()].filter((candidate) => candidate.groupId === record.groupId)
      : [record];
    this.card.show(group, anchor, true, candidates);
  }

  private attachInteractions(element: HTMLElement, record: PageAnnotationRecord): void {
    const nativeInteractive = element.matches(
      "a[href],button,input,select,textarea,[role='button'],[contenteditable='true']",
    );
    if (!element.hasAttribute("title")) element.title = "查看标注详情";
    if (!nativeInteractive && !element.hasAttribute("tabindex")) element.tabIndex = 0;
    const show = (pin: boolean, event?: PointerEvent | MouseEvent) => {
      const candidates = this.findCandidates(element, record, event);
      const active = candidates[0] ?? record;
      const grouped = active.groupId
        ? [...this.records.values()].filter((candidate) => candidate.groupId === active.groupId)
        : [active];
      const anchor =
        active.id === record.id ? element : (this.findRenderedAnchor([active.id]) ?? element);
      this.card.scheduleShow(grouped, anchor, pin, candidates, event);
    };
    const onPointerEnter = (event: PointerEvent) => {
      this.card.cancelHide();
      if (
        event.pointerType === "touch" ||
        record.purpose === "highlight" ||
        record.purpose === "note" ||
        this.isInteractionLocked()
      )
        return;
      if (!this.card.isPinned) show(false, event);
      else this.card.cancelHide();
    };
    const onPointerLeave = (event: PointerEvent) => {
      if (event.relatedTarget instanceof Node && this.cardHostContains(event.relatedTarget)) return;
      this.card.scheduleHide();
    };
    const onClick = (event: MouseEvent) => {
      if (event.button !== 0 || this.isInteractionLocked()) return;
      if (
        event.target instanceof Element &&
        event.target.closest("[data-web-assist-annotation-v3]") !== element
      )
        return;
      if (event.detail > 0 && this.document.getSelection()?.isCollapsed === false) return;
      show(true, event);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (nativeInteractive || this.isInteractionLocked()) return;
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      show(true);
    };
    const onFocus = () => {
      if (!this.isInteractionLocked()) this.card.cancelHide();
    };
    const onBlur = (event: FocusEvent) => {
      if (event.relatedTarget instanceof Node && this.cardHostContains(event.relatedTarget)) return;
      this.card.scheduleHide();
    };
    element.addEventListener("pointerenter", onPointerEnter);
    element.addEventListener("pointerleave", onPointerLeave);
    element.addEventListener("click", onClick);
    element.addEventListener("keydown", onKeyDown);
    element.addEventListener("focus", onFocus);
    element.addEventListener("blur", onBlur);
    this.listeners.push(() => element.removeEventListener("pointerenter", onPointerEnter));
    this.listeners.push(() => element.removeEventListener("pointerleave", onPointerLeave));
    this.listeners.push(() => element.removeEventListener("click", onClick));
    this.listeners.push(() => element.removeEventListener("keydown", onKeyDown));
    this.listeners.push(() => element.removeEventListener("focus", onFocus));
    this.listeners.push(() => element.removeEventListener("blur", onBlur));
  }

  private isInteractionLocked(): boolean {
    const locked = this.interactionLocked || this.isExternalUiLocked();
    if (locked) this.card.dismiss(true);
    return locked;
  }

  private cardHostContains(target: Node): boolean {
    const host = this.document.querySelector<HTMLElement>("[data-web-assist-annotation-card]");
    return Boolean(
      host && (target === host || host.contains(target) || host.shadowRoot?.contains(target)),
    );
  }

  private findCandidates(
    trigger: HTMLElement,
    record: PageAnnotationRecord,
    event?: { clientX?: number; clientY?: number },
  ): PageAnnotationRecord[] {
    const candidates = new Map<string, PageAnnotationRecord>();
    const x = Number(event?.clientX);
    const y = Number(event?.clientY);
    for (const record of this.records.values()) {
      const anchor = this.findRenderedAnchor([record.id]);
      if (!anchor) continue;
      const rect = anchor.getBoundingClientRect();
      const containsPointer =
        Number.isFinite(x) &&
        Number.isFinite(y) &&
        (rect.width > 0 || rect.height > 0) &&
        x >= rect.left &&
        x <= rect.right &&
        y >= rect.top &&
        y <= rect.bottom;
      if (
        anchor === trigger ||
        trigger.contains(anchor) ||
        anchor.contains(trigger) ||
        containsPointer
      ) {
        const key = record.groupId ? `group:${record.groupId}` : `id:${record.id}`;
        const previous = candidates.get(key);
        if (!previous || this.recordSpan(record) < this.recordSpan(previous))
          candidates.set(key, record);
      }
    }
    const triggerKey = record.groupId ? `group:${record.groupId}` : `id:${record.id}`;
    if (!candidates.has(triggerKey)) candidates.set(triggerKey, record);
    return [...candidates.values()].sort(
      (left, right) =>
        this.recordSpan(left) - this.recordSpan(right) ||
        this.recordStart(left) - this.recordStart(right) ||
        left.id.localeCompare(right.id),
    );
  }

  private recordSpan(record: PageAnnotationRecord): number {
    if (record.target.kind !== "text") return Number.MAX_SAFE_INTEGER;
    return record.target.anchor.exact.length || Number.MAX_SAFE_INTEGER;
  }

  private recordStart(record: PageAnnotationRecord): number {
    return record.target.kind === "text" ? (record.target.anchor.startHint ?? 0) : 0;
  }

  private findRenderedAnchor(ids: readonly string[]): HTMLElement | undefined {
    const candidates = this.document.querySelectorAll<HTMLElement>(
      "[data-web-assist-annotation-v3]",
    );
    return [...candidates].find((candidate) =>
      ids.includes(candidate.dataset.webAssistAnnotationV3 ?? ""),
    );
  }

  private color(color: PageAnnotationRecord["presentation"]["color"]): string {
    return {
      auto: "#f6c945",
      yellow: "#f6c945",
      green: "#42b883",
      blue: "#4c8bf5",
      pink: "#ec6fa9",
    }[color];
  }
}
