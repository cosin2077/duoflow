import "fake-indexeddb/auto";

import Dexie from "dexie";
import { afterEach, describe, expect, it } from "vitest";

import { toolVariableRecordId, WebAssistDatabase } from "./database";

const databases: WebAssistDatabase[] = [];

afterEach(async () => {
  await Promise.all(databases.splice(0).map((database) => database.delete()));
});

describe("database migrations", () => {
  it("merges legacy run variables and Hook state into conversation state", async () => {
    const name = `web-assist-v23-${crypto.randomUUID()}`;
    const runA = "run_a";
    const runB = "run_b";
    const conversationId = "conversation_shared";
    const legacy = new Dexie(name);
    legacy.version(23).stores({
      runs: "id,status,updatedAt",
      toolVariables: "id,runId,[runId+key],updatedAt",
      lifecycleHookStates: "[conversationId+name],conversationId,savedAt",
    });
    await legacy.open();
    await legacy.table("runs").bulkPut([
      { id: runA, conversationId },
      { id: runB, conversationId },
    ]);
    await legacy.table("toolVariables").bulkPut([
      { id: `${runA}:cursor`, runId: runA, key: "cursor", value: { page: 1 }, updatedAt: 4 },
      { id: `${runB}:cursor`, runId: runB, key: "cursor", value: { page: 2 }, updatedAt: 6 },
      { id: `${runA}:queue`, runId: runA, key: "queue", value: ["next"], updatedAt: 5 },
    ]);
    await legacy.table("lifecycleHookStates").put({
      conversationId,
      name: "cursor",
      value: { page: 3 },
      savedAt: 7,
      size: 10,
    });
    legacy.close();

    const upgraded = new WebAssistDatabase(name);
    databases.push(upgraded);
    await upgraded.open();

    await expect(upgraded.toolVariables.toArray()).resolves.toEqual([
      {
        id: toolVariableRecordId(conversationId, "cursor"),
        conversationId,
        key: "cursor",
        value: { page: 3 },
        updatedAt: 7,
      },
      {
        id: toolVariableRecordId(conversationId, "queue"),
        conversationId,
        key: "queue",
        value: ["next"],
        updatedAt: 5,
      },
    ]);
    expect(upgraded.tables.map(({ name: tableName }) => tableName)).not.toContain(
      "lifecycleHookStates",
    );
  });
});
