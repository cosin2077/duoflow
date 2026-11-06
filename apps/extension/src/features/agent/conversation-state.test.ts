import "fake-indexeddb/auto";
import { afterEach, describe, expect, it } from "vitest";
import { WebAssistDatabase } from "../../platform/storage/database";
import {
  CONVERSATION_STATE_MAX_VALUE_CHARS,
  CONVERSATION_STATE_TTL_MS,
  ConversationStateStore,
} from "./conversation-state";

const databases: WebAssistDatabase[] = [];

function createDatabase() {
  const database = new WebAssistDatabase(`conversation-state-${crypto.randomUUID()}`);
  databases.push(database);
  return database;
}

afterEach(async () => {
  await Promise.all(databases.splice(0).map((database) => database.delete()));
});

describe("ConversationStateStore", () => {
  it("enforces the serialized value boundary and rejects reserved or non-JSON values", async () => {
    const store = new ConversationStateStore(createDatabase());
    const exactLimit = "x".repeat(CONVERSATION_STATE_MAX_VALUE_CHARS - 2);

    await expect(store.save("conversation-a", "exact", exactLimit)).resolves.toMatchObject({
      ok: true,
      size: CONVERSATION_STATE_MAX_VALUE_CHARS,
    });
    await expect(
      store.save("conversation-a", "oversized", "x".repeat(CONVERSATION_STATE_MAX_VALUE_CHARS - 1)),
    ).resolves.toMatchObject({
      ok: false,
      error: `值过大(${CONVERSATION_STATE_MAX_VALUE_CHARS + 1} 字符 > ${CONVERSATION_STATE_MAX_VALUE_CHARS} 字符)`,
    });

    for (const name of ["__proto__", "prototype", "constructor"]) {
      await expect(store.save("conversation-a", name, true)).resolves.toMatchObject({
        ok: false,
        error: `变量名 ${name} 为保留名，无法保存`,
      });
    }

    const circular: { self?: unknown } = {};
    circular.self = circular;
    await expect(store.save("conversation-a", "circular", circular)).resolves.toMatchObject({
      ok: false,
      error: "值必须 JSON 可序列化（不含函数/循环引用）",
    });
    await expect(store.save("conversation-a", "undefined", undefined)).resolves.toMatchObject({
      ok: false,
      error: "值必须 JSON 可序列化（不含函数/循环引用）",
    });

    await expect(store.load("conversation-a")).resolves.toMatchObject({
      ok: true,
      found: true,
      keys: ["exact"],
    });
  });

  it("keeps a value at the exact TTL boundary and removes it after expiry", async () => {
    let now = 1_000;
    const database = createDatabase();
    const store = new ConversationStateStore(database, () => now);
    await store.save("conversation-a", "cursor", { offset: 4 });

    now += CONVERSATION_STATE_TTL_MS;
    await expect(store.get("conversation-a", "cursor")).resolves.toMatchObject({
      value: { offset: 4 },
    });
    now += 1;
    await expect(store.get("conversation-a", "cursor")).resolves.toBeUndefined();
    await expect(database.toolVariables.count()).resolves.toBe(0);
  });

  it("evicts the oldest record transactionally and preserves values when a budget cannot fit", async () => {
    let now = 1_000;
    const database = createDatabase();
    const store = new ConversationStateStore(database, () => now);
    for (let index = 0; index < 5; index += 1) {
      now += 1;
      const result = await store.save("conversation-a", `value_${index}`, "x".repeat(220_000));
      if (index === 4) expect(result).toMatchObject({ ok: true, evicted: ["value_0"] });
    }

    const beforeRejectedWrite = await store.load("conversation-a");
    await expect(store.save("conversation-a", "cannot_fit", true, 1)).resolves.toEqual({
      ok: false,
      error: "会话状态超出容量限制",
    });
    await expect(store.load("conversation-a")).resolves.toEqual(beforeRejectedWrite);
    await expect(store.load("conversation-b")).resolves.toMatchObject({ found: false, keys: [] });
  });
});
