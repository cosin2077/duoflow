import {
  AnnotationColorSchema,
  AnnotationIdSchema,
  type AnnotationRecord,
  AnnotationRecordSchema,
  domainError,
  ManagePageAnnotationsInputSchema,
  NewMemoryInputSchema,
  NewResearchAnchorSchema,
  ReadingAidResultSchema,
  ResearchAnchorIdSchema,
  TextQuoteAnchorSchema,
} from "@duoflow/contracts";
import { z } from "zod";

import type { RpcRouter } from "../../platform/messaging/router";
import type { DuoFlowDatabase } from "../../platform/storage/database";
import { PageAnnotationRepository, PageAnnotationService } from "./annotation-v3";
import { resolveAnnotationColor } from "./annotations";
import type { ResearchCompletionInput } from "./completion";
import { MemoryService } from "./memory";
import { ResearchAnchorService } from "./research-anchors";

const PageUrlSchema = z.string().url();

function toAnnotationRecord(
  record: import("@duoflow/contracts").PageAnnotationRecord,
): AnnotationRecord {
  if (record.target.kind !== "text") {
    throw domainError("UNSUPPORTED_PAGE", "Element annotation is not supported in text view");
  }
  const anchor = record.target.anchor;
  return AnnotationRecordSchema.parse({
    id: record.id,
    pageKey: record.pageKey,
    anchor: {
      exact: anchor.exact,
      prefix: anchor.prefix ?? "",
      suffix: anchor.suffix ?? "",
      start: anchor.startHint ?? 0,
      end: anchor.endHint ?? (anchor.startHint ?? 0) + anchor.exact.length,
    },
    color: resolveAnnotationColor(record.presentation.color),
    ...(record.content?.sections?.length
      ? { note: record.content.sections.map((section) => section.markdown).join("\n\n") }
      : {}),
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  });
}

export function registerResearchRoutes<T extends RpcRouter>(
  router: T,
  database: DuoFlowDatabase,
  now: () => number = Date.now,
  complete?: (input: ResearchCompletionInput) => Promise<{ text: string; model: string }>,
  memoryService?: MemoryService,
  onAnnotationsChanged?: (pageUrl: string, documentId?: string) => Promise<unknown>,
): T {
  const pageAnnotations = new PageAnnotationService(
    new PageAnnotationRepository(database, now),
    now,
    onAnnotationsChanged,
  );
  const memories = memoryService ?? new MemoryService(database, now);
  const researchAnchors = new ResearchAnchorService(database, now);
  const registered = router
    .register(
      "research.annotation.create",
      z
        .object({
          pageUrl: PageUrlSchema,
          anchor: TextQuoteAnchorSchema,
          color: AnnotationColorSchema,
          note: z.string().max(10_000).optional(),
        })
        .strict(),
      async ({ pageUrl, anchor, color, note }) => {
        const requestKey = `page-ui-create-${crypto.randomUUID()}`;
        const result = await pageAnnotations.applyBatch({
          changes: [
            {
              itemId: requestKey,
              op: "create",
              target: {
                kind: "text",
                anchor: {
                  exact: anchor.exact,
                  prefix: anchor.prefix,
                  suffix: anchor.suffix,
                  startHint: anchor.start,
                  endHint: anchor.end,
                },
              },
              presentation: {
                style: note === undefined ? "highlight" : "note",
                color,
              },
              ...(note === undefined ? {} : { content: { sections: [{ markdown: note }] } }),
              purpose: note === undefined ? "highlight" : "note",
            },
          ],
          requestKey,
          context: { pageUrl, ownerConvId: "page-ui", source: "user" },
        });
        const record = result.items[0]?.after;
        if (!record) throw domainError("INTERNAL", "Annotation create did not return a record");
        return toAnnotationRecord(record);
      },
    )
    .register(
      "research.annotation.list",
      z.object({ pageUrl: PageUrlSchema }).strict(),
      async ({ pageUrl }) =>
        (await pageAnnotations.list({ pageUrl })).items.map(toAnnotationRecord),
    )
    .register(
      "research.annotation.update",
      z
        .object({
          id: AnnotationIdSchema,
          pageUrl: PageUrlSchema,
          color: AnnotationColorSchema.optional(),
          note: z.string().max(10_000).optional(),
          expectedRevision: z.number().int().positive().optional(),
        })
        .strict(),
      async ({ id, pageUrl, color, note, expectedRevision }) => {
        const current = await pageAnnotations.get(id, pageUrl);
        // Preserve the stored V3 color verbatim (including "auto") when the caller sends none.
        const nextColor = color ?? current.presentation.color;
        const requestKey = `page-ui-update-${crypto.randomUUID()}`;
        const result = await pageAnnotations.applyBatch({
          changes: [
            {
              itemId: requestKey,
              op: "update",
              id,
              expectedRevision: expectedRevision ?? current.revision,
              patch: {
                presentation: {
                  style:
                    note === undefined
                      ? current.presentation.style
                      : note.trim()
                        ? "note"
                        : "highlight",
                  color: nextColor,
                },
                ...(note === undefined
                  ? {}
                  : note.trim()
                    ? {
                        content: { sections: [{ title: "注释", markdown: note }] },
                        purpose: "note",
                      }
                    : { content: null, purpose: "highlight" }),
              },
            },
          ],
          requestKey,
          context: { pageUrl, ownerConvId: "page-ui", source: "user" },
        });
        const updated = result.items[0]?.after;
        if (!updated) throw domainError("INTERNAL", "Annotation update did not return a record");
        return toAnnotationRecord(updated);
      },
    )
    .register(
      "research.annotation.delete",
      z.object({ id: AnnotationIdSchema, pageUrl: PageUrlSchema }).strict(),
      async ({ id, pageUrl }) => {
        const current = await pageAnnotations.get(id, pageUrl);
        const requestKey = `page-ui-delete-${crypto.randomUUID()}`;
        await pageAnnotations.applyBatch({
          changes: [
            {
              itemId: requestKey,
              op: "delete",
              id,
              expectedRevision: current.revision,
            },
          ],
          requestKey,
          context: { pageUrl, ownerConvId: "page-ui", source: "user" },
        });
        return { deleted: true };
      },
    )
    .register(
      "research.annotation.v3.manage",
      z
        .object({
          pageUrl: PageUrlSchema,
          ownerConvId: z.string().trim().min(1).max(512),
          documentId: z.string().trim().min(1).max(512).optional(),
          request: ManagePageAnnotationsInputSchema,
        })
        .strict(),
      async ({ pageUrl, ownerConvId, documentId, request }) => {
        const context = {
          pageUrl,
          ownerConvId,
          ...(documentId === undefined ? {} : { documentId }),
          source: "user" as const,
        };
        if (request.action === "preview_batch") {
          if (request.changesRef !== undefined) {
            throw domainError(
              "INVALID_MESSAGE",
              "changesRef requires the llm_process result store",
            );
          }
          return pageAnnotations.previewBatch({
            changes: request.changes,
            ...(request.requestKey === undefined ? {} : { requestKey: request.requestKey }),
            failureMode: request.failureMode,
            context,
          });
        }
        if (request.action === "apply_batch") {
          if (request.changesRef !== undefined) {
            throw domainError(
              "INVALID_MESSAGE",
              "changesRef requires the llm_process result store",
            );
          }
          return pageAnnotations.applyBatch({
            ...(request.changes === undefined ? {} : { changes: request.changes }),
            ...(request.planRef === undefined ? {} : { planRef: request.planRef }),
            ...(request.requestKey === undefined ? {} : { requestKey: request.requestKey }),
            ...(request.failureMode === undefined ? {} : { failureMode: request.failureMode }),
            context,
          });
        }
        if (request.action === "list") {
          return pageAnnotations.list({
            pageUrl,
            limit: request.limit,
            ...(request.cursor === undefined ? {} : { cursor: request.cursor }),
            ...(request.purpose === undefined ? {} : { purpose: request.purpose }),
            ...(request.groupId === undefined ? {} : { groupId: request.groupId }),
          });
        }
        if (request.action === "get") return pageAnnotations.get(request.id, pageUrl);
        if (request.action === "verify") {
          return pageAnnotations.verify({
            ...(request.ids === undefined ? {} : { ids: request.ids }),
            ...(request.operationId === undefined ? {} : { operationId: request.operationId }),
            expectedTargetRefs: request.expectedTargetRefs,
            pageUrl,
          });
        }
        if (request.action === "reconcile") {
          return pageAnnotations.reconcile(request.ids, pageUrl);
        }
        if (request.action === "reveal") return pageAnnotations.reveal(request.id, pageUrl);
        return pageAnnotations.undo({
          operationId: request.operationId,
          ...(request.itemIds === undefined ? {} : { itemIds: request.itemIds }),
          context,
        });
      },
    )
    .register(
      "research.annotation.v3.retry",
      z
        .object({
          pageUrl: PageUrlSchema,
          id: AnnotationIdSchema,
          expectedRevision: z.number().int().positive(),
          documentId: z.string().trim().min(1).max(512).optional(),
        })
        .strict(),
      async ({ pageUrl, id, expectedRevision, documentId }) => {
        if (!complete) {
          throw domainError("PROVIDER_ERROR", "阅读辅助重试不可用：未配置模型服务");
        }
        const current = await pageAnnotations.get(id, pageUrl);
        if (current.revision !== expectedRevision) {
          throw domainError("REVISION_CONFLICT", "标注已变化，请刷新后重试");
        }
        if (
          current.tombstone ||
          current.target.kind !== "text" ||
          (current.purpose !== "translation" && current.purpose !== "explanation")
        ) {
          throw domainError("INVALID_MESSAGE", "该标注不是可重试的翻译或解释记录");
        }
        const kind = current.purpose === "explanation" ? "explain" : "translate";
        const result = await complete(
          kind === "explain"
            ? { kind, text: current.target.anchor.exact, pageUrl }
            : {
                kind,
                text: current.target.anchor.exact,
                targetLanguage: "zh-CN",
                pageUrl,
              },
        );
        const content = {
          ...(current.content?.title === undefined ? {} : { title: current.content.title }),
          sections: [
            {
              title: kind === "explain" ? "解释" : "译文",
              markdown: result.text,
            },
          ],
          ...(current.content?.sources === undefined ? {} : { sources: current.content.sources }),
        };
        const requestKey = `page-ui-retry-${crypto.randomUUID()}`;
        const committed = await pageAnnotations.applyBatch({
          changes: [
            {
              itemId: requestKey,
              op: "update",
              id,
              expectedRevision,
              patch: { content },
            },
          ],
          requestKey,
          context: {
            pageUrl,
            ownerConvId: "page-ui",
            source: "translation",
            ...(documentId === undefined ? {} : { documentId }),
          },
        });
        const updated = committed.items[0]?.after;
        if (!updated) throw domainError("INTERNAL", "阅读辅助重试未写回标注记录");
        return updated;
      },
    )
    .register("research.memory.remember", NewMemoryInputSchema, (input) => memories.remember(input))
    .register(
      "research.memory.list",
      z.object({ pageUrl: PageUrlSchema }).strict(),
      ({ pageUrl }) => memories.relevantTo(pageUrl),
    )
    .register("research.anchor.create", NewResearchAnchorSchema, async (input) => {
      const created = await researchAnchors.create(input);
      await onAnnotationsChanged?.(input.pageUrl).catch(() => undefined);
      return created;
    })
    .register(
      "research.anchor.update-translation",
      z
        .object({
          id: ResearchAnchorIdSchema,
          pageUrl: PageUrlSchema,
          content: z.string().trim().min(1).max(100_000),
          model: z.string().trim().min(1).max(500),
          readingAid: ReadingAidResultSchema.nullable().optional(),
        })
        .strict(),
      async ({ id, pageUrl, content, model, readingAid }) => {
        const updated = await researchAnchors.updateTranslation(
          id,
          {
            content,
            model,
            ...(readingAid === undefined ? {} : { readingAid }),
          },
          pageUrl,
        );
        await onAnnotationsChanged?.(pageUrl).catch(() => undefined);
        return updated;
      },
    )
    .register(
      "research.anchor.list",
      z.object({ pageUrl: PageUrlSchema }).strict(),
      ({ pageUrl }) => researchAnchors.list(pageUrl),
    )
    .register(
      "research.library.list",
      z.object({ pageUrl: PageUrlSchema }).strict(),
      async ({ pageUrl }) => {
        const [siteAnnotations, siteResearchAnchors] = await Promise.all([
          pageAnnotations.listSite(pageUrl).then((items) => items.map(toAnnotationRecord)),
          researchAnchors.listSite(pageUrl),
        ]);
        return {
          annotations: siteAnnotations,
          researchAnchors: siteResearchAnchors,
        };
      },
    )
    .register(
      "research.anchor.delete",
      z.object({ id: ResearchAnchorIdSchema, pageUrl: PageUrlSchema }).strict(),
      async ({ id, pageUrl }) => {
        await researchAnchors.remove(id, pageUrl);
        await onAnnotationsChanged?.(pageUrl).catch(() => undefined);
        return { deleted: true };
      },
    );
  if (complete) {
    registered.register(
      "research.complete",
      z.discriminatedUnion("kind", [
        z
          .object({
            kind: z.literal("translate"),
            text: z.string().trim().min(1).max(100_000),
            targetLanguage: z.string().trim().min(1).max(100),
            pageUrl: PageUrlSchema,
            context: z
              .object({
                before: z.string().max(500).optional(),
                after: z.string().max(500).optional(),
                paragraph: z.string().max(3_000).optional(),
                title: z.string().max(500).optional(),
              })
              .strict()
              .optional(),
            bypassCache: z.boolean().optional(),
          })
          .strict(),
        z
          .object({
            kind: z.literal("explain"),
            text: z.string().trim().min(1).max(100_000),
            targetLanguage: z.string().trim().min(1).max(100).optional(),
            pageUrl: PageUrlSchema,
            context: z
              .object({
                before: z.string().max(500).optional(),
                after: z.string().max(500).optional(),
                paragraph: z.string().max(3_000).optional(),
                title: z.string().max(500).optional(),
              })
              .strict()
              .optional(),
            bypassCache: z.boolean().optional(),
          })
          .strict(),
        z
          .object({
            kind: z.literal("ask"),
            text: z.string().trim().min(1).max(100_000),
            question: z.string().trim().min(1).max(100_000),
            pageUrl: PageUrlSchema,
            context: z
              .object({
                before: z.string().max(500).optional(),
                after: z.string().max(500).optional(),
                paragraph: z.string().max(3_000).optional(),
                title: z.string().max(500).optional(),
              })
              .strict()
              .optional(),
          })
          .strict(),
      ]),
      complete,
    );
  }
  return registered;
}
