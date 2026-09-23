import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { buildApp } from "../../src/app.js";
import { loadConfig } from "../../src/config/config.js";
import { StoragePolicy } from "../../src/storage/storage-policy.js";

const API = "/web-assist/api";
const DEVICE_ID = "device_0123456789abcdef0123456789abcdef";
const REVISION = "0123456789abcdef0123456789abcdef";
const SNAPSHOT_ONE = "snapshot_11111111111111111111111111111111";
const SNAPSHOT_TWO = "snapshot_22222222222222222222222222222222";

function hash(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function manifest(id: string, data: string, createdAt: number) {
  const bytes = Buffer.byteLength(data, "utf8");
  const part = { bytes, chunks: [{ hash: hash(data), bytes }] };
  const history = {
    url: "https://example.test/archive",
    conversations: [{ id: "c1", title: "Archived conversation", createdAt, updatedAt: createdAt }],
  };
  return {
    app: "web-assist-archive",
    version: 5,
    id,
    createdAt,
    device: { id: DEVICE_ID, name: "Test device" },
    globals: part,
    sites: [
      {
        origin: "https://example.test",
        revision: REVISION,
        updatedAt: createdAt,
        data: part,
        counts: { conversations: 1, annotations: 0, attachments: 0, tasks: 0 },
        history,
      },
    ],
    coverage: { knownOrigins: ["https://example.test"], missingOrigins: [], limitations: [] },
  };
}

test("归档 HTTP 接口要求鉴权、隔离租户并支持分页历史", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "wa-archive-routes-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const config = loadConfig(
    [],
    {
      WA_ROOT: root,
      WA_AUTH_USERS: "alice|alice-password|alice-token\nbob|bob-password|bob-token",
      WA_RATE_LIMIT_MAX: "100",
    },
    { projectDir: root },
  );
  const app = await buildApp({ config, logger: false });
  t.after(() => app.close());
  const alice = { authorization: "Bearer alice-token" };
  const bob = { authorization: "Bearer bob-token" };
  const firstData = "first archive data";
  const firstHash = hash(firstData);

  assert.equal(
    (
      await app.inject({
        method: "POST",
        url: `${API}/backups/chunks/check`,
        payload: { hashes: [firstHash] },
      })
    ).statusCode,
    401,
  );
  const missing = await app.inject({
    method: "POST",
    url: `${API}/backups/chunks/check`,
    headers: alice,
    payload: { hashes: [firstHash] },
  });
  assert.deepEqual(missing.json(), { ok: true, missing: [firstHash] });
  const upload = await app.inject({
    method: "POST",
    url: `${API}/backups/chunks/${firstHash}`,
    headers: alice,
    payload: { data: firstData },
  });
  assert.deepEqual(upload.json(), {
    ok: true,
    hash: firstHash,
    bytes: Buffer.byteLength(firstData, "utf8"),
  });
  assert.deepEqual(
    (
      await app.inject({ method: "GET", url: `${API}/backups/chunks/${firstHash}`, headers: alice })
    ).json(),
    { ok: true, data: firstData },
  );
  assert.equal(
    (await app.inject({ method: "GET", url: `${API}/backups/chunks/${firstHash}`, headers: bob }))
      .statusCode,
    404,
  );

  const firstSnapshot = manifest(SNAPSHOT_ONE, firstData, 1);
  assert.deepEqual(
    (
      await app.inject({
        method: "POST",
        url: `${API}/backups/snapshots`,
        headers: alice,
        payload: { manifest: firstSnapshot },
      })
    ).json(),
    { ok: true, id: SNAPSHOT_ONE },
  );
  assert.deepEqual(
    (
      await app.inject({
        method: "GET",
        url: `${API}/backups/snapshots/${SNAPSHOT_ONE}`,
        headers: alice,
      })
    ).json(),
    { ok: true, manifest: firstSnapshot },
  );

  const secondData = "second archive data";
  const secondHash = hash(secondData);
  await app.inject({
    method: "POST",
    url: `${API}/backups/chunks/${secondHash}`,
    headers: alice,
    payload: { data: secondData },
  });
  await app.inject({
    method: "POST",
    url: `${API}/backups/snapshots`,
    headers: alice,
    payload: { manifest: manifest(SNAPSHOT_TWO, secondData, 2) },
  });

  const listed = await app.inject({
    method: "GET",
    url: `${API}/backups/snapshots?limit=1`,
    headers: alice,
  });
  assert.equal(listed.statusCode, 200);
  assert.equal("globals" in listed.json().snapshots[0], false, "默认列表必须返回轻量摘要");
  assert.equal(listed.json().snapshots[0].siteCount, 1);
  assert.deepEqual(
    listed.json().snapshots.map((item: { id: string }) => item.id),
    [SNAPSHOT_TWO],
  );
  assert.equal(listed.json().nextCursor, SNAPSHOT_TWO);
  const continued = await app.inject({
    method: "GET",
    url: `${API}/backups/snapshots?limit=1&cursor=${SNAPSHOT_TWO}`,
    headers: alice,
  });
  assert.deepEqual(
    continued.json().snapshots.map((item: { id: string }) => item.id),
    [SNAPSHOT_ONE],
  );
  assert.equal(
    (
      await app.inject({
        method: "GET",
        url: `${API}/backups/snapshots/${SNAPSHOT_ONE}`,
        headers: bob,
      })
    ).statusCode,
    404,
  );
  assert.deepEqual(
    (
      await app.inject({
        method: "DELETE",
        url: `${API}/backups/snapshots/${SNAPSHOT_ONE}`,
        headers: bob,
      })
    ).json(),
    { ok: true, id: SNAPSHOT_ONE, deleted: false },
  );
  assert.equal(
    (
      await app.inject({
        method: "GET",
        url: `${API}/backups/snapshots/${SNAPSHOT_ONE}`,
        headers: alice,
      })
    ).statusCode,
    200,
  );
  assert.deepEqual(
    (
      await app.inject({
        method: "DELETE",
        url: `${API}/backups/snapshots/${SNAPSHOT_ONE}`,
        headers: alice,
      })
    ).json(),
    { ok: true, id: SNAPSHOT_ONE, deleted: true },
  );
  assert.deepEqual(
    (
      await app.inject({
        method: "DELETE",
        url: `${API}/backups/snapshots/${SNAPSHOT_ONE}`,
        headers: alice,
      })
    ).json(),
    { ok: true, id: SNAPSHOT_ONE, deleted: false },
  );
  assert.equal(
    (
      await app.inject({
        method: "GET",
        url: `${API}/backups/snapshots/${SNAPSHOT_ONE}`,
        headers: alice,
      })
    ).statusCode,
    404,
  );

  const invalidLegacyCounts = {
    ...firstSnapshot,
    id: "snapshot_33333333333333333333333333333333",
    sites: firstSnapshot.sites.map((site) => ({
      ...site,
      counts: { ...site.counts, translations: 0 },
    })),
  };
  const invalidLegacyResponse = await app.inject({
    method: "POST",
    url: `${API}/backups/snapshots`,
    headers: alice,
    payload: { manifest: invalidLegacyCounts },
  });
  assert.equal(invalidLegacyResponse.statusCode, 400);
});

test("关闭 app 后归档仓储不复用旧存储策略", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "wa-archive-route-lifecycle-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const config = loadConfig(
    [],
    { WA_ROOT: root, WA_AUTH_TOKEN: "archive-token", WA_DISK_MIN_FREE_BYTES: "1" },
    { projectDir: root },
  );
  const headers = { authorization: "Bearer archive-token" };
  const first = await buildApp({ config, logger: false });
  await first.inject({
    method: "POST",
    url: `${API}/backups/chunks/check`,
    headers,
    payload: { hashes: [hash("lifecycle")] },
  });
  await first.close();

  const second = await buildApp({
    config,
    logger: false,
    storagePolicyFactory: (options) =>
      new StoragePolicy({ ...options, statfs: async () => ({ bavail: 0, bsize: 1 }) }),
  });
  t.after(() => second.close());
  const response = await second.inject({
    method: "POST",
    url: `${API}/backups/chunks/check`,
    headers,
    payload: { hashes: [hash("lifecycle")] },
  });
  assert.equal(response.statusCode, 507);
});
