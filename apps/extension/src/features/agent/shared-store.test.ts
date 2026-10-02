import "fake-indexeddb/auto";

import { ConversationSchema, createId } from "@web-assist/contracts";
import { afterEach, describe, expect, it } from "vitest";

import { WebAssistDatabase } from "../../platform/storage/database";
import {
  SHARED_STORE_DATABASE_KEY,
  SharedMemoActionSchema,
  SharedStoreActionSchema,
  SharedStoreService,
} from "./shared-store";

const databases: WebAssistDatabase[] = [];

function setup(now = 100) {
  const database = new WebAssistDatabase(`shared-store-${crypto.randomUUID()}`);
  databases.push(database);
  return { database, service: new SharedStoreService(database, () => now) };
}

const approved = { surface: "agent" as const, approvalGranted: true };
const createData = (
  service: SharedStoreService,
  key: string,
  value: unknown,
  namespace = "global",
) =>
  service.executeData(
    { action: "set", key, value, namespace, expectedRevision: null, confirmed: true },
    approved,
  );
const createMemo = (
  service: SharedStoreService,
  title: string,
  content: string,
  namespace = "global",
) =>
  service.executeMemo(
    { action: "save", title, content, namespace, expectedRevision: null, confirmed: true },
    approved,
  );

afterEach(async () => {
  await Promise.all(databases.splice(0).map((database) => database.delete()));
});

describe("SharedStoreService", () => {
  it("keeps JSON types and memo text across namespaces in one dedicated store row", async () => {
    const { database, service } = setup();
    expect(
      await createData(service, "progress", { done: ["a"], count: 0, ready: false }),
    ).toMatchObject({ ok: true });
    expect(await createMemo(service, "handoff", "Continue at b", "task:batch_1")).toMatchObject({
      ok: true,
    });
    await database.globalState.put({ key: "theme", value: "internal setting", updatedAt: 1 });

    await expect(service.executeData({ action: "get", key: "progress" })).resolves.toMatchObject({
      found: true,
      value: { done: ["a"], count: 0, ready: false },
    });
    await expect(
      service.executeMemo({ action: "get", title: "handoff", namespace: "task:batch_1" }),
    ).resolves.toMatchObject({
      found: true,
      content: "Continue at b",
    });
    await expect(service.executeData({ action: "list" })).resolves.toMatchObject({
      total: 1,
      items: [{ key: "progress" }],
    });
    await expect(database.globalState.get("web-assist:shared-store")).resolves.toMatchObject({
      value: {
        data: { global: { progress: expect.any(Object) } },
        memos: { "task:batch_1": { handoff: expect.any(Object) } },
      },
    });
  });

  it("migrates only the documented legacy JSON tree and archived memo rows once", async () => {
    const { database, service } = setup();
    await database.globalState.bulkPut([
      {
        key: "web-assist:global-json:v1",
        value: {
          global: {
            progress: {
              description: "batch progress",
              revision: 2,
              updatedAt: 20,
              value: { done: ["a"] },
              size: 12,
            },
            privateData: {
              description: "private",
              revision: 1,
              updatedAt: 21,
              value: { token: "must not migrate" },
              size: 30,
            },
            _meta: {
              description: "workspace metadata",
              revision: 1,
              updatedAt: 1,
              value: { description: "root" },
              size: 18,
            },
          },
          "task:batch_1": {
            checkpoint: {
              description: "resume point",
              revision: 3,
              updatedAt: 22,
              value: "step 4",
              size: 8,
            },
          },
        },
        updatedAt: 22,
      },
      {
        key: "memo:handoff",
        value: {
          title: "handoff",
          description: "resume",
          content: "Continue at step 4",
          updatedAt: 23,
        },
        updatedAt: 23,
      },
      { key: "theme", value: "dark", updatedAt: 24 },
      { key: "agent-home:profile", value: { title: "not shared data" }, updatedAt: 25 },
    ]);

    const allData = await service.executeData({ action: "list" });
    expect(allData).toMatchObject({ total: 2 });
    expect(allData).toMatchObject({
      items: expect.arrayContaining([
        expect.objectContaining({ key: "progress", description: "batch progress" }),
      ]),
    });
    await expect(
      service.executeData({ action: "list", namespace: "task:batch_1" }),
    ).resolves.toMatchObject({
      total: 1,
      items: [{ key: "checkpoint" }],
    });
    await expect(service.executeMemo({ action: "list" })).resolves.toMatchObject({
      total: 1,
      items: [{ title: "handoff", description: "resume" }],
    });
    await expect(service.executeData({ action: "get", key: "privateData" })).resolves.toMatchObject(
      { found: false },
    );
    await expect(service.executeData({ action: "get", key: "theme" })).resolves.toMatchObject({
      found: false,
    });
    await expect(database.globalState.get("web-assist:global-json:v1")).resolves.toBeDefined();
    await expect(database.globalState.get("memo:handoff")).resolves.toBeDefined();
    await expect(database.globalState.get("theme")).resolves.toMatchObject({ value: "dark" });
    await expect(database.globalState.get(SHARED_STORE_DATABASE_KEY)).resolves.toMatchObject({
      value: {
        data: { global: { progress: expect.any(Object) } },
        memos: { global: { handoff: expect.any(Object) } },
      },
    });

    const progress = await service.executeData({ action: "get", key: "progress" });
    if (!progress || typeof progress !== "object" || !("revision" in progress))
      throw new Error("missing migrated revision");
    await expect(
      service.executeData(
        {
          action: "delete",
          key: "progress",
          expectedRevision: progress.revision as string,
          confirmed: true,
        },
        approved,
      ),
    ).resolves.toMatchObject({ ok: true });
    await expect(
      service.executeData({ action: "list", namespace: "global" }),
    ).resolves.toMatchObject({ total: 0 });
    await expect(
      database.globalState.get("web-assist:shared-store:migration-v1"),
    ).resolves.toMatchObject({ value: { completedAt: 100 } });

    await database.globalState.delete(SHARED_STORE_DATABASE_KEY);
    await expect(
      service.executeData({ action: "list", namespace: "global" }),
    ).resolves.toMatchObject({ total: 0 });
  });

  it("matches upstream reserved names while allowing ordinary inherited memo names", async () => {
    const { service } = setup();
    expect(
      SharedStoreActionSchema.safeParse({
        action: "set",
        key: "constructor",
        value: 1,
        expectedRevision: null,
      }).success,
    ).toBe(false);
    expect(
      SharedMemoActionSchema.safeParse({
        action: "save",
        title: "prototype",
        content: "x",
        expectedRevision: null,
      }).success,
    ).toBe(false);
    const input = SharedMemoActionSchema.parse({
      action: "save",
      title: "toString",
      content: "safe",
      expectedRevision: null,
      confirmed: true,
    });
    await expect(service.executeMemo(input, approved)).resolves.toMatchObject({
      ok: true,
      title: "toString",
    });
    await expect(service.executeMemo({ action: "get", title: "toString" })).resolves.toMatchObject({
      found: true,
      content: "safe",
    });
  });

  it("requires confirmation, exact revisions, and preserves the old value on a stale mutation", async () => {
    const { service } = setup();
    const pending = await service.executeData({
      action: "set",
      key: "item",
      value: 1,
      expectedRevision: null,
    });
    expect(pending).toMatchObject({ need_confirmation: true });
    const first = await createData(service, "item", 1);
    if (!first || typeof first !== "object" || !("revision" in first))
      throw new Error("missing revision");
    expect(
      await service.executeData(
        { action: "set", key: "item", value: 2, expectedRevision: null, confirmed: true },
        approved,
      ),
    ).toMatchObject({ code: "revision_conflict" });
    const changed = await service.executeData(
      {
        action: "set",
        key: "item",
        value: 2,
        expectedRevision: first.revision as string,
        confirmed: true,
      },
      approved,
    );
    expect(changed).toMatchObject({ ok: true });
    expect(
      await service.executeData(
        {
          action: "delete",
          key: "item",
          expectedRevision: first.revision as string,
          confirmed: true,
        },
        approved,
      ),
    ).toMatchObject({ code: "revision_conflict" });
    await expect(service.executeData({ action: "get", key: "item" })).resolves.toMatchObject({
      value: 2,
    });
  });

  it("rejects read-only writes, invalid JSON and likely credential fields", async () => {
    const { service } = setup();
    await expect(
      service.executeData(
        { action: "set", key: "blocked", value: 1, expectedRevision: null, confirmed: true },
        { readOnly: true, ...approved },
      ),
    ).resolves.toMatchObject({ code: "policy_denied" });
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    await expect(createData(service, "circular", circular)).resolves.toMatchObject({
      code: "invalid_value",
    });
    let getterCalled = false;
    const getter = Object.defineProperty({}, "value", {
      enumerable: true,
      get: () => {
        getterCalled = true;
        return 1;
      },
    });
    await expect(createData(service, "getter", getter)).resolves.toMatchObject({
      code: "invalid_value",
    });
    expect(getterCalled).toBe(false);
    await expect(
      createData(service, "config", { nested: { access_token: "private" } }),
    ).resolves.toMatchObject({ code: "private_credential_required" });
    await expect(createData(service, "token", "private")).resolves.toMatchObject({
      code: "private_credential_required",
    });
  });

  it("searches memo bodies without returning them in list results and pages Unicode safely", async () => {
    const { service } = setup();
    await createMemo(service, "emoji", "a😀b and distinctive phrase");
    await expect(service.executeMemo({ action: "list" })).resolves.toMatchObject({
      items: [{ title: "emoji", description: "" }],
    });
    const search = await service.executeMemo({ action: "search", query: "distinctive" });
    expect(search).toMatchObject({
      total: 1,
      items: [{ title: "emoji", snippet: expect.stringContaining("distinctive") }],
    });
    const first = await service.executeMemo({ action: "get", title: "emoji", offset: 0, limit: 2 });
    expect(first).toMatchObject({ content: "a😀", nextOffset: 3 });
    await expect(
      service.executeMemo({ action: "get", title: "emoji", offset: 3, limit: 2 }),
    ).resolves.toMatchObject({ content: "b ", nextOffset: 5 });
  });

  it("uses bounded JSON pointer reads and rejects malformed pointers", async () => {
    const { service } = setup();
    await createData(service, "tree", { "a/b": { "~node": [0, 1, 2] } });
    await expect(
      service.executeData({
        action: "get",
        key: "tree",
        pointer: "/a~1b/~0node",
        offset: 1,
        limit: 1,
      }),
    ).resolves.toMatchObject({ value: [1], offset: 1, total: 3, partial: true, nextOffset: 2 });
    await expect(
      service.executeData({ action: "get", key: "tree", pointer: "/bad~2" }),
    ).resolves.toMatchObject({ code: "invalid_arguments" });
    await expect(
      service.executeData({ action: "get", key: "tree", pointer: "/absent" }),
    ).resolves.toMatchObject({ code: "not_found" });
  });

  it("enforces item and aggregate quotas without evicting existing data", async () => {
    const { service } = setup();
    for (let index = 0; index < 6; index += 1) {
      expect(await createData(service, `item${index}`, "x".repeat(500_000))).toMatchObject({
        ok: true,
      });
    }
    await expect(createData(service, "overflow", "x".repeat(500_000))).resolves.toMatchObject({
      code: "storage_quota_exceeded",
    });
    await expect(service.executeData({ action: "list" })).resolves.toMatchObject({ total: 6 });
    await expect(service.executeData({ action: "get", key: "item0" })).resolves.toMatchObject({
      value: "x".repeat(500_000),
    });
    await expect(createMemo(service, "too-large", "x".repeat(530_000))).resolves.toMatchObject({
      code: "too_large",
    });
  });

  it("links memo-only task namespaces to the current conversation and requires a live lease", async () => {
    const { database, service } = setup();
    const conversation = ConversationSchema.parse({
      id: createId("conversation"),
      title: "handoff",
      messageIds: [],
      createdAt: 1,
      updatedAt: 1,
      revision: 1,
    });
    await database.conversations.put(conversation);
    const context = { ...approved, conversationId: conversation.id, verifyLease: async () => true };
    const saved = await service.executeMemo(
      {
        action: "save",
        title: "handoff",
        namespace: "task:handoff",
        content: "next step",
        expectedRevision: null,
        confirmed: true,
      },
      context,
    );
    expect(saved).toMatchObject({ ok: true });
    await expect(database.conversations.get(conversation.id)).resolves.toMatchObject({
      sharedTaskId: "handoff",
    });

    const another = ConversationSchema.parse({ ...conversation, id: createId("conversation") });
    await database.conversations.put(another);
    await expect(
      service.executeData(
        { action: "link_task", namespace: "task:handoff", confirmed: true },
        { ...context, conversationId: another.id, verifyLease: async () => false },
      ),
    ).resolves.toMatchObject({ code: "task_link_failed" });
    await expect(database.conversations.get(another.id)).resolves.not.toHaveProperty(
      "sharedTaskId",
    );
  });
});
