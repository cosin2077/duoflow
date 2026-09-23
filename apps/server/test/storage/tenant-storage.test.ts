import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { storagePaths, userStorageSegment } from "../../src/storage/tenant-storage.js";

test("同一用户名映射稳定且不同用户隔离", () => {
  assert.equal(userStorageSegment("alice"), userStorageSegment("alice"));
  assert.notEqual(userStorageSegment("alice"), userStorageSegment("alice!"));
  const alice = storagePaths("/srv/data", { username: "alice" }, true);
  const bob = storagePaths("/srv/data", { username: "bob" }, true);
  assert.notEqual(alice.base, bob.base);
  assert.equal(alice.files.startsWith(path.join("/srv/data", "web-assist-data", "users")), true);
  assert.equal(alice.serverWorkspace, path.join(alice.base, "server-workspace"));
  assert.equal(bob.serverWorkspace, path.join(bob.base, "server-workspace"));
  assert.notEqual(alice.serverWorkspace, bob.serverWorkspace);
});

test("单用户 Server Workspace 也位于 tenant base，且与 Agent Home 分离", () => {
  const paths = storagePaths("/srv/data", { username: "default" }, false);
  assert.equal(paths.serverWorkspace, path.join(paths.base, "server-workspace"));
  assert.notEqual(paths.serverWorkspace, paths.agentHome);
});
