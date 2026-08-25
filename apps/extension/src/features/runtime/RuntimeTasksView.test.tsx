import "@testing-library/jest-dom/vitest";

import { cleanup, render, screen } from "@testing-library/react";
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
    const source = { list: vi.fn(async () => [task]), cancel: vi.fn(async () => true) };
    render(<RuntimeTasksView source={source} />);

    expect(await screen.findByText("检查页面")).toBeInTheDocument();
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
    const source = { list: vi.fn(async () => [task]), cancel: vi.fn(async () => true) };
    render(<RuntimeTasksView source={source} />);

    expect(await screen.findByText(/已交付到会话队列/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "取消任务" })).not.toBeInTheDocument();
    expect(source.cancel).not.toHaveBeenCalled();
  });
});
