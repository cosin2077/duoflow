import type { PageTarget, ToolDefinition } from "@web-assist/contracts";

import { createRpcClient } from "../../platform/messaging/client";
import type { WebAssistDatabase } from "../../platform/storage/database";
import type { ArtifactService } from "../artifacts/service";
import { registerBrowserControlTools } from "../browser-control/tools";
import type { PageSourceWorkspaceApi } from "../page-source/source";
import { registerPageSourceTools } from "../page-source/tools";
import { AnnotationService } from "../research/annotations";
import { MemoryService } from "../research/memory";
import type { SearchProvider } from "../search/provider";
import { type ToolExecutionContext, ToolRegistry } from "../tools/registry";
import { registerAgentStatusTools } from "./agent-status-tools";
import {
  type BrowserRuntimeToolDependencies,
  registerBrowserRuntimeTools,
} from "./browser-runtime-tools";
import { registerConversationTools } from "./conversation-tools";
import { registerFileTools } from "./file-tools";
import { registerMemoryTools } from "./memory-tools";
import { type NativeBrowserToolDependencies, registerNativeBrowserTools } from "./native-tools";
import { registerPageModificationTools } from "./page-modification-tools";
import {
  type BrowserNavigationExecutor,
  type PageCommandSender,
  registerPageTools,
} from "./page-tools";
import { registerReadingAidTools } from "./reading-aid-tools";
import { type ResearchToolDependencies, registerResearchTools } from "./research-tools";
import { registerStateTools, ToolStateService } from "./state-tools";

export type { BrowserNavigationExecutor, PageCommandSender } from "./page-tools";

export interface BrowserToolDependencies {
  database: WebAssistDatabase;
  search: SearchProvider;
  fetch: typeof fetch;
  safeFetchText?: ResearchToolDependencies["safeFetchText"];
  cdp: ResearchToolDependencies["cdp"] & BrowserRuntimeToolDependencies["cdp"];
  downloads: BrowserRuntimeToolDependencies["downloads"];
  artifacts: Pick<ArtifactService, "create" | "get">;
  browserControl?: Parameters<typeof registerBrowserControlTools>[1];
  nativeBrowser?: NativeBrowserToolDependencies;
  storeBrowserCapture?: NonNullable<Parameters<typeof registerBrowserControlTools>[2]>;
  pageSource?: Pick<
    PageSourceWorkspaceApi,
    "capture" | "search" | "read" | "list" | "applyOverlay" | "removeOverlay" | "listOverlays"
  >;
  runSubAgent: ResearchToolDependencies["runSubAgent"];
  interpretScreenshot?: ResearchToolDependencies["interpretScreenshot"];
  requestCompaction: BrowserRuntimeToolDependencies["requestCompaction"];
  openBackgroundTask?: BrowserRuntimeToolDependencies["openBackgroundTask"];
  isPageModificationEnabled(): Promise<boolean>;
  resolveUiToolDefinition?: (
    name: string,
    context: ToolExecutionContext,
  ) => Promise<ToolDefinition | undefined>;
  crossTab?: {
    execute(runId: string, input: unknown, context: { source?: PageTarget }): Promise<unknown>;
  };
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
): ToolRegistry {
  const registry = registerPageTools(new ToolRegistry(), send, navigation);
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
  const annotations = new AnnotationService(dependencies.database);
  const memories = new MemoryService(dependencies.database);
  const state = new ToolStateService(dependencies.database);
  const registry = createPageToolRegistry(
    send,
    navigation,
    dependencies.isPageModificationEnabled,
    dependencies.resolveUiToolDefinition,
  );
  registerResearchTools(registry, send, {
    search: dependencies.search,
    annotations,
    fetch: dependencies.fetch,
    safeFetchText:
      dependencies.safeFetchText ??
      (async () => {
        throw new Error("配置 HTTP Server 后才能安全访问域名索引");
      }),
    cdp: dependencies.cdp,
    artifacts: dependencies.artifacts,
    runSubAgent: dependencies.runSubAgent,
    ...(dependencies.interpretScreenshot === undefined
      ? {}
      : { interpretScreenshot: dependencies.interpretScreenshot }),
  });
  registerReadingAidTools(registry, send, dependencies.database);
  registerBrowserRuntimeTools(registry, {
    cdp: dependencies.cdp,
    downloads: dependencies.downloads,
    requestCompaction: dependencies.requestCompaction,
    ...(dependencies.openBackgroundTask === undefined
      ? {}
      : { openBackgroundTask: dependencies.openBackgroundTask }),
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
  );
  registerAgentStatusTools(registry, dependencies.database);
  registerMemoryTools(registry, memories);
  registerConversationTools(registry, dependencies.database);
  registerFileTools(registry, dependencies.artifacts, send, {
    cdp: dependencies.cdp,
    ...(dependencies.interpretScreenshot === undefined
      ? {}
      : { interpretScreenshot: dependencies.interpretScreenshot }),
  });
  if (dependencies.nativeBrowser) registerNativeBrowserTools(registry, dependencies.nativeBrowser);
  return registry;
}

export const chromePageCommandSender: PageCommandSender = (target, command) =>
  createRpcClient((request) =>
    chrome.tabs.sendMessage(target.tabId, request, { frameId: target.frameId }),
  ).call("page.execute", { documentId: target.documentId, command });

export async function cleanupPageModifications(
  send: PageCommandSender,
  target: PageTarget | undefined,
  runId: string,
): Promise<void> {
  if (!target?.documentId) return;
  await send(target, { type: "cleanupModifications", ownerId: runId });
}
