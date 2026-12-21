import { createId, ToolCallSchema } from "@duoflow/contracts";
import { describe, expect, it, vi } from "vitest";
import type { ExtractedPageContent } from "../../content/page-export";
import { ToolRegistry } from "../tools/registry";
import {
  buildExportFilePath,
  buildReadableMarkdown,
  buildReadablePlainText,
  buildStandaloneReadableHtml,
  inlinePendingImagesInHtml,
} from "./page-export-formatters";
import { registerResearchTools } from "./research-tools";

const SAMPLE_EXTRACTED: ExtractedPageContent = {
  title: "DuoFlow: 离线网页归档指南",
  url: "https://example.com/blog/archive",
  siteName: "Example Blog",
  author: "Bob",
  lang: "zh-CN",
  scope: "article",
  resolvedScope: "article:article#main",
  contentHtml:
    '<p>正文内容</p><img src="https://cdn.example.com/pic.png" data-duoflow-img-id="img_1" alt="图1">',
  markdownBody: "正文内容\n\n![图1](https://cdn.example.com/pic.png)",
  plainTextBody: "正文内容",
  pendingImages: [{ id: "img_1", url: "https://cdn.example.com/pic.png" }],
  inlinedImageCount: 0,
  charCount: 4,
};

describe("page-export-formatters", () => {
  it("builds safe filenames and honors custom workspace paths", () => {
    expect(buildExportFilePath("Hello / World: 2026", "https://a.com", "md")).toEqual({
      workspacePath: "saved-pages/Hello-World-2026.md",
      filename: "Hello-World-2026.md",
    });
    expect(buildExportFilePath("Ignored", "https://a.com", "pdf", "reports/q4")).toEqual({
      workspacePath: "reports/q4.pdf",
      filename: "q4.pdf",
    });
    expect(buildExportFilePath("Ignored", "https://a.com", "html", "../escape.html")).toEqual({
      workspacePath: "saved-pages/escape.html",
      filename: "escape.html",
    });
  });

  it("inlines fetched images as data URIs and gracefully preserves URLs on error", async () => {
    const pngBytes = new Uint8Array([137, 80, 78, 71]);
    const fakeFetch: typeof fetch = vi.fn(async (input) => {
      const url = String(input);
      if (url.includes("pic.png")) {
        return new Response(pngBytes, {
          status: 200,
          headers: { "content-type": "image/png" },
        });
      }
      return new Response("not found", { status: 404 });
    });

    const html =
      '<img src="https://cdn.example.com/pic.png" data-duoflow-img-id="img_1" alt="ok">' +
      '<img src="https://cdn.example.com/missing.png" data-duoflow-img-id="img_2" alt="miss">';
    const res = await inlinePendingImagesInHtml(
      html,
      [
        { id: "img_1", url: "https://cdn.example.com/pic.png" },
        { id: "img_2", url: "https://cdn.example.com/missing.png" },
      ],
      fakeFetch,
    );
    expect(res.embeddedCount).toBe(1);
    expect(res.skippedCount).toBe(1);
    expect(res.html).toContain('src="data:image/png;base64,iVBORw=="');
    expect(res.html).toContain('src="https://cdn.example.com/missing.png"');
    expect(res.html).not.toContain("data-duoflow-img-id");
  });

  it("renders standalone HTML, Markdown with YAML frontmatter, and structured TXT", () => {
    const html = buildStandaloneReadableHtml(SAMPLE_EXTRACTED, {
      savedAtIso: "2026-12-21T03:45:00.000Z",
    });
    expect(html).toContain("<!doctype html>");
    expect(html).toContain("prefers-color-scheme:dark");
    expect(html).toContain("DuoFlow: 离线网页归档指南");
    expect(html).not.toContain("<script");

    const md = buildReadableMarkdown(SAMPLE_EXTRACTED, {
      savedAtIso: "2026-12-21T03:45:00.000Z",
    });
    expect(md).toContain("---\ntitle:");
    expect(md).toContain('source: "https://example.com/blog/archive"');
    expect(md).toContain("# DuoFlow: 离线网页归档指南");

    const txt = buildReadablePlainText(SAMPLE_EXTRACTED, {
      savedAtIso: "2026-12-21T03:45:00.000Z",
    });
    expect(txt).toContain("标题：DuoFlow: 离线网页归档指南");
    expect(txt).toContain("来源：https://example.com/blog/archive");
    expect(txt).toContain("正文内容");
  });
});

function readBlobText(blob: Blob | undefined): Promise<string> {
  if (!blob) return Promise.resolve("");
  if (typeof blob.text === "function") return blob.text();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () => reject(reader.error ?? new Error("Failed to read blob"));
    reader.readAsText(blob);
  });
}

describe("save_page tool integration", () => {
  function setupRegistry() {
    const createdArtifacts: Array<{ kind: string; mimeType: string; name?: string; blob: Blob }> =
      [];
    const downloaded: Array<{ filename: string; size: number }> = [];
    const cdpCalls: Array<{ method: string; params: unknown }> = [];
    const renderHtmlToPdf = vi.fn(async () => new Uint8Array([0x25, 0x50, 0x44, 0x46]));
    const registry = new ToolRegistry();
    registerResearchTools(
      registry,
      vi.fn(async (_target, cmd) => {
        if ((cmd as { type: string }).type === "extractReadableContent") {
          return SAMPLE_EXTRACTED;
        }
        return {};
      }),
      {
        search: {
          search: vi.fn(),
          batchSearch: vi.fn(),
          extract: vi.fn(),
          listDomains: vi.fn(),
        } as never,
        pageAnnotations: {} as never,
        fetch: vi.fn(
          async () =>
            new Response(new Uint8Array([1, 2, 3]), {
              status: 200,
              headers: { "content-type": "image/png" },
            }),
        ) as typeof fetch,
        cdp: {
          acquire: vi.fn(async () => ({
            send: vi.fn(async (method: string, params?: unknown) => {
              cdpCalls.push({ method, params });
              if (method === "Page.printToPDF") {
                return { data: btoa("%PDF-1.4") };
              }
              return {};
            }),
            release: vi.fn(),
          })),
        },
        artifacts: {
          create: vi.fn(async (input) => {
            createdArtifacts.push(input);
            return { id: createId("artifact") };
          }),
        },
        downloadBlob: vi.fn(async (blob, filename) => {
          downloaded.push({ filename, size: blob.size });
          return 42;
        }),
        renderHtmlToPdf,
        runSubAgent: vi.fn(async () => ""),
      },
    );
    return { registry, createdArtifacts, downloaded, cdpCalls, renderHtmlToPdf };
  }

  async function invokeSavePage(registry: ToolRegistry, rawArgs: Record<string, unknown>) {
    const reg = registry.get("save_page");
    if (!reg) throw new Error("save_page not registered");
    const args = reg.normalizeArguments ? reg.normalizeArguments(rawArgs) : rawArgs;
    const call = ToolCallSchema.parse({
      id: createId("tool"),
      runId: createId("run"),
      name: "save_page",
      arguments: args,
      capability: reg.definition.capability,
      definitionDigest: "a".repeat(64),
      status: "planned",
      idempotencyKey: createId("tool"),
      createdAt: 1,
      updatedAt: 1,
    });
    return reg.execute(call, {
      site: "https://example.com",
      conversationId: createId("conversation"),
      target: {
        tabId: 11,
        frameId: 0,
        documentId: "doc-11",
        url: "https://example.com/blog/archive",
      },
    });
  }

  it("exports standalone HTML with embedded images, Markdown alias, TXT, page PDF, and reader PDF", async () => {
    const { registry, createdArtifacts, downloaded, cdpCalls, renderHtmlToPdf } = setupRegistry();

    // 1. Standalone HTML + direct download
    const htmlRes = await invokeSavePage(registry, { format: "html", download: true });
    const htmlObs = JSON.parse(htmlRes.observation);
    expect(htmlObs.ok).toBe(true);
    expect(htmlObs.format).toBe("html");
    expect(htmlObs.embeddedImages).toBe(1);
    expect(htmlObs.downloaded).toBe(true);
    expect(htmlObs.downloadId).toBe(42);
    expect(htmlRes.artifactIds).toHaveLength(1);
    expect(createdArtifacts[0]?.mimeType).toBe("text/html");
    expect(await readBlobText(createdArtifacts[0]?.blob)).toContain("data:image/png;base64,");
    expect(downloaded).toHaveLength(1);

    // 2. Markdown (via alias format: "markdown")
    const mdRes = await invokeSavePage(registry, {
      format: "markdown",
      output_path: "notes/guide",
    });
    const mdObs = JSON.parse(mdRes.observation);
    expect(mdObs.format).toBe("md");
    expect(mdObs.filename).toBe("guide.md");
    expect(createdArtifacts[1]?.mimeType).toBe("text/markdown");

    // 3. TXT
    const txtRes = await invokeSavePage(registry, { format: "txt" });
    const txtObs = JSON.parse(txtRes.observation);
    expect(txtObs.format).toBe("txt");
    expect(createdArtifacts[2]?.mimeType).toBe("text/plain");

    // 4. Full-page PDF (default scope for pdf -> page -> CDP Page.printToPDF)
    const pdfPageRes = await invokeSavePage(registry, { format: "pdf" });
    const pdfPageObs = JSON.parse(pdfPageRes.observation);
    expect(pdfPageObs.format).toBe("pdf");
    expect(pdfPageObs.scope).toBe("page");
    expect(cdpCalls.some((c) => c.method === "Page.printToPDF")).toBe(true);
    expect(createdArtifacts[3]?.mimeType).toBe("application/pdf");

    // 5. Article Reader PDF (scope: "article" -> renderHtmlToPdf)
    const pdfArticleRes = await invokeSavePage(registry, { format: "pdf", scope: "article" });
    const pdfArticleObs = JSON.parse(pdfArticleRes.observation);
    expect(pdfArticleObs.resolvedScope).toContain("reader-pdf");
    expect(renderHtmlToPdf).toHaveBeenCalledOnce();
    expect(createdArtifacts[4]?.mimeType).toBe("application/pdf");
  });
});
