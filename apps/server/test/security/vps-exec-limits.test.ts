import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { StoragePolicy } from "../../src/storage/storage-policy.js";
import { storagePaths } from "../../src/storage/tenant-storage.js";
import { createVpsExecGateway } from "../../src/vps/exec-gateway.js";

// 只执行有限输出、有限存活时间的本地 Node fixture，不执行任何破坏性命令。
function quote(value: string) {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}
function nodeCommand(code: string) {
  return `${quote(process.execPath)} -e ${quote(code)}`;
}
async function gateway(t: TestContext, timeoutMs: number, maxOutputBytes = 128) {
  const root = await mkdtemp(path.join(tmpdir(), "wa-exec-limits-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const user = { username: "test" };
  const paths = storagePaths(root, user, false);
  const storagePolicy = new StoragePolicy({ root });
  return createVpsExecGateway({
    tenantFor: () => ({ workspace: paths.serverWorkspace, storagePolicy }),
    timeoutMs,
    maxOutputBytes,
    sandboxCommand: false,
  });
}

test("首次超限立即终止，UTF-8 输出不超过字节上限", async (t) => {
  const exec = await gateway(t, 4000);
  const result = await exec.execute(
    { username: "test" },
    { command: nodeCommand(`process.stdout.write('你'.repeat(100)); setTimeout(() => {}, 2000);`) },
  );
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.truncated, true);
  assert.equal(result.reason, "output_limit");
  assert.equal(result.exit, -1);
  assert.ok(result.durationMs < 1000);
  assert.ok(Buffer.byteLength(result.stdout) <= 128);
  assert.doesNotMatch(result.stdout, /�/);
});

test("分离子进程持有输出管道时，仍在执行期限内返回", async (t) => {
  const exec = await gateway(t, 300);
  const result = await exec.execute(
    { username: "test" },
    {
      command: nodeCommand(`
    const child = require('node:child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 3000)'], { detached: true, stdio: ['ignore', 1, 2] });
    process.stdout.write('child=' + child.pid);
    child.unref();
  `),
    },
  );
  assert.equal(result.ok, true);
  if (!result.ok) return;
  try {
    assert.match(result.stdout, /^child=\d+$/);
    assert.ok(result.durationMs < 1000, `deadline exceeded: ${result.durationMs}`);
    assert.equal(result.truncated, true);
    assert.equal(result.reason, "timeout");
    assert.equal(result.exit, -1);
  } finally {
    const pid = Number(result.stdout.match(/^child=(\d+)$/)?.[1]);
    if (pid > 0) {
      try {
        process.kill(-pid, "SIGKILL");
      } catch {
        /* fixture 已自行退出 */
      }
    }
  }
});

test("UTF-8 分块输出按累计字节计数", async (t) => {
  const exec = await gateway(t, 4000);
  const result = await exec.execute(
    { username: "test" },
    {
      command: nodeCommand(
        `process.stdout.write('你'.repeat(30)); setTimeout(() => { process.stdout.write('你'.repeat(30)); setTimeout(() => {}, 2000); }, 25);`,
      ),
    },
  );
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.exit, -1);
  assert.equal(Buffer.byteLength(result.stdout), 126);
  assert.ok(result.durationMs < 1000);
});
test("超时与输出超限的终止原因可区分，且正常退出不带 reason", async (t) => {
  const exec = await gateway(t, 300);
  const timedOut = await exec.execute(
    { username: "test" },
    { command: nodeCommand("setTimeout(() => {}, 3000);") },
  );
  assert.equal(timedOut.ok, true);
  if (!timedOut.ok) return;
  assert.equal(timedOut.truncated, true);
  assert.equal(timedOut.reason, "timeout");

  const normal = await exec.execute(
    { username: "test" },
    { command: nodeCommand("process.stdout.write('ok')") },
  );
  assert.equal(normal.ok, true);
  if (!normal.ok) return;
  assert.equal(normal.truncated, false);
  assert.equal("reason" in normal, false);
  assert.equal(normal.exit, 0);
});
