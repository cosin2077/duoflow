import {
  type RemoteEndpoint,
  type RemotePublicTask,
  type RemoteTask,
  RemoteTaskSchema,
} from "@web-assist/contracts";
import { describe, expect, it, vi } from "vitest";

import {
  getOrCreateRemoteClientId,
  getRemoteDocumentSequence,
  RemoteControlClient,
} from "./client";

const settings = {
  url: "https://server.example",
  authMode: "token" as const,
  username: "",
  password: "",
  token: "token",
};

function endpoint(overrides: Partial<RemoteEndpoint> = {}): RemoteEndpoint {
  return {
    clientId: "extension_1",
    clientName: "Test Chrome",
    documentId: "document-7",
    documentSequence: 1,
    tab: {
      tabId: "7",
      host: "example.com",
      url: "https://example.com",
      title: "Example",
      state: "idle",
      activeConvId: "conversation-1",
      recentConversations: [],
    },
    ...overrides,
  };
}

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
        ? {
            clientId: "extension_1",
            tabId: "7",
            documentId: "document-7",
            claimedAt: 1,
            expiresAt: 30_000,
          }
        : null,
    execution:
      status === "claimed"
        ? null
        : {
            id: "execution_1",
            phase: "accepted",
            origin: "https://example.com",
            navigation: null,
            clientId: "extension_1",
            tabId: "7",
            convId: "conversation-1",
            acceptedAt: 2,
            lastEventAt: 2,
            lastSequence: 0,
            lastEventHash: "",
          },
    opening: null,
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
    endpoints: async () => [endpoint()],
    persistClaim: async () => undefined,
    prepareTarget: async () => ({ tabId: "7", convId: "conversation-1" }),
    openTarget: async () => undefined,
    openingTaskId: () => "",
    clearOpeningTaskId: async () => undefined,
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

  it("keeps each physical Tab document sequence stable and advances it on navigation", async () => {
    const values: Record<string, unknown> = {};
    const storage = {
      get: vi.fn(async (key: string) => (key in values ? { [key]: values[key] } : {})),
      set: vi.fn(async (next: Record<string, unknown>) => {
        Object.assign(values, next);
      }),
    };

    const first = await getRemoteDocumentSequence(storage, "7", "doc-a");
    const repeat = await getRemoteDocumentSequence(storage, "7", "doc-a");
    const next = await getRemoteDocumentSequence(storage, "7", "doc-b");

    expect(repeat).toBe(first);
    expect(next).toBe(first + 1);
  });

  it("polls a replacement document while the previous document long poll is still pending", async () => {
    let resolvePrevious: ((value: Response) => void) | undefined;
    const previous = endpoint();
    const replacement = endpoint({
      documentId: "document-8",
      documentSequence: 2,
      tab: { ...previous.tab, url: "https://example.com/next" },
    });
    let currentEndpoints = [previous];
    const fetcher = vi.fn(async (_input: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { endpoint: RemoteEndpoint };
      if (body.endpoint.documentId === previous.documentId) {
        return new Promise<Response>((resolve) => {
          resolvePrevious = resolve;
          init?.signal?.addEventListener(
            "abort",
            () => resolve(response({ task: null, claimToken: "", cancelCommands: [] })),
            { once: true },
          );
        });
      }
      return response({ task: null, claimToken: "", cancelCommands: [] });
    });
    const client = new RemoteControlClient(
      options({
        endpoints: async () => currentEndpoints,
        fetch: fetcher,
      }),
    );

    const previousPull = client.pull();
    await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1));
    currentEndpoints = [replacement];
    await client.pull();

    expect(fetcher).toHaveBeenCalledTimes(2);
    resolvePrevious?.(response({ task: null, claimToken: "", cancelCommands: [] }));
    await previousPull;
  });

  it("preserves a prepared open-tab marker when refreshing a recovered acceptance", async () => {
    const preparedTask = {
      ...task("dispatched"),
      action: "tab.open_run" as const,
      input: { text: "调研页面", url: "https://example.com" },
      claimToken: "claim_recovered",
      executionToken: "exec_previous",
      openTabPrepared: true as const,
    };
    const client = new RemoteControlClient(
      options({
        endpoints: async () => [
          endpoint({
            documentId: "document-7",
            tab: { ...endpoint().tab, tabId: "7" },
          }),
        ],
        fetch: async (input) => {
          if (String(input).endsWith("/accept")) {
            return response({
              task: {
                ...task("dispatched"),
                action: "tab.open_run",
                input: { text: "调研页面", url: "https://example.com" },
              },
              executionToken: "exec_recovered",
              executionId: "execution_1",
            });
          }
          throw new Error(`Unexpected URL ${String(input)}`);
        },
      }),
    );

    const recovered = await client.recoverAcceptance(preparedTask);

    expect(recovered.openTabPrepared).toBe(true);
  });

  it("disconnects a removed Tab with its exact document identity", async () => {
    const fetcher = vi.fn(async (_input: string, init?: RequestInit) => {
      expect(JSON.parse(String(init?.body))).toEqual({
        clientId: "extension_1",
        tabId: "7",
        documentId: "chrome-document-7",
      });
      return response({ ok: true, disconnected: true, changed: 1 });
    });
    const client = new RemoteControlClient(options({ fetch: fetcher }));

    client.removeTab(7, "chrome-document-7");

    await vi.waitFor(() => expect(fetcher).toHaveBeenCalledOnce());
  });

  it("registers, claims, accepts the same document, executes, and reports with the 0.22 contract", async () => {
    const lifecycle: string[] = [];
    const fetcher = vi.fn(async (input: string, init?: RequestInit) => {
      const url = String(input);
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      if (url.endsWith("/pull")) {
        expect(body.endpoint).toMatchObject({
          clientId: "extension_1",
          documentId: "document-7",
          documentSequence: 1,
          tab: { tabId: "7", host: "example.com" },
        });
        return response({ task: task(), claimToken: "claim_1", cancelCommands: [] });
      }
      if (url.endsWith("/accept")) {
        expect(body).toMatchObject({ documentId: "document-7", tabId: "7" });
        return response({
          task: task("dispatched"),
          executionToken: "exec_1",
          executionId: "execution_1",
        });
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
        prepareTarget: async () => ({ tabId: "7", convId: "conversation-1", rollback }),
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

  it("cancels the claimed task and clears local state when preparation fails", async () => {
    const discardPrepared = vi.fn(async () => undefined);
    const requested: string[] = [];
    const client = new RemoteControlClient(
      options({
        prepareTarget: async () => {
          throw new Error("Remote handoff Tab origin does not match tab.open_run target");
        },
        discardPrepared,
        fetch: async (input) => {
          const url = String(input);
          requested.push(url.split("/").slice(-1)[0] ?? "");
          if (url.endsWith("/pull")) {
            return response({ task: task(), claimToken: "claim-1", cancelCommands: [] });
          }
          if (url.endsWith("/cancel")) return response({ ok: true, task: task() });
          throw new Error(`Unexpected URL ${url}`);
        },
      }),
    );

    // 确定性失败不再抛到轮询循环里无限重试：就地取消并清掉本地准备态。
    await expect(client.pull()).resolves.toBeUndefined();
    expect(requested).toContain("cancel");
    expect(discardPrepared).toHaveBeenCalledWith("task_1");

    requested.length = 0;
    await client.pull();
    // 已加入 seen：同一条坏任务不会被重放。
    expect(requested).toEqual(["pull"]);
  });

  it("uses open and handoff before accepting a task on the new Tab document", async () => {
    const createdEndpoint = endpoint({
      documentId: "document-8",
      documentSequence: 1,
      tab: {
        ...endpoint().tab,
        tabId: "8",
        url: "https://example.com/#_wa_remote_task=task_1",
      },
    });
    const claimed = {
      ...task(),
      action: "tab.open_run" as const,
      input: { text: "调研页面", url: "https://example.com" },
    };
    const opening = {
      ...claimed,
      status: "opening" as const,
      opening: {
        clientId: "extension_1",
        tabId: "7",
        url: "https://example.com",
        expiresAt: 120_000,
      },
    };
    const accepted = {
      ...task("dispatched"),
      action: "tab.open_run" as const,
      input: { text: "调研页面", url: "https://example.com" },
    };
    const calls: string[] = [];
    const fetcher = vi.fn(async (input: string, init?: RequestInit) => {
      const url = String(input);
      calls.push(`${url.split("/").at(-1)}:${init?.method}`);
      if (url.endsWith("/pull")) {
        return response({ task: claimed, claimToken: "claim_1", cancelCommands: [] });
      }
      if (url.endsWith("/open")) return response({ task: opening, duplicate: false });
      if (url.endsWith("/handoff")) return response({ task: opening, claimToken: "claim_2" });
      if (url.endsWith("/accept")) {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        expect(body).toMatchObject({ claimToken: "claim_2", tabId: "8", documentId: "document-8" });
        return response({
          task: { ...accepted, resolvedTabId: "8" },
          executionToken: "exec_1",
          executionId: "execution_1",
        });
      }
      if (url.endsWith("/event")) return response({ ok: true });
      throw new Error(`Unexpected URL ${url}`);
    });
    const openTarget = vi.fn(async () => undefined);
    const persistClaim = vi.fn(async () => undefined);
    const client = new RemoteControlClient(
      options({
        endpoints: async () => [endpoint()],
        openingTaskId: (value) => (value.tab.tabId === "8" ? "task_1" : ""),
        persistClaim,
        openTarget,
        fetch: fetcher,
      }),
    );

    await client.pull();
    expect(openTarget).toHaveBeenCalledWith(claimed, endpoint(), "claim_1");
    expect(persistClaim).toHaveBeenCalledWith(claimed, "claim_1", endpoint());
    expect(calls).toContain("open:POST");

    const destinationClient = new RemoteControlClient(
      options({
        endpoints: async () => [createdEndpoint],
        openingTaskId: (value) => (value.tab.tabId === "8" ? "task_1" : ""),
        prepareTarget: async (_task, targetEndpoint) => ({
          tabId: targetEndpoint.tab.tabId,
          convId: "conversation-1",
        }),
        fetch: async (input, init) => {
          const url = String(input);
          if (url.endsWith("/handoff")) {
            calls.push("handoff:POST");
            return response({ task: opening, claimToken: "claim_2" });
          }
          return fetcher(input, init);
        },
      }),
    );
    await destinationClient.pull();
    expect(calls).toContain("handoff:POST");
  });

  it("registers an exact navigation permit and resumes only on the registered same Tab document", async () => {
    const nextEndpoint = endpoint({
      documentId: "document-next",
      documentSequence: 2,
      tab: { ...endpoint().tab, url: "https://next.example/path#section", host: "next.example" },
    });
    const targetUrl = "https://next.example/path#section";
    const base = task("running");
    const active = RemoteTaskSchema.parse({
      ...base,
      claimToken: "claim_1",
      executionToken: "exec_1",
    });
    const calls: Array<{ path: string; body: unknown }> = [];
    const client = new RemoteControlClient(
      options({
        endpoints: async () => [nextEndpoint],
        fetch: async (input, init) => {
          const path = String(input).split("/").at(-1) ?? "";
          const body = init?.body ? JSON.parse(String(init.body)) : undefined;
          calls.push({ path, body });
          if (path === "navigate") {
            return response({
              task: {
                ...base,
                execution: {
                  ...base.execution,
                  navigation: { url: targetUrl, expiresAt: Date.now() + 120_000 },
                },
              },
            });
          }
          if (path === "pull") return response({ task: null, claimToken: "", cancelCommands: [] });
          if (path === "resume") {
            return response({
              task: {
                ...base,
                resolvedConvId: "conversation-1",
                execution: { ...base.execution, navigation: null },
              },
            });
          }
          throw new Error(`Unexpected URL ${String(input)}`);
        },
      }),
    );

    const permitted = await client.prepareNavigation(active, targetUrl);
    const resumed = await client.resumeExecution(permitted, nextEndpoint);

    expect(calls.map(({ path }) => path)).toEqual(["navigate", "pull", "resume"]);
    expect(calls[0]?.body).toEqual({ executionToken: "exec_1", url: targetUrl });
    expect(calls[1]?.body).toMatchObject({
      endpoint: { documentId: "document-next", tab: { tabId: "7" } },
      registerOnly: true,
    });
    expect(calls[2]?.body).toMatchObject({
      executionToken: "exec_1",
      endpoint: { documentId: "document-next", tab: { tabId: "7" } },
      convId: "conversation-1",
    });
    expect(resumed.execution?.navigation).toBeNull();
  });

  it("keeps the active cancellation signal when resuming a navigated execution", async () => {
    const activeController = new AbortController();
    const activeTask = RemoteTaskSchema.parse({
      ...task("running"),
      claimToken: "claim_1",
      executionToken: "exec_1",
    });
    const cancel = vi.fn();
    const client = new RemoteControlClient(
      options({
        fetch: async (input, init) => {
          const url = String(input);
          const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
          if (url.endsWith("/pull")) {
            return body.registerOnly === true
              ? response({ task: null, claimToken: "", cancelCommands: [] })
              : response({
                  task: null,
                  claimToken: "",
                  cancelCommands: [
                    { taskId: activeTask.taskId, executionToken: "exec_1", tabId: "7" },
                  ],
                });
          }
          if (url.endsWith("/resume")) return response({ task: task("running") });
          throw new Error(`Unexpected URL ${url}`);
        },
        cancel,
      }),
    );
    (
      client as unknown as {
        active: Map<string, { executionToken: string; controller: AbortController }>;
      }
    ).active.set(activeTask.taskId, {
      controller: activeController,
      executionToken: "exec_1",
    });

    await client.resumeExecution(activeTask, endpoint());
    await client.pull();

    expect(activeController.signal.aborted).toBe(true);
    expect(cancel).toHaveBeenCalledWith(activeTask.taskId);
  });

  it("rejects a navigation permit response for a different task or URL", async () => {
    const base = task("running");
    const active = RemoteTaskSchema.parse({
      ...base,
      claimToken: "claim_1",
      executionToken: "exec_1",
    });
    const client = new RemoteControlClient(
      options({
        fetch: async () =>
          response({
            task: {
              ...base,
              taskId: "other_task",
              execution: {
                ...base.execution,
                navigation: { url: "https://other.example/", expiresAt: Date.now() + 120_000 },
              },
            },
          }),
      }),
    );

    await expect(client.prepareNavigation(active, "https://next.example/")).rejects.toThrow(
      "did not confirm the requested navigation",
    );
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
            return response({
              task: task("dispatched"),
              executionToken: "exec_1",
              executionId: "execution_1",
            });
          }
          return response({ ok: true });
        },
      }),
    );

    await client.pull();
    expect(lifecycle).toEqual(["claim", "prepare-browser", "accept", "accepted"]);
  });

  it("runs durable recovery before the first pull", async () => {
    const lifecycle: string[] = [];
    const client = new RemoteControlClient(
      options({
        fetch: async () => {
          lifecycle.push("pull");
          return response({ task: null, claimToken: "", cancelCommands: [] });
        },
      }),
    );

    await client.start(async () => {
      lifecycle.push("recovery");
    });
    client.stop();
    expect(lifecycle).toEqual(["recovery", "pull"]);
  });

  it("delivers cancellation commands to the active execution", async () => {
    const controller = new AbortController();
    const cancel = vi.fn();
    const client = new RemoteControlClient(
      options({
        fetch: async (input) => {
          const url = String(input);
          if (url.endsWith("/pull")) {
            return response({
              task: null,
              claimToken: "",
              cancelCommands: [{ taskId: "task_1", executionToken: "exec_1", tabId: "7" }],
            });
          }
          return response({ ok: true });
        },
        cancel,
      }),
    );
    (
      client as unknown as {
        active: Map<string, { executionToken: string; controller: AbortController }>;
      }
    ).active.set("task_1", { executionToken: "exec_1", controller });

    await client.pull();
    expect(controller.signal.aborted).toBe(true);
    expect(cancel).toHaveBeenCalledWith("task_1");
  });

  it("uses zero-wait pulls, a 20 second interval, backoff and complete stop cleanup", async () => {
    vi.useFakeTimers();
    const random = vi.spyOn(Math, "random").mockReturnValue(0.5);
    const fetcher = vi.fn(async (_input: string, _init?: RequestInit) =>
      response({ task: null, cancelCommands: [] }),
    );
    const client = new RemoteControlClient(options({ fetch: fetcher, continuousPolling: true }));
    try {
      await client.start();
      expect(fetcher).toHaveBeenCalledOnce();
      expect(JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body))).not.toHaveProperty("waitMs");
      await vi.advanceTimersByTimeAsync(19_999);
      expect(fetcher).toHaveBeenCalledOnce();
      await vi.advanceTimersByTimeAsync(1);
      expect(fetcher).toHaveBeenCalledTimes(2);
      fetcher.mockRejectedValueOnce(new Error("temporary failure"));
      await vi.advanceTimersByTimeAsync(20_000);
      expect(fetcher).toHaveBeenCalledTimes(3);
      fetcher.mockRejectedValueOnce(new Error("temporary failure"));
      await vi.advanceTimersByTimeAsync(1_000);
      expect(fetcher).toHaveBeenCalledTimes(4);
      await vi.advanceTimersByTimeAsync(1_999);
      expect(fetcher).toHaveBeenCalledTimes(4);
      await vi.advanceTimersByTimeAsync(1);
      expect(fetcher).toHaveBeenCalledTimes(5);
      await vi.advanceTimersByTimeAsync(19_999);
      expect(fetcher).toHaveBeenCalledTimes(5);
      client.stop();
      expect(vi.getTimerCount()).toBe(0);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(fetcher).toHaveBeenCalledTimes(5);
    } finally {
      client.stop();
      random.mockRestore();
      vi.useRealTimers();
    }
  });

  it("uses an 8 second deadline for ordinary short polls", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout");
    try {
      const client = new RemoteControlClient(
        options({ fetch: async () => response({ task: null, cancelCommands: [] }) }),
      );
      await client.pull();
      expect(timeout).toHaveBeenCalledWith(8_000);
      client.stop();
    } finally {
      timeout.mockRestore();
    }
  });

  it("aborts a remote HTTP request at the configured hard timeout", async () => {
    const fetcher = vi.fn((_input: string, init?: RequestInit) => {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
      });
    });
    const client = new RemoteControlClient(options({ fetch: fetcher, requestTimeoutMs: 10 }));
    await expect(client.pull()).rejects.toMatchObject({ name: "TimeoutError" });
  });

  it("aborts active transport when permission is revoked", async () => {
    const abortReasons: unknown[] = [];
    const fetcher = vi.fn(
      (_input: string, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener(
            "abort",
            () => {
              abortReasons.push(init.signal?.reason);
              reject(init.signal?.reason);
            },
            { once: true },
          );
        }),
    );
    const client = new RemoteControlClient(
      options({
        fetch: fetcher,
      }),
    );
    const pulling = client.pull();
    await vi.waitFor(() => expect(fetcher).toHaveBeenCalledOnce());
    client.stop();
    await expect(pulling).rejects.toBeDefined();
    expect(abortReasons).toHaveLength(1);
  });
});
