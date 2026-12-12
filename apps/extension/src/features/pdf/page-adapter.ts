import { domainError, type PageTarget } from "@duoflow/contracts";

import type { PageCommandSender } from "../agent/page-tools";
import type { PageCommand } from "../page-control/types";
import type { ExtractedPdfDocument } from "./extractor";
import { extractPdfInitialPage, isPdfViewerUrl, resolvePdfFetchUrl } from "./url";

export interface PdfDocumentLoader {
  load(
    url: string,
    options?: { tabTitle?: string; signal?: AbortSignal },
  ): Promise<ExtractedPdfDocument>;
}

const DEFAULT_MAX_CHARS = 12_000;
const SNAPSHOT_PREVIEW_CHARS = 3_000;
const PDF_CACHE_TTL_MS = 10 * 60 * 1000;
const PDF_CACHE_MAX_ENTRIES = 6;

interface PdfCacheEntry {
  readonly document: ExtractedPdfDocument;
  readonly cachedAt: number;
}

export function createCachedPdfLoader(
  loadDocument: (
    url: string,
    options?: { tabTitle?: string; signal?: AbortSignal },
  ) => Promise<ExtractedPdfDocument>,
): PdfDocumentLoader {
  const cache = new Map<string, PdfCacheEntry>();
  const inflight = new Map<string, Promise<ExtractedPdfDocument>>();

  return {
    async load(url, options) {
      const key = resolvePdfFetchUrl(url) ?? url;
      const now = Date.now();
      const cached = cache.get(key);
      if (cached && now - cached.cachedAt < PDF_CACHE_TTL_MS) {
        // Refresh LRU order
        cache.delete(key);
        cache.set(key, cached);
        return cached.document;
      }
      const existing = inflight.get(key);
      if (existing) return existing;

      const task = loadDocument(url, options)
        .then((document) => {
          cache.delete(key);
          cache.set(key, { document, cachedAt: Date.now() });
          while (cache.size > PDF_CACHE_MAX_ENTRIES) {
            const oldestKey = cache.keys().next().value;
            if (oldestKey !== undefined) cache.delete(oldestKey);
            else break;
          }
          return document;
        })
        .finally(() => {
          inflight.delete(key);
        });
      inflight.set(key, task);
      return task;
    },
  };
}

function parsePdfCursor(cursor: string | undefined): { pageIndex: number; charOffset: number } {
  if (!cursor) return { pageIndex: 0, charOffset: 0 };
  const match = cursor.match(/^pdf:p(\d+):o(\d+)$/u);
  if (!match?.[1] || !match[2]) return { pageIndex: 0, charOffset: 0 };
  const pageIndex = Math.max(0, Number.parseInt(match[1], 10) - 1);
  const charOffset = Math.max(0, Number.parseInt(match[2], 10));
  return { pageIndex, charOffset };
}

function formatPdfCursor(pageNumber: number, charOffset: number): string {
  return `pdf:p${pageNumber}:o${charOffset}`;
}

function parsePageTextRef(textRef: string | undefined): number | undefined {
  if (!textRef) return undefined;
  const match = textRef.match(/^pdf:page:(\d+)$/u);
  if (!match?.[1]) return undefined;
  const page = Number.parseInt(match[1], 10);
  return Number.isSafeInteger(page) && page >= 1 ? page : undefined;
}

function buildSnapshotPayload(
  doc: ExtractedPdfDocument,
  targetUrl: string,
  documentId: string,
): Record<string, unknown> {
  const requestedPage = extractPdfInitialPage(targetUrl) ?? 1;
  const currentPage = Math.min(Math.max(1, requestedPage), Math.max(1, doc.extractedPages));
  const currentPageObj = doc.pages[currentPage - 1];
  const preview = currentPageObj
    ? `[第 ${currentPageObj.pageNumber} 页]\n${currentPageObj.text.slice(0, SNAPSHOT_PREVIEW_CHARS)}`
    : "";
  const scannedHint =
    doc.totalChars === 0 && doc.totalPages > 0
      ? "注意：该 PDF 未提取到可选中文本（可能是扫描图片版 PDF），请使用 take_screenshot 查看页面内容。"
      : undefined;

  return {
    ok: true,
    kind: "pdf",
    url: targetUrl,
    title: doc.title,
    ...(doc.author ? { author: doc.author } : {}),
    ...(doc.subject ? { subject: doc.subject } : {}),
    totalPages: doc.totalPages,
    extractedPages: doc.extractedPages,
    truncatedPages: doc.truncatedPages,
    currentPage,
    totalChars: doc.totalChars,
    snapshotRef: `pdf:${documentId}`,
    ...(doc.outline.length > 0 ? { outline: doc.outline } : {}),
    preview,
    controls: [],
    note:
      scannedHint ??
      "当前页面为 Chrome 内置 PDF 文档，已启用原生 PDF 文本读取。请使用 get_page_text（支持 cursor 分页或 textRef='pdf:page:N' 按页读取全文），如需查看图表/公式/排版可调用 take_screenshot；页面 DOM 点击与输入工具不适用于 PDF 阅读器。",
  };
}

function buildGetPageTextPayload(
  doc: ExtractedPdfDocument,
  targetUrl: string,
  documentId: string,
  command: Extract<PageCommand, { type: "getPageText" }>,
): Record<string, unknown> {
  const maxChars = Math.min(32_000, Math.max(200, command.maxChars ?? DEFAULT_MAX_CHARS));
  const includeBlocks = command.includeBlocks === true;
  const snapshotRef = `pdf:${documentId}`;

  if (doc.totalPages === 0 || doc.pages.length === 0) {
    return {
      ok: true,
      kind: "pdf",
      url: targetUrl,
      title: doc.title,
      totalPages: doc.totalPages,
      text: "",
      totalChars: 0,
      hasMore: false,
      snapshotRef,
      ...(includeBlocks ? { blocks: [] } : {}),
      note: "PDF 文档无页面文本内容；若为扫描版请调用 take_screenshot。",
    };
  }

  // Direct single-page read via textRef="pdf:page:N"
  const directPage = parsePageTextRef(command.textRef);
  if (directPage !== undefined) {
    const pageObj = doc.pages[directPage - 1];
    if (!pageObj) {
      throw domainError("NOT_FOUND", `PDF 第 ${directPage} 页不存在（共 ${doc.totalPages} 页）`);
    }
    const text = `[第 ${pageObj.pageNumber} 页]\n${pageObj.text.slice(0, maxChars)}`;
    return {
      ok: true,
      kind: "pdf",
      url: targetUrl,
      title: doc.title,
      totalPages: doc.totalPages,
      pageRange: [pageObj.pageNumber, pageObj.pageNumber],
      text,
      totalChars: doc.totalChars,
      truncated: pageObj.text.length > maxChars,
      hasMore: pageObj.text.length > maxChars,
      ...(pageObj.text.length > maxChars
        ? { nextCursor: formatPdfCursor(pageObj.pageNumber, maxChars) }
        : {}),
      snapshotRef,
      ...(includeBlocks
        ? {
            blocks: [
              {
                textRef: `pdf:page:${pageObj.pageNumber}`,
                page: pageObj.pageNumber,
                text,
              },
            ],
          }
        : {}),
    };
  }

  const start = parsePdfCursor(command.cursor);
  const parts: string[] = [];
  const blocks: Array<{ textRef: string; page: number; text: string }> = [];
  let remaining = maxChars;
  let pageIndex = start.pageIndex;
  let charOffset = start.charOffset;
  let firstPage: number | undefined;
  let lastPage: number | undefined;
  let nextCursor: string | undefined;

  while (pageIndex < doc.pages.length && remaining > 0) {
    const pageObj = doc.pages[pageIndex];
    if (!pageObj) break;
    const header =
      charOffset === 0
        ? `[第 ${pageObj.pageNumber} 页]\n`
        : `[第 ${pageObj.pageNumber} 页（续）]\n`;
    const body = pageObj.text.slice(charOffset);
    const chunkBudget = Math.max(0, remaining - header.length);
    if (chunkBudget === 0 && parts.length > 0) {
      nextCursor = formatPdfCursor(pageObj.pageNumber, charOffset);
      break;
    }
    const effectiveBudget = Math.max(1, chunkBudget);
    const slice = body.slice(0, effectiveBudget);
    const formatted = `${header}${slice}`;
    parts.push(formatted);
    if (includeBlocks) {
      blocks.push({
        textRef: `pdf:page:${pageObj.pageNumber}`,
        page: pageObj.pageNumber,
        text: formatted,
      });
    }
    firstPage ??= pageObj.pageNumber;
    lastPage = pageObj.pageNumber;
    remaining -= formatted.length + 2;

    if (charOffset + slice.length < pageObj.text.length) {
      nextCursor = formatPdfCursor(pageObj.pageNumber, charOffset + slice.length);
      break;
    }
    pageIndex += 1;
    charOffset = 0;
  }

  if (nextCursor === undefined && pageIndex < doc.pages.length) {
    const nextPageObj = doc.pages[pageIndex];
    if (nextPageObj) nextCursor = formatPdfCursor(nextPageObj.pageNumber, 0);
  }

  const text = parts.join("\n\n");
  return {
    ok: true,
    kind: "pdf",
    url: targetUrl,
    title: doc.title,
    totalPages: doc.totalPages,
    extractedPages: doc.extractedPages,
    ...(firstPage !== undefined && lastPage !== undefined
      ? { pageRange: [firstPage, lastPage] }
      : {}),
    text,
    totalChars: doc.totalChars,
    truncated: nextCursor !== undefined || doc.truncatedPages,
    hasMore: nextCursor !== undefined,
    ...(nextCursor === undefined ? {} : { nextCursor }),
    snapshotRef,
    ...(includeBlocks ? { blocks } : {}),
    ...(doc.totalChars === 0 && doc.totalPages > 0
      ? {
          note: "该 PDF 未提取到可选中文本（可能是扫描版），建议调用 take_screenshot 查看页面内容。",
        }
      : {}),
  };
}

function searchPdfText(
  doc: ExtractedPdfDocument,
  needleRaw: string,
  withinPageNumber?: number,
): Array<{ page: number; textRef: string; excerpt: string; charOffset: number }> {
  const query = needleRaw.trim();
  if (!query) return [];
  const needle = query.toLowerCase();
  const matches: Array<{ page: number; textRef: string; excerpt: string; charOffset: number }> = [];
  for (const pageObj of doc.pages) {
    if (withinPageNumber !== undefined && pageObj.pageNumber !== withinPageNumber) continue;
    const idx = pageObj.text.toLowerCase().indexOf(needle);
    if (idx === -1) continue;
    const start = Math.max(0, idx - 80);
    const end = Math.min(pageObj.text.length, idx + query.length + 120);
    matches.push({
      page: pageObj.pageNumber,
      textRef: `pdf:page:${pageObj.pageNumber}`,
      excerpt: pageObj.text.slice(start, end),
      charOffset: idx,
    });
    if (matches.length >= 20) break;
  }
  return matches;
}

function buildResolveTextPayload(
  doc: ExtractedPdfDocument,
  targetUrl: string,
  documentId: string,
  command: Extract<PageCommand, { type: "resolveText" }>,
): Record<string, unknown> {
  const results = command.queries.map((item) => {
    if (item.quote?.exact) {
      const withinPage = parsePageTextRef(item.quote.withinTextRef);
      const matches = searchPdfText(doc, item.quote.exact, withinPage);
      const first = matches[0];
      if (!first) {
        return { id: item.id, ok: false, error: "PDF 中未找到匹配文本" };
      }
      return {
        id: item.id,
        ok: true,
        textRef: first.textRef,
        page: first.page,
        text: first.excerpt,
        matchCount: matches.length,
        matches,
      };
    }
    if (item.slice?.textRef) {
      const pageNum = parsePageTextRef(item.slice.textRef);
      const pageObj = pageNum !== undefined ? doc.pages[pageNum - 1] : undefined;
      if (!pageObj) {
        return { id: item.id, ok: false, error: `无效的 PDF textRef: ${item.slice.textRef}` };
      }
      const start = Math.max(0, item.slice.start ?? 0);
      const end =
        item.slice.end !== undefined ? Math.max(start, item.slice.end) : pageObj.text.length;
      return {
        id: item.id,
        ok: true,
        textRef: item.slice.textRef,
        page: pageObj.pageNumber,
        text: pageObj.text.slice(start, end),
      };
    }
    return {
      id: item.id,
      ok: false,
      error: "PDF 仅支持 quote 或 slice(textRef='pdf:page:N') 解析查询",
    };
  });
  return {
    ok: true,
    kind: "pdf",
    url: targetUrl,
    title: doc.title,
    totalPages: doc.totalPages,
    snapshotRef: `pdf:${documentId}`,
    results,
  };
}

function buildResolveTextQuotePayload(
  doc: ExtractedPdfDocument,
  targetUrl: string,
  documentId: string,
  command: Extract<PageCommand, { type: "resolveTextQuote" }>,
): Record<string, unknown> {
  const matches = searchPdfText(doc, command.text);
  return {
    ok: matches.length > 0,
    kind: "pdf",
    url: targetUrl,
    title: doc.title,
    totalPages: doc.totalPages,
    snapshotRef: `pdf:${documentId}`,
    matchCount: matches.length,
    matches,
  };
}

export function createPdfAwarePageCommandSender(
  baseSender: PageCommandSender,
  pdfLoader: PdfDocumentLoader,
  isDynamicPdfDocument?: (documentId: string) => boolean,
): PageCommandSender {
  return async (target: PageTarget, command: PageCommand, signal?: AbortSignal) => {
    const targetUrl = target.url;
    const documentId = target.documentId ?? `tab-${target.tabId}`;
    const isPdf =
      isPdfViewerUrl(targetUrl) ||
      Boolean(target.documentId !== undefined && isDynamicPdfDocument?.(target.documentId));
    if (!isPdf || !targetUrl) {
      return baseSender(target, command, signal);
    }

    if (command.type === "snapshot") {
      const doc = await pdfLoader.load(targetUrl, { ...(signal ? { signal } : {}) });
      return buildSnapshotPayload(doc, targetUrl, documentId);
    }
    if (command.type === "getPageText") {
      const doc = await pdfLoader.load(targetUrl, { ...(signal ? { signal } : {}) });
      return buildGetPageTextPayload(doc, targetUrl, documentId, command);
    }
    if (command.type === "resolveText") {
      const doc = await pdfLoader.load(targetUrl, { ...(signal ? { signal } : {}) });
      return buildResolveTextPayload(doc, targetUrl, documentId, command);
    }
    if (command.type === "resolveTextQuote") {
      const doc = await pdfLoader.load(targetUrl, { ...(signal ? { signal } : {}) });
      return buildResolveTextQuotePayload(doc, targetUrl, documentId, command);
    }
    if (command.type === "getPageHtml") {
      return {
        ok: false,
        kind: "pdf",
        url: targetUrl,
        error:
          "当前页面是 Chrome 内置 PDF 文档，没有可读取的 HTML DOM；请改用 get_page_text 读取 PDF 正文，或调用 take_screenshot 查看视觉内容。",
      };
    }

    throw domainError(
      "INVALID_MESSAGE",
      "当前页面是 Chrome 内置 PDF 阅读器，不支持 DOM 交互或脚本注入；请使用 get_page_text 读取全文、take_screenshot 查看图像/公式，或使用 navigate 跳转到 #page=页码。",
    );
  };
}
