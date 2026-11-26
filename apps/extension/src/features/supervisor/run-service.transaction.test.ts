import "fake-indexeddb/auto";

import { type AgentRun, AgentRunSchema, createId, type RunEvent } from "@duoflow/contracts";
import Dexie from "dexie";
import { afterEach, describe, expect, it, vi } from "vitest";

import { DuoFlowDatabase } from "../../platform/storage/database";
import { RunService } from "./run-service";

const databases: DuoFlowDatabase[] = [];

function createDatabase() {
  const database = new DuoFlowDatabase(`run-publication-${crypto.randomUUID()}`);
  databases.push(database);
  return database;
}

function makeRun(status: AgentRun["status"] = "paused") {
  return AgentRunSchema.parse({
    id: createId("run"),
    sessionId: createId("session"),
    conversationId: createId("conversation"),
    mode: "guarded",
    status,
    target: { tabId: 7, frameId: 0, documentId: "document-1" },
    revision: status === "created" ? 0 : 1,
    eventSequence: 0,
    createdAt: 10,
    updatedAt: 10,
  });
}

afterEach(async () => {
  await Promise.all(databases.splice(0).map((database) => database.delete()));
});

describe("RunService transaction publication", () => {
  it("rejects an uncloneable payload before committing and permits a valid retry", async () => {
    const database = createDatabase();
    const service = new RunService(database);
    const run = makeRun();
    await database.runs.add(run);
    const observed: RunEvent[] = [];
    await service.subscribe(run.id, 0, (event) => observed.push(event));

    await expect(
      service.transition(run.id, "resumed", { uncloneable: () => undefined }),
    ).rejects.toMatchObject({ name: "DataCloneError" });
    await expect(service.getRun(run.id)).resolves.toMatchObject({
      status: "paused",
      eventSequence: 0,
    });
    expect(observed).toEqual([]);
    await service.transition(run.id, "resumed");
    expect(observed.map((event) => event.sequence)).toEqual([1]);
  });

  it.each(["create", "transition", "lease"] as const)(
    "publishes %s only after the root commits, retaining accepted observers and values",
    async (entry) => {
      const database = createDatabase();
      const service = new RunService(database);
      const run = makeRun(entry === "create" ? "created" : "paused");
      if (entry !== "create") await database.runs.add(run);
      const authority = { owner: "worker-1", token: "token-1" };
      await database.conversationLeases.put({
        conversationId: run.conversationId,
        ...authority,
        kind: "running",
        expiresAt: 100,
        updatedAt: 10,
      });
      const events: RunEvent[] = [];
      const snapshots: AgentRun[] = [];
      const contexts: unknown[] = [];
      const disconnectEvents = await service.subscribe(run.id, 0, (event) => {
        contexts.push(Dexie.currentTransaction);
        events.push(event);
      });
      const disconnectSnapshots = service.subscribeSnapshots((snapshot) => {
        contexts.push(Dexie.currentTransaction);
        snapshots.push(snapshot);
      });

      await database.transaction(
        "rw",
        [
          database.runs,
          database.runEvents,
          database.conversationLeases,
          database.conversationAutomationStates,
        ],
        async () => {
          await database.transaction(
            "rw",
            [database.runs, database.runEvents, database.conversationLeases],
            async () => {
              const changed =
                entry === "create"
                  ? await service.create(run)
                  : entry === "lease"
                    ? await service.transitionWithConversationLease(
                        run.id,
                        run.conversationId,
                        authority,
                        "resumed",
                        {},
                        (current) => current,
                        20,
                      )
                    : await service.transition(run.id, "resumed");
              expect(changed).toBeDefined();
              if (changed?.target) changed.target.documentId = "mutated-after-acceptance";
              disconnectEvents();
              disconnectSnapshots();
            },
          );
          expect(events).toEqual([]);
          expect(snapshots).toEqual([]);
          await database.conversationAutomationStates.put({
            conversationId: run.conversationId,
            frozen: false,
            updatedAt: 20,
          });
        },
      );

      expect(events.map((event) => event.type)).toEqual([
        entry === "create" ? "created" : "resumed",
      ]);
      expect(snapshots[0]?.target?.documentId).toBe("document-1");
      expect(contexts).toEqual([null, null]);
      await service.transition(run.id, "aborted");
      expect(events).toHaveLength(1);
      expect(snapshots).toHaveLength(1);
    },
  );

  it("discards nested publications and preserves the cursor when the root rolls back", async () => {
    const database = createDatabase();
    const service = new RunService(database);
    const run = makeRun();
    await database.runs.add(run);
    const events: RunEvent[] = [];
    const snapshots: AgentRun[] = [];
    await service.subscribe(run.id, 0, (event) => events.push(event));
    service.subscribeSnapshots((snapshot) => snapshots.push(snapshot));

    await expect(
      database.transaction(
        "rw",
        [database.runs, database.runEvents, database.conversationAutomationStates],
        async () => {
          await database.transaction("rw", [database.runs, database.runEvents], async () => {
            await service.transition(run.id, "resumed");
            await service.transition(run.id, "paused");
          });
          expect(events).toEqual([]);
          expect(snapshots).toEqual([]);
          await database.conversationAutomationStates.put({
            conversationId: run.conversationId,
            frozen: true,
            updatedAt: 20,
          });
          throw new Error("intentional root rollback");
        },
      ),
    ).rejects.toThrow("intentional root rollback");

    expect(events).toEqual([]);
    expect(snapshots).toEqual([]);
    await expect(service.getRun(run.id)).resolves.toMatchObject({
      status: "paused",
      eventSequence: 0,
    });
    await service.transition(run.id, "resumed");
    expect(events.map((event) => event.sequence)).toEqual([1]);
    const persisted = await database.runEvents.toArray();
    expect(events).toEqual(persisted);
  });

  it("does not bind an independent database commit to a foreign rollback", async () => {
    const database = createDatabase();
    const foreign = createDatabase();
    const service = new RunService(database);
    const run = makeRun();
    await database.runs.add(run);
    const observed: unknown[] = [];
    service.subscribeSnapshots((snapshot) => {
      observed.push({ status: snapshot.status, context: Dexie.currentTransaction });
    });

    await expect(
      foreign.transaction("rw", [foreign.runs], async () => {
        await Dexie.waitFor(service.transition(run.id, "resumed"));
        expect(observed).toEqual([{ status: "running", context: null }]);
        throw new Error("foreign rollback");
      }),
    ).rejects.toThrow("foreign rollback");

    expect(observed).toHaveLength(1);
    await expect(service.getRun(run.id)).resolves.toMatchObject({ status: "running" });
  });

  it("keeps concurrent roots independent while each event sequence remains ordered", async () => {
    const database = createDatabase();
    const service = new RunService(database);
    const first = makeRun(),
      second = makeRun();
    await database.runs.bulkAdd([first, second]);
    const observed = new Map<string, number[]>();
    service.subscribeSnapshots((run, event) => {
      const sequence = observed.get(run.id) ?? [];
      sequence.push(event.sequence);
      observed.set(run.id, sequence);
    });
    await Promise.all(
      [first, second].map((run) =>
        database.transaction("rw", [database.runs, database.runEvents], async () => {
          await service.transition(run.id, "resumed");
          await service.transition(run.id, "paused");
        }),
      ),
    );
    expect(observed.get(first.id)).toEqual([1, 2]);
    expect(observed.get(second.id)).toEqual([1, 2]);
  });

  it("does not accept notifications for stale lease authority or failed writes", async () => {
    const database = createDatabase();
    const service = new RunService(database);
    const run = makeRun();
    await database.runs.add(run);
    const observer = vi.fn();
    service.subscribeSnapshots(observer);
    await expect(
      service.transitionWithConversationLease(
        run.id,
        run.conversationId,
        { owner: "missing", token: "missing" },
        "resumed",
      ),
    ).resolves.toBeUndefined();
    await expect(
      database.transaction("r", [database.runs, database.runEvents], () =>
        service.transition(run.id, "resumed"),
      ),
    ).rejects.toThrow();
    expect(observer).not.toHaveBeenCalled();
  });

  it("cleans up failed replay and lets a replacement subscription replay from its last cursor", async () => {
    const database = createDatabase();
    const onPublicationError = vi.fn();
    const service = new RunService(database, { onPublicationError });
    const run = makeRun();
    await database.runs.add(run);
    await service.transition(run.id, "resumed");
    const failedReplay = vi.fn(() => {
      throw new Error("replay failed");
    });
    await expect(service.subscribe(run.id, 0, failedReplay)).rejects.toThrow("replay failed");
    const failedLive = vi.fn(() => {
      throw new Error("live failed");
    });
    const stopFailed = await service.subscribe(run.id, 1, failedLive);
    await service.transition(run.id, "paused");
    const received: RunEvent[] = [];
    const stopReplacement = await service.subscribe(run.id, 1, (event) => received.push(event));
    stopFailed();
    await service.transition(run.id, "resumed");
    expect(received.map((event) => event.sequence)).toEqual([2, 3]);
    expect(failedReplay).toHaveBeenCalledOnce();
    expect(failedLive).toHaveBeenCalledOnce();
    stopReplacement();
  });

  it("deduplicates live events that commit while replay is starting", async () => {
    const database = createDatabase();
    const service = new RunService(database);
    const run = makeRun();
    await database.runs.add(run);
    await service.transition(run.id, "resumed");
    const received: RunEvent[] = [];
    const subscription = service.subscribe(run.id, 0, (event) => received.push(event));
    const transition = service.transition(run.id, "paused");
    const [disconnect] = await Promise.all([subscription, transition]);
    expect(received.map((event) => event.sequence)).toEqual([1, 2]);
    disconnect();
  });

  it("rejects replay inside a write transaction before registering the observer", async () => {
    const database = createDatabase();
    const service = new RunService(database);
    const run = makeRun();
    await database.runs.add(run);
    const observer = vi.fn();

    await database.transaction("rw", [database.runs, database.runEvents], async () => {
      await expect(service.subscribe(run.id, 0, observer)).rejects.toThrow(
        "Cannot subscribe to run replay inside a write transaction",
      );
    });
    await service.transition(run.id, "resumed");

    expect(observer).not.toHaveBeenCalled();
  });

  it.each([false, true])(
    "rejects replay from a readonly child of a write root without committing early (rollback=%s)",
    async (rollback) => {
      const database = createDatabase();
      const service = new RunService(database);
      const run = makeRun();
      await database.runs.add(run);
      const observer = vi.fn();
      const operation = database.transaction(
        "rw",
        [database.runs, database.runEvents],
        async () => {
          await service.transition(run.id, "resumed");
          await database.transaction("r", [database.runEvents], async () => {
            expect(Dexie.currentTransaction?.mode).toBe("readonly");
            await expect(service.subscribe(run.id, 0, observer)).rejects.toThrow(
              "Cannot subscribe to run replay inside a write transaction",
            );
          });
          await service.transition(run.id, "paused");
          if (rollback) throw new Error("rollback after rejected replay");
        },
      );
      if (rollback) await expect(operation).rejects.toThrow("rollback after rejected replay");
      else await operation;

      await expect(service.getRun(run.id)).resolves.toMatchObject({
        status: "paused",
        eventSequence: rollback ? 0 : 2,
      });
      await service.transition(run.id, "resumed");
      expect(observer).not.toHaveBeenCalled();
    },
  );

  it("isolates failed observers, reports them and continues accepted publications", async () => {
    const database = createDatabase();
    const onPublicationError = vi.fn(() => {
      throw new Error("diagnostic callback failed");
    });
    const service = new RunService(database, { onPublicationError });
    const run = makeRun();
    await database.runs.add(run);
    const brokenEventListener = vi.fn(() => {
      throw new Error("event observer failed");
    });
    await service.subscribe(run.id, 0, brokenEventListener);
    const events: RunEvent[] = [];
    const snapshots: AgentRun[] = [];
    await service.subscribe(run.id, 0, (event) => events.push(event));
    service.subscribeSnapshots(() => {
      throw new Error("snapshot observer failed");
    });
    service.subscribeSnapshots((snapshot) => snapshots.push(snapshot));

    await database.transaction("rw", [database.runs, database.runEvents], async () => {
      await service.transition(run.id, "resumed");
      await service.transition(run.id, "paused");
    });

    expect(events.map((event) => event.sequence)).toEqual([1, 2]);
    expect(snapshots.map((snapshot) => snapshot.status)).toEqual(["running", "paused"]);
    expect(brokenEventListener).toHaveBeenCalledOnce();
    expect(onPublicationError.mock.calls).toHaveLength(3);
    expect(onPublicationError).toHaveBeenCalledWith(expect.any(Error), {
      stage: "run-event-deliver",
      runId: run.id,
      eventId: expect.any(String),
      eventType: "resumed",
    });
    await expect(service.getRun(run.id)).resolves.toMatchObject({ status: "paused" });
  });

  it("does not commit an outer Dexie transaction prematurely when another transition holds the run lease", async () => {
    const database = createDatabase();
    const service = new RunService(database);
    const run = makeRun();
    await database.runs.add(run);

    // Start a standalone transition (acquires KeyedRunLease) and concurrently run an outer
    // Dexie transaction (mirroring stopOnce calling setActivity + transition("aborted")).
    const first = service.transition(run.id, "resumed");
    const stopTx = database.transaction("rw", [database.runs, database.runEvents], async () => {
      await service.transition(run.id, "activity_changed", {
        phase: "stopping",
        detail: "正在结束当前任务",
      });
      await service.transition(run.id, "aborted", { kind: "user", code: "USER_STOPPED" });
    });

    await expect(stopTx).resolves.toBeUndefined();
    await first.catch(() => undefined);
    await expect(service.getRun(run.id)).resolves.toMatchObject({ status: "aborted" });
  });
});
