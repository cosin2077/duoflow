import {
  canonicalSha256Digest,
  DomainErrorSchema,
  domainError,
  RpcRequestSchema,
  type RpcResponse,
  RuntimePluginRegistrationSchema,
} from "@web-assist/contracts";
import { z } from "zod";

import type { PageScopeLease } from "../extensions/page-scope-lease";
import type { DocumentRegistry } from "../supervisor/document-registry";
import { authorizePageRuntimePlugin } from "./page-plugin-access";

const PageRuntimePluginRegisterSchema = z
  .object({ documentId: z.string().min(1), plugin: RuntimePluginRegistrationSchema })
  .strict();
const PageRuntimePluginUnregisterSchema = z
  .object({ documentId: z.string().min(1), id: z.string().min(1) })
  .strict();

interface PagePluginSender {
  tabId?: number;
  frameId?: number;
}

interface PagePluginRouteDependencies {
  documents: DocumentRegistry;
  loadAccess(): Promise<{
    enhancedControl: boolean;
    runJs: boolean;
    pageRuntimePlugins: boolean;
  }>;
  findLatestForTab(tabId: number): Promise<{ conversationId?: string } | undefined>;
  plugins: {
    capturePageOwnerLease(owner: {
      tabId: number;
      frameId: number;
      documentId: string;
    }): PageScopeLease;
    registerPage(input: unknown, lease: PageScopeLease): Promise<unknown>;
    list(): Promise<
      Array<{
        id: string;
        owner:
          | { kind: "trusted" }
          | {
              kind: "page";
              origin: string;
              tabId: number;
              frameId: number;
              documentId: string;
            };
      }>
    >;
    unregister(id: string): Promise<boolean>;
  };
}

export function createPagePluginRoute(dependencies: PagePluginRouteDependencies) {
  return (message: unknown, sender: PagePluginSender): Promise<RpcResponse> | undefined => {
    const request = RpcRequestSchema.safeParse(message);
    if (
      !request.success ||
      (request.data.method !== "page.runtime.plugin.register" &&
        request.data.method !== "page.runtime.plugin.unregister")
    ) {
      return undefined;
    }
    const registrationParams =
      request.data.method === "page.runtime.plugin.register"
        ? PageRuntimePluginRegisterSchema.safeParse(request.data.params)
        : undefined;
    const pageOwnerLease =
      registrationParams?.success === true && sender.tabId !== undefined
        ? dependencies.plugins.capturePageOwnerLease({
            tabId: sender.tabId,
            frameId: sender.frameId ?? 0,
            documentId: registrationParams.data.documentId,
          })
        : undefined;

    const respond = async () => {
      const access = await dependencies.loadAccess();
      if (request.data.method === "page.runtime.plugin.register") {
        const params = PageRuntimePluginRegisterSchema.parse(request.data.params);
        if (pageOwnerLease === undefined) {
          throw domainError("PERMISSION_DENIED", "页面 Runtime Plugin 缺少注册授权租约");
        }
        const identity = authorizePageRuntimePlugin(params, sender, dependencies.documents, access);
        const latest =
          sender.tabId === undefined
            ? undefined
            : await dependencies.findLatestForTab(sender.tabId);
        const subscriptions = params.plugin.subscriptions.map((subscription) => ({
          ...subscription,
          ...(subscription.conversationId !== undefined
            ? {}
            : latest?.conversationId === undefined
              ? {}
              : { conversationId: latest.conversationId }),
        }));
        if (subscriptions.some((subscription) => subscription.conversationId === undefined)) {
          throw domainError("INVALID_CONFIGURATION", "页面 Runtime Plugin 订阅需要当前 Agent 会话");
        }
        return dependencies.plugins.registerPage(
          {
            ...params.plugin,
            subscriptions,
            owner: {
              kind: "page",
              ...identity,
              capabilityDigest: await canonicalSha256Digest(params.plugin.capabilities),
            },
          },
          pageOwnerLease,
        );
      }

      const params = PageRuntimePluginUnregisterSchema.parse(request.data.params);
      const identity = authorizePageRuntimePlugin(params, sender, dependencies.documents, access);
      const plugin = (await dependencies.plugins.list()).find(({ id }) => id === params.id);
      if (
        plugin?.owner.kind !== "page" ||
        plugin.owner.origin !== identity.origin ||
        plugin.owner.tabId !== identity.tabId ||
        plugin.owner.frameId !== identity.frameId ||
        plugin.owner.documentId !== identity.documentId
      ) {
        throw domainError("PERMISSION_DENIED", "页面只能注销同源 Runtime Plugin");
      }
      return dependencies.plugins.unregister(params.id);
    };

    return respond()
      .then((value) => ({ version: 1 as const, id: request.data.id, ok: true as const, value }))
      .catch((error: unknown) => ({
        version: 1 as const,
        id: request.data.id,
        ok: false as const,
        error: DomainErrorSchema.safeParse(error).success
          ? DomainErrorSchema.parse(error)
          : domainError(
              error instanceof z.ZodError ? "INVALID_MESSAGE" : "INTERNAL",
              error instanceof z.ZodError
                ? "页面 Runtime Plugin 参数无效"
                : "页面 Runtime Plugin 操作失败",
            ),
      }));
  };
}
