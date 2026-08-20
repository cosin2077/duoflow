import "fake-indexeddb/auto";

import { AgentRunSchema, createId, RunEventSchema } from "@web-assist/contracts";
import { afterEach, describe, expect, it } from "vitest";

import { WebAssistDatabase } from "./database";
import { commitRunTransition } from "./transactions";

const databases: WebAssistDatabase[] = [];

function createDatabase() {
  const database = new WebAssistDatabase(`web-assist-test-${crypto.randomUUID()}`);
  databases.push(database);
  return database;
}

function makeRun(eventSequence = 1) {
  const now = Date.now();
  return AgentRunSchema.parse({
    id: createId("run"),
    sessionId: createId("session"),
    conversationId: createId("conversation"),
    mode: "autonomous",
    status: "paused",
    revision: 1,
    eventSequence,
    createdAt: now,
    updatedAt: now,
  });
}

afterEach(async () => {
  await Promise.all(databases.splice(0).map((database) => database.delete()));
});

describe("run transactions", () => {
  it("commits a run snapshot and matching event atomically", async () => {
    const database = createDatabase();
    const run = makeRun();
    const event = RunEventSchema.parse({
      id: createId("event"),
      runId: run.id,
      sequence: 1,
      type: "created",
      payload: {},
      createdAt: run.createdAt,
    });

    await commitRunTransition(database, run, event);

    expect(await database.runs.get(run.id)).toEqual(run);
    expect(await database.runEvents.where("runId").equals(run.id).toArray()).toEqual([event]);
  });

  it("writes neither record when the event belongs to another run", async () => {
    const database = createDatabase();
    const run = makeRun();
    const event = RunEventSchema.parse({
      id: createId("event"),
      runId: createId("run"),
      sequence: 1,
      type: "created",
      payload: {},
      createdAt: run.createdAt,
    });

    await expect(commitRunTransition(database, run, event)).rejects.toThrow(
      "Run event does not match its snapshot",
    );
    expect(await database.runs.count()).toBe(0);
    expect(await database.runEvents.count()).toBe(0);
  });
});
