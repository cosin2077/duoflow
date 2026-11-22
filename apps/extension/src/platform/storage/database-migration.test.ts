import "fake-indexeddb/auto";

import { afterEach, describe, expect, it } from "vitest";

import { WebAssistDatabase } from "./database";

const databases: WebAssistDatabase[] = [];

afterEach(async () => {
  await Promise.all(databases.splice(0).map((database) => database.delete()));
});

describe("database schema", () => {
  it("opens the current store map without a historical upgrade chain", async () => {
    const database = new WebAssistDatabase(`web-assist-current-${crypto.randomUUID()}`);
    databases.push(database);
    await database.open();

    expect(database.verno).toBe(29);
    expect(database.tables.map(({ name }) => name)).toEqual(
      expect.arrayContaining([
        "toolVariables",
        "pageAnnotations",
        "annotationOperations",
        "subAgentRuns",
        "reflectionLogs",
      ]),
    );
    expect(database.tables.map(({ name }) => name)).not.toContain("lifecycleHookStates");
    expect(database.toolVariables.schema.indexes.map(({ keyPath }) => keyPath)).toContain(
      "conversationId",
    );
  });
});
