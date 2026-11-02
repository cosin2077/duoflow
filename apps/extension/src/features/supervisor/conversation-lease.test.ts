import "fake-indexeddb/auto";

import { createId } from "@web-assist/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";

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
  vi.useRealTimers();
  await Promise.all(databases.splice(0).map((database) => database.delete()));
});

describe("ConversationLeaseCoordinator", () => {
  it("atomically renews the expected active token during finalization recovery", async () => {
    const conversationId = createId("conversation");
    let now = 100;
    const repository = new ConversationLeaseRepository(createDatabase(), () => now);
    const acquired = await repository.acquire(conversationId, "stable-worker", "running", 1_000);
    if (!acquired.acquired) throw new Error("Initial conversation lease was not acquired");

    now = 900;
    const recovered = await repository.recover(
      conversationId,
      { owner: acquired.lease.owner, token: acquired.lease.token },
      "running",
      1_000,
    );

    expect(recovered).toMatchObject({
      acquired: true,
      lease: { token: acquired.lease.token, expiresAt: 1_900 },
    });
  });

  it("rejects an old token after the same owner has taken over the conversation", async () => {
    const conversationId = createId("conversation");
    let now = 100;
    const repository = new ConversationLeaseRepository(createDatabase(), () => now);
    const stale = await repository.acquire(conversationId, "stable-worker", "running", 1_000);
    if (!stale.acquired) throw new Error("Initial conversation lease was not acquired");
    now = 200;
    const current = await repository.acquire(conversationId, "stable-worker", "running", 1_000);
    if (!current.acquired) throw new Error("Replacement conversation lease was not acquired");

    now = 300;
    await expect(
      repository.recover(
        conversationId,
        { owner: stale.lease.owner, token: stale.lease.token },
        "running",
        1_000,
      ),
    ).resolves.toMatchObject({
      acquired: false,
      reason: "remote-lease",
      conflict: { token: current.lease.token },
    });
    await expect(
      repository.verify(conversationId, {
        owner: current.lease.owner,
        token: current.lease.token,
      }),
    ).resolves.toBe(true);
  });

  it("keeps an old token unauthorized after its replacement lease expires", async () => {
    const conversationId = createId("conversation");
    let now = 100;
    const repository = new ConversationLeaseRepository(createDatabase(), () => now);
    const stale = await repository.acquire(conversationId, "stable-worker", "running", 1_000);
    if (!stale.acquired) throw new Error("Initial conversation lease was not acquired");
    const current = await repository.acquire(conversationId, "stable-worker", "running", 1_000);
    if (!current.acquired) throw new Error("Replacement conversation lease was not acquired");

    now = 1_101;
    await expect(
      repository.recover(
        conversationId,
        { owner: stale.lease.owner, token: stale.lease.token },
        "running",
        1_000,
      ),
    ).resolves.toMatchObject({
      acquired: false,
      reason: "remote-lease",
      conflict: { token: current.lease.token },
    });
  });

  it("does not recreate a missing durable lease from cached local authority", async () => {
    const conversationId = createId("conversation");
    const database = createDatabase();
    const repository = new ConversationLeaseRepository(database, () => 100);

    await expect(
      repository.recover(
        conversationId,
        { owner: "stable-worker", token: "lease_missing" },
        "running",
        1_000,
      ),
    ).resolves.toEqual({ acquired: false, reason: "missing-lease" });

    const coordinator = new ConversationLeaseCoordinator(repository, {
      owner: "stable-worker",
      ttlMs: 1_000,
    });
    await expect(coordinator.acquire(conversationId, "running")).resolves.toBe(true);
    await database.conversationLeases.delete(conversationId);
    await expect(coordinator.recover(conversationId, "running")).resolves.toBe(false);
    expect(coordinator.leaseFailure()).toEqual({ reason: "missing-lease" });
    coordinator.abandon(conversationId);
  });

  it("classifies local acquisition, local ownership, and remote ownership conflicts", async () => {
    const conversationId = createId("conversation");
    const repository = new ConversationLeaseRepository(createDatabase(), () => 100);
    let continueAcquire: (() => void) | undefined;
    const delayedRepository = {
      acquire: (...args: Parameters<ConversationLeaseRepository["acquire"]>) =>
        new Promise<Awaited<ReturnType<ConversationLeaseRepository["acquire"]>>>((resolve) => {
          continueAcquire = () => void repository.acquire(...args).then(resolve);
        }),
      recover: repository.recover.bind(repository),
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

  it("keys lease failures per conversation instead of reporting the last one globally", async () => {
    const repository = new ConversationLeaseRepository(createDatabase(), () => 100);
    const first = createId("conversation");
    const second = createId("conversation");
    const coordinator = new ConversationLeaseCoordinator(repository, {
      owner: "stable-worker",
      ttlMs: 1_000,
    });

    await expect(coordinator.acquire(first, "running")).resolves.toBe(true);
    // 第二个会话没有本地租约：它的失败不能被当成第一个会话的原因。
    await expect(coordinator.recover(second, "running")).resolves.toBe(false);
    expect(coordinator.leaseFailure(second)).toEqual({ reason: "missing-local-lease" });
    expect(coordinator.leaseFailure(first)).toBeUndefined();
    coordinator.abandon(first);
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

  it("replaces its cached authority after atomically recovering an expired lease", async () => {
    const conversationId = createId("conversation");
    let now = 100;
    const repository = new ConversationLeaseRepository(createDatabase(), () => now);
    const coordinator = new ConversationLeaseCoordinator(repository, {
      owner: "stable-worker",
      ttlMs: 1_000,
    });
    await expect(coordinator.acquire(conversationId, "running")).resolves.toBe(true);
    const staleAuthority = coordinator.authority(conversationId);

    now = 1_101;
    await expect(coordinator.recover(conversationId, "running")).resolves.toBe(true);
    expect(coordinator.authority(conversationId)?.token).not.toBe(staleAuthority?.token);
    await expect(coordinator.verify(conversationId)).resolves.toBe(true);
    await expect(coordinator.release(conversationId)).resolves.toBe(true);
  });

  it("ignores a late renewal failure from the authority replaced by recovery", async () => {
    vi.useFakeTimers();
    const conversationId = createId("conversation");
    let resolveOldRenewal: ((renewed: boolean) => void) | undefined;
    const repository = {
      acquire: async () => ({
        acquired: true as const,
        lease: {
          conversationId,
          owner: "stable-worker",
          token: "lease_old",
          kind: "running" as const,
          expiresAt: 1_000,
          updatedAt: 0,
        },
      }),
      recover: async () => ({
        acquired: true as const,
        lease: {
          conversationId,
          owner: "stable-worker",
          token: "lease_new",
          kind: "running" as const,
          expiresAt: 2_000,
          updatedAt: 1_000,
        },
      }),
      renew: () =>
        new Promise<boolean>((resolve) => {
          resolveOldRenewal = resolve;
        }),
      verify: async () => true,
      release: async () => true,
    };
    const coordinator = new ConversationLeaseCoordinator(repository, {
      owner: "stable-worker",
      ttlMs: 1_500,
    });

    await expect(coordinator.acquire(conversationId, "running")).resolves.toBe(true);
    await vi.advanceTimersByTimeAsync(500);
    expect(resolveOldRenewal).toBeTypeOf("function");
    await expect(coordinator.recover(conversationId, "running")).resolves.toBe(true);
    expect(coordinator.authority(conversationId)?.token).toBe("lease_new");

    resolveOldRenewal?.(false);
    await Promise.resolve();
    await Promise.resolve();

    expect(coordinator.authority(conversationId)?.token).toBe("lease_new");
    coordinator.abandon(conversationId);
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
