import type {
  AnnotationColor,
  AnnotationRecord,
  PageAnnotationRecord,
  ResearchAnchorRecord,
} from "@web-assist/contracts";

import { resolveTextQuote } from "./text-quote";

interface HighlightRegistry {
  set(name: string, highlight: unknown): void;
  delete(name: string): boolean;
}

type HighlightFactory = (...ranges: Range[]) => unknown;

const colors: AnnotationColor[] = ["yellow", "pink", "red", "blue", "green"];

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
    ].find((mark) => mark.dataset.webAssistResearch === id);
    if (!existing) return;
    existing.replaceWith(...existing.childNodes);
    existing.parentNode?.normalize();
  }

  render(records: readonly ResearchAnchorRecord[], root: Node): ResearchAnchorRecord[] {
    this.clear();
    const unresolved: ResearchAnchorRecord[] = [];
    const resolved: Array<{ record: ResearchAnchorRecord; range: Range }> = [];
    for (const record of records) {
      const range = resolveTextQuote(record.anchor, root);
      if (range) resolved.push({ record, range });
      else unresolved.push(record);
    }
    resolved.sort((left, right) =>
      right.range.compareBoundaryPoints(Range.START_TO_START, left.range),
    );
    for (const { record, range } of resolved) {
      try {
        this.removeExistingRecordMark(root, record.id);
        const mark = document.createElement("mark");
        const pending =
          (record.kind === "translation" || record.kind === "explanation") &&
          (record.model === "pending" || record.content?.startsWith("正在"));
        mark.className = `wa-research-text is-${record.kind}${pending ? " is-pending" : ""}`;
        mark.dataset.webAssistResearch = record.id;
        mark.title =
          record.kind === "translation"
            ? "翻译（点击查看）"
            : record.kind === "explanation"
              ? "解释（点击查看）"
              : "Inline 对话（点击继续）";
        mark.append(range.extractContents());
        range.insertNode(mark);
        this.marks.push(mark);
      } catch {
        unresolved.push(record);
      }
    }
    return unresolved;
  }

  clear(): void {
    for (const mark of this.marks.splice(0)) {
      const parent = mark.parentNode;
      if (!parent) continue;
      mark.replaceWith(...mark.childNodes);
      parent.normalize();
    }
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
    for (const color of colors) {
      const name = `web-assist-${color}`;
      const ranges = byColor.get(color);
      if (ranges?.length) this.registry.set(name, this.createHighlight(...ranges));
      else this.registry.delete(name);
    }
    return unresolved;
  }

  clear(): void {
    for (const color of colors) this.registry.delete(`web-assist-${color}`);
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
        const mark = document.createElement("mark");
        mark.dataset.webAssistHighlight = annotation.color;
        mark.append(range.extractContents());
        range.insertNode(mark);
        this.marks.push(mark);
      } catch {
        unresolved.push(annotation);
      }
    }
    return unresolved;
  }

  clear(): void {
    for (const mark of this.marks.splice(0)) {
      const parent = mark.parentNode;
      if (!parent) continue;
      mark.replaceWith(...mark.childNodes);
      parent.normalize();
    }
  }
}

export function createBrowserAnnotationRenderer(
  engine: "mark" | "highlight" = "highlight",
): BrowserAnnotationRenderer {
  if (
    engine === "highlight" &&
    typeof CSS !== "undefined" &&
    "highlights" in CSS &&
    "Highlight" in globalThis
  ) {
    return new AnnotationRenderer(CSS.highlights, (...ranges) => new Highlight(...ranges));
  }
  return new MarkAnnotationRenderer();
}

export interface PageAnnotationRenderResult {
  id: PageAnnotationRecord["id"];
  status: "rendered" | "unresolved" | "unsupported";
  reason?: string;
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
  private readonly marks: HTMLElement[] = [];
  private readonly outlined = new Map<HTMLElement, string>();

  render(
    records: readonly PageAnnotationRecord[],
    root: Document | HTMLElement,
  ): PageAnnotationRenderResult[] {
    this.clear();
    const results: PageAnnotationRenderResult[] = [];
    const text: Array<{ record: PageAnnotationRecord; range: Range }> = [];
    for (const record of records) {
      if (record.tombstone) continue;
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
        this.outlined.set(element, element.style.outline);
        element.dataset.webAssistAnnotationV3 = record.id;
        element.style.outline = `2px solid ${this.color(record.presentation.color)}`;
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
        if (record.presentation.style === "highlight") mark.style.backgroundColor = color;
        if (record.presentation.style === "underline") {
          mark.style.backgroundColor = "transparent";
          mark.style.textDecoration = `underline 2px ${color}`;
        }
        if (record.presentation.style === "note") {
          mark.style.backgroundColor = "transparent";
          mark.style.borderBottom = `2px dotted ${color}`;
          mark.title = record.content?.title ?? record.content?.sections?.[0]?.markdown ?? "";
        }
        mark.append(range.extractContents());
        range.insertNode(mark);
        this.marks.push(mark);
        results.push({ id: record.id, status: "rendered" });
      } catch {
        results.push({ id: record.id, status: "unresolved", reason: "range_render_failed" });
      }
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
    for (const mark of this.marks.splice(0)) {
      const parent = mark.parentNode;
      if (!parent) continue;
      mark.replaceWith(...mark.childNodes);
      parent.normalize();
    }
    for (const [element, previousOutline] of this.outlined) {
      delete element.dataset.webAssistAnnotationV3;
      element.style.outline = previousOutline;
    }
    this.outlined.clear();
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
