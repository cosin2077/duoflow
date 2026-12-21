import type { ExtractedPageContent, PendingExportImage } from "../../content/page-export";

export type SavePageFormat = "html" | "pdf" | "md" | "txt";

export const SAVE_PAGE_MIME_TYPES: Record<SavePageFormat, string> = {
  html: "text/html",
  pdf: "application/pdf",
  md: "text/markdown",
  txt: "text/plain",
};

const MAX_INLINE_IMAGE_BYTES = 600 * 1024;
const MAX_TOTAL_INLINE_IMAGE_BYTES = 4 * 1024 * 1024;
const IMAGE_FETCH_TIMEOUT_MS = 4_500;
const ALLOWED_INLINE_IMAGE_MIME = /^image\/(?:png|jpeg|jpg|webp|gif|avif)$/iu;

function escapeHtml(value: string): string {
  return value
    .replace(/&/gu, "&amp;")
    .replace(/</gu, "&lt;")
    .replace(/>/gu, "&gt;")
    .replace(/"/gu, "&quot;")
    .replace(/'/gu, "&#39;");
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export function buildExportFilePath(
  title: string,
  url: string,
  format: SavePageFormat,
  requestedPath?: string,
): { workspacePath: string; filename: string } {
  const ext = `.${format}`;
  if (requestedPath?.trim()) {
    const cleaned = requestedPath
      .trim()
      .replace(/\\/gu, "/")
      .replace(/^\/+/u, "")
      .replace(/\.\.(?:\/|$)/gu, "");
    const withExt = cleaned.toLowerCase().endsWith(ext) ? cleaned : `${cleaned}${ext}`;
    const workspacePath = withExt.includes("/") ? withExt : `saved-pages/${withExt}`;
    const filename = workspacePath.split("/").pop() || `page${ext}`;
    return { workspacePath, filename };
  }

  let hostHint = "";
  try {
    hostHint = new URL(url).hostname.replace(/^www\./iu, "");
  } catch {
    /* ignore */
  }
  const baseRaw = (title || hostHint || "saved-page")
    .replace(/[<>:"/\\|?*\p{Cc}]/gu, " ")
    .replace(/\s+/gu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, 64);
  const safeBase = baseRaw || "saved-page";
  const filename = `${safeBase}${ext}`;
  return { workspacePath: `saved-pages/${filename}`, filename };
}

/**
 * Fetches cross-origin `<img>` assets from the background service worker (which holds `<all_urls>`)
 * and replaces `src` in the sanitized HTML fragment with offline `data:` URIs within strict byte budgets.
 */
export async function inlinePendingImagesInHtml(
  html: string,
  pendingImages: readonly PendingExportImage[],
  fetchImpl: typeof fetch = fetch,
  signal?: AbortSignal,
): Promise<{ html: string; embeddedCount: number; skippedCount: number }> {
  if (pendingImages.length === 0) {
    return { html, embeddedCount: 0, skippedCount: 0 };
  }

  let totalBytes = 0;
  let embeddedCount = 0;
  let skippedCount = 0;
  const dataUrlById = new Map<string, string>();

  const fetchOne = async (img: PendingExportImage): Promise<void> => {
    if (signal?.aborted || totalBytes >= MAX_TOTAL_INLINE_IMAGE_BYTES) {
      skippedCount += 1;
      return;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), IMAGE_FETCH_TIMEOUT_MS);
    const onAbort = () => controller.abort();
    signal?.addEventListener("abort", onAbort, { once: true });
    try {
      const response = await fetchImpl(img.url, {
        credentials: "include",
        redirect: "follow",
        signal: controller.signal,
      });
      if (!response.ok) {
        skippedCount += 1;
        return;
      }
      const rawMime = (response.headers.get("content-type") ?? "").split(";")[0]?.trim() ?? "";
      if (!ALLOWED_INLINE_IMAGE_MIME.test(rawMime)) {
        skippedCount += 1;
        return;
      }
      const contentLength = Number(response.headers.get("content-length") ?? "0");
      if (Number.isFinite(contentLength) && contentLength > MAX_INLINE_IMAGE_BYTES) {
        skippedCount += 1;
        return;
      }
      const buf = new Uint8Array(await response.arrayBuffer());
      if (
        buf.byteLength === 0 ||
        buf.byteLength > MAX_INLINE_IMAGE_BYTES ||
        totalBytes + buf.byteLength > MAX_TOTAL_INLINE_IMAGE_BYTES
      ) {
        skippedCount += 1;
        return;
      }
      totalBytes += buf.byteLength;
      dataUrlById.set(img.id, `data:${rawMime.toLowerCase()};base64,${bytesToBase64(buf)}`);
      embeddedCount += 1;
    } catch {
      skippedCount += 1;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    }
  };

  const concurrency = 6;
  for (let i = 0; i < pendingImages.length; i += concurrency) {
    if (signal?.aborted) break;
    await Promise.all(pendingImages.slice(i, i + concurrency).map(fetchOne));
  }

  // Replace src for inlined images and always strip internal marker attribute
  const nextHtml = html.replace(/<img\b[^>]*>/giu, (tag) => {
    const idMatch = /\bdata-duoflow-img-id="([^"]+)"/iu.exec(tag);
    if (!idMatch?.[1]) return tag;
    const cleaned = tag.replace(/\s*\bdata-duoflow-img-id="[^"]*"/giu, "");
    const dataUrl = dataUrlById.get(idMatch[1]);
    if (!dataUrl) return cleaned;
    if (/\bsrc="[^"]*"/iu.test(cleaned)) {
      return cleaned.replace(/\bsrc="[^"]*"/iu, `src="${dataUrl}"`);
    }
    return cleaned.replace(/<img\b/iu, `<img src="${dataUrl}"`);
  });

  return { html: nextHtml, embeddedCount, skippedCount };
}

const STANDALONE_HTML_CSS = `:root{color-scheme:light dark;--bg:#ffffff;--surface:#f8fafc;--text:#0f172a;--muted:#475569;--border:#e2e8f0;--accent:#2563eb;--code-bg:#f1f5f9}
@media (prefers-color-scheme:dark){:root{--bg:#0b1120;--surface:#111827;--text:#e2e8f0;--muted:#94a3b8;--border:#1e293b;--accent:#60a5fa;--code-bg:#1e293b}}
*{box-sizing:border-box}
body{margin:0;padding:32px 20px 64px;background:var(--bg);color:var(--text);font:16px/1.75 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif;-webkit-font-smoothing:antialiased}
main.duoflow-reader{max-width:780px;margin:0 auto}
header.duoflow-meta{margin-bottom:28px;padding-bottom:18px;border-bottom:1px solid var(--border)}
header.duoflow-meta h1{margin:0 0 10px;font-size:1.75rem;line-height:1.3;letter-spacing:-.01em}
header.duoflow-meta .duoflow-meta-row{display:flex;flex-wrap:wrap;gap:6px 14px;font-size:.875rem;color:var(--muted)}
header.duoflow-meta a{color:var(--accent);text-decoration:none;word-break:break-all}
header.duoflow-meta a:hover{text-decoration:underline}
article.duoflow-body h1,article.duoflow-body h2,article.duoflow-body h3,article.duoflow-body h4{margin:1.6em 0 .6em;line-height:1.35}
article.duoflow-body p{margin:0 0 1em}
article.duoflow-body a{color:var(--accent);text-decoration:underline;text-underline-offset:2px}
article.duoflow-body img{max-width:100%;height:auto;border-radius:8px;margin:12px 0;display:block}
article.duoflow-body figure{margin:18px 0}
article.duoflow-body figcaption{font-size:.875rem;color:var(--muted);margin-top:6px}
article.duoflow-body blockquote{margin:16px 0;padding:8px 16px;border-left:3px solid var(--accent);background:var(--surface);border-radius:0 8px 8px 0;color:var(--muted)}
article.duoflow-body pre{overflow-x:auto;padding:14px 16px;background:var(--code-bg);border:1px solid var(--border);border-radius:10px;font:13.5px/1.6 ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace}
article.duoflow-body code{padding:2px 5px;background:var(--code-bg);border-radius:4px;font:.9em ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace}
article.duoflow-body pre code{padding:0;background:transparent}
article.duoflow-body table{width:100%;border-collapse:collapse;margin:16px 0;font-size:.925rem}
article.duoflow-body th,article.duoflow-body td{padding:8px 10px;border:1px solid var(--border);text-align:left;vertical-align:top}
article.duoflow-body th{background:var(--surface);font-weight:600}
article.duoflow-body ul,article.duoflow-body ol{margin:0 0 1em;padding-left:1.5em}
article.duoflow-body hr{border:none;border-top:1px solid var(--border);margin:24px 0}
@media print{body{background:#fff;color:#0f172a;padding:0}main.duoflow-reader{max-width:none}article.duoflow-body pre,article.duoflow-body blockquote{break-inside:avoid}}`;

function stripDuplicateLeadingTitleH1(bodyHtml: string, rawTitle: string): string {
  const normalizedTitle = rawTitle.replace(/\s+/gu, " ").trim().toLowerCase();
  if (!normalizedTitle) return bodyHtml;
  const match = bodyHtml.match(
    /^(\s*(?:<(?:article|div|section|main|header)[^>]*>\s*)*)<h1[^>]*>([\s\S]*?)<\/h1>/iu,
  );
  if (!match) return bodyHtml;
  const h1Text = (match[2] ?? "")
    .replace(/<[^>]+>/gu, "")
    .replace(/\s+/gu, " ")
    .trim()
    .toLowerCase();
  if (h1Text !== normalizedTitle) return bodyHtml;
  return `${match[1] ?? ""}${bodyHtml.slice(match[0].length)}`;
}

export function buildStandaloneReadableHtml(
  extracted: ExtractedPageContent,
  options: { includeMetadata?: boolean; savedAtIso?: string; bodyHtmlOverride?: string } = {},
): string {
  const includeMetadata = options.includeMetadata !== false;
  const savedAt = options.savedAtIso ?? new Date().toISOString();
  const lang = escapeHtml(extracted.lang || "zh-CN");
  const title = escapeHtml(extracted.title);
  const rawBodyHtml = options.bodyHtmlOverride ?? extracted.contentHtml;
  const bodyHtml = includeMetadata
    ? stripDuplicateLeadingTitleH1(rawBodyHtml, extracted.title)
    : rawBodyHtml;

  const metaParts: string[] = [];
  if (extracted.siteName) metaParts.push(`<span>${escapeHtml(extracted.siteName)}</span>`);
  if (extracted.author) metaParts.push(`<span>作者：${escapeHtml(extracted.author)}</span>`);
  if (extracted.publishedTime) {
    metaParts.push(`<span>发布：${escapeHtml(extracted.publishedTime)}</span>`);
  }
  metaParts.push(
    `<span>保存时间：${escapeHtml(savedAt.slice(0, 19).replace("T", " "))} UTC</span>`,
  );
  if (extracted.url && /^https?:\/\//iu.test(extracted.url)) {
    const safeUrl = escapeHtml(extracted.url);
    metaParts.push(
      `<span>原文：<a href="${safeUrl}" target="_blank" rel="noopener noreferrer">${safeUrl}</a></span>`,
    );
  }

  const headerHtml = includeMetadata
    ? `<header class="duoflow-meta"><h1>${title}</h1><div class="duoflow-meta-row">${metaParts.join("")}</div></header>`
    : "";

  return [
    "<!doctype html>",
    `<html lang="${lang}">`,
    "<head>",
    '<meta charset="utf-8" />',
    '<meta name="viewport" content="width=device-width, initial-scale=1" />',
    `<title>${title}</title>`,
    `<style>${STANDALONE_HTML_CSS}</style>`,
    "</head>",
    "<body>",
    `<main class="duoflow-reader">${headerHtml}<article class="duoflow-body">${bodyHtml}</article></main>`,
    "</body>",
    "</html>",
  ].join("\n");
}

function yamlEscape(value: string): string {
  return JSON.stringify(value.replace(/\r?\n/gu, " ").trim());
}

export function buildReadableMarkdown(
  extracted: ExtractedPageContent,
  options: { includeMetadata?: boolean; savedAtIso?: string } = {},
): string {
  const includeMetadata = options.includeMetadata !== false;
  const savedAt = options.savedAtIso ?? new Date().toISOString();
  const sections: string[] = [];

  if (includeMetadata) {
    const fm: string[] = ["---", `title: ${yamlEscape(extracted.title)}`];
    if (extracted.url) fm.push(`source: ${yamlEscape(extracted.url)}`);
    if (extracted.siteName) fm.push(`site: ${yamlEscape(extracted.siteName)}`);
    if (extracted.author) fm.push(`author: ${yamlEscape(extracted.author)}`);
    if (extracted.publishedTime) fm.push(`published: ${yamlEscape(extracted.publishedTime)}`);
    fm.push(`saved_at: ${yamlEscape(savedAt)}`);
    fm.push(`scope: ${yamlEscape(extracted.scope)}`);
    fm.push("---");
    sections.push(fm.join("\n"));
    if (!extracted.markdownBody.startsWith("# ")) {
      sections.push(`# ${extracted.title}`);
    }
  }

  if (extracted.markdownBody) {
    sections.push(extracted.markdownBody);
  }
  return `${sections.join("\n\n").trim()}\n`;
}

export function buildReadablePlainText(
  extracted: ExtractedPageContent,
  options: { includeMetadata?: boolean; savedAtIso?: string } = {},
): string {
  const includeMetadata = options.includeMetadata !== false;
  const savedAt = options.savedAtIso ?? new Date().toISOString();
  const sections: string[] = [];

  if (includeMetadata) {
    const headerLines = [`标题：${extracted.title}`];
    if (extracted.url) headerLines.push(`来源：${extracted.url}`);
    if (extracted.siteName) headerLines.push(`站点：${extracted.siteName}`);
    if (extracted.author) headerLines.push(`作者：${extracted.author}`);
    headerLines.push(`保存时间：${savedAt.slice(0, 19).replace("T", " ")} UTC`);
    headerLines.push("========================================");
    sections.push(headerLines.join("\n"));
  }

  if (extracted.plainTextBody) {
    sections.push(extracted.plainTextBody);
  }
  return `${sections.join("\n\n").trim()}\n`;
}
