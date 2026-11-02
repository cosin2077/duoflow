import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { StoragePolicy } from "../../src/storage/storage-policy.js";

for (const partialFailure of [false, true]) {
  test(`maintenance invalidates cached usage after deleting files (failure=${partialFailure})`, async (t) => {
    const root = await mkdtemp(path.join(tmpdir(), "wa-maintenance-usage-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const target = path.join(root, "data.txt");
    const policy = new StoragePolicy({ root, quotaBytes: 8, usageRecheckIntervalMs: 60_000 });
    await policy.withWrite(target, 8, () => writeFile(target, "12345678"));
    assert.equal(await policy.usageBytes(), 8);
    const maintenance = policy.withMaintenance(async () => {
      await rm(target);
      if (partialFailure) throw new Error("maintenance interrupted after deletion");
      return "deleted";
    });
    if (partialFailure) await assert.rejects(maintenance, /maintenance interrupted/);
    else assert.equal(await maintenance, "deleted");
    assert.equal(await policy.usageBytes(), 0);
    await policy.withWrite(target, 8, () => writeFile(target, "abcdefgh"));
    assert.equal(await policy.usageBytes(), 8);
  });
}

test("StoragePolicy 以替换后的投影大小判断配额", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "wa-storage-quota-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const target = path.join(root, "state.json");
  await writeFile(target, "123456", "utf8");
  await writeFile(path.join(root, "other.json"), "1234", "utf8");
  const policy = new StoragePolicy({ root, quotaBytes: 11 });

  await policy.assertCanWrite(target, 7);
  await assert.rejects(policy.assertCanWrite(target, 8), (error: unknown) => {
    assert.equal((error as { code?: string }).code, "STORAGE_QUOTA_EXCEEDED");
    return true;
  });
});

test("StoragePolicy 在写入会越过磁盘下限时返回 DISK_SPACE_LOW", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "wa-storage-disk-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const policy = new StoragePolicy({
    root,
    minFreeBytes: 100,
    statfs: async () => ({ bavail: 10, bsize: 10 }),
  });

  await policy.assertCanWrite(path.join(root, "small.json"), 0);
  await assert.rejects(policy.assertCanWrite(path.join(root, "next.json"), 1), (error: unknown) => {
    assert.equal((error as { code?: string }).code, "DISK_SPACE_LOW");
    return true;
  });
});

test("StoragePolicy 的外部写入 reservation 串行化并在结束后复核配额", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "wa-storage-reservation-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const policy = new StoragePolicy({ root, quotaBytes: 4 });
  let release!: () => void;
  let markStarted!: () => void;
  const started = new Promise<void>((resolve) => {
    markStarted = resolve;
  });
  const first = policy.withWriteReservation(async () => {
    await writeFile(path.join(root, "first.txt"), "1234", "utf8");
    await new Promise<void>((resolve) => {
      release = resolve;
      markStarted();
    });
    return "first";
  });
  const second = policy.withWriteReservation(async () => {
    await writeFile(path.join(root, "second.txt"), "x", "utf8");
    return "second";
  });

  await started;
  assert.equal(
    await Promise.race([second.then(() => "finished"), Promise.resolve("waiting")]),
    "waiting",
  );
  release();
  assert.equal(await first, "first");
  await assert.rejects(second, (error: unknown) => {
    assert.equal((error as { code?: string }).code, "STORAGE_QUOTA_EXCEEDED");
    return true;
  });
});

test("StoragePolicy 的外部写入 reservation 在开始前拒绝已超额目录", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "wa-storage-reservation-preflight-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(path.join(root, "existing.txt"), "12345", "utf8");
  const policy = new StoragePolicy({ root, quotaBytes: 4 });

  await assert.rejects(
    policy.withWriteReservation(async () => "unreachable"),
    (error: unknown) => {
      assert.equal((error as { code?: string }).code, "STORAGE_QUOTA_EXCEEDED");
      return true;
    },
  );
});
