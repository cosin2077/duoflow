import "fake-indexeddb/auto";

import {
  AgentRunSchema,
  createId,
  RemoteEndpointSchema,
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

  it("emits incremental thinking deltas, enriched tool deltas, and returns reasoning in conversations.get", async () => {
    const database = new DuoFlowDatabase(`remote-rich-delta-${crypto.randomUUID()}`);
    const server = {
      url: "https://server.example",
      authMode: "token" as const,
      username: "",
      password: "",
      token: "token",
    };
    const clientId = "extension-id:client-rich";
    const runId = createId("run");
    const conversationId = createId("conversation");
    const messageId = createId("message");
    const toolCallId = createId("tool");
    const run = AgentRunSchema.parse({
      id: runId,
      sessionId: createId("session"),
      conversationId,
      mode: "autonomous",
      source: "server-remote",
      fullAccessEnabled: true,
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
    await database.conversations.put({
      id: conversationId,
      title: "Rich Conv",
      currentRunId: runId,
      messageIds: [messageId],
      revision: 1,
      createdAt: 1,
      updatedAt: 1,
    } as never);
    await database.messages.put({
      id: messageId,
      conversationId,
      role: "assistant",
      reasoning: "先分析页面结构",
      content: "",
      status: "streaming",
      createdAt: 1,
      updatedAt: 1,
    } as never);
    await database.toolCalls.put({
      id: toolCallId,
      runId,
      name: "read_page",
      arguments: { url: "https://example.com/docs" },
      capability: { executor: "page", effect: "read", scope: "page", risk: "low" },
      definitionDigest: `sha256:${"a".repeat(64)}`,
      status: "dispatched",
      idempotencyKey: "idem-rich-1",
      artifactIds: [],
      createdAt: 1,
      updatedAt: 1,
    } as never);

    const task = RemoteTaskSchema.parse({
      v: 1,
      taskId: "rich-delta-task",
      idempotencyKey: "rich-delta-key",
      action: "agent.run",
      target: {
        clientId,
        tabId: "7",
        host: "example.com",
        conversation: { mode: "id", id: conversationId },
      },
      input: { text: "分析页面", url: "" },
      resolvedClientId: clientId,
      resolvedTabId: "7",
      resolvedConvId: conversationId,
      status: "running",
      blockedReason: "",
      claim: null,
      execution: {
        id: "execution-rich",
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
      claimToken: "claim-rich",
      executionToken: "exec-rich-token",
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
        type: "transcript_updated",
        payload: { messageId },
        createdAt: 2,
      });
      await vi.waitFor(() => {
        expect(emitted.length).toBe(1);
      });
      expect(emitted[0]?.delta).toEqual({
        kind: "thinking",
        text: "先分析页面结构",
        detail: { messageId },
      });

      snapshotListener?.(run, {
        id: createId("event"),
        runId,
        sequence: 3,
        type: "tool_dispatched",
        payload: { toolCallId },
        createdAt: 3,
      });
      await vi.waitFor(() => {
        expect(emitted.length).toBe(2);
      });
      expect(emitted[1]?.delta).toMatchObject({
        kind: "tool",
        text: "read_page · url: https://example.com/docs",
        detail: {
          event: "tool_dispatched",
          toolCallId,
          toolName: "read_page",
          argsSummary: "url: https://example.com/docs",
        },
      });

      await database.toolCalls.update(toolCallId, {
        status: "committed",
        observation: "Extracted 3 sections",
      });
      snapshotListener?.(run, {
        id: createId("event"),
        runId,
        sequence: 4,
        type: "tool_committed",
        payload: { toolCallId, ok: true },
        createdAt: 4,
      });
      await vi.waitFor(() => {
        expect(emitted.length).toBe(3);
      });
      expect(emitted[2]?.delta).toMatchObject({
        kind: "tool",
        detail: {
          event: "tool_committed",
          toolCallId,
          toolName: "read_page",
          ok: true,
          resultSummary: "Extracted 3 sections",
        },
      });

      await database.messages.update(messageId, {
        reasoning: "先分析页面结构，再总结结果",
        content: "已完成分析",
      });
      snapshotListener?.(run, {
        id: createId("event"),
        runId,
        sequence: 5,
        type: "transcript_updated",
        payload: { messageId },
        createdAt: 5,
      });
      await vi.waitFor(() => {
        expect(emitted.length).toBe(5);
      });
      expect(emitted[3]?.delta).toEqual({
        kind: "thinking",
        text: "，再总结结果",
        detail: { messageId },
      });
      expect(emitted[4]?.delta).toEqual({
        kind: "text",
        text: "已完成分析",
        detail: { messageId },
      });

      const rpcResult = (await (
        coordinator as unknown as {
          handleClientRpc: (
            method: "conversations.get",
            params: Record<string, unknown>,
          ) => Promise<{ messages: Array<{ reasoning?: string; content: string }> }>;
        }
      ).handleClientRpc("conversations.get", { convId: conversationId })) as {
        messages: Array<{ reasoning?: string; content: string }>;
      };
      expect(rpcResult.messages[0]?.reasoning).toBe("先分析页面结构，再总结结果");
      expect(rpcResult.messages[0]?.content).toBe("已完成分析");
    } finally {
      database.close();
    }
  });

  it("streams live assistant progress without DB throttle and flushes final reasoning/content tail on model_completed", async () => {
    const database = new DuoFlowDatabase(`remote-live-thinking-${crypto.randomUUID()}`);
    const server = {
      url: "https://server.example",
      authMode: "token" as const,
      username: "",
      password: "",
      token: "token",
    };
    const clientId = "extension-id:client-live-thinking";
    const runId = createId("run");
    const conversationId = createId("conversation");
    const messageId = createId("message");
    const run = AgentRunSchema.parse({
      id: runId,
      sessionId: createId("session"),
      conversationId,
      mode: "autonomous",
      source: "server-remote",
      fullAccessEnabled: true,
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
    await database.conversations.put({
      id: conversationId,
      title: "Live Thinking Conv",
      currentRunId: runId,
      messageIds: [messageId],
      revision: 1,
      createdAt: 1,
      updatedAt: 1,
    } as never);
    // Initial persisted snapshot only has the first chunk ("User"), simulating long-conversation
    // DB write throttling where intermediate streaming checkpoints skip IndexedDB persistence.
    await database.messages.put({
      id: messageId,
      conversationId,
      role: "assistant",
      reasoning: "User",
      content: "",
      status: "streaming",
      createdAt: 1,
      updatedAt: 1,
    } as never);

    const task = RemoteTaskSchema.parse({
      v: 1,
      taskId: "live-thinking-task",
      idempotencyKey: "live-thinking-key",
      action: "agent.run",
      target: {
        clientId,
        tabId: "7",
        host: "example.com",
        conversation: { mode: "id", id: conversationId },
      },
      input: { text: "web3的新闻", url: "" },
      resolvedClientId: clientId,
      resolvedTabId: "7",
      resolvedConvId: conversationId,
      status: "running",
      blockedReason: "",
      claim: null,
      execution: {
        id: "execution-live-thinking",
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
      claimToken: "claim-live-thinking",
      executionToken: "exec-live-thinking",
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

      // 1. First streaming chunk arrives via direct onAssistantProgress
      coordinator.forwardAssistantProgress(runId, {
        id: messageId,
        conversationId,
        role: "assistant",
        content: "",
        reasoning: "User",
        toolCallIds: [],
        artifactIds: [],
        modelArtifactIds: [],
        artifactDescriptions: {},
        status: "streaming",
        createdAt: 1,
        updatedAt: 1,
      });
      await vi.waitFor(() => {
        expect(emitted.length).toBe(1);
      });
      expect(emitted[0]?.delta).toEqual({
        kind: "thinking",
        text: "User",
        detail: { messageId },
      });

      // 2. Subsequent streaming chunk arrives in-memory even though DB still only has "User"
      coordinator.forwardAssistantProgress(runId, {
        id: messageId,
        conversationId,
        role: "assistant",
        content: "",
        reasoning: "User asks about Web3",
        toolCallIds: [],
        artifactIds: [],
        modelArtifactIds: [],
        artifactDescriptions: {},
        status: "streaming",
        createdAt: 1,
        updatedAt: 2,
      });
      expect(emitted.length).toBe(2);
      expect(emitted[1]?.delta).toEqual({
        kind: "thinking",
        text: " asks about Web3",
        detail: { messageId },
      });

      // 3. Stale transcript_updated reading older DB snapshot ("User") must not re-emit
      snapshotListener?.(run, {
        id: createId("event"),
        runId,
        sequence: 2,
        type: "transcript_updated",
        payload: { streamingCheckpoint: true, messageId },
        createdAt: 2,
      });
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(emitted.length).toBe(2);

      // 4. Turn finishes and persists final reasoning tail + content; model_completed flushes both
      await database.messages.update(messageId, {
        reasoning: "User asks about Web3 news. Let me search.",
        content: "正在补齐结果：",
        status: "complete",
      });
      snapshotListener?.(run, {
        id: createId("event"),
        runId,
        sequence: 3,
        type: "model_completed",
        payload: { messageId, durationMs: 320 },
        createdAt: 3,
      });
      await vi.waitFor(() => {
        expect(emitted.length).toBe(4);
      });
      expect(emitted[2]?.delta).toEqual({
        kind: "thinking",
        text: " news. Let me search.",
        detail: { messageId },
      });
      expect(emitted[3]?.delta).toEqual({
        kind: "text",
        text: "正在补齐结果：",
        detail: { messageId },
      });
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

  it("emits virtual __agent__ endpoint with 0 tabs, supports direct chat + A2A contextId isolation", async () => {
    const database = new DuoFlowDatabase(`remote-direct-chat-${crypto.randomUUID()}`);
    const documents = new DocumentRegistry();
    const now = Date.now();
    const userConvId = createId("conversation");
    const a2aConvId = createId("conversation");
    const a2aRunId = createId("run");
    await database.conversations.bulkPut([
      {
        id: userConvId,
        title: "Private user chat",
        messageIds: [],
        createdAt: now - 2000,
        updatedAt: now - 2000,
        revision: 1,
      },
      {
        id: a2aConvId,
        currentRunId: a2aRunId,
        title: "A2A direct chat",
        origin: "a2a",
        messageIds: [],
        createdAt: now - 1000,
        updatedAt: now - 1000,
        revision: 1,
      },
    ]);
    await database.runs.put(
      AgentRunSchema.parse({
        id: a2aRunId,
        sessionId: createId("session"),
        conversationId: a2aConvId,
        status: "completed",
        mode: "guarded",
        source: "server-remote",
        createdAt: now - 1000,
        updatedAt: now - 1000,
        revision: 1,
        eventSequence: 1,
      }),
    );

    const createdOrigins: Array<{ target: unknown; origin: unknown }> = [];
    const continuedConversations: Array<{ id: string; target: unknown }> = [];
    const workflowMock = {
      createDraft: async (
        target: unknown,
        _draftId?: unknown,
        options?: { origin?: "user" | "remote" | "a2a" },
      ) => {
        createdOrigins.push({ target, origin: options?.origin });
        const id = createId("conversation");
        const runId = createId("run");
        const conv = {
          id,
          currentRunId: runId,
          title: "新对话",
          ...(options?.origin ? { origin: options.origin } : {}),
          messageIds: [],
          createdAt: now,
          updatedAt: now,
          revision: 1,
        };
        const run = AgentRunSchema.parse({
          id: runId,
          sessionId: createId("session"),
          conversationId: id,
          status: "created",
          mode: "guarded",
          source: "server-remote",
          createdAt: now,
          updatedAt: now,
          revision: 0,
          eventSequence: 0,
        });
        await database.conversations.put(conv);
        await database.runs.put(run);
        return { run, conversation: conv, messages: [] };
      },
      createConversationDraft: async (conversationId: string, target: unknown) => {
        continuedConversations.push({ id: conversationId, target });
        const conv = await database.conversations.get(conversationId as never);
        if (!conv) throw new Error("Missing test conversation");
        const runId = createId("run");
        const run = AgentRunSchema.parse({
          id: runId,
          sessionId: createId("session"),
          conversationId: conv.id,
          status: "created",
          mode: "guarded",
          source: "server-remote",
          createdAt: now,
          updatedAt: now,
          revision: 0,
          eventSequence: 0,
        });
        await database.runs.put(run);
        return { run, conversation: conv, messages: [] };
      },
    };

    const coordinator = new RemoteControlCoordinator({
      extensionId: "ext-direct",
      database,
      documents,
      clientIdStorage: { get: async () => ({}), set: async () => undefined },
      loadSettings: async () => SettingsSnapshotSchema.parse({ providers: { profiles: [] } }),
      remoteTasks: new RemoteControlTaskRepository(database),
      runtimeEvents: new RuntimeEventBus(database),
      supervisor: Promise.resolve({
        getRun: async (id) => database.runs.get(id),
        transition: async () => ({}) as never,
        subscribeSnapshots: () => () => undefined,
      }),
      loadWorkflow: async () => workflowMock as never,
      tabs: {
        create: async () => ({ id: 99 }),
        remove: async () => undefined,
        get: async () => ({ title: "" }),
        queryActive: async () => [],
      },
      createConversationRepository: () => ({ get: async () => undefined }) as never,
    });

    const internal = coordinator as unknown as {
      buildEndpoints(clientId: string): Promise<
        Array<{
          tab: { tabId: string };
          capabilities?: string[];
          documentId: string;
          clientId: string;
          documentSequence: number;
        }>
      >;
      resolveTarget(
        task: unknown,
        clientId: string,
        claimToken: string,
        endpoint: unknown,
      ): Promise<{ tabId: string; convId: string }>;
      handleClientRpc(
        method: string,
        params: Record<string, unknown>,
      ): Promise<Record<string, unknown>>;
    };

    try {
      // 1. Even with 0 open tabs, virtual __agent__ endpoint is emitted with direct-chat capability
      const endpoints = await internal.buildEndpoints("ext-direct:c1");
      expect(endpoints).toHaveLength(1);
      expect(endpoints[0]?.tab.tabId).toBe("__agent__");
      expect(endpoints[0]?.capabilities).toEqual(["direct-chat", "a2a-context"]);

      const agentEndpoint = endpoints[0]!;
      const baseTask = {
        idempotencyKey: "k1",
        action: "agent.run",
        target: {
          clientId: "ext-direct:c1",
          tabId: "__agent__",
          host: "",
          conversation: { mode: "new", id: "" },
        },
        input: { text: "hello agent", url: "" },
        resolvedClientId: "ext-direct:c1",
        resolvedTabId: "__agent__",
        resolvedConvId: "",
        status: "claimed",
        blockedReason: "",
        claim: {
          clientId: "ext-direct:c1",
          tabId: "__agent__",
          documentId: agentEndpoint.documentId,
          claimedAt: now,
          expiresAt: now + 30_000,
        },
        execution: null,
        result: "",
        error: "",
        createdAt: now,
        updatedAt: now,
        expiresAt: now + 60_000,
        finishedAt: null,
      };

      // 2. New A2A direct chat creates a tabless conversation tagged origin: "a2a"
      const resolvedNew = await internal.resolveTarget(
        { ...baseTask, taskId: "a2a_new_1" },
        "ext-direct:c1",
        "claim_1",
        agentEndpoint,
      );
      expect(resolvedNew.tabId).toBe("__agent__");
      expect(createdOrigins[0]).toEqual({ target: undefined, origin: "a2a" });

      // 3. Continuing an A2A-owned conversation succeeds without a page target
      const resolvedContinue = await internal.resolveTarget(
        {
          ...baseTask,
          taskId: "a2a_cont_1",
          target: { ...baseTask.target, conversation: { mode: "id", id: a2aConvId } },
        },
        "ext-direct:c1",
        "claim_2",
        agentEndpoint,
      );
      expect(resolvedContinue).toMatchObject({ tabId: "__agent__", convId: a2aConvId });
      expect(continuedConversations[0]).toEqual({ id: a2aConvId, target: undefined });

      // 4. Attempting to continue a private user conversation via A2A is deterministically rejected
      await expect(
        internal.resolveTarget(
          {
            ...baseTask,
            taskId: "a2a_forbidden_1",
            target: { ...baseTask.target, conversation: { mode: "id", id: userConvId } },
          },
          "ext-direct:c1",
          "claim_3",
          agentEndpoint,
        ),
      ).rejects.toThrow("A2A can only continue conversations created via A2A");

      // 5. conversations.create with __agent__ works with 0 open tabs and exposes origin
      const rpcCreated = await internal.handleClientRpc("conversations.create", {
        tabId: "__agent__",
      });
      expect(rpcCreated.tabId).toBe("__agent__");
      expect((rpcCreated.conversation as { origin: string }).origin).toBe("remote");
    } finally {
      database.close();
    }
  });

  it("isolates stale tabs, truncates overlong fields, and caps buildEndpoints at 100 including __agent__", async () => {
    const database = new DuoFlowDatabase(`test-remote-build-endpoints-${Date.now()}`);
    const documents = new DocumentRegistry();
    const diagnostics: Array<{ stage: string; message: string }> = [];
    const now = Date.now();

    // Register 105 tabs, including a stale tab (404), an invalid URL tab (1), and an overlong URL/title tab (2)
    documents.registerNew({
      tabId: 404,
      frameId: 0,
      documentId: "doc-stale",
      url: "https://stale.example.test/",
      registeredAt: now + 500,
    });
    documents.registerNew({
      tabId: 1,
      frameId: 0,
      documentId: "doc-invalid-url",
      url: "not a valid url",
      registeredAt: now + 400,
    });
    documents.registerNew({
      tabId: 2,
      frameId: 0,
      documentId: "doc-overlong",
      url: `https://long.example.test/${"a".repeat(5_000)}`,
      registeredAt: now + 300,
    });
    for (let i = 10; i < 112; i += 1) {
      documents.registerNew({
        tabId: i,
        frameId: 0,
        documentId: `doc-${i}`,
        url: `https://site-${i}.example.test/page`,
        registeredAt: now + i,
      });
    }

    const longConvId = createId("conversation");
    await database.conversations.put({
      id: longConvId,
      title: "T".repeat(600),
      messageIds: [],
      createdAt: now,
      updatedAt: now,
      revision: 1,
    });
    await database.runs.put(
      AgentRunSchema.parse({
        id: createId("run"),
        sessionId: createId("session"),
        conversationId: longConvId,
        target: {
          tabId: 2,
          frameId: 0,
          documentId: "doc-overlong",
          url: "https://long.example.test/",
          navigationEpoch: 1,
        },
        status: "running",
        mode: "guarded",
        source: "user",
        createdAt: now,
        updatedAt: now,
        revision: 1,
        eventSequence: 0,
      }),
    );

    const coordinator = new RemoteControlCoordinator({
      extensionId: "ext-resilient",
      database,
      documents,
      clientIdStorage: { get: async () => ({}), set: async () => undefined },
      loadSettings: async () => {
        const snapshot = SettingsSnapshotSchema.parse({ providers: { profiles: [] } });
        return {
          ...snapshot,
          permissions: {
            ...snapshot.permissions,
            remoteControl: {
              ...snapshot.permissions.remoteControl,
              clientName: "C".repeat(350),
            },
          },
        };
      },
      remoteTasks: new RemoteControlTaskRepository(database),
      runtimeEvents: new RuntimeEventBus(database),
      supervisor: Promise.resolve({
        getRun: async (id) => database.runs.get(id),
        transition: async () => ({}) as never,
        subscribeSnapshots: () => () => undefined,
      }),
      loadWorkflow: async () => ({}) as never,
      tabs: {
        create: async () => ({ id: 999 }),
        remove: async () => undefined,
        get: async (tabId) => {
          if (tabId === 404) throw new Error("No tab with id: 404.");
          if (tabId === 2) return { title: "X".repeat(1_500) };
          return { title: `Tab ${tabId}` };
        },
        queryActive: async () => [],
      },
      createConversationRepository: () => ({ get: async () => undefined }) as never,
      reportDiagnostic: (stage, error) => {
        diagnostics.push({
          stage,
          message: error instanceof Error ? error.message : String(error),
        });
      },
    });

    const internal = coordinator as unknown as {
      buildEndpoints(clientId: string): Promise<Array<unknown>>;
    };

    try {
      const endpoints = await internal.buildEndpoints("ext-resilient:c1");
      // Stale tab 404 was skipped and pruned from DocumentRegistry
      expect(documents.get(404, 0)).toBeUndefined();
      expect(diagnostics.some((d) => d.stage === "remote-control:build-endpoint")).toBe(true);

      // Total endpoints never exceed server max(100) and always include __agent__
      expect(endpoints.length).toBeLessThanOrEqual(100);
      const parsed = endpoints.map((ep) => RemoteEndpointSchema.parse(ep));
      expect(parsed.some((ep) => ep.tab.tabId === "__agent__")).toBe(true);
      expect(parsed.some((ep) => ep.tab.tabId === "404")).toBe(false);

      // Tab 2 (active run + overlong URL/title/conversation title) was preserved and truncated cleanly
      const tab2 = parsed.find((ep) => ep.tab.tabId === "2");
      expect(tab2).toBeDefined();
      expect(tab2?.clientName.length).toBe(200);
      expect(tab2?.tab.url.length).toBe(4_096);
      expect(tab2?.tab.title.length).toBe(1_000);
      expect(tab2?.tab.recentConversations[0]?.title.length).toBe(300);

      // Tab 1 (invalid URL) did not throw
      const tab1 = parsed.find((ep) => ep.tab.tabId === "1");
      expect(tab1?.tab.host).toBe("");
    } finally {
      database.close();
    }
  });

  it("handles P0 + P1 Fast Path tab RPCs (snapshot, act, wait, batch, history, network, console, navigate+waitUntil, content readable)", async () => {
    const database = new DuoFlowDatabase(`remote-fast-path-${crypto.randomUUID()}`);
    const documents = new DocumentRegistry();
    documents.registerNew({
      tabId: 42,
      frameId: 0,
      documentId: "doc-42",
      url: "https://example.com/app",
      registeredAt: 1,
    });
    const executedCommands: Array<{ tabId: number; command: Record<string, unknown> }> = [];
    const historyCalls: Array<{
      tabId: number;
      action: string;
      options?: { bypassCache?: boolean };
    }> = [];
    const consoleCalls: Array<{ tabId: number; options: Record<string, unknown> }> = [];
    let waitCheckCalls = 0;

    const coordinator = new RemoteControlCoordinator({
      extensionId: "ext-fp",
      database,
      documents,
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
        create: async () => ({ id: 43 }),
        remove: async () => undefined,
        get: async () => ({ title: "App", url: "https://example.com/app" }),
        queryActive: async () => [{ id: 42 }],
        update: async () => undefined,
        executePageCommand: async (tabId, command) => {
          executedCommands.push({ tabId, command });
          if (command.type === "snapshot") {
            return {
              url: "https://example.com/app",
              title: "App",
              revision: 3,
              nodes: [
                { index: 1, role: "textbox", name: "Search" },
                { index: 2, role: "button", name: "Submit" },
                { index: 3, role: "link", name: "Help" },
              ],
              outline: "App > Search",
            };
          }
          if (command.type === "waitFor") {
            return { matched: true, state: command.state, elapsed: 45 };
          }
          if (command.type === "wait") {
            return { waited: command.milliseconds };
          }
          if (command.type === "batchActions") {
            return {
              completedCount: 2,
              totalSteps: 2,
              steps: [
                { index: 0, ok: true },
                { index: 1, ok: true },
              ],
            };
          }
          if (command.type === "networkLog") {
            return { entries: [{ id: "net-1", url: "https://api.example.com/data", status: 200 }] };
          }
          if (command.type === "extractReadableContent") {
            return {
              title: "Article Title",
              url: "https://example.com/app",
              scope: command.scope,
              resolvedScope: "article",
              markdownBody: "# Article Title\n\n" + "A".repeat(1200),
              plainTextBody: "Article Title " + "B".repeat(1200),
              charCount: 1214,
            };
          }
          return { clicked: true };
        },
        waitForTabLoad: async (_tabId, _waitUntil, _timeoutMs) => ({
          loaded: true,
          url: "https://example.com/loaded",
          title: "Loaded Page",
          elapsed: 120,
        }),
        historyAction: async (tabId, action, options) => {
          historyCalls.push({ tabId, action, ...(options ? { options } : {}) });
          return { url: "https://example.com/history", title: "History" };
        },
        readConsoleLogs: async (tabId, options) => {
          consoleCalls.push({ tabId, options });
          if (options.clear) return { logs: [], cleared: true };
          return {
            logs: [{ level: "error", text: "Uncaught ReferenceError", timestamp: 100 }],
          };
        },
        checkWaitCondition: async (_tabId, cond) => {
          waitCheckCalls += 1;
          return {
            matched: waitCheckCalls >= 2 && cond.text === "Ready",
            url: "https://example.com/app",
          };
        },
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
      // 1. tabs.snapshot with maxNodes clipping + includeOutline: false
      const snap = await invoke("tabs.snapshot", {
        tabId: "42",
        viewportOnly: true,
        maxNodes: 2,
        includeOutline: false,
      });
      expect(snap.tabId).toBe("42");
      expect(snap.revision).toBe(3);
      expect((snap.nodes as unknown[]).length).toBe(2);
      expect(snap.truncated).toBe(true);
      expect(snap.outline).toBeUndefined();

      // 2. tabs.act click (default commitApproved=false) & allowCommit=true & input
      await invoke("tabs.act", { tabId: "42", action: "click", index: 2, revision: 3 });
      expect(executedCommands.at(-1)?.command).toMatchObject({
        type: "click",
        index: 2,
        revision: 3,
        commitApproved: false,
      });
      await invoke("tabs.act", {
        tabId: "42",
        action: "click",
        index: 2,
        allowCommit: true,
        modifiers: ["ctrl"],
      });
      expect(executedCommands.at(-1)?.command).toMatchObject({
        type: "click",
        index: 2,
        modifiers: ["ctrl"],
        commitApproved: true,
      });
      await invoke("tabs.act", { tabId: "42", action: "input", index: 1, value: "duoflow" });
      expect(executedCommands.at(-1)?.command).toEqual({
        type: "input",
        index: 1,
        value: "duoflow",
      });
      await invoke("tabs.act", { tabId: "42", action: "scroll", direction: "down", y: 500 });
      expect(executedCommands.at(-1)?.command).toMatchObject({
        type: "scroll",
        direction: "down",
        y: 500,
      });

      // 3. tabs.wait (selector, text polling, load, ms)
      const wSel = await invoke("tabs.wait", {
        tabId: "42",
        selector: ".done",
        state: "visible",
        timeoutMs: 2000,
      });
      expect(wSel).toMatchObject({
        tabId: "42",
        condition: "selector",
        matched: true,
        elapsed: 45,
      });

      const wText = await invoke("tabs.wait", {
        tabId: "42",
        text: "Ready",
        timeoutMs: 2000,
        pollMs: 50,
      });
      expect(wText).toMatchObject({ tabId: "42", condition: "text", matched: true });
      expect(waitCheckCalls).toBe(2);

      const wLoad = await invoke("tabs.wait", { tabId: "42", load: "load", timeoutMs: 2000 });
      expect(wLoad).toMatchObject({
        tabId: "42",
        condition: "load",
        state: "load",
        matched: true,
        url: "https://example.com/loaded",
      });

      const wMs = await invoke("tabs.wait", { tabId: "42", ms: 10 });
      expect(wMs).toMatchObject({ tabId: "42", condition: "delay", matched: true });

      // 4. tabs.batch passes allowSensitive: false & commitApproved: false by default
      const batchRes = await invoke("tabs.batch", {
        tabId: "42",
        revision: 3,
        steps: [
          { action: "input", idx: 1, text: "hello" },
          { action: "click", idx: 2 },
        ],
      });
      expect(batchRes).toMatchObject({ tabId: "42", completedCount: 2 });
      expect(executedCommands.at(-1)?.command).toMatchObject({
        type: "batchActions",
        revision: 3,
        commitApproved: false,
        allowSensitive: false,
      });

      // 5. tabs.history reload with bypassCache + waitUntil
      const histRes = await invoke("tabs.history", {
        tabId: "42",
        action: "reload",
        bypassCache: true,
        waitUntil: "load",
      });
      expect(histRes).toMatchObject({
        tabId: "42",
        action: "reload",
        url: "https://example.com/loaded",
        loaded: true,
      });
      expect(historyCalls[0]).toEqual({
        tabId: 42,
        action: "reload",
        options: { bypassCache: true },
      });

      // 6. tabs.network snapshot
      const netRes = await invoke("tabs.network", {
        tabId: "42",
        action: "snapshot",
        urlIncludes: "api.example.com",
        statusRange: "2xx",
        limit: 10,
      });
      expect(netRes).toMatchObject({ tabId: "42", action: "snapshot" });
      expect(executedCommands.at(-1)?.command).toMatchObject({
        type: "networkLog",
        action: "snapshot",
        urlIncludes: "api.example.com",
        statusRange: "2xx",
        limit: 10,
      });

      // 7. tabs.console read & clear
      const consoleRes = await invoke("tabs.console", { tabId: "42", level: "error", limit: 20 });
      expect(consoleRes).toMatchObject({ tabId: "42", total: 1 });
      expect(consoleCalls[0]).toEqual({
        tabId: 42,
        options: { level: "error", limit: 20, clear: false },
      });
      const consoleCleared = await invoke("tabs.console", { tabId: "42", clear: true });
      expect(consoleCleared).toMatchObject({ tabId: "42", total: 0, cleared: true });

      // 8. tabs.navigate with waitUntil
      const navRes = await invoke("tabs.navigate", {
        tabId: "42",
        url: "https://example.com/next",
        waitUntil: "domcontentloaded",
      });
      expect(navRes).toMatchObject({
        navigated: true,
        tabId: "42",
        url: "https://example.com/loaded",
        loaded: true,
      });

      // 9. tabs.content with mode='readable'
      const readableRes = await invoke("tabs.content", {
        tabId: "42",
        mode: "readable",
        maxChars: 500,
      });
      expect(readableRes).toMatchObject({
        tabId: "42",
        mode: "readable",
        title: "Article Title",
        truncated: true,
      });
      expect((readableRes.markdown as string).length).toBe(500);
      expect(executedCommands.at(-1)?.command).toMatchObject({
        type: "extractReadableContent",
        scope: "article",
        embedImages: false,
        maxPendingImages: 0,
      });
    } finally {
      database.close();
    }
  });

  it("enforces excludedSitePatterns, read_only executionMode, and TAB_BUSY guards on Fast Path RPCs", async () => {
    const database = new DuoFlowDatabase(`remote-fast-path-guards-${crypto.randomUUID()}`);
    const documents = new DocumentRegistry();
    documents.registerNew({
      tabId: 10,
      frameId: 0,
      documentId: "doc-bank",
      url: "https://bank.secret.example/account",
      registeredAt: 1,
    });
    documents.registerNew({
      tabId: 11,
      frameId: 0,
      documentId: "doc-normal",
      url: "https://docs.example.com/guide",
      registeredAt: 1,
    });

    let currentSettings = SettingsSnapshotSchema.parse({
      providers: { profiles: [] },
      agent: {
        executionMode: "read_only",
        excludedSitePatterns: ["*.secret.example"],
      },
    });

    const coordinator = new RemoteControlCoordinator({
      extensionId: "ext-guard",
      database,
      documents,
      clientIdStorage: { get: async () => ({}), set: async () => undefined },
      loadSettings: async () => currentSettings,
      remoteTasks: new RemoteControlTaskRepository(database),
      runtimeEvents: new RuntimeEventBus(database),
      supervisor: Promise.resolve({
        getRun: async () => undefined,
        transition: async () => ({}) as never,
        subscribeSnapshots: () => () => undefined,
      }),
      loadWorkflow: async () => ({}) as never,
      tabs: {
        create: async () => ({ id: 12 }),
        remove: async () => undefined,
        get: async (id) => ({
          title: id === 10 ? "Bank" : "Docs",
          url: id === 10 ? "https://bank.secret.example/account" : "https://docs.example.com/guide",
        }),
        queryActive: async () => [],
        update: async () => undefined,
        executePageCommand: async (_tabId, command) =>
          command.type === "snapshot"
            ? { url: "https://docs.example.com/guide", title: "Docs", revision: 1, nodes: [] }
            : { ok: true },
        historyAction: async () => ({ url: "https://docs.example.com/guide", title: "Docs" }),
        readConsoleLogs: async () => ({ logs: [] }),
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
      // 1. excludedSitePatterns blocks reads, writes, open, and navigate to excluded host
      await expect(invoke("tabs.snapshot", { tabId: "10" })).rejects.toThrow("PERMISSION_DENIED");
      await expect(
        invoke("tabs.open", { url: "https://bank.secret.example/login" }),
      ).rejects.toThrow("PERMISSION_DENIED");
      await expect(
        invoke("tabs.navigate", { tabId: "11", url: "https://bank.secret.example/transfer" }),
      ).rejects.toThrow("PERMISSION_DENIED");

      // 2. read_only blocks mutating ops on allowed tab, while allowing read-only ops
      const okSnap = await invoke("tabs.snapshot", { tabId: "11" });
      expect(okSnap.tabId).toBe("11");
      const okConsole = await invoke("tabs.console", { tabId: "11", limit: 10 });
      expect(okConsole.tabId).toBe("11");
      await expect(invoke("tabs.act", { tabId: "11", action: "click", index: 1 })).rejects.toThrow(
        "read_only",
      );
      await expect(
        invoke("tabs.batch", { tabId: "11", steps: [{ action: "click", idx: 1 }] }),
      ).rejects.toThrow("read_only");
      await expect(invoke("tabs.network", { tabId: "11", action: "clear" })).rejects.toThrow(
        "read_only",
      );
      await expect(invoke("tabs.console", { tabId: "11", clear: true })).rejects.toThrow(
        "read_only",
      );

      // 3. TAB_BUSY blocks mutating ops when a run is active on tab 11, but allows activate & snapshot
      currentSettings = SettingsSnapshotSchema.parse({
        providers: { profiles: [] },
        agent: {
          executionMode: "guarded",
          excludedSitePatterns: ["*.secret.example"],
        },
      });
      await database.runs.put(
        AgentRunSchema.parse({
          id: createId("run"),
          sessionId: createId("session"),
          conversationId: createId("conversation"),
          mode: "guarded",
          status: "running",
          target: {
            tabId: 11,
            frameId: 0,
            documentId: "doc-normal",
            url: "https://docs.example.com/guide",
          },
          revision: 1,
          eventSequence: 1,
          createdAt: Date.now(),
          updatedAt: Date.now(),
        }),
      );
      await expect(invoke("tabs.act", { tabId: "11", action: "click", index: 1 })).rejects.toThrow(
        "TAB_BUSY",
      );
      await expect(invoke("tabs.history", { tabId: "11", action: "reload" })).rejects.toThrow(
        "TAB_BUSY",
      );
      const activated = await invoke("tabs.history", { tabId: "11", action: "activate" });
      expect(activated).toMatchObject({ tabId: "11", action: "activate" });
    } finally {
      database.close();
    }
  });

  it("reuses one conversation across tabs and tab.open_run via sessionKey, and honors ephemeral mode", async () => {
    const database = new DuoFlowDatabase(`remote-session-reuse-${crypto.randomUUID()}`);
    const documents = new DocumentRegistry();
    const storageData: Record<string, unknown> = {};
    const clientIdStorage = {
      get: async (key: string) => ({ [key]: storageData[key] }),
      set: async (values: Record<string, unknown>) => {
        Object.assign(storageData, values);
      },
    };
    const now = Date.now();
    documents.registerNew({
      tabId: 10,
      frameId: 0,
      documentId: "doc-apply",
      url: "https://apply.example.edu/step1",
      registeredAt: now,
    });
    documents.registerNew({
      tabId: 20,
      frameId: 0,
      documentId: "doc-portal",
      url: "https://portal.example.edu/home",
      registeredAt: now + 1,
    });
    documents.registerNew({
      tabId: 30,
      frameId: 0,
      documentId: "doc-your",
      url: "https://your.example.edu/waiver",
      registeredAt: now + 2,
    });

    const createdCalls: Array<{
      tabId: number | undefined;
      origin?: string | undefined;
      ephemeralTask?: boolean | undefined;
    }> = [];
    const continuedCalls: Array<{ convId: string; tabId: number | undefined }> = [];

    const workflowMock = {
      createDraft: async (
        target: { tabId: number; frameId: number; documentId: string; url: string } | undefined,
        _draftId?: string,
        options?: { origin?: "user" | "remote" | "a2a"; ephemeralTask?: boolean },
      ) => {
        createdCalls.push({
          tabId: target?.tabId,
          origin: options?.origin,
          ephemeralTask: options?.ephemeralTask,
        });
        const id = createId("conversation");
        const runId = createId("run");
        const conv = {
          id,
          currentRunId: runId,
          title: "新对话",
          ...(options?.origin ? { origin: options.origin } : {}),
          ...(options?.ephemeralTask === true ? { ephemeralTask: true } : {}),
          messageIds: [],
          createdAt: now,
          updatedAt: now,
          revision: 1,
        };
        const run = AgentRunSchema.parse({
          id: runId,
          sessionId: createId("session"),
          conversationId: id,
          ...(target ? { target } : {}),
          status: "completed",
          mode: "guarded",
          source: "server-remote",
          createdAt: now,
          updatedAt: now + createdCalls.length,
          revision: 1,
          eventSequence: 0,
        });
        await database.conversations.put(conv);
        await database.runs.put(run);
        return { run, conversation: conv, messages: [] };
      },
      createConversationDraft: async (
        conversationId: string,
        target: { tabId: number; frameId: number; documentId: string; url: string } | undefined,
      ) => {
        continuedCalls.push({ convId: conversationId, tabId: target?.tabId });
        const conv = await database.conversations.get(conversationId as never);
        if (!conv) throw new Error("Missing test conversation");
        const runId = createId("run");
        const run = AgentRunSchema.parse({
          id: runId,
          sessionId: createId("session"),
          conversationId: conv.id,
          ...(target ? { target } : {}),
          status: "completed",
          mode: "guarded",
          source: "server-remote",
          createdAt: now,
          updatedAt: now + 100 + continuedCalls.length,
          revision: 1,
          eventSequence: 0,
        });
        await database.runs.put(run);
        return { run, conversation: conv, messages: [] };
      },
    };

    const remoteTasks = new RemoteControlTaskRepository(database);
    const coordinator = new RemoteControlCoordinator({
      extensionId: "ext-session",
      database,
      documents,
      clientIdStorage,
      loadSettings: async () => SettingsSnapshotSchema.parse({ providers: { profiles: [] } }),
      remoteTasks,
      runtimeEvents: new RuntimeEventBus(database),
      supervisor: Promise.resolve({
        getRun: async (id) => database.runs.get(id),
        transition: async () => ({}) as never,
        subscribeSnapshots: () => () => undefined,
      }),
      loadWorkflow: async () => workflowMock as never,
      tabs: {
        create: async () => ({ id: 99 }),
        remove: async () => undefined,
        get: async (tabId) => ({ title: `Tab ${tabId}` }),
        queryActive: async () => [],
      },
      createConversationRepository: () => ({ get: async () => undefined }) as never,
    });

    const internal = coordinator as unknown as {
      buildEndpoints(clientId: string): Promise<Array<unknown>>;
      resolveTarget(
        task: unknown,
        clientId: string,
        claimToken: string,
        endpoint: unknown,
      ): Promise<{ tabId: string; convId: string }>;
    };

    const resolveClaimed = async (
      task: Record<string, unknown>,
      claimToken: string,
      endpoint: Record<string, unknown>,
    ) => {
      await remoteTasks.receiveClaim({ ...task, claimToken });
      return internal.resolveTarget(task, "ext-session:c1", claimToken, endpoint);
    };

    const makeEndpoint = (tabId: number, documentId: string, url: string) => ({
      clientId: "ext-session:c1",
      clientName: "Chrome",
      documentId,
      documentSequence: 1,
      tab: {
        tabId: String(tabId),
        host: new URL(url).host,
        url,
        title: `Tab ${tabId}`,
        state: "idle",
        activeConvId: "",
        recentConversations: [],
      },
    });

    const makeTask = (
      taskId: string,
      action: "agent.run" | "tab.open_run",
      conversation: Record<string, unknown>,
      url = "",
    ) => ({
      taskId,
      idempotencyKey: taskId,
      action,
      target: {
        clientId: "ext-session:c1",
        tabId: "",
        host: "",
        conversation,
      },
      input: { text: "step", url },
      resolvedClientId: "",
      resolvedTabId: "",
      resolvedConvId: "",
      status: "claimed",
      blockedReason: "",
      claim: null,
      execution: null,
      opening: null,
      result: "",
      error: "",
      createdAt: now,
      updatedAt: now,
      expiresAt: now + 60_000,
      finishedAt: null,
    });

    try {
      // Step 1: tab.open_run on apply.example.edu creates 1 conversation bound to sessionKey
      const step1 = await resolveClaimed(
        makeTask(
          "rt_step1",
          "tab.open_run",
          { mode: "session", id: "", sessionKey: "admissions-1" },
          "https://apply.example.edu/step1",
        ),
        "claim_1",
        makeEndpoint(10, "doc-apply", "https://apply.example.edu/step1"),
      );

      // Step 2: agent.run on portal.example.edu (different tab!) reuses the EXACT SAME conversation
      const step2 = await resolveClaimed(
        makeTask("rt_step2", "agent.run", { mode: "session", id: "", sessionKey: "admissions-1" }),
        "claim_2",
        makeEndpoint(20, "doc-portal", "https://portal.example.edu/home"),
      );

      // Step 3: tab.open_run on your.example.edu ALSO reuses the EXACT SAME conversation
      const step3 = await resolveClaimed(
        makeTask(
          "rt_step3",
          "tab.open_run",
          { mode: "session", id: "", sessionKey: "admissions-1" },
          "https://your.example.edu/waiver",
        ),
        "claim_3",
        makeEndpoint(30, "doc-your", "https://your.example.edu/waiver"),
      );

      expect(step2.convId).toBe(step1.convId);
      expect(step3.convId).toBe(step1.convId);
      expect(createdCalls).toHaveLength(1);
      expect(continuedCalls).toEqual([
        { convId: step1.convId, tabId: 20 },
        { convId: step1.convId, tabId: 30 },
      ]);

      // Step 4: if mapped conversation is deleted, sessionKey transparently recovers with a fresh conversation
      await database.conversations.delete(step1.convId as never);
      const step4 = await resolveClaimed(
        makeTask("rt_step4", "agent.run", { mode: "session", id: "", sessionKey: "admissions-1" }),
        "claim_4",
        makeEndpoint(20, "doc-portal", "https://portal.example.edu/home"),
      );
      expect(step4.convId).not.toBe(step1.convId);

      // Step 5: ephemeral: true creates an ephemeralTask conversation hidden from recentConversations
      // and skipped by subsequent mode: "last" tasks on the same tab.
      const ephemeralStep = await resolveClaimed(
        makeTask("rt_ephemeral", "agent.run", { mode: "new", id: "", ephemeral: true }),
        "claim_5",
        makeEndpoint(20, "doc-portal", "https://portal.example.edu/home"),
      );
      const ephemeralConv = await database.conversations.get(ephemeralStep.convId as never);
      expect(ephemeralConv?.ephemeralTask).toBe(true);

      const endpoints = (await internal.buildEndpoints("ext-session:c1")).map((ep) =>
        RemoteEndpointSchema.parse(ep),
      );
      const portalEp = endpoints.find((ep) => ep.tab.tabId === "20");
      expect(portalEp?.tab.recentConversations.some((c) => c.id === ephemeralStep.convId)).toBe(
        false,
      );

      const lastStep = await resolveClaimed(
        makeTask("rt_last_after_ephemeral", "agent.run", { mode: "last", id: "" }),
        "claim_6",
        makeEndpoint(20, "doc-portal", "https://portal.example.edu/home"),
      );
      expect(lastStep.convId).toBe(step4.convId);
    } finally {
      database.close();
    }
  });

  it("blocks overlapping remote runs without leaking an orphan draft and self-heals stale created drafts", async () => {
    const database = new DuoFlowDatabase(`remote-orphan-draft-guard-${crypto.randomUUID()}`);
    const documents = new DocumentRegistry();
    const now = Date.now();
    documents.registerNew({
      tabId: 10,
      frameId: 0,
      documentId: "doc-10",
      url: "https://example.com/work",
      registeredAt: now,
    });
    const convId = createId("conversation");
    const activeRunId = createId("run");
    await database.conversations.put({
      id: convId,
      currentRunId: activeRunId,
      title: "活跃会话",
      origin: "remote",
      messageIds: [],
      createdAt: now,
      updatedAt: now,
      revision: 1,
    });
    await database.runs.put(
      AgentRunSchema.parse({
        id: activeRunId,
        sessionId: createId("session"),
        conversationId: convId,
        target: { tabId: 10, frameId: 0, documentId: "doc-10", url: "https://example.com/work" },
        status: "waiting_model",
        mode: "autonomous",
        source: "server-remote",
        createdAt: now,
        updatedAt: now,
        revision: 1,
        eventSequence: 1,
      }),
    );

    const createConversationDraft = vi.fn(async (targetConvId: string) => {
      const draftRunId = createId("run");
      const draftRun = AgentRunSchema.parse({
        id: draftRunId,
        sessionId: createId("session"),
        conversationId: targetConvId,
        target: { tabId: 10, frameId: 0, documentId: "doc-10", url: "https://example.com/work" },
        status: "created",
        mode: "autonomous",
        source: "server-remote",
        createdAt: Date.now(),
        updatedAt: Date.now(),
        revision: 1,
        eventSequence: 0,
      });
      await database.runs.put(draftRun);
      const conv = await database.conversations.get(targetConvId as never);
      return { run: draftRun, conversation: conv, messages: [], artifacts: [] };
    });
    const discardDraft = vi.fn(async (runId: string) => {
      await database.runs.delete(runId as never);
    });

    const remoteTasks = new RemoteControlTaskRepository(database);
    const coordinator = new RemoteControlCoordinator({
      database,
      documents,
      extensionId: "ext-orphan",
      clientIdStorage: { get: async () => ({}), set: async () => undefined },
      loadSettings: async () => SettingsSnapshotSchema.parse({ providers: { profiles: [] } }),
      remoteTasks,
      runtimeEvents: new RuntimeEventBus(database),
      supervisor: Promise.resolve({
        getRun: async (id) => database.runs.get(id),
        transition: async () => {
          throw new Error("unused");
        },
        subscribeSnapshots: () => () => undefined,
      }),
      loadWorkflow: async () =>
        ({
          createConversationDraft,
          discardDraft,
          deleteConversation: vi.fn(async () => undefined),
        }) as never,
      tabs: {
        create: async () => ({ id: 10 }),
        remove: async () => undefined,
        get: async () => ({ title: "Work", url: "https://example.com/work" }),
        queryActive: async () => [{ id: 10 }],
      },
      createConversationRepository: (db) => new ConversationRepository(db),
    });

    const internal = coordinator as unknown as {
      resolveTarget(
        task: RemoteTask,
        clientId: string,
        claimToken: string,
        endpoint: ReturnType<typeof RemoteEndpointSchema.parse>,
      ): Promise<{ tabId: string; convId: string }>;
    };
    const ep = RemoteEndpointSchema.parse({
      clientId: "ext-orphan:c1",
      clientName: "Orphan Test",
      documentId: "doc-10",
      documentSequence: 1,
      tab: {
        tabId: "10",
        host: "example.com",
        url: "https://example.com/work",
        title: "Work",
        state: "waiting_model",
        activeConvId: convId,
        recentConversations: [],
      },
    });
    const makeRunTask = (taskId: string) =>
      RemoteTaskSchema.parse({
        taskId,
        idempotencyKey: taskId,
        action: "agent.run",
        target: {
          clientId: "ext-orphan:c1",
          tabId: "10",
          host: "",
          conversation: { mode: "id", id: convId },
        },
        input: { text: "overlap", url: "" },
        resolvedClientId: "",
        resolvedTabId: "",
        resolvedConvId: "",
        status: "claimed",
        blockedReason: "",
        claim: null,
        execution: null,
        opening: null,
        result: "",
        error: "",
        createdAt: now,
        updatedAt: now,
        expiresAt: now + 60_000,
        finishedAt: null,
      });

    const resolveClaimed = async (
      taskId: string,
      claimToken: string,
      endpoint: ReturnType<typeof RemoteEndpointSchema.parse>,
    ) => {
      const task = makeRunTask(taskId);
      await remoteTasks.receiveClaim({
        ...task,
        claimToken,
        resolvedClientId: endpoint.clientId,
        resolvedTabId: endpoint.tab.tabId,
      });
      return internal.resolveTarget(task, endpoint.clientId, claimToken, endpoint);
    };

    try {
      // 1. Overlapping run is rejected BEFORE creating any orphan "created" draft
      await expect(resolveClaimed("rt_overlap_1", "claim_1", ep)).rejects.toThrow(
        "The conversation already has an active run",
      );
      expect(createConversationDraft).not.toHaveBeenCalled();

      // 2. Once the active run completes, even if a stale unstarted "created" draft on an older
      // document exists, resolveTarget discards the stale draft instead of locking the conversation.
      await database.runs.update(activeRunId, { status: "completed", updatedAt: now + 10 });
      const staleDraftId = createId("run");
      await database.runs.put(
        AgentRunSchema.parse({
          id: staleDraftId,
          sessionId: createId("session"),
          conversationId: convId,
          target: {
            tabId: 10,
            frameId: 0,
            documentId: "doc-old-stale",
            url: "https://example.com/old",
          },
          status: "created",
          mode: "autonomous",
          source: "server-remote",
          createdAt: now + 5,
          updatedAt: now + 5,
          revision: 1,
          eventSequence: 0,
        }),
      );

      const resolved = await resolveClaimed("rt_recover_1", "claim_2", {
        ...ep,
        tab: { ...ep.tab, state: "idle" },
      });
      expect(resolved.convId).toBe(convId);
      expect(discardDraft).toHaveBeenCalledWith(staleDraftId);
      expect(createConversationDraft).toHaveBeenCalledTimes(1);
    } finally {
      database.close();
    }
  });
});
