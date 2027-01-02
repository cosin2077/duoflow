import type { ModelProvider } from "@duoflow/agent-core";
import {
  AgentBehaviorSettingsSchema,
  type AgentRun,
  AgentRunSchema,
  type AgentRunSource,
  type AgentSessionSnapshot,
  type CanonicalMessage,
  CanonicalMessageSchema,
  type Conversation,
  ConversationIdSchema,
  ConversationModelSchema,
  ConversationSchema,
  compareConversationsForHistory,
  createId,
  domainError,
  MAX_PINNED_CONVERSATIONS,
  type MessageId,
  type PageTarget,
  PageTargetSchema,
  ProviderProfileSchema,
  type ReasoningEffort,
  ReasoningEffortSchema,
  ResearchAnchorIdSchema,
  RunIdSchema,
  type RunMode,
  RunModeSchema,
  SessionIdSchema,
  type ToolCall,
} from "@duoflow/contracts";
import { safeErrorMessage } from "../../platform/logging/safe-error";
import type { ConversationRepository } from "../../platform/storage/repositories";
import {
  gcUnreferencedTextBlobs,
  hydrateStoredMessages,
  type StoredMessageRecord,
} from "../../platform/storage/text-blobs";
import {
  type ConversationLeaseCoordinator,
  classifyConversationLeaseFailure,
} from "../supervisor/conversation-lease";
import type { KeyedRunLease } from "../supervisor/run-lease";
import { pickCanonicalConversationRun, selectCanonicalRunsByConversation } from "./canonical-run";
import { conversationFileSystemWorkspaceId, type FileSystemService } from "./file-system";
import {
  conversationFileReferences,
  invalidateForkFileCursors,
  remapForkFileReferences,
} from "./fork-file-references";
import { isDeepResearchRequest, stripDeepResearchCommand } from "./research-mode";
import { skillExecutionPrefix } from "./skill-execution";
import { taskOutcomeConversationPrefix } from "./task-outcome";
import { toolDiscoveryKey } from "./tool-discovery";
import { AUTO_STEER_PROMPT_MAX_CHARS } from "./workflow-auto-steering";
import { conversationPinnedPrefixKey, conversationSiteOrigin } from "./workflow-context";
import {
  type ActiveRun,
  type AgentWorkflowOptions,
  type AutoSteeringContinuation,
  defaultAgentSettings,
  type RestartConversationInput,
  terminalStatuses,
} from "./workflow-types";

export interface WorkflowConversationHost {
  options: AgentWorkflowOptions;
  conversations: ConversationRepository;
  fileSystem: FileSystemService;
  conversationLease: KeyedRunLease<Conversation["id"]>;
  durableConversationLease: ConversationLeaseCoordinator;
  active: Map<AgentRun["id"], ActiveRun>;
  now: () => number;
  defaultConversationMode(): Promise<RunMode | undefined>;
  getSnapshot(runId: AgentRun["id"]): Promise<AgentSessionSnapshot | undefined>;
  requireSnapshot(runId: AgentRun["id"]): Promise<AgentSessionSnapshot>;
  requireEditableSnapshot(runId: AgentRun["id"]): Promise<AgentSessionSnapshot>;
  getPendingApproval(runId: AgentRun["id"]): Promise<ToolCall | undefined>;
  listConversationRuns(conversationId: Conversation["id"]): Promise<AgentRun[]>;
  assertNoActiveManualLive(conversationId?: Conversation["id"], tabId?: number): void;
  assertAdmissionRevision(expected: Conversation): Promise<void>;
  createDraftRun(
    conversationId: Conversation["id"],
    target: PageTarget | undefined,
    now: number,
    source?: AgentRunSource,
    runId?: AgentRun["id"],
  ): Promise<AgentRun>;
  cloneMessages(
    source: readonly CanonicalMessage[],
    conversationId: Conversation["id"],
    now: number,
  ): CanonicalMessage[];
  launch(
    snapshot: AgentSessionSnapshot,
    provider: ModelProvider,
    mode: "start" | "recover" | "continue",
    initialAutoSteering?: AutoSteeringContinuation,
    transientMessages?: CanonicalMessage[],
    leaseAcquired?: boolean,
    timeBudgetMs?: number,
  ): void;
}

export class WorkflowConversationManager {
  private statusSummaryRunsInFlight: Promise<AgentRun[]> | undefined;
  private pinOperationChain: Promise<unknown> = Promise.resolve();

  constructor(private readonly host: WorkflowConversationHost) {}

  /** Titles for every non-ephemeral conversation. Trusted side panel only. */
  async listTaskTitles(): Promise<Array<{ runId: AgentRun["id"]; title?: string }>> {
    const [conversations, runs] = await Promise.all([
      this.host.options.database.conversations.toArray(),
      this.host.options.supervisor.listRuns(),
    ]);
    const latestRun = selectCanonicalRunsByConversation(runs);
    const titled: Array<{ runId: AgentRun["id"]; title?: string }> = [];
    for (const conversation of conversations) {
      if (conversation.ephemeralTask === true) continue;
      const run = latestRun.get(conversation.id);
      if (!run) continue;
      const title = await this.taskTitleFor(conversation);
      titled.push(title ? { runId: run.id, title } : { runId: run.id });
    }
    return titled;
  }

  private async taskTitleFor(conversation: Conversation): Promise<string | undefined> {
    if (
      (conversation.titleSource === "manual" || conversation.titleSource === "auto") &&
      conversation.title.trim()
    ) {
      return conversation.title;
    }
    const goal = conversation.agentStatus?.goal.trim();
    if (goal) return goal;
    const [firstUser] = await this.host.options.database.messages
      .where("conversationId")
      .equals(conversation.id)
      .filter((message) => message.role === "user" && message.content.trim().length > 0)
      .sortBy("createdAt");
    const text = firstUser?.content.replace(/\s+/g, " ").trim();
    if (!text) {
      return conversation.titleSource && conversation.titleSource !== "default"
        ? conversation.title
        : undefined;
    }
    const characters = Array.from(text);
    return characters.length > 20 ? `${characters.slice(0, 20).join("")}…` : text;
  }

  private listRunsForStatusSummary(): Promise<AgentRun[]> {
    if (this.statusSummaryRunsInFlight) return this.statusSummaryRunsInFlight;
    const pending = this.host.options.supervisor.listRuns().finally(() => {
      if (this.statusSummaryRunsInFlight === pending) {
        this.statusSummaryRunsInFlight = undefined;
      }
    });
    this.statusSummaryRunsInFlight = pending;
    return pending;
  }

  /**
   * Lightweight status summary for minimal in-page FAB and extension badge.
   * Never loads full conversation transcripts or message bodies.
   */
  async getStatusSummary(tabId?: number): Promise<{
    activeCount: number;
    approvalCount: number;
    uncertainCount: number;
    attentionRunId?: AgentRun["id"];
    tabActiveCount: number;
    tabStatus?: AgentRun["status"];
  }> {
    const runs = await this.listRunsForStatusSummary();
    const activeStatuses = new Set<AgentRun["status"]>([
      "running",
      "waiting_model",
      "waiting_tool",
      "waiting_document",
    ]);
    let activeCount = 0;
    let approvalCount = 0;
    let uncertainCount = 0;
    let tabActiveCount = 0;
    let tabStatus: AgentRun["status"] | undefined;
    let attentionRunId: AgentRun["id"] | undefined;
    const latestByConversation = selectCanonicalRunsByConversation(runs);
    for (const run of latestByConversation.values()) {
      const isActive = activeStatuses.has(run.status) && this.host.active.has(run.id);
      const isApproval =
        run.status === "paused" && (await this.host.getPendingApproval(run.id)) !== undefined;
      if (isActive) activeCount += 1;
      if (isApproval) {
        approvalCount += 1;
        attentionRunId ??= run.id;
      }
      if (run.status === "uncertain") {
        uncertainCount += 1;
        if (!attentionRunId) attentionRunId = run.id;
      }
      if (tabId !== undefined && run.target?.tabId === tabId) {
        const waitingBackgroundTab =
          run.activity?.phase === "tool" &&
          (run.activity.detail === "open_tab" ||
            run.activity.detail?.startsWith("open_tab · ") === true);
        if (isActive && !waitingBackgroundTab) tabActiveCount += 1;
        if (tabStatus === undefined) tabStatus = run.status;
      }
    }
    return {
      activeCount,
      approvalCount,
      uncertainCount,
      ...(attentionRunId === undefined ? {} : { attentionRunId }),
      tabActiveCount,
      ...(tabStatus === undefined ? {} : { tabStatus }),
    };
  }

  async listConversationSnapshots(
    tabId?: number,
    options?: { includeMessages?: boolean },
  ): Promise<AgentSessionSnapshot[]> {
    const allRuns = await this.host.options.supervisor.listRuns();
    const scopedRuns =
      tabId === undefined ? allRuns : allRuns.filter((run) => run.target?.tabId === tabId);
    const runs = [...selectCanonicalRunsByConversation(scopedRuns).values()];
    if (options?.includeMessages === false) {
      const storedConversations = await this.host.options.database.conversations.bulkGet(
        runs.map((run) => run.conversationId),
      );
      const summaries: AgentSessionSnapshot[] = [];
      for (let index = 0; index < runs.length; index += 1) {
        const run = runs[index];
        const rawConversation = storedConversations[index];
        if (!run || !rawConversation) continue;
        const parsed = ConversationSchema.safeParse(rawConversation);
        if (!parsed.success || parsed.data.ephemeralTask === true) continue;
        summaries.push({
          run,
          conversation: parsed.data,
          messages: [],
        });
      }
      return summaries.sort((left, right) =>
        compareConversationsForHistory(left.conversation, right.conversation),
      );
    }
    const snapshots = await Promise.all(
      runs.map((run) => this.host.getSnapshot(run.id).catch(() => undefined)),
    );
    return snapshots
      .filter(
        (snapshot): snapshot is AgentSessionSnapshot =>
          snapshot !== undefined && snapshot.conversation.ephemeralTask !== true,
      )
      .sort((left, right) => compareConversationsForHistory(left.conversation, right.conversation));
  }

  async searchConversationHistory(
    rawQuery: string,
  ): Promise<
    Array<{ runId: AgentRun["id"]; messageId?: CanonicalMessage["id"]; snippet: string }>
  > {
    const query = rawQuery.trim().toLocaleLowerCase();
    if (!query) return [];
    const summaries = await this.listConversationSnapshots(undefined, { includeMessages: false });
    const hits: Array<{
      runId: AgentRun["id"];
      messageId?: CanonicalMessage["id"];
      snippet: string;
    }> = [];
    for (const { run, conversation } of summaries) {
      const titleMatch = [conversation.title, conversation.siteOrigin, run.target?.url].some(
        (label) => label?.toLocaleLowerCase().includes(query),
      );
      if (titleMatch) {
        hits.push({ runId: run.id, snippet: "" });
        continue;
      }
      if (conversation.messageIds.length === 0) continue;
      const storedMessages = (await this.host.options.database.messages.bulkGet(
        conversation.messageIds,
      )) as Array<StoredMessageRecord | undefined>;
      const hydratedMessages = await hydrateStoredMessages(
        this.host.options.database,
        storedMessages.filter(
          (message): message is StoredMessageRecord =>
            message !== undefined && (message.role === "user" || message.role === "assistant"),
        ),
      );
      for (const message of hydratedMessages) {
        const text = message.content.replace(/\s+/gu, " ").trim();
        const matchIndex = text.toLocaleLowerCase().indexOf(query);
        if (matchIndex < 0) continue;
        const start = Math.max(0, matchIndex - 14);
        const end = Math.min(text.length, matchIndex + query.length + 48);
        hits.push({
          runId: run.id,
          messageId: message.id,
          snippet: `${start > 0 ? "…" : ""}${text.slice(start, end)}${end < text.length ? "…" : ""}`,
        });
        break;
      }
    }
    return hits;
  }

  async renameConversation(
    runId: AgentRun["id"],
    titleInput: string,
  ): Promise<AgentSessionSnapshot> {
    const title = titleInput.trim();
    if (!title) throw domainError("INVALID_MESSAGE", "Conversation title is required");
    const snapshot = await this.host.requireSnapshot(runId);
    return this.host.conversationLease.run(snapshot.conversation.id, async () => {
      const current = await this.host.requireSnapshot(runId);
      const conversation = ConversationSchema.parse({
        ...current.conversation,
        title: title.slice(0, 200),
        titleSource: "manual",
        updatedAt: this.host.now(),
        revision: current.conversation.revision + 1,
      });
      await this.host.conversations.save(conversation, current.messages, {
        expectedRevision: current.conversation.revision,
      });
      return { ...current, conversation };
    });
  }

  async pinConversation(runId: AgentRun["id"], pinned: boolean): Promise<AgentSessionSnapshot> {
    const task = this.pinOperationChain.then(async () => {
      const snapshot = await this.host.requireSnapshot(runId);
      return this.host.conversationLease.run(snapshot.conversation.id, async () => {
        const current = await this.host.requireSnapshot(runId);
        const alreadyPinned = current.conversation.pinnedAt !== undefined;
        if (pinned === alreadyPinned) {
          return current;
        }
        if (pinned) {
          const allConversations = await this.host.options.database.conversations.toArray();
          const pinnedCount = allConversations.filter((entry) => {
            const parsed = ConversationSchema.safeParse(entry);
            return (
              parsed.success &&
              parsed.data.ephemeralTask !== true &&
              parsed.data.id !== current.conversation.id &&
              parsed.data.pinnedAt !== undefined
            );
          }).length;
          if (pinnedCount >= MAX_PINNED_CONVERSATIONS) {
            throw domainError(
              "INVALID_MESSAGE",
              `最多支持置顶 ${MAX_PINNED_CONVERSATIONS} 个会话，请先取消其他置顶会话`,
            );
          }
        }
        const { pinnedAt: _previousPinnedAt, ...restConversation } = current.conversation;
        const now = this.host.now();
        const conversation = ConversationSchema.parse({
          ...restConversation,
          ...(pinned ? { pinnedAt: now } : {}),
          updatedAt: now,
          revision: current.conversation.revision + 1,
        });
        await this.host.conversations.save(conversation, current.messages, {
          expectedRevision: current.conversation.revision,
        });
        return { ...current, conversation };
      });
    });
    this.pinOperationChain = task.catch(() => undefined);
    return task;
  }

  private async requireHeader(runId: AgentRun["id"]) {
    const run = await this.host.options.supervisor.getRun(runId);
    if (!run) throw domainError("NOT_FOUND", "Run not found");
    const conversation = await this.host.conversations.getHeader(run.conversationId);
    if (!conversation) throw domainError("NOT_FOUND", "Conversation not found");
    return { run, conversation };
  }

  async getAutoSteeringPrompt(
    runId: AgentRun["id"],
  ): Promise<{ text: string; source: "session" | "global" | "builtin" }> {
    const snapshot = await this.requireHeader(runId);
    const settings = AgentBehaviorSettingsSchema.parse(
      (await this.host.options.loadAgentSettings?.()) ?? defaultAgentSettings,
    );
    const sessionPrompt = snapshot.conversation.autoSteerPrompt?.trim() ?? "";
    if (sessionPrompt && [...sessionPrompt].length <= AUTO_STEER_PROMPT_MAX_CHARS) {
      return { text: sessionPrompt, source: "session" };
    }
    const globalPrompt = settings.autoSteerPrompt.trim();
    if (globalPrompt) return { text: globalPrompt, source: "global" };
    return { text: "", source: "builtin" };
  }

  async setAutoSteeringPrompt(
    runId: AgentRun["id"],
    promptInput: string | undefined,
  ): Promise<AgentSessionSnapshot> {
    const prompt = String(promptInput ?? "").trim();
    if ([...prompt].length > AUTO_STEER_PROMPT_MAX_CHARS) {
      throw domainError("INVALID_MESSAGE", "Auto Steering 提示词最多 4000 个字符");
    }
    const snapshot = await this.host.requireSnapshot(runId);
    return this.host.conversationLease.run(snapshot.conversation.id, async () => {
      const current = await this.host.requireSnapshot(runId);
      const conversation = ConversationSchema.parse({
        ...current.conversation,
        ...(prompt ? { autoSteerPrompt: prompt } : {}),
        ...(prompt ? {} : { autoSteerPrompt: undefined }),
        updatedAt: this.host.now(),
        revision: current.conversation.revision + 1,
      });
      await this.host.conversations.save(conversation, current.messages, {
        expectedRevision: current.conversation.revision,
      });
      return { ...current, conversation };
    });
  }

  async getConversationModel(
    runId: AgentRun["id"],
  ): Promise<{ model: string; defaultModel: string; source: "session" | "default" }> {
    const snapshot = await this.requireHeader(runId);
    const profile = await this.host.options.loadProviderProfile(
      undefined,
      snapshot.run.target?.url,
    );
    return {
      model: snapshot.conversation.modelOverride ?? profile.model,
      defaultModel: profile.model,
      source: snapshot.conversation.modelOverride ? "session" : "default",
    };
  }

  async setConversationPermission(
    runId: AgentRun["id"],
    input: RunMode | undefined,
  ): Promise<AgentSessionSnapshot> {
    const mode = input === undefined ? undefined : RunModeSchema.parse(input);
    const initial = await this.host.requireSnapshot(runId);
    return this.host.conversationLease.run(initial.conversation.id, async () => {
      await this.host.requireEditableSnapshot(runId);
      const database = this.host.options.database;
      await database.transaction(
        "rw",
        [database.conversations, database.runs, database.conversationLeases],
        async () => {
          const related = await database.runs
            .where("conversationId")
            .equals(initial.conversation.id)
            .toArray();
          if (
            related.some(
              (run) =>
                this.host.active.has(run.id) ||
                (run.status !== "created" && !terminalStatuses.has(run.status)) ||
                (run.status === "created" &&
                  (run.providerModel !== undefined || run.fullAccessEnabled !== undefined)) ||
                run.activity?.phase === "steering" ||
                run.activity?.phase === "compacting",
            )
          )
            throw domainError("CONVERSATION_BUSY", "请在当前任务结束后修改会话权限");
          const lease = await database.conversationLeases.get(initial.conversation.id);
          if (lease && lease.expiresAt > this.host.now())
            throw domainError("CONVERSATION_BUSY", "会话正在由其他任务使用");
          const current = await database.conversations.get(initial.conversation.id);
          if (!current) throw domainError("NOT_FOUND", "会话不存在");
          await database.conversations.put(
            ConversationSchema.parse({
              ...current,
              executionMode: mode,
              updatedAt: this.host.now(),
              revision: current.revision + 1,
            }),
          );
        },
      );
      try {
        await this.host.options.saveDefaultConversationExecutionMode?.(mode ?? "inherit");
      } catch {
        throw domainError(
          "INVALID_CONFIGURATION",
          "当前会话权限已保存，但新会话默认权限保存失败，请重试",
        );
      }
      return this.host.requireSnapshot(runId);
    });
  }

  async setConversationModel(
    runId: AgentRun["id"],
    modelInput: string | undefined,
  ): Promise<AgentSessionSnapshot> {
    const model = modelInput?.trim();
    if (
      model !== undefined &&
      (!ConversationModelSchema.safeParse(model).success || model.startsWith("--"))
    )
      throw domainError(
        "INVALID_MESSAGE",
        "模型名不能为空、不能包含控制字符，最多200个字符；恢复默认请用 /model --clear",
      );
    const run = await this.host.options.supervisor.getRun(runId);
    if (!run) throw domainError("NOT_FOUND", "Run not found");
    return this.host.conversationLease.run(run.conversationId, async () => {
      const current = await this.host.requireSnapshot(runId);
      const conversation = ConversationSchema.parse({
        ...current.conversation,
        modelOverride: model,
        updatedAt: this.host.now(),
        revision: current.conversation.revision + 1,
      });
      await this.host.options.database.transaction(
        "rw",
        this.host.options.database.conversations,
        async () => {
          const stored = await this.host.options.database.conversations.get(conversation.id);
          if (!stored || stored.revision !== current.conversation.revision) {
            throw domainError("STALE_TARGET", "会话状态已更新，请重试");
          }
          await this.host.options.database.conversations.put(conversation);
        },
      );
      return { ...current, conversation };
    });
  }

  async setConversationReasoningEffort(
    runId: AgentRun["id"],
    effortInput: ReasoningEffort | undefined,
  ): Promise<AgentSessionSnapshot> {
    const effort = effortInput === undefined ? undefined : ReasoningEffortSchema.parse(effortInput);
    const run = await this.host.options.supervisor.getRun(runId);
    if (!run) throw domainError("NOT_FOUND", "Run not found");
    return this.host.conversationLease.run(run.conversationId, async () => {
      const current = await this.host.requireSnapshot(runId);
      const conversation = ConversationSchema.parse({
        ...current.conversation,
        ...(effort === undefined ? { reasoningEffort: undefined } : { reasoningEffort: effort }),
        updatedAt: this.host.now(),
        revision: current.conversation.revision + 1,
      });
      await this.host.options.database.transaction(
        "rw",
        this.host.options.database.conversations,
        async () => {
          const stored = await this.host.options.database.conversations.get(conversation.id);
          if (!stored || stored.revision !== current.conversation.revision) {
            throw domainError("STALE_TARGET", "会话状态已更新，请重试");
          }
          await this.host.options.database.conversations.put(conversation);
        },
      );
      return { ...current, conversation };
    });
  }

  async retryConversationSave(runId: AgentRun["id"]): Promise<AgentSessionSnapshot> {
    const snapshot = await this.host.requireSnapshot(runId);
    if (snapshot.run.taskError?.retry.kind !== "save") {
      throw domainError("INVALID_CONFIGURATION", "Run does not have a retryable save failure");
    }
    if (this.host.active.has(runId)) {
      throw domainError("INVALID_CONFIGURATION", "An active run cannot retry its final save");
    }
    return this.host.conversationLease.run(snapshot.conversation.id, async () => {
      const acquired = await this.host.durableConversationLease.acquire(
        snapshot.conversation.id,
        "running",
      );
      if (!acquired) {
        throw domainError(
          "INVALID_CONFIGURATION",
          "Conversation is currently owned by another task",
        );
      }
      try {
        const authority = this.host.durableConversationLease.authority(snapshot.conversation.id);
        const aggregate = await this.host.conversations.get(snapshot.conversation.id);
        if (!authority || !aggregate) {
          throw domainError("INTERNAL", "Conversation save state is unavailable");
        }
        await this.host.conversations.save(aggregate.conversation, aggregate.messages, {
          lease: authority,
        });
        if (!(await this.host.durableConversationLease.release(snapshot.conversation.id))) {
          await this.host.options.supervisor.transition(runId, "task_error_recorded", {
            taskError: {
              message: "会话已保存，但运行租约释放未确认",
              at: this.host.now(),
              retry: { kind: "source" },
            },
          });
          throw domainError("INTERNAL", "Conversation lease release was not confirmed");
        }
        const run = await this.host.options.supervisor.transition(runId, "task_error_cleared");
        return { run, conversation: aggregate.conversation, messages: aggregate.messages };
      } catch (error) {
        this.host.durableConversationLease.abandon(snapshot.conversation.id);
        throw error;
      }
    });
  }

  async dismissTaskError(runId: AgentRun["id"]): Promise<AgentSessionSnapshot> {
    const snapshot = await this.host.requireSnapshot(runId);
    if (!snapshot.run.taskError) return snapshot;
    const run = await this.host.options.supervisor.transition(runId, "task_error_cleared");
    return { ...snapshot, run };
  }

  async forkConversation(
    runId: AgentRun["id"],
    messageId: MessageId,
    targetInput: PageTarget | undefined,
  ): Promise<AgentSessionSnapshot> {
    const initial = await this.host.requireEditableSnapshot(runId);
    return this.host.conversationLease.run(initial.conversation.id, () =>
      this.forkConversationLocked(runId, messageId, targetInput),
    );
  }

  private async forkConversationLocked(
    runId: AgentRun["id"],
    messageId: MessageId,
    targetInput: PageTarget | undefined,
  ): Promise<AgentSessionSnapshot> {
    const snapshot = await this.host.requireEditableSnapshot(runId);
    const index = snapshot.messages.findIndex((message) => message.id === messageId);
    if (index < 0 || snapshot.messages[index]?.role !== "assistant") {
      throw domainError(
        "INVALID_MESSAGE",
        "A conversation can only fork from an assistant message",
      );
    }
    const target = targetInput === undefined ? undefined : PageTargetSchema.parse(targetInput);
    const now = this.host.now();
    const conversationId = ConversationIdSchema.parse(createId("conversation"));
    const prefix = snapshot.messages.slice(0, index + 1);
    const siteOrigin = conversationSiteOrigin(target?.url);
    const sourceWorkspaceId = conversationFileSystemWorkspaceId(
      snapshot.conversation.id,
      snapshot.conversation.siteOrigin,
    );
    const targetWorkspaceId = conversationFileSystemWorkspaceId(conversationId, siteOrigin);
    const fileRefs = conversationFileReferences(prefix, sourceWorkspaceId);
    let messages: CanonicalMessage[];
    let conversation: Conversation;
    let copiedFileVersionCount = 0;
    const forkedRunId = RunIdSchema.parse(createId("run"));
    try {
      const copiedFiles = await this.host.fileSystem.copyReferencedFiles(
        sourceWorkspaceId,
        targetWorkspaceId,
        fileRefs,
      );
      copiedFileVersionCount = copiedFiles.copiedVersionCount;
      messages = this.host.cloneMessages(prefix, conversationId, now);
      remapForkFileReferences(messages, copiedFiles.fileRefAliases);
      invalidateForkFileCursors(messages);
      conversation = ConversationSchema.parse({
        id: conversationId,
        currentRunId: forkedRunId,
        title: `${snapshot.conversation.title.slice(0, 193)} · 分支`,
        titleSource: "system",
        ...(siteOrigin === undefined ? {} : { siteOrigin }),
        ...(snapshot.conversation.sharedTaskId === undefined
          ? {}
          : { sharedTaskId: snapshot.conversation.sharedTaskId }),
        ...(snapshot.conversation.modelOverride
          ? { modelOverride: snapshot.conversation.modelOverride }
          : {}),
        executionMode: await this.host.defaultConversationMode(),
        messageIds: messages.map(({ id }) => id),
        createdAt: now,
        updatedAt: now,
        revision: messages.length,
      });
      await this.host.conversations.save(conversation, messages);
    } catch (error) {
      if (copiedFileVersionCount > 0) {
        try {
          if (!(await this.host.conversations.get(conversationId))) {
            await this.host.fileSystem.clearWorkspace({ workspaceId: targetWorkspaceId });
          }
        } catch (rollbackError) {
          throw new AggregateError(
            [error, rollbackError],
            "Conversation fork failed and its FileSystem workspace could not be rolled back",
          );
        }
      }
      throw error;
    }
    const run = await this.host.createDraftRun(conversation.id, target, now, "user", forkedRunId);
    await this.pruneConversations(conversation.id);
    return { run, conversation, messages };
  }

  async restartConversation(
    runId: AgentRun["id"],
    messageId: MessageId,
    input: RestartConversationInput,
    targetInput: PageTarget | undefined,
  ): Promise<AgentSessionSnapshot> {
    const initial = await this.host.requireEditableSnapshot(runId);
    return this.host.conversationLease.run(initial.conversation.id, () =>
      this.restartConversationLocked(runId, messageId, input, targetInput),
    );
  }

  private async restartConversationLocked(
    runId: AgentRun["id"],
    messageId: MessageId,
    input: RestartConversationInput,
    targetInput: PageTarget | undefined,
  ): Promise<AgentSessionSnapshot> {
    const initial = await this.host.requireEditableSnapshot(runId);
    this.host.assertNoActiveManualLive(
      initial.conversation.id,
      targetInput?.tabId ?? initial.run.target?.tabId,
    );
    const target = targetInput === undefined ? undefined : PageTargetSchema.parse(targetInput);
    if (target !== undefined && !target.documentId) {
      throw domainError("STALE_TARGET", "The page document is not registered");
    }
    const profile = ProviderProfileSchema.parse({
      ...(await this.host.options.loadProviderProfile(undefined, target?.url)),
      ...(initial.conversation.modelOverride ? { model: initial.conversation.modelOverride } : {}),
    });
    const settings = AgentBehaviorSettingsSchema.parse({
      ...defaultAgentSettings,
      ...(await this.host.options.loadAgentSettings?.()),
    });
    const provider = this.host.options.createProvider(profile);
    const acquired = await this.host.durableConversationLease.acquire(
      initial.conversation.id,
      "running",
    );
    if (!acquired) {
      const failure = classifyConversationLeaseFailure(
        this.host.durableConversationLease.leaseFailure(initial.conversation.id),
      );
      throw domainError(
        failure === "storage-error" ? "INTERNAL" : "INVALID_CONFIGURATION",
        failure === "storage-error"
          ? "Conversation lease state could not be confirmed"
          : "Conversation is currently owned by another task",
      );
    }

    try {
      const conversationRuns = await this.host.listConversationRuns(initial.conversation.id);
      const otherRuns = conversationRuns.filter((run) => run.id !== initial.run.id);
      if (
        otherRuns.some((run) => this.host.active.has(run.id) || !terminalStatuses.has(run.status))
      ) {
        throw domainError("INVALID_CONFIGURATION", "The conversation already has an active run");
      }
      const canonicalRun =
        pickCanonicalConversationRun(conversationRuns, initial.conversation.id) ?? initial.run;
      const snapshot = await this.host.requireEditableSnapshot(canonicalRun.id);

      const selectedIndex = snapshot.messages.findIndex((message) => message.id === messageId);
      if (selectedIndex < 0) throw domainError("NOT_FOUND", "Conversation message not found");
      let userIndex = selectedIndex;
      let prompt: string;
      if (input.action === "edit") {
        if (snapshot.messages[selectedIndex]?.role !== "user") {
          throw domainError("INVALID_MESSAGE", "Only user messages can be edited");
        }
        if (snapshot.messages[selectedIndex]?.kind === "background-tab-outcome") {
          throw domainError("INVALID_MESSAGE", "系统生成的后台任务结果不能编辑");
        }
        prompt = input.prompt.trim();
      } else {
        if (snapshot.messages[selectedIndex]?.role === "assistant") {
          userIndex = -1;
          for (let index = selectedIndex - 1; index >= 0; index -= 1) {
            if (snapshot.messages[index]?.role === "user") {
              userIndex = index;
              break;
            }
          }
        } else if (
          snapshot.messages[selectedIndex]?.role !== "user" ||
          snapshot.messages[selectedIndex]?.kind === "background-tab-outcome"
        ) {
          throw domainError("INVALID_MESSAGE", "Only conversation messages can be regenerated");
        }
        if (userIndex < 0) {
          throw domainError("INVALID_MESSAGE", "No user message precedes this reply");
        }
        prompt = snapshot.messages[userIndex]?.content ?? "";
      }
      if (!prompt) throw domainError("INVALID_MESSAGE", "Conversation prompt is required");

      const existingUserMessage = snapshot.messages[userIndex];
      if (existingUserMessage?.role !== "user") {
        throw domainError("INVALID_MESSAGE", "Conversation prompt message is unavailable");
      }
      const now = this.host.now();
      const researchMode =
        isDeepResearchRequest(prompt) ||
        (input.action === "regenerate" && initial.run.researchMode === true);
      const userPrompt = stripDeepResearchCommand(prompt);
      const acceptedUserMessage =
        input.action === "edit"
          ? CanonicalMessageSchema.parse({
              ...existingUserMessage,
              content: userPrompt || "请先询问我本次研究的主题，不要猜测。",
              updatedAt: now,
            })
          : existingUserMessage;
      const messages = [...snapshot.messages.slice(0, userIndex), acceptedUserMessage];
      const nextRunId = RunIdSchema.parse(createId("run"));
      const conversation = ConversationSchema.parse({
        ...snapshot.conversation,
        currentRunId: nextRunId,
        messageIds: messages.map(({ id }) => id),
        updatedAt: now,
        revision: snapshot.conversation.revision + 1,
      });
      const runSeed = AgentRunSchema.parse({
        id: nextRunId,
        sessionId: SessionIdSchema.parse(createId("session")),
        conversationId: conversation.id,
        mode: snapshot.conversation.executionMode ?? settings.executionMode,
        fullAccessEnabled:
          (snapshot.conversation.executionMode === undefined ||
            snapshot.conversation.executionMode === "autonomous") &&
          settings.fullAccessEnabled &&
          (snapshot.conversation.executionMode ?? settings.executionMode) !== "read_only",
        status: "created",
        ...(researchMode ? { researchMode: true } : {}),
        ...(target === undefined ? { contextScope: "unbound" as const } : { target }),
        providerProfileId: profile.id,
        providerModel: profile.model,
        revision: 0,
        eventSequence: 0,
        createdAt: now,
        updatedAt: now,
      });
      const authority = this.host.durableConversationLease.authority(conversation.id);
      if (!authority) throw domainError("INTERNAL", "Conversation lease authority is missing");
      const run = await this.host.options.database.transaction(
        "rw",
        [
          this.host.options.database.conversations,
          this.host.options.database.messages,
          this.host.options.database.textBlobs,
          this.host.options.database.runs,
          this.host.options.database.runEvents,
          this.host.options.database.conversationLeases,
        ],
        async () => {
          await this.host.assertAdmissionRevision(snapshot.conversation);
          await this.host.conversations.save(conversation, messages, { lease: authority });
          return this.host.options.supervisor.createRun(runSeed);
        },
      );
      const restarted = { run, conversation, messages };
      this.host.launch(restarted, provider, "start", undefined, [], true);
      return restarted;
    } catch (error) {
      try {
        await this.host.durableConversationLease.release(initial.conversation.id);
      } catch {
        this.host.durableConversationLease.abandon(initial.conversation.id);
      }
      throw error;
    }
  }

  async deleteConversation(runId: AgentRun["id"]): Promise<void> {
    let snapshot: AgentSessionSnapshot;
    try {
      snapshot = await this.host.requireEditableSnapshot(runId);
    } catch (error) {
      // Allow deleting a conversation whose stored messages are corrupted or missing,
      // as long as there is no live in-memory executor or active conversation lease.
      const errorCode =
        typeof error === "object" && error !== null && "code" in error
          ? (error as { code?: unknown }).code
          : undefined;
      if (
        this.host.active.has(runId) ||
        errorCode === "CONVERSATION_BUSY" ||
        errorCode === "INVALID_CONFIGURATION"
      ) {
        throw error;
      }
      const rawRun = await this.host.options.database.runs.get(runId);
      if (!rawRun) throw error;
      const conversationId = rawRun.conversationId;
      const relatedRuns = await this.host.options.database.runs
        .where("conversationId")
        .equals(conversationId)
        .toArray();
      if (relatedRuns.some((run) => this.host.active.has(run.id))) {
        throw domainError("INVALID_CONFIGURATION", "The active conversation cannot be deleted");
      }
      await this.host.options.database.transaction(
        "rw",
        [
          this.host.options.database.conversations,
          this.host.options.database.messages,
          this.host.options.database.runs,
          this.host.options.database.runEvents,
          this.host.options.database.toolCalls,
          this.host.options.database.globalState,
        ],
        async () => {
          await this.host.options.database.globalState.delete(toolDiscoveryKey(conversationId));
          await this.host.options.database.globalState.delete(
            conversationPinnedPrefixKey(conversationId),
          );
          await this.host.options.database.messages
            .where("conversationId")
            .equals(conversationId)
            .delete();
          await this.host.options.database.conversations.delete(conversationId);
          for (const run of relatedRuns) {
            await this.host.options.database.runEvents.where("runId").equals(run.id).delete();
            await this.host.options.database.toolCalls.where("runId").equals(run.id).delete();
            await this.host.options.database.runs.delete(run.id);
          }
        },
      );
      return;
    }
    await this.host.conversationLease.run(snapshot.conversation.id, async () => {
      const current = await this.host.requireEditableSnapshot(runId);
      const relatedRuns = (await this.host.options.supervisor.listRuns()).filter(
        (run) => run.conversationId === current.conversation.id,
      );
      if (
        relatedRuns.some(
          (run) =>
            this.host.active.has(run.id) ||
            (run.status === "paused" && !terminalStatuses.has(run.status)),
        )
      ) {
        throw domainError("INVALID_CONFIGURATION", "The active conversation cannot be deleted");
      }
      // Orphaned non-terminal runs (e.g. left in waiting_model after a service worker restart
      // with no live in-memory executor) must still be deletable so users are never stuck.
      await this.removeConversationAggregate(current, relatedRuns);
    });
  }

  async renameConversationById(
    conversationId: Conversation["id"],
    title: string,
    expectedRevision: number,
  ): Promise<Conversation> {
    const normalizedTitle = title.trim().slice(0, 200);
    if (!normalizedTitle)
      throw domainError("INVALID_MESSAGE", "Conversation title cannot be empty");
    return this.host.conversationLease.run(conversationId, async () => {
      const current = await this.host.conversations.get(conversationId);
      if (!current) throw domainError("NOT_FOUND", "Conversation not found");
      if (current.conversation.revision !== expectedRevision) {
        throw domainError("REVISION_CONFLICT", "revision conflict", false, {
          actualRevision: current.conversation.revision,
        });
      }
      const renamed = ConversationSchema.parse({
        ...current.conversation,
        title: normalizedTitle,
        titleSource: "manual",
        revision: current.conversation.revision + 1,
        updatedAt: this.host.now(),
      });
      await this.host.conversations.save(renamed, current.messages, {
        expectedRevision: current.conversation.revision,
      });
      return renamed;
    });
  }

  async deleteConversationById(
    conversationId: Conversation["id"],
    expectedRevision: number,
  ): Promise<void> {
    await this.host.conversationLease.run(conversationId, async () => {
      const snapshot = await this.host.conversations.get(conversationId);
      if (!snapshot) throw domainError("NOT_FOUND", "Conversation not found");
      if (snapshot.conversation.revision !== expectedRevision) {
        throw domainError("REVISION_CONFLICT", "revision conflict", false, {
          actualRevision: snapshot.conversation.revision,
        });
      }
      const relatedRuns = (await this.host.options.supervisor.listRuns()).filter(
        (run) => run.conversationId === conversationId,
      );
      if (
        relatedRuns.some(
          (run) =>
            this.host.active.has(run.id) ||
            (run.status === "paused" && !terminalStatuses.has(run.status)),
        )
      ) {
        throw domainError("CONVERSATION_BUSY", "The active conversation cannot be deleted");
      }
      await this.removeConversationAggregate(snapshot, relatedRuns);
    });
  }

  async deleteAnchoredConversationById(
    anchorId: string,
    conversationId: Conversation["id"],
    expectedRevision: number,
  ): Promise<void> {
    await this.host.conversationLease.run(conversationId, async () => {
      const snapshot = await this.host.conversations.get(conversationId);
      if (!snapshot) throw domainError("NOT_FOUND", "Conversation not found");
      if (snapshot.conversation.revision !== expectedRevision) {
        throw domainError("REVISION_CONFLICT", "revision conflict", false, {
          actualRevision: snapshot.conversation.revision,
        });
      }
      const anchor = await this.host.options.database.researchAnchors.get(
        ResearchAnchorIdSchema.parse(anchorId),
      );
      if (anchor?.kind !== "agent" || anchor.conversationId !== conversationId) {
        throw domainError("NOT_FOUND", "Conversation anchor not found");
      }
      const relatedRuns = (await this.host.options.supervisor.listRuns()).filter(
        (run) => run.conversationId === conversationId,
      );
      if (
        relatedRuns.some(
          (run) =>
            this.host.active.has(run.id) ||
            (run.status === "paused" && !terminalStatuses.has(run.status)),
        )
      ) {
        throw domainError("CONVERSATION_BUSY", "The active conversation cannot be deleted");
      }
      await this.removeConversationAggregate(snapshot, relatedRuns, {
        anchorId,
        expectedRevision,
      });
    });
  }

  async discardDraft(runId: AgentRun["id"]): Promise<void> {
    const snapshot = await this.host.requireEditableSnapshot(runId);
    await this.host.conversationLease.run(snapshot.conversation.id, async () => {
      const current = await this.host.requireEditableSnapshot(runId);
      if (current.run.status !== "created") {
        throw domainError("INVALID_CONFIGURATION", "Only an unstarted Draft Run can be discarded");
      }
      await this.host.options.supervisor.deleteDraft(runId);
    });
  }

  private async removeConversationAggregate(
    snapshot: Pick<AgentSessionSnapshot, "conversation" | "messages">,
    relatedRuns: readonly AgentRun[],
    guard?: { anchorId: string; expectedRevision: number },
  ): Promise<void> {
    let removedResearchAnchors: Array<{ id: string; pageKey: string }> = [];
    const runIds = relatedRuns.map(({ id }) => id);
    const queuedInstructionIds = await this.host.options.database.queuedInstructions
      .where("conversationId")
      .equals(snapshot.conversation.id)
      .primaryKeys();
    await this.host.options.database.transaction(
      "rw",
      [
        this.host.options.database.runs,
        this.host.options.database.runEvents,
        this.host.options.database.toolCalls,
        this.host.options.database.subAgentRuns,
        this.host.options.database.approvalGrants,
        this.host.options.database.toolVariables,
        this.host.options.database.crossPageMailbox,
        this.host.options.database.queuedInstructions,
        this.host.options.database.queueClaims,
        this.host.options.database.conversations,
        this.host.options.database.messages,
        this.host.options.database.artifacts,
        this.host.options.database.artifactBlobs,
        this.host.options.database.researchAnchors,
        this.host.options.database.globalState,
      ],
      async () => {
        await this.host.options.database.globalState
          .where("key")
          .startsWith(taskOutcomeConversationPrefix(snapshot.conversation.id))
          .delete();
        await this.host.options.database.globalState
          .where("key")
          .startsWith(skillExecutionPrefix(snapshot.conversation.id))
          .delete();
        await this.host.options.database.globalState.delete(
          toolDiscoveryKey(snapshot.conversation.id),
        );
        await this.host.options.database.globalState.delete(
          conversationPinnedPrefixKey(snapshot.conversation.id),
        );
        if (guard) {
          const [current, anchor] = await Promise.all([
            this.host.options.database.conversations.get(snapshot.conversation.id),
            this.host.options.database.researchAnchors.get(
              ResearchAnchorIdSchema.parse(guard.anchorId),
            ),
          ]);
          const revision = current ? ConversationSchema.parse(current).revision : 0;
          if (revision !== guard.expectedRevision) {
            throw domainError("REVISION_CONFLICT", "revision conflict", false, {
              actualRevision: revision,
            });
          }
          if (anchor?.kind !== "agent" || anchor.conversationId !== snapshot.conversation.id) {
            throw domainError("REVISION_CONFLICT", "Conversation anchor changed", false, {
              actualRevision: revision,
            });
          }
        }
        const runEvents =
          runIds.length === 0
            ? []
            : await this.host.options.database.runEvents.where("runId").anyOf(runIds).toArray();
        const toolCalls =
          runIds.length === 0
            ? []
            : await this.host.options.database.toolCalls.where("runId").anyOf(runIds).toArray();
        const grants =
          runIds.length === 0
            ? []
            : await this.host.options.database.approvalGrants
                .where("runId")
                .anyOf(runIds)
                .toArray();
        const toolVariables = await this.host.options.database.toolVariables
          .where("conversationId")
          .equals(snapshot.conversation.id)
          .toArray();
        const subAgentRuns = await this.host.options.database.subAgentRuns
          .where("ownerConversationId")
          .equals(snapshot.conversation.id)
          .toArray();
        const mailboxEntries =
          runIds.length === 0
            ? []
            : await this.host.options.database.crossPageMailbox
                .where("sourceRunId")
                .anyOf(runIds)
                .toArray();
        const artifactIds = new Set([
          ...snapshot.messages.flatMap((message) => message.artifactIds),
          ...snapshot.messages.flatMap((message) => message.modelArtifactIds),
          ...subAgentRuns.flatMap((run) =>
            run.messages.flatMap((message) => [
              ...message.artifactIds,
              ...message.modelArtifactIds,
            ]),
          ),
          ...toolCalls.flatMap((call) => call.artifactIds),
        ]);

        await this.host.options.database.runEvents.bulkDelete(runEvents.map(({ id }) => id));
        await this.host.options.database.toolCalls.bulkDelete(toolCalls.map(({ id }) => id));
        await this.host.options.database.subAgentRuns.bulkDelete(subAgentRuns.map(({ id }) => id));
        await this.host.options.database.approvalGrants.bulkDelete(grants.map(({ id }) => id));
        await this.host.options.database.toolVariables.bulkDelete(
          toolVariables.map(({ id }) => id),
        );
        await this.host.options.database.crossPageMailbox.bulkDelete(
          mailboxEntries.map(({ id }) => id),
        );
        await this.host.options.database.queuedInstructions.bulkDelete(queuedInstructionIds);
        await this.host.options.database.queueClaims.delete(snapshot.conversation.id);
        await this.host.options.database.messages.bulkDelete(snapshot.conversation.messageIds);
        removedResearchAnchors = await this.host.options.database.researchAnchors
          .where("conversationId")
          .equals(snapshot.conversation.id)
          .toArray()
          .then((records) => records.map(({ id, pageKey }) => ({ id, pageKey })));
        await this.host.options.database.researchAnchors
          .where("conversationId")
          .equals(snapshot.conversation.id)
          .delete();
        await this.host.options.database.conversations.delete(snapshot.conversation.id);
        await this.host.options.database.runs.bulkDelete(runIds);

        if (artifactIds.size === 0) return;
        const [remainingMessages, remainingToolCalls] = await Promise.all([
          this.host.options.database.messages.toArray(),
          this.host.options.database.toolCalls.toArray(),
        ]);
        const retainedArtifactIds = new Set([
          ...remainingMessages.flatMap((message) => message.artifactIds),
          ...remainingMessages.flatMap((message) => message.modelArtifactIds),
          ...remainingToolCalls.flatMap((call) => call.artifactIds),
        ]);
        const orphanedArtifacts = (
          await this.host.options.database.artifacts.bulkGet([...artifactIds])
        ).filter(
          (artifact): artifact is NonNullable<typeof artifact> =>
            artifact !== undefined && !retainedArtifactIds.has(artifact.id),
        );
        await this.host.options.database.artifacts.bulkDelete(
          orphanedArtifacts.map(({ id }) => id),
        );
        for (const sha256 of new Set(orphanedArtifacts.map(({ sha256 }) => sha256))) {
          if (
            (await this.host.options.database.artifacts.where("sha256").equals(sha256).count()) ===
            0
          ) {
            await this.host.options.database.artifactBlobs.delete(sha256);
          }
        }
      },
    );
    if (removedResearchAnchors.length > 0) {
      try {
        await this.host.options.onResearchAnchorsRemoved?.(removedResearchAnchors);
      } catch (error) {
        console.warn(
          "[duoflow] Failed to clear removed research anchors from live pages",
          safeErrorMessage(error, "Research anchor page cleanup failed"),
        );
      }
    }
    try {
      await gcUnreferencedTextBlobs(this.host.options.database);
    } catch {
      // Best-effort text blob GC after conversation deletion.
    }
  }

  async enforceConversationLimit(
    maxConversations: number,
    protectedConversationId?: Conversation["id"],
  ): Promise<number> {
    let removedCount = 0;
    const conversations = (
      await this.host.options.database.conversations.orderBy("updatedAt").toArray()
    ).filter((conversation) => conversation.ephemeralTask !== true);
    let excess = conversations.length - maxConversations;
    if (excess <= 0) return removedCount;

    for (const conversation of conversations) {
      if (excess <= 0) break;
      if (conversation.id === protectedConversationId || conversation.pinnedAt !== undefined) {
        continue;
      }
      const removed = await this.host.conversationLease.run(conversation.id, async () => {
        if (conversation.id === protectedConversationId) return false;
        const latest = await this.host.conversations.get(conversation.id);
        if (!latest || latest.conversation.pinnedAt !== undefined) return false;
        const relatedRuns = (await this.host.options.supervisor.listRuns()).filter(
          (run) => run.conversationId === conversation.id,
        );
        if (
          relatedRuns.some(
            (run) =>
              this.host.active.has(run.id) ||
              (!terminalStatuses.has(run.status) && run.status !== "created"),
          )
        ) {
          return false;
        }
        await this.removeConversationAggregate(latest, relatedRuns);
        return true;
      });
      if (removed) {
        excess -= 1;
        removedCount += 1;
      }
    }
    return removedCount;
  }

  async pruneConversations(protectedConversationId: Conversation["id"]): Promise<void> {
    const settings = AgentBehaviorSettingsSchema.parse(
      (await this.host.options.loadAgentSettings?.()) ?? defaultAgentSettings,
    );
    await this.enforceConversationLimit(settings.maxConversations, protectedConversationId);
  }
}
