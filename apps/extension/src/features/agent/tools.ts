import {
  ArtifactIdSchema,
  type Conversation,
  domainError,
  type PageTarget,
  type ToolDefinition,
} from "@duoflow/contracts";
import { createRpcClient } from "../../platform/messaging/client";
import { chromePageVerification } from "../../platform/messaging/page-command-port";
import type { DuoFlowDatabase } from "../../platform/storage/database";
import type { ArtifactService } from "../artifacts/service";
import { bytesToBase64 } from "../backup/types";
import { registerBrowserControlTools } from "../browser-control/tools";
import { MAX_UPLOAD_FILE_BYTES } from "../page-control/upload-policy";
import type { PageSourceWorkspaceApi } from "../page-source/source";
import { registerPageSourceTools } from "../page-source/tools";
import { PageAnnotationRepository, PageAnnotationService } from "../research/annotation-v3";
import { MemoryService } from "../research/memory";
import { PageMonitorService, registerMonitorTool } from "../runtime/monitor";
import type { SearchProvider } from "../search/provider";
import { type ToolExecutionContext, ToolRegistry } from "../tools/registry";
import { type AgentConfigSettingsAdapter, registerAgentConfigTool } from "./agent-config-tools";
import { registerAgentStatusTools } from "./agent-status-tools";
import {
  type BrowserRuntimeToolDependencies,
  registerBrowserRuntimeTools,
} from "./browser-runtime-tools";
import { registerConversationTools } from "./conversation-tools";
import { registerExtensionManagementTools } from "./extension-management-tools";
import {
  conversationFileSystemWorkspaceId,
  FileSystemService,
  MAX_FILE_BYTES,
} from "./file-system";
import { registerFileSystemTool } from "./file-system-tools";
import { registerFileTools } from "./file-tools";
import { registerAgentLibraryTool } from "./library-tools";
import { registerMemoryTools } from "./memory-tools";
import type { ModelProcessingService } from "./model-processing";
import { registerModelProcessingTools } from "./model-tools";
import { type NativeBrowserToolDependencies, registerNativeBrowserTools } from "./native-tools";
import { registerPageModificationTools } from "./page-modification-tools";
import {
  type BrowserNavigationExecutor,
  type PageCommandSender,
  registerPageTools,
  type UploadAttachmentResolver,
} from "./page-tools";
import { type ReadUserPdf, type RenderUserPdfPage, registerPdfTool } from "./pdf-tool";
import { ReflectionLog, type ReflectionTiming, registerReflectionTool } from "./reflection-log";
import { type ResearchToolDependencies, registerResearchTools } from "./research-tools";
import { registerScriptTools, type ScriptToolDependencies } from "./script-tools";
import { registerStateTools, ToolStateService } from "./state-tools";
import { registerToolDiscovery, type ToolDiscoveryService } from "./tool-discovery";
import { registerUserInputTools } from "./user-input";

export type { BrowserNavigationExecutor, PageCommandSender } from "./page-tools";

function createUploadAttachmentResolver(
  database: DuoFlowDatabase,
  artifacts: BrowserToolDependencies["artifacts"],
): UploadAttachmentResolver {
  // One service per resolver, not per upload: it is stateless over the shared database.
  const filesystem = new FileSystemService(database);
  return async ({ fileRef, name, maxBytes }, context) => {
    context.signal?.throwIfAborted();
    if (!context.conversationId) {
      throw domainError("PERMISSION_DENIED", "附件上传必须绑定当前会话");
    }
    if (fileRef.startsWith("fileRef")) {
      const original = await filesystem.readOriginal(
        { fileRef },
        {
          workspaceId: conversationFileSystemWorkspaceId(
            context.conversationId,
            context.workspaceOrigin ?? context.site,
          ),
          ownerConvId: context.conversationId,
          ...(context.signal ? { signal: context.signal } : {}),
        },
      );
      if (
        original.bytes.byteLength > MAX_UPLOAD_FILE_BYTES ||
        (maxBytes !== undefined && original.bytes.byteLength > maxBytes)
      )
        throw domainError("QUOTA_EXCEEDED", "文件原件超过上传限制");
      return {
        name: name ?? original.file.path.split("/").at(-1) ?? "file",
        mimeType: original.file.contentType,
        base64: bytesToBase64(original.bytes),
        size: original.bytes.byteLength,
        fileRef,
        revision: original.file.revision,
      };
    }
    const artifactId = ArtifactIdSchema.parse(fileRef);
    // Stop at the first owning user message instead of materializing every message in the
    // conversation: long conversations made this a full-table read on each upload.
    const owningMessage = await database.messages
      .where("conversationId")
      .equals(context.conversationId)
      .and(({ role, artifactIds }) => role === "user" && artifactIds.includes(artifactId))
      .first();
    if (owningMessage === undefined) {
      throw domainError("PERMISSION_DENIED", "fileRef 不属于当前会话的用户附件");
    }
    const artifact = await artifacts.get(artifactId);
    if (artifact?.kind !== "file") {
      throw domainError("NOT_FOUND", "当前会话附件原件不可用");
    }
    if (
      artifact.size > MAX_FILE_BYTES ||
      artifact.size > MAX_UPLOAD_FILE_BYTES ||
      (maxBytes !== undefined && artifact.size > maxBytes) ||
      artifact.blob.size !== artifact.size
    ) {
      throw domainError("INVALID_MESSAGE", "附件超过单文件或当前上传总量上限，或原件大小不匹配");
    }
    context.signal?.throwIfAborted();
    const bytes = new Uint8Array(await artifact.blob.arrayBuffer());
    context.signal?.throwIfAborted();
    if (bytes.byteLength !== artifact.size) {
      throw domainError("INVALID_MESSAGE", "附件原件读取长度不匹配");
    }
    return {
      name: name ?? artifact.name ?? "attachment",
      mimeType: artifact.mimeType,
      base64: bytesToBase64(bytes),
      size: artifact.size,
      fileRef: artifact.id,
      revision: artifact.sha256,
    };
  };
}

export interface BrowserToolDependencies {
  readUserPdf?: ReadUserPdf;
  renderUserPdfPage?: RenderUserPdfPage;
  discovery?: ToolDiscoveryService;
  monitor?: PageMonitorService;
  database: DuoFlowDatabase;
  memories?: MemoryService;
  search: SearchProvider;
  fetch: typeof fetch;
  cdp: ResearchToolDependencies["cdp"] & BrowserRuntimeToolDependencies["cdp"];
  downloads: BrowserRuntimeToolDependencies["downloads"];
  clearConsoleLogs: BrowserRuntimeToolDependencies["clearConsoleLogs"];
  flushConsoleLogs: BrowserRuntimeToolDependencies["flushConsoleLogs"];
  artifacts: Pick<ArtifactService, "create" | "get">;
  browserControl?: Parameters<typeof registerBrowserControlTools>[1];
  nativeBrowser?: NativeBrowserToolDependencies;
  storeBrowserCapture?: NonNullable<Parameters<typeof registerBrowserControlTools>[2]>;
  pageSource?: Pick<
    PageSourceWorkspaceApi,
    "capture" | "search" | "read" | "list" | "applyOverlay" | "removeOverlay" | "listOverlays"
  >;
  runSubAgent: ResearchToolDependencies["runSubAgent"];
  modelProcessing?: ModelProcessingService;
  fileSystem?: FileSystemService;
  resolveAnnotationTarget?: ResearchToolDependencies["resolveAnnotationTarget"];
  renderAnnotations?: ResearchToolDependencies["renderAnnotations"];
  onAnnotationsChanged?: (pageUrl: string, documentId?: string) => Promise<unknown>;
  agentConfig?: AgentConfigSettingsAdapter;
  scripts?: ScriptToolDependencies;
  interpretScreenshot?: ResearchToolDependencies["interpretScreenshot"];
  visionTimeoutMs?: number;
  shouldInterpretScreenshot?: ResearchToolDependencies["shouldInterpretScreenshot"];
  captureVisibleViewport?: ResearchToolDependencies["captureVisibleViewport"];
  withScreenshotUiHidden?: ResearchToolDependencies["withScreenshotUiHidden"];
  downloadBlob?: ResearchToolDependencies["downloadBlob"];
  renderHtmlToPdf?: ResearchToolDependencies["renderHtmlToPdf"];
  requestCompaction: BrowserRuntimeToolDependencies["requestCompaction"];
  openBackgroundTask?: BrowserRuntimeToolDependencies["openBackgroundTask"];
  switchTab?: BrowserRuntimeToolDependencies["switchTab"];
  renameConversation?: (
    id: Conversation["id"],
    title: string,
    expectedRevision: number,
  ) => Promise<Conversation>;
  deleteConversation?: (id: Conversation["id"], expectedRevision: number) => Promise<void>;
  deleteAnchoredConversation?: (
    anchorId: string,
    id: Conversation["id"],
    expectedRevision: number,
  ) => Promise<void>;
  revealConversation?: (
    id: Conversation["id"],
    origin: string,
  ) => Promise<"revealed" | "source_page_opened" | "not_found">;
  openSourcePage?: (url: string) => Promise<void>;
  listPageTargets?: () => PageTarget[];
  isPageModificationEnabled(): Promise<boolean>;
  resolveUiToolDefinition?: (
    name: string,
    context: ToolExecutionContext,
  ) => Promise<ToolDefinition | undefined>;
  crossTab?: {
    execute(runId: string, input: unknown, context: { source?: PageTarget }): Promise<unknown>;
  };
  /** 反思写入计时出口：记录到执行轨迹，供定位「记录反思 118.7s」这类挂起。 */
  onReflectionTiming?: (timing: ReflectionTiming) => void;
}

const conditionalDomToolNames = new Set([
  "add_element",
  "remove_element",
  "set_style",
  "inject_css",
  "create_ui",
]);

export const browserControlToolNames = new Set([
  "browser_tabs_list",
  "browser_tab_open",
  "browser_tab_update",
  "browser_tab_group",
  "browser_tabs_close",
  "browser_capture_visible",
]);

export const pageSourceToolNames = new Set([
  "page_source_capture",
  "page_source_search",
  "page_source_read",
  "page_source_overlay_apply",
  "page_source_overlay_remove",
]);

export const CORE_DIRECT_TOOL_NAMES = new Set([
  // Layer 1: Page reading, observation & structured/CDP interaction (19)
  "page_snapshot",
  "get_page_text",
  "click_element",
  "click_at",
  "input_text",
  "press_key",
  "send_keys",
  "select_option",
  "hover_element",
  "check_element",
  "page_batch_actions",
  "cdp_batch_actions",
  "upload_files",
  "scroll",
  "wait",
  "wait_for",
  "navigate",
  "go_back",
  "take_screenshot",
  "save_page",
  // Layer 2: Diagnostics, web search & browser tab control (11)
  "network_log",
  "page_replay_observed_get",
  "web_search",
  "web_search_batch",
  "web_extract",
  "fetch_url",
  "switch_tab",
  "browser_tabs_list",
  "browser_tab_open",
  "browser_tab_update",
  "browser_tabs_close",
  "browser_tab_group",
  // Layer 3: Scripting, files, sub-agent & progressive tool discovery (6)
  "run_js",
  "file_system",
  "create_file",
  "spawn_sub_agent",
  "search_tools",
  "call_tool",
]);

const DEFERRED_TOOL_FOLD_THRESHOLD = 32;

const DEFERRED_CATEGORY_RULES: Array<{ label: string; test: (name: string) => boolean }> = [
  {
    label: "页面源码与高级交互",
    test: (name) =>
      [
        "get_page_html",
        "page_source_capture",
        "page_source_search",
        "page_source_read",
        "page_source_overlay_apply",
        "page_source_overlay_remove",
        "get_element_text",
        "drag_element",
        "console_logs",
      ].includes(name),
  },
  {
    label: "脚本与技能管理",
    test: (name) =>
      ["manage_scripts", "call_script", "manage_skills", "run_skill_guide"].includes(name),
  },
  {
    label: "记忆、文件下载与用户交互",
    test: (name) =>
      [
        "memorize",
        "manage_memory",
        "record_reflection",
        "lookup_messages",
        "global_store",
        "memo",
        "read_result",
        "read_pdf_attachment",
        "download_file",
        "copy_text",
        "notify_user",
        "ask_user",
        "update_agent_status",
      ].includes(name),
  },
  {
    label: "页面编辑与 UI",
    test: (name) =>
      [
        "add_element",
        "remove_element",
        "set_style",
        "inject_css",
        "render_ui",
        "create_ui",
        "guide_overlay",
        "request_page_control",
      ].includes(name),
  },
  {
    label: "录制、监控与自动化",
    test: (name) =>
      [
        "manage_skill_recording",
        "manage_page_automations",
        "monitor",
        "cross_page",
        "get_mouse_activity",
      ].includes(name),
  },
  {
    label: "校验与多媒体",
    test: (name) =>
      ["verify_html", "verify_js", "verify_research", "analyze_image", "llm_process"].includes(
        name,
      ),
  },
  {
    label: "会话、变量与扩展配置",
    test: (name) =>
      [
        "manage_tools",
        "manage_agent_library",
        "manage_agent_config",
        "manage_system_prompt",
        "manage_cookies",
        "manage_annotations",
        "storage",
        "var_save",
        "var_load",
        "var_clear",
        "compact_history",
        "export_conversation",
        "conversation_search",
        "conversation_get",
      ].includes(name),
  },
];

function formatDeferredCatalog(deferred: readonly ToolDefinition[]): string {
  const buckets = new Map<string, string[]>();
  const other: string[] = [];
  for (const tool of deferred) {
    const matched = DEFERRED_CATEGORY_RULES.find((rule) => rule.test(tool.name));
    if (matched) {
      const list = buckets.get(matched.label) ?? [];
      list.push(tool.name);
      buckets.set(matched.label, list);
    } else {
      other.push(tool.name);
    }
  }
  const lines = [...buckets.entries()].map(([label, names]) => `- ${label}：${names.join(", ")}`);
  if (other.length > 0) lines.push(`- 其他工具：${other.join(", ")}`);
  return `按需发现工具（共 ${deferred.length} 个低频或扩展工具已折叠 Schema；需要时先调用 search_tools 获取完整定义，再用 call_tool 调用）：\n${lines.join("\n")}`;
}

export function partitionDirectAndDeferredTools(tools: readonly ToolDefinition[]): {
  direct: ToolDefinition[];
  deferred: ToolDefinition[];
  catalogPrompt?: string;
} {
  const names = new Set(tools.map((tool) => tool.name));
  const hasDiscoveryProxy = names.has("search_tools") && names.has("call_tool");
  if (!hasDiscoveryProxy || tools.length <= DEFERRED_TOOL_FOLD_THRESHOLD) {
    return { direct: [...tools], deferred: [] };
  }
  const direct: ToolDefinition[] = [];
  const deferred: ToolDefinition[] = [];
  for (const tool of tools) {
    if (CORE_DIRECT_TOOL_NAMES.has(tool.name)) {
      direct.push(tool);
    } else {
      deferred.push(tool);
    }
  }
  if (deferred.length === 0) {
    return { direct, deferred };
  }
  return {
    direct,
    deferred,
    catalogPrompt: formatDeferredCatalog(deferred),
  };
}

export function splitBrowserToolDefinitions(
  definitions: ToolDefinition[],
  availability: {
    domToolsEnabled: boolean;
    runJsEnabled: boolean;
    enhancedControlEnabled: boolean;
    browserControlEnabled: boolean;
    pageSourceEnabled: boolean;
  },
): { always: ToolDefinition[]; optional: ToolDefinition[] } {
  const always: ToolDefinition[] = [];
  const optional: ToolDefinition[] = [];
  for (const definition of definitions) {
    if (browserControlToolNames.has(definition.name)) {
      if (availability.browserControlEnabled) optional.push(definition);
      continue;
    }
    if (pageSourceToolNames.has(definition.name)) {
      if (availability.pageSourceEnabled) optional.push(definition);
      continue;
    }
    if (conditionalDomToolNames.has(definition.name)) {
      if (availability.domToolsEnabled) optional.push(definition);
      continue;
    }
    if (definition.name === "run_js") {
      if (availability.runJsEnabled && availability.enhancedControlEnabled) {
        optional.push(definition);
      }
      continue;
    }
    always.push(definition);
  }
  return { always, optional };
}

export function createPageToolRegistry(
  send: PageCommandSender,
  navigation: BrowserNavigationExecutor,
  isPageModificationEnabled: () => Promise<boolean>,
  resolveUiToolDefinition?: BrowserToolDependencies["resolveUiToolDefinition"],
  fileSystem?: FileSystemService,
  resolveUploadAttachment?: UploadAttachmentResolver,
): ToolRegistry {
  const registry = registerPageTools(
    new ToolRegistry(),
    send,
    navigation,
    fileSystem,
    resolveUploadAttachment,
  );
  return registerPageModificationTools(
    registry,
    send,
    isPageModificationEnabled,
    resolveUiToolDefinition ?? (async (name) => registry.get(name)?.definition),
  );
}

export function createBrowserToolRegistry(
  send: PageCommandSender,
  navigation: BrowserNavigationExecutor,
  dependencies: BrowserToolDependencies,
): ToolRegistry {
  const pageAnnotations = new PageAnnotationService(
    new PageAnnotationRepository(dependencies.database),
    Date.now,
    dependencies.onAnnotationsChanged,
  );
  const memories = dependencies.memories ?? new MemoryService(dependencies.database);
  const state = new ToolStateService(dependencies.database);
  const registry = createPageToolRegistry(
    send,
    navigation,
    dependencies.isPageModificationEnabled,
    dependencies.resolveUiToolDefinition,
    dependencies.fileSystem,
    createUploadAttachmentResolver(dependencies.database, dependencies.artifacts),
  );
  registerUserInputTools(registry, dependencies.database, send);
  registerReflectionTool(
    registry,
    new ReflectionLog(
      dependencies.database,
      dependencies.agentConfig?.load,
      dependencies.onReflectionTiming === undefined
        ? {}
        : { onTiming: dependencies.onReflectionTiming },
    ),
  );
  registerMonitorTool(
    registry,
    dependencies.monitor ??
      new PageMonitorService({ database: dependencies.database, observe: async () => undefined }),
  );
  registerResearchTools(registry, send, {
    search: dependencies.search,
    pageAnnotations,
    fetch: dependencies.fetch,
    cdp: dependencies.cdp,
    artifacts: dependencies.artifacts,
    runSubAgent: dependencies.runSubAgent,
    ...(dependencies.fileSystem === undefined ? {} : { fileSystem: dependencies.fileSystem }),
    ...(dependencies.interpretScreenshot === undefined
      ? {}
      : { interpretScreenshot: dependencies.interpretScreenshot }),
    ...(dependencies.visionTimeoutMs === undefined
      ? {}
      : { visionTimeoutMs: dependencies.visionTimeoutMs }),
    ...(dependencies.modelProcessing === undefined
      ? {}
      : { modelProcessing: dependencies.modelProcessing }),
    ...(dependencies.resolveAnnotationTarget === undefined
      ? {}
      : { resolveAnnotationTarget: dependencies.resolveAnnotationTarget }),
    ...(dependencies.renderAnnotations === undefined
      ? {}
      : { renderAnnotations: dependencies.renderAnnotations }),
    ...(dependencies.captureVisibleViewport
      ? { captureVisibleViewport: dependencies.captureVisibleViewport }
      : {}),
    ...(dependencies.shouldInterpretScreenshot
      ? { shouldInterpretScreenshot: dependencies.shouldInterpretScreenshot }
      : {}),
    ...(dependencies.withScreenshotUiHidden
      ? { withScreenshotUiHidden: dependencies.withScreenshotUiHidden }
      : {}),
    ...(dependencies.downloadBlob ? { downloadBlob: dependencies.downloadBlob } : {}),
    ...(dependencies.renderHtmlToPdf ? { renderHtmlToPdf: dependencies.renderHtmlToPdf } : {}),
  });
  registerAgentLibraryTool(registry, {
    database: dependencies.database,
    pageAnnotations,
    ...(dependencies.renameConversation === undefined
      ? {}
      : { renameConversation: dependencies.renameConversation }),
    ...(dependencies.deleteConversation === undefined
      ? {}
      : { deleteConversation: dependencies.deleteConversation }),
    ...(dependencies.deleteAnchoredConversation === undefined
      ? {}
      : { deleteAnchoredConversation: dependencies.deleteAnchoredConversation }),
    ...(dependencies.revealConversation === undefined
      ? {}
      : { revealConversation: dependencies.revealConversation }),
    ...(dependencies.openSourcePage === undefined
      ? {}
      : { openSourcePage: dependencies.openSourcePage }),
    ...(dependencies.renderAnnotations === undefined
      ? {}
      : { renderAnnotations: dependencies.renderAnnotations }),
    ...(dependencies.onAnnotationsChanged === undefined
      ? {}
      : { onAnnotationsChanged: dependencies.onAnnotationsChanged }),
    sendPageCommand: async (target, command) => send(target, command),
    ...(dependencies.listPageTargets === undefined
      ? {}
      : { listPageTargets: dependencies.listPageTargets }),
  });
  if (dependencies.readUserPdf) {
    registerPdfTool(
      registry,
      dependencies.readUserPdf,
      dependencies.renderUserPdfPage
        ? {
            renderUserPdfPage: dependencies.renderUserPdfPage,
            artifacts: dependencies.artifacts,
            ...(dependencies.shouldInterpretScreenshot === undefined
              ? {}
              : { shouldInterpretScreenshot: dependencies.shouldInterpretScreenshot }),
            ...(dependencies.interpretScreenshot === undefined
              ? {}
              : { interpretScreenshot: dependencies.interpretScreenshot }),
          }
        : undefined,
    );
  }
  registerModelProcessingTools(registry, dependencies.modelProcessing);
  registerFileSystemTool(registry, dependencies.fileSystem);
  registerAgentConfigTool(registry, dependencies.agentConfig);
  registerExtensionManagementTools(registry, dependencies.agentConfig, dependencies.fileSystem);
  registerBrowserRuntimeTools(registry, {
    cdp: dependencies.cdp,
    downloads: dependencies.downloads,
    clearConsoleLogs: dependencies.clearConsoleLogs,
    flushConsoleLogs: dependencies.flushConsoleLogs,
    requestCompaction: dependencies.requestCompaction,
    ...(dependencies.openBackgroundTask === undefined
      ? {}
      : { openBackgroundTask: dependencies.openBackgroundTask }),
    ...(dependencies.switchTab === undefined ? {} : { switchTab: dependencies.switchTab }),
  });
  if (dependencies.browserControl) {
    registerBrowserControlTools(
      registry,
      dependencies.browserControl,
      dependencies.storeBrowserCapture,
    );
  }
  if (dependencies.pageSource) registerPageSourceTools(registry, dependencies.pageSource);
  registerStateTools(
    registry,
    state,
    dependencies.crossTab ?? {
      execute: async () => ({ ok: false, error: "cross_tab_runtime_unavailable" }),
    },
    dependencies.fileSystem,
    send,
  );
  registerScriptTools(registry, dependencies.scripts, dependencies.fileSystem);
  registerAgentStatusTools(registry, dependencies.database);
  registerMemoryTools(registry, memories, dependencies.fileSystem);
  registerConversationTools(registry, dependencies.database, {
    artifacts: dependencies.artifacts,
    downloads: dependencies.downloads,
    ...(dependencies.agentConfig === undefined ? {} : { agentConfig: dependencies.agentConfig }),
  });
  registerFileTools(registry, dependencies.artifacts, send, {
    cdp: dependencies.cdp,
    ...(dependencies.fileSystem === undefined ? {} : { fileSystem: dependencies.fileSystem }),
    ...(dependencies.interpretScreenshot === undefined
      ? {}
      : { interpretScreenshot: dependencies.interpretScreenshot }),
    ...(dependencies.visionTimeoutMs === undefined
      ? {}
      : { visionTimeoutMs: dependencies.visionTimeoutMs }),
  });
  if (dependencies.nativeBrowser) registerNativeBrowserTools(registry, dependencies.nativeBrowser);
  registerToolDiscovery(registry, dependencies.discovery);
  return registry;
}

export const chromePageCommandSender: PageCommandSender = (target, command, signal) => {
  if (command.type === "verifyCode" || command.type === "scrollVerification")
    return chromePageVerification(target, command, signal);
  signal?.throwIfAborted();
  return createRpcClient((request) =>
    chrome.tabs.sendMessage(target.tabId, request, { frameId: target.frameId }),
  ).call("page.execute", { documentId: target.documentId, command });
};

export async function cleanupPageModifications(
  send: PageCommandSender,
  target: PageTarget | undefined,
  runId: string,
): Promise<void> {
  if (!target?.documentId) return;
  await send(target, { type: "cleanupModifications", ownerId: runId });
}
