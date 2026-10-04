import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { buildApp } from "../../src/app.js";
import { loadConfig } from "../../src/config/config.js";
import { StoragePolicy } from "../../src/storage/storage-policy.js";
import { storagePaths } from "../../src/storage/tenant-storage.js";
import { createVpsExecGateway } from "../../src/vps/exec-gateway.js";

async function fixture(mode: "started" | "failed" | "hung" = "started") {
  const root = await mkdtemp(path.join(tmpdir(), "wa-vps-sandbox-"));
  const launcher = path.join(root, "launcher.mjs");
  const log = path.join(root, "calls.jsonl");
  await writeFile(log, "");
  await writeFile(
    launcher,
    `#!${process.execPath}
import fs from "node:fs";
import { spawnSync } from "node:child_process";
import net from "node:net";
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(args) + "\\n");
if (${JSON.stringify(mode)} === "failed") {
  process.stderr.write("bwrap: Can't mount proc on /newroot/proc: Operation not permitted\\n");
  process.exit(1);
}
if (${JSON.stringify(mode)} === "hung") {
  setInterval(() => {}, 1000);
} else {
  const control = args[args.indexOf("/run/web-assist-control") - 1];
  const socket = net.createConnection(control + "/ready.sock");
  let reply = "";
  socket.on("connect", () => socket.end("ready\\n"));
  socket.on("data", (chunk) => { reply += chunk.toString(); });
  socket.on("end", () => {
    if (reply !== "accepted\\n") process.exit(125);
    const bind = args.indexOf("--bind");
    const result = spawnSync("/bin/bash", ["-c", args.at(-1)], { cwd: args[bind + 1], stdio: ["ignore", 1, 2] });
    process.exit(result.status ?? 1);
  });
}
`,
    { mode: 0o700 },
  );
  const user = { username: "default" };
  const paths = storagePaths(root, user, false);
  const policy = new StoragePolicy({ root, quotaBytes: 0 });
  const gateway = createVpsExecGateway({
    tenantFor: () => ({ workspace: paths.serverWorkspace, storagePolicy: policy }),
    sandboxCommand: launcher,
    timeoutMs: mode === "hung" ? 100 : 2_000,
  });
  return {
    root,
    launcher,
    gateway,
    user,
    calls: async () =>
      (await readFile(log, "utf8"))
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as string[]),
    close: () => rm(root, { recursive: true, force: true }),
  };
}

test("沙箱初始化失败返回独立错误，不执行宿主机回退", async (t) => {
  const f = await fixture("failed");
  t.after(f.close);
  const result = await f.gateway.execute(f.user, { command: "echo must-not-run" });
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.code, "VPS_SANDBOX_INIT_FAILED");
    assert.equal(result.layer, "hard");
  }
  assert.equal((await f.calls()).length, 1);
});

test("命令自身输出 bwrap 错误并退出 1，仍是命令结果", async (t) => {
  const f = await fixture();
  t.after(f.close);
  const result = await f.gateway.execute(f.user, {
    command: "printf 'bwrap: Operation not permitted\\n' >&2; exit 1",
  });
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.exit, 1);
    assert.match(result.stderr, /bwrap:/);
  }
  const args = (await f.calls())[0] ?? [];
  assert.ok(args.includes("--unshare-pid"));
  assert.ok(args.includes("/run/web-assist-control"));
  for (const protectedPath of [
    "/proc/sys",
    "/proc/sysrq-trigger",
    "/proc/irq",
    "/proc/fs",
    "/proc/bus",
  ]) {
    assert.ok(args.includes(protectedPath), `缺少内核路径保护：${protectedPath}`);
  }
});

test("沙箱初始化挂起有界终止且不报告命令成功", async (t) => {
  const f = await fixture("hung");
  t.after(f.close);
  const result = await f.gateway.execute(f.user, { command: "true" });
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.code, "VPS_SANDBOX_INIT_FAILED");
});

test("沙箱预检并发与后续调用复用一次结果", async (t) => {
  const f = await fixture();
  t.after(f.close);
  await Promise.all([f.gateway.ready(f.user), f.gateway.ready(f.user)]);
  await f.gateway.ready(f.user);
  assert.equal((await f.calls()).length, 1);
});

test("沙箱预检失败会缓存拒绝结果", async (t) => {
  const f = await fixture("failed");
  t.after(f.close);
  for (let i = 0; i < 2; i++)
    await assert.rejects(f.gateway.ready(f.user), { code: "VPS_SANDBOX_INIT_FAILED" });
  assert.equal((await f.calls()).length, 1);
});

test("启用 VPS 时沙箱失败使 readiness 返回 503，liveness 仍可用", async (t) => {
  const f = await fixture("failed");
  t.after(f.close);
  const config = loadConfig(
    [],
    { WA_ROOT: f.root, WA_VPS_ENABLED: "true" },
    { projectDir: f.root },
  );
  const app = await buildApp({ config, logger: false, vpsSandboxCommand: f.launcher });
  t.after(() => app.close());
  const first = await app.inject({ url: "/web-assist/api/health/ready" });
  assert.equal(first.statusCode, 503);
  assert.equal(first.json().code, "VPS_SANDBOX_INIT_FAILED");
  assert.equal((await app.inject({ url: "/web-assist/api/health/ready" })).statusCode, 503);
  assert.equal((await app.inject({ url: "/web-assist/api/health/live" })).statusCode, 200);
  assert.equal((await f.calls()).length, 1);
});

test("未启用 VPS 时不执行沙箱预检", async (t) => {
  const f = await fixture("failed");
  t.after(f.close);
  const config = loadConfig([], { WA_ROOT: f.root }, { projectDir: f.root });
  const app = await buildApp({ config, logger: false, vpsSandboxCommand: f.launcher });
  t.after(() => app.close());
  assert.equal((await app.inject({ url: "/web-assist/api/health/ready" })).statusCode, 200);
  assert.equal((await f.calls()).length, 0);
});
