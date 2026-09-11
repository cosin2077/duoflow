import {
  domainError,
  type PageTarget,
  type ReadingAidCandidateSchema,
  ReadingAidPatchSchema,
  ResearchAnchorIdSchema,
  ResearchAnchorRecordSchema,
  TextQuoteAnchorSchema,
  type ToolCall,
  type ToolCapability,
} from "@web-assist/contracts";
import { z } from "zod";

import type { WebAssistDatabase } from "../../platform/storage/database";
import type { ReadingAidLocation } from "../research/reading-aids";
import { ReadingAidService } from "../research/reading-aids";
import { normalizePageKey } from "../research/text-quote";
import type { ToolExecutionContext, ToolRegistry } from "../tools/registry";
import { toolAbortSignal } from "../tools/registry";
import type { PageCommandSender } from "./page-tools";
import { defineTool, objectParameters } from "./tool-definition";

const ReadingAidActionSchema = z.enum(["preview_batch", "apply_batch", "list", "update", "delete"]);

const ManageReadingAidsSchema = z
  .object({
    action: ReadingAidActionSchema,
    items: z.array(z.unknown()).max(30).optional(),
    id: z.string().trim().min(1).max(200).optional(),
    ids: z.array(z.string().trim().min(1).max(200)).max(30).optional(),
    patch: z.unknown().optional(),
    // Kept for upstream contract compatibility. Dispatcher grants are authoritative.
    confirmed: z.boolean().optional(),
  })
  .strict();

const readingAidCapability = {
  scope: "page",
  effect: "reversible-write",
  risk: "medium",
  executor: "background",
  replay: "reconcile",
  permissions: [],
  runtime: { outputTrust: "trusted-status", timeoutMs: 30_000, surfaces: ["agent", "page-ui"] },
} as const;

const readingAidReadCapability: ToolCapability = {
  scope: "page",
  effect: "read",
  risk: "low",
  executor: "background",
  replay: "safe",
  permissions: [],
};

const readingAidWriteActions = new Set<z.infer<typeof ReadingAidActionSchema>>([
  "apply_batch",
  "update",
  "delete",
]);

function classifyReadingAidCapability(call: ToolCall): ToolCapability {
  const action = z
    .object({ action: ReadingAidActionSchema })
    .passthrough()
    .safeParse(call.arguments);
  return action.success && !readingAidWriteActions.has(action.data.action)
    ? readingAidReadCapability
    : {
        scope: readingAidCapability.scope,
        effect: readingAidCapability.effect,
        risk: readingAidCapability.risk,
        executor: readingAidCapability.executor,
        replay: readingAidCapability.replay,
        permissions: [...readingAidCapability.permissions],
      };
}

function requiresReadingAidApproval(call: ToolCall): boolean {
  const parsed = z
    .object({ action: ReadingAidActionSchema })
    .passthrough()
    .safeParse(call.arguments);
  return parsed.success && readingAidWriteActions.has(parsed.data.action);
}

function requirePageTarget(context: ToolExecutionContext): PageTarget & { documentId: string } {
  const target = context.target;
  if (!target?.documentId) {
    throw domainError("STALE_TARGET", "The target page is not bound to a live document");
  }
  return { ...target, documentId: target.documentId };
}

function pageKeyForTarget(context: ToolExecutionContext, target: PageTarget): string {
  try {
    return normalizePageKey(target.url ?? context.site);
  } catch {
    throw domainError("INVALID_MESSAGE", "The target page URL is invalid");
  }
}

function locateWithPage(
  send: PageCommandSender,
  target: PageTarget,
): (
  candidate: z.infer<typeof ReadingAidCandidateSchema>,
  pageKey: string,
) => Promise<ReadingAidLocation> {
  return async (candidate) => {
    try {
      const anchor = TextQuoteAnchorSchema.parse(
        await send(target, { type: "resolveTextQuote", text: candidate.text }),
      );
      return { status: "found", anchor };
    } catch {
      return { status: "missing", error: "原文无法在当前页面唯一定位" };
    }
  };
}

function previewObservation(result: Awaited<ReturnType<ReadingAidService["previewBatch"]>>) {
  if (!result.ok) return result;
  return {
    ok: true,
    pageKey: result.pageKey,
    summary: result.summary,
    items: result.items.map((item) => ({
      index: item.index,
      status: item.status,
      ...(item.candidate === undefined ? {} : { text: item.candidate.text.slice(0, 120) }),
      ...(item.operation === undefined ? {} : { operation: item.operation }),
      ...(item.existingId === undefined ? {} : { existingId: item.existingId }),
      ...(item.error === undefined ? {} : { error: item.error }),
    })),
  };
}

function applyObservation(result: Awaited<ReturnType<ReadingAidService["applyBatch"]>>) {
  if (!result.ok) return result;
  return {
    ok: true,
    pageKey: result.pageKey,
    saved: result.saved,
    added: result.added,
    updated: result.updated,
    rendered: result.rendered,
    renderFailed: result.renderFailed,
    ...(result.cancelled ? { cancelled: true } : {}),
    renderFailures: result.renderFailures,
    summary: result.summary,
    items: result.items.map(({ record, operation }) => ({
      id: record.id,
      kind: record.kind,
      text: record.anchor.exact.slice(0, 120),
      operation,
    })),
  };
}

function recordObservation(record: z.infer<typeof ResearchAnchorRecordSchema>) {
  return {
    id: record.id,
    kind: record.kind,
    text: record.anchor.exact.slice(0, 120),
    ...(record.kind === "translation" || record.kind === "explanation"
      ? {
          translation: (record.translation ?? record.content ?? "").slice(0, 160),
          explanation: (record.explanation ?? "").slice(0, 240),
          batchId: record.batchId ?? "",
        }
      : {}),
  };
}

export function registerReadingAidTools(
  registry: ToolRegistry,
  send: PageCommandSender,
  database: WebAssistDatabase,
): ToolRegistry {
  const service = new ReadingAidService(database);
  const definition = defineTool(
    "manage_reading_aids",
    "预检、批量应用和管理当前页面的持久化翻译/解释卡片。理解全文时必须先 preview_batch，再 apply_batch；不要用 run_js/create_ui 冒充 Reading Aid。preview_batch/list 只读，apply_batch/update/delete 由运行时一次性请求用户授权。",
    objectParameters(
      {
        action: {
          type: "string",
          enum: ["preview_batch", "apply_batch", "list", "update", "delete"],
        },
        items: {
          type: "array",
          maxItems: 30,
          items: {
            type: "object",
            properties: {
              kind: { type: "string", enum: ["translation", "explanation"] },
              text: { type: "string", maxLength: 12_000 },
              before: { type: "string", maxLength: 500 },
              after: { type: "string", maxLength: 500 },
              translation: { type: "string", maxLength: 8_000 },
              explanation: { type: "string", maxLength: 12_000 },
              sources: { type: "array", maxItems: 5, items: { type: "object" } },
              context: { type: "object" },
              source: { type: "string", enum: ["selection", "selection-bar", "agent"] },
            },
            required: ["kind", "text", "explanation"],
            additionalProperties: false,
          },
        },
        id: { type: "string", maxLength: 200 },
        ids: { type: "array", maxItems: 30, items: { type: "string", maxLength: 200 } },
        patch: { type: "object" },
        confirmed: { type: "boolean" },
      },
      ["action"],
    ),
    readingAidCapability,
  );

  return registry.register(
    definition,
    async (call, context) => {
      const input = ManageReadingAidsSchema.parse(call.arguments);
      const items = input.items ?? [];

      if (input.action === "list") {
        const records = await service.list(context.site);
        return {
          observation: JSON.stringify({
            ok: true,
            count: records.length,
            items: records.map(recordObservation),
          }),
        };
      }

      const target = requirePageTarget(context);

      if (input.action === "preview_batch") {
        if (!target) throw domainError("STALE_TARGET", "The target page is not bound");
        const targetPageKey = pageKeyForTarget(context, target);
        const result = await service.previewBatch({
          pageUrl: context.site,
          items,
          locate: locateWithPage(send, target),
        });
        if (result.ok && result.pageKey !== targetPageKey) {
          throw domainError("STALE_TARGET", "The target page changed during preview");
        }
        return { observation: JSON.stringify(previewObservation(result)) };
      }

      if (context.approvalGranted !== true) {
        throw domainError("APPROVAL_REQUIRED", "阅读辅助写操作需要用户授权");
      }

      if (input.action === "apply_batch") {
        const targetPageKey = pageKeyForTarget(context, target);
        const result = await service.applyBatch({
          pageUrl: context.site,
          items,
          documentId: target.documentId,
          locate: locateWithPage(send, target),
          isCurrent: ({ pageKey, documentId }) =>
            pageKey === targetPageKey && documentId === target.documentId,
          render: async (record, anchor) => {
            const parsed = ResearchAnchorRecordSchema.parse({ ...record, anchor });
            await send(target, { type: "renderReadingAid", record: parsed });
          },
          signal: toolAbortSignal(context, 30_000),
        });
        return { observation: JSON.stringify(applyObservation(result)) };
      }

      if (input.action === "update") {
        if (!input.id) throw domainError("INVALID_MESSAGE", "update 需要 id");
        const record = await service.update(ResearchAnchorIdSchema.parse(input.id), {
          pageUrl: context.site,
          patch: ReadingAidPatchSchema.parse(input.patch ?? {}),
        });
        await send(target, { type: "renderReadingAid", record });
        return { observation: JSON.stringify({ ok: true, record: recordObservation(record) }) };
      }

      const ids = [...new Set([...(input.ids ?? []), ...(input.id ? [input.id] : [])])].slice(
        0,
        30,
      );
      if (ids.length === 0) throw domainError("INVALID_MESSAGE", "delete 需要 ids 或 id");
      let deleted = 0;
      let missing = 0;
      const deletedIds: string[] = [];
      for (const id of ids) {
        try {
          await service.delete(ResearchAnchorIdSchema.parse(id), context.site);
          deleted += 1;
          deletedIds.push(id);
        } catch (error) {
          if (
            error instanceof Error &&
            "code" in error &&
            (error as { code?: string }).code === "STALE_TARGET"
          ) {
            missing += 1;
            continue;
          }
          throw error;
        }
      }
      if (deletedIds.length > 0) {
        await send(target, { type: "clearReadingAid", ids: deletedIds });
      }
      return { observation: JSON.stringify({ ok: true, deleted, missing }) };
    },
    classifyReadingAidCapability,
    requiresReadingAidApproval,
  );
}
