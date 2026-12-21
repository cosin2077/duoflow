import {
  domainError,
  type MemoryEntry,
  PageProvidedToolSchema,
  type PageTarget,
  type ServerSettings,
  type SettingsSnapshot,
  type ToolDefinition,
} from "@duoflow/contracts";
import type { RawMessageForRecall } from "@duoflow/memory-core";
import type { DynamicExtensionGateway } from "../extensions/gateway";
import { pageToolDefinition } from "../extensions/manifest";
import type { PersistentSiteTool } from "../runtime/site-tool-registration";
import type { RegisteredTool } from "../tools/registry";
import { createPageRuntimeTools } from "./page-runtime-tools";
import {
  type AgentRuntimeCustomization,
  buildAgentRuntimeCustomization,
} from "./runtime-customization";
import type { SkillGuide } from "./skill-guides";
import { splitBrowserToolDefinitions } from "./tools";

interface PageRuntimeTarget extends PageTarget {
  documentId: string;
  url: string;
}

export interface LoadedRuntimeCustomization extends AgentRuntimeCustomization {
  conditionalBuiltInTools: ToolDefinition[];
  companionTools: RegisteredTool[];
  serverTools: RegisteredTool[];
  pageTools: RegisteredTool[];
}

interface RuntimeCustomizationServiceOptions {
  allBuiltInToolDefinitions: ToolDefinition[];
  pageExtensions: DynamicExtensionGateway;
  loadSettings(): Promise<SettingsSnapshot>;
  loadMemories(site: string): Promise<MemoryEntry[]>;
  loadRawMessages?(excludeConversationId?: string): Promise<RawMessageForRecall[]>;
  loadSkillGuides?(site: string): Promise<SkillGuide[]>;
  loadPageSiteTools(origin: string, target: { documentId: string }): Promise<PersistentSiteTool[]>;
  setCompanionHostName(hostName: string): void;
  hasNativeMessagingPermission(): Promise<boolean>;
  loadCompanionTools(reservedNames: ReadonlySet<string>): Promise<RegisteredTool[]>;
  loadServerTools(
    settings: ServerSettings,
    reservedNames: ReadonlySet<string>,
  ): Promise<RegisteredTool[]>;
  listPageTools(target: PageRuntimeTarget): PromiseLike<unknown>;
  executePageTool(
    target: PageRuntimeTarget,
    input: {
      documentId: string;
      executionId: string;
      name: string;
      arguments: Record<string, unknown>;
    },
  ): Promise<{ observation: string }>;
  cancelPageTool?(
    target: PageRuntimeTarget,
    input: { documentId: string; executionId: string },
  ): Promise<unknown>;
}

function boundPageTarget(target?: PageTarget): PageRuntimeTarget | undefined {
  return target?.documentId && target.url
    ? { ...target, documentId: target.documentId, url: target.url }
    : undefined;
}

export class RuntimeCustomizationService {
  private readonly builtInToolNames: ReadonlySet<string>;

  constructor(private readonly options: RuntimeCustomizationServiceOptions) {
    this.builtInToolNames = new Set(options.allBuiltInToolDefinitions.map(({ name }) => name));
  }

  async load(
    site: string,
    target?: PageTarget,
    options: { estimateOnly?: boolean; query?: string; conversationId?: string } = {},
  ): Promise<LoadedRuntimeCustomization> {
    const runtimePageTarget = boundPageTarget(target);
    const runtimePageIdentity =
      runtimePageTarget === undefined
        ? undefined
        : {
            origin: new URL(runtimePageTarget.url).origin,
            tabId: runtimePageTarget.tabId,
            frameId: runtimePageTarget.frameId,
            documentId: runtimePageTarget.documentId,
          };
    const runtimePageLease =
      runtimePageIdentity === undefined
        ? undefined
        : this.options.pageExtensions.captureRegistrationLease(runtimePageIdentity);
    const [snapshot, memories, skillGuides, pageSiteTools] = await Promise.all([
      this.options.loadSettings(),
      this.options.loadMemories(site),
      this.options.loadSkillGuides ? this.options.loadSkillGuides(site) : Promise.resolve([]),
      runtimePageTarget === undefined
        ? Promise.resolve([] as PersistentSiteTool[])
        : this.options.loadPageSiteTools(new URL(runtimePageTarget.url).origin, {
            documentId: runtimePageTarget.documentId,
          }),
    ]);
    const shouldHydrateRaw =
      !options.estimateOnly &&
      Boolean(options.query?.trim()) &&
      snapshot.agent.reasoningBankEnabled !== false &&
      this.options.loadRawMessages !== undefined;
    const rawMessages = shouldHydrateRaw
      ? await this.options.loadRawMessages?.(options.conversationId).catch(() => [])
      : undefined;
    this.options.setCompanionHostName(snapshot.services.companion.hostName);
    const customization = buildAgentRuntimeCustomization(
      snapshot,
      site,
      this.builtInToolNames,
      {
        memories,
        skillGuides,
        ...(rawMessages ? { rawMessages } : {}),
      },
      pageSiteTools,
      {
        hasPageTarget: runtimePageTarget !== undefined,
        ...(options.query ? { query: options.query } : {}),
        ...(options.conversationId ? { conversationId: options.conversationId } : {}),
      },
    );
    const conditionalBuiltInTools = splitBrowserToolDefinitions(
      this.options.allBuiltInToolDefinitions,
      {
        domToolsEnabled: snapshot.capabilities.domToolsEnabled,
        runJsEnabled: snapshot.permissions.enhancedControl.enabled,
        enhancedControlEnabled: snapshot.permissions.enhancedControl.enabled,
        browserControlEnabled: snapshot.permissions.browserControl.enabled,
        pageSourceEnabled: snapshot.permissions.pageSource.enabled,
      },
    ).optional;
    const nativeToolsEnabled =
      snapshot.permissions.companion.enabled && (await this.options.hasNativeMessagingPermission());
    const companionTools = nativeToolsEnabled
      ? await this.options.loadCompanionTools(
          new Set([
            ...this.builtInToolNames,
            ...customization.tools.map(({ definition }) => definition.name),
          ]),
        )
      : [];
    const serverTools = await this.options.loadServerTools(
      snapshot.services.server,
      new Set([
        ...this.builtInToolNames,
        ...customization.tools.map(({ definition }) => definition.name),
        ...companionTools.map(({ definition }) => definition.name),
      ]),
    );
    const runtimeReservedNames = new Set([
      ...this.builtInToolNames,
      ...customization.tools.map(({ definition }) => definition.name),
      ...companionTools.map(({ definition }) => definition.name),
      ...serverTools.map(({ definition }) => definition.name),
    ]);
    const pageTools =
      runtimePageTarget !== undefined &&
      runtimePageLease !== undefined &&
      snapshot.permissions.enhancedControl.enabled &&
      snapshot.permissions.pageExtensions.enabled
        ? options.estimateOnly
          ? await Promise.resolve()
              .then(() => this.options.listPageTools(runtimePageTarget))
              .then((raw) =>
                PageProvidedToolSchema.array()
                  .max(64)
                  .parse(raw)
                  .filter((tool) => !runtimeReservedNames.has(tool.name))
                  .map((tool) => ({
                    definition: pageToolDefinition(tool),
                    execute: async () => {
                      throw domainError("PERMISSION_DENIED", "仅估算的工具定义不能执行");
                    },
                  })),
              )
              .catch(() => [])
          : await createPageRuntimeTools(
              this.options.pageExtensions,
              runtimePageTarget,
              runtimePageLease,
              Promise.resolve(this.options.listPageTools(runtimePageTarget)).then((value) =>
                PageProvidedToolSchema.array().max(64).parse(value),
              ),
              runtimeReservedNames,
              async (executionTarget, name, arguments_, signal) => {
                const executionId = crypto.randomUUID();
                const cancel = () => {
                  void this.options
                    .cancelPageTool?.(runtimePageTarget, {
                      documentId: executionTarget.documentId ?? runtimePageTarget.documentId,
                      executionId,
                    })
                    .catch(() => undefined);
                };
                signal.addEventListener("abort", cancel, { once: true });
                if (signal.aborted) {
                  cancel();
                  signal.throwIfAborted();
                }
                try {
                  return await this.options.executePageTool(runtimePageTarget, {
                    documentId: executionTarget.documentId ?? runtimePageTarget.documentId,
                    executionId,
                    name,
                    arguments: arguments_,
                  });
                } finally {
                  signal.removeEventListener("abort", cancel);
                }
              },
            ).catch(() => [])
        : [];
    return {
      ...customization,
      conditionalBuiltInTools,
      companionTools,
      serverTools,
      pageTools,
    };
  }
}
