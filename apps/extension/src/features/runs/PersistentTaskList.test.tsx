import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { RuntimeTaskSchema } from "@web-assist/contracts";
import { afterEach, expect, it, vi } from "vitest";
import { PersistentTaskList } from "./PersistentTaskList";

afterEach(cleanup);
it("loads real runtime tasks and pauses and cancels the selected task", async () => {
  const task = RuntimeTaskSchema.parse({
    id: "daily",
    schedule: { type: "interval", intervalMs: 86400000 },
    action: { type: "agent", instruction: "每日汇总 issue" },
    nextRunAt: 100,
    createdAt: 1,
    updatedAt: 1,
  });
  let tasks = [task];
  const source = {
    list: vi.fn(async () => tasks),
    setEnabled: vi.fn(async (_id: string, enabled: boolean) => {
      tasks = tasks.map((t) => ({ ...t, enabled }));
      return tasks[0];
    }),
    cancel: vi.fn(async () => {
      tasks = [];
      return true;
    }),
  };
  render(<PersistentTaskList runs={[]} source={source} />);
  const user = userEvent.setup();
  await user.click(await screen.findByRole("button", { name: /每日汇总 issue/ }));
  await user.click(screen.getByRole("button", { name: "暂停任务" }));
  await screen.findByRole("button", { name: "启用任务" });
  expect(source.setEnabled).toHaveBeenCalledWith("daily", false);
  await user.click(screen.getByRole("button", { name: "停止任务" }));
  await waitFor(() =>
    expect(screen.queryByRole("button", { name: "停止任务" })).not.toBeInTheDocument(),
  );
  expect(source.cancel).toHaveBeenCalledWith("daily");
});
