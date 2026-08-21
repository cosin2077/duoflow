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
} from "@web-assist/contracts";

import type { ModelProvider } from "../providers/types";
import { projectModelContext } from "./context";
import type { SteeringQueue } from "./steering";

export interface AgentToolResult {
  ok: boolean;
  observation?: string;
  error?: { code: string; message: string };
  artifactIds?: string[];
}

export interface AgentToolDispatcher {
  dispatch(call: ToolCall): Promise<AgentToolResult>;
}

export type AgentCheckpoint =
  | { type: "steering"; message: CanonicalMessage }
  | { type: "assistant"; message: CanonicalMessage; usage?: Usage }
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
  checkpoint(checkpoint: AgentCheckpoint): Promise<void>;
  steering?: SteeringQueue;
  signal?: AbortSignal;
  maxTurns?: number;
  maxToolCalls?: number;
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
}

function createMessage(
  conversationId: CanonicalMessage["conversationId"],
  role: CanonicalMessage["role"],
  content: string,
  toolCallIds: CanonicalMessage["toolCallIds"] = [],
  reasoning?: string,
  artifactIds: CanonicalMessage["artifactIds"] = [],
): CanonicalMessage {
  const now = Date.now();
  return CanonicalMessageSchema.parse({
    id: MessageIdSchema.parse(createId("message")),
    conversationId,
    role,
    content,
    toolCallIds,
    artifactIds,
    ...(reasoning ? { reasoning } : {}),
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
  return { content, reasoning, calls, ...(usage ? { usage } : {}), finishReason };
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
      const message = createMessage(conversationId, "user", steer);
      transcript.push(message);
      await options.checkpoint({ type: "steering", message });
    }
    const round = await collectRound(
      options.provider,
      { messages: projectModelContext(transcript), tools: options.tools },
      signal,
    );
    const plannedCalls = round.calls.map((proposed) => {
      const definition = options.tools.find((tool) => tool.name === proposed.name);
      if (!definition) throw new Error(`Model requested an unknown tool: ${proposed.name}`);
      const now = Date.now();
      return ToolCallSchema.parse({
        id: ToolCallIdSchema.parse(createId("tool")),
        runId: options.runId,
        name: proposed.name,
        arguments: proposed.arguments,
        capability: definition.capability,
        status: "planned",
        idempotencyKey: proposed.id,
        createdAt: now,
        updatedAt: now,
      });
    });
    const assistant = createMessage(
      conversationId,
      "assistant",
      round.content,
      plannedCalls.map((call) => call.id),
      round.reasoning,
    );
    transcript.push(assistant);
    await options.checkpoint({
      type: "assistant",
      message: assistant,
      ...(round.usage ? { usage: round.usage } : {}),
    });

    if (plannedCalls.length === 0) {
      return { status: "completed", messages: transcript, turns, toolCalls };
    }
    if (toolCalls + plannedCalls.length > maxToolCalls) {
      return { status: "tool-limit", messages: transcript, turns, toolCalls };
    }

    for (const call of plannedCalls) {
      await options.checkpoint({ type: "tool-planned", call });
      const result = await options.dispatcher.dispatch(call);
      toolCalls += 1;
      const message = createMessage(
        conversationId,
        "tool",
        result.ok
          ? (result.observation ?? "Tool completed")
          : (result.error?.message ?? "Tool failed"),
        [call.id],
        undefined,
        (result.artifactIds ?? []).map((id) => ArtifactIdSchema.parse(id)),
      );
      transcript.push(message);
      await options.checkpoint({ type: "tool-result", call, message, result });
    }
  }

  return { status: "turn-limit", messages: transcript, turns: maxTurns, toolCalls };
}
