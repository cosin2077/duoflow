import {
  DomainErrorSchema,
  domainError,
  PageSourceReadRequestSchema,
  PageSourceSearchQuerySchema,
} from "@web-assist/contracts";
import { z } from "zod";

import type { RpcRouter } from "../../platform/messaging/router";
import type { PageSourceWorkspaceApi } from "./source";

function toPageSourceDomainError(error: unknown): never {
  if (DomainErrorSchema.safeParse(error).success) throw error;
  const message =
    error instanceof Error && error.message.trim()
      ? error.message.trim()
      : "页面源码操作失败";
  throw domainError("INTERNAL", message);
}

const TabIdSchema = z.number().int().nonnegative();
const TabRequestSchema = z.object({ tabId: TabIdSchema }).strict();
const ListRequestSchema = z
  .object({ tabId: TabIdSchema, documentId: z.string().min(1).optional() })
  .strict();
const OverlayApplySchema = z
  .object({
    tabId: TabIdSchema,
    kind: z.enum(["css", "javascript"]),
    code: z.string().min(1).max(500_000),
    persistent: z.boolean(),
    urlPattern: z.string().min(1).max(4_000).optional(),
  })
  .strict();
const OverlayIdSchema = z.object({ id: z.string().min(1) }).strict();
const OverlayToggleSchema = z.object({ id: z.string().min(1), enabled: z.boolean() }).strict();
const OverlayListSchema = z
  .object({ tabId: TabIdSchema.optional(), origin: z.string().url().optional() })
  .strict();

interface BoundDocument {
  documentId: string;
  url: string;
}

export function registerPageSourceRoutes<T extends RpcRouter>(
  router: T,
  workspace: Pick<
    PageSourceWorkspaceApi,
    | "capture"
    | "list"
    | "search"
    | "read"
    | "applyOverlay"
    | "removeOverlay"
    | "listOverlays"
    | "setOverlayEnabled"
  >,
  resolveDocument: (tabId: number) => Promise<BoundDocument | undefined>,
  authorize: () => Promise<void> = async () => undefined,
): T {
  const requireDocument = async (tabId: number) => {
    const document = await resolveDocument(tabId);
    if (!document) throw domainError("STALE_TARGET", "The selected tab has no bound document");
    return document;
  };
  return router
    .register("page.source.capture", TabRequestSchema, async ({ tabId }) => {
      try {
        await authorize();
        const document = await requireDocument(tabId);
        return await workspace.capture({ tabId, documentId: document.documentId });
      } catch (error) {
        toPageSourceDomainError(error);
      }
    })
    .register("page.source.list", ListRequestSchema, async ({ tabId, documentId }) => {
      try {
        await authorize();
        return await workspace.list({
          tabId,
          ...(documentId === undefined ? {} : { documentId }),
        });
      } catch (error) {
        toPageSourceDomainError(error);
      }
    })
    .register("page.source.search", PageSourceSearchQuerySchema, async (input) => {
      try {
        await authorize();
        return await workspace.search(input);
      } catch (error) {
        toPageSourceDomainError(error);
      }
    })
    .register("page.source.read", PageSourceReadRequestSchema, async (input) => {
      try {
        await authorize();
        return await workspace.read(input);
      } catch (error) {
        toPageSourceDomainError(error);
      }
    })
    .register("page.source.overlay.apply", OverlayApplySchema, async (input) => {
      try {
        await authorize();
        const document = await requireDocument(input.tabId);
        return await workspace.applyOverlay({
          tabId: input.tabId,
          kind: input.kind,
          code: input.code,
          persistent: input.persistent,
          documentId: document.documentId,
          url: document.url,
          ...(input.urlPattern === undefined ? {} : { urlPattern: input.urlPattern }),
        });
      } catch (error) {
        toPageSourceDomainError(error);
      }
    })
    .register("page.source.overlay.remove", OverlayIdSchema, async ({ id }) => {
      try {
        await authorize();
        return await workspace.removeOverlay(id);
      } catch (error) {
        toPageSourceDomainError(error);
      }
    })
    .register("page.source.overlay.list", OverlayListSchema, async ({ tabId, origin }) => {
      try {
        await authorize();
        return await workspace.listOverlays({
          ...(tabId === undefined ? {} : { tabId }),
          ...(origin === undefined ? {} : { origin }),
        });
      } catch (error) {
        toPageSourceDomainError(error);
      }
    })
    .register("page.source.overlay.toggle", OverlayToggleSchema, async ({ id, enabled }) => {
      try {
        await authorize();
        return await workspace.setOverlayEnabled(id, enabled);
      } catch (error) {
        toPageSourceDomainError(error);
      }
    });
}
