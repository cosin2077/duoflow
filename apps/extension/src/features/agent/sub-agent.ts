import { type ModelProvider, runAgent } from "@web-assist/agent-core";
import {
  CanonicalMessageSchema,
  ConversationIdSchema,
  createId,
  domainError,
  type ProviderProfile,
  RunIdSchema,
} from "@web-assist/contracts";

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
  loadProvider(site: string): Promise<ProviderProfile>;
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
    },
    signal: AbortSignal,
    context: ToolExecutionContext,
  ): Promise<string> => {
    const resourceRefs = input.resourceRefs ?? [];
    const allowedFileRefs = input.allowedFileRefs ?? [];
    const validatedResourceRefs = dependencies.validateResourceRefs
      ? await dependencies.validateResourceRefs(resourceRefs, context)
      : resourceRefs;
    const provider = dependencies.createProvider(
      await dependencies.loadProvider(context.target?.url ?? context.site),
    );
    const releaseResources = dependencies.retainResourceRefs
      ? await dependencies.retainResourceRefs(validatedResourceRefs, context)
      : undefined;
    const executionSignal = AbortSignal.any([
      signal,
      AbortSignal.timeout(input.timeoutSeconds * 1_000),
    ]);
    const now = Date.now();
    const conversationId = ConversationIdSchema.parse(createId("conversation"));
    const sessionId = createId("session");
    const messages = [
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
        content: input.context ? `${input.task}\n\n上下文：\n${input.context}` : input.task,
        createdAt: now + 1,
        updatedAt: now + 1,
      }),
    ];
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
      const result = await runAgent({
        runId: RunIdSchema.parse(createId("run")),
        sessionId,
        messages,
        tools: tools.map(({ definition }) => definition),
        provider,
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
              const executionContext = dependencies.listTools
                ? {
                    ...context,
                    sessionId,
                    readOnly: true as const,
                    surface: "subagent" as const,
                    source: "subagent" as const,
                  }
                : { ...context, sessionId, readOnly: true as const };
              if (validatedResourceRefs.length > 0) {
                executionContext.subagentResourceRefs = validatedResourceRefs;
              }
              if (allowedFileRefs.length > 0) {
                executionContext.subagentFileRefs = allowedFileRefs;
              }
              return { ok: true, ...(await registered.execute(call, executionContext)) };
            } catch (error) {
              return {
                ok: false,
                error: domainError(
                  "INTERNAL",
                  error instanceof Error ? error.message : "子代理工具执行失败",
                  true,
                ),
              };
            }
          },
        },
        checkpoint: async () => undefined,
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
      const output = result.messages
        .filter((message) => message.role === "assistant" && message.content.trim())
        .map(({ content }) => content)
        .join("\n\n");
      if (!output.trim()) throw domainError("PROVIDER_ERROR", "子任务没有返回文本结果", true);
      const partialNotice =
        result.status === "completed" ? "" : `\n\n[子任务未完整结束：${result.status}]`;
      return `${output}${partialNotice}`.slice(0, 200_000);
    } finally {
      releaseResources?.();
    }
  };
}
