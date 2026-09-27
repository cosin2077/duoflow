import "@testing-library/jest-dom/vitest";

import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createId, RuntimeTaskSchema } from "@web-assist/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";

import { RuntimeTasksView } from "./RuntimeTasksView";

afterEach(cleanup);

describe("RuntimeTasksView", () => {
  it("lists durable tasks and cancels one through the runtime source", async () => {
    const task = RuntimeTaskSchema.parse({
      id: "daily-check",
      pluginId: "system",
      conversationId: createId("conversation"),
      schedule: { type: "interval", intervalMs: 60_000 },
      action: { type: "agent", instruction: "检查页面", trigger: "queue" },
      misfire: "coalesce",
      enabled: true,
      nextRunAt: 60_000,
      failureCount: 0,
      createdAt: 1,
      updatedAt: 1,
    });
    const source = {
      list: vi.fn(async () => [task]),
      cancel: vi.fn(async () => true),
      setEnabled: vi.fn(),
    };
    const onSummaryChange = vi.fn();
    render(<RuntimeTasksView source={source} onSummaryChange={onSummaryChange} />);

    expect(await screen.findByText("检查页面")).toBeInTheDocument();
    await vi.waitFor(() => {
      expect(onSummaryChange).toHaveBeenLastCalledWith({
        count: 1,
        enabledCount: 1,
        nextRunAt: 60_000,
      });
    });
    await userEvent.setup().click(screen.getByRole("button", { name: "取消任务" }));

    expect(source.cancel).toHaveBeenCalledWith("daily-check");
    expect(await screen.findByText("任务已取消")).toBeInTheDocument();
  });

  it("marks a delivered queue task as non-cancellable", async () => {
    const task = RuntimeTaskSchema.parse({
      id: "delivered-task",
      pluginId: "page-plugin",
      conversationId: createId("conversation"),
      schedule: { type: "once", runAt: 60_000 },
      action: { type: "agent", instruction: "稍后检查页面", trigger: "queue" },
      misfire: "coalesce",
      enabled: false,
      nextRunAt: null,
      failureCount: 0,
      lastStatus: "queued",
      createdAt: 1,
      updatedAt: 2,
    });
    const source = {
      list: vi.fn(async () => [task]),
      cancel: vi.fn(async () => true),
      setEnabled: vi.fn(),
    };
    render(<RuntimeTasksView source={source} />);

    expect(await screen.findByText(/已交付到会话队列/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "取消任务" })).not.toBeInTheDocument();
    expect(source.cancel).not.toHaveBeenCalled();
  });

  it("stops and restarts a durable task without deleting it", async () => {
    const task = RuntimeTaskSchema.parse({
      id: "toggle-task",
      pluginId: "system",
      schedule: { type: "interval", intervalMs: 60_000 },
      action: { type: "event", event: "refresh" },
      misfire: "coalesce",
      enabled: true,
      nextRunAt: 60_000,
      failureCount: 0,
      createdAt: 1,
      updatedAt: 1,
    });
    const disabled = RuntimeTaskSchema.parse({ ...task, enabled: false, updatedAt: 2 });
    const source = {
      list: vi.fn(async () => [task]),
      cancel: vi.fn(async () => true),
      setEnabled: vi.fn(async () => disabled),
    };
    const user = userEvent.setup();
    render(<RuntimeTasksView source={source} />);

    await user.click(await screen.findByRole("button", { name: "停用任务" }));

    expect(source.setEnabled).toHaveBeenCalledWith("toggle-task", false);
    expect(await screen.findByText("任务已停用")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "启用任务" })).toBeEnabled();
    expect(source.cancel).not.toHaveBeenCalled();
  });

  it("ignores a stale task-list result after the source changes", async () => {
    const task = (id: string, instruction: string) =>
      RuntimeTaskSchema.parse({
        id,
        pluginId: "system",
        schedule: { type: "once", runAt: 60_000 },
        action: { type: "agent", instruction, trigger: "queue" },
        misfire: "coalesce",
        enabled: true,
        nextRunAt: 60_000,
        failureCount: 0,
        createdAt: 1,
        updatedAt: 1,
      });
    let resolveStale: ((tasks: ReturnType<typeof task>[]) => void) | undefined;
    const staleSource = {
      list: vi.fn(
        () => new Promise<ReturnType<typeof task>[]>((resolve) => (resolveStale = resolve)),
      ),
      cancel: vi.fn(async () => true),
      setEnabled: vi.fn(),
    };
    const currentSource = {
      list: vi.fn(async () => [task("current", "最新任务")]),
      cancel: vi.fn(async () => true),
      setEnabled: vi.fn(),
    };
    const view = render(<RuntimeTasksView source={staleSource} />);
    view.rerender(<RuntimeTasksView source={currentSource} />);

    expect(await screen.findByText("最新任务")).toBeInTheDocument();
    await act(async () => resolveStale?.([task("stale", "过期任务")]));
    expect(screen.queryByText("过期任务")).not.toBeInTheDocument();
  });
});
