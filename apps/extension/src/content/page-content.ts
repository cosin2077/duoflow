import type {
  PageAnnotationTarget,
  PageContentBlock,
  PageContentRead,
  PageContentResolveItem,
  PageContentResolveQuery,
  PageContentScope,
  PageContentSegment,
} from "@duoflow/contracts";
import { isSensitiveField } from "./redaction";

type PageContentErrorCode =
  | "invalid_arguments"
  | "stale_ref"
  | "owner_mismatch"
  | "text_not_found"
  | "text_ambiguous"
  | "resource_limit"
  | "resource_scope_denied"
  | "selection_unavailable";

interface ContentError extends Error {
  code: PageContentErrorCode;
  candidates?: Array<Record<string, unknown>>;
}

interface Block {
  id: string;
  kind: PageContentBlock["kind"];
  element: Element;
  text: string;
  nodes: Array<{ node: Text; start: number; end: number }>;
  order: number;
  parentBlockId: string | null;
}

interface Snapshot {
  ref: string;
  ownerConvId: string;
  documentId: string;
  pageKey: string;
  root: Element;
  scope: PageContentScope;
  segment: PageContentSegment;
  blocks: Block[];
  textRefs: Map<string, { block: Block; start: number; end: number; text: string }>;
  elementRefs: Map<string, { element: Element; text: string }>;
  cursors: Map<string, { blockIndex: number; charOffset: number; part: number; maxChars: number }>;
  textCursors: Map<string, { textRef: string; offset: number; maxChars: number }>;
  selectionRange?: Range;
  createdAt: number;
  lastAccessAt: number;
  retainCount: number;
  contentSignature: string;
  estimatedBytes: number;
}

const BLOCK_TAGS = new Map<string, PageContentBlock["kind"]>([
  ["H1", "heading"],
  ["H2", "heading"],
  ["H3", "heading"],
  ["H4", "heading"],
  ["H5", "heading"],
  ["H6", "heading"],
  ["P", "paragraph"],
  ["LI", "list_item"],
  ["TD", "table_cell"],
  ["TH", "table_cell"],
]);
const SKIP_TAGS = new Set([
  "SCRIPT",
  "STYLE",
  "NOSCRIPT",
  "TEXTAREA",
  "OPTION",
  "SVG",
  "INPUT",
  "SELECT",
  "CANVAS",
  "IFRAME",
]);
const TTL_MS = 30 * 60 * 1000;
const MAX_BYTES = 32 * 1024 * 1024;
const MAX_TOTAL_BYTES = 32 * 1024 * 1024;
const MAX_CHARS = 4 * 1024 * 1024;
const MAX_TEXT_NODES = 50_000;

function contentError(code: PageContentErrorCode, message: string): ContentError {
  const error = new Error(message) as ContentError;
  error.code = code;
  return error;
}

function pageKey(value: string, fallback: string): string {
  try {
    const url = new URL(value || fallback, fallback);
    const params = new URLSearchParams(url.search);
    params.delete("_wa_task");
    url.search = params.toString() ? `?${params.toString()}` : "";
    return url.href;
  } catch {
    return value || fallback;
  }
}

function newRef(prefix: string): string {
  return `${prefix}_${crypto.randomUUID()}`;
}

function shortHash(value: string): string {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return `fnv1a:${(hash >>> 0).toString(16).padStart(8, "0")}`;
}

function selectorHint(element: Element): string {
  if (element.id) return `#${element.id.replace(/[^a-zA-Z0-9_-]/gu, (value) => `\\${value}`)}`;
  const parts: string[] = [];
  let current: Element | null = element;
  while (current && current !== current.ownerDocument.body && parts.length < 6) {
    const parent: Element | null = current.parentElement;
    if (!parent) break;
    const index = [...parent.children].indexOf(current) + 1;
    parts.unshift(`${current.tagName.toLowerCase()}:nth-child(${index})`);
    current = parent;
  }
  return parts.join(" > ") || element.tagName.toLowerCase();
}

function isExcluded(
  element: Element,
  cache?: WeakMap<Element, boolean>,
  allowContentEditable = false,
): boolean {
  const visited: Element[] = [];
  for (let current: Element | null = element; current; current = current.parentElement) {
    const cached = cache?.get(current);
    if (cached !== undefined) {
      for (const node of visited) cache?.set(node, cached);
      return cached;
    }
    visited.push(current);
    const isContentEditable =
      current.hasAttribute("contenteditable") &&
      current.getAttribute("contenteditable")?.toLowerCase() !== "false";
    if (
      SKIP_TAGS.has(current.tagName) ||
      (current instanceof HTMLElement && current.hidden) ||
      current.getAttribute("aria-hidden") === "true" ||
      current.hasAttribute("inert") ||
      current.hasAttribute("data-duoflow-root") ||
      current.hasAttribute("data-duoflow-modification") ||
      (isContentEditable && (!allowContentEditable || isSensitiveField(current)))
    ) {
      for (const node of visited) cache?.set(node, true);
      return true;
    }
    const style = current.ownerDocument.defaultView?.getComputedStyle(current);
    if (
      style &&
      (style.display === "none" || style.visibility === "hidden" || style.opacity === "0")
    ) {
      for (const node of visited) cache?.set(node, true);
      return true;
    }
  }
  for (const node of visited) cache?.set(node, false);
  return false;
}

function normalizeText(value: string): string {
  return value.replace(/\s+/gu, " ").trim();
}

function blockFor(node: Text, root: Element): Element {
  let current = node.parentElement;
  while (current && current !== root) {
    if (BLOCK_TAGS.has(current.tagName)) return current;
    current = current.parentElement;
  }
  return root;
}

function sentenceParts(text: string): Array<{ start: number; end: number }> {
  if (typeof Intl !== "undefined" && "Segmenter" in Intl) {
    try {
      const segmenter = new Intl.Segmenter(undefined, { granularity: "sentence" });
      return [...segmenter.segment(text)].map((part) => ({
        start: part.index,
        end: part.index + part.segment.length,
      }));
    } catch {
      /* fallback below */
    }
  }
  const ranges: Array<{ start: number; end: number }> = [];
  let start = 0;
  for (let index = 0; index < text.length; index += 1) {
    if (!/[。！？!?；;\n]/u.test(text[index] ?? "")) continue;
    ranges.push({ start, end: index + 1 });
    start = index + 1;
  }
  if (start < text.length || ranges.length === 0) ranges.push({ start, end: text.length });
  return ranges;
}

function graphemeBoundaries(text: string): Set<number> {
  const boundaries = new Set<number>([0]);
  if (typeof Intl !== "undefined" && "Segmenter" in Intl) {
    try {
      const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
      for (const part of segmenter.segment(text)) boundaries.add(part.index);
      boundaries.add(text.length);
      return boundaries;
    } catch {
      /* fallback below */
    }
  }
  for (let index = 1; index < text.length; index += 1) {
    const previous = text.charCodeAt(index - 1);
    const current = text.charCodeAt(index);
    if (previous >= 0xd800 && previous <= 0xdbff && current >= 0xdc00 && current <= 0xdfff)
      continue;
    boundaries.add(index);
  }
  boundaries.add(text.length);
  return boundaries;
}

function estimateSnapshotBytes(
  snapshot: Snapshot,
  contentSignature = snapshot.contentSignature,
): number {
  const blockBytes = snapshot.blocks.reduce(
    (total, block) => total + 256 + block.text.length * 2,
    0,
  );
  const textRefBytes = [...snapshot.textRefs.values()].reduce(
    (total, reference) => total + 128 + reference.text.length * 2,
    0,
  );
  const elementRefBytes = [...snapshot.elementRefs.values()].reduce(
    (total, reference) => total + 128 + reference.text.length * 2,
    0,
  );
  const cursorsBytes = (snapshot.cursors.size + snapshot.textCursors.size) * 128;
  return (
    512 + contentSignature.length * 2 + blockBytes + textRefBytes + elementRefBytes + cursorsBytes
  );
}

export class PageContentService {
  private readonly snapshots = new Map<string, Snapshot>();
  private readonly maxSnapshots = 32;
  private snapshotBytes = 0;

  constructor(
    private readonly document: Document,
    private readonly documentId: string,
    private readonly resolveElement: (index: number) => Element,
  ) {}

  dispose(): void {
    this.snapshots.clear();
    this.snapshotBytes = 0;
  }

  retain(
    resourceRef: string,
    context: { ownerConvId?: string; pageKey?: string } = {},
  ): () => void {
    const candidate = [...this.snapshots.values()].find(
      (entry) =>
        entry.ref === resourceRef ||
        entry.textRefs.has(resourceRef) ||
        entry.elementRefs.has(resourceRef),
    );
    const snapshot = this.assertSnapshot(
      candidate,
      context.ownerConvId ?? "",
      pageKey(context.pageKey ?? "", this.document.location.href),
    );
    snapshot.retainCount += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      snapshot.retainCount = Math.max(0, snapshot.retainCount - 1);
      snapshot.lastAccessAt = Date.now();
      this.evictSnapshots();
    };
  }

  resolveAnnotationTarget(input: {
    kind: "text" | "element";
    ref: string;
    ownerConvId?: string;
    pageKey?: string;
    authorizedResourceRefs?: readonly string[];
  }): PageAnnotationTarget {
    const ownerConvId = input.ownerConvId ?? "";
    const currentPageKey = pageKey(input.pageKey ?? "", this.document.location.href);
    const candidate = [...this.snapshots.values()].find((entry) =>
      input.kind === "text" ? entry.textRefs.has(input.ref) : entry.elementRefs.has(input.ref),
    );
    const snapshot = this.assertSnapshot(candidate, ownerConvId, currentPageKey);
    this.assertAuthorizedResource(input.ref, input.authorizedResourceRefs);
    if (input.kind === "text") {
      const reference = snapshot.textRefs.get(input.ref);
      if (!reference) throw contentError("stale_ref", "textRef 已失效");
      const blockHash = shortHash(reference.block.text);
      return {
        kind: "text",
        anchor: {
          exact: reference.text,
          prefix: reference.block.text.slice(Math.max(0, reference.start - 512), reference.start),
          suffix: reference.block.text.slice(reference.end, reference.end + 512),
          blockHash,
          // textRef 落在单个块内，因此分片恒为一片；跨块选择由调用方按块切分后追加。
          fragments: [{ blockHash, start: reference.start, end: reference.end }],
          startHint: reference.start,
          endHint: reference.end,
        },
      };
    }
    const reference = snapshot.elementRefs.get(input.ref);
    if (!reference) throw contentError("stale_ref", "elementRef 已失效");
    if (!reference.element.isConnected || !snapshot.root.contains(reference.element))
      throw contentError("stale_ref", "elementRef 已失效");
    return {
      kind: "element",
      selectorHint: selectorHint(reference.element),
      fingerprint: shortHash(reference.element.outerHTML),
    };
  }

  read(input: {
    scope?: PageContentScope | undefined;
    segment?: PageContentSegment | undefined;
    idx?: number | undefined;
    selector?: string | undefined;
    snapshotRef?: string | undefined;
    cursor?: string | undefined;
    textRef?: string | undefined;
    elementRef?: string | undefined;
    maxChars?: number | undefined;
    includeBlocks?: boolean | undefined;
    ownerConvId?: string | undefined;
    pageKey?: string | undefined;
    authorizedResourceRefs?: readonly string[] | undefined;
  }):
    | PageContentRead
    | { ok: false; code: string; retryable: boolean; recovery: string; error: string } {
    try {
      const ownerConvId = input.ownerConvId ?? "";
      const currentPageKey = pageKey(input.pageKey ?? "", this.document.location.href);
      let maxChars = input.maxChars ?? 12_000;
      if (!Number.isInteger(maxChars) || maxChars < 1 || maxChars > 32_000)
        throw contentError("invalid_arguments", "maxChars 必须是 1-32000 的整数");
      let snapshot: Snapshot | undefined;
      let startPosition: { blockIndex: number; charOffset: number; part: number } = {
        blockIndex: 0,
        charOffset: 0,
        part: 1,
      };
      if (input.elementRef) {
        const elementRef = input.elementRef;
        const candidate = [...this.snapshots.values()].find((entry) =>
          entry.elementRefs.has(elementRef),
        );
        snapshot = this.assertSnapshot(candidate, ownerConvId, currentPageKey);
        this.assertAuthorizedResource(elementRef, input.authorizedResourceRefs);
        const reference = snapshot.elementRefs.get(elementRef);
        if (!reference) throw contentError("stale_ref", "elementRef 已失效");
        if (!reference.element.isConnected || !snapshot.root.contains(reference.element))
          throw contentError("stale_ref", "elementRef 已失效");
        const text = normalizeText(reference.text);
        if (text.length > maxChars)
          throw contentError("resource_limit", "elementRef 内容超过 maxChars，请读取快照分段");
        return {
          ok: true,
          snapshotRef: snapshot.ref,
          documentId: snapshot.documentId,
          pageKey: snapshot.pageKey,
          blocks: [],
          text,
          nextCursor: null,
          returnedChars: text.length,
          totalChars: text.length,
          complete: true,
          coverage: {
            scope: "element",
            loadedDomOnly: true,
            excludedKinds: ["script", "style", "editable", "password", "assistant_ui"],
            unsupportedKinds: ["iframe", "shadow_root", "canvas"],
            truncated: false,
            maxChars,
          },
        };
      } else if (input.textRef) {
        const textRef = input.textRef;
        const candidate = [...this.snapshots.values()].find((entry) => entry.textRefs.has(textRef));
        snapshot = this.assertSnapshot(candidate, ownerConvId, currentPageKey);
        this.assertAuthorizedResource(textRef, input.authorizedResourceRefs);
        const reference = snapshot.textRefs.get(textRef);
        const block = reference?.block;
        if (!block) throw contentError("stale_ref", "textRef 已失效");
        const publicBlock: PageContentBlock = {
          id: block.id,
          textRef,
          parentBlockId: block.parentBlockId,
          kind: block.kind,
          text: reference.text,
          order: block.order,
        };
        const maxEnd =
          [...graphemeBoundaries(reference.text)]
            .filter((boundary) => boundary <= maxChars)
            .at(-1) ?? maxChars;
        if (reference.text.length > maxChars) {
          const end = Math.max(1, Math.min(reference.text.length, maxEnd));
          const nextCursor = newRef("cursor");
          this.reserveSnapshotBytes(snapshot, snapshot.estimatedBytes + 128);
          snapshot.textCursors.set(nextCursor, {
            textRef,
            offset: end,
            maxChars,
          });
          const ref = this.putTextRef(
            snapshot,
            reference.block,
            reference.start,
            reference.start + end,
          );
          return {
            ok: true,
            snapshotRef: snapshot.ref,
            documentId: snapshot.documentId,
            pageKey: snapshot.pageKey,
            ...(input.includeBlocks === false
              ? {}
              : {
                  blocks: [
                    {
                      id: reference.block.id,
                      textRef: ref,
                      parentBlockId: reference.block.parentBlockId,
                      kind: reference.block.kind,
                      text: reference.text.slice(0, end),
                      order: reference.block.order,
                    },
                  ],
                }),
            text: reference.text.slice(0, end),
            nextCursor,
            returnedChars: end,
            totalChars: reference.text.length,
            complete: false,
            coverage: {
              scope: snapshot.scope,
              loadedDomOnly: true,
              excludedKinds: ["script", "style", "editable", "password", "assistant_ui"],
              unsupportedKinds: ["iframe", "shadow_root", "canvas"],
              truncated: true,
              maxChars,
            },
          };
        }
        return {
          ok: true,
          snapshotRef: snapshot.ref,
          documentId: snapshot.documentId,
          pageKey: snapshot.pageKey,
          ...(input.includeBlocks === false ? {} : { blocks: [publicBlock] }),
          text: reference.text,
          nextCursor: null,
          returnedChars: reference.text.length,
          totalChars: reference.text.length,
          complete: true,
          coverage: {
            scope: snapshot.scope,
            loadedDomOnly: true,
            excludedKinds: ["script", "style", "editable", "password", "assistant_ui"],
            unsupportedKinds: ["iframe", "shadow_root", "canvas"],
            truncated: false,
            maxChars,
          },
        };
      } else if (input.cursor) {
        for (const candidate of this.snapshots.values()) {
          const textCursor = candidate.textCursors.get(input.cursor);
          if (textCursor) {
            snapshot = this.assertSnapshot(candidate, ownerConvId, currentPageKey);
            this.assertAuthorizedResource(textCursor.textRef, input.authorizedResourceRefs);
            const effectiveMaxChars = input.maxChars ?? textCursor.maxChars;
            const source = snapshot.textRefs.get(textCursor.textRef);
            if (!source) throw contentError("stale_ref", "textRef 已失效");
            const remaining = source.text.slice(textCursor.offset);
            const end = Math.min(remaining.length, effectiveMaxChars);
            const nextEnd =
              [...graphemeBoundaries(remaining)].filter((boundary) => boundary <= end).at(-1) ??
              end;
            const actualEnd = Math.max(1, Math.min(remaining.length, nextEnd));
            const nextCursor =
              textCursor.offset + actualEnd < source.text.length ? newRef("cursor") : null;
            if (nextCursor) {
              this.reserveSnapshotBytes(snapshot, snapshot.estimatedBytes + 128);
              snapshot.textCursors.set(nextCursor, {
                textRef: textCursor.textRef,
                offset: textCursor.offset + actualEnd,
                maxChars: effectiveMaxChars,
              });
            }
            const ref = this.putTextRef(
              snapshot,
              source.block,
              source.start + textCursor.offset,
              source.start + textCursor.offset + actualEnd,
            );
            const text = remaining.slice(0, actualEnd);
            return {
              ok: true,
              snapshotRef: snapshot.ref,
              documentId: snapshot.documentId,
              pageKey: snapshot.pageKey,
              ...(input.includeBlocks === false
                ? {}
                : {
                    blocks: [
                      {
                        id: source.block.id,
                        textRef: ref,
                        parentBlockId: source.block.parentBlockId,
                        kind: source.block.kind,
                        text,
                        order: source.block.order,
                      },
                    ],
                  }),
              text,
              nextCursor,
              returnedChars: actualEnd,
              totalChars: source.text.length,
              complete: nextCursor === null,
              coverage: {
                scope: snapshot.scope,
                loadedDomOnly: true,
                excludedKinds: ["script", "style", "editable", "password", "assistant_ui"],
                unsupportedKinds: ["iframe", "shadow_root", "canvas"],
                truncated: nextCursor !== null,
                maxChars: effectiveMaxChars,
              },
            };
          }
          const cursor = candidate.cursors.get(input.cursor);
          if (cursor !== undefined) {
            snapshot = this.assertSnapshot(candidate, ownerConvId, currentPageKey);
            this.assertAuthorizedResource(snapshot.ref, input.authorizedResourceRefs);
            startPosition = {
              blockIndex: cursor.blockIndex,
              charOffset: cursor.charOffset,
              part: cursor.part,
            };
            maxChars = input.maxChars ?? cursor.maxChars;
            break;
          }
        }
        if (!snapshot) throw contentError("stale_ref", "分页 cursor 已过期");
      } else if (input.snapshotRef) {
        snapshot = this.assertSnapshot(
          this.snapshots.get(input.snapshotRef),
          ownerConvId,
          currentPageKey,
        );
        this.assertAuthorizedResource(input.snapshotRef, input.authorizedResourceRefs);
      } else {
        if (input.authorizedResourceRefs !== undefined && input.authorizedResourceRefs.length > 0) {
          throw contentError("resource_scope_denied", "子代理不能在未授权资源范围外新建页面快照");
        }
        snapshot = this.createSnapshot(input, ownerConvId, currentPageKey);
      }
      const payload = this.readPageFrom(snapshot, startPosition, maxChars);
      if (!payload) throw contentError("stale_ref", "分页 cursor 已失效");
      const nextCursor = payload.nextPosition ? newRef("cursor") : null;
      if (nextCursor && payload.nextPosition) {
        this.reserveSnapshotBytes(snapshot, snapshot.estimatedBytes + 128);
        snapshot.cursors.set(nextCursor, { ...payload.nextPosition, maxChars });
      }
      const allText = snapshot.blocks.map((block) => block.text).join("\n\n");
      return {
        ok: true,
        snapshotRef: snapshot.ref,
        documentId: snapshot.documentId,
        pageKey: snapshot.pageKey,
        ...(input.includeBlocks === false ? {} : { blocks: payload.blocks }),
        text: payload.blocks.map((block) => block.text).join("\n\n"),
        nextCursor,
        returnedChars: payload.returnedChars,
        totalChars: allText.length,
        complete: nextCursor === null,
        coverage: {
          scope: snapshot.scope,
          loadedDomOnly: true,
          excludedKinds: ["script", "style", "editable", "password", "assistant_ui"],
          unsupportedKinds: ["iframe", "shadow_root", "canvas"],
          truncated: nextCursor !== null,
          maxChars,
        },
      };
    } catch (error) {
      const typed = error as Partial<ContentError>;
      return {
        ok: false,
        code: typed.code ?? "invalid_arguments",
        retryable: typed.code === "stale_ref" || typed.code === "text_ambiguous",
        recovery: typed.code === "stale_ref" ? "重新读取页面" : "修正参数或缩小范围",
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  resolve(input: {
    snapshotRef: string;
    queries: PageContentResolveQuery[];
    ownerConvId?: string | undefined;
    pageKey?: string | undefined;
    authorizedResourceRefs?: readonly string[] | undefined;
  }):
    | {
        ok: true;
        snapshotRef: string;
        documentId: string;
        pageKey: string;
        items: PageContentResolveItem[];
      }
    | { ok: false; code: string; retryable: boolean; recovery: string; error: string } {
    try {
      const currentPageKey = pageKey(input.pageKey ?? "", this.document.location.href);
      const snapshot = this.assertSnapshot(
        this.snapshots.get(input.snapshotRef),
        input.ownerConvId ?? "",
        currentPageKey,
      );
      this.assertAuthorizedResource(input.snapshotRef, input.authorizedResourceRefs);
      if (input.queries.length > 100)
        throw contentError("resource_limit", "resolve_text 一次最多 100 项");
      const items = input.queries.map((query) => this.resolveQuery(snapshot, query));
      return {
        ok: true,
        snapshotRef: snapshot.ref,
        documentId: snapshot.documentId,
        pageKey: snapshot.pageKey,
        items,
      };
    } catch (error) {
      const typed = error as Partial<ContentError>;
      return {
        ok: false,
        code: typed.code ?? "invalid_arguments",
        retryable: typed.code === "stale_ref",
        recovery: typed.code === "stale_ref" ? "重新读取页面" : "修正参数",
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  private assertAuthorizedResource(ref: string, refs: readonly string[] | undefined): void {
    if (refs !== undefined && !refs.includes(ref)) {
      throw contentError("resource_scope_denied", "子代理只能读取主 Agent 明确授权的页面资源");
    }
  }

  private createSnapshot(
    input: {
      scope?: PageContentScope | undefined;
      segment?: PageContentSegment | undefined;
      idx?: number | undefined;
      selector?: string | undefined;
    },
    ownerConvId: string,
    currentPageKey: string,
  ): Snapshot {
    const scope =
      input.scope ?? (input.selector !== undefined || input.idx !== undefined ? "element" : "main");
    let root: Element | null = this.document.body ?? this.document.documentElement;
    if (!root) throw contentError("text_not_found", "页面没有可读取正文");
    if (scope === "element") {
      const candidates =
        input.idx !== undefined
          ? [this.resolveElement(input.idx)]
          : [...this.document.querySelectorAll(input.selector ?? "")];
      if (candidates.length === 0) {
        throw contentError("text_not_found", "未找到匹配的元素");
      }
      if (candidates.length > 1) {
        throw contentError("text_ambiguous", "元素范围必须唯一");
      }
      root = candidates[0] ?? null;
    }
    let selectionRange: Range | undefined;
    if (scope === "selection") {
      const selection = this.document.getSelection();
      if (!selection || selection.rangeCount === 0 || selection.isCollapsed)
        throw contentError("selection_unavailable", "当前没有有效的页面选区");
      selectionRange = selection.getRangeAt(0).cloneRange();
      const rangeRoot = selectionRange.commonAncestorContainer;
      root =
        (rangeRoot.nodeType === Node.ELEMENT_NODE
          ? (rangeRoot as Element)
          : rangeRoot.parentElement) ?? root;
    } else if (scope === "main") {
      const candidates = [...this.document.querySelectorAll("article,main,[role='main']")].filter(
        (element) => !isExcluded(element) && normalizeText(element.textContent ?? ""),
      );
      if (candidates.length)
        root =
          candidates.sort(
            (a, b) => (b.textContent?.length ?? 0) - (a.textContent?.length ?? 0),
          )[0] ?? root;
    }
    if (!root) throw contentError("text_not_found", "页面没有可读取正文");
    const blocks = this.buildBlocks(
      root,
      input.segment ?? "paragraph",
      selectionRange,
      scope === "element",
    );
    const textLength = blocks.reduce((sum, block) => sum + block.text.length, 0);
    if (textLength > MAX_CHARS || textLength * 2 > MAX_BYTES)
      throw contentError("resource_limit", "页面临时资源超过容量限制");
    const snapshot: Snapshot = {
      ref: newRef("snapshot"),
      ownerConvId,
      documentId: this.documentId,
      pageKey: currentPageKey,
      root,
      scope,
      segment: input.segment ?? "paragraph",
      blocks,
      textRefs: new Map(),
      elementRefs: new Map(),
      cursors: new Map(),
      textCursors: new Map(),
      ...(selectionRange === undefined ? {} : { selectionRange }),
      createdAt: Date.now(),
      lastAccessAt: Date.now(),
      retainCount: 0,
      contentSignature: normalizeText(root.textContent ?? ""),
      estimatedBytes: 0,
    };
    for (const block of blocks) {
      const textRef = newRef("text");
      snapshot.textRefs.set(textRef, { block, start: 0, end: block.text.length, text: block.text });
    }
    snapshot.estimatedBytes = estimateSnapshotBytes(snapshot);
    if (
      snapshot.estimatedBytes > MAX_TOTAL_BYTES ||
      !this.makeSnapshotRoom(snapshot.estimatedBytes, 1)
    ) {
      throw contentError("resource_limit", "页面临时资源超过总容量限制");
    }
    this.snapshots.set(snapshot.ref, snapshot);
    this.snapshotBytes += snapshot.estimatedBytes;
    return snapshot;
  }

  private evictSnapshots(): void {
    this.makeSnapshotRoom(0, 0);
  }

  private makeSnapshotRoom(
    additionalBytes: number,
    additionalSnapshots: number,
    protectedRef?: string,
  ) {
    while (
      this.snapshotBytes + additionalBytes > MAX_TOTAL_BYTES ||
      this.snapshots.size + additionalSnapshots > this.maxSnapshots
    ) {
      const candidate = [...this.snapshots.values()]
        .filter((entry) => entry.ref !== protectedRef && entry.retainCount === 0)
        .sort((left, right) => left.lastAccessAt - right.lastAccessAt)[0];
      if (!candidate) return false;
      this.removeSnapshot(candidate.ref);
    }
    return true;
  }

  private removeSnapshot(ref: string): void {
    const snapshot = this.snapshots.get(ref);
    if (!snapshot) return;
    this.snapshots.delete(ref);
    this.snapshotBytes = Math.max(0, this.snapshotBytes - snapshot.estimatedBytes);
  }

  private reserveSnapshotBytes(snapshot: Snapshot, nextBytes: number): void {
    const additionalBytes = nextBytes - snapshot.estimatedBytes;
    if (additionalBytes > 0 && !this.makeSnapshotRoom(additionalBytes, 0, snapshot.ref)) {
      throw contentError("resource_limit", "页面临时资源超过总容量限制");
    }
    this.snapshotBytes += additionalBytes;
    snapshot.estimatedBytes = nextBytes;
  }

  private buildBlocks(
    root: Element,
    segment: PageContentSegment,
    range?: Range,
    allowContentEditable = false,
  ): Block[] {
    const groups = new Map<Element, Array<{ node: Text; text: string }>>();
    const excludedCache = new WeakMap<Element, boolean>();
    const walker = this.document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let nodeCount = 0;
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      nodeCount += 1;
      if (nodeCount > MAX_TEXT_NODES)
        throw contentError("resource_limit", "页面文本节点超过索引上限");
      const textNode = node as Text;
      const parent = textNode.parentElement;
      if (
        !parent ||
        !textNode.nodeValue?.trim() ||
        isExcluded(parent, excludedCache, allowContentEditable)
      )
        continue;
      let text = textNode.nodeValue ?? "";
      if (range) {
        if (!range.intersectsNode(textNode)) continue;
        const start = textNode === range.startContainer ? range.startOffset : 0;
        const end = textNode === range.endContainer ? range.endOffset : text.length;
        if (end <= start) continue;
        text = text.slice(start, end);
      }
      const element = blockFor(textNode, root);
      const items = groups.get(element) ?? [];
      items.push({ node: textNode, text });
      groups.set(element, items);
    }
    const result: Block[] = [];
    for (const [element, items] of groups) {
      const raw = items.map((item) => item.text).join("");
      const text = normalizeText(raw);
      if (!text) continue;
      const kind = BLOCK_TAGS.get(element.tagName) ?? "paragraph";
      const base: Block = {
        id: `block_${String(result.length + 1).padStart(4, "0")}`,
        kind,
        element,
        text,
        nodes: [],
        order: result.length,
        parentBlockId: null,
      };
      if (segment !== "sentence") {
        result.push(base);
        continue;
      }
      for (const [index, part] of sentenceParts(text).entries())
        result.push({
          ...base,
          id: `${base.id}_sentence_${index + 1}`,
          text: text.slice(part.start, part.end),
          order: result.length,
          parentBlockId: base.id,
        });
    }
    return result;
  }

  private readPageFrom(
    snapshot: Snapshot,
    start: { blockIndex: number; charOffset: number; part: number },
    maxChars: number,
  ):
    | {
        blocks: PageContentBlock[];
        returnedChars: number;
        nextPosition: { blockIndex: number; charOffset: number; part: number } | null;
      }
    | undefined {
    if (snapshot.blocks.length === 0) {
      return start.blockIndex === 0 && start.charOffset === 0
        ? { blocks: [], returnedChars: 0, nextPosition: null }
        : undefined;
    }
    if (start.blockIndex < 0 || start.blockIndex >= snapshot.blocks.length) return undefined;

    const sliceBlock = (block: Block, offset: number, part: number) => {
      const boundaries = graphemeBoundaries(block.text);
      let end = Math.min(block.text.length, offset + maxChars);
      while (end > offset && !boundaries.has(end)) end -= 1;
      if (end <= offset) end = Math.min(block.text.length, offset + maxChars);
      const ref = this.putTextRef(snapshot, block, offset, end);
      const remainingParts =
        end < block.text.length ? Math.ceil((block.text.length - end) / maxChars) : 0;
      return {
        block: {
          id: `${block.id}_part_${part}`,
          textRef: ref,
          parentBlockId: block.id,
          kind: block.kind,
          text: block.text.slice(offset, end),
          order: block.order,
          continuation: {
            parentBlockId: block.id,
            part,
            totalParts: part + remainingParts,
          },
        } satisfies PageContentBlock,
        end,
      };
    };

    let index = start.blockIndex;
    let charOffset = start.charOffset;
    if (charOffset > 0) {
      const block = snapshot.blocks[index];
      if (!block) return undefined;
      if (charOffset < block.text.length) {
        const sliced = sliceBlock(block, charOffset, start.part);
        const nextPosition =
          sliced.end < block.text.length
            ? { blockIndex: index, charOffset: sliced.end, part: start.part + 1 }
            : index + 1 < snapshot.blocks.length
              ? { blockIndex: index + 1, charOffset: 0, part: 1 }
              : null;
        return {
          blocks: [sliced.block],
          returnedChars: sliced.end - charOffset,
          nextPosition,
        };
      }
      index += 1;
      charOffset = 0;
      if (index >= snapshot.blocks.length) return undefined;
    }

    const current: PageContentBlock[] = [];
    let chars = 0;
    while (index < snapshot.blocks.length) {
      const block = snapshot.blocks[index];
      if (!block) break;
      if (block.text.length <= maxChars) {
        if (current.length > 0 && chars + block.text.length > maxChars) {
          return {
            blocks: current,
            returnedChars: chars,
            nextPosition: { blockIndex: index, charOffset: 0, part: 1 },
          };
        }
        const textRef =
          [...snapshot.textRefs.entries()].find(
            ([, value]) =>
              value.block === block && value.start === 0 && value.end === block.text.length,
          )?.[0] ?? this.putTextRef(snapshot, block, 0, block.text.length);
        current.push({
          id: block.id,
          textRef,
          parentBlockId: block.parentBlockId,
          kind: block.kind,
          text: block.text,
          order: block.order,
        });
        chars += block.text.length;
        index += 1;
        continue;
      }
      if (current.length > 0) {
        return {
          blocks: current,
          returnedChars: chars,
          nextPosition: { blockIndex: index, charOffset: 0, part: 1 },
        };
      }
      const sliced = sliceBlock(block, 0, 1);
      const nextPosition =
        sliced.end < block.text.length
          ? { blockIndex: index, charOffset: sliced.end, part: 2 }
          : index + 1 < snapshot.blocks.length
            ? { blockIndex: index + 1, charOffset: 0, part: 1 }
            : null;
      return {
        blocks: [sliced.block],
        returnedChars: sliced.end,
        nextPosition,
      };
    }
    return { blocks: current, returnedChars: chars, nextPosition: null };
  }

  private assertSnapshot(
    snapshot: Snapshot | undefined,
    ownerConvId: string,
    currentPageKey: string,
  ): Snapshot {
    const currentTime = Date.now();
    if (!snapshot) throw contentError("stale_ref", "页面快照已过期");
    if (snapshot.retainCount === 0 && currentTime - snapshot.lastAccessAt > TTL_MS) {
      this.removeSnapshot(snapshot.ref);
      throw contentError("stale_ref", "页面快照已过期");
    }
    if (snapshot.ownerConvId !== ownerConvId)
      throw contentError("owner_mismatch", "页面快照不属于当前会话");
    if (snapshot.documentId !== this.documentId || snapshot.pageKey !== currentPageKey)
      throw contentError("stale_ref", "页面文档或地址已变化");
    if (!snapshot.root.isConnected) throw contentError("stale_ref", "页面正文结构已替换");
    const currentText = normalizeText(snapshot.root.textContent ?? "");
    if (currentText !== snapshot.contentSignature) {
      try {
        this.refreshSnapshot(snapshot);
        this.reserveSnapshotBytes(snapshot, estimateSnapshotBytes(snapshot, currentText));
        snapshot.contentSignature = currentText;
      } catch (error) {
        this.removeSnapshot(snapshot.ref);
        throw error;
      }
    }
    snapshot.lastAccessAt = currentTime;
    return snapshot;
  }

  private refreshSnapshot(snapshot: Snapshot): void {
    const refreshed = this.buildBlocks(snapshot.root, snapshot.segment, snapshot.selectionRange);
    const previousBlocks = [...snapshot.blocks];
    const matched = new Map<Block, Block>();
    const used = new Set<Block>();
    for (const previous of previousBlocks) {
      const isCompatible = (candidate: Block) => {
        if (used.has(candidate) || candidate.kind !== previous.kind) return false;
        if (candidate.element === previous.element)
          return (
            candidate.text === previous.text ||
            candidate.text.includes(previous.text) ||
            previous.text.includes(candidate.text)
          );
        return candidate.text.includes(previous.text) || previous.text.includes(candidate.text);
      };
      const sameElement = refreshed.filter(
        (candidate) => candidate.element === previous.element && isCompatible(candidate),
      );
      const candidates =
        sameElement.length > 0
          ? sameElement
          : refreshed.filter((candidate) => isCompatible(candidate));
      const ordered = candidates.filter((candidate) => candidate.order === previous.order);
      const matches = ordered.length === 1 ? ordered : candidates;
      if (matches.length !== 1) {
        const hasReferences = [...snapshot.textRefs.values()].some(
          (reference) => reference.block === previous,
        );
        if (hasReferences || matches.length > 1) {
          throw contentError(
            matches.length > 1 ? "text_ambiguous" : "stale_ref",
            matches.length > 1 ? "页面正文变化后引用无法唯一重定位" : "页面正文结构已替换",
          );
        }
        continue;
      }
      const current = matches[0];
      if (!current) continue;
      matched.set(previous, current);
      used.add(current);
    }
    const blockByCurrent = new Map<Block, Block>();
    const refreshedBlocks = refreshed.map((current) => {
      const previous = [...matched.entries()].find(([, candidate]) => candidate === current)?.[0];
      if (!previous) {
        blockByCurrent.set(current, current);
        return current;
      }
      Object.assign(previous, current);
      blockByCurrent.set(current, previous);
      return previous;
    });
    snapshot.blocks = refreshedBlocks;
    const blocksByPrevious = matched;
    for (const value of snapshot.textRefs.values()) {
      const current = blocksByPrevious.get(value.block);
      if (!current) {
        throw contentError("stale_ref", "页面正文变化后引用已无法重定位");
      }
      const oldText = value.text;
      const expectedStart = Math.min(value.start, current.text.length);
      const unchanged = current.text.slice(value.start, value.end) === oldText;
      const positions: number[] = [];
      if (oldText.length > 0) {
        let from = 0;
        while (true) {
          const index = current.text.indexOf(oldText, from);
          if (index < 0) break;
          positions.push(index);
          from = index + 1;
        }
      }
      const start = unchanged
        ? value.start
        : positions.length === 1
          ? (positions[0] ?? 0)
          : positions.includes(expectedStart)
            ? expectedStart
            : -1;
      if (start < 0) {
        throw contentError("stale_ref", "页面正文变化后引用已无法重定位");
      }
      value.block = blockByCurrent.get(current) ?? current;
      value.start = start;
      value.end = start + oldText.length;
      value.text = value.block.text.slice(value.start, value.end);
    }
    for (const value of snapshot.elementRefs.values()) {
      if (!value.element.isConnected || !snapshot.root.contains(value.element))
        throw contentError("stale_ref", "页面元素引用已失效");
      else value.text = value.element.textContent ?? "";
    }
  }

  private resolveQuery(snapshot: Snapshot, query: PageContentResolveQuery): PageContentResolveItem {
    try {
      if (query.quote) {
        const candidates: Array<{ block: Block; start: number }> = [];
        const within =
          query.quote.withinTextRef === undefined
            ? undefined
            : snapshot.textRefs.get(query.quote.withinTextRef);
        if (query.quote.withinTextRef !== undefined && !within) {
          return {
            id: query.id,
            status: "stale",
            code: "stale_ref",
            error: "withinTextRef 已失效",
          };
        }
        for (const block of within ? [within.block] : snapshot.blocks) {
          const rangeStart = within?.start ?? 0;
          const rangeEnd = within?.end ?? block.text.length;
          const searchText = block.text.slice(rangeStart, rangeEnd);
          let start = 0;
          while (true) {
            const index = searchText.indexOf(query.quote.exact, start);
            if (index < 0) break;
            const absolute = rangeStart + index;
            const prefix = query.quote.prefix
              ? block.text.slice(Math.max(0, absolute - query.quote.prefix.length), absolute)
              : "";
            const suffix = query.quote.suffix
              ? block.text.slice(
                  absolute + query.quote.exact.length,
                  absolute + query.quote.exact.length + query.quote.suffix.length,
                )
              : "";
            if (
              (!query.quote.prefix || prefix === query.quote.prefix) &&
              (!query.quote.suffix || suffix === query.quote.suffix)
            )
              candidates.push({ block, start: absolute });
            start = index + 1;
          }
        }
        if (candidates.length !== 1)
          return {
            id: query.id,
            status: candidates.length ? "ambiguous" : "not_found",
            code: candidates.length ? "text_ambiguous" : "text_not_found",
            error: candidates.length ? "exact 在当前范围内不唯一" : "找不到 exact 原文",
            matchCount: candidates.length,
          };
        const candidate = candidates[0];
        if (!candidate)
          return {
            id: query.id,
            status: "not_found",
            code: "text_not_found",
            error: "找不到 exact 原文",
            matchCount: 0,
          };
        const ref = this.putTextRef(
          snapshot,
          candidate.block,
          candidate.start,
          candidate.start + query.quote.exact.length,
        );
        return {
          id: query.id,
          status: "resolved",
          textRef: ref,
          text: query.quote.exact,
          matchCount: 1,
          anchor: {
            exact: query.quote.exact,
            prefix: query.quote.prefix ?? "",
            suffix: query.quote.suffix ?? "",
          },
          evidence: {
            blockId: candidate.block.id,
            startOffset: candidate.start,
            endOffset: candidate.start + query.quote.exact.length,
          },
        };
      }
      if (query.slice) {
        const meta = snapshot.textRefs.get(query.slice.textRef);
        if (
          !meta ||
          query.slice.start < 0 ||
          query.slice.end > meta.text.length ||
          query.slice.end <= query.slice.start
        )
          return { id: query.id, status: "stale", code: "stale_ref", error: "slice 引用已失效" };
        const boundaries = graphemeBoundaries(meta.text);
        if (!boundaries.has(query.slice.start) || !boundaries.has(query.slice.end))
          return {
            id: query.id,
            status: "not_found",
            code: "invalid_arguments",
            error: "slice 必须落在 grapheme 边界",
          };
        const ref = this.putTextRef(
          snapshot,
          meta.block,
          meta.start + query.slice.start,
          meta.start + query.slice.end,
        );
        return {
          id: query.id,
          status: "resolved",
          textRef: ref,
          text: meta.text.slice(query.slice.start, query.slice.end),
          matchCount: 1,
          evidence: {
            blockId: meta.block.id,
            startOffset: query.slice.start,
            endOffset: query.slice.end,
          },
        };
      }
      if (query.merge) {
        const metas = query.merge.textRefs.map((ref) => snapshot.textRefs.get(ref));
        if (
          metas.some((meta) => !meta) ||
          metas.some(
            (meta, index) =>
              index > 0 &&
              (meta?.block !== metas[index - 1]?.block || meta?.start !== metas[index - 1]?.end),
          )
        )
          return {
            id: query.id,
            status: "not_found",
            code: "text_structure_unstable",
            error: "只能合并同一快照内真实相邻引用",
          };
        const first = metas[0] as NonNullable<(typeof metas)[number]>;
        const last = metas.at(-1) as NonNullable<(typeof metas)[number]>;
        const ref = this.putTextRef(snapshot, first.block, first.start, last.end);
        return {
          id: query.id,
          status: "resolved",
          textRef: ref,
          text: metas.map((meta) => meta?.text ?? "").join(""),
          matchCount: 1,
        };
      }
      if (query.element) {
        const candidates =
          query.element.idx !== undefined
            ? [this.resolveElement(query.element.idx)]
            : [...this.document.querySelectorAll(query.element.selector ?? "")];
        const candidate = candidates[0];
        if (candidates.length !== 1 || !candidate || !snapshot.root.contains(candidate))
          return {
            id: query.id,
            status: candidates.length > 1 ? "ambiguous" : "not_found",
            code: candidates.length > 1 ? "page_scope_ambiguous" : "text_not_found",
            error: "元素范围必须唯一且位于快照内",
            matchCount: candidates.length,
          };
        const elementRef = newRef("element");
        const text = candidate.textContent ?? "";
        this.reserveSnapshotBytes(snapshot, snapshot.estimatedBytes + 128 + text.length * 2);
        snapshot.elementRefs.set(elementRef, {
          element: candidate,
          text,
        });
        return {
          id: query.id,
          status: "resolved",
          elementRef,
          text: normalizeText(candidate.textContent ?? ""),
          matchCount: 1,
          evidence: { selector: query.element.selector, idx: query.element.idx },
        };
      }
    } catch (error) {
      return {
        id: query.id,
        status: "not_found",
        code: "invalid_arguments",
        error: error instanceof Error ? error.message : String(error),
      };
    }
    return { id: query.id, status: "not_found", code: "invalid_arguments", error: "query 无效" };
  }

  private putTextRef(snapshot: Snapshot, block: Block, start: number, end: number): string {
    const text = block.text.slice(start, end);
    for (const [ref, value] of snapshot.textRefs) {
      if (value.block === block && value.start === start && value.end === end) return ref;
    }
    const ref = newRef("text");
    this.reserveSnapshotBytes(snapshot, snapshot.estimatedBytes + 128 + text.length * 2);
    snapshot.textRefs.set(ref, { block, start, end, text });
    return ref;
  }
}
