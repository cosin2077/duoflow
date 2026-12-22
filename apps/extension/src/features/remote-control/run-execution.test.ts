import { type AgentRun, createId, type PageTarget } from "@duoflow/contracts";
import { describe, expect, it, vi } from "vitest";

import { executeRemoteAgentRun } from "./run-execution";

const target: PageTarget = {
  tabId: 7,
  frameId: 0,
  documentId: "document-1",
  url: "https://example.com",
};

function run(status: AgentRun["status"], id = createId("run")) {
  return { id, status, target } as AgentRun;
}

describe("executeRemoteAgentRun", () => {
  it.each(["paused", "uncertain", "waiting_document"] as const)(
    "keeps %s alive until the exact Run terminates",
    async (status) => {
      let current = run("created");
      let publish: ((value: AgentRun) => void) | undefined;
      const unsubscribe = vi.fn();
      const result = executeRemoteAgentRun(current.id, "continue", new AbortController().signal, {
        getRun: async () => current,
        continueDraft: async () => {
          current = run(status, current.id);
          return { run: current };
        },
        subscribe: (listener) => {
          publish = listener;
          return unsubscribe;
        },
        waitForIdle: async () => undefined,
        stop: vi.fn(),
      });
      await vi.waitFor(() => expect(publish).toBeDefined());
      publish?.(run("failed"));
      expect(unsubscribe).not.toHaveBeenCalled();
      current = run("completed", current.id);
      publish?.(current);
      await expect(result).resolves.toBeUndefined();
      expect(unsubscribe).toHaveBeenCalledOnce();
    },
  );

  it("cancels a suspended run and detaches its subscriber", async () => {
    let current = run("created");
    const unsubscribe = vi.fn();
    const subscribe = vi.fn(() => unsubscribe);
    const stop = vi.fn(async () => undefined);
    const controller = new AbortController();
    const result = executeRemoteAgentRun(current.id, "continue", controller.signal, {
      getRun: async () => current,
      continueDraft: async () => {
        current = run("paused", current.id);
        return { run: current };
      },
      subscribe,
      waitForIdle: async () => undefined,
      stop,
    });
    await vi.waitFor(() => expect(subscribe).toHaveBeenCalledOnce());
    controller.abort();
    await expect(result).rejects.toMatchObject({ name: "AbortError" });
    expect(stop).toHaveBeenCalledWith(current.id);
    expect(unsubscribe).toHaveBeenCalledOnce();
  });
  it("rejects a terminal source instead of creating a different continuation Run", async () => {
    const source = run("completed");
    const continueDraft = vi.fn();

    await expect(
      executeRemoteAgentRun(source.id, "继续", new AbortController().signal, {
        getRun: async () => source,
        continueDraft,
        waitForIdle: vi.fn(),
        stop: vi.fn(),
      }),
    ).rejects.toThrow("draft");

    expect(continueDraft).not.toHaveBeenCalled();
  });

  it("stops a late Run returned after cancellation even when continueDraft ignores its signal", async () => {
    const source = run("created");
    const late = run("running");
    let resolve!: (value: { run: AgentRun }) => void;
    const pending = new Promise<{ run: AgentRun }>((next) => {
      resolve = next;
    });
    const stop = vi.fn(async () => undefined);
    const controller = new AbortController();
    const execution = executeRemoteAgentRun(source.id, "继续", controller.signal, {
      getRun: async () => source,
      continueDraft: async () => pending,
      waitForIdle: vi.fn(),
      stop,
    });

    controller.abort();
    await expect(execution).rejects.toMatchObject({ name: "AbortError" });
    resolve({ run: late });

    await vi.waitFor(() => expect(stop).toHaveBeenCalledWith(late.id));
  });
});
