import {
  domainError,
  type PageAnnotationRecord,
  type TextQuoteAnchor,
  TextQuoteAnchorSchema,
} from "@web-assist/contracts";

import { isSensitiveField } from "../../content/redaction";

const CONTEXT_LENGTH = 64;
const EXCLUDED_TEXT_PARENT = "script, style, noscript, textarea, select, [data-web-assist-root]";

export type TextQuoteMatch =
  | { status: "found"; range: Range; anchor: TextQuoteAnchor }
  | { status: "missing" }
  | { status: "ambiguous"; matches: number };

function textNodes(root: Node): Text[] {
  const ownerDocument = root.ownerDocument ?? document;
  const walker = ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const parent = node.parentElement;
      if (!parent || parent.closest(EXCLUDED_TEXT_PARENT)) return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    },
  });
  const nodes: Text[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node instanceof Text) nodes.push(node);
  }
  return nodes;
}

function boundaryOffset(
  nodes: readonly Text[],
  container: Node,
  offset: number,
): number | undefined {
  // A triple-click or whole-block selection puts the boundary on an Element whose offset is a
  // child index rather than a character count, so map it by measuring the text before that point
  // instead of trying to read the index as an offset.
  if (container.nodeType !== Node.TEXT_NODE) {
    const ownerDocument = container.ownerDocument;
    const first = nodes[0];
    if (!ownerDocument || !first) return undefined;
    const head = ownerDocument.createRange();
    try {
      head.setStart(first, 0);
      head.setEnd(container, offset);
    } catch {
      // The boundary sits before the first tracked text node: nothing precedes it.
      return 0;
    }
    let total = 0;
    for (const node of nodes) {
      const span = ownerDocument.createRange();
      span.setStart(node, 0);
      span.setEnd(node, node.data.length);
      const covered =
        head.compareBoundaryPoints(Range.START_TO_START, span) <= 0 &&
        head.compareBoundaryPoints(Range.END_TO_END, span) >= 0;
      if (covered) {
        total += node.data.length;
        continue;
      }
      // Only the node holding the boundary can be partially preceded; anything later precedes none.
      if (head.endContainer === node) total += head.endOffset;
      break;
    }
    return total;
  }
  let total = 0;
  for (const node of nodes) {
    if (node === container) return total + offset;
    total += node.data.length;
  }
  return undefined;
}

function sensitiveAncestor(node: Node, root: Node): Element | undefined {
  let current = node instanceof Element ? node : node.parentElement;
  while (current) {
    if (isSensitiveField(current)) return current;
    if (current === root) break;
    current = current.parentElement;
  }
  return undefined;
}

function commonSuffix(left: string, right: string): number {
  const maximum = Math.min(left.length, right.length);
  let length = 0;
  while (length < maximum && left.at(-(length + 1)) === right.at(-(length + 1))) length += 1;
  return length;
}

function commonPrefix(left: string, right: string): number {
  const maximum = Math.min(left.length, right.length);
  let length = 0;
  while (length < maximum && left[length] === right[length]) length += 1;
  return length;
}

function pointAt(nodes: readonly Text[], absoluteOffset: number): [Text, number] | undefined {
  let consumed = 0;
  for (const node of nodes) {
    const next = consumed + node.data.length;
    if (absoluteOffset <= next) return [node, absoluteOffset - consumed];
    consumed = next;
  }
  return undefined;
}

export function normalizeQuoteText(value: string): string {
  return value.replace(/\s+/gu, " ").trim();
}

function normalizeTextWithOffsets(value: string): {
  text: string;
  starts: number[];
  ends: number[];
} {
  let text = "";
  const starts: number[] = [];
  const ends: number[] = [];
  for (let index = 0; index < value.length; ) {
    if (/\s/u.test(value[index] ?? "")) {
      const start = index;
      while (index < value.length && /\s/u.test(value[index] ?? "")) index += 1;
      if (text && index < value.length) {
        text += " ";
        starts.push(start);
        ends.push(index);
      }
      continue;
    }
    text += value[index];
    starts.push(index);
    index += 1;
    ends.push(index);
  }
  return { text, starts, ends };
}

function quoteCandidates(
  exact: string,
  prefix: string,
  suffix: string,
  root: Node,
): Array<{ start: number; score: number }> {
  const nodes = textNodes(root);
  const text = nodes.map((node) => node.data).join("");
  const candidates: Array<{ start: number; score: number }> = [];
  let offset = text.indexOf(exact);
  while (offset >= 0) {
    candidates.push({
      start: offset,
      score:
        commonSuffix(text.slice(0, offset), prefix) * 4 +
        commonPrefix(text.slice(offset + exact.length), suffix) * 4,
    });
    offset = text.indexOf(exact, offset + Math.max(1, exact.length));
  }
  return candidates.sort((left, right) => right.score - left.score || left.start - right.start);
}

export function normalizePageKey(input: string): string {
  const url = new URL(input);
  url.hash = "";
  url.username = "";
  url.password = "";
  return url.href;
}

export function createTextQuote(range: Range, root: Node = document.body): TextQuoteAnchor {
  const exact = range.toString();
  if (!exact) throw domainError("INVALID_MESSAGE", "A text quote cannot be empty");
  if (
    sensitiveAncestor(range.startContainer, root) ||
    sensitiveAncestor(range.endContainer, root) ||
    textNodes(root).some(
      (node) => range.intersectsNode(node) && sensitiveAncestor(node, root) !== undefined,
    )
  ) {
    throw domainError("PERMISSION_DENIED", "Sensitive selections cannot enter research tools");
  }
  const nodes = textNodes(root);
  const text = nodes.map((node) => node.data).join("");
  const start = boundaryOffset(nodes, range.startContainer, range.startOffset);
  if (start === undefined || text.slice(start, start + exact.length) !== exact) {
    throw domainError("INVALID_MESSAGE", "Selection is outside the research document");
  }
  return TextQuoteAnchorSchema.parse({
    exact,
    prefix: text.slice(Math.max(0, start - CONTEXT_LENGTH), start),
    suffix: text.slice(start + exact.length, start + exact.length + CONTEXT_LENGTH),
    start,
    end: start + exact.length,
  });
}

export function createTextQuoteForText(input: string, root: Node = document.body): TextQuoteAnchor {
  const exact = input.trim();
  if (!exact) throw domainError("INVALID_MESSAGE", "A text quote cannot be empty");
  const nodes = textNodes(root);
  const text = nodes.map((node) => node.data).join("");
  const start = text.indexOf(exact);
  if (start < 0) throw domainError("NOT_FOUND", "The requested page text was not found");
  const startPoint = pointAt(nodes, start);
  const endPoint = pointAt(nodes, start + exact.length);
  if (!startPoint || !endPoint) {
    throw domainError("NOT_FOUND", "The requested page text could not be anchored");
  }
  const range = (root.ownerDocument ?? document).createRange();
  range.setStart(...startPoint);
  range.setEnd(...endPoint);
  return createTextQuote(range, root);
}

export function resolveTextQuote(
  input: TextQuoteAnchor,
  root: Node = document.body,
): Range | undefined {
  const anchor = TextQuoteAnchorSchema.parse(input);
  const nodes = textNodes(root);
  const text = nodes.map((node) => node.data).join("");
  const candidates: number[] = [];
  let offset = text.indexOf(anchor.exact);
  while (offset >= 0) {
    candidates.push(offset);
    offset = text.indexOf(anchor.exact, offset + 1);
  }
  const start = candidates.sort((left, right) => {
    const score = (candidate: number) =>
      commonSuffix(text.slice(0, candidate), anchor.prefix) * 4 +
      commonPrefix(text.slice(candidate + anchor.exact.length), anchor.suffix) * 4 -
      Math.abs(candidate - anchor.start) / Math.max(1, text.length);
    return score(right) - score(left);
  })[0];
  if (start !== undefined) {
    const startPoint = pointAt(nodes, start);
    const endPoint = pointAt(nodes, start + anchor.exact.length);
    if (!startPoint || !endPoint) return undefined;
    const range = (root.ownerDocument ?? document).createRange();
    range.setStart(...startPoint);
    range.setEnd(...endPoint);
    return range;
  }

  const normalized = normalizeTextWithOffsets(text);
  const exact = normalizeQuoteText(anchor.exact);
  if (!exact) return undefined;
  const prefix = normalizeQuoteText(anchor.prefix);
  const suffix = normalizeQuoteText(anchor.suffix);
  const normalizedCandidates: number[] = [];
  offset = normalized.text.indexOf(exact);
  while (offset >= 0) {
    normalizedCandidates.push(offset);
    offset = normalized.text.indexOf(exact, offset + 1);
  }
  const normalizedStart = normalizedCandidates.sort((left, right) => {
    const score = (candidate: number) =>
      commonSuffix(normalized.text.slice(0, candidate), prefix) * 4 +
      commonPrefix(normalized.text.slice(candidate + exact.length), suffix) * 4 -
      Math.abs(candidate - anchor.start) / Math.max(1, normalized.text.length);
    return score(right) - score(left);
  })[0];
  if (normalizedStart === undefined) return undefined;
  const sourceStart = normalized.starts[normalizedStart];
  const sourceEnd = normalized.ends[normalizedStart + exact.length - 1];
  if (sourceStart === undefined || sourceEnd === undefined) return undefined;
  const startPoint = pointAt(nodes, sourceStart);
  const endPoint = pointAt(nodes, sourceEnd);
  if (!startPoint || !endPoint) return undefined;
  const range = (root.ownerDocument ?? document).createRange();
  range.setStart(...startPoint);
  range.setEnd(...endPoint);
  return range;
}

export function findExactPageAnnotationMatches(
  records: readonly PageAnnotationRecord[],
  selection: Range,
  root: Node = document.body,
): PageAnnotationRecord[] {
  const selected = createTextQuote(selection, root);
  return records.filter((record) => {
    if (
      record.tombstone ||
      record.groupId ||
      record.target.kind !== "text" ||
      record.purpose === "translation" ||
      record.purpose === "explanation" ||
      (record.presentation.style !== "highlight" && record.presentation.style !== "note")
    ) {
      return false;
    }
    const anchor = record.target.anchor;
    if (anchor.exact !== selected.exact) return false;
    if (anchor.startHint !== undefined) {
      const start = anchor.startHint;
      const end = anchor.endHint ?? start + anchor.exact.length;
      return start === selected.start && end === selected.end;
    }
    const candidate = resolveTextQuote(
      {
        exact: anchor.exact,
        prefix: anchor.prefix ?? "",
        suffix: anchor.suffix ?? "",
        start: 0,
        end: anchor.exact.length,
      },
      root,
    );
    return Boolean(
      candidate &&
        selection.compareBoundaryPoints(Range.START_TO_START, candidate) === 0 &&
        selection.compareBoundaryPoints(Range.END_TO_END, candidate) === 0,
    );
  });
}

export function resolveTextQuoteMatch(
  input: { exact: string; prefix?: string; suffix?: string },
  root: Node = document.body,
): TextQuoteMatch {
  const exact = input.exact;
  if (!exact) return { status: "missing" };
  const nodes = textNodes(root);
  const candidates = quoteCandidates(exact, input.prefix ?? "", input.suffix ?? "", root);
  if (!candidates.length) return { status: "missing" };
  const best = candidates[0];
  if (!best) return { status: "missing" };
  const hasContext = Boolean(input.prefix || input.suffix);
  const tied = candidates.filter((candidate) => candidate.score === best.score);
  if ((!hasContext && candidates.length > 1) || (hasContext && tied.length > 1)) {
    return { status: "ambiguous", matches: tied.length > 1 ? tied.length : candidates.length };
  }
  const startPoint = pointAt(nodes, best.start);
  const endPoint = pointAt(nodes, best.start + exact.length);
  if (!startPoint || !endPoint) return { status: "missing" };
  const ownerDocument = root.ownerDocument ?? document;
  const range = ownerDocument.createRange();
  range.setStart(...startPoint);
  range.setEnd(...endPoint);
  return {
    status: "found",
    range,
    anchor: createTextQuote(range, root),
  };
}
