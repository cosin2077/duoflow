import "@testing-library/jest-dom/vitest";
import "fake-indexeddb/auto";
import type { MaskedVisionFrame, VisionFrameSource } from "@duoflow/agent-core";
import {
  AgentRunSchema,
  AgentSessionSnapshotSchema,
  CanonicalMessageSchema,
  ConversationIdSchema,
  ConversationSchema,
  createId,
  MessageIdSchema,
  PageTargetSchema,
  ProviderProfileSchema,
  RunIdSchema,
  SessionIdSchema,
  ToolDefinitionSchema,
  VisionStreamSettingsSchema,
} from "@duoflow/contracts";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { DuoFlowDatabase } from "../../platform/storage/database";
import { AgentWorkflow } from "../agent/workflow";
import { SidePanelChat } from "../sidepanel/SidePanelChat";
import { AgentSupervisor } from "../supervisor/supervisor";
import { openDiveVisionPlugin } from "./adapters/opendive";
import {
  extractLiveHandoffProposalFromToolResult,
  isManualLiveConfigured,
  REQUEST_LIVE_HANDOFF_TOOL_NAME,
  shouldSuggestLive,
} from "./live-handoff";
import { createVisionPluginRegistry } from "./registry";

class FakeLiveSocket {
  readyState = 0;
  binaryType = "blob";
  sent: Array<Record<string, unknown>> = [];
  closed = false;
  onopen: ((ev: unknown) => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  onclose: ((ev: { code?: number; reason?: string }) => void) | null = null;

  send(data: string | ArrayBuffer | Uint8Array): void {
    const text =
      typeof data === "string"
        ? data
        : new TextDecoder().decode(data instanceof Uint8Array ? data : new Uint8Array(data));
    const parsed = JSON.parse(text) as Record<string, unknown>;
    this.sent.push(parsed);
    if (parsed.event_type === "interaction.connect") {
      queueMicrotask(() => {
        if (!this.closed) {
          this.emitServer({ event_type: "interaction.connected", interaction_id: "int_handoff_1" });
        }
      });
    }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.readyState = 3;
    this.onclose?.({});
  }

  open(): void {
    this.readyState = 1;
    this.onopen?.({});
  }

  emitServer(payload: Record<string, unknown>): void {
    this.onmessage?.({ data: JSON.stringify(payload) });
  }
}

function createFakeInteractionsFetch(createdBodies: Array<Record<string, unknown>>) {
  return vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const href = typeof url === "string" ? url : url instanceof URL ? url.href : url.url;
    if (href.endsWith("/interactions")) {
      const parsed = typeof init?.body === "string" ? JSON.parse(init.body) : {};
      createdBodies.push(parsed);
      return new Response(
        JSON.stringify({
          id: "int_handoff_1",
          model: parsed.model ?? "gemini-live-1",
          status: "idle",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (href.includes("/auth_tokens")) {
      return new Response(JSON.stringify({ auth_token: "auth_tokens/test_ephemeral" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    return new Response("not found", { status: 404 });
  }) as unknown as typeof fetch;
}

function createFakeFrame(frameId: number): MaskedVisionFrame {
  return {
    frameId,
    epoch: 1,
    tabId: 42,
    documentId: "doc_handoff_1",
    capturedAt: Date.now(),
    viewportWidth: 1280,
    viewportHeight: 720,
    mediaType: "image/jpeg",
    dataBase64: btoa(`frame-${frameId}`),
    bytes: 12,
    changedAreaRatio: 0.25,
    salient: true,
  };
}

function createFakeFrameSource(): VisionFrameSource {
  let disposed = false;
  return {
    captureOnce: vi.fn(async () => (disposed ? null : createFakeFrame(99))),
    openStream: vi.fn(async (spec) => {
      let closed = false;
      async function* iterate(): AsyncGenerator<MaskedVisionFrame> {
        yield createFakeFrame(1);
        await new Promise<void>((resolve) => {
          if (closed || spec.signal.aborted || disposed) {
            resolve();
            return;
          }
          spec.signal.addEventListener("abort", () => resolve(), { once: true });
        });
      }
      return {
        [Symbol.asyncIterator]: () => iterate(),
        close: async () => {
          closed = true;
        },
      };
    }),
    invalidate: vi.fn(),
    dispose: vi.fn(async () => {
      disposed = true;
    }),
  };
}

const CLICK_TOOL = ToolDefinitionSchema.parse({
  name: "click_element",
  description: "Click a DOM element",
  parameters: {
    type: "object",
    properties: { index: { type: "number" } },
    required: ["index"],
  },
  capability: {
    scope: "page",
    effect: "reversible-write",
    risk: "low",
    executor: "content",
    replay: "never",
    permissions: [],
  },
  runtime: { outputTrust: "page", timeoutMs: 5_000, surfaces: ["agent"] },
});

const SNAPSHOT_TOOL = ToolDefinitionSchema.parse({
  name: "page_snapshot",
  description: "Capture DOM snapshot",
  parameters: { type: "object", properties: {} },
  capability: {
    scope: "page",
    effect: "read",
    risk: "low",
    executor: "content",
    replay: "safe",
    permissions: [],
  },
  runtime: { outputTrust: "page", timeoutMs: 5_000, surfaces: ["agent"] },
});

async function waitForCondition(
  predicate: () => boolean | Promise<boolean>,
  timeoutMs = 3_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
  throw new Error("Timed out waiting for condition");
}

describe("shouldSuggestLive conservative handoff policy", () => {
  it("stays invisible when Live is not configured or already active", () => {
    expect(
      shouldSuggestLive({ instruction: "开启 Live 模式帮我调海报", liveConfigured: false }),
    ).toMatchObject({ suggest: false, trigger: "none", reason: "live-not-configured" });

    expect(
      shouldSuggestLive({
        instruction: "开启 Live 模式",
        liveConfigured: true,
        alreadyLive: true,
      }),
    ).toMatchObject({ suggest: false, trigger: "none", reason: "already-live" });
  });

  it("blocks negated phrasing even when keywords match", () => {
    for (const phrase of [
      "不要开 Live，普通模式帮我查一下价格",
      "别用实时视频流，直接填表",
      "关闭 Live 模式",
      "don't use live mode, just fill the form",
    ]) {
      expect(shouldSuggestLive({ instruction: phrase, liveConfigured: true })).toMatchObject({
        suggest: false,
        trigger: "none",
        reason: "explicit-decline",
      });
    }
  });

  it("never triggers proactively for ordinary DOM/form/reading tasks", () => {
    expect(
      shouldSuggestLive({
        instruction: "帮我填写这个表单并搜索最新价格",
        liveConfigured: true,
        domStallCount: 1,
        domCoverage: 0.9,
        hasCanvas: false,
      }),
    ).toMatchObject({ suggest: false, trigger: "none", reason: "standard-agent-sufficient" });
  });

  it("triggers conservatively for proactive canvas/stall/monitor cases and respects decline + cap while allowing explicit override", () => {
    // 2+ stalls on opaque visual surface
    expect(
      shouldSuggestLive({
        instruction: "点一下图上的红色标签",
        liveConfigured: true,
        domStallCount: 2,
        hasCanvas: true,
      }),
    ).toMatchObject({
      suggest: true,
      trigger: "proactive",
      recommendedMode: "live",
      requiresConfirmation: true,
      reason: "dom-stall-visual-recovery",
    });

    // Large canvas + interactive drawing intent
    expect(
      shouldSuggestLive({
        instruction: "在画布上画一个矩形并调整海报排版",
        liveConfigured: true,
        hasCanvas: true,
        canvasCoverage: 0.6,
      }),
    ).toMatchObject({
      suggest: true,
      trigger: "proactive",
      recommendedMode: "live",
      requiresConfirmation: true,
      reason: "large-canvas-interactive",
    });

    // Declined in session blocks proactive, but explicit request overrides decline
    expect(
      shouldSuggestLive({
        instruction: "帮我盯着这个仪表盘实时监控画面变化",
        liveConfigured: true,
        declinedInSession: true,
      }),
    ).toMatchObject({ suggest: false, reason: "declined-in-session" });

    expect(
      shouldSuggestLive({
        instruction: "开启 Live 模式帮我调海报",
        liveConfigured: true,
        declinedInSession: true,
      }),
    ).toMatchObject({
      suggest: true,
      trigger: "explicit",
      recommendedMode: "live",
      requiresConfirmation: true,
      reason: "explicit-user-request",
    });

    // Explicit duplex voice request recommends duplex
    expect(
      shouldSuggestLive({
        instruction: "打开全双工语音边看边说",
        liveConfigured: true,
        declinedInSession: true,
      }),
    ).toMatchObject({
      suggest: true,
      trigger: "explicit",
      recommendedMode: "duplex",
      requiresConfirmation: true,
      canAutoStart: false,
      reason: "explicit-duplex-request",
    });

    // Proactive cap (1 per session)
    expect(
      shouldSuggestLive({
        instruction: "帮我盯着屏幕实时监控进度",
        liveConfigured: true,
        proactiveSuggestionsShown: 1,
      }),
    ).toMatchObject({ suggest: false, reason: "proactive-budget-exhausted" });
  });

  it("checks configuration gate strictly (enabled + valid Gemini key)", () => {
    expect(
      isManualLiveConfigured(
        VisionStreamSettingsSchema.parse({
          duplexModel: { enabled: false, source: "standalone", apiKey: "AIzaValidKey" },
        }),
      ).configured,
    ).toBe(false);

    expect(
      isManualLiveConfigured(
        VisionStreamSettingsSchema.parse({
          duplexModel: { enabled: true, source: "standalone", apiKey: "" },
        }),
      ).configured,
    ).toBe(false);

    expect(
      isManualLiveConfigured(
        VisionStreamSettingsSchema.parse({
          duplexModel: { enabled: true, source: "standalone", apiKey: "AIzaValidKey" },
        }),
      ),
    ).toEqual({ configured: true, defaultModel: "gemini-live-1" });
  });
});

describe("AgentWorkflow conservative Live handoff tool & session guardrails", () => {
  async function createHarness(options: {
    liveConfigured: boolean;
    liveEnabled?: boolean;
    providerStream: ReturnType<typeof vi.fn>;
    dispatchTool?: ReturnType<typeof vi.fn>;
  }) {
    const db = new DuoFlowDatabase(`live-handoff-test-${crypto.randomUUID()}`);
    const supervisor = await AgentSupervisor.open(db);
    const registry = createVisionPluginRegistry();
    registry.register(openDiveVisionPlugin);

    const primaryProfile = ProviderProfileSchema.parse({
      id: "prof_primary",
      name: "Primary OpenAI",
      kind: "openai-responses",
      baseUrl: "https://api.example.test/v1",
      model: "gpt-4.1",
      apiKey: "sk-primary-test",
    });

    const sockets: FakeLiveSocket[] = [];
    const createdBodies: Array<Record<string, unknown>> = [];
    const dispatchTool =
      options.dispatchTool ??
      vi.fn(async () => ({
        ok: true as const,
        observation: "ok",
        outputTrust: "page" as const,
        durationMs: 4,
      }));

    const workflow = new AgentWorkflow({
      database: db,
      supervisor,
      tools: [SNAPSHOT_TOOL, CLICK_TOOL],
      loadProviderProfile: async () => primaryProfile,
      createProvider: (profile) => ({
        profile,
        stream:
          options.providerStream as unknown as import("@duoflow/agent-core").ModelProvider["stream"],
      }),
      dispatchTool: dispatchTool as unknown as ConstructorParameters<
        typeof AgentWorkflow
      >[0]["dispatchTool"],
      resolveFallbackDocumentTarget: (tabId) =>
        tabId === 42
          ? PageTargetSchema.parse({
              tabId: 42,
              frameId: 0,
              documentId: "doc_handoff_1",
              url: "https://canvas.example.test/poster",
            })
          : undefined,
      visionStreamBridge: {
        registry,
        loadSettings: async () =>
          VisionStreamSettingsSchema.parse({
            mode: "off",
            duplexModel: {
              enabled: options.liveEnabled ?? true,
              source: "standalone",
              apiKey: options.liveConfigured ? "AIzaSyLiveHandoffTestKey" : "",
              baseUrl: "",
              model: "gemini-live-1",
            },
          }),
        loadProviderProfiles: async () => [primaryProfile],
        createFrameSource: () => createFakeFrameSource(),
        createWebSocket: () => {
          const ws = new FakeLiveSocket();
          sockets.push(ws);
          queueMicrotask(() => ws.open());
          return ws;
        },
        fetch: createFakeInteractionsFetch(createdBodies),
      },
    });

    return { workflow, sockets, createdBodies, dispatchTool };
  }

  it("hides request_live_handoff completely when Live is not configured or disabled", async () => {
    const seenToolNames: string[][] = [];
    const seenSystemPrompts: string[] = [];
    const providerStream = vi.fn(async function* (request: {
      tools: Array<{ name: string }>;
      messages: Array<{ role: string; content: string }>;
    }) {
      seenToolNames.push(request.tools.map((t) => t.name));
      seenSystemPrompts.push(
        request.messages
          .filter((m) => m.role === "system")
          .map((m) => m.content)
          .join("\n"),
      );
      yield { type: "text" as const, delta: "普通模式完成" };
      yield { type: "finish" as const, reason: "stop" as const };
    });

    const target = {
      tabId: 42,
      frameId: 0,
      documentId: "doc_handoff_1",
      url: "https://canvas.example.test/poster",
    };

    const unconfigured = await createHarness({ liveConfigured: false, providerStream });
    const started1 = await unconfigured.workflow.start({
      prompt: "帮我看看页面",
      target,
    });
    await waitForCondition(async () => {
      const snap = await unconfigured.workflow.getSnapshot(started1.run.id);
      return snap?.run.status === "completed";
    });
    expect(seenToolNames[0]).not.toContain(REQUEST_LIVE_HANDOFF_TOOL_NAME);
    expect(seenSystemPrompts[0]).not.toContain(REQUEST_LIVE_HANDOFF_TOOL_NAME);

    const disabled = await createHarness({
      liveConfigured: true,
      liveEnabled: false,
      providerStream,
    });
    const started2 = await disabled.workflow.start({
      prompt: "开启 Live 模式帮我调海报",
      target,
    });
    await waitForCondition(async () => {
      const snap = await disabled.workflow.getSnapshot(started2.run.id);
      return snap?.run.status === "completed";
    });
    expect(seenToolNames[1]).not.toContain(REQUEST_LIVE_HANDOFF_TOOL_NAME);
    expect(seenSystemPrompts[1]).not.toContain(REQUEST_LIVE_HANDOFF_TOOL_NAME);
  });

  it("exposes request_live_handoff when configured, rejects ordinary proactive calls, enforces 1-per-session cap + decline memory, and honors explicit override + clean startManualLive", async () => {
    const target = {
      tabId: 42,
      frameId: 0,
      documentId: "doc_handoff_1",
      url: "https://canvas.example.test/poster",
    };

    let callSeq = 0;
    const toolObservations: string[] = [];
    const providerStream = vi.fn(async function* (request: {
      tools: Array<{ name: string }>;
      messages: Array<{ role: string; content: string }>;
    }) {
      expect(request.tools.map((t) => t.name)).toContain(REQUEST_LIVE_HANDOFF_TOOL_NAME);
      const lastToolMsg = request.messages.findLast((m) => m.role === "tool");
      const lastUserIdx = request.messages.findLastIndex(
        (m) =>
          m.role === "user" &&
          !m.content.includes("agent_status") &&
          !m.content.includes("<system-reminder>"),
      );
      const lastToolIdx = request.messages.findLastIndex((m) => m.role === "tool");
      if (lastToolMsg && lastToolIdx > lastUserIdx) {
        toolObservations.push(lastToolMsg.content);
        yield { type: "text" as const, delta: "已按工具返回收尾。" };
        yield { type: "finish" as const, reason: "stop" as const };
        return;
      }
      callSeq += 1;
      if (callSeq === 1) {
        // Attempt 1: Ordinary form query trying to trigger proactive handoff -> MUST be blocked!
        yield {
          type: "tool-call" as const,
          id: "tc_1",
          name: REQUEST_LIVE_HANDOFF_TOOL_NAME,
          arguments: {
            trigger: "proactive",
            reason: "我想切 Live",
            recommendedMode: "live",
          },
        };
        yield { type: "finish" as const, reason: "tool_calls" as const };
        return;
      }
      if (callSeq === 2) {
        // Attempt 2: Continuous monitoring intent -> allowed proactive (consumes budget 1/1)
        yield {
          type: "tool-call" as const,
          id: "tc_2",
          name: REQUEST_LIVE_HANDOFF_TOOL_NAME,
          arguments: {
            trigger: "proactive",
            reason: "需要持续盯屏观察仪表盘实时变化",
            initialGoal: "持续盯住仪表盘变化并提醒异常",
            recommendedMode: "live",
          },
        };
        yield { type: "finish" as const, reason: "tool_calls" as const };
        return;
      }
      if (callSeq === 3) {
        // Attempt 3: Second proactive attempt after decline -> MUST be blocked!
        yield {
          type: "tool-call" as const,
          id: "tc_3",
          name: REQUEST_LIVE_HANDOFF_TOOL_NAME,
          arguments: {
            trigger: "proactive",
            reason: "再次建议开启 Live",
            recommendedMode: "live",
          },
        };
        yield { type: "finish" as const, reason: "tool_calls" as const };
        return;
      }
      // Attempt 4: Explicit user request AFTER decline -> MUST succeed & return proposal!
      yield {
        type: "tool-call" as const,
        id: "tc_4",
        name: REQUEST_LIVE_HANDOFF_TOOL_NAME,
        arguments: {
          trigger: "explicit",
          reason: "按你的要求切换为 Live 实时看屏模式",
          initialGoal: "帮我调整海报主标题位置",
          recommendedMode: "live",
        },
      };
      yield { type: "finish" as const, reason: "tool_calls" as const };
    });

    const { workflow, sockets, createdBodies } = await createHarness({
      liveConfigured: true,
      providerStream,
    });

    // Turn 1: Ordinary query -> proactive rejected
    const run1 = await workflow.start({ prompt: "帮我填一下这个注册表单", target });
    await waitForCondition(async () => {
      const snap = await workflow.getSnapshot(run1.run.id);
      if (snap?.run.status === "failed") {
        throw new Error(
          `run1 failed: ${JSON.stringify(snap.run.taskError ?? snap.messages.at(-1))}`,
        );
      }
      return snap?.run.status === "completed";
    });
    expect(JSON.parse(toolObservations[0] ?? "{}")).toMatchObject({
      ok: false,
      code: "standard-agent-sufficient",
    });

    // Turn 2: Continuous monitoring -> proactive accepted once
    const run2 = await workflow.continueDraft(
      run1.run.id,
      "帮我盯着这个仪表盘实时监控画面变化",
      target,
    );
    await waitForCondition(
      async () => (await workflow.getSnapshot(run2.run.id))?.run.status === "completed",
    );
    const proposal2 = extractLiveHandoffProposalFromToolResult(toolObservations[1]);
    expect(proposal2).toMatchObject({
      kind: "live_handoff_proposal",
      trigger: "proactive",
      recommendedMode: "live",
      recommendedModel: "gemini-live-1",
      initialGoal: "持续盯住仪表盘变化并提醒异常",
      requiresConfirmation: true,
    });

    // User clicks "Keep Current Mode" -> decline recorded for this conversation
    workflow.declineLiveHandoff(run1.conversation.id);

    // Turn 3: Another proactive request -> blocked by declined-in-session
    const run3 = await workflow.continueDraft(run2.run.id, "继续帮我盯着屏幕变化", target);
    await waitForCondition(
      async () => (await workflow.getSnapshot(run3.run.id))?.run.status === "completed",
    );
    expect(JSON.parse(toolObservations[2] ?? "{}")).toMatchObject({
      ok: false,
      code: "declined-in-session",
    });

    // Turn 4: Explicit user request overrides decline!
    const run4 = await workflow.continueDraft(run3.run.id, "开启 Live 模式帮我调海报", target);
    await waitForCondition(
      async () => (await workflow.getSnapshot(run4.run.id))?.run.status === "completed",
    );
    const proposal4 = extractLiveHandoffProposalFromToolResult(toolObservations[3]);
    expect(proposal4).toMatchObject({
      trigger: "explicit",
      recommendedMode: "live",
      recommendedModel: "gemini-live-1",
      initialGoal: "帮我调整海报主标题位置",
    });

    // Because run4 completed cleanly and released the active mutex, startManualLive + sendManualLiveMessage succeeds!
    const startedLive = await workflow.startManualLive({
      target,
      conversationId: run1.conversation.id,
      runId: run4.run.id,
      recommendedMode: proposal4!.recommendedMode,
    });
    expect(startedLive.live.status).toBe("active");
    expect(startedLive.live.model).toBe("gemini-live-1");
    expect(createdBodies[0]?.model).toBe("gemini-live-1");

    await workflow.sendManualLiveMessage({
      text: proposal4!.initialGoal!,
      conversationId: startedLive.snapshot.conversation.id,
      runId: startedLive.snapshot.run.id,
    });
    expect(
      sockets[0]?.sent.some(
        (m) =>
          (m.event_type === "input" &&
            Array.isArray(m.content) &&
            m.content.some((part: { text?: string }) => part.text === "帮我调整海报主标题位置")) ||
          m.text === "帮我调整海报主标题位置",
      ),
    ).toBe(true);

    await workflow.stopManualLive("user_stopped");
  });
});

describe("SidePanelChat LiveHandoffCard UI flow", () => {
  function makeHandoffSnapshot(
    proposalOverrides?: Partial<{
      proposalId: string;
      trigger: "explicit" | "proactive";
      recommendedMode: "live" | "duplex";
      recommendedModel: string;
      reason: string;
      initialGoal?: string;
    }>,
  ) {
    const convId = ConversationIdSchema.parse(createId("conversation"));
    const runId = RunIdSchema.parse(createId("run"));
    const callId = createId("tool");
    const proposal = {
      kind: "live_handoff_proposal",
      proposalId: proposalOverrides?.proposalId ?? "tool_handoff_ui_1",
      trigger: proposalOverrides?.trigger ?? "explicit",
      recommendedMode: proposalOverrides?.recommendedMode ?? "live",
      recommendedModel: proposalOverrides?.recommendedModel ?? "gemini-live-1",
      reason: proposalOverrides?.reason ?? "已准备好开启 Live 实时看屏并继续调整海报。",
      reasonCode: "explicit-user-request",
      ...(proposalOverrides?.initialGoal ? { initialGoal: proposalOverrides.initialGoal } : {}),
      targetUrl: "https://canvas.example.test/poster",
      targetTitle: "海报编辑器",
      requiresConfirmation: true,
      createdAt: 1_000,
    };
    const userMsg = CanonicalMessageSchema.parse({
      id: MessageIdSchema.parse(createId("message")),
      conversationId: convId,
      role: "user",
      content: "开启 Live 模式帮我调海报",
      createdAt: 1_000,
      updatedAt: 1_000,
    });
    const assistantMsg = CanonicalMessageSchema.parse({
      id: MessageIdSchema.parse(createId("message")),
      conversationId: convId,
      role: "assistant",
      content: "已准备好 Live 交接卡片，点击下方按钮即可开启并继续。",
      toolCallIds: [callId],
      toolCalls: [
        {
          id: callId,
          name: REQUEST_LIVE_HANDOFF_TOOL_NAME,
          arguments: {
            trigger: proposal.trigger,
            reason: proposal.reason,
            recommendedMode: proposal.recommendedMode,
          },
          status: "committed",
        },
      ],
      createdAt: 1_500,
      updatedAt: 1_500,
    });
    const toolMsg = CanonicalMessageSchema.parse({
      id: MessageIdSchema.parse(createId("message")),
      conversationId: convId,
      role: "tool",
      content: JSON.stringify({ ok: true, proposal }),
      toolCallIds: [callId],
      toolResult: {
        toolCallId: callId,
        name: REQUEST_LIVE_HANDOFF_TOOL_NAME,
        result: JSON.stringify({ ok: true, proposal }),
        outputTrust: "trusted-status",
        status: "completed",
      },
      createdAt: 1_600,
      updatedAt: 1_600,
    });
    return AgentSessionSnapshotSchema.parse({
      run: AgentRunSchema.parse({
        id: runId,
        sessionId: SessionIdSchema.parse(createId("session")),
        conversationId: convId,
        mode: "autonomous",
        status: "completed",
        target: PageTargetSchema.parse({
          tabId: 42,
          frameId: 0,
          documentId: "doc_handoff_1",
          url: "https://canvas.example.test/poster",
        }),
        revision: 2,
        eventSequence: 2,
        createdAt: 1_000,
        updatedAt: 2_000,
      }),
      conversation: ConversationSchema.parse({
        id: convId,
        currentRunId: runId,
        title: "海报编辑",
        messageIds: [userMsg.id, assistantMsg.id, toolMsg.id],
        createdAt: 1_000,
        updatedAt: 2_000,
        revision: 2,
      }),
      messages: [userMsg, assistantMsg, toolMsg],
    });
  }

  it("renders LiveHandoffCard, starts Live + forwards initialGoal on accept, and records decline on keep-current", async () => {
    const user = userEvent.setup();
    const snapshot = makeHandoffSnapshot({
      initialGoal: "把海报主标题字号调大一点",
    });

    const startLive = vi.fn(async () => ({
      live: {
        status: "active" as const,
        conversationId: snapshot.conversation.id,
        runId: snapshot.run.id,
        tabId: 42,
        pageUrl: "https://canvas.example.test/poster",
        pageTitle: "海报编辑器",
        model: "gemini-live-1",
        isDuplex: false,
        supportsTextInput: true,
        framesSent: 1,
        turnsCompleted: 0,
        toolCallsExecuted: 0,
        duplicateToolCallsSkipped: 0,
        microphoneEnabled: false,
      },
      snapshot,
    }));
    const sendLive = vi.fn(async () => ({
      live: {
        status: "active" as const,
        conversationId: snapshot.conversation.id,
        runId: snapshot.run.id,
        tabId: 42,
        pageUrl: "https://canvas.example.test/poster",
        pageTitle: "海报编辑器",
        model: "gemini-live-1",
        isDuplex: false,
        supportsTextInput: true,
        framesSent: 2,
        turnsCompleted: 0,
        toolCallsExecuted: 0,
        duplicateToolCallsSkipped: 0,
        microphoneEnabled: false,
      },
      snapshot,
    }));
    const declineLiveHandoff = vi.fn(async () => ({ declinedInSession: true as const }));

    const agentSource = {
      getTabId: vi.fn(async () => 42),
      getStatusSummary: vi.fn(async () => ({
        activeCount: 0,
        approvalCount: 0,
        uncertainCount: 0,
        tabActiveCount: 0,
      })),
      setConversationPermission: vi.fn(async () => snapshot),
      current: vi.fn(async () => snapshot),
      create: vi.fn(async () => snapshot),
      list: vi.fn(async () => [snapshot]),
      listHistory: vi.fn(async () => [snapshot]),
      get: vi.fn(async () => snapshot),
      getHistory: vi.fn(async () => snapshot),
      start: vi.fn(async () => snapshot),
      continueDraft: vi.fn(async () => snapshot),
      stop: vi.fn(async () => undefined),
      subscribe: vi.fn(() => () => undefined),
      getLiveState: vi.fn(async () => ({
        status: "idle" as const,
        framesSent: 0,
        turnsCompleted: 0,
        toolCallsExecuted: 0,
        duplicateToolCallsSkipped: 0,
        microphoneEnabled: false,
      })),
      startLive,
      sendLive,
      stopLive: vi.fn(async () => ({
        status: "idle" as const,
        framesSent: 0,
        turnsCompleted: 0,
        toolCallsExecuted: 0,
        duplicateToolCallsSkipped: 0,
        microphoneEnabled: false,
      })),
      declineLiveHandoff,
    };

    const tabSource = {
      follow: vi.fn((listener: (tab: { id: number; url: string; title: string }) => void) => {
        listener({
          id: 42,
          url: "https://canvas.example.test/poster",
          title: "海报编辑器",
        });
        return () => undefined;
      }),
    };

    const draftSource = {
      get: vi.fn(async () => undefined),
      save: vi.fn(async (_id, draft) => draft),
      clear: vi.fn(async () => undefined),
      subscribe: vi.fn(() => () => undefined),
    };

    const artifactSource = {
      get: vi.fn(async () => {
        throw new Error("not used");
      }),
      put: vi.fn(async () => createId("artifact")),
    };

    const { unmount } = render(
      <SidePanelChat
        agentSource={agentSource as unknown as import("../agent/source").AgentSource}
        tabSource={tabSource}
        draftSource={
          draftSource as unknown as import("../chat/draft-source").ConversationDraftSource
        }
        artifactSource={artifactSource as unknown as import("../artifacts/source").ArtifactSource}
      />,
    );

    const card = await screen.findByTestId("live-handoff-card");
    expect(card).toHaveAttribute("data-handoff-status", "pending");
    expect(card).toHaveTextContent("把海报主标题字号调大一点");
    expect(card).toHaveTextContent("gemini-live-1");

    await user.click(screen.getByTestId("live-handoff-accept"));

    await waitFor(() => expect(startLive).toHaveBeenCalledTimes(1));
    expect(startLive).toHaveBeenCalledWith({
      conversationId: snapshot.conversation.id,
      runId: snapshot.run.id,
      recommendedMode: "live",
    });
    await waitFor(() => expect(sendLive).toHaveBeenCalledTimes(1));
    expect(sendLive).toHaveBeenCalledWith({
      text: "把海报主标题字号调大一点",
      conversationId: snapshot.conversation.id,
      runId: snapshot.run.id,
    });
    await waitFor(() =>
      expect(screen.getByTestId("live-handoff-card")).toHaveAttribute(
        "data-handoff-status",
        "accepted",
      ),
    );
    unmount();

    // Now verify decline button collapses card & calls declineLiveHandoff
    render(
      <SidePanelChat
        agentSource={agentSource as unknown as import("../agent/source").AgentSource}
        tabSource={tabSource}
        draftSource={
          draftSource as unknown as import("../chat/draft-source").ConversationDraftSource
        }
        artifactSource={artifactSource as unknown as import("../artifacts/source").ArtifactSource}
      />,
    );
    await screen.findByTestId("live-handoff-card");
    await user.click(screen.getByTestId("live-handoff-decline"));
    await waitFor(() => expect(declineLiveHandoff).toHaveBeenCalledWith(snapshot.conversation.id));
    expect(screen.getByTestId("live-handoff-card")).toHaveAttribute(
      "data-handoff-status",
      "declined",
    );
  });
});
