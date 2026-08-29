import {
  domainError,
  PageSourceReadRequestSchema,
  PageSourceSearchQuerySchema,
} from "@web-assist/contracts";
import { z } from "zod";

import type { RpcRouter } from "../../platform/messaging/router";
import type { PageSourceWorkspaceApi } from "./source";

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
      await authorize();
      const document = await requireDocument(tabId);
      return workspace.capture({ tabId, documentId: document.documentId });
    })
    .register("page.source.list", ListRequestSchema, async ({ tabId, documentId }) => {
      await authorize();
      return workspace.list({ tabId, ...(documentId === undefined ? {} : { documentId }) });
    })
    .register("page.source.search", PageSourceSearchQuerySchema, async (input) => {
      await authorize();
      return workspace.search(input);
    })
    .register("page.source.read", PageSourceReadRequestSchema, async (input) => {
      await authorize();
      return workspace.read(input);
    })
    .register("page.source.overlay.apply", OverlayApplySchema, async (input) => {
      await authorize();
      const document = await requireDocument(input.tabId);
      return workspace.applyOverlay({
        tabId: input.tabId,
        kind: input.kind,
        code: input.code,
        persistent: input.persistent,
        documentId: document.documentId,
        url: document.url,
        ...(input.urlPattern === undefined ? {} : { urlPattern: input.urlPattern }),
      });
    })
    .register("page.source.overlay.remove", OverlayIdSchema, async ({ id }) => {
      await authorize();
      return workspace.removeOverlay(id);
    })
    .register("page.source.overlay.list", OverlayListSchema, async ({ tabId, origin }) => {
      await authorize();
      return workspace.listOverlays({
        ...(tabId === undefined ? {} : { tabId }),
        ...(origin === undefined ? {} : { origin }),
      });
    })
    .register("page.source.overlay.toggle", OverlayToggleSchema, async ({ id, enabled }) => {
      await authorize();
      return workspace.setOverlayEnabled(id, enabled);
    });
}
