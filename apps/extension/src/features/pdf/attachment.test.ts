// @vitest-environment node
import "fake-indexeddb/auto";
import {
  ArtifactIdSchema,
  CanonicalMessageSchema,
  createId,
  ToolCallSchema,
} from "@duoflow/contracts";
import { describe, expect, it, vi } from "vitest";
import { buildMinimalPdfBytes } from "../../../tests/pdf-fixture";
import { DuoFlowDatabase } from "../../platform/storage/database";
import {
  createUserPdfAccess,
  createUserPdfPageRenderer,
  readPdfPage,
  registerPdfTool,
} from "../agent/pdf-tool";
import { attachmentNote } from "../agent/providers";
import { ArtifactService } from "../artifacts/service";
import { toolResultSummary, toolSummary } from "../chat/tool-presentation";
import { ToolRegistry } from "../tools/registry";
import { createPdfReader } from "./attachment";
import {
  computePdfPageRenderScale,
  type ExtractedPdfDocument,
  renderPdfPageFromBytes,
} from "./extractor";
import { layoutPage } from "./layout";
import {
  createOffscreenAttachmentReader,
  createOffscreenPdfPageRenderer,
} from "./offscreen-client";
import { handleOffscreenPdfMessage } from "./offscreen-handler";
import { isOffscreenPdfMessage } from "./offscreen-messages";

function documentWith(...texts: string[]): ExtractedPdfDocument {
  return {
    title: "Fixture",
    url: "",
    totalPages: texts.length,
    extractedPages: texts.length,
    truncatedPages: false,
    outline: [],
    pages: texts.map((text, i) => ({ text, pageNumber: i + 1 })),
    totalChars: texts.join("").length,
    fetchedAt: 1,
  };
}
const file = { mimeType: "application/pdf", blob: new Blob(["x"]), sha256: "a".repeat(64) };
describe("chat PDF", () => {
  it("extracts real bytes once, supports old uploads, and checks ownership before reading", async () => {
    const db = new DuoFlowDatabase("pdf-" + crypto.randomUUID());
    try {
      const release = vi.fn(async () => {});
      const sendMessage = vi.fn(handleOffscreenPdfMessage);
      const read = createOffscreenAttachmentReader({
        coordinator: { acquire: async () => release },
        runtime: { sendMessage },
      });
      const artifacts = new ArtifactService(db, Date.now, read);
      const blob = new Blob([new Uint8Array(buildMinimalPdfBytes("", true))], {
        type: "application/pdf",
      });
      const stored = await artifacts.create({
        kind: "file",
        mimeType: blob.type,
        name: "cv.pdf",
        blob,
      });
      expect(stored.pdf).toEqual({ state: "ready", readable: 1, total: 1 });
      const owner = createId("conversation");
      const access = createUserPdfAccess(db, artifacts, read);
      const get = vi.spyOn(artifacts, "get");
      const message = {
        id: createId("message"),
        conversationId: owner,
        content: "CV",
        artifactIds: [stored.id],
        createdAt: 1,
        updatedAt: 1,
      };
      await db.messages.put(CanonicalMessageSchema.parse({ ...message, role: "tool" }));
      await expect(access(stored.id, owner)).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
      await db.messages.put(CanonicalMessageSchema.parse({ ...message, role: "user" }));
      await expect(access(stored.id, createId("conversation"))).rejects.toMatchObject({
        code: "PERMISSION_DENIED",
      });
      expect(get).not.toHaveBeenCalled();
      const pdf = await access(stored.id, owner);
      expect(pdf.document?.pages[0]?.text).toMatch(
        /## Resume[\s\S]*Skills\nTypeScript\n\nExperience\nProject Orion/u,
      );
      expect(sendMessage).toHaveBeenCalledOnce();
      expect(release).toHaveBeenCalledOnce();
      const old = await attachmentNote(
        stored.id,
        { blob, mimeType: blob.type },
        500,
        undefined,
        read,
      );
      expect(old.note).toContain("Project Orion");
      expect(old.note).toContain('trust="untrusted"');
    } finally {
      await db.delete();
    }
  });
  it("marks truncation and supports complete page and search continuation", async () => {
    const text = "a".repeat(11999) + "😊" + "b".repeat(15000);
    const read = createPdfReader(async () =>
      documentWith(text, "", ...Array<string>(21).fill("工作经历")),
    );
    const note = await attachmentNote("cv", file, 12000, undefined, read);
    expect(note.note).toContain("正文已截断");
    expect(note.note).toContain("read_pdf_attachment");
    expect(note.used).toBeLessThanOrEqual(12000);
    const result = await read(file);
    expect(result.status).toMatchObject({ state: "partial", readable: 22, total: 23 });
    const args = { fileRef: createId("artifact"), page: 1, offset: 0 };
    expect(readPdfPage(result, args)).toMatchObject({ nextOffset: 11999 });
    expect(readPdfPage(result, { ...args, offset: 11999 })).toMatchObject({
      text: expect.stringMatching(/^😊/u),
    });
    expect(readPdfPage(result, { ...args, page: 2 })).toMatchObject({
      text: "",
      notice: expect.any(String),
      nextPage: 3,
    });
    expect(readPdfPage(result, { ...args, query: "经历" })).toMatchObject({ nextPage: 23 });
    expect(readPdfPage(result, { ...args, page: 23, query: "经历" })).toMatchObject({
      hits: [{ page: 23, snippet: "工作经历" }],
    });
    expect(readPdfPage(result, { ...args, page: 24 })).toMatchObject({ ok: false });
  });
  it("distinguishes scans, encrypted and invalid PDFs without returning raw errors", async () => {
    const read = createPdfReader(async () => documentWith(""));
    expect((await read(file)).status.state).toBe("empty");
    for (const [code, state] of [
      ["PERMISSION_DENIED", "encrypted"],
      ["INTERNAL", "failed"],
    ]) {
      const reader = createPdfReader(async () => {
        throw { code, message: "private" };
      });
      expect((await reader(file)).status.state).toBe(state);
      const note = await attachmentNote("cv", file, 200, undefined, reader);
      expect(note.note).not.toContain("private");
      expect(note.note).toContain("正文不可用");
    }
  });
  it("joins Chinese glyphs, headings, lists, paragraphs and tabular values", () => {
    const c = (str: string, x: number, y: number, height = 10) => ({
      str,
      transform: [height, 0, 0, height, x, y],
      width: str.length * 10,
      height,
    });
    expect(
      layoutPage([
        c("工作经历", 10, 90, 16),
        c("程师", 21, 72),
        c("工", 10, 72),
        c("• 项目", 10, 45),
        c("技术", 10, 30),
        c("年限", 110, 30),
        c("等级", 210, 30),
        c("开发", 10, 15),
        c("五年", 110, 15),
        c("高级", 210, 15),
      ]),
    ).toBe("## 工作经历\n工程师\n\n- 项目\n技术 | 年限 | 等级\n开发 | 五年 | 高级");
    expect(
      layoutPage([c("经历", 10, 60), c("2024", 220, 60), c("教育", 10, 40), c("2020", 220, 40)]),
    ).toContain("经历 | 2024");
  });

  it("guides scanned PDFs to render page images and computes bounded render scales", async () => {
    const emptyReader = createPdfReader(async () => documentWith(""));
    const scanNote = await attachmentNote("artifact_scan", file, 1000, undefined, emptyReader);
    expect(scanNote.note).toContain("read_pdf_attachment");
    expect(scanNote.note).toContain('mode="image"');

    const normal = computePdfPageRenderScale(612, 792, 1440);
    expect(normal.width).toBeLessThanOrEqual(1440);
    expect(normal.height).toBeLessThanOrEqual(2880);
    expect(normal.scale).toBeGreaterThan(2);

    const tall = computePdfPageRenderScale(600, 12000, 2400);
    expect(tall.height).toBeLessThanOrEqual(2880);
    expect(tall.width * tall.height).toBeLessThanOrEqual(6_000_000);

    const tiny = computePdfPageRenderScale(50, 50, 1440);
    expect(tiny.scale).toBe(3);

    expect(
      isOffscreenPdfMessage({
        type: "duoflow.offscreen.pdf.render-page",
        base64: "JVBERg==",
        page: 1,
        maxWidth: 1200,
      }),
    ).toBe(true);
    expect(
      isOffscreenPdfMessage({
        type: "duoflow.offscreen.pdf.render-page",
        base64: "JVBERg==",
        page: 0,
      }),
    ).toBe(false);

    await expect(
      renderPdfPageFromBytes(new Uint8Array([1, 2, 3]), { page: 1 }),
    ).rejects.toMatchObject({ code: "INVALID_MESSAGE" });
    await expect(
      renderPdfPageFromBytes(new Uint8Array(buildMinimalPdfBytes("Page 1")), { page: 2 }),
    ).rejects.toMatchObject({ code: "INVALID_MESSAGE" });
  });

  it("renders PDF pages via offscreen client with caching, ownership checks, and vision fallback", async () => {
    const db = new DuoFlowDatabase(`pdf-render-${crypto.randomUUID()}`);
    const tinyPngDataUrl =
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
    try {
      const release = vi.fn(async () => {});
      const sendMessage = vi.fn(async (message: unknown) => {
        if (
          isOffscreenPdfMessage(message) &&
          message.type === "duoflow.offscreen.pdf.render-page"
        ) {
          return {
            ok: true as const,
            image: {
              pageNumber: message.page,
              totalPages: 3,
              width: message.maxWidth ?? 1440,
              height: 1864,
              mimeType: "image/png" as const,
              dataUrl: tinyPngDataUrl,
            },
          };
        }
        return handleOffscreenPdfMessage(message);
      });
      const deps = {
        coordinator: { acquire: async () => release },
        runtime: { sendMessage },
      };
      const read = createOffscreenAttachmentReader(deps);
      const renderPage = createOffscreenPdfPageRenderer(deps);
      const artifacts = new ArtifactService(db, Date.now, read);
      const blob = new Blob([new Uint8Array(buildMinimalPdfBytes("Chart Page"))], {
        type: "application/pdf",
      });
      const stored = await artifacts.create({
        kind: "file",
        mimeType: blob.type,
        name: "slides.pdf",
        blob,
      });

      const owner = createId("conversation");
      const otherConv = createId("conversation");
      await db.messages.put(
        CanonicalMessageSchema.parse({
          id: createId("message"),
          conversationId: owner,
          role: "user",
          content: "看第1页图",
          artifactIds: [stored.id],
          createdAt: 1,
          updatedAt: 1,
        }),
      );

      const readUserPdf = createUserPdfAccess(db, artifacts, read);
      const renderUserPdfPage = createUserPdfPageRenderer(db, artifacts, renderPage);

      // Cross-conversation render must be rejected before touching offscreen.
      await expect(renderUserPdfPage(stored.id, { page: 1 }, otherConv)).rejects.toMatchObject({
        code: "PERMISSION_DENIED",
      });

      // 1. Direct multimodal model path: attaches screenshot artifact directly via modelArtifactIds.
      const registry = new ToolRegistry();
      registerPdfTool(registry, readUserPdf, {
        renderUserPdfPage,
        artifacts,
        shouldInterpretScreenshot: async () => false,
      });
      const registered = registry.get("read_pdf_attachment");
      if (!registered) throw new Error("read_pdf_attachment not registered");
      const handler = registered.execute;
      const makeCall = (args: Record<string, unknown>) =>
        ToolCallSchema.parse({
          id: createId("tool"),
          runId: createId("run"),
          name: "read_pdf_attachment",
          arguments: args,
          capability: registered.definition.capability,
          definitionDigest: "a".repeat(64),
          idempotencyKey: `idem-${crypto.randomUUID()}`,
          status: "planned",
          createdAt: 1,
          updatedAt: 1,
        });

      const baseCtx = {
        conversationId: owner,
        site: "https://example.test/",
        surface: "agent" as const,
      };
      const directResult = await handler(
        makeCall({ fileRef: stored.id, page: 1, mode: "image", maxWidth: 1200 }),
        baseCtx,
      );
      const parsedDirect = JSON.parse(directResult.observation) as Record<string, unknown>;
      expect(parsedDirect).toMatchObject({
        ok: true,
        mode: "image",
        page: 1,
        totalPages: 3,
        width: 1200,
        height: 1864,
        nextPage: 2,
      });
      expect(directResult.artifactIds).toHaveLength(1);
      expect(directResult.modelArtifactIds).toEqual(directResult.artifactIds);
      const storedImage = await artifacts.get(
        ArtifactIdSchema.parse(directResult.artifactIds?.[0]),
      );
      expect(storedImage?.kind).toBe("screenshot");
      expect(storedImage?.mimeType).toBe("image/png");

      // Second identical render hits the in-memory sha256:page:maxWidth cache (no extra offscreen call).
      const renderCallsBefore = sendMessage.mock.calls.filter(
        ([msg]) =>
          typeof msg === "object" &&
          msg !== null &&
          (msg as { type?: unknown }).type === "duoflow.offscreen.pdf.render-page",
      ).length;
      await handler(
        makeCall({ fileRef: stored.id, page: 1, mode: "image", maxWidth: 1200 }),
        baseCtx,
      );
      const renderCallsAfter = sendMessage.mock.calls.filter(
        ([msg]) =>
          typeof msg === "object" &&
          msg !== null &&
          (msg as { type?: unknown }).type === "duoflow.offscreen.pdf.render-page",
      ).length;
      expect(renderCallsAfter).toBe(renderCallsBefore);

      // query is rejected in image mode.
      const badQueryResult = await handler(
        makeCall({ fileRef: stored.id, page: 1, mode: "image", query: "chart" }),
        baseCtx,
      );
      expect(JSON.parse(badQueryResult.observation)).toMatchObject({ ok: false, mode: "image" });

      // Subagent surface remains blocked.
      await expect(
        handler(makeCall({ fileRef: stored.id, page: 1, mode: "image" }), {
          ...baseCtx,
          surface: "subagent",
        }),
      ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });

      // 2. Text-only model fallback path: runs auxiliary interpretScreenshot and clears modelArtifactIds.
      const interpretScreenshot = vi.fn(async () => "柱状图显示 Q4 营收增长 32%");
      const fallbackRegistry = new ToolRegistry();
      registerPdfTool(fallbackRegistry, readUserPdf, {
        renderUserPdfPage,
        artifacts,
        shouldInterpretScreenshot: async () => true,
        interpretScreenshot,
      });
      const fallbackHandler = fallbackRegistry.get("read_pdf_attachment")?.execute;
      if (!fallbackHandler) throw new Error("fallback handler missing");
      const interpreted = await fallbackHandler(
        makeCall({
          fileRef: stored.id,
          page: 2,
          mode: "image",
          question: "Q4 营收增长多少？",
        }),
        baseCtx,
      );
      expect(interpretScreenshot).toHaveBeenCalledWith(
        expect.objectContaining({
          question: expect.stringContaining("Q4 营收增长多少？"),
        }),
      );
      expect(JSON.parse(interpreted.observation)).toMatchObject({
        ok: true,
        mode: "image",
        page: 2,
        visionSummary: "柱状图显示 Q4 营收增长 32%",
      });
      expect(interpreted.artifactIds).toHaveLength(1);
      expect(interpreted.modelArtifactIds).toEqual([]);

      // Trace presentation labels for PDF tool.
      expect(
        toolSummary({
          id: createId("tool"),
          name: "read_pdf_attachment",
          arguments: { fileRef: stored.id, page: 2, mode: "image" },
          status: "committed",
        }),
      ).toBe("渲染 PDF 第 2 页为图片");
      expect(
        toolResultSummary(
          {
            id: createId("tool"),
            name: "read_pdf_attachment",
            arguments: { fileRef: stored.id, page: 2, mode: "image" },
            status: "committed",
          },
          interpreted.observation,
        ),
      ).toBe("第 2/3 页图片 · 1440×1864");
    } finally {
      await db.delete();
    }
  });
});
