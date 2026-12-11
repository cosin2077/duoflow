import {
  type AnnotationColor,
  type AnnotationRecord,
  AnnotationRecordSchema,
  type NewResearchAnchor,
  type PageAnnotationChange,
  type PageAnnotationRecord,
  PageAnnotationRecordSchema,
  type ReadingAidResult,
  type ResearchAnchorRecord,
  ResearchAnchorRecordSchema,
  type TextQuoteAnchor,
} from "@duoflow/contracts";
import { z } from "zod";

import { createChromeRpcClient } from "../../platform/messaging/client";
import { requireV3Color, resolveAnnotationColor } from "./annotations";
import type { ResearchCompletionInput, ResearchCompletionResult } from "./completion";
import { streamTranslation } from "./translation-stream";

function toAnnotationRecord(record: PageAnnotationRecord): AnnotationRecord {
  if (record.target.kind !== "text") throw new Error("Element annotations are not exposed here");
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

export interface ResearchSource {
  listPageAnnotations(pageUrl: string): Promise<PageAnnotationRecord[]>;
  updatePageAnnotation(
    record: PageAnnotationRecord,
    patch: Extract<PageAnnotationChange, { op: "update" }>["patch"],
  ): Promise<PageAnnotationRecord>;
  listAnnotations(pageUrl: string): Promise<AnnotationRecord[]>;
  listResearchAnchors(pageUrl: string): Promise<ResearchAnchorRecord[]>;
  listLibrary(pageUrl: string): Promise<{
    annotations: AnnotationRecord[];
    researchAnchors: ResearchAnchorRecord[];
  }>;
  createAnnotation(input: {
    pageUrl: string;
    anchor: TextQuoteAnchor;
    color: AnnotationColor;
    note?: string;
  }): Promise<AnnotationRecord>;
  createAnnotationBatch(input: {
    pageUrl: string;
    items: Array<{ anchor: TextQuoteAnchor; color: AnnotationColor; note?: string }>;
  }): Promise<AnnotationRecord[]>;
  updateAnnotation(
    id: AnnotationRecord["id"],
    input: { color?: AnnotationColor; note?: string; expectedRevision?: number },
    pageUrl: string,
  ): Promise<AnnotationRecord>;
  deleteAnnotation(id: AnnotationRecord["id"], pageUrl: string): Promise<void>;
  createResearchAnchor(input: NewResearchAnchor): Promise<ResearchAnchorRecord>;
  updateResearchTranslation(
    id: ResearchAnchorRecord["id"],
    input: {
      content: string;
      model: string;
      readingAid?: ReadingAidResult | null;
    },
    pageUrl: string,
  ): Promise<ResearchAnchorRecord>;
  deleteResearchAnchor(id: ResearchAnchorRecord["id"], pageUrl: string): Promise<void>;
  complete(input: ResearchCompletionInput): Promise<ResearchCompletionResult>;
  completeStreaming?(
    input: ResearchCompletionInput,
    onContent: (text: string) => void,
    signal?: AbortSignal,
  ): Promise<ResearchCompletionResult>;
}

export const chromeResearchSource: ResearchSource = {
  async listPageAnnotations(pageUrl) {
    const client = createChromeRpcClient();
    const records: PageAnnotationRecord[] = [];
    let cursor: string | undefined;
    do {
      const page = z
        .object({
          items: z.array(PageAnnotationRecordSchema),
          nextCursor: z.string().nullable(),
        })
        .strict()
        .parse(
          await client.call("research.annotation.v3.manage", {
            pageUrl,
            ownerConvId: "page-ui",
            request: { action: "list", limit: 100, ...(cursor ? { cursor } : {}) },
          }),
        );
      records.push(...page.items);
      cursor = page.nextCursor ?? undefined;
    } while (cursor !== undefined && records.length < 5_000);
    return records;
  },
  async updatePageAnnotation(record, patch) {
    const requestKey = `page-ui-update-${crypto.randomUUID()}`;
    const result = z
      .object({
        ok: z.literal(true),
        saved: z.literal(true),
        items: z.array(
          z.object({ id: z.string(), after: PageAnnotationRecordSchema.nullable() }).passthrough(),
        ),
      })
      .passthrough()
      .parse(
        await createChromeRpcClient().call("research.annotation.v3.manage", {
          pageUrl: record.pageKey,
          ownerConvId: "page-ui",
          request: {
            action: "apply_batch",
            requestKey,
            changes: [
              {
                itemId: requestKey,
                op: "update",
                id: record.id,
                expectedRevision: record.revision,
                patch,
              },
            ],
            failureMode: "all_or_nothing",
          },
        }),
      );
    const updated = result.items.find(({ id }) => id === record.id)?.after;
    if (!updated) throw new Error("标注更新未返回最新记录");
    return updated;
  },
  async listAnnotations(pageUrl) {
    const result = await createChromeRpcClient().call<unknown[]>("research.annotation.list", {
      pageUrl,
    });
    return result.map((annotation) => AnnotationRecordSchema.parse(annotation));
  },
  async createAnnotation(input) {
    return AnnotationRecordSchema.parse(
      await createChromeRpcClient().call("research.annotation.create", input),
    );
  },
  async createAnnotationBatch({ pageUrl, items }) {
    if (items.length === 0) throw new Error("Annotation batch is empty");
    const requestKey = `page-ui-create-${crypto.randomUUID()}`;
    const groupId = items.length > 1 ? `ann_group_${crypto.randomUUID()}` : undefined;
    const changes: PageAnnotationChange[] = items.map((item, index) => ({
      itemId: `selection_${index + 1}`,
      op: "create",
      target: {
        kind: "text",
        anchor: {
          exact: item.anchor.exact,
          prefix: item.anchor.prefix,
          suffix: item.anchor.suffix,
          startHint: item.anchor.start,
          endHint: item.anchor.end,
        },
      },
      presentation: {
        style: item.note === undefined ? "highlight" : "note",
        color: requireV3Color(item.color),
      },
      ...(item.note === undefined
        ? {}
        : { content: { sections: [{ title: "注释", markdown: item.note }] } }),
      purpose: item.note === undefined ? "highlight" : "note",
      ...(groupId === undefined ? {} : { groupId }),
    }));
    const result = z
      .object({
        saved: z.literal(true),
        items: z.array(z.object({ after: PageAnnotationRecordSchema.nullable() }).passthrough()),
      })
      .passthrough()
      .parse(
        await createChromeRpcClient().call("research.annotation.v3.manage", {
          pageUrl,
          ownerConvId: "page-ui",
          request: {
            action: "apply_batch",
            requestKey,
            failureMode: "all_or_nothing",
            changes,
          },
        }),
      );
    return result.items.map(({ after }) => {
      if (!after) throw new Error("Annotation batch did not return a saved record");
      return toAnnotationRecord(after);
    });
  },
  async listResearchAnchors(pageUrl) {
    const result = await createChromeRpcClient().call<unknown[]>("research.anchor.list", {
      pageUrl,
    });
    return result.map((record) => ResearchAnchorRecordSchema.parse(record));
  },
  async listLibrary(pageUrl) {
    const result = z
      .object({
        annotations: z.array(AnnotationRecordSchema),
        researchAnchors: z.array(ResearchAnchorRecordSchema),
      })
      .strict()
      .parse(
        await createChromeRpcClient().call("research.library.list", {
          pageUrl,
        }),
      );
    return result;
  },
  async updateAnnotation(id, input, pageUrl) {
    return AnnotationRecordSchema.parse(
      await createChromeRpcClient().call("research.annotation.update", { id, pageUrl, ...input }),
    );
  },
  async deleteAnnotation(id, pageUrl) {
    await createChromeRpcClient().call("research.annotation.delete", { id, pageUrl });
  },
  async createResearchAnchor(input) {
    return ResearchAnchorRecordSchema.parse(
      await createChromeRpcClient().call("research.anchor.create", input),
    );
  },
  async updateResearchTranslation(id, input, pageUrl) {
    return ResearchAnchorRecordSchema.parse(
      await createChromeRpcClient().call("research.anchor.update-translation", {
        id,
        pageUrl,
        ...input,
      }),
    );
  },
  async deleteResearchAnchor(id, pageUrl) {
    await createChromeRpcClient().call("research.anchor.delete", { id, pageUrl });
  },
  async completeStreaming(input, onContent, signal) {
    return input.kind === "ask"
      ? createChromeRpcClient().call("research.complete", input)
      : streamTranslation(input, onContent, undefined, signal);
  },
  async complete(input) {
    return createChromeRpcClient().call("research.complete", input);
  },
};
