import "fake-indexeddb/auto";
import { CanonicalMessageSchema, createId } from "@duoflow/contracts";
import { describe, expect, it, vi } from "vitest";
import { buildMinimalPdfBytes } from "../../../tests/pdf-fixture";
import { DuoFlowDatabase } from "../../platform/storage/database";
import { createUserPdfAccess, readPdfPage } from "../agent/pdf-tool";
import { attachmentNote } from "../agent/providers";
import { ArtifactService } from "../artifacts/service";
import { createPdfReader } from "./attachment";
import type { ExtractedPdfDocument } from "./extractor";
import { layoutPage } from "./layout";
import { createOffscreenAttachmentReader } from "./offscreen-client";
import { handleOffscreenPdfMessage } from "./offscreen-handler";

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
});
