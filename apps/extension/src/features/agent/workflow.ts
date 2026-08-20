import {
  type AgentCheckpoint,
  type AgentToolDispatcher,
  type ModelProvider,
  runAgent,
  SteeringQueue,
} from "@web-assist/agent-core";
import {
  type AgentRun,
  AgentRunSchema,
  type AgentSessionSnapshot,
  type CanonicalMessage,
  CanonicalMessageSchema,
  type Conversation,
  ConversationIdSchema,
  ConversationSchema,
  createId,
  domainError,
  MessageIdSchema,
  type PageTarget,
  PageTargetSchema,
  type ProviderProfile,
  RunIdSchema,
  type RunMode,
  SessionIdSchema,
  type ToolCall,
  ToolCallSchema,
  type ToolDefinition,
} from "@web-assist/contracts";
import { z } from "zod";

import type { WebAssistDatabase } from "../../platform/storage/database";
import { ConversationRepository, ToolCallRepository } from "../../platform/storage/repositories";
import type { AgentSupervisor } from "../supervisor/supervisor";
import type { DispatchContext, DispatchResult } from "../tools/dispatcher";

const StartAgentInputSchema = z
  .object({
    prompt: z.string().trim().min(1).max(100_000),
    target: PageTargetSchema,
    mode: z.enum(["observe", "autonomous", "full-control"]).default("autonomous"),
  })
  .strict();

export interface StartAgentInput {
  prompt: string;
  target: PageTarget;
  mode?: RunMode;
}

export interface AgentWorkflowOptions {
  database: WebAssistDatabase;
  supervisor: AgentSupervisor;
  loadProviderProfile(profileId?: string): Promise<ProviderProfile>;
  createProvider(profile: ProviderProfile): ModelProvider;
  tools: ToolDefinition[];
  dispatchTool(call: ToolCall, context: DispatchContext): Promise<DispatchResult>;
  requiresToolApproval?(call: ToolCall, context: DispatchContext): boolean | Promise<boolean>;
  authorizeTool?(call: ToolCall, context: DispatchContext): Promise<ToolCall>;
  onRunTerminal?(runId: AgentRun["id"], status: "completed" | "failed" | "aborted"): Promise<void>;
  now?: () => number;
}

interface ActiveRun {
  controller: AbortController;
  steering: SteeringQueue;
  promise: Promise<void>;
}

class ApprovalPause extends Error {
  constructor() {
    super("Tool approval is pending");
    this.name = "ApprovalPause";
  }
}

const terminalStatuses = new Set(["completed", "failed", "aborted"]);

function userMessage(
  conversationId: Conversation["id"],
  content: string,
  now: number,
): CanonicalMessage {
  return CanonicalMessageSchema.parse({
    id: MessageIdSchema.parse(createId("message")),
    conversationId,
    role: "user",
    content,
    createdAt: now,
    updatedAt: now,
  });
}

function recoveredToolMessage(
  conversationId: Conversation["id"],
  call: ToolCall,
  result: DispatchResult,
  now: number,
): CanonicalMessage {
  return CanonicalMessageSchema.parse({
    id: MessageIdSchema.parse(createId("message")),
    conversationId,
    role: "tool",
    content: result.ok ? result.observation : result.error.message,
    toolCallIds: [call.id],
    status: result.ok ? "complete" : "error",
    createdAt: now,
    updatedAt: now,
  });
}

export class AgentWorkflow {
  private readonly conversations: ConversationRepository;
  private readonly toolCalls: ToolCallRepository;
  private readonly active = new Map<AgentRun["id"], ActiveRun>();
  private readonly resolvingApprovals = new Set<AgentRun["id"]>();
  private readonly now: () => number;

  constructor(private readonly options: AgentWorkflowOptions) {
    this.conversations = new ConversationRepository(options.database);
    this.toolCalls = new ToolCallRepository(options.database);
    this.now = options.now ?? Date.now;
  }

  async start(input: StartAgentInput): Promise<AgentSessionSnapshot> {
    const parsed = StartAgentInputSchema.parse(input);
    if (!parsed.target.documentId) {
      throw domainError("STALE_TARGET", "The page document is not registered");
    }
    const profile = await this.options.loadProviderProfile();
    const provider = this.options.createProvider(profile);
    const now = this.now();
    const conversationId = ConversationIdSchema.parse(createId("conversation"));
    const firstMessage = userMessage(conversationId, parsed.prompt, now);
    const conversation = ConversationSchema.parse({
      id: conversationId,
      title: parsed.prompt.slice(0, 200),
      messageIds: [firstMessage.id],
      createdAt: now,
      updatedAt: now,
      revision: 1,
    });
    await this.conversations.save(conversation, [firstMessage]);
    const run = await this.options.supervisor.createRun(
      AgentRunSchema.parse({
        id: RunIdSchema.parse(createId("run")),
        sessionId: SessionIdSchema.parse(createId("session")),
        conversationId,
        mode: parsed.mode,
        status: "created",
        target: parsed.target,
        providerProfileId: profile.id,
        revision: 0,
        eventSequence: 0,
        createdAt: now,
        updatedAt: now,
      }),
    );
    const snapshot = { run, conversation, messages: [firstMessage] };
    this.launch(snapshot, provider, "start");
    return snapshot;
  }

  async getSnapshot(runId: AgentRun["id"]): Promise<AgentSessionSnapshot | undefined> {
    const run = await this.options.supervisor.getRun(runId);
    if (!run) return undefined;
    const aggregate = await this.conversations.get(run.conversationId);
    if (!aggregate) throw domainError("INTERNAL", "Run conversation is missing");
    return { run, ...aggregate };
  }

  async findLatestForTab(tabId: number): Promise<AgentSessionSnapshot | undefined> {
    const runs = (await this.options.supervisor.listRuns()).filter(
      (run) => run.target?.tabId === tabId,
    );
    const run = runs.find(({ status }) => !terminalStatuses.has(status)) ?? runs[0];
    return run === undefined ? undefined : this.getSnapshot(run.id);
  }

  async waitForIdle(runId: AgentRun["id"]): Promise<void> {
    await this.active.get(runId)?.promise;
  }

  async getPendingApproval(runId: AgentRun["id"]): Promise<ToolCall | undefined> {
    const run = await this.options.supervisor.getRun(runId);
    if (run?.status !== "paused" || run.activeToolCallId === undefined) return undefined;
    const call = await this.toolCalls.get(run.activeToolCallId);
    return call?.status === "planned" ? call : undefined;
  }

  async resolveApproval(runId: AgentRun["id"], decision: "approve" | "reject"): Promise<void> {
    await this.waitForIdle(runId);
    if (this.resolvingApprovals.has(runId)) {
      throw domainError("INVALID_CONFIGURATION", "This approval is already being resolved");
    }
    this.resolvingApprovals.add(runId);
    try {
      const snapshot = await this.getSnapshot(runId);
      const pending = await this.getPendingApproval(runId);
      if (!snapshot || !pending) {
        throw domainError("NOT_FOUND", "No pending approval exists for this run");
      }
      const context: DispatchContext = {
        mode: snapshot.run.mode,
        site: snapshot.run.target?.url ?? "about:blank",
        ...(snapshot.run.target === undefined ? {} : { target: snapshot.run.target }),
      };
      let call = pending;
      if (decision === "approve") {
        if (!this.options.authorizeTool) {
          throw domainError("INVALID_CONFIGURATION", "Tool authorization is unavailable");
        }
        call = ToolCallSchema.parse(await this.options.authorizeTool(pending, context));
        if (call.id !== pending.id || call.runId !== pending.runId || !call.approvalGrantId) {
          throw domainError("INVALID_MESSAGE", "Tool authorization changed the pending call");
        }
        await this.toolCalls.save(call);
      }
      await this.options.supervisor.transition(runId, "resumed", {
        approval: decision,
        toolCallId: call.id,
      });
      await this.options.supervisor.transitionWith(
        runId,
        "tool_planned",
        { toolCallId: call.id, approval: decision },
        (next) => AgentRunSchema.parse({ ...next, activeToolCallId: call.id }),
      );
      let result: DispatchResult;
      if (decision === "reject") {
        result = {
          ok: false,
          error: domainError("APPROVAL_REQUIRED", "用户拒绝了此工具调用"),
        };
      } else {
        await this.toolCalls.save(
          ToolCallSchema.parse({ ...call, status: "dispatched", updatedAt: this.now() }),
        );
        const dispatchedRun = await this.options.supervisor.transition(runId, "tool_dispatched", {
          toolCallId: call.id,
          approved: true,
        });
        result = await this.options.dispatchTool(call, {
          mode: dispatchedRun.mode,
          site: dispatchedRun.target?.url ?? "about:blank",
          ...(dispatchedRun.target === undefined ? {} : { target: dispatchedRun.target }),
        });
      }
      await this.commitRecoveredTool(snapshot, await this.providerFor(snapshot.run), call, result);
    } finally {
      this.resolvingApprovals.delete(runId);
    }
  }

  async recover(): Promise<void> {
    const runs = await this.options.supervisor.listRuns();
    await Promise.all(runs.map((run) => this.recoverRun(run.id)));
  }

  async recoverRun(runId: AgentRun["id"]): Promise<void> {
    if (this.active.has(runId)) return;
    const snapshot = await this.getSnapshot(runId);
    if (!snapshot || terminalStatuses.has(snapshot.run.status)) return;
    const lastMessage = snapshot.messages.at(-1);
    if (
      snapshot.run.status === "running" &&
      lastMessage?.role === "assistant" &&
      lastMessage.toolCallIds.length === 0
    ) {
      await this.options.supervisor.transition(snapshot.run.id, "runtime_recovered", {
        source: "service-worker",
        checkpoint: "assistant-complete",
      });
      await this.options.supervisor.transition(snapshot.run.id, "completed", {
        recovered: true,
      });
      await this.notifyRunTerminal(snapshot.run.id);
      return;
    }
    try {
      const profile = await this.options.loadProviderProfile(snapshot.run.providerProfileId);
      const provider = this.options.createProvider(profile);
      if (snapshot.run.activeToolCallId !== undefined) {
        const call = await this.toolCalls.get(snapshot.run.activeToolCallId);
        if (
          call?.capability.replay === "reconcile" &&
          ["browser_navigate", "browser_open_tab"].includes(call.name) &&
          snapshot.run.status === "running" &&
          snapshot.run.target?.documentId
        ) {
          await this.options.supervisor.transition(snapshot.run.id, "runtime_recovered", {
            source: "service-worker",
            toolCallId: call.id,
            reconciled: true,
          });
          await this.commitRecoveredTool(snapshot, provider, call, {
            ok: true,
            observation: "Navigation reconciled after document binding",
          });
          return;
        }
      }
      if (snapshot.run.status === "waiting_tool") {
        await this.recoverTool(snapshot, provider);
        return;
      }
      if (!["created", "running", "waiting_model"].includes(snapshot.run.status)) return;
      this.launch(snapshot, provider, snapshot.run.status === "created" ? "start" : "recover");
    } catch (cause) {
      const current = await this.options.supervisor.getRun(runId);
      if (!current || terminalStatuses.has(current.status)) return;
      await this.options.supervisor.transition(current.id, "failed", {
        recovery: true,
        message: cause instanceof Error ? cause.message : "Agent recovery failed",
      });
      await this.notifyRunTerminal(current.id);
    }
  }

  steer(runId: AgentRun["id"], message: string): void {
    const active = this.active.get(runId);
    if (!active) throw domainError("NOT_FOUND", "The run is not active");
    active.steering.push(message);
  }

  async stop(runId: AgentRun["id"]): Promise<void> {
    const active = this.active.get(runId);
    if (!active) throw domainError("NOT_FOUND", "The run is not active");
    active.controller.abort();
    await active.promise;
  }

  private launch(
    snapshot: AgentSessionSnapshot,
    provider: ModelProvider,
    mode: "start" | "recover" | "continue",
  ): void {
    if (this.active.has(snapshot.run.id)) return;
    const controller = new AbortController();
    const steering = new SteeringQueue();
    const active: ActiveRun = {
      controller,
      steering,
      promise: Promise.resolve(),
    };
    this.active.set(snapshot.run.id, active);
    active.promise = Promise.resolve()
      .then(() => this.execute(snapshot, provider, active, mode))
      .finally(() => {
        if (this.active.get(snapshot.run.id) === active) this.active.delete(snapshot.run.id);
      });
  }

  private async execute(
    initial: AgentSessionSnapshot,
    provider: ModelProvider,
    active: ActiveRun,
    mode: "start" | "recover" | "continue",
  ): Promise<void> {
    let run =
      mode === "continue"
        ? initial.run
        : await this.options.supervisor.transition(
            initial.run.id,
            mode === "recover" ? "runtime_recovered" : "started",
            mode === "recover" ? { source: "service-worker" } : {},
          );
    let conversation = initial.conversation;
    const messages = [...initial.messages];
    const saveMessage = async (message: CanonicalMessage) => {
      messages.push(message);
      const updatedAt = this.now();
      conversation = ConversationSchema.parse({
        ...conversation,
        messageIds: messages.map(({ id }) => id),
        updatedAt,
        revision: conversation.revision + 1,
      });
      await this.conversations.save(conversation, messages);
    };
    const currentRun = async () => {
      const current = await this.options.supervisor.getRun(initial.run.id);
      if (!current) throw domainError("NOT_FOUND", "Run disappeared during execution");
      run = current;
      return current;
    };
    const supervisor = this.options.supervisor;
    const wrappedProvider: ModelProvider = {
      profile: provider.profile,
      async *stream(request: Parameters<ModelProvider["stream"]>[0], signal: AbortSignal) {
        await supervisor.transition(initial.run.id, "model_requested");
        yield* provider.stream(request, signal);
      },
    };
    const dispatcher: AgentToolDispatcher = {
      dispatch: async (call) => {
        const context: DispatchContext = {
          mode: run.mode,
          site: run.target?.url ?? "about:blank",
          ...(run.target === undefined ? {} : { target: run.target }),
        };
        if (await this.options.requiresToolApproval?.(call, context)) {
          await this.options.supervisor.transition(run.id, "paused", {
            reason: "approval-required",
            toolCallId: call.id,
          });
          throw new ApprovalPause();
        }
        run = await this.options.supervisor.transitionWith(
          initial.run.id,
          "tool_dispatched",
          { toolCallId: call.id },
          (next) => AgentRunSchema.parse({ ...next, activeToolCallId: call.id }),
        );
        await this.toolCalls.save(
          ToolCallSchema.parse({ ...call, status: "dispatched", updatedAt: this.now() }),
        );
        return this.options.dispatchTool(call, context);
      },
    };

    try {
      const result = await runAgent({
        runId: initial.run.id,
        messages,
        tools: this.options.tools,
        provider: wrappedProvider,
        dispatcher,
        steering: active.steering,
        signal: active.controller.signal,
        checkpoint: (checkpoint) => this.checkpoint(initial.run.id, checkpoint, saveMessage),
      });
      run = await currentRun();
      if (result.status === "completed") {
        await this.options.supervisor.transition(run.id, "completed");
      } else {
        await this.options.supervisor.transition(run.id, "failed", { limit: result.status });
      }
    } catch (cause) {
      const current = await this.options.supervisor.getRun(initial.run.id);
      if (!current || terminalStatuses.has(current.status)) return;
      if (cause instanceof ApprovalPause) return;
      if (
        active.controller.signal.aborted ||
        (cause instanceof DOMException && cause.name === "AbortError") ||
        (typeof cause === "object" && cause !== null && "code" in cause && cause.code === "ABORTED")
      ) {
        await this.options.supervisor.transition(current.id, "aborted", { source: "user" });
        return;
      }
      await this.options.supervisor.transition(current.id, "failed", {
        message: cause instanceof Error ? cause.message : "Agent workflow failed",
      });
    } finally {
      await this.notifyRunTerminal(initial.run.id);
    }
  }

  private async notifyRunTerminal(runId: AgentRun["id"]): Promise<void> {
    if (!this.options.onRunTerminal) return;
    const run = await this.options.supervisor.getRun(runId);
    if (!run || !terminalStatuses.has(run.status)) return;
    await this.options
      .onRunTerminal(run.id, run.status as "completed" | "failed" | "aborted")
      .catch(() => undefined);
  }

  private async providerFor(run: AgentRun): Promise<ModelProvider> {
    return this.options.createProvider(
      await this.options.loadProviderProfile(run.providerProfileId),
    );
  }

  private async checkpoint(
    runId: AgentRun["id"],
    checkpoint: AgentCheckpoint,
    saveMessage: (message: CanonicalMessage) => Promise<void>,
  ): Promise<void> {
    switch (checkpoint.type) {
      case "steering":
        await saveMessage(checkpoint.message);
        return;
      case "assistant":
        await saveMessage(checkpoint.message);
        await this.options.supervisor.transition(runId, "model_completed", {
          ...(checkpoint.usage ? { usage: checkpoint.usage } : {}),
        });
        return;
      case "tool-planned":
        await this.toolCalls.save(checkpoint.call);
        await this.options.supervisor.transitionWith(
          runId,
          "tool_planned",
          { toolCallId: checkpoint.call.id, name: checkpoint.call.name },
          (next) => AgentRunSchema.parse({ ...next, activeToolCallId: checkpoint.call.id }),
        );
        return;
      case "tool-result": {
        const result = checkpoint.result;
        await this.toolCalls.save(
          ToolCallSchema.parse({
            ...checkpoint.call,
            status: result.ok ? "committed" : "failed",
            ...(result.observation === undefined ? {} : { observation: result.observation }),
            ...(result.artifactIds === undefined ? {} : { artifactIds: result.artifactIds }),
            updatedAt: this.now(),
          }),
        );
        await saveMessage(checkpoint.message);
        await this.options.supervisor.transitionWith(
          runId,
          "tool_committed",
          { toolCallId: checkpoint.call.id, ok: result.ok },
          (next) => {
            const { activeToolCallId: _, ...withoutActiveTool } = next;
            return AgentRunSchema.parse(withoutActiveTool);
          },
        );
        return;
      }
    }
  }

  private async recoverTool(
    snapshot: AgentSessionSnapshot,
    provider: ModelProvider,
  ): Promise<void> {
    const callId = snapshot.run.activeToolCallId;
    const call = callId === undefined ? undefined : await this.toolCalls.get(callId);
    if (call?.capability.replay !== "safe") {
      await this.options.supervisor.transition(snapshot.run.id, "uncertain", {
        recovery: true,
        ...(callId === undefined ? {} : { toolCallId: callId }),
      });
      return;
    }
    await this.options.supervisor.transition(snapshot.run.id, "runtime_recovered", {
      source: "service-worker",
      toolCallId: call.id,
    });
    await this.options.supervisor.transitionWith(
      snapshot.run.id,
      "tool_planned",
      { toolCallId: call.id, replay: true },
      (next) => AgentRunSchema.parse({ ...next, activeToolCallId: call.id }),
    );
    const dispatchedAt = this.now();
    await this.toolCalls.save(
      ToolCallSchema.parse({ ...call, status: "dispatched", updatedAt: dispatchedAt }),
    );
    const dispatchedRun = await this.options.supervisor.transition(
      snapshot.run.id,
      "tool_dispatched",
      { toolCallId: call.id, replay: true },
    );
    const result = await this.options.dispatchTool(call, {
      mode: dispatchedRun.mode,
      site: dispatchedRun.target?.url ?? "about:blank",
      ...(dispatchedRun.target === undefined ? {} : { target: dispatchedRun.target }),
    });
    await this.commitRecoveredTool(snapshot, provider, call, result);
  }

  private async commitRecoveredTool(
    snapshot: AgentSessionSnapshot,
    provider: ModelProvider,
    call: ToolCall,
    result: DispatchResult,
  ): Promise<void> {
    const completedAt = this.now();
    await this.toolCalls.save(
      ToolCallSchema.parse({
        ...call,
        status: result.ok ? "committed" : "failed",
        ...(result.ok
          ? { observation: result.observation }
          : { observation: result.error.message }),
        ...(result.ok && result.artifactIds !== undefined
          ? { artifactIds: result.artifactIds }
          : {}),
        updatedAt: completedAt,
      }),
    );
    const message = recoveredToolMessage(snapshot.conversation.id, call, result, completedAt);
    const messages = [...snapshot.messages, message];
    const conversation = ConversationSchema.parse({
      ...snapshot.conversation,
      messageIds: messages.map(({ id }) => id),
      updatedAt: completedAt,
      revision: snapshot.conversation.revision + 1,
    });
    await this.conversations.save(conversation, messages);
    const run = await this.options.supervisor.transitionWith(
      snapshot.run.id,
      "tool_committed",
      { toolCallId: call.id, ok: result.ok, replay: true },
      (next) => {
        const { activeToolCallId: _, ...withoutActiveTool } = next;
        return AgentRunSchema.parse(withoutActiveTool);
      },
    );
    this.launch({ run, conversation, messages }, provider, "continue");
  }
}
