import { type ModelProvider, runAgent } from "@duoflow/agent-core";
import {
  type AgentRun,
  type CanonicalMessage,
  CanonicalMessageSchema,
  ConversationIdSchema,
  createId,
  DomainErrorSchema,
  domainError,
  MessageIdSchema,
  type ProviderProfile,
  type ReasoningEffort,
  RunIdSchema,
} from "@duoflow/contracts";

import type { SubAgentRunRecord } from "../../platform/storage/database";
import type { SubAgentRunRepository } from "../../platform/storage/repositories";
import type { RegisteredTool, ToolExecutionContext } from "../tools/registry";

const SUB_AGENT_TOOL_NAMES = [
  "page_snapshot",
  "get_element_text",
  "get_page_text",
  "resolve_text",
  "get_page_html",
  "scroll",
  "wait",
  "web_search",
  "web_extract",
  "fetch_url",
  "file_system",
] as const;
const SUB_AGENT_SYSTEM_PROMPT = `你是嵌入在浏览器中的只读子代理，独立完成研究或分析任务。
- 优先阅读当前页面，需要时再联网检索和提取外部资料。
- 不能点击、输入、改写页面、执行脚本或派生其他子代理。
- 最终只输出直接结论，不复述工具中间过程；无法完成时如实说明。
- 使用中文，言简意赅。`;
const SUB_AGENT_RESEARCH_PROMPT = `${SUB_AGENT_SYSTEM_PROMPT}
- 深度研究时为关键主张提供可直接打开的来源链接，优先官方或一手资料，并说明冲突、反证和不确定性。
- 不得把搜索摘要当作已核实事实；最终只返回结论和证据条目。`;

export interface SubAgentRunnerDependencies {
  loadProvider(
    site: string,
    options?: { model?: string; conversationId?: string },
  ): Promise<ProviderProfile>;
  resolveReasoningEffort?: (
    context: ToolExecutionContext,
  ) => Promise<ReasoningEffort | undefined> | ReasoningEffort | undefined;
  createProvider(profile: ProviderProfile): ModelProvider;
  resolveTool(name: (typeof SUB_AGENT_TOOL_NAMES)[number]): RegisteredTool | undefined;
  listTools?: (context: ToolExecutionContext) => Promise<RegisteredTool[]>;
  validateResourceRefs?: (
    refs: readonly string[],
    context: ToolExecutionContext,
  ) => Promise<readonly string[]>;
  retainResourceRefs?: (
    refs: readonly string[],
    context: ToolExecutionContext,
  ) => Promise<(() => void) | undefined> | (() => void) | undefined;
  archive?: SubAgentRunRepository;
  onRunStarted?(input: {
    runId: AgentRun["id"];
    sessionId: string;
    conversationId: string;
    parentRunId?: AgentRun["id"];
    taskCycleId?: string;
    target?: ToolExecutionContext["target"];
    messages: readonly CanonicalMessage[];
  }): void;
  onRunTerminal?(runId: AgentRun["id"], status: string): void;
}

function upsertMessage(
  messages: ReturnType<typeof CanonicalMessageSchema.parse>[],
  message: unknown,
) {
  const parsed = CanonicalMessageSchema.parse(message);
  const index = messages.findIndex(({ id }) => id === parsed.id);
  if (index < 0) messages.push(parsed);
  else messages[index] = parsed;
}

async function subAgentRequestFingerprint(input: {
  task: string;
  context?: string;
  resourceRefs?: readonly string[];
  allowedFileRefs?: readonly string[];
  maxRounds: number;
  timeoutSeconds: number;
  researchMode?: boolean;
  model?: string;
  reasoningEffort?: ReasoningEffort;
}): Promise<string> {
  const request = JSON.stringify({
    task: input.task,
    context: input.context ?? "",
    resourceRefs: input.resourceRefs ?? [],
    allowedFileRefs: input.allowedFileRefs ?? [],
    maxRounds: input.maxRounds,
    timeoutSeconds: input.timeoutSeconds,
    researchMode: input.researchMode === true,
    ...(input.model === undefined ? {} : { model: input.model }),
    ...(input.reasoningEffort === undefined ? {} : { reasoningEffort: input.reasoningEffort }),
  });
  const digest = new Uint8Array(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(request)),
  );
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function addInterruptedToolResults(
  messages: ReturnType<typeof CanonicalMessageSchema.parse>[],
  conversationId: string,
): void {
  const completed = new Set(
    messages.flatMap((message) =>
      message.role === "tool" && message.toolResult ? [message.toolResult.toolCallId] : [],
    ),
  );
  const pending = messages.flatMap((message) =>
    message.role === "assistant" ? (message.toolCalls ?? []) : [],
  );
  for (const call of pending) {
    if (completed.has(call.id)) continue;
    const now = Date.now();
    const notice = "子任务在工具执行期间中断；恢复后请重新观察页面或来源。";
    messages.push(
      CanonicalMessageSchema.parse({
        id: createId("message"),
        conversationId,
        role: "tool",
        content: notice,
        toolCallIds: [call.id],
        toolResult: {
          toolCallId: call.id,
          name: call.name,
          result: notice,
          outputTrust: "trusted-status",
          status: "failed",
        },
        createdAt: now,
        updatedAt: now,
      }),
    );
    completed.add(call.id);
  }
}

export function createSubAgentRunner(dependencies: SubAgentRunnerDependencies) {
  return async (
    input: {
      task: string;
      context?: string;
      resourceRefs?: readonly string[];
      allowedFileRefs?: readonly string[];
      maxRounds: number;
      timeoutSeconds: number;
      researchMode?: boolean;
      model?: string;
      reasoningEffort?: ReasoningEffort;
    },
    signal: AbortSignal,
    context: ToolExecutionContext,
  ): Promise<string> => {
    const resourceRefs = input.resourceRefs ?? [];
    const allowedFileRefs = input.allowedFileRefs ?? [];
    const ownerConversationId =
      dependencies.archive && context.conversationId
        ? ConversationIdSchema.parse(context.conversationId)
        : undefined;
    const toolCallId = dependencies.archive ? context.toolCallId : undefined;
    const parentRunId =
      dependencies.archive && context.parentRunId
        ? RunIdSchema.parse(context.parentRunId)
        : undefined;
    const requestFingerprint = dependencies.archive
      ? await subAgentRequestFingerprint(input)
      : undefined;
    let archived =
      dependencies.archive && ownerConversationId && toolCallId
        ? await dependencies.archive.get(ownerConversationId, toolCallId)
        : null;
    const taskText = input.context ? `${input.task}\n\n上下文：\n${input.context}` : input.task;
    if (archived) {
      if (parentRunId !== archived.parentRunId) {
        throw domainError("REVISION_CONFLICT", "子任务调用标识不能跨父 Run 复用");
      }
      const archivedTask = archived.messages.find((message) => message.role === "user")?.content;
      const requestChanged = archived.requestFingerprint
        ? archived.requestFingerprint !== requestFingerprint
        : archived.task !== input.task || (archivedTask !== undefined && archivedTask !== taskText);
      if (requestChanged) {
        throw domainError("REVISION_CONFLICT", "同一子任务调用标识对应了不同任务内容或授权范围");
      }
    }
    if (archived?.status === "completed") return archived.summary;
    if (dependencies.archive && (!ownerConversationId || !toolCallId || !parentRunId)) {
      throw domainError("INVALID_CONFIGURATION", "子任务持久化缺少父会话或工具调用标识");
    }
    const validatedResourceRefs = dependencies.validateResourceRefs
      ? await dependencies.validateResourceRefs(resourceRefs, context)
      : resourceRefs;
    const providerLoadOptions =
      input.model !== undefined || context.conversationId !== undefined
        ? {
            ...(input.model === undefined ? {} : { model: input.model }),
            ...(context.conversationId === undefined
              ? {}
              : { conversationId: context.conversationId }),
          }
        : undefined;
    const provider = dependencies.createProvider(
      providerLoadOptions === undefined
        ? await dependencies.loadProvider(context.target?.url ?? context.site)
        : await dependencies.loadProvider(context.target?.url ?? context.site, providerLoadOptions),
    );
    const effectiveReasoningEffort =
      input.reasoningEffort ?? (await dependencies.resolveReasoningEffort?.(context));
    const releaseResources = dependencies.retainResourceRefs
      ? await dependencies.retainResourceRefs(validatedResourceRefs, context)
      : undefined;
    const executionSignal = AbortSignal.any([
      signal,
      AbortSignal.timeout(input.timeoutSeconds * 1_000),
    ]);
    const now = Date.now();
    const conversationId =
      archived?.messages[0]?.conversationId ?? ConversationIdSchema.parse(createId("conversation"));
    const sessionId = archived?.sessionId ?? createId("session");
    const runId = archived?.runId ?? RunIdSchema.parse(createId("run"));
    let trajectoryStatus = "failed";
    const messages = archived?.messages.map((message) => CanonicalMessageSchema.parse(message)) ?? [
      CanonicalMessageSchema.parse({
        id: createId("message"),
        conversationId,
        role: "system",
        content: input.researchMode ? SUB_AGENT_RESEARCH_PROMPT : SUB_AGENT_SYSTEM_PROMPT,
        createdAt: now,
        updatedAt: now,
      }),
      CanonicalMessageSchema.parse({
        id: createId("message"),
        conversationId,
        role: "user",
        content: taskText,
        createdAt: now + 1,
        updatedAt: now + 1,
      }),
    ];
    try {
      dependencies.onRunStarted?.({
        runId,
        sessionId,
        conversationId,
        ...(parentRunId === undefined ? {} : { parentRunId }),
        ...(context.taskCycleId === undefined ? {} : { taskCycleId: context.taskCycleId }),
        ...(context.target === undefined ? {} : { target: context.target }),
        messages,
      });
    } catch {
      // Trajectory setup cannot block a sub-agent run.
    }
    const runStatus: SubAgentRunRecord["status"] = "running";
    let stopReason = "";
    let summary = archived?.summary ?? "";
    const artifactRefs = new Set(archived?.artifactRefs ?? []);
    const usage = archived?.usage ?? {
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: null,
      cacheWriteTokens: null,
      reasoningTokens: null,
    };
    const persistedUsageMessages = new Set(
      messages.filter(({ usage: value }) => value !== undefined).map(({ id }) => id),
    );
    let archiveSave: Promise<void> = Promise.resolve();
    let checkpointTimer: ReturnType<typeof setTimeout> | undefined;
    let latestUsage = usage;
    let hasUsage = archived?.usage !== undefined;
    const saveCheckpoint = async (status: SubAgentRunRecord["status"] = runStatus) => {
      if (!dependencies.archive || !ownerConversationId || !toolCallId || !parentRunId) return;
      const archive = dependencies.archive;
      for (const message of messages) {
        for (const id of [...message.artifactIds, ...message.modelArtifactIds])
          artifactRefs.add(id);
      }
      archiveSave = archiveSave
        .catch(() => undefined)
        .then(async () => {
          archived = await archive.save({
            ...(archived?.id ? { id: archived.id } : { id: `subagent_${crypto.randomUUID()}` }),
            ownerConversationId,
            parentRunId,
            toolCallId,
            runId,
            sessionId,
            ...(context.taskCycleId === undefined
              ? archived?.taskCycleId === undefined
                ? {}
                : { taskCycleId: archived.taskCycleId }
              : { taskCycleId: MessageIdSchema.parse(context.taskCycleId) }),
            task: input.task,
            ...(requestFingerprint === undefined ? {} : { requestFingerprint }),
            status,
            stopReason,
            summary,
            artifactRefs: [...artifactRefs].slice(0, 100),
            usage: latestUsage,
            messages: structuredClone(messages),
            startedAt: archived?.startedAt ?? now,
          });
        });
      await archiveSave;
    };
    const scheduleCheckpoint = () => {
      if (!dependencies.archive || checkpointTimer !== undefined) return;
      checkpointTimer = setTimeout(() => {
        checkpointTimer = undefined;
        void saveCheckpoint().catch(() => undefined);
      }, 1_500);
    };
    if (archived) {
      for (const message of messages) {
        if (message.role === "assistant" && message.status === "streaming") {
          const callIds = message.toolCalls?.map(({ id }) => id) ?? [];
          const toolCallIds = [...new Set([...message.toolCallIds, ...callIds])];
          upsertMessage(messages, { ...message, toolCallIds, status: "aborted", updatedAt: now });
          break;
        }
      }
      addInterruptedToolResults(messages, conversationId);
      stopReason = "service-worker-interrupted";
    }
    const staticTools = SUB_AGENT_TOOL_NAMES.flatMap((name) => {
      const registered = dependencies.resolveTool(name);
      return registered ? [registered] : [];
    });
    const dynamicTools = dependencies.listTools
      ? await dependencies.listTools({
          ...context,
          readOnly: true,
          surface: "subagent",
          source: "subagent",
        })
      : [];
    const tools = [
      ...staticTools,
      ...dynamicTools.filter(
        ({ definition }) => !staticTools.some((tool) => tool.definition.name === definition.name),
      ),
    ];
    try {
      await saveCheckpoint("running");
      const result = await runAgent({
        maxOutputLimitRecoveries: 0,
        runId,
        sessionId,
        messages,
        tools: tools.map(({ definition }) => definition),
        provider,
        ...(effectiveReasoningEffort === undefined
          ? {}
          : { reasoningEffort: effectiveReasoningEffort }),
        dispatcher: {
          async dispatch(call) {
            const registered = tools.find(({ definition }) => definition.name === call.name);
            if (!registered) {
              return {
                ok: false,
                error: domainError("NOT_FOUND", `子代理工具不存在：${call.name}`),
              };
            }
            try {
              if (call.name === "file_system") {
                const argumentsValue = call.arguments;
                const action =
                  argumentsValue &&
                  typeof argumentsValue === "object" &&
                  !Array.isArray(argumentsValue)
                    ? String((argumentsValue as { action?: unknown }).action ?? "")
                    : "";
                const fileRef =
                  argumentsValue &&
                  typeof argumentsValue === "object" &&
                  !Array.isArray(argumentsValue)
                    ? String((argumentsValue as { fileRef?: unknown }).fileRef ?? "")
                    : "";
                if (!allowedFileRefs.length || !["stat", "read"].includes(action) || !fileRef) {
                  return {
                    ok: false,
                    error: domainError(
                      "PERMISSION_DENIED",
                      "子代理只能对主 Agent 明确授权的 fileRef 执行 stat/read",
                    ),
                  };
                }
              }
              const executionContext = {
                ...context,
                signal: executionSignal,
                sessionId,
                readOnly: true as const,
                surface: "subagent" as const,
                source: "subagent" as const,
              };
              if (validatedResourceRefs.length > 0) {
                executionContext.subagentResourceRefs = validatedResourceRefs;
              }
              if (allowedFileRefs.length > 0) {
                executionContext.subagentFileRefs = allowedFileRefs;
              }
              return { ok: true, ...(await registered.execute(call, executionContext)) };
            } catch (error) {
              const typedError = DomainErrorSchema.safeParse(error);
              return {
                ok: false,
                error: typedError.success
                  ? typedError.data
                  : domainError(
                      "INTERNAL",
                      error instanceof Error ? error.message : "子代理工具执行失败",
                      true,
                    ),
              };
            }
          },
        },
        checkpoint: async (checkpoint) => {
          if (checkpoint.type === "assistant-stream") {
            upsertMessage(messages, checkpoint.message);
            scheduleCheckpoint();
            return;
          }
          if (
            checkpoint.type === "steering" ||
            checkpoint.type === "assistant" ||
            checkpoint.type === "notice" ||
            checkpoint.type === "tool-result"
          ) {
            const message =
              checkpoint.type === "assistant"
                ? CanonicalMessageSchema.parse({
                    ...checkpoint.message,
                    traceDurationMs: checkpoint.durationMs,
                  })
                : checkpoint.message;
            upsertMessage(messages, message);
            if (checkpoint.type === "assistant" && checkpoint.usage) {
              if (!persistedUsageMessages.has(checkpoint.message.id)) {
                persistedUsageMessages.add(checkpoint.message.id);
                const addUsage = (previous: number | null, next: number | null | undefined) => {
                  if (next == null) return null;
                  return hasUsage && previous !== null ? previous + next : next;
                };
                latestUsage = {
                  inputTokens: latestUsage.inputTokens + (checkpoint.usage.inputTokens ?? 0),
                  outputTokens: latestUsage.outputTokens + (checkpoint.usage.outputTokens ?? 0),
                  cacheReadTokens: addUsage(
                    latestUsage.cacheReadTokens,
                    checkpoint.usage.cacheReadTokens,
                  ),
                  cacheWriteTokens: addUsage(
                    latestUsage.cacheWriteTokens,
                    checkpoint.usage.cacheWriteTokens,
                  ),
                  reasoningTokens: addUsage(
                    latestUsage.reasoningTokens,
                    checkpoint.usage.reasoningTokens,
                  ),
                };
                hasUsage = true;
              }
            }
          }
          if (checkpointTimer !== undefined) {
            clearTimeout(checkpointTimer);
            checkpointTimer = undefined;
          }
          await saveCheckpoint();
        },
        signal: executionSignal,
        maxTurns: input.maxRounds,
        maxToolCalls: 50,
      });
      if (
        result.status !== "completed" &&
        result.status !== "turn-limit" &&
        result.status !== "tool-limit"
      ) {
        throw domainError(
          "PROVIDER_ERROR",
          result.incompleteReason
            ? `子任务未完整结束：${result.incompleteReason}`
            : `子任务未完整结束：${result.status}`,
          true,
        );
      }
      const traceDurations = new Map(
        messages.flatMap((message) =>
          message.role === "assistant" && message.traceDurationMs !== undefined
            ? [[message.id, message.traceDurationMs] as const]
            : [],
        ),
      );
      messages.splice(
        0,
        messages.length,
        ...result.messages.map((message) => {
          const traceDurationMs = traceDurations.get(message.id);
          return traceDurationMs === undefined
            ? message
            : CanonicalMessageSchema.parse({ ...message, traceDurationMs });
        }),
      );
      stopReason = result.incompleteReason ?? result.status;
      const output =
        [...result.messages]
          .reverse()
          .find((message) => message.role === "assistant" && message.content.trim())?.content ?? "";
      if (!output.trim()) throw domainError("PROVIDER_ERROR", "子任务没有返回文本结果", true);
      const partialNotice =
        result.status === "completed" ? "" : `\n\n[子任务未完整结束：${result.status}]`;
      summary = `${output}${partialNotice}`.slice(0, 200_000);
      stopReason = result.status === "completed" ? "" : stopReason;
      trajectoryStatus = result.status === "completed" ? "completed" : "partial";
      await saveCheckpoint(result.status === "completed" ? "completed" : "partial");
      return summary;
    } catch (error) {
      const aborted = executionSignal.aborted;
      trajectoryStatus = aborted ? "cancelled" : "failed";
      const reason = executionSignal.reason;
      stopReason = aborted
        ? reason instanceof Error
          ? reason.name
          : "aborted"
        : "execution-error";
      await saveCheckpoint(aborted ? "cancelled" : "failed").catch(() => undefined);
      throw error;
    } finally {
      try {
        dependencies.onRunTerminal?.(runId, trajectoryStatus);
      } catch {
        // Trajectory finalization cannot replace the sub-agent result.
      }
      if (checkpointTimer !== undefined) clearTimeout(checkpointTimer);
      await archiveSave.catch(() => undefined);
      releaseResources?.();
    }
  };
}
