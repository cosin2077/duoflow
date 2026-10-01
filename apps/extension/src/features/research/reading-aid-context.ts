import { isSensitiveField } from "../../content/redaction";

export interface ReadingAidContext {
  before: string;
  after: string;
  paragraph: string;
  title: string;
}

function containsSensitiveDescendant(element: Element): boolean {
  return [...element.querySelectorAll("*")].some((child) => isSensitiveField(child));
}

export function readingAidContextFromRange(range: Range): ReadingAidContext | undefined {
  const container = range.commonAncestorContainer;
  const owner = container instanceof Element ? container : container.parentElement;
  if (!owner || owner.closest("[data-web-assist-root], #webassist-root")) return undefined;
  const block =
    owner.closest("p, li, blockquote, h1, h2, h3, h4, h5, h6, dt, dd, figcaption") ??
    owner.closest("article, section, main");
  if (!block || isSensitiveField(block) || containsSensitiveDescendant(block)) return undefined;
  for (
    let current: Element | null = owner;
    current && current !== block.parentElement;
    current = current.parentElement
  ) {
    if (isSensitiveField(current)) return undefined;
  }

  const paragraph = (block.textContent ?? "").replace(/\s+/gu, " ").trim().slice(0, 3_000);
  const selected = range.toString().replace(/\s+/gu, " ").trim();
  const firstMatch = paragraph.indexOf(selected);
  const hasOneMatch =
    firstMatch >= 0 && paragraph.indexOf(selected, firstMatch + selected.length) < 0;
  return {
    before: hasOneMatch ? paragraph.slice(Math.max(0, firstMatch - 40), firstMatch) : "",
    after: hasOneMatch
      ? paragraph.slice(firstMatch + selected.length, firstMatch + selected.length + 40)
      : "",
    paragraph,
    title: document.title.slice(0, 500),
  };
}
