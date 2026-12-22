import { type AgentRun, createId } from "@duoflow/contracts";
import { expect, it, vi } from "vitest";
import { detachedTasks } from "./detached-task";

it("keeps the original run across worker recreation and refuses stale, Live and remote targets", async () => {
  const id = createId("run");
  const run = {
    id,
    status: "waiting_model",
    target: { tabId: 8, documentId: "doc", frameId: 0, url: "https://example.test/" },
  } as AgentRun;
  const data: Record<string, unknown> = {};
  const deps = {
    storage: {
      get: async () => ({ ...data }),
      set: async (value: Record<string, unknown>) => {
        Object.assign(data, value);
      },
      remove: async (key: string) => {
        delete data[key];
      },
    } as unknown as chrome.storage.StorageArea,
    getRun: async () => run,
    stop: vi.fn(),
    moveToWindow: vi.fn(),
    document: () => "doc",
    isLive: vi.fn(async () => false),
  };
  const service = detachedTasks(deps);
  const input = { runId: id, tabId: 8, documentId: "doc", environment: "window" as const };
  await expect(service.detach({ ...input, documentId: "other" })).rejects.toMatchObject({
    code: "STALE_TARGET",
  });
  deps.isLive.mockResolvedValueOnce(true);
  await expect(service.detach(input)).rejects.toBeDefined();
  run.source = "server-remote";
  await expect(service.detach(input)).rejects.toBeDefined();
  run.source = "user";
  await service.detach(input);
  const restored = detachedTasks(deps);
  await restored.detach(input);
  expect(deps.moveToWindow).toHaveBeenCalledOnce();
  expect(await restored.list()).toMatchObject([
    { sourceRunId: id, channel: "window", state: "working" },
  ]);
  expect(await restored.stop("detached:" + id)).toBe(true);
  expect(deps.stop).toHaveBeenCalledWith(id);
  expect(await restored.list()).toEqual([]);
});
