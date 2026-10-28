import "@testing-library/jest-dom/vitest";
import { cleanup, render } from "@testing-library/react";
import type { CanonicalToolCall } from "@web-assist/contracts";
import { afterEach, expect, it } from "vitest";

import { Trace } from "./Trace";

afterEach(cleanup);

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
