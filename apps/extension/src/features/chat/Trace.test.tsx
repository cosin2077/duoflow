import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { CanonicalToolCall } from "@web-assist/contracts";
import { afterEach, expect, it } from "vitest";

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
  expect(screen.getByRole("button", { name: "展开执行过程" })).toHaveTextContent(
    "读取页面内容 · 1 步",
  );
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

it("shows the target host for open_tab without repeating the tool display name", () => {
  const { container } = render(
    <Trace
      toolCalls={[
        {
          id: "open-1",
          name: "open_tab",
          arguments: { url: "https://www.google.com/search?q=test", instruction: "search" },
          status: "committed",
        },
      ]}
    />,
  );
  const stepName = container.querySelector(".wa-execution-trace-name")?.textContent;
  const stepSummary = container.querySelector(".wa-execution-trace-summary")?.textContent;
  expect(stepName).toBe("打开标签页");
  expect(stepSummary).toBe("在后台打开 www.google.com");
  expect(stepSummary).not.toBe(stepName);
});
