import type { AnnotationColor, AnnotationRecord } from "@web-assist/contracts";

import { resolveTextQuote } from "./text-quote";

interface HighlightRegistry {
  set(name: string, highlight: unknown): void;
  delete(name: string): boolean;
}

type HighlightFactory = (...ranges: Range[]) => unknown;

const colors: AnnotationColor[] = ["yellow", "red", "blue", "green"];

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
}

export function createBrowserAnnotationRenderer(): AnnotationRenderer | undefined {
  if (typeof CSS === "undefined" || !("highlights" in CSS) || !("Highlight" in globalThis)) {
    return undefined;
  }
  return new AnnotationRenderer(CSS.highlights, (...ranges) => new Highlight(...ranges));
}
