import {
  domainError,
  type PageAnnotationRecord,
  type TextQuoteAnchor,
  TextQuoteAnchorSchema,
} from "@duoflow/contracts";

import { isSensitiveField } from "../../content/redaction";

const CONTEXT_LENGTH = 64;
const MAX_SELECTION_ANNOTATION_CHARS = 200_000;
const EXCLUDED_TEXT_PARENT =
  "script, style, noscript, textarea, option, select, svg, .wa-page-root, [data-duoflow-root], [data-duoflow-owned], [data-duoflow-anchor-icon-layer]";
const ANNOTATION_BLOCK_TAGS = new Set(["H1", "H2", "H3", "H4", "H5", "H6", "P", "LI", "TD", "TH"]);
const REVEAL_BLOCK_TAGS = new Set([
  "ADDRESS",
  "ARTICLE",
  "ASIDE",
  "BLOCKQUOTE",
  "DD",
  "DIV",
  "DL",
  "DT",
  "FIELDSET",
  "FIGCAPTION",
  "FIGURE",
  "FOOTER",
  "FORM",
  "H1",
  "H2",
  "H3",
  "H4",
  "H5",
  "H6",
  "HEADER",
  "HR",
  "LI",
  "MAIN",
  "NAV",
  "OL",
  "P",
  "PRE",
  "SECTION",
  "TABLE",
  "TBODY",
  "TD",
  "TFOOT",
  "TH",
  "THEAD",
  "TR",
  "UL",
]);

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

interface SelectedTextSpan {
  node: Text;
  start: number;
  end: number;
}

function selectedTextSpans(range: Range, nodes: readonly Text[]): SelectedTextSpan[] {
  const spans: SelectedTextSpan[] = [];
  for (const node of nodes) {
    if (!range.intersectsNode(node)) continue;
    const start = node === range.startContainer ? range.startOffset : 0;
    const end = node === range.endContainer ? range.endOffset : node.data.length;
    if (end > start) spans.push({ node, start, end });
  }
  return spans;
}

function textOffsets(nodes: readonly Text[]): { text: string; starts: Map<Text, number> } {
  let text = "";
  const starts = new Map<Text, number>();
  for (const node of nodes) {
    starts.set(node, text.length);
    text += node.data;
  }
  return { text, starts };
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

function annotationBlockFor(node: Text, root: Node): Element {
  let current = node.parentElement;
  while (current && current !== root) {
    if (ANNOTATION_BLOCK_TAGS.has(current.tagName)) return current;
    current = current.parentElement;
  }
  if (root instanceof Element) return root;
  const parent = node.parentElement;
  if (!parent) throw domainError("INVALID_MESSAGE", "Selection is outside the research document");
  return parent.ownerDocument.body ?? parent;
}

/** Split a frozen selection into the nearest heading, paragraph, list-item, or table-cell blocks. */
export function createTextQuoteSegments(
  range: Range,
  root: Node = document.body,
): TextQuoteAnchor[] {
  if (range.collapsed) throw domainError("INVALID_MESSAGE", "A text quote cannot be empty");
  const nodes = textNodes(root);
  if (nodes.length === 0) throw domainError("INVALID_MESSAGE", "A text quote cannot be empty");
  const { text: fullText, starts: nodeStarts } = textOffsets(nodes);
  const selectionSpans = selectedTextSpans(range, nodes);
  const selectedChars = selectionSpans.reduce((total, span) => total + span.end - span.start, 0);
  if (selectedChars > MAX_SELECTION_ANNOTATION_CHARS) {
    throw domainError("QUOTA_EXCEEDED", "选中文本超过 200K，未保存标注");
  }

  const byBlock = new Map<Element, Array<{ node: Text; start: number; end: number }>>();
  for (const span of selectionSpans) {
    if (sensitiveAncestor(span.node, root)) {
      throw domainError("PERMISSION_DENIED", "Sensitive selections cannot enter research tools");
    }
    const block = annotationBlockFor(span.node, root);
    const spans = byBlock.get(block) ?? [];
    spans.push(span);
    byBlock.set(block, spans);
  }

  const anchors: TextQuoteAnchor[] = [];
  let totalChars = 0;
  for (const spans of byBlock.values()) {
    let first = 0;
    let firstStart = spans[0]?.start ?? 0;
    while (first < spans.length) {
      const span = spans[first];
      if (!span) break;
      while (firstStart < span.end && /\s/u.test(span.node.data[firstStart] ?? "")) firstStart += 1;
      if (firstStart < span.end) break;
      first += 1;
      firstStart = spans[first]?.start ?? 0;
    }

    let last = spans.length - 1;
    let lastEnd = spans[last]?.end ?? 0;
    while (last >= first) {
      const span = spans[last];
      if (!span) break;
      while (lastEnd > span.start && /\s/u.test(span.node.data[lastEnd - 1] ?? "")) lastEnd -= 1;
      if (lastEnd > span.start) break;
      last -= 1;
      lastEnd = spans[last]?.end ?? 0;
    }
    if (first > last) continue;

    const pieces: string[] = [];
    for (let index = first; index <= last; index += 1) {
      const span = spans[index];
      if (!span) continue;
      const start = index === first ? firstStart : span.start;
      const end = index === last ? lastEnd : span.end;
      pieces.push(span.node.data.slice(start, end));
    }
    const exact = pieces.join("");
    if (!exact) continue;
    totalChars += exact.length;
    if (totalChars > MAX_SELECTION_ANNOTATION_CHARS) {
      throw domainError("QUOTA_EXCEEDED", "选中文本超过 200K，未保存标注");
    }
    const firstSpan = spans[first];
    const lastSpan = spans[last];
    if (!firstSpan || !lastSpan) continue;
    const start = (nodeStarts.get(firstSpan.node) ?? 0) + firstStart;
    const end = (nodeStarts.get(lastSpan.node) ?? 0) + lastEnd;
    anchors.push(
      TextQuoteAnchorSchema.parse({
        exact,
        prefix: fullText.slice(Math.max(0, start - CONTEXT_LENGTH), start),
        suffix: fullText.slice(end, end + CONTEXT_LENGTH),
        start,
        end,
      }),
    );
  }
  if (anchors.length === 0) throw domainError("INVALID_MESSAGE", "A text quote cannot be empty");
  return anchors;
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

function pointAt(
  nodes: readonly Text[],
  absoluteOffset: number,
  preferNextAtBoundary = false,
): [Text, number] | undefined {
  let consumed = 0;
  for (let index = 0; index < nodes.length; index += 1) {
    const node = nodes[index];
    if (!node) continue;
    const next = consumed + node.data.length;
    if (absoluteOffset < next) return [node, absoluteOffset - consumed];
    if (absoluteOffset === next) {
      const following = nodes[index + 1];
      if (preferNextAtBoundary && following) return [following, 0];
      return [node, node.data.length];
    }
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
  const search = new URLSearchParams(url.search);
  search.delete("_wa_task");
  url.search = search.toString() ? `?${search.toString()}` : "";
  return url.href;
}

export function createTextQuote(range: Range, root: Node = document.body): TextQuoteAnchor {
  const nodes = textNodes(root);
  const spans = selectedTextSpans(range, nodes);
  if (!spans.length) throw domainError("INVALID_MESSAGE", "A text quote cannot be empty");
  if (spans.some((span) => sensitiveAncestor(span.node, root) !== undefined)) {
    throw domainError("PERMISSION_DENIED", "Sensitive selections cannot enter research tools");
  }
  const { text, starts } = textOffsets(nodes);
  const first = spans[0];
  const last = spans.at(-1);
  if (!first || !last) throw domainError("INVALID_MESSAGE", "A text quote cannot be empty");
  const exact = spans.map((span) => span.node.data.slice(span.start, span.end)).join("");
  const start = (starts.get(first.node) ?? 0) + first.start;
  const end = (starts.get(last.node) ?? 0) + last.end;
  if (!exact || text.slice(start, end) !== exact) {
    throw domainError("INVALID_MESSAGE", "Selection is outside the research document");
  }
  if (exact.length > MAX_SELECTION_ANNOTATION_CHARS) {
    throw domainError("QUOTA_EXCEEDED", "选中文本超过 200K，未保存标注");
  }
  return TextQuoteAnchorSchema.parse({
    exact,
    prefix: text.slice(Math.max(0, start - CONTEXT_LENGTH), start),
    suffix: text.slice(end, end + CONTEXT_LENGTH),
    start,
    end,
  });
}

export function createTextQuoteForText(input: string, root: Node = document.body): TextQuoteAnchor {
  const exact = input.trim();
  if (!exact) throw domainError("INVALID_MESSAGE", "A text quote cannot be empty");
  const nodes = textNodes(root);
  const text = nodes.map((node) => node.data).join("");
  const start = text.indexOf(exact);
  if (start < 0) throw domainError("NOT_FOUND", "The requested page text was not found");
  const startPoint = pointAt(nodes, start, true);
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
      commonSuffix(text.slice(0, candidate).trimEnd(), anchor.prefix.trimEnd()) * 4 +
      commonPrefix(
        text.slice(candidate + anchor.exact.length).trimStart(),
        anchor.suffix.trimStart(),
      ) *
        4 -
      Math.abs(candidate - anchor.start) / Math.max(1, text.length);
    return score(right) - score(left);
  })[0];
  if (start !== undefined) {
    const startPoint = pointAt(nodes, start, true);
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
      commonSuffix(normalized.text.slice(0, candidate).trimEnd(), prefix.trimEnd()) * 4 +
      commonPrefix(
        normalized.text.slice(candidate + exact.length).trimStart(),
        suffix.trimStart(),
      ) *
        4 -
      Math.abs(candidate - anchor.start) / Math.max(1, normalized.text.length);
    return score(right) - score(left);
  })[0];
  if (normalizedStart === undefined) return undefined;
  const sourceStart = normalized.starts[normalizedStart];
  const sourceEnd = normalized.ends[normalizedStart + exact.length - 1];
  if (sourceStart === undefined || sourceEnd === undefined) return undefined;
  const startPoint = pointAt(nodes, sourceStart, true);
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
  const segments = createTextQuoteSegments(selection, root);
  const eligible = records.filter((record) => {
    if (
      record.tombstone ||
      record.target.kind !== "text" ||
      record.purpose === "translation" ||
      record.purpose === "explanation" ||
      (record.presentation.style !== "highlight" && record.presentation.style !== "note")
    ) {
      return false;
    }
    return true;
  });
  const exactMatch = (record: PageAnnotationRecord, anchor: TextQuoteAnchor) => {
    if (record.target.kind !== "text") return false;
    const stored = record.target.anchor;
    if (stored.exact !== anchor.exact) return false;
    if (stored.startHint !== undefined) {
      return (
        stored.startHint === anchor.start &&
        (stored.endHint ?? stored.startHint + stored.exact.length) === anchor.end
      );
    }
    const candidate = resolveTextQuote(
      {
        exact: stored.exact,
        prefix: stored.prefix ?? "",
        suffix: stored.suffix ?? "",
        start: 0,
        end: stored.exact.length,
      },
      root,
    );
    const expected = resolveTextQuote(anchor, root);
    return Boolean(
      candidate &&
        expected &&
        expected.compareBoundaryPoints(Range.START_TO_START, candidate) === 0 &&
        expected.compareBoundaryPoints(Range.END_TO_END, candidate) === 0,
    );
  };

  const singles = eligible.filter(
    (record) => record.groupId === undefined && exactMatch(record, selected),
  );
  if (singles.length > 0) return singles;
  const groups = new Map<string, PageAnnotationRecord[]>();
  for (const record of eligible) {
    if (!record.groupId) continue;
    const group = groups.get(record.groupId) ?? [];
    group.push(record);
    groups.set(record.groupId, group);
  }
  for (const group of groups.values()) {
    const ordered = group.toSorted(
      (left, right) =>
        (left.target.kind === "text" ? (left.target.anchor.startHint ?? 0) : 0) -
        (right.target.kind === "text" ? (right.target.anchor.startHint ?? 0) : 0),
    );
    const matchesBySegment = segments.map((segment) =>
      ordered.filter((record) => exactMatch(record, segment)),
    );
    if (matchesBySegment.length > 0 && matchesBySegment.every((matches) => matches.length === 1)) {
      return matchesBySegment.flat();
    }
  }
  return [];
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
  const startPoint = pointAt(nodes, best.start, true);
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

function nearestRevealBlock(node: Text, root: Node): Element | null {
  let current = node.parentElement;
  while (current && current !== root) {
    if (REVEAL_BLOCK_TAGS.has(current.tagName)) return current;
    current = current.parentElement;
  }
  return root instanceof Element ? root : null;
}

function hasLineBreakBetween(left: Text, right: Text, root: Node): boolean {
  const ownerDocument = root.ownerDocument ?? document;
  const walker = ownerDocument.createTreeWalker(
    root,
    NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT,
  );
  walker.currentNode = left;
  for (let current = walker.nextNode(); current && current !== right; current = walker.nextNode()) {
    if (current instanceof Element && current.tagName === "BR") return true;
  }
  return false;
}

interface BlockNormalizedIndex {
  text: string;
  starts: Array<[Text, number] | undefined>;
  ends: Array<[Text, number] | undefined>;
}

function buildBlockNormalizedIndex(nodes: readonly Text[], root: Node): BlockNormalizedIndex {
  let text = "";
  const starts: Array<[Text, number] | undefined> = [];
  const ends: Array<[Text, number] | undefined> = [];
  let prevNode: Text | undefined;
  let prevBlock: Element | null = null;

  for (const node of nodes) {
    const value = node.data;
    if (!value) continue;
    const block = nearestRevealBlock(node, root);
    if (
      prevNode &&
      text.length > 0 &&
      !text.endsWith(" ") &&
      (block !== prevBlock || hasLineBreakBetween(prevNode, node, root))
    ) {
      text += " ";
      starts.push(undefined);
      ends.push(undefined);
    }
    for (let index = 0; index < value.length; ) {
      if (/\s/u.test(value[index] ?? "")) {
        while (index < value.length && /\s/u.test(value[index] ?? "")) index += 1;
        if (text.length > 0 && !text.endsWith(" ")) {
          text += " ";
          starts.push(undefined);
          ends.push(undefined);
        }
        continue;
      }
      text += value[index];
      starts.push([node, index]);
      index += 1;
      ends.push([node, index]);
    }
    prevNode = node;
    prevBlock = block;
  }

  while (text.endsWith(" ")) {
    text = text.slice(0, -1);
    starts.pop();
    ends.pop();
  }
  return { text, starts, ends };
}

function rangeFromNormalizedSpan(
  index: BlockNormalizedIndex,
  startIdx: number,
  endExclusive: number,
  root: Node,
): Range | undefined {
  let first = startIdx;
  while (first < endExclusive && index.starts[first] === undefined) first += 1;
  let last = endExclusive - 1;
  while (last >= first && index.ends[last] === undefined) last -= 1;
  const startPoint = index.starts[first];
  const endPoint = index.ends[last];
  if (!startPoint || !endPoint) return undefined;
  const range = (root.ownerDocument ?? document).createRange();
  range.setStart(...startPoint);
  range.setEnd(...endPoint);
  return range;
}

function findNormalizedMatches(haystack: string, needle: string): number[] {
  if (!needle) return [];
  const matches: number[] = [];
  let offset = haystack.indexOf(needle);
  while (offset >= 0) {
    matches.push(offset);
    offset = haystack.indexOf(needle, offset + 1);
  }
  return matches;
}

function pickBestCandidate(
  candidates: readonly number[],
  haystack: string,
  matchLength: number,
  prefix: string,
  suffix: string,
): number | undefined {
  if (candidates.length === 0) return undefined;
  if (candidates.length === 1 || (!prefix && !suffix)) return candidates[0];
  return [...candidates].sort((left, right) => {
    const score = (candidate: number) =>
      commonSuffix(haystack.slice(0, candidate).trimEnd(), prefix.trimEnd()) * 4 +
      commonPrefix(haystack.slice(candidate + matchLength).trimStart(), suffix.trimStart()) * 4;
    return score(right) - score(left) || left - right;
  })[0];
}

/**
 * Resolves a quoted webpage excerpt back to a live DOM Range for visual reveal.
 * Handles inline matches, cross-block selections (`<p>`, `<div>`, `<br>`),
 * case variations, and long-excerpt head+tail anchoring.
 */
export function resolveQuoteRangeForReveal(
  input: { text: string; prefix?: string | undefined; suffix?: string | undefined },
  root: Node = document.body,
): Range | undefined {
  const rawText = input.text.trim();
  if (!rawText) return undefined;
  const rawPrefix = input.prefix ?? "";
  const rawSuffix = input.suffix ?? "";

  // Fast path: reuse standard exact & inline-normalized text-quote resolution.
  const direct = resolveTextQuote(
    {
      exact: rawText,
      prefix: rawPrefix,
      suffix: rawSuffix,
      start: 0,
      end: rawText.length,
    },
    root,
  );
  if (direct) return direct;

  const nodes = textNodes(root);
  if (nodes.length === 0) return undefined;
  const blockIndex = buildBlockNormalizedIndex(nodes, root);
  const exact = normalizeQuoteText(rawText);
  if (!exact) return undefined;
  const prefix = normalizeQuoteText(rawPrefix);
  const suffix = normalizeQuoteText(rawSuffix);

  // Pass 3: Block-boundary-aware normalized matching (handles cross-paragraph selections).
  const blockMatches = findNormalizedMatches(blockIndex.text, exact);
  const bestBlock = pickBestCandidate(blockMatches, blockIndex.text, exact.length, prefix, suffix);
  if (bestBlock !== undefined) {
    return rangeFromNormalizedSpan(blockIndex, bestBlock, bestBlock + exact.length, root);
  }

  // Case-insensitive fallback on block-aware text.
  const lowerHaystack = blockIndex.text.toLowerCase();
  const lowerExact = exact.toLowerCase();
  const lowerMatches = findNormalizedMatches(lowerHaystack, lowerExact);
  const bestLower = pickBestCandidate(
    lowerMatches,
    lowerHaystack,
    lowerExact.length,
    prefix.toLowerCase(),
    suffix.toLowerCase(),
  );
  if (bestLower !== undefined) {
    return rangeFromNormalizedSpan(blockIndex, bestLower, bestLower + lowerExact.length, root);
  }

  // Pass 4: Long excerpt head + tail anchoring (resilient to minor dynamic text changes in middle).
  if (exact.length >= 60) {
    const headLen = Math.min(44, Math.floor(exact.length / 3));
    const tailLen = Math.min(44, Math.floor(exact.length / 3));
    const head = exact.slice(0, headLen).trim();
    const tail = exact.slice(exact.length - tailLen).trim();
    const headMatches = findNormalizedMatches(blockIndex.text, head);
    const tailMatches = findNormalizedMatches(blockIndex.text, tail);
    const maxSpan = Math.max(exact.length * 2, 1_600);
    let bestPair: { start: number; end: number; score: number } | undefined;
    for (const h of headMatches) {
      for (const t of tailMatches) {
        const end = t + tail.length;
        const span = end - h;
        if (t < h + head.length || span > maxSpan) continue;
        const contextScore =
          commonSuffix(blockIndex.text.slice(0, h).trimEnd(), prefix.trimEnd()) * 4 +
          commonPrefix(blockIndex.text.slice(end).trimStart(), suffix.trimStart()) * 4;
        const score = contextScore - Math.abs(span - exact.length) / Math.max(1, exact.length);
        if (!bestPair || score > bestPair.score) {
          bestPair = { start: h, end, score };
        }
      }
    }
    if (bestPair) {
      return rangeFromNormalizedSpan(blockIndex, bestPair.start, bestPair.end, root);
    }
    const bestHead = pickBestCandidate(headMatches, blockIndex.text, head.length, prefix, "");
    if (bestHead !== undefined) {
      return rangeFromNormalizedSpan(blockIndex, bestHead, bestHead + head.length, root);
    }
  }

  return undefined;
}
