import {
  createId,
  DomainErrorSchema,
  domainError,
  PageProvidedToolSchema,
  type PageTarget,
  RequestIdSchema,
  RpcRequestSchema,
  RpcResponseSchema,
  RunEventTypeSchema,
  RunIdSchema,
  RuntimePluginRegistrationSchema,
  ToolCallSchema,
} from "@web-assist/contracts";
import { z } from "zod";
import { loadCompanionTools } from "../src/features/agent/companion-tools";
import { createFailureReflector } from "../src/features/agent/failure-reflection";
import { createPageRuntimeTools } from "../src/features/agent/page-runtime-tools";
import {
  createModelMessagePreparer,
  createModelProvider,
  createVisionInterpreter,
  requireActiveProviderProfile,
} from "../src/features/agent/providers";
import { createAgentMessageHandler } from "../src/features/agent/routes";
import {
  buildAgentRuntimeCustomization,
  executeCustomTool,
} from "../src/features/agent/runtime-customization";
import { recoverConfiguredRuns, recoverDocumentRuns } from "../src/features/agent/runtime-recovery";
import { loadServerTools } from "../src/features/agent/server-tools";
import { ToolStateService } from "../src/features/agent/state-tools";
import { createSubAgentRunner } from "../src/features/agent/sub-agent";
import {
  chromePageCommandSender,
  cleanupPageModifications,
  createBrowserToolRegistry,
  splitBrowserToolDefinitions,
} from "../src/features/agent/tools";
import { UiToolRunner } from "../src/features/agent/ui-tool-runner";
import { AgentWorkflow } from "../src/features/agent/workflow";
import { registerArtifactRoutes } from "../src/features/artifacts/routes";
import { ArtifactService } from "../src/features/artifacts/service";
import { createChromeCompanionBackupService } from "../src/features/companion/backup";
import { CompanionClient } from "../src/features/companion/client";
import { registerCompanionRoutes } from "../src/features/companion/routes";
import { createChromeDriveBackupService } from "../src/features/drive/backup";
import { registerDriveRoutes } from "../src/features/drive/routes";
import { EnhancedPageScriptManager } from "../src/features/enhanced-control/page-script-manager";
import { registerEnhancedControlTool } from "../src/features/enhanced-control/tool";
import {
  getChromeUserScriptsApi,
  UserScriptExecutor,
} from "../src/features/enhanced-control/user-scripts";
import {
  connectRunNotifications,
  RunNotificationService,
} from "../src/features/notifications/run-notifications";
import { ChromeDebuggerAdapter } from "../src/features/page-control/cdp/client";
import { CdpPageController } from "../src/features/page-control/cdp/controller";
import { completeResearchRequest } from "../src/features/research/completion";
import { MemoryService } from "../src/features/research/memory";
import { registerResearchRoutes } from "../src/features/research/routes";
import { AgentTaskExecutor } from "../src/features/runtime/agent-task-executor";
import {
  BackgroundTabTaskService,
  createBackgroundTabTaskPersistence,
} from "../src/features/runtime/background-tab-task";
import { authorizePageRuntimePlugin } from "../src/features/runtime/page-plugin-access";
import { RuntimePluginManager } from "../src/features/runtime/plugins";
import { RUNTIME_TASK_ALARM, RuntimeScheduler } from "../src/features/runtime/scheduler";
import { DynamicAnySearchProvider } from "../src/features/search/anysearch";
import { ServerClient } from "../src/features/server/client";
import { registerServerRoutes } from "../src/features/server/routes";
import { isTrustedExtensionPage } from "../src/features/settings/access";
import { loadActiveSettingsContext } from "../src/features/settings/active-context";
import { findActiveProvider } from "../src/features/settings/model";
import { testProviderConnection } from "../src/features/settings/provider-connection";
import { registerSettingsRoutes } from "../src/features/settings/routes";
import { registerBrowserEntrypoints } from "../src/features/shell/browser-entrypoints";
import {
  DocumentRegistry,
  registerContentDocument,
} from "../src/features/supervisor/document-registry";
import { NavigationService } from "../src/features/supervisor/navigation";
import { AgentSupervisor } from "../src/features/supervisor/supervisor";
import { ToolDispatcher } from "../src/features/tools/dispatcher";
import { GrantService } from "../src/features/tools/grants";
import type { ToolRegistry } from "../src/features/tools/registry";
import { createRpcClient } from "../src/platform/messaging/client";
import {
  RUN_SNAPSHOT_PORT,
  type RunSnapshotSource,
  registerPort,
  registerRunSnapshotPort,
} from "../src/platform/messaging/ports";
import { RpcRouter } from "../src/platform/messaging/router";
import { configureSidePanel, openExtensionSurface } from "../src/platform/side-panel";
import { chromeSidePanelIntentSource } from "../src/platform/side-panel-intent";
import { WebAssistDatabase } from "../src/platform/storage/database";
import { RuntimeTaskRepository } from "../src/platform/storage/repositories";
import { SETTINGS_STORAGE_KEY, SettingsStore } from "../src/platform/storage/settings";

const DRIVE_AUTO_BACKUP_ALARM = "web-assist-drive-auto-backup";
const DocumentRegistrationSchema = z
  .object({
    documentId: z.string().min(1),
    url: z.string().url(),
    top: z.boolean(),
    navigationEpoch: z.number().int().nonnegative(),
  })
  .strict();
const UiToolActionSchema = z
  .object({
    runId: RunIdSchema,
    name: z.string().regex(/^[a-z][a-z0-9_]*$/),
    arguments: z.record(z.string(), z.unknown()),
  })
  .strict();
const PageRuntimePluginRegisterSchema = z
  .object({ documentId: z.string().min(1), plugin: RuntimePluginRegistrationSchema })
  .strict();
const PageRuntimePluginUnregisterSchema = z
  .object({ documentId: z.string().min(1), id: z.string().min(1) })
  .strict();

export default defineBackground(() => {
  void configureSidePanel().catch(() => undefined);
  const database = new WebAssistDatabase();
  const runtimeTasks = new RuntimeTaskRepository(database);
  let workflow: Promise<AgentWorkflow>;
  const supervisor = AgentSupervisor.open(database);
  const userScriptsApi = getChromeUserScriptsApi();
  const settings = new SettingsStore(chrome.storage.local, async () => {
    await userScriptsApi.getScripts();
  });
  const drive = createChromeDriveBackupService(database, settings);
  const documents = new DocumentRegistry();
  const tabCloseListeners = new Map<number, Set<() => void>>();
  const backgroundTabTasks = new BackgroundTabTaskService({
    ...createBackgroundTabTaskPersistence(database),
    openTab: async (url, active) => {
      const tab = await chrome.tabs.create({ url, active });
      return { id: tab.id };
    },
    closeTab: async (tabId) => {
      try {
        await chrome.tabs.remove(tabId);
      } catch (error) {
        if (error instanceof Error && /no tab with id|tab not found/iu.test(error.message)) return;
        throw error;
      }
    },
    waitForDocument: async (tabId) => {
      const current = documents.get(tabId, 0);
      return current ?? documents.waitFor(tabId, 0);
    },
    createChildDraft: async (target) => {
      const agent = await workflow;
      const draft = await agent.createDraft(target);
      return draft.run;
    },
    continueChild: async ({ runId, prompt, target }) => {
      const agent = await workflow;
      return (await agent.continueDraft(runId, prompt, target)).run;
    },
    getRun: async (runId) => (await supervisor).getRun(runId),
    getResult: async (runId) => {
      const run = await (await supervisor).getRun(runId);
      if (!run) return "";
      const messages = await database.messages
        .where("conversationId")
        .equals(run.conversationId)
        .sortBy("createdAt");
      return messages.findLast((message) => message.role === "assistant")?.content ?? "";
    },
    appendOutcome: async (sourceRunId, content, messageId) => {
      await (await workflow).appendExternalOutcome(sourceRunId, content, messageId);
    },
    subscribe: (listener) => {
      let active = true;
      let unsubscribe: () => void = () => undefined;
      void supervisor.then((ready) => {
        if (!active) return;
        unsubscribe = ready.subscribeSnapshots((run) => listener(run));
      });
      return () => {
        active = false;
        unsubscribe();
      };
    },
    watchTabClosed: (tabId, listener) => {
      const listeners = tabCloseListeners.get(tabId) ?? new Set<() => void>();
      listeners.add(listener);
      tabCloseListeners.set(tabId, listeners);
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) tabCloseListeners.delete(tabId);
      };
    },
  });
  const artifacts = new ArtifactService(database);
  const companion = new CompanionClient();
  const server = new ServerClient();
  const companionBackup = createChromeCompanionBackupService(database, settings, companion);
  const runtimeMemories = new MemoryService(database);
  const runtimeState = new ToolStateService(database);
  const cdp = new CdpPageController(new ChromeDebuggerAdapter());
  const runNotifications = new RunNotificationService({
    action: chrome.action,
    notifications: chrome.notifications,
    runtime: chrome.runtime,
    settings: async () => ({
      desktopNotifications: (await settings.getSnapshot()).agent.desktopNotifications,
    }),
    isTargetFocused: async (run) => {
      if (run.target?.tabId === undefined) return false;
      try {
        const tab = await chrome.tabs.get(run.target.tabId);
        if (!tab.active || tab.windowId === undefined) return false;
        return (await chrome.windows.get(tab.windowId)).focused;
      } catch {
        return false;
      }
    },
  });
  registerBrowserEntrypoints({
    runtime: { onInstalled: chrome.runtime.onInstalled },
    commands: { onCommand: chrome.commands.onCommand },
    contextMenus: {
      removeAll: () => chrome.contextMenus.removeAll(),
      create: (item) => {
        chrome.contextMenus.create(item);
      },
      onClicked: {
        addListener(listener) {
          chrome.contextMenus.onClicked.addListener((info, tab) =>
            listener(
              {
                menuItemId: info.menuItemId,
                ...(info.selectionText === undefined ? {} : { selectionText: info.selectionText }),
              },
              tab === undefined ? undefined : { id: tab.id },
            ),
          );
        },
      },
    },
    notifications: { onClicked: chrome.notifications.onClicked },
    tabs: {
      query: async (query) => (await chrome.tabs.query(query)).map((tab) => ({ id: tab.id })),
      sendMessage: (tabId, message) => chrome.tabs.sendMessage(tabId, message),
      update: (tabId, properties) => chrome.tabs.update(tabId, properties),
    },
    windows: { update: (windowId, properties) => chrome.windows.update(windowId, properties) },
    sidePanel: { open: (options) => chrome.sidePanel.open(options) },
    setSidePanelIntent: (intent) => chromeSidePanelIntentSource.write(intent),
    resolveRun: async (runId) => (await supervisor).getRun(runId),
  });
  void supervisor
    .then(async (ready) => {
      await connectRunNotifications(runNotifications, {
        listRuns: () => ready.listRuns(),
        subscribeSnapshots: (listener) =>
          ready.subscribeSnapshots((run, event) => listener(run, event.type)),
      });
    })
    .catch(() => undefined);
  const navigation = supervisor.then((ready) => new NavigationService(ready, documents));
  const enhancedControl = new UserScriptExecutor(userScriptsApi, async () => {
    const snapshot = await settings.getSnapshot();
    return {
      enabled: snapshot.enhancedControl.enabled && snapshot.capabilities.runJsEnabled,
      ...(snapshot.enhancedControl.acknowledgedAt === undefined
        ? {}
        : { acknowledgedAt: snapshot.enhancedControl.acknowledgedAt }),
    };
  });
  const enhancedPageScript = new EnhancedPageScriptManager(
    {
      getRegisteredContentScripts: (filter) => chrome.scripting.getRegisteredContentScripts(filter),
      registerContentScripts: (scripts) => chrome.scripting.registerContentScripts(scripts),
      unregisterContentScripts: (filter) => chrome.scripting.unregisterContentScripts(filter),
      executeScript: (injection) => chrome.scripting.executeScript(injection),
    },
    { query: (queryInfo) => chrome.tabs.query(queryInfo) },
  );
  const reconcileEnhancedPageScript = async () => {
    const snapshot = await settings.getSnapshot();
    await enhancedPageScript.reconcile(
      snapshot.enhancedControl.enabled && snapshot.capabilities.runJsEnabled,
    );
  };
  void reconcileEnhancedPageScript().catch(() => undefined);
  let pageTools: ToolRegistry;
  const runSubAgent = createSubAgentRunner({
    loadProvider: async () =>
      requireActiveProviderProfile((await settings.getSnapshot()).providers),
    createProvider: createModelProvider,
    resolveTool: (name) => pageTools.get(name),
  });
  const interpretScreenshot = createVisionInterpreter({
    loadProfile: async () => requireActiveProviderProfile((await settings.getSnapshot()).providers),
    createProvider: createModelProvider,
  });
  const prepareModelMessages = createModelMessagePreparer({
    getArtifact: (id) => artifacts.get(id),
  });
  const reflectOnFailure = createFailureReflector({
    memories: runtimeMemories,
    loadSettings: async () => (await settings.getSnapshot()).agent,
    createProvider: createModelProvider,
  });
  pageTools = registerEnhancedControlTool(
    createBrowserToolRegistry(
      chromePageCommandSender,
      {
        navigateRun: async (runId, url) => (await navigation).navigateRun(runId, url),
        openRunTab: async (runId, url) => (await navigation).openRunTab(runId, url),
        goBack: async (runId) => (await navigation).goBack(runId),
        waitForDocument: async (runId) => (await navigation).waitForDocument(runId),
      },
      {
        database,
        search: new DynamicAnySearchProvider({
          loadApiKey: async () =>
            (await settings.getSnapshot()).services.search.apiKey || undefined,
        }),
        fetch,
        cdp,
        downloads: chrome.downloads,
        artifacts,
        runSubAgent,
        interpretScreenshot,
        requestCompaction: async (runId) => (await workflow).requestCompaction(runId),
        openBackgroundTask: (runId, input) => backgroundTabTasks.dispatch(runId, input),
        isPageModificationEnabled: async () =>
          (await settings.getSnapshot()).capabilities.domToolsEnabled,
      },
    ),
    enhancedControl,
  );
  const allBuiltInToolDefinitions = pageTools.definitions();
  const builtInToolNames = new Set(allBuiltInToolDefinitions.map(({ name }) => name));
  const alwaysBuiltInToolDefinitions = splitBrowserToolDefinitions(allBuiltInToolDefinitions, {
    domToolsEnabled: false,
    runJsEnabled: false,
    enhancedControlEnabled: false,
  }).always;
  const pageToolRpc = (target: PageTarget) =>
    createRpcClient((request) =>
      chrome.tabs.sendMessage(target.tabId, request, { frameId: target.frameId }),
    );
  const loadRuntimeCustomization = async (site: string, target?: PageTarget) => {
    const [snapshot, memories, skills] = await Promise.all([
      settings.getSnapshot(),
      runtimeMemories.relevantTo(site),
      runtimeState.relevantSkills(site),
    ]);
    companion.setHostName(snapshot.services.companion.hostName);
    const customization = buildAgentRuntimeCustomization(snapshot, site, builtInToolNames, {
      memories,
      skills,
    });
    const conditionalBuiltInTools = splitBrowserToolDefinitions(allBuiltInToolDefinitions, {
      domToolsEnabled: snapshot.capabilities.domToolsEnabled,
      runJsEnabled: snapshot.capabilities.runJsEnabled,
      enhancedControlEnabled: snapshot.enhancedControl.enabled,
    }).optional;
    const nativePermission: chrome.permissions.Permissions = {
      permissions: ["nativeMessaging"],
    };
    const nativeToolsEnabled =
      snapshot.services.companion.enabled && (await chrome.permissions.contains(nativePermission));
    const enabledCompanionTools = nativeToolsEnabled
      ? await loadCompanionTools(
          companion,
          new Set([
            ...builtInToolNames,
            ...customization.tools.map(({ definition }) => definition.name),
          ]),
        )
      : [];
    const enabledServerTools = await loadServerTools(
      server,
      snapshot.services.server,
      new Set([
        ...builtInToolNames,
        ...customization.tools.map(({ definition }) => definition.name),
        ...enabledCompanionTools.map(({ definition }) => definition.name),
      ]),
      async (tabId, dataUrl) => {
        await chrome.tabs.sendMessage(tabId, { type: "web-assist.server-tts", dataUrl });
      },
    );
    const runtimeReservedNames = new Set([
      ...builtInToolNames,
      ...customization.tools.map(({ definition }) => definition.name),
      ...enabledCompanionTools.map(({ definition }) => definition.name),
      ...enabledServerTools.map(({ definition }) => definition.name),
    ]);
    const runtimePageTools =
      target?.documentId && snapshot.capabilities.runJsEnabled && snapshot.enhancedControl.enabled
        ? await pageToolRpc(target)
            .call("page.tools.list", { documentId: target.documentId })
            .then((value) =>
              createPageRuntimeTools(
                PageProvidedToolSchema.array().max(64).parse(value),
                runtimeReservedNames,
                (executionTarget, name, arguments_) =>
                  pageToolRpc(executionTarget).call("page.tools.execute", {
                    documentId: executionTarget.documentId,
                    name,
                    arguments: arguments_,
                  }),
              ),
            )
            .catch(() => [])
        : [];
    return {
      ...customization,
      conditionalBuiltInTools,
      companionTools: enabledCompanionTools,
      serverTools: enabledServerTools,
      pageTools: runtimePageTools,
    };
  };
  const grants = new GrantService();
  const toolDispatcher = new ToolDispatcher(pageTools, grants, async (name, context) => {
    const runtime = await loadRuntimeCustomization(context.site, context.target);
    const custom = runtime.tools.find(({ definition }) => definition.name === name);
    if (custom) {
      return {
        definition: custom.definition,
        execute: async (call, executionContext) => {
          if (!executionContext.target) {
            throw domainError("STALE_TARGET", "The target page is not bound");
          }
          return executeCustomTool(enhancedControl, custom, call.arguments, {
            runId: call.runId,
            site: executionContext.site,
            target: {
              tabId: executionContext.target.tabId,
              frameId: executionContext.target.frameId,
            },
            approvalGranted: executionContext.approvalGranted === true,
          });
        },
      };
    }
    return [...runtime.pageTools, ...runtime.companionTools, ...runtime.serverTools].find(
      ({ definition }) => definition.name === name,
    );
  });
  const uiToolRunner = new UiToolRunner({
    getRun: (runId) => supervisor.then((ready) => ready.getRun(runId)),
    async resolveDefinition(name, context) {
      const builtIn = pageTools.get(name)?.definition;
      if (builtIn) return builtIn;
      const runtime = await loadRuntimeCustomization(context.site, context.target);
      return [
        ...runtime.tools,
        ...runtime.pageTools,
        ...runtime.companionTools,
        ...runtime.serverTools,
      ].find(({ definition }) => definition.name === name)?.definition;
    },
    dispatch: (call, context) => toolDispatcher.dispatch(call, context),
    save: (call) => database.toolCalls.put(call),
  });
  workflow = supervisor.then(
    (ready) =>
      new AgentWorkflow({
        database,
        supervisor: ready,
        loadProviderProfile: async () =>
          requireActiveProviderProfile((await settings.getSnapshot()).providers),
        loadAgentSettings: async () => (await settings.getSnapshot()).agent,
        loadRuntimeContext: async (site, target) => {
          const runtime = await loadRuntimeCustomization(site, target);
          return {
            systemPrompt: runtime.systemPrompt,
            tools: [
              ...runtime.conditionalBuiltInTools,
              ...runtime.tools.map(({ definition }) => definition),
              ...runtime.pageTools.map(({ definition }) => definition),
              ...runtime.companionTools.map(({ definition }) => definition),
              ...runtime.serverTools.map(({ definition }) => definition),
            ],
          };
        },
        createProvider: createModelProvider,
        prepareModelMessages,
        reflectOnFailure,
        tools: alwaysBuiltInToolDefinitions,
        dispatchTool: (call, context) => toolDispatcher.dispatch(call, context),
        requiresToolApproval: (call, context) => toolDispatcher.requiresApproval(call, context),
        authorizeTool: async (call, context) => {
          const origin = new URL(context.site).origin;
          const grant = await grants.issue({
            runId: call.runId,
            sitePattern: `${origin}/*`,
            capabilities: [call.name],
            toolCallId: call.id,
            ttlMs: 10 * 60 * 1_000,
            replayAllowed: false,
          });
          return ToolCallSchema.parse({
            ...call,
            status: "approved",
            approvalGrantId: grant.id,
            updatedAt: Date.now(),
          });
        },
        onRunTerminal: async (runId) => {
          const run = await ready.getRun(runId);
          await Promise.all([
            enhancedControl.cleanupRun(runId),
            cleanupPageModifications(chromePageCommandSender, run?.target, runId),
          ]);
        },
      }),
  );
  void backgroundTabTasks.restore().catch(() => undefined);
  const runtimeScheduler = new RuntimeScheduler({
    repository: runtimeTasks,
    alarms: {
      create: (name, info) => chrome.alarms.create(name, info),
      clear: (name) => chrome.alarms.clear(name),
    },
    owner: `worker:${chrome.runtime.id}`,
    onError: (error, task, phase) => {
      console.warn(`[web-assist] Runtime task ${phase} failed`, {
        taskId: task.id,
        error: error instanceof Error ? error.message : "unknown error",
      });
    },
    execute: async (task, signal) => {
      if (task.action.type === "event") {
        const plugin = (await runtimePlugins.list()).find(({ id }) => id === task.pluginId);
        const host =
          plugin?.owner.kind === "page" ? new URL(plugin.owner.origin).hostname : undefined;
        await runtimePlugins.emit(task.action.event, task.action.payload, {
          source: `timer:${task.pluginId}`,
          ...(host === undefined ? {} : { host }),
          ...(task.conversationId === undefined ? {} : { conversationId: task.conversationId }),
        });
        return { status: "handled" };
      }
      return new AgentTaskExecutor(database, await workflow).execute(task, signal);
    },
  });
  const runtimePlugins = new RuntimePluginManager(database, runtimeScheduler);
  void runtimeScheduler.start().catch(() => undefined);
  const handleAgentMessage = createAgentMessageHandler({
    workflow,
    documents,
    extensionId: chrome.runtime.id,
    async recoverDocument({ tabId, frameId, chromeDocumentId, url }) {
      const requestId = RequestIdSchema.parse(createId("request"));
      const response = RpcResponseSchema.safeParse(
        await chrome.tabs.sendMessage(
          tabId,
          {
            version: 1,
            id: requestId,
            method: "document.identity",
            params: {},
          },
          { frameId },
        ),
      );
      if (!response.success || response.data.id !== requestId || !response.data.ok) {
        return undefined;
      }
      const registration = DocumentRegistrationSchema.safeParse(response.data.value);
      if (!registration.success) return undefined;
      return registerContentDocument(
        documents,
        {
          tabId,
          frameId,
          ...(chromeDocumentId === undefined ? {} : { chromeDocumentId }),
          ...(url === undefined ? {} : { url }),
        },
        registration.data,
      );
    },
  });
  void workflow
    .then((ready) => recoverConfiguredRuns(async () => (await settings.getSnapshot()).agent, ready))
    .catch(() => undefined);
  const router = registerArtifactRoutes(
    registerResearchRoutes(
      new RpcRouter()
        .register("system.status", z.object({}).strict(), async () => ({ connected: true }))
        .register("system.readiness", z.object({}).strict(), async () => {
          const [status, snapshot] = await Promise.all([
            settings.getPublicStatus(),
            settings.getSnapshot(),
          ]);
          const activeProfile = findActiveProvider(snapshot);
          return {
            providerConfigured: status.providerConfigured,
            historyDisplayMode: snapshot.agent.historyDisplayMode,
            showUsageStats: snapshot.capabilities.showUsageStats,
            maxTurns: activeProfile?.maxTurns ?? 2_000,
            contextWindow: activeProfile?.contextWindow ?? 1_000_000,
            shortcuts: snapshot.shortcuts,
            pageLayout: snapshot.pageLayout,
          };
        })
        .register("run.list", z.object({}).strict(), async () => (await supervisor).listRuns())
        .register("run.get", z.object({ id: RunIdSchema }).strict(), async ({ id }) =>
          (await supervisor).getRun(id),
        )
        .register(
          "run.transition",
          z
            .object({
              id: RunIdSchema,
              type: RunEventTypeSchema,
              payload: z.record(z.string(), z.unknown()).default({}),
            })
            .strict(),
          async ({ id, type, payload }) => (await supervisor).transition(id, type, payload),
        )
        .register("runtime.task.list", z.object({}).strict(), async () => runtimeTasks.list())
        .register("runtime.plugin.list", z.object({}).strict(), async () => runtimePlugins.list())
        .register("runtime.plugin.register", z.record(z.string(), z.unknown()), async (input) =>
          runtimePlugins.register(input),
        )
        .register(
          "runtime.plugin.unregister",
          z.object({ id: z.string().min(1) }).strict(),
          async ({ id }) => runtimePlugins.unregister(id),
        )
        .register("runtime.task.schedule", z.record(z.string(), z.unknown()), async (input) =>
          runtimeScheduler.schedule(input),
        )
        .register(
          "runtime.task.cancel",
          z.object({ id: z.string().min(1) }).strict(),
          async ({ id }) => runtimeScheduler.cancel(id),
        ),
      database,
      Date.now,
      (input) =>
        completeResearchRequest(input, {
          loadProfile: async () =>
            requireActiveProviderProfile((await settings.getSnapshot()).providers),
          createProvider: createModelProvider,
        }),
    ),
    artifacts,
  );
  const settingsRouter = registerSettingsRoutes(new RpcRouter(), settings, {
    loadContext: () => loadActiveSettingsContext(chrome.tabs),
    testProvider: (profile) =>
      testProviderConnection(profile, {
        createProvider: createModelProvider,
        now: () => performance.now(),
        timeoutMs: 20_000,
      }),
  });
  const driveRouter = registerDriveRoutes(new RpcRouter(), drive);
  const companionRouter = registerCompanionRoutes(new RpcRouter(), companionBackup);
  const serverRouter = registerServerRoutes(new RpcRouter(), server, settings);

  void settings.restrictToTrustedContexts().catch(() => undefined);
  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== "local" || changes[SETTINGS_STORAGE_KEY] === undefined) return;
    void reconcileEnhancedPageScript().catch(() => undefined);
    void chrome.alarms.create(DRIVE_AUTO_BACKUP_ALARM, { delayInMinutes: 1 });
    void chrome.tabs
      .query({})
      .then((tabs) =>
        Promise.all(
          tabs.flatMap((tab) =>
            tab.id === undefined
              ? []
              : [
                  chrome.tabs
                    .sendMessage(tab.id, { type: "web-assist.settings.changed" })
                    .catch(() => undefined),
                ],
          ),
        ),
      )
      .catch(() => undefined);
  });
  chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === DRIVE_AUTO_BACKUP_ALARM) {
      void drive.runAutomaticBackup().catch(() => undefined);
    }
    if (alarm.name === RUNTIME_TASK_ALARM) {
      void runtimeScheduler.handleAlarm(alarm.name).catch(() => undefined);
    }
  });
  chrome.runtime.onMessage.addListener((message: unknown, sender) => {
    const request = RpcRequestSchema.safeParse(message);
    if (
      request.success &&
      (request.data.method === "page.runtime.plugin.register" ||
        request.data.method === "page.runtime.plugin.unregister")
    ) {
      const respond = async () => {
        const snapshot = await settings.getSnapshot();
        const access = {
          enhancedControl: snapshot.enhancedControl.enabled,
          runJs: snapshot.capabilities.runJsEnabled,
          pageRuntimePlugins: snapshot.capabilities.pageRuntimePluginsEnabled,
        };
        const senderIdentity = {
          ...(sender.tab?.id === undefined ? {} : { tabId: sender.tab.id }),
          ...(sender.frameId === undefined ? {} : { frameId: sender.frameId }),
        };
        if (request.data.method === "page.runtime.plugin.register") {
          const params = PageRuntimePluginRegisterSchema.parse(request.data.params);
          const origin = authorizePageRuntimePlugin(params, senderIdentity, documents, access);
          const latest =
            sender.tab?.id === undefined
              ? undefined
              : await (await workflow).findLatestForTab(sender.tab.id);
          const subscriptions = params.plugin.subscriptions.map((subscription) => ({
            ...subscription,
            ...(subscription.conversationId !== undefined
              ? {}
              : latest?.conversation.id === undefined
                ? {}
                : { conversationId: latest.conversation.id }),
          }));
          if (subscriptions.some((subscription) => subscription.conversationId === undefined)) {
            throw domainError(
              "INVALID_CONFIGURATION",
              "页面 Runtime Plugin 订阅需要当前 Agent 会话",
            );
          }
          return runtimePlugins.register({
            ...params.plugin,
            subscriptions,
            owner: { kind: "page", origin },
          });
        }
        const params = PageRuntimePluginUnregisterSchema.parse(request.data.params);
        const origin = authorizePageRuntimePlugin(params, senderIdentity, documents, access);
        const plugin = (await runtimePlugins.list()).find(({ id }) => id === params.id);
        if (plugin?.owner.kind !== "page" || plugin.owner.origin !== origin) {
          throw domainError("PERMISSION_DENIED", "页面只能注销同源 Runtime Plugin");
        }
        return runtimePlugins.unregister(params.id);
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
    }
    if (request.success && request.data.method === "extension.open") {
      const params = z
        .object({ view: z.literal("settings") })
        .strict()
        .safeParse(request.data.params);
      if (!params.success) {
        return Promise.resolve({
          version: 1 as const,
          id: request.data.id,
          ok: false as const,
          error: domainError("INVALID_MESSAGE", "Invalid extension surface request"),
        });
      }
      return openExtensionSurface(chrome.sidePanel, chrome.runtime, sender.tab?.id).then(() => ({
        version: 1 as const,
        id: request.data.id,
        ok: true as const,
        value: { opened: true },
      }));
    }
    if (request.success && request.data.method === "capture.visible") {
      const params = z.object({}).strict().safeParse(request.data.params);
      if (!params.success || sender.tab?.windowId === undefined) {
        return Promise.resolve({
          version: 1 as const,
          id: request.data.id,
          ok: false as const,
          error: domainError("INVALID_MESSAGE", "Invalid visible capture request"),
        });
      }
      return chrome.tabs
        .captureVisibleTab(sender.tab.windowId, { format: "png" })
        .then((value) => ({
          version: 1 as const,
          id: request.data.id,
          ok: true as const,
          value,
        }))
        .catch(() => ({
          version: 1 as const,
          id: request.data.id,
          ok: false as const,
          error: domainError("PERMISSION_DENIED", "The visible page could not be captured"),
        }));
    }
    if (
      request.success &&
      (request.data.method.startsWith("settings.") ||
        request.data.method.startsWith("drive.") ||
        request.data.method.startsWith("companion.") ||
        request.data.method.startsWith("server.") ||
        request.data.method.startsWith("runtime."))
    ) {
      if (!isTrustedExtensionPage(sender, chrome.runtime.id)) {
        return Promise.resolve({
          version: 1 as const,
          id: request.data.id,
          ok: false as const,
          error: domainError(
            "PERMISSION_DENIED",
            "This operation requires a trusted extension page",
          ),
        });
      }
      if (request.data.method.startsWith("settings.")) return settingsRouter.dispatch(request.data);
      if (request.data.method.startsWith("drive.")) return driveRouter.dispatch(request.data);
      if (request.data.method.startsWith("companion."))
        return companionRouter.dispatch(request.data);
      if (request.data.method.startsWith("runtime.")) return router.dispatch(request.data);
      return serverRouter.dispatch(request.data);
    }
    if (request.success && request.data.method === "document.register") {
      const registration = DocumentRegistrationSchema.safeParse(request.data.params);
      if (!registration.success || sender.tab?.id === undefined) {
        return Promise.resolve({
          version: 1 as const,
          id: request.data.id,
          ok: false as const,
          error: domainError("INVALID_MESSAGE", "Invalid document registration"),
        });
      }
      const binding = registerContentDocument(
        documents,
        {
          tabId: sender.tab.id,
          frameId: sender.frameId ?? 0,
          ...(sender.documentId === undefined ? {} : { chromeDocumentId: sender.documentId }),
          ...(sender.url === undefined ? {} : { url: sender.url }),
        },
        registration.data,
      );
      void workflow
        .then(async (agent) => {
          const latest = await agent.findLatestForTab(sender.tab?.id ?? binding.tabId);
          const conversationId = latest?.conversation.id;
          await runtimePlugins.emit(
            "document.ready",
            {
              documentId: binding.documentId,
              url: binding.url,
              ...(conversationId === undefined ? {} : { conversationId }),
            },
            {
              source: "content",
              host: new URL(binding.url).hostname,
              ...(conversationId === undefined ? {} : { conversationId }),
            },
          );
        })
        .catch(() => undefined);
      return navigation.then(async (ready) => {
        const waitingRuns = await ready.rebindWaitingDocument(binding);
        await ready.rebindActiveDocument(binding);
        const agent = await workflow;
        await recoverDocumentRuns(agent, waitingRuns);
        return {
          version: 1 as const,
          id: request.data.id,
          ok: true as const,
          value: { registered: true },
        };
      });
    }
    if (request.success && request.data.method.startsWith("agent.")) {
      if (request.data.method === "agent.ui.run-tool") {
        const input = UiToolActionSchema.safeParse(request.data.params);
        if (!input.success || sender.tab?.id === undefined) {
          return Promise.resolve({
            version: 1 as const,
            id: request.data.id,
            ok: false as const,
            error: domainError("INVALID_MESSAGE", "Invalid UI tool action"),
          });
        }
        return uiToolRunner
          .run({ ...input.data, tabId: sender.tab.id })
          .then((value) => ({ version: 1 as const, id: request.data.id, ok: true as const, value }))
          .catch((error: unknown) => ({
            version: 1 as const,
            id: request.data.id,
            ok: false as const,
            error: DomainErrorSchema.safeParse(error).success
              ? DomainErrorSchema.parse(error)
              : domainError("INTERNAL", "UI tool action failed"),
          }));
      }
      return handleAgentMessage(request.data, sender);
    }
    return router.dispatch(message);
  });
  chrome.tabs.onRemoved.addListener((tabId) => {
    documents.removeTab(tabId);
    void backgroundTabTasks.handleTabClosed(tabId).catch(() => undefined);
    for (const listener of tabCloseListeners.get(tabId) ?? []) listener();
    tabCloseListeners.delete(tabId);
  });
  chrome.runtime.onConnect.addListener((port) => {
    if (port.name !== RUN_SNAPSHOT_PORT) {
      registerPort(port, router);
      return;
    }
    const source: RunSnapshotSource = {
      listRuns: async () => (await supervisor).listRuns(),
      subscribeSnapshots(listener) {
        let active = true;
        let unsubscribe: () => void = () => undefined;
        void supervisor.then((ready) => {
          if (!active) return;
          unsubscribe = ready.subscribeSnapshots((run, event) => listener(run, event.type));
        });
        return () => {
          active = false;
          unsubscribe();
        };
      },
    };
    registerRunSnapshotPort(port, source);
  });
});
