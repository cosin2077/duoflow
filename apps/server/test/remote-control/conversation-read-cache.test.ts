import assert from "node:assert/strict";
import test from "node:test";
import { createConversationReadCache } from "../../src/remote-control/conversation-read-cache.js";

test("conversation-read-cache: Singleflight coalesces concurrent identical reads into one loader call", async () => {
  let nowMs = 1_000;
  let calls = 0;
  let releaseLoader: ((v: Record<string, unknown>) => void) | null = null;
  const cache = createConversationReadCache({
    now: () => nowMs,
    mutableTtlMs: 1_500,
    immutableTtlMs: 5_000,
  });

  const loader = () => {
    calls += 1;
    return new Promise<Record<string, unknown>>((resolve) => {
      releaseLoader = resolve;
    });
  };

  const p1 = cache.getOrLoad(
    { username: "alice", clientId: "c1", convId: "conv1", queryKey: "tail:40" },
    loader,
  );
  const p2 = cache.getOrLoad(
    { username: "alice", clientId: "c1", convId: "conv1", queryKey: "tail:40" },
    loader,
  );
  const p3 = cache.getOrLoad(
    { username: "alice", clientId: "c1", convId: "conv1", queryKey: "tail:40" },
    loader,
  );

  assert.equal(calls, 1);
  releaseLoader!({ totalMessages: 1554, messages: [{ id: "m1554" }] });
  const [r1, r2, r3] = await Promise.all([p1, p2, p3]);
  assert.deepEqual(r1, { totalMessages: 1554, messages: [{ id: "m1554" }] });
  assert.deepEqual(r2, r1);
  assert.deepEqual(r3, r1);

  // Within TTL: hits cache without invoking loader again.
  nowMs += 500;
  const r4 = await cache.getOrLoad(
    { username: "alice", clientId: "c1", convId: "conv1", queryKey: "tail:40" },
    async () => {
      calls += 1;
      return { fresh: true };
    },
  );
  assert.equal(calls, 1);
  assert.deepEqual(r4, r1);

  // Bypass cache (`?fresh=1`): forces a new loader call.
  const r5 = await cache.getOrLoad(
    { username: "alice", clientId: "c1", convId: "conv1", queryKey: "tail:40", bypassCache: true },
    async () => {
      calls += 1;
      return { totalMessages: 1555 };
    },
  );
  assert.equal(calls, 2);
  assert.deepEqual(r5, { totalMessages: 1555 });
});

test("conversation-read-cache: honors mutable vs immutable TTLs, invalidation, and LRU bound", async () => {
  let nowMs = 10_000;
  let calls = 0;
  const cache = createConversationReadCache({
    now: () => nowMs,
    mutableTtlMs: 1_000,
    immutableTtlMs: 5_000,
    maxEntries: 16,
  });

  await cache.getOrLoad(
    { username: "u1", clientId: "c1", convId: "conv1", queryKey: "tail", immutable: false },
    async () => ({ call: ++calls }),
  );
  await cache.getOrLoad(
    { username: "u1", clientId: "c1", convId: "conv1", queryKey: "page:50", immutable: true },
    async () => ({ call: ++calls }),
  );
  assert.equal(calls, 2);

  // Advance past mutable TTL (1s) but within immutable TTL (5s).
  nowMs += 1_500;
  const tailAfter = await cache.getOrLoad(
    { username: "u1", clientId: "c1", convId: "conv1", queryKey: "tail", immutable: false },
    async () => ({ call: ++calls }),
  );
  const pageAfter = await cache.getOrLoad(
    { username: "u1", clientId: "c1", convId: "conv1", queryKey: "page:50", immutable: true },
    async () => ({ call: ++calls }),
  );
  assert.equal(tailAfter.call, 3);
  assert.equal(pageAfter.call, 2);

  // Invalidate conversation clears both entries for conv1 but keeps conv2 intact.
  await cache.getOrLoad(
    { username: "u1", clientId: "c1", convId: "conv2", queryKey: "page:1", immutable: true },
    async () => ({ call: ++calls }),
  );
  cache.invalidateConversation("u1", "c1", "conv1");
  const conv2Hit = await cache.getOrLoad(
    { username: "u1", clientId: "c1", convId: "conv2", queryKey: "page:1", immutable: true },
    async () => ({ call: ++calls }),
  );
  assert.equal(conv2Hit.call, 4);

  const conv1Miss = await cache.getOrLoad(
    { username: "u1", clientId: "c1", convId: "conv1", queryKey: "page:50", immutable: true },
    async () => ({ call: ++calls }),
  );
  assert.equal(conv1Miss.call, 5);

  // LRU bound caps total entries at maxEntries (16).
  for (let i = 0; i < 25; i += 1) {
    await cache.getOrLoad(
      { username: "u1", clientId: "c1", convId: `conv_${i}`, queryKey: "k", immutable: true },
      async () => ({ i }),
    );
  }
  assert.equal(cache.size(), 16);
});

test("conversation-read-cache: generation guard prevents stale in-flight writes after invalidation and bypassCache (?fresh=1)", async () => {
  let nowMs = 50_000;
  let calls = 0;
  let releaseV1: ((v: Record<string, unknown>) => void) | null = null;
  let releaseClientV1: ((v: Record<string, unknown>) => void) | null = null;
  const cache = createConversationReadCache({
    now: () => nowMs,
    mutableTtlMs: 5_000,
    immutableTtlMs: 10_000,
  });

  // 1. Start a slow v1 read.
  const pV1 = cache.getOrLoad(
    { username: "alice", clientId: "c1", convId: "conv1", queryKey: "tail:40" },
    () => {
      calls += 1;
      return new Promise<Record<string, unknown>>((resolve) => {
        releaseV1 = resolve;
      });
    },
  );
  assert.equal(calls, 1);

  // 2. While v1 is still in-flight, invalidate conversation AND perform a ?fresh=1 bypass read returning v2.
  cache.invalidateConversation("alice", "c1", "conv1");
  const rV2 = await cache.getOrLoad(
    {
      username: "alice",
      clientId: "c1",
      convId: "conv1",
      queryKey: "tail:40",
      bypassCache: true,
    },
    async () => {
      calls += 1;
      return { version: "v2", totalMessages: 200 };
    },
  );
  assert.equal(calls, 2, "bypassCache must not join stale in-flight loader");
  assert.deepEqual(rV2, { version: "v2", totalMessages: 200 });

  // 3. Now delayed v1 finally completes — it returns v1 to its caller, but MUST NOT overwrite v2 in cache!
  releaseV1!({ version: "v1", totalMessages: 199 });
  const rV1 = await pV1;
  assert.deepEqual(rV1, { version: "v1", totalMessages: 199 });

  nowMs += 100;
  const cachedAfter = await cache.getOrLoad(
    { username: "alice", clientId: "c1", convId: "conv1", queryKey: "tail:40" },
    async () => {
      calls += 1;
      return { version: "v3" };
    },
  );
  assert.equal(calls, 2, "v2 must remain cached without being overwritten by stale v1");
  assert.deepEqual(cachedAfter, { version: "v2", totalMessages: 200 });

  // 4. Same guard for invalidateClient: stale in-flight read completing after invalidateClient cannot populate cache.
  const pClientV1 = cache.getOrLoad(
    { username: "alice", clientId: "c2", convId: "convA", queryKey: "tail:40" },
    () => {
      calls += 1;
      return new Promise<Record<string, unknown>>((resolve) => {
        releaseClientV1 = resolve;
      });
    },
  );
  cache.invalidateClient("alice", "c2");
  releaseClientV1!({ version: "stale-client" });
  await pClientV1;

  const afterClientInvalidation = await cache.getOrLoad(
    { username: "alice", clientId: "c2", convId: "convA", queryKey: "tail:40" },
    async () => {
      calls += 1;
      return { version: "fresh-client" };
    },
  );
  assert.equal(calls, 4);
  assert.deepEqual(afterClientInvalidation, { version: "fresh-client" });

  // 5. Standalone ?fresh=1 bypass (WITHOUT explicit invalidate) must also prevent slower v1 from overwriting v2!
  let releaseSlowV1: ((v: Record<string, unknown>) => void) | null = null;
  const pSlowV1 = cache.getOrLoad(
    { username: "bob", clientId: "c3", convId: "convB", queryKey: "tail:40" },
    () => {
      calls += 1;
      return new Promise<Record<string, unknown>>((resolve) => {
        releaseSlowV1 = resolve;
      });
    },
  );
  const freshV2 = await cache.getOrLoad(
    {
      username: "bob",
      clientId: "c3",
      convId: "convB",
      queryKey: "tail:40",
      bypassCache: true,
    },
    async () => {
      calls += 1;
      return { version: "fresh-v2" };
    },
  );
  assert.deepEqual(freshV2, { version: "fresh-v2" });
  releaseSlowV1!({ version: "stale-v1" });
  await pSlowV1;
  const nextRead = await cache.getOrLoad(
    { username: "bob", clientId: "c3", convId: "convB", queryKey: "tail:40" },
    async () => {
      calls += 1;
      return { version: "unexpected-v3" };
    },
  );
  assert.deepEqual(nextRead, { version: "fresh-v2" });
});
