import { domainError } from "@duoflow/contracts";

import { layoutPage } from "./layout";
import { pdfDocumentTitle, resolvePdfFetchUrl } from "./url";

export const DEFAULT_MAX_PDF_BYTES = 30 * 1024 * 1024;
export const DEFAULT_MAX_PDF_PAGES = 200;
export const DEFAULT_PDF_FETCH_TIMEOUT_MS = 30_000;
export const DEFAULT_PDF_RENDER_MAX_WIDTH = 1440;
export const MIN_PDF_RENDER_MAX_WIDTH = 400;
export const MAX_PDF_RENDER_MAX_WIDTH = 2400;
const MAX_PDF_RENDER_PIXELS = 6_000_000;
const DEFAULT_PDF_RENDER_JPEG_QUALITY = 0.88;

export interface RenderedPdfPageImage {
  readonly pageNumber: number;
  readonly totalPages: number;
  readonly width: number;
  readonly height: number;
  readonly mimeType: "image/jpeg" | "image/png";
  readonly dataUrl: string;
}

export interface PdfRenderCanvasLike {
  width: number;
  height: number;
  getContext(contextId: "2d"): CanvasRenderingContext2D | null;
  toDataURL(type?: string, quality?: number): string;
}

export interface ExtractedPdfPage {
  readonly pageNumber: number;
  readonly text: string;
}

export interface ExtractedPdfOutlineItem {
  readonly title: string;
  readonly pageNumber?: number;
}

export interface ExtractedPdfDocument {
  readonly url: string;
  readonly title: string;
  readonly author?: string;
  readonly subject?: string;
  readonly totalPages: number;
  readonly extractedPages: number;
  readonly truncatedPages: boolean;
  readonly outline: readonly ExtractedPdfOutlineItem[];
  readonly pages: readonly ExtractedPdfPage[];
  readonly totalChars: number;
  readonly fetchedAt: number;
}

interface PdfJsTextItem {
  str?: string;
  hasEOL?: boolean;
}

interface PdfJsDocumentProxy {
  numPages: number;
  getMetadata(): Promise<{ info?: Record<string, unknown> } | null>;
  getOutline(): Promise<Array<{ title?: string; dest?: unknown; items?: unknown[] }> | null>;
  getDestination(dest: string): Promise<unknown[] | null>;
  getPageIndex(ref: unknown): Promise<number>;
  getPage(pageNumber: number): Promise<{
    getTextContent(): Promise<{ items: unknown[] }>;
    getViewport(params: { scale: number }): { width: number; height: number };
    render(params: {
      canvas: unknown;
      canvasContext: CanvasRenderingContext2D;
      viewport: { width: number; height: number };
      background?: string;
    }): { promise: Promise<void>; cancel?: () => void };
    cleanup?: () => void;
  }>;
}

interface PdfJsLoadingTask {
  promise: Promise<PdfJsDocumentProxy>;
  destroy(): Promise<void>;
}

interface PdfJsModule {
  getDocument(params: Record<string, unknown>): PdfJsLoadingTask;
}

let pdfJsLoaderPromise: Promise<PdfJsModule> | undefined;

async function loadPdfJs(): Promise<PdfJsModule> {
  if (!pdfJsLoaderPromise) {
    pdfJsLoaderPromise = (async () => {
      // Pre-load the worker module onto globalThis.pdfjsWorker so PDF.js runs cleanly
      // under Chrome MV3 strict CSP (`script-src 'self'`, `isEvalSupported: false`)
      // without needing external worker URLs or blob: scripts.
      const globalTarget = globalThis as Record<string, unknown>;
      if (!globalTarget.pdfjsWorker) {
        const workerModule = await import("pdfjs-dist/legacy/build/pdf.worker.min.mjs");
        globalTarget.pdfjsWorker = workerModule;
      }
      const pdfjs = (await import("pdfjs-dist/legacy/build/pdf.min.mjs")) as unknown as PdfJsModule;
      return pdfjs;
    })().catch((error) => {
      pdfJsLoaderPromise = undefined;
      throw error;
    });
  }
  return pdfJsLoaderPromise;
}

function normalizePageText(items: readonly unknown[]): string {
  const parts: string[] = [];
  for (const rawItem of items) {
    if (!rawItem || typeof rawItem !== "object") continue;
    const item = rawItem as PdfJsTextItem;
    if (typeof item.str !== "string") continue;
    const piece = item.str;
    if (piece.length > 0) {
      parts.push(piece);
    }
    if (item.hasEOL) {
      parts.push("\n");
    } else if (piece.length > 0 && !/\s$/u.test(piece)) {
      parts.push(" ");
    }
  }
  return parts
    .join("")
    .replaceAll("\0", "")
    .replace(/[ \t]+\n/gu, "\n")
    .replace(/\n{3,}/gu, "\n\n")
    .replace(/[ \t]{2,}/gu, " ")
    .trim();
}

function readMetaString(
  info: Record<string, unknown> | undefined,
  key: string,
): string | undefined {
  const raw = info?.[key];
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed.slice(0, 300) : undefined;
}

async function resolveOutlinePage(
  doc: PdfJsDocumentProxy,
  dest: unknown,
): Promise<number | undefined> {
  try {
    const resolved = typeof dest === "string" ? await doc.getDestination(dest) : dest;
    if (!Array.isArray(resolved) || resolved.length === 0) return undefined;
    const first = resolved[0];
    if (typeof first === "number" && Number.isInteger(first) && first >= 0) {
      return first + 1;
    }
    if (first && typeof first === "object") {
      const index = await doc.getPageIndex(first);
      if (Number.isInteger(index) && index >= 0) return index + 1;
    }
  } catch {
    // Some PDFs carry malformed outline destinations; keep title without page number.
  }
  return undefined;
}

async function extractOutline(
  doc: PdfJsDocumentProxy,
  maxItems = 60,
): Promise<ExtractedPdfOutlineItem[]> {
  let rawOutline: Array<{ title?: string; dest?: unknown; items?: unknown[] }> | null = null;
  try {
    rawOutline = await doc.getOutline();
  } catch {
    return [];
  }
  if (!Array.isArray(rawOutline) || rawOutline.length === 0) return [];
  const flattened: ExtractedPdfOutlineItem[] = [];
  const visit = async (nodes: readonly unknown[], depth: number): Promise<void> => {
    for (const node of nodes) {
      if (flattened.length >= maxItems) return;
      if (!node || typeof node !== "object") continue;
      const entry = node as { title?: unknown; dest?: unknown; items?: unknown[] };
      const title = typeof entry.title === "string" ? entry.title.replace(/\s+/gu, " ").trim() : "";
      if (title) {
        const pageNumber = await resolveOutlinePage(doc, entry.dest);
        const prefix = depth > 0 ? `${"  ".repeat(Math.min(depth, 3))}` : "";
        flattened.push({
          title: `${prefix}${title}`.slice(0, 200),
          ...(pageNumber === undefined ? {} : { pageNumber }),
        });
      }
      if (Array.isArray(entry.items) && entry.items.length > 0) {
        await visit(entry.items, depth + 1);
      }
    }
  };
  await visit(rawOutline, 0);
  return flattened;
}

function hasPdfMagicHeader(bytes: Uint8Array): boolean {
  // PDF spec allows the `%PDF-` header within the first 1024 bytes.
  const limit = Math.min(bytes.byteLength, 1024);
  for (let i = 0; i + 4 < limit; i += 1) {
    if (
      bytes[i] === 0x25 && // %
      bytes[i + 1] === 0x50 && // P
      bytes[i + 2] === 0x44 && // D
      bytes[i + 3] === 0x46 && // F
      bytes[i + 4] === 0x2d // -
    ) {
      return true;
    }
  }
  return false;
}

export async function extractPdfDocumentFromBytes(
  bytes: Uint8Array,
  options: { url?: string; tabTitle?: string; maxPages?: number; layout?: boolean } = {},
): Promise<ExtractedPdfDocument> {
  if (bytes.byteLength === 0 || !hasPdfMagicHeader(bytes)) {
    throw domainError("INVALID_MESSAGE", "目标响应不是有效的 PDF 文档");
  }
  const pdfjs = await loadPdfJs();
  const loadingTask = pdfjs.getDocument({
    data: bytes,
    ...(typeof chrome !== "undefined" && chrome.runtime?.getURL
      ? { cMapUrl: chrome.runtime.getURL("pdf-cmaps/"), cMapPacked: true }
      : {}),
    isEvalSupported: false,
    useSystemFonts: false,
    disableFontFace: true,
    useWorkerFetch: false,
    verbosity: 0,
  });
  try {
    const doc = await loadingTask.promise;
    const totalPages = Math.max(0, doc.numPages);
    const maxPages = Math.max(1, options.maxPages ?? DEFAULT_MAX_PDF_PAGES);
    const pagesToRead = Math.min(totalPages, maxPages);
    const metadata = await doc.getMetadata().catch(() => null);
    const info = metadata?.info;
    const metaTitle = readMetaString(info, "Title");
    const author = readMetaString(info, "Author");
    const subject = readMetaString(info, "Subject");
    const outline = await extractOutline(doc);
    const pages: ExtractedPdfPage[] = [];
    let totalChars = 0;
    for (let pageNumber = 1; pageNumber <= pagesToRead; pageNumber += 1) {
      const page = await doc.getPage(pageNumber);
      try {
        const textContent = await page.getTextContent();
        const text =
          (options.layout ? layoutPage(textContent.items) : undefined) ??
          normalizePageText(textContent.items);
        // Keep the offscreen response and cached text bounded even for highly compressed files.
        if (options.layout && totalChars + text.length > 2_000_000) {
          if (!pages.length) throw domainError("QUOTA_EXCEEDED", "PDF 单页文字过多");
          break;
        }
        totalChars += text.length;
        pages.push({ pageNumber, text });
      } finally {
        page.cleanup?.();
      }
    }
    const url = options.url ?? "";
    const title = metaTitle ?? pdfDocumentTitle(url, options.tabTitle);
    return {
      url,
      title,
      ...(author === undefined ? {} : { author }),
      ...(subject === undefined ? {} : { subject }),
      totalPages,
      extractedPages: pagesToRead,
      truncatedPages: pages.length < totalPages,
      outline,
      pages,
      totalChars,
      fetchedAt: Date.now(),
    };
  } catch (error) {
    if (
      error &&
      typeof error === "object" &&
      "code" in error &&
      typeof error.code === "string" &&
      "message" in error
    ) {
      throw error;
    }
    const message = error instanceof Error ? error.message : String(error);
    if (/password/iu.test(message)) {
      throw domainError(
        "PERMISSION_DENIED",
        "该 PDF 已加密或受密码保护，无法直接提取文本；请使用 take_screenshot 查看当前页面图像。",
      );
    }
    throw domainError("INTERNAL", `PDF 解析失败：${message.slice(0, 200)}`);
  } finally {
    await loadingTask.destroy().catch(() => undefined);
  }
}

export function computePdfPageRenderScale(
  baseWidth: number,
  baseHeight: number,
  requestedMaxWidth = DEFAULT_PDF_RENDER_MAX_WIDTH,
): { scale: number; width: number; height: number } {
  const safeBaseWidth = Math.max(1, Number.isFinite(baseWidth) ? baseWidth : 1);
  const safeBaseHeight = Math.max(1, Number.isFinite(baseHeight) ? baseHeight : 1);
  const maxWidth = Math.max(
    MIN_PDF_RENDER_MAX_WIDTH,
    Math.min(MAX_PDF_RENDER_MAX_WIDTH, Math.round(requestedMaxWidth)),
  );
  const maxHeight = Math.min(2880, Math.round(maxWidth * 2));
  let scale = Math.min(maxWidth / safeBaseWidth, maxHeight / safeBaseHeight, 3);
  if (!Number.isFinite(scale) || scale <= 0) scale = 1;
  let width = Math.max(1, Math.round(safeBaseWidth * scale));
  let height = Math.max(1, Math.round(safeBaseHeight * scale));
  const pixels = width * height;
  if (pixels > MAX_PDF_RENDER_PIXELS) {
    scale *= Math.sqrt(MAX_PDF_RENDER_PIXELS / pixels);
    width = Math.max(1, Math.round(safeBaseWidth * scale));
    height = Math.max(1, Math.round(safeBaseHeight * scale));
  }
  return { scale, width, height };
}

export async function renderPdfPageFromBytes(
  bytes: Uint8Array,
  options: {
    page: number;
    maxWidth?: number;
    quality?: number;
    createCanvas?: () => PdfRenderCanvasLike;
  },
): Promise<RenderedPdfPageImage> {
  if (bytes.byteLength === 0 || !hasPdfMagicHeader(bytes)) {
    throw domainError("INVALID_MESSAGE", "目标文件不是有效的 PDF 文档");
  }
  if (!Number.isInteger(options.page) || options.page < 1) {
    throw domainError("INVALID_MESSAGE", "PDF 页码必须是大于等于 1 的整数");
  }
  const createCanvas =
    options.createCanvas ??
    (() => {
      if (typeof document === "undefined" || typeof document.createElement !== "function") {
        throw domainError("INTERNAL", "当前环境不支持 Canvas，无法渲染 PDF 页面图像");
      }
      return document.createElement("canvas");
    });
  const pdfjs = await loadPdfJs();
  const loadingTask = pdfjs.getDocument({
    data: bytes,
    ...(typeof chrome !== "undefined" && chrome.runtime?.getURL
      ? { cMapUrl: chrome.runtime.getURL("pdf-cmaps/"), cMapPacked: true }
      : {}),
    isEvalSupported: false,
    useSystemFonts: true,
    disableFontFace: false,
    useWorkerFetch: false,
    verbosity: 0,
  });
  try {
    const doc = await loadingTask.promise;
    const totalPages = Math.max(0, doc.numPages);
    if (options.page > totalPages) {
      throw domainError("INVALID_MESSAGE", `页码超出 PDF 总页数（共 ${totalPages} 页）`);
    }
    const page = await doc.getPage(options.page);
    const canvas = createCanvas();
    try {
      const baseViewport = page.getViewport({ scale: 1 });
      const { scale } = computePdfPageRenderScale(
        baseViewport.width,
        baseViewport.height,
        options.maxWidth ?? DEFAULT_PDF_RENDER_MAX_WIDTH,
      );
      const viewport = page.getViewport({ scale });
      const width = Math.max(1, Math.round(viewport.width));
      const height = Math.max(1, Math.round(viewport.height));
      canvas.width = width;
      canvas.height = height;
      const context = canvas.getContext("2d");
      if (!context) {
        throw domainError("INTERNAL", "无法创建 Canvas 2D 上下文，无法渲染 PDF 页面图像");
      }
      context.fillStyle = "#ffffff";
      context.fillRect(0, 0, width, height);
      await page.render({
        canvas,
        canvasContext: context,
        viewport,
        background: "#ffffff",
      }).promise;
      const quality = Math.max(
        0.5,
        Math.min(0.96, options.quality ?? DEFAULT_PDF_RENDER_JPEG_QUALITY),
      );
      const dataUrl = canvas.toDataURL("image/jpeg", quality);
      if (!/^data:image\/(?:jpeg|png);base64,/iu.test(dataUrl)) {
        throw domainError("INTERNAL", "PDF 页面图像编码失败");
      }
      const mimeType: "image/jpeg" | "image/png" = dataUrl.startsWith("data:image/png;")
        ? "image/png"
        : "image/jpeg";
      return {
        pageNumber: options.page,
        totalPages,
        width,
        height,
        mimeType,
        dataUrl,
      };
    } finally {
      page.cleanup?.();
      canvas.width = 0;
      canvas.height = 0;
    }
  } catch (error) {
    if (
      error &&
      typeof error === "object" &&
      "code" in error &&
      typeof error.code === "string" &&
      "message" in error
    ) {
      throw error;
    }
    const message = error instanceof Error ? error.message : String(error);
    if (/password/iu.test(message)) {
      throw domainError("PERMISSION_DENIED", "该 PDF 已加密或受密码保护，无法渲染页面图像");
    }
    throw domainError("INTERNAL", `PDF 页面渲染失败：${message.slice(0, 200)}`);
  } finally {
    await loadingTask.destroy().catch(() => undefined);
  }
}

async function readBoundedBytes(response: Response, maxBytes: number): Promise<Uint8Array> {
  const declaredLength = Number(response.headers.get("content-length") ?? "0");
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    throw domainError(
      "QUOTA_EXCEEDED",
      `PDF 文件体积超过 ${Math.round(maxBytes / (1024 * 1024))} MB 上限，请改用 take_screenshot 查看当前页`,
    );
  }
  if (!response.body) {
    const buffer = new Uint8Array(await response.arrayBuffer());
    if (buffer.byteLength > maxBytes) {
      throw domainError(
        "QUOTA_EXCEEDED",
        `PDF 文件体积超过 ${Math.round(maxBytes / (1024 * 1024))} MB 上限，请改用 take_screenshot 查看当前页`,
      );
    }
    return buffer;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw domainError(
          "QUOTA_EXCEEDED",
          `PDF 文件体积超过 ${Math.round(maxBytes / (1024 * 1024))} MB 上限，请改用 take_screenshot 查看当前页`,
        );
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const combined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return combined;
}

export async function fetchAndExtractPdfDocument(
  rawUrl: string,
  options: {
    tabTitle?: string;
    fetchImpl?: typeof fetch;
    maxBytes?: number;
    maxPages?: number;
    timeoutMs?: number;
    signal?: AbortSignal;
  } = {},
): Promise<ExtractedPdfDocument> {
  const fetchUrl = resolvePdfFetchUrl(rawUrl);
  if (!fetchUrl) {
    throw domainError("INVALID_MESSAGE", "无法解析该 PDF 标签页的原始地址");
  }
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_PDF_BYTES;
  const timeoutMs = options.timeoutMs ?? DEFAULT_PDF_FETCH_TIMEOUT_MS;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onAbort = () => controller.abort();
  options.signal?.addEventListener("abort", onAbort, { once: true });

  let response: Response;
  try {
    response = await fetchImpl(fetchUrl, {
      credentials: "include",
      redirect: "follow",
      signal: controller.signal,
    });
  } catch (error) {
    if (fetchUrl.startsWith("file:")) {
      throw domainError(
        "PERMISSION_DENIED",
        "无法读取本地 file:// PDF：请在 chrome://extensions 中为 DuoFlow 开启「允许访问文件网址」，或改用 take_screenshot 查看。",
      );
    }
    const reason = error instanceof Error ? error.message : String(error);
    throw domainError("INTERNAL", `读取 PDF 网络请求失败：${reason.slice(0, 180)}`);
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", onAbort);
  }

  if (!response.ok) {
    throw domainError("INTERNAL", `获取 PDF 失败（HTTP ${response.status}）`);
  }
  const bytes = await readBoundedBytes(response, maxBytes);
  return extractPdfDocumentFromBytes(bytes, {
    url: rawUrl,
    ...(options.tabTitle === undefined ? {} : { tabTitle: options.tabTitle }),
    ...(options.maxPages === undefined ? {} : { maxPages: options.maxPages }),
  });
}
