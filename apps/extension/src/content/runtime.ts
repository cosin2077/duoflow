import { domainError, RpcRequestSchema, type RpcResponse } from "@web-assist/contracts";
import { z } from "zod";

import { PageCommandSchema, PageControlError } from "../features/page-control/types";
import { createChromeRpcClient } from "../platform/messaging/client";
import { RpcRouter } from "../platform/messaging/router";
import { createDocumentIdentity, type DocumentIdentity } from "./document-identity";
import { ContentPageExecutor } from "./executor";

const PageExecuteParamsSchema = z
  .object({ documentId: z.string().min(1), command: PageCommandSchema })
  .strict();

export interface InstalledContentExecutor {
  identity: DocumentIdentity;
  executor: ContentPageExecutor;
  dispose(): void;
}

export function createContentMessageHandler(
  identity: DocumentIdentity,
  dispatchPageRequest: (message: unknown) => Promise<RpcResponse>,
) {
  return (message: unknown): Promise<RpcResponse> | undefined => {
    const parsed = RpcRequestSchema.safeParse(message);
    if (!parsed.success) return undefined;
    if (parsed.data.method === "document.identity") {
      return Promise.resolve({
        version: 1,
        id: parsed.data.id,
        ok: true,
        value: identity,
      });
    }
    if (parsed.data.method !== "page.execute") return undefined;
    return dispatchPageRequest(message);
  };
}

export function installContentExecutor(): InstalledContentExecutor {
  const identity = createDocumentIdentity();
  const executor = new ContentPageExecutor(document, identity.documentId);
  const router = new RpcRouter().register(
    "page.execute",
    PageExecuteParamsSchema,
    async ({ documentId, command }) => {
      if (documentId !== identity.documentId) {
        throw domainError("STALE_TARGET", "The target document has been replaced");
      }
      try {
        return await executor.execute(command);
      } catch (error) {
        if (error instanceof PageControlError) throw domainError(error.code, error.message);
        throw error;
      }
    },
  );
  const onMessage = createContentMessageHandler(identity, (message) => router.dispatch(message));
  chrome.runtime.onMessage.addListener(onMessage);
  void createChromeRpcClient()
    .call("document.register", identity)
    .catch(() => undefined);

  return {
    identity,
    executor,
    dispose() {
      chrome.runtime.onMessage.removeListener(onMessage);
    },
  };
}
