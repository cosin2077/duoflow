import { CanonicalMessageSchema, createId } from "@duoflow/contracts";
import { describe, expect, it } from "vitest";

import {
  buildAgentStatusSnapshot,
  collectAgentWorkingSet,
  createAgentStatusMessage,
  formatAgentStatusForModel,
} from "./agent-status";

describe("agent status model projection", () => {
  it("keeps runtime facts and active todo before lower priority fields", () => {
    const snapshot = buildAgentStatusSnapshot({
      notebook: {
        revision: 7,
        focus: "focus <untrusted>",
        todo: [
          { id: "todo-1", text: "finish the task", status: "in_progress" },
          { id: "todo-2", text: "done", status: "completed" },
        ],
        recent: ["one", "two", "three"],
        counters: { calls: 4 },
        updatedAt: 10,
      },
      phase: "requesting",
      detail: "waiting for model",
      iteration: 2,
      maxIterations: 20,
      queue: 1,
      toolCalls: 4,
    });

    expect(snapshot).toMatchObject({
      phase: "requesting",
      focus: "focus <untrusted>",
      todo: [{ id: "todo-1", text: "finish the task", status: "in_progress" }],
      revision: 7,
    });
    expect(snapshot).not.toHaveProperty(
      "todo",
      expect.arrayContaining([expect.objectContaining({ status: "completed" })]),
    );
  });

  it("drops lower priority facts before active todo when the final envelope reaches its budget", () => {
    const repeated = (value: string, length: number) => value.repeat(length).slice(0, length);
    const snapshot = buildAgentStatusSnapshot({
      notebook: {
        revision: 7,
        taskCycleId: "cycle-budget",
        goal: repeated("goal", 180),
        completionCriteria: repeated("criteria", 180),
        focus: repeated("focus", 220),
        todo: Array.from({ length: 8 }, (_, index) => ({
          id: repeated(String(index + 1), 80),
          text: repeated("todo", 180),
          status: "in_progress" as const,
        })),
        recent: Array.from({ length: 3 }, () => repeated("recent", 180)),
        counters: Object.fromEntries(
          Array.from({ length: 8 }, (_, index) => [repeated(String(index + 1), 60), 1_000_000]),
        ),
        updatedAt: 10,
      },
      currentTaskCycleId: "cycle-budget",
      pageContext: {
        title: repeated("title", 200),
        url: `https://example.test/${repeated("path", 450)}`,
      },
      phase: repeated("phase", 80),
      detail: repeated("detail", 160),
      iteration: 1_000_000,
      maxIterations: 1_000_000,
      queue: 1_000_000,
      toolCalls: 1_000_000,
      tools: Object.fromEntries(
        Array.from({ length: 8 }, (_, index) => [`tool-${index + 1}`, 1_000_000]),
      ),
      lastTool: repeated("tool", 80),
      lastToolStatus: repeated("status", 40),
    });
    const message = createAgentStatusMessage(createId("conversation"), snapshot, 1);

    expect(message.content.length).toBeLessThanOrEqual(3_200);
    expect(snapshot.todo).toHaveLength(8);
    expect(snapshot.recent).toBeUndefined();
    expect(message.content).not.toContain("当前阶段");
    expect(message.content).not.toContain("工具调用数");
  });

  it("projects task details only into the matching user task and marks them untrusted", () => {
    const notebook = {
      taskCycleId: "message-current",
      goal: "Finish current task",
      completionCriteria: "Focused checks pass",
      taskPhase: "verification",
      taskStatus: "blocked" as const,
      evidenceRefs: ["vitest:42/42"],
      verification: "inconclusive" as const,
      stopReason: "Waiting for user input",
    };
    const current = buildAgentStatusSnapshot({
      notebook,
      currentTaskCycleId: "message-current",
    });
    expect(current).toMatchObject({
      goal: "Finish current task",
      completionCriteria: "Focused checks pass",
      taskPhase: "verification",
      taskStatus: "blocked",
      evidenceRefs: ["vitest:42/42"],
      verification: "inconclusive",
      stopReason: "Waiting for user input",
    });
    const message = createAgentStatusMessage(createId("conversation"), current, 1);
    expect(message.content).toContain("<system-reminder>");
    expect(message.content).toContain("任务目标：Finish current task");
    expect(message.promptEnvelope).toMatchObject({ trust: "untrusted", meta: { ephemeral: true } });

    const nextTask = buildAgentStatusSnapshot({ notebook, currentTaskCycleId: "message-next" });
    expect(nextTask).not.toHaveProperty("goal");
    expect(nextTask).not.toHaveProperty("evidenceRefs");
  });

  it("formats an ephemeral untrusted envelope within the 3200 character budget", () => {
    const snapshot = buildAgentStatusSnapshot({
      notebook: {
        revision: 1,
        focus: "<script>alert('x')</script> & \"quoted\"",
        recent: Array.from({ length: 3 }, () => "recent ".repeat(100)),
        counters: Object.fromEntries(
          Array.from({ length: 8 }, (_, index) => [`counter-${index}`, 1]),
        ),
        todo: Array.from({ length: 8 }, (_, index) => ({
          id: `todo-${index}`,
          text: "todo ".repeat(100),
          status: "pending" as const,
        })),
        updatedAt: 1,
      },
    });
    const formatted = formatAgentStatusForModel(snapshot);

    expect(formatted.length).toBeLessThanOrEqual(3_200);
    expect(formatted).toContain('<agent_status source="runtime" ephemeral="true">');
    expect(formatted).toContain("&lt;script&gt;");
    expect(formatted).not.toContain("<script>");

    const message = createAgentStatusMessage(createId("conversation"), snapshot, 1);
    expect(message.content.length).toBeLessThanOrEqual(3_200);
    expect(message.content).toBe(formatted);
    expect(message.promptEnvelope).toMatchObject({
      kind: "data",
      source: "agent-status",
      trust: "untrusted",
      meta: { ephemeral: true },
      payload: { focus: "<script>alert('x')</script> & \"quoted\"" },
    });
  });

  it("projects shared JSON directory changes as bounded untrusted status", () => {
    const snapshot = buildAgentStatusSnapshot({
      sharedUpdates: ["global/config 新增：<script> & notes", "task:batch_1/checkpoint 已更新"],
    });
    const formatted = formatAgentStatusForModel(snapshot);

    expect(snapshot.sharedUpdates).toEqual([
      "global/config 新增：<script> & notes",
      "task:batch_1/checkpoint 已更新",
    ]);
    expect(formatted).toContain("共享资料目录变化");
    expect(formatted).toContain("&lt;script&gt; &amp; notes");
    expect(formatted).not.toContain("<script>");
    expect(formatted).toContain('source="runtime"');
  });

  it("bounds shared JSON changes and formats them before active todo", () => {
    const snapshot = buildAgentStatusSnapshot({
      sharedUpdates: Array.from({ length: 20 }, (_, index) => `${index} ${"变化".repeat(180)}`),
      notebook: {
        todo: [{ id: "todo-1", text: "continue task", status: "in_progress" }],
      },
    });
    const formatted = formatAgentStatusForModel(snapshot);

    expect(JSON.stringify(snapshot.sharedUpdates).length).toBeLessThanOrEqual(700);
    expect(formatted.indexOf("共享资料目录变化")).toBeLessThan(formatted.indexOf("待办："));
  });

  it("collects only successful FileSystem results and keeps the latest read range", () => {
    const conversationId = createId("conversation");
    const callIds = [createId("tool"), createId("tool")];
    const messages = [
      CanonicalMessageSchema.parse({
        id: createId("message"),
        conversationId,
        role: "assistant",
        content: "",
        toolCalls: [
          { id: callIds[0], name: "file_system", arguments: { action: "read", fileRef: "file_a" } },
          { id: callIds[1], name: "file_system", arguments: { action: "read", fileRef: "file_a" } },
        ],
        toolCallIds: callIds,
        createdAt: 1,
        updatedAt: 1,
      }),
      CanonicalMessageSchema.parse({
        id: createId("message"),
        conversationId,
        role: "tool",
        content: "",
        toolResult: {
          toolCallId: callIds[0],
          name: "file_system",
          result: JSON.stringify({
            ok: true,
            file: { fileRef: "file_a", path: "notes/plan.md", revision: "1" },
            range: { offset: 0, end: 100 },
            complete: false,
            nextCursor: "opaque-cursor",
          }),
          outputTrust: "generated-data",
          status: "completed",
        },
        toolCallIds: [],
        createdAt: 2,
        updatedAt: 2,
      }),
      CanonicalMessageSchema.parse({
        id: createId("message"),
        conversationId,
        role: "tool",
        content: "",
        toolResult: {
          toolCallId: callIds[1],
          name: "file_system",
          result: JSON.stringify({
            ok: true,
            file: { fileRef: "file_a", path: "notes/plan.md", revision: "1" },
            range: { offset: 100, end: 200 },
            complete: true,
          }),
          outputTrust: "generated-data",
          status: "completed",
        },
        toolCallIds: [],
        createdAt: 3,
        updatedAt: 3,
      }),
    ];
    const completedMessage = messages[0];
    if (!completedMessage) throw new Error("Missing completed file tool result");

    expect(collectAgentWorkingSet(messages)).toEqual([
      {
        fileRef: "file_a",
        path: "notes/plan.md",
        revision: "1",
        range: { offset: 100, end: 200 },
        complete: true,
      },
    ]);
    expect(
      collectAgentWorkingSet([
        completedMessage,
        CanonicalMessageSchema.parse({
          id: createId("message"),
          conversationId,
          role: "tool",
          content: "",
          toolResult: {
            toolCallId: callIds[0],
            name: "file_system",
            result: JSON.stringify({ ok: false, fileRef: "file_uncommitted" }),
            outputTrust: "generated-data",
            status: "failed",
          },
          toolCallIds: [],
          createdAt: 4,
          updatedAt: 4,
        }),
      ]),
    ).toEqual([]);
  });

  it("projects a bounded working set as untrusted file navigation context", () => {
    const snapshot = buildAgentStatusSnapshot({
      workingSet: [
        {
          fileRef: "file_a",
          path: "notes/plan.md",
          revision: "2",
          range: { offset: 400, end: 600 },
          complete: false,
        },
      ],
    });
    const formatted = formatAgentStatusForModel(snapshot);

    expect(snapshot.workingSet).toHaveLength(1);
    expect(formatted).toContain("工作文件：");
    expect(formatted).toContain("notes/plan.md");
    expect(formatted).toContain("待续读");
    expect(formatted).toContain('source="runtime"');
  });

  it("creates a transient message wrapped in system-reminder without putting status into a transcript", () => {
    const conversationId = createId("conversation");
    const message = createAgentStatusMessage(
      conversationId,
      buildAgentStatusSnapshot({
        phase: "tool",
        detail: "page_snapshot",
        pageContext: {
          title: "Sentinel7/h3 at main · Hugging Face",
          url: "https://huggingface.co/Sentinel7/h3/tree/main/2834417/3446189",
        },
      }),
      12,
    );

    expect(message).toMatchObject({
      conversationId,
      role: "user",
      promptEnvelope: {
        kind: "data",
        source: "agent-status",
        trust: "untrusted",
        meta: { ephemeral: true },
      },
      createdAt: 12,
      updatedAt: 12,
    });
    expect(message.content).toContain("<system-reminder>");
    expect(message.content).toContain('<agent_status source="runtime" ephemeral="true">');
    expect(message.content).not.toContain("当前阶段：tool");
    expect(message.content).not.toContain("阶段详情：page_snapshot");
    expect(message.content).toContain('<page_context source="page" trust="untrusted">');
    expect(message.content).toContain("- 标题：Sentinel7/h3 at main · Hugging Face");
    expect(message.content).toContain(
      "- URL：https://huggingface.co/Sentinel7/h3/tree/main/2834417/3446189",
    );
  });

  it("surfaces background and discarded tab states in page_context", () => {
    const background = formatAgentStatusForModel(
      buildAgentStatusSnapshot({
        pageContext: {
          title: "X",
          url: "https://x.com/home",
          tabState: "background",
        },
      }),
    );
    expect(background).toContain("标签页状态：后台运行中");

    const discarded = formatAgentStatusForModel(
      buildAgentStatusSnapshot({
        pageContext: {
          title: "X",
          url: "https://x.com/home",
          tabState: "discarded",
        },
      }),
    );
    expect(discarded).toContain("标签页状态：已被浏览器休眠");
  });

  it("includes activeTab and previousPage in page_context when they differ from bound url", () => {
    const formatted = formatAgentStatusForModel(
      buildAgentStatusSnapshot({
        pageContext: {
          title: "任务页 A",
          url: "https://a.example.test/task",
          tabState: "background",
          activeTab: {
            title: "当前浏览页 B",
            url: "https://b.example.test/feed",
          },
          previousPage: {
            title: "上一轮页 C",
            url: "https://c.example.test/doc",
          },
        },
      }),
    );
    expect(formatted).toContain("- 用户当前浏览页：当前浏览页 B (https://b.example.test/feed)");
    expect(formatted).toContain("- 上一轮任务页：上一轮页 C (https://c.example.test/doc)");
  });

  it("omits noisy runtime telemetry and returns empty when page_context and todo are suppressed", () => {
    const snapshot = buildAgentStatusSnapshot({
      phase: "tool",
      detail: "page_snapshot",
      iteration: 7,
      maxIterations: 300,
      queue: 2,
      toolCalls: 14,
      lastTool: "page_snapshot",
      lastToolStatus: "completed",
      pageContext: {
        title: "Docs",
        url: "https://example.test/docs",
      },
      notebook: {
        revision: 3,
        taskCycleId: "cycle-1",
        todo: [{ id: "t1", text: "检查接口", status: "in_progress" }],
        updatedAt: 100,
      },
      currentTaskCycleId: "cycle-1",
    });

    const full = formatAgentStatusForModel(snapshot);
    expect(full).not.toContain("当前阶段");
    expect(full).not.toContain("阶段详情");
    expect(full).not.toContain("当前轮次");
    expect(full).not.toContain("工具调用数");
    expect(full).not.toContain("最近工具");
    expect(full).not.toContain("待处理插话");
    expect(full).not.toContain("记事本版本");
    expect(full).toContain("<page_context");
    expect(full).toContain("检查接口");

    // When both page_context and todo are gated out (unchanged), formatted output is empty
    const suppressed = formatAgentStatusForModel(snapshot, 3_200, {
      includePageContext: false,
      includeTodo: false,
    });
    expect(suppressed).toBe("");
  });
});
