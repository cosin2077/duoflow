import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import {
  access,
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";

const exec = promisify(execFile);
const serverDir = path.resolve(import.meta.dirname, "../..");
const deployScript = path.join(serverDir, "deploy/deploy-release.sh");
type MockCommand = { command: string; args: string[]; cwd: string };

async function readCommands(root: string): Promise<MockCommand[]> {
  return (await readFile(path.join(root, "commands.jsonl"), "utf8"))
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as MockCommand);
}

async function harness(t: TestContext, serverSubdir = "apps/server") {
  const root = await mkdtemp(path.join(os.tmpdir(), "wa-deploy-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const origin = path.join(root, "origin.git");
  const author = path.join(root, "author");
  await exec("git", ["init", "--bare", origin]);
  await exec("git", ["init", "-b", "main", author]);
  const git = (...args: string[]) => exec("git", ["-C", author, ...args]);
  await git("config", "user.name", "Deploy test");
  await git("config", "user.email", "deploy@example.invalid");
  await mkdir(path.join(author, serverSubdir, "deploy/systemd"), { recursive: true });
  await writeFile(
    path.join(author, serverSubdir, "deploy/systemd/web-assist-server.service"),
    "[Service]\nWorkingDirectory=@@SERVER_DIR@@\nLoadCredential=auth-users:/etc/web-assist/wa_auth_users.env\nExecStart=@@NODE_BIN@@ @@SERVER_DIR@@/dist/main.js\n",
  );
  await writeFile(path.join(author, "package.json"), '{"packageManager":"pnpm@9.15.9"}\n');
  await writeFile(
    path.join(author, serverSubdir, "package.json"),
    '{"name":"@web-assist/server","type":"module"}\n',
  );
  await writeFile(path.join(author, serverSubdir, "revision.txt"), "first\n");
  await git("add", ".");
  await git("commit", "-m", "initial fixture");
  await git("remote", "add", "origin", origin);
  await git("push", "origin", "main");
  const initialSha = (await git("rev-parse", "HEAD")).stdout.trim();
  const envFile = path.join(root, "input.env");
  await writeFile(envFile, "WA_BASE_PATH=/web-assist\n", { mode: 0o600 });
  const authFile = path.join(root, "wa_auth_users.env");
  await writeFile(authFile, "operator|operator-pass|operator-token\n", { mode: 0o600 });
  const bin = path.join(root, "bin");
  await mkdir(bin);
  for (const name of [
    "scp",
    "ssh",
    "pnpm",
    "corepack",
    "install",
    "node",
    "systemctl",
    "journalctl",
    "curl",
    "sleep",
  ]) {
    const executable = path.join(bin, name);
    await writeFile(
      executable,
      '#!/bin/sh\nexec "$DEPLOY_TEST_NODE" "$DEPLOY_TEST_MOCK" "$0" "$@"\n',
    );
    await chmod(executable, 0o755);
  }
  const binWithoutPnpm = path.join(root, "bin-no-pnpm");
  await mkdir(binWithoutPnpm);
  for (const name of [
    "scp",
    "ssh",
    "corepack",
    "install",
    "node",
    "systemctl",
    "journalctl",
    "curl",
    "sleep",
  ]) {
    const executable = path.join(binWithoutPnpm, name);
    await writeFile(
      executable,
      '#!/bin/sh\nexec "$DEPLOY_TEST_NODE" "$DEPLOY_TEST_MOCK" "$0" "$@"\n',
    );
    await chmod(executable, 0o755);
  }
  // A PATH that still reaches /usr/bin exposes the host pnpm and never exercises corepack.
  // Keep the minimal remote utilities in the fixture directory so the fallback is real.
  for (const name of [
    "git",
    "base64",
    "awk",
    "mktemp",
    "rm",
    "mkdir",
    "seq",
    "dirname",
    "cat",
    "bash",
  ]) {
    await symlink(`/usr/bin/${name}`, path.join(binWithoutPnpm, name));
  }
  const run = (ref = "main", extra: NodeJS.ProcessEnv = {}) => {
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      PATH: extra.DEPLOY_TEST_HIDE_PNPM
        ? binWithoutPnpm
        : `${bin}${path.delimiter}${process.env.PATH}`,
      WA_DEPLOY_HOST: "fixture",
      WA_REPO_URL: origin,
      WA_ENV_FILE: envFile,
      WA_SERVER_SUBDIR: serverSubdir,
      DEPLOY_TEST_ROOT: root,
      DEPLOY_TEST_NODE: process.execPath,
      DEPLOY_TEST_MOCK: path.join(serverDir, "test/deploy/mock-command.mjs"),
      DEPLOY_TEST_CONFIG_URL: pathToFileURL(path.join(serverDir, "dist/config/config.js")).href,
      DEPLOY_TEST_SERVER_SUBDIR: serverSubdir,
      ...extra,
    };
    delete env.WA_BASE_PATH;
    return exec("/bin/bash", [deployScript, ref], { env, timeout: 20_000 });
  };
  return {
    root,
    author,
    origin,
    git,
    initialSha,
    envFile,
    authFile,
    run,
    deployed: path.join(root, "installed/source", serverSubdir),
    serverSubdir,
  };
}

test("首次部署启用开机自启并启动服务", async (t) => {
  const h = await harness(t);
  await h.run();
  await access(path.join(h.root, "enabled"));
  assert.equal(await readFile(path.join(h.root, "runtime-path"), "utf8"), "/web-assist");
  assert.equal(
    (await stat(h.deployed)).mode & 0o005,
    0o005,
    "服务用户需要读取 root 构建的源码目录",
  );
  assert.equal((await stat(path.join(h.deployed, ".env"))).mode & 0o777, 0o600);
  assert.equal(
    (await stat(path.join(h.root, "etc-web-assist/wa_auth_users.env"))).mode & 0o777,
    0o600,
  );
  assert.equal(
    await readFile(path.join(h.root, "etc-web-assist/wa_auth_users.env"), "utf8"),
    "operator|operator-pass|operator-token\n",
  );
  const unit = await readFile(path.join(h.root, "units/web-assist-server.service"), "utf8");
  assert.ok(unit.includes(`WorkingDirectory=${h.deployed}`));
  assert.doesNotMatch(unit, /@@(?:SERVER_DIR|NODE_BIN)@@/);
  assert.match(unit, /LoadCredential=auth-users:\/etc\/web-assist\/wa_auth_users\.env/);
});

test("后续部署可获取并切换到新建的远端分支", async (t) => {
  const h = await harness(t);
  await h.run();
  await h.git("checkout", "-b", "release/new");
  await writeFile(path.join(h.author, "apps/server/revision.txt"), "second\n");
  await h.git("commit", "-am", "new branch");
  await h.git("push", "origin", "release/new");
  await h.run("release/new");
  assert.equal(await readFile(path.join(h.deployed, "revision.txt"), "utf8"), "second\n");
});

test("首次部署接受有效提交 SHA，后续可切换 tag", async (t) => {
  const h = await harness(t);
  await h.run(h.initialSha);
  assert.equal(
    (await exec("git", ["-C", h.deployed, "rev-parse", "HEAD"])).stdout.trim(),
    h.initialSha,
  );
  await h.git("tag", "release-v1");
  await h.git("push", "origin", "release-v1");
  await h.run("release-v1");
});

test("探针复用上传配置里的自定义 API 路径及规范化结果", async (t) => {
  const h = await harness(t);
  await writeFile(h.envFile, 'WA_BASE_PATH="/custom/"\n');
  await h.run();
  assert.equal(await readFile(path.join(h.root, "runtime-path"), "utf8"), "/custom");
  const curl = (await readCommands(h.root)).find((entry) => entry.command === "curl");
  assert.deepEqual(curl?.args.slice(-1), ["http://127.0.0.1:8787/custom/api/health/ready"]);
});

test("SSH 连接失败不会留下已上传的临时 env", async (t) => {
  const h = await harness(t);
  await assert.rejects(h.run("main", { DEPLOY_TEST_SSH_FAIL: "1" }));
  assert.deepEqual(
    (await readdir(h.root)).filter((name) =>
      ["web-assist-env", "web-assist-auth", "web-assist-unit"].some((prefix) =>
        name.startsWith(prefix),
      ),
    ),
    [],
  );
});

test("SSH 参数保留含空格和引号的仓库地址", async (t) => {
  const h = await harness(t);
  const movedOrigin = path.join(h.root, "origin with 'quote'.git");
  await rename(h.origin, movedOrigin);
  await h.run("main", { WA_REPO_URL: movedOrigin });
  assert.equal(await readFile(path.join(h.deployed, "revision.txt"), "utf8"), "first\n");
});

test("健康探针失败后输出诊断，并保持单次连接和总等待时间上限", async (t) => {
  const h = await harness(t);
  const error = await h.run("main", { DEPLOY_TEST_PROBE_STALL: "1" }).then(
    () => null,
    (reason: { stderr?: string }) => reason,
  );
  assert.ok(error);
  assert.match(error.stderr ?? "", /health check failed after 15 attempts/);
  assert.match(error.stderr ?? "", /fixture systemctl status/);
  assert.match(error.stderr ?? "", /fixture journalctl output/);
  assert.doesNotMatch(error.stderr ?? "", /curl:/);
  await assert.rejects(access(path.join(h.root, "unbounded-probe")), { code: "ENOENT" });
  assert.deepEqual(
    (await readdir(h.root)).filter((name) =>
      ["web-assist-env", "web-assist-auth", "web-assist-unit"].some((prefix) =>
        name.startsWith(prefix),
      ),
    ),
    [],
  );
});

test("启动竞态的健康探针会重试并最终通过", async (t) => {
  const h = await harness(t);
  const result = await h.run("main", { DEPLOY_TEST_PROBE_TRANSIENT_FAILS: "2" });
  assert.doesNotMatch(result.stderr, /curl: \(7\) Failed to connect/);
  assert.equal(await readFile(path.join(h.root, "probe-count"), "utf8"), "2");
  assert.equal((await readCommands(h.root)).filter((entry) => entry.command === "curl").length, 3);
});

test("诊断命令失败不会掩盖健康探针原始失败，并清理临时 env", async (t) => {
  const h = await harness(t);
  const error = await h
    .run("main", {
      DEPLOY_TEST_PROBE_STALL: "1",
      DEPLOY_TEST_DIAGNOSTIC_FAIL_STATUS: "1",
      DEPLOY_TEST_DIAGNOSTIC_FAIL_JOURNAL: "1",
    })
    .then(
      () => null,
      (reason: { code?: number | string; stderr?: string }) => reason,
    );
  assert.ok(error);
  assert.equal(error.code, 1);
  assert.match(error.stderr ?? "", /health check failed after 15 attempts/);
  assert.match(error.stderr ?? "", /Warning: failed to collect systemctl status/);
  assert.match(error.stderr ?? "", /Warning: failed to collect service journal/);
  assert.deepEqual(
    (await readdir(h.root)).filter((name) =>
      ["web-assist-env", "web-assist-auth", "web-assist-unit"].some((prefix) =>
        name.startsWith(prefix),
      ),
    ),
    [],
  );
});

test("安装和构建在仓库根目录执行，并通过 filter 选择 Server 包", async (t) => {
  const h = await harness(t);
  await h.run();
  const commands = await readCommands(h.root);
  const calls = commands.filter((entry) => entry.command === "pnpm");
  assert.equal(calls.length, 2);
  for (const call of calls) assert.equal(call.cwd, await realpath(path.join(h.deployed, "../..")));
  assert.deepEqual(calls[1]?.args, ["--filter", "@web-assist/server", "build"]);
});

test("远端没有全局 pnpm 时通过 Corepack 执行安装和构建", async (t) => {
  const h = await harness(t);
  await h.run("main", { DEPLOY_TEST_HIDE_PNPM: "1" });
  const commands = await readCommands(h.root);
  const corepackCalls = commands.filter((entry) => entry.command === "corepack");
  assert.equal(corepackCalls.length, 2);
  for (const call of corepackCalls) assert.equal(call.args[0], "pnpm");
});

test("自定义 Server 子目录会渲染到 systemd 工作目录和入口", async (t) => {
  const h = await harness(t, "services/server");
  await h.run();
  const unit = await readFile(path.join(h.root, "units/web-assist-server.service"), "utf8");
  assert.ok(unit.includes(`WorkingDirectory=${h.deployed}`));
  assert.ok(unit.includes(`${h.deployed}/dist/main.js`));
  assert.doesNotMatch(unit, /apps\/server/);
  await access(h.deployed);
});

test("缺失部署鉴权文件会在 SSH 前快速失败", async (t) => {
  const h = await harness(t);
  await rm(h.authFile);
  const error = await h.run().then(
    () => null,
    (reason: { stderr?: string }) => reason,
  );
  assert.ok(error);
  assert.match(error.stderr ?? "", /deploy auth file not found or empty/);
  assert.deepEqual(await readCommands(h.root).catch(() => [] as MockCommand[]), []);
});
