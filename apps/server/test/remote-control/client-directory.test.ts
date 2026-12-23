import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { createClientDirectory } from "../../src/remote-control/client-directory.js";

test("client directory persists records across reloads, merges metadata, and auto-unarchives on reconnect", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "wa-client-dir-"));
  t.after(() => rm(root, { recursive: true, force: true }));

  let clock = 1_764_000_000_000;
  const dir1 = createClientDirectory(root, undefined, () => clock);
  await dir1.load();
  assert.deepEqual(dir1.list(), []);

  await dir1.record({
    clientId: "ext:mac-1",
    clientName: "MacBook Pro",
    extensionVersion: "0.100.5",
    platform: "macOS",
    a2aVersion: "1.0",
    seenAt: clock,
  });

  clock += 5_000;
  await dir1.record({
    clientId: "ext:mac-1",
    disconnectedAt: clock,
    seenAt: clock,
  });

  clock += 10_000;
  await dir1.record({
    clientId: "ext:win-2",
    clientName: "Windows Desktop",
    seenAt: clock,
  });

  // Archive mac-1 and flush
  const archived = await dir1.setArchived("ext:mac-1", true);
  assert.equal(archived.archived, true);
  await dir1.flush();

  // Reload from disk in a fresh instance
  const dir2 = createClientDirectory(root, undefined, () => clock);
  await dir2.load();
  const loaded = dir2.list();
  assert.equal(loaded.length, 2);

  const mac = dir2.get("ext:mac-1");
  assert.ok(mac);
  assert.equal(mac.clientName, "MacBook Pro");
  assert.equal(mac.extensionVersion, "0.100.5");
  assert.equal(mac.platform, "macOS");
  assert.equal(mac.a2aVersion, "1.0");
  assert.equal(mac.archived, true);
  assert.equal(mac.lastDisconnectedAt, 1_764_000_005_000);

  // Reconnect automatically unarchives and updates metadata
  clock += 20_000;
  const reconnected = await dir2.record({
    clientId: "ext:mac-1",
    extensionVersion: "0.100.6",
    reconnect: true,
    seenAt: clock,
  });
  assert.ok(reconnected);
  assert.equal(reconnected.archived, undefined);
  assert.equal(reconnected.extensionVersion, "0.100.6");
  assert.equal(reconnected.lastSeenAt, clock);

  // Synthetic client archival persists even if never previously recorded
  const synth = await dir2.setArchived("name:Legacy Chrome", true, "Legacy Chrome");
  assert.equal(synth.clientId, "name:Legacy Chrome");
  assert.equal(synth.clientName, "Legacy Chrome");
  assert.equal(synth.archived, true);

  const dir3 = createClientDirectory(root, undefined, () => clock);
  await dir3.load();
  assert.equal(dir3.get("ext:mac-1")?.archived, undefined);
  assert.equal(dir3.get("name:Legacy Chrome")?.archived, true);
});
