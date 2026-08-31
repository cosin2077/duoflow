import "fake-indexeddb/auto";

import { createId } from "@web-assist/contracts";
import { afterEach, describe, expect, it } from "vitest";

import { WebAssistDatabase } from "../../platform/storage/database";
import { ConversationLeaseRepository } from "../../platform/storage/repositories";
import { ConversationLeaseCoordinator } from "./conversation-lease";

const databases: WebAssistDatabase[] = [];

function createDatabase() {
  const database = new WebAssistDatabase(`web-assist-conversation-lease-${crypto.randomUUID()}`);
  databases.push(database);
  return database;
}

afterEach(async () => {
  await Promise.all(databases.splice(0).map((database) => database.delete()));
});

describe("ConversationLeaseCoordinator", () => {
  it("classifies local acquisition, local ownership, and remote ownership conflicts", async () => {
    const conversationId = createId("conversation");
    const repository = new ConversationLeaseRepository(createDatabase(), () => 100);
    let continueAcquire: (() => void) | undefined;
    const delayedRepository = {
      acquire: (...args: Parameters<ConversationLeaseRepository["acquire"]>) =>
        new Promise<Awaited<ReturnType<ConversationLeaseRepository["acquire"]>>>((resolve) => {
          continueAcquire = () => void repository.acquire(...args).then(resolve);
        }),
      renew: repository.renew.bind(repository),
      verify: repository.verify.bind(repository),
      release: repository.release.bind(repository),
    };
    const first = new ConversationLeaseCoordinator(delayedRepository, {
      owner: "worker-a",
      ttlMs: 1_000,
    });
    const acquiring = first.acquire(conversationId, "running");
    await Promise.resolve();

    await expect(first.acquire(conversationId, "running")).resolves.toBe(false);
    expect(first.leaseFailure()).toMatchObject({ reason: "local-acquiring" });
    continueAcquire?.();
    await expect(acquiring).resolves.toBe(true);
    await expect(first.acquire(conversationId, "running")).resolves.toBe(false);
    expect(first.leaseFailure()).toMatchObject({ reason: "local-lease" });

    const second = new ConversationLeaseCoordinator(repository, {
      owner: "worker-b",
      ttlMs: 1_000,
    });
    await expect(second.acquire(conversationId, "running")).resolves.toBe(false);
    expect(second.leaseFailure()).toMatchObject({ reason: "remote-lease" });
    await first.release(conversationId);
  });

  it("allows same-owner takeover and rejects the previous token", async () => {
    const conversationId = createId("conversation");
    const repository = new ConversationLeaseRepository(createDatabase(), () => 100);
    const oldWorker = new ConversationLeaseCoordinator(repository, {
      owner: "stable-worker",
      ttlMs: 1_000,
    });
    const newWorker = new ConversationLeaseCoordinator(repository, {
      owner: "stable-worker",
      ttlMs: 1_000,
    });
    await expect(oldWorker.acquire(conversationId, "running")).resolves.toBe(true);
    const oldAuthority = oldWorker.authority(conversationId);
    await expect(newWorker.acquire(conversationId, "running")).resolves.toBe(true);

    await expect(repository.verify(conversationId, oldAuthority)).resolves.toBe(false);
    await expect(newWorker.verify(conversationId)).resolves.toBe(true);
    await expect(oldWorker.release(conversationId)).resolves.toBe(false);
    await expect(newWorker.release(conversationId)).resolves.toBe(true);
  });

  it("abandons local renewal without deleting the durable lease", async () => {
    const conversationId = createId("conversation");
    let now = 100;
    const repository = new ConversationLeaseRepository(createDatabase(), () => now);
    const first = new ConversationLeaseCoordinator(repository, {
      owner: "worker-a",
      ttlMs: 1_000,
    });
    const second = new ConversationLeaseCoordinator(repository, {
      owner: "worker-b",
      ttlMs: 1_000,
    });
    await first.acquire(conversationId, "running");
    expect(first.abandon(conversationId)).toBe(true);
    await expect(second.acquire(conversationId, "running")).resolves.toBe(false);

    now = 1_101;
    await expect(second.acquire(conversationId, "running")).resolves.toBe(true);
    await second.release(conversationId);
  });
});
