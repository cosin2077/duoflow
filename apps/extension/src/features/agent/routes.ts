import {
  AgentRpcApprovalViewParamsSchema,
  AgentRpcAutoSteeringPromptParamsSchema,
  AgentRpcCompactParamsSchema,
  AgentRpcEmptyParamsSchema,
  AgentRpcMessageActionParamsSchema,
  AgentRpcMessageCollapsedParamsSchema,
  AgentRpcQueueAddParamsSchema,
  AgentRpcQueueItemParamsSchema,
  AgentRpcQueueReorderParamsSchema,
  AgentRpcQueueUpdateParamsSchema,
  AgentRpcReadParamsSchema,
  AgentRpcRenameParamsSchema,
  AgentRpcResolveApprovalParamsSchema,
  AgentRpcResolveRecoveryParamsSchema,
  AgentRpcRestartParamsSchema,
  AgentRpcRunParamsSchema,
  AgentRpcStartParamsSchema,
  AgentRpcSteerParamsSchema,
  type AgentRun,
  type AgentSessionSnapshot,
  AgentTaskTitleEntrySchema,
  type ArtifactId,
  ConversationIdSchema,
  DomainErrorSchema,
  domainError,
  MessageIdSchema,
  type QueuedInstructionIdSchema,
  type RpcRequest,
  RpcRequestSchema,
  type RpcResponse,
  RunIdSchema,
  RunModeSchema,
  type UserInputCommand,
  UserInputCommandSchema,
} from "@duoflow/contracts";
import { z } from "zod";
import { projectHistoryForDisplay } from "../chat/history-display";
import { isPdfViewerUrl } from "../pdf/url";
import { isTrustedExtensionPage } from "../settings/access";
import { pageIdentity } from "../sidepanel/target-identity";
import type { DocumentBinding } from "../supervisor/document-registry";
import type { ApprovalSelection } from "../tools/approval-scope";
import type { ConversationApprovalView } from "../tools/conversation-manager-approval";
import { LatestRequestError } from "../trajectory/recorder";
import type {
  ManualLiveStateSnapshot,
  ManualLiveStopReason,
} from "../vision-stream/manual-live-session";
import {
  conversationFileSystemWorkspaceId,
  type FileRange,
  type FileSystemService,
} from "./file-system";
import { TaskCriteriaSchema, type TaskOutcomeService } from "./task-outcome";
import type { StartAgentInput } from "./workflow";

interface AgentRouteWorkflow {
  respondToUserInput?(
    runId: AgentRun["id"],
    messageId: z.infer<typeof MessageIdSchema>,
    revision: number,
    command: UserInputCommand,
    target: StartAgentInput["target"],
  ): Promise<AgentSessionSnapshot>;
  start(input: StartAgentInput): Promise<AgentSessionSnapshot>;
  continueDraftFromUser?(
    runId: AgentRun["id"],
    prompt: string,
    target: StartAgentInput["target"],
    artifactIds?: StartAgentInput["artifactIds"],
    environment?: StartAgentInput["environment"],
    researchMode?: boolean,
  ): Promise<AgentSessionSnapshot>;
  createDraft(
    target: StartAgentInput["target"],
    conversationId?: import("@duoflow/contracts").ConversationId,
    options?: { reuseEmpty?: boolean },
  ): Promise<AgentSessionSnapshot>;
  continueDraft(
    runId: AgentRun["id"],
    prompt: string,
    target: StartAgentInput["target"],
    artifactIds?: StartAgentInput["artifactIds"],
    environment?: StartAgentInput["environment"],
  ): Promise<AgentSessionSnapshot>;
  listForTab(tabId: number): Promise<AgentSessionSnapshot[]>;
  listConversationSnapshots?(
    tabId?: number,
    options?: { includeMessages?: boolean },
  ): Promise<AgentSessionSnapshot[]>;
  searchConversationHistory?(query: string): Promise<
    Array<{
      runId: AgentRun["id"];
      messageId?: AgentSessionSnapshot["messages"][number]["id"] | undefined;
      snippet: string;
    }>
  >;
  getStatusSummary?(tabId?: number): Promise<{
    activeCount: number;
    approvalCount: number;
    uncertainCount: number;
    attentionRunId?: AgentRun["id"];
    tabActiveCount: number;
    tabStatus?: AgentRun["status"];
  }>;
  listTaskTitles?(): Promise<Array<{ runId: AgentRun["id"]; title?: string }>>;
  renameConversation(runId: AgentRun["id"], title: string): Promise<AgentSessionSnapshot>;
  pinConversation?(runId: AgentRun["id"], pinned: boolean): Promise<AgentSessionSnapshot>;
  setMessageCollapsed(
    runId: AgentRun["id"],
    messageId: string,
    collapsed: boolean,
  ): Promise<AgentSessionSnapshot>;
  dismissNoticeMessage?(runId: AgentRun["id"], messageId: string): Promise<AgentSessionSnapshot>;
  setAutoSteeringPrompt(
    runId: AgentRun["id"],
    prompt: string | undefined,
  ): Promise<AgentSessionSnapshot>;
  getAutoSteeringPrompt(
    runId: AgentRun["id"],
  ): Promise<{ text: string; source: "session" | "global" | "builtin" }>;
  getConversationModel?(
    runId: AgentRun["id"],
  ): Promise<{ model: string; defaultModel: string; source: "session" | "default" }>;
  setConversationPermission?(
    runId: AgentRun["id"],
    mode: import("@duoflow/contracts").RunMode | undefined,
  ): Promise<AgentSessionSnapshot>;
  setConversationModel?(
    runId: AgentRun["id"],
    model: string | undefined,
  ): Promise<AgentSessionSnapshot>;
  setConversationReasoningEffort?(
    runId: AgentRun["id"],
    reasoningEffort: import("@duoflow/contracts").ReasoningEffort | undefined,
  ): Promise<AgentSessionSnapshot>;
  forkConversation(
    runId: AgentRun["id"],
    messageId: string,
    target: StartAgentInput["target"],
  ): Promise<AgentSessionSnapshot>;
  restartConversation(
    runId: AgentRun["id"],
    messageId: string,
    input: { action: "edit"; prompt: string } | { action: "regenerate" },
    target: StartAgentInput["target"],
  ): Promise<AgentSessionSnapshot>;
  deleteConversation(runId: AgentRun["id"]): Promise<void>;
  compact(runId: AgentRun["id"], mode?: "normal" | "super"): Promise<AgentSessionSnapshot>;
  retryConversationSave(runId: AgentRun["id"]): Promise<AgentSessionSnapshot>;
  dismissTaskError(runId: AgentRun["id"]): Promise<AgentSessionSnapshot>;
  getRunHeader?(
    runId: AgentRun["id"],
    canonical?: boolean,
  ): Promise<Pick<AgentSessionSnapshot, "run" | "conversation"> | undefined>;
  getSnapshot(
    runId: AgentRun["id"],
    includeUsageContext?: boolean,
  ): Promise<AgentSessionSnapshot | undefined>;
  getCanonicalSnapshot?(
    runId: AgentRun["id"],
    includeUsageContext?: boolean,
    contextOnly?: boolean,
  ): Promise<AgentSessionSnapshot | undefined>;
  startTrajectoryRecording?(runId: AgentRun["id"]): Promise<boolean>;
  recoveryPending(runId: AgentRun["id"]): Promise<boolean>;
  resolveRecovery(
    runId: AgentRun["id"],
    decision: "resume" | "discard",
  ): Promise<AgentSessionSnapshot>;
  findLatestForTab(tabId: number): Promise<AgentSessionSnapshot | undefined>;
  resumeAutomation(conversationId: z.infer<typeof ConversationIdSchema>): Promise<void>;
  steer(runId: AgentRun["id"], message: string, artifactIds?: readonly ArtifactId[]): void;
  interruptForSteering?(runId: AgentRun["id"]): boolean;
  listQueuedInstructions(runId: AgentRun["id"]): Promise<unknown>;
  enqueueInstruction(
    runId: AgentRun["id"],
    content: string,
    researchMode?: boolean,
    artifactIds?: readonly ArtifactId[],
  ): Promise<unknown>;
  updateQueuedInstruction(
    runId: AgentRun["id"],
    instructionId: z.infer<typeof QueuedInstructionIdSchema>,
    content: string,
    researchMode?: boolean,
  ): Promise<unknown>;
  removeQueuedInstruction(
    runId: AgentRun["id"],
    instructionId: z.infer<typeof QueuedInstructionIdSchema>,
  ): Promise<void>;
  reorderQueuedInstructions(
    runId: AgentRun["id"],
    instructionIds: Array<z.infer<typeof QueuedInstructionIdSchema>>,
  ): Promise<unknown>;
  steerQueuedInstruction(
    runId: AgentRun["id"],
    instructionId: z.infer<typeof QueuedInstructionIdSchema>,
  ): Promise<void>;
  runQueuedInstruction(
    runId: AgentRun["id"],
    target: StartAgentInput["target"],
    options?: { manual?: boolean; allowRetarget?: boolean; unbound?: boolean },
  ): Promise<AgentSessionSnapshot>;
  stop(
    runId: AgentRun["id"],
    request: { kind: "user" | "programmatic"; code: string },
  ): Promise<void>;
  getPendingApproval?(runId: AgentRun["id"]): Promise<unknown>;
  resolveApproval?(
    runId: AgentRun["id"],
    decision: "approve" | "reject",
    selection?: ApprovalSelection,
  ): Promise<void>;
  getManualLiveState?(): ManualLiveStateSnapshot;
  startManualLive?(input: {
    target?: StartAgentInput["target"] | undefined;
    conversationId?: z.infer<typeof ConversationIdSchema> | undefined;
    runId?: AgentRun["id"] | undefined;
    mode?: z.infer<typeof RunModeSchema> | undefined;
    recommendedMode?: "live" | "duplex" | undefined;
  }): Promise<{ live: ManualLiveStateSnapshot; snapshot: AgentSessionSnapshot }>;
  sendManualLiveMessage?(input: {
    text: string;
    conversationId?: z.infer<typeof ConversationIdSchema> | undefined;
    runId?: AgentRun["id"] | undefined;
  }): Promise<{ live: ManualLiveStateSnapshot; snapshot: AgentSessionSnapshot }>;
  stopManualLive?(reason?: ManualLiveStopReason): Promise<ManualLiveStateSnapshot>;
  declineLiveHandoff?(conversationId: z.infer<typeof ConversationIdSchema>): {
    declinedInSession: true;
  };
}

interface AgentRouteDocuments {
  get(tabId: number, frameId?: number): DocumentBinding | undefined;
}

interface AgentMessageSender {
  id?: string | undefined;
  url?: string | undefined;
  documentId?: string | undefined;
  frameId?: number | undefined;
  tab?: { id?: number | undefined; windowId?: number | undefined } | undefined;
}

export interface AgentDocumentRecoveryInput {
  tabId: number;
  frameId: number;
  chromeDocumentId?: string | undefined;
  url?: string | undefined;
}

export interface AgentMessageHandlerOptions {
  workflow: Promise<AgentRouteWorkflow>;
  documents: AgentRouteDocuments;
  extensionId: string;
  listContextTabs?: () => Promise<Array<{ id: number; title: string; url: string }>>;
  readContextTab?: (tabId: number) => Promise<{ title: string; url: string; text: string }>;
  activateApprovalView?(view: ConversationApprovalView): Promise<void>;
  approvalViewIntent?(view: ConversationApprovalView): Promise<void>;
  getFileSystem?: () => FileSystemService | undefined;
  reflectionLog?: import("./reflection-log").ReflectionLog;
  taskOutcomes?: Pick<TaskOutcomeService, "get" | "configure" | "evaluate">;
  /**
   * Streams a file through the browser download manager. Keeping this behind
   * the route dependency avoids sending large file contents through
   * chrome.runtime messaging; tests and older hosts may omit it and receive a
   * base64 fallback instead.
   */
  downloadFile?: (input: {
    filename: string;
    mimeType: string;
    bytes: Uint8Array;
  }) => Promise<number>;
  exportTrajectory?: (input: {
    conversationId: string;
    title: string;
  }) => Promise<{ downloadId: number; traceCount: number }>;
  previewLatestRequest?: (input: {
    conversationId: string;
  }) => Promise<{ record: unknown; messageCount: number }>;
  exportLatestRequest?: (input: { conversationId: string; title: string }) => Promise<{
    downloadId: number;
    messageCount: number;
    requestId: string;
    hasRecordedExchange?: boolean;
  }>;
  recoverDocument?:
    | ((input: AgentDocumentRecoveryInput) => Promise<DocumentBinding | undefined>)
    | undefined;
  /** Overrides the side panel retarget tab lookup; defaults to chrome.tabs.get. */
  resolveTargetTab?: (tabId: number) => Promise<{ url?: string | undefined } | undefined>;
}

const EmptySchema = AgentRpcEmptyParamsSchema;
const LiveStartSchema = z
  .object({
    conversationId: ConversationIdSchema.optional(),
    runId: RunIdSchema.optional(),
    mode: RunModeSchema.optional(),
    recommendedMode: z.enum(["live", "duplex"]).optional(),
  })
  .strict();
const LiveHandoffDeclineSchema = z
  .object({
    conversationId: ConversationIdSchema,
  })
  .strict();
const LiveSendSchema = z
  .object({
    text: z.string().trim().min(1).max(32_000),
    conversationId: ConversationIdSchema.optional(),
    runId: RunIdSchema.optional(),
  })
  .strict();
const LiveStopSchema = z
  .object({
    reason: z
      .enum([
        "user_stopped",
        "tab_switched",
        "tab_closed",
        "navigated",
        "disconnected",
        "error",
        "disposed",
      ])
      .optional(),
  })
  .strict();
const StartSchema = AgentRpcStartParamsSchema;
const RunSchema = AgentRpcRunParamsSchema;
const CompactSchema = AgentRpcCompactParamsSchema;
const RenameSchema = AgentRpcRenameParamsSchema;
const AutoSteeringPromptSchema = AgentRpcAutoSteeringPromptParamsSchema;
const MessageActionSchema = AgentRpcMessageActionParamsSchema;
const MessageCollapsedSchema = AgentRpcMessageCollapsedParamsSchema;
const RestartSchema = AgentRpcRestartParamsSchema;
const SteerSchema = AgentRpcSteerParamsSchema;
const QueueInstructionSchema = AgentRpcQueueAddParamsSchema;
const QueueItemSchema = AgentRpcQueueItemParamsSchema;
const QueueUpdateSchema = AgentRpcQueueUpdateParamsSchema;
const QueueReorderSchema = AgentRpcQueueReorderParamsSchema;
const ResolveApprovalSchema = AgentRpcResolveApprovalParamsSchema;
const ApprovalViewSchema = AgentRpcApprovalViewParamsSchema;
const ResolveRecoverySchema = AgentRpcResolveRecoveryParamsSchema;
const FilesRunSchema = z.object({ runId: RunIdSchema }).strict();
const QueueRunSchema = z
  .object({
    runId: RunIdSchema,
    pageBinding: z
      .object({
        url: z.string().min(1).max(4_096),
        previousTabId: z.number().int().nonnegative().optional(),
      })
      .strict()
      .optional(),
  })
  .strict();
const FilesListSchema = z
  .object({
    runId: RunIdSchema,
    path: z.string().max(1_024).optional(),
    limit: z.number().int().min(1).max(100).optional(),
    cursor: z.string().max(65_536).optional(),
    recursive: z.boolean().optional(),
  })
  .strict();
const FilesReadSchema = z
  .object({
    runId: RunIdSchema,
    fileRef: z.string().min(1).max(4_096),
    range: z
      .object({
        offset: z.number().int().nonnegative().optional(),
        limit: z.number().int().positive().optional(),
        startLine: z.number().int().positive().optional(),
        endLine: z.number().int().positive().optional(),
      })
      .strict()
      .optional(),
    maxChars: z.number().int().min(1).max(64_000).optional(),
  })
  .strict();
const FilesRemoveSchema = z
  .object({
    runId: RunIdSchema,
    fileRef: z.string().min(1).max(4_096),
    expectedRevision: z.string().min(1).max(1_024),
  })
  .strict();
const FilesClearSchema = z.object({ runId: RunIdSchema, confirmed: z.literal(true) }).strict();

function fileWorkspaceId(ownerConversationId: string, site: string | undefined): string {
  return conversationFileSystemWorkspaceId(ownerConversationId, site);
}

function fileAccessOrigin(value: string | undefined): string | undefined {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    if (url.username || url.password) return undefined;
    if (url.protocol === "file:") return "file:";
    if (!["http:", "https:"].includes(url.protocol)) return undefined;
    return url.origin;
  } catch {
    return undefined;
  }
}

function fileContext(snapshot: AgentSessionSnapshot, operationId?: string) {
  return {
    workspaceId: fileWorkspaceId(
      snapshot.conversation.id,
      snapshot.conversation.siteOrigin ?? snapshot.run.target?.url,
    ),
    ownerConvId: snapshot.conversation.id,
    ...(operationId === undefined ? {} : { operationId }),
    source: "user" as const,
  };
}

function base64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function success(request: RpcRequest, value: unknown): RpcResponse {
  return { version: 1, id: request.id, ok: true, value };
}

function failure(request: RpcRequest, error: unknown): RpcResponse {
  const parsed = DomainErrorSchema.safeParse(error);
  return {
    version: 1,
    id: request.id,
    ok: false,
    error: parsed.success
      ? parsed.data
      : error instanceof LatestRequestError
        ? domainError("INVALID_CONFIGURATION", error.message)
        : domainError(
            "INTERNAL",
            error instanceof Error && error.message.trim()
              ? error.message.trim()
              : "The agent request failed",
          ),
  };
}

function requireTab(sender: AgentMessageSender): number {
  if (sender.tab?.id === undefined) {
    throw domainError("PERMISSION_DENIED", "Agent page requests require a sender tab");
  }
  return sender.tab.id;
}

async function targetForSender(
  sender: AgentMessageSender,
  documents: AgentRouteDocuments,
  recoverDocument?: AgentMessageHandlerOptions["recoverDocument"],
): Promise<NonNullable<StartAgentInput["target"]>> {
  const tabId = requireTab(sender);
  const frameId = sender.frameId ?? 0;
  let document = documents.get(tabId, frameId);
  if ((!document || document.chromeDocumentId === undefined) && recoverDocument) {
    try {
      const recovered = await recoverDocument({
        tabId,
        frameId,
        ...(sender.documentId === undefined ? {} : { chromeDocumentId: sender.documentId }),
        ...((sender.url ?? document?.url) === undefined
          ? {}
          : { url: sender.url ?? document?.url }),
      });
      if (recovered) document = recovered;
    } catch {
      // Preserve an existing document binding if refreshing chromeDocumentId fails.
    }
  }
  if (!document) throw domainError("STALE_TARGET", "The sender document is not registered");
  return {
    tabId,
    ...(sender.tab?.windowId === undefined ? {} : { windowId: sender.tab.windowId }),
    frameId,
    documentId: document.documentId,
    ...(document.chromeDocumentId === undefined
      ? {}
      : { chromeDocumentId: document.chromeDocumentId }),
    url: document.url,
    navigationEpoch: document.navigationEpoch,
  };
}

/**
 * The Side Panel binds requests to the browser tab it follows via `targetTabId`.
 * Native panels are tab-less; sidepanel.html can also be opened in a normal tab.
 * Only that trusted extension page (or a tab-less trusted extension page) may
 * override its sender tab. Strip the field before validating route parameters.
 */
export function applySidePanelTarget(
  input: unknown,
  sender: AgentMessageSender,
  extensionId: string,
): { input: unknown; sender: AgentMessageSender } {
  if (!isTrustedExtensionPage(sender, extensionId)) return { input, sender };
  if (
    sender.tab !== undefined &&
    (sender.url === undefined || new URL(sender.url).pathname !== "/sidepanel.html")
  )
    return { input, sender };
  if (!input || typeof input !== "object") return { input, sender };
  const params = (input as { params?: unknown }).params;
  if (!params || typeof params !== "object" || Array.isArray(params)) return { input, sender };
  const { targetTabId, ...rest } = params as Record<string, unknown>;
  if (targetTabId === undefined) return { input, sender };
  if (typeof targetTabId !== "number" || !Number.isSafeInteger(targetTabId) || targetTabId < 0)
    return { input: { ...(input as object), params: rest }, sender };
  const { documentId: _documentId, url: _url, ...base } = sender;
  return {
    input: { ...(input as object), params: rest },
    sender: { ...base, tab: { id: targetTabId }, frameId: 0 },
  };
}

/** chrome.tabs.get when the host exposes it; absent in unit tests and older hosts. */
function defaultTargetTabLookup():
  | ((tabId: number) => Promise<{ url?: string | undefined } | undefined>)
  | undefined {
  const get = (
    globalThis as {
      chrome?: { tabs?: { get?: (tabId: number) => Promise<{ url?: string | undefined }> } };
    }
  ).chrome?.tabs?.get;
  if (typeof get !== "function") return undefined;
  return async (tabId: number) => {
    try {
      return await get(tabId);
    } catch {
      return undefined;
    }
  };
}

/**
 * A retargeted request lost its documentId/url, so the target document can only be found by
 * looking the tab up in the documents registry. That lookup happens later and by tabId alone,
 * which means nothing on the way here proves the followed tab is an ordinary web page. Assert
 * it at this single entry point instead of relying on the indirect content-script registration
 * path: a privileged or opaque tab must never become an Agent target.
 */
function assertWebPageTargetTab(
  tab: { url?: string | undefined } | undefined,
  targetTabId: number,
): void {
  // Local files are followable too: the extension grants a per-file workspace, and the
  // manifest already runs content scripts on them. Everything else that is not http(s)
  // stays refused, including this extension's own pages and other privileged schemes.
  const raw = tab?.url;
  if (raw === undefined) {
    throw domainError("PERMISSION_DENIED", "The followed tab is not available");
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw domainError("PERMISSION_DENIED", "The followed tab has no valid URL");
  }
  if (
    url.protocol !== "http:" &&
    url.protocol !== "https:" &&
    url.protocol !== "file:" &&
    !isPdfViewerUrl(raw)
  ) {
    throw domainError(
      "PERMISSION_DENIED",
      `The followed tab (${targetTabId}) is not an ordinary web page`,
    );
  }
}

// Only page-bound launch/execution RPCs require the Side Panel's followed tab to be a live
// ordinary web page. Lifecycle control & state management RPCs (stop, recovery, approval, read,
// queue maintenance, collapse, delete, etc.) operate on an existing runId and must remain usable
// even after the original tab is closed, navigated away, or unfocused.
const LIVE_TARGET_TAB_REQUIRED_METHODS = new Set([
  "agent.start",
  "agent.restart",
  "agent.new",
  "agent.current",
  "agent.queue.run",
]);

export function createAgentMessageHandler(options: AgentMessageHandlerOptions) {
  return async (rawInput: unknown, rawSender: AgentMessageSender): Promise<RpcResponse> => {
    const routed = applySidePanelTarget(rawInput, rawSender, options.extensionId);
    const { input, sender } = routed;
    const parsedRequest = RpcRequestSchema.safeParse(input);
    if (!parsedRequest.success) {
      throw new Error("Agent handler requires a valid RPC request");
    }
    const request = parsedRequest.data;
    try {
      // Target denials must use the same correlated RPC error envelope as route errors.
      // A rewritten sender is a new object; other branches return rawSender itself.
      let liveTargetUrl: string | undefined;
      if (routed.sender !== rawSender && LIVE_TARGET_TAB_REQUIRED_METHODS.has(request.method)) {
        const targetTabId = routed.sender.tab?.id;
        const lookup = options.resolveTargetTab ?? defaultTargetTabLookup();
        if (targetTabId !== undefined && lookup) {
          const liveTab = await lookup(targetTabId);
          assertWebPageTargetTab(liveTab, targetTabId);
          liveTargetUrl = liveTab?.url;
        }
      }
      const trustedPage = isTrustedExtensionPage(rawSender, options.extensionId);
      const unboundExtensionRequest = trustedPage && routed.sender === rawSender;
      const resolveOptionalTarget = async (): Promise<StartAgentInput["target"]> =>
        unboundExtensionRequest
          ? undefined
          : targetForSender(sender, options.documents, options.recoverDocument);
      const resolveBestEffortTarget = async (): Promise<StartAgentInput["target"]> => {
        if (unboundExtensionRequest) return undefined;
        try {
          return await targetForSender(sender, options.documents, options.recoverDocument);
        } catch (error) {
          if (
            trustedPage &&
            error !== null &&
            typeof error === "object" &&
            "code" in error &&
            (error as { code?: unknown }).code === "STALE_TARGET"
          ) {
            return undefined;
          }
          throw error;
        }
      };
      if (request.method === "agent.approval.view") {
        const report = ApprovalViewSchema.parse(request.params);
        if (
          sender.id !== options.extensionId ||
          !sender.documentId ||
          (sender.frameId ?? 0) !== 0 ||
          !options.activateApprovalView
        )
          throw domainError("PERMISSION_DENIED", "Invalid approval view sender");
        const view: ConversationApprovalView = {
          id: `${sender.documentId}:${report.viewId}`,
          uiDocumentId: sender.documentId,
          revision: report.revision,
          extensionPage: trustedPage,
          ...(sender.tab?.id === undefined ? {} : { tabId: sender.tab.id }),
          ...(report.conversationId === undefined ? {} : { conversationId: report.conversationId }),
        };
        // Sender identity scopes this revocation to its own UI document.
        // Record intent before any asynchronous document/recovery checks.
        await options.approvalViewIntent?.(view);
        if (!trustedPage) {
          const target = await targetForSender(sender, options.documents, options.recoverDocument);
          if (target.chromeDocumentId !== sender.documentId)
            throw domainError("STALE_TARGET", "The approval view document changed");
        }
        await options.activateApprovalView(view);
        return success(request, { accepted: true });
      }
      const workflow = await options.workflow;
      const authorizeRun = async (runId: AgentRun["id"]) => {
        if (trustedPage) return;
        const snapshot = await workflow.getSnapshot(runId);
        if (!snapshot) throw domainError("NOT_FOUND", "Run not found");
        if (snapshot.run.target?.tabId !== requireTab(sender)) {
          throw domainError("PERMISSION_DENIED", "Run belongs to another tab");
        }
      };
      const authorizeFilesRun = async (runId: AgentRun["id"]) => {
        const snapshot = await workflow.getSnapshot(runId);
        if (!snapshot) throw domainError("NOT_FOUND", "Run not found");
        if (!trustedPage) {
          if (snapshot.run.target?.tabId !== requireTab(sender)) {
            throw domainError("PERMISSION_DENIED", "Run belongs to another tab");
          }
          const senderOrigin = fileAccessOrigin(sender.url);
          const targetOrigin = fileAccessOrigin(snapshot.run.target?.url);
          if (!senderOrigin || senderOrigin !== targetOrigin) {
            throw domainError("PERMISSION_DENIED", "Run belongs to another site");
          }
        }
        const filesystem = options.getFileSystem?.();
        if (!filesystem) throw domainError("NOT_FOUND", "FileSystem is unavailable");
        return { snapshot, filesystem };
      };
      switch (request.method) {
        case "agent.status.summary": {
          const parsed = z
            .object({ tabId: z.number().int().nonnegative().optional() })
            .strict()
            .parse(request.params);
          const scopedTabId = trustedPage ? parsed.tabId : requireTab(sender);
          if (!workflow.getStatusSummary) {
            return success(request, {
              activeCount: 0,
              approvalCount: 0,
              uncertainCount: 0,
              tabActiveCount: 0,
            });
          }
          return success(request, await workflow.getStatusSummary(scopedTabId));
        }
        case "agent.context.tabs": {
          z.object({}).strict().parse(request.params);
          const currentTabId = trustedPage
            ? sender.tab?.id
            : (await resolveOptionalTarget())?.tabId;
          if (!options.listContextTabs) return success(request, []);
          const tabs = await options.listContextTabs();
          return success(
            request,
            tabs.filter(
              (tab) =>
                (currentTabId === undefined || tab.id !== currentTabId) &&
                /^https?:\/\//iu.test(tab.url) &&
                tab.title.trim().length > 0,
            ),
          );
        }
        case "agent.context.read": {
          const { tabId } = z
            .object({ tabId: z.number().int().nonnegative() })
            .strict()
            .parse(request.params);
          const currentTabId = trustedPage
            ? sender.tab?.id
            : (await resolveOptionalTarget())?.tabId;
          if (currentTabId !== undefined && tabId === currentTabId)
            throw domainError("PERMISSION_DENIED", "当前页面已经作为任务目标");
          if (!options.readContextTab) throw domainError("NOT_FOUND", "页面上下文不可用");
          const page = await options.readContextTab(tabId);
          if (!/^https?:\/\//iu.test(page.url))
            throw domainError("PERMISSION_DENIED", "仅支持普通网页");
          return success(request, { ...page, text: page.text.slice(0, 12_000) });
        }
        case "agent.reflections.count":
        case "agent.reflections.export": {
          z.object({}).strict().parse(request.params);
          if (!trustedPage)
            await targetForSender(sender, options.documents, options.recoverDocument);
          if (!options.reflectionLog) throw domainError("NOT_FOUND", "反思日志服务未启动");
          return success(
            request,
            request.method.endsWith(".count")
              ? await options.reflectionLog.count()
              : await options.reflectionLog.export(),
          );
        }
        case "agent.user-input.respond": {
          const input = z
            .object({
              runId: RunIdSchema,
              messageId: MessageIdSchema,
              revision: z.number().int().nonnegative(),
              command: UserInputCommandSchema,
            })
            .strict()
            .parse(request.params);
          await authorizeRun(input.runId);
          if (!workflow.respondToUserInput) throw domainError("NOT_FOUND", "交互运行时不可用");
          const snapshot = await workflow.getSnapshot(input.runId);
          const recorded = snapshot?.messages.find((m) => m.id === input.messageId)?.userInput;
          if (!recorded) throw domainError("NOT_FOUND", "交互组件不存在");
          const includesPasswordFlow =
            input.command.type === "filled" ||
            (input.command.type === "submit" && input.command.provided.length > 0);
          if (
            trustedPage &&
            includesPasswordFlow &&
            (!snapshot?.run.target?.url || !snapshot.run.target.documentId)
          )
            throw domainError("PERMISSION_DENIED", "密码填写需要有效的目标网页上下文");
          const target = trustedPage
            ? snapshot?.run.target
            : await targetForSender(sender, options.documents, options.recoverDocument);
          const unboundInput = trustedPage && snapshot?.run.contextScope === "unbound";
          if (
            (!target && !unboundInput) ||
            (!trustedPage && target?.chromeDocumentId !== sender.documentId)
          )
            throw domainError("STALE_TARGET", "交互页面身份已变化");
          return success(
            request,
            await workflow.respondToUserInput(
              input.runId,
              input.messageId,
              input.revision,
              input.command,
              target,
            ),
          );
        }
        case "agent.files.list": {
          const input = FilesListSchema.parse(request.params);
          const { snapshot, filesystem } = await authorizeFilesRun(input.runId);
          return success(
            request,
            await filesystem.execute(
              {
                action: "list",
                ...(input.path === undefined ? {} : { path: input.path }),
                ...(input.limit === undefined ? {} : { limit: input.limit }),
                ...(input.cursor === undefined ? {} : { cursor: input.cursor }),
                ...(input.recursive === undefined ? {} : { recursive: input.recursive }),
              },
              fileContext(snapshot),
            ),
          );
        }
        case "agent.task-outcome.get":
        case "agent.task-outcome.configure":
        case "agent.task-outcome.evaluate": {
          const input =
            request.method === "agent.task-outcome.configure"
              ? z
                  .object({ runId: RunIdSchema, criteria: TaskCriteriaSchema })
                  .strict()
                  .parse(request.params)
              : RunSchema.parse(request.params);
          await authorizeRun(input.runId);
          if (
            sender.id !== options.extensionId ||
            !sender.documentId ||
            (sender.frameId ?? 0) !== 0
          )
            throw domainError("PERMISSION_DENIED", "结果核验需要可信界面");
          if (!options.taskOutcomes) throw domainError("NOT_FOUND", "结果核验服务未启动");
          const snapshot = await workflow.getSnapshot(input.runId);
          if (!snapshot) throw domainError("NOT_FOUND", "任务不存在");
          if (!trustedPage) {
            const target = await targetForSender(
              sender,
              options.documents,
              options.recoverDocument,
            );
            if (
              target.chromeDocumentId !== sender.documentId ||
              !target.url ||
              new URL(target.url).origin !==
                new URL(snapshot.run.target?.url ?? "about:blank").origin
            )
              throw domainError("STALE_TARGET", "核验界面所属文档或站点已变化");
          }
          const value =
            request.method === "agent.task-outcome.get"
              ? await options.taskOutcomes.get(snapshot)
              : "criteria" in input
                ? await options.taskOutcomes.configure(snapshot, input.criteria)
                : await options.taskOutcomes.evaluate(snapshot);
          return success(request, value);
        }
        case "agent.files.info": {
          const input = FilesRunSchema.parse(request.params);
          const { snapshot, filesystem } = await authorizeFilesRun(input.runId);
          return success(
            request,
            await filesystem.info(fileContext(snapshot, `ui:file-info:${input.runId}`)),
          );
        }
        case "agent.files.read": {
          const input = FilesReadSchema.parse(request.params);
          const { snapshot, filesystem } = await authorizeFilesRun(input.runId);
          // operationId 会参与 FileSystem 的幂等输入指纹比对。固定为
          // `ui:file-read:<fileRef>` 时，同一文件读第二段（offset 不同）会命中
          // "operationId 已用于另一份输入"，文件工作区分页读取直接失败。
          const readKey = [
            input.range?.offset ?? 0,
            input.range?.limit ?? "",
            input.range?.startLine ?? "",
            input.range?.endLine ?? "",
            input.maxChars ?? "",
          ].join(":");
          return success(
            request,
            await filesystem.execute(
              {
                action: "read",
                fileRef: input.fileRef,
                ...(input.range === undefined ? {} : { range: input.range as FileRange }),
                ...(input.maxChars === undefined ? {} : { maxChars: input.maxChars }),
              },
              fileContext(snapshot, `ui:file-read:${input.fileRef}:${readKey}`),
            ),
          );
        }
        case "agent.files.download": {
          const input = z
            .object({ runId: RunIdSchema, fileRef: z.string().min(1).max(4_096) })
            .strict()
            .parse(request.params);
          const { snapshot, filesystem } = await authorizeFilesRun(input.runId);
          const original = await filesystem.readOriginal(
            { fileRef: input.fileRef },
            fileContext(snapshot),
          );
          const file = original.file;
          if (options.downloadFile !== undefined) {
            const downloadId = await options.downloadFile({
              filename: file.path || "duoflow-file",
              mimeType: file.contentType || "application/octet-stream",
              bytes: original.bytes,
            });
            return success(request, { downloadId, file });
          }
          return success(request, { data: base64(original.bytes), file });
        }
        case "agent.files.remove": {
          const input = FilesRemoveSchema.parse(request.params);
          const { snapshot, filesystem } = await authorizeFilesRun(input.runId);
          const context = fileContext(snapshot, `ui:file-remove:${input.fileRef}`);
          const stat = await filesystem.execute(
            { action: "stat", fileRef: input.fileRef },
            { ...context, operationId: `${context.operationId}:stat` },
          );
          const path =
            stat &&
            typeof stat === "object" &&
            "file" in stat &&
            stat.file &&
            typeof stat.file === "object" &&
            "path" in stat.file
              ? String(stat.file.path)
              : "";
          if (!path) throw domainError("NOT_FOUND", "文件不存在");
          return success(
            request,
            await filesystem.execute(
              { action: "remove", path, expectedRevision: input.expectedRevision },
              context,
            ),
          );
        }
        case "agent.files.clear": {
          const input = FilesClearSchema.parse(request.params);
          const { snapshot, filesystem } = await authorizeFilesRun(input.runId);
          return success(
            request,
            await filesystem.clearWorkspace(fileContext(snapshot, `ui:file-clear:${input.runId}`)),
          );
        }
        case "agent.live.state": {
          if (!trustedPage) {
            throw domainError("PERMISSION_DENIED", "Live state requires a trusted extension page");
          }
          EmptySchema.parse(request.params);
          return success(
            request,
            workflow.getManualLiveState?.() ?? {
              status: "idle",
              framesSent: 0,
              turnsCompleted: 0,
              toolCallsExecuted: 0,
              duplicateToolCallsSkipped: 0,
              microphoneEnabled: false,
            },
          );
        }
        case "agent.live.start": {
          if (!trustedPage) {
            throw domainError("PERMISSION_DENIED", "Manual Live requires a trusted extension page");
          }
          if (!workflow.startManualLive) {
            throw domainError("INVALID_CONFIGURATION", "Manual Live is unavailable");
          }
          const input = LiveStartSchema.parse(request.params);
          let resolvedTarget: StartAgentInput["target"];
          if (!unboundExtensionRequest) {
            const candidate = await resolveBestEffortTarget().catch(() => undefined);
            if (candidate?.documentId && candidate.url && /^https?:\/\//iu.test(candidate.url)) {
              resolvedTarget = candidate;
            }
          }
          return success(
            request,
            await workflow.startManualLive({
              ...(resolvedTarget ? { target: resolvedTarget } : {}),
              ...(input.conversationId ? { conversationId: input.conversationId } : {}),
              ...(input.runId ? { runId: input.runId } : {}),
              ...(input.mode ? { mode: input.mode } : {}),
              ...(input.recommendedMode ? { recommendedMode: input.recommendedMode } : {}),
            }),
          );
        }
        case "agent.live.handoff.decline": {
          if (!trustedPage) {
            throw domainError("PERMISSION_DENIED", "Manual Live requires a trusted extension page");
          }
          const input = LiveHandoffDeclineSchema.parse(request.params);
          return success(
            request,
            workflow.declineLiveHandoff?.(input.conversationId) ?? { declinedInSession: true },
          );
        }
        case "agent.live.send": {
          if (!trustedPage) {
            throw domainError("PERMISSION_DENIED", "Manual Live requires a trusted extension page");
          }
          if (!workflow.sendManualLiveMessage) {
            throw domainError("INVALID_CONFIGURATION", "Manual Live is unavailable");
          }
          const input = LiveSendSchema.parse(request.params);
          return success(
            request,
            await workflow.sendManualLiveMessage({
              text: input.text,
              ...(input.conversationId ? { conversationId: input.conversationId } : {}),
              ...(input.runId ? { runId: input.runId } : {}),
            }),
          );
        }
        case "agent.live.stop": {
          if (!trustedPage) {
            throw domainError("PERMISSION_DENIED", "Manual Live requires a trusted extension page");
          }
          if (!workflow.stopManualLive) {
            throw domainError("INVALID_CONFIGURATION", "Manual Live is unavailable");
          }
          const input = LiveStopSchema.parse(request.params);
          return success(request, await workflow.stopManualLive(input.reason ?? "user_stopped"));
        }
        case "agent.start": {
          const {
            contextOnly,
            prompt,
            runId,
            artifactIds,
            environment,
            conversationId,
            researchMode,
            timeBudgetMs,
            pageBinding,
          } = StartSchema.parse(request.params);
          if (pageBinding && routed.sender === rawSender) {
            throw domainError("PERMISSION_DENIED", "Page binding requires a side panel target");
          }
          if (pageBinding?.previousTabId !== undefined && runId === undefined) {
            throw domainError("INVALID_CONFIGURATION", "A bound conversation run is required");
          }
          const target = await resolveOptionalTarget();
          if (pageBinding) {
            const expectedPage = pageIdentity(pageBinding.url);
            if (
              target === undefined ||
              expectedPage === undefined ||
              expectedPage !== pageIdentity(target.url) ||
              (liveTargetUrl !== undefined && expectedPage !== pageIdentity(liveTargetUrl))
            ) {
              throw domainError("STALE_TARGET", "执行页面已变化，请重新确认目标");
            }
          }
          if (runId !== undefined) {
            const snapshot = workflow.getRunHeader
              ? await workflow.getRunHeader(runId)
              : await workflow.getSnapshot(runId);
            if (!snapshot) throw domainError("NOT_FOUND", "Run not found");
            const savedTabId = snapshot.run.target?.tabId;
            const unboundHistory =
              savedTabId === undefined &&
              pageBinding !== undefined &&
              pageBinding.previousTabId === undefined &&
              !snapshot.conversation.ephemeralTask;
            const unboundContinuation =
              unboundExtensionRequest &&
              target === undefined &&
              !snapshot.conversation.ephemeralTask;
            if (
              !unboundHistory &&
              !unboundContinuation &&
              savedTabId !== (pageBinding?.previousTabId ?? target?.tabId)
            ) {
              throw domainError("PERMISSION_DENIED", "Run belongs to another tab");
            }
            await workflow.resumeAutomation(snapshot.conversation.id);
            const continuation = workflow.continueDraftFromUser
              ? workflow.continueDraftFromUser(
                  runId,
                  prompt,
                  target,
                  artifactIds,
                  environment,
                  researchMode,
                )
              : environment === undefined
                ? workflow.continueDraft(runId, prompt, target, artifactIds)
                : workflow.continueDraft(runId, prompt, target, artifactIds, environment);
            const started = await continuation;
            return success(
              request,
              contextOnly && trustedPage
                ? { ...started, messages: projectHistoryForDisplay(started.messages, "context") }
                : started,
            );
          }
          if (conversationId !== undefined) await workflow.resumeAutomation(conversationId);
          return success(
            request,
            await workflow.start({
              prompt,
              artifactIds,
              ...(conversationId === undefined ? {} : { conversationId }),
              ...(environment === undefined ? {} : { environment }),
              ...(researchMode === undefined ? {} : { researchMode }),
              ...(timeBudgetMs === undefined ? {} : { timeBudgetMs }),
              ...(target === undefined ? {} : { target }),
            }),
          );
        }
        case "agent.trajectory.start": {
          const { runId } = RunSchema.parse(request.params);
          const snapshot = await workflow.getSnapshot(runId);
          if (!snapshot) throw domainError("NOT_FOUND", "Run not found");
          if (!trustedPage) {
            const target = await targetForSender(
              sender,
              options.documents,
              options.recoverDocument,
            );
            if (snapshot.run.target?.tabId !== target.tabId) {
              throw domainError("PERMISSION_DENIED", "Run belongs to another tab");
            }
          }
          return success(request, (await workflow.startTrajectoryRecording?.(runId)) ?? false);
        }
        case "trajectory.export-conversation": {
          const { runId } = RunSchema.parse(request.params);
          const snapshot = await workflow.getSnapshot(runId);
          if (!snapshot) throw domainError("NOT_FOUND", "Run not found");
          if (!trustedPage) {
            const target = await targetForSender(
              sender,
              options.documents,
              options.recoverDocument,
            );
            if (snapshot.run.target?.tabId !== target.tabId) {
              throw domainError("PERMISSION_DENIED", "Run belongs to another tab");
            }
          }
          if (!options.exportTrajectory) {
            throw domainError("INTERNAL", "Trajectory export is unavailable");
          }
          return success(
            request,
            await options.exportTrajectory({
              conversationId: snapshot.conversation.id,
              title: snapshot.conversation.title,
            }),
          );
        }
        case "trajectory.preview-latest-request": {
          const { runId } = RunSchema.parse(request.params);
          const snapshot = await workflow.getSnapshot(runId);
          if (!snapshot) throw domainError("NOT_FOUND", "Run not found");
          if (!trustedPage) {
            const target = await targetForSender(
              sender,
              options.documents,
              options.recoverDocument,
            );
            if (
              snapshot.run.target?.tabId !== target.tabId ||
              snapshot.run.target.frameId !== target.frameId
            )
              throw domainError("PERMISSION_DENIED", "Run belongs to another frame");
          }
          if (!options.previewLatestRequest) throw domainError("INTERNAL", "请求预览不可用");
          return success(
            request,
            await options.previewLatestRequest({ conversationId: snapshot.conversation.id }),
          );
        }
        case "trajectory.export-latest-request": {
          const { runId } = RunSchema.parse(request.params);
          const snapshot = await workflow.getSnapshot(runId);
          if (!snapshot) throw domainError("NOT_FOUND", "Run not found");
          if (!trustedPage) {
            const target = await targetForSender(
              sender,
              options.documents,
              options.recoverDocument,
            );
            if (
              snapshot.run.target?.tabId !== target.tabId ||
              snapshot.run.target.frameId !== target.frameId
            )
              throw domainError("PERMISSION_DENIED", "Run belongs to another tab");
          }
          if (!options.exportLatestRequest) throw domainError("INTERNAL", "请求导出不可用");
          return success(
            request,
            await options.exportLatestRequest({
              conversationId: snapshot.conversation.id,
              title: snapshot.conversation.title,
            }),
          );
        }
        case "agent.task-titles": {
          EmptySchema.parse(request.params);
          if (!trustedPage || !workflow.listTaskTitles) {
            throw domainError(
              "PERMISSION_DENIED",
              "Task titles are only available to the extension",
            );
          }
          return success(
            request,
            z.array(AgentTaskTitleEntrySchema).parse(await workflow.listTaskTitles()),
          );
        }
        case "agent.history.list":
        case "agent.history.search":
        case "agent.history.get":
        case "agent.history.rename":
        case "agent.history.pin":
        case "agent.history.delete": {
          if (!trustedPage || new URL(rawSender.url ?? "").pathname !== "/sidepanel.html")
            throw domainError("PERMISSION_DENIED", "Conversation history requires the Side Panel");
          if (request.method === "agent.history.list") {
            EmptySchema.parse(request.params);
            if (!workflow.listConversationSnapshots)
              throw domainError("NOT_FOUND", "Conversation history is unavailable");
            return success(
              request,
              await workflow.listConversationSnapshots(undefined, { includeMessages: false }),
            );
          }
          if (request.method === "agent.history.search") {
            const { query } = z
              .object({ query: z.string().max(400) })
              .strict()
              .parse(request.params);
            if (!workflow.searchConversationHistory)
              throw domainError("NOT_FOUND", "Conversation history search is unavailable");
            return success(request, await workflow.searchConversationHistory(query));
          }
          const { runId } =
            request.method === "agent.history.rename"
              ? RenameSchema.parse(request.params)
              : request.method === "agent.history.pin"
                ? z
                    .object({ runId: RunIdSchema, pinned: z.boolean() })
                    .strict()
                    .parse(request.params)
                : request.method === "agent.history.get"
                  ? AgentRpcReadParamsSchema.parse(request.params)
                  : RunSchema.parse(request.params);
          if (request.method === "agent.history.delete") {
            let deleteSnapshot: AgentSessionSnapshot | undefined;
            try {
              deleteSnapshot = await workflow.getSnapshot(runId);
            } catch {
              // Corrupted conversation snapshots must still be deletable from history.
              deleteSnapshot = undefined;
            }
            if (deleteSnapshot?.conversation.ephemeralTask)
              throw domainError("NOT_FOUND", "Conversation not found");
            await workflow.deleteConversation(runId);
            return success(request, { deleted: true });
          }
          const snapshot =
            request.method === "agent.history.get" && workflow.getCanonicalSnapshot
              ? await workflow.getCanonicalSnapshot(
                  runId,
                  false,
                  AgentRpcReadParamsSchema.parse(request.params).contextOnly,
                )
              : await workflow.getSnapshot(runId);
          if (request.method === "agent.history.get")
            return success(
              request,
              snapshot?.conversation.ephemeralTask ? null : (snapshot ?? null),
            );
          if (!snapshot || snapshot.conversation.ephemeralTask)
            throw domainError("NOT_FOUND", "Conversation not found");
          if (request.method === "agent.history.pin") {
            if (!workflow.pinConversation) throw domainError("NOT_FOUND", "会话置顶服务未启动");
            const { pinned } = z
              .object({ runId: RunIdSchema, pinned: z.boolean() })
              .strict()
              .parse(request.params);
            return success(request, await workflow.pinConversation(runId, pinned));
          }
          return success(
            request,
            await workflow.renameConversation(runId, RenameSchema.parse(request.params).title),
          );
        }
        case "agent.list": {
          EmptySchema.parse(request.params);
          const allSnapshots = await workflow.listForTab(requireTab(sender));
          if (trustedPage || !sender.url) return success(request, allSnapshots);
          const senderOrigin = (() => {
            try {
              return new URL(sender.url).origin;
            } catch {
              return undefined;
            }
          })();
          if (!senderOrigin) return success(request, allSnapshots);
          const filtered = allSnapshots.filter((snapshot) => {
            const targetUrl = snapshot.run.target?.url;
            if (!targetUrl) return true;
            try {
              return new URL(targetUrl).origin === senderOrigin;
            } catch {
              return true;
            }
          });
          return success(request, filtered);
        }
        case "agent.new": {
          const { conversationId, reuseEmpty } = z
            .object({
              conversationId: ConversationIdSchema.optional(),
              reuseEmpty: z.boolean().optional(),
            })
            .strict()
            .parse(request.params);
          return success(
            request,
            await workflow.createDraft(
              await resolveBestEffortTarget(),
              conversationId,
              reuseEmpty === undefined ? {} : { reuseEmpty },
            ),
          );
        }
        case "agent.current": {
          EmptySchema.parse(request.params);
          // Opening a tab must not wait for a context-size estimate: that path loads the
          // provider profile, the runtime context (10s budget) and re-projects the whole
          // conversation. `agent.get` still serves the estimate on demand.
          if (unboundExtensionRequest) {
            const history =
              (await workflow.listConversationSnapshots?.(undefined, { includeMessages: false })) ??
              [];
            const latestSummary = history
              .filter(({ conversation }) => !conversation.ephemeralTask)
              .sort((a, b) => b.conversation.updatedAt - a.conversation.updatedAt)[0];
            if (!latestSummary) return success(request, null);
            const latest =
              latestSummary.messages.length > 0
                ? latestSummary
                : ((await workflow.getSnapshot(latestSummary.run.id)) ?? latestSummary);
            return success(request, latest);
          }
          const current = await workflow.findLatestForTab(requireTab(sender));
          if (current && current.run.target?.tabId !== requireTab(sender))
            throw domainError("PERMISSION_DENIED", "Run belongs to another tab");
          return success(request, current ?? null);
        }
        case "agent.recovery.get": {
          const { runId } = RunSchema.parse(request.params);
          const snapshot = workflow.getRunHeader
            ? await workflow.getRunHeader(runId, true)
            : workflow.getCanonicalSnapshot
              ? await workflow.getCanonicalSnapshot(runId)
              : await workflow.getSnapshot(runId);
          if (!snapshot) throw domainError("NOT_FOUND", "Run not found");
          if (!trustedPage && snapshot.run.target?.tabId !== requireTab(sender)) {
            throw domainError("PERMISSION_DENIED", "Run belongs to another tab");
          }
          return success(request, await workflow.recoveryPending(snapshot.run.id));
        }
        case "agent.recovery.resolve": {
          const { runId, decision } = ResolveRecoverySchema.parse(request.params);
          const snapshot = workflow.getCanonicalSnapshot
            ? await workflow.getCanonicalSnapshot(runId)
            : await workflow.getSnapshot(runId);
          if (!snapshot) throw domainError("NOT_FOUND", "Run not found");
          if (!trustedPage && snapshot.run.target?.tabId !== requireTab(sender)) {
            throw domainError("PERMISSION_DENIED", "Run belongs to another tab");
          }
          return success(request, await workflow.resolveRecovery(snapshot.run.id, decision));
        }
        case "agent.approval.get": {
          const { runId } = RunSchema.parse(request.params);
          await authorizeRun(runId);
          if (!workflow.getPendingApproval) {
            throw domainError("NOT_FOUND", "Approval workflow is unavailable");
          }
          const canonical = workflow.getCanonicalSnapshot
            ? await workflow.getCanonicalSnapshot(runId)
            : undefined;
          return success(request, await workflow.getPendingApproval(canonical?.run.id ?? runId));
        }
        case "agent.approval.resolve": {
          const { runId, decision, selection } = ResolveApprovalSchema.parse(request.params);
          await authorizeRun(runId);
          if (!workflow.resolveApproval) {
            throw domainError("NOT_FOUND", "Approval workflow is unavailable");
          }
          const canonical = workflow.getCanonicalSnapshot
            ? await workflow.getCanonicalSnapshot(runId)
            : undefined;
          const targetRunId = canonical?.run.id ?? runId;
          if (selection?.conversationViewId !== undefined) {
            if (
              decision !== "approve" ||
              rawSender.id !== options.extensionId ||
              !rawSender.documentId ||
              (rawSender.frameId ?? 0) !== 0
            )
              throw domainError("PERMISSION_DENIED", "Invalid conversation approval sender");
            if (!trustedPage) {
              const target = await targetForSender(
                rawSender,
                options.documents,
                options.recoverDocument,
              );
              if (target.chromeDocumentId !== rawSender.documentId)
                throw domainError("STALE_TARGET", "The approval view document changed");
            }
          }
          if (selection === undefined) await workflow.resolveApproval(targetRunId, decision);
          else
            await workflow.resolveApproval(targetRunId, decision, {
              callId: selection.callId,
              ...(selection.conversationViewId === undefined
                ? {}
                : {
                    conversationViewId: `${rawSender.documentId}:${selection.conversationViewId}`,
                  }),
              ...(selection.feedback === undefined ? {} : { feedback: selection.feedback }),
            });
          return success(request, { resolved: true });
        }
        case "agent.rename":
        case "agent.pin":
        case "agent.message.collapse":
        case "agent.message.dismiss-notice":
        case "agent.auto-steering-prompt.get":
        case "agent.auto-steering-prompt.set":
        case "agent.model.get":
        case "agent.model.set":
        case "agent.reasoning.set":
        case "agent.permission.set":
        case "agent.delete":
        case "agent.fork":
        case "agent.restart": {
          const parsedRun =
            request.method === "agent.permission.set"
              ? z
                  .object({ runId: RunIdSchema, mode: RunModeSchema.optional() })
                  .strict()
                  .parse(request.params)
              : request.method.startsWith("agent.model.")
                ? z
                    .object({ runId: RunIdSchema, model: z.string().optional() })
                    .strict()
                    .parse(request.params)
                : request.method === "agent.reasoning.set"
                  ? z
                      .object({
                        runId: RunIdSchema,
                        reasoningEffort: z.enum(["off", "low", "medium", "high"]).optional(),
                      })
                      .strict()
                      .parse(request.params)
                  : request.method === "agent.rename"
                    ? RenameSchema.parse(request.params)
                    : request.method === "agent.pin"
                      ? z
                          .object({ runId: RunIdSchema, pinned: z.boolean() })
                          .strict()
                          .parse(request.params)
                      : request.method === "agent.message.collapse"
                        ? MessageCollapsedSchema.parse(request.params)
                        : request.method === "agent.auto-steering-prompt.get" ||
                            request.method === "agent.auto-steering-prompt.set"
                          ? AutoSteeringPromptSchema.parse(request.params)
                          : request.method === "agent.restart"
                            ? RestartSchema.parse(request.params)
                            : request.method === "agent.fork" ||
                                request.method === "agent.message.dismiss-notice"
                              ? MessageActionSchema.parse(request.params)
                              : RunSchema.parse(request.params);
          const snapshot = workflow.getRunHeader
            ? await workflow.getRunHeader(parsedRun.runId)
            : await workflow.getSnapshot(parsedRun.runId);
          if (!snapshot) throw domainError("NOT_FOUND", "Run not found");
          const nonTrustedTarget = trustedPage ? undefined : await resolveOptionalTarget();
          if (!trustedPage && snapshot.run.target?.tabId !== nonTrustedTarget?.tabId) {
            throw domainError("PERMISSION_DENIED", "Run belongs to another tab");
          }
          if (request.method === "agent.rename") {
            const { title } = RenameSchema.parse(request.params);
            return success(request, await workflow.renameConversation(parsedRun.runId, title));
          }
          if (request.method === "agent.pin") {
            if (!workflow.pinConversation) throw domainError("NOT_FOUND", "会话置顶服务未启动");
            const { pinned } = z
              .object({ runId: RunIdSchema, pinned: z.boolean() })
              .strict()
              .parse(request.params);
            return success(request, await workflow.pinConversation(parsedRun.runId, pinned));
          }
          if (request.method === "agent.permission.set") {
            if (!workflow.setConversationPermission)
              throw domainError("NOT_FOUND", "会话权限服务未启动");
            const input = z
              .object({ runId: RunIdSchema, mode: RunModeSchema.optional() })
              .strict()
              .parse(request.params);
            return success(
              request,
              await workflow.setConversationPermission(input.runId, input.mode),
            );
          }
          if (request.method === "agent.model.get") {
            if (!workflow.getConversationModel)
              throw domainError("NOT_FOUND", "会话模型服务未启动");
            return success(request, await workflow.getConversationModel(parsedRun.runId));
          }
          if (request.method === "agent.model.set") {
            if (!workflow.setConversationModel)
              throw domainError("NOT_FOUND", "会话模型服务未启动");
            const input = z
              .object({ runId: RunIdSchema, model: z.string().optional() })
              .strict()
              .parse(request.params);
            return success(request, await workflow.setConversationModel(input.runId, input.model));
          }
          if (request.method === "agent.reasoning.set") {
            if (!workflow.setConversationReasoningEffort)
              throw domainError("NOT_FOUND", "会话思考强度服务未启动");
            const input = z
              .object({
                runId: RunIdSchema,
                reasoningEffort: z.enum(["off", "low", "medium", "high"]).optional(),
              })
              .strict()
              .parse(request.params);
            return success(
              request,
              await workflow.setConversationReasoningEffort(input.runId, input.reasoningEffort),
            );
          }
          if (request.method === "agent.message.collapse") {
            const { messageId, collapsed } = MessageCollapsedSchema.parse(request.params);
            return success(
              request,
              await workflow.setMessageCollapsed(parsedRun.runId, messageId, collapsed),
            );
          }
          if (request.method === "agent.message.dismiss-notice") {
            if (!workflow.dismissNoticeMessage)
              throw domainError("NOT_FOUND", "消息提示关闭服务未启动");
            const { messageId } = MessageActionSchema.parse(request.params);
            return success(
              request,
              await workflow.dismissNoticeMessage(parsedRun.runId, messageId),
            );
          }
          if (request.method === "agent.auto-steering-prompt.get") {
            return success(request, await workflow.getAutoSteeringPrompt(parsedRun.runId));
          }
          if (request.method === "agent.auto-steering-prompt.set") {
            const { prompt } = AutoSteeringPromptSchema.parse(request.params);
            return success(request, await workflow.setAutoSteeringPrompt(parsedRun.runId, prompt));
          }
          if (request.method === "agent.delete") {
            await workflow.deleteConversation(parsedRun.runId);
            return success(request, { deleted: true });
          }
          if (request.method === "agent.fork") {
            const { messageId } = MessageActionSchema.parse(request.params);
            const forkTarget = nonTrustedTarget ?? (await resolveBestEffortTarget());
            return success(
              request,
              await workflow.forkConversation(parsedRun.runId, messageId, forkTarget),
            );
          }
          const target = nonTrustedTarget ?? (await resolveOptionalTarget());
          if (routed.sender !== rawSender && target !== undefined && liveTargetUrl !== undefined) {
            const boundPage = pageIdentity(target.url);
            if (boundPage !== undefined && boundPage !== pageIdentity(liveTargetUrl))
              throw domainError("STALE_TARGET", "执行页面已变化，请重新确认目标");
          }
          const restart = RestartSchema.parse(request.params);
          return success(
            request,
            await workflow.restartConversation(
              parsedRun.runId,
              restart.messageId,
              restart.action === "edit"
                ? { action: restart.action, prompt: restart.prompt }
                : { action: restart.action },
              target,
            ),
          );
        }
        case "agent.get":
        case "agent.compact":
        case "agent.save.retry":
        case "agent.error.dismiss":
        case "agent.stop":
        case "agent.steer":
        case "agent.steer.interrupt":
        case "agent.queue.list":
        case "agent.queue.add":
        case "agent.queue.update":
        case "agent.queue.remove":
        case "agent.queue.reorder":
        case "agent.queue.steer":
        case "agent.queue.run": {
          const runId =
            request.method === "agent.get"
              ? AgentRpcReadParamsSchema.parse(request.params).runId
              : request.method === "agent.compact"
                ? CompactSchema.parse(request.params).runId
                : request.method === "agent.steer"
                  ? SteerSchema.parse(request.params).runId
                  : request.method === "agent.queue.add"
                    ? QueueInstructionSchema.parse(request.params).runId
                    : request.method === "agent.queue.update"
                      ? QueueUpdateSchema.parse(request.params).runId
                      : request.method === "agent.queue.reorder"
                        ? QueueReorderSchema.parse(request.params).runId
                        : request.method === "agent.queue.remove" ||
                            request.method === "agent.queue.steer"
                          ? QueueItemSchema.parse(request.params).runId
                          : request.method === "agent.queue.run"
                            ? QueueRunSchema.parse(request.params).runId
                            : RunSchema.parse(request.params).runId;
          if (
            workflow.getRunHeader &&
            (request.method === "agent.queue.list" || request.method === "agent.stop")
          ) {
            const original = trustedPage ? undefined : await workflow.getRunHeader(runId);
            if (!trustedPage && !original) throw domainError("NOT_FOUND", "Run not found");
            if (!trustedPage && original?.run.target?.tabId !== requireTab(sender))
              throw domainError("PERMISSION_DENIED", "Run belongs to another tab");
            const head = await workflow.getRunHeader(runId, true);
            if (!head) throw domainError("NOT_FOUND", "Run not found");
            if (!trustedPage && head.run.target?.tabId !== requireTab(sender))
              throw domainError("PERMISSION_DENIED", "Run belongs to another tab");
            if (request.method === "agent.stop") {
              await workflow.stop(head.run.id, { kind: "user", code: "USER_STOPPED" });
              return success(request, { stopped: true });
            }
            return success(request, await workflow.listQueuedInstructions(head.run.id));
          }
          if (request.method === "agent.get" && trustedPage) {
            const current = workflow.getCanonicalSnapshot
              ? await workflow.getCanonicalSnapshot(
                  runId,
                  true,
                  AgentRpcReadParamsSchema.parse(request.params).contextOnly,
                )
              : await workflow.getSnapshot(runId, true);
            if (!current) throw domainError("NOT_FOUND", "Run not found");
            return success(request, current);
          }
          let snapshot: AgentSessionSnapshot | undefined;
          try {
            snapshot = await workflow.getSnapshot(runId);
          } catch (error) {
            if (request.method === "agent.stop" && trustedPage) {
              await workflow.stop(runId, { kind: "user", code: "USER_STOPPED" });
              return success(request, { stopped: true });
            }
            throw error;
          }
          if (!snapshot) throw domainError("NOT_FOUND", "Run not found");
          if (
            !trustedPage &&
            snapshot.run.target?.tabId !== undefined &&
            snapshot.run.target.tabId !== requireTab(sender)
          ) {
            throw domainError("PERMISSION_DENIED", "Run belongs to another tab");
          }
          if (request.method === "agent.get") {
            const current = workflow.getCanonicalSnapshot
              ? await workflow.getCanonicalSnapshot(runId, true)
              : await workflow.getSnapshot(runId, true);
            if (
              current &&
              !trustedPage &&
              current.run.target?.tabId !== undefined &&
              current.run.target.tabId !== requireTab(sender)
            )
              throw domainError("PERMISSION_DENIED", "Run belongs to another tab");
            return success(request, current);
          }
          const canonicalSnapshot = workflow.getCanonicalSnapshot
            ? await workflow.getCanonicalSnapshot(runId)
            : snapshot;
          const targetRunId = canonicalSnapshot?.run.id ?? runId;
          if (request.method === "agent.compact") {
            const { mode } = CompactSchema.parse(request.params);
            return success(request, await workflow.compact(targetRunId, mode));
          }
          if (request.method === "agent.save.retry") {
            return success(request, await workflow.retryConversationSave(targetRunId));
          }
          if (request.method === "agent.error.dismiss") {
            return success(request, await workflow.dismissTaskError(targetRunId));
          }
          if (request.method === "agent.queue.list") {
            return success(request, await workflow.listQueuedInstructions(targetRunId));
          }
          if (request.method === "agent.queue.run") {
            const { pageBinding } = QueueRunSchema.parse(request.params);
            if (pageBinding && routed.sender === rawSender) {
              throw domainError("PERMISSION_DENIED", "Page binding requires a side panel target");
            }
            const target = await resolveOptionalTarget();
            if (pageBinding) {
              const expectedPage = pageIdentity(pageBinding.url);
              if (
                target === undefined ||
                expectedPage === undefined ||
                expectedPage !== pageIdentity(target.url) ||
                (liveTargetUrl !== undefined && expectedPage !== pageIdentity(liveTargetUrl))
              ) {
                throw domainError("STALE_TARGET", "执行页面已变化，请重新确认目标");
              }
            }
            const savedTabId = snapshot.run.target?.tabId;
            const explicitRetarget =
              pageBinding !== undefined &&
              (savedTabId === undefined ||
                savedTabId === (pageBinding.previousTabId ?? target?.tabId));
            const explicitUnbound =
              unboundExtensionRequest &&
              target === undefined &&
              !snapshot.conversation.ephemeralTask;
            if (!explicitUnbound && !explicitRetarget && savedTabId !== target?.tabId) {
              throw domainError("PERMISSION_DENIED", "Run belongs to another tab");
            }
            const runOptions: { manual: true; allowRetarget?: true; unbound?: true } = {
              manual: true,
              ...(explicitRetarget && savedTabId !== target?.tabId ? { allowRetarget: true } : {}),
              ...(explicitUnbound && savedTabId !== undefined ? { unbound: true } : {}),
            };
            return success(
              request,
              await workflow.runQueuedInstruction(targetRunId, target, runOptions),
            );
          }
          if (request.method === "agent.queue.add") {
            const { content, researchMode, artifactIds } = QueueInstructionSchema.parse(
              request.params,
            );
            return success(
              request,
              await workflow.enqueueInstruction(targetRunId, content, researchMode, artifactIds),
            );
          }
          if (request.method === "agent.queue.update") {
            const { instructionId, content, researchMode } = QueueUpdateSchema.parse(
              request.params,
            );
            return success(
              request,
              await workflow.updateQueuedInstruction(
                targetRunId,
                instructionId,
                content,
                researchMode,
              ),
            );
          }
          if (request.method === "agent.queue.remove") {
            const { instructionId } = QueueItemSchema.parse(request.params);
            await workflow.removeQueuedInstruction(targetRunId, instructionId);
            return success(request, { removed: true });
          }
          if (request.method === "agent.queue.reorder") {
            const { instructionIds } = QueueReorderSchema.parse(request.params);
            return success(
              request,
              await workflow.reorderQueuedInstructions(targetRunId, instructionIds),
            );
          }
          if (request.method === "agent.queue.steer") {
            const { instructionId } = QueueItemSchema.parse(request.params);
            const canonical = workflow.getCanonicalSnapshot
              ? await workflow.getCanonicalSnapshot(runId)
              : undefined;
            await workflow.resumeAutomation(snapshot.conversation.id);
            await workflow.steerQueuedInstruction(canonical?.run.id ?? runId, instructionId);
            return success(request, { accepted: true });
          }
          if (request.method === "agent.steer") {
            const steer = SteerSchema.parse(request.params);
            const canonical = workflow.getCanonicalSnapshot
              ? await workflow.getCanonicalSnapshot(steer.runId)
              : undefined;
            await workflow.resumeAutomation(snapshot.conversation.id);
            workflow.steer(canonical?.run.id ?? steer.runId, steer.message, steer.artifactIds);
            return success(request, { accepted: true });
          }
          if (request.method === "agent.steer.interrupt") {
            const interrupted = workflow.interruptForSteering?.(targetRunId) ?? false;
            return success(request, { interrupted });
          }
          await workflow.stop(targetRunId, { kind: "user", code: "USER_STOPPED" });
          return success(request, { stopped: true });
        }
        default:
          throw domainError("NOT_FOUND", `Unknown agent RPC method: ${request.method}`);
      }
    } catch (error) {
      if (error instanceof z.ZodError) {
        const issue = error.issues
          .map((item) => `${item.path.join(".")}: ${item.message}`)
          .find((item) => item.trim());
        return failure(
          request,
          domainError("INVALID_MESSAGE", issue ? `参数无效：${issue}` : "参数无效，请检查后重试"),
        );
      }
      return failure(request, error);
    }
  };
}
