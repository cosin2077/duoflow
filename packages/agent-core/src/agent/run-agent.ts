import {
  ArtifactIdSchema,
  type CanonicalMessage,
  CanonicalMessageSchema,
  createId,
  MessageIdSchema,
  type ToolCall,
  ToolCallIdSchema,
  ToolCallSchema,
  type ToolDefinition,
  toolDefinitionDigest,
} from "@web-assist/contracts";

import type { ModelMessage, ModelProvider } from "../providers/types";
import { projectModelContext } from "./context";
import type { SteeringQueue } from "./steering";
import { projectToolOutput } from "./tool-output";

export interface AgentToolResult {
  ok: boolean;
  observation?: string;
  error?: { code: string; message: string };
  artifactIds?: string[];
  modelArtifactIds?: string[];
}

export interface AgentToolDispatcher {
  dispatch(call: ToolCall): Promise<AgentToolResult>;
}

export type AgentCheckpoint =
  | { type: "steering"; message: CanonicalMessage }
  | { type: "assistant"; message: CanonicalMessage; usage?: Usage; durationMs: number }
  | { type: "tool-planned"; call: ToolCall }
  | { type: "tool-result"; call: ToolCall; message: CanonicalMessage; result: AgentToolResult };

interface Usage {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
}

export interface RunAgentOptions {
  runId: string;
  messages: CanonicalMessage[];
  tools: ToolDefinition[];
  provider: ModelProvider;
  dispatcher: AgentToolDispatcher;
  prepareMessages?(
    messages: CanonicalMessage[],
    context: { signal: AbortSignal; currentMessageId?: CanonicalMessage["id"] },
  ): Promise<ModelMessage[]>;
  recoverModelInput?(
    error: unknown,
    messages: CanonicalMessage[],
    context: { signal: AbortSignal; currentMessageId?: CanonicalMessage["id"] },
  ): Promise<CanonicalMessage[] | undefined>;
  checkpoint(checkpoint: AgentCheckpoint): Promise<void>;
  steering?: SteeringQueue;
  signal?: AbortSignal;
  maxTurns?: number;
  maxToolCalls?: number;
  transientMessages?: CanonicalMessage[];
}

export interface RunAgentResult {
  status: "completed" | "turn-limit" | "tool-limit";
  messages: CanonicalMessage[];
  turns: number;
  toolCalls: number;
}

interface CollectedRound {
  content: string;
  reasoning: string;
  calls: Array<{ id: string; name: string; arguments: Record<string, unknown> }>;
  usage?: Usage;
  finishReason: string;
  durationMs: number;
}

function projectToolMessages(messages: readonly CanonicalMessage[]): CanonicalMessage[] {
  return messages.map((message) => {
    const result = message.toolResult;
    if (message.role !== "tool" || result === undefined) return message;
    const projected = projectToolOutput({
      tool: result.name,
      trust: result.outputTrust,
      observation: result.result,
    });
    return {
      ...message,
      content: projected,
      toolResult: { ...result, result: projected },
    };
  });
}

function createMessage(
  conversationId: CanonicalMessage["conversationId"],
  role: CanonicalMessage["role"],
  content: string,
  toolCallIds: CanonicalMessage["toolCallIds"] = [],
  reasoning?: string,
  artifactIds: CanonicalMessage["artifactIds"] = [],
  toolCalls?: CanonicalMessage["toolCalls"],
  toolResult?: CanonicalMessage["toolResult"],
  modelArtifactIds: CanonicalMessage["modelArtifactIds"] = [],
): CanonicalMessage {
  const now = Date.now();
  return CanonicalMessageSchema.parse({
    id: MessageIdSchema.parse(createId("message")),
    conversationId,
    role,
    content,
    toolCallIds,
    artifactIds,
    modelArtifactIds,
    ...(reasoning ? { reasoning } : {}),
    ...(toolCalls ? { toolCalls } : {}),
    ...(toolResult ? { toolResult } : {}),
    status: "complete",
    createdAt: now,
    updatedAt: now,
  });
}

async function collectRound(
  provider: ModelProvider,
  request: Parameters<ModelProvider["stream"]>[0],
  signal: AbortSignal,
): Promise<CollectedRound> {
  const startedAt = Date.now();
  let content = "";
  let reasoning = "";
  let usage: Usage | undefined;
  let finishReason: string | undefined;
  const calls: CollectedRound["calls"] = [];
  for await (const event of provider.stream(request, signal)) {
    switch (event.type) {
      case "text":
        content += event.delta;
        break;
      case "reasoning":
        reasoning += event.delta;
        break;
      case "tool-call":
        calls.push(event);
        break;
      case "usage":
        usage = event;
        break;
      case "finish":
        finishReason = event.reason;
        break;
    }
  }
  if (!finishReason) throw new Error("The model stream ended without a finish event");
  return {
    content,
    reasoning,
    calls,
    ...(usage ? { usage } : {}),
    finishReason,
    durationMs: Math.max(0, Date.now() - startedAt),
  };
}

export async function runAgent(options: RunAgentOptions): Promise<RunAgentResult> {
  const transcript = [...options.messages];
  const conversationId = transcript[0]?.conversationId;
  if (!conversationId) throw new Error("Agent run requires a conversation");
  const signal = options.signal ?? new AbortController().signal;
  const maxTurns = options.maxTurns ?? 20;
  const maxToolCalls = options.maxToolCalls ?? 50;
  let toolCalls = 0;

  for (let turns = 1; turns <= maxTurns; turns += 1) {
    for (const steer of options.steering?.drain() ?? []) {
      const message = CanonicalMessageSchema.parse({
        ...createMessage(conversationId, "user", steer.message),
        promptEnvelope: steer.promptEnvelope,
      });
      transcript.push(message);
      await options.checkpoint({ type: "steering", message });
    }
    const projectedMessages = projectModelContext(transcript, {
      contextWindow: options.provider.profile.contextWindow,
    });
    const modelMessages = [...projectedMessages, ...(options.transientMessages ?? [])];
    const currentMessageId = [...projectedMessages]
      .reverse()
      .find((message) => message.role === "user")?.id;
    const context = {
      signal,
      ...(currentMessageId === undefined ? {} : { currentMessageId }),
    };
    const prepareRequest = (messages: CanonicalMessage[]) => {
      const safeMessages = projectToolMessages(messages);
      return options.prepareMessages
        ? options.prepareMessages(safeMessages, context)
        : Promise.resolve(safeMessages);
    };
    let requestMessages = await prepareRequest(modelMessages);
    let round: CollectedRound;
    try {
      round = await collectRound(
        options.provider,
        { messages: requestMessages, tools: options.tools },
        signal,
      );
    } catch (error) {
      const recovered = await options.recoverModelInput?.(error, modelMessages, context);
      if (recovered === undefined) throw error;
      const updates = new Map(recovered.map((message) => [message.id, message]));
      for (let index = 0; index < transcript.length; index += 1) {
        const message = transcript[index];
        if (message === undefined) continue;
        const update = updates.get(message.id);
        if (update !== undefined) transcript[index] = update;
      }
      requestMessages = await prepareRequest(recovered);
      round = await collectRound(
        options.provider,
        { messages: requestMessages, tools: options.tools },
        signal,
      );
    }
    const plannedCalls = await Promise.all(
      round.calls.map(async (proposed) => {
        const definition = options.tools.find((tool) => tool.name === proposed.name);
        if (!definition) throw new Error(`Model requested an unknown tool: ${proposed.name}`);
        const now = Date.now();
        return ToolCallSchema.parse({
          id: ToolCallIdSchema.parse(createId("tool")),
          runId: options.runId,
          name: proposed.name,
          arguments: proposed.arguments,
          capability: definition.capability,
          definitionDigest: await toolDefinitionDigest(definition),
          status: "planned",
          idempotencyKey: proposed.id,
          createdAt: now,
          updatedAt: now,
        });
      }),
    );
    const assistant = createMessage(
      conversationId,
      "assistant",
      round.content,
      plannedCalls.map((call) => call.id),
      round.reasoning,
      [],
      round.calls.length
        ? round.calls.map(({ id, name, arguments: callArguments }) => ({
            id,
            name,
            arguments: callArguments,
          }))
        : undefined,
    );
    transcript.push(assistant);
    await options.checkpoint({
      type: "assistant",
      message: assistant,
      ...(round.usage ? { usage: round.usage } : {}),
      durationMs: round.durationMs,
    });

    if (plannedCalls.length === 0) {
      if (options.steering?.hasPending()) continue;
      return { status: "completed", messages: transcript, turns, toolCalls };
    }
    if (toolCalls + plannedCalls.length > maxToolCalls) {
      return { status: "tool-limit", messages: transcript, turns, toolCalls };
    }

    for (const call of plannedCalls) {
      await options.checkpoint({ type: "tool-planned", call });
      const result = await options.dispatcher.dispatch(call);
      signal.throwIfAborted();
      toolCalls += 1;
      const definition = options.tools.find((tool) => tool.name === call.name);
      if (!definition) throw new Error(`Planned tool definition disappeared: ${call.name}`);
      const resultContent = result.ok
        ? (result.observation ?? "Tool completed")
        : (result.error?.message ?? "Tool failed");
      const message = createMessage(
        conversationId,
        "tool",
        resultContent,
        [call.id],
        undefined,
        (result.artifactIds ?? []).map((id) => ArtifactIdSchema.parse(id)),
        undefined,
        {
          toolCallId: call.idempotencyKey,
          name: call.name,
          result: resultContent,
          outputTrust: definition.runtime.outputTrust,
        },
        (result.modelArtifactIds ?? []).map((id) => ArtifactIdSchema.parse(id)),
      );
      transcript.push(message);
      await options.checkpoint({ type: "tool-result", call, message, result });
    }
  }

  return { status: "turn-limit", messages: transcript, turns: maxTurns, toolCalls };
}
