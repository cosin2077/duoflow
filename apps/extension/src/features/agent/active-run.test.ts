import { afterEach, expect, it, vi } from "vitest";
import { getActiveRun, setActiveRun, subscribeActiveRun } from "./active-run";

afterEach(() => vi.unstubAllGlobals());
function setup() {
  const data: Record<string, unknown> = {};
  const listeners = new Set<(message: unknown) => void>();
  const sendMessage = vi.fn(async (message: unknown) => {
    for (const listener of listeners) listener(message);
  });
  vi.stubGlobal("chrome", {
    storage: {
      session: {
        get: async (key: string) => ({ [key]: data[key] }),
        set: async (values: Record<string, unknown>) => Object.assign(data, values),
        remove: async (key: string) => {
          delete data[key];
        },
      },
    },
    runtime: {
      sendMessage,
      onMessage: {
        addListener: (listener: (message: unknown) => void) => listeners.add(listener),
        removeListener: (listener: (message: unknown) => void) => listeners.delete(listener),
      },
    },
  });
  return { data, sendMessage };
}
it("remembers the selected run independently for each tab", async () => {
  const { data, sendMessage } = setup();
  await setActiveRun(7, "run-a");
  expect(await getActiveRun(7)).toBe("run-a");
  await setActiveRun(7, "run-b");
  expect(await getActiveRun(7)).toBe("run-b");
  expect(await getActiveRun(8)).toBeUndefined();
  expect(data["wa-active-run:7"]).toBe("run-b");
  expect(sendMessage).toHaveBeenLastCalledWith({
    type: "wa.active-run.changed",
    tabId: 7,
    runId: "run-b",
  });
});
it("notifies the other surface only for its tab and stops on unsubscribe", async () => {
  setup();
  const listener = vi.fn();
  const unsubscribe = subscribeActiveRun(7, listener);
  await setActiveRun(7, "run-a");
  await setActiveRun(8, "other");
  await setActiveRun(7, "run-b");
  expect(listener.mock.calls).toEqual([["run-a"], ["run-b"]]);
  await setActiveRun(7, undefined);
  expect(await getActiveRun(7)).toBeUndefined();
  expect(listener).toHaveBeenLastCalledWith(undefined);
  unsubscribe();
  listener.mockClear();
  await setActiveRun(7, "run-c");
  expect(listener).not.toHaveBeenCalled();
});

it("uses the background session proxy from a content script", async () => {
  const sendMessage = vi.fn(async (message: { type: string }) =>
    message.type === "wa.active-run.get" ? "run-page" : undefined,
  );
  vi.stubGlobal("chrome", { runtime: { sendMessage } });
  expect(await getActiveRun(7)).toBe("run-page");
  await setActiveRun(7, "run-next");
  expect(sendMessage).toHaveBeenLastCalledWith({
    type: "wa.active-run.set",
    tabId: 7,
    runId: "run-next",
  });
});

it("uses the session proxy when Chrome exposes the API but rejects content-script access", async () => {
  const denied = () => Promise.reject(new Error("Access to storage is not allowed"));
  const get = vi.fn(denied);
  const set = vi.fn(denied);
  const remove = vi.fn(denied);
  const sendMessage = vi.fn(async (message: { type: string }) =>
    message.type === "wa.active-run.get" ? "run-restored" : true,
  );
  vi.stubGlobal("chrome", {
    storage: { session: { get, set, remove } },
    runtime: { sendMessage },
  });

  expect(await getActiveRun(7)).toBe("run-restored");
  expect(sendMessage).toHaveBeenLastCalledWith({ type: "wa.active-run.get", tabId: 7 });
  await setActiveRun(7, "run-next");
  expect(sendMessage).toHaveBeenLastCalledWith({
    type: "wa.active-run.set",
    tabId: 7,
    runId: "run-next",
  });
  await setActiveRun(7, undefined);
  expect(sendMessage).toHaveBeenLastCalledWith({
    type: "wa.active-run.set",
    tabId: 7,
    runId: undefined,
  });
  expect(get).toHaveBeenCalledOnce();
  expect(set).toHaveBeenCalledOnce();
  expect(remove).toHaveBeenCalledOnce();
  expect(sendMessage).not.toHaveBeenCalledWith(
    expect.objectContaining({ type: "wa.active-run.changed" }),
  );
});
