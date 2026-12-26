import "fake-indexeddb/auto";
import { CanonicalMessageSchema, ConversationSchema, createId } from "@duoflow/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { DuoFlowDatabase } from "./database";
import { ConversationRepository } from "./repositories";

const databases: DuoFlowDatabase[] = [];

afterEach(async () => {
  await Promise.all(databases.splice(0).map((database) => database.delete()));
});

describe("database schema", () => {
  it("opens the v3 store map with ordered message cursor index and textBlobs pool", async () => {
    const database = new DuoFlowDatabase(`web-assist-current-${crypto.randomUUID()}`);
    databases.push(database);
    await database.open();

    expect(database.verno).toBe(3);
    expect(database.tables.map(({ name }) => name)).toEqual(
      expect.arrayContaining([
        "toolVariables",
        "pageAnnotations",
        "annotationOperations",
        "subAgentRuns",
        "reflectionLogs",
        "textBlobs",
      ]),
    );
    expect(database.tables.map(({ name }) => name)).not.toContain("lifecycleHookStates");
    expect(database.toolVariables.schema.indexes.map(({ keyPath }) => keyPath)).toContain(
      "conversationId",
    );
    expect(database.messages.schema.indexes.map(({ name }) => name)).toContain(
      "[conversationId+seq]",
    );
  });
});

it("joins legacy and split rows, reuses unchanged order and isolates aborted or concurrent edits", async () => {
  const name = "order-" + crypto.randomUUID();
  const db = new DuoFlowDatabase(name),
    other = new DuoFlowDatabase(name);
  databases.push(db);
  await db.open();
  const row = ConversationSchema.parse({
    id: createId("conversation"),
    title: "test",
    createdAt: 1,
    updatedAt: 2,
    revision: 1,
    messageIds: Array.from({ length: 300 }, () => createId("message")),
  });
  const raw = db.backendDB();
  await new Promise<void>((ok, fail) => {
    const tx = raw.transaction("conversations", "readwrite");
    tx.objectStore("conversations").put(row);
    tx.oncomplete = () => ok();
    tx.onabort = () => fail(tx.error);
  });
  try {
    expect(await db.conversations.get(row.id)).toEqual(row);
    await db.conversations.put(row);
    const order = await db.table("conversationOrder").get(row.id);
    expect(order.ids).toEqual(row.messageIds);
    await db.conversations.put({ ...row, revision: 2 });
    expect((await db.table("conversationOrder").get(row.id)).token).toEqual(order.token);
    expect(
      (await db.conversations.orderBy("updatedAt").reverse().limit(2).toArray())[0]?.messageIds,
    ).toEqual(row.messageIds);
    expect((await db.conversations.toArray())[0]?.messageIds).toEqual(row.messageIds);
    const reversed = { ...row, messageIds: row.messageIds.toReversed() };
    await expect(
      db.transaction("rw", db.conversations, async () => {
        await db.conversations.put(reversed);
        throw Error("rollback");
      }),
    ).rejects.toThrow("rollback");
    expect((await db.conversations.bulkGet([row.id]))[0]?.messageIds).toEqual(row.messageIds);
    await other.conversations.put(reversed);
    expect(await db.conversations.get(row.id)).toEqual(reversed);
    await db.conversations.delete(row.id);
    expect(await db.table("conversationOrder").count()).toBe(0);
  } finally {
    other.close();
  }
});

it("invalidates transcript reads across connections even without a header revision bump", async () => {
  const name = "cache-" + crypto.randomUUID();
  const db = new DuoFlowDatabase(name),
    other = new DuoFlowDatabase(name);
  databases.push(db);
  const id = createId("conversation");
  const messages = Array.from({ length: 260 }, () =>
    CanonicalMessageSchema.parse({
      id: createId("message"),
      conversationId: id,
      role: "assistant",
      content: "x",
      createdAt: 1,
      updatedAt: 1,
    }),
  );
  const repo = new ConversationRepository(db);
  try {
    await repo.save(
      {
        id,
        title: "test",
        createdAt: 1,
        updatedAt: 1,
        revision: 1,
        messageIds: messages.map((x) => x.id),
      },
      messages,
    );
    const first = (await repo.get(id))!;
    first.messages[0]!.artifactIds.push(createId("artifact"));
    expect((await repo.get(id))!.messages[0]!.artifactIds).toEqual([]);
    await other.messages.put({ ...messages[0]!, content: "other" });
    expect((await repo.get(id))!.messages[0]!.content).toBe("other");
  } finally {
    other.close();
  }
});
