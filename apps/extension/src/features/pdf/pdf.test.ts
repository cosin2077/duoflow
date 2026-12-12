import { type PageTarget, PageTargetSchema } from "@duoflow/contracts";
import { describe, expect, it, vi } from "vitest";
import type { PageCommandSender } from "../agent/page-tools";
import { type ExtractedPdfDocument, extractPdfDocumentFromBytes } from "./extractor";
import { createCachedPdfLoader, createPdfAwarePageCommandSender } from "./page-adapter";
import {
  extractPdfInitialPage,
  isPdfViewerUrl,
  PDF_VIEWER_EXTENSION_ID,
  pdfDocumentTitle,
  resolvePdfFetchUrl,
} from "./url";

/**
 * Generates a minimal spec-compliant single-page PDF containing the given ASCII text.
 * Used to exercise the real `pdfjs-dist` extractor without network access.
 */
function buildMinimalPdfBytes(text: string): Uint8Array {
  const escaped = text.replace(/([\\()])/gu, "\\$1");
  const contentStream = `BT\n/F1 12 Tf\n72 720 Td\n(${escaped}) Tj\nET\n`;
  const encoder = new TextEncoder();
  const objects = [
    "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
    "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
    "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>\nendobj\n",
    "4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n",
    `5 0 obj\n<< /Length ${encoder.encode(contentStream).byteLength} >>\nstream\n${contentStream}endstream\nendobj\n`,
  ];
  let body = "%PDF-1.4\n";
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(encoder.encode(body).byteLength);
    body += obj;
  }
  const xrefStart = encoder.encode(body).byteLength;
  body += `xref\n0 ${objects.length + 1}\n`;
  body += "0000000000 65535 f \n";
  for (let i = 1; i <= objects.length; i += 1) {
    body += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;
  return encoder.encode(body);
}

describe("pdf url helpers", () => {
  it("recognizes direct pdf URLs with query/hash and Chrome PDF viewer extension URLs", () => {
    expect(
      isPdfViewerUrl(
        "https://web.ics.purdue.edu/~drkelly/ClarkChalmersTheExtendedMind1998.pdf?utm_source=chatgpt.com#page=1",
      ),
    ).toBe(true);
    expect(isPdfViewerUrl("file:///tmp/paper.PDF#page=3")).toBe(true);
    expect(
      isPdfViewerUrl(
        `chrome-extension://${PDF_VIEWER_EXTENSION_ID}/https://example.test/paper.pdf#page=2`,
      ),
    ).toBe(true);
    expect(isPdfViewerUrl("https://example.test/article")).toBe(false);
    expect(isPdfViewerUrl("chrome://extensions/")).toBe(false);
  });

  it("unwraps fetchable URLs without fragment and extracts initial page number", () => {
    const raw =
      "https://web.ics.purdue.edu/~drkelly/ClarkChalmersTheExtendedMind1998.pdf?utm_source=chatgpt.com#zoom=100&page=4";
    expect(resolvePdfFetchUrl(raw)).toBe(
      "https://web.ics.purdue.edu/~drkelly/ClarkChalmersTheExtendedMind1998.pdf?utm_source=chatgpt.com",
    );
    expect(extractPdfInitialPage(raw)).toBe(4);
    expect(
      resolvePdfFetchUrl(
        `chrome-extension://${PDF_VIEWER_EXTENSION_ID}/index.html?src=${encodeURIComponent(raw)}`,
      ),
    ).toBe(
      "https://web.ics.purdue.edu/~drkelly/ClarkChalmersTheExtendedMind1998.pdf?utm_source=chatgpt.com",
    );
    expect(pdfDocumentTitle("https://example.test/papers/The%20Extended%20Mind.pdf")).toBe(
      "The Extended Mind.pdf",
    );
  });
});

describe("pdf extractor (real pdfjs-dist)", () => {
  it("extracts text from a valid PDF byte buffer without eval", async () => {
    const bytes = buildMinimalPdfBytes("The Extended Mind by Andy Clark");
    const doc = await extractPdfDocumentFromBytes(bytes, {
      url: "https://example.test/extended-mind.pdf",
      tabTitle: "The Extended Mind",
    });
    expect(doc.totalPages).toBe(1);
    expect(doc.extractedPages).toBe(1);
    expect(doc.title).toBe("The Extended Mind");
    expect(doc.pages[0]?.text).toContain("The Extended Mind by Andy Clark");
  });

  it("rejects non-PDF bytes with a clear message", async () => {
    const htmlBytes = new TextEncoder().encode("<!doctype html><html><body>Hi</body></html>");
    await expect(
      extractPdfDocumentFromBytes(htmlBytes, { url: "https://example.test/not-a.pdf" }),
    ).rejects.toThrow(/有效的 PDF/u);
  });
});

describe("pdf page-command adapter", () => {
  const longPageOneText = `${"Where does the mind stop and the rest of the world begin? ".repeat(5)}End of page one.`;
  const sampleDoc: ExtractedPdfDocument = {
    url: "https://example.test/paper.pdf",
    title: "The Extended Mind",
    author: "Andy Clark",
    totalPages: 2,
    extractedPages: 2,
    truncatedPages: false,
    totalChars: longPageOneText.length + 40,
    fetchedAt: 1,
    outline: [{ title: "Introduction", pageNumber: 1 }],
    pages: [
      {
        pageNumber: 1,
        text: longPageOneText,
      },
      {
        pageNumber: 2,
        text: "Active externalism in cognitive science.",
      },
    ],
  };

  const pdfTarget: PageTarget = PageTargetSchema.parse({
    tabId: 7,
    windowId: 1,
    frameId: 0,
    documentId: "pdf:7:1",
    url: "https://example.test/paper.pdf#page=2",
  });

  it("serves snapshot, paginated getPageText, textRef, resolveText, and rejects DOM clicks", async () => {
    const fallback = vi.fn<PageCommandSender>(async () => ({ ok: true, fromFallback: true }));
    const rawLoader = vi.fn(async () => sampleDoc);
    const cachedLoader = createCachedPdfLoader(rawLoader);
    const sender = createPdfAwarePageCommandSender(fallback, cachedLoader, (id) =>
      id.startsWith("pdf:"),
    );

    const snapshot = (await sender(pdfTarget, { type: "snapshot" })) as Record<string, unknown>;
    expect(snapshot.ok).toBe(true);
    expect(snapshot.kind).toBe("pdf");
    expect(snapshot.currentPage).toBe(2);
    expect(snapshot.title).toBe("The Extended Mind");
    expect(snapshot.preview).toContain("Active externalism");

    const page1 = (await sender(pdfTarget, {
      type: "getPageText",
      scope: "page",
      segment: "paragraph",
      maxChars: 200,
      includeBlocks: true,
      ownerConvId: "",
    })) as Record<string, unknown>;
    expect(page1.ok).toBe(true);
    expect(page1.hasMore).toBe(true);
    expect(typeof page1.nextCursor).toBe("string");
    expect(String(page1.text)).toContain("Where does the mind");

    const page1Next = (await sender(pdfTarget, {
      type: "getPageText",
      scope: "page",
      segment: "paragraph",
      cursor: String(page1.nextCursor),
      maxChars: 500,
      includeBlocks: false,
      ownerConvId: "",
    })) as Record<string, unknown>;
    expect(page1Next.ok).toBe(true);
    expect(page1Next.hasMore).toBe(false);
    expect(String(page1Next.text)).toContain("Active externalism");

    const page2Ref = (await sender(pdfTarget, {
      type: "getPageText",
      scope: "page",
      segment: "paragraph",
      textRef: "pdf:page:2",
      maxChars: 500,
      includeBlocks: false,
      ownerConvId: "",
    })) as Record<string, unknown>;
    expect(page2Ref.ok).toBe(true);
    expect(String(page2Ref.text)).toContain("Active externalism");

    const search = (await sender(pdfTarget, {
      type: "resolveText",
      snapshotRef: "pdf:pdf:7:1",
      queries: [{ id: "q1", quote: { exact: "externalism" } }],
      ownerConvId: "",
    })) as { ok: boolean; results: Array<{ id: string; ok: boolean; page: number }> };
    expect(search.ok).toBe(true);
    expect(search.results[0]).toMatchObject({ id: "q1", ok: true, page: 2 });

    await expect(
      sender(pdfTarget, {
        type: "click",
        index: 1,
        button: "left",
        clickCount: 1,
        modifiers: [],
      }),
    ).rejects.toThrow(/PDF 阅读器/u);

    // Cached loader should only fetch once across all 4 read commands.
    expect(rawLoader).toHaveBeenCalledTimes(1);
    expect(fallback).not.toHaveBeenCalled();
  });

  it("delegates regular web pages to the underlying page command sender", async () => {
    const fallback = vi.fn<PageCommandSender>(async () => ({ ok: true, regular: true }));
    const loader = createCachedPdfLoader(async () => sampleDoc);
    const sender = createPdfAwarePageCommandSender(fallback, loader);
    const webTarget = PageTargetSchema.parse({
      tabId: 8,
      windowId: 1,
      frameId: 0,
      documentId: "doc-web-1",
      url: "https://example.test/article",
    });

    const result = await sender(webTarget, { type: "snapshot" });
    expect(result).toEqual({ ok: true, regular: true });
    expect(fallback).toHaveBeenCalledOnce();
  });
});
