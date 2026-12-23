import "@testing-library/jest-dom/vitest";
import type { CanonicalMessage, CanonicalToolCall } from "@duoflow/contracts";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it } from "vitest";

import { groupCompactDisplayMessages, mergeCompactTraceEntries } from "./message-list-projection";
import { Trace } from "./Trace";

afterEach(cleanup);

it("keeps compact thinking collapsed and exposes the original reasoning on demand", async () => {
  render(<Trace compact reasoning="检查改动与测试覆盖。" traceDurationMs={6000} streaming />);
  const toggle = screen.getByRole("button", { name: "展开执行过程" });
  expect(toggle).toHaveTextContent("已思考 6 秒");
  expect(toggle).toHaveAttribute("aria-expanded", "false");
  await userEvent.click(toggle);
  await userEvent.click(screen.getByRole("button", { name: "展开思考详情" }));
  expect(screen.getAllByText("检查改动与测试覆盖。").some((element) => !element.hidden)).toBe(true);
});

it("never marks a pending compact tool as completed and retains its failure reason", () => {
  const view = render(
    <Trace
      compact
      toolCalls={[{ id: "read", name: "page_snapshot", arguments: {}, status: "planned" }]}
      streaming
    />,
  );
  expect(screen.getByRole("button", { name: "展开执行过程" })).toHaveTextContent("读取页面内容");
  expect(screen.getByRole("button", { name: "展开执行过程" })).not.toHaveTextContent("1 步");
  expect(view.container.querySelector(".wa-trace-inline-head .lucide-check")).toBeNull();
  expect(view.container.querySelector(".wa-trace-inline-head .wa-trace-spinner")).not.toBeNull();
  view.rerender(
    <Trace
      compact
      toolCalls={[{ id: "read", name: "page_snapshot", arguments: {}, status: "failed" }]}
      traceError="读取被拒绝"
    />,
  );
  expect(screen.getByRole("button", { name: "展开执行过程" })).toHaveTextContent("读取被拒绝");
});

it("does not spin the compact indicator when the run is paused or no longer streaming", () => {
  const view = render(
    <Trace
      compact
      toolCalls={[{ id: "mem", name: "memory_save", arguments: {}, status: "planned" }]}
      streaming={false}
      activity={{ phase: "approval", detail: "等待授权", startedAt: 1 }}
    />,
  );
  expect(view.container.querySelector(".wa-trace-inline-head .wa-trace-spinner")).toBeNull();
  expect(view.container.querySelector(".wa-trace-inline-head .lucide-clock")).not.toBeNull();

  view.rerender(
    <Trace
      compact
      toolCalls={[{ id: "mem", name: "memory_save", arguments: {}, status: "planned" }]}
      streaming={false}
    />,
  );
  expect(view.container.querySelector(".wa-trace-inline-head .wa-trace-spinner")).toBeNull();
  expect(view.container.querySelector(".wa-trace-inline-head .lucide-square")).not.toBeNull();
});

const plannedCall: CanonicalToolCall = {
  id: "call-planned",
  name: "run_js",
  arguments: { world: "MAIN", code: "document.title" },
  status: "planned",
};

const dispatchedCall: CanonicalToolCall = {
  id: "call-dispatched",
  name: "run_js",
  arguments: { world: "MAIN", code: "document.title" },
  status: "dispatched",
};

const stepStatus = (container: HTMLElement) =>
  container.querySelector(".wa-execution-trace-step")?.getAttribute("data-status");

it("reports a never-dispatched step of a stopped run as unexecuted", () => {
  const { container } = render(<Trace toolCalls={[plannedCall]} runOutcome="aborted" />);
  expect(stepStatus(container)).toBe("cancelled");
});

it("reports a dispatched step of a stopped run as unverified", () => {
  const { container } = render(<Trace toolCalls={[dispatchedCall]} runOutcome="aborted" />);
  expect(stepStatus(container)).toBe("uncertain");
});

it("keeps the unexecuted copy neutral when the run ended without a stop", () => {
  const { container } = render(<Trace toolCalls={[plannedCall]} runOutcome="limit" />);
  expect(stepStatus(container)).toBe("cancelled");
  expect(container.textContent).toContain("这一步没有执行");
  expect(container.textContent).not.toContain("任务已停止");
});

it("keeps a planned step pending while the run is still streaming", () => {
  const { container } = render(<Trace toolCalls={[plannedCall]} streaming />);
  expect(stepStatus(container)).toBe("pending");
});

it("supports smooth height transition with hidden and collapsed state (WA-065)", () => {
  const { container } = render(<Trace toolCalls={[dispatchedCall]} />);
  const trace = container.querySelector(".wa-execution-trace");
  const body = container.querySelector(".wa-execution-trace-body");

  expect(trace).toHaveClass("is-collapsed");
  expect(body).not.toBeNull();
  expect(body).toHaveAttribute("hidden");
});

it("summarizes a failed tool with its error sentence instead of the raw JSON envelope", () => {
  const call: CanonicalToolCall = {
    id: "call-invalid",
    name: "click_element",
    arguments: { idx: 4 },
    status: "failed",
  };
  const { container } = render(
    <Trace
      compact
      toolCalls={[call]}
      toolResults={[
        {
          id: "result-invalid",
          conversationId: "conversation-1",
          runId: "run-1",
          role: "tool",
          kind: "tool",
          status: "error",
          content: "",
          createdAt: 1,
          toolResult: {
            toolCallId: call.id,
            status: "failed",
            outputTrust: "untrusted",
            result: JSON.stringify({
              ok: false,
              code: "invalid_arguments",
              error: "元素编号已过期，请重新获取页面快照",
            }),
          },
        } as never,
      ]}
    />,
  );
  const summary = container.querySelector(".wa-trace-inline-head");
  expect(summary?.textContent).toContain("元素编号已过期，请重新获取页面快照");
  expect(summary?.textContent).not.toContain("{");
  expect(summary?.textContent).not.toContain("invalid_arguments");
});

it("shows raw English tool names consistently in trace pills with localized tooltip and summary", () => {
  const { container } = render(
    <Trace
      toolCalls={[
        {
          id: "open-1",
          name: "open_tab",
          arguments: { url: "https://www.google.com/search?q=test", instruction: "search" },
          status: "committed",
        },
        {
          id: "batch-1",
          name: "web_search_batch",
          arguments: { queries: ["a", "b", "c"] },
          status: "committed",
        },
        {
          id: "fs-1",
          name: "file_system",
          arguments: { action: "read", path: "tool-results/out.txt" },
          status: "committed",
        },
      ]}
    />,
  );
  const names = [...container.querySelectorAll(".wa-execution-trace-name")].map(
    (node) => node.textContent,
  );
  const titles = [...container.querySelectorAll(".wa-execution-trace-name")].map((node) =>
    node.getAttribute("title"),
  );
  const summaries = [
    ...container.querySelectorAll(".wa-execution-trace-step .wa-execution-trace-summary"),
  ].map((node) => node.textContent);
  expect(names).toEqual(["open_tab", "web_search_batch", "file_system"]);
  expect(titles).toEqual([
    "open_tab · 打开标签页",
    "web_search_batch · 批量网页搜索",
    "file_system · 文件工作区",
  ]);
  expect(summaries).toEqual([
    "在后台打开 www.google.com",
    "批量搜索 3 个关键词",
    "读取 tool-results/out.txt",
  ]);
});

it("summarizes file_system actions with target paths and omits redundant 1-step suffix", () => {
  render(
    <Trace
      compact
      toolCalls={[
        {
          id: "fs-1",
          name: "file_system",
          arguments: { action: "read", path: "workspace/notes/qwen4-ple.md" },
          status: "committed",
        },
      ]}
    />,
  );
  const toggle = screen.getByRole("button", { name: "展开执行过程" });
  expect(toggle).toHaveTextContent("读取 notes/qwen4-ple.md");
  expect(toggle).not.toHaveTextContent("1 步");
});

it("combines thinking and multi-category tool calls into one concise summary line", async () => {
  render(
    <Trace
      compact
      reasoning="核对 16GB 显存是否足以加载 56B 权重。"
      traceDurationMs={29_700}
      toolCalls={[
        {
          id: "f1",
          name: "file_system",
          arguments: { action: "read", path: "a.md" },
          status: "committed",
        },
        {
          id: "f2",
          name: "file_system",
          arguments: { action: "read", path: "b.md" },
          status: "committed",
        },
        {
          id: "w1",
          name: "web_extract",
          arguments: { url: "https://docs.sglang.io/cookbook/autoregressive" },
          status: "committed",
        },
      ]}
    />,
  );
  const toggle = screen.getByRole("button", { name: "展开执行过程" });
  expect(toggle).toHaveTextContent("已思考 29.7 秒");
  expect(toggle).toHaveTextContent("3 项操作（2 个文件、1 个网页）");
  await userEvent.click(toggle);
  expect(screen.getByText("读取 a.md")).toBeVisible();
  expect(screen.getByText("提取正文 docs.sglang.io/cookbook/autoregres…")).toBeVisible();
});

function makeToolResultMessage(
  id: string,
  toolCallId: string,
  status: "completed" | "failed",
  result: string,
): CanonicalMessage {
  return {
    id,
    conversationId: "conv-1",
    runId: "run-1",
    role: "tool",
    kind: "tool",
    status: status === "failed" ? "error" : "complete",
    content: result,
    artifactIds: [],
    createdAt: 1,
    updatedAt: 1,
    toolResult: {
      toolCallId,
      name: "tool",
      status,
      outputTrust: "page",
      result,
      durationMs: 100,
    },
  } as unknown as CanonicalMessage;
}

function makeAssistantRound(
  id: string,
  opts: {
    reasoning?: string;
    toolCalls?: CanonicalToolCall[];
    traceDurationMs?: number;
    content?: string;
    runOutcome?: CanonicalMessage["runOutcome"];
  },
): CanonicalMessage {
  return {
    id,
    conversationId: "conv-1",
    runId: "run-1",
    role: "assistant",
    kind: "message",
    status: "complete",
    content: opts.content ?? "",
    reasoning: opts.reasoning,
    toolCalls: opts.toolCalls,
    traceDurationMs: opts.traceDurationMs,
    runOutcome: opts.runOutcome,
    artifactIds: [],
    createdAt: 1,
    updatedAt: 1,
  } as unknown as CanonicalMessage;
}

it("preserves interleaved multi-round thinking and tool calls in chronological order", async () => {
  const r1Call: CanonicalToolCall = {
    id: "c1",
    name: "page_snapshot",
    arguments: {},
    status: "committed",
  };
  const r2Call: CanonicalToolCall = {
    id: "c2",
    name: "file_system",
    arguments: { action: "read", path: "tool-results/call_1.txt" },
    status: "committed",
  };
  const r1 = makeAssistantRound("m1", {
    reasoning: "First round: read the current page snapshot.",
    toolCalls: [r1Call],
    traceDurationMs: 2_300,
  });
  const r2 = makeAssistantRound("m2", {
    reasoning: "Second round: inspect the saved tool output file.",
    toolCalls: [r2Call],
    traceDurationMs: 4_100,
  });
  const r3 = makeAssistantRound("m3", {
    reasoning: "Third round: synthesize the final answer for the user.",
    traceDurationMs: 1_800,
    content: "这是最终答复。",
    runOutcome: "success",
  });

  const grouped = groupCompactDisplayMessages(
    [
      { message: r1, toolResults: [makeToolResultMessage("tr1", "c1", "completed", "ok")] },
      { message: r2, toolResults: [makeToolResultMessage("tr2", "c2", "completed", "ok")] },
      { message: r3, toolResults: [] },
    ],
    true,
    undefined,
    false,
  );

  expect(grouped).toHaveLength(1);
  const merged = grouped[0]?.mergedTrace;
  expect(merged?.segments).toHaveLength(3);

  const { container } = render(
    <Trace
      compact
      reasoning={merged?.reasoning}
      toolCalls={merged?.toolCalls}
      toolResults={merged?.toolResults}
      segments={merged?.segments}
      traceDurationMs={merged?.traceDurationMs}
      runOutcome={merged?.runOutcome}
    />,
  );

  await userEvent.click(screen.getByRole("button", { name: "展开执行过程" }));

  const steps = [...container.querySelectorAll(".wa-execution-trace-step")];
  expect(steps.map((el) => (el.classList.contains("is-reasoning") ? "thinking" : "tool"))).toEqual([
    "thinking",
    "tool",
    "thinking",
    "tool",
    "thinking",
  ]);
  expect(steps[0]).toHaveTextContent("First round: read the current page snapshot.");
  expect(steps[0]).toHaveTextContent("2.3s");
  expect(steps[1]).toHaveTextContent("page_snapshot");
  expect(steps[2]).toHaveTextContent("Second round: inspect the saved tool output file.");
  expect(steps[2]).toHaveTextContent("4.1s");
  expect(steps[3]).toHaveTextContent("file_system");
  expect(steps[4]).toHaveTextContent("Third round: synthesize the final answer for the user.");
  expect(steps[4]).toHaveTextContent("1.8s");

  // Expanding round 2 reasoning does not expand round 1 reasoning.
  const reasoningToggles = screen.getAllByRole("button", { name: "展开思考详情" });
  expect(reasoningToggles).toHaveLength(3);
  const secondToggle = reasoningToggles[1];
  expect(secondToggle).toBeDefined();
  if (secondToggle) await userEvent.click(secondToggle);
  expect(steps[2]).toHaveClass("is-open");
  expect(steps[0]).not.toHaveClass("is-open");
});

it("keeps streaming header calm and shows 1-line amber concise reason for retried tool errors", async () => {
  const fsFail: CanonicalToolCall = {
    id: "fs-fail",
    name: "file_system",
    arguments: { action: "read", path: "tool-results/call_76.txt", cursor: "bad" },
    status: "failed",
  };
  const fsRetry: CanonicalToolCall = {
    id: "fs-retry",
    name: "file_system",
    arguments: { action: "read", path: "tool-results/call_76.txt" },
    status: "committed",
  };
  const runJs: CanonicalToolCall = {
    id: "js-1",
    name: "run_js",
    arguments: { code: "document.title" },
    status: "committed",
  };
  const merged = mergeCompactTraceEntries(
    [
      {
        message: makeAssistantRound("m1", {
          reasoning: "Read saved file.",
          toolCalls: [fsFail, fsRetry],
          traceDurationMs: 3_000,
        }),
        toolResults: [
          makeToolResultMessage(
            "tr-fail",
            "fs-fail",
            "failed",
            "file_system 失败（cursor_invalid）：FileSystem cursor 无效",
          ),
          makeToolResultMessage("tr-retry", "fs-retry", "completed", '{"ok":true}'),
        ],
      },
      {
        message: makeAssistantRound("m2", {
          reasoning: "Now inspect the DOM.",
          toolCalls: [runJs],
          traceDurationMs: 1_200,
        }),
        toolResults: [makeToolResultMessage("tr-js", "js-1", "completed", "ok")],
      },
    ],
    "m2",
  );

  const { container } = render(
    <Trace
      compact
      reasoning={merged.reasoning}
      toolCalls={merged.toolCalls}
      toolResults={merged.toolResults}
      segments={merged.segments}
      traceDurationMs={merged.traceDurationMs}
      streaming
    />,
  );

  // Header while streaming stays active (spinner, not red partial-failure alert).
  const head = container.querySelector(".wa-trace-inline-head");
  expect(head).not.toHaveClass("is-error");
  expect(head?.textContent).not.toContain("部分失败");
  expect(head?.textContent).toContain("1 步已重试");
  expect(container.querySelector(".wa-trace-inline-head .wa-trace-spinner")).not.toBeNull();

  await userEvent.click(screen.getByRole("button", { name: "展开执行过程" }));
  const retriedStep = container.querySelector('[data-status="retried"]');
  expect(retriedStep).not.toBeNull();
  expect(retriedStep).toHaveTextContent("已重试");

  // Concise single-line amber error strips redundant tool/code prefix.
  const errorLine = retriedStep?.querySelector(".wa-execution-trace-error.is-recovered");
  expect(errorLine).not.toBeNull();
  expect(errorLine).toHaveTextContent("文件读取游标无效");
  expect(errorLine?.textContent).not.toContain("file_system 失败");
  expect(errorLine?.textContent).not.toContain("cursor_invalid");

  // Expanding the retried step still reveals the full raw error payload.
  const stepToggle = retriedStep?.querySelector(".wa-execution-trace-step-toggle");
  await userEvent.click(stepToggle as HTMLElement);
  expect(retriedStep).toHaveTextContent("cursor_invalid");
});

it("keeps completed trace non-error when a transient step recovered via another tool", async () => {
  const webFail: CanonicalToolCall = {
    id: "w-fail",
    name: "web_extract",
    arguments: { url: "https://example.com" },
    status: "failed",
  };
  const searchOk: CanonicalToolCall = {
    id: "s-ok",
    name: "web_search",
    arguments: { query: "example" },
    status: "committed",
  };
  const { container } = render(
    <Trace
      compact
      reasoning="先抓取网页，失败则回退搜索。"
      traceDurationMs={5_000}
      runOutcome="success"
      toolCalls={[webFail, searchOk]}
      toolResults={[
        makeToolResultMessage("tr-1", "w-fail", "failed", "目标站点拒绝访问"),
        makeToolResultMessage("tr-2", "s-ok", "completed", "ok"),
      ]}
    />,
  );

  const head = container.querySelector(".wa-trace-inline-head");
  expect(head).not.toHaveClass("is-error");
  expect(head?.textContent).toContain("已思考 5 秒");
  expect(head?.textContent).toContain("1 步已恢复");
  expect(head?.textContent).not.toContain("部分失败");

  await userEvent.click(screen.getByRole("button", { name: "展开执行过程" }));
  const recoveredStep = container.querySelector('[data-status="recovered"]');
  expect(recoveredStep).not.toBeNull();
  expect(recoveredStep).toHaveTextContent("已恢复");
  expect(recoveredStep?.querySelector(".wa-execution-trace-error.is-recovered")).toHaveTextContent(
    "目标站点拒绝访问",
  );
});
