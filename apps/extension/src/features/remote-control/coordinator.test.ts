import "fake-indexeddb/auto";

import {
  AgentRunSchema,
  createId,
  RemoteEventRequestSchema,
  type RemoteTask,
  RemoteTaskSchema,
  SettingsSnapshotSchema,
} from "@duoflow/contracts";
import { describe, expect, it, vi } from "vitest";
import type { StoredRemoteTask } from "../../platform/storage/database";
import { DuoFlowDatabase } from "../../platform/storage/database";
import {
  ConversationRepository,
  RemoteControlTaskRepository,
} from "../../platform/storage/repositories";
import { remoteControlConnectionFingerprint } from "../../platform/storage/settings";
import { RuntimeEventBus } from "../runtime/event-bus";
import { DocumentRegistry } from "../supervisor/document-registry";
import type { RemoteControlClient } from "./client";
import { RemoteControlCoordinator } from "./coordinator";

describe("RemoteControlCoordinator", () => {
  it.each([
    ["expired", undefined, "Remote navigation permit expired"],
    ["ASCII", "a".repeat(100_000), "a".repeat(65_536)],
    ["Chinese", "汉".repeat(100_000), "汉".repeat(21_845)],
    ["emoji boundary", `a${"😀".repeat(100_000)}`, `a${"😀".repeat(16_383)}`],
  ])(
    "resumes a navigation permit and delivers a contract-valid failure: %s",
    async (_label, reason, expected) => {
      const database = new DuoFlowDatabase(`remote-navigation-${crypto.randomUUID()}`);
      const server = {
        url: "https://server.example",
        authMode: "token" as const,
        username: "",
        password: "",
        token: "token",
      };
      const clientId = "extension-id:client-1";
      const runId = createId("run");
      const conversationId = createId("conversation");
      const run = AgentRunSchema.parse({
        id: runId,
        sessionId: createId("session"),
        conversationId,
        mode: "guarded",
        status: "running",
        target: {
          tabId: 7,
          frameId: 0,
          documentId: "document-old",
          url: "https://example.com/start",
        },
        revision: 1,
        eventSequence: 1,
        createdAt: 1,
        updatedAt: 1,
      });
      await database.runs.put(run);
      const task = RemoteTaskSchema.parse({
        v: 1,
        taskId: "navigation-task",
        idempotencyKey: "navigation-key",
        action: "agent.run",
        target: {
          clientId,
          tabId: "7",
          host: "example.com",
          conversation: { mode: "id", id: conversationId },
        },
        input: { text: "open next page", url: "" },
        resolvedClientId: clientId,
        resolvedTabId: "7",
        resolvedConvId: conversationId,
        status: "running",
        blockedReason: "",
        claim: null,
        execution: {
          id: "execution-1",
          phase: "running",
          origin: "https://example.com",
          navigation: null,
          clientId,
          tabId: "7",
          convId: conversationId,
          acceptedAt: 1,
          lastEventAt: 2,
          lastSequence: 1,
          lastEventHash: "event-hash",
        },
        result: "",
        error: "",
        createdAt: 1,
        updatedAt: 2,
        expiresAt: Date.now() + 60_000,
        finishedAt: null,
        claimToken: "claim-1",
        executionToken: "execution-token",
      });
      const repository = new RemoteControlTaskRepository(database);
      await repository.prepare(
        { ...task, status: "claimed", executionToken: undefined },
        runId,
        false,
      );
      await repository.receive(task);
      await repository.claimExecution(task.taskId);
      const documents = new DocumentRegistry();
      const binding = documents.registerNew({
        tabId: 7,
        frameId: 0,
        documentId: "document-next",
        chromeDocumentId: "chrome-document-next",
        url: "https://next.example/path",
        registeredAt: 20,
      });
      const prepareNavigation = vi.fn(async (input: RemoteTask, url: string) =>
        RemoteTaskSchema.parse({
          ...input,
          execution: {
            ...input.execution,
            navigation: { url, expiresAt: Date.now() + 120_000 },
          },
        }),
      );
      const resumeExecution = vi.fn(async (input: RemoteTask) =>
        RemoteTaskSchema.parse({
          ...input,
          execution: { ...input.execution, navigation: null },
        }),
      );
      const stopRun = vi.fn(async () => undefined);
      const report = vi.fn<RemoteControlClient["report"]>(
        async (_taskId, executionToken, type, payload, sequence) => {
          const event = RemoteEventRequestSchema.parse({
            executionToken,
            type,
            ...payload,
            sequence,
          });
          expect(new TextEncoder().encode(event.error).byteLength).toBeLessThanOrEqual(64 * 1024);
          return 1;
        },
      );
      const coordinator = new RemoteControlCoordinator({
        database,
        documents,
        extensionId: "extension-id",
        clientIdStorage: {
          get: async (key) => ({ [key]: clientId }),
          set: async () => undefined,
        },
        loadSettings: async () =>
          SettingsSnapshotSchema.parse({
            providers: { profiles: [] },
            permissions: {
              remoteControl: {
                enabled: true,
                acknowledgedAt: 1,
                connectionFingerprint: await remoteControlConnectionFingerprint(server),
              },
            },
            services: { server },
          }),
        remoteTasks: repository,
        runtimeEvents: new RuntimeEventBus(database),
        supervisor: Promise.resolve({
          getRun: async (id) => (id === runId ? run : undefined),
          transition: async () => undefined as never,
          subscribeSnapshots: () => () => undefined,
        }),
        loadWorkflow: async () => ({ stop: stopRun }) as never,
        tabs: {
          create: async () => ({ id: 7 }),
          remove: async () => undefined,
          get: async () => ({ title: "Next page" }),
          queryActive: async () => [],
        },
        createConversationRepository: (source) => new ConversationRepository(source),
        createClient: () => ({
          start: async () => undefined,
          stop: () => undefined,
          report,
          release: () => undefined,
          recoverAcceptance: async () => task,
          heartbeat: async () => undefined,
          pull: async () => undefined,
          prepareNavigation,
          resumeExecution,
        }),
      });

      await coordinator.prepareNavigation(runId, "https://next.example/path");
      await expect(database.remoteTasks.get(task.taskId)).resolves.toMatchObject({
        navigationIntent: { kind: "navigate", url: "https://next.example/path" },
        task: { execution: { navigation: { url: "https://next.example/path" } } },
      });
      await expect(coordinator.resumeNavigation(runId, binding)).resolves.toBe(true);
      expect(prepareNavigation).toHaveBeenCalledWith(task, "https://next.example/path");
      expect(resumeExecution).toHaveBeenCalledWith(
        expect.objectContaining({
          execution: expect.objectContaining({
            navigation: { url: "https://next.example/path", expiresAt: expect.any(Number) },
          }),
        }),
        expect.objectContaining({ documentId: "chrome-document-next" }),
      );
      await expect(database.remoteTasks.get(task.taskId)).resolves.toMatchObject({
        navigationIntent: undefined,
        task: { execution: { navigation: null } },
      });

      await coordinator.prepareNavigation(runId);
      await expect(database.remoteTasks.get(task.taskId)).resolves.toMatchObject({
        navigationIntent: { kind: "history-back" },
      });
      await expect(coordinator.resumeNavigation(runId, binding)).resolves.toBe(true);
      expect(prepareNavigation).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({ execution: expect.objectContaining({ navigation: null }) }),
        "https://next.example/path",
      );
      expect(resumeExecution).toHaveBeenCalledTimes(2);

      await coordinator.prepareNavigation(runId, "https://next.example/path");
      if (reason === undefined)
        await repository.setNavigationIntent(task.taskId, {
          kind: "navigate",
          url: "https://next.example/path",
          expiresAt: Date.now() - 1,
        });
      else resumeExecution.mockRejectedValueOnce(new Error(reason));
      await expect(coordinator.resumeNavigation(runId, binding)).resolves.toBe(false);
      expect(report).toHaveBeenCalledWith(
        task.taskId,
        task.executionToken,
        "failed",
        expect.objectContaining({ error: expected }),
        2,
      );
      expect(stopRun).toHaveBeenCalledWith(runId, {
        kind: "programmatic",
        code: "REMOTE_RESUME_REJECTED",
      });
      // A rejected event would leave this record for the alarm to retry forever.
      await expect(database.remoteOutbox.count()).resolves.toBe(0);
      database.close();
    },
  );

  it("contains a Supervisor startup rejection from its background subscription", async () => {
    const database = new DuoFlowDatabase(`remote-startup-${crypto.randomUUID()}`);
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    try {
      const coordinator = new RemoteControlCoordinator({
        database,
        documents: new DocumentRegistry(),
        extensionId: "extension-id",
        clientIdStorage: { get: async () => ({}), set: async () => undefined },
        loadSettings: async () => SettingsSnapshotSchema.parse({ providers: { profiles: [] } }),
        remoteTasks: new RemoteControlTaskRepository(database),
        runtimeEvents: new RuntimeEventBus(database),
        supervisor: Promise.reject(new Error("database startup failed")),
        loadWorkflow: async () => {
          throw new Error("workflow should not be used by this test");
        },
        tabs: {
          create: async () => ({ id: 7 }),
          remove: async () => undefined,
          get: async () => ({ title: "Example" }),
          queryActive: async () => [],
        },
        createConversationRepository: (source) => new ConversationRepository(source),
      });

      coordinator.start();
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off("unhandledRejection", unhandled);
      database.close();
    }
  });

  it("applies the same HTTP(S) policy to openTarget as to navigation", async () => {
    const database = new DuoFlowDatabase(`remote-open-policy-${crypto.randomUUID()}`);
    const created: string[] = [];
    const server = {
      url: "https://server.example",
      authMode: "token" as const,
      username: "",
      password: "",
      token: "token",
    };
    const coordinator = new RemoteControlCoordinator({
      database,
      documents: new DocumentRegistry(),
      extensionId: "extension-id",
      clientIdStorage: { get: async () => ({}), set: async () => undefined },
      loadSettings: async () =>
        SettingsSnapshotSchema.parse({
          providers: { profiles: [] },
          permissions: {
            remoteControl: {
              enabled: true,
              acknowledgedAt: 1,
              connectionFingerprint: await remoteControlConnectionFingerprint(server),
            },
          },
          services: { server },
        }),
      remoteTasks: new RemoteControlTaskRepository(database),
      runtimeEvents: new RuntimeEventBus(database),
      supervisor: Promise.resolve({
        getRun: async () => undefined,
        transition: async () => undefined as never,
        subscribeSnapshots: () => () => undefined,
      }),
      loadWorkflow: async () => ({}) as never,
      tabs: {
        create: async (properties) => {
          created.push(properties.url);
          return { id: 7 };
        },
        remove: async () => undefined,
        get: async () => ({ title: "Example" }),
        queryActive: async () => [],
      },
      createConversationRepository: (source) => new ConversationRepository(source),
      createClient: (clientOptions) => {
        // 直接拿 openTarget 验证协议策略：导航授权与建标签页共用同一道检查。
        openTarget = clientOptions.openTarget;
        return {
          start: async () => undefined,
          stop: () => undefined,
          report: async () => 1,
          release: () => undefined,
          recoverAcceptance: async () => {
            throw new Error("not used");
          },
          heartbeat: async () => undefined,
          pull: async () => undefined,
        };
      },
    });
    let openTarget:
      | ((task: RemoteTask, endpoint: never, claimToken: string) => Promise<void>)
      | undefined;
    await coordinator.pull();

    const openTask = RemoteTaskSchema.parse({
      v: 1,
      taskId: "open-policy",
      idempotencyKey: "open-policy-key",
      action: "tab.open_run",
      target: { clientId: "extension-id:c1", tabId: "", host: "", conversation: { mode: "new" } },
      input: { text: "run", url: "file:///etc/passwd" },
      resolvedClientId: "extension-id:c1",
      resolvedTabId: "",
      resolvedConvId: "",
      status: "opening",
      blockedReason: "",
      claim: null,
      execution: null,
      result: "",
      error: "",
      createdAt: 1,
      updatedAt: 1,
      expiresAt: Date.now() + 60_000,
      finishedAt: null,
    });
    if (!openTarget) throw new Error("openTarget was not wired");
    await expect(openTarget(openTask, {} as never, "claim")).rejects.toThrow(
      "Remote navigation only supports HTTP(S) URLs",
    );
    // 带凭据的 URL 同样拒绝。
    await expect(
      openTarget(
        RemoteTaskSchema.parse({
          ...openTask,
          input: { text: "run", url: "https://user:pass@example.test/path" },
        }),
        {} as never,
        "claim",
      ),
    ).rejects.toThrow("embedded credentials");
    expect(created).toEqual([]);
    database.close();
  });

  it("starts only for the authorized Server fingerprint and stops after revocation", async () => {
    const database = new DuoFlowDatabase(`remote-coordinator-${crypto.randomUUID()}`);
    const server = {
      url: "https://server.example",
      authMode: "token" as const,
      username: "",
      password: "",
      token: "token",
    };
    let snapshot = SettingsSnapshotSchema.parse({
      providers: { profiles: [] },
      permissions: {
        remoteControl: {
          enabled: true,
          acknowledgedAt: 1,
          connectionFingerprint: await remoteControlConnectionFingerprint(server),
        },
      },
      services: { server },
    });
    const startup: string[] = [];
    const recoverDocuments = vi.fn(async () => {
      startup.push("documents");
    });
    const start = vi.fn(async (beforePull?: () => Promise<void>) => {
      startup.push("transport");
      await beforePull?.();
    });
    const stop = vi.fn();
    const coordinator = new RemoteControlCoordinator({
      database,
      documents: new DocumentRegistry(),
      recoverDocuments,
      extensionId: "extension-id",
      clientIdStorage: {
        get: async () => ({}),
        set: async () => undefined,
      },
      loadSettings: async () => snapshot,
      remoteTasks: new RemoteControlTaskRepository(database),
      runtimeEvents: new RuntimeEventBus(database),
      supervisor: Promise.resolve({
        getRun: async () => undefined,
        transition: async () => undefined as never,
        subscribeSnapshots: () => () => undefined,
      }),
      loadWorkflow: async () => {
        throw new Error("workflow should not be used by this test");
      },
      tabs: {
        create: async () => ({ id: 7 }),
        remove: async () => undefined,
        get: async () => ({ title: "Example" }),
        queryActive: async () => [],
      },
      createConversationRepository: (source) => new ConversationRepository(source),
      createClient: () => ({
        start,
        stop,
        report: async () => 1,
        release: () => undefined,
        recoverAcceptance: async () => {
          throw new Error("recovery should not be used by this test");
        },
        heartbeat: async () => undefined,
        pull: async () => undefined,
      }),
    });

    const starting = Promise.withResolvers<void>();
    const gate = Promise.withResolvers<void>();
    start.mockImplementationOnce(async (beforePull) => {
      startup.push("transport");
      await beforePull?.();
      starting.resolve();
      await gate.promise;
    });
    const first = coordinator.reconcile();
    await starting.promise;
    // A settings event while recovering must not close the same authorized transport.
    await coordinator.reconcile();
    gate.resolve();
    await first;
    expect(stop).not.toHaveBeenCalled();
    expect(start).toHaveBeenCalledOnce();
    expect(startup.slice(0, 2)).toEqual(["documents", "transport"]);
    expect(coordinator.isStarted()).toBe(true);

    snapshot = SettingsSnapshotSchema.parse({
      ...snapshot,
      permissions: {
        ...snapshot.permissions,
        remoteControl: { ...snapshot.permissions.remoteControl, enabled: false },
      },
    });
    await coordinator.reconcile();

    expect(stop).toHaveBeenCalledOnce();
    expect(coordinator.isStarted()).toBe(false);
    database.close();
  });

  it("retries a transient acceptance recovery failure on the next endpoint pull", async () => {
    const database = new DuoFlowDatabase(`remote-recovery-${crypto.randomUUID()}`);
    const server = {
      url: "https://server.example",
      authMode: "token" as const,
      username: "",
      password: "",
      token: "token",
    };
    const snapshot = SettingsSnapshotSchema.parse({
      providers: { profiles: [] },
      permissions: {
        remoteControl: {
          enabled: true,
          acknowledgedAt: 1,
          connectionFingerprint: await remoteControlConnectionFingerprint(server),
        },
      },
      services: { server },
    });
    const task: RemoteTask = {
      v: 1,
      taskId: "recover-me",
      idempotencyKey: "recover-key",
      action: "tab.open_run",
      target: {
        clientId: "client",
        tabId: "7",
        host: "example.com",
        conversation: { mode: "new", id: "" },
      },
      input: { text: "检查页面", url: "https://example.com" },
      resolvedClientId: "client",
      resolvedTabId: "7",
      resolvedConvId: "conversation-00000000-0000-4000-8000-000000000000",
      status: "running",
      blockedReason: "",
      claim: null,
      execution: {
        clientId: "client",
        tabId: "7",
        convId: "conversation-00000000-0000-4000-8000-000000000000",
        acceptedAt: 1,
        lastEventAt: 1,
        lastSequence: 1,
        lastEventHash: "hash",
      },
      result: "",
      error: "",
      createdAt: 1,
      updatedAt: 1,
      expiresAt: 60_000,
      finishedAt: null,
      claimToken: "claim-token",
      executionToken: "execution-token",
    };
    const stored: StoredRemoteTask = {
      id: task.taskId,
      task,
      tabId: 7,
      runId: createId("run"),
      runOwnership: "conversation",
      createdTab: true,
      executionStatus: "executing",
      receivedAt: 1,
      updatedAt: 1,
    };
    const recoverAcceptance = vi
      .fn<(task: RemoteTask) => Promise<RemoteTask>>()
      .mockRejectedValueOnce(new Error("temporary accept failure"))
      .mockResolvedValue(task);
    const coordinator = new RemoteControlCoordinator({
      database,
      documents: new DocumentRegistry(),
      extensionId: "extension-id",
      clientIdStorage: { get: async () => ({}), set: async () => undefined },
      loadSettings: async () => snapshot,
      remoteTasks: {
        receive: async () => task,
        receiveClaim: async () => undefined,
        savePreparedTab: async () => undefined,
        prepare: async () => undefined,
        discardPrepared: async () => undefined,
        setNavigationIntent: async () => undefined,
        claimExecution: async () => false,
        listRecoverable: async () => [stored],
        refreshAcceptance: async () => undefined,
        allocateSequence: async (_taskId, observedSequence) => observedSequence + 1,
        recordTerminal: async () => undefined,
        acknowledgeTerminal: async () => undefined,
      },
      runtimeEvents: { emit: async () => ({}) as never },
      supervisor: Promise.resolve({
        getRun: async () => undefined,
        transition: async () => undefined as never,
        subscribeSnapshots: () => () => undefined,
      }),
      loadWorkflow: async () => {
        throw new Error("workflow should not be used by this test");
      },
      tabs: {
        create: async () => ({ id: 7 }),
        remove: async () => undefined,
        get: async () => ({ title: "Example" }),
        queryActive: async () => [],
      },
      createConversationRepository: (source) => new ConversationRepository(source),
      createClient: () => ({
        start: async (beforePull) => beforePull?.(),
        stop: () => undefined,
        report: async () => 1,
        release: () => undefined,
        recoverAcceptance,
        heartbeat: async () => undefined,
        pull: async () => undefined,
      }),
    });

    await coordinator.reconcile();
    await coordinator.pull();

    expect(recoverAcceptance).toHaveBeenCalledTimes(2);
    database.close();
  });

  it("contains a recovered background execution rejection for the next recovery alarm", async () => {
    const database = new DuoFlowDatabase(`remote-resume-${crypto.randomUUID()}`);
    const server = {
      url: "https://server.example",
      authMode: "token" as const,
      username: "",
      password: "",
      token: "token",
    };
    const snapshot = SettingsSnapshotSchema.parse({
      providers: { profiles: [] },
      permissions: {
        remoteControl: {
          enabled: true,
          acknowledgedAt: 1,
          connectionFingerprint: await remoteControlConnectionFingerprint(server),
        },
      },
      services: { server },
    });
    const runId = createId("run");
    const conversationId = createId("conversation");
    const task: RemoteTask = {
      v: 1,
      taskId: "resume-failure",
      idempotencyKey: "resume-failure-key",
      action: "agent.run",
      target: {
        clientId: "client",
        tabId: "7",
        host: "example.com",
        conversation: { mode: "id", id: conversationId },
      },
      input: { text: "继续", url: "" },
      resolvedClientId: "client",
      resolvedTabId: "7",
      resolvedConvId: conversationId,
      status: "running",
      blockedReason: "",
      claim: null,
      execution: {
        clientId: "client",
        tabId: "7",
        convId: conversationId,
        acceptedAt: 1,
        lastEventAt: 1,
        lastSequence: 1,
        lastEventHash: "hash",
      },
      result: "",
      error: "",
      createdAt: 1,
      updatedAt: 1,
      expiresAt: 60_000,
      finishedAt: null,
      claimToken: "claim-token",
      executionToken: "execution-token",
    };
    const stored: StoredRemoteTask = {
      id: task.taskId,
      task,
      tabId: 7,
      runId,
      runOwnership: "none",
      createdTab: false,
      executionStatus: "received",
      receivedAt: 1,
      updatedAt: 1,
    };
    const run = AgentRunSchema.parse({
      id: runId,
      sessionId: createId("session"),
      conversationId,
      mode: "guarded",
      status: "created",
      target: {
        tabId: 7,
        frameId: 0,
        documentId: "document-1",
        url: "https://example.com",
      },
      revision: 1,
      eventSequence: 1,
      createdAt: 1,
      updatedAt: 1,
    });
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    try {
      const coordinator = new RemoteControlCoordinator({
        database,
        documents: new DocumentRegistry(),
        extensionId: "extension-id",
        clientIdStorage: { get: async () => ({}), set: async () => undefined },
        loadSettings: async () => snapshot,
        remoteTasks: {
          receive: async () => task,
          receiveClaim: async () => undefined,
          savePreparedTab: async () => undefined,
          prepare: async () => undefined,
          discardPrepared: async () => undefined,
          setNavigationIntent: async () => undefined,
          claimExecution: async () => {
            throw new Error("temporary execution persistence failure");
          },
          listRecoverable: async () => [stored],
          refreshAcceptance: async () => undefined,
          allocateSequence: async (_taskId, observedSequence) => observedSequence + 1,
          recordTerminal: async () => undefined,
          acknowledgeTerminal: async () => undefined,
        },
        runtimeEvents: { emit: async () => ({}) as never },
        supervisor: Promise.resolve({
          getRun: async () => run,
          transition: async () => undefined as never,
          subscribeSnapshots: () => () => undefined,
        }),
        loadWorkflow: async () => {
          throw new Error("workflow should not be used when execution claim fails");
        },
        tabs: {
          create: async () => ({ id: 7 }),
          remove: async () => undefined,
          get: async () => ({ title: "Example" }),
          queryActive: async () => [],
        },
        createConversationRepository: (source) => new ConversationRepository(source),
        createClient: () => ({
          start: async (beforePull) => beforePull?.(),
          stop: () => undefined,
          report: async () => 1,
          release: () => undefined,
          recoverAcceptance: async () => task,
          heartbeat: async () => undefined,
          pull: async () => undefined,
        }),
      });

      await coordinator.reconcile();
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off("unhandledRejection", unhandled);
      database.close();
    }
  });

  it("reports a cancellation for a recovered Run before stopping its resumed execution", async () => {
    const database = new DuoFlowDatabase(`remote-cancel-recovered-${crypto.randomUUID()}`);
    const server = {
      url: "https://server.example",
      authMode: "token" as const,
      username: "",
      password: "",
      token: "token",
    };
    const snapshot = SettingsSnapshotSchema.parse({
      providers: { profiles: [] },
      permissions: {
        remoteControl: {
          enabled: true,
          acknowledgedAt: 1,
          connectionFingerprint: await remoteControlConnectionFingerprint(server),
        },
      },
      services: { server },
    });
    const runId = createId("run");
    const conversationId = createId("conversation");
    const createdRun = AgentRunSchema.parse({
      id: runId,
      sessionId: createId("session"),
      conversationId,
      mode: "guarded",
      status: "created",
      target: { tabId: 7, frameId: 0, documentId: "document-1", url: "https://example.com" },
      revision: 1,
      eventSequence: 1,
      createdAt: 1,
      updatedAt: 1,
    });
    let currentRun = createdRun;
    const abortedRun = AgentRunSchema.parse({ ...createdRun, status: "aborted", revision: 2 });
    const remoteTask = RemoteTaskSchema.parse({
      v: 1,
      taskId: "recovered-cancel-task",
      idempotencyKey: "recovered-cancel-key",
      action: "agent.run",
      target: {
        clientId: "extension-id:client-1",
        tabId: "7",
        host: "example.com",
        conversation: { mode: "id", id: conversationId },
      },
      input: { text: "continue the recovered run", url: "" },
      resolvedClientId: "extension-id:client-1",
      resolvedTabId: "7",
      resolvedConvId: conversationId,
      status: "running",
      blockedReason: "",
      claim: null,
      execution: {
        id: "execution-1",
        phase: "running",
        origin: "https://example.com",
        navigation: null,
        clientId: "extension-id:client-1",
        tabId: "7",
        convId: conversationId,
        acceptedAt: 1,
        lastEventAt: 1,
        lastSequence: 1,
        lastEventHash: "hash",
      },
      result: "",
      error: "",
      createdAt: 1,
      updatedAt: 1,
      expiresAt: Date.now() + 60_000,
      finishedAt: null,
      claimToken: "claim-1",
      executionToken: "execution-1",
    });
    const stored: StoredRemoteTask = {
      id: remoteTask.taskId,
      task: remoteTask,
      tabId: 7,
      runId,
      runOwnership: "none",
      createdTab: false,
      executionStatus: "executing",
      receivedAt: 1,
      updatedAt: 1,
    };
    await database.remoteTasks.put(stored);
    const repository = new RemoteControlTaskRepository(database);
    const documents = new DocumentRegistry();
    documents.registerNew({
      tabId: 7,
      frameId: 0,
      documentId: "document-1",
      url: "https://example.com",
      registeredAt: 1,
    });
    let releaseIdle!: () => void;
    let markWaiting!: () => void;
    const waiting = new Promise<void>((resolve) => {
      markWaiting = resolve;
    });
    const idle = new Promise<void>((resolve) => {
      releaseIdle = resolve;
    });
    let markTerminal!: () => void;
    const terminal = new Promise<void>((resolve) => {
      markTerminal = resolve;
    });
    let firstTerminal: "completed" | "failed" | "cancelled" | undefined;
    let cancelRemote: ((taskId: string) => void) | undefined;
    const coordinator = new RemoteControlCoordinator({
      database,
      documents,
      extensionId: "extension-id",
      clientIdStorage: {
        get: async () => ({ "duoflow.client-id.v1": "extension-id:client-1" }),
        set: async () => undefined,
      },
      loadSettings: async () => snapshot,
      remoteTasks: repository,
      runtimeEvents: { emit: async () => ({}) as never },
      supervisor: Promise.resolve({
        getRun: async () => currentRun,
        transition: async (_id, type) => {
          if (type === "aborted") currentRun = abortedRun;
          return currentRun;
        },
        subscribeSnapshots: () => () => undefined,
      }),
      loadWorkflow: async () =>
        ({
          continueDraftFromRemote: async () => {
            currentRun = AgentRunSchema.parse({ ...createdRun, status: "running", revision: 2 });
            return { run: currentRun };
          },
          waitForIdle: async () => {
            markWaiting();
            await idle;
          },
          stop: async () => {
            currentRun = abortedRun;
            releaseIdle();
            await terminal;
          },
        }) as never,
      tabs: {
        create: async () => ({ id: 7 }),
        remove: async () => undefined,
        get: async () => ({ title: "Example" }),
        queryActive: async () => [],
      },
      createConversationRepository: (source) => new ConversationRepository(source),
      createClient: (clientOptions) => {
        cancelRemote = clientOptions.cancel;
        return {
          start: async (beforePull) => beforePull?.(),
          stop: () => undefined,
          report: async (_taskId, _executionToken, type) => {
            if (firstTerminal === undefined) {
              firstTerminal = type;
              markTerminal();
            }
            return 1;
          },
          release: () => undefined,
          recoverAcceptance: async () => remoteTask,
          heartbeat: async () => undefined,
          pull: async () => undefined,
        };
      },
    });

    try {
      await coordinator.reconcile();
      await waiting;
      if (!cancelRemote) throw new Error("Remote cancellation callback is unavailable");
      cancelRemote(remoteTask.taskId);
      await terminal;

      expect(firstTerminal).toBe("cancelled");
    } finally {
      database.close();
    }
  });

  it("forwards activity, tool, and incremental assistant transcript deltas to transport.emitDelta", async () => {
    const database = new DuoFlowDatabase(`remote-delta-${crypto.randomUUID()}`);
    const server = {
      url: "https://server.example",
      authMode: "token" as const,
      username: "",
      password: "",
      token: "token",
    };
    const clientId = "extension-id:client-1";
    const runId = createId("run");
    const conversationId = createId("conversation");
    const messageId = createId("message");
    const run = AgentRunSchema.parse({
      id: runId,
      sessionId: createId("session"),
      conversationId,
      mode: "guarded",
      status: "running",
      target: {
        tabId: 7,
        frameId: 0,
        documentId: "doc-1",
        url: "https://example.com/",
      },
      revision: 1,
      eventSequence: 1,
      createdAt: 1,
      updatedAt: 1,
    });
    await database.runs.put(run);
    await database.messages.put({
      id: messageId,
      conversationId,
      role: "assistant",
      content: "第一段",
      status: "streaming",
      createdAt: 1,
      updatedAt: 1,
    } as never);

    const task = RemoteTaskSchema.parse({
      v: 1,
      taskId: "delta-task",
      idempotencyKey: "delta-key",
      action: "agent.run",
      target: {
        clientId,
        tabId: "7",
        host: "example.com",
        conversation: { mode: "id", id: conversationId },
      },
      input: { text: "流式输出", url: "" },
      resolvedClientId: clientId,
      resolvedTabId: "7",
      resolvedConvId: conversationId,
      status: "running",
      blockedReason: "",
      claim: null,
      execution: {
        id: "execution-1",
        phase: "running",
        origin: "https://example.com",
        navigation: null,
        clientId,
        tabId: "7",
        convId: conversationId,
        acceptedAt: 1,
        lastEventAt: 2,
        lastSequence: 1,
        lastEventHash: "hash",
      },
      result: "",
      error: "",
      createdAt: 1,
      updatedAt: 2,
      expiresAt: Date.now() + 60_000,
      finishedAt: null,
      claimToken: "claim-1",
      executionToken: "exec-delta-token",
    });
    const repository = new RemoteControlTaskRepository(database);
    await repository.prepare(
      { ...task, status: "claimed", executionToken: undefined },
      runId,
      false,
    );
    await repository.receive(task);
    await repository.claimExecution(task.taskId);

    const emitted: Array<{ taskId: string; token: string; delta: Record<string, unknown> }> = [];
    let snapshotListener: ((r: typeof run, event: Record<string, unknown>) => void) | undefined;
    const documents = new DocumentRegistry();
    documents.registerNew({
      tabId: 7,
      frameId: 0,
      documentId: "doc-1",
      url: "https://example.com/",
      registeredAt: 1,
    });
    const snapshot = SettingsSnapshotSchema.parse({
      providers: { profiles: [] },
      permissions: {
        remoteControl: {
          enabled: true,
          acknowledgedAt: 1,
          clientName: "Chrome Ext",
          connectionFingerprint: await remoteControlConnectionFingerprint(server),
        },
      },
      services: { server },
    });

    const coordinator = new RemoteControlCoordinator({
      database,
      documents,
      extensionId: "extension-id",
      clientIdStorage: {
        get: async (key) => ({ [key]: clientId }),
        set: async () => undefined,
      },
      loadSettings: async () => snapshot,
      remoteTasks: repository,
      runtimeEvents: new RuntimeEventBus(database),
      supervisor: Promise.resolve({
        getRun: async () => run,
        transition: async () => run,
        subscribeSnapshots: (listener) => {
          snapshotListener = listener as never;
          return () => undefined;
        },
      }),
      loadWorkflow: async () => ({ recoverRun: async () => undefined }) as never,
      tabs: {
        create: async () => ({ id: 7 }),
        remove: async () => undefined,
        get: async () => ({ title: "Example" }),
        queryActive: async () => [],
      },
      createConversationRepository: (source) => new ConversationRepository(source),
      createClient: () => ({
        start: async () => undefined,
        stop: () => undefined,
        report: async () => 1,
        release: () => undefined,
        recoverAcceptance: async () => task,
        heartbeat: async () => undefined,
        pull: async () => undefined,
        emitDelta: (taskId, token, delta) => {
          emitted.push({ taskId, token, delta });
        },
      }),
    });

    try {
      coordinator.start();
      await vi.waitFor(() => {
        expect(snapshotListener).toBeDefined();
        expect(coordinator.isStarted()).toBe(true);
      });

      snapshotListener?.(run, {
        id: createId("event"),
        runId,
        sequence: 2,
        type: "activity_changed",
        payload: { phase: "tool", detail: "page_snapshot" },
        createdAt: 2,
      });
      snapshotListener?.(run, {
        id: createId("event"),
        runId,
        sequence: 3,
        type: "transcript_updated",
        payload: { messageId },
        createdAt: 3,
      });
      await vi.waitFor(() => {
        expect(emitted.length).toBe(2);
      });

      await database.messages.update(messageId, { content: "第一段，第二段" });
      snapshotListener?.(run, {
        id: createId("event"),
        runId,
        sequence: 4,
        type: "transcript_updated",
        payload: { messageId },
        createdAt: 4,
      });
      await vi.waitFor(() => {
        expect(emitted.length).toBe(3);
      });

      expect(emitted[0]).toEqual({
        taskId: "delta-task",
        token: "exec-delta-token",
        delta: {
          kind: "tool",
          text: "page_snapshot",
          detail: { phase: "tool", detail: "page_snapshot" },
        },
      });
      expect(emitted[1]).toEqual({
        taskId: "delta-task",
        token: "exec-delta-token",
        delta: { kind: "text", text: "第一段", detail: { messageId } },
      });
      expect(emitted[2]).toEqual({
        taskId: "delta-task",
        token: "exec-delta-token",
        delta: { kind: "text", text: "，第二段", detail: { messageId } },
      });
      const paused = { ...run, status: "paused" as const, revision: 5 };
      snapshotListener?.(paused, { type: "paused" });
      snapshotListener?.({ ...paused, revision: 6 }, { type: "paused" });
      snapshotListener?.({ ...run, revision: 7 }, { type: "running" });
      snapshotListener?.(paused, { type: "paused" });
      expect(emitted.slice(3).map((entry) => entry.delta)).toEqual([
        { kind: "status", detail: { event: "run.state", revision: 5, state: "paused" } },
        { kind: "status", detail: { event: "run.state", revision: 7, state: "working" } },
      ]);
    } finally {
      database.close();
    }
  });

  it("bounds conversations.get RPC response within the WebSocket payload budget", async () => {
    const database = new DuoFlowDatabase(`remote-rpc-bound-${crypto.randomUUID()}`);
    const conversationId = createId("conversation");
    const messages = Array.from({ length: 12 }, (_, idx) => ({
      id: createId("message"),
      conversationId,
      role: idx % 2 === 0 ? "user" : "assistant",
      content: `msg-${idx}-${"x".repeat(30 * 1024)}`,
      status: "complete",
      createdAt: idx + 1,
      updatedAt: idx + 1,
    }));
    const coordinator = new RemoteControlCoordinator({
      database,
      documents: new DocumentRegistry(),
      extensionId: "extension-id",
      clientIdStorage: { get: async () => ({}), set: async () => undefined },
      loadSettings: async () => SettingsSnapshotSchema.parse({ providers: { profiles: [] } }),
      remoteTasks: new RemoteControlTaskRepository(database),
      runtimeEvents: new RuntimeEventBus(database),
      supervisor: Promise.resolve({
        getRun: async () => undefined,
        transition: async () => ({}) as never,
        subscribeSnapshots: () => () => undefined,
      }),
      loadWorkflow: async () => ({}) as never,
      tabs: {
        create: async () => ({ id: 1 }),
        remove: async () => undefined,
        get: async () => ({ title: "" }),
        queryActive: async () => [],
      },
      createConversationRepository: () =>
        ({
          get: async () => ({
            conversation: {
              id: conversationId,
              title: "Large Conv",
              siteOrigin: "https://example.com",
              createdAt: 1,
              updatedAt: 12,
            },
            messages,
          }),
        }) as never,
    });

    try {
      const rpc = (
        coordinator as unknown as {
          handleClientRpc(
            method: "conversations.list" | "conversations.get",
            params: Record<string, unknown>,
          ): Promise<Record<string, unknown>>;
        }
      ).handleClientRpc("conversations.get", { convId: conversationId });
      const result = await rpc;
      const serializedBytes = new TextEncoder().encode(JSON.stringify(result)).byteLength;

      expect(result.truncated).toBe(true);
      expect(result.totalMessages).toBe(12);
      expect(result.hasMore).toBe(true);
      expect(typeof result.nextBeforeIndex).toBe("number");
      expect(Array.isArray(result.messages)).toBe(true);
      expect((result.messages as Array<{ content: string }>).at(-1)?.content).toContain("msg-11-");
      expect(serializedBytes).toBeLessThan(200 * 1024);

      const page2 = await (
        coordinator as unknown as {
          handleClientRpc(
            method: "conversations.get",
            params: Record<string, unknown>,
          ): Promise<Record<string, unknown>>;
        }
      ).handleClientRpc("conversations.get", {
        convId: conversationId,
        beforeIndex: result.nextBeforeIndex,
        limit: 2,
      });
      expect((page2.messages as Array<{ content: string }>).length).toBe(2);
      expect((page2.messages as Array<{ content: string }>).at(-1)?.content).toContain(
        `msg-${(result.nextBeforeIndex as number) - 1}-`,
      );
    } finally {
      database.close();
    }
  });

  it("handles conversations.create, rename, select, and delete RPCs", async () => {
    const database = new DuoFlowDatabase(`remote-rpc-crud-${crypto.randomUUID()}`);
    const documents = new DocumentRegistry();
    documents.register({
      tabId: 42,
      frameId: 0,
      documentId: "doc-42",
      chromeDocumentId: "chrome-doc-42",
      url: "https://example.com/app",
      navigationEpoch: 1,
      registeredAt: 1,
    });
    const createdConvId = createId("conversation");
    const createdRunId = createId("run");
    const calls: string[] = [];

    const workflowMock = {
      createDraft: async (target: { tabId?: number }) => {
        calls.push(`createDraft:${target.tabId}`);
        const conv = {
          id: createdConvId,
          title: "新对话",
          titleSource: "default" as const,
          siteOrigin: "https://example.com",
          messageIds: [],
          revision: 1,
          createdAt: 100,
          updatedAt: 100,
        };
        await database.conversations.put(conv as never);
        return {
          conversation: conv,
          run: {
            id: createdRunId,
            conversationId: createdConvId,
            target,
            status: "created",
            updatedAt: 100,
          },
          messages: [],
        };
      },
      renameConversationById: async (convId: string, title: string, expectedRevision: number) => {
        calls.push(`rename:${convId}:${title}:${expectedRevision}`);
        const existing = await database.conversations.get(convId as never);
        const updated = {
          ...(existing as Record<string, unknown>),
          title,
          titleSource: "manual",
          revision: expectedRevision + 1,
          updatedAt: 200,
        };
        await database.conversations.put(updated as never);
        return updated;
      },
      createConversationDraft: async (convId: string, target: { tabId?: number }) => {
        calls.push(`select:${convId}:${target.tabId}`);
        return { conversation: { id: convId }, run: { id: createId("run") }, messages: [] };
      },
      deleteConversationById: async (convId: string, expectedRevision: number) => {
        calls.push(`delete:${convId}:${expectedRevision}`);
        await database.conversations.delete(convId as never);
      },
    };

    const coordinator = new RemoteControlCoordinator({
      database,
      documents,
      extensionId: "extension-id",
      clientIdStorage: { get: async () => ({}), set: async () => undefined },
      loadSettings: async () => SettingsSnapshotSchema.parse({ providers: { profiles: [] } }),
      remoteTasks: new RemoteControlTaskRepository(database),
      runtimeEvents: new RuntimeEventBus(database),
      supervisor: Promise.resolve({
        getRun: async () => undefined,
        transition: async () => ({}) as never,
        subscribeSnapshots: () => () => undefined,
      }),
      loadWorkflow: async () => workflowMock as never,
      tabs: {
        create: async () => ({ id: 42 }),
        remove: async () => undefined,
        get: async () => ({ title: "Example App" }),
        queryActive: async () => [{ id: 42 }],
      },
      createConversationRepository: () => ({ get: async () => undefined }) as never,
    });

    const invoke = (method: string, params: Record<string, unknown>) =>
      (
        coordinator as unknown as {
          handleClientRpc(
            method: string,
            params: Record<string, unknown>,
          ): Promise<Record<string, unknown>>;
        }
      ).handleClientRpc(method, params);

    try {
      const created = await invoke("conversations.create", { tabId: "42", title: "初始调研" });
      expect(created.tabId).toBe("42");
      expect((created.conversation as { id: string; title: string }).id).toBe(createdConvId);
      expect((created.conversation as { title: string }).title).toBe("初始调研");

      const renamed = await invoke("conversations.rename", {
        convId: createdConvId,
        title: "深度分析",
      });
      expect((renamed.conversation as { title: string }).title).toBe("深度分析");

      const selected = await invoke("conversations.select", {
        convId: createdConvId,
        tabId: "42",
      });
      expect(selected.selected).toBe(true);
      expect(selected.tabId).toBe("42");

      const deleted = await invoke("conversations.delete", { convId: createdConvId });
      expect(deleted).toEqual({ deleted: true, convId: createdConvId });
      expect(await database.conversations.get(createdConvId as never)).toBeUndefined();
      expect(calls).toEqual([
        "createDraft:42",
        `rename:${createdConvId}:初始调研:1`,
        `rename:${createdConvId}:深度分析:2`,
        `select:${createdConvId}:42`,
        `delete:${createdConvId}:3`,
      ]);
    } finally {
      database.close();
    }
  });
});
