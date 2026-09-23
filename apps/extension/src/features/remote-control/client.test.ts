import type { RemotePublicTask, RemoteTask } from "@web-assist/contracts";
import { describe, expect, it, vi } from "vitest";

import { getOrCreateRemoteClientId, RemoteControlClient } from "./client";

const settings = {
  url: "https://server.example",
  authMode: "token" as const,
  username: "",
  password: "",
  token: "token",
};

const clientSnapshot = {
  clientName: "Test Chrome",
  leaderTabId: "7",
  tabs: [
    {
      tabId: "7",
      host: "example.com",
      url: "https://example.com",
      title: "Example",
      state: "idle",
      activeConvId: "conversation-1",
      recentConversations: [],
    },
  ],
};

function task(status: RemotePublicTask["status"] = "claimed"): RemotePublicTask {
  return {
    v: 1,
    taskId: "task_1",
    idempotencyKey: "task-key",
    action: "agent.run",
    target: {
      clientId: "extension_1",
      tabId: "7",
      host: "example.com",
      conversation: { mode: "id", id: "conversation-1" },
    },
    input: { text: "继续", url: "" },
    resolvedClientId: status === "claimed" ? "" : "extension_1",
    resolvedTabId: status === "claimed" ? "" : "7",
    resolvedConvId: status === "claimed" ? "" : "conversation-1",
    status,
    blockedReason: "",
    claim:
      status === "claimed"
        ? { clientId: "extension_1", leaderTabId: "7", claimedAt: 1, expiresAt: 30_000 }
        : null,
    execution:
      status === "claimed"
        ? null
        : {
            clientId: "extension_1",
            tabId: "7",
            convId: "conversation-1",
            acceptedAt: 2,
            lastEventAt: 2,
            lastSequence: 0,
            lastEventHash: "",
          },
    result: "",
    error: "",
    createdAt: 1,
    updatedAt: 2,
    expiresAt: 60_000,
    stateDeadlineAt: null,
    finishedAt: null,
  };
}

function response(value: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers(),
    json: async () => value,
    arrayBuffer: async () => new ArrayBuffer(0),
  } as Response;
}

function options(overrides: Partial<ConstructorParameters<typeof RemoteControlClient>[0]> = {}) {
  const sequences = new Map<string, number>();
  return {
    clientId: "extension_1",
    continuousPolling: false,
    settings: async () => settings,
    client: async () => clientSnapshot,
    persistClaim: async () => undefined,
    prepareTarget: async () => ({ tabId: "7", convId: "conversation-1" }),
    commitAcceptance: async () => undefined,
    discardPrepared: async () => undefined,
    allocateSequence: async (taskId: string, observedSequence: number) => {
      const sequence = Math.max(sequences.get(taskId) ?? 0, observedSequence) + 1;
      sequences.set(taskId, sequence);
      return sequence;
    },
    execute: async () => undefined,
    ...overrides,
  };
}

describe("RemoteControlClient", () => {
  it("persists a profile-local random client id", async () => {
    const values: Record<string, unknown> = {};
    const storage = {
      get: vi.fn(async (key: string) => (key in values ? { [key]: values[key] } : {})),
      set: vi.fn(async (next: Record<string, unknown>) => {
        Object.assign(values, next);
      }),
    };

    const first = await getOrCreateRemoteClientId(storage, "extension-id");
    const second = await getOrCreateRemoteClientId(storage, "extension-id");

    expect(first).toMatch(/^extension-id:/u);
    expect(second).toBe(first);
    expect(storage.set).toHaveBeenCalledTimes(1);
  });

  it("pulls, accepts, executes, and reports with the upstream wire contract", async () => {
    const lifecycle: string[] = [];
    const fetcher = vi.fn(async (input: string, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/pull"))
        return response({ task: task(), claimToken: "claim_1", cancelCommands: [] });
      if (url.endsWith("/accept")) {
        return response({ task: task("dispatched"), executionToken: "exec_1" });
      }
      if (url.endsWith("/event")) return response({ ok: true });
      throw new Error(`Unexpected URL ${url} ${String(init?.method)}`);
    });
    const execute = vi.fn(async (_task: RemoteTask, _signal: AbortSignal) => undefined);
    const client = new RemoteControlClient(
      options({
        execute: async (...args) => {
          lifecycle.push("execute");
          await execute(...args);
        },
        prepareTarget: async () => {
          lifecycle.push("prepared");
          return { tabId: "7", convId: "conversation-1" };
        },
        commitAcceptance: async () => {
          lifecycle.push("accepted");
        },
        fetch: async (...args) => {
          if (String(args[0]).endsWith("/accept")) lifecycle.push("accept");
          return fetcher(...args);
        },
      }),
    );

    await client.pull();
    await vi.waitFor(() => expect(execute).toHaveBeenCalledTimes(1));
    await client.report("task_1", "exec_1", "completed", { result: "done" });

    const pullCall = fetcher.mock.calls.find(([url]) => String(url).endsWith("/pull"));
    expect(pullCall?.[1]?.body).toContain('"clientName":"Test Chrome"');
    expect(pullCall?.[1]?.body).toContain('"waitMs":0');
    expect(
      fetcher.mock.calls.find(([url]) => String(url).endsWith("/accept"))?.[1]?.body,
    ).toContain('"claimToken":"claim_1"');
    const events = fetcher.mock.calls
      .filter(([url]) => String(url).endsWith("/event"))
      .map(
        ([, init]) =>
          JSON.parse(String(init?.body)) as { sequence: number; executionToken: string },
      );
    expect(events).toEqual([
      expect.objectContaining({ sequence: 1, executionToken: "exec_1" }),
      expect.objectContaining({ sequence: 2, executionToken: "exec_1" }),
    ]);
    expect(lifecycle).toEqual(["prepared", "accept", "accepted", "execute"]);
  });

  it("rolls back prepared browser state when the Server rejects the claim", async () => {
    const rollback = vi.fn(async () => undefined);
    const discardPrepared = vi.fn(async () => undefined);
    const client = new RemoteControlClient(
      options({
        prepareTarget: async () => ({
          tabId: "7",
          convId: "conversation-1",
          rollback,
        }),
        discardPrepared,
        fetch: async (input) => {
          const url = String(input);
          if (url.endsWith("/pull")) {
            return response({ task: task(), claimToken: "expired-claim", cancelCommands: [] });
          }
          if (url.endsWith("/accept")) return response({}, 409);
          throw new Error(`Unexpected URL ${url}`);
        },
      }),
    );

    await expect(client.pull()).rejects.toThrow("Remote Control HTTP 409");

    expect(rollback).toHaveBeenCalledOnce();
    expect(discardPrepared).toHaveBeenCalledWith("task_1");
  });

  it("persists the claim before preparing browser state or accepting it", async () => {
    const lifecycle: string[] = [];
    const client = new RemoteControlClient(
      options({
        persistClaim: async () => {
          lifecycle.push("claim");
        },
        prepareTarget: async () => {
          lifecycle.push("prepare-browser");
          lifecycle.push("prepared");
          return { tabId: "7", convId: "conversation-1" };
        },
        commitAcceptance: async () => {
          lifecycle.push("accepted");
        },
        fetch: async (input) => {
          const url = String(input);
          if (url.endsWith("/pull")) {
            return response({ task: task(), claimToken: "claim_1", cancelCommands: [] });
          }
          if (url.endsWith("/accept")) {
            lifecycle.push("accept");
            return response({ task: task("dispatched"), executionToken: "exec_1" });
          }
          return response({ ok: true });
        },
      }),
    );

    await client.pull();

    expect(lifecycle).toEqual(["claim", "prepare-browser", "prepared", "accept", "accepted"]);
  });

  it("runs durable recovery before the first pull and re-accepts idempotently", async () => {
    const order: string[] = [];
    const client = new RemoteControlClient(
      options({
        fetch: async (input) => {
          const url = String(input);
          order.push(url.endsWith("/accept") ? "accept" : "pull");
          return url.endsWith("/accept")
            ? response({ task: task("dispatched"), executionToken: "exec_1" })
            : response({ task: null, claimToken: "", cancelCommands: [] });
        },
      }),
    );

    await client.start(async () => {
      order.push("recover");
      await client.recoverAcceptance({
        ...task("dispatched"),
        claimToken: "claim_1",
        executionToken: "exec_1",
      });
    });

    expect(order).toEqual(["recover", "accept", "pull"]);
  });

  it("delivers cancellation commands to the active execution", async () => {
    let pulls = 0;
    let executionSignal: AbortSignal | undefined;
    const started = Promise.withResolvers<void>();
    const cancel = vi.fn();
    const client = new RemoteControlClient(
      options({
        cancel,
        execute: async (_task, signal) => {
          executionSignal = signal;
          started.resolve();
          await new Promise<void>((_resolve, reject) =>
            signal.addEventListener("abort", () => reject(signal.reason), { once: true }),
          );
        },
        fetch: async (input) => {
          const url = String(input);
          if (url.endsWith("/pull")) {
            pulls += 1;
            return response(
              pulls === 1
                ? { task: task(), claimToken: "claim_1", cancelCommands: [] }
                : {
                    task: null,
                    claimToken: "",
                    cancelCommands: [{ taskId: "task_1", executionToken: "exec_1", tabId: "7" }],
                  },
            );
          }
          if (url.endsWith("/accept"))
            return response({ task: task("dispatched"), executionToken: "exec_1" });
          return response({ ok: true });
        },
      }),
    );

    await client.pull();
    await started.promise;
    await client.pull();

    expect(executionSignal?.aborted).toBe(true);
    expect(cancel).toHaveBeenCalledWith("task_1");
  });

  it("renews active execution leases without issuing a duplicate pull", async () => {
    const execution = Promise.withResolvers<void>();
    let pulls = 0;
    const events: Array<{ sequence: number; type: string }> = [];
    const client = new RemoteControlClient(
      options({
        execute: async () => execution.promise,
        fetch: async (input, init) => {
          const url = String(input);
          if (url.endsWith("/pull")) {
            pulls += 1;
            return response(
              pulls === 1
                ? { task: task(), claimToken: "claim_1", cancelCommands: [] }
                : { task: null, claimToken: "", cancelCommands: [] },
            );
          }
          if (url.endsWith("/accept")) {
            return response({ task: task("dispatched"), executionToken: "exec_1" });
          }
          if (url.endsWith("/event")) {
            events.push(JSON.parse(String(init?.body)) as { sequence: number; type: string });
            return response({ ok: true });
          }
          throw new Error(`Unexpected URL ${url}`);
        },
      }),
    );

    await client.pull();
    await vi.waitFor(() =>
      expect(events).toEqual([expect.objectContaining({ sequence: 1, type: "running" })]),
    );
    await client.heartbeat();

    expect(events).toEqual([
      expect.objectContaining({ sequence: 1, type: "running" }),
      expect.objectContaining({ sequence: 2, type: "running" }),
    ]);
    expect(pulls).toBe(1);
    execution.resolve();
  });

  it("renews recovered execution leases until the task is released", async () => {
    const events: Array<{ sequence: number; type: string }> = [];
    const client = new RemoteControlClient(
      options({
        fetch: async (input, init) => {
          const url = String(input);
          if (url.endsWith("/accept")) {
            return response({ task: task("dispatched"), executionToken: "exec_1" });
          }
          if (url.endsWith("/event")) {
            events.push(JSON.parse(String(init?.body)) as { sequence: number; type: string });
            return response({ ok: true });
          }
          throw new Error(`Unexpected URL ${url}`);
        },
      }),
    );

    await client.recoverAcceptance({
      ...task("dispatched"),
      claimToken: "claim_1",
      executionToken: "old_exec",
    });
    await client.heartbeat();
    client.release("task_1");
    await client.heartbeat();

    expect(events).toEqual([expect.objectContaining({ sequence: 1, type: "running" })]);
  });

  it("aborts a remote HTTP request at the configured hard timeout", async () => {
    const client = new RemoteControlClient(
      options({
        requestTimeoutMs: 10,
        fetch: async (_input, init) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), {
              once: true,
            });
          }),
      }),
    );

    await expect(client.pull()).rejects.toMatchObject({ name: "TimeoutError" });
  });

  it("aborts active transport and task execution when permission is revoked", async () => {
    let executionSignal: AbortSignal | undefined;
    const started = Promise.withResolvers<void>();
    const client = new RemoteControlClient(
      options({
        execute: async (_task, signal) => {
          executionSignal = signal;
          started.resolve();
          await new Promise<void>((_resolve, reject) =>
            signal.addEventListener("abort", () => reject(signal.reason), { once: true }),
          );
        },
        fetch: async (input) => {
          const url = String(input);
          if (url.endsWith("/pull"))
            return response({ task: task(), claimToken: "claim_1", cancelCommands: [] });
          if (url.endsWith("/accept"))
            return response({ task: task("dispatched"), executionToken: "exec_1" });
          return response({ ok: true });
        },
      }),
    );

    await client.pull();
    await started.promise;
    client.stop();

    expect(executionSignal?.aborted).toBe(true);
  });

  it("removes retry abort listeners after each offline backoff", async () => {
    vi.useFakeTimers();
    const addListener = vi.spyOn(AbortSignal.prototype, "addEventListener");
    const removeListener = vi.spyOn(AbortSignal.prototype, "removeEventListener");
    let pulls = 0;
    const client = new RemoteControlClient(
      options({
        continuousPolling: true,
        fetch: async () => {
          pulls += 1;
          if (pulls === 1) {
            return response({ task: null, claimToken: "", cancelCommands: [] });
          }
          throw new Error("server offline");
        },
      }),
    );

    await client.start();
    await vi.advanceTimersByTimeAsync(3_000);
    client.stop();
    await vi.advanceTimersByTimeAsync(0);

    const abortAdds = addListener.mock.calls.filter(([type]) => type === "abort").length;
    const abortRemovals = removeListener.mock.calls.filter(([type]) => type === "abort").length;
    expect(pulls).toBeGreaterThanOrEqual(4);
    expect(abortRemovals).toBe(abortAdds);
    addListener.mockRestore();
    removeListener.mockRestore();
    vi.useRealTimers();
  });
});
