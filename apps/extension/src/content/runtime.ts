import { domainError, RpcRequestSchema, type RpcResponse } from "@web-assist/contracts";
import { z } from "zod";
import {
  createLifecycleHookManager,
  LIFECYCLE_HOOK_STORAGE_KEY,
} from "../features/agent/lifecycle-hooks";
import {
  createPageAutomationManager,
  PAGE_AUTOMATION_STORAGE_KEY,
} from "../features/agent/page-automation";
import { PageCommandSchema, PageControlError } from "../features/page-control/types";
import { createChromeRpcClient } from "../platform/messaging/client";
import { RpcRouter } from "../platform/messaging/router";
import { createDocumentIdentity, type DocumentIdentity } from "./document-identity";
import { ContentPageExecutor } from "./executor";
import { installPageRuntimePluginBridge } from "./page-runtime-plugin-bridge";
import { PageToolBridgeClient } from "./page-tool-bridge";

const PageExecuteParamsSchema = z
  .object({ documentId: z.string().min(1), command: PageCommandSchema })
  .strict();
const PageToolExecuteParamsSchema = z
  .object({
    documentId: z.string().min(1),
    executionId: z.string().min(1),
    name: z.string().regex(/^[a-z][a-z0-9_]*$/),
    arguments: z.record(z.string(), z.unknown()),
  })
  .strict();
const PageToolCancelParamsSchema = z
  .object({ documentId: z.string().min(1), executionId: z.string().min(1) })
  .strict();

export interface InstalledContentExecutor {
  identity: DocumentIdentity;
  executor: ContentPageExecutor;
  dispose(): void;
}

export function installDocumentRegistrationLifecycle(
  currentWindow: EventTarget,
  register: () => void | Promise<void>,
): { dispose(): void } {
  let suspendedInBfCache = false;
  const registerSafely = () =>
    void Promise.resolve()
      .then(register)
      .catch(() => undefined);
  const onPageHide = (event: Event) => {
    if ("persisted" in event && event.persisted === true) suspendedInBfCache = true;
  };
  const onPageShow = (event: Event) => {
    if (!("persisted" in event) || event.persisted !== true || !suspendedInBfCache) return;
    suspendedInBfCache = false;
    registerSafely();
  };
  currentWindow.addEventListener("pagehide", onPageHide);
  currentWindow.addEventListener("pageshow", onPageShow);
  registerSafely();
  return {
    dispose() {
      currentWindow.removeEventListener("pagehide", onPageHide);
      currentWindow.removeEventListener("pageshow", onPageShow);
    },
  };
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
    if (
      parsed.data.method !== "page.execute" &&
      parsed.data.method !== "page.tools.list" &&
      parsed.data.method !== "page.tools.execute" &&
      parsed.data.method !== "page.tools.cancel"
    ) {
      return undefined;
    }
    return dispatchPageRequest(message);
  };
}

export function createContentPermissionMessageHandler(
  revoke: (permission: string) => void,
): (message: unknown) => undefined {
  return (message) => {
    if (
      typeof message === "object" &&
      message !== null &&
      "type" in message &&
      (message as { type?: unknown }).type === "web-assist.permission.revoked" &&
      "permission" in message &&
      typeof (message as { permission?: unknown }).permission === "string"
    ) {
      revoke((message as { permission: string }).permission);
    }
    return undefined;
  };
}

export interface ContentLifecycleNavigationMessage {
  type: "web-assist.lifecycle.spa-navigation";
  documentId: string;
  url: string;
  navigationId?: number;
}

export function createContentLifecycleMessageHandler(
  identity: DocumentIdentity,
  dispatch: (event: {
    type: "spa_navigation";
    documentId: string;
    url: string;
    navigationId?: number;
  }) => void | Promise<void>,
): (message: unknown) => undefined {
  return (message) => {
    if (
      typeof message !== "object" ||
      message === null ||
      !("type" in message) ||
      message.type !== "web-assist.lifecycle.spa-navigation" ||
      !("documentId" in message) ||
      typeof message.documentId !== "string" ||
      message.documentId !== identity.documentId ||
      !("url" in message) ||
      typeof message.url !== "string"
    ) {
      return undefined;
    }
    const navigationId =
      "navigationId" in message && typeof message.navigationId === "number"
        ? message.navigationId
        : undefined;
    void dispatch({
      type: "spa_navigation",
      documentId: identity.documentId,
      url: message.url,
      ...(navigationId === undefined ? {} : { navigationId }),
    });
    return undefined;
  };
}

export function installContentExecutor(): InstalledContentExecutor {
  const identity = createDocumentIdentity();
  const background = createChromeRpcClient();
  const pageTools = new PageToolBridgeClient();
  const topDocument = window === window.top;
  const pageAutomation = topDocument
    ? createPageAutomationManager({
        document,
        window,
        documentId: identity.documentId,
        observeMutations: true,
        observeLifecycle: true,
        storage: {
          load: () => background.call("page.automation.load", { documentId: identity.documentId }),
          save: (rules, options) =>
            background.call("page.automation.save", {
              documentId: identity.documentId,
              key: PAGE_AUTOMATION_STORAGE_KEY,
              rules,
              ...(options?.deletedIds === undefined ? {} : { deletedIds: options.deletedIds }),
            }),
        },
      })
    : undefined;
  const lifecycleHooks = topDocument
    ? createLifecycleHookManager({
        document,
        window,
        documentId: identity.documentId,
        observeMutations: true,
        observeLifecycle: true,
        storage: {
          load: () =>
            background.call("page.lifecycle-hooks.load", { documentId: identity.documentId }),
          save: (hooks, options) =>
            background.call("page.lifecycle-hooks.save", {
              documentId: identity.documentId,
              key: LIFECYCLE_HOOK_STORAGE_KEY,
              hooks,
              ...(options?.deletedIds === undefined ? {} : { deletedIds: options.deletedIds }),
            }),
        },
        runtimeApis: {
          fetch: (input, init) => window.fetch(input, init),
          storage: {
            get: async (key: string, fallback?: unknown) => {
              const result = await chrome.storage.local.get(key);
              return result[key] ?? fallback;
            },
            set: async (key: string, value: unknown) => {
              await chrome.storage.local.set({ [key]: value });
              return true;
            },
            delete: async (key: string) => {
              await chrome.storage.local.remove(key);
              return true;
            },
            list: async () => Object.keys(await chrome.storage.local.get(null)),
          },
        },
        logger: (event, details) => {
          const level =
            event === "hook_failed" ||
            event === "lifecycle_failed" ||
            event === "storage_unavailable"
              ? "error"
              : event === "hook_skipped"
                ? "warn"
                : "log";
          const output = console[level as "error" | "warn" | "log"] ?? console.log;
          output.call(console, `[web-assist] lifecycle ${event}`, details ?? {});
        },
        executeHook: ({ hook, event, signal, executionId }) => {
          let cancelSent = false;
          const sendCancel = () => {
            if (cancelSent) return;
            cancelSent = true;
            void background
              .call("page.lifecycle-hooks.cancel", {
                documentId: identity.documentId,
                executionId,
              })
              .catch(() => undefined);
          };
          const aborted = new Promise<never>((_, reject) => {
            if (signal.aborted) {
              sendCancel();
              reject(signal.reason ?? new Error("生命周期 Hook 已中止"));
              return;
            }
            signal.addEventListener(
              "abort",
              () => {
                sendCancel();
                reject(signal.reason ?? new Error("生命周期 Hook 已中止"));
              },
              { once: true },
            );
          });
          return Promise.race([
            background.call("page.lifecycle-hooks.execute", {
              documentId: identity.documentId,
              executionId,
              hookId: hook.id,
              revision: hook.revision,
              event: {
                type: event.type,
                ...(event.url === undefined ? {} : { url: event.url }),
                ...(event.navigationId === undefined ? {} : { navigationId: event.navigationId }),
                ...(event.persisted === undefined ? {} : { persisted: event.persisted }),
                ...(event.addedRoots === undefined
                  ? {}
                  : {
                      addedRoots: event.addedRoots.slice(0, 200).map((root) => ({
                        tagName: root.tagName,
                        ...(root.id ? { id: root.id } : {}),
                        ...(typeof root.className === "string" && root.className
                          ? { className: root.className.slice(0, 512) }
                          : {}),
                      })),
                    }),
              },
            }),
            aborted,
          ]);
        },
      })
    : undefined;
  const pageRuntimePlugins = installPageRuntimePluginBridge(
    identity.documentId,
    pageTools.channel,
    (method, params) => background.call(method, params),
  );
  const executor = new ContentPageExecutor(
    document,
    identity.documentId,
    (runId, name, definitionDigest, args) =>
      background.call("agent.ui.run-tool", { runId, name, definitionDigest, arguments: args }),
    pageAutomation,
    lifecycleHooks,
  );
  if (topDocument) {
    executor.initializeOperationPointer();
  } else {
    // A subframe can execute page commands, but the visual pointer is owned by
    // the top document so embedded pages do not create duplicate overlays.
    executor.setOperationPointerEnabled(false);
  }
  void background
    .call<{
      capabilities?: {
        agentOperationPointerEnabled?: boolean;
        agentOperationPointerPace?: "normal" | "demo";
      };
    }>("settings.public.get", {})
    .then((snapshot) => {
      const enabled = snapshot.capabilities?.agentOperationPointerEnabled;
      if (typeof enabled === "boolean") executor.setOperationPointerEnabled(enabled);
      const pace = snapshot.capabilities?.agentOperationPointerPace;
      if (pace === "normal" || pace === "demo") executor.setOperationPointerPace(pace);
    })
    .catch(() => undefined);
  const assertDocument = (documentId: string) => {
    if (documentId !== identity.documentId) {
      throw domainError("STALE_TARGET", "The target document has been replaced");
    }
  };
  const router = new RpcRouter()
    .register("page.execute", PageExecuteParamsSchema, async ({ documentId, command }) => {
      assertDocument(documentId);
      try {
        return await executor.execute(command);
      } catch (error) {
        if (error instanceof PageControlError) throw domainError(error.code, error.message);
        throw error;
      }
    })
    .register(
      "page.tools.list",
      z.object({ documentId: z.string().min(1) }).strict(),
      async ({ documentId }) => {
        assertDocument(documentId);
        return pageTools.list();
      },
    )
    .register(
      "page.tools.execute",
      PageToolExecuteParamsSchema,
      async ({ documentId, executionId, name, arguments: arguments_ }) => {
        assertDocument(documentId);
        return pageTools.execute(name, arguments_, undefined, executionId);
      },
    )
    .register(
      "page.tools.cancel",
      PageToolCancelParamsSchema,
      async ({ documentId, executionId }) => {
        assertDocument(documentId);
        pageTools.cancel(executionId);
        return { cancelled: true };
      },
    );
  const onMessage = createContentMessageHandler(identity, (message) => router.dispatch(message));
  const onLifecycleMessage = createContentLifecycleMessageHandler(identity, (event) => {
    if (window !== window.top) return;
    void pageAutomation?.handleLifecycle(event).catch(() => undefined);
    void lifecycleHooks?.handleLifecycle(event).catch(() => undefined);
  });
  const onPermissionMessage = createContentPermissionMessageHandler((permission) => {
    if (permission === "enhancedControl") lifecycleHooks?.dispose("permission_revoked");
  });
  chrome.runtime.onMessage.addListener(onMessage);
  chrome.runtime.onMessage.addListener(onLifecycleMessage);
  chrome.runtime.onMessage.addListener(onPermissionMessage);
  const registration = installDocumentRegistrationLifecycle(window, () =>
    background.call("document.register", identity),
  );
  const lifecycleDisposers: Array<() => void> = [];
  let onAutomationStorageChanged:
    | ((changes: Record<string, chrome.storage.StorageChange>, areaName: string) => void)
    | undefined;
  if (pageAutomation !== undefined || lifecycleHooks !== undefined) {
    let pageAutomationStarted = false;
    onAutomationStorageChanged = (changes, areaName) => {
      if (areaName !== "local") return;
      if (changes[PAGE_AUTOMATION_STORAGE_KEY] !== undefined) void pageAutomation?.reload();
      if (changes[LIFECYCLE_HOOK_STORAGE_KEY] !== undefined) void lifecycleHooks?.reload();
    };
    chrome.storage.onChanged.addListener(onAutomationStorageChanged);
    let domReadySeen = document.readyState !== "loading";
    let domReadyDispatched = false;
    const dispatch = (type: "dom_ready" | "spa_navigation") => {
      if (type === "dom_ready") {
        domReadySeen = true;
        if (!pageAutomationStarted || domReadyDispatched) return;
        domReadyDispatched = true;
      }
      void pageAutomation
        ?.handleLifecycle({
          type,
          documentId: identity.documentId,
          url: location.href,
        })
        .catch(() => undefined);
      void lifecycleHooks
        ?.handleLifecycle({
          type,
          documentId: identity.documentId,
          url: location.href,
        })
        .catch(() => undefined);
    };
    const onDomReady = () => dispatch("dom_ready");
    const onNavigation = () => dispatch("spa_navigation");
    if (document.readyState === "loading")
      document.addEventListener("DOMContentLoaded", onDomReady, { once: true });
    else queueMicrotask(onDomReady);
    window.addEventListener("popstate", onNavigation);
    window.addEventListener("hashchange", onNavigation);
    lifecycleDisposers.push(() => window.removeEventListener("popstate", onNavigation));
    lifecycleDisposers.push(() => window.removeEventListener("hashchange", onNavigation));
    const history = window.history;
    const originalPushState = history.pushState;
    const originalReplaceState = history.replaceState;
    history.pushState = function pushState(...args) {
      const result = originalPushState.apply(this, args);
      onNavigation();
      return result;
    };
    history.replaceState = function replaceState(...args) {
      const result = originalReplaceState.apply(this, args);
      onNavigation();
      return result;
    };
    lifecycleDisposers.push(() => {
      history.pushState = originalPushState;
      history.replaceState = originalReplaceState;
      document.removeEventListener("DOMContentLoaded", onDomReady);
    });
    void Promise.all([pageAutomation?.start(), lifecycleHooks?.start()])
      .then(([pageStarted, lifecycleStarted]) => {
        pageAutomationStarted = pageStarted?.ok === true || lifecycleStarted?.ok === true;
        if (pageStarted?.ok !== true) return;
        return pageAutomation?.handleLifecycle({
          type: "document_start",
          documentId: identity.documentId,
          url: location.href,
        });
      })
      .then(() => {
        // DOMContentLoaded may have fired while chrome.storage was still loading.
        // Replay it after the rules are ready so first-page rules cannot be lost.
        if (domReadySeen) dispatch("dom_ready");
      })
      .catch(() => undefined);
  }

  return {
    identity,
    executor,
    dispose() {
      chrome.runtime.onMessage.removeListener(onMessage);
      chrome.runtime.onMessage.removeListener(onLifecycleMessage);
      chrome.runtime.onMessage.removeListener(onPermissionMessage);
      if (onAutomationStorageChanged !== undefined) {
        chrome.storage.onChanged.removeListener(onAutomationStorageChanged);
      }
      while (lifecycleDisposers.length) lifecycleDisposers.pop()?.();
      executor.dispose();
      pageTools.dispose();
      pageRuntimePlugins.dispose();
      registration.dispose();
    },
  };
}
