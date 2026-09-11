import type {
  AnnotationColor,
  AnnotationRecord,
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
        mark.className = `wa-research-text is-${record.kind}`;
        mark.dataset.webAssistResearch = record.id;
        mark.title = record.kind === "translation" ? "翻译（点击查看）" : "Inline 对话（点击继续）";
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
