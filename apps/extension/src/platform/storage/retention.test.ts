import "fake-indexeddb/auto";

import {
  AgentRunSchema,
  type ConversationId,
  createId,
  RunEventSchema,
  type RunId,
  RuntimeEventEnvelopeSchema,
  type SessionId,
} from "@web-assist/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { WebAssistDatabase, withTransientDatabase } from "./database";
import { pruneDatabaseEventLogs } from "./retention";

const databases: WebAssistDatabase[] = [];

afterEach(async () => {
  await Promise.all(databases.splice(0).map((db) => db.delete()));
});

describe("database retention & transient connections", () => {
  it("caps runtimeEvents to the newest rows and deletes orphaned runEvents only", async () => {
    const db = new WebAssistDatabase(`web-assist-retention-${crypto.randomUUID()}`);
    databases.push(db);

    const convId = createId("conversation") as ConversationId;
    const liveRunId = createId("run") as RunId;
    const deletedRunId = createId("run") as RunId;

    await db.runs.put(
      AgentRunSchema.parse({
        id: liveRunId,
        sessionId: createId("session") as SessionId,
        conversationId: convId,
        contextScope: "unbound",
        mode: "guarded",
        status: "completed",
        providerProfileId: "p1",
        providerModel: "gpt-4o",
        revision: 1,
        eventSequence: 1,
        createdAt: 1_000,
        updatedAt: 1_000,
      }),
    );

    await db.runEvents.bulkPut([
      RunEventSchema.parse({
        id: createId("event"),
        runId: liveRunId,
        sequence: 1,
        type: "created",
        payload: {},
        createdAt: 1_000,
      }),
      RunEventSchema.parse({
        id: createId("event"),
        runId: deletedRunId,
        sequence: 1,
        type: "created",
        payload: {},
        createdAt: 1_000,
      }),
    ]);

    for (let i = 1; i <= 5; i += 1) {
      await db.runtimeEvents.put(
        RuntimeEventEnvelopeSchema.parse({
          id: `evt_${i}`,
          type: "runtime.task.changed",
          sequence: i,
          source: "test",
          scopeKey: "global",
          scope: {},
          payload: {},
          createdAt: i * 1_000,
        }),
      );
    }

    const result = await pruneDatabaseEventLogs(db, { maxRuntimeEvents: 2 });
    expect(result).toEqual({
      removedRuntimeEvents: 3,
      removedOrphanRunEvents: 1,
    });

    const remainingRuntimeIds = (await db.runtimeEvents.orderBy("createdAt").toArray()).map(
      (event) => event.id,
    );
    expect(remainingRuntimeIds).toEqual(["evt_4", "evt_5"]);
    expect(await db.runEvents.count()).toBe(1);
    expect((await db.runEvents.toArray())[0]?.runId).toBe(liveRunId);
  });

  it("closes transient connections in finally", async () => {
    const name = `web-assist-transient-${crypto.randomUUID()}`;
    let openedRef: WebAssistDatabase | undefined;
    const count = await withTransientDatabase(async (db) => {
      openedRef = db;
      return db.runs.count();
    }, name);
    expect(count).toBe(0);
    expect(openedRef?.isOpen()).toBe(false);
    await new WebAssistDatabase(name).delete();
  });
});
