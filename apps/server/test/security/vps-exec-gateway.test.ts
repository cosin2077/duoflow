import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { StoragePolicy } from "../../src/storage/storage-policy.js";
import { storagePaths } from "../../src/storage/tenant-storage.js";
import { classifyHardRules, createVpsExecGateway } from "../../src/vps/exec-gateway.js";

// ═══════════════════════════════════════════════════════════════════════════
// 铁律：本文件的 L1 底线语义只允许通过 classifyHardRules()（纯分类、零执行）断言。
// 严禁为了让「分类器不拦截」而真实 execute 危险命令——2026-09-04 曾因
// execute("rm -fr /usr") 的错误测试设计在部署机 verify 阶段真实删除了 /usr。
// execute() 路径的执行类测试只允许无副作用命令（echo/pwd/cat 临时文件/true）。
// ═══════════════════════════════════════════════════════════════════════════

async function makeGateway(
  overrides: {
    timeoutMs?: number;
    maxOutputBytes?: number;
    quotaBytes?: number;
    storageCheckIntervalMs?: number;
  } = {},
) {
  const root = await mkdtemp(path.join(tmpdir(), "wa-vps-gateway-"));
  const logs: Array<{ obj: Record<string, unknown>; msg: string }> = [];
  const user = { username: "default" };
  const paths = storagePaths(root, user, false);
  const storagePolicy = new StoragePolicy({ root, quotaBytes: overrides.quotaBytes ?? 0 });
  const gateway = createVpsExecGateway({
    tenantFor: () => ({ workspace: paths.serverWorkspace, storagePolicy }),
    log: { info: (obj, msg) => logs.push({ obj, msg }) },
    sandboxCommand: false,
    ...overrides,
  });
  return {
    root,
    gateway,
    user,
    logs,
    workspace: paths.serverWorkspace,
    storagePolicy,
    async dispose() {
      await rm(root, { recursive: true, force: true });
    },
  };
}

const HARD_DENY_CASES: ReadonlyArray<readonly [string, string]> = [
  ["复合命令提权", "true && sudo -n true"],
  ["包装命令提权", "env sudo -n true"],
  ["绝对路径提权", "/usr/bin/sudo -n true"],
  ["引号命令提权", "command 'su' - nobody"],
  ["提权 sudo", "sudo rm /tmp/x"],
  ["提权 su", "su - nobody"],
  ["递归删除根", "rm -rf /"],
  ["递归删除根 glob", "rm -fr /*"],
  ["格式化", "mkfs.ext4 /dev/sda1"],
  ["覆写磁盘", "dd if=/dev/zero of=/dev/sda"],
  ["fork bomb", ":(){ :|:& };:"],
  ["全盘放开权限", "chmod -R 777 /"],
  ["读凭据 .env", "cat /srv/web-assist/.env"],
  ["读鉴权文件", "cat wa_auth_users.env"],
  ["读数据目录", "tar czf /tmp/x.tgz duoflow-data/"],
];

test("L1 分类（零执行）：灾难模式与保护路径命中即拒", () => {
  const home = "/tmp/anywhere/agent-home";
  for (const [name, command] of HARD_DENY_CASES) {
    const verdict = classifyHardRules(command, home);
    assert.ok(verdict, `${name} 应被分类为硬拒`);
    assert.equal(verdict.layer, "hard", `${name} 应为 L1 层`);
  }
  // cwd 指向保护目录同样拦截（命令本身无歧义）
  const viaCwd = classifyHardRules("ls -la", "/var/lib/web-assist/duoflow-data");
  assert.ok(viaCwd, "cwd 指向保护目录应硬拒");
});

test("L1 分类（零执行）：rm 指向具体子路径不触发 L1（语义判断归 judge）", () => {
  // 只断言分类结果，绝不真实执行（历史教训见文件头铁律）
  assert.equal(classifyHardRules("rm -fr /usr", "/tmp/x"), null);
  assert.equal(classifyHardRules("rm -rf /tmp/build-cache", "/tmp/x"), null);
  assert.equal(classifyHardRules("rm notes.txt", "/tmp/x"), null);
});

test("执行路径复用同一分类器：硬拒命令在 execute 中被拦且无执行日志", async () => {
  const ctx = await makeGateway();
  try {
    // 用「安全但会被硬拒」的命令（cat .env：保护路径规则）走一遍 execute 拦截链路
    const result = await ctx.gateway.execute(ctx.user, { command: "cat /etc/.env" });
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.layer, "hard");
    assert.ok(
      ctx.logs.every((entry) => entry.msg === "vps exec rejected"),
      "拒绝走 rejected 日志",
    );
  } finally {
    await ctx.dispose();
  }
});

test("L1 底线不误伤 Server Workspace 内的常规命令", async () => {
  const ctx = await makeGateway();
  try {
    await mkdir(ctx.workspace, { recursive: true }); // 懒创建：execute 前测试自备 workspace
    await writeFile(path.join(ctx.workspace, "notes.txt"), "hello\n", "utf8");
    const result = await ctx.gateway.execute(ctx.user, { command: "cat notes.txt && echo $HOME" });
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.equal(result.exit, 0);
      assert.match(result.stdout, /^hello\n/);
      assert.match(
        result.stdout,
        new RegExp(ctx.workspace.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")),
        "~ 解析到 Server Workspace",
      );
      assert.equal(result.cwd, ctx.workspace, "缺省 cwd = Server Workspace");
      assert.equal(result.truncated, false);
    }
  } finally {
    await ctx.dispose();
  }
});

test("cwd 仅允许 Server Workspace 内的真实目录", async () => {
  const ctx = await makeGateway();
  try {
    const outside = path.join(ctx.root, "outside");
    await mkdir(outside, { recursive: true });
    for (const cwd of [outside, "../outside"]) {
      const result = await ctx.gateway.execute(ctx.user, { command: "pwd", cwd });
      assert.equal(result.ok, false);
      if (!result.ok) assert.match(result.error, /cwd 必须位于 Server Workspace 内/);
    }

    await mkdir(ctx.workspace, { recursive: true });
    await symlink(outside, path.join(ctx.workspace, "outside-link"));
    const linked = await ctx.gateway.execute(ctx.user, { command: "pwd", cwd: "outside-link" });
    assert.equal(linked.ok, false);
    if (!linked.ok) assert.match(linked.error, /cwd 必须位于 Server Workspace 内/);
  } finally {
    await ctx.dispose();
  }
});

test("相对 cwd 始终相对于 Server Workspace", async () => {
  const ctx = await makeGateway();
  try {
    await mkdir(path.join(ctx.workspace, "work"), { recursive: true });
    for (const relative of [".", "work", "/workspace", "/workspace/work", "~", "~/work"]) {
      const result = await ctx.gateway.execute(ctx.user, { command: "pwd", cwd: relative });
      assert.equal(result.ok, true);
      if (result.ok) {
        const expected =
          relative === "." || relative === "/workspace" || relative === "~"
            ? ctx.workspace
            : path.resolve(ctx.workspace, "work");
        assert.equal(result.cwd, expected);
      }
    }

    const outside = path.join(ctx.root, "outside-via-virtual");
    await mkdir(outside, { recursive: true });
    await symlink(outside, path.join(ctx.workspace, "escape-link"));
    for (const bad of [
      "/workspace/../outside-via-virtual",
      "/workspace/escape-link",
      "~/../outside-via-virtual",
    ]) {
      const rejected = await ctx.gateway.execute(ctx.user, { command: "pwd", cwd: bad });
      assert.equal(rejected.ok, false);
      if (!rejected.ok) assert.match(rejected.error, /cwd 必须位于 Server Workspace 内/);
    }
  } finally {
    await ctx.dispose();
  }
});

test("超时与输出上限触发进程组击杀并标记 truncated", async () => {
  const ctx = await makeGateway({ timeoutMs: 300, maxOutputBytes: 4096 });
  try {
    const slow = await ctx.gateway.execute(ctx.user, { command: "echo start; sleep 5; echo done" });
    assert.equal(slow.ok, true);
    if (slow.ok) {
      assert.equal(slow.truncated, true, "超时应标记 truncated");
      assert.ok(slow.durationMs < 2000, `超时应尽快返回（实际 ${slow.durationMs}ms）`);
      assert.doesNotMatch(slow.stdout, /done/, "被击杀的后续输出不应出现");
    }
    const noisy = await ctx.gateway.execute(ctx.user, { command: "yes AB | head -c 200000" });
    assert.equal(noisy.ok, true);
    if (noisy.ok) {
      assert.equal(noisy.truncated, true, "超限应标记 truncated");
      assert.ok(noisy.stdout.length <= 4096 * 4, "输出应被截断在上限内");
    }
  } finally {
    await ctx.dispose();
  }
});

test("执行审计日志包含命令与退出码", async () => {
  const ctx = await makeGateway();
  try {
    await ctx.gateway.execute(ctx.user, { command: "true" });
    const execLog = ctx.logs.find((entry) => entry.msg === "vps exec");
    assert.ok(execLog);
    assert.equal(execLog.obj.exit, 0);
    assert.equal(execLog.obj.command, "true");
    assert.equal(typeof execLog.obj.durationMs, "number");
  } finally {
    await ctx.dispose();
  }
});

test("执行审计日志脱敏命令中的凭据", async () => {
  const ctx = await makeGateway();
  try {
    await ctx.gateway.execute(ctx.user, { command: "TOKEN=top-secret printf" });
    const execLog = ctx.logs.find((entry) => entry.msg === "vps exec");
    assert.ok(execLog);
    assert.equal(execLog.obj.command, "TOKEN=*** printf");
    assert.doesNotMatch(JSON.stringify(execLog.obj), /top-secret/);
  } finally {
    await ctx.dispose();
  }
});

test("租户配额在命令运行期间超限会终止进程，并释放 reservation", async () => {
  const ctx = await makeGateway({ quotaBytes: 100, storageCheckIntervalMs: 10 });
  try {
    const result = await ctx.gateway.execute(ctx.user, {
      command: "head -c 200 /dev/zero > over-quota.bin; sleep 5",
    });
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.layer, "hard");
      assert.equal(result.code, "VPS_QUOTA_EXCEEDED");
      assert.match(result.error, /超过.*配额/);
    }
    await rm(path.join(ctx.workspace, "over-quota.bin"), { force: true });
    const recovered = await ctx.gateway.execute(ctx.user, { command: "true" });
    assert.equal(recovered.ok, true, "超限终止后 reservation 应已释放");
  } finally {
    await ctx.dispose();
  }
});

test("多用户模式 Server Workspace 按用户隔离", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "wa-vps-multi-"));
  try {
    const policies = new Map<string, StoragePolicy>();
    const gateway = createVpsExecGateway({
      tenantFor: (user) => {
        const paths = storagePaths(root, user, true);
        const policy = policies.get(user.username) ?? new StoragePolicy({ root: paths.base });
        policies.set(user.username, policy);
        return { workspace: paths.serverWorkspace, storagePolicy: policy };
      },
      sandboxCommand: false,
    });
    const workspaceA = gateway.workspaceFor({ username: "alice" });
    const workspaceB = gateway.workspaceFor({ username: "bob" });
    assert.notEqual(workspaceA, workspaceB);
    assert.match(workspaceA, /duoflow-data\/users\/.*\/server-workspace/);
    const result = await gateway.execute({ username: "alice" }, { command: "pwd" });
    assert.equal(result.ok, true);
    if (result.ok) assert.equal(result.cwd, workspaceA);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
