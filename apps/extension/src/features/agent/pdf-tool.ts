import { ArtifactIdSchema, domainError } from "@duoflow/contracts";
import { z } from "zod";
import type { DuoFlowDatabase } from "../../platform/storage/database";
import type { ArtifactService } from "../artifacts/service";
import { isPdfAttachment, type PdfReader, type PdfResult, pdfSummary } from "../pdf/attachment";
import type { ToolRegistry } from "../tools/registry";
import { defineTool, objectParameters } from "./tool-definition";

export type ReadUserPdf = (
  ref: string,
  conversationId?: string,
  signal?: AbortSignal,
) => Promise<PdfResult>;
export function createUserPdfAccess(
  db: DuoFlowDatabase,
  artifacts: Pick<ArtifactService, "get">,
  readPdf: PdfReader,
): ReadUserPdf {
  return async (ref, conversationId, signal) => {
    signal?.throwIfAborted();
    const id = ArtifactIdSchema.parse(ref);
    if (
      !conversationId ||
      !(await db.messages
        .where("conversationId")
        .equals(conversationId)
        .and((m) => m.role === "user" && m.artifactIds.includes(id))
        .first())
    )
      throw domainError("PERMISSION_DENIED", "仅能读取当前会话的用户 PDF 附件");
    const file = await artifacts.get(id);
    if (file?.kind !== "file" || !isPdfAttachment(file))
      throw domainError("NOT_FOUND", "未找到 PDF 附件");
    return readPdf(file, signal);
  };
}

const input = z
  .object({
    fileRef: ArtifactIdSchema,
    page: z.number().int().positive().default(1),
    offset: z.number().int().nonnegative().default(0),
    query: z.string().trim().min(1).max(200).optional(),
  })
  .strict();

export function readPdfPage(result: PdfResult, { page, offset, query }: z.infer<typeof input>) {
  const doc = result.document;
  const summary = pdfSummary(result);
  if (!doc || !result.status.readable) return { ok: false, summary, retryable: false };
  if (page > doc.pages.length)
    return { ok: false, summary, error: "页码超出已解析范围", availablePages: doc.pages.length };
  if (query) {
    const hits = [];
    const needle = query.toLowerCase();
    for (const p of doc.pages.slice(page - 1)) {
      const index = p.text.toLowerCase().indexOf(needle);
      if (index === -1) continue;
      if (hits.length === 20) return { ok: true, summary, hits, nextPage: p.pageNumber };
      hits.push({
        page: p.pageNumber,
        snippet: p.text.slice(Math.max(0, index - 80), index + query.length + 80),
      });
    }
    return { ok: true, summary, hits };
  }
  const text = doc.pages[page - 1]?.text ?? "";
  if (offset > text.length) return { ok: false, summary, error: "offset 超出本页长度" };
  let end = Math.min(text.length, offset + 12000);
  if (end < text.length && /[\uD800-\uDBFF]/u.test(text.charAt(end - 1))) end--;
  return {
    ok: true,
    summary,
    page,
    text: text.slice(offset, end),
    ...(text ? {} : { notice: "本页未提取到文字" }),
    ...(end < text.length
      ? { nextOffset: end }
      : page < doc.pages.length
        ? { nextPage: page + 1 }
        : {}),
  };
}

export function registerPdfTool(registry: ToolRegistry, read: ReadUserPdf) {
  registry.register(
    defineTool(
      "read_pdf_attachment",
      "读取当前会话上传的 PDF 附件正文。fileRef 传原始 artifact_ 编号。page 从 1 开始，长页按 nextOffset 续读。传 query 按关键词全文搜索，每页返回首个命中，按 nextPage 续查。",
      objectParameters(
        {
          fileRef: { type: "string" },
          page: { type: "integer", minimum: 1 },
          offset: { type: "integer", minimum: 0 },
          query: { type: "string", minLength: 1, maxLength: 200 },
        },
        ["fileRef"],
      ),
      {
        scope: "local",
        effect: "read",
        risk: "low",
        executor: "background",
        replay: "safe",
        permissions: ["storage"],
        runtime: { outputTrust: "local-file", timeoutMs: 120000, surfaces: ["agent"] },
      },
    ),
    async (call, ctx) => {
      if (ctx.surface === "subagent")
        throw domainError("PERMISSION_DENIED", "仅主 Agent 可读取聊天 PDF");
      const args = input.parse(call.arguments);
      const result = await read(args.fileRef, ctx.conversationId, ctx.signal);
      return { observation: JSON.stringify(readPdfPage(result, args)) };
    },
  );
}
