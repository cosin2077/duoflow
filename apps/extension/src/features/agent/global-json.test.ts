import "fake-indexeddb/auto";

import { ConversationSchema, createId } from "@web-assist/contracts";
import { afterEach, describe, expect, it } from "vitest";

import { WebAssistDatabase } from "../../platform/storage/database";
import {
  GlobalJsonActionSchema,
  GlobalJsonFileSystem,
  globalJsonDirectoryPrompt,
} from "./global-json";
import { withGlobalStateMutationLock } from "./global-state-mutation-lock";
import { ToolStateService } from "./state-tools";

const databases: WebAssistDatabase[] = [];

function setup() {
  const database = new WebAssistDatabase(`global-json-${crypto.randomUUID()}`);
  databases.push(database);
  return { database, service: new GlobalJsonFileSystem(database, () => 100) };
}

function action(value: unknown) {
  return GlobalJsonActionSchema.parse(value);
}

const context = {
  site: "https://example.test/article",
  conversationId: createId("conversation"),
  surface: "agent" as const,
};

afterEach(async () => {
  await Promise.all(databases.splice(0).map((database) => database.delete()));
});

describe("GlobalJsonFileSystem", () => {
  it("aborts a queued JSON mutation before it changes storage", async () => {
    const { database, service } = setup();
    let enteredLock!: () => void;
    let releaseLock!: () => void;
    const entered = new Promise<void>((resolve) => {
      enteredLock = resolve;
    });
    const hold = new Promise<void>((resolve) => {
      releaseLock = resolve;
    });
    const held = withGlobalStateMutationLock(database, {}, async () => {
      enteredLock();
      await hold;
    });
    await entered;

    const controller = new AbortController();
    let checks = 0;
    let reachedQueuedCheck!: () => void;
    const queuedCheck = new Promise<void>((resolve) => {
      reachedQueuedCheck = resolve;
    });
    const mutation = service.execute(
      action({
        action: "write",
        namespace: "global",
        key: "cancelled",
        value: "true",
      }),
      {
        ...context,
        signal: controller.signal,
        verifyLease: async () => {
          checks += 1;
          if (checks > 1) reachedQueuedCheck();
          return true;
        },
      },
    );
    await queuedCheck;
    controller.abort();
    await expect(mutation).rejects.toMatchObject({ code: "ABORTED" });
    releaseLock();
    await held;
    await expect(service.execute(action({ action: "info" }), context)).resolves.toMatchObject({
      itemCount: 0,
    });
  });

  it("rejects queued global_store writes after conversation lease loss", async () => {
    const { database } = setup();
    let enteredLock!: () => void;
    let releaseLock!: () => void;
    const entered = new Promise<void>((resolve) => {
      enteredLock = resolve;
    });
    const hold = new Promise<void>((resolve) => {
      releaseLock = resolve;
    });
    const held = withGlobalStateMutationLock(database, {}, async () => {
      enteredLock();
      await hold;
    });
    await entered;

    let checks = 0;
    const state = new ToolStateService(database);
    const mutation = state.global(
      { action: "set", key: "shared", value: "value", expectedRevision: null, confirmed: true },
      {
        verifyLease: async () => {
          checks += 1;
          return checks === 1;
        },
      },
    );
    await expect(mutation).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
    releaseLock();
    await held;
    await expect(database.globalState.get("shared")).resolves.toBeUndefined();
  });

  it("paginates namespace metadata, searches descriptions, and reads large JSON in bounded chunks", async () => {
    const { service } = setup();
    await service.execute(
      action({
        action: "write",
        namespace: "global",
        key: "project.settings",
        description: "Project settings",
        value: JSON.stringify({ name: "alpha", members: ["one", "two"] }),
      }),
      context,
    );
    await service.execute(
      action({
        action: "write",
        namespace: "site:https://example.test",
        key: "reading.plan",
        description: "Article reading plan",
        value: JSON.stringify({ sections: [1, 2, 3] }),
      }),
      context,
    );

    const namespaces = await service.execute(action({ action: "list", limit: 1 }), context);
    expect(namespaces).toMatchObject({ total: 2, nextOffset: 1, items: [{ namespace: "global" }] });
    const search = await service.execute(
      action({ action: "search", query: "reading", limit: 10 }),
      context,
    );
    expect(search).toMatchObject({
      items: [{ namespace: "site:https://example.test", key: "reading.plan" }],
    });
    const first = await service.execute(
      action({ action: "read", namespace: "global", key: "project.settings", maxChars: 8 }),
      context,
    );
    expect(first).toMatchObject({
      totalChars: expect.any(Number),
      offset: 0,
      truncated: true,
      nextOffset: 8,
    });
    const nextOffset = first.nextOffset;
    const second = await service.execute(
      action({
        action: "read",
        namespace: "global",
        key: "project.settings",
        offset: typeof nextOffset === "number" ? nextOffset : 0,
      }),
      context,
    );
    expect(`${String(first.content)}${String(second.content)}`).toBe(
      JSON.stringify({ name: "alpha", members: ["one", "two"] }),
    );
  });

  it("treats an empty optional namespace as omitted for list and search", async () => {
    const { service } = setup();
    await service.execute(
      action({ action: "write", namespace: "global", key: "project", value: '{"ready":true}' }),
      context,
    );

    await expect(
      service.execute(action({ action: "list", namespace: "" }), context),
    ).resolves.toMatchObject({ total: 1, items: [{ namespace: "global" }] });
    await expect(
      service.execute(action({ action: "search", namespace: "", query: "project" }), context),
    ).resolves.toMatchObject({ total: 1, items: [{ key: "project" }] });
  });

  it("captures a bounded first-run directory snapshot and projects later changes", async () => {
    const { database, service } = setup();
    const conversation = ConversationSchema.parse({
      id: context.conversationId,
      title: "Task handoff",
      siteOrigin: "https://example.test",
      messageIds: [],
      createdAt: 1,
      updatedAt: 1,
      revision: 1,
    });
    await database.conversations.put(conversation);
    await service.execute(
      action({
        action: "write",
        namespace: "task:batch_1",
        key: "checkpoint",
        description: "Private task notes",
        value: '{"secret":"must not enter prompt"}',
      }),
      context,
    );
    await service.execute(
      action({
        action: "write",
        namespace: "global",
        key: "project.settings",
        description: "Project settings",
        value: '{"private":true}',
      }),
      context,
    );

    const linked = await database.conversations.get(conversation.id);
    const baseline = await service.captureDirectoryBaseline(linked ?? conversation);
    expect(baseline.namespaces.map(({ namespace }) => namespace)).toEqual([
      "task:batch_1",
      "global",
    ]);
    expect(baseline.namespaces).toMatchObject([
      {
        namespace: "task:batch_1",
        count: 1,
        items: [{ key: "checkpoint", description: "Private task notes", revision: 1 }],
      },
      {
        namespace: "global",
        count: 1,
        items: [{ key: "project.settings", description: "Project settings", revision: 1 }],
      },
    ]);
    const prompt = globalJsonDirectoryPrompt(baseline);
    expect(prompt).toContain("task:batch_1");
    expect(prompt).toContain("project.settings");
    expect(prompt).not.toContain("Private task notes");
    expect(prompt).not.toContain("Project settings");
    expect(prompt).not.toContain("must not enter prompt");

    await service.execute(
      action({
        action: "write",
        namespace: "global",
        key: "release_plan",
        description: "Review build",
        value: '{"ready":true}',
      }),
      context,
    );
    const updatedConversation = await database.conversations.get(conversation.id);
    const updates = await service.projectDirectoryUpdates({
      ...(updatedConversation ?? conversation),
      globalJsonDirectoryBaseline: baseline,
    });
    expect(updates).toEqual(
      expect.arrayContaining(["global/release_plan 新增或变动：Review build"]),
    );

    await service.execute(
      action({
        action: "remove",
        namespace: "global",
        key: "project.settings",
        expectedRevision: "1",
      }),
      context,
    );
    await expect(
      service.projectDirectoryUpdates({
        ...(updatedConversation ?? conversation),
        globalJsonDirectoryBaseline: baseline,
      }),
    ).resolves.toContain("global/project.settings 已移除");
  });

  it("requires revision matches for overwrite and delete, and enforces namespace and key boundaries", async () => {
    const { service } = setup();
    const created = await service.execute(
      action({ action: "write", namespace: "global", key: "state", value: '{"ready":true}' }),
      context,
    );
    expect(created).toMatchObject({ revision: "1", created: true });

    await expect(
      service.execute(
        action({ action: "write", namespace: "global", key: "state", value: "null" }),
        context,
      ),
    ).resolves.toMatchObject({ code: "revision_conflict", actualRevision: "1" });
    await expect(
      service.execute(
        action({
          action: "write",
          namespace: "global",
          key: "state",
          value: "null",
          expectedRevision: "1",
        }),
        context,
      ),
    ).resolves.toMatchObject({ revision: "2", created: false });
    await expect(
      service.execute(
        action({ action: "remove", namespace: "global", key: "state", expectedRevision: "1" }),
        context,
      ),
    ).resolves.toMatchObject({ code: "revision_conflict", actualRevision: "2" });
    await expect(
      service.execute(
        action({ action: "remove", namespace: "global", key: "state", expectedRevision: "2" }),
        context,
      ),
    ).resolves.toMatchObject({ ok: true, removed: true });
    await expect(
      service.execute(
        action({ action: "read", namespace: "site:https://example.test/path", key: "a" }),
        context,
      ),
    ).rejects.toMatchObject({ code: "INVALID_MESSAGE" });
    await expect(
      service.execute(action({ action: "read", namespace: "global", key: "__proto__" }), context),
    ).rejects.toMatchObject({ code: "INVALID_MESSAGE" });
  });

  it("links only existing task namespaces to a main conversation and persists the association", async () => {
    const { database, service } = setup();
    const conversation = ConversationSchema.parse({
      id: context.conversationId,
      title: "Task handoff",
      siteOrigin: "https://example.test",
      messageIds: [],
      createdAt: 1,
      updatedAt: 1,
      revision: 1,
    });
    await database.conversations.put(conversation);
    const taskContext = { ...context, surface: "agent" as const };
    await service.execute(
      action({
        action: "write",
        namespace: "task:batch_1",
        key: "checkpoint",
        value: '{"page":2}',
      }),
      taskContext,
    );
    await expect(database.conversations.get(conversation.id)).resolves.toMatchObject({
      globalJsonTaskId: "batch_1",
      revision: 2,
    });
    await expect(
      service.execute(action({ action: "link_task", namespace: "task:missing" }), taskContext),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      service.execute(action({ action: "link_task", namespace: "task:batch_1" }), {
        ...taskContext,
        surface: "subagent",
      }),
    ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
  });
});
