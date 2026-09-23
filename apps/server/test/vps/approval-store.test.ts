import assert from "node:assert/strict";
import test from "node:test";
import {
  approvalCommandHash,
  createVpsApprovalStore,
  redactApprovalText,
} from "../../src/vps/approval-store.js";

const alice = { username: "alice" };
const bob = { username: "bob" };

test("满容量的有效审批仍可读取、批准和完成", () => {
  const store = createVpsApprovalStore({ maxRecords: 1 });
  const approval = store.create(alice, {
    command: "pwd",
    cwd: "/tmp",
    risk: "low",
    reason: "fixture",
  });
  assert.equal(store.getForUser(alice, approval.id)?.id, approval.id);
  assert.equal(store.approveForUser(alice, approval.id, approval.commandHash).ok, true);
  assert.equal(store.markRunningForUser(alice, approval.id).ok, true);
  assert.throws(
    () => store.create(alice, { command: "true", cwd: "/tmp", risk: "low", reason: "fixture" }),
    /上限|容量/,
  );
  assert.equal(store.markFinishedForUser(alice, approval.id, "completed").ok, true);
});

test("带空格、逗号及转义引号的凭据完整脱敏", () => {
  for (const text of [
    '{"api_key":"dummy value with spaces"}',
    '{"password":"dummy, value \\"quoted\\" tail"}',
    "--password 'dummy value with spaces'",
    'API_KEY="dummy value with spaces"',
    'X-API-Key: "dummy value with spaces"',
    "token='dummy value with spaces'",
  ]) {
    assert.doesNotMatch(redactApprovalText(text, 1000), /dummy|value|spaces|quoted|tail/, text);
  }
});

test("VPS 审批创建绑定 command + cwd，并返回脱敏预览与稳定指纹", () => {
  const store = createVpsApprovalStore({
    now: () => 1_000,
    randomBytes: () => Buffer.from("approval-id"),
  });
  const approval = store.create(alice, {
    command: "git clone https://user:secret@example.test/repo.git",
    cwd: "/home/alice",
    risk: "medium",
    reason: "git 写操作",
  });

  assert.equal(approval.id, "vpsap_617070726f76616c2d6964");
  assert.equal(approval.commandPreview.includes("secret"), false);
  assert.equal(approval.cwdPreview, "/home/alice");
  assert.equal(
    approval.commandHash,
    approvalCommandHash("git clone https://user:secret@example.test/repo.git", "/home/alice"),
  );
  assert.equal(approval.expiresAt, 121_000);
  assert.equal("command" in approval, false);
});

test("VPS 审批按用户隔离，错误指纹、过期和重复消费均拒绝", () => {
  let now = 10_000;
  const store = createVpsApprovalStore({ now: () => now, ttlMs: 100 });
  const approval = store.create(alice, {
    command: "touch result.txt",
    cwd: "/home/alice",
    risk: "medium",
    reason: "写文件",
  });

  assert.equal(store.getForUser(bob, approval.id), null);
  assert.equal(store.approveForUser(alice, approval.id, "sha256:wrong").ok, false);
  assert.equal(store.approveForUser(bob, approval.id, approval.commandHash).ok, false);

  const approved = store.approveForUser(alice, approval.id, approval.commandHash);
  assert.equal(approved.ok, true);
  if (!approved.ok) return;
  assert.equal(approved.execution.command, "touch result.txt");
  assert.equal(store.approveForUser(alice, approval.id, approval.commandHash).ok, false);

  const second = store.create(alice, {
    command: "touch other.txt",
    cwd: "/home/alice",
    risk: "medium",
    reason: "写文件",
  });
  now += 101;
  const expired = store.approveForUser(alice, second.id, second.commandHash);
  assert.equal(expired.ok, false);
  assert.equal(expired.code, "approval_expired");
});

test("VPS 审批拒绝后不能批准，且不返回原始命令给查询接口", () => {
  const store = createVpsApprovalStore({ now: () => 5_000 });
  const approval = store.create(alice, {
    command: "echo $SECRET",
    cwd: "/home/alice",
    risk: "medium",
    reason: "写操作",
  });

  assert.equal(store.getForUser(alice, approval.id)?.commandHash, approval.commandHash);
  assert.equal(store.denyForUser(alice, approval.id).ok, true);
  const denied = store.approveForUser(alice, approval.id, approval.commandHash);
  assert.equal(denied.ok, false);
  assert.equal(denied.code, "approval_consumed");
});

test("VPS 审批预览覆盖参数、环境变量、Header 和查询参数凭据脱敏", () => {
  const store = createVpsApprovalStore({ now: () => 5_000 });
  const approval = store.create(alice, {
    command:
      "curl 'https://example.test/api?token=query-secret' --token cli-secret -H 'X-API-Key: header-secret' -H 'Authorization: Bearer bearer-secret' ACCESS_TOKEN=env-secret --data '{\"token\":\"json-secret\"}'",
    cwd: "/home/alice",
    risk: "high",
    reason: "authorization=reason-secret",
  });
  assert.doesNotMatch(
    approval.commandPreview,
    /query-secret|cli-secret|header-secret|bearer-secret|env-secret|json-secret/,
  );
  assert.doesNotMatch(approval.reason, /reason-secret/);
  assert.match(approval.commandPreview, /token=\*\*\*/i);
  assert.match(approval.commandPreview, /--token \*\*\*/i);
  assert.match(approval.commandPreview, /X-API-Key: \*\*\*/i);
  assert.match(approval.commandPreview, /Authorization: Bearer \*\*\*/i);
  assert.match(approval.commandPreview, /ACCESS_TOKEN=\*\*\*/i);
  assert.match(approval.commandPreview, /["']token["']:\s*["']\*\*\*["']/i);
});

test("VPS 审批记录可审计 approved → running → completed/failed 生命周期", () => {
  const store = createVpsApprovalStore({ now: () => 5_000 });
  const approval = store.create(alice, {
    command: "printf ok",
    cwd: "/home/alice",
    risk: "medium",
    reason: "写文件",
  });
  assert.equal(store.markRunningForUser(alice, approval.id).ok, false);
  assert.equal(store.approveForUser(alice, approval.id, approval.commandHash).ok, true);
  assert.equal(store.markRunningForUser(alice, approval.id).ok, true);
  assert.equal(store.markFinishedForUser(alice, approval.id, "completed").ok, true);
  assert.equal(store.markFinishedForUser(alice, approval.id, "failed").ok, false);
});

test("VPS 审批存储会清理终态记录并限制容量", () => {
  let now = 0;
  const store = createVpsApprovalStore({
    now: () => now,
    ttlMs: 10,
    retentionMs: 10,
    maxRecords: 2,
  });
  const first = store.create(alice, {
    command: "printf first",
    cwd: "",
    risk: "low",
    reason: "只读",
  });
  assert.equal(store.denyForUser(alice, first.id).ok, true);
  now = 21;
  store.create(alice, { command: "printf second", cwd: "", risk: "low", reason: "只读" });
  store.create(alice, { command: "printf third", cwd: "", risk: "low", reason: "只读" });
  assert.equal(store.getForUser(alice, first.id), null);
});
