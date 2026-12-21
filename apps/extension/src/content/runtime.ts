import {
  domainError,
  type PageAnnotationRecord,
  PageAnnotationRecordSchema,
  RpcRequestSchema,
  type RpcResponse,
} from "@duoflow/contracts";
import { resolveLocale } from "@duoflow/i18n";
import { z } from "zod";
import {
  FRAME_OPERATION_POINTER_ACTION,
  FRAME_OPERATION_POINTER_INDEX,
  FRAME_OPERATION_POINTER_REGISTER,
  FRAME_OPERATION_POINTER_REGISTERED,
  FRAME_OPERATION_POINTER_RELAY,
  FRAME_OPERATION_POINTER_RESOLVE,
} from "../features/agent/frame-operation-pointer-broker";
import {
  createLifecycleHookManager,
  LIFECYCLE_HOOK_STORAGE_KEY,
} from "../features/agent/lifecycle-hooks";
import {
  createPageAutomationManager,
  PAGE_AUTOMATION_STORAGE_KEY,
} from "../features/agent/page-automation";
import { installPageConsoleCaptureBridge } from "../features/page-control/cdp/console-capture";
import { PageCommandSchema, PageControlError } from "../features/page-control/types";
import { createAnnotationChangeHandler } from "../features/research/annotation-sync";
import {
  SKILL_RECORDING_BROADCAST_TYPE,
  type SkillRecordingSession,
} from "../features/skill-recording/types";
import { CaptureConfigSchema } from "../features/trajectory/observations";
import { createChromeRpcClient } from "../platform/messaging/client";
import {
  PAGE_COMMAND_PORT,
  registerPageCommandPort,
} from "../platform/messaging/page-command-port";
import { onPortDisconnect } from "../platform/messaging/port-disconnect";
import { RpcRouter } from "../platform/messaging/router";
import { collectAllAnnotationPages } from "./annotation-pagination";
import { createDocumentIdentity, type DocumentIdentity } from "./document-identity";
import { ContentPageExecutor, type FrameOperationPointerAction } from "./executor";
import {
  framePointerRectToParent,
  frameWindowIndex,
  resolveFrameElement,
  shouldEnableOperationPointerForFrame,
} from "./frame-operation-pointer";
import { installPageRuntimePluginBridge } from "./page-runtime-plugin-bridge";
import { PageSiteToolRegistrationBridge } from "./page-site-tool-registration";
import { PageToolBridgeClient } from "./page-tool-bridge";
import { publishShellCommand } from "./shell-command-bus";
import { createSkillRecordingBar } from "./skill-recording-bar";
import { createSkillRecordingCapture } from "./skill-recording-capture";
import { createSkillRecordingTelemetry } from "./skill-recording-telemetry";
import { PageTrajectoryObserver } from "./trajectory-observer";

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
const FrameOperationPointerMessageSchema = z
  .object({
    type: z.literal(FRAME_OPERATION_POINTER_RELAY),
    frameId: z.number().int().positive(),
    documentId: z.string().min(1),
    token: z.string().uuid(),
    action: z.string().trim().min(1).max(64),
    point: z.object({ x: z.number().finite(), y: z.number().finite() }).strict().optional(),
    rect: z
      .object({
        left: z.number().finite(),
        top: z.number().finite(),
        width: z.number().finite().positive(),
        height: z.number().finite().positive(),
      })
      .strict(),
    viewportWidth: z.number().finite().positive(),
    viewportHeight: z.number().finite().positive(),
  })
  .strict();
const FrameOperationPointerRegisteredSchema = z
  .object({
    type: z.literal(FRAME_OPERATION_POINTER_REGISTERED),
    frameId: z.number().int().positive(),
    documentId: z.string().min(1),
    token: z.string().uuid(),
  })
  .strict();

export interface InstalledContentExecutor {
  identity: DocumentIdentity;
  executor: ContentPageExecutor;
  dispose(): void;
}

export function installDocumentRegistrationLifecycle(
  currentWindow: EventTarget,
  register: () => void | Promise<void>,
): { ready(): Promise<void>; dispose(): void } {
  let suspendedInBfCache = false;
  let readiness: Promise<void> = Promise.resolve();
  let registrationFailed = false;
  const registerSafely = () => {
    registrationFailed = false;
    try {
      readiness = Promise.resolve(register());
    } catch (error) {
      readiness = Promise.reject(error);
    }
    void readiness.catch(() => {
      registrationFailed = true;
    });
  };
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
    ready: () => {
      if (registrationFailed) registerSafely();
      return readiness;
    },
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
      parsed.data.method !== "page.tools.cancel" &&
      parsed.data.method !== "page.trajectory.configure"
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
      (message as { type?: unknown }).type === "duoflow.permission.revoked" &&
      "permission" in message &&
      typeof (message as { permission?: unknown }).permission === "string"
    ) {
      revoke((message as { permission: string }).permission);
    }
    return undefined;
  };
}

export interface ContentLifecycleNavigationMessage {
  type: "duoflow.lifecycle.spa-navigation";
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
      message.type !== "duoflow.lifecycle.spa-navigation" ||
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

/** Chrome's Errors page prints objects as "[object Object]"; always log code + message. */
function describeFailure(value: unknown): string {
  if (value instanceof Error)
    return `${value.name}: ${value.message}${value.stack ? `\n${value.stack}` : ""}`;
  if (value && typeof value === "object") {
    const record = value as { code?: unknown; error?: unknown; message?: unknown };
    const code = record.code === undefined ? "" : `${String(record.code)} `;
    const message = record.error ?? record.message;
    if (message !== undefined) return `${code}${String(message)}`.trim();
    try {
      return JSON.stringify(value).slice(0, 500);
    } catch {
      return Object.prototype.toString.call(value);
    }
  }
  return String(value);
}

/** Hooks/automation can't start on protected or not-yet-registered pages; that is not an error. */
function benignStartupFailure(value: unknown): boolean {
  const code = (value as { code?: unknown } | undefined)?.code;
  return (
    value === undefined ||
    code === "PERMISSION_DENIED" ||
    code === "PROTECTED_TARGET" ||
    code === "STALE_TARGET" ||
    code === "EXTENSION_CONTEXT_INVALIDATED"
  );
}

export function installContentExecutor(
  options: { isPageNetworkHookEnabled?: () => boolean } = {},
): InstalledContentExecutor {
  const identity = createDocumentIdentity();
  const background = createChromeRpcClient();
  let documentRegistrationReady: () => Promise<void> = () => Promise.resolve();
  const consoleCapture =
    window === window.top
      ? installPageConsoleCaptureBridge(
          window,
          identity.documentId,
          () => documentRegistrationReady(),
          (entries) =>
            background.call("console.capture", { documentId: identity.documentId, entries }),
          () => background.call("console.capture.ready", { documentId: identity.documentId }),
        )
      : undefined;
  const onConsoleFlushRequest = (
    message: unknown,
    sender: chrome.runtime.MessageSender,
    sendResponse: (response?: unknown) => void,
  ) => {
    const consoleCommand =
      typeof message === "object" && message !== null && "type" in message
        ? message.type
        : undefined;
    const messageDocumentId =
      typeof message === "object" && message !== null && "documentId" in message
        ? message.documentId
        : undefined;
    if (
      consoleCapture === undefined ||
      sender.id !== chrome.runtime.id ||
      messageDocumentId !== identity.documentId ||
      (consoleCommand !== "duoflow.console.clear" && consoleCommand !== "duoflow.console.flush")
    ) {
      return undefined;
    }
    if (consoleCommand === "duoflow.console.clear") {
      void consoleCapture
        .clearPending()
        .then((sequence) => sendResponse({ cleared: true, sequence }))
        .catch(() => sendResponse({ cleared: false }));
    } else {
      void consoleCapture
        .flush()
        .then(async (snapshot) => {
          await background.call("console.capture.snapshot", {
            documentId: identity.documentId,
            snapshot,
          });
          sendResponse({ flushed: true });
        })
        .catch(() => sendResponse({ flushed: false }));
    }
    return true;
  };
  chrome.runtime.onMessage.addListener(onConsoleFlushRequest);
  const authorizedPageToolDigests = new Map<string, Set<string>>();
  const pageTools = new PageToolBridgeClient(
    window,
    5_000,
    (name, digest) => authorizedPageToolDigests.get(name)?.has(digest) ?? false,
  );
  const pageSiteToolRegistration = new PageSiteToolRegistrationBridge({
    target: window,
    documentId: identity.documentId,
    authorize(name, digest) {
      const current = authorizedPageToolDigests.get(name) ?? new Set<string>();
      current.add(digest);
      authorizedPageToolDigests.set(name, current);
    },
    call: (method, params) => background.call(method, params),
  });
  const topDocument = window === window.top;
  const pageAutomation = topDocument
    ? createPageAutomationManager({
        document,
        window,
        documentId: identity.documentId,
        observeMutations: true,
        observeLifecycle: true,
        storage: {
          load: async () => {
            await documentRegistrationReady();
            return background.call("page.automation.load", { documentId: identity.documentId });
          },
          save: async (rules, options) => {
            await documentRegistrationReady();
            return background.call("page.automation.save", {
              documentId: identity.documentId,
              key: PAGE_AUTOMATION_STORAGE_KEY,
              rules,
              ...(options?.deletedIds === undefined ? {} : { deletedIds: options.deletedIds }),
            });
          },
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
          load: async () => {
            await documentRegistrationReady();
            return background.call("page.lifecycle-hooks.load", {
              documentId: identity.documentId,
            });
          },
          save: async (hooks, options) => {
            await documentRegistrationReady();
            return background.call("page.lifecycle-hooks.save", {
              documentId: identity.documentId,
              key: LIFECYCLE_HOOK_STORAGE_KEY,
              hooks,
              ...(options?.deletedIds === undefined ? {} : { deletedIds: options.deletedIds }),
            });
          },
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
          output.call(console, `[duoflow] lifecycle ${event}`, details ?? {});
        },
        executeHook: ({ hook, event, signal, executionId }) => {
          let cancelSent = false;
          const sendCancel = () => {
            if (cancelSent) return;
            cancelSent = true;
            void documentRegistrationReady()
              .then(() =>
                background.call("page.lifecycle-hooks.cancel", {
                  documentId: identity.documentId,
                  executionId,
                }),
              )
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
            documentRegistrationReady().then(() =>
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
            ),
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
  let frameOperationPointerRegistration: Promise<string | undefined> = Promise.resolve(undefined);
  const relayFrameOperationPointer = async (action: FrameOperationPointerAction) => {
    const token = await frameOperationPointerRegistration;
    if (!token) return;
    await chrome.runtime.sendMessage({ type: FRAME_OPERATION_POINTER_ACTION, token, ...action });
  };
  const executor = new ContentPageExecutor(
    document,
    identity.documentId,
    (runId, name, definitionDigest, args) =>
      background.call("agent.ui.run-tool", { runId, name, definitionDigest, arguments: args }),
    pageAutomation,
    lifecycleHooks,
    {
      ...(!topDocument
        ? {
            relayFrameOperationPointer: (action: FrameOperationPointerAction) => {
              void relayFrameOperationPointer(action).catch(() => undefined);
            },
          }
        : {}),
      ...(topDocument
        ? {
            nativeHttp: {
              read: async (limit: number) => {
                await documentRegistrationReady();
                return background.call("network.native.read", {
                  documentId: identity.documentId,
                  limit,
                });
              },
              clear: async () => {
                await documentRegistrationReady();
                return background.call("network.native.clear", { documentId: identity.documentId });
              },
            },
          }
        : {}),
      ...(options.isPageNetworkHookEnabled === undefined
        ? {}
        : { isPageNetworkHookEnabled: options.isPageNetworkHookEnabled }),
      retryPageAnnotation: (record) =>
        background.call("research.annotation.v3.retry", {
          pageUrl: record.pageKey,
          id: record.id,
          expectedRevision: record.revision,
          documentId: identity.documentId,
        }),
      refreshPageAnnotation: async (record) =>
        PageAnnotationRecordSchema.parse(
          await background.call("research.annotation.v3.manage", {
            pageUrl: record.pageKey,
            ownerConvId: "page-ui",
            documentId: identity.documentId,
            request: { action: "get", id: record.id },
          }),
        ),
      mutatePageAnnotations: async (records, action, value) => {
        if (records.length > 500) throw new Error("同组标注超过单次操作上限");
        const first = records[0];
        if (!first) return [];
        const colors: PageAnnotationRecord["presentation"]["color"][] = [
          "yellow",
          "green",
          "blue",
          "pink",
        ];
        const changes = records.map((record) => {
          if (action === "delete") {
            return {
              itemId: `delete_${record.id}`,
              op: "delete" as const,
              id: record.id,
              expectedRevision: record.revision,
            };
          }
          if (action === "color") {
            if (!colors.includes(value as (typeof colors)[number])) {
              throw new Error("标注颜色无效");
            }
            return {
              itemId: `color_${record.id}`,
              op: "update" as const,
              id: record.id,
              expectedRevision: record.revision,
              patch: {
                presentation: {
                  ...record.presentation,
                  color: value as (typeof colors)[number],
                },
              },
            };
          }
          const sections = [...(record.content?.sections ?? [])];
          const noteIndex = sections.findIndex((section) =>
            /^(注释|note)$/i.test(section.title ?? ""),
          );
          if (action === "removeNote") {
            const hasNamedNote = sections.some((section) =>
              /^(注释|note)$/i.test(section.title ?? ""),
            );
            const retainedSections = sections.filter((section) =>
              hasNamedNote
                ? !/^(注释|note)$/i.test(section.title ?? "")
                : record.purpose !== "note" && record.presentation.style !== "note",
            );
            const content =
              record.content &&
              (record.content.title ||
                retainedSections.length > 0 ||
                (record.content.sources?.length ?? 0) > 0)
                ? { ...record.content, sections: retainedSections }
                : null;
            return {
              itemId: `remove_note_${record.id}`,
              op: "update" as const,
              id: record.id,
              expectedRevision: record.revision,
              patch: {
                content,
                presentation: { ...record.presentation, style: "highlight" as const },
                purpose: null,
              },
            };
          }
          const nextSection = { title: "注释", markdown: value ?? "" };
          if (noteIndex >= 0) sections[noteIndex] = nextSection;
          else sections.push(nextSection);
          return {
            itemId: `note_${record.id}`,
            op: "update" as const,
            id: record.id,
            expectedRevision: record.revision,
            patch: {
              content: { ...(record.content ?? {}), sections },
              presentation: { ...record.presentation, style: "note" as const },
              purpose: "note",
            },
          };
        });
        const result = z
          .object({ ok: z.boolean(), saved: z.boolean().optional() })
          .passthrough()
          .parse(
            await background.call("research.annotation.v3.manage", {
              pageUrl: first.pageKey,
              ownerConvId: "page-ui",
              documentId: identity.documentId,
              request: {
                action: "apply_batch",
                requestKey: `annotation-card-${crypto.randomUUID()}`,
                changes,
                failureMode: "all_or_nothing",
              },
            }),
          );
        if (!result.ok || result.saved === false) {
          throw new Error("标注更新未提交，请刷新后重试");
        }
        if (action === "delete") return [];
        return Promise.all(
          records.map(async (record) =>
            PageAnnotationRecordSchema.parse(
              await background.call("research.annotation.v3.manage", {
                pageUrl: record.pageKey,
                ownerConvId: "page-ui",
                documentId: identity.documentId,
                request: { action: "get", id: record.id },
              }),
            ),
          ),
        );
      },
    },
  );
  let annotationLoadGeneration = 0;
  const annotationLifecycleDisposers: Array<() => void> = [];
  const annotationRescanTimers = new Set<number>();
  const clearAnnotationRescanTimers = () => {
    for (const timer of annotationRescanTimers) window.clearTimeout(timer);
    annotationRescanTimers.clear();
  };
  const reconcilePageAnnotations = async (pageUrl: string) => {
    const generation = ++annotationLoadGeneration;
    const records = await collectAllAnnotationPages(async (cursor) =>
      z
        .object({
          items: z.array(PageAnnotationRecordSchema),
          nextCursor: z.string().nullable(),
        })
        .strict()
        .parse(
          await background.call("research.annotation.v3.manage", {
            pageUrl,
            ownerConvId: "page-ui",
            documentId: identity.documentId,
            request: {
              action: "list",
              limit: 100,
              ...(cursor === undefined ? {} : { cursor }),
            },
          }),
        ),
    );
    if (generation !== annotationLoadGeneration || pageUrl !== location.href) return;
    const batchId = crypto.randomUUID();
    await executor.execute({ type: "renderPageAnnotations", action: "beginReconcile", batchId });
    for (let offset = 0; offset < records.length; offset += 100) {
      if (generation !== annotationLoadGeneration || pageUrl !== location.href) return;
      await executor.execute({
        type: "renderPageAnnotations",
        action: "appendReconcile",
        batchId,
        records: records.slice(offset, offset + 100),
      });
    }
    if (generation !== annotationLoadGeneration || pageUrl !== location.href) return;
    const rendered = (await executor.execute({
      type: "renderPageAnnotations",
      action: "commitReconcile",
      batchId,
    })) as { results?: Array<{ status?: string }> };
    return rendered.results?.some((result) => result.status === "unresolved") ?? false;
  };
  const reconcileWithLazyContentRetries = async (pageUrl: string, attempt = 0): Promise<void> => {
    try {
      await reconcilePageAnnotations(pageUrl);
      if (attempt >= 2 || pageUrl !== location.href) return;
      const timer = window.setTimeout(
        () => {
          annotationRescanTimers.delete(timer);
          void reconcileWithLazyContentRetries(pageUrl, attempt + 1);
        },
        attempt === 0 ? 2_000 : 4_000,
      );
      annotationRescanTimers.add(timer);
    } catch (error) {
      console.warn("[duoflow] 页面标注加载失败", error);
    }
  };
  const schedulePageAnnotationReconcile = (pageUrl = location.href) => {
    clearAnnotationRescanTimers();
    if (document.body) {
      void reconcileWithLazyContentRetries(pageUrl);
      return;
    }
    const onDomReady = () => {
      void reconcileWithLazyContentRetries(pageUrl);
    };
    document.addEventListener("DOMContentLoaded", onDomReady, { once: true });
    annotationLifecycleDisposers.push(() =>
      document.removeEventListener("DOMContentLoaded", onDomReady),
    );
  };
  if (!topDocument) {
    // A subframe can execute page commands, but the visual pointer is owned by
    // the top document so embedded pages do not create duplicate overlays.
    executor.setOperationPointerEnabled(false);
  }
  const loadPublicPageSettings = () =>
    background.call<{
      agent?: { uiLocale?: "system" | "zh-CN" | "en" };
      capabilities?: {
        agentOperationPointerEnabled?: boolean;
        agentOperationPointerPace?: "normal" | "demo";
      };
      shortcuts?: { highlightEngine?: "mark" | "highlight" };
    }>("settings.public.get", {});
  let annotationSettingsRequest = 0;
  const applyHighlightEngine = (request: number, engine: "mark" | "highlight" | undefined) => {
    if (request !== annotationSettingsRequest) return;
    if (engine === "mark" || engine === "highlight")
      executor.setPageAnnotationHighlightEngine(engine);
  };
  const applySkillRecordingBarLocale = (uiLocale: "system" | "zh-CN" | "en" | undefined) => {
    const resolved = resolveLocale(uiLocale ?? "system", chrome.i18n?.getUILanguage?.());
    skillRecordingBar?.setLocale?.(resolved === "en" ? "en" : "zh-CN");
  };
  const applyOperationPointerSettings = (
    request: number,
    capabilities:
      | {
          agentOperationPointerEnabled?: boolean;
          agentOperationPointerPace?: "normal" | "demo";
        }
      | undefined,
  ) => {
    if (request !== annotationSettingsRequest) return;
    const enabled = capabilities?.agentOperationPointerEnabled;
    if (typeof enabled === "boolean") {
      executor.setOperationPointerEnabled(
        shouldEnableOperationPointerForFrame(topDocument, enabled),
      );
    }
    const pace = capabilities?.agentOperationPointerPace;
    if (pace === "normal" || pace === "demo") executor.setOperationPointerPace(pace);
  };
  const onSettingsMessage = (message: unknown, sender: chrome.runtime.MessageSender) => {
    if (
      !topDocument ||
      sender.id !== chrome.runtime.id ||
      sender.tab !== undefined ||
      !message ||
      typeof message !== "object" ||
      !("type" in message) ||
      message.type !== "duoflow.settings.changed"
    )
      return;
    const request = ++annotationSettingsRequest;
    void loadPublicPageSettings()
      .then((snapshot) => {
        applyHighlightEngine(request, snapshot.shortcuts?.highlightEngine);
        applySkillRecordingBarLocale(snapshot.agent?.uiLocale);
        applyOperationPointerSettings(request, snapshot.capabilities);
      })
      .catch(() => undefined);
  };
  const initialSettingsRequest = ++annotationSettingsRequest;
  void Promise.resolve()
    .then(() => documentRegistrationReady())
    .then(loadPublicPageSettings)
    .then((snapshot) => {
      applyHighlightEngine(initialSettingsRequest, snapshot.shortcuts?.highlightEngine);
      applySkillRecordingBarLocale(snapshot.agent?.uiLocale);
      applyOperationPointerSettings(initialSettingsRequest, snapshot.capabilities);
    })
    .catch((error: unknown) => {
      console.warn("[duoflow] 指针设置加载失败", error);
    });
  const trajectory = new PageTrajectoryObserver(document, window, identity.documentId, (packet) =>
    background.call("recording.observations", packet),
  );
  executor.setTrajectoryObservers({
    network: (entry) => trajectory.network(entry),
    pointer: (data) => trajectory.pointer(data),
  });

  // Phase 1/2: Background-first cross-page Skill Recording capture + localized draggable REC bar.
  const skillRecordingBar = topDocument
    ? createSkillRecordingBar<SkillRecordingSession>({
        document,
        locale: resolveLocale("system", chrome.i18n?.getUILanguage?.()) === "en" ? "en" : "zh-CN",
        onPause: () => {
          void background
            .call("skill-recording.manage", { action: "pause" })
            .catch(() => undefined);
        },
        onResume: () => {
          void background
            .call("skill-recording.manage", { action: "resume" })
            .catch(() => undefined);
        },
        onFinish: (state) => {
          void background
            .call("skill-recording.manage", {
              action: "stop",
              conversationId: state.conversationId,
              triggerSynthesis: true,
            })
            .catch(() => undefined);
        },
        onCancel: () => {
          void background
            .call("skill-recording.manage", { action: "cancel" })
            .catch(() => undefined);
        },
      })
    : undefined;

  const skillRecordingCapture = createSkillRecordingCapture({
    document,
    window,
    ...(topDocument ? {} : { framePath: `frame:${frameWindowIndex(window)}` }),
    onCapture: (payload) => {
      void background
        .call("skill-recording.manage", {
          action: "append_step",
          step: payload.step,
          ...(payload.coalesceKey ? { coalesceKey: payload.coalesceKey } : {}),
          pageUrl: payload.pageUrl,
        })
        .catch(() => undefined);
    },
    onStepEffect: (effect) => {
      void background
        .call("skill-recording.manage", {
          action: "annotate_step_effect",
          effect,
        })
        .catch(() => undefined);
    },
    onPageContext: (context) => {
      if (!topDocument) return;
      void background
        .call("skill-recording.manage", {
          action: "record_page_context",
          context,
        })
        .catch(() => undefined);
    },
    onRequestKeyframe: (reason, pageUrl) => {
      if (!topDocument) return;
      void background
        .call("skill-recording.manage", {
          action: "capture_keyframe",
          reason,
          pageUrl,
        })
        .catch(() => undefined);
    },
  });

  const skillRecordingTelemetry = topDocument
    ? createSkillRecordingTelemetry({
        document,
        window,
        onFlush: (batch) => {
          void background
            .call("skill-recording.manage", {
              action: "append_telemetry",
              ...(batch.pointerEvents ? { pointerEvents: batch.pointerEvents } : {}),
              ...(batch.domSnapshot ? { domSnapshot: batch.domSnapshot } : {}),
            })
            .catch(() => undefined);
        },
      })
    : undefined;

  const applySkillRecordingSession = (state: SkillRecordingSession | null | undefined) => {
    skillRecordingBar?.update(state ?? null);
    if (state?.status === "recording") {
      skillRecordingCapture.start();
      skillRecordingTelemetry?.start(state.startedAt);
    } else {
      skillRecordingCapture.stop();
      skillRecordingTelemetry?.stop();
    }
  };

  const onSkillRecordingBroadcast = (message: unknown, sender: chrome.runtime.MessageSender) => {
    if (sender.id !== chrome.runtime.id) return;
    if (
      message &&
      typeof message === "object" &&
      "type" in message &&
      (message as { type?: unknown }).type === SKILL_RECORDING_BROADCAST_TYPE
    ) {
      applySkillRecordingSession(
        (message as { state?: SkillRecordingSession | null }).state ?? null,
      );
    }
  };
  chrome.runtime.onMessage.addListener(onSkillRecordingBroadcast);

  // Sync active recording immediately on page load so cross-page / reload flows never lose state.
  void Promise.resolve()
    .then(() => documentRegistrationReady())
    .then(() => background.call("skill-recording.manage", { action: "status" }))
    .then((result) => {
      const state =
        result && typeof result === "object" && "state" in result
          ? ((result as { state?: SkillRecordingSession | null }).state ?? null)
          : null;
      applySkillRecordingSession(state);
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
  router.register("page.trajectory.configure", CaptureConfigSchema, async (config) => {
    assertDocument(config.documentId);
    await trajectory.configure(config);
    return { configured: true, flushed: !trajectory.deliveryFailed() };
  });
  const onMessage = createContentMessageHandler(identity, (message) => router.dispatch(message));
  const commandPorts = new Set<() => void>();
  const onCommandPort = (port: chrome.runtime.Port) => {
    if (port.name !== PAGE_COMMAND_PORT) return;
    if (port.sender?.id !== chrome.runtime.id) {
      port.disconnect();
      return;
    }
    let cleanup: () => void;
    const forget = onPortDisconnect(port, () => {
      commandPorts.delete(cleanup);
      port.onDisconnect.removeListener(forget);
    });
    cleanup = registerPageCommandPort(port, identity.documentId, (command, signal) =>
      executor.execute(command, signal),
    );
    commandPorts.add(cleanup);
  };
  chrome.runtime.onConnect.addListener(onCommandPort);
  const onLifecycleMessage = createContentLifecycleMessageHandler(identity, (event) => {
    if (window !== window.top) return;
    void pageAutomation?.handleLifecycle(event).catch(() => undefined);
    void lifecycleHooks?.handleLifecycle(event).catch(() => undefined);
    if (event.type === "spa_navigation") {
      schedulePageAnnotationReconcile(event.url);
      publishShellCommand({ type: "duoflow.shell.refresh-research" });
    }
  });
  const onPermissionMessage = createContentPermissionMessageHandler((permission) => {
    if (permission === "enhancedControl") lifecycleHooks?.dispose("permission_revoked");
    if (permission === "enhancedControl" || permission === "pageExtensions") {
      authorizedPageToolDigests.clear();
      pageTools.revoke();
    }
  });
  const onAnnotationMessage = createAnnotationChangeHandler(
    identity.documentId,
    () => location.href,
    async (pageUrl) => {
      publishShellCommand({ type: "duoflow.shell.refresh-research" });
      await reconcilePageAnnotations(pageUrl);
    },
  );
  const registeredFrameTokens = new Map<number, { token: string; documentId: string }>();
  const onFrameOperationPointerMessage = (
    message: unknown,
    sender: chrome.runtime.MessageSender,
    sendResponse: (response: unknown) => void,
  ) => {
    if (sender.id !== chrome.runtime.id || sender.tab !== undefined || sender.frameId !== undefined)
      return;
    if (
      message &&
      typeof message === "object" &&
      "type" in message &&
      message.type === FRAME_OPERATION_POINTER_INDEX
    ) {
      sendResponse(frameWindowIndex(window));
      return;
    }
    const registered = FrameOperationPointerRegisteredSchema.safeParse(message);
    if (registered.success) {
      registeredFrameTokens.set(registered.data.frameId, {
        token: registered.data.token,
        documentId: registered.data.documentId,
      });
      return;
    }
    const parsed = FrameOperationPointerMessageSchema.safeParse(message);
    const frameIdentity = parsed.success
      ? registeredFrameTokens.get(parsed.data.frameId)
      : undefined;
    if (
      !parsed.success ||
      !frameIdentity ||
      frameIdentity.documentId !== parsed.data.documentId ||
      frameIdentity.token !== parsed.data.token
    )
      return;
    void resolveFrameElement(
      document,
      () =>
        chrome.runtime.sendMessage({
          type: FRAME_OPERATION_POINTER_RESOLVE,
          frameId: parsed.data.frameId,
          documentId: frameIdentity.documentId,
          token: frameIdentity.token,
        }),
      (iframe) => {
        if (registeredFrameTokens.get(parsed.data.frameId) !== frameIdentity) return;
        const bounds = iframe.getBoundingClientRect();
        const mapped = framePointerRectToParent(
          parsed.data.rect,
          { width: parsed.data.viewportWidth, height: parsed.data.viewportHeight },
          {
            left: bounds.left,
            top: bounds.top,
            width: bounds.width,
            height: bounds.height,
            offsetWidth: iframe.offsetWidth,
            offsetHeight: iframe.offsetHeight,
            clientLeft: iframe.clientLeft,
            clientTop: iframe.clientTop,
            clientWidth: iframe.clientWidth,
            clientHeight: iframe.clientHeight,
          },
        );
        if (!mapped) return;
        const point = parsed.data.point
          ? {
              x:
                mapped.left +
                ((parsed.data.point.x - parsed.data.rect.left) * mapped.width) /
                  parsed.data.rect.width,
              y:
                mapped.top +
                ((parsed.data.point.y - parsed.data.rect.top) * mapped.height) /
                  parsed.data.rect.height,
            }
          : undefined;
        if (topDocument) executor.showOperationPointerFromFrame(mapped, parsed.data.action, point);
        else
          void relayFrameOperationPointer({
            action: parsed.data.action,
            rect: mapped,
            ...(point ? { point } : {}),
            viewportWidth: window.innerWidth,
            viewportHeight: window.innerHeight,
          }).catch(() => undefined);
      },
    ).catch(() => undefined);
  };
  chrome.runtime.onMessage.addListener(onFrameOperationPointerMessage);
  if (!topDocument)
    frameOperationPointerRegistration = chrome.runtime
      .sendMessage({ type: FRAME_OPERATION_POINTER_REGISTER })
      .then((response: unknown) => {
        return typeof response === "string" ? response : undefined;
      })
      .catch(() => undefined);
  chrome.runtime.onMessage.addListener(onMessage);
  chrome.runtime.onMessage.addListener(onLifecycleMessage);
  chrome.runtime.onMessage.addListener(onPermissionMessage);
  chrome.runtime.onMessage.addListener(onAnnotationMessage);
  chrome.runtime.onMessage.addListener(onSettingsMessage);
  const registration = installDocumentRegistrationLifecycle(window, () => {
    return background.call("document.register", identity).then(() => undefined);
  });
  documentRegistrationReady = registration.ready;
  if (topDocument) schedulePageAnnotationReconcile(location.href);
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
      if (type === "spa_navigation") schedulePageAnnotationReconcile(location.href);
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
    void Promise.allSettled([pageAutomation?.start(), lifecycleHooks?.start()])
      .then(([pageResult, lifecycleResult]) => {
        const pageStarted = pageResult.status === "fulfilled" ? pageResult.value : undefined;
        const lifecycleStarted =
          lifecycleResult.status === "fulfilled" ? lifecycleResult.value : undefined;
        if (pageResult.status === "rejected") {
          console.warn(
            `[duoflow] page automation startup failed: ${describeFailure(pageResult.reason)}`,
          );
        } else if (pageStarted?.ok !== true && !benignStartupFailure(pageStarted)) {
          console.warn(`[duoflow] page automation startup failed: ${describeFailure(pageStarted)}`);
        }
        if (lifecycleResult.status === "rejected") {
          console.warn(
            `[duoflow] lifecycle Hook startup failed: ${describeFailure(lifecycleResult.reason)}`,
          );
        } else if (lifecycleStarted?.ok !== true && !benignStartupFailure(lifecycleStarted)) {
          console.warn(
            `[duoflow] lifecycle Hook startup failed: ${describeFailure(lifecycleStarted)}`,
          );
        }
        pageAutomationStarted = pageStarted?.ok === true || lifecycleStarted?.ok === true;
        if (pageStarted?.ok === true) {
          return pageAutomation?.handleLifecycle({
            type: "document_start",
            documentId: identity.documentId,
            url: location.href,
          });
        }
        return undefined;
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
      chrome.runtime.onConnect.removeListener(onCommandPort);
      for (const cleanup of commandPorts) cleanup();
      commandPorts.clear();
      annotationLoadGeneration += 1;
      clearAnnotationRescanTimers();
      chrome.runtime.onMessage.removeListener(onMessage);
      chrome.runtime.onMessage.removeListener(onLifecycleMessage);
      chrome.runtime.onMessage.removeListener(onPermissionMessage);
      chrome.runtime.onMessage.removeListener(onAnnotationMessage);
      chrome.runtime.onMessage.removeListener(onSettingsMessage);
      annotationSettingsRequest += 1;
      chrome.runtime.onMessage.removeListener(onFrameOperationPointerMessage);
      chrome.runtime.onMessage.removeListener(onConsoleFlushRequest);
      chrome.runtime.onMessage.removeListener(onSkillRecordingBroadcast);
      skillRecordingCapture.dispose();
      skillRecordingTelemetry?.dispose();
      skillRecordingBar?.dispose();
      pageSiteToolRegistration.dispose();
      authorizedPageToolDigests.clear();
      if (onAutomationStorageChanged !== undefined) {
        chrome.storage.onChanged.removeListener(onAutomationStorageChanged);
      }
      while (lifecycleDisposers.length) lifecycleDisposers.pop()?.();
      trajectory.dispose();
      executor.dispose();
      pageTools.dispose();
      pageRuntimePlugins.dispose();
      registration.dispose();
      consoleCapture?.dispose();
      while (annotationLifecycleDisposers.length) annotationLifecycleDisposers.pop()?.();
    },
  };
}
