import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { createAuthenticator, loadAuthConfig, parseAuthUsers } from "../../src/auth/auth-tenant.js";
import { loadConfig } from "../../src/config/config.js";

test("parseAuthUsers 拒绝重复用户名和 token", () => {
  assert.throws(() => parseAuthUsers("alice|one|token-a\nalice|two|token-b"), /重复用户名/);
  assert.throws(() => parseAuthUsers("alice|one|same\nbob|two|same"), /重复 Token/);
});

test("Basic 支持 Unicode 且 Bearer 使用相同用户身份", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "wa-auth-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const config = loadConfig(
    [],
    { WA_ROOT: root, WA_AUTH_USERS: "用户|密 码|token-a" },
    { projectDir: root },
  );
  const auth = createAuthenticator(loadAuthConfig(config));
  const basic = `Basic ${Buffer.from("用户:密 码", "utf8").toString("base64")}`;
  assert.equal(auth.authenticate(basic)?.username, "用户");
  assert.equal(auth.authenticate("Bearer token-a")?.username, "用户");
  assert.equal(auth.authenticate("Bearer wrong"), null);
});

test("显式空 auth-file 是权威配置并拒绝启动", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "wa-auth-file-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const authFile = path.join(root, "users.env");
  await writeFile(authFile, "# empty\n", "utf8");
  const config = loadConfig(
    ["--auth-file", authFile],
    { WA_ROOT: root, WA_AUTH_USERS: "alice|pass|token" },
    { projectDir: root },
  );
  assert.throws(() => loadAuthConfig(config), /至少一个用户/);
});

test("无鉴权时拒绝远程监听", () => {
  const config = loadConfig(
    [],
    { WA_HOST: "0.0.0.0", WA_AUTH_USERS: "", WA_AUTH_TOKEN: "" },
    { projectDir: "/tmp/web-assist" },
  );
  assert.throws(() => loadAuthConfig(config), /只能监听 localhost/);
});
