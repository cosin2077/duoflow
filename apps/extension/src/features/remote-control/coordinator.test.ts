import "fake-indexeddb/auto";

import {
  AgentRunSchema,
  createId,
  type RemoteTask,
  SettingsSnapshotSchema,
} from "@web-assist/contracts";
import { describe, expect, it, vi } from "vitest";
import type { StoredRemoteTask } from "../../platform/storage/database";
import { WebAssistDatabase } from "../../platform/storage/database";
import {
  ConversationRepository,
  RemoteControlTaskRepository,
} from "../../platform/storage/repositories";
import { remoteControlConnectionFingerprint } from "../../platform/storage/settings";
import { RuntimeEventBus } from "../runtime/event-bus";
import { DocumentRegistry } from "../supervisor/document-registry";
import { RemoteControlCoordinator } from "./coordinator";

describe("RemoteControlCoordinator", () => {
  it("contains a Supervisor startup rejection from its background subscription", async () => {
    const database = new WebAssistDatabase(`remote-startup-${crypto.randomUUID()}`);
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

  it("starts only for the authorized Server fingerprint and stops after revocation", async () => {
    const database = new WebAssistDatabase(`remote-coordinator-${crypto.randomUUID()}`);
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
    const start = vi.fn(async () => undefined);
    const stop = vi.fn();
    const coordinator = new RemoteControlCoordinator({
      database,
      documents: new DocumentRegistry(),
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

    await coordinator.reconcile();
    expect(start).toHaveBeenCalledOnce();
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

  it("retries a transient acceptance recovery failure on the next alarm", async () => {
    const database = new WebAssistDatabase(`remote-recovery-${crypto.randomUUID()}`);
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
    await coordinator.handleAlarm();

    expect(recoverAcceptance).toHaveBeenCalledTimes(2);
    database.close();
  });

  it("contains a recovered background execution rejection for the next recovery alarm", async () => {
    const database = new WebAssistDatabase(`remote-resume-${crypto.randomUUID()}`);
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
});
