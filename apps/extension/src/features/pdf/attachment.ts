import { awaitSignal } from "../../platform/async/await-signal";
import type { StoredArtifact } from "../../platform/storage/database";
import type { ExtractedPdfDocument } from "./extractor";

export type PdfStatus = NonNullable<StoredArtifact["pdf"]>;
export type PdfResult = { status: PdfStatus; document?: ExtractedPdfDocument };
export type PdfReader = (
  file: { blob: Blob; sha256?: string | undefined },
  signal?: AbortSignal,
) => Promise<PdfResult>;

export function isPdfAttachment(file: { mimeType: string; name?: string | undefined }) {
  return /^application\/pdf(?:;|$)/iu.test(file.mimeType) || /\.pdf$/iu.test(file.name ?? "");
}

export function createPdfReader(extract: (blob: Blob) => Promise<ExtractedPdfDocument>): PdfReader {
  // Share upload, model preparation and re-reads. Never persist extracted private text.
  const cache = new Map<string, Promise<PdfResult>>();
  return async ({ blob, sha256 }, signal) => {
    signal?.throwIfAborted();
    let task = sha256 ? cache.get(sha256) : undefined;
    if (!task) {
      task = extract(blob)
        .then((document): PdfResult => {
          const readable = document.pages.filter((p) => p.text.trim()).length;
          const state = !readable ? "empty" : readable < document.totalPages ? "partial" : "ready";
          return { document, status: { state, readable, total: document.totalPages } };
        })
        .catch((e): PdfResult => {
          if (sha256 && cache.get(sha256) === task) cache.delete(sha256);
          return {
            status: {
              state: e?.code === "PERMISSION_DENIED" ? "encrypted" : "failed",
              readable: 0,
              total: 0,
            },
          };
        });
      if (sha256) {
        cache.set(sha256, task);
        if (cache.size > 4) cache.delete(cache.keys().next().value ?? "");
      }
    }
    return signal ? awaitSignal(task, signal) : task;
  };
}

export function pdfSummary({ status, document }: PdfResult) {
  if (status.state === "encrypted") return "PDF 已加密，请提供解密后的副本";
  if (status.state === "failed") return "PDF 解析失败，请重新导出或提供文本";
  const limit = document?.truncatedPages ? `，只解析了前 ${document.extractedPages} 页` : "";
  if (status.state === "empty")
    return `共 ${status.total} 页，未提取到文字（可能是扫描件或纯图 PDF，可按页渲染为图片查看）${limit}`;
  return `共 ${status.total} 页，${status.readable} 页有文字${limit}`;
}

export function pdfText(doc: ExtractedPdfDocument) {
  return doc.pages
    .map((page) => `[第 ${page.pageNumber} 页]\n${page.text || "（此页未提取到文字）"}`)
    .join("\n\n");
}
