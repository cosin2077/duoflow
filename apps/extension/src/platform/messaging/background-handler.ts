import {
  domainError,
  type RpcRequest,
  RpcRequestSchema,
  type RpcResponse,
} from "@duoflow/contracts";
import { z } from "zod";
import { isOffscreenMessage } from "../../features/clipboard/messages";
import { isOffscreenPdfMessage } from "../../features/pdf/offscreen-messages";
import { isPageSelectionChangedMessage } from "../page-selection";

export interface BackgroundMessageSender {
  id?: string | undefined;
  url?: string | undefined;
  documentId?: string | undefined;
  frameId?: number | undefined;
  tab?:
    | { id?: number | undefined; windowId?: number | undefined; url?: string | undefined }
    | undefined;
}

type Route = (request: RpcRequest) => Promise<unknown>;

export interface BackgroundMessageHandlerDependencies {
  extensionId: string;
  pagePluginRoute(
    message: unknown,
    sender: { tabId?: number; frameId?: number },
  ): Promise<unknown> | undefined;
  pageSiteToolRoute(
    message: unknown,
    sender: BackgroundMessageSender,
  ): Promise<unknown> | undefined;
  openSettings(
    tabId: number | undefined,
    focus?: OptionsFocus,
    conversationId?: string,
    siteScope?: true,
  ): Promise<void>;
  openUrl(url: string): Promise<{ id?: number | undefined }>;
  captureVisible(windowId: number): Promise<string>;
  resolveActiveWindowId?: () => Promise<number | undefined>;
  isTrusted(sender: BackgroundMessageSender, extensionId: string): boolean;
  publicSettings?: (request: RpcRequest, sender: BackgroundMessageSender) => Promise<unknown>;
  conversationVisibility?: (
    conversationIds: string[],
    sender: BackgroundMessageSender,
    targetTabId?: number,
  ) => Promise<void>;
  readiness?: (request: RpcRequest, sender: BackgroundMessageSender) => Promise<unknown>;
  listBadgeAttention?: () => Promise<unknown>;
  dismissBadgeAttention?: (input: {
    runId?: string;
    conversationId?: string;
    all?: boolean;
  }) => Promise<unknown>;
  readFavicon?: (url: string, sender: BackgroundMessageSender) => Promise<string>;
  trustedRoutes: {
    settings: Route;
    drive: Route;
    githubSync?: Route;
    companion: Route;
    server: Route;
    archive?: Route;
    runtime: Route;
    "remote-control": Route;
    "page.source": Route;
  };
  pageAutomation?: (request: RpcRequest, sender: BackgroundMessageSender) => Promise<unknown>;
  lifecycleHooks?: (request: RpcRequest, sender: BackgroundMessageSender) => Promise<unknown>;
  registerDocument(request: RpcRequest, sender: BackgroundMessageSender): Promise<unknown>;
  captureRecording?: (request: RpcRequest, sender: BackgroundMessageSender) => Promise<unknown>;
  skillRecording?: (request: RpcRequest, sender: BackgroundMessageSender) => Promise<unknown>;
  captureNativeHttp?: (request: RpcRequest, sender: BackgroundMessageSender) => Promise<unknown>;
  captureConsole(request: RpcRequest, sender: BackgroundMessageSender): Promise<unknown> | unknown;
  routeAgent(request: RpcRequest, sender: BackgroundMessageSender): Promise<unknown>;
  fallback(message: unknown): Promise<unknown>;
}

const OptionsFocusSchema = z.enum([
  "model",
  "search",
  "agent",
  "live",
  "commands",
  "starter-templates",
  "general",
  "page-source",
  "custom-tools",
  "memory",
  "trajectory",
]);

export type OptionsFocus = z.infer<typeof OptionsFocusSchema>;

const OpenSettingsSchema = z
  .object({
    view: z.literal("settings"),
    focus: OptionsFocusSchema.optional(),
    siteScope: z.literal(true).optional(),
    conversationId: z.string().min(1).max(200).optional(),
  })
  .strict()
  .superRefine((value, context) => {
    if (value.conversationId !== undefined && value.focus !== "trajectory") {
      context.addIssue({
        code: "custom",
        message: "Conversation filters require trajectory focus",
      });
    }
  });
const OpenUrlSchema = z.object({ url: z.string().url() }).strict();
const EmptySchema = z.object({}).strict();
const ConversationVisibilitySchema = z
  .object({
    conversationIds: z.array(z.string().min(1).max(200)).max(4),
    targetTabId: z.number().int().nonnegative().optional(),
  })
  .strict();
const DismissBadgeAttentionSchema = z
  .object({
    runId: z.string().min(1).max(200).optional(),
    conversationId: z.string().min(1).max(200).optional(),
    all: z.boolean().optional(),
  })
  .strict();

function success(request: RpcRequest, value: unknown): RpcResponse {
  return { version: 1, id: request.id, ok: true, value };
}

function failure(
  request: RpcRequest,
  code: "INVALID_MESSAGE" | "PERMISSION_DENIED",
  message: string,
) {
  return Promise.resolve<RpcResponse>({
    version: 1,
    id: request.id,
    ok: false,
    error: domainError(code, message),
  });
}

function trustedRoute(
  method: string,
  routes: BackgroundMessageHandlerDependencies["trustedRoutes"],
): Route | undefined {
  if (method.startsWith("settings.")) return routes.settings;
  if (method.startsWith("drive.")) return routes.drive;
  if (method.startsWith("github-sync.")) return routes.githubSync;
  if (method.startsWith("companion.")) return routes.companion;
  if (method.startsWith("server.")) return routes.server;
  if (method.startsWith("archive.")) return routes.archive;
  // Check the actual Chrome sender before RpcRouter reduces the call to params + request.
  if (method.startsWith("runtime.") || method.startsWith("system.background-tabs."))
    return routes.runtime;
  if (method.startsWith("remote-control.")) return routes["remote-control"];
  if (method.startsWith("page.source.")) return routes["page.source"];
  return undefined;
}

export function createBackgroundMessageHandler(dependencies: BackgroundMessageHandlerDependencies) {
  return (message: unknown, sender: BackgroundMessageSender): Promise<unknown> | undefined => {
    if (
      isOffscreenMessage(message) ||
      isOffscreenPdfMessage(message) ||
      isPageSelectionChangedMessage(message)
    )
      return undefined;
    const pageSiteToolResponse = dependencies.pageSiteToolRoute(message, sender);
    if (pageSiteToolResponse !== undefined) return pageSiteToolResponse;
    const pagePluginResponse = dependencies.pagePluginRoute(message, {
      ...(sender.tab?.id === undefined ? {} : { tabId: sender.tab.id }),
      ...(sender.frameId === undefined ? {} : { frameId: sender.frameId }),
    });
    if (pagePluginResponse !== undefined) return pagePluginResponse;

    const parsed = RpcRequestSchema.safeParse(message);
    if (!parsed.success) return dependencies.fallback(message);
    const request = parsed.data;

    if (request.method === "extension.open") {
      const parsed = OpenSettingsSchema.safeParse(request.params);
      if (!parsed.success) {
        return failure(request, "INVALID_MESSAGE", "Invalid extension surface request");
      }
      if (parsed.data.siteScope) {
        if (!dependencies.isTrusted(sender, dependencies.extensionId)) {
          return failure(request, "PERMISSION_DENIED", "Site settings require an extension page");
        }
        return dependencies
          .openSettings(sender.tab?.id, parsed.data.focus, parsed.data.conversationId, true)
          .then(() => success(request, { opened: true }));
      }
      const opening =
        parsed.data.conversationId === undefined
          ? dependencies.openSettings(sender.tab?.id, parsed.data.focus)
          : dependencies.openSettings(
              sender.tab?.id,
              parsed.data.focus,
              parsed.data.conversationId,
            );
      return opening.then(() => success(request, { opened: true }));
    }

    if (request.method === "extension.url.open") {
      const params = OpenUrlSchema.safeParse(request.params);
      if (!params.success) return failure(request, "INVALID_MESSAGE", "Invalid URL request");
      if (!dependencies.isTrusted(sender, dependencies.extensionId)) {
        let parsedUrl: URL;
        try {
          parsedUrl = new URL(params.data.url);
        } catch {
          return failure(request, "INVALID_MESSAGE", "Invalid URL request");
        }
        const previewUrl = `chrome-extension://${dependencies.extensionId}/attachment-preview.html`;
        const allowedHttp = parsedUrl.protocol === "http:" || parsedUrl.protocol === "https:";
        const allowedPreview =
          `${parsedUrl.origin}${parsedUrl.pathname}` === previewUrl && Boolean(parsedUrl.hash);
        if (!allowedHttp && !allowedPreview) {
          return failure(
            request,
            "PERMISSION_DENIED",
            "Only http(s) URLs and extension preview links may be opened from page contexts",
          );
        }
      }
      return dependencies.openUrl(params.data.url).then((tab) =>
        success(request, {
          opened: true,
          ...(tab.id === undefined ? {} : { tabId: tab.id }),
        }),
      );
    }

    if (request.method === "extension.favicon.read") {
      const params = z
        .object({ url: z.string().url().max(8192) })
        .strict()
        .safeParse(request.params);
      if (
        !params.success ||
        sender.id !== dependencies.extensionId ||
        !sender.documentId ||
        sender.tab?.id === undefined ||
        sender.frameId !== 0 ||
        !dependencies.readFavicon
      ) {
        return failure(request, "PERMISSION_DENIED", "Invalid favicon document request");
      }
      return dependencies
        .readFavicon(params.data.url, sender)
        .then((value) => success(request, value))
        .catch(() => failure(request, "PERMISSION_DENIED", "The site favicon could not be read"));
    }

    if (request.method === "capture.visible") {
      const trusted = dependencies.isTrusted(sender, dependencies.extensionId);
      const captureParams = trusted
        ? z
            .object({ windowId: z.number().int().nonnegative().optional() })
            .strict()
            .safeParse(request.params)
        : EmptySchema.safeParse(request.params);
      if (!captureParams.success) {
        return failure(request, "INVALID_MESSAGE", "Invalid visible capture request");
      }
      const explicitWindowId =
        "windowId" in captureParams.data ? captureParams.data.windowId : undefined;
      const directWindowId = explicitWindowId ?? sender.tab?.windowId;
      if (directWindowId === undefined && (!trusted || !dependencies.resolveActiveWindowId)) {
        return failure(request, "INVALID_MESSAGE", "Invalid visible capture request");
      }
      const resolveWindow =
        directWindowId !== undefined
          ? Promise.resolve<number | undefined>(directWindowId)
          : dependencies.resolveActiveWindowId
            ? dependencies.resolveActiveWindowId()
            : Promise.resolve<number | undefined>(undefined);
      return resolveWindow
        .then((windowId) => {
          if (windowId === undefined) throw new Error("No active browser window");
          return dependencies.captureVisible(windowId);
        })
        .then((value) => success(request, value))
        .catch(() =>
          failure(request, "PERMISSION_DENIED", "The visible page could not be captured"),
        );
    }

    if (request.method === "agent.ui.visibility") {
      const params = ConversationVisibilitySchema.safeParse(request.params);
      if (
        !params.success ||
        sender.id !== dependencies.extensionId ||
        sender.documentId === undefined ||
        (sender.tab?.id !== undefined &&
          params.data.targetTabId !== undefined &&
          params.data.targetTabId !== sender.tab.id) ||
        (sender.frameId !== undefined && sender.frameId !== 0) ||
        dependencies.conversationVisibility === undefined
      ) {
        return failure(request, "PERMISSION_DENIED", "Invalid conversation visibility report");
      }
      return dependencies
        .conversationVisibility(params.data.conversationIds, sender, params.data.targetTabId)
        .then(() => success(request, { accepted: true }));
    }

    if (request.method.startsWith("settings.public.")) {
      if (dependencies.publicSettings === undefined) {
        return failure(
          request,
          "PERMISSION_DENIED",
          "Public settings are unavailable in this context",
        );
      }
      return dependencies.publicSettings(request, sender);
    }

    if (request.method === "extension.attention.list") {
      if (
        !dependencies.isTrusted(sender, dependencies.extensionId) ||
        dependencies.listBadgeAttention === undefined
      ) {
        return failure(
          request,
          "PERMISSION_DENIED",
          "Attention status requires a trusted extension page",
        );
      }
      return dependencies.listBadgeAttention().then((value) => success(request, value));
    }

    if (request.method === "extension.attention.dismiss") {
      if (
        !dependencies.isTrusted(sender, dependencies.extensionId) ||
        dependencies.dismissBadgeAttention === undefined
      ) {
        return failure(
          request,
          "PERMISSION_DENIED",
          "Dismissing attention alerts requires a trusted extension page",
        );
      }
      const params = DismissBadgeAttentionSchema.safeParse(request.params);
      if (!params.success) {
        return failure(request, "INVALID_MESSAGE", "Invalid attention dismiss request");
      }
      return dependencies
        .dismissBadgeAttention({
          ...(params.data.runId === undefined ? {} : { runId: params.data.runId }),
          ...(params.data.conversationId === undefined
            ? {}
            : { conversationId: params.data.conversationId }),
          ...(params.data.all === undefined ? {} : { all: params.data.all }),
        })
        .then((value) => success(request, value));
    }

    if (request.method === "system.readiness" && dependencies.readiness !== undefined) {
      return dependencies.readiness(request, sender).then((value) => success(request, value));
    }

    const route = trustedRoute(request.method, dependencies.trustedRoutes);
    if (route !== undefined) {
      if (!dependencies.isTrusted(sender, dependencies.extensionId)) {
        return failure(
          request,
          "PERMISSION_DENIED",
          "This operation requires a trusted extension page",
        );
      }
      return route(request);
    }

    if (request.method === "document.register") {
      return dependencies.registerDocument(request, sender);
    }
    if (
      request.method === "console.capture" ||
      request.method === "console.capture.ready" ||
      request.method === "console.capture.snapshot"
    ) {
      return Promise.resolve(dependencies.captureConsole(request, sender));
    }
    if (request.method === "network.native.read" || request.method === "network.native.clear") {
      if (!dependencies.captureNativeHttp)
        return failure(request, "PERMISSION_DENIED", "Native HTTP observations unavailable");
      return dependencies.captureNativeHttp(request, sender);
    }
    if (request.method === "recording.observations") {
      if (!dependencies.captureRecording)
        return failure(request, "PERMISSION_DENIED", "执行记录不可用");
      return dependencies.captureRecording(request, sender);
    }
    if (request.method === "skill-recording.manage") {
      if (!dependencies.skillRecording)
        return failure(request, "PERMISSION_DENIED", "演示录制服务不可用");
      return dependencies.skillRecording(request, sender);
    }
    if (request.method === "page.automation.load" || request.method === "page.automation.save") {
      if (dependencies.pageAutomation === undefined) {
        return failure(request, "PERMISSION_DENIED", "页面自动化存储不可用");
      }
      return dependencies.pageAutomation(request, sender);
    }
    if (
      request.method === "page.lifecycle-hooks.load" ||
      request.method === "page.lifecycle-hooks.save" ||
      request.method === "page.lifecycle-hooks.execute" ||
      request.method === "page.lifecycle-hooks.cancel"
    ) {
      if (dependencies.lifecycleHooks === undefined) {
        return failure(request, "PERMISSION_DENIED", "生命周期 Hook 存储不可用");
      }
      return dependencies.lifecycleHooks(request, sender);
    }
    if (
      request.method.startsWith("agent.") ||
      request.method === "trajectory.export-conversation" ||
      request.method === "trajectory.export-latest-request" ||
      request.method === "trajectory.preview-latest-request"
    )
      return dependencies.routeAgent(request, sender);
    return dependencies.fallback(message);
  };
}
