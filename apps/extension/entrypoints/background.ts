import {
  AgentRunSchema,
  AgentStorageDeleteResultSchema,
  AgentStorageGetResultSchema,
  AgentStorageListResultSchema,
  AgentStoragePutResultSchema,
  ConversationIdSchema,
  canonicalSha256Digest,
  createId,
  DEFAULT_EXCLUDED_SITE_PATTERNS,
  DomainErrorSchema,
  domainError,
  excludedPatternsToMatchPatterns,
  MemoryEntrySchema,
  MemoryIdSchema,
  MonitorObservationSchema,
  PageAnnotationTargetSchema,
  type PageTarget,
  RequestIdSchema,
  RpcResponseSchema,
  RunEventTypeSchema,
  type RunId,
  RunIdSchema,
  type SettingsSnapshot,
  SettingsSnapshotSchema,
  Sha256DigestSchema,
  ToolCallSchema,
  toolDefinitionDigest,
  validateToolArguments,
} from "@duoflow/contracts";
import { z } from "zod";
import { CONTENT_GATE_MESSAGE, resolveContentGateForSender } from "../src/content/content-gate";
import { hostedTasks, hostingSchema } from "../src/features/a2a/hosted";
import { peerAccess } from "../src/features/a2a/peer";
import { getActiveRun, setActiveRun } from "../src/features/agent/active-run";
import { type AgentStorageAdapter, AgentStorageService } from "../src/features/agent/agent-storage";
import { createCallableScriptExecutor } from "../src/features/agent/callable-script-executor";
import { loadCompanionTools } from "../src/features/agent/companion-tools";
import {
  evaluateCommitActionApproval,
  evaluateCoordinateClickApproval,
} from "../src/features/agent/coordinate-click-approval";
import {
  createFailureReflector,
  createSuccessProcedureDistiller,
} from "../src/features/agent/failure-reflection";
import {
  conversationFileSystemWorkspaceId,
  FileSystemService,
} from "../src/features/agent/file-system";
import { reconcileFileSystemCall } from "../src/features/agent/file-system-tools";
import { reconcileCreatedFileCall } from "../src/features/agent/file-tools";
import {
  createFrameOperationPointerBroker,
  FRAME_OPERATION_POINTER_ACTION,
  FRAME_OPERATION_POINTER_REGISTER,
  FRAME_OPERATION_POINTER_RESOLVE,
} from "../src/features/agent/frame-operation-pointer-broker";
import {
  lifecycleHookMainWorldCode as buildLifecycleHookMainWorldCode,
  lifecycleHookCancelMainWorldCode,
} from "../src/features/agent/lifecycle-hook-main-world";
import {
  LIFECYCLE_HOOK_RUNTIME_MESSAGE,
  LIFECYCLE_HOOK_STORAGE_WATCH_PORT,
  LifecycleHookRuntimeBroker,
  type LifecycleHookRuntimeTarget,
} from "../src/features/agent/lifecycle-hook-runtime";
import { DexieLifecycleHookRuntimePersistence } from "../src/features/agent/lifecycle-hook-runtime-persistence";
import {
  LIFECYCLE_HOOK_TOOL_APPROVAL_PORT,
  LifecycleHookToolApproval,
  summarizeLifecycleHookToolApprovalArguments,
} from "../src/features/agent/lifecycle-hook-tool-approval";
import { LifecycleHookToolAudit } from "../src/features/agent/lifecycle-hook-tool-audit";
import {
  LIFECYCLE_HOOK_STORAGE_KEY,
  type LifecycleHook,
  normalizeLifecycleHook,
} from "../src/features/agent/lifecycle-hooks";
import {
  LifecycleHookInputSchema,
  LifecycleHookTriggerSchema,
} from "../src/features/agent/lifecycle-hooks-schema";
import { ModelCapabilityRepository } from "../src/features/agent/model-capabilities";
import { readModelPageResource } from "../src/features/agent/model-input-readers";
import { ModelProcessingService } from "../src/features/agent/model-processing";
import { IndexedDbModelResultStore } from "../src/features/agent/model-result-store";
import { MultimodalFallback } from "../src/features/agent/multimodal-fallback";
import {
  PAGE_AUTOMATION_STORAGE_KEY,
  PageAutomationRuleInputSchema,
} from "../src/features/agent/page-automation";
import { createUserPdfAccess, createUserPdfPageRenderer } from "../src/features/agent/pdf-tool";
import {
  PRIVILEGED_CUSTOM_TOOL_FETCH_CANCEL_MESSAGE,
  PRIVILEGED_CUSTOM_TOOL_FETCH_MESSAGE,
  PRIVILEGED_CUSTOM_TOOL_FILE_MESSAGE,
  PRIVILEGED_CUSTOM_TOOL_RESULT_MESSAGE,
  PrivilegedCustomToolFetchBroker,
} from "../src/features/agent/privileged-custom-tool-fetch";
import {
  createModelMessagePreparer,
  createModelProvider,
  createVisionInterpreter,
} from "../src/features/agent/providers";
import { ReflectionLog } from "../src/features/agent/reflection-log";
import {
  type AgentDocumentRecoveryInput,
  createAgentMessageHandler,
} from "../src/features/agent/routes";
import { executeCustomTool } from "../src/features/agent/runtime-customization";
import { RuntimeCustomizationService } from "../src/features/agent/runtime-customization-service";
import { recoverConfiguredRuns, recoverDocumentRuns } from "../src/features/agent/runtime-recovery";
import { createScreenshotUiIsolation } from "../src/features/agent/screenshot-ui";
import { ScriptManagementService } from "../src/features/agent/script-management";
import { ScriptStore } from "../src/features/agent/script-store";
import {
  type ScriptToolDependencies,
  scriptApprovalContext,
} from "../src/features/agent/script-tools";
import { denyServerShellApproval, loadServerTools } from "../src/features/agent/server-tools";
import { SharedStoreService } from "../src/features/agent/shared-store";
import { registerSharedStoreManagerRoutes } from "../src/features/agent/shared-store-routes";
import { MANUAL_LIVE_PORT, MANUAL_LIVE_STATE_BROADCAST_TYPE } from "../src/features/agent/source";
import { ToolStateService } from "../src/features/agent/state-tools";
import { createSubAgentRunner } from "../src/features/agent/sub-agent";
import {
  probeHttpContentType,
  probeUnboundTabDocument,
  unboundTabDomainError,
} from "../src/features/agent/tab-document-probe";
import { TaskOutcomeService } from "../src/features/agent/task-outcome";
import { ToolDiscoveryService } from "../src/features/agent/tool-discovery";
import {
  type BrowserToolDependencies,
  browserControlToolNames,
  cleanupPageModifications,
  createBrowserToolRegistry,
  pageSourceToolNames,
  splitBrowserToolDefinitions,
} from "../src/features/agent/tools";
import { UiToolRunner } from "../src/features/agent/ui-tool-runner";
import { AgentWorkflow } from "../src/features/agent/workflow";
import { readConversationArtifact } from "../src/features/artifacts/conversation-access";
import { registerArtifactRoutes } from "../src/features/artifacts/routes";
import { ArtifactService } from "../src/features/artifacts/service";
import { createToolResultNormalizer } from "../src/features/artifacts/tool-result";
import { registerArchiveRoutes } from "../src/features/backup/archive-routes";
import { restoreExtensionArchiveSideEffects } from "../src/features/backup/extension-archive";
import { createRestoreRecovery } from "../src/features/backup/recovery";
import { createServerArchiveService } from "../src/features/backup/server-archive-service";
import { AgentTabGroupService } from "../src/features/browser-control/agent-tab-group";
import { classifyChromeTarget } from "../src/features/browser-control/controller";
import { createChromeBrowserController } from "../src/features/browser-control/source";
import { registerConversationDraftRoutes } from "../src/features/chat/draft-routes";
import { ConversationDraftRepository } from "../src/features/chat/drafts";
import { OffscreenClipboardService } from "../src/features/clipboard/offscreen";
import { OffscreenDocumentCoordinator } from "../src/features/clipboard/offscreen-document";
import { createChromeCompanionBackupService } from "../src/features/companion/backup";
import { CompanionClient } from "../src/features/companion/client";
import {
  companionPermissionRevoked,
  revokeCompanionPermission,
} from "../src/features/companion/permission-revocation";
import { registerCompanionRoutes } from "../src/features/companion/routes";
import { PersistentDownloadService } from "../src/features/downloads/service";
import {
  ARCHIVE_AUTO_BACKUP_ALARM,
  DRIVE_AUTO_BACKUP_ALARM,
  DriveAutoBackupScheduler,
} from "../src/features/drive/auto-backup-scheduler";
import { createChromeDriveBackupService } from "../src/features/drive/backup";
import { registerDriveRoutes } from "../src/features/drive/routes";
import { EnhancedPageScriptManager } from "../src/features/enhanced-control/page-script-manager";
import { registerEnhancedControlTool } from "../src/features/enhanced-control/tool";
import {
  getChromeUserScriptsApi,
  UserScriptExecutor,
} from "../src/features/enhanced-control/user-scripts";
import { DynamicExtensionGateway } from "../src/features/extensions/gateway";
import { registerGitHubSyncRoutes } from "../src/features/github-sync/routes";
import { GitHubConfigSyncService } from "../src/features/github-sync/service";
import { ConversationVisibilityRegistry } from "../src/features/notifications/conversation-visibility";
import { OffscreenNotificationSoundService } from "../src/features/notifications/notification-sound";
import {
  BADGE_ATTENTION_ACK_STORAGE_KEY,
  BADGE_ATTENTION_ITEMS_STORAGE_KEY,
  connectRunNotifications,
  RunNotificationService,
} from "../src/features/notifications/run-notifications";
import {
  createSidePanelNotificationRouter,
  FORWARD_PAGE_NOTIFICATION,
  SIDE_PANEL_NOTIFICATION_PORT,
} from "../src/features/notifications/sidepanel-notifications";
import {
  documentFaviconUrls,
  loadDocumentFavicon,
} from "../src/features/notifications/tab-favicon";
import { ChromeDebuggerAdapter } from "../src/features/page-control/cdp/client";
import {
  createPageConsoleCaptureRoute,
  executePageConsoleCommand,
} from "../src/features/page-control/cdp/console-capture";
import { installConsoleHistoryLifecycle } from "../src/features/page-control/cdp/console-lifecycle";
import { CdpPageController } from "../src/features/page-control/cdp/controller";
import { createTrustedPageCommandSender } from "../src/features/page-control/cdp/trusted-input";
import {
  createNativeHttpObservationPolicy,
  installNativeHttpObserver,
  NativeHttpObserver,
} from "../src/features/page-control/native-http-observer";
import { type PageCommand, PageCommandSchema } from "../src/features/page-control/types";
import { registerPageSourceRoutes } from "../src/features/page-source/routes";
import { createChromePageSourceWorkspace } from "../src/features/page-source/source";
import {
  createOffscreenAttachmentReader,
  createOffscreenPdfLoader,
  createOffscreenPdfPageRenderer,
} from "../src/features/pdf/offscreen-client";
import { createPdfAwarePageCommandSender } from "../src/features/pdf/page-adapter";
import { isPdfViewerUrl } from "../src/features/pdf/url";
import { getOrCreateRemoteClientId } from "../src/features/remote-control/client";
import { ensurePersistentClientName } from "../src/features/remote-control/client-name";
import { RemoteControlCoordinator } from "../src/features/remote-control/coordinator";
import { clearRemovedResearchAnchors } from "../src/features/research/anchor-page-cleanup";
import { notifyAnnotationChange } from "../src/features/research/annotation-sync";
import {
  completeResearchRequest,
  createReadingAidCache,
} from "../src/features/research/completion";
import { MemoryService } from "../src/features/research/memory";
import { MEMORY_DREAM_ALARM, MemoryDreamService } from "../src/features/research/memory-dream";
import { createMemorySummarizer } from "../src/features/research/memory-summarizer";
import { registerResearchRoutes } from "../src/features/research/routes";
import { normalizePageKey } from "../src/features/research/text-quote";
import {
  registerTranslationStream,
  TRANSLATION_STREAM_PORT,
} from "../src/features/research/translation-stream";
import { taskRelations } from "../src/features/runs/relations";
import { AgentTaskExecutor } from "../src/features/runtime/agent-task-executor";
import {
  BACKGROUND_TAB_TASK_SWEEP_ALARM,
  BackgroundTabTaskService,
  cancelPersistedRun,
  createBackgroundTabTaskPersistence,
} from "../src/features/runtime/background-tab-task";
import { CrossTabAgentService } from "../src/features/runtime/cross-tab-agent";
import { detachedKey, detachedTasks, detachInput } from "../src/features/runtime/detached-task";
import { RuntimeEventBus } from "../src/features/runtime/event-bus";
import { connectRunLifecycle } from "../src/features/runtime/lifecycle";
import { PageMonitorService } from "../src/features/runtime/monitor";
import { pageCapabilityRevocation } from "../src/features/runtime/page-capability-revocation";
import { createPagePluginRoute } from "../src/features/runtime/page-plugin-route";
import { createPageSiteToolRoute } from "../src/features/runtime/page-site-tool-route";
import { RuntimePluginManager } from "../src/features/runtime/plugins";
import { RuntimeStartupGate } from "../src/features/runtime/runtime-startup";
import { RUNTIME_TASK_ALARM, RuntimeScheduler } from "../src/features/runtime/scheduler";
import { SiteToolRegistrationStore } from "../src/features/runtime/site-tool-registration";
import { SearchRouter } from "../src/features/search/router";
import { requireServerCapabilities, ServerClient } from "../src/features/server/client";
import { ServerConfigSyncService } from "../src/features/server/config-sync";
import { registerServerRoutes } from "../src/features/server/routes";
import { serverSettingsIdentity } from "../src/features/server/types";
import { isTrustedExtensionPage } from "../src/features/settings/access";
import { loadActiveSettingsContext } from "../src/features/settings/active-context";
import {
  findActiveProvider,
  findProviderForSite,
  resolveSubAgentProviderProfile,
  settingsSiteKey,
} from "../src/features/settings/model";
import { testProviderConnection } from "../src/features/settings/provider-connection";
import { fetchProviderModels } from "../src/features/settings/provider-models";
import { createPublicSettingsMessageRoute } from "../src/features/settings/public-routes";
import { registerSettingsRoutes } from "../src/features/settings/routes";
import { registerBrowserEntrypoints } from "../src/features/shell/browser-entrypoints";
import { runDemonstrationAnalyzerSubAgent } from "../src/features/skill-recording/analyzer-subagent";
import { SkillRecordingBackgroundService } from "../src/features/skill-recording/background-service";
import { createOpfsRecordingStore } from "../src/features/skill-recording/opfs-store";
import {
  type RecordingAnalysisState,
  SKILL_RECORDING_ANALYSIS_BROADCAST_TYPE,
  SKILL_RECORDING_BROADCAST_TYPE,
  SKILL_RECORDING_FINISH_BROADCAST_TYPE,
  SkillRecordingRpcParamsSchema,
} from "../src/features/skill-recording/types";
import { createTabVideoController } from "../src/features/skill-recording/video-controller";
import {
  type DocumentBinding,
  DocumentRegistry,
  pageTargetFromDocument,
  registerContentDocument,
} from "../src/features/supervisor/document-registry";
import { NavigationService } from "../src/features/supervisor/navigation";
import { AgentSupervisor } from "../src/features/supervisor/supervisor";
import {
  type ConversationApprovalView,
  ConversationManagerApproval,
} from "../src/features/tools/conversation-manager-approval";
import { type DispatchContext, ToolDispatcher } from "../src/features/tools/dispatcher";
import { approvalSitePattern, GrantService } from "../src/features/tools/grants";
import type { ToolRegistry } from "../src/features/tools/registry";
import { createSessionToolCallProtection } from "../src/features/tools/tool-call-protection";
import { buildTrajectoryZip, trajectoryFilename } from "../src/features/trajectory/export";
import { buildExportedLlmRequestPayload } from "../src/features/trajectory/export-latest-request";
import { LiveTelemetryForwarder } from "../src/features/trajectory/live-telemetry";
import { ObservationCoordinator } from "../src/features/trajectory/observation-coordinator";
import { instrumentModelProvider } from "../src/features/trajectory/provider";
import {
  isAnyTrajectoryCaptureActive,
  TrajectoryRecorder,
} from "../src/features/trajectory/recorder";
import { uploadFinalizedTrajectoryToServer } from "../src/features/trajectory/server-upload";
import {
  checkManualLiveReadiness,
  createHostVisionFrameSource,
  createTabImageCapturerWithCdpFallback,
  createVisionPluginRegistry,
  learnFromDemonstration,
  normalizeVisionStreamSettings,
  openDiveVisionPlugin,
} from "../src/features/vision-stream";
import { safeErrorMessage } from "../src/platform/logging/safe-error";
import {
  ASSISTANT_PROGRESS_PORT,
  encodeProgress,
} from "../src/platform/messaging/assistant-progress";
import { createBackgroundMessageHandler } from "../src/platform/messaging/background-handler";
import { createRpcClient } from "../src/platform/messaging/client";
import { onPortDisconnect } from "../src/platform/messaging/port-disconnect";
import {
  RUN_SNAPSHOT_PORT,
  type RunSnapshotSource,
  registerRunSnapshotPort,
  registerTrustedPort,
} from "../src/platform/messaging/ports";
import { RpcRouter } from "../src/platform/messaging/router";
import {
  OPEN_SIDE_PANEL_MESSAGE,
  OpenSidePanelRequestSchema,
} from "../src/platform/open-side-panel";
import { configureSidePanel } from "../src/platform/side-panel";
import { chromeSidePanelIntentSource } from "../src/platform/side-panel-intent";
import { DuoFlowDatabase } from "../src/platform/storage/database";
import { applyRecommendedInstallPermissions } from "../src/platform/storage/install-defaults";
import { applyManagedBootstrap } from "../src/platform/storage/managed-bootstrap";
import {
  ConversationRepository,
  RemoteControlTaskRepository,
  RuntimeTaskRepository,
  SubAgentRunRepository,
} from "../src/platform/storage/repositories";
import { pruneDatabaseEventLogs } from "../src/platform/storage/retention";
import {
  remoteControlConnectionFingerprint,
  SETTINGS_STORAGE_KEY,
  SettingsStore,
} from "../src/platform/storage/settings";
import { DUOFLOW_VERSION } from "../src/version";

const REMOTE_CONTROL_ALARM = "duoflow-remote-control";
type LifecycleHookToolCallRequest = {
  hookId: string;
  revision: number;
  hookName: string;
  toolName: string;
  conversationId?: string;
  parentRunId?: string;
  parentToolCallId?: string;
  arguments: Record<string, unknown>;
  fileContent?: { content: Uint8Array; sha256: string };
  target: LifecycleHookRuntimeTarget;
  signal: AbortSignal;
};

/** Viewport screenshot without chrome.debugger; only for the tab currently shown in its window. */
async function captureVisibleViewport(
  tabId: number,
  maxWidth: number,
): Promise<
  | {
      blob: Blob;
      coordScale: number;
      imageWidth: number;
      imageHeight: number;
      viewportWidth: number;
      viewportHeight: number;
    }
  | undefined
> {
  const tab = await chrome.tabs.get(tabId);
  if (!tab.active || tab.windowId === undefined || !tab.width) return undefined;
  const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, { format: "png" });
  const source = await (await fetch(dataUrl)).blob();
  const bitmap = await createImageBitmap(source);
  try {
    const cssWidth = tab.width;
    const width = Math.min(bitmap.width, Math.max(1, Math.round(Math.min(maxWidth, cssWidth))));
    const height = Math.max(1, Math.round((bitmap.height * width) / bitmap.width));
    const coordScale = cssWidth / width;
    const cssHeight = tab.height ?? Math.max(1, Math.round(height * coordScale));
    const canvas = new OffscreenCanvas(width, height);
    const context = canvas.getContext("2d");
    if (!context) return undefined;
    context.drawImage(bitmap, 0, 0, width, height);
    const blob = await canvas.convertToBlob({ type: "image/png" });
    return {
      blob,
      coordScale,
      imageWidth: width,
      imageHeight: height,
      viewportWidth: cssWidth,
      viewportHeight: cssHeight,
    };
  } finally {
    bitmap.close();
  }
}

const syntheticPdfDocumentIds = new Set<string>();

async function isHttpPdfContentType(rawUrl: string): Promise<boolean> {
  const contentType = await probeHttpContentType(rawUrl);
  return contentType.includes("application/pdf");
}

const withScreenshotUiHidden = createScreenshotUiIsolation({
  skipIsolation: (target) =>
    isPdfViewerUrl(target.url) ||
    (target.documentId !== undefined && syntheticPdfDocumentIds.has(target.documentId)),
  insertCSS: async (target, css) => {
    const chromeDocumentId = target.chromeDocumentId;
    if (!chromeDocumentId)
      throw domainError("STALE_TARGET", "Screenshot target has no Chrome document identity");
    await chrome.scripting.insertCSS({
      target: { tabId: target.tabId, documentIds: [chromeDocumentId] },
      css,
      origin: "USER",
    });
  },
  ownedUiIsHidden: async (target, selector) => {
    const chromeDocumentId = target.chromeDocumentId;
    if (!chromeDocumentId) return false;
    const [visibility] = await chrome.scripting.executeScript({
      target: { tabId: target.tabId, documentIds: [chromeDocumentId] },
      world: "ISOLATED",
      func: async (ownedUiSelector: string) => {
        const hidden = Array.from(document.querySelectorAll(ownedUiSelector)).every(
          (element) => getComputedStyle(element).display === "none",
        );
        if (!hidden) return false;
        // Wait two animation frames so GPU-composited/animated DuoFlow layers (floating ball,
        // operation pointer, glow border, status pill) commit display:none before captureVisibleTab.
        if (typeof requestAnimationFrame === "function") {
          await new Promise<void>((resolve) => {
            requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
          });
        }
        return true;
      },
      args: [selector],
    });
    return visibility?.result === true;
  },
  removeCSS: async (target, css) => {
    const chromeDocumentId = target.chromeDocumentId;
    if (!chromeDocumentId)
      throw domainError("STALE_TARGET", "Screenshot target has no Chrome document identity");
    await chrome.scripting.removeCSS({
      target: { tabId: target.tabId, documentIds: [chromeDocumentId] },
      css,
      origin: "USER",
    });
  },
  isCurrentDocument: async (target) => {
    const chromeDocumentId = target.chromeDocumentId;
    if (!chromeDocumentId) return false;
    const frame = await chrome.webNavigation
      .getFrame({ tabId: target.tabId, frameId: 0 })
      .catch(() => undefined);
    return frame?.documentId === chromeDocumentId;
  },
});

function reportBackgroundFailure(
  stage: string,
  error: unknown,
  context: Record<string, unknown> = {},
): void {
  const message = safeErrorMessage(error, "Background operation failed");
  // The bfcache / closed-tab cases are routine and must not light up chrome://extensions Errors.
  if (
    /message port closed|receiving end does not exist|No tab with id|Extension context invalidated/iu.test(
      message,
    )
  ) {
    return;
  }
  let details = "";
  try {
    details = Object.keys(context).length ? ` ${JSON.stringify(context).slice(0, 300)}` : "";
  } catch {
    details = "";
  }
  console.error(`[duoflow] Background operation failed (${stage}): ${message}${details}`);
}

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
    definitionDigest: Sha256DigestSchema,
    arguments: z.record(z.string(), z.unknown()),
  })
  .strict();
const PageAutomationLoadSchema = z.object({ documentId: z.string().min(1) }).strict();
const PageAutomationSaveSchema = z
  .object({
    documentId: z.string().min(1),
    key: z.literal(PAGE_AUTOMATION_STORAGE_KEY),
    rules: z.array(PageAutomationRuleInputSchema).max(50),
    deletedIds: z.array(z.string().min(1).max(128)).max(50).default([]),
  })
  .strict();
const LifecycleHookLoadSchema = z.object({ documentId: z.string().min(1) }).strict();
const LifecycleHookSaveSchema = z
  .object({
    documentId: z.string().min(1),
    key: z.literal(LIFECYCLE_HOOK_STORAGE_KEY),
    hooks: z.array(LifecycleHookInputSchema).max(50),
    deletedIds: z.array(z.string().min(1).max(128)).max(50).default([]),
  })
  .strict();
const LifecycleHookExecuteSchema = z
  .object({
    documentId: z.string().min(1),
    executionId: z.string().min(1).max(200),
    hookId: z.string().min(1).max(64),
    revision: z.number().int().positive(),
    event: z
      .object({
        type: z.union([LifecycleHookTriggerSchema, z.literal("run_now")]),
        url: z.string().url().optional(),
        navigationId: z.number().int().nonnegative().optional(),
        persisted: z.boolean().optional(),
        addedRoots: z
          .array(
            z
              .object({
                tagName: z.string().max(32),
                id: z.string().max(256).optional(),
                className: z.string().max(512).optional(),
              })
              .strict(),
          )
          .max(200)
          .optional(),
      })
      .strict(),
  })
  .strict();
const LifecycleHookCancelSchema = z
  .object({ documentId: z.string().min(1), executionId: z.string().min(1).max(200) })
  .strict();
const LifecycleHookSettingsSaveSchema = z
  .object({
    hooks: z.array(LifecycleHookInputSchema).max(50),
    deletedIds: z.array(z.string().min(1).max(128)).max(50).default([]),
  })
  .strict();

const LifecycleHookToolAuditReadSchema = z
  .object({ hookId: z.string().regex(/^[a-z][a-z0-9_-]{1,63}$/u) })
  .strict();
const LIFECYCLE_HOOK_TOOL_BLOCKLIST = new Set([
  "manage_lifecycle_hooks",
  "manage_tools",
  "manage_skills",
  "manage_system_prompt",
  "manage_scripts",
  "manage_memory",
  "call_script",
  "manage_page_automations",
  "manage_agent_config",
]);

function normalizeStoredLifecycleHooks(rawHooks: unknown[]): LifecycleHook[] {
  let hooks: LifecycleHook[];
  try {
    hooks = rawHooks.map((raw) =>
      normalizeLifecycleHook(raw, { preserveTimestamps: true, preserveCreatedAt: true }),
    );
  } catch (error) {
    throw domainError(
      "INVALID_MESSAGE",
      error instanceof Error ? error.message : "生命周期 Hook 数据无效",
    );
  }
  const ids = new Set<string>();
  for (const hook of hooks) {
    if (ids.has(hook.id)) throw domainError("INVALID_MESSAGE", `生命周期 Hook ID 重复：${hook.id}`);
    ids.add(hook.id);
  }
  if (new TextEncoder().encode(JSON.stringify(hooks)).byteLength > 256 * 1024) {
    throw domainError("INVALID_MESSAGE", "生命周期 Hook 超过存储限制");
  }
  return hooks;
}

function mergeVersionedRecords(
  currentRaw: unknown,
  incoming: Array<Record<string, unknown>>,
  deletedIds: string[],
): Array<Record<string, unknown>> {
  const merged = new Map<string, Record<string, unknown>>();
  if (Array.isArray(currentRaw)) {
    for (const value of currentRaw) {
      if (!value || typeof value !== "object" || Array.isArray(value)) continue;
      const record = value as Record<string, unknown>;
      if (typeof record.id === "string") merged.set(record.id, record);
    }
  }
  for (const value of incoming) {
    const id = typeof value.id === "string" ? value.id : undefined;
    if (!id) continue;
    const current = merged.get(id);
    const incomingRevision = typeof value.revision === "number" ? value.revision : 0;
    const currentRevision = current && typeof current.revision === "number" ? current.revision : -1;
    if (current === undefined || incomingRevision >= currentRevision) merged.set(id, value);
  }
  for (const id of deletedIds) merged.delete(id);
  return [...merged.values()];
}

function fileSystemWorkspaceId(ownerConvId?: string, site?: string): string {
  return conversationFileSystemWorkspaceId(ownerConvId, site);
}

export default defineBackground(() => {
  let recordingObservers: ObservationCoordinator | undefined;
  const knownTabUrls = new Map<number, string>();
  let nativeHttpPolicyState: {
    extensionEnabled: boolean;
    excludedSitePatterns: readonly string[];
  } = {
    extensionEnabled: true,
    excludedSitePatterns: [...DEFAULT_EXCLUDED_SITE_PATTERNS],
  };
  const nativeHttp = new NativeHttpObserver(
    chrome.storage.session,
    {
      owner: (tabId, documentId) => recordingObservers?.nativeHttpOwner(tabId, documentId),
      record: (owner, entry) => recordingObservers?.recordNativeHttp(owner, entry),
      gap: (owner) => recordingObservers?.noteNativeHttpGap(owner),
    },
    createNativeHttpObservationPolicy(
      () => nativeHttpPolicyState,
      (tabId) => knownTabUrls.get(tabId),
    ),
  );
  installNativeHttpObserver(chrome.webRequest, nativeHttp);
  void chrome.tabs
    .query({})
    .then((tabs) => {
      for (const tab of tabs) {
        if (typeof tab.id === "number" && typeof tab.url === "string") {
          knownTabUrls.set(tab.id, tab.url);
        }
      }
    })
    .catch(() => undefined);
  void configureSidePanel().catch(() => undefined);
  const database = new DuoFlowDatabase();
  const offscreenCoordinator = new OffscreenDocumentCoordinator(
    {
      hasDocument: () => chrome.offscreen.hasDocument(),
      createDocument: (input) =>
        chrome.offscreen.createDocument({
          url: input.url,
          reasons: input.reasons as `${chrome.offscreen.Reason}`[],
          justification: input.justification,
        }),
      closeDocument: () => chrome.offscreen.closeDocument(),
    },
    {
      get: (key) => chrome.storage.local.get(key),
      set: (value) => chrome.storage.local.set(value),
    },
  );
  const persistentDownloads = new PersistentDownloadService({
    pendingDownloads: database.pendingDownloads,
    downloads: chrome.downloads,
    coordinator: offscreenCoordinator,
    runtime: { sendMessage: (message) => chrome.runtime.sendMessage(message) },
    onRecoveryError: (id, error) =>
      console.warn("[duoflow] Pending download recovery failed", {
        id,
        error: safeErrorMessage(error, "Download recovery failed"),
      }),
  });
  void persistentDownloads.start().catch(() => undefined);
  const runtimeEvents = new RuntimeEventBus(database);
  let reflectionSettings: SettingsSnapshot | undefined;
  const toolCallProtection = createSessionToolCallProtection(
    chrome.storage.session,
    () => reflectionSettings,
  );
  const scriptStore = new ScriptStore(chrome.storage.local);
  const scriptManager = new ScriptManagementService(scriptStore);
  let executeStoredScript: ScriptToolDependencies["execute"] = async () => {
    throw domainError("INVALID_CONFIGURATION", "JS脚本执行器尚未初始化");
  };
  const scriptTools: ScriptToolDependencies = {
    manager: scriptManager,
    runLifecycle: (hook, context) => executeStoredScript(hook, {}, context),
    execute: (hook, args, context) => executeStoredScript(hook, args, context),
  };

  const runtimeTasks = new RuntimeTaskRepository(database);
  const remoteTasks = new RemoteControlTaskRepository(database);
  const lifecycleHookToolAudit = new LifecycleHookToolAudit(chrome.storage.local);
  let workflow: Promise<AgentWorkflow>;
  let toolDispatcher: ToolDispatcher;
  let pageTools: ToolRegistry;
  let artifacts: ArtifactService;
  let modelProcessing: ModelProcessingService;
  const userScriptsApi = getChromeUserScriptsApi();
  const settings = new SettingsStore(chrome.storage.local, async () => {
    await userScriptsApi.getScripts();
  });
  const trajectoryRecorder = settings
    .getSnapshot()
    .catch(() => SettingsSnapshotSchema.parse({ providers: { profiles: [] } }))
    .then(async (snapshot) => {
      reflectionSettings = snapshot;
      nativeHttpPolicyState = {
        extensionEnabled: snapshot.agent.extensionEnabled,
        excludedSitePatterns: snapshot.agent.excludedSitePatterns,
      };
      void nativeHttp.pruneDisallowed().catch(() => undefined);
      const recorder = new TrajectoryRecorder(
        database,
        snapshot,
        Date.now,
        (traceId, reason) => {
          console.warn("[duoflow] Trajectory recording stopped", { traceId, reason });
        },
        (event) => {
          void uploadFinalizedTrajectoryToServer({
            event,
            recorder,
            database,
            getSettings: () => settings.getSnapshot(),
            getClientId: () =>
              getOrCreateRemoteClientId(chrome.storage.local, chrome.runtime.id).catch(
                () => undefined,
              ),
            serverClient: server,
            onDiagnostic: (diagnostic) => {
              if (diagnostic.outcome === "error") {
                console.warn("[duoflow] Trajectory upload diagnostic", diagnostic);
              }
            },
          });
        },
      );
      await recorder.restoreActiveRuns().catch(() => undefined);
      return recorder;
    });
  let activeTrajectoryRecorder: TrajectoryRecorder | undefined;
  let sendLiveTelemetryEvents: (
    events: Parameters<RemoteControlCoordinator["sendTelemetryEvents"]>[0],
    expectedServerIdentity?: string,
  ) => boolean = () => false;
  const liveTelemetry = new LiveTelemetryForwarder({
    extensionVersion: DUOFLOW_VERSION,
    sendEvents: (events, serverIdentity) => sendLiveTelemetryEvents(events, serverIdentity),
  });
  let liveTelemetryWatchSeq = 0;
  let liveTelemetrySettingsSeq = 0;
  const initialPolicySeq = ++liveTelemetrySettingsSeq;
  void settings
    .getSnapshot()
    .then((snapshot) => {
      if (initialPolicySeq !== liveTelemetrySettingsSeq) return;
      liveTelemetry.updateSettings(snapshot);
    })
    .catch(() => undefined);
  void trajectoryRecorder.then((recorder) => {
    activeTrajectoryRecorder = recorder;
    recordingObservers = new ObservationCoordinator(
      recorder,
      async (target, config) => {
        const reply = await chrome.tabs.sendMessage(
          target.tabId,
          {
            version: 1,
            id: createId("request"),
            method: "page.trajectory.configure",
            params: config,
          },
          { frameId: target.frameId },
        );
        if (!reply?.ok || reply.value?.flushed === false)
          throw new Error("Observer configuration failed");
      },
      (conversationId, tabId) => conversationVisibility.isVisible(conversationId, tabId),
    );
    for (const context of recorder.activeContexts()) void recordingObservers.start(context.runId);
  });
  const createTrajectoryAwareModelProvider = (profile: Parameters<typeof createModelProvider>[0]) =>
    instrumentModelProvider(
      createModelProvider(profile),
      (sessionId) =>
        activeTrajectoryRecorder?.runIdForSession(sessionId) ??
        liveTelemetry.runIdForSession(sessionId),
      (runId, type, data, secrets) => {
        activeTrajectoryRecorder?.record(runId, type, data, secrets);
        liveTelemetry.onModelEvent(runId, type, data, secrets);
      },
      (runId) => activeTrajectoryRecorder?.contextForRun(runId)?.captureMode ?? "off",
    );
  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== "local") return;
    const next = changes[SETTINGS_STORAGE_KEY]?.newValue;
    const parsed = SettingsSnapshotSchema.safeParse(next);
    if (!parsed.success) return;
    nativeHttpPolicyState = {
      extensionEnabled: parsed.data.agent.extensionEnabled,
      excludedSitePatterns: parsed.data.agent.excludedSitePatterns,
    };
    liveTelemetrySettingsSeq += 1;
    liveTelemetry.updateSettings(parsed.data);
    void nativeHttp.pruneDisallowed().catch(() => undefined);
    void trajectoryRecorder
      .then(async (recorder) => {
        const targets = recorder
          .activeContexts()
          .flatMap((context) => (context.target ? [context.target] : []));
        recorder.updateSettings(parsed.data);
        if (isAnyTrajectoryCaptureActive(parsed.data)) {
          const ready = await workflow;
          for (const run of await database.runs.toArray())
            if (
              !["created", "completed", "failed", "cancelled", "uncertain"].includes(run.status) &&
              !recorder.contextForRun(run.id)
            ) {
              const snapshot = await ready.getSnapshot(run.id);
              if (snapshot)
                recorder.startRun({
                  run: snapshot.run,
                  messages: snapshot.messages,
                  partialStart: true,
                });
            }
        }
        const nextTargets = recorder
          .activeContexts()
          .flatMap((context) => (context.target ? [context.target] : []));
        for (const target of [...targets, ...nextTargets]) await recordingObservers?.sync(target);
      })
      .catch(() => undefined);
  });
  const siteToolRegistrations = new SiteToolRegistrationStore(
    chrome.storage.local,
    chrome.storage.session,
  );
  const server = new ServerClient({
    isCurrentSettings: async (captured) =>
      serverSettingsIdentity(captured) ===
      serverSettingsIdentity((await settings.getSnapshot()).services.server),
  });
  const conversationVisibility = new ConversationVisibilityRegistry(chrome.storage.session);
  const restoreFileSystem = new FileSystemService(database);
  const archiveRuntimeState = {
    async loadPageAutomations() {
      const stored = await chrome.storage.local.get(PAGE_AUTOMATION_STORAGE_KEY);
      return Array.isArray(stored[PAGE_AUTOMATION_STORAGE_KEY])
        ? stored[PAGE_AUTOMATION_STORAGE_KEY]
        : [];
    },
    async savePageAutomations(rules: unknown[]) {
      await chrome.storage.local.set({ [PAGE_AUTOMATION_STORAGE_KEY]: rules });
    },
    async loadLifecycleHooks() {
      const stored = await chrome.storage.local.get(LIFECYCLE_HOOK_STORAGE_KEY);
      return Array.isArray(stored[LIFECYCLE_HOOK_STORAGE_KEY])
        ? stored[LIFECYCLE_HOOK_STORAGE_KEY]
        : [];
    },
  };
  let resolveAgentStorageReady!: (service: AgentStorageService) => void;
  const agentStorageReady = new Promise<AgentStorageService>((resolve) => {
    resolveAgentStorageReady = resolve;
  });
  let agentStorage: AgentStorageService;
  const restoreRecovery = createRestoreRecovery(database, settings, {
    warn: (message) => console.warn("[duoflow] Pending restore recovery failed", { message }),
    restoreArchiveSideEffects: (snapshot) =>
      restoreExtensionArchiveSideEffects(database, snapshot, {
        fileSystem: restoreFileSystem,
        runtimeState: archiveRuntimeState,
        agentStorage: agentStorageReady,
      }),
  });
  const supervisor = restoreRecovery.recoverOnStartup().then(() =>
    AgentSupervisor.open(database, {
      onPublicationError: (error, context) =>
        reportBackgroundFailure(context.stage, error, {
          runId: context.runId,
          eventId: context.eventId,
          eventType: context.eventType,
        }),
    }),
  );
  const listVisibleRuns = async () => {
    const runs = await (await supervisor).listRuns();
    if (runs.length === 0) return runs;
    const conversations = await database.conversations.bulkGet(
      runs.map((run) => run.conversationId),
    );
    const ephemeralIds = new Set(
      conversations
        .filter((conversation) => conversation?.ephemeralTask === true)
        .map((conversation) => conversation?.id)
        .filter((id): id is NonNullable<typeof id> => id !== undefined),
    );
    return runs.filter((run) => !ephemeralIds.has(run.conversationId));
  };
  const loadProviderProfile = async (profileId?: string, site?: string) => {
    const snapshot = await settings.getSnapshot();
    const profile = findProviderForSite(snapshot, site ?? "about:blank", profileId);
    if (!profile) throw domainError("INVALID_CONFIGURATION", "The provider profile does not exist");
    return profile;
  };
  let fileSystem: FileSystemService | undefined;
  const drive = createChromeDriveBackupService(
    database,
    settings,
    undefined,
    undefined,
    undefined,
    {
      getAgentStorage: () => agentStorage,
      getFileSystem: () => fileSystem,
      getArchiveRuntimeState: () => archiveRuntimeState,
    },
  );
  const driveAutoBackup = new DriveAutoBackupScheduler(chrome.alarms, () =>
    drive.runAutomaticBackup(),
  );
  let archiveAutoBackup: DriveAutoBackupScheduler | undefined;
  database.conversations.hook("creating", () => {
    void driveAutoBackup.schedule().catch(() => undefined);
    void archiveAutoBackup?.schedule().catch(() => undefined);
  });
  database.conversations.hook("updating", () => {
    void driveAutoBackup.schedule().catch(() => undefined);
    void archiveAutoBackup?.schedule().catch(() => undefined);
  });
  database.conversations.hook("deleting", () => {
    void driveAutoBackup.schedule().catch(() => undefined);
    void archiveAutoBackup?.schedule().catch(() => undefined);
  });
  const documents = new DocumentRegistry();
  const inflightContentInjections = new Map<number, Promise<void>>();
  const injectContentScriptOnce = async (tabId: number) => {
    let pending = inflightContentInjections.get(tabId);
    if (!pending) {
      pending = (async () => {
        await chrome.scripting.executeScript({
          target: { tabId },
          files: ["content-scripts/content.js"],
        });
        await new Promise((resolve) => setTimeout(resolve, 180));
      })().finally(() => {
        if (inflightContentInjections.get(tabId) === pending) {
          inflightContentInjections.delete(tabId);
        }
      });
      inflightContentInjections.set(tabId, pending);
    }
    await pending;
  };
  const recoverRegisteredDocument = async ({
    tabId,
    frameId,
    chromeDocumentId,
    url,
  }: AgentDocumentRecoveryInput) => {
    let resolvedChromeDocumentId = chromeDocumentId;
    let resolvedUrl = url;
    const resolveFrameIdentity = async () => {
      if (resolvedChromeDocumentId !== undefined && resolvedUrl !== undefined) return;
      const frame = await chrome.webNavigation.getFrame({ tabId, frameId }).catch(() => undefined);
      if (resolvedChromeDocumentId === undefined && frame?.documentId) {
        resolvedChromeDocumentId = frame.documentId;
      }
      if (resolvedUrl === undefined && frame?.url) {
        resolvedUrl = frame.url;
      }
    };
    await resolveFrameIdentity();

    const queryIdentity = async () => {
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
          {
            frameId,
            ...(resolvedChromeDocumentId === undefined
              ? {}
              : { documentId: resolvedChromeDocumentId }),
          },
        ),
      );
      if (!response.success || response.data.id !== requestId || !response.data.ok) {
        return undefined;
      }
      const registration = DocumentRegistrationSchema.safeParse(response.data.value);
      return registration.success ? registration.data : undefined;
    };

    let identityData: ReturnType<typeof DocumentRegistrationSchema.parse> | undefined;
    try {
      identityData = await queryIdentity();
    } catch {
      // Content script may not be injected yet (e.g. tab was already open before extension reload).
      // Best-effort auto-inject on regular http(s) top-level frames so the user doesn't need to refresh.
      if (frameId === 0) {
        const tab = await chrome.tabs.get(tabId).catch(() => undefined);
        const tabUrl = resolvedUrl ?? tab?.url;
        const registerSyntheticPdf = (url: string) => {
          const existingPdf = documents.get(tabId, 0);
          if (
            existingPdf &&
            existingPdf.url === url &&
            syntheticPdfDocumentIds.has(existingPdf.documentId)
          ) {
            return existingPdf;
          }
          const syntheticId = `pdf:${tabId}:${crypto.randomUUID()}`;
          syntheticPdfDocumentIds.add(syntheticId);
          return registerContentDocument(
            documents,
            {
              tabId,
              frameId: 0,
              ...(resolvedChromeDocumentId === undefined
                ? {}
                : { chromeDocumentId: resolvedChromeDocumentId }),
              url,
            },
            {
              documentId: syntheticId,
              url,
            },
          );
        };
        if (tabUrl && isPdfViewerUrl(tabUrl)) {
          return registerSyntheticPdf(tabUrl);
        }
        if (tabUrl && /^https?:\/\//iu.test(tabUrl)) {
          try {
            await injectContentScriptOnce(tabId);
            await resolveFrameIdentity();
            identityData = await queryIdentity().catch(() => undefined);
          } catch {
            identityData = undefined;
            if (await isHttpPdfContentType(tabUrl)) {
              return registerSyntheticPdf(tabUrl);
            }
          }
        }
      }
    }
    if (!identityData) return undefined;
    return registerContentDocument(
      documents,
      {
        tabId,
        frameId,
        ...(resolvedChromeDocumentId === undefined
          ? {}
          : { chromeDocumentId: resolvedChromeDocumentId }),
        ...(resolvedUrl === undefined ? {} : { url: resolvedUrl }),
      },
      identityData,
    );
  };
  const recoverOpenDocuments = async () => {
    const tabs = await chrome.tabs.query({});
    await Promise.all(
      tabs.flatMap(({ id }) =>
        id === undefined
          ? []
          : [
              (async () => {
                try {
                  const frame = await chrome.webNavigation.getFrame({ tabId: id, frameId: 0 });
                  if (
                    frame === null ||
                    frame === undefined ||
                    !["http:", "https:"].includes(new URL(frame.url).protocol)
                  ) {
                    return;
                  }
                  await recoverRegisteredDocument({
                    tabId: id,
                    frameId: 0,
                    ...(frame.documentId === undefined
                      ? {}
                      : { chromeDocumentId: frame.documentId }),
                    url: frame.url,
                  });
                } catch {
                  // Tabs without an available content script are not registered endpoints.
                }
              })(),
            ],
      ),
    );
  };
  const notifyPageAnnotationChange = async (pageUrl: string, originDocumentId?: string) => {
    const targetPageKey = normalizePageKey(pageUrl);
    // After an MV3 service worker restart, open tabs may not yet be in the in-memory registry.
    // Best-effort recover any open top-level tab matching this page before broadcasting.
    const openTabs = await chrome.tabs.query({}).catch(() => []);
    await Promise.all(
      openTabs.flatMap((tab) => {
        if (tab.id === undefined || !tab.url || !/^https?:\/\//iu.test(tab.url)) return [];
        if (normalizePageKey(tab.url) !== targetPageKey) return [];
        const existing = documents.get(tab.id, 0);
        if (existing && normalizePageKey(existing.url) === targetPageKey) return [];
        const tabId = tab.id;
        const url = tab.url;
        return [recoverRegisteredDocument({ tabId, frameId: 0, url }).catch(() => undefined)];
      }),
    );
    await notifyAnnotationChange(
      pageUrl,
      documents.list(),
      (binding, message) =>
        chrome.tabs.sendMessage(binding.tabId, message, {
          frameId: binding.frameId,
          ...(binding.chromeDocumentId === undefined
            ? {}
            : { documentId: binding.chromeDocumentId }),
        }),
      originDocumentId,
    );
  };
  const agentTabGroups = new AgentTabGroupService({
    tabs: {
      get: (tabId) => chrome.tabs.get(tabId),
      query: (queryInfo) => chrome.tabs.query(queryInfo),
      group: (options) =>
        chrome.tabs.group(
          options.groupId !== undefined
            ? { tabIds: options.tabIds, groupId: options.groupId }
            : { tabIds: options.tabIds, createProperties: options.createProperties },
        ),
      ungroup: (tabIds) => chrome.tabs.ungroup(tabIds),
    },
    tabGroups: {
      query: (queryInfo) => chrome.tabGroups.query(queryInfo),
      update: (groupId, updateProperties) =>
        chrome.tabGroups.update(groupId, updateProperties as chrome.tabGroups.UpdateProperties),
    },
    isEnabled: async () => (await settings.getSnapshot()).agent.autoTabGroup,
  });
  chrome.tabs.onRemoved.addListener((tabId) => {
    void agentTabGroups.handleTabRemoved(tabId).catch(() => undefined);
  });
  chrome.tabs.onAttached.addListener((_tabId, attachInfo) => {
    void agentTabGroups.consolidateWindow(attachInfo.newWindowId).catch(() => undefined);
  });
  void agentTabGroups.consolidateAllWindows().catch(() => undefined);

  const tabCloseListeners = new Map<number, Set<() => void>>();
  let remoteControlCoordinator: RemoteControlCoordinator;
  const backgroundTabTasks = new BackgroundTabTaskService({
    ...createBackgroundTabTaskPersistence(database),
    openTab: async (url, active) => {
      const tab = await chrome.tabs.create({ url, active });
      if (tab.id !== undefined) {
        void agentTabGroups.registerAgentTab(tab.id).catch(() => undefined);
      }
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
    stopRun: (runId) =>
      cancelPersistedRun(runId, {
        getRun: async (id) => (await supervisor).getRun(id),
        persistAbort: async (id) => {
          await (await supervisor).transition(id, "aborted", { source: "remote-cancelled" });
        },
        stopActiveRun: async (id) =>
          (await workflow).stop(id, { kind: "programmatic", code: "BACKGROUND_TAB_CANCELLED" }),
      }),
    waitForDocument: async (tabId, signal) => {
      const current = documents.get(tabId, 0);
      if (current) return current;
      const waitDoc = documents.waitFor(tabId, 0, signal);
      const onErrorOccurred = chrome.webNavigation?.onErrorOccurred;
      if (!onErrorOccurred) return waitDoc;
      return new Promise((resolve, reject) => {
        let settled = false;
        const cleanup = () => {
          onErrorOccurred.removeListener(handleNavigationError);
          signal.removeEventListener("abort", handleAbort);
        };
        const finishResolve = (binding: Awaited<typeof waitDoc>) => {
          if (settled) return;
          settled = true;
          cleanup();
          resolve(binding);
        };
        const finishReject = (error: unknown) => {
          if (settled) return;
          settled = true;
          cleanup();
          reject(error);
        };
        const handleNavigationError = (
          details: chrome.webNavigation.WebNavigationFramedErrorCallbackDetails,
        ) => {
          if (details.tabId !== tabId || details.frameId !== 0) return;
          if (details.error === "net::ERR_ABORTED") return;
          finishReject(new Error(`后台标签页加载失败（${details.error}）`));
        };
        const handleAbort = () => {
          finishReject(new DOMException("Document wait aborted", "AbortError"));
        };
        onErrorOccurred.addListener(handleNavigationError);
        signal.addEventListener("abort", handleAbort, { once: true });
        if (signal.aborted) {
          handleAbort();
          return;
        }
        waitDoc.then(finishResolve, finishReject);
      });
    },
    createChildDraft: async (target, _signal) => {
      const agent = await workflow;
      const draft = await agent.createDraft(target);
      return draft.run;
    },
    createEphemeralChildDraft: async (target, _signal) => {
      const agent = await workflow;
      const draft = await agent.createEphemeralDraft(target);
      return draft.run;
    },
    continueChild: async ({ runId, prompt, target }, _signal) => {
      const agent = await workflow;
      return (await agent.continueDraftFromRuntime(runId, prompt, target)).run;
    },
    getRun: async (runId) => (await supervisor).getRun(runId),
    waitForRunIdle: async (runId) => (await workflow).waitForIdle(runId),
    getResult: async (runId) => {
      const run = await (await supervisor).getRun(runId);
      if (!run) return "";
      const conversationRepo = new ConversationRepository(database);
      let beforeSeq: number | undefined;
      for (;;) {
        const page = await conversationRepo.loadMessagePage(run.conversationId, {
          ...(beforeSeq === undefined ? {} : { beforeSeq }),
          limit: 20,
        });
        const assistant = page.messages.findLast((message) => message.role === "assistant");
        if (assistant) return assistant.content;
        if (!page.hasMore || page.oldestSeq === null) return "";
        beforeSeq = page.oldestSeq;
      }
    },
    deleteChildConversation: async (runId) => {
      const agent = await workflow;
      await agent.deleteConversation(runId);
    },
    appendOutcome: async (sourceRunId, content, messageId) => {
      await (await workflow).appendExternalOutcome(sourceRunId, content, messageId);
    },
    reportRemoteTerminal: (remoteTaskId, status) =>
      remoteControlCoordinator.recordTerminal(remoteTaskId, status, {}),
    subscribe: (listener) => {
      let active = true;
      let unsubscribe: () => void = () => undefined;
      void supervisor
        .then((ready) => {
          if (!active) return;
          unsubscribe = ready.subscribeSnapshots((run) => listener(run));
        })
        .catch(() => undefined);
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
    scheduleExpiryAlarm: (when) => chrome.alarms.create(BACKGROUND_TAB_TASK_SWEEP_ALARM, { when }),
    clearExpiryAlarm: () =>
      chrome.alarms.clear(BACKGROUND_TAB_TASK_SWEEP_ALARM).then(() => undefined),
    reportProgress: (sourceRunId, detail) => {
      void supervisor
        .then((ready) => ready.setActivity(sourceRunId, "tool", detail))
        .catch(() => undefined);
    },
  });
  let fastPathPageCommandSender:
    | ((target: PageTarget, command: PageCommand) => Promise<unknown>)
    | undefined;
  let fastPathConsoleReader:
    | ((
        tabId: number,
        options: {
          level?: "error" | "warn" | "info" | "log";
          limit: number;
          clear?: boolean;
        },
      ) => Promise<{ logs: Array<Record<string, unknown>>; cleared?: boolean }>)
    | undefined;
  remoteControlCoordinator = new RemoteControlCoordinator({
    database,
    documents,
    recoverDocuments: recoverOpenDocuments,
    extensionId: chrome.runtime.id,
    clientIdStorage: chrome.storage.local,
    loadSettings: () => settings.getSnapshot(),
    remoteTasks,
    runtimeEvents,
    supervisor,
    loadWorkflow: () => workflow,
    onTelemetryWatchChange: (enabled) => {
      const seq = ++liveTelemetryWatchSeq;
      if (!enabled) {
        liveTelemetry.setWatched(false);
        return;
      }
      const settingsSeq = ++liveTelemetrySettingsSeq;
      void settings
        .getSnapshot()
        .then((snapshot) => {
          if (seq !== liveTelemetryWatchSeq) return;
          if (settingsSeq === liveTelemetrySettingsSeq) {
            liveTelemetry.updateSettings(snapshot);
          }
          liveTelemetry.setWatched(true);
        })
        .catch(() => undefined);
    },
    tabs: {
      create: async (properties) => ({ id: (await chrome.tabs.create(properties)).id }),
      remove: (tabId) => chrome.tabs.remove(tabId),
      get: async (tabId) => {
        const tab = await chrome.tabs.get(tabId);
        return { title: tab.title, url: tab.url, windowId: tab.windowId };
      },
      queryActive: async () =>
        (await chrome.tabs.query({ active: true, currentWindow: true })).map(({ id }) => ({ id })),
      update: async (tabId, properties) => {
        await chrome.tabs.update(tabId, properties);
      },
      capture: async (tabId, options) => {
        const tab = await chrome.tabs.get(tabId);
        if (typeof tab.windowId !== "number") {
          throw new Error("Target tab has no window");
        }
        const [previousActive] = await chrome.tabs.query({
          active: true,
          windowId: tab.windowId,
        });
        const needSwitch = previousActive?.id !== tabId;
        if (needSwitch) {
          await chrome.tabs.update(tabId, { active: true });
          await new Promise((resolve) => setTimeout(resolve, 150));
        }
        try {
          const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, {
            format: options.format,
            ...(options.format === "jpeg" ? { quality: options.quality } : {}),
          });
          return { dataUrl, format: options.format };
        } finally {
          if (needSwitch && typeof previousActive?.id === "number") {
            await chrome.tabs.update(previousActive.id, { active: true }).catch(() => undefined);
          }
        }
      },
      extractContent: async (tabId, options) => {
        const results = await chrome.scripting.executeScript({
          target: { tabId },
          args: [options],
          func: (opts: {
            selector?: string;
            maxItems: number;
            maxChars: number;
            includeLinks: boolean;
            includeAria: boolean;
            scrollBy?: number;
          }) => {
            if (typeof opts.scrollBy === "number" && opts.scrollBy !== 0) {
              window.scrollBy(0, opts.scrollBy);
            }
            const scrollY = Math.round(window.scrollY);
            const url = location.href;
            const title = document.title;
            const trimText = (s: string) => s.replace(/\s+/g, " ").trim();
            if (opts.selector) {
              const nodes = Array.from(document.querySelectorAll(opts.selector)).slice(
                0,
                opts.maxItems,
              );
              const items: Array<{
                text: string;
                links?: Array<{ text: string; href: string }>;
                aria?: string[];
              }> = [];
              let used = 0;
              let truncated = false;
              for (const el of nodes) {
                const rawText = (el instanceof HTMLElement ? el.innerText : el.textContent) ?? "";
                const text = rawText.trim().slice(0, Math.max(0, opts.maxChars - used));
                used += text.length;
                const item: {
                  text: string;
                  links?: Array<{ text: string; href: string }>;
                  aria?: string[];
                } = { text };
                if (opts.includeLinks) {
                  const seenHref = new Set<string>();
                  const links: Array<{ text: string; href: string }> = [];
                  for (const a of el.querySelectorAll("a[href]")) {
                    const href = (a as HTMLAnchorElement).href;
                    if (!href || seenHref.has(href)) continue;
                    seenHref.add(href);
                    links.push({ text: trimText(a.textContent ?? "").slice(0, 120), href });
                    if (links.length >= 16) break;
                  }
                  if (links.length > 0) item.links = links;
                }
                if (opts.includeAria) {
                  const seenAria = new Set<string>();
                  const aria: string[] = [];
                  for (const node of el.querySelectorAll("[aria-label]")) {
                    const label = trimText(node.getAttribute("aria-label") ?? "");
                    if (!label || seenAria.has(label)) continue;
                    seenAria.add(label);
                    aria.push(label.slice(0, 160));
                    if (aria.length >= 16) break;
                  }
                  if (aria.length > 0) item.aria = aria;
                }
                items.push(item);
                if (used >= opts.maxChars) {
                  truncated = true;
                  break;
                }
              }
              return { url, title, scrollY, items, text: "", truncated };
            }
            const fullText = (document.body?.innerText ?? "").trim();
            const truncated = fullText.length > opts.maxChars;
            return {
              url,
              title,
              scrollY,
              items: [],
              text: fullText.slice(0, opts.maxChars),
              truncated,
            };
          },
        });
        const first = results[0]?.result;
        if (!first) throw new Error("Failed to extract page content");
        return first;
      },
      evalExpression: async (tabId, expression) => {
        const execFn = (
          userScriptsApi as unknown as {
            execute?: (injection: {
              target: { tabId: number };
              world: "USER_SCRIPT";
              js: Array<{ code: string }>;
            }) => Promise<Array<{ result?: unknown; error?: string }>>;
          }
        ).execute;
        if (!execFn) {
          throw new Error("chrome.userScripts.execute is unavailable");
        }
        const wrapped = `(async () => { const __r = await (${expression}); return __r === undefined ? null : JSON.parse(JSON.stringify(__r)); })()`;
        const results = await execFn({
          target: { tabId },
          world: "USER_SCRIPT",
          js: [{ code: wrapped }],
        });
        const first = results[0];
        if (first?.error) throw new Error(first.error);
        return { value: first?.result ?? null };
      },
      executePageCommand: async (tabId, command) => {
        if (!fastPathPageCommandSender) {
          throw new Error("Page command sender is not ready yet");
        }
        let binding = documents.get(tabId, 0);
        if (!binding) {
          const tab = await chrome.tabs.get(tabId);
          if (!tab.url || !/^https?:\/\//iu.test(tab.url)) {
            throw new Error("Target tab does not have an injectable HTTP(S) document");
          }
          binding = await recoverRegisteredDocument({ tabId, frameId: 0, url: tab.url });
        }
        if (!binding) {
          throw new Error("Target tab content script is not ready");
        }
        const parsed = PageCommandSchema.parse(command);
        return fastPathPageCommandSender(pageTargetFromDocument(binding), parsed);
      },
      waitForTabLoad: async (tabId, waitUntil, timeoutMs) => {
        const started = Date.now();
        return new Promise((resolve) => {
          let settled = false;
          let sawNavigationStart = false;
          let graceTimer: ReturnType<typeof setTimeout> | undefined;
          const finish = async (loaded: boolean) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            if (graceTimer) clearTimeout(graceTimer);
            chrome.tabs.onUpdated.removeListener(onUpdated);
            chrome.webNavigation?.onDOMContentLoaded?.removeListener(onDomContentLoaded);
            chrome.webNavigation?.onCompleted?.removeListener(onCompleted);
            let url: string | undefined;
            let title: string | undefined;
            try {
              const tab = await chrome.tabs.get(tabId);
              url = tab.url;
              title = tab.title;
            } catch {
              // Tab may have closed while waiting.
            }
            resolve({
              loaded,
              ...(url ? { url } : {}),
              ...(title ? { title } : {}),
              elapsed: Date.now() - started,
            });
          };
          const onUpdated = (updatedTabId: number, changeInfo: { status?: string }) => {
            if (updatedTabId !== tabId) return;
            if (changeInfo.status === "loading") {
              sawNavigationStart = true;
            } else if (changeInfo.status === "complete") {
              void finish(true);
            }
          };
          const onDomContentLoaded = (details: { tabId: number; frameId: number }) => {
            if (
              details.tabId === tabId &&
              details.frameId === 0 &&
              waitUntil === "domcontentloaded"
            ) {
              void finish(true);
            }
          };
          const onCompleted = (details: { tabId: number; frameId: number }) => {
            if (details.tabId === tabId && details.frameId === 0) {
              void finish(true);
            }
          };
          const timer = setTimeout(() => {
            void finish(false);
          }, timeoutMs);
          chrome.tabs.onUpdated.addListener(onUpdated);
          chrome.webNavigation?.onDOMContentLoaded?.addListener(onDomContentLoaded);
          chrome.webNavigation?.onCompleted?.addListener(onCompleted);
          graceTimer = setTimeout(
            () => {
              if (settled || sawNavigationStart) return;
              void chrome.tabs
                .get(tabId)
                .then((tab) => {
                  if (!settled && !sawNavigationStart && tab.status === "complete") {
                    void finish(true);
                  }
                })
                .catch(() => undefined);
            },
            Math.min(300, timeoutMs),
          );
        });
      },
      historyAction: async (tabId, action, options) => {
        if (action === "back") {
          await chrome.tabs.goBack(tabId);
        } else if (action === "forward") {
          await chrome.tabs.goForward(tabId);
        } else if (action === "reload") {
          await chrome.tabs.reload(tabId, { bypassCache: options?.bypassCache === true });
        } else {
          await chrome.tabs.update(tabId, { active: true });
          const tab = await chrome.tabs.get(tabId);
          if (typeof tab.windowId === "number") {
            await chrome.windows.update(tab.windowId, { focused: true }).catch(() => undefined);
          }
        }
        const tab = await chrome.tabs.get(tabId);
        return {
          ...(tab.url ? { url: tab.url } : {}),
          ...(tab.title ? { title: tab.title } : {}),
        };
      },
      readConsoleLogs: async (tabId, options) => {
        if (!fastPathConsoleReader) {
          throw new Error("Console log reader is not ready yet");
        }
        return fastPathConsoleReader(tabId, options);
      },
      checkWaitCondition: async (tabId, condition) => {
        const results = await chrome.scripting.executeScript({
          target: { tabId },
          args: [condition],
          func: (cond: { text?: string; textGone?: string; urlIncludes?: string }) => {
            const url = location.href;
            const bodyText = document.body?.innerText ?? "";
            const urlOk = cond.urlIncludes ? url.includes(cond.urlIncludes) : true;
            const textOk = cond.text ? bodyText.includes(cond.text) : true;
            const textGoneOk = cond.textGone ? !bodyText.includes(cond.textGone) : true;
            return { matched: urlOk && textOk && textGoneOk, url };
          },
        });
        const first = results[0]?.result;
        if (!first) return { matched: false, url: "" };
        return first;
      },
      clearOpeningTaskId: async (tabId, taskId) => {
        await chrome.scripting.executeScript({
          target: { tabId },
          args: [taskId],
          func: (openingTaskId) => {
            const marker = `_wa_remote_task=${encodeURIComponent(openingTaskId)}`;
            const parts = location.hash
              .slice(1)
              .split("&")
              .filter((part) => part !== marker);
            history.replaceState(
              history.state,
              "",
              `${location.pathname}${location.search}${parts.length ? `#${parts.join("&")}` : ""}`,
            );
          },
        });
      },
    },
    createConversationRepository: (source) => new ConversationRepository(source),
  });
  remoteControlCoordinator.start();
  sendLiveTelemetryEvents = (events, serverIdentity) =>
    remoteControlCoordinator.sendTelemetryEvents(events, serverIdentity);
  void applyManagedBootstrap(settings, chrome.storage.local, chrome.storage.managed)
    .catch((error) => {
      console.warn("[duoflow] Managed bootstrap failed", error);
      return false;
    })
    .then(async (applied) => {
      const clientNameResult = await ensurePersistentClientName(settings, {
        storage: chrome.storage.local,
        onlyIfSettingsExist: true,
      }).catch((error) => {
        console.warn("[duoflow] Persistent client name initialization failed", error);
        return { updated: false, clientName: "" };
      });
      if (applied || clientNameResult.updated) {
        void remoteControlCoordinator.reconcile().catch(() => undefined);
      }
    });
  void chrome.alarms.create(REMOTE_CONTROL_ALARM, { periodInMinutes: 1 });
  const readPdf = createOffscreenAttachmentReader({
    coordinator: offscreenCoordinator,
    runtime: { sendMessage: (message) => chrome.runtime.sendMessage(message) },
  });
  const renderPdfPage = createOffscreenPdfPageRenderer({
    coordinator: offscreenCoordinator,
    runtime: { sendMessage: (message) => chrome.runtime.sendMessage(message) },
  });
  artifacts = new ArtifactService(database, Date.now, readPdf);
  const conversationDrafts = new ConversationDraftRepository(database);
  const browserControl = createChromeBrowserController({
    onTabCreated: (tabId) => {
      void agentTabGroups.registerAgentTab(tabId).catch(() => undefined);
    },
  });
  const clipboard = new OffscreenClipboardService({
    coordinator: offscreenCoordinator,
    permissions: {
      contains: (input) =>
        chrome.permissions.contains({
          permissions: input.permissions as chrome.runtime.ManifestPermissions[],
        }),
    },
    runtime: {
      sendMessage: (message) => chrome.runtime.sendMessage(message),
    },
  });
  const companion = new CompanionClient();
  const requireServerAgentHome = async () => {
    const configured = (await settings.getSnapshot()).services.server;
    await requireServerCapabilities(server, configured, ["agent_home_v1"]);
    return configured;
  };
  const serverStorageAdapter: AgentStorageAdapter = {
    async list(input) {
      const configured = await requireServerAgentHome();
      const query = new URLSearchParams();
      if (input.path !== undefined) query.set("path", input.path);
      query.set("recursive", String(input.recursive));
      query.set("limit", String(input.limit));
      if (input.cursor !== undefined) query.set("cursor", input.cursor);
      return AgentStorageListResultSchema.parse(
        await server.getJson(configured, `/storage/files?${query.toString()}`),
      );
    },
    async get(input) {
      const configured = await requireServerAgentHome();
      return AgentStorageGetResultSchema.parse(
        await server.getJson(
          configured,
          `/storage/file?path=${encodeURIComponent(input.path ?? "")}`,
        ),
      );
    },
    async put(input) {
      const configured = await requireServerAgentHome();
      return AgentStoragePutResultSchema.parse(
        await server.requestJson(configured, "/storage/file", "PUT", {
          path: input.path,
          content: input.content,
          contentType: input.contentType,
          ...(input.ifMatch === undefined ? {} : { ifMatch: input.ifMatch }),
          ...(input.ifNoneMatch === undefined ? {} : { ifNoneMatch: input.ifNoneMatch }),
        }),
      );
    },
    async delete(input) {
      const configured = await requireServerAgentHome();
      return AgentStorageDeleteResultSchema.parse(
        await server.requestJson(configured, "/storage/file", "DELETE", {
          path: input.path,
          ...(input.ifMatch === undefined ? {} : { ifMatch: input.ifMatch }),
        }),
      );
    },
  };
  const driveStorageAdapter: AgentStorageAdapter = {
    async list(input) {
      return (await drive.createAgentStorageAdapter()).list(input);
    },
    async get(input) {
      return (await drive.createAgentStorageAdapter()).get(input);
    },
    async put(input) {
      return (await drive.createAgentStorageAdapter()).put(input);
    },
    async delete(input) {
      return (await drive.createAgentStorageAdapter()).delete(input);
    },
  };
  agentStorage = new AgentStorageService(
    database,
    { server: serverStorageAdapter, drive: driveStorageAdapter },
    {
      resolveDefaultProvider: async () => {
        const provider = (await settings.getSnapshot()).services.server.defaultStorageProvider;
        return provider === "drive" || provider === "server" ? provider : undefined;
      },
    },
  );
  resolveAgentStorageReady(agentStorage);
  const serverArchive = createServerArchiveService(
    database,
    settings,
    server,
    undefined,
    agentStorage,
    () => fileSystem,
    archiveRuntimeState,
  );
  archiveAutoBackup = new DriveAutoBackupScheduler(
    chrome.alarms,
    async () => {
      const snapshot = await settings.getSnapshot();
      if (!snapshot.services.archive.autoBackup) return { backedUp: false, reason: "disabled" };
      if (snapshot.services.archive.backupProvider === "drive") {
        return drive.archiveBackup();
      }
      if (snapshot.services.archive.backupProvider === "server") {
        return serverArchive.backup();
      }
      return { backedUp: false, reason: "disabled" };
    },
    ARCHIVE_AUTO_BACKUP_ALARM,
  );
  void settings
    .getSnapshot()
    .then((snapshot) => archiveAutoBackup?.reconcile(snapshot.services.archive.autoBackup))
    .catch(() => undefined);
  const companionBackup = createChromeCompanionBackupService(database, settings, companion);
  const runtimeMemories = new MemoryService(
    database,
    Date.now,
    createMemorySummarizer({
      loadProfile: (pageUrl) => loadProviderProfile(undefined, pageUrl),
      createProvider: createTrajectoryAwareModelProvider,
    }),
  );
  const runtimeState = new ToolStateService(database);
  const cdp = new CdpPageController(new ChromeDebuggerAdapter());
  const pageConsoleCommands = {
    getDocument: (tabId: number) => documents.get(tabId, 0),
    isCurrentDocument: async (tabId: number, binding: { chromeDocumentId?: string }) => {
      if (binding.chromeDocumentId === undefined) return false;
      const frame = await chrome.webNavigation.getFrame({ tabId, frameId: 0 });
      return frame?.documentId === binding.chromeDocumentId;
    },
    clear: (tabId: number, sequence?: number) => cdp.clearConsoleLogs(tabId, sequence),
    send: (
      tabId: number,
      command: "clear" | "flush",
      binding: { documentId: string; chromeDocumentId?: string },
    ) =>
      chrome.tabs.sendMessage(
        tabId,
        { type: `duoflow.console.${command}`, documentId: binding.documentId },
        {
          frameId: 0,
          ...(binding.chromeDocumentId === undefined
            ? {}
            : { documentId: binding.chromeDocumentId }),
        },
      ),
  };
  const pdfLoader = createOffscreenPdfLoader({
    coordinator: offscreenCoordinator,
    runtime: {
      sendMessage: (message) => chrome.runtime.sendMessage(message),
    },
  });
  const pageCommandSender = createPdfAwarePageCommandSender(
    createTrustedPageCommandSender(cdp),
    pdfLoader,
    (documentId) => syntheticPdfDocumentIds.has(documentId),
  );
  fastPathPageCommandSender = (target, command) => pageCommandSender(target, command);
  fastPathConsoleReader = async (tabId, options) => {
    if (options.clear) {
      await executePageConsoleCommand(tabId, "clear", pageConsoleCommands).catch(() => undefined);
      cdp.clearConsoleLogs(tabId);
      return { logs: [], cleared: true };
    }
    await executePageConsoleCommand(tabId, "flush", pageConsoleCommands).catch(() => undefined);
    const logs = cdp.consoleLogs(tabId, {
      ...(options.level ? { level: options.level } : {}),
      limit: options.limit,
    });
    return { logs: logs as unknown as Array<Record<string, unknown>> };
  };
  const visionPluginRegistry = createVisionPluginRegistry();
  visionPluginRegistry.register(openDiveVisionPlugin);
  fileSystem = new FileSystemService(database, {
    assertWritable: async (context) => {
      // Irreversible UI clears must not race an active run or a restore
      // transaction. Model writes use their own workflow lease and remain
      // unaffected by this UI-only guard.
      if (!context.operationId?.startsWith("ui:file-clear:")) return;
      if (await database.restoreSnapshots.get("pending")) {
        throw domainError("UNCERTAIN_SIDE_EFFECT", "恢复任务尚未完成确认，暂不能清空文件工作区");
      }
      const conversationId = context.ownerConvId;
      if (conversationId === undefined) return;
      const runs = await database.runs
        .filter((run) => run.conversationId === conversationId)
        .toArray();
      if (runs.some((run) => !["completed", "failed", "aborted"].includes(run.status))) {
        throw domainError(
          "CONVERSATION_BUSY",
          "当前会话正在运行，任务完成后才能清空文件工作区",
          true,
        );
      }
    },
    resolveSource: async (sourceRef, context) => {
      const kind = sourceRef.kind.toLocaleLowerCase();
      const ref = sourceRef.fileRef ?? sourceRef.ref ?? sourceRef.id;
      if (!ref) throw domainError("INVALID_MESSAGE", "sourceRef 缺少引用");
      if (["model_result", "result"].includes(kind)) {
        const items = await modelProcessing.readRawResult(ref, {
          ownerConvId: context.ownerConvId ?? "",
          ...(context.target?.documentId === undefined
            ? {}
            : { documentId: context.target.documentId }),
          ...(context.target?.url === undefined ? {} : { pageKey: context.target.url }),
          ...(context.signal === undefined ? {} : { signal: context.signal }),
        });
        return { content: JSON.stringify(items, null, 2), contentType: "application/json" };
      }
      if (["page_text", "text"].includes(kind)) {
        const text = await readModelPageResource(pageCommandSender, ref, {
          ownerConvId: context.ownerConvId ?? "",
          ...(context.target === undefined ? {} : { target: context.target }),
          ...(context.target?.url === undefined ? {} : { pageKey: context.target.url }),
          ...(context.signal === undefined ? {} : { signal: context.signal }),
        });
        return { content: text, contentType: "text/plain" };
      }
      if (["upload", "upload_attachment", "attachment", "capture"].includes(kind)) {
        const artifact = await readConversationArtifact(
          database,
          artifacts,
          ref,
          context.ownerConvId,
        );
        return { content: artifact.blob, contentType: artifact.mimeType };
      }
      throw domainError("PERMISSION_DENIED", "sourceRef 类型未获授权");
    },
  });
  const readUserPdf = createUserPdfAccess(database, artifacts, readPdf);
  const renderUserPdfPage = createUserPdfPageRenderer(database, artifacts, renderPdfPage);
  modelProcessing = new ModelProcessingService({
    readUserPdf,
    resultStorage: new IndexedDbModelResultStore(database),
    loadProfile: async (model, site) => {
      const profile = await loadProviderProfile(undefined, site);
      if (model !== "helper" || !profile.translationModel.trim()) return profile;
      return {
        ...profile,
        model: profile.translationModel,
        contextWindow: Math.min(profile.contextWindow, 8_192),
      };
    },
    createProvider: createTrajectoryAwareModelProvider,
    readResource: (ref, context) => readModelPageResource(pageCommandSender, ref, context),
    retainResource: async (ref, context) => {
      const target = context.target;
      if (!target?.documentId) throw domainError("STALE_TARGET", "页面资源引用已失效");
      const retained = await pageCommandSender(
        target,
        {
          type: "retainPageResource",
          ref,
          ownerConvId: context.ownerConvId ?? "",
          ...(context.pageKey === undefined ? {} : { pageKey: context.pageKey }),
          authorizedResourceRefs: [ref],
        },
        context.signal,
      );
      if (
        !retained ||
        typeof retained !== "object" ||
        !("leaseId" in retained) ||
        typeof retained.leaseId !== "string"
      ) {
        throw domainError("STALE_TARGET", "页面资源租约无法建立");
      }
      const leaseId = retained.leaseId;
      return () => {
        void pageCommandSender(target, { type: "releasePageResource", leaseId }).catch(
          () => undefined,
        );
      };
    },
    readFileSource: async (fileRef, range, context) => {
      const fileContext = {
        workspaceId: fileSystemWorkspaceId(
          context.ownerConvId,
          context.workspaceOrigin ?? context.site,
        ),
        ...(context.ownerConvId === undefined ? {} : { ownerConvId: context.ownerConvId }),
        ...(context.signal === undefined ? {} : { signal: context.signal }),
        ...(context.allowedFileRefs === undefined
          ? {}
          : { allowedFileRefs: context.allowedFileRefs }),
        ...(context.target === undefined ? {} : { target: context.target }),
      };
      const parts: string[] = [];
      let cursor: string | undefined;
      let complete = false;
      for (let page = 0; page < 2_048 && !complete; page += 1) {
        const raw = await fileSystem.execute(
          {
            action: "read",
            fileRef,
            maxChars: 32_000,
            ...(range === undefined || cursor !== undefined ? {} : { range }),
            ...(cursor === undefined ? {} : { cursor }),
          },
          fileContext,
        );
        if (!raw || typeof raw !== "object")
          throw domainError("INTERNAL", "FileSystem 读取结果无效");
        const result = raw as { content?: unknown; complete?: boolean; nextCursor?: unknown };
        if (typeof result.content !== "string")
          throw domainError("INVALID_MESSAGE", "llm_process 只接受 UTF-8 文本文件");
        parts.push(result.content);
        complete = result.complete !== false;
        cursor = typeof result.nextCursor === "string" ? result.nextCursor : undefined;
        if (!cursor && !complete) throw domainError("INTERNAL", "FileSystem 读取缺少续页 cursor");
      }
      if (!complete) throw domainError("TOOL_TIMEOUT", "FileSystem 文件读取超过分页上限");
      return { text: parts.join(""), complete };
    },
    writeFileOutput: async (path, content, mode, expectedRevision, context) => {
      const result = await fileSystem.execute(
        {
          action: "write",
          path,
          content,
          contentType: "application/json",
          mode,
          ...(expectedRevision === undefined ? {} : { expectedRevision }),
        },
        {
          workspaceId: fileSystemWorkspaceId(
            context.ownerConvId,
            context.workspaceOrigin ?? context.site,
          ),
          ...(context.ownerConvId === undefined ? {} : { ownerConvId: context.ownerConvId }),
          ...(context.signal === undefined ? {} : { signal: context.signal }),
          ...(context.operationId === undefined ? {} : { operationId: context.operationId }),
          ...(context.target === undefined ? {} : { target: context.target }),
          ...(context.verifyLease === undefined ? {} : { verifyLease: context.verifyLease }),
          ...(context.verifyWriteLease === undefined
            ? {}
            : { verifyWriteLease: context.verifyWriteLease }),
          ...(context.runId === undefined || context.callId === undefined
            ? {}
            : {
                provenance: {
                  runId: context.runId,
                  callId: context.callId,
                  ...(context.taskCycleId === undefined
                    ? {}
                    : { taskCycleId: context.taskCycleId }),
                },
              }),
        },
      );
      return result;
    },
  });
  const pageSource = createChromePageSourceWorkspace(
    database,
    artifacts,
    cdp,
    async () => {
      if (!(await settings.getSnapshot()).permissions.enhancedControl.enabled) {
        throw domainError("PERMISSION_DENIED", "Enhanced Page Control permission is disabled");
      }
    },
    (tabId) => documents.get(tabId, 0),
  );
  const notificationSoundService = new OffscreenNotificationSoundService({
    coordinator: offscreenCoordinator,
    runtime: { sendMessage: (message) => chrome.runtime.sendMessage(message) },
  });
  const runNotifications = new RunNotificationService({
    action: chrome.action,
    notifications: chrome.notifications,
    runtime: chrome.runtime,
    settings: async () => {
      const snapshot = await settings.getSnapshot();
      return {
        desktopNotifications: snapshot.agent.desktopNotifications,
        notificationSound: snapshot.agent.notificationSound,
        uiLocale: snapshot.agent.uiLocale,
        extensionEnabled: snapshot.agent.extensionEnabled,
      };
    },
    playSound: async (kind) => {
      await notificationSoundService.play(kind);
    },
    isTargetConversationVisible: async (run) => {
      const tabId = run.target?.tabId;
      if (tabId === undefined) return false;
      if (await conversationVisibility.isVisible(run.conversationId, tabId)) return true;
      // Round 6: the user is on that tab (in-page panel or side panel) in a focused window.
      try {
        const tab = await chrome.tabs.get(tabId);
        if (!tab.active) return false;
        const window = await chrome.windows.get(tab.windowId);
        return window.focused === true;
      } catch {
        return false;
      }
    },
    shouldDisplayRun: async (run) => {
      const conversation = await database.conversations.get(run.conversationId);
      return conversation?.ephemeralTask !== true;
    },
    conversationTitle: async (run) => (await database.conversations.get(run.conversationId))?.title,
    attentionStorage: {
      async get() {
        const stored = await chrome.storage.local
          .get(BADGE_ATTENTION_ACK_STORAGE_KEY)
          .catch(() => ({}));
        const raw = (stored as Record<string, unknown>)[BADGE_ATTENTION_ACK_STORAGE_KEY];
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
        return Object.fromEntries(
          Object.entries(raw as Record<string, unknown>).filter(
            (entry): entry is [string, string] => typeof entry[1] === "string",
          ),
        );
      },
      async set(value) {
        await chrome.storage.local
          .set({ [BADGE_ATTENTION_ACK_STORAGE_KEY]: value })
          .catch(() => undefined);
      },
    },
    onAttentionChange: (items) => {
      void chrome.storage.session
        ?.set({ [BADGE_ATTENTION_ITEMS_STORAGE_KEY]: items })
        .catch(() => undefined);
    },
  });
  void pruneDatabaseEventLogs(database).catch(() => undefined);
  chrome.runtime.onInstalled.addListener((details) => {
    // WA-043：首次安装初始化推荐能力权限并打开欢迎页；更新或浏览器级重装不覆盖、不弹页。
    if (details.reason !== "install") {
      void ensurePersistentClientName(settings)
        .then(({ updated }) => {
          if (updated) {
            void remoteControlCoordinator.reconcile().catch(() => undefined);
          }
        })
        .catch(() => undefined);
      return;
    }
    void applyRecommendedInstallPermissions({
      storage: chrome.storage.local,
      settingsStore: settings,
      checkUserScripts: async () => {
        try {
          await chrome.userScripts.getScripts();
          return true;
        } catch {
          return false;
        }
      },
    })
      .catch(() => undefined)
      .finally(() => {
        void chrome.tabs
          .create({ url: chrome.runtime.getURL("welcome.html") })
          .catch(() => undefined);
      });
  });
  const menuClickListeners = new Map<
    (
      info: {
        menuItemId: string | number;
        selectionText?: string;
        linkUrl?: string;
        srcUrl?: string;
        mediaType?: string;
        pageUrl?: string;
      },
      tab?: { id: number | undefined; url?: string | undefined; title?: string | undefined },
    ) => void,
    (info: chrome.contextMenus.OnClickData, tab?: chrome.tabs.Tab) => void
  >();
  registerBrowserEntrypoints({
    runtime: { onInstalled: chrome.runtime.onInstalled },
    commands: { onCommand: chrome.commands.onCommand },
    contextMenus: {
      removeAll: () => chrome.contextMenus.removeAll(),
      create: (item) => {
        chrome.contextMenus.create(item);
      },
      onClicked: {
        // The adapter reshapes arguments, so the wrapped listener has to be tracked to be removed.
        addListener(listener) {
          const wrapped = (info: chrome.contextMenus.OnClickData, tab?: chrome.tabs.Tab): void => {
            listener(
              {
                menuItemId: info.menuItemId,
                ...(info.selectionText === undefined ? {} : { selectionText: info.selectionText }),
                ...(info.linkUrl === undefined ? {} : { linkUrl: info.linkUrl }),
                ...(info.srcUrl === undefined ? {} : { srcUrl: info.srcUrl }),
                ...(info.mediaType === undefined ? {} : { mediaType: info.mediaType }),
                ...(info.pageUrl === undefined ? {} : { pageUrl: info.pageUrl }),
              },
              tab === undefined
                ? undefined
                : {
                    id: tab.id,
                    ...(tab.url === undefined ? {} : { url: tab.url }),
                    ...(tab.title === undefined ? {} : { title: tab.title }),
                  },
            );
          };
          menuClickListeners.set(listener, wrapped);
          chrome.contextMenus.onClicked.addListener(wrapped);
        },
        removeListener(listener) {
          const wrapped = menuClickListeners.get(listener);
          if (!wrapped) return;
          menuClickListeners.delete(listener);
          chrome.contextMenus.onClicked.removeListener(wrapped);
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
  void settings
    .getSnapshot()
    .then((snapshot) => runNotifications.setExtensionEnabled(snapshot.agent.extensionEnabled))
    .catch(() => undefined);
  void supervisor
    .then(async (ready) => {
      await connectRunNotifications(runNotifications, {
        listRuns: () => listVisibleRuns(),
        subscribeSnapshots: (listener) =>
          ready.subscribeSnapshots((run, event) => {
            listener(run, event.type);
            void agentTabGroups.handleSnapshot(run).catch(() => undefined);
          }),
      });
    })
    .catch(() => undefined);
  const navigation = supervisor.then(
    (ready) =>
      new NavigationService(ready, documents, undefined, {
        prepareNavigation: (runId, url) => remoteControlCoordinator.prepareNavigation(runId, url),
        resumeNavigation: (runId, binding) =>
          remoteControlCoordinator.resumeNavigation(runId, binding),
      }),
  );
  const enhancedControl = new UserScriptExecutor(userScriptsApi, async () => {
    const snapshot = await settings.getSnapshot();
    return snapshot.permissions.enhancedControl;
  });
  const privilegedCustomToolFetch = new PrivilegedCustomToolFetchBroker({
    extensionId: chrome.runtime.id,
    statFile: async (target, conversationId, origin, signal) => ({
      ok: true,
      ...((await fileSystem.execute(
        { action: "stat", ...target },
        {
          workspaceId: `origin:${origin}:conversation:${conversationId}`,
          ownerConvId: conversationId,
          signal,
        },
      )) as object),
    }),
    readFile: async (target, conversationId, origin, signal) => {
      const original = await fileSystem.readOriginal(target, {
        workspaceId: `origin:${origin}:conversation:${conversationId}`,
        ownerConvId: conversationId,
        signal,
      });
      return { bytes: original.bytes, file: { ...original.file } };
    },
  });
  const lifecycleHookToolApproval = new LifecycleHookToolApproval(chrome.runtime.id);
  let executeLifecycleHookToolCall: (input: LifecycleHookToolCallRequest) => Promise<unknown> =
    async () => {
      throw domainError("PERMISSION_DENIED", "Lifecycle Hook tool runtime is not ready");
    };
  const lifecycleHookRuntime = new LifecycleHookRuntimeBroker({
    extensionId: chrome.runtime.id,
    iconUrl: chrome.runtime.getURL("icons/icon-128.png"),
    notifications: chrome.notifications,
    storage: chrome.storage.local,
    storageChanges: chrome.storage.onChanged,
    persistence: new DexieLifecycleHookRuntimePersistence(database),
    async isHookCurrent(hookId, revision, origin) {
      const snapshot = await settings.getSnapshot();
      if (
        !snapshot.permissions.enhancedControl.enabled ||
        snapshot.permissions.enhancedControl.acknowledgedAt === undefined
      ) {
        return false;
      }
      const stored = await chrome.storage.local.get(LIFECYCLE_HOOK_STORAGE_KEY);
      const rawHooks = stored[LIFECYCLE_HOOK_STORAGE_KEY];
      if (!Array.isArray(rawHooks)) return false;
      const rawHook = rawHooks.find(
        (candidate: unknown) =>
          typeof candidate === "object" &&
          candidate !== null &&
          "id" in candidate &&
          candidate.id === hookId,
      );
      const parsed = LifecycleHookInputSchema.safeParse(rawHook);
      if (
        !parsed.success ||
        parsed.data.enabled !== true ||
        parsed.data.executionWorld !== "USER_SCRIPT" ||
        parsed.data.revision !== revision
      ) {
        return false;
      }
      return (
        parsed.data.scope === "global" ||
        (typeof parsed.data.scope === "string"
          ? parsed.data.scope === origin
          : parsed.data.scope.type === "global" || parsed.data.scope.origin === origin)
      );
    },
    readFile: async (target, conversationId, origin, signal) => {
      const original = await fileSystem.readOriginal(target, {
        workspaceId: `origin:${origin}:conversation:${conversationId}`,
        ownerConvId: conversationId,
        signal,
      });
      return { bytes: original.bytes, file: { ...original.file } };
    },
    callTool: (input) => executeLifecycleHookToolCall(input),
  });
  const activeLifecycleExecutions = new Map<
    string,
    {
      tabId: number;
      documentId: string;
      chromeDocumentId?: string;
      world: chrome.userScripts.ExecutionWorld;
      worldId?: string;
      revokeCapabilities: () => void;
    }
  >();
  chrome.runtime.onUserScriptMessage.addListener((message, sender, sendResponse) => {
    if (
      typeof message !== "object" ||
      message === null ||
      !("type" in message) ||
      ![
        PRIVILEGED_CUSTOM_TOOL_FILE_MESSAGE,
        PRIVILEGED_CUSTOM_TOOL_FETCH_MESSAGE,
        PRIVILEGED_CUSTOM_TOOL_FETCH_CANCEL_MESSAGE,
        PRIVILEGED_CUSTOM_TOOL_RESULT_MESSAGE,
        LIFECYCLE_HOOK_RUNTIME_MESSAGE,
      ].includes(String(message.type))
    ) {
      return undefined;
    }
    const operation =
      message.type === LIFECYCLE_HOOK_RUNTIME_MESSAGE
        ? lifecycleHookRuntime.handleMessage(message, sender)
        : privilegedCustomToolFetch.handleMessage(message, sender);
    void operation.then(sendResponse).catch(() =>
      sendResponse({
        ok: false,
        error: domainError("INTERNAL", "Custom tool network request failed", true),
      }),
    );
    return true;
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
    await enhancedPageScript.reconcile(snapshot.permissions.enhancedControl.enabled);
  };
  const RUNTIME_NETWORK_SCRIPT_ID = "duoflow-network-capture";
  const RUNTIME_CONSOLE_SCRIPT_ID = "duoflow-console-capture";
  let runtimePageScriptsReconcileQueue: Promise<void> = Promise.resolve();
  const reconcileRuntimePageScripts = () => {
    const run = async () => {
      if (
        !chrome.scripting?.registerContentScripts ||
        !chrome.scripting?.unregisterContentScripts
      ) {
        return;
      }
      const snapshot = await settings.getSnapshot();
      const excludeMatches = excludedPatternsToMatchPatterns(snapshot.agent.excludedSitePatterns);
      const shouldRegisterNetwork =
        snapshot.agent.extensionEnabled && snapshot.agent.pageNetworkHookEnabled;
      const shouldRegisterConsole = snapshot.agent.extensionEnabled;
      const syncScript = async (id: string, js: string, enabled: boolean) => {
        try {
          await chrome.scripting.unregisterContentScripts({ ids: [id] });
        } catch {
          /* Ignore when not yet registered. */
        }
        if (!enabled) return;
        await chrome.scripting.registerContentScripts([
          {
            id,
            js: [js],
            matches: ["http://*/*", "https://*/*"],
            ...(excludeMatches.length > 0 ? { excludeMatches } : {}),
            runAt: "document_start",
            world: "MAIN",
            persistAcrossSessions: true,
          },
        ]);
      };
      await syncScript(
        RUNTIME_NETWORK_SCRIPT_ID,
        "content-scripts/network-capture.js",
        shouldRegisterNetwork,
      );
      await syncScript(
        RUNTIME_CONSOLE_SCRIPT_ID,
        "content-scripts/console-capture.js",
        shouldRegisterConsole,
      );
    };
    const next = runtimePageScriptsReconcileQueue.then(run, run);
    runtimePageScriptsReconcileQueue = next.catch(() => undefined);
    return next;
  };
  void reconcileEnhancedPageScript().catch(() => undefined);
  void reconcileRuntimePageScripts().catch((error) => {
    console.warn("[duoflow] reconcileRuntimePageScripts failed:", error);
  });
  let resolveUiToolDefinition: NonNullable<
    BrowserToolDependencies["resolveUiToolDefinition"]
  > = async (name) => pageTools?.get(name)?.definition;
  const runSubAgent = createSubAgentRunner({
    archive: new SubAgentRunRepository(database),
    loadProvider: async (site, options) => {
      const snapshot = await settings.getSnapshot();
      const parsedConversationId =
        options?.conversationId === undefined
          ? undefined
          : ConversationIdSchema.safeParse(options.conversationId);
      const parentConversation =
        parsedConversationId?.success === true
          ? await database.conversations.get(parsedConversationId.data).catch(() => undefined)
          : undefined;
      const profile = resolveSubAgentProviderProfile(snapshot, site ?? "about:blank", {
        ...(options?.model === undefined ? {} : { requestedModel: options.model }),
        ...(parentConversation?.modelOverride === undefined
          ? {}
          : { conversationModelOverride: parentConversation.modelOverride }),
      });
      if (!profile) {
        throw domainError("INVALID_CONFIGURATION", "The provider profile does not exist");
      }
      return profile;
    },
    resolveReasoningEffort: async (context) => {
      if (!context.conversationId) return undefined;
      const parsedConversationId = ConversationIdSchema.safeParse(context.conversationId);
      if (!parsedConversationId.success) return undefined;
      const parentConversation = await database.conversations
        .get(parsedConversationId.data)
        .catch(() => undefined);
      return parentConversation?.reasoningEffort;
    },
    createProvider: createTrajectoryAwareModelProvider,
    onRunStarted: (input) => {
      const recorder = activeTrajectoryRecorder;
      if (!recorder) return;
      const now = Date.now();
      const run = AgentRunSchema.parse({
        id: input.runId,
        sessionId: input.sessionId,
        conversationId: input.conversationId,
        mode: "read_only",
        source: "runtime",
        status: "created",
        ...(input.target === undefined ? {} : { target: input.target }),
        revision: 0,
        eventSequence: 0,
        createdAt: now,
        updatedAt: now,
      });
      recorder.startRun({
        run,
        messages: input.messages,
        ...(input.parentRunId === undefined ? {} : { parentRunId: input.parentRunId }),
        ...(input.taskCycleId === undefined ? {} : { taskCycleId: input.taskCycleId }),
      });
    },
    onRunTerminal: (runId, status) => {
      activeTrajectoryRecorder?.endRun(runId, { status, reason: status });
    },
    resolveTool: (name) => pageTools.get(name),
    validateResourceRefs: async (refs, context) => {
      if (refs.length === 0) return refs;
      if (!context.target?.documentId) {
        throw domainError("STALE_TARGET", "子代理页面资源缺少当前文档绑定");
      }
      for (const ref of refs) {
        const response = await pageCommandSender(context.target, {
          type: "getPageText",
          ...(ref.startsWith("element_")
            ? { elementRef: ref, scope: "main", segment: "paragraph" as const }
            : ref.startsWith("text_")
              ? { textRef: ref, scope: "main", segment: "paragraph" as const }
              : { snapshotRef: ref, scope: "main", segment: "paragraph" as const }),
          maxChars: 32_000,
          ownerConvId: context.conversationId ?? "",
          pageKey: context.target.url,
          authorizedResourceRefs: [ref],
        });
        if (
          !response ||
          typeof response !== "object" ||
          ("ok" in response && response.ok === false)
        ) {
          throw domainError("PERMISSION_DENIED", "页面资源不可用或未绑定当前会话、文档和页面");
        }
      }
      return refs;
    },
    retainResourceRefs: async (refs, context) => {
      const target = context.target;
      if (refs.length === 0 || !target?.documentId) return undefined;
      const leases: string[] = [];
      try {
        for (const ref of refs) {
          const response = await pageCommandSender(target, {
            type: "retainPageResource",
            ref,
            ownerConvId: context.conversationId ?? "",
            ...(target.url === undefined ? {} : { pageKey: target.url }),
            authorizedResourceRefs: [ref],
          });
          if (
            !response ||
            typeof response !== "object" ||
            !("leaseId" in response) ||
            typeof response.leaseId !== "string"
          ) {
            throw domainError("STALE_TARGET", "页面资源租约无法建立");
          }
          leases.push(response.leaseId);
        }
      } catch (error) {
        await Promise.all(
          leases.map((leaseId) =>
            pageCommandSender(target, { type: "releasePageResource", leaseId }).catch(
              () => undefined,
            ),
          ),
        );
        throw error;
      }
      return () => {
        void Promise.all(
          leases.map((leaseId) =>
            pageCommandSender(target, { type: "releasePageResource", leaseId }).catch(
              () => undefined,
            ),
          ),
        );
      };
    },
  });
  const interpretScreenshot = createVisionInterpreter({
    loadProfile: (site) => loadProviderProfile(undefined, site),
    createProvider: createTrajectoryAwareModelProvider,
  });
  const prepareModelMessages = createModelMessagePreparer({
    readPdf,
    getArtifact: (id) => artifacts.get(id),
  });
  const modelCapabilities = new ModelCapabilityRepository(database);
  const conversationRepository = new ConversationRepository(database);
  const multimodalFallback = new MultimodalFallback({
    capabilities: modelCapabilities,
    getArtifact: (id) => artifacts.get(id),
    describeImage: async ({ blob, question, signal, profile }) => {
      try {
        const text = await interpretScreenshot({ blob, question, signal, profile });
        return text ? { ok: true as const, text } : { ok: false as const, error: "未配置视觉模型" };
      } catch (error) {
        if (signal.aborted || (error instanceof DOMException && error.name === "AbortError")) {
          throw error;
        }
        return {
          ok: false as const,
          error: error instanceof Error ? error.message : "视觉描述请求失败",
        };
      }
    },
    saveDescriptions: async (messageId, descriptions, signal) => {
      await conversationRepository.saveArtifactDescriptions(
        messageId,
        descriptions,
        Date.now(),
        signal,
      );
    },
  });
  const reflectOnFailure = createFailureReflector({
    memories: runtimeMemories,
    loadSettings: async () => (await settings.getSnapshot()).agent,
    createProvider: createTrajectoryAwareModelProvider,
  });
  const distillSuccessProcedure = createSuccessProcedureDistiller({
    memories: runtimeMemories,
    loadSettings: async () => (await settings.getSnapshot()).agent,
    createProvider: createTrajectoryAwareModelProvider,
  });
  const memoryDreamService = new MemoryDreamService({
    database,
    memories: runtimeMemories,
    loadAgentSettings: async () => (await settings.getSnapshot()).agent,
    loadProviderProfile: async () => findActiveProvider(await settings.getSnapshot()),
    createProvider: createTrajectoryAwareModelProvider,
  });
  void chrome.alarms.create(MEMORY_DREAM_ALARM, { periodInMinutes: 30 });
  const crossTabAgent = new CrossTabAgentService({
    database,
    documents,
    workflow: {
      listForTab: (tabId) => workflow.then((agent) => agent.listForTab(tabId)),
      createDraft: (target) => workflow.then((agent) => agent.createDraft(target)),
      continueDraft: (runId, prompt, target) =>
        workflow.then((agent) => agent.continueDraft(runId, prompt, target)),
      continueDraftFromRuntime: (runId, prompt, target) =>
        workflow.then((agent) => agent.continueDraftFromRuntime(runId, prompt, target)),
      enqueueInstruction: (runId, content) =>
        workflow.then((agent) => agent.enqueueInstruction(runId, content)),
      steer: (runId, message) => {
        void workflow.then((agent) => agent.steer(runId, message)).catch(() => undefined);
      },
      waitForIdle: (runId) => workflow.then((agent) => agent.waitForIdle(runId)),
      getSnapshot: (runId) => workflow.then((agent) => agent.getSnapshot(runId)),
    },
    loadSettings: async () => (await settings.getSnapshot()).agent,
    notify: async (title, message) => {
      await chrome.notifications.create(`cross-tab:${crypto.randomUUID()}`, {
        type: "basic",
        iconUrl: chrome.runtime.getURL("icons/icon-128.png"),
        title,
        message,
      });
    },
  });
  const readingAidCache = createReadingAidCache();
  const researchSearch = new SearchRouter(
    async () => (await settings.getSnapshot()).services.search,
  );
  const observedMonitorDocuments = new WeakMap<
    object,
    { tabId: number; documentId: string; url: string }
  >();
  const monitorRuntime = new PageMonitorService({
    database,
    isObservationCurrent: (observation) => {
      const target = observedMonitorDocuments.get(observation);
      const current = target && documents.get(target.tabId, 0);
      return Boolean(
        current && current.documentId === target?.documentId && current.url === target.url,
      );
    },
    observe: async (url, selector, signal) => {
      const candidates = documents
        .list()
        .filter((binding) => binding.frameId === 0 && binding.url === url);
      for (const binding of candidates) {
        signal.throwIfAborted();
        try {
          const observation = MonitorObservationSchema.parse(
            await pageCommandSender(pageTargetFromDocument(binding), {
              type: "observeMonitor",
              selector,
            }),
          );
          observedMonitorDocuments.set(observation, {
            tabId: binding.tabId,
            documentId: binding.documentId,
            url,
          });
          const current = documents.get(binding.tabId, 0);
          if (current?.documentId !== binding.documentId || current.url !== url)
            throw domainError("STALE_TARGET", "监控观察期间文档发生变化");
          return observation;
        } catch (error) {
          if (signal.aborted) throw error;
        }
      }
      return undefined;
    },
    notify: async (title, message) => {
      await chrome.notifications.create(`monitor-${crypto.randomUUID()}`, {
        type: "basic",
        iconUrl: chrome.runtime.getURL("icons/icon-48.png"),
        title,
        message,
      });
      return { deliveryConfirmed: false };
    },
    arm: async () => {
      await runtimeScheduler.arm();
    },
  });
  const toolDiscovery = new ToolDiscoveryService(database, async (context) => {
    const runtime = await loadRuntimeCustomization(context.site, context.target, {
      estimateOnly: true,
    });
    return [
      ...alwaysBuiltInToolDefinitions,
      ...runtime.conditionalBuiltInTools,
      ...runtime.tools.map((tool) => tool.definition),
      ...runtime.pageTools.map((tool) => tool.definition),
      ...runtime.companionTools.map((tool) => tool.definition),
      ...runtime.serverTools.map((tool) => tool.definition),
    ];
  });
  const switchRunToTab = async (
    runId: RunId,
    { tabId, activate }: { tabId: number; activate: boolean },
    signal?: AbortSignal,
  ) => {
    signal?.throwIfAborted();
    let tab: chrome.tabs.Tab;
    try {
      tab = await chrome.tabs.get(tabId);
    } catch {
      throw domainError("NOT_FOUND", `目标标签页 ${tabId} 不存在或已关闭`);
    }
    const rawUrl = tab.url || tab.pendingUrl || "";
    if (!rawUrl || !/^https?:\/\//iu.test(rawUrl)) {
      throw domainError(
        "PROTECTED_TARGET",
        "仅支持切换到普通 HTTP(S) 网页标签页（不支持受保护浏览器页或扩展页）",
      );
    }
    if (activate) {
      await chrome.tabs.update(tabId, { active: true });
      if (tab.windowId !== undefined) {
        await chrome.windows.update(tab.windowId, { focused: true }).catch(() => undefined);
      }
    }
    signal?.throwIfAborted();
    let binding = documents.get(tabId, 0);
    const pendingNewUrl =
      tab.status === "loading" &&
      typeof tab.pendingUrl === "string" &&
      tab.pendingUrl.length > 0 &&
      binding?.url !== tab.pendingUrl;
    let frameDocumentId: string | undefined;
    if (!binding && tab.status === "complete") {
      try {
        const frame = await chrome.webNavigation.getFrame({ tabId, frameId: 0 });
        frameDocumentId = frame?.documentId;
        if (frame?.url && /^https?:\/\//iu.test(frame.url)) {
          await recoverRegisteredDocument({
            tabId,
            frameId: 0,
            ...(frame.documentId === undefined ? {} : { chromeDocumentId: frame.documentId }),
            url: frame.url,
          });
          binding = documents.get(tabId, 0);
        }
      } catch {
        /* Fall through to probe / waitFor below. */
      }
      if (!binding) {
        const probeOutcome = await probeUnboundTabDocument({
          url: rawUrl,
          probeScriptContentType: async () => {
            try {
              const target = frameDocumentId
                ? { tabId, documentIds: [frameDocumentId] }
                : { tabId, frameIds: [0] };
              const [result] = await chrome.scripting.executeScript({
                target,
                func: () => (typeof document === "object" && document ? document.contentType : ""),
              });
              return {
                ok: true,
                contentType: typeof result?.result === "string" ? result.result : "",
              };
            } catch (error) {
              return {
                ok: false,
                errorMessage: error instanceof Error ? error.message : String(error),
              };
            }
          },
          probeHttpContentType: (url) =>
            probeHttpContentType(url, { ...(signal ? { signal } : {}) }),
        });
        signal?.throwIfAborted();
        if (probeOutcome.kind !== "unknown") {
          throw unboundTabDomainError(tabId, probeOutcome);
        }
      }
    }
    if (!binding || pendingNewUrl) {
      const waitController = new AbortController();
      const onAbort = () => waitController.abort();
      signal?.addEventListener("abort", onAbort, { once: true });
      const waitTimeoutMs = tab.status === "complete" && !pendingNewUrl ? 3_000 : 15_000;
      const timer = setTimeout(() => waitController.abort(), waitTimeoutMs);
      try {
        binding = await documents.waitFor(tabId, 0, waitController.signal);
      } catch {
        signal?.throwIfAborted();
        binding = documents.get(tabId, 0);
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
      }
    }
    if (!binding) {
      throw domainError(
        "STALE_TARGET",
        `标签页 ${tabId} 页面文档未就绪，请等待加载完成或刷新后重试`,
      );
    }
    const nextTarget = pageTargetFromDocument(binding);
    const readySupervisor = await supervisor;
    const previousRun = await readySupervisor.getRun(runId);
    await readySupervisor.transitionWith(
      runId,
      "document_rebound",
      { target: nextTarget, source: "tab-switch" },
      (next) => {
        const { contextScope: _prevScope, ...rest } = next;
        return AgentRunSchema.parse({ ...rest, target: nextTarget });
      },
    );
    const latestTab = await chrome.tabs.get(tabId).catch(() => tab);
    return {
      switched: true,
      ...(previousRun?.target?.tabId === undefined
        ? {}
        : { previousTabId: previousRun.target.tabId }),
      ...(previousRun?.target?.url === undefined ? {} : { previousUrl: previousRun.target.url }),
      tabId: nextTarget.tabId,
      documentId: nextTarget.documentId,
      url: nextTarget.url,
      title: latestTab.title ?? "",
    };
  };
  pageTools = registerEnhancedControlTool(
    createBrowserToolRegistry(
      pageCommandSender,
      {
        navigateRun: async (runId, url) => (await navigation).navigateRun(runId, url),
        openRunTab: async (runId, url) => (await navigation).openRunTab(runId, url),
        goBack: async (runId) => (await navigation).goBack(runId),
        waitForDocument: async (runId) => (await navigation).waitForDocument(runId),
      },
      {
        database,
        discovery: toolDiscovery,
        readUserPdf,
        renderUserPdfPage,
        renameConversation: (id, title, expectedRevision) =>
          workflow.then((agent) => agent.renameConversationById(id, title, expectedRevision)),
        deleteConversation: (id, expectedRevision) =>
          workflow.then((agent) => agent.deleteConversationById(id, expectedRevision)),
        deleteAnchoredConversation: (anchorId, id, expectedRevision) =>
          workflow.then((agent) =>
            agent.deleteAnchoredConversationById(anchorId, id, expectedRevision),
          ),
        listPageTargets: () => documents.list().map(pageTargetFromDocument),
        revealConversation: async (id, origin) => {
          const runs = (await database.runs.filter((run) => run.conversationId === id).toArray())
            .filter((run) => run.target?.tabId !== undefined && run.target.url !== undefined)
            .sort((left, right) => right.updatedAt - left.updatedAt);
          const tabIds = runs.flatMap((run) => {
            const target = run.target;
            if (!target?.url || target.tabId === undefined) return [];
            try {
              return new URL(target.url).origin === origin ? [target.tabId] : [];
            } catch {
              return [];
            }
          });
          for (const tabId of tabIds) {
            const revealed = await (async () => {
              try {
                const tab = await chrome.tabs.get(tabId);
                if (!tab.url || new URL(tab.url).origin !== origin) return false;
                await chrome.tabs.update(tab.id, { active: true });
                if (tab.windowId !== undefined) {
                  await chrome.windows.update(tab.windowId, { focused: true });
                }
                return true;
              } catch {
                return false;
              }
            })();
            if (revealed) return "revealed" as const;
          }
          return "not_found" as const;
        },
        openSourcePage: async (url) => {
          await chrome.tabs.create({ url, active: true });
        },
        memories: runtimeMemories,
        // 反思写入计时进执行轨迹：118.7s 的「记录反思」需要可复现的耗时证据。
        onReflectionTiming: (timing) => {
          const { runId, ...data } = timing;
          if (runId === undefined) return;
          try {
            activeTrajectoryRecorder?.record(runId, "reflection.write_timing", data);
          } catch {
            // Trajectory recording must not affect reflection writes.
          }
        },
        search: researchSearch,
        fetch,
        cdp,
        downloads: chrome.downloads,
        clearConsoleLogs: (tabId) => executePageConsoleCommand(tabId, "clear", pageConsoleCommands),
        flushConsoleLogs: (tabId) => executePageConsoleCommand(tabId, "flush", pageConsoleCommands),
        artifacts,
        browserControl,
        nativeBrowser: {
          cookies: {
            getAll: (details) => chrome.cookies.getAll(details),
            set: (details) => chrome.cookies.set(details).then((cookie) => cookie ?? undefined),
            remove: (details) => chrome.cookies.remove(details),
          },
          notifications: {
            getPermissionLevel: () => chrome.notifications.getPermissionLevel(),
            create: (notificationId, options) =>
              chrome.notifications.create(notificationId, options),
            clear: (notificationId) => chrome.notifications.clear(notificationId),
          },
          clipboard,
          runtime: { getURL: (path) => chrome.runtime.getURL(path) },
        },
        pageSource,
        storeBrowserCapture: async (dataUrl) => {
          const blob = await (await fetch(dataUrl)).blob();
          const artifact = await artifacts.create({
            kind: "screenshot",
            mimeType: "image/png",
            blob,
          });
          return { artifactId: artifact.id, size: artifact.size };
        },
        runSubAgent,
        modelProcessing,
        fileSystem,
        resolveAnnotationTarget: async (binding, context) => {
          if (!context.pageTarget) throw domainError("STALE_TARGET", "页面目标已失效");
          const ref = binding.kind === "text" ? binding.textRef : binding.elementRef;
          if (!ref) throw domainError("INVALID_MESSAGE", "标注目标引用缺失");
          if (!context.pageUrl) throw domainError("STALE_TARGET", "页面 URL 已失效");
          const response = await pageCommandSender(context.pageTarget, {
            type: "resolveAnnotationTarget",
            kind: binding.kind,
            ref,
            ownerConvId: context.ownerConvId,
            pageKey: context.pageUrl,
            authorizedResourceRefs: [ref],
          });
          return PageAnnotationTargetSchema.parse(response);
        },
        renderAnnotations: (target, command) => pageCommandSender(target, command),
        onAnnotationsChanged: notifyPageAnnotationChange,
        scripts: scriptTools,
        agentConfig: {
          load: () => settings.getSnapshot(),
          saveProvider: (profile, siteConfiguration) =>
            settings.saveProviderProfile(profile, siteConfiguration),
          saveAgent: (value) => settings.saveDomain("agent", value),
          saveCapabilities: (value) => settings.saveDomain("capabilities", value),
          saveShortcuts: (value) => settings.saveDomain("shortcuts", value),
          saveExtensions: (value) => settings.saveDomain("extensions", value),
          saveServices: (value) => settings.saveDomain("services", value),
          updateSnapshot: (update, beforeCommit) =>
            settings.updateSnapshotForAgentConfig(update, beforeCommit),
        },
        captureVisibleViewport,
        withScreenshotUiHidden,
        downloadBlob: (blob, filename) => persistentDownloads.download(blob, filename),
        renderHtmlToPdf: async (html, options, signal) => {
          signal.throwIfAborted();
          const tempTab = await chrome.tabs.create({ url: "about:blank", active: false });
          if (tempTab.id === undefined) {
            throw domainError("INTERNAL", "无法创建临时渲染标签页以生成 PDF");
          }
          const tempTabId = tempTab.id;
          try {
            const lease = await cdp.acquire(tempTabId);
            try {
              signal.throwIfAborted();
              const frameTree = (await lease.send("Page.getFrameTree")) as {
                frameTree?: { frame?: { id?: string } };
              };
              const frameId = frameTree?.frameTree?.frame?.id;
              if (!frameId) {
                throw domainError("INTERNAL", "无法获取临时渲染帧以生成 PDF");
              }
              await lease.send("Page.setDocumentContent", { frameId, html });
              signal.throwIfAborted();
              await new Promise<void>((resolve, reject) => {
                const onAbort = () => {
                  clearTimeout(timer);
                  reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
                };
                const timer = setTimeout(() => {
                  signal.removeEventListener("abort", onAbort);
                  resolve();
                }, 180);
                signal.addEventListener("abort", onAbort, { once: true });
              });
              const printed = (await lease.send("Page.printToPDF", {
                landscape: options.landscape,
                printBackground: options.printBackground,
                displayHeaderFooter: false,
                preferCSSPageSize: true,
                marginTop: 0.4,
                marginBottom: 0.4,
                marginLeft: 0.4,
                marginRight: 0.4,
              })) as { data?: string };
              if (!printed?.data) {
                throw domainError("INTERNAL", "PDF 渲染未返回数据");
              }
              const binary = atob(printed.data);
              const buffer = new ArrayBuffer(binary.length);
              const bytes = new Uint8Array(buffer);
              for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
              return bytes;
            } finally {
              lease.release();
            }
          } finally {
            await chrome.tabs.remove(tempTabId).catch(() => undefined);
          }
        },
        interpretScreenshot,
        shouldInterpretScreenshot: async (site) =>
          (await modelCapabilities.getVisionSupportFor(
            await loadProviderProfile(undefined, site),
          )) === "unsupported",
        monitor: monitorRuntime,
        requestCompaction: async (runId, mode) => (await workflow).requestCompaction(runId, mode),
        openBackgroundTask: (runId, input, signal) =>
          backgroundTabTasks.dispatch(runId, input, signal),
        switchTab: switchRunToTab,
        isPageModificationEnabled: async () =>
          (await settings.getSnapshot()).capabilities.domToolsEnabled,
        resolveUiToolDefinition: (name, context) => resolveUiToolDefinition(name, context),
        crossTab: crossTabAgent,
      },
    ),
    enhancedControl,
    fileSystem,
    {
      onBeforeExecute: (target, { purpose }) => {
        if (!target.documentId) return;
        return pageCommandSender(target, {
          type: "pointerCue",
          action: purpose,
          effect: "script",
          scriptPhase: "start",
          pulse: false,
          dwell: false,
        }).then(
          () => undefined,
          () => undefined,
        );
      },
      onAfterExecute: (target, { purpose }) => {
        if (!target.documentId) return;
        return pageCommandSender(target, {
          type: "pointerCue",
          action: purpose,
          effect: "script",
          scriptPhase: "end",
          pulse: false,
          dwell: false,
        }).then(
          () => undefined,
          () => undefined,
        );
      },
    },
  );
  const externalPeer = peerAccess(chrome.storage.session);
  externalPeer.tool(pageTools);
  const allBuiltInToolDefinitions = pageTools.definitions();
  const pageExtensions = new DynamicExtensionGateway();
  const alwaysBuiltInToolDefinitions = splitBrowserToolDefinitions(allBuiltInToolDefinitions, {
    domToolsEnabled: false,
    runJsEnabled: false,
    enhancedControlEnabled: false,
    browserControlEnabled: false,
    pageSourceEnabled: false,
  }).always;
  const pageToolRpc = (target: PageTarget) =>
    createRpcClient((request) =>
      chrome.tabs.sendMessage(target.tabId, request, { frameId: target.frameId }),
    );
  const runtimeCustomization = new RuntimeCustomizationService({
    allBuiltInToolDefinitions,
    pageExtensions,
    loadSettings: () => settings.getSnapshot(),
    loadMemories: (site) => runtimeMemories.relevantTo(site),
    loadRawMessages: (excludeConversationId) =>
      runtimeMemories.loadRecentRawMessages({
        maxMessages: 300,
        ...(excludeConversationId ? { excludeConversationId } : {}),
      }),
    loadSkillGuides: (site) => runtimeState.relevantSkillGuides(site),
    loadPageSiteTools: async (origin, target) => [
      ...(await siteToolRegistrations.listPersistentWithContext(origin)),
      ...(await siteToolRegistrations.listSessionToolsWithContext(origin, target.documentId)),
    ],
    setCompanionHostName: (hostName) => companion.setHostName(hostName),
    hasNativeMessagingPermission: () =>
      chrome.permissions.contains({ permissions: ["nativeMessaging"] }),
    loadCompanionTools: (reservedNames) => loadCompanionTools(companion, reservedNames),
    loadServerTools: (serverSettings, reservedNames) =>
      loadServerTools(server, serverSettings, reservedNames, async (tabId, dataUrl) => {
        await chrome.tabs.sendMessage(tabId, { type: "duoflow.server-tts", dataUrl });
      }),
    listPageTools: (target) =>
      pageToolRpc(target).call("page.tools.list", { documentId: target.documentId }),
    executePageTool: (target, input) => pageToolRpc(target).call("page.tools.execute", input),
    cancelPageTool: (target, input) => pageToolRpc(target).call("page.tools.cancel", input),
  });
  const loadRuntimeCustomization = (
    site: string,
    target?: PageTarget,
    options?: { estimateOnly?: boolean; query?: string; conversationId?: string },
  ) => runtimeCustomization.load(site, target, options);
  const grants = new GrantService();
  const isMainApprovalConversation = async (id: string): Promise<boolean> => {
    const conversation = await database.conversations.get(ConversationIdSchema.parse(id));
    return Boolean(
      conversation &&
        conversation.ephemeralTask !== true &&
        !(await database.researchAnchors.where("conversationId").equals(id).count()),
    );
  };
  const isCurrentApprovalView = async (view: ConversationApprovalView): Promise<boolean> => {
    try {
      if (view.extensionPage !== true && view.tabId !== undefined) {
        const frame = await chrome.webNavigation.getFrame({ tabId: view.tabId, frameId: 0 });
        return frame?.documentId === view.uiDocumentId;
      }
      const contexts = await chrome.runtime.getContexts({ documentIds: [view.uiDocumentId] });
      return contexts.some((context) => context.documentId === view.uiDocumentId);
    } catch {
      return false;
    }
  };
  const conversationApprovals = new ConversationManagerApproval(
    chrome.storage.session,
    async (context) => {
      const target = context.target;
      if (
        !context.conversationId ||
        !target?.documentId ||
        !target.chromeDocumentId ||
        !(await isMainApprovalConversation(context.conversationId))
      )
        return false;
      try {
        const registered = documents.get(target.tabId, 0);
        const frame = await chrome.webNavigation.getFrame({ tabId: target.tabId, frameId: 0 });
        return (
          registered?.documentId === target.documentId &&
          registered.chromeDocumentId === target.chromeDocumentId &&
          frame?.documentId === target.chromeDocumentId &&
          new URL(frame.url).origin === new URL(context.site).origin
        );
      } catch {
        return false;
      }
    },
    isCurrentApprovalView,
    async (consent) => {
      const [call, run] = await Promise.all([
        database.toolCalls.get(consent.consentToolCallId),
        database.runs.get(consent.consentRunId),
      ]);
      if (
        !call ||
        !run ||
        call.runId !== consent.consentRunId ||
        call.approvalGrantId !== consent.consentGrantId ||
        call.name !== consent.tool ||
        call.definitionDigest !== consent.definitionDigest ||
        !["dispatched", "committed", "failed", "uncertain"].includes(call.status) ||
        run.conversationId !== consent.conversationId ||
        (run.source ?? "user") !== "user" ||
        run.target?.documentId !== consent.documentId ||
        run.target.chromeDocumentId !== consent.chromeDocumentId ||
        !run.target.url
      )
        return false;
      try {
        return new URL(run.target.url).origin === consent.origin;
      } catch {
        return false;
      }
    },
  );
  const issueExactToolGrant = async (
    call: import("@duoflow/contracts").ToolCall,
    context: DispatchContext,
  ) => {
    context.signal?.throwIfAborted();
    const executionCall = await toolCallProtection.restore(call);
    context.signal?.throwIfAborted();
    const grant = await grants.issue({
      runId: call.runId,
      sitePattern: approvalSitePattern(context.site),
      capabilities: [call.name],
      definitionDigest: call.definitionDigest,
      toolCallId: call.id,
      requestDigest: await canonicalSha256Digest({
        arguments: executionCall.arguments,
        approvalContext: executionCall.approvalContext ?? null,
      }),
      ttlMs: 10 * 60 * 1_000,
      replayAllowed: false,
    });
    context.signal?.throwIfAborted();
    return ToolCallSchema.parse({
      ...call,
      status: "approved",
      approvalGrantId: grant.id,
      updatedAt: Date.now(),
    });
  };
  toolDispatcher = new ToolDispatcher(
    pageTools,
    grants,
    async (name, context) => {
      const runtime = await loadRuntimeCustomization(context.site, context.target);
      const custom = runtime.tools.find(({ definition }) => definition.name === name);
      if (custom) {
        return {
          definition: custom.definition,
          validateInput: (call) =>
            validateToolArguments(call.arguments, custom.definition.parameters),
          execute: async (call, executionContext) => {
            if (!executionContext.target) {
              throw domainError("STALE_TARGET", "The target page is not bound");
            }
            return executeCustomTool(
              enhancedControl,
              custom,
              call.arguments,
              {
                runId: call.runId,
                site: executionContext.site,
                target: {
                  tabId: executionContext.target.tabId,
                  frameId: executionContext.target.frameId,
                  ...(executionContext.target.documentId === undefined
                    ? {}
                    : { documentId: executionContext.target.documentId }),
                  ...(executionContext.target.chromeDocumentId === undefined
                    ? {}
                    : { chromeDocumentId: executionContext.target.chromeDocumentId }),
                },
                ...(executionContext.conversationId
                  ? { conversationId: executionContext.conversationId }
                  : {}),
                approvalGranted: executionContext.approvalGranted === true,
                ...(executionContext.signal === undefined
                  ? {}
                  : { signal: executionContext.signal }),
                ...(executionContext.registerAbortConfirmation === undefined
                  ? {}
                  : { registerAbortConfirmation: executionContext.registerAbortConfirmation }),
              },
              privilegedCustomToolFetch,
            );
          },
        };
      }
      return [...runtime.pageTools, ...runtime.companionTools, ...runtime.serverTools].find(
        ({ definition }) => definition.name === name,
      );
    },
    async (definition) => {
      const snapshot = await settings.getSnapshot();
      if (browserControlToolNames.has(definition.name)) {
        return snapshot.permissions.browserControl.enabled;
      }
      if (pageSourceToolNames.has(definition.name)) {
        return snapshot.permissions.pageSource.enabled;
      }
      return true;
    },
    createToolResultNormalizer({
      artifacts,
      fileSystem,
      fetch,
      interpretScreenshot,
      shouldInterpretScreenshot: async (site) =>
        (await modelCapabilities.getVisionSupportFor(
          await loadProviderProfile(undefined, site),
        )) === "unsupported",
    }),
    (tabId) => cdp.dismissPendingDialog(tabId, { accept: true }),
  );
  executeStoredScript = createCallableScriptExecutor({
    executor: enhancedControl,
    runtime: lifecycleHookRuntime,
    fetchBroker: privilegedCustomToolFetch,
    blockedTools: LIFECYCLE_HOOK_TOOL_BLOCKLIST,
    readCurrent: (hook, args, context) =>
      hook.type === "callable"
        ? scriptManager.callable({ id: hook.id, expectedRevision: hook.revision, args }, context)
        : scriptManager.lifecycle({ id: hook.id, expectedRevision: hook.revision }, context),
    validateTarget: async (context) => {
      const target = context.target;
      if (!target?.documentId || !target.chromeDocumentId)
        throw domainError("STALE_TARGET", "call_script缺少文档绑定");
      const binding = documents.get(target.tabId, target.frameId);
      const frame = await chrome.webNavigation.getFrame({
        tabId: target.tabId,
        frameId: target.frameId,
      });
      if (
        !binding ||
        binding.documentId !== target.documentId ||
        binding.chromeDocumentId !== target.chromeDocumentId ||
        frame?.documentId !== target.chromeDocumentId ||
        frame.url !== context.site ||
        binding.url !== context.site
      )
        throw domainError("STALE_TARGET", "可调用函数目标文档或页面已变化");
      return {
        ...target,
        documentId: target.documentId,
        chromeDocumentId: target.chromeDocumentId,
      };
    },
    cancel: ({ code, world, worldId, tabId, documentId }) =>
      userScriptsApi.execute({
        target: { tabId, documentIds: [documentId] },
        world,
        ...(worldId === undefined ? {} : { worldId }),
        injectImmediately: true,
        js: [{ code }],
      }),
  });
  const readHookForToolCall = async (input: LifecycleHookToolCallRequest) => {
    const snapshot = await settings.getSnapshot();
    if (
      !snapshot.permissions.enhancedControl.enabled ||
      snapshot.permissions.enhancedControl.acknowledgedAt === undefined
    ) {
      throw domainError("PERMISSION_DENIED", "增强页面控制已关闭");
    }
    const binding = documents.get(input.target.tabId, input.target.frameId);
    if (
      !binding ||
      binding.chromeDocumentId !== input.target.documentId ||
      new URL(binding.url).origin !== input.target.origin
    ) {
      throw domainError("STALE_TARGET", "Hook 工具调用目标文档已切换");
    }
    const stored = await chrome.storage.local.get(LIFECYCLE_HOOK_STORAGE_KEY);
    const hooks = stored[LIFECYCLE_HOOK_STORAGE_KEY];
    const rawHook = Array.isArray(hooks)
      ? hooks.find(
          (candidate: unknown) =>
            typeof candidate === "object" &&
            candidate !== null &&
            "id" in candidate &&
            candidate.id === input.hookId,
        )
      : undefined;
    const parsed = LifecycleHookInputSchema.safeParse(rawHook);
    if (
      !parsed.success ||
      parsed.data.enabled !== true ||
      parsed.data.executionWorld !== "USER_SCRIPT" ||
      parsed.data.revision !== input.revision ||
      parsed.data.name !== input.hookName ||
      !parsed.data.allowedToolNames.includes(input.toolName) ||
      (parsed.data.scope !== "global" &&
        (typeof parsed.data.scope === "string"
          ? parsed.data.scope !== input.target.origin
          : parsed.data.scope.type !== "global" &&
            parsed.data.scope.origin !== input.target.origin))
    ) {
      throw domainError("PERMISSION_DENIED", "Hook 工具授权已更新或撤销");
    }
    if (input.signal.aborted) throw domainError("ABORTED", "Hook 工具调用已取消");
    return { hook: parsed.data, binding };
  };
  executeLifecycleHookToolCall = async (input) => {
    await readHookForToolCall(input);
    if (LIFECYCLE_HOOK_TOOL_BLOCKLIST.has(input.toolName)) {
      throw domainError("PERMISSION_DENIED", "该管理工具不能从 Lifecycle Hook 内调用");
    }
    const registered = pageTools.get(input.toolName);
    if (!registered) throw domainError("NOT_FOUND", "Hook 允许的工具当前不可用");

    let toolArguments: Record<string, unknown> | undefined;
    let approved = false;
    try {
      toolArguments = JSON.parse(JSON.stringify(input.arguments)) as Record<string, unknown>;
      const approvalArguments = await summarizeLifecycleHookToolApprovalArguments(input.toolName, {
        ...toolArguments,
        ...(input.fileContent === undefined
          ? {}
          : {
              contentStreamByteLength: input.fileContent.content.byteLength,
              contentStreamSha256: input.fileContent.sha256,
            }),
      });
      approved = await lifecycleHookToolApproval.request({
        hookId: input.hookId,
        hookName: input.hookName,
        toolName: input.toolName,
        toolDescription: registered.definition.description,
        origin: input.target.origin,
        arguments: approvalArguments,
        target: {
          tabId: input.target.tabId,
          frameId: input.target.frameId,
          documentId: input.target.documentId,
        },
        signal: input.signal,
      });
    } catch (error) {
      await lifecycleHookToolAudit.append({
        hookId: input.hookId,
        hookName: input.hookName,
        toolName: input.toolName,
        outcome: "denied",
        detail: safeErrorMessage(error, "invalid_args").slice(0, 120),
      });
      throw domainError("PERMISSION_DENIED", "Hook 工具调用未获批准");
    }
    if (!approved) {
      await lifecycleHookToolAudit.append({
        hookId: input.hookId,
        hookName: input.hookName,
        toolName: input.toolName,
        outcome: "denied",
        detail: input.signal.aborted ? "cancelled" : "user_denied_or_expired",
      });
      throw domainError("PERMISSION_DENIED", "用户拒绝或未及时批准 Hook 工具调用");
    }
    if (toolArguments === undefined) {
      throw domainError("INVALID_MESSAGE", "Hook 工具参数无法序列化");
    }
    const internalFileWrite = input.toolName === "file_system" && toolArguments.action === "write";
    if (input.fileContent !== undefined && !internalFileWrite)
      throw domainError("INVALID_MESSAGE", "FileSystem stream 只能提交为 write 操作");
    const lifecycleFileWrite = internalFileWrite
      ? {
          ...(input.fileContent === undefined ? {} : { contentBytes: input.fileContent.content }),
          ...(toolArguments.contentBase64 === undefined
            ? {}
            : { contentBase64: toolArguments.contentBase64 as string }),
          ...(toolArguments.operationId === undefined
            ? {}
            : { operationId: toolArguments.operationId as string }),
        }
      : undefined;
    if (internalFileWrite) {
      delete toolArguments.contentBase64;
      delete toolArguments.operationId;
    }

    await lifecycleHookToolAudit.append({
      hookId: input.hookId,
      hookName: input.hookName,
      toolName: input.toolName,
      outcome: "approved",
    });
    try {
      const authorized = await readHookForToolCall(input);
      const target = pageTargetFromDocument(authorized.binding);
      const runId = input.parentRunId ? RunIdSchema.parse(input.parentRunId) : createId("run");
      if (input.parentRunId) {
        const owner = await (await workflow).getSnapshot(runId);
        if (
          !owner ||
          owner.run.conversationId !== input.conversationId ||
          owner.run.target?.documentId !== target.documentId ||
          owner.run.status !== "waiting_tool"
        )
          throw domainError("PERMISSION_DENIED", "可调用函数父任务已结束或owner不匹配");
      }
      if (input.parentRunId) {
        const parentCalls = await database.toolCalls.where("runId").equals(runId).toArray();
        const parentCall = parentCalls.find(
          (call) =>
            call.idempotencyKey === input.parentToolCallId &&
            call.status === "dispatched" &&
            (call.name === "call_script" ||
              (call.name === "manage_scripts" && call.arguments.action === "run_now")),
        );
        const lease = input.conversationId
          ? await database.conversationLeases.get(ConversationIdSchema.parse(input.conversationId))
          : undefined;
        if (parentCall?.status !== "dispatched" || !lease || lease.expiresAt <= Date.now())
          throw domainError("PERMISSION_DENIED", "可调用函数父调用或会话租约已过期");
      }
      const activeSession =
        input.conversationId === undefined && input.toolName === "file_system"
          ? await (await workflow).findLatestForTab(input.target.tabId)
          : undefined;
      if (
        input.toolName === "file_system" &&
        activeSession === undefined &&
        input.conversationId === undefined
      ) {
        throw domainError(
          "PERMISSION_DENIED",
          "Lifecycle Hook FileSystem 需要当前标签页的 Agent 会话",
        );
      }
      const callId = createId("tool");
      const now = Date.now();
      const definitionDigest = await toolDefinitionDigest(registered.definition);
      const approvalGrant = await grants.issue({
        runId,
        sitePattern: `${input.target.origin}/*`,
        capabilities: [input.toolName],
        definitionDigest,
        toolCallId: callId,
        ttlMs: 10_000,
        replayAllowed: false,
      });
      const call = ToolCallSchema.parse({
        id: callId,
        runId,
        name: input.toolName,
        arguments: toolArguments,
        capability: registered.definition.capability,
        definitionDigest,
        status: "approved",
        idempotencyKey: `lifecycle-hook:${crypto.randomUUID()}`,
        approvalGrantId: approvalGrant.id,
        createdAt: now,
        updatedAt: now,
      });
      const result = await toolDispatcher.dispatch(call, {
        mode: "guarded",
        site: authorized.binding.url,
        target,
        ...(input.conversationId !== undefined
          ? { conversationId: input.conversationId }
          : activeSession === undefined
            ? {}
            : { conversationId: activeSession.conversation.id }),
        source: "runtime",
        ...(lifecycleFileWrite === undefined ? {} : { lifecycleFileWrite }),
        signal: input.signal,
      });
      if (!result.ok) throw result.error;
      await lifecycleHookToolAudit.append({
        hookId: input.hookId,
        hookName: input.hookName,
        toolName: input.toolName,
        outcome: "succeeded",
      });
      return result;
    } catch (error) {
      const errorShape = DomainErrorSchema.safeParse(error);
      await lifecycleHookToolAudit.append({
        hookId: input.hookId,
        hookName: input.hookName,
        toolName: input.toolName,
        outcome: "failed",
        detail: errorShape.success ? errorShape.data.code : "execution_failed",
      });
      throw error;
    }
  };
  resolveUiToolDefinition = async (name, context) => {
    const runtime = await loadRuntimeCustomization(context.site, context.target);
    const builtIn = pageTools.get(name)?.definition;
    if (
      builtIn &&
      [...alwaysBuiltInToolDefinitions, ...runtime.conditionalBuiltInTools].some(
        (definition) => definition.name === name,
      )
    ) {
      return builtIn;
    }
    return [
      ...runtime.tools,
      ...runtime.pageTools,
      ...runtime.companionTools,
      ...runtime.serverTools,
    ].find(({ definition }) => definition.name === name)?.definition;
  };
  const uiToolRunner = new UiToolRunner({
    getRun: (runId) => supervisor.then((ready) => ready.getRun(runId)),
    resolveDefinition: resolveUiToolDefinition,
    dispatch: (call, context) => toolDispatcher.dispatch(call, context),
    save: (call) => database.toolCalls.put(call),
  });
  const progressPorts = new Map<
    chrome.runtime.Port,
    { id: string; previous?: import("@duoflow/contracts").CanonicalMessage }
  >();
  const manualLivePorts = new Set<chrome.runtime.Port>();
  let latestManualLivePreview: string | undefined;
  const broadcastManualLivePort = (payload: Record<string, unknown>) => {
    for (const port of [...manualLivePorts]) {
      try {
        port.postMessage(payload);
      } catch {
        manualLivePorts.delete(port);
      }
    }
  };
  workflow = Promise.all([supervisor, trajectoryRecorder]).then(
    ([ready, recorder]) =>
      new AgentWorkflow({
        onAssistantProgress(runId, message) {
          remoteControlCoordinator?.forwardAssistantProgress(runId, message);
          for (const [port, stream] of progressPorts) {
            if (stream.id !== runId) continue;
            try {
              port.postMessage({ runId, ...encodeProgress(message, stream.previous) });
              stream.previous = message;
            } catch {
              progressPorts.delete(port);
            }
          }
        },
        readPdf,
        database,
        supervisor: ready,
        autoNameConversations: true,
        resolveFallbackDocumentTarget: (tabId, frameId) => {
          const binding = documents.get(tabId, frameId);
          return binding ? pageTargetFromDocument(binding) : undefined;
        },
        bindUnboundTab: async (runId, tabId, signal) => {
          const switched = await switchRunToTab(runId, { tabId, activate: false }, signal);
          if (!switched.documentId || !switched.url) return undefined;
          return {
            tabId: switched.tabId,
            documentId: switched.documentId,
            url: switched.url,
            title: switched.title,
          };
        },
        recoverDocumentTarget: async (tabId, expectedUrl) => {
          let binding = documents.get(tabId, 0);
          if (binding && (!expectedUrl || binding.url === expectedUrl)) {
            return pageTargetFromDocument(binding);
          }
          const tab = await chrome.tabs.get(tabId).catch(() => undefined);
          const rawUrl = tab?.url || tab?.pendingUrl || expectedUrl || "";
          if (!rawUrl || !/^https?:\/\//iu.test(rawUrl)) return undefined;
          if (!binding && tab?.status === "complete") {
            try {
              const frame = await chrome.webNavigation.getFrame({ tabId, frameId: 0 });
              if (frame?.url && /^https?:\/\//iu.test(frame.url)) {
                await recoverRegisteredDocument({
                  tabId,
                  frameId: 0,
                  ...(frame.documentId === undefined ? {} : { chromeDocumentId: frame.documentId }),
                  url: frame.url,
                });
                binding = documents.get(tabId, 0);
              }
            } catch {
              // Fall through to documents.waitFor below.
            }
          }
          if (
            !binding ||
            (tab?.status === "loading" && expectedUrl && binding.url !== expectedUrl)
          ) {
            const waitController = new AbortController();
            const timer = setTimeout(() => waitController.abort(), 4_000);
            try {
              binding = await documents.waitFor(tabId, 0, waitController.signal);
            } catch {
              binding = documents.get(tabId, 0);
            } finally {
              clearTimeout(timer);
            }
          }
          return binding ? pageTargetFromDocument(binding) : undefined;
        },
        onResearchAnchorsRemoved: (anchors) =>
          clearRemovedResearchAnchors(
            anchors,
            documents.list().map(pageTargetFromDocument),
            pageCommandSender,
          ),
        loadProviderProfile,
        resolveDiscoveredTool: (input, context) => toolDiscovery.resolve(input, context),
        loadAgentSettings: async () => (await settings.getSnapshot()).agent,
        onManualLiveStateChange: (state) => {
          if (
            state.status === "idle" ||
            state.status === "error" ||
            state.screenMode === "paused" ||
            state.screenMode === "unbound"
          ) {
            latestManualLivePreview = undefined;
          }
          broadcastManualLivePort({ type: "live.state", state });
          void chrome.runtime
            .sendMessage({ type: MANUAL_LIVE_STATE_BROADCAST_TYPE, state })
            .catch(() => undefined);
        },
        onManualLiveAudioChunk: (chunk) => {
          broadcastManualLivePort({ type: "live.audio.out", ...chunk });
        },
        onManualLiveAudioInterrupt: () => {
          broadcastManualLivePort({ type: "live.audio.interrupt" });
        },
        onManualLiveFramePreview: (dataUrl) => {
          latestManualLivePreview = dataUrl;
          broadcastManualLivePort({ type: "live.frame.preview", dataUrl: dataUrl ?? null });
        },
        visionStreamBridge: {
          registry: visionPluginRegistry,
          loadSettings: async () => (await settings.getSnapshot()).capabilities.visionStream,
          loadProviderProfiles: async () => (await settings.getSnapshot()).providers.profiles,
          createFrameSource: (runId) =>
            createHostVisionFrameSource(`vision:${runId}`, {
              offscreenCoordinator,
              sendOffscreenMessage: (message) => chrome.runtime.sendMessage(message),
              isDocumentCurrent: (tabId, documentId) =>
                documents.get(tabId, 0)?.documentId === documentId,
              querySensitiveMasks: async (tabId, documentId) => {
                const binding = documents.get(tabId, 0);
                if (!binding || binding.documentId !== documentId) return null;
                const raw = await pageCommandSender(pageTargetFromDocument(binding), {
                  type: "getVisionMasks",
                }).catch(() => null);
                if (
                  !raw ||
                  typeof raw !== "object" ||
                  !("masks" in raw) ||
                  !Array.isArray((raw as { masks?: unknown }).masks)
                ) {
                  return null;
                }
                const record = raw as {
                  viewportWidth?: number;
                  viewportHeight?: number;
                  masks: { x: number; y: number; width: number; height: number }[];
                };
                return {
                  viewportWidth: record.viewportWidth ?? 1280,
                  viewportHeight: record.viewportHeight ?? 720,
                  masks: record.masks,
                };
              },
              queryVisualGrounding: async (tabId, documentId) => {
                const binding = documents.get(tabId, 0);
                if (!binding || binding.documentId !== documentId) return null;
                const raw = await pageCommandSender(pageTargetFromDocument(binding), {
                  type: "getVisualMarks",
                  level: "overview",
                  maxMarks: 12,
                  refresh: "auto",
                }).catch(() => null);
                if (
                  !raw ||
                  typeof raw !== "object" ||
                  !("marks" in raw) ||
                  !Array.isArray((raw as { marks?: unknown }).marks)
                ) {
                  return null;
                }
                return raw as {
                  documentId: string;
                  revision: number;
                  viewportWidth: number;
                  viewportHeight: number;
                  level?: "overview" | "detail";
                  hasCanvas: boolean;
                  hasForegroundModal: boolean;
                  totalForegroundMarks?: number;
                  canvasRects: { x: number; y: number; width: number; height: number }[];
                  regions?: {
                    id: string;
                    label: string;
                    x: number;
                    y: number;
                    width: number;
                    height: number;
                    markCount: number;
                  }[];
                  marks: {
                    idx: number;
                    x: number;
                    y: number;
                    width: number;
                    height: number;
                    category: "close" | "input" | "button" | "link";
                    label?: string;
                  }[];
                };
              },
              captureTabImage: createTabImageCapturerWithCdpFallback({
                getTab: (tabId) => chrome.tabs.get(tabId),
                captureVisibleTab: (windowId, jpegQuality) =>
                  chrome.tabs.captureVisibleTab(windowId, {
                    format: "jpeg",
                    quality: jpegQuality,
                  }),
                cdp,
              }),
              cdp,
              getTabMediaStreamId: async (tabId) => {
                if (typeof chrome.tabCapture?.getMediaStreamId !== "function") return undefined;
                return await new Promise<string | undefined>((resolve) => {
                  try {
                    chrome.tabCapture.getMediaStreamId({ targetTabId: tabId }, (streamId) => {
                      if (chrome.runtime.lastError || !streamId) {
                        resolve(undefined);
                        return;
                      }
                      resolve(streamId);
                    });
                  } catch {
                    resolve(undefined);
                  }
                });
              },
            }),
          loadSnapshotElements: async (target, signal) => {
            const raw = await pageCommandSender(
              target,
              { type: "snapshot", viewportOnly: true },
              signal,
            ).catch(() => null);
            if (!raw || typeof raw !== "object" || !("nodes" in raw) || !Array.isArray(raw.nodes)) {
              return null;
            }
            const nodes = raw.nodes as Array<{
              index: number;
              role?: string;
              name?: string;
              placeholder?: string;
              value?: string;
              disabled?: boolean;
            }>;
            return {
              elements: nodes.map((n) => ({
                idx: n.index,
                role: n.role ?? "generic",
                ...(n.name ? { label: n.name } : {}),
                ...(n.placeholder ? { placeholder: n.placeholder } : {}),
                ...(n.value ? { value: n.value } : {}),
                ...(n.disabled !== undefined ? { enabled: !n.disabled } : {}),
              })),
              viewportWidth: 1280,
              viewportHeight: 720,
            };
          },
        },
        saveDefaultConversationExecutionMode: async (mode) => {
          await settings.updateSnapshotForAgentConfig((current) => ({
            ...current,
            agent: { ...current.agent, defaultConversationExecutionMode: mode },
          }));
        },
        loadRuntimeContext: async (site, target, options) => {
          const runtime = await loadRuntimeCustomization(site, target, options);
          return {
            contextMessages: runtime.contextMessages,
            ...(runtime.transientContextMessages.length > 0
              ? { transientContextMessages: runtime.transientContextMessages }
              : {}),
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
        createProvider: createTrajectoryAwareModelProvider,
        onRunStarted: (snapshot, mode, partialStart) => {
          liveTelemetry.onRunStarted({
            run: snapshot.run,
            messages: snapshot.messages,
          });
          const context = recorder.startRun({
            run: snapshot.run,
            messages: snapshot.messages,
            partialStart: partialStart ?? mode !== "start",
          });
          if (context?.captureMode === "full") void recordingObservers?.start(context.runId);
          return context?.captureMode === "full";
        },
        isTrajectoryRecording: (runId) => recorder.contextForRun(runId)?.captureMode === "full",
        onTrajectoryEvent: (runId, type, data) => {
          recorder.record(runId, type, data);
          liveTelemetry.onTrajectoryEvent(runId, type, data);
        },
        prepareModelMessages: async (messages, context) =>
          prepareModelMessages(
            await multimodalFallback.prepare(messages, {
              profile: context.profile,
              sessionId: context.sessionId,
              signal: context.signal,
              ...(context.estimateOnly ? { estimateOnly: true } : {}),
              ...(context.currentMessageId === undefined
                ? {}
                : { currentMessageId: context.currentMessageId }),
            }),
            {
              profile: context.profile,
              signal: context.signal,
              ...(context.currentMessageId === undefined
                ? {}
                : { currentMessageId: context.currentMessageId }),
              ...(context.reasoningEffort === undefined
                ? {}
                : { reasoningEffort: context.reasoningEffort }),
            },
          ),
        recoverModelInput: async (error, messages, context) =>
          (
            await multimodalFallback.recover(error, messages, {
              profile: context.profile,
              sessionId: context.sessionId,
              signal: context.signal,
              ...(context.currentMessageId === undefined
                ? {}
                : { currentMessageId: context.currentMessageId }),
            })
          )?.messages,
        reflectOnFailure,
        onRunCompleted: async (run, messages, profile) => {
          await distillSuccessProcedure(run, messages, profile).catch(() => undefined);
          void memoryDreamService.run({ manual: false }).catch(() => undefined);
        },
        leaseOwner: `worker:${chrome.runtime.id}`,
        tools: alwaysBuiltInToolDefinitions,
        dispatchTool: async (call, context) => {
          await recordingObservers?.toolStart(call.runId, call.id, context.target);
          try {
            return await toolDispatcher.dispatch(call, context);
          } finally {
            await recordingObservers?.toolEnd(call.runId);
          }
        },
        preflightTool: (call, context) => toolDispatcher.preflight(call, context),
        classifyToolCapability: (call, context) => toolDispatcher.classifyCapability(call, context),
        reconcileTool: async (call, context) => {
          if (!fileSystem) return undefined;
          const reconciled =
            call.name === "file_system"
              ? await reconcileFileSystemCall(fileSystem, call, context)
              : call.name === "create_file"
                ? await reconcileCreatedFileCall(fileSystem, call, context)
                : undefined;
          if (!reconciled) return undefined;
          return {
            ok: true,
            observation: JSON.stringify(reconciled.result),
            outputTrust: "local-file",
          };
        },
        requiresToolApproval: async (call, context) => {
          if (call.name === "call_script") {
            if (
              context.fullAccessEnabled === true &&
              context.mode !== "read_only" &&
              (context.surface ?? "agent") === "agent" &&
              context.source === "user"
            ) {
              return false;
            }
            return { context: await scriptApprovalContext(scriptTools, call, context) };
          }
          const requirement = await toolDispatcher.approvalRequirement(call, context);
          if (requirement) return requirement;
          // Round 4 P0: submit-like clicks / Enter must pause for approval (fail closed).
          const commit = await evaluateCommitActionApproval(pageCommandSender, call, context);
          if (commit) return commit;
          return evaluateCoordinateClickApproval(pageCommandSender, call, context);
        },
        authorizeTool: issueExactToolGrant,
        rememberToolApproval: async (call, context, viewId) => {
          await conversationApprovals.allow(call, context, viewId);
          return () => conversationApprovals.permits(call, context);
        },
        reuseToolApproval: async (call, context) => {
          if (!(await conversationApprovals.permits(call, context))) return;
          context.signal?.throwIfAborted();
          if (!(await context.verifyLease?.())) return;
          const approved = await issueExactToolGrant(call, context);
          if (!(await conversationApprovals.permits(call, context))) return;
          return {
            call: approved,
            verifyApproval: () => conversationApprovals.permits(call, context),
          };
        },
        toolCallProtection,
        onRunTerminal: async (runId, status) => {
          await chrome.storage.session.remove(detachedKey(runId)).catch(() => undefined);
          await recordingObservers?.stop(runId);
          await database.globalState.delete(`tool-discovery:${runId}`);
          const run = await ready.getRun(runId);
          liveTelemetry.onRunTerminal(runId, run?.status ?? status, run?.taskError?.message);
          recorder.endRun(runId, {
            status: run?.status ?? status,
            ...(run?.taskError?.message === undefined ? {} : { reason: run.taskError.message }),
          });
          const toolCalls = await database.toolCalls.where("runId").equals(runId).toArray();
          const serverSettings = (await settings.getSnapshot()).services.server;
          await Promise.all([
            ...toolCalls.flatMap((call) =>
              call.approvalContext?.kind === "server_shell"
                ? [
                    denyServerShellApproval(server, serverSettings, call.approvalContext).catch(
                      () => undefined,
                    ),
                  ]
                : [],
            ),
            enhancedControl.cleanupRun(runId),
            Promise.resolve(privilegedCustomToolFetch.revokeRun(runId)),
            cleanupPageModifications(pageCommandSender, run?.target, runId),
            backgroundTabTasks.cancel(runId, { appendOutcome: false }).catch(() => undefined),
            ...toolCalls.map(({ id }) => toolCallProtection.clear(id)),
          ]);
        },
        onToolApprovalRejected: async (call) => {
          if (call.approvalContext?.kind !== "server_shell") return;
          await denyServerShellApproval(
            server,
            (await settings.getSnapshot()).services.server,
            call.approvalContext,
          ).catch(() => undefined);
        },
        onAutoSteeringDiagnostic: async (diagnostic) => {
          console.warn("[duoflow] Auto Steering diagnostic", diagnostic);
        },
      }),
  );
  void backgroundTabTasks
    .restore()
    .catch((error: unknown) => reportBackgroundFailure("background-tab-restore", error));
  const runtimeScheduler = new RuntimeScheduler({
    repository: runtimeTasks,
    alarms: {
      create: (name, info) => chrome.alarms.create(name, info),
      clear: (name) => chrome.alarms.clear(name),
    },
    owner: `worker:${chrome.runtime.id}`,
    onError: (error, task, phase) => {
      console.warn(`[duoflow] Runtime task ${phase} failed`, {
        taskId: task.id,
        error: error instanceof Error ? error.message : "unknown error",
      });
    },
    execute: async (task, signal) => {
      if (task.monitor) {
        await monitorRuntime.tick(task, signal);
        return { status: "committed" };
      }
      if (task.action.type === "event") {
        const plugin = (await runtimePlugins.list()).find(({ id }) => id === task.pluginId);
        const host =
          plugin?.owner.kind === "page" ? new URL(plugin.owner.origin).hostname : undefined;
        await runtimePlugins.emit(task.action.event, task.action.payload, {
          source: `timer:${task.pluginId}`,
          ...(host === undefined ? {} : { host }),
          ...(plugin?.owner.kind !== "page"
            ? {}
            : {
                tabId: plugin.owner.tabId,
                frameId: plugin.owner.frameId,
                documentId: plugin.owner.documentId,
              }),
          ...(task.conversationId === undefined ? {} : { conversationId: task.conversationId }),
        });
        return { status: "handled" };
      }
      return new AgentTaskExecutor(database, await workflow).execute(task, signal);
    },
  });
  const runtimePlugins = new RuntimePluginManager(database, runtimeScheduler);
  const runtimeStartup = new RuntimeStartupGate(
    () => runtimePlugins.reconcilePersistedPageOwners(),
    () => runtimeScheduler.start(),
    () => chrome.alarms.create(RUNTIME_TASK_ALARM, { delayInMinutes: 1 }),
    (error, stage) => reportBackgroundFailure(`runtime-${stage}`, error),
  );
  for (const type of [
    "agent.run.requested",
    "agent.run.started",
    "agent.run.completed",
    "agent.run.failed",
    "agent.run.cancelled",
    "tool.started",
    "tool.completed",
    "tool.failed",
    "navigation.resume.requested",
    "navigation.resume.completed",
    "navigation.resume.failed",
    "conversation.compact.requested",
    "conversation.compact.completed",
    "conversation.compact.failed",
    "runtime.task.changed",
    "server.task.received",
    "server.task.cancel.requested",
  ] as const) {
    runtimeEvents.subscribe(type, async (event) => {
      await runtimePlugins.emit(type, event.payload, {
        source: event.source,
        ...(event.scope.host === undefined ? {} : { host: event.scope.host }),
        ...(event.scope.conversationId === undefined
          ? {}
          : { conversationId: event.scope.conversationId }),
      });
    });
  }
  void supervisor
    .then((ready) =>
      connectRunLifecycle(ready, runtimeEvents, {
        onError: (error, context) =>
          reportBackgroundFailure(context.stage, error, {
            eventType: context.eventType,
            runId: context.runId,
          }),
      }),
    )
    .catch((error: unknown) => reportBackgroundFailure("runtime-lifecycle-connect", error));
  void runtimeStartup.ensureReady().catch(() => undefined);
  const emitDocumentReady = async (binding: DocumentBinding, source: string) => {
    const agent = await workflow;
    const latest = await agent.findLatestForTab(binding.tabId);
    const conversationId = latest?.conversation.id;
    await runtimePlugins.emit(
      "document.ready",
      {
        documentId: binding.documentId,
        url: binding.url,
        ...(conversationId === undefined ? {} : { conversationId }),
      },
      {
        source,
        host: new URL(binding.url).hostname,
        tabId: binding.tabId,
        frameId: binding.frameId,
        documentId: binding.documentId,
        ...(conversationId === undefined ? {} : { conversationId }),
      },
    );
  };
  const emitHistoryLifecycle = async (
    binding: DocumentBinding,
    url: string,
    navigationId: number,
  ) => {
    if (binding.frameId !== 0) return;
    try {
      await chrome.tabs.sendMessage(
        binding.tabId,
        {
          type: "duoflow.lifecycle.spa-navigation",
          documentId: binding.documentId,
          url,
          navigationId,
        },
        {
          frameId: binding.frameId,
          ...(binding.chromeDocumentId === undefined
            ? {}
            : { documentId: binding.chromeDocumentId }),
        },
      );
    } catch {
      // The content document may be between navigations; its next registration
      // will establish the current lifecycle state.
    }
  };
  const taskOutcomes = new TaskOutcomeService({
    database,
    files: fileSystem,
    readPrompt: async (scope, url) => {
      const snapshot = await settings.getSnapshot();
      if (scope === "global") return snapshot.extensions.systemPrompt;
      const key = settingsSiteKey(url);
      if (!key) throw domainError("STALE_TARGET", "站点Prompt缺少有效站点");
      return snapshot.extensions.sitePrompts[key] ?? "";
    },
    readPage: async (snapshot, signal) => {
      const target = snapshot.run.target;
      if (!target?.chromeDocumentId || !target.documentId)
        throw domainError("STALE_TARGET", "核验页面未绑定");
      const current = await chrome.webNavigation.getFrame({
        tabId: target.tabId,
        frameId: target.frameId,
      });
      if (current?.documentId !== target.chromeDocumentId)
        throw domainError("STALE_TARGET", "核验页面已变化");
      let text = "",
        cursor: string | undefined,
        complete = false;
      for (let page = 0; page < 8; page++) {
        signal.throwIfAborted();
        const reply = await pageCommandSender(target, {
          type: "getPageText",
          scope: "page",
          segment: "paragraph",
          maxChars: 32000,
          ownerConvId: snapshot.conversation.id,
          ...(cursor ? { cursor } : {}),
        });
        const parsed = z
          .object({
            text: z.string().optional(),
            blocks: z.array(z.object({ text: z.string() })).optional(),
            complete: z.boolean(),
            nextCursor: z.string().nullable().optional(),
            snapshotRef: z.string().optional(),
          })
          .passthrough()
          .parse(reply);
        const part = parsed.text ?? parsed.blocks?.map((block) => block.text).join("\n") ?? "";
        text += `${text && part ? "\n\n" : ""}${part}`;
        if (parsed.complete) {
          complete = true;
          break;
        }
        if (!parsed.nextCursor || parsed.nextCursor === cursor) break;
        cursor = parsed.nextCursor;
      }
      const after = await chrome.webNavigation.getFrame({
        tabId: target.tabId,
        frameId: target.frameId,
      });
      if (after?.documentId !== target.chromeDocumentId)
        throw domainError("STALE_TARGET", "核验期间页面已变化");
      return { text, complete, documentId: target.chromeDocumentId };
    },
  });
  const handleAgentMessage = createAgentMessageHandler({
    workflow,
    taskOutcomes,
    documents,
    extensionId: chrome.runtime.id,
    listContextTabs: async () =>
      (await chrome.tabs.query({})).flatMap((tab) =>
        tab.id === undefined || !tab.url || !/^https?:\/\//iu.test(tab.url)
          ? []
          : [{ id: tab.id, title: tab.title?.trim() || new URL(tab.url).host, url: tab.url }],
      ),
    readContextTab: async (tabId) => {
      const before = await chrome.tabs.get(tabId);
      if (!before.url || !/^https?:\/\//iu.test(before.url))
        throw domainError("PERMISSION_DENIED", "仅支持普通网页");
      const beforeFrame = await chrome.webNavigation.getFrame({ tabId, frameId: 0 });
      const [result] = await chrome.scripting.executeScript({
        target: { tabId },
        world: "ISOLATED",
        func: () => {
          const clone = document.body?.cloneNode(true);
          if (!(clone instanceof HTMLElement)) return "";
          clone
            .querySelectorAll(
              "script,style,noscript,[data-duoflow-root],[data-duoflow-modification]",
            )
            .forEach((node) => {
              node.remove();
            });
          return (clone.textContent ?? "").replace(/\s+/gu, " ").trim().slice(0, 12_000);
        },
      });
      const after = await chrome.tabs.get(tabId);
      const afterFrame = await chrome.webNavigation.getFrame({ tabId, frameId: 0 });
      if (
        !after.url ||
        after.url !== before.url ||
        beforeFrame?.documentId !== afterFrame?.documentId
      )
        throw domainError("STALE_TARGET", "关联页面读取期间已导航");
      return {
        title: after.title?.trim() || new URL(after.url).host,
        url: after.url,
        text: result?.result ?? "",
      };
    },
    approvalViewIntent: (view) => conversationApprovals.noteView(view),
    activateApprovalView: async (view) => {
      if (!(await isCurrentApprovalView(view))) throw domainError("STALE_TARGET", "审批界面已关闭");
      if (view.conversationId !== undefined) {
        const conversation = await database.conversations.get(
          ConversationIdSchema.parse(view.conversationId),
        );
        const targetMatches =
          view.extensionPage === true ||
          view.tabId === undefined ||
          Boolean(
            await database.runs
              .filter(
                (run) =>
                  run.conversationId === view.conversationId && run.target?.tabId === view.tabId,
              )
              .first(),
          );
        if (
          !conversation ||
          !targetMatches ||
          !(await isMainApprovalConversation(view.conversationId))
        ) {
          const { conversationId: _id, ...closed } = view;
          await conversationApprovals.activateView(closed);
          throw domainError("PERMISSION_DENIED", "仅主 Agent 对话可使用本会话审批");
        }
      }
      await conversationApprovals.activateView(view);
    },
    getFileSystem: () => fileSystem,
    reflectionLog: new ReflectionLog(database, () => settings.getSnapshot()),
    downloadFile: async ({ filename, mimeType, bytes }) => {
      return persistentDownloads.download(
        new Blob([bytes.slice().buffer as ArrayBuffer], { type: mimeType }),
        filename,
      );
    },
    exportTrajectory: async ({ conversationId, title }) => {
      const [recorder, currentSettings] = await Promise.all([
        trajectoryRecorder,
        settings.getSnapshot(),
      ]);
      const records = (await recorder.list(currentSettings.agent.trajectoryScope)).filter(
        (record) => record.conversationId === conversationId,
      );
      if (records.length === 0) throw domainError("NOT_FOUND", "当前会话没有可导出的执行轨迹");
      if (records.length > 100) {
        throw domainError("INVALID_CONFIGURATION", "本会话轨迹超过 100 条，请从管理列表分批导出");
      }
      const snapshots = await recorder.snapshots(records.map((record) => record.id));
      const blob = await buildTrajectoryZip(snapshots);
      const downloadId = await persistentDownloads.download(blob, trajectoryFilename(title));
      return { downloadId, traceCount: records.length };
    },
    previewLatestRequest: async ({ conversationId }) => {
      const rebuilt = await (await workflow).buildConversationRequestPreview(conversationId);
      const recorded = await (await trajectoryRecorder)
        .latestRequest(conversationId)
        .catch(() => undefined);
      return {
        record: {
          timestamp: new Date().toISOString(),
          source: "rebuilt-on-demand",
          conversationId: rebuilt.conversationId,
          ...(rebuilt.runId ? { runId: rebuilt.runId } : {}),
          requestId: recorded?.record.requestId ?? `rebuilt_${Date.now()}`,
          model: rebuilt.model,
          providerKind: rebuilt.providerKind,
          body: rebuilt.body,
          ...(recorded?.record.response ? { response: recorded.record.response } : {}),
        },
        messageCount: rebuilt.messageCount,
      };
    },
    exportLatestRequest: async ({ conversationId, title }) => {
      const rebuilt = await (await workflow).buildConversationRequestPreview(conversationId);
      const recorder = await trajectoryRecorder;
      const recorded = await recorder.latestRequest(conversationId).catch(() => undefined);
      const recordedResponse =
        recorded?.record.response && typeof recorded.record.response === "object"
          ? (recorded.record.response as Record<string, unknown>)
          : undefined;
      const stem =
        (title || rebuilt.title)
          .replace(/[\\/:*?"<>|\p{Cc}]/gu, "-")
          .trim()
          .slice(0, 80) || "conversation";
      const requestId = `rebuilt_${Date.now()}`;
      const exportPayload = buildExportedLlmRequestPayload({
        conversationId: rebuilt.conversationId,
        ...(rebuilt.runId ? { runId: rebuilt.runId } : {}),
        requestId,
        timestamp: new Date().toISOString(),
        model: rebuilt.model,
        providerKind: rebuilt.providerKind,
        body: rebuilt.body as Record<string, unknown>,
        ...(recorded
          ? {
              recorded: {
                timestamp: recorded.record.timestamp,
                ...(recorded.record.traceId ? { traceId: recorded.record.traceId } : {}),
                requestId: recorded.record.requestId,
                ...(recorded.record.attempt !== undefined
                  ? { attempt: recorded.record.attempt }
                  : {}),
                ...(recorded.record.model ? { model: recorded.record.model } : {}),
                ...(recorded.record.providerKind
                  ? { providerKind: recorded.record.providerKind }
                  : {}),
                ...(recorded.record.body && typeof recorded.record.body === "object"
                  ? { body: recorded.record.body as Record<string, unknown> }
                  : {}),
                ...(recordedResponse ? { response: recordedResponse } : {}),
              },
            }
          : {}),
      });
      const blob = new Blob([JSON.stringify(exportPayload, null, 2)], {
        type: "application/json;charset=utf-8",
      });
      const downloadId = await persistentDownloads.download(blob, `${stem}-llm-request.json`);
      return {
        downloadId,
        messageCount: rebuilt.messageCount,
        requestId,
        hasRecordedExchange: Boolean(recorded),
      };
    },
    recoverDocument: recoverRegisteredDocument,
  });
  void workflow
    .then((ready) => recoverConfiguredRuns(async () => (await settings.getSnapshot()).agent, ready))
    .catch(() => undefined);
  const requirePermission = async (
    name: keyof Awaited<ReturnType<SettingsStore["getSnapshot"]>>["permissions"],
  ): Promise<void> => {
    const snapshot = await settings.getSnapshot();
    const permission = snapshot.permissions[name];
    const remoteAuthorized =
      name !== "remoteControl" ||
      permission.connectionFingerprint ===
        (await remoteControlConnectionFingerprint(snapshot.services.server));
    if (!permission.enabled || !remoteAuthorized) {
      throw domainError("PERMISSION_DENIED", `The ${name} permission is disabled`);
    }
  };
  const detached = detachedTasks({
    storage: chrome.storage.session,
    getRun: async (id) => (await supervisor).getRun(id),
    isLive: async (id) => (await workflow).getManualLiveState().runId === id,
    document: (tabId, frameId) => documents.get(tabId, frameId)?.documentId,
    stop: async (id) => (await workflow).stop(id, { kind: "user", code: "USER_STOPPED" }),
    moveToWindow: async (tabId) => {
      const tab = await chrome.tabs.get(tabId);
      const siblings = await chrome.tabs.query({ windowId: tab.windowId });
      if (tab.pinned || siblings.length < 2)
        throw domainError(
          "INVALID_CONFIGURATION",
          "Keep another tab open and unpin the target before moving it",
        );
      const created = await chrome.windows.create({ tabId, focused: false, type: "normal" });
      if (!created || (await chrome.tabs.get(tabId)).windowId !== created.id)
        throw domainError("STALE_TARGET", "Unable to move the task tab");
    },
  });
  const router = registerPageSourceRoutes(
    registerConversationDraftRoutes(
      registerArtifactRoutes(
        registerResearchRoutes(
          externalPeer
            .register(new RpcRouter())
            .register("system.status", z.object({}).strict(), async () => ({ connected: true }))
            .register("system.background-tabs.detach", detachInput, (input) =>
              detached.detach(input),
            )
            .register("system.background-tabs.list", z.object({}).strict(), async () => {
              const [local, remote, personal] = await Promise.all([
                backgroundTabTasks.listActive(),
                remoteControlCoordinator.listBackgroundTasks(),
                detached.list(),
              ]);
              return [...local, ...remote, ...personal].sort((a, b) => b.createdAt - a.createdAt);
            })
            .register(
              "system.background-tabs.stop",
              z.object({ id: z.string().min(1) }).strict(),
              async (input) => {
                return {
                  stopped: input.id.startsWith("detached:")
                    ? await detached.stop(input.id)
                    : input.id.startsWith("remote:")
                      ? await remoteControlCoordinator.stopBackgroundTask(input.id)
                      : await backgroundTabTasks.cancelById(input.id, { appendOutcome: false }),
                };
              },
            )
            .register(
              "system.models.list",
              z.object({ refresh: z.boolean().optional(), site: z.string().optional() }).strict(),
              async (input) => {
                const snapshot = await settings.getSnapshot();
                const activeProfile = input.site
                  ? findProviderForSite(snapshot, input.site)
                  : findActiveProvider(snapshot);
                return fetchProviderModels(activeProfile, snapshot.providers.profiles, {
                  ...(input.refresh === undefined ? {} : { refresh: input.refresh }),
                });
              },
            )
            .register("system.readiness", z.object({}).strict(), async () => {
              const [status, snapshot] = await Promise.all([
                settings.getPublicStatus(),
                settings.getSnapshot(),
              ]);
              const activeProfile = findActiveProvider(snapshot);
              const availableModels = Array.from(
                new Set(
                  [
                    activeProfile?.model,
                    ...snapshot.providers.profiles.map((profile) => profile.model),
                  ]
                    .map((value) => value?.trim())
                    .filter((value): value is string => Boolean(value)),
                ),
              );
              return {
                providerConfigured: status.providerConfigured,
                ...(activeProfile?.model ? { defaultModel: activeProfile.model } : {}),
                ...(availableModels.length > 0 ? { availableModels } : {}),
                defaultConversationExecutionMode: snapshot.agent.defaultConversationExecutionMode,
                historyDisplayMode: snapshot.agent.historyDisplayMode,
                uiMode: snapshot.agent.uiMode,
                starterTemplates: snapshot.agent.starterTemplates,
                executionMode: snapshot.agent.executionMode,
                miniAnswerExpanded: snapshot.agent.miniAnswerExpanded,
                miniHudOpen: snapshot.agent.miniHudOpen,
                fabEnabled: snapshot.agent.fabEnabled,
                selectionToolbarEnabled: snapshot.agent.selectionToolbarEnabled,
                attachActivePageByDefault: snapshot.agent.attachActivePageByDefault,
                extensionEnabled: snapshot.agent.extensionEnabled,
                holdToExplainEnabled: snapshot.agent.holdToExplainEnabled,
                showUsageStats: snapshot.capabilities.showUsageStats,
                liveVideoEnabled:
                  snapshot.capabilities.visionStream?.duplexModel?.enabled !== false,
                ...(() => {
                  const liveReadiness = checkManualLiveReadiness(
                    normalizeVisionStreamSettings(snapshot.capabilities.visionStream),
                    snapshot.providers.profiles,
                    activeProfile,
                  );
                  return {
                    liveConfigured: liveReadiness.ready,
                    ...(liveReadiness.reason ? { liveReadinessReason: liveReadiness.reason } : {}),
                  };
                })(),
                maxTurns: activeProfile?.maxTurns ?? 2_000,
                contextWindow: activeProfile?.contextWindow ?? 1_000_000,
                compactTimeoutSec: snapshot.agent.compactTimeoutSec,
                shortcuts: snapshot.shortcuts,
                pageLayout: snapshot.pageLayout,
              };
            })
            .register("run.list", z.object({}).strict(), async () => listVisibleRuns())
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
            .register(
              "runtime.monitor.manage",
              z
                .object({
                  id: z.string().min(1),
                  action: z.enum(["pause", "resume", "cancel", "remove"]),
                  expectedRevision: z.number().int().positive(),
                })
                .strict(),
              async (input) => {
                const task = await runtimeTasks.get(input.id);
                if (!task?.monitor) throw domainError("NOT_FOUND", "监控不存在");
                return monitorRuntime.execute(
                  input,
                  { site: task.monitor.url, source: "user", surface: "agent" },
                  `ui:${crypto.randomUUID()}`,
                );
              },
            )
            .register(
              "runtime.a2a.hosted",
              hostingSchema,
              hostedTasks(() => settings.getSnapshot(), chrome.storage.local, chrome.runtime.id),
            )
            .register("runtime.task.relations", z.object({}).strict(), async () =>
              taskRelations(database),
            )
            .register("runtime.task.list", z.object({}).strict(), async () => runtimeTasks.list())
            .register("runtime.plugin.list", z.object({}).strict(), async () =>
              runtimePlugins.list(),
            )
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
            )
            .register(
              "runtime.task.enabled",
              z.object({ id: z.string().min(1), enabled: z.boolean() }).strict(),
              async ({ id, enabled }) => runtimeScheduler.setEnabled(id, enabled),
            ),
          database,
          Date.now,
          (input) =>
            completeResearchRequest(input, {
              loadProfile: (pageUrl) => loadProviderProfile(undefined, pageUrl),
              createProvider: createTrajectoryAwareModelProvider,
              search: researchSearch,
              cache: readingAidCache,
            }),
          runtimeMemories,
          notifyPageAnnotationChange,
        ),
        artifacts,
        persistentDownloads,
      ),
      conversationDrafts,
    ),
    pageSource,
    async (tabId) => {
      const binding = documents.get(tabId, 0);
      if (binding !== undefined) return { documentId: binding.documentId, url: binding.url };
      const tab = await chrome.tabs.get(tabId);
      const url = tab.url ?? "";
      const targetClass = classifyChromeTarget(url);
      return targetClass === "protected" || targetClass === "extension"
        ? { documentId: `protected:${tabId}`, url }
        : undefined;
    },
    () => requirePermission("pageSource"),
  );
  const settingsRouter = registerSettingsRoutes(new RpcRouter(), settings, {
    countConversations: () => database.conversations.count(),
    afterAgentSave: async ({ maxConversations }) => {
      await (await workflow).enforceConversationLimit(maxConversations);
    },
    loadContext: () => loadActiveSettingsContext(chrome.tabs),
    listProviderModels: async (profile) => {
      const snapshot = await settings.getSnapshot();
      return fetchProviderModels(profile, snapshot.providers.profiles, { refresh: true });
    },
    testProvider: (profile) =>
      testProviderConnection(profile, {
        createProvider: createTrajectoryAwareModelProvider,
        now: () => performance.now(),
        timeoutMs: 20_000,
      }),
  });
  registerSharedStoreManagerRoutes(settingsRouter, new SharedStoreService(database));
  const skillCollectionScopeSchema = z
    .object({ scope: z.enum(["global", "site"]), site: z.string().min(1).max(500).optional() })
    .strict();
  settingsRouter
    .register("settings.memories.list", z.object({}).strict(), async () => {
      const rows = await database.memories.orderBy("updatedAt").reverse().toArray();
      return rows.flatMap((row) => {
        const parsed = MemoryEntrySchema.safeParse(row);
        return parsed.success ? [parsed.data] : [];
      });
    })
    .register(
      "settings.memories.update",
      z
        .object({
          id: MemoryIdSchema,
          title: z.string().trim().max(120).optional(),
          content: z.string().trim().min(1).max(50_000).optional(),
          active: z.boolean().optional(),
        })
        .strict(),
      async (input) => {
        const existing = await database.memories.get(input.id);
        if (!existing) throw domainError("NOT_FOUND", "该记忆不存在或已删除");
        const current = MemoryEntrySchema.parse(existing);
        const now = Math.max(Date.now(), current.updatedAt + 1);
        const next = MemoryEntrySchema.parse({
          ...current,
          ...(input.title === undefined
            ? {}
            : input.title
              ? { title: input.title }
              : { title: undefined }),
          ...(input.content === undefined ? {} : { content: input.content }),
          ...(input.active === undefined ? {} : { active: input.active }),
          revision: (current.revision ?? 1) + 1,
          updatedAt: now,
        });
        await database.memories.put(next);
        return next;
      },
    )
    .register(
      "settings.memories.delete",
      z.object({ id: MemoryIdSchema }).strict(),
      async ({ id }) => {
        await runtimeMemories.remove(id);
        return { deleted: true, id };
      },
    )
    .register("settings.memory.dream.status", z.object({}).strict(), () =>
      memoryDreamService.getStatus(),
    )
    .register("settings.memory.dream.run", z.object({}).strict(), async () => {
      const summary = await memoryDreamService.run({ manual: true });
      const status = await memoryDreamService.getStatus();
      return { summary, status };
    })
    .register(
      "settings.memory.feedback",
      z
        .object({
          id: MemoryIdSchema,
          action: z.enum(["upvote", "downvote", "retire", "restore"]),
        })
        .strict(),
      ({ id, action }) => runtimeMemories.applyProceduralFeedback(id, action),
    )
    .register("settings.skills.sites", z.object({}).strict(), () =>
      runtimeState.listSkillGuideSites(),
    )
    .register("settings.skills.load", skillCollectionScopeSchema, ({ scope, site }) =>
      runtimeState.skillGuideCollection(scope, site),
    )
    .register(
      "settings.skills.save",
      skillCollectionScopeSchema
        .extend({
          raw: z.string().max(512 * 1024),
          expectedRevision: z.string().regex(/^sha256:[a-f0-9]{64}$/),
        })
        .strict(),
      (input) =>
        runtimeState.replaceSkillGuideCollection({
          scope: input.scope,
          raw: input.raw,
          expectedRevision: input.expectedRevision,
          ...(input.site === undefined ? {} : { site: input.site }),
        }),
    )
    .register(
      "settings.skills.publish",
      skillCollectionScopeSchema
        .extend({
          name: z.string().min(1).max(80),
        })
        .strict(),
      (input) =>
        runtimeState.publishSkillGuide({
          name: input.name,
          scope: input.scope,
          ...(input.site === undefined ? {} : { site: input.site }),
        }),
    );

  settingsRouter
    .register("settings.lifecycle-hooks.load", z.object({}).strict(), async () => {
      const stored = await chrome.storage.local.get(LIFECYCLE_HOOK_STORAGE_KEY);
      if (!Array.isArray(stored[LIFECYCLE_HOOK_STORAGE_KEY])) return [];
      return normalizeStoredLifecycleHooks(stored[LIFECYCLE_HOOK_STORAGE_KEY]);
    })
    .register("settings.lifecycle-hooks.tools", z.object({}).strict(), () =>
      pageTools
        .definitions()
        .filter(({ name }) => !LIFECYCLE_HOOK_TOOL_BLOCKLIST.has(name))
        .map(({ name, description, capability }) => ({
          name,
          description,
          effect: capability.effect,
          risk: capability.risk,
        }))
        .sort((left, right) => left.name.localeCompare(right.name)),
    )
    .register("settings.lifecycle-hooks.audit", LifecycleHookToolAuditReadSchema, ({ hookId }) =>
      lifecycleHookToolAudit.list(hookId, 50),
    )
    .register(
      "settings.lifecycle-hooks.save",
      LifecycleHookSettingsSaveSchema,
      async ({ hooks, deletedIds }) => {
        const availableToolNames = new Set(
          pageTools
            .definitions()
            .filter(({ name }) => !LIFECYCLE_HOOK_TOOL_BLOCKLIST.has(name))
            .map(({ name }) => name),
        );
        if (
          hooks.some((hook) => hook.allowedToolNames.some((name) => !availableToolNames.has(name)))
        ) {
          throw domainError("INVALID_MESSAGE", "Hook 白名单包含未知或禁止的工具");
        }
        const normalized = await scriptStore.update((current) =>
          normalizeStoredLifecycleHooks(
            mergeVersionedRecords(
              current,
              hooks as unknown as Array<Record<string, unknown>>,
              deletedIds,
            ),
          ),
        );
        return normalized;
      },
    );
  const publicSettingsRoute = createPublicSettingsMessageRoute({
    extensionId: chrome.runtime.id,
    getDocument: (tabId, frameId) => documents.get(tabId, frameId),
    store: {
      getPublicSnapshot: () => settings.getPublicSnapshot(),
      savePublicSettings: (patch) => settings.savePublicSettings(patch),
    },
  });
  const driveRouter = registerDriveRoutes(new RpcRouter(), drive);
  const githubConfigSync = new GitHubConfigSyncService({
    settings,
    database,
    storageArea: chrome.storage.local,
    extensionVersion: DUOFLOW_VERSION,
  });
  const githubSyncRouter = registerGitHubSyncRoutes(new RpcRouter(), githubConfigSync);
  const companionRouter = registerCompanionRoutes(new RpcRouter(), companionBackup, async () => {
    await requirePermission("companion");
    if (!(await chrome.permissions.contains({ permissions: ["nativeMessaging"] }))) {
      throw domainError("PERMISSION_DENIED", "Chrome Native Messaging permission is disabled");
    }
  });
  const serverConfigSync = new ServerConfigSyncService({
    client: server,
    settings,
    database,
    storageArea: chrome.storage.local,
    extensionVersion: DUOFLOW_VERSION,
  });
  const serverRouter = registerServerRoutes(new RpcRouter(), server, settings, serverConfigSync);
  const archiveRouter = registerArchiveRoutes(new RpcRouter(), serverArchive, restoreRecovery);

  void settings.restrictToTrustedContexts().catch(() => undefined);
  void chrome.storage.session
    ?.setAccessLevel?.({ accessLevel: "TRUSTED_CONTEXTS" })
    .catch(() => undefined);
  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== "local") return;
    if (changes[LIFECYCLE_HOOK_STORAGE_KEY] !== undefined) {
      for (const execution of activeLifecycleExecutions.values()) {
        execution.revokeCapabilities();
      }
    }
    if (
      changes[PAGE_AUTOMATION_STORAGE_KEY] !== undefined ||
      changes[LIFECYCLE_HOOK_STORAGE_KEY] !== undefined
    ) {
      void archiveAutoBackup?.schedule().catch(() => undefined);
    }
    if (changes[SETTINGS_STORAGE_KEY] === undefined) return;
    const settingsChange = changes[SETTINGS_STORAGE_KEY];
    const reflectionSnapshot = SettingsSnapshotSchema.safeParse(settingsChange?.newValue);
    if (reflectionSnapshot.success) reflectionSettings = reflectionSnapshot.data;
    const previousLocale = SettingsSnapshotSchema.safeParse(settingsChange?.oldValue).data?.agent
      .uiLocale;
    const nextLocale = reflectionSnapshot.success
      ? reflectionSnapshot.data.agent.uiLocale
      : undefined;
    if (nextLocale !== undefined && nextLocale !== previousLocale) {
      void chrome.tabs
        .query({})
        .then((tabs) =>
          Promise.all(
            tabs.flatMap((tab) =>
              tab.id === undefined
                ? []
                : [
                    chrome.tabs
                      .sendMessage(tab.id, {
                        type: "duoflow.uiLocale.changed",
                        uiLocale: nextLocale,
                      })
                      .catch(() => undefined),
                  ],
            ),
          ),
        )
        .catch(() => undefined);
    }
    const previousTheme = SettingsSnapshotSchema.safeParse(settingsChange?.oldValue).data?.agent
      .uiTheme;
    const nextTheme = reflectionSnapshot.success
      ? reflectionSnapshot.data.agent.uiTheme
      : undefined;
    if (nextTheme !== undefined && nextTheme !== previousTheme) {
      void chrome.runtime
        .sendMessage({ type: "duoflow.uiTheme.changed", uiTheme: nextTheme })
        .catch(() => undefined);
      void chrome.tabs
        .query({})
        .then((tabs) =>
          Promise.all(
            tabs.flatMap((tab) =>
              tab.id === undefined
                ? []
                : [
                    chrome.tabs
                      .sendMessage(tab.id, {
                        type: "duoflow.uiTheme.changed",
                        uiTheme: nextTheme,
                      })
                      .catch(() => undefined),
                  ],
            ),
          ),
        )
        .catch(() => undefined);
    }
    const revocation = pageCapabilityRevocation(settingsChange);
    if (revocation.enhancedControl) {
      void enhancedControl.cleanupAll().catch(() => undefined);
      privilegedCustomToolFetch.revokeAll();
      lifecycleHookRuntime.revokeAll();
      for (const execution of activeLifecycleExecutions.values()) {
        execution.revokeCapabilities();
      }
      void pageSource.revokeJavaScriptOverlays().catch(() => undefined);
      void chrome.tabs
        .query({})
        .then((tabs) =>
          Promise.all(
            tabs.flatMap((tab) =>
              tab.id === undefined
                ? []
                : [
                    chrome.tabs
                      .sendMessage(tab.id, {
                        type: "duoflow.permission.revoked",
                        permission: "enhancedControl",
                      })
                      .catch(() => undefined),
                  ],
            ),
          ),
        )
        .catch(() => undefined);
    }
    if (revocation.pageSource) void pageSource.revoke().catch(() => undefined);
    if (revocation.pageExtensions) {
      void siteToolRegistrations.clearAll().catch(() => undefined);
      pageExtensions.unregisterAll();
      void chrome.tabs
        .query({})
        .then((tabs) =>
          Promise.all(
            tabs.flatMap((tab) =>
              tab.id === undefined
                ? []
                : [
                    chrome.tabs
                      .sendMessage(tab.id, {
                        type: "duoflow.permission.revoked",
                        permission: "pageExtensions",
                      })
                      .catch(() => undefined),
                  ],
            ),
          ),
        )
        .catch(() => undefined);
    }
    if (revocation.runtimePlugins) {
      void runtimePlugins.unregisterPageOwners({}).catch(() => undefined);
    }
    if (companionPermissionRevoked(settingsChange)) {
      void revokeCompanionPermission(companion, chrome.permissions).catch(() => undefined);
    }
    void remoteControlCoordinator.reconcile().catch(() => undefined);
    void reconcileEnhancedPageScript().catch(() => undefined);
    void reconcileRuntimePageScripts().catch(() => undefined);
    void settings
      .getSnapshot()
      .then((snapshot) => driveAutoBackup.reconcile(snapshot.services.drive.autoBackup))
      .catch(() => undefined);
    void settings
      .getSnapshot()
      .then((snapshot) => archiveAutoBackup?.reconcile(snapshot.services.archive.autoBackup))
      .catch(() => undefined);
    void settings
      .getSnapshot()
      .then((snapshot) => {
        void runNotifications
          .setExtensionEnabled(snapshot.agent.extensionEnabled)
          .catch(() => undefined);
        return chrome.tabs.query({}).then((tabs) =>
          Promise.all(
            tabs.flatMap((tab) =>
              tab.id === undefined
                ? []
                : [
                    chrome.tabs
                      .sendMessage(tab.id, {
                        type: "duoflow.settings.changed",
                        extensionEnabled: snapshot.agent.extensionEnabled,
                        fabEnabled: snapshot.agent.fabEnabled,
                        selectionToolbarEnabled: snapshot.agent.selectionToolbarEnabled,
                        agentOperationPointerEnabled:
                          snapshot.capabilities.agentOperationPointerEnabled,
                        agentOperationPointerPace: snapshot.capabilities.agentOperationPointerPace,
                      })
                      .catch(() => undefined),
                  ],
            ),
          ),
        );
      })
      .catch(() => undefined);
  });
  chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === DRIVE_AUTO_BACKUP_ALARM) {
      void driveAutoBackup
        .handleAlarm()
        .catch((error: unknown) => reportBackgroundFailure("drive-auto-backup", error));
    }
    if (alarm.name === ARCHIVE_AUTO_BACKUP_ALARM) {
      void archiveAutoBackup
        ?.handleAlarm()
        .catch((error: unknown) => reportBackgroundFailure("archive-auto-backup", error));
    }
    if (alarm.name === RUNTIME_TASK_ALARM) {
      void runtimeStartup
        .ensureReady()
        .then(() => runtimeScheduler.handleAlarm(alarm.name))
        .catch((error: unknown) => reportBackgroundFailure("runtime-alarm", error));
    }
    if (alarm.name === REMOTE_CONTROL_ALARM) {
      void remoteControlCoordinator.handleAlarm().catch(() => undefined);
    }
    if (alarm.name === BACKGROUND_TAB_TASK_SWEEP_ALARM) {
      void backgroundTabTasks
        .expireStaleTasks()
        .catch((error: unknown) => reportBackgroundFailure("background-tab-task-expiry", error));
    }
    if (alarm.name === MEMORY_DREAM_ALARM) {
      void memoryDreamService.run({ manual: false }).catch(() => undefined);
    }
  });
  const pagePluginRoute = createPagePluginRoute({
    documents,
    loadAccess: async () => {
      const snapshot = await settings.getSnapshot();
      return {
        enhancedControl: snapshot.permissions.enhancedControl.enabled,
        runJs: snapshot.permissions.enhancedControl.enabled,
        pageRuntimePlugins: snapshot.permissions.pageExtensions.enabled,
      };
    },
    findLatestForTab: async (tabId) => {
      const latest = await (await workflow).findLatestForTab(tabId);
      return latest === undefined ? undefined : { conversationId: latest.conversation.id };
    },
    plugins: runtimePlugins,
  });
  const pageSiteToolRoute = createPageSiteToolRoute({
    extensionId: chrome.runtime.id,
    documents,
    settings,
    registrations: siteToolRegistrations,
    approvals: lifecycleHookToolApproval,
    builtInNames: new Set(allBuiltInToolDefinitions.map(({ name }) => name)),
  });
  const captureConsoleRoute = createPageConsoleCaptureRoute({
    extensionId: chrome.runtime.id,
    getDocument: (tabId, frameId) => documents.get(tabId, frameId),
    record: (tabId, entries) => cdp.recordConsoleLogs(tabId, entries),
    replace: (tabId, snapshot) => cdp.replacePageConsoleLogs(tabId, snapshot),
    ready: (tabId) => cdp.markPageConsoleCaptureReady(tabId),
  });
  const captureConsole = async (
    request: Parameters<typeof captureConsoleRoute>[0],
    sender: Parameters<typeof captureConsoleRoute>[1],
  ) => {
    const tabId = sender.tab?.id;
    let authoritativeChromeDocumentId: string | undefined;
    if (tabId === undefined || sender.frameId !== 0 || sender.documentId === undefined) {
      return captureConsoleRoute(request, sender, authoritativeChromeDocumentId);
    }
    try {
      const frame = await chrome.webNavigation.getFrame({ tabId, frameId: 0 });
      authoritativeChromeDocumentId = frame?.documentId;
      if (frame?.documentId !== sender.documentId)
        return captureConsoleRoute(request, sender, authoritativeChromeDocumentId);
      const current = documents.get(tabId, 0);
      if (current?.chromeDocumentId !== sender.documentId) {
        await recoverRegisteredDocument({
          tabId,
          frameId: 0,
          chromeDocumentId: sender.documentId,
          url: frame.url,
        });
        authoritativeChromeDocumentId = (await chrome.webNavigation.getFrame({ tabId, frameId: 0 }))
          ?.documentId;
      }
    } catch {
      authoritativeChromeDocumentId = undefined;
      return captureConsoleRoute(request, sender, authoritativeChromeDocumentId);
    }
    return captureConsoleRoute(request, sender, authoritativeChromeDocumentId);
  };
  const broadcastSkillRecordingState = (
    state: import("../src/features/skill-recording/types").SkillRecordingSession | null,
  ) => {
    const payload = { type: SKILL_RECORDING_BROADCAST_TYPE, state };
    void chrome.runtime.sendMessage(payload).catch(() => undefined);
    const tabIds = state?.trackedTabIds ?? [];
    if (tabIds.length > 0) {
      for (const tabId of tabIds) {
        void chrome.tabs.sendMessage(tabId, payload).catch(() => undefined);
      }
    } else {
      void chrome.tabs
        .query({})
        .then((tabs) => {
          for (const tab of tabs) {
            if (tab.id !== undefined) {
              void chrome.tabs.sendMessage(tab.id, payload).catch(() => undefined);
            }
          }
        })
        .catch(() => undefined);
    }
  };
  const recordingOpfsStore = createOpfsRecordingStore();
  const recordingVideoController = createTabVideoController(offscreenCoordinator);
  let activeRecordingSegmentIndex = 0;
  let lastFallbackCaptureAt = 0;
  let fallbackCaptureTimer: ReturnType<typeof setInterval> | undefined;
  let activeRecordingAnalysis: RecordingAnalysisState | null = null;
  let activeAnalysisAbort: AbortController | null = null;

  const stopFallbackCaptureTimer = () => {
    if (fallbackCaptureTimer !== undefined) {
      clearInterval(fallbackCaptureTimer);
      fallbackCaptureTimer = undefined;
    }
  };

  const captureFallbackFrameForActiveTab = async () => {
    const activeRec = await skillRecordingService.getActiveSession();
    if (
      !activeRec ||
      activeRec.status !== "recording" ||
      activeRec.videoMode !== "fallback_frames"
    ) {
      if (!activeRec || activeRec.status !== "recording") stopFallbackCaptureTimer();
      return;
    }
    if (Date.now() - lastFallbackCaptureAt < 580) return;
    const targetTabId = activeRec.tabId;
    if (targetTabId === undefined) return;
    const tab = await chrome.tabs.get(targetTabId).catch(() => undefined);
    if (!tab?.active || tab.windowId === undefined) return;
    lastFallbackCaptureAt = Date.now();
    const dataUrl = await chrome.tabs
      .captureVisibleTab(tab.windowId, { format: "jpeg", quality: 68 })
      .catch(() => "");
    if (dataUrl) {
      await skillRecordingService.saveFallbackFrame({
        dataUrl,
        timestampMs: Math.max(0, Date.now() - activeRec.startedAt),
      });
    }
  };

  const startFallbackCaptureTimer = () => {
    stopFallbackCaptureTimer();
    fallbackCaptureTimer = setInterval(() => {
      void captureFallbackFrameForActiveTab().catch(() => undefined);
    }, 650);
  };

  const broadcastRecordingAnalysis = (analysis: RecordingAnalysisState | null) => {
    activeRecordingAnalysis = analysis;
    void chrome.runtime
      .sendMessage({
        type: SKILL_RECORDING_ANALYSIS_BROADCAST_TYPE,
        analysis,
      })
      .catch(() => undefined);
  };

  const skillRecordingService = new SkillRecordingBackgroundService({
    opfsStore: recordingOpfsStore,
    onBroadcast: broadcastSkillRecordingState,
    onFinished: (session, synthesisPrompt, mode) => {
      void chrome.runtime
        .sendMessage({
          type: SKILL_RECORDING_FINISH_BROADCAST_TYPE,
          conversationId: session.conversationId,
          state: session,
          synthesisPrompt,
          mode,
        })
        .catch(() => undefined);
    },
    artifactWriter: {
      async saveRecording(session) {
        if (!fileSystem) return undefined;
        const origin = session.origin || "global";
        const workspaceId = `origin:${origin}:conversation:${session.conversationId}`;
        const path = `recordings/${session.id}.json`;
        const saved = await fileSystem.execute(
          {
            action: "write",
            path,
            content: JSON.stringify(session, null, 2),
            contentType: "application/json",
            mode: "create",
          },
          {
            workspaceId,
            ownerConvId: session.conversationId,
            operationId: `skill-recording-v2:${session.id}`,
          },
        );
        const file = (saved as { file?: { path?: string; fileRef?: string; revision?: string } })
          .file;
        if (file?.path && file?.fileRef && file?.revision) {
          return { path: file.path, fileRef: file.fileRef, revision: file.revision };
        }
        return undefined;
      },
      async saveEpisode(session, episode) {
        if (!fileSystem) return undefined;
        const origin = session.origin || "global";
        const workspaceId = `origin:${origin}:conversation:${session.conversationId}`;
        const path = `recordings/${session.id}.episode.json`;
        const saved = await fileSystem.execute(
          {
            action: "write",
            path,
            content: JSON.stringify(episode, null, 2),
            contentType: "application/json",
            mode: "create",
          },
          {
            workspaceId,
            ownerConvId: session.conversationId,
            operationId: `skill-recording-episode:${session.id}`,
          },
        );
        const file = (saved as { file?: { path?: string; fileRef?: string; revision?: string } })
          .file;
        if (file?.path && file?.fileRef && file?.revision) {
          return { path: file.path, fileRef: file.fileRef, revision: file.revision };
        }
        return undefined;
      },
      async saveKeyframe(session, keyframeId, dataUrl) {
        if (!fileSystem) return undefined;
        const origin = session.origin || "global";
        const workspaceId = `origin:${origin}:conversation:${session.conversationId}`;
        const path = `recordings/${session.id}-${keyframeId}.jpg`;
        const saved = await fileSystem.execute(
          {
            action: "write",
            path,
            content: dataUrl,
            contentType: "image/jpeg",
            mode: "create",
          },
          {
            workspaceId,
            ownerConvId: session.conversationId,
            operationId: `skill-recording-kf:${session.id}:${keyframeId}`,
          },
        );
        const file = (saved as { file?: { path?: string; fileRef?: string; revision?: string } })
          .file;
        if (file?.path && file?.fileRef && file?.revision) {
          return { path: file.path, fileRef: file.fileRef, revision: file.revision };
        }
        return undefined;
      },
    },
  });

  const handleBackgroundMessage = createBackgroundMessageHandler({
    extensionId: chrome.runtime.id,
    pagePluginRoute,
    pageSiteToolRoute,
    openSettings: async (_tabId, focus, conversationId, siteScope) => {
      const query = new URLSearchParams();
      if (focus !== undefined) {
        query.set("focus", focus);
      }
      if (focus === "trajectory" && conversationId !== undefined) {
        query.set("conversationId", conversationId);
      }
      if (siteScope) {
        const { siteOrigin } = await loadActiveSettingsContext(chrome.tabs);
        if (siteOrigin) query.set("siteOrigin", siteOrigin);
      }
      const qs = query.toString();
      const url = `${chrome.runtime.getURL("options.html")}${qs ? `?${qs}` : ""}`;
      await chrome.tabs.create({ url, active: true });
    },
    openUrl: (url) => chrome.tabs.create({ url, active: true }),
    captureVisible: (windowId) => chrome.tabs.captureVisibleTab(windowId, { format: "png" }),
    resolveActiveWindowId: async () => {
      const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
      return tab?.windowId;
    },
    isTrusted: isTrustedExtensionPage,
    captureConsole,
    captureNativeHttp: (request, sender) =>
      nativeHttp.route(request, sender, chrome.runtime.id, async () => {
        if (sender.tab?.id === undefined) return undefined;
        return (await chrome.webNavigation.getFrame({ tabId: sender.tab.id, frameId: 0 }))
          ?.documentId;
      }),
    captureRecording: async (request, sender) => {
      if (sender.tab?.id === undefined || !sender.documentId)
        throw domainError("PERMISSION_DENIED", "缺少记录文档绑定");
      const recorder = await trajectoryRecorder;
      const frame = await chrome.webNavigation.getFrame({
        tabId: sender.tab.id,
        frameId: sender.frameId ?? 0,
      });
      const value = (await recordingObservers?.accept(
        request.params,
        sender,
        frame?.documentId,
      )) ?? { accepted: 0 };
      void recorder;
      return { version: 1 as const, id: request.id, ok: true as const, value };
    },
    skillRecording: async (request, sender) => {
      const parsed = SkillRecordingRpcParamsSchema.safeParse(request.params);
      if (!parsed.success) {
        return {
          version: 1 as const,
          id: request.id,
          ok: false as const,
          error: { code: "INVALID_MESSAGE", message: "无效的演示录制请求" },
        };
      }
      const params = parsed.data;
      const trusted = isTrustedExtensionPage(sender, chrome.runtime.id);
      const senderTabId = sender.tab?.id;
      const contentOnlyRestricted =
        !trusted &&
        (params.action === "start" ||
          params.action === "update_step" ||
          params.action === "delete_step" ||
          params.action === "update_goal" ||
          params.action === "learn_demonstration");
      if (contentOnlyRestricted) {
        return {
          version: 1 as const,
          id: request.id,
          ok: false as const,
          error: { code: "PERMISSION_DENIED", message: "该录制操作需要受信任扩展页面权限" },
        };
      }
      let value: unknown;
      if (params.action === "start") {
        // Abort any leftover analysis from a prior run in this conversation.
        if (activeAnalysisAbort) {
          activeAnalysisAbort.abort();
          activeAnalysisAbort = null;
          broadcastRecordingAnalysis(null);
        }
        let tabId = params.tabId ?? senderTabId;
        let pageUrl = params.pageUrl ?? sender.tab?.url;
        const isRecordableUrl = (u?: string) =>
          Boolean(u && (u.startsWith("http://") || u.startsWith("https://")));
        if (tabId === undefined || !isRecordableUrl(pageUrl)) {
          const tabs = await chrome.tabs.query({}).catch(() => []);
          const activeWebTab = tabs.find((t) => t.active && isRecordableUrl(t.url));
          const fallbackWebTab = tabs.find((t) => isRecordableUrl(t.url));
          const chosen = activeWebTab ?? fallbackWebTab;
          if (chosen?.id !== undefined) {
            tabId = chosen.id;
            pageUrl = chosen.url;
          }
        }
        const started = await skillRecordingService.start({
          conversationId: params.conversationId,
          ...(params.goal === undefined ? {} : { goal: params.goal }),
          ...(tabId === undefined ? {} : { tabId }),
          ...(pageUrl === undefined ? {} : { pageUrl }),
        });
        if (started.ok && started.state && tabId !== undefined) {
          activeRecordingSegmentIndex = 0;
          lastFallbackCaptureAt = 0;
          const videoStarted = await recordingVideoController.startSegment({
            recordingId: started.state.id,
            tabId,
            segmentIndex: 0,
            startedAtMs: 0,
            fps: 10,
          });
          if (videoStarted.ok) {
            stopFallbackCaptureTimer();
            await skillRecordingService.setVideoStatus({
              videoActive: true,
              videoMode: "tab_capture",
            });
          } else {
            await skillRecordingService.setVideoStatus({
              videoActive: false,
              videoMode: "fallback_frames",
              ...(videoStarted.error
                ? { warning: `tabCapture fallback: ${videoStarted.error}` }
                : {}),
            });
            // Capture initial fallback frame + start periodic 650ms ticker when tabCapture is unavailable.
            await captureFallbackFrameForActiveTab();
            startFallbackCaptureTimer();
          }
          started.state = (await skillRecordingService.getActiveSession()) ?? started.state;
        }
        value = started;
      } else if (params.action === "pause") {
        stopFallbackCaptureTimer();
        const activeBefore = await skillRecordingService.getActiveSession();
        if (activeBefore) {
          await recordingVideoController.pause(activeBefore.id);
        }
        value = await skillRecordingService.pause(params.conversationId);
      } else if (params.action === "resume") {
        const activeBefore = await skillRecordingService.getActiveSession();
        if (activeBefore) {
          await recordingVideoController.resume(activeBefore.id);
          if (activeBefore.videoMode === "fallback_frames") {
            startFallbackCaptureTimer();
          }
        }
        value = await skillRecordingService.resume(params.conversationId);
      } else if (params.action === "cancel") {
        stopFallbackCaptureTimer();
        const activeBefore = await skillRecordingService.getActiveSession();
        if (activeBefore) {
          await recordingVideoController.cancel(activeBefore.id);
        }
        value = await skillRecordingService.cancel(params.conversationId);
      } else if (params.action === "cancel_analysis") {
        if (
          activeAnalysisAbort &&
          (!params.conversationId ||
            activeRecordingAnalysis?.conversationId === params.conversationId)
        ) {
          activeAnalysisAbort.abort();
          activeAnalysisAbort = null;
          broadcastRecordingAnalysis(null);
        }
        value = { ok: true, analysis: null };
      } else if (params.action === "stop") {
        stopFallbackCaptureTimer();
        const activeBefore = await skillRecordingService.getActiveSession();
        if (activeBefore?.videoActive) {
          const endedAtMs = Math.max(0, Date.now() - activeBefore.startedAt);
          const segment = await recordingVideoController.stopSegment(
            activeBefore.id,
            endedAtMs,
            true,
          );
          if (segment) {
            await skillRecordingService.recordVideoSegment(segment);
          }
        } else if (activeBefore) {
          await recordingVideoController.cancel(activeBefore.id);
        }
        // Stop session immediately (hides floating REC bar), then hand off to isolated Analyzer Sub-Agent.
        const stopped = await skillRecordingService.stop({
          ...(params.conversationId === undefined ? {} : { conversationId: params.conversationId }),
          triggerSynthesis: false,
          ...(params.mode === undefined ? {} : { mode: params.mode }),
          ...(params.refinement === undefined ? {} : { refinement: params.refinement }),
        });
        if (stopped.ok && stopped.state) {
          const finishedSession = stopped.state;
          const finishMode = params.mode ?? stopped.mode ?? "skill";
          const fallbackPrompt = stopped.synthesisPrompt ?? "";
          runtimeState.authorizeSkillSynthesis(
            finishedSession.conversationId,
            finishedSession.origin,
          );

          if (activeAnalysisAbort) {
            activeAnalysisAbort.abort();
          }
          const abortController = new AbortController();
          activeAnalysisAbort = abortController;

          const initialAnalysis: RecordingAnalysisState = {
            recordingId: finishedSession.id,
            conversationId: finishedSession.conversationId,
            mode: finishMode,
            phase: "extracting_frames",
            detail: "正在抽取智能关键帧并准备独立视觉子代理…",
            frameCount: 0,
            zoomRounds: 0,
            hasVideo:
              finishedSession.videoMode === "tab_capture" ||
              finishedSession.videoMode === "fallback_frames",
            startedAt: Date.now(),
            updatedAt: Date.now(),
          };
          broadcastRecordingAnalysis(initialAnalysis);

          void runDemonstrationAnalyzerSubAgent(
            {
              store: recordingOpfsStore,
              frameExtractor: recordingVideoController,
              loadProvider: (site) => loadProviderProfile(undefined, site),
              createProvider: createTrajectoryAwareModelProvider,
              onProgress: (nextState) => {
                if (activeAnalysisAbort === abortController) {
                  broadcastRecordingAnalysis(nextState);
                }
              },
            },
            {
              session: finishedSession,
              mode: finishMode,
              ...(params.refinement ? { refinement: params.refinement } : {}),
              signal: abortController.signal,
            },
          )
            .then((result) => {
              if (activeAnalysisAbort !== abortController) return;
              activeAnalysisAbort = null;
              broadcastRecordingAnalysis(null);
              void chrome.runtime
                .sendMessage({
                  type: SKILL_RECORDING_FINISH_BROADCAST_TYPE,
                  conversationId: finishedSession.conversationId,
                  state: finishedSession,
                  synthesisPrompt: result.synthesisPrompt,
                  mode: finishMode,
                })
                .catch(() => undefined);
            })
            .catch(() => {
              if (activeAnalysisAbort !== abortController) return;
              activeAnalysisAbort = null;
              broadcastRecordingAnalysis(null);
              if (abortController.signal.aborted) return;
              // Graceful fallback to semantic DOM episode prompt when Analyzer Sub-Agent fails.
              if (fallbackPrompt) {
                void chrome.runtime
                  .sendMessage({
                    type: SKILL_RECORDING_FINISH_BROADCAST_TYPE,
                    conversationId: finishedSession.conversationId,
                    state: finishedSession,
                    synthesisPrompt: fallbackPrompt,
                    mode: finishMode,
                  })
                  .catch(() => undefined);
              }
            });

          value = {
            ...stopped,
            // Clear synchronous synthesisPrompt so UI waits for the Sub-Agent blueprint broadcast.
            synthesisPrompt: undefined,
            analysis: initialAnalysis,
          };
        } else {
          value = stopped;
        }
      } else if (params.action === "append_telemetry") {
        value = await skillRecordingService.appendTelemetry({
          ...(senderTabId === undefined ? {} : { tabId: senderTabId }),
          ...(params.pointerEvents ? { pointerEvents: params.pointerEvents } : {}),
          ...(params.domSnapshot ? { domSnapshot: params.domSnapshot } : {}),
        });
        // In fallback_frames mode (when tabCapture is unavailable), capture a throttled JPEG on key actions.
        const currentRec = await skillRecordingService.getActiveSession();
        const hasKeyAction = Boolean(
          params.pointerEvents?.some((ev) =>
            ["click", "dblclick", "right_click", "hover", "drag_end"].includes(ev.kind),
          ),
        );
        if (
          currentRec &&
          currentRec.status === "recording" &&
          currentRec.videoMode === "fallback_frames" &&
          hasKeyAction &&
          Date.now() - lastFallbackCaptureAt >= 650 &&
          sender.tab?.windowId !== undefined
        ) {
          lastFallbackCaptureAt = Date.now();
          const dataUrl = await chrome.tabs
            .captureVisibleTab(sender.tab.windowId, { format: "jpeg", quality: 65 })
            .catch(() => "");
          if (dataUrl) {
            await skillRecordingService.saveFallbackFrame({
              dataUrl,
              timestampMs: Math.max(0, Date.now() - currentRec.startedAt),
            });
          }
        }
      } else if (params.action === "record_page_context") {
        value = await skillRecordingService.recordPageContext({
          ...(senderTabId === undefined ? {} : { tabId: senderTabId }),
          context: params.context,
        });
      } else if (params.action === "capture_keyframe") {
        let dataUrl = "";
        try {
          const windowId = sender.tab?.windowId;
          if (windowId !== undefined) {
            dataUrl = await chrome.tabs.captureVisibleTab(windowId, {
              format: "jpeg",
              quality: 55,
            });
          }
        } catch {
          dataUrl = "";
        }
        if (dataUrl) {
          value = await skillRecordingService.appendKeyframe({
            ...(senderTabId === undefined ? {} : { tabId: senderTabId }),
            reason: params.reason,
            pageUrl: params.pageUrl ?? sender.tab?.url ?? "",
            dataUrl,
          });
        } else {
          value = { ok: true, state: await skillRecordingService.getActiveSession() };
        }
      } else if (params.action === "annotate_step_effect") {
        value = await skillRecordingService.annotateLatestStepEffect({
          ...(senderTabId === undefined ? {} : { tabId: senderTabId }),
          effect: params.effect,
        });
      } else if (params.action === "status") {
        const state = await skillRecordingService.getState({
          ...(params.conversationId === undefined ? {} : { conversationId: params.conversationId }),
          ...(params.tabId !== undefined
            ? { tabId: params.tabId }
            : !trusted && senderTabId !== undefined
              ? { tabId: senderTabId }
              : {}),
        });
        const analysis =
          activeRecordingAnalysis &&
          (!params.conversationId ||
            activeRecordingAnalysis.conversationId === params.conversationId)
            ? activeRecordingAnalysis
            : null;
        value = { ok: true, state, analysis };
      } else if (params.action === "append_step") {
        value = await skillRecordingService.appendStep({
          ...(senderTabId === undefined ? {} : { tabId: senderTabId }),
          step: params.step,
          ...(params.coalesceKey === undefined ? {} : { coalesceKey: params.coalesceKey }),
          ...(params.pageUrl === undefined ? {} : { pageUrl: params.pageUrl }),
        });
      } else if (params.action === "update_step") {
        value = await skillRecordingService.updateStep(params);
      } else if (params.action === "delete_step") {
        value = await skillRecordingService.deleteStep(params);
      } else if (params.action === "update_goal") {
        value = await skillRecordingService.updateGoal(params);
      } else if (params.action === "learn_demonstration") {
        // Hidden passive read-only demonstration learning entrypoint: never auto-records,
        // exposes zero browser execution tools, and returns a structured draft without
        // executing, saving, or publishing.
        const snapshot = await settings.getSnapshot();
        const learned = await learnFromDemonstration(
          {
            frames: params.frames,
            ...(params.goal ? { goal: params.goal } : {}),
            ...(params.pageUrl ? { pageUrl: params.pageUrl } : {}),
          },
          {
            config: normalizeVisionStreamSettings(snapshot.capabilities.visionStream),
            profiles: snapshot.providers.profiles,
          },
        );
        value = {
          ok: true,
          draft: learned.draft,
          framesSent: learned.framesSent,
          model: learned.model,
        };
      }
      return { version: 1 as const, id: request.id, ok: true as const, value };
    },
    publicSettings: publicSettingsRoute,
    conversationVisibility: (conversationIds, sender, targetTabId) => {
      if (sender.documentId === undefined) throw new Error("Missing sender document identity");
      const tabId = targetTabId ?? sender.tab?.id;
      const reported = conversationVisibility.report({
        documentId: sender.documentId,
        conversationIds,
        ...(tabId === undefined ? {} : { tabId }),
      });
      void runNotifications.acknowledgeConversations(conversationIds).catch(() => undefined);
      return reported.then(async () => {
        for (const context of activeTrajectoryRecorder?.activeContexts() ?? [])
          if (context.target?.tabId === tabId && context.captureMode === "full")
            await recordingObservers?.start(context.runId);
      });
    },
    listBadgeAttention: () => runNotifications.listAttentionItems(),
    dismissBadgeAttention: async ({ runId, conversationId, all }) => {
      if (all) return runNotifications.acknowledgeAll();
      if (runId) {
        const parsedRunId = RunIdSchema.safeParse(runId);
        if (parsedRunId.success) return runNotifications.acknowledgeRun(parsedRunId.data);
      }
      if (conversationId) {
        await runNotifications.acknowledgeConversations([conversationId]);
      }
      return runNotifications.listAttentionItems();
    },
    readFavicon: (url, sender) =>
      loadDocumentFavicon(url, sender, async (tabId, documentId) => {
        const result = await chrome.scripting.executeScript({
          target: { tabId, documentIds: [documentId] },
          world: "ISOLATED",
          func: documentFaviconUrls,
        });
        return result[0]?.result ?? [];
      }),
    readiness: async (_request, sender) => {
      const [status, snapshot] = await Promise.all([
        settings.getPublicStatus(),
        settings.getSnapshot(),
      ]);
      const activeProfile = findActiveProvider(snapshot);
      const availableModels = Array.from(
        new Set(
          [activeProfile?.model, ...snapshot.providers.profiles.map((profile) => profile.model)]
            .map((value) => value?.trim())
            .filter((value): value is string => Boolean(value)),
        ),
      );
      let siteOverride: SettingsSnapshot["extensions"]["siteAgentOverrides"][string] | undefined;
      if (sender.tab?.url) {
        try {
          const url = new URL(sender.tab.url);
          if (url.protocol === "http:" || url.protocol === "https:") {
            siteOverride = snapshot.extensions.siteAgentOverrides[url.host];
          }
        } catch {
          siteOverride = undefined;
        }
      }
      return {
        providerConfigured: status.providerConfigured,
        ...(activeProfile?.model ? { defaultModel: activeProfile.model } : {}),
        ...(availableModels.length > 0 ? { availableModels } : {}),
        defaultConversationExecutionMode: snapshot.agent.defaultConversationExecutionMode,
        historyDisplayMode: snapshot.agent.historyDisplayMode,
        runningSendMode: snapshot.agent.runningSendMode,
        uiMode: snapshot.agent.uiMode,
        starterTemplates: snapshot.agent.starterTemplates,
        executionMode: snapshot.agent.executionMode,
        miniAnswerExpanded: snapshot.agent.miniAnswerExpanded,
        miniHudOpen: snapshot.agent.miniHudOpen,
        fabEnabled: snapshot.agent.fabEnabled,
        selectionToolbarEnabled: snapshot.agent.selectionToolbarEnabled,
        attachActivePageByDefault: snapshot.agent.attachActivePageByDefault,
        extensionEnabled: snapshot.agent.extensionEnabled,
        holdToExplainEnabled:
          siteOverride?.holdToExplainEnabled ?? snapshot.agent.holdToExplainEnabled,
        showUsageStats: snapshot.capabilities.showUsageStats,
        liveVideoEnabled: snapshot.capabilities.visionStream?.duplexModel?.enabled !== false,
        ...(() => {
          const liveReadiness = checkManualLiveReadiness(
            normalizeVisionStreamSettings(snapshot.capabilities.visionStream),
            snapshot.providers.profiles,
            activeProfile,
          );
          return {
            liveConfigured: liveReadiness.ready,
            ...(liveReadiness.reason ? { liveReadinessReason: liveReadiness.reason } : {}),
          };
        })(),
        agentOperationPointerPace: snapshot.capabilities.agentOperationPointerPace,
        maxTurns: activeProfile?.maxTurns ?? 2_000,
        contextWindow: activeProfile?.contextWindow ?? 1_000_000,
        compactTimeoutSec: snapshot.agent.compactTimeoutSec,
        shortcuts: snapshot.shortcuts,
        pageLayout: snapshot.pageLayout,
      };
    },
    trustedRoutes: {
      settings: (request) => settingsRouter.dispatch(request),
      drive: (request) => driveRouter.dispatch(request),
      githubSync: (request) => githubSyncRouter.dispatch(request),
      companion: (request) => companionRouter.dispatch(request),
      server: (request) => serverRouter.dispatch(request),
      archive: (request) => archiveRouter.dispatch(request),
      runtime: (request) => router.dispatch(request),
      "remote-control": (request) => router.dispatch(request),
      "page.source": (request) => router.dispatch(request),
    },
    pageAutomation: async (request, sender) => {
      if (sender.tab?.id === undefined || (sender.frameId ?? 0) !== 0) {
        return {
          version: 1 as const,
          id: request.id,
          ok: false as const,
          error: domainError("PERMISSION_DENIED", "页面自动化只能由顶层内容文档访问"),
        };
      }
      const params =
        request.method === "page.automation.load"
          ? PageAutomationLoadSchema.safeParse(request.params)
          : PageAutomationSaveSchema.safeParse(request.params);
      if (!params.success) {
        return {
          version: 1 as const,
          id: request.id,
          ok: false as const,
          error: domainError("PERMISSION_DENIED", "页面自动化文档绑定无效"),
        };
      }
      const binding = documents.get(sender.tab.id, 0);
      if (binding !== undefined && binding.documentId !== params.data.documentId) {
        return {
          version: 1 as const,
          id: request.id,
          ok: false as const,
          error: domainError("STALE_TARGET", "页面自动化文档已切换"),
        };
      }
      if (request.method === "page.automation.load") {
        const stored = await chrome.storage.local.get(PAGE_AUTOMATION_STORAGE_KEY);
        const rules = stored[PAGE_AUTOMATION_STORAGE_KEY];
        return {
          version: 1 as const,
          id: request.id,
          ok: true as const,
          value: Array.isArray(rules) ? rules : [],
        };
      }
      const saveInput = params.data as z.infer<typeof PageAutomationSaveSchema>;
      const rules = mergeVersionedRecords(
        (await chrome.storage.local.get(PAGE_AUTOMATION_STORAGE_KEY))[PAGE_AUTOMATION_STORAGE_KEY],
        saveInput.rules as unknown as Array<Record<string, unknown>>,
        saveInput.deletedIds,
      );
      const encoded = JSON.stringify(rules);
      if (new TextEncoder().encode(encoded).byteLength > 256 * 1024) {
        return {
          version: 1 as const,
          id: request.id,
          ok: false as const,
          error: domainError("INVALID_MESSAGE", "页面自动化规则超过存储限制"),
        };
      }
      await chrome.storage.local.set({ [PAGE_AUTOMATION_STORAGE_KEY]: rules });
      return { version: 1 as const, id: request.id, ok: true as const, value: true };
    },
    lifecycleHooks: async (request, sender) => {
      if (sender.tab?.id === undefined || (sender.frameId ?? 0) !== 0) {
        return {
          version: 1 as const,
          id: request.id,
          ok: false as const,
          error: domainError("PERMISSION_DENIED", "生命周期 Hook 只能由顶层内容文档访问"),
        };
      }
      try {
        await requirePermission("enhancedControl");
      } catch (error) {
        return {
          version: 1 as const,
          id: request.id,
          ok: false as const,
          error: DomainErrorSchema.parse(error),
        };
      }
      const params =
        request.method === "page.lifecycle-hooks.load"
          ? LifecycleHookLoadSchema.safeParse(request.params)
          : request.method === "page.lifecycle-hooks.save"
            ? LifecycleHookSaveSchema.safeParse(request.params)
            : request.method === "page.lifecycle-hooks.execute"
              ? LifecycleHookExecuteSchema.safeParse(request.params)
              : LifecycleHookCancelSchema.safeParse(request.params);
      if (!params.success) {
        return {
          version: 1 as const,
          id: request.id,
          ok: false as const,
          error: domainError("PERMISSION_DENIED", "生命周期 Hook 文档绑定无效"),
        };
      }
      const binding = documents.get(sender.tab.id, 0);
      if (binding !== undefined && binding.documentId !== params.data.documentId) {
        return {
          version: 1 as const,
          id: request.id,
          ok: false as const,
          error: domainError("STALE_TARGET", "生命周期 Hook 文档已切换"),
        };
      }
      if (request.method === "page.lifecycle-hooks.execute") {
        const execute = params.data as z.infer<typeof LifecycleHookExecuteSchema>;
        const stored = await chrome.storage.local.get(LIFECYCLE_HOOK_STORAGE_KEY);
        const rawHook = Array.isArray(stored[LIFECYCLE_HOOK_STORAGE_KEY])
          ? stored[LIFECYCLE_HOOK_STORAGE_KEY].find(
              (candidate: unknown) =>
                typeof candidate === "object" &&
                candidate !== null &&
                "id" in candidate &&
                candidate.id === execute.hookId,
            )
          : undefined;
        const parsedHook = LifecycleHookInputSchema.safeParse(rawHook);
        if (!parsedHook.success || parsedHook.data.revision !== execute.revision) {
          return {
            version: 1 as const,
            id: request.id,
            ok: false as const,
            error: domainError("STALE_TARGET", "生命周期 Hook 已更新或不存在"),
          };
        }
        const hook = parsedHook.data;
        if (hook.type === "callable" || hook.enabled !== true) {
          return {
            version: 1 as const,
            id: request.id,
            ok: false as const,
            error: domainError("PERMISSION_DENIED", "生命周期 Hook 已停用"),
          };
        }
        const target = await chrome.webNavigation.getFrame({ tabId: sender.tab.id, frameId: 0 });
        if (!target?.documentId || target.documentId !== sender.documentId) {
          return {
            version: 1 as const,
            id: request.id,
            ok: false as const,
            error: domainError("STALE_TARGET", "生命周期 Hook 文档已切换"),
          };
        }
        const eventUrl = execute.event.url ?? target.url ?? sender.url;
        let eventOrigin = "";
        let targetOrigin = "";
        try {
          eventOrigin = new URL(eventUrl ?? "").origin;
          targetOrigin = new URL(target.url ?? "").origin;
        } catch {
          eventOrigin = "";
        }
        if (
          !eventOrigin ||
          eventOrigin !== targetOrigin ||
          !["http:", "https:"].includes(new URL(eventUrl ?? "").protocol) ||
          (typeof hook.scope === "object" &&
            hook.scope !== null &&
            hook.scope.type === "origin" &&
            hook.scope.origin !== eventOrigin) ||
          (execute.event.type !== "run_now" && !hook.triggers.includes(execute.event.type))
        ) {
          return {
            version: 1 as const,
            id: request.id,
            ok: false as const,
            error: domainError("PERMISSION_DENIED", "生命周期 Hook 作用域或触发器不匹配"),
          };
        }
        const world = hook.executionWorld;
        let worldId: string | undefined;
        let runtimeGrant: ReturnType<typeof lifecycleHookRuntime.issue> | undefined;
        let fetchGrant: ReturnType<typeof privilegedCustomToolFetch.issue> | undefined;
        if (world === "USER_SCRIPT") {
          const permission = (await settings.getSnapshot()).permissions.enhancedControl;
          if (!permission.enabled || permission.acknowledgedAt === undefined) {
            return {
              version: 1 as const,
              id: request.id,
              ok: false as const,
              error: domainError("PERMISSION_DENIED", "隔离世界 Hook 需要先启用并确认增强页面控制"),
            };
          }
          const configureWorld = userScriptsApi.configureWorld;
          if (configureWorld === undefined) {
            return {
              version: 1 as const,
              id: request.id,
              ok: false as const,
              error: domainError("INVALID_CONFIGURATION", "当前浏览器不支持用户脚本消息通道"),
            };
          }
          worldId = `wa-lifecycle-${crypto.randomUUID()}`;
          const capabilityTarget = {
            tabId: sender.tab.id,
            frameId: 0,
            documentId: sender.documentId,
            origin: eventOrigin,
          };
          const stateSession = await (await workflow).findLatestForTab(sender.tab.id);
          runtimeGrant = lifecycleHookRuntime.issue({
            hookId: hook.id ?? execute.hookId,
            hookName: hook.name,
            revision: hook.revision ?? execute.revision,
            target: capabilityTarget,
            ...(stateSession === undefined
              ? {}
              : { stateConversationId: stateSession.conversation.id }),
            allowedToolNames: hook.allowedToolNames.filter(
              (name) => !LIFECYCLE_HOOK_TOOL_BLOCKLIST.has(name),
            ),
          });
          await runtimeGrant.ready;
          fetchGrant = privilegedCustomToolFetch.issue({
            runId: RunIdSchema.parse(createId("run")),
            target: {
              ...capabilityTarget,
              chromeDocumentId: sender.documentId,
            },
            connectOrigins: hook.connectOrigins,
          });
        }
        const revokeCapabilities = () => {
          runtimeGrant?.revoke();
          fetchGrant?.revoke();
        };
        const code = buildLifecycleHookMainWorldCode(
          hook.source,
          execute.event,
          execute.documentId,
          execute.executionId,
          {
            id: hook.id ?? execute.hookId,
            name: hook.name,
            revision: hook.revision ?? execute.revision,
            scope: hook.scope,
            triggers: hook.triggers,
            timeoutMs: hook.options.timeoutMs,
            allowedToolNames: hook.allowedToolNames.filter(
              (name) => !LIFECYCLE_HOOK_TOOL_BLOCKLIST.has(name),
            ),
          },
          runtimeGrant === undefined || fetchGrant === undefined
            ? undefined
            : { token: runtimeGrant.token, fetchToken: fetchGrant.token },
        );
        activeLifecycleExecutions.set(execute.executionId, {
          tabId: sender.tab.id,
          documentId: execute.documentId,
          ...(sender.documentId === undefined ? {} : { chromeDocumentId: sender.documentId }),
          world,
          ...(worldId === undefined ? {} : { worldId }),
          revokeCapabilities,
        });
        let results: chrome.userScripts.InjectionResult[] = [];
        try {
          if (worldId !== undefined) {
            await userScriptsApi.configureWorld?.({ worldId, messaging: true });
          }
          results = await userScriptsApi.execute({
            target:
              sender.documentId === undefined
                ? { tabId: sender.tab.id, frameIds: [0] }
                : { tabId: sender.tab.id, documentIds: [sender.documentId] },
            world,
            ...(worldId === undefined ? {} : { worldId }),
            injectImmediately: true,
            js: [{ code }],
          });
        } catch (error) {
          return {
            version: 1 as const,
            id: request.id,
            ok: false as const,
            error: domainError("INTERNAL", "生命周期 Hook 执行失败", true, {
              error: String(error instanceof Error ? error.message : error).slice(0, 1000),
            }),
          };
        } finally {
          activeLifecycleExecutions.delete(execute.executionId);
          revokeCapabilities();
          if (worldId !== undefined) {
            await userScriptsApi.resetWorldConfiguration?.(worldId).catch(() => undefined);
          }
        }
        const failure = results.find((result) => result.error !== undefined);
        if (failure?.error !== undefined) {
          return {
            version: 1 as const,
            id: request.id,
            ok: false as const,
            error: domainError("INTERNAL", `生命周期 Hook ${world} 执行失败`, false, {
              error: failure.error,
            }),
          };
        }
        const value =
          results.length === 1 ? results[0]?.result : results.map((result) => result.result);
        if (
          typeof value === "object" &&
          value !== null &&
          "__webAssistLifecycleHookExecution" in value &&
          "ok" in value &&
          value.ok === false
        ) {
          const detail =
            "error" in value && typeof value.error === "object" ? value.error : undefined;
          return {
            version: 1 as const,
            id: request.id,
            ok: false as const,
            error: domainError(
              detail && "code" in detail && detail.code === "aborted" ? "ABORTED" : "INTERNAL",
              detail && "message" in detail ? String(detail.message) : "生命周期 Hook 执行失败",
              false,
              { executionId: execute.executionId },
            ),
          };
        }
        return {
          version: 1 as const,
          id: request.id,
          ok: true as const,
          value,
        };
      }
      if (request.method === "page.lifecycle-hooks.cancel") {
        const cancel = params.data as z.infer<typeof LifecycleHookCancelSchema>;
        const active = activeLifecycleExecutions.get(cancel.executionId);
        if (!active || active.documentId !== cancel.documentId || active.tabId !== sender.tab.id) {
          return {
            version: 1 as const,
            id: request.id,
            ok: true as const,
            value: { cancelled: false },
          };
        }
        active.revokeCapabilities();
        try {
          await userScriptsApi.execute({
            target:
              active.chromeDocumentId === undefined
                ? { tabId: active.tabId, frameIds: [0] }
                : { tabId: active.tabId, documentIds: [active.chromeDocumentId] },
            world: active.world,
            ...(active.worldId === undefined ? {} : { worldId: active.worldId }),
            injectImmediately: true,
            js: [{ code: lifecycleHookCancelMainWorldCode(cancel.executionId) }],
          });
        } catch {
          // The document may have gone away; the execution will then be
          // rejected by Chrome and the caller still receives a terminal result.
        }
        return {
          version: 1 as const,
          id: request.id,
          ok: true as const,
          value: { cancelled: true },
        };
      }
      if (request.method === "page.lifecycle-hooks.load") {
        const stored = await chrome.storage.local.get(LIFECYCLE_HOOK_STORAGE_KEY);
        return {
          version: 1 as const,
          id: request.id,
          ok: true as const,
          value: Array.isArray(stored[LIFECYCLE_HOOK_STORAGE_KEY])
            ? stored[LIFECYCLE_HOOK_STORAGE_KEY]
            : [],
        };
      }
      const saveInput = params.data as z.infer<typeof LifecycleHookSaveSchema>;
      const hooks = await scriptStore.update((current) =>
        mergeVersionedRecords(
          current,
          saveInput.hooks as unknown as Array<Record<string, unknown>>,
          saveInput.deletedIds,
        ),
      );
      if (new TextEncoder().encode(JSON.stringify(hooks)).byteLength > 256 * 1024) {
        return {
          version: 1 as const,
          id: request.id,
          ok: false as const,
          error: domainError("INVALID_MESSAGE", "生命周期 Hook 超过存储限制"),
        };
      }
      return { version: 1 as const, id: request.id, ok: true as const, value: true };
    },
    async registerDocument(request, sender) {
      const registration = DocumentRegistrationSchema.safeParse(request.params);
      if (!registration.success || sender.tab?.id === undefined) {
        return {
          version: 1 as const,
          id: request.id,
          ok: false as const,
          error: domainError("INVALID_MESSAGE", "Invalid document registration"),
        };
      }
      const previousBinding = documents.get(sender.tab.id, sender.frameId ?? 0);
      if (
        previousBinding !== undefined &&
        previousBinding.documentId !== registration.data.documentId
      ) {
        void siteToolRegistrations.clearDocument(previousBinding.documentId).catch(() => undefined);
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
      if (binding.frameId === 0) {
        void remoteControlCoordinator.syncTab(binding.tabId).catch(() => undefined);
      }
      const revokeReplacedOwner =
        previousBinding !== undefined && previousBinding.documentId !== binding.documentId
          ? runtimePlugins.unregisterPageOwners({
              tabId: previousBinding.tabId,
              frameId: previousBinding.frameId,
              documentId: previousBinding.documentId,
            })
          : Promise.resolve(0);
      if (binding.frameId === 0) {
        void settings
          .getSnapshot()
          .then((snapshot) =>
            snapshot.permissions.pageSource.enabled
              ? pageSource.replayOverlays(binding.tabId, binding.documentId, binding.url)
              : undefined,
          )
          .catch(() => undefined);
      }
      void revokeReplacedOwner
        .then(() => emitDocumentReady(binding, "content"))
        .catch(() => undefined);
      const ready = await navigation;
      await revokeReplacedOwner;
      const waitingRuns = await ready.rebindWaitingDocument(binding);
      await ready.rebindActiveDocument(binding);
      const agent = await workflow;
      await recoverDocumentRuns(agent, waitingRuns);
      return {
        version: 1 as const,
        id: request.id,
        ok: true as const,
        value: { registered: true },
      };
    },
    routeAgent(request, sender) {
      if (request.method === "agent.ui.run-tool") {
        const input = UiToolActionSchema.safeParse(request.params);
        if (!input.success || sender.tab?.id === undefined) {
          return Promise.resolve({
            version: 1 as const,
            id: request.id,
            ok: false as const,
            error: domainError("INVALID_MESSAGE", "Invalid UI tool action"),
          });
        }
        return uiToolRunner
          .run({ ...input.data, tabId: sender.tab.id })
          .then((value) => ({ version: 1 as const, id: request.id, ok: true as const, value }))
          .catch((error: unknown) => ({
            version: 1 as const,
            id: request.id,
            ok: false as const,
            error: DomainErrorSchema.safeParse(error).success
              ? DomainErrorSchema.parse(error)
              : domainError("INTERNAL", "UI tool action failed"),
          }));
      }
      return handleAgentMessage(request, sender);
    },
    fallback: (message) => router.dispatch(message),
  });
  const handleFrameOperationPointerMessage = createFrameOperationPointerBroker({
    extensionId: chrome.runtime.id,
    getFrame: async (tabId, frameId) =>
      (await chrome.webNavigation.getFrame({ tabId, frameId })) ?? undefined,
    sendToFrame: (tabId, frameId, message, documentId) =>
      chrome.tabs.sendMessage(tabId, message, { frameId, documentId }),
    randomToken: () => crypto.randomUUID(),
  });
  const sidePanelNotifications = createSidePanelNotificationRouter(chrome.runtime.id);
  chrome.runtime.onMessage.addListener((message: unknown, sender, sendResponse) => {
    if (
      message &&
      typeof message === "object" &&
      "type" in message &&
      message.type === CONTENT_GATE_MESSAGE
    ) {
      void resolveContentGateForSender(sender, chrome.runtime.id, () =>
        settings.getSnapshot(),
      ).then(sendResponse, () => sendResponse({ excluded: true, pageNetworkHookEnabled: false }));
      return true;
    }
    if (
      message &&
      typeof message === "object" &&
      "type" in message &&
      message.type === FORWARD_PAGE_NOTIFICATION
    ) {
      sendResponse(
        sidePanelNotifications.forward(sender, "toast" in message ? message.toast : undefined),
      );
      return false;
    }
    if (
      message &&
      typeof message === "object" &&
      "type" in message &&
      (message.type === FRAME_OPERATION_POINTER_REGISTER ||
        message.type === FRAME_OPERATION_POINTER_ACTION ||
        message.type === FRAME_OPERATION_POINTER_RESOLVE)
    ) {
      void handleFrameOperationPointerMessage(message, sender).then(sendResponse, () =>
        sendResponse(false),
      );
      return true;
    }
    if (
      message &&
      typeof message === "object" &&
      "type" in message &&
      typeof message.type === "string" &&
      message.type.startsWith("wa.active-run.")
    ) {
      if (sender.id !== chrome.runtime.id || (sender.frameId ?? 0) !== 0) return;
      if (message.type === "wa.active-run.tab") {
        sendResponse(sender.tab?.id);
        return false;
      }
      const value = message as { type: string; tabId?: number; runId?: unknown };
      const tabId = value.tabId;
      if (
        !Number.isInteger(tabId) ||
        tabId === undefined ||
        tabId < 0 ||
        (sender.tab && sender.tab.id !== tabId)
      ) {
        return;
      }
      if (value.type === "wa.active-run.get") {
        void getActiveRun(tabId).then(sendResponse);
        return true;
      }
      if (value.type === "wa.active-run.set") {
        if (value.runId !== undefined && typeof value.runId !== "string") return;
        void setActiveRun(tabId, value.runId as string | undefined).then(() => sendResponse(true));
        return true;
      }
      if (value.type === "wa.active-run.changed") {
        void chrome.tabs.sendMessage(tabId, message, { frameId: 0 }).catch(() => undefined);
        sendResponse(true);
        return false;
      }
      return;
    }

    if (
      message &&
      typeof message === "object" &&
      "type" in message &&
      message.type === OPEN_SIDE_PANEL_MESSAGE
    ) {
      if (
        sender.id !== chrome.runtime.id ||
        sender.tab?.id === undefined ||
        (sender.frameId ?? 0) !== 0
      ) {
        sendResponse({ ok: false, error: "仅支持从当前网页主文档打开侧边栏" });
        return false;
      }
      const parsedOpen = OpenSidePanelRequestSchema.safeParse(message);
      if (!parsedOpen.success) {
        sendResponse({ ok: false, error: "侧边栏打开请求参数无效" });
        return false;
      }
      // Keep sidePanel.open() strictly synchronous before any await so Chrome preserves
      // the caller's transient user gesture; persist any intent in parallel.
      const openPromise = chrome.sidePanel.open({ tabId: sender.tab.id });
      const intentPromise = parsedOpen.data.intent
        ? chromeSidePanelIntentSource.write(parsedOpen.data.intent).catch(() => undefined)
        : Promise.resolve();
      void openPromise.then(
        () =>
          void intentPromise.finally(() => {
            sendResponse({ ok: true });
          }),
        (cause: unknown) =>
          void intentPromise.finally(() => {
            sendResponse({
              ok: false,
              error: cause instanceof Error ? cause.message : "无法自动展开侧边栏",
            });
          }),
      );
      return true;
    }

    const result = handleBackgroundMessage(message, sender);
    if (result instanceof Promise) {
      result.then(sendResponse, (error) => sendResponse({ ok: false, error }));
      return true;
    }
  });
  installConsoleHistoryLifecycle(chrome, cdp);
  const handleHistoryDocument = (
    details: chrome.webNavigation.WebNavigationTransitionCallbackDetails,
  ) => {
    void navigation
      .then(async (ready) => {
        const result = await ready.rebindHistoryDocument(
          {
            tabId: details.tabId,
            frameId: details.frameId,
            ...(details.documentId === undefined ? {} : { chromeDocumentId: details.documentId }),
            url: details.url,
            registeredAt: details.timeStamp,
          },
          async () => {
            const frame = await chrome.webNavigation.getFrame({
              tabId: details.tabId,
              frameId: details.frameId,
            });
            if (
              frame === null ||
              (details.documentId !== undefined && frame.documentId !== details.documentId)
            ) {
              return undefined;
            }
            return recoverRegisteredDocument({
              tabId: details.tabId,
              frameId: details.frameId,
              chromeDocumentId: frame.documentId,
              url: frame.url,
            });
          },
        );
        if (result === undefined) return;
        await recoverDocumentRuns(await workflow, result.waitingRuns);
        await emitHistoryLifecycle(result.binding, details.url, details.timeStamp);
        await emitDocumentReady(result.binding, "web-navigation-history");
      })
      .catch(() => undefined);
  };
  chrome.webNavigation.onHistoryStateUpdated.addListener(handleHistoryDocument);
  chrome.webNavigation.onReferenceFragmentUpdated.addListener(handleHistoryDocument);
  chrome.webNavigation.onCommitted.addListener((details) => {
    if (details.frameId !== 0 || !details.url) return;
    if (details.transitionQualifiers?.includes("forward_back")) {
      void skillRecordingService
        .recordHistoryNav({ tabId: details.tabId, url: details.url, direction: "back" })
        .catch(() => undefined);
    }
  });
  chrome.tabs.onActivated.addListener(({ tabId }) => {
    void chrome.tabs
      .get(tabId)
      .then(async (tab) => {
        const ownExtensionPrefix = chrome.runtime.getURL("");
        const candidateUrl = tab.pendingUrl || tab.url || "";
        const isOwnExtensionPage = candidateUrl.startsWith(ownExtensionPrefix);
        if (!isOwnExtensionPage) {
          void workflow.then((wf) => wf.handleTabActivated(tabId)).catch(() => undefined);
        }
        if (tab.url && /^https?:\/\//iu.test(tab.url)) {
          const recorded = await skillRecordingService.recordTabSwitch({
            tabId,
            url: tab.url,
            ...(tab.title ? { title: tab.title } : {}),
          });
          const latest = await skillRecordingService.getActiveSession();
          if (latest && (latest.status === "recording" || latest.status === "paused")) {
            if (recorded && latest.status === "recording" && latest.videoActive) {
              const nowMs = Math.max(0, Date.now() - latest.startedAt);
              const prevSegment = await recordingVideoController.stopSegment(
                latest.id,
                nowMs,
                false,
              );
              if (prevSegment) {
                await skillRecordingService.recordVideoSegment(prevSegment);
              }
              activeRecordingSegmentIndex += 1;
              const nextSeg = await recordingVideoController.startSegment({
                recordingId: latest.id,
                tabId,
                segmentIndex: activeRecordingSegmentIndex,
                startedAtMs: nowMs,
                fps: 10,
              });
              if (!nextSeg.ok) {
                await skillRecordingService.setVideoStatus({
                  videoActive: false,
                  videoMode: "fallback_frames",
                });
              }
            }
            void chrome.tabs
              .sendMessage(tabId, { type: SKILL_RECORDING_BROADCAST_TYPE, state: latest })
              .catch(() => undefined);
          }
          return recorded;
        }
        return false;
      })
      .catch(() => {
        void workflow.then((wf) => wf.handleTabActivated(tabId)).catch(() => undefined);
      });
  });
  chrome.tabs.onCreated.addListener((tab) => {
    if (tab.id !== undefined && tab.openerTabId !== undefined) {
      void skillRecordingService
        .trackOpenerTab({ tabId: tab.id, openerTabId: tab.openerTabId })
        .catch(() => undefined);
    }
  });
  chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
    if (changeInfo.url) {
      knownTabUrls.set(tabId, changeInfo.url);
      void workflow
        .then((wf) => wf.handleTabNavigated(tabId, changeInfo.url, tab.title, tab.active))
        .catch(() => undefined);
      void skillRecordingService
        .recordNavigation({ tabId, url: changeInfo.url })
        .catch(() => undefined);
    } else if (changeInfo.title && changeInfo.status !== "complete") {
      void workflow
        .then((wf) => wf.handleTabTitleUpdated(tabId, changeInfo.title))
        .catch(() => undefined);
    }
    if (changeInfo.status === "complete") {
      if (tab.url) {
        knownTabUrls.set(tabId, tab.url);
        void workflow
          .then((wf) => wf.handleTabNavigated(tabId, tab.url, tab.title, tab.active))
          .catch(() => undefined);
      }
      void skillRecordingService
        .getState({ tabId })
        .then((state) => {
          if (state && (state.status === "recording" || state.status === "paused")) {
            void chrome.tabs
              .sendMessage(tabId, { type: SKILL_RECORDING_BROADCAST_TYPE, state })
              .catch(() => undefined);
          }
          if (tab.url && state?.status === "recording") {
            void skillRecordingService
              .recordNavigation({ tabId, url: tab.url })
              .catch(() => undefined);
          }
        })
        .catch(() => undefined);
    }
  });
  chrome.tabs.onRemoved.addListener((tabId) => {
    knownTabUrls.delete(tabId);
    const binding = documents.get(tabId, 0);
    remoteControlCoordinator.removeTab(tabId, binding?.chromeDocumentId ?? binding?.documentId);
    documents.removeTab(tabId);
    void siteToolRegistrations.clearTab(tabId).catch(() => undefined);
    pageExtensions.unregisterTab(tabId);
    void pageSource.releaseOverlayTab(tabId).catch(() => undefined);
    void runtimePlugins.unregisterPageOwners({ tabId }).catch(() => undefined);
    void backgroundTabTasks.handleTabClosed(tabId).catch(() => undefined);
    void workflow.then((wf) => wf.handleTabClosed(tabId)).catch(() => undefined);
    for (const listener of tabCloseListeners.get(tabId) ?? []) listener();
    tabCloseListeners.delete(tabId);
  });
  chrome.runtime.onConnect.addListener((port) => {
    if (port.name === ASSISTANT_PROGRESS_PORT) {
      const sender = port.sender;
      if (
        !sender ||
        !isTrustedExtensionPage(sender, chrome.runtime.id) ||
        (sender.frameId ?? 0) !== 0 ||
        new URL(sender.url!).pathname !== "/sidepanel.html"
      ) {
        port.disconnect();
        return;
      }
      port.onMessage.addListener((value: unknown) => {
        if (typeof value === "string" && value.startsWith("run_"))
          progressPorts.set(port, { id: value });
      });
      onPortDisconnect(port, () => progressPorts.delete(port));
      return;
    }
    if (port.name === MANUAL_LIVE_PORT) {
      if (port.sender?.id !== chrome.runtime.id || (port.sender.frameId ?? 0) !== 0) {
        port.disconnect();
        return;
      }
      manualLivePorts.add(port);
      void workflow
        .then((wf) => {
          if (!manualLivePorts.has(port)) return;
          try {
            port.postMessage({ type: "live.state", state: wf.getManualLiveState() });
            if (latestManualLivePreview) {
              port.postMessage({ type: "live.frame.preview", dataUrl: latestManualLivePreview });
            }
          } catch {
            manualLivePorts.delete(port);
          }
        })
        .catch(() => undefined);
      port.onMessage.addListener((message: unknown) => {
        if (!message || typeof message !== "object") return;
        const msg = message as { type?: unknown; enabled?: unknown; dataBase64?: unknown };
        void workflow
          .then((wf) => {
            if (msg.type === "live.mic.state") {
              wf.setManualLiveMicrophone(Boolean(msg.enabled));
            } else if (msg.type === "live.audio.in" && typeof msg.dataBase64 === "string") {
              wf.sendManualLiveAudio(msg.dataBase64);
            } else if (msg.type === "live.audio.end") {
              wf.endManualLiveAudio();
            }
          })
          .catch(() => undefined);
      });
      onPortDisconnect(port, () => {
        manualLivePorts.delete(port);
        if (manualLivePorts.size === 0) {
          void workflow
            .then((wf) => {
              if (wf.getManualLiveState().microphoneEnabled) {
                wf.setManualLiveMicrophone(false);
              }
            })
            .catch(() => undefined);
        }
      });
      return;
    }
    if (port.name === SIDE_PANEL_NOTIFICATION_PORT) {
      sidePanelNotifications.connect(port);
      return;
    }
    if (port.name === TRANSLATION_STREAM_PORT) {
      registerTranslationStream(
        port,
        chrome.runtime.id,
        (input, signal, onContent) =>
          completeResearchRequest(
            input,
            {
              loadProfile: (pageUrl) => loadProviderProfile(undefined, pageUrl),
              createProvider: createTrajectoryAwareModelProvider,
              search: researchSearch,
              cache: readingAidCache,
            },
            signal,
            onContent,
          ),
        safeErrorMessage,
      );
      return;
    }
    if (port.name === LIFECYCLE_HOOK_TOOL_APPROVAL_PORT) {
      lifecycleHookToolApproval.connect(port);
      return;
    }
    if (port.name === LIFECYCLE_HOOK_STORAGE_WATCH_PORT) {
      lifecycleHookRuntime.connectStorageWatch(port);
      return;
    }
    if (port.name !== RUN_SNAPSHOT_PORT) {
      // A port bypasses the per-route sender checks in the onMessage handler, so
      // only extension pages get the raw router bridge.
      if (registerTrustedPort(port, router, chrome.runtime.id) === undefined) port.disconnect();
      return;
    }
    if (port.sender?.id !== chrome.runtime.id || (port.sender.frameId ?? 0) !== 0) {
      port.disconnect();
      return;
    }
    const source: RunSnapshotSource = {
      listRuns: async () => listVisibleRuns(),
      subscribeSnapshots(listener) {
        let active = true;
        let unsubscribe: () => void = () => undefined;
        void supervisor
          .then((ready) => {
            if (!active) return;
            unsubscribe = ready.subscribeSnapshots((run, event) => {
              // Only suppress redundant reads for a panel already receiving live text.
              if (
                event.type === "transcript_updated" &&
                event.payload.streamingCheckpoint === true &&
                port.sender?.documentId &&
                [...progressPorts].some(
                  ([subscriber, { id }]) =>
                    subscriber.sender?.documentId === port.sender?.documentId && id === run.id,
                )
              )
                return;
              listener(run, event.type);
            });
          })
          .catch(() => undefined);
        return () => {
          active = false;
          unsubscribe();
        };
      },
    };
    registerRunSnapshotPort(port, source);
  });
});
