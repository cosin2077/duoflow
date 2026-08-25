import type { PageTarget, ToolDefinition } from "@web-assist/contracts";

import { createRpcClient } from "../../platform/messaging/client";
import type { WebAssistDatabase } from "../../platform/storage/database";
import type { ArtifactService } from "../artifacts/service";
import { AnnotationService } from "../research/annotations";
import { MemoryService } from "../research/memory";
import type { SearchProvider } from "../search/provider";
import { ToolRegistry } from "../tools/registry";
import {
  type BrowserRuntimeToolDependencies,
  registerBrowserRuntimeTools,
} from "./browser-runtime-tools";
import { registerConversationTools } from "./conversation-tools";
import { registerFileTools } from "./file-tools";
import { registerMemoryTools } from "./memory-tools";
import { registerPageModificationTools } from "./page-modification-tools";
import {
  type BrowserNavigationExecutor,
  type PageCommandSender,
  registerPageTools,
} from "./page-tools";
import { type ResearchToolDependencies, registerResearchTools } from "./research-tools";
import { registerStateTools, ToolStateService } from "./state-tools";

export type { BrowserNavigationExecutor, PageCommandSender } from "./page-tools";

export interface BrowserToolDependencies {
  database: WebAssistDatabase;
  search: SearchProvider;
  fetch: typeof fetch;
  cdp: ResearchToolDependencies["cdp"] & BrowserRuntimeToolDependencies["cdp"];
  downloads: BrowserRuntimeToolDependencies["downloads"];
  artifacts: Pick<ArtifactService, "create" | "get">;
  runSubAgent: ResearchToolDependencies["runSubAgent"];
  interpretScreenshot?: ResearchToolDependencies["interpretScreenshot"];
  requestCompaction: BrowserRuntimeToolDependencies["requestCompaction"];
  openBackgroundTask?: BrowserRuntimeToolDependencies["openBackgroundTask"];
  isPageModificationEnabled(): Promise<boolean>;
}

const conditionalDomToolNames = new Set([
  "add_element",
  "remove_element",
  "set_style",
  "inject_css",
  "create_ui",
]);

export function splitBrowserToolDefinitions(
  definitions: ToolDefinition[],
  availability: {
    domToolsEnabled: boolean;
    runJsEnabled: boolean;
    enhancedControlEnabled: boolean;
  },
): { always: ToolDefinition[]; optional: ToolDefinition[] } {
  const always: ToolDefinition[] = [];
  const optional: ToolDefinition[] = [];
  for (const definition of definitions) {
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
): ToolRegistry {
  return registerPageModificationTools(
    registerPageTools(new ToolRegistry(), send, navigation),
    send,
    isPageModificationEnabled,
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
  const registry = createPageToolRegistry(send, navigation, dependencies.isPageModificationEnabled);
  registerResearchTools(registry, send, {
    search: dependencies.search,
    annotations,
    fetch: dependencies.fetch,
    cdp: dependencies.cdp,
    artifacts: dependencies.artifacts,
    runSubAgent: dependencies.runSubAgent,
    ...(dependencies.interpretScreenshot === undefined
      ? {}
      : { interpretScreenshot: dependencies.interpretScreenshot }),
  });
  registerBrowserRuntimeTools(registry, {
    cdp: dependencies.cdp,
    downloads: dependencies.downloads,
    requestCompaction: dependencies.requestCompaction,
    ...(dependencies.openBackgroundTask === undefined
      ? {}
      : { openBackgroundTask: dependencies.openBackgroundTask }),
  });
  registerStateTools(registry, state, navigation);
  registerMemoryTools(registry, memories);
  registerConversationTools(registry, dependencies.database);
  registerFileTools(registry, dependencies.artifacts, send, {
    cdp: dependencies.cdp,
    ...(dependencies.interpretScreenshot === undefined
      ? {}
      : { interpretScreenshot: dependencies.interpretScreenshot }),
  });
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
