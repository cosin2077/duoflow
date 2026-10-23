import "fake-indexeddb/auto";

import {
  AgentRunSchema,
  createId,
  type RunEvent,
  type RuntimeEventEnvelope,
} from "@web-assist/contracts";
import Dexie from "dexie";
import { afterEach, describe, expect, it, vi } from "vitest";

import { WebAssistDatabase } from "../../platform/storage/database";
import { RemoteControlTaskRepository } from "../../platform/storage/repositories";
import { reportRecoveredRunTerminal } from "../remote-control/recovery";
import { RunService } from "../supervisor/run-service";
import { RuntimeEventBus } from "./event-bus";
import { connectRunLifecycle } from "./lifecycle";

const databases: WebAssistDatabase[] = [];

async function setup() {
  const database = new WebAssistDatabase(`lifecycle-transaction-${crypto.randomUUID()}`);
  databases.push(database);
  const service = new RunService(database);
  const bus = new RuntimeEventBus(database);
  const run = AgentRunSchema.parse({
    id: createId("run"),
    sessionId: createId("session"),
    conversationId: createId("conversation"),
    mode: "guarded",
    status: "running",
    target: { tabId: 7, frameId: 0, documentId: "document-1" },
    revision: 1,
    eventSequence: 0,
    createdAt: 10,
    updatedAt: 10,
  });
  await database.runs.add(run);
  const scope = { conversationId: run.conversationId, runId: run.id, tabId: 7 };
  return { database, service, bus, run, scope };
}

afterEach(async () => {
  await Promise.all(databases.splice(0).map((database) => database.delete()));
});

describe("committed run lifecycle", () => {
  it("orders one run's lifecycle events across concurrent root transactions", async () => {
    const { database, service, bus, run, scope } = await setup();
    const errors: unknown[] = [];
    connectRunLifecycle(service, bus, { onError: (error) => errors.push(error) });

    await Promise.all([
      database.transaction("rw", [database.runs, database.runEvents], () =>
        service.transition(run.id, "document_waiting"),
      ),
      database.transaction("rw", [database.runs, database.runEvents], () =>
        service.transition(run.id, "document_bound", {
          target: { ...run.target, documentId: "concurrent-document" },
        }),
      ),
    ]);

    await vi.waitFor(async () => expect(await bus.replay({ scope })).toHaveLength(2));
    expect((await bus.replay({ scope })).map((event) => [event.type, event.sequence])).toEqual([
      ["navigation.resume.requested", 1],
      ["navigation.resume.completed", 2],
    ]);
    expect(errors).toEqual([]);
  });

  it("preserves both navigation correlations and event order without waiting for slow hooks", async () => {
    const { database, service, bus, run, scope } = await setup();
    const errors: unknown[] = [];
    connectRunLifecycle(service, bus, { onError: (error) => errors.push(error) });
    const source: RunEvent[] = [];
    await service.subscribe(run.id, 0, (event) => source.push(event));
    const started: RuntimeEventEnvelope[] = [];
    const finished: string[] = [];
    let releaseSlow = () => {};
    const slow = new Promise<void>((resolve) => {
      releaseSlow = resolve;
    });
    for (const type of [
      "navigation.resume.requested",
      "navigation.resume.completed",
      "agent.run.cancelled",
    ] as const) {
      bus.subscribe(type, async (event) => {
        expect(Dexie.currentTransaction).toBeNull();
        await database.runtimePlugins.count();
        started.push(event);
        if (type === "navigation.resume.requested") await slow;
        finished.push(event.type);
      });
    }
    await database.transaction(
      "rw",
      [
        database.runs,
        database.runEvents,
        database.conversationAutomationStates,
        database.conversationLeases,
        database.queueClaims,
        database.conversations,
        database.messages,
      ],
      async () => {
        await database.transaction("rw", [database.runs, database.runEvents], async () => {
          await service.transition(run.id, "document_waiting");
          await service.transition(run.id, "document_bound", {
            target: { ...run.target, documentId: "bound-document" },
          });
          await service.transition(run.id, "document_rebound", {
            target: { ...run.target, documentId: "rebound-document" },
          });
          await service.transition(run.id, "aborted", { code: "USER_STOPPED", kind: "user" });
        });
        expect(started).toEqual([]);
        await database.conversationAutomationStates.put({
          conversationId: run.conversationId,
          frozen: true,
          updatedAt: 20,
        });
      },
    );
    await vi.waitFor(() => expect(started).toHaveLength(4));
    const replay = await bus.replay({ scope });
    expect(replay.map((event) => [event.type, event.sequence])).toEqual([
      ["navigation.resume.requested", 1],
      ["navigation.resume.completed", 2],
      ["navigation.resume.completed", 3],
      ["agent.run.cancelled", 4],
    ]);
    expect(replay.map((event) => event.correlationId)).toEqual(source.map((event) => event.id));
    expect(replay[1]?.payload.target).toMatchObject({ documentId: "bound-document" });
    expect(replay[2]?.payload.target).toMatchObject({ documentId: "rebound-document" });
    expect(finished).not.toContain("navigation.resume.requested");
    releaseSlow();
    await vi.waitFor(() => expect(finished).toHaveLength(4));
    expect(errors).toEqual([]);
  });

  it("does not create lifecycle events or hooks after a nested business rollback", async () => {
    const { database, service, bus, run, scope } = await setup();
    const errors: unknown[] = [];
    const hook = vi.fn();
    connectRunLifecycle(service, bus, { onError: (error) => errors.push(error) });
    bus.subscribe("agent.run.cancelled", hook);
    await expect(
      database.transaction(
        "rw",
        [database.runs, database.runEvents, database.conversationAutomationStates],
        async () => {
          await database.transaction("rw", [database.runs, database.runEvents], () =>
            service.transition(run.id, "aborted"),
          );
          await database.conversationAutomationStates.put({
            conversationId: run.conversationId,
            frozen: true,
            updatedAt: 20,
          });
          throw new Error("roll back after child complete");
        },
      ),
    ).rejects.toThrow("roll back after child complete");
    await expect(bus.replay({ scope })).resolves.toEqual([]);
    expect(hook).not.toHaveBeenCalled();
    expect(errors).toEqual([]);
    await expect(service.getRun(run.id)).resolves.toMatchObject({ status: "running" });
  });

  it("reports a real sink write failure without losing the next accepted lifecycle event", async () => {
    const { database, service, bus, run, scope } = await setup();
    const errors: unknown[] = [];
    connectRunLifecycle(service, bus, {
      onError: (error, context) => errors.push({ error, context }),
    });
    let failNext = true;
    database.runtimeEvents.hook("creating", () => {
      if (failNext) {
        failNext = false;
        throw new Error("injected event storage failure");
      }
    });
    await database.transaction("rw", [database.runs, database.runEvents], async () => {
      await service.transition(run.id, "document_waiting");
      await service.transition(run.id, "aborted");
    });
    await vi.waitFor(async () => expect(await bus.replay({ scope })).toHaveLength(1));
    const replay = await bus.replay({ scope });
    expect(replay[0]).toMatchObject({ type: "agent.run.cancelled", sequence: 1 });
    expect(errors).toEqual([
      {
        error: expect.objectContaining({ message: "injected event storage failure" }),
        context: {
          stage: "runtime-event-emit",
          eventType: "navigation.resume.requested",
          runId: run.id,
        },
      },
    ]);
    await expect(service.getRun(run.id)).resolves.toMatchObject({ status: "aborted" });
  });

  it("persists cancellation and queries remote tasks outside the stop transaction", async () => {
    const database = new WebAssistDatabase(`lifecycle-transaction-${crypto.randomUUID()}`);
    databases.push(database);
    const service = new RunService(database);
    const bus = new RuntimeEventBus(database);
    const remote = new RemoteControlTaskRepository(database);
    const errors: unknown[] = [];
    const remoteQueries: Promise<void>[] = [];
    const run = AgentRunSchema.parse({
      id: createId("run"),
      sessionId: createId("session"),
      conversationId: createId("conversation"),
      mode: "guarded",
      status: "running",
      target: { tabId: 7, frameId: 0, documentId: "document-1" },
      revision: 1,
      eventSequence: 0,
      createdAt: 10,
      updatedAt: 10,
    });
    await database.runs.add(run);
    connectRunLifecycle(service, bus, { onError: (error) => errors.push(error) });
    service.subscribeSnapshots((snapshot) => {
      remoteQueries.push(
        reportRecoveredRunTerminal(snapshot, {
          listRecoverable: () => remote.listRecoverable(),
          reportTerminal: async () => undefined,
        }).catch((error: unknown) => {
          errors.push(error);
        }),
      );
    });

    await database.transaction(
      "rw",
      [
        database.runs,
        database.runEvents,
        database.conversationAutomationStates,
        database.conversations,
        database.messages,
      ],
      async () => {
        await service.transition(run.id, "aborted", { code: "USER_STOPPED", kind: "user" });
      },
    );
    await Promise.all(remoteQueries);

    expect(errors).toEqual([]);
    await vi.waitFor(async () => {
      const events = await bus.replay({
        scope: { conversationId: run.conversationId, runId: run.id, tabId: 7 },
      });
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({ type: "agent.run.cancelled", sequence: 1 });
    });
    await expect(service.getRun(run.id)).resolves.toMatchObject({ status: "aborted" });
  });
});
