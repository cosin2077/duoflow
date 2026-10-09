import "@testing-library/jest-dom/vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { createId } from "@web-assist/contracts";
import { afterEach, expect, it, vi } from "vitest";
import { chromeAgentSource } from "../agent/source";
import { TaskOutcomePanel } from "./TaskOutcomePanel";

afterEach(cleanup);
it("waits for initial conditions before allowing a trusted save or evaluation", async () => {
  const pending = Promise.withResolvers<undefined>(),
    configure = vi.fn(),
    evaluate = vi.fn();
  render(
    <TaskOutcomePanel
      runId={createId("run")}
      source={{
        ...chromeAgentSource,
        getTaskOutcome: () => pending.promise,
        configureTaskOutcome: configure,
        evaluateTaskOutcome: evaluate,
      }}
    />,
  );
  expect(screen.getByRole("button", { name: "保存条件", hidden: true })).toBeDisabled();
  expect(screen.getByRole("button", { name: "添加条件", hidden: true })).toBeDisabled();
  expect(screen.getByLabelText("预期文字")).toBeDisabled();
  expect(screen.getByRole("button", { name: "正在读取核验条件…", hidden: true })).toBeDisabled();
  await act(async () => pending.resolve(undefined));
  expect(screen.getByRole("button", { name: "核验结果", hidden: true })).toBeEnabled();
  expect(configure).not.toHaveBeenCalled();
  expect(evaluate).not.toHaveBeenCalled();
});
