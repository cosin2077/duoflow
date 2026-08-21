import {
  createId,
  domainError,
  RequestIdSchema,
  RpcRequestSchema,
  RpcResponseSchema,
  RunEventTypeSchema,
  RunIdSchema,
  ToolCallSchema,
} from "@web-assist/contracts";
import { z } from "zod";
import { createModelProvider, requireActiveProviderProfile } from "../src/features/agent/providers";
import { createAgentMessageHandler } from "../src/features/agent/routes";
import { createSubAgentRunner } from "../src/features/agent/sub-agent";
import {
  chromePageCommandSender,
  cleanupPageModifications,
  createBrowserToolRegistry,
} from "../src/features/agent/tools";
import { AgentWorkflow } from "../src/features/agent/workflow";
import { registerArtifactRoutes } from "../src/features/artifacts/routes";
import { ArtifactService } from "../src/features/artifacts/service";
import { createChromeDriveBackupService } from "../src/features/drive/backup";
import { registerDriveRoutes } from "../src/features/drive/routes";
import { registerEnhancedControlTool } from "../src/features/enhanced-control/tool";
import {
  getChromeUserScriptsApi,
  UserScriptExecutor,
} from "../src/features/enhanced-control/user-scripts";
import { ChromeDebuggerAdapter } from "../src/features/page-control/cdp/client";
import { CdpPageController } from "../src/features/page-control/cdp/controller";
import { completeResearchRequest } from "../src/features/research/completion";
import { registerResearchRoutes } from "../src/features/research/routes";
import { AnySearchProvider } from "../src/features/search/anysearch";
import { isTrustedExtensionPage } from "../src/features/settings/access";
import { loadActiveSettingsContext } from "../src/features/settings/active-context";
import { testProviderConnection } from "../src/features/settings/provider-connection";
import { registerSettingsRoutes } from "../src/features/settings/routes";
import {
  DocumentRegistry,
  registerContentDocument,
} from "../src/features/supervisor/document-registry";
import { NavigationService } from "../src/features/supervisor/navigation";
import { AgentSupervisor } from "../src/features/supervisor/supervisor";
import { ToolDispatcher } from "../src/features/tools/dispatcher";
import { GrantService } from "../src/features/tools/grants";
import {
  RUN_SNAPSHOT_PORT,
  type RunSnapshotSource,
  registerPort,
  registerRunSnapshotPort,
} from "../src/platform/messaging/ports";
import { RpcRouter } from "../src/platform/messaging/router";
import { configureSidePanel, openExtensionSurface } from "../src/platform/side-panel";
import { WebAssistDatabase } from "../src/platform/storage/database";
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

export default defineBackground(() => {
  void configureSidePanel().catch(() => undefined);
  const database = new WebAssistDatabase();
  const supervisor = AgentSupervisor.open(database);
  const userScriptsApi = getChromeUserScriptsApi();
  const settings = new SettingsStore(chrome.storage.local, async () => {
    await userScriptsApi.getScripts();
  });
  const drive = createChromeDriveBackupService(database, settings);
  const documents = new DocumentRegistry();
  const artifacts = new ArtifactService(database);
  const cdp = new CdpPageController(new ChromeDebuggerAdapter());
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
  const runSubAgent = createSubAgentRunner({
    loadProvider: async () =>
      requireActiveProviderProfile((await settings.getSnapshot()).providers),
    createProvider: createModelProvider,
  });
  const pageTools = registerEnhancedControlTool(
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
        search: new AnySearchProvider(),
        fetch,
        cdp,
        artifacts,
        runSubAgent,
        isPageModificationEnabled: async () =>
          (await settings.getSnapshot()).capabilities.domToolsEnabled,
      },
    ),
    enhancedControl,
  );
  const grants = new GrantService();
  const toolDispatcher = new ToolDispatcher(pageTools, grants);
  const workflow = supervisor.then(
    (ready) =>
      new AgentWorkflow({
        database,
        supervisor: ready,
        loadProviderProfile: async () =>
          requireActiveProviderProfile((await settings.getSnapshot()).providers),
        createProvider: createModelProvider,
        tools: pageTools.definitions(),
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
  void workflow.then((ready) => ready.recover()).catch(() => undefined);
  const router = registerArtifactRoutes(
    registerResearchRoutes(
      new RpcRouter()
        .register("system.status", z.object({}).strict(), async () => ({ connected: true }))
        .register("system.readiness", z.object({}).strict(), async () => {
          const status = await settings.getPublicStatus();
          return { providerConfigured: status.providerConfigured };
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

  void settings.restrictToTrustedContexts().catch(() => undefined);
  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== "local" || changes[SETTINGS_STORAGE_KEY] === undefined) return;
    void chrome.alarms.create(DRIVE_AUTO_BACKUP_ALARM, { delayInMinutes: 1 });
  });
  chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === DRIVE_AUTO_BACKUP_ALARM) {
      void drive.runAutomaticBackup().catch(() => undefined);
    }
  });
  chrome.runtime.onMessage.addListener((message: unknown, sender) => {
    const request = RpcRequestSchema.safeParse(message);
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
    if (
      request.success &&
      (request.data.method.startsWith("settings.") || request.data.method.startsWith("drive."))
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
      return request.data.method.startsWith("settings.")
        ? settingsRouter.dispatch(request.data)
        : driveRouter.dispatch(request.data);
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
      return navigation.then(async (ready) => {
        const waitingRuns = await ready.rebindWaitingDocument(binding);
        await ready.rebindActiveDocument(binding);
        const agent = await workflow;
        await Promise.all(waitingRuns.map((run) => agent.recoverRun(run.id)));
        return {
          version: 1 as const,
          id: request.data.id,
          ok: true as const,
          value: { registered: true },
        };
      });
    }
    if (request.success && request.data.method.startsWith("agent.")) {
      return handleAgentMessage(request.data, sender);
    }
    return router.dispatch(message);
  });
  chrome.tabs.onRemoved.addListener((tabId) => documents.removeTab(tabId));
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
          unsubscribe = ready.subscribeSnapshots(listener);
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
