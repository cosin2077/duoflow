import "fake-indexeddb/auto";

import {
  type AgentRun,
  AgentRunSchema,
  createId,
  type RunEvent,
  ToolCallSchema,
} from "@web-assist/contracts";
import { afterEach, describe, expect, it } from "vitest";

import { WebAssistDatabase } from "../../platform/storage/database";
import { AgentSupervisor } from "./supervisor";

const databases: WebAssistDatabase[] = [];

function createDatabase() {
  const database = new WebAssistDatabase(`web-assist-supervisor-${crypto.randomUUID()}`);
  databases.push(database);
  return database;
}

function makeRun(status: "paused" | "waiting_tool" = "paused"): AgentRun {
  return AgentRunSchema.parse({
    id: createId("run"),
    sessionId: createId("session"),
    conversationId: createId("conversation"),
    mode: "guarded",
    status,
    target: {
      tabId: 7,
      frameId: 0,
      documentId: "document-before-restart",
      url: "https://example.test/",
    },
    revision: 1,
    eventSequence: 0,
    createdAt: 10,
    updatedAt: 10,
  });
}

afterEach(async () => {
  await Promise.all(databases.splice(0).map((database) => database.delete()));
});

describe("AgentSupervisor", () => {
  it("rehydrates a dispatched non-replayable write as uncertain", async () => {
    const database = createDatabase();
    const run = makeRun("waiting_tool");
    const tool = ToolCallSchema.parse({
      id: createId("tool"),
      runId: run.id,
      name: "form_submit",
      arguments: {},
      capability: {
        scope: "network",
        effect: "external-write",
        risk: "high",
        executor: "content",
        replay: "never",
        permissions: [],
      },
      definitionDigest: "0".repeat(64),
      status: "dispatched",
      idempotencyKey: "submit-once",
      createdAt: 10,
      updatedAt: 10,
    });
    await database.runs.put(run);
    await database.toolCalls.put(tool);

    const supervisor = await AgentSupervisor.open(database);

    await expect(supervisor.getRun(run.id)).resolves.toMatchObject({
      status: "uncertain",
      eventSequence: 1,
      revision: 2,
    });
    await expect(database.runEvents.where("runId").equals(run.id).first()).resolves.toMatchObject({
      type: "uncertain",
      payload: { toolCallId: tool.id },
    });
  });

  it("rehydrates an active run after the service worker is reconstructed", async () => {
    const database = createDatabase();
    const run = AgentRunSchema.parse({ ...makeRun(), status: "running" });
    await database.runs.put(run);

    const supervisor = await AgentSupervisor.open(database);

    await expect(supervisor.getRun(run.id)).resolves.toMatchObject({ status: "running" });
  });

  it("serializes concurrent commands for the same run", async () => {
    const database = createDatabase();
    const run = makeRun();
    await database.runs.put(run);
    const supervisor = await AgentSupervisor.open(database);

    const resumed = supervisor.transition(run.id, "resumed");
    const paused = supervisor.transition(run.id, "paused");
    await Promise.all([resumed, paused]);

    await expect(supervisor.getRun(run.id)).resolves.toMatchObject({
      status: "paused",
      eventSequence: 2,
      revision: 3,
    });
  });

  it("replays events from a cursor and then emits committed live events", async () => {
    const database = createDatabase();
    const run = makeRun();
    await database.runs.put(run);
    const supervisor = await AgentSupervisor.open(database);
    await supervisor.transition(run.id, "resumed");
    const received: RunEvent[] = [];

    const unsubscribe = await supervisor.subscribe(run.id, 0, (event) => received.push(event));
    await supervisor.transition(run.id, "paused");

    expect(received.map((event) => event.sequence)).toEqual([1, 2]);
    unsubscribe();
    await supervisor.transition(run.id, "resumed");
    expect(received.map((event) => event.sequence)).toEqual([1, 2]);
  });

  it("persists aborts so a later supervisor observes the terminal state", async () => {
    const database = createDatabase();
    const run = makeRun();
    await database.runs.put(run);
    const first = await AgentSupervisor.open(database);
    await first.transition(run.id, "aborted", { source: "user" });

    const reconstructed = await AgentSupervisor.open(database);

    await expect(reconstructed.getRun(run.id)).resolves.toMatchObject({ status: "aborted" });
  });

  it("persists detailed activity so worker reconstruction retains the current phase", async () => {
    const database = createDatabase();
    const run = makeRun("waiting_tool");
    await database.runs.put(run);
    const first = await AgentSupervisor.open(database);

    await first.setActivity(run.id, "tool", "page_snapshot");
    const reconstructed = await AgentSupervisor.open(database);

    await expect(reconstructed.getRun(run.id)).resolves.toMatchObject({
      status: "waiting_tool",
      activity: { phase: "tool", detail: "page_snapshot" },
    });
    await expect(database.runEvents.where("runId").equals(run.id).first()).resolves.toMatchObject({
      type: "activity_changed",
      payload: { phase: "tool", detail: "page_snapshot" },
    });
  });

  it("publishes committed run snapshots until the subscriber disconnects", async () => {
    const database = createDatabase();
    const run = makeRun();
    await database.runs.put(run);
    const supervisor = await AgentSupervisor.open(database);
    const snapshots: AgentRun[] = [];
    const unsubscribe = supervisor.subscribeSnapshots((snapshot) => snapshots.push(snapshot));

    await supervisor.transition(run.id, "resumed");
    unsubscribe();
    await supervisor.transition(run.id, "paused");

    expect(snapshots).toHaveLength(1);
    expect(snapshots[0]).toMatchObject({ status: "running", eventSequence: 1 });
  });
});
