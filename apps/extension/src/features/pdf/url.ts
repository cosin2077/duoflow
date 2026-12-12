export const PDF_VIEWER_EXTENSION_ID = "mhjfbmdgcfjbbpaeojofohoefgiehjai";

const FETCHABLE_PDF_PROTOCOLS = new Set(["http:", "https:", "file:"]);

function unwrapPdfViewerUrl(rawUrl: string): URL | undefined {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return undefined;
  }
  if (parsed.protocol === "chrome-extension:" && parsed.hostname === PDF_VIEWER_EXTENSION_ID) {
    // Chrome's PDF viewer sometimes wraps the original URL in pathname or query params.
    const candidates = [
      parsed.searchParams.get("src"),
      parsed.searchParams.get("file"),
      parsed.pathname.replace(/^\/+/u, ""),
    ];
    for (const candidate of candidates) {
      if (!candidate) continue;
      for (const value of [candidate, safeDecodeUri(candidate)]) {
        if (!value) continue;
        try {
          const inner = new URL(value);
          if (FETCHABLE_PDF_PROTOCOLS.has(inner.protocol)) {
            if (!inner.hash && parsed.hash) inner.hash = parsed.hash;
            return inner;
          }
        } catch {
          // Try next candidate
        }
      }
    }
    return undefined;
  }
  return parsed;
}

function safeDecodeUri(value: string): string | undefined {
  try {
    return decodeURIComponent(value);
  } catch {
    return undefined;
  }
}

/**
 * Returns true when `rawUrl` points to a PDF document handled by Chrome's built-in PDF viewer.
 * Recognizes direct `.pdf` paths on http(s)/file URLs as well as Chrome's PDF viewer extension URL.
 */
export function isPdfViewerUrl(rawUrl: string | undefined): boolean {
  if (!rawUrl) return false;
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  if (parsed.protocol === "chrome-extension:" && parsed.hostname === PDF_VIEWER_EXTENSION_ID) {
    return true;
  }
  if (!FETCHABLE_PDF_PROTOCOLS.has(parsed.protocol)) {
    return false;
  }
  return /\.pdf$/iu.test(parsed.pathname);
}

/**
 * Resolves the underlying fetchable URL (`http:`, `https:`, or `file:`) for a PDF tab,
 * stripping fragment parameters such as `#page=1`.
 */
export function resolvePdfFetchUrl(rawUrl: string | undefined): string | undefined {
  if (!rawUrl) return undefined;
  const unwrapped = unwrapPdfViewerUrl(rawUrl);
  if (!unwrapped || !FETCHABLE_PDF_PROTOCOLS.has(unwrapped.protocol)) {
    return undefined;
  }
  const clean = new URL(unwrapped.toString());
  clean.hash = "";
  return clean.toString();
}

/**
 * Extracts a 1-based page number from PDF viewer hash fragments such as `#page=3` or `#zoom=100&page=12`.
 */
export function extractPdfInitialPage(rawUrl: string | undefined): number | undefined {
  if (!rawUrl) return undefined;
  try {
    const hash = new URL(rawUrl).hash.replace(/^#/u, "");
    if (!hash) return undefined;
    const match = hash.match(/(?:^|&)page=(\d+)/iu);
    if (!match?.[1]) return undefined;
    const page = Number.parseInt(match[1], 10);
    return Number.isSafeInteger(page) && page >= 1 ? page : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Computes a clean display title for a PDF tab, falling back to the decoded filename.
 */
export function pdfDocumentTitle(rawUrl: string, tabTitle?: string): string {
  const trimmedTitle = tabTitle?.trim();
  if (trimmedTitle && trimmedTitle !== rawUrl) return trimmedTitle;
  const fetchUrl = resolvePdfFetchUrl(rawUrl) ?? rawUrl;
  try {
    const parsed = new URL(fetchUrl);
    const segment = parsed.pathname.split("/").filter(Boolean).at(-1);
    if (segment) return safeDecodeUri(segment) ?? segment;
  } catch {
    // Fallback below
  }
  return trimmedTitle || rawUrl;
}
