import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { RemoteControlRepository } from "./repository";

const directories: string[] = [];

const client = (clientId: string) => ({
  clientId,
  clientName: clientId,
  leaderTabId: `${clientId}-tab`,
  tabs: [
    {
      tabId: `${clientId}-tab`,
      host: "example.com",
      url: "https://example.com",
      title: "Example",
      state: "idle",
      activeConvId: `${clientId}-conv`,
      recentConversations: [],
    },
  ],
});

function input(key: string) {
  return {
    idempotencyKey: key,
    action: "agent.run" as const,
    target: {
      clientId: "",
      tabId: "",
      host: "example.com",
      conversation: { mode: "last" as const, id: "" },
    },
    input: { text: "整理页面", url: "" },
    expiresInMs: 60_000,
  };
}

async function repository(now = () => 100) {
  const root = await mkdtemp(path.join(tmpdir(), "web-assist-remote-control-"));
  directories.push(root);
  return new RemoteControlRepository(path.join(root, "remote-control"), now);
}

describe("RemoteControlRepository", () => {
  it("keeps user task roots isolated", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "web-assist-remote-control-users-"));
    directories.push(root);
    const alice = new RemoteControlRepository(path.join(root, "alice", "remote-control"));
    const bob = new RemoteControlRepository(path.join(root, "bob", "remote-control"));

    const created = await alice.create(input("alice"));

    await expect(bob.get(created.task.taskId)).resolves.toBeUndefined();
  });

  it("deduplicates identical creates and rejects a conflicting idempotency key", async () => {
    const store = await repository();
    const first = await store.create(input("stable-key"));
    const duplicate = await store.create(input("stable-key"));

    expect(first.created).toBe(true);
    expect(duplicate).toMatchObject({ created: false, task: { taskId: first.task.taskId } });
    await expect(
      store.create({ ...input("stable-key"), input: { text: "不同任务", url: "" } }),
    ).rejects.toMatchObject({ status: 409 });
  });

  it("allows only one live claim and makes an expired claim available again", async () => {
    let now = 100;
    const store = await repository(() => now);
    const created = await store.create(input("claim"));

    const first = await store.claim(client("client-a"), 0);
    const concurrent = await store.claim(client("client-b"), 0);
    now = 30_101;
    const reclaimed = await store.claim(client("client-b"), 0);

    expect(first.task).toMatchObject({ taskId: created.task.taskId, status: "claimed" });
    expect(first.claimToken).toMatch(/^claim_/u);
    expect(concurrent.task).toBeNull();
    expect(reclaimed.task).toMatchObject({ taskId: created.task.taskId, status: "claimed" });
    expect(reclaimed.claimToken).not.toBe(first.claimToken);
  });

  it("keeps acceptance idempotent and fences events with the execution token", async () => {
    const store = await repository();
    const created = await store.create(input("accept"));
    const claim = await store.claim(client("client-a"), 0);
    const target = { clientId: "client-a", tabId: "client-a-tab", convId: "client-a-conv" };

    const accepted = await store.accept(created.task.taskId, claim.claimToken, target);
    const duplicate = await store.accept(created.task.taskId, claim.claimToken, target);

    expect(duplicate.executionToken).toBe(accepted.executionToken);
    await expect(
      store.transition(created.task.taskId, "wrong-token", {
        sequence: 1,
        type: "running",
        result: "",
        error: "",
      }),
    ).rejects.toMatchObject({ status: 409 });
  });

  it("deduplicates retried events and never overwrites a terminal outcome", async () => {
    const store = await repository();
    const created = await store.create(input("terminal"));
    const claim = await store.claim(client("client-a"), 0);
    const accepted = await store.accept(created.task.taskId, claim.claimToken, {
      clientId: "client-a",
      tabId: "client-a-tab",
      convId: "client-a-conv",
    });
    const event = { sequence: 1, type: "completed" as const, result: "done", error: "" };

    const first = await store.transition(created.task.taskId, accepted.executionToken, event);
    const duplicate = await store.transition(created.task.taskId, accepted.executionToken, event);

    expect(first).toMatchObject({ duplicate: false, task: { status: "completed" } });
    expect(duplicate).toMatchObject({ duplicate: true, task: { status: "completed" } });
    await expect(
      store.transition(created.task.taskId, accepted.executionToken, {
        sequence: 2,
        type: "failed",
        result: "",
        error: "late",
      }),
    ).rejects.toMatchObject({ status: 409 });
  });

  it("returns cancellation commands and marks a disconnected execution uncertain", async () => {
    const store = await repository();
    const created = await store.create(input("disconnect"));
    const claim = await store.claim(client("client-a"), 0);
    const accepted = await store.accept(created.task.taskId, claim.claimToken, {
      clientId: "client-a",
      tabId: "client-a-tab",
      convId: "client-a-conv",
    });

    await store.cancel(created.task.taskId);
    await expect(store.claim(client("client-a"), 0)).resolves.toMatchObject({
      cancelCommands: [
        {
          taskId: created.task.taskId,
          executionToken: accepted.executionToken,
          tabId: "client-a-tab",
        },
      ],
    });
    await expect(store.disconnect("client-a")).resolves.toEqual({
      disconnected: true,
      changed: 1,
    });
    await expect(store.get(created.task.taskId)).resolves.toMatchObject({ status: "uncertain" });
  });
});

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })));
});
