import type {
  AnnotationColor,
  AnnotationRecord,
  PageAnnotationRecord,
  ResearchAnchorRecord,
} from "@duoflow/contracts";
import { HOVER_DISMISS_DELAY_MS } from "./hover-surface";
import {
  type CollectOverlapDetail,
  DUOFLOW_COLLECT_OVERLAP_EVENT,
  DUOFLOW_DISMISS_V3_CARD_EVENT,
  DUOFLOW_OPEN_OVERLAP_EVENT,
  DUOFLOW_V3_CARD_OPENED_EVENT,
  isOverlapClickHandled,
  markOverlapClickHandled,
  mergeOverlapCandidates,
  type OpenOverlapDetail,
  type OverlapCandidate,
  overlapCandidateLabel,
} from "./overlap-candidates";
import { appendSafeMarkdown } from "./safe-markdown";
import { normalizeQuoteText, resolveTextQuote } from "./text-quote";

/** Estimate whether an element's rendered text ink is light (typical on dark host pages). */
function hasLightHostInk(element: Element | null): boolean {
  if (!element) return false;
  const view = element.ownerDocument?.defaultView;
  if (!view?.getComputedStyle) return false;
  const raw = view.getComputedStyle(element).color;
  if (!raw) return false;
  const rgbMatch = raw.match(/rgba?\(\s*([\d.]+)\s*[,\s]\s*([\d.]+)\s*[,\s]\s*([\d.]+)/iu);
  if (rgbMatch) {
    const r = Number(rgbMatch[1]) / 255;
    const g = Number(rgbMatch[2]) / 255;
    const b = Number(rgbMatch[3]) / 255;
    const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    return Number.isFinite(luminance) && luminance > 0.55;
  }
  // Modern Chromium preserves oklch()/oklab()/lab() in computed colors (e.g. Tailwind v4).
  const okMatch = raw.match(/(?:oklch|oklab)\(\s*([\d.]+)(%?)/iu);
  if (okMatch) {
    const lightness = Number(okMatch[1]);
    const normalized = okMatch[2] === "%" ? lightness / 100 : lightness;
    return Number.isFinite(normalized) && normalized > 0.65;
  }
  const labMatch = raw.match(/\blab\(\s*([\d.]+)(%?)/iu);
  if (labMatch) {
    const lightness = Number(labMatch[1]);
    return Number.isFinite(lightness) && lightness > 65;
  }
  return false;
}

function hasOpenResearchCard(document: Document): boolean {
  for (const host of document.querySelectorAll<HTMLElement>("[data-duoflow-root],.wa-root")) {
    if (host.shadowRoot?.querySelector(".wa-research-card")) return true;
  }
  return Boolean(document.querySelector(".wa-research-card"));
}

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

const colors: AnnotationColor[] = ["yellow", "pink", "blue", "green"];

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
    const name = `duoflow-${color}`;
    const ranges = rangesByColor.get(color);
    if (ranges?.length) registry.set(name, createHighlight(...ranges));
    else registry.delete(name);
  }
}

function clearHighlightRanges(registry: HighlightRegistry): void {
  for (const color of colors) registry.delete(`duoflow-${color}`);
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
      ...(scope?.querySelectorAll<HTMLElement>("mark[data-duoflow-research]") ?? []),
    ].filter((mark) => mark.dataset.duoflowResearch === id);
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
        const failed =
          (record.kind === "translation" || record.kind === "explanation") &&
          record.model === "error";
        const hostEl =
          range.commonAncestorContainer.nodeType === Node.ELEMENT_NODE
            ? (range.commonAncestorContainer as Element)
            : range.commonAncestorContainer.parentElement;
        const lightInk = hasLightHostInk(hostEl);
        const lineStyle = failed
          ? "wavy"
          : pending
            ? "dashed"
            : record.kind === "agent"
              ? "dotted"
              : record.kind === "explanation"
                ? "dashed"
                : "solid";
        const lineColor = failed
          ? lightInk
            ? "#fca5a5"
            : "#dc2626"
          : record.kind === "agent"
            ? lightInk
              ? "#4ade80"
              : "#15803d"
            : record.kind === "explanation"
              ? lightInk
                ? "#c4b5fd"
                : "#7c3aed"
              : lightInk
                ? "#a5b4fc"
                : "#5747ee";
        mark.className = `wa-research-text is-${record.kind}${pending ? " is-pending" : ""}${failed ? " is-error" : ""}`;
        mark.style.backgroundColor = "transparent";
        mark.style.color = "inherit";
        mark.style.cursor = "pointer";
        mark.style.textDecoration = `${lineStyle} underline 1.5px ${lineColor}`;
        mark.style.textUnderlineOffset = "0.2em";
        mark.style.textDecorationSkipInk = "none";
        mark.dataset.duoflowResearch = record.id;
        const isZhUi =
          typeof navigator !== "undefined" &&
          (document.documentElement.lang || navigator.language || "")
            .toLowerCase()
            .startsWith("zh");
        mark.title = failed
          ? record.kind === "explanation"
            ? isZhUi
              ? "解释失败（点击重试）"
              : "Explanation failed (click to retry)"
            : isZhUi
              ? "翻译失败（点击重试）"
              : "Translation failed (click to retry)"
          : pending
            ? record.kind === "explanation"
              ? isZhUi
                ? "解释中…（点击查看进度）"
                : "Explaining… (click to view)"
              : isZhUi
                ? "翻译中…（点击查看进度）"
                : "Translating… (click to view)"
            : record.kind === "translation"
              ? isZhUi
                ? "翻译（点击查看）"
                : "Translation (click to view)"
              : record.kind === "explanation"
                ? isZhUi
                  ? "解释（点击查看）"
                  : "Explanation (click to view)"
                : isZhUi
                  ? "Inline 对话（点击继续）"
                  : "Inline chat (click to continue)";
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
        mark.dataset.duoflowHighlight = annotation.color;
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
    if (
      root.querySelector(
        "#wa-sel-bar,.wa-sel-bar:not(.wa-selection-speech),.wa-selection-toolbar,[aria-modal='true']",
      )
    )
      return true;
    for (const host of root.querySelectorAll<HTMLElement>("[data-duoflow-root],.wa-root")) {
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
  private externalCandidates: OverlapCandidate[] = [];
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
      externalCandidates: readonly OverlapCandidate[],
    ) => void,
    private readonly onSelectExternalCandidate?: (
      candidate: OverlapCandidate,
      allCandidates: readonly OverlapCandidate[],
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
    externalCandidates: readonly OverlapCandidate[] = [],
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
    this.externalCandidates = [...externalCandidates];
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
    externalCandidates: readonly OverlapCandidate[] = [],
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
        this.show(records, anchor, true, candidates, externalCandidates);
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
      this.show(records, anchor, false, candidates, externalCandidates);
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
    this.externalCandidates = [];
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
    host.dataset.duoflowAnnotationCard = "true";
    host.dataset.duoflowRoot = "true";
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
      button.action{margin-top:7px;border:1px solid var(--line);border-radius:7px;background:var(--muted);color:var(--ink);padding:4px 10px;font:inherit;cursor:pointer}
      button.action:hover{background:var(--tint);border-color:var(--accent)}
      button.action.is-primary{border-color:var(--accent);background:var(--accent);color:#fff;font-weight:500}
      button.action.is-primary:hover{filter:brightness(1.06);background:var(--accent);border-color:var(--accent)}
      button.action.is-danger{border-color:var(--danger);background:color-mix(in srgb,var(--danger) 12%,transparent);color:var(--danger);font-weight:500}
      button.action.is-danger:hover{background:color-mix(in srgb,var(--danger) 20%,transparent);border-color:var(--danger)}
      button{transition:background-color 140ms cubic-bezier(.16,1,.3,1),border-color 140ms cubic-bezier(.16,1,.3,1),color 140ms cubic-bezier(.16,1,.3,1)}
      @media (prefers-reduced-motion:reduce){button{transition:none}}
      button.action:disabled{cursor:wait;opacity:.65}
      .actions{display:flex;align-items:center;flex-wrap:wrap;gap:6px 8px;margin-top:8px}
      .actions button{margin-top:0}
      .actions button.secondary{padding-inline:6px;border-color:transparent;background:transparent;color:var(--secondary)}
      .actions button.secondary:hover{background:var(--muted);color:var(--danger)}
      .confirm-bar{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-top:8px;padding:7px 9px;border:1px solid color-mix(in srgb,var(--danger) 32%,var(--line));border-radius:8px;background:color-mix(in srgb,var(--danger) 6%,var(--muted))}
      .confirm-bar span{font-size:12px;color:var(--ink)}
      .confirm-bar-actions{display:flex;align-items:center;gap:6px}
      .confirm-bar-actions button{margin-top:0}
      .colors{display:flex;align-items:center;gap:9px;margin-right:4px}
      .edit-form{margin-top:8px}
      .edit-form textarea{width:100%;padding:6px 8px;border:1px solid var(--line);border-radius:6px;background:var(--muted);color:var(--ink);font:inherit;resize:vertical}
      .edit-form-actions{display:flex;align-items:center;justify-content:flex-end;gap:6px;margin-top:6px}
      .edit-form-actions button{margin-top:0}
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
        !target?.closest("[data-duoflow-annotation-card]") &&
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
      "[data-duoflow-root],.wa-root",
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

    const hasMergedTargets = this.externalCandidates.length > 1;
    if (hasMergedTargets) {
      const targets = this.document.createElement("div");
      targets.className = "targets";
      targets.setAttribute("role", "group");
      targets.setAttribute("aria-label", "重叠标注目标");
      const activeId = this.activeCandidateId;
      for (const item of this.externalCandidates) {
        const selector = this.document.createElement("button");
        selector.className = "action target";
        selector.type = "button";
        selector.dataset.waAnnotationTarget = item.id;
        selector.dataset.waOverlapSource = item.source;
        const isActive = item.source === "v3" && item.id === activeId;
        selector.setAttribute("aria-pressed", String(isActive));
        selector.textContent = overlapCandidateLabel(item);
        selector.addEventListener("click", () => {
          if (item.source === "v3") {
            const match = this.candidates.find((candidate) => candidate.id === item.id);
            if (match) this.onSelectCandidate?.(match, this.candidates, this.externalCandidates);
          } else {
            this.onSelectExternalCandidate?.(item, this.externalCandidates);
          }
        });
        targets.append(selector);
      }
      this.panel.append(targets);
    } else if (this.candidates.length > 1) {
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
          this.onSelectCandidate?.(candidate, this.candidates, this.externalCandidates),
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
    return !!element?.closest("[data-duoflow-annotation-v3]");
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
        this.statuses.delete(record.id);
        if (action === "note") {
          this.deleteConfirmationId = undefined;
          this.removeNoteConfirmationId = undefined;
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
            this.editing = undefined;
            this.removeNoteConfirmationId = undefined;
            this.deleteConfirmationId = record.id;
            this.render();
          }
        } else if (action === "removeNote") {
          if (this.removeNoteConfirmationId === record.id) {
            void this.mutateRecords(affected, action, value);
          } else {
            this.editing = undefined;
            this.deleteConfirmationId = undefined;
            this.removeNoteConfirmationId = record.id;
            this.render();
          }
        } else {
          void this.mutateRecords(affected, action, value);
        }
      });
      if (action === "delete" || action === "removeNote") {
        button.classList.add("secondary");
      }
      actions.append(button);
    };

    const confirmingDelete = this.deleteConfirmationId === record.id;
    const confirmingRemoveNote = this.removeNoteConfirmationId === record.id;

    if (isReadingAid(record)) {
      if (!confirmingDelete) actionButton("删除标注", "delete", group);
    } else if (record.presentation.style === "note" || record.purpose === "note") {
      actionButton("编辑", "note");
      if (!confirmingRemoveNote) actionButton("移除注释", "removeNote", group);
      if (!confirmingDelete) actionButton("删除标注", "delete", group);
    } else if (record.presentation.style === "highlight") {
      actionButton("添加注释", "note", group);
      if (!confirmingDelete) actionButton("删除标注", "delete", group);
    } else {
      if (!confirmingDelete) actionButton("删除标注", "delete");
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
    section.append(actions);

    if (confirmingDelete || confirmingRemoveNote) {
      const bar = this.document.createElement("div");
      bar.className = "confirm-bar";
      bar.setAttribute("role", "group");
      bar.setAttribute(
        "aria-label",
        confirmingDelete ? "确认删除这条标注" : "确认移除注释并保留标注",
      );
      const prompt = this.document.createElement("span");
      prompt.textContent = confirmingDelete ? "删除这条标注？" : "移除注释并保留高亮？";
      const barActions = this.document.createElement("div");
      barActions.className = "confirm-bar-actions";

      const cancel = this.document.createElement("button");
      cancel.className = "action";
      cancel.type = "button";
      cancel.textContent = "取消";
      if (confirmingDelete) cancel.dataset.cancelAnnotationDelete = record.id;
      else cancel.dataset.cancelAnnotationNoteRemoval = record.id;
      cancel.addEventListener("click", (event) => {
        if (this.requireTrustedActions && !event.isTrusted) return;
        this.statuses.delete(record.id);
        this.deleteConfirmationId = undefined;
        this.removeNoteConfirmationId = undefined;
        this.render();
      });

      const confirm = this.document.createElement("button");
      confirm.className = "action is-danger";
      confirm.type = "button";
      confirm.disabled = this.busy.has(record.id);
      if (confirmingDelete) {
        confirm.textContent = "确认删除";
        confirm.dataset.confirmAnnotationDelete = record.id;
        confirm.addEventListener("click", (event) => {
          if (this.requireTrustedActions && !event.isTrusted) return;
          void this.mutateRecords(group, "delete");
        });
      } else {
        confirm.textContent = "确认移除注释";
        confirm.addEventListener("click", (event) => {
          if (this.requireTrustedActions && !event.isTrusted) return;
          void this.mutateRecords(group, "removeNote");
        });
      }
      barActions.append(cancel, confirm);
      bar.append(prompt, barActions);
      section.append(bar);
    }

    if (this.editing?.recordId !== record.id) return;
    const form = this.document.createElement("form");
    form.className = "edit-form";
    const textarea = this.document.createElement("textarea");
    textarea.value = this.editing.value;
    textarea.maxLength = 16_384;
    textarea.rows = 3;
    textarea.setAttribute("aria-label", "标注注释");
    const formActions = this.document.createElement("div");
    formActions.className = "edit-form-actions";
    const save = this.document.createElement("button");
    save.className = "action is-primary";
    save.type = "submit";
    save.textContent = "保存注释";
    const cancel = this.document.createElement("button");
    cancel.className = "action";
    cancel.type = "button";
    cancel.textContent = "取消";
    cancel.addEventListener("click", () => {
      this.statuses.delete(record.id);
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
    formActions.append(cancel, save);
    form.append(textarea, formActions);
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
          const anchorId = this.card.currentAnchor?.dataset.duoflowAnnotationV3;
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
      (record, candidates, externalCandidates) =>
        this.selectCandidate(record, candidates, externalCandidates),
      (candidate, allCandidates) => this.selectExternalCandidate(candidate, allCandidates),
    );
    this.installOverlapBridge();
  }

  private readonly bridgeDisposers: Array<() => void> = [];

  private installOverlapBridge(): void {
    const onCollectOverlap = (event: Event) => {
      if (!(event instanceof CustomEvent) || !event.detail) return;
      const detail = event.detail as CollectOverlapDetail;
      const target = detail.target instanceof HTMLElement ? detail.target : null;
      const v3Trigger = target?.closest<HTMLElement>("[data-duoflow-annotation-v3]") ?? null;
      const matched = this.findCandidatesAtPoint(v3Trigger, {
        ...(detail.clientX === undefined ? {} : { clientX: detail.clientX }),
        ...(detail.clientY === undefined ? {} : { clientY: detail.clientY }),
      });
      for (const candidate of matched) {
        detail.v3Candidates.push(this.toOverlapCandidate(candidate));
      }
    };
    const onOpenOverlap = (event: Event) => {
      if (!(event instanceof CustomEvent) || !event.detail) return;
      const detail = event.detail as OpenOverlapDetail;
      if (detail.active.source !== "v3") {
        this.card.dismiss(true);
        return;
      }
      const record = this.records.get(detail.active.id);
      const anchor = this.findBestRenderedAnchor([detail.active.id], detail.x, detail.y);
      if (!record || !anchor) return;
      const v3Candidates = detail.candidates
        .filter((item) => item.source === "v3")
        .map((item) => this.records.get(item.id))
        .filter((item): item is PageAnnotationRecord => item !== undefined);
      const group = record.groupId
        ? [...this.records.values()].filter((candidate) => candidate.groupId === record.groupId)
        : [record];
      this.card.show(
        group,
        anchor,
        true,
        v3Candidates.length > 0 ? v3Candidates : [record],
        detail.candidates,
      );
    };
    const onDismissV3Card = () => {
      this.card.dismiss(true);
    };
    this.document.addEventListener(DUOFLOW_COLLECT_OVERLAP_EVENT, onCollectOverlap);
    this.document.addEventListener(DUOFLOW_OPEN_OVERLAP_EVENT, onOpenOverlap);
    this.document.addEventListener(DUOFLOW_DISMISS_V3_CARD_EVENT, onDismissV3Card);
    this.bridgeDisposers.push(() => {
      this.document.removeEventListener(DUOFLOW_COLLECT_OVERLAP_EVENT, onCollectOverlap);
      this.document.removeEventListener(DUOFLOW_OPEN_OVERLAP_EVENT, onOpenOverlap);
      this.document.removeEventListener(DUOFLOW_DISMISS_V3_CARD_EVENT, onDismissV3Card);
    });
  }

  private toOverlapCandidate(record: PageAnnotationRecord): OverlapCandidate {
    const kind: OverlapCandidate["kind"] =
      record.presentation.style === "note" || record.purpose === "note"
        ? "note"
        : record.purpose === "translation"
          ? "translation"
          : record.purpose === "explanation"
            ? "explanation"
            : "highlight";
    const exact =
      record.target.kind === "text" ? record.target.anchor.exact : record.content?.title || "标注";
    return {
      id: record.id,
      source: "v3",
      kind,
      exact,
      span: this.recordSpan(record),
      start: this.recordStart(record),
    };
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
      const record = this.records.get(mark.dataset.duoflowAnnotationV3 ?? "");
      if (record?.presentation.style !== "highlight") continue;
      const color = record.presentation.color === "auto" ? "yellow" : record.presentation.color;
      mark.style.backgroundColor = native
        ? "transparent"
        : this.highlightBackground(color, hasLightHostInk(mark.parentElement ?? mark));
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
    const textEntries: Array<{ record: PageAnnotationRecord; initialRange: Range }> = [];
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
            marker: element.getAttribute("data-duoflow-annotation-v3"),
            title: element.getAttribute("title"),
            tabIndex: element.getAttribute("tabindex"),
          });
        }
        element.dataset.duoflowAnnotationV3 = record.id;
        element.style.outline = `2px solid ${this.color(record.presentation.color)}`;
        this.attachInteractions(element, record, true);
        results.push({ id: record.id, status: "rendered" });
        continue;
      }
      const initialRange = v3Range(record, root);
      if (!initialRange) {
        results.push({ id: record.id, status: "unresolved", reason: "text_not_found" });
        continue;
      }
      textEntries.push({ record, initialRange });
    }
    // Sort by document start position descending before any DOM mutation, then resolve each
    // record's live Range immediately before wrapping so splitText() from later overlapping
    // annotations never truncates an earlier annotation's Range endpoints.
    textEntries.sort(
      (left, right) =>
        right.initialRange.compareBoundaryPoints(Range.START_TO_START, left.initialRange) ||
        right.initialRange.compareBoundaryPoints(Range.END_TO_END, left.initialRange),
    );
    const orderedRecords = textEntries.map((entry) => entry.record);
    for (const record of orderedRecords) {
      try {
        const liveRange = v3Range(record, root);
        if (!liveRange) {
          results.push({ id: record.id, status: "unresolved", reason: "range_render_failed" });
          continue;
        }
        const mark = (root.ownerDocument ?? root).createElement("mark");
        mark.dataset.duoflowAnnotationV3 = record.id;
        mark.dataset.duoflowAnnotationStyle = record.presentation.style;
        mark.style.color = "inherit";
        mark.style.userSelect = "text";
        mark.style.borderRadius = "2px";
        mark.style.boxDecorationBreak = "clone";
        const color = this.color(record.presentation.color);
        if (record.presentation.style === "underline") {
          mark.style.backgroundColor = "transparent";
          mark.style.textDecoration = `underline 2px ${color}`;
        }
        if (record.presentation.style === "note") {
          mark.style.backgroundColor = "transparent";
          mark.style.borderBottom = `2px dotted ${color}`;
        }
        const wrapped = wrapTextRange(liveRange, () => mark.cloneNode(false) as HTMLElement);
        if (!wrapped.resolved) {
          results.push({ id: record.id, status: "unresolved", reason: "range_render_failed" });
          continue;
        }
        this.marks.push(...wrapped.marks);
        for (const fragment of wrapped.marks) this.attachInteractions(fragment, record, false);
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
    if (records.length === 0) {
      this.observer?.disconnect();
      this.observer = undefined;
    } else {
      this.observePageMutations(root);
    }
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

  dispose(): void {
    this.clear();
    for (const dispose of this.bridgeDisposers.splice(0)) dispose();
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
      if (previous.marker === null) delete element.dataset.duoflowAnnotationV3;
      else element.setAttribute("data-duoflow-annotation-v3", previous.marker);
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
    const allElements = [
      ...this.document.querySelectorAll<HTMLElement>("[data-duoflow-annotation-v3]"),
    ];
    for (const id of this.renderedIds) {
      const record = this.records.get(id);
      if (!record || record.tombstone) continue;
      const fragments = allElements.filter(
        (candidate) => candidate.dataset.duoflowAnnotationV3 === id && candidate.isConnected,
      );
      if (fragments.length === 0) return false;
      if (record.target.kind === "text") {
        // Concatenate text across all split fragments (e.g., cross-element or partially overlapped marks)
        // so valid multi-fragment annotations do not trigger false auto-recovery reconciles.
        const combined = fragments.map((fragment) => fragment.textContent ?? "").join("");
        if (normalizeQuoteText(combined) !== normalizeQuoteText(record.target.anchor.exact))
          return false;
      }
    }
    return true;
  }

  private pageTextFingerprint(root: HTMLElement): string {
    const walker = this.document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode: (node) =>
        node.parentElement?.closest(
          "[data-duoflow-root],.wa-root,[data-duoflow-annotation-card],.wa-annotation-card",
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
          "[data-duoflow-root],.wa-root,[data-duoflow-annotation-card],.wa-annotation-card",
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
    externalCandidates: readonly OverlapCandidate[] = [],
  ): void {
    const anchor = this.findRenderedAnchor([record.id]);
    if (!anchor) return;
    const group = record.groupId
      ? [...this.records.values()].filter((candidate) => candidate.groupId === record.groupId)
      : [record];
    this.card.show(group, anchor, true, candidates, externalCandidates);
  }

  private selectExternalCandidate(
    candidate: OverlapCandidate,
    allCandidates: readonly OverlapCandidate[],
  ): void {
    const anchorRect = this.card.currentAnchor?.getBoundingClientRect();
    this.card.dismiss(true);
    const detail: OpenOverlapDetail = {
      active: candidate,
      candidates: allCandidates,
      x: anchorRect?.left ?? 16,
      y: (anchorRect?.bottom ?? 16) + 8,
    };
    this.document.dispatchEvent(new CustomEvent(DUOFLOW_OPEN_OVERLAP_EVENT, { detail }));
  }

  private collectExternalOverlap(
    target: Element | null,
    v3Candidates: readonly PageAnnotationRecord[],
    event?: { clientX?: number; clientY?: number },
  ): OverlapCandidate[] {
    const detail: CollectOverlapDetail = {
      target,
      ...(event?.clientX === undefined ? {} : { clientX: event.clientX }),
      ...(event?.clientY === undefined ? {} : { clientY: event.clientY }),
      v3Candidates: v3Candidates.map((candidate) => this.toOverlapCandidate(candidate)),
      researchCandidates: [],
    };
    this.document.dispatchEvent(new CustomEvent(DUOFLOW_COLLECT_OVERLAP_EVENT, { detail }));
    if (detail.researchCandidates.length === 0) return [];
    return mergeOverlapCandidates(detail.v3Candidates, detail.researchCandidates);
  }

  private attachInteractions(
    element: HTMLElement,
    record: PageAnnotationRecord,
    allowTabIndex = false,
  ): void {
    const nativeInteractive = element.matches(
      "a[href],button,input,select,textarea,[role='button'],[contenteditable='true']",
    );
    if (!element.hasAttribute("title")) element.title = "查看标注详情";
    // Only set tabIndex on element-outline annotations; setting tabIndex=0 on inline text <mark>
    // makes Chromium swallow pointer drag-selection starting from the mark's left edge.
    if (allowTabIndex && !nativeInteractive && !element.hasAttribute("tabindex"))
      element.tabIndex = 0;
    const show = (pin: boolean, event?: PointerEvent | MouseEvent) => {
      const candidates = this.findCandidates(element, record, event);
      if (pin) {
        const merged = this.collectExternalOverlap(
          event?.target instanceof Element ? event.target : element,
          candidates,
          event,
        );
        if (merged.length > 1) {
          const top = merged[0];
          if (top && top.source === "research") {
            const bounds = element.getBoundingClientRect();
            this.card.dismiss(true);
            const detail: OpenOverlapDetail = {
              active: top,
              candidates: merged,
              x: bounds.left,
              y: bounds.bottom + 8,
            };
            this.document.dispatchEvent(new CustomEvent(DUOFLOW_OPEN_OVERLAP_EVENT, { detail }));
            return;
          }
          const active =
            (top ? candidates.find((candidate) => candidate.id === top.id) : undefined) ??
            candidates[0] ??
            record;
          const grouped = active.groupId
            ? [...this.records.values()].filter((candidate) => candidate.groupId === active.groupId)
            : [active];
          const anchor =
            active.id === record.id ? element : (this.findRenderedAnchor([active.id]) ?? element);
          this.document.dispatchEvent(new CustomEvent(DUOFLOW_V3_CARD_OPENED_EVENT));
          this.card.scheduleShow(grouped, anchor, true, candidates, event, merged);
          return;
        }
        this.document.dispatchEvent(new CustomEvent(DUOFLOW_V3_CARD_OPENED_EVENT));
      }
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
        this.isInteractionLocked() ||
        hasOpenResearchCard(this.document)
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
        event.target.closest("[data-duoflow-annotation-v3]") !== element
      )
        return;
      if (event.detail > 0 && this.document.getSelection()?.isCollapsed === false) return;
      if (isOverlapClickHandled(event) || !markOverlapClickHandled(event)) return;
      if (!nativeInteractive && element.closest("a[href]")) event.preventDefault();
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
    const host = this.document.querySelector<HTMLElement>("[data-duoflow-annotation-card]");
    return Boolean(
      host && (target === host || host.contains(target) || host.shadowRoot?.contains(target)),
    );
  }

  private findCandidatesAtPoint(
    trigger: HTMLElement | null,
    event?: { clientX?: number; clientY?: number },
  ): PageAnnotationRecord[] {
    const candidates = new Map<string, PageAnnotationRecord>();
    const x = Number(event?.clientX);
    const y = Number(event?.clientY);
    const hasPoint = Number.isFinite(x) && Number.isFinite(y);
    for (const candidateRecord of this.records.values()) {
      const anchors = this.findRenderedAnchors([candidateRecord.id]);
      if (anchors.length === 0) continue;
      const matched = anchors.some((anchor) => {
        if (trigger && (anchor === trigger || anchor.contains(trigger))) return true;
        const rects = [...(anchor.getClientRects?.() ?? [])];
        const boxes = (rects.length > 0 ? rects : [anchor.getBoundingClientRect()]).filter(
          (rect) => rect.width > 0 || rect.height > 0,
        );
        if (hasPoint && boxes.length > 0) {
          return boxes.some(
            (rect) => x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom,
          );
        }
        return Boolean(trigger && trigger.contains(anchor));
      });
      if (matched) {
        const key = candidateRecord.groupId
          ? `group:${candidateRecord.groupId}`
          : `id:${candidateRecord.id}`;
        const previous = candidates.get(key);
        if (!previous || this.recordSpan(candidateRecord) < this.recordSpan(previous))
          candidates.set(key, candidateRecord);
      }
    }
    return [...candidates.values()].sort(
      (left, right) =>
        this.recordSpan(left) - this.recordSpan(right) ||
        this.recordStart(left) - this.recordStart(right) ||
        left.id.localeCompare(right.id),
    );
  }

  private findCandidates(
    trigger: HTMLElement,
    record: PageAnnotationRecord,
    event?: { clientX?: number; clientY?: number },
  ): PageAnnotationRecord[] {
    const list = this.findCandidatesAtPoint(trigger, event);
    const triggerKey = record.groupId ? `group:${record.groupId}` : `id:${record.id}`;
    const hasTrigger = list.some(
      (item) => (item.groupId ? `group:${item.groupId}` : `id:${item.id}`) === triggerKey,
    );
    if (!hasTrigger) {
      list.push(record);
      list.sort(
        (left, right) =>
          this.recordSpan(left) - this.recordSpan(right) ||
          this.recordStart(left) - this.recordStart(right) ||
          left.id.localeCompare(right.id),
      );
    }
    return list;
  }

  private recordSpan(record: PageAnnotationRecord): number {
    if (record.target.kind !== "text") return Number.MAX_SAFE_INTEGER;
    return record.target.anchor.exact.length || Number.MAX_SAFE_INTEGER;
  }

  private recordStart(record: PageAnnotationRecord): number {
    return record.target.kind === "text" ? (record.target.anchor.startHint ?? 0) : 0;
  }

  private findRenderedAnchors(ids: readonly string[]): HTMLElement[] {
    const candidates = this.document.querySelectorAll<HTMLElement>("[data-duoflow-annotation-v3]");
    return [...candidates].filter((candidate) =>
      ids.includes(candidate.dataset.duoflowAnnotationV3 ?? ""),
    );
  }

  private findRenderedAnchor(ids: readonly string[]): HTMLElement | undefined {
    return this.findRenderedAnchors(ids)[0];
  }

  private findBestRenderedAnchor(
    ids: readonly string[],
    x?: number,
    y?: number,
  ): HTMLElement | undefined {
    const anchors = this.findRenderedAnchors(ids);
    if (anchors.length <= 1) return anchors[0];
    const view = this.document.defaultView;
    const viewportHeight = view?.innerHeight ?? Number.POSITIVE_INFINITY;
    const viewportWidth = view?.innerWidth ?? Number.POSITIVE_INFINITY;
    const visible = anchors.filter((anchor) => {
      const rect = anchor.getBoundingClientRect();
      return (
        (rect.width > 0 || rect.height > 0) &&
        rect.bottom > 0 &&
        rect.top < viewportHeight &&
        rect.right > 0 &&
        rect.left < viewportWidth
      );
    });
    const pool = visible.length > 0 ? visible : anchors;
    if (x === undefined || y === undefined || !Number.isFinite(x) || !Number.isFinite(y)) {
      return pool[0];
    }
    let best = pool[0];
    let bestDistance = Number.POSITIVE_INFINITY;
    for (const candidate of pool) {
      const rect = candidate.getBoundingClientRect();
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      const distance = Math.hypot(cx - x, cy - y);
      if (distance < bestDistance) {
        bestDistance = distance;
        best = candidate;
      }
    }
    return best;
  }

  private highlightBackground(
    color: PageAnnotationRecord["presentation"]["color"],
    lightInk: boolean,
  ): string {
    if (lightInk) {
      return {
        auto: "rgba(250, 204, 21, 0.28)",
        yellow: "rgba(250, 204, 21, 0.28)",
        green: "rgba(74, 222, 128, 0.26)",
        blue: "rgba(96, 165, 250, 0.28)",
        pink: "rgba(244, 114, 182, 0.28)",
      }[color];
    }
    return {
      auto: "rgba(250, 204, 21, 0.38)",
      yellow: "rgba(250, 204, 21, 0.38)",
      green: "rgba(74, 222, 128, 0.32)",
      blue: "rgba(96, 165, 250, 0.32)",
      pink: "rgba(244, 114, 182, 0.32)",
    }[color];
  }

  private color(color: PageAnnotationRecord["presentation"]["color"]): string {
    return {
      auto: "#eab308",
      yellow: "#eab308",
      green: "#22c55e",
      blue: "#38bdf8",
      pink: "#ec4899",
    }[color];
  }
}
