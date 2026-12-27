import {
  type AgentRun,
  createId,
  domainError,
  type PageTarget,
  type RunId,
} from "@duoflow/contracts";
import "fake-indexeddb/auto";
import { describe, expect, it, vi } from "vitest";
import type { BackgroundTabTaskEnvelope } from "../../platform/storage/database";
import { DuoFlowDatabase } from "../../platform/storage/database";
import type { DocumentBinding } from "../supervisor/document-registry";
import {
  BACKGROUND_TAB_TASK_PREPARING_TTL_MS,
  BACKGROUND_TAB_TASK_RUNNING_TTL_MS,
  BackgroundTabTaskService,
  cancelPersistedRun,
  createBackgroundTabTaskPersistence,
} from "./background-tab-task";

function firstEnvelope(envelopes: Map<string, BackgroundTabTaskEnvelope>) {
  const envelope = [...envelopes.values()][0];
  if (!envelope) throw new Error("background task envelope missing");
  return envelope;
}

function childRunId(envelope: BackgroundTabTaskEnvelope): RunId {
  if (envelope.childRunId === undefined) throw new Error("background task child Run missing");
  return envelope.childRunId;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((next) => {
    resolve = next;
  });
  return { promise, resolve };
}

async function settlePromptly(promise: Promise<Record<string, unknown>>) {
  return Promise.race([
    promise,
    new Promise<"pending">((resolve) => setTimeout(() => resolve("pending"), 25)),
  ]);
}

function setup() {
  const childRunId = createId("run");
  let publish: ((run: AgentRun) => void) | undefined;
  const binding: DocumentBinding = {
    tabId: 9,
    frameId: 0,
    documentId: "child-document",
    url: "https://child.example/task",
    navigationEpoch: 1,
    registeredAt: 1,
  };
  const target: PageTarget = {
    tabId: binding.tabId,
    frameId: binding.frameId,
    documentId: binding.documentId,
    url: binding.url,
    navigationEpoch: binding.navigationEpoch,
  };
  const child = {
    id: childRunId,
    status: "created",
    target,
  } as AgentRun;
  const envelopes = new Map<string, BackgroundTabTaskEnvelope>();
  const remoteTerminals = new Map<string, "completed" | "failed" | "cancelled">();
  const dependencies = {
    openTab: vi.fn(async () => ({ id: 9 })),
    closeTab: vi.fn(async () => undefined),
    stopRun: vi.fn(async () => undefined),
    waitForDocument: vi.fn(async (_tabId: number, _signal: AbortSignal) => binding),
    createChildDraft: vi.fn(async (_target: PageTarget, _signal: AbortSignal) => child),
    continueChild: vi.fn(
      async (_input: { runId: RunId; prompt: string; target: PageTarget }, _signal: AbortSignal) =>
        ({ ...child, status: "running" }) as AgentRun,
    ),
    getRun: vi.fn(async () => child),
    waitForRunIdle: vi.fn(async (_runId: RunId) => undefined),
    getResult: vi.fn(async () => "任务结果"),
    deleteChildConversation: vi.fn(async () => undefined),
    appendOutcome: vi.fn(
      async (_sourceRunId: RunId, _message: string, _messageId: string) => undefined,
    ),
    subscribe: vi.fn((listener: (run: AgentRun) => void) => {
      publish = listener;
      return () => undefined;
    }),
    watchTabClosed: vi.fn(() => () => undefined),
    saveEnvelope: vi.fn(async (envelope: BackgroundTabTaskEnvelope) => {
      envelopes.set(envelope.id, envelope);
    }),
    getEnvelope: vi.fn(async (id: string) => envelopes.get(id)),
    listRecoverableEnvelopes: vi.fn(async () =>
      [...envelopes.values()].filter((envelope) => envelope.delivery !== "finalized"),
    ),
    listEnvelopes: vi.fn(async () => [...envelopes.values()]),
    settleEnvelope: vi.fn(
      async (
        id: string,
        status: "completed" | "failed" | "closed" | "cancelled",
        failureReason?: string,
      ) => {
        const envelope = envelopes.get(id);
        if (envelope?.status !== "active" && envelope?.status !== "preparing") return false;
        envelopes.set(id, {
          ...envelope,
          status,
          phase: "terminal",
          delivery: "pending",
          ...(failureReason === undefined ? {} : { failureReason }),
        });
        return true;
      },
    ),
    expireEnvelope: vi.fn(async (id: string, failureReason: string, now: number) => {
      const envelope = envelopes.get(id);
      if (envelope?.status !== "active" && envelope?.status !== "preparing") return undefined;
      const expired = {
        ...envelope,
        status: "failed" as const,
        phase: "terminal" as const,
        delivery: "pending" as const,
        deliveryClaim: undefined,
        failureReason,
        settledAt: now,
        updatedAt: now,
      };
      envelopes.set(id, expired);
      return expired;
    }),
    deleteEnvelope: vi.fn(async (id: string) => {
      envelopes.delete(id);
    }),
    scheduleExpiryAlarm: vi.fn(async (_when: number) => undefined),
    clearExpiryAlarm: vi.fn(async () => undefined),
    activateEnvelope: vi.fn(async (id: string) => {
      const envelope = envelopes.get(id);
      if (!envelope) return undefined;
      const active = { ...envelope, status: "active" as const, phase: "monitoring" as const };
      envelopes.set(id, active);
      return active;
    }),
    claimDelivery: vi.fn(async (id: string, owner: string) => {
      const envelope = envelopes.get(id);
      if (!envelope || envelope.status === "active" || envelope.status === "preparing")
        return undefined;
      if (
        envelope.delivery === "finalized" ||
        (envelope.delivery === "claimed" && (envelope.deliveryClaim?.expiresAt ?? 0) > Date.now())
      )
        return undefined;
      const claimed = {
        ...envelope,
        delivery: "claimed" as const,
        deliveryClaim: { owner, claimedAt: Date.now(), expiresAt: Date.now() + 30_000 },
      };
      envelopes.set(id, claimed);
      return claimed;
    }),
    finalizeDelivery: vi.fn(async (id: string, owner: string) => {
      const envelope = envelopes.get(id);
      if (envelope?.deliveryClaim?.owner !== owner) return false;
      envelopes.set(id, { ...envelope, delivery: "finalized", deliveryClaim: undefined });
      return true;
    }),
    reportRemoteTerminal: vi.fn(
      async (remoteTaskId: string, status: "completed" | "failed" | "cancelled") => {
        remoteTerminals.set(remoteTaskId, status);
      },
    ),
  };
  return {
    dependencies,
    service: new BackgroundTabTaskService(dependencies),
    complete: () => publish?.({ ...child, status: "completed" }),
    fail: () => publish?.({ ...child, status: "failed" }),
    envelopes,
    child,
    abort: () => publish?.({ ...child, status: "aborted" }),
    remoteTerminals,
  };
}

describe("BackgroundTabTaskService", () => {
  it("persists an aborted Run before tolerating a missing active workflow", async () => {
    const { child } = setup();
    const order: string[] = [];
    let persisted: AgentRun = { ...child, status: "running" };

    await cancelPersistedRun(child.id, {
      getRun: async () => persisted,
      persistAbort: async () => {
        order.push("persist");
        persisted = { ...persisted, status: "aborted" };
      },
      stopActiveRun: async () => {
        order.push("stop");
        throw domainError("NOT_FOUND", "The run is not active");
      },
    });

    expect(order).toEqual(["persist", "stop"]);
    expect(persisted.status).toBe("aborted");
  });

  it("schedules a durable one-shot alarm for the running-task deadline", async () => {
    const { service, dependencies, envelopes } = setup();
    await service.dispatch(createId("run"), {
      url: "https://child.example/task",
      instruction: "读取页面",
      wait: false,
    });
    const envelope = firstEnvelope(envelopes);

    expect(dependencies.scheduleExpiryAlarm).toHaveBeenLastCalledWith(
      envelope.createdAt + BACKGROUND_TAB_TASK_RUNNING_TTL_MS,
    );
  });

  it("aborts the child Run and settles a cancelled envelope without restoring it", async () => {
    const { service, dependencies, envelopes } = setup();
    const controller = new AbortController();
    const sourceRunId = createId("run");
    const dispatched = service.dispatch(
      sourceRunId,
      {
        url: "https://child.example/task",
        instruction: "完成签到",
        wait: true,
      },
      controller.signal,
    );
    await vi.waitFor(() => expect(firstEnvelope(envelopes).childRunId).toBeDefined());
    controller.abort();

    await expect(dispatched).resolves.toMatchObject({ status: "cancelled" });
    expect(dependencies.stopRun).toHaveBeenCalledWith(firstEnvelope(envelopes).childRunId);
    expect(dependencies.closeTab).toHaveBeenCalledOnce();
    expect(dependencies.deleteChildConversation).toHaveBeenCalledWith(
      firstEnvelope(envelopes).childRunId,
    );
    await service.restore();
    expect(dependencies.continueChild).toHaveBeenCalledTimes(1);
  });

  it("cancels a restored active child by its persisted remote task mapping", async () => {
    const first = setup();
    await first.service.dispatch(createId("run"), {
      url: "https://child.example/task",
      instruction: "完成签到",
      wait: false,
      remoteTaskId: "remote-task-restored",
    });
    const envelope = firstEnvelope(first.envelopes);
    const restored = setup();
    restored.child.id = childRunId(envelope);
    restored.envelopes.set(envelope.id, envelope);
    await restored.service.restore();

    await restored.service.cancelRemoteTask("remote-task-restored");

    expect(restored.dependencies.stopRun).toHaveBeenCalledWith(envelope.childRunId);
    expect(firstEnvelope(restored.envelopes)).toMatchObject({ status: "cancelled" });
    await restored.service.restore();
    expect(restored.dependencies.continueChild).not.toHaveBeenCalled();
  });

  it("persists a Remote terminal after a service-worker restart without the executor promise", async () => {
    const first = setup();
    await first.service.dispatch(createId("run"), {
      url: "https://child.example/task",
      instruction: "完成签到",
      wait: false,
      remoteTaskId: "remote-task-restarted",
    });
    const envelope = firstEnvelope(first.envelopes);
    const restored = setup();
    restored.child.id = childRunId(envelope);
    restored.envelopes.set(envelope.id, envelope);

    await restored.service.restore();
    restored.complete();

    await vi.waitFor(() =>
      expect(restored.remoteTerminals.get("remote-task-restarted")).toBe("completed"),
    );
  });

  it("persists cancellation before stopping so an aborted watcher cannot replace it with failure", async () => {
    const first = setup();
    await first.service.dispatch(createId("run"), {
      url: "https://child.example/task",
      instruction: "完成签到",
      wait: false,
      remoteTaskId: "remote-task-cancel-race",
    });
    const envelope = firstEnvelope(first.envelopes);
    const restored = setup();
    restored.child.id = childRunId(envelope);
    restored.envelopes.set(envelope.id, envelope);
    restored.dependencies.stopRun.mockImplementation(async () => {
      restored.abort();
    });
    await restored.service.restore();

    await restored.service.cancelRemoteTask("remote-task-cancel-race");

    await vi.waitFor(() =>
      expect(firstEnvelope(restored.envelopes)).toMatchObject({ status: "cancelled" }),
    );
    expect(restored.remoteTerminals.get("remote-task-cancel-race")).toBe("cancelled");
  });

  it("persists a remote dispatch intent before openTab and closes a tab that arrives after abort", async () => {
    const { service, dependencies, envelopes } = setup();
    const opened = deferred<{ id: number }>();
    dependencies.openTab.mockReturnValue(opened.promise);
    const controller = new AbortController();
    const execution = service.dispatch(
      createId("run"),
      {
        url: "https://child.example/task",
        instruction: "完成签到",
        wait: true,
        remoteTaskId: "remote-task-opening",
      },
      controller.signal,
    );

    await vi.waitFor(() =>
      expect(firstEnvelope(envelopes)).toMatchObject({
        remoteTaskId: "remote-task-opening",
        status: "preparing",
        phase: "opening",
      }),
    );
    controller.abort();
    await expect(settlePromptly(execution)).resolves.toMatchObject({ status: "cancelled" });
    opened.resolve({ id: 9 });
    await vi.waitFor(() => expect(dependencies.closeTab).toHaveBeenCalledWith(9));
  });

  it("closes a known intermediate tab when a preparing phase cannot be resumed", async () => {
    const first = setup();
    await first.service.dispatch(createId("run"), {
      url: "https://child.example/task",
      instruction: "完成签到",
      wait: false,
    });
    const envelope = firstEnvelope(first.envelopes);
    const interrupted = {
      ...envelope,
      childRunId: undefined,
      status: "preparing" as const,
      phase: "waiting-document" as const,
      delivery: "pending" as const,
    };
    const restored = setup();
    restored.envelopes.set(envelope.id, interrupted);

    await restored.service.restore();

    await vi.waitFor(() => expect(restored.dependencies.closeTab).toHaveBeenCalledWith(9));
    expect(firstEnvelope(restored.envelopes)).toMatchObject({
      status: "failed",
      phase: "terminal",
    });
  });

  it.each([
    ["waitForDocument", "waitForDocument"],
    ["createChildDraft", "createChildDraft"],
    ["continueChild", "continueChild"],
  ] as const)("aborts a pending %s phase and cleans up the hidden tab", async (_label, phase) => {
    const { service, dependencies } = setup();
    const controller = new AbortController();
    const pending = (signal: AbortSignal) =>
      new Promise<never>((_, reject) => {
        signal.addEventListener(
          "abort",
          () => reject(new DOMException("Background task phase aborted", "AbortError")),
          { once: true },
        );
      });
    if (phase === "waitForDocument") {
      dependencies.waitForDocument.mockImplementation((_tabId, signal) => pending(signal));
    } else if (phase === "createChildDraft") {
      dependencies.createChildDraft.mockImplementation((_target, signal) => pending(signal));
    } else {
      dependencies.continueChild.mockImplementation((_input, signal) => pending(signal));
    }
    const execution = service.dispatch(
      createId("run"),
      {
        url: "https://child.example/task",
        instruction: "完成签到",
        wait: true,
        remoteTaskId: `remote-task-${phase}`,
      },
      controller.signal,
    );
    await vi.waitFor(() => expect(dependencies[phase]).toHaveBeenCalled());

    controller.abort();

    await expect(settlePromptly(execution)).resolves.toMatchObject({ status: "cancelled" });
    expect(dependencies.closeTab).toHaveBeenCalledWith(9);
  });

  it("stops the actual late continuation Run when cancellation wins the race", async () => {
    const { service, dependencies } = setup();
    const lateRun = { ...setup().child, id: createId("run"), status: "running" as const };
    const continued = deferred<AgentRun>();
    dependencies.continueChild.mockReturnValue(continued.promise);
    const controller = new AbortController();
    const execution = service.dispatch(
      createId("run"),
      {
        url: "https://child.example/task",
        instruction: "完成签到",
        wait: true,
        remoteTaskId: "remote-task-late-continuation",
      },
      controller.signal,
    );
    await vi.waitFor(() => expect(dependencies.continueChild).toHaveBeenCalledOnce());

    controller.abort();
    await expect(settlePromptly(execution)).resolves.toMatchObject({ status: "cancelled" });
    continued.resolve(lateRun);

    await vi.waitFor(() => expect(dependencies.stopRun).toHaveBeenCalledWith(lateRun.id));
  });

  it("dispatches fire-and-forget work to an inactive tab and reports completion", async () => {
    const { service, dependencies, complete, envelopes } = setup();
    const sourceRunId = createId("run");

    await expect(
      service.dispatch(sourceRunId, {
        url: "https://child.example/task",
        instruction: "完成签到",
        wait: false,
      }),
    ).resolves.toMatchObject({ status: "dispatched" });
    complete();
    await vi.waitFor(() => expect(dependencies.appendOutcome).toHaveBeenCalled());

    expect(dependencies.openTab).toHaveBeenCalledWith("https://child.example/task", false);
    expect(dependencies.closeTab).toHaveBeenCalledWith(9);
    expect(dependencies.deleteChildConversation).toHaveBeenCalledWith(
      firstEnvelope(envelopes).childRunId,
    );
    expect(dependencies.appendOutcome).toHaveBeenCalledWith(
      sourceRunId,
      expect.stringContaining("后台任务完成 · `child.example`"),
      expect.stringMatching(/^message_/),
    );
  });

  it("returns a pending timeout for a waited task while keeping its late completion watcher", async () => {
    vi.useFakeTimers();
    try {
      const { service, dependencies, complete, envelopes } = setup();
      const sourceRunId = createId("run");
      const waiting = service.dispatch(sourceRunId, {
        url: "https://child.example/task",
        instruction: "完成签到",
        wait: true,
      });
      await vi.waitFor(() => expect(dependencies.subscribe).toHaveBeenCalledOnce());
      const childRun = firstEnvelope(envelopes).childRunId;

      await vi.advanceTimersByTimeAsync(5 * 60_000);

      await expect(waiting).resolves.toMatchObject({
        status: "timeout",
        runId: childRun,
        message: "等待超时，任务仍在后台执行",
      });
      expect(firstEnvelope(envelopes)).toMatchObject({ status: "active", phase: "monitoring" });
      expect(dependencies.stopRun).not.toHaveBeenCalled();
      expect(dependencies.appendOutcome).not.toHaveBeenCalled();

      complete();
      await vi.waitFor(() => expect(dependencies.appendOutcome).toHaveBeenCalledOnce());

      expect(firstEnvelope(envelopes)).toMatchObject({ status: "completed", phase: "terminal" });
      expect(dependencies.closeTab).toHaveBeenCalledWith(9);
      expect(dependencies.deleteChildConversation).toHaveBeenCalledWith(childRun);
    } finally {
      vi.useRealTimers();
    }
  });

  it("prefers a private child transcript when the host provides one", async () => {
    const { service, dependencies, complete, child } = setup();
    const createEphemeralChildDraft = vi.fn(
      async (_target: PageTarget, _signal: AbortSignal) => child,
    );
    (
      dependencies as typeof dependencies & {
        createEphemeralChildDraft?: typeof createEphemeralChildDraft;
      }
    ).createEphemeralChildDraft = createEphemeralChildDraft;

    await service.dispatch(createId("run"), {
      url: "https://child.example/task",
      instruction: "后台读取",
      wait: false,
    });
    expect(createEphemeralChildDraft).toHaveBeenCalledOnce();
    expect(dependencies.createChildDraft).not.toHaveBeenCalled();
    complete();
    await vi.waitFor(() => expect(dependencies.appendOutcome).toHaveBeenCalled());
  });

  it("expires a preparation stalled beyond thirty minutes and closes its tab", async () => {
    const { service, dependencies, envelopes } = setup();
    const document = deferred<DocumentBinding>();
    dependencies.waitForDocument.mockReturnValue(document.promise);
    const dispatch = service.dispatch(createId("run"), {
      url: "https://child.example/task",
      instruction: "读取页面",
      wait: true,
    });
    await vi.waitFor(() => expect(firstEnvelope(envelopes).phase).toBe("waiting-document"));
    const envelope = firstEnvelope(envelopes);
    envelopes.set(envelope.id, {
      ...envelope,
      createdAt: Date.now() - BACKGROUND_TAB_TASK_PREPARING_TTL_MS - 1,
    });

    await service.expireStaleTasks(Date.now());
    await expect(dispatch).resolves.toMatchObject({ status: "failed" });

    expect(firstEnvelope(envelopes)).toMatchObject({
      status: "failed",
      failureReason: expect.stringContaining("30 分钟"),
      delivery: "finalized",
    });
    expect(dependencies.closeTab).toHaveBeenCalledWith(9);
    expect(dependencies.appendOutcome).toHaveBeenCalledWith(
      expect.any(String),
      expect.stringContaining("30 分钟"),
      expect.any(String),
    );
  });

  it("expires a seven-day run and removes finalized task records after retention", async () => {
    const { service, dependencies, envelopes, child } = setup();
    await service.dispatch(createId("run"), {
      url: "https://child.example/task",
      instruction: "读取页面",
      wait: false,
    });
    const envelope = firstEnvelope(envelopes);
    envelopes.set(envelope.id, {
      ...envelope,
      createdAt: Date.now() - BACKGROUND_TAB_TASK_RUNNING_TTL_MS - 1,
    });

    await service.expireStaleTasks(Date.now());

    expect(firstEnvelope(envelopes)).toMatchObject({
      status: "failed",
      failureReason: expect.stringContaining("7 天"),
      delivery: "finalized",
    });
    expect(dependencies.stopRun).toHaveBeenCalledWith(child.id);
    expect(dependencies.closeTab).toHaveBeenCalledWith(9);
    expect(dependencies.appendOutcome).toHaveBeenCalledWith(
      expect.any(String),
      expect.stringContaining("7 天"),
      expect.any(String),
    );

    const failed = firstEnvelope(envelopes);
    envelopes.set(failed.id, {
      ...failed,
      createdAt: Date.now() - BACKGROUND_TAB_TASK_RUNNING_TTL_MS - 1,
    });
    await service.expireStaleTasks(Date.now());
    expect(envelopes.has(failed.id)).toBe(false);
    expect(dependencies.deleteEnvelope).toHaveBeenCalledWith(failed.id);
  });

  it("retries expired delivery claims and continues sweeping after one task fails", async () => {
    const { service, dependencies, envelopes } = setup();
    await service.dispatch(createId("run"), {
      url: "https://first.example/task",
      instruction: "处理第一项",
      wait: false,
    });
    await service.dispatch(createId("run"), {
      url: "https://second.example/task",
      instruction: "处理第二项",
      wait: false,
    });
    const [first, second] = [...envelopes.values()];
    if (!first || !second) throw new Error("expected two background task envelopes");
    for (const envelope of [first, second]) {
      envelopes.set(envelope.id, {
        ...envelope,
        status: "failed",
        phase: "terminal",
        delivery: "claimed",
        deliveryClaim: { owner: "dead-worker", claimedAt: 0, expiresAt: 0 },
      });
    }
    dependencies.appendOutcome.mockImplementation(async (_runId, message) => {
      if (message.includes("first.example")) throw new Error("source conversation is unavailable");
    });

    await expect(service.expireStaleTasks()).rejects.toThrow("source conversation is unavailable");

    expect(dependencies.appendOutcome).toHaveBeenCalledTimes(2);
    expect(envelopes.get(first.id)?.delivery).toBe("claimed");
    expect(envelopes.get(second.id)?.delivery).toBe("finalized");
    expect(dependencies.scheduleExpiryAlarm).toHaveBeenCalled();
  });

  it("does not let a late preparation write replace an expired terminal record", async () => {
    const database = new DuoFlowDatabase(`background-tab-task-expiry-${crypto.randomUUID()}`);
    const persistence = createBackgroundTabTaskPersistence(database);
    const envelope: BackgroundTabTaskEnvelope = {
      id: "background-tab-task:late-write",
      sourceRunId: createId("run"),
      outcomeMessageId: createId("message"),
      url: "https://child.example/task",
      closeOnDone: true,
      instruction: "读取页面",
      status: "preparing",
      phase: "opening",
      delivery: "pending",
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    try {
      await persistence.saveEnvelope(envelope);
      await persistence.expireEnvelope(envelope.id, "已过期", Date.now());
      await expect(
        persistence.saveEnvelope({ ...envelope, phase: "waiting-document" }),
      ).rejects.toMatchObject({ name: "AbortError" });
      await expect(persistence.getEnvelope(envelope.id)).resolves.toMatchObject({
        status: "failed",
        failureReason: "已过期",
      });
    } finally {
      database.close();
    }
  });

  it("projects a registered document binding to the canonical child PageTarget", async () => {
    const { service, dependencies } = setup();
    dependencies.waitForDocument.mockResolvedValue({
      tabId: 9,
      frameId: 0,
      documentId: "child-document",
      url: "https://child.example/task",
      navigationEpoch: 2,
      registeredAt: 123,
    });

    await service.dispatch(createId("run"), {
      url: "https://child.example/task",
      instruction: "完成签到",
      wait: false,
    });

    expect(dependencies.createChildDraft).toHaveBeenCalledWith(
      {
        tabId: 9,
        frameId: 0,
        documentId: "child-document",
        url: "https://child.example/task",
        navigationEpoch: 2,
      },
      expect.any(AbortSignal),
    );
  });

  it("settles a preparation failure before returning the tool error", async () => {
    const { service, dependencies, envelopes } = setup();
    dependencies.createChildDraft.mockRejectedValue(new Error("draft creation failed"));

    await expect(
      service.dispatch(createId("run"), {
        url: "https://child.example/task",
        instruction: "完成签到",
        wait: false,
      }),
    ).rejects.toThrow("draft creation failed");

    expect(firstEnvelope(envelopes)).toMatchObject({
      status: "failed",
      phase: "terminal",
      delivery: "finalized",
    });
  });

  it("closes a failed task tab even when a legacy envelope opted to keep it", async () => {
    const { service, dependencies, envelopes, fail } = setup();
    await service.dispatch(createId("run"), {
      url: "https://child.example/task",
      instruction: "完成签到",
      wait: false,
    });
    const envelope = firstEnvelope(envelopes);
    envelopes.set(envelope.id, { ...envelope, closeOnDone: false });

    fail();
    await vi.waitFor(() => expect(dependencies.appendOutcome).toHaveBeenCalled());

    expect(dependencies.closeTab).toHaveBeenCalledWith(9);
    expect(dependencies.deleteChildConversation).toHaveBeenCalledWith(
      firstEnvelope(envelopes).childRunId,
    );
    expect(dependencies.appendOutcome).toHaveBeenCalledWith(
      expect.any(String),
      expect.stringContaining("后台任务失败 · `child.example`：任务已终止"),
      expect.stringMatching(/^message_/),
    );
  });

  it("closes a terminal tab if its outcome cannot be persisted yet", async () => {
    const { service, dependencies, envelopes, fail } = setup();
    await service.dispatch(createId("run"), {
      url: "https://child.example/task",
      instruction: "完成签到",
      wait: false,
    });
    dependencies.appendOutcome.mockRejectedValueOnce(new Error("temporary delivery failure"));

    fail();

    await vi.waitFor(() => expect(dependencies.closeTab).toHaveBeenCalledWith(9));
    expect(firstEnvelope(envelopes)).toMatchObject({ status: "failed", delivery: "claimed" });
  });

  it("waits for the child workflow to release its run before deleting its transcript", async () => {
    const { service, dependencies, complete } = setup();
    const order: string[] = [];
    await service.dispatch(createId("run"), {
      url: "https://child.example/task",
      instruction: "完成签到",
      wait: false,
    });
    dependencies.closeTab.mockImplementationOnce(async () => {
      order.push("close-tab");
    });
    dependencies.appendOutcome.mockImplementationOnce(async () => {
      order.push("append-outcome");
    });
    dependencies.waitForRunIdle.mockImplementationOnce(async () => {
      order.push("wait-for-run-idle");
    });
    dependencies.deleteChildConversation.mockImplementationOnce(async () => {
      order.push("delete-child-conversation");
    });
    dependencies.finalizeDelivery.mockImplementationOnce(async () => {
      order.push("finalize-delivery");
      return true;
    });

    complete();

    await vi.waitFor(() => expect(dependencies.finalizeDelivery).toHaveBeenCalled());
    expect(order).toEqual([
      "close-tab",
      "append-outcome",
      "wait-for-run-idle",
      "delete-child-conversation",
      "finalize-delivery",
    ]);
  });

  it("restores an active background task after service-worker restart", async () => {
    const first = setup();
    const sourceRunId = createId("run");
    await first.service.dispatch(sourceRunId, {
      url: "https://child.example/task",
      instruction: "完成签到",
      wait: false,
    });
    const envelope = firstEnvelope(first.envelopes);
    expect(envelope).toMatchObject({ sourceRunId, childRunId: first.child.id, status: "active" });

    const restored = setup();
    restored.envelopes.set(envelope.id, envelope);
    restored.child.id = childRunId(envelope);
    restored.dependencies.getRun.mockResolvedValue(restored.child);

    await restored.service.restore();
    restored.complete();

    await vi.waitFor(() => expect(restored.dependencies.appendOutcome).toHaveBeenCalledTimes(1));
    expect(restored.dependencies.closeTab).toHaveBeenCalledWith(envelope.tabId);
  });

  it("delivers a persisted terminal outcome after a service-worker restart", async () => {
    const first = setup();
    await first.service.dispatch(createId("run"), {
      url: "https://child.example/task",
      instruction: "完成签到",
      wait: false,
    });
    const envelope = firstEnvelope(first.envelopes);
    first.envelopes.set(envelope.id, { ...envelope, status: "completed", delivery: "pending" });

    const restored = setup();
    restored.envelopes.set(envelope.id, { ...envelope, status: "completed", delivery: "pending" });

    await restored.service.restore();

    await vi.waitFor(() => expect(restored.dependencies.appendOutcome).toHaveBeenCalledTimes(1));
    expect(restored.dependencies.appendOutcome).toHaveBeenCalledWith(
      envelope.sourceRunId,
      expect.stringContaining("后台任务完成 · `child.example`"),
      envelope.outcomeMessageId,
    );
  });

  it("reclaims an interrupted delivery after a service-worker restart", async () => {
    const first = setup();
    await first.service.dispatch(createId("run"), {
      url: "https://child.example/task",
      instruction: "完成签到",
      wait: false,
    });
    const envelope = firstEnvelope(first.envelopes);
    first.envelopes.set(envelope.id, {
      ...envelope,
      status: "completed",
      delivery: "claimed",
      deliveryClaim: {
        owner: "worker:interrupted",
        claimedAt: Date.now() - 60_000,
        expiresAt: Date.now() - 30_000,
      },
    });

    const restored = setup();
    const interrupted = first.envelopes.get(envelope.id);
    expect(interrupted).toBeDefined();
    if (!interrupted) throw new Error("interrupted envelope missing");
    restored.envelopes.set(envelope.id, interrupted);
    await restored.service.restore();

    await vi.waitFor(() => expect(restored.dependencies.appendOutcome).toHaveBeenCalledTimes(1));
  });

  it("continues a prepared child draft after a service-worker restart", async () => {
    const first = setup();
    await first.service.dispatch(createId("run"), {
      url: "https://child.example/task",
      instruction: "完成签到",
      wait: false,
    });
    const envelope = firstEnvelope(first.envelopes);
    first.envelopes.set(envelope.id, { ...envelope, status: "preparing" });

    const restored = setup();
    restored.child.id = childRunId(envelope);
    restored.envelopes.set(envelope.id, { ...envelope, status: "preparing" });

    await restored.service.restore();

    await vi.waitFor(() => expect(restored.dependencies.continueChild).toHaveBeenCalledTimes(1));
    expect(restored.dependencies.continueChild).toHaveBeenCalledWith(
      {
        runId: childRunId(envelope),
        prompt: envelope.instruction,
        target: {
          tabId: 9,
          frameId: 0,
          documentId: "child-document",
          url: "https://child.example/task",
          navigationEpoch: 1,
        },
      },
      expect.any(AbortSignal),
    );
  });

  it("settles a manually closed task once even when Chrome delivers duplicate removal events", async () => {
    const { service, dependencies, envelopes } = setup();
    await service.dispatch(createId("run"), {
      url: "https://child.example/task",
      instruction: "完成签到",
      wait: false,
    });

    await Promise.all([service.handleTabClosed(9), service.handleTabClosed(9)]);

    await vi.waitFor(() => expect(dependencies.appendOutcome).toHaveBeenCalledTimes(1));
    expect(dependencies.stopRun).toHaveBeenCalledWith(firstEnvelope(envelopes).childRunId);
    expect(dependencies.deleteChildConversation).toHaveBeenCalledWith(
      firstEnvelope(envelopes).childRunId,
    );
    expect(dependencies.appendOutcome).toHaveBeenCalledWith(
      expect.any(String),
      expect.stringContaining("后台任务中止 · `child.example`"),
      expect.stringMatching(/^message_/),
    );
  });

  it("fails fast and closes the tab when the background document never becomes ready", async () => {
    const { dependencies, envelopes } = setup();
    dependencies.waitForDocument.mockImplementation(
      (_tabId: number, signal: AbortSignal) =>
        new Promise<DocumentBinding>((_resolve, reject) => {
          signal.addEventListener("abort", () =>
            reject(new DOMException("Document wait aborted", "AbortError")),
          );
        }),
    );
    const service = new BackgroundTabTaskService(dependencies, Date.now, 50);

    await expect(
      service.dispatch(createId("run"), {
        url: "https://unreachable.example/search",
        instruction: "搜索哈基米",
        wait: true,
      }),
    ).rejects.toThrow("未就绪");

    expect(dependencies.closeTab).toHaveBeenCalledWith(9);
    expect(firstEnvelope(envelopes).status).toBe("failed");
    expect(dependencies.appendOutcome).toHaveBeenCalledWith(
      expect.any(String),
      expect.stringContaining("未就绪"),
      expect.stringMatching(/^message_/),
    );
  });

  it("skips duplicate outcome injection and forwards child activity while wait:true finishes in time", async () => {
    const { service, dependencies, complete, child } = setup();
    const reportProgress = vi.fn();
    (
      dependencies as typeof dependencies & {
        reportProgress?: typeof reportProgress;
      }
    ).reportProgress = reportProgress;
    const sourceRunId = createId("run");

    const waiting = service.dispatch(sourceRunId, {
      url: "https://child.example/search",
      instruction: "搜索哈基米",
      wait: true,
    });
    await vi.waitFor(() => expect(dependencies.subscribe).toHaveBeenCalledOnce());
    const listener = dependencies.subscribe.mock.calls[0]?.[0];
    listener?.({
      ...child,
      status: "running",
      activity: { phase: "tool", detail: "click_element", startedAt: Date.now() },
    });

    complete();
    await expect(waiting).resolves.toMatchObject({
      status: "completed",
      runId: child.id,
      result: "任务结果",
    });

    expect(dependencies.appendOutcome).not.toHaveBeenCalled();
    expect(dependencies.closeTab).toHaveBeenCalledWith(9);
    expect(reportProgress).toHaveBeenCalledWith(
      sourceRunId,
      "open_tab · child.example · click_element",
    );
  });

  it("skips duplicate outcome injection when wait:true child fails in time", async () => {
    const { service, dependencies, fail, child } = setup();
    const sourceRunId = createId("run");

    const waiting = service.dispatch(sourceRunId, {
      url: "https://child.example/search",
      instruction: "搜索哈基米",
      wait: true,
    });
    await vi.waitFor(() => expect(dependencies.subscribe).toHaveBeenCalledOnce());

    fail();
    await expect(waiting).resolves.toMatchObject({
      status: "failed",
      runId: child.id,
    });

    expect(dependencies.appendOutcome).not.toHaveBeenCalled();
    expect(dependencies.closeTab).toHaveBeenCalledWith(9);
  });

  it("lists active tasks and supports quiet cascade-cancel on parent terminal and cancelById", async () => {
    const { service, dependencies, child } = setup();
    const sourceRunId = createId("run");

    await service.dispatch(sourceRunId, {
      url: "https://studio.example.com/editor",
      instruction: "检查电路",
      wait: false,
    });

    dependencies.getRun.mockResolvedValueOnce({
      ...child,
      status: "paused",
      activity: { phase: "approval", detail: "", startedAt: 1 },
    });
    const active = await service.listActive();
    expect(active[0]?.state).toBe("approval");
    expect(active).toHaveLength(1);
    expect(active[0]).toMatchObject({
      sourceRunId,
      childRunId: child.id,
      tabId: 9,
      host: "studio.example.com",
      status: "active",
    });

    await service.cancel(sourceRunId, { appendOutcome: false });
    expect(dependencies.stopRun).toHaveBeenCalledWith(child.id);
    expect(dependencies.closeTab).toHaveBeenCalledWith(9);
    expect(dependencies.appendOutcome).not.toHaveBeenCalled();
    expect(await service.listActive()).toEqual([]);

    // Also verify cancelById for explicit UI stop button.
    const second = setup();
    const secondSource = createId("run");
    await second.service.dispatch(secondSource, {
      url: "https://example.org/work",
      instruction: "执行任务",
      wait: false,
    });
    const [listed] = await second.service.listActive();
    expect(listed).toBeDefined();
    await expect(second.service.cancelById(listed!.id, { appendOutcome: false })).resolves.toBe(
      true,
    );
    expect(second.dependencies.stopRun).toHaveBeenCalledWith(second.child.id);
    expect(second.dependencies.closeTab).toHaveBeenCalledWith(9);
    expect(second.dependencies.appendOutcome).not.toHaveBeenCalled();
    expect(await second.service.listActive()).toEqual([]);
  });
});
