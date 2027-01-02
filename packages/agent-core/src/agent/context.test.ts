import {
  type CanonicalMessage,
  CanonicalMessageSchema,
  createId,
  type MessageId,
  MessageIdSchema,
  type ToolCallId,
  ToolCallIdSchema,
} from "@duoflow/contracts";
import { describe, expect, it } from "vitest";
import {
  computeEpochFoldCutoff,
  estimateModelRequestTokens,
  projectModelContext,
  resolveContextProjectionBudget,
} from "./context";
import { parsePromptEnvelopeXml } from "./prompt-envelope";

const conversationId = createId("conversation");

function message(
  role: CanonicalMessage["role"],
  content: string,
  options: {
    id?: MessageId;
    reasoning?: string;
    toolCallIds?: ToolCallId[];
    contextSummary?: CanonicalMessage["contextSummary"];
    createdAt?: number;
  } = {},
): CanonicalMessage {
  return CanonicalMessageSchema.parse({
    id: options.id ?? createId("message"),
    conversationId,
    role,
    content,
    ...(options.reasoning === undefined ? {} : { reasoning: options.reasoning }),
    ...(options.toolCallIds === undefined ? {} : { toolCallIds: options.toolCallIds }),
    ...(options.contextSummary === undefined ? {} : { contextSummary: options.contextSummary }),
    createdAt: options.createdAt ?? 1,
    updatedAt: options.createdAt ?? 1,
  });
}

describe("projectModelContext", () => {
  it("keeps finalized failed tool receipts while excluding interrupted assistant output", () => {
    const callId = ToolCallIdSchema.parse(createId("tool"));
    const assistant = CanonicalMessageSchema.parse({
      ...message("assistant", ""),
      toolCallIds: [callId],
      toolCalls: [{ id: "rejected-write", name: "manage_system_prompt", arguments: {} }],
    });
    const failure = CanonicalMessageSchema.parse({
      ...message("tool", "用户拒绝了此工具调用"),
      status: "error",
      toolCallIds: [callId],
      toolResult: {
        toolCallId: "rejected-write",
        name: "manage_system_prompt",
        result: "用户拒绝了此工具调用",
        status: "failed",
        outputTrust: "trusted-status",
      },
    });
    const interrupted = CanonicalMessageSchema.parse({
      ...message("assistant", "incomplete output"),
      status: "error",
    });
    const messages = [message("user", "update prompt"), assistant, failure, interrupted];
    for (const completeHistory of [false, true]) {
      const projected = projectModelContext(messages, { contextWindow: 1000, completeHistory });
      expect(projected).toEqual(messages.slice(0, 3));
      expect(projected[2]?.toolResult?.toolCallId).toBe(projected[1]?.toolCalls?.[0]?.id);
    }
  });

  it("projects finalized call receipts without exposing interrupted assistant prose", () => {
    const physicalId = ToolCallIdSchema.parse(createId("tool"));
    const call = CanonicalMessageSchema.parse({
      ...message("assistant", "interrupted prose"),
      toolCallIds: [physicalId],
      status: "error",
      reasoning: "interrupted reasoning",
      toolCalls: [{ id: "settled-call", name: "run_js", arguments: {}, status: "failed" }],
    });
    const receipt = CanonicalMessageSchema.parse({
      ...message("tool", "version changed"),
      toolCallIds: [physicalId],
      status: "error",
      toolResult: {
        toolCallId: "settled-call",
        name: "run_js",
        status: "failed",
        result: "version changed",
        outputTrust: "trusted-status",
      },
    });
    const projected = projectModelContext([message("user", "task"), call, receipt], {
      contextWindow: 1000,
    });
    expect(projected[1]).toMatchObject({
      role: "assistant",
      content: "",
      status: "complete",
      toolCalls: [{ id: "settled-call" }],
    });
    expect(projected[1]).not.toHaveProperty("reasoning");
    expect(projected[2]?.content).toBe("version changed");
    expect(call.content).toBe("interrupted prose");
  });

  it.each(["before", "after"])(
    "does not settle an unidentified interrupted call from another task's receipt %s it",
    (receiptOrder) => {
      const physicalId = ToolCallIdSchema.parse(createId("tool"));
      const completed = CanonicalMessageSchema.parse({
        ...message("assistant", ""),
        toolCallIds: [physicalId],
        toolCalls: [{ id: "provider-reused", name: "run_js", arguments: { code: "old" } }],
      });
      const receipt = CanonicalMessageSchema.parse({
        ...message("tool", "old task result"),
        toolCallIds: [physicalId],
        toolResult: {
          toolCallId: "provider-reused",
          name: "run_js",
          status: "completed",
          result: "old task result",
          outputTrust: "trusted-status",
        },
      });
      const interrupted = CanonicalMessageSchema.parse({
        ...message("assistant", "unfinished task"),
        status: "error",
        toolCalls: [{ id: "provider-reused", name: "run_js", arguments: { code: "new" } }],
      });
      const finishedTask = [message("user", "finished task"), completed, receipt];
      const unfinishedTask = [message("user", "unfinished task"), interrupted];
      const messages =
        receiptOrder === "before"
          ? [...finishedTask, ...unfinishedTask]
          : [...unfinishedTask, ...finishedTask];
      for (const completeHistory of [false, true]) {
        const projected = projectModelContext(messages, { contextWindow: 1000, completeHistory });
        expect(projected).not.toContainEqual(expect.objectContaining({ id: interrupted.id }));
        expect(projected).toContainEqual(completed);
        expect(projected).toContainEqual(receipt);
      }
    },
  );

  it.each(["different physical call", "missing receipt identity", "different tool name"])(
    "does not settle an interrupted call using a receipt with %s",
    (mismatch) => {
      const physicalId = ToolCallIdSchema.parse(createId("tool"));
      const interrupted = CanonicalMessageSchema.parse({
        ...message("assistant", "unfinished task"),
        toolCallIds: [physicalId],
        status: "error",
        toolCalls: [{ id: "provider-reused", name: "run_js", arguments: {} }],
      });
      const receipt = CanonicalMessageSchema.parse({
        ...message("tool", "unrelated result"),
        toolCallIds:
          mismatch === "missing receipt identity"
            ? []
            : [mismatch === "different physical call" ? createId("tool") : physicalId],
        toolResult: {
          toolCallId: "provider-reused",
          name: mismatch === "different tool name" ? "other_alias" : "run_js",
          status: "completed",
          result: "unrelated result",
          outputTrust: "trusted-status",
        },
      });
      for (const completeHistory of [false, true]) {
        const projected = projectModelContext([message("user", "task"), interrupted, receipt], {
          contextWindow: 1000,
          completeHistory,
        });
        expect(projected).not.toContainEqual(expect.objectContaining({ id: interrupted.id }));
      }
    },
  );

  it("reduces local context budget by the model calibration factor", () => {
    const messages = [
      message("system", "system"),
      message("user", "x".repeat(220)),
      message("assistant", "older answer"),
      message("user", "latest"),
    ];

    expect(
      projectModelContext(messages, { contextWindow: 120 }).map(({ content }) => content),
    ).toContain("older answer");
    expect(
      projectModelContext(messages, { contextWindow: 120, calibrationFactor: 2 }).map(
        ({ content }) => content,
      ),
    ).not.toContain("older answer");
  });

  it("estimates provider text, image, and tool request content", () => {
    expect(
      estimateModelRequestTokens({
        messages: [
          { role: "user", content: "hello世界" },
          {
            role: "user",
            content: [
              { type: "text", text: "test" },
              { type: "image", mediaType: "image/png", data: "base64" },
            ],
          },
        ],
        tools: [],
      }),
    ).toBe(406);
  });

  it.each(["page_snapshot", "get_page_text", "resolve_text"])(
    "marks a retained %s receipt stale when a newer history round is omitted",
    (name) => {
      const toolCallId = ToolCallIdSchema.parse(createId("tool"));
      const oldResult = "The old document contained a private button label.";
      const call = CanonicalMessageSchema.parse({
        ...message("assistant", ""),
        toolCallIds: [toolCallId],
        toolCalls: [{ id: "old-page-call", name, arguments: {} }],
      });
      const receipt = CanonicalMessageSchema.parse({
        ...message("tool", oldResult, { toolCallIds: [toolCallId] }),
        status: "complete",
        toolResult: {
          toolCallId,
          name,
          result: oldResult,
          outputTrust: "page",
          status: "completed",
        },
      });
      const skippedRound = [
        message("user", "Request between page snapshots"),
        message("assistant", "x".repeat(100_000)),
      ];
      const latestRequest = message("user", "Inspect the current page");
      const projected = projectModelContext(
        [message("user", "Read the old page"), call, receipt, ...skippedRound, latestRequest],
        { contextWindow: 20_000 },
      );
      const projectedReceipt = projected.find(({ id }) => id === receipt.id);

      expect(projectedReceipt?.content).toContain("历史页面状态已过期");
      expect(projectedReceipt?.toolResult?.result).toBe(projectedReceipt?.content);
      expect(projectedReceipt?.toolResult?.result).toContain("page_snapshot");
      expect(projected.map(({ id }) => id)).not.toContain(skippedRound[0]?.id);
      expect(receipt.toolResult?.result).toBe(oldResult);
    },
  );

  it("keeps the page state returned after the latest user request", () => {
    const toolCallId = ToolCallIdSchema.parse(createId("tool"));
    const currentResult = "The current document contains a Save button.";
    const receipt = CanonicalMessageSchema.parse({
      ...message("tool", currentResult, { toolCallIds: [toolCallId] }),
      status: "complete",
      toolResult: {
        toolCallId,
        name: "page_snapshot",
        result: currentResult,
        outputTrust: "page",
        status: "completed",
      },
    });

    const projected = projectModelContext([message("user", "Inspect this page"), receipt], {
      contextWindow: 1_000,
    });
    expect(projected.find(({ id }) => id === receipt.id)).toEqual(receipt);
  });

  it("keeps older page state when its complete history is still in the projection", () => {
    const toolCallId = ToolCallIdSchema.parse(createId("tool"));
    const result = "The earlier page contained a Save button.";
    const call = CanonicalMessageSchema.parse({
      ...message("assistant", ""),
      toolCallIds: [toolCallId],
      toolCalls: [{ id: "page-call", name: "page_snapshot", arguments: {} }],
    });
    const receipt = CanonicalMessageSchema.parse({
      ...message("tool", result, { toolCallIds: [toolCallId] }),
      status: "complete",
      toolResult: {
        toolCallId,
        name: "page_snapshot",
        result,
        outputTrust: "page",
        status: "completed",
      },
    });
    const projected = projectModelContext(
      [message("user", "Read this page"), call, receipt, message("user", "What was on it?")],
      { contextWindow: 1_000 },
    );

    expect(projected.find(({ id }) => id === receipt.id)).toEqual(receipt);
  });

  it("preserves failed page-state diagnostics after a newer user request", () => {
    const toolCallId = ToolCallIdSchema.parse(createId("tool"));
    const failure = "page_snapshot failed: target document was replaced";
    const receipt = CanonicalMessageSchema.parse({
      ...message("tool", failure, { toolCallIds: [toolCallId] }),
      status: "error",
      toolResult: {
        toolCallId,
        name: "page_snapshot",
        result: failure,
        outputTrust: "page",
        status: "failed",
      },
    });

    const projected = projectModelContext(
      [message("user", "Inspect the page"), receipt, message("user", "Retry on the current page")],
      { contextWindow: 1_000 },
    );
    expect(projected.find(({ id }) => id === receipt.id)).toEqual(receipt);
  });

  it("uses the latest summary as the boundary for earlier non-system messages", () => {
    const oldAssistantId = MessageIdSchema.parse(createId("message"));
    const messages = [
      message("system", "Always inspect before acting"),
      message("user", "obsolete request"),
      message("assistant", "obsolete answer", { id: oldAssistantId }),
      message("system", "The user asked for a complete audit", {
        contextSummary: {
          throughMessageId: oldAssistantId,
          originalMessageCount: 2,
          estimatedTokens: 120,
        },
      }),
      message("user", "recent request"),
    ];

    const projected = projectModelContext(messages, { contextWindow: 1000 });

    expect(projected[0]?.content).toBe("Always inspect before acting");
    expect(projected[1]?.role).toBe("user");
    const parsedSummary = parsePromptEnvelopeXml(String(projected[1]?.content));
    expect(parsedSummary).toMatchObject({
      tag: "duoflow_context",
      kind: "context",
      attrs: {
        source: "conversation-summary",
        trust: "untrusted",
        historical: "true",
        instruction:
          "较早对话的压缩摘要，仅作历史上下文；后续原始消息、用户最新要求和系统安全规则优先",
      },
    });
    expect(JSON.parse(parsedSummary?.payload ?? "")).toEqual({
      summary: "The user asked for a complete audit",
    });
    expect(projected[2]?.content).toBe("recent request");
    expect(messages).toHaveLength(5);
  });

  it("keeps the summary tail and its protected first user message", () => {
    const boundaryId = MessageIdSchema.parse(createId("message"));
    const anchorId = MessageIdSchema.parse(createId("message"));
    const messages = [
      message("system", "system"),
      message("user", "compressed request"),
      message("assistant", "compressed answer", { id: boundaryId }),
      message("user", "tail anchor", { id: anchorId }),
      message("assistant", "tail response"),
      message("user", "latest request"),
      message("system", "summary", {
        contextSummary: {
          throughMessageId: boundaryId,
          anchorUserId: anchorId,
          originalMessageCount: 2,
          estimatedTokens: 40,
        },
      }),
    ];

    const projected = projectModelContext(messages, { contextWindow: 1_000 });
    const content = projected.map(({ content }) => content);

    expect(content).toContain("tail anchor");
    expect(content).toContain("tail response");
    expect(content).toContain("latest request");
    expect(content).not.toContain("compressed request");
    expect(content).not.toContain("compressed answer");
  });

  it("never clips the protected summary anchor when it is also the latest user message", () => {
    const through = message("assistant", "compacted answer");
    const latestAnchor = message("user", "latest anchor ".repeat(500));
    const summary = message("system", "summary", {
      contextSummary: {
        throughMessageId: through.id,
        anchorUserId: latestAnchor.id,
        sourceLastMessageId: latestAnchor.id,
        historyProjectionBudget: 240,
        originalMessageCount: 2,
        estimatedTokens: 40,
      },
    });

    const projected = projectModelContext([through, latestAnchor, summary], {
      contextWindow: 100,
    });

    expect(projected.map(({ id }) => id)).toContain(latestAnchor.id);
    expect(projected.find(({ id }) => id === latestAnchor.id)?.content).toBe(latestAnchor.content);
  });

  it("keeps the compacted request prefix stable while projecting later turns under the current budget", () => {
    const through = message("assistant", "Earlier answer");
    const anchor = message("user", "Follow-up");
    const stableTail = message("assistant", "Stable tail answer");
    const summary = message("system", "Context summary", {
      contextSummary: {
        throughMessageId: through.id,
        anchorUserId: anchor.id,
        sourceLastMessageId: stableTail.id,
        historyProjectionBudget: 240,
        originalMessageCount: 2,
        estimatedTokens: 40,
      },
    });
    const base = [message("user", "Earlier request"), through, anchor, stableTail, summary];
    const initial = projectModelContext(base, { contextWindow: 300 });
    const laterRounds = [
      message("user", "A later request ".repeat(30)),
      message("assistant", "A later answer ".repeat(30)),
      message("user", "The newest request ".repeat(30)),
      message("assistant", "The newest answer ".repeat(30)),
    ];
    const later = projectModelContext([...base, ...laterRounds], { contextWindow: 300 });

    expect(initial.map(({ id }) => id)).toContain(stableTail.id);
    expect(later.map(({ id }) => id).slice(0, initial.length)).toEqual(initial.map(({ id }) => id));
    expect(later.map(({ id }) => id)).toContain(laterRounds.at(-1)?.id);
  });

  it("preserves all active history for legacy summaries without a valid source boundary", () => {
    const through = message("assistant", "compacted answer");
    const activeHistory = [
      message("user", "older request ".repeat(1_000)),
      message("assistant", "older answer ".repeat(1_000)),
      message("user", "latest request"),
    ];
    const summaryBase = {
      throughMessageId: through.id,
      originalMessageCount: 2,
      estimatedTokens: 40,
    };
    const legacySummaries = [
      summaryBase,
      { ...summaryBase, sourceLastMessageId: MessageIdSchema.parse(createId("message")) },
    ];

    for (const contextSummary of legacySummaries) {
      const summary = message("system", "summary", { contextSummary });
      const projected = projectModelContext([through, ...activeHistory, summary], {
        contextWindow: 120,
      });

      expect(projected.map(({ id }) => id)).toEqual([
        summary.id,
        ...activeHistory.map(({ id }) => id),
      ]);
    }
  });

  it("uses the recent-history fallback to keep a legacy summary prefix stable", () => {
    const through = message("assistant", "compacted answer");
    const anchor = message("user", "protected anchor");
    const tail = Array.from({ length: 8 }, (_, index) => [
      message("user", `batch ${index} request ${"x".repeat(6_000)}`),
      message("assistant", `batch ${index} answer ${"y".repeat(6_000)}`),
    ]).flat();
    const summary = message("system", "summary", {
      contextSummary: {
        throughMessageId: through.id,
        anchorUserId: anchor.id,
        sourceLastMessageId: tail.at(-1)?.id,
        originalMessageCount: 2,
        estimatedTokens: 40,
      },
    });
    const base = [through, anchor, ...tail, summary];
    const initial = projectModelContext(base, { contextWindow: 40_000 });
    const appended = [message("user", "next batch"), message("assistant", "next result")];
    const later = projectModelContext([...base, ...appended], { contextWindow: 40_000 });

    expect(later.map(({ id }) => id).slice(0, initial.length)).toEqual(initial.map(({ id }) => id));
    expect(later.map(({ id }) => id)).toContain(appended[0]?.id);
  });

  it("counts assistant reasoning toward the context budget", () => {
    const messages = [
      message("system", "system"),
      message("user", "older user request"),
      message("assistant", "short answer", { reasoning: "r".repeat(1200) }),
      message("user", "latest request"),
    ];

    const projected = projectModelContext(messages, { contextWindow: 120 });

    expect(projected.map(({ content }) => content)).toEqual(["system", "latest request"]);
  });

  it("never includes a recent tool result without its assistant tool call", () => {
    const toolCallId = ToolCallIdSchema.parse(createId("tool"));
    const messages = [
      message("system", "system"),
      message("user", "x".repeat(1000)),
      message("assistant", "checking", { toolCallIds: [toolCallId] }),
      message("tool", "page title", { toolCallIds: [toolCallId] }),
      message("user", "latest"),
    ];

    const projected = projectModelContext(messages, { contextWindow: 120 });
    const roles = projected.map(({ role }) => role);

    expect(projected.map(({ content }) => content)).toContain("latest");
    expect(roles.includes("tool")).toBe(roles.includes("assistant"));
  });

  it("keeps persistent UI notices out of model context", () => {
    const messages = [
      message("system", "system"),
      CanonicalMessageSchema.parse({
        ...message("system", "请求失败：provider token: secret"),
        kind: "notice",
        noticeLevel: "error",
      }),
      message("user", "retry with another provider"),
    ];

    expect(
      projectModelContext(messages, { contextWindow: 1_000 }).map(({ content }) => content),
    ).toEqual(["system", "retry with another provider"]);
  });

  it("reserves the latest user turn on tight windows instead of overflowing the budget with prefix history", () => {
    const through = message("assistant", "old answer");
    const prefix = [
      message("user", `prefix ask ${"p".repeat(1_200)}`),
      message("assistant", `prefix reply ${"q".repeat(1_200)}`),
    ];
    const summary = message("system", `summary ${"s".repeat(600)}`, {
      contextSummary: {
        throughMessageId: through.id,
        sourceLastMessageId: prefix.at(-1)?.id,
        historyProjectionBudget: 2_000,
        originalMessageCount: 2,
        estimatedTokens: 200,
      },
    });
    const latest = message("user", `latest turn ${"u".repeat(1_200)}`);
    const projected = projectModelContext([through, ...prefix, summary, latest], {
      contextWindow: 1_200,
      outputReserveTokens: 200,
    });

    expect(projected.map(({ id }) => id)).toEqual([summary.id, latest.id]);
  });

  it("uses quantized batch folding for page_snapshot and get_page_html to preserve KV cache prefix stability", () => {
    const makeReceipt = (name: "page_snapshot" | "get_page_html", rev: number, payload: string) => {
      const toolCallId = ToolCallIdSchema.parse(createId("tool"));
      const call = CanonicalMessageSchema.parse({
        ...message("assistant", ""),
        toolCallIds: [toolCallId],
        toolCalls: [{ id: `call-${name}-${rev}`, name, arguments: {} }],
      });
      const receipt = CanonicalMessageSchema.parse({
        ...message("tool", payload, { toolCallIds: [toolCallId] }),
        status: "complete",
        toolResult: {
          toolCallId,
          name,
          result: payload,
          outputTrust: "page",
          status: "completed",
        },
      });
      return { call, receipt };
    };
    const bigSnapshot = (rev: number) =>
      JSON.stringify({
        documentId: `doc-${rev}`,
        revision: rev,
        url: `https://example.test/step-${rev}`,
        title: `Step ${rev}`,
        truncated: false,
        alerts: rev === 1 ? ["Validation error"] : [],
        nodes: Array.from({ length: 12 }, (_, idx) => ({
          index: idx + 1,
          tag: "button",
          role: "button",
          name: `Action ${rev}-${idx + 1} ${"x".repeat(30)}`,
        })),
      });
    const bigHtml = (rev: number) =>
      JSON.stringify({ html: `<div id="step-${rev}">${"a".repeat(800)}</div>` });

    const snapshots = Array.from({ length: 12 }, (_, idx) =>
      makeReceipt("page_snapshot", idx + 1, bigSnapshot(idx + 1)),
    );
    const htmlReads = Array.from({ length: 10 }, (_, idx) =>
      makeReceipt("get_page_html", idx + 1, bigHtml(idx + 1)),
    );
    const userMsg = message("user", "Fill the multi-step form");

    // 1. Below trigger count (9 snapshots): ZERO mid-history mutations for KV cache stability
    const belowTrigger = projectModelContext(
      [userMsg, ...snapshots.slice(0, 9).flatMap((s) => [s.call, s.receipt])],
      { contextWindow: 200_000 },
    );
    const belowById = new Map(belowTrigger.map((m) => [m.id, m]));
    for (const snap of snapshots.slice(0, 9)) {
      expect(belowById.get(snap.receipt.id)?.content).toBe(snap.receipt.content);
    }

    // 2. At trigger count (10 snapshots & 10 HTML reads): folds the first batch of 8, keeps latest 2 verbatim
    const atTen = projectModelContext(
      [
        userMsg,
        ...snapshots.slice(0, 10).flatMap((s) => [s.call, s.receipt]),
        ...htmlReads.flatMap((h) => [h.call, h.receipt]),
      ],
      { contextWindow: 200_000 },
    );
    const tenById = new Map(atTen.map((m) => [m.id, m]));
    const s1Folded = JSON.parse(tenById.get(snapshots[0]!.receipt.id)?.content ?? "{}") as Record<
      string,
      unknown
    >;
    expect(s1Folded).toMatchObject({
      folded: true,
      url: "https://example.test/step-1",
      title: "Step 1",
      revision: 1,
      nodeCount: 12,
      alerts: ["Validation error"],
    });
    for (const snap of snapshots.slice(0, 8)) {
      expect(tenById.get(snap.receipt.id)?.content).toContain('"folded":true');
    }
    for (const snap of snapshots.slice(8, 10)) {
      expect(tenById.get(snap.receipt.id)?.content).toBe(snap.receipt.content);
    }
    for (const html of htmlReads.slice(0, 8)) {
      expect(tenById.get(html.receipt.id)?.content).toContain('"folded":true');
    }
    for (const html of htmlReads.slice(8, 10)) {
      expect(tenById.get(html.receipt.id)?.content).toBe(html.receipt.content);
    }

    // 3. Between batch boundaries (11 and 12 snapshots): folded prefix stays BYTE-IDENTICAL to 10!
    const atTwelve = projectModelContext(
      [userMsg, ...snapshots.flatMap((s) => [s.call, s.receipt])],
      { contextWindow: 200_000 },
    );
    const twelveById = new Map(atTwelve.map((m) => [m.id, m]));
    for (const snap of snapshots.slice(0, 8)) {
      expect(twelveById.get(snap.receipt.id)?.content).toBe(tenById.get(snap.receipt.id)?.content);
    }
    for (const snap of snapshots.slice(8, 12)) {
      expect(twelveById.get(snap.receipt.id)?.content).toBe(snap.receipt.content);
    }
  });

  it("folds bulky get_page_text, page_batch_actions, and run_js in quantized 10/8 batches aligned with snapshot folding", () => {
    // Default quantized cadence matches snapshot/HTML folding (trigger=10, keep=2, stride=8)
    expect(computeEpochFoldCutoff(9)).toBe(0);
    expect(computeEpochFoldCutoff(10)).toBe(8);
    expect(computeEpochFoldCutoff(17)).toBe(8);
    expect(computeEpochFoldCutoff(18)).toBe(16);
    // Custom (trigger, keepMin, stride) parameters remain supported
    expect(computeEpochFoldCutoff(3, 4, 2, 3)).toBe(0);
    expect(computeEpochFoldCutoff(4, 4, 2, 3)).toBe(2);
    expect(computeEpochFoldCutoff(6, 4, 2, 3)).toBe(2);
    expect(computeEpochFoldCutoff(7, 4, 2, 3)).toBe(5);

    const makeToolPair = (name: string, idx: number, payload: string) => {
      const toolCallId = ToolCallIdSchema.parse(createId("tool"));
      const call = CanonicalMessageSchema.parse({
        ...message("assistant", ""),
        toolCallIds: [toolCallId],
        toolCalls: [{ id: `c-${name}-${idx}`, name, arguments: {} }],
      });
      const receipt = CanonicalMessageSchema.parse({
        ...message("tool", payload, { toolCallIds: [toolCallId] }),
        status: "complete",
        toolResult: {
          toolCallId,
          name,
          result: payload,
          outputTrust: "page",
          status: "completed",
        },
      });
      return { call, receipt };
    };

    const texts = Array.from({ length: 11 }, (_, idx) =>
      makeToolPair(
        "get_page_text",
        idx + 1,
        JSON.stringify({
          url: `https://example.test/p/${idx + 1}`,
          title: `Page ${idx + 1}`,
          text: `Content block ${idx + 1} ${"w".repeat(1200)}`,
        }),
      ),
    );
    const batches = Array.from({ length: 10 }, (_, idx) =>
      makeToolPair(
        "page_batch_actions",
        idx + 1,
        JSON.stringify({
          ok: true,
          completedSteps: 3,
          causalDelta: {
            urlChanged: idx === 0 ? { from: "/a", to: "/b" } : undefined,
            validationErrors: idx === 0 ? ["Invalid zip"] : [],
            added: Array.from({ length: 20 }, (_, k) => `line-${k}-${"z".repeat(40)}`),
          },
        }),
      ),
    );
    const scripts = Array.from({ length: 10 }, (_, idx) =>
      makeToolPair(
        "run_js",
        idx + 1,
        JSON.stringify({ rows: Array(40).fill(`item-${idx + 1}-${"q".repeat(30)}`) }),
      ),
    );

    // Below trigger (9 calls): zero mid-history mutations for KV cache stability
    const belowTrigger = projectModelContext(
      [
        message("user", "Extract and process catalog"),
        ...texts.slice(0, 9).flatMap((t) => [t.call, t.receipt]),
      ],
      { contextWindow: 200_000 },
    );
    const belowById = new Map(belowTrigger.map((m) => [m.id, m]));
    for (const pair of texts.slice(0, 9)) {
      expect(belowById.get(pair.receipt.id)?.content).toBe(pair.receipt.content);
    }

    const projected = projectModelContext(
      [
        message("user", "Extract and process catalog"),
        ...texts.flatMap((t) => [t.call, t.receipt]),
        ...batches.flatMap((b) => [b.call, b.receipt]),
        ...scripts.flatMap((s) => [s.call, s.receipt]),
      ],
      { contextWindow: 200_000 },
    );
    const byId = new Map(projected.map((m) => [m.id, m]));

    // 11 get_page_text -> quantized cutoff = 8 (0..7 folded, 8..10 intact for prefix stability)
    for (const pair of texts.slice(0, 8)) {
      expect(byId.get(pair.receipt.id)?.content).toContain('"folded":true');
    }
    for (const pair of texts.slice(8)) {
      expect(byId.get(pair.receipt.id)?.content).toBe(pair.receipt.content);
    }

    const b0Pair = batches[0];
    const b8Pair = batches[8];
    const b9Pair = batches[9];
    const s0Pair = scripts[0];
    const s8Pair = scripts[8];
    if (!b0Pair || !b8Pair || !b9Pair || !s0Pair || !s8Pair) {
      throw new Error("Expected fixture pairs");
    }

    // 10 page_batch_actions -> 0..7 folded preserving validationErrors/urlChanged; 8..9 intact
    const b0 = JSON.parse(byId.get(b0Pair.receipt.id)?.content ?? "{}") as Record<string, unknown>;
    expect(b0).toMatchObject({
      folded: true,
      tool: "page_batch_actions",
      ok: true,
      completedSteps: 3,
      validationErrors: ["Invalid zip"],
      urlChanged: { from: "/a", to: "/b" },
    });
    expect(byId.get(b8Pair.receipt.id)?.content).toBe(b8Pair.receipt.content);
    expect(byId.get(b9Pair.receipt.id)?.content).toBe(b9Pair.receipt.content);

    // 10 run_js -> 0..7 folded; 8..9 intact
    expect(byId.get(s0Pair.receipt.id)?.content).toContain('"folded":true');
    expect(byId.get(s8Pair.receipt.id)?.content).toBe(s8Pair.receipt.content);
  });
});

it("reserves fixed provider input outside the calibrated history budget", () => {
  expect(
    resolveContextProjectionBudget({
      contextWindow: 1000,
      outputReserveTokens: 200,
      calibrationFactor: 2,
      fixedInputTokens: 100,
    }),
  ).toBe(200);
});
