import {
  createId,
  domainError,
  RequestIdSchema,
  type RpcRequest,
  RpcRequestSchema,
  type RpcResponse,
} from "@web-assist/contracts";
import { z } from "zod";

import type { BackgroundMessageSender } from "../../platform/messaging/background-handler";
import { RpcRouter } from "../../platform/messaging/router";
import { isTrustedExtensionPage } from "./access";
import { PublicSettingsPatchSchema, type PublicSettingsSnapshot } from "./public";

export interface PublicSettingsRouteStore {
  getPublicSnapshot(): Promise<PublicSettingsSnapshot>;
  savePublicSettings(input: unknown): Promise<PublicSettingsSnapshot>;
}

export interface PublicSettingsDocumentBinding {
  tabId: number;
  frameId: number;
  documentId: string;
  chromeDocumentId?: string;
  url: string;
}

export interface PublicSettingsSenderContext {
  tabId: number;
  frameId: number;
  documentId: string;
  origin: string;
}

function responseError(
  request: RpcRequest,
  code: "INVALID_MESSAGE" | "PERMISSION_DENIED",
  message: string,
): RpcResponse {
  return {
    version: 1,
    id: request.id,
    ok: false,
    error: domainError(code, message),
  };
}

function webOrigin(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  try {
    const url = new URL(value);
    if (!((url.protocol === "https:" || url.protocol === "http:") && url.host)) return undefined;
    return url.origin;
  } catch {
    return undefined;
  }
}

export function bindPublicSettingsSender(
  sender: BackgroundMessageSender,
  extensionId: string,
  getDocument: (tabId: number, frameId: number) => PublicSettingsDocumentBinding | undefined,
): PublicSettingsSenderContext | undefined {
  const tabId = sender.tab?.id;
  const frameId = sender.frameId;
  const documentId = sender.documentId;
  const origin = webOrigin(sender.url);
  if (
    sender.id !== extensionId ||
    tabId === undefined ||
    !Number.isInteger(tabId) ||
    frameId === undefined ||
    !Number.isInteger(frameId) ||
    frameId < 0 ||
    documentId === undefined ||
    documentId.length === 0 ||
    origin === undefined
  ) {
    return undefined;
  }

  const binding = getDocument(tabId, frameId);
  if (
    binding === undefined ||
    binding.tabId !== tabId ||
    binding.frameId !== frameId ||
    binding.documentId.length === 0 ||
    binding.chromeDocumentId !== documentId ||
    webOrigin(binding.url) !== origin
  ) {
    return undefined;
  }
  return { tabId, frameId, documentId, origin };
}

export function registerPublicSettingsRoutes<T extends RpcRouter>(
  router: T,
  settings: PublicSettingsRouteStore,
): T {
  return router
    .register("settings.public.get", z.object({}).strict(), () => settings.getPublicSnapshot())
    .register(
      "settings.public.patch",
      z.object({ patch: PublicSettingsPatchSchema }).strict(),
      ({ patch }) => settings.savePublicSettings(patch),
    );
}

export function createPublicSettingsMessageRoute({
  extensionId,
  getDocument,
  store,
  router,
}: {
  extensionId: string;
  getDocument(tabId: number, frameId: number): PublicSettingsDocumentBinding | undefined;
  store: PublicSettingsRouteStore;
  router?: RpcRouter;
}): (request: RpcRequest, sender: BackgroundMessageSender) => Promise<RpcResponse> {
  const publicRouter = registerPublicSettingsRoutes(router ?? new RpcRouter(), store);
  return async (request, sender) => {
    const parsedRequest = RpcRequestSchema.safeParse(request);
    if (!parsedRequest.success) {
      return {
        version: 1,
        id: RequestIdSchema.parse(createId("request")),
        ok: false,
        error: domainError("INVALID_MESSAGE", "Invalid RPC request"),
      };
    }
    // The side panel and options page have no content-document binding, but they are
    // the surfaces that must still read and save this public projection.
    if (
      bindPublicSettingsSender(sender, extensionId, getDocument) === undefined &&
      !isTrustedExtensionPage(sender, extensionId)
    ) {
      return responseError(
        parsedRequest.data,
        "PERMISSION_DENIED",
        "This operation requires the current content document",
      );
    }
    return publicRouter.dispatch(parsedRequest.data);
  };
}
