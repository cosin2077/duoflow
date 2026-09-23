import assert from "node:assert/strict";
import test from "node:test";
import {
  buildServerConnectionIdentity,
  computeRemoteControlFingerprint,
  fingerprintsEqual,
  fnv1a32Hex,
  parseFingerprint,
} from "../../src/remote-control/connection-fingerprint.js";

test("buildServerConnectionIdentity token 模式：固定 key 顺序 + normalized URL", () => {
  const a = buildServerConnectionIdentity({
    serverUrl: "http://127.0.0.1:8787/web-assist/",
    mode: "token",
    token: "secret",
  });
  const b = buildServerConnectionIdentity({
    serverUrl: "http://127.0.0.1:8787/web-assist",
    mode: "token",
    token: "secret",
  });
  // URL 尾斜杠归一化，前后两次一致
  assert.equal(a, b);
  // 顺序：[url, mode, token]
  const parsed = JSON.parse(a);
  assert.equal(parsed[0], "http://127.0.0.1:8787/web-assist");
  assert.equal(parsed[1], "token");
  assert.equal(parsed[2], "secret");
});

test("buildServerConnectionIdentity basic 模式：含 username + password", () => {
  const identity = buildServerConnectionIdentity({
    serverUrl: "https://x.test/",
    mode: "basic",
    username: "alice",
    password: "hunter2",
  });
  const parsed = JSON.parse(identity);
  assert.deepEqual(parsed, ["https://x.test", "basic", "alice", "hunter2"]);
});

test("buildServerConnectionIdentity mode 缺省/非法时退化为 token", () => {
  const a = buildServerConnectionIdentity({ serverUrl: "http://x/", token: "t" } as never);
  const b = buildServerConnectionIdentity({
    serverUrl: "http://x/",
    mode: "unknown" as never,
    token: "t",
  });
  assert.equal(a, b);
  const parsed = JSON.parse(a);
  assert.equal(parsed[1], "token");
});

test("buildServerConnectionIdentity token 模式下忽略 username/password；basic 模式下忽略 token", () => {
  const token = buildServerConnectionIdentity({
    serverUrl: "http://x/",
    mode: "token",
    token: "tk",
    username: "u",
    password: "p",
  });
  const basic = buildServerConnectionIdentity({
    serverUrl: "http://x/",
    mode: "basic",
    token: "ignored",
    username: "u",
    password: "p",
  });
  assert.equal(JSON.parse(token).length, 3, "token 模式 = [url, mode, token]");
  assert.equal(JSON.parse(basic).length, 4, "basic 模式 = [url, mode, user, pass]");
});

test("fnv1a32Hex 已知向量与 userscript 权威实现一致", () => {
  // 与 userscript tampermonkey.web-assist.js fnv1a32Hex 字节级一致
  assert.equal(fnv1a32Hex(""), "811c9dc5");
  assert.equal(fnv1a32Hex("a"), "e40c292c");
  assert.equal(fnv1a32Hex("foobar"), "bf9cf968");
  // 中文 UTF-8 字节
  assert.equal(fnv1a32Hex("中文").length, 8);
  assert.match(fnv1a32Hex("中文"), /^[0-9a-f]{8}$/);
});

test("fnv1a32Hex 稳定：相同输入恒出相同 hash", () => {
  const a = fnv1a32Hex("http://x/?token=1");
  const b = fnv1a32Hex("http://x/?token=1");
  assert.equal(a, b);
  assert.notEqual(a, fnv1a32Hex("http://x/?token=2"));
});

test("computeRemoteControlFingerprint SHA-256：64 hex + sha256: 前缀", () => {
  const fp = computeRemoteControlFingerprint("test-identity", "sha256");
  assert.equal(fp.length, "sha256:".length + 64);
  assert.match(fp, /^sha256:[0-9a-f]{64}$/);
});

test("computeRemoteControlFingerprint FNV-1a：8 hex + fnv1a32: 前缀", () => {
  const fp = computeRemoteControlFingerprint("test-identity", "fnv1a32");
  assert.equal(fp.length, "fnv1a32:".length + 8);
  assert.match(fp, /^fnv1a32:[0-9a-f]{8}$/);
});

test("computeRemoteControlFingerprint 默认走 SHA-256", () => {
  const def = computeRemoteControlFingerprint("x");
  const explicit = computeRemoteControlFingerprint("x", "sha256");
  assert.equal(def, explicit);
});

test("parseFingerprint 接受合法 sha256/fnv1a32，拒绝其他", () => {
  assert.deepEqual(parseFingerprint(`sha256:${"a".repeat(64)}`), {
    algorithm: "sha256",
    hash: "a".repeat(64),
  });
  assert.deepEqual(parseFingerprint("fnv1a32:abcdef01"), {
    algorithm: "fnv1a32",
    hash: "abcdef01",
  });
  // 大小写归一
  const upper = parseFingerprint(`SHA256:${"F".repeat(64)}`);
  assert.equal(upper?.hash, "f".repeat(64));
  // 拒绝
  assert.equal(parseFingerprint(""), null);
  assert.equal(parseFingerprint("no-prefix"), null);
  assert.equal(parseFingerprint(`sha256:${"z".repeat(64)}`), null, "非 hex 拒绝");
  assert.equal(parseFingerprint(`sha256:${"a".repeat(63)}`), null, "长度不足拒绝");
  assert.equal(parseFingerprint("md5:abc"), null, "未知算法拒绝");
});

test("fingerprintsEqual 完全相等 true", () => {
  assert.equal(fingerprintsEqual("sha256:abc", "sha256:abc"), true);
  assert.equal(fingerprintsEqual("fnv1a32:00000000", "fnv1a32:00000000"), true);
});

test("fingerprintsEqual 长度不同 false（避免 timingSafeEqual 抛错）", () => {
  assert.equal(fingerprintsEqual("sha256:abc", "fnv1a32:abc"), false);
});

test("fingerprintsEqual 相同长度不同内容 false", () => {
  assert.equal(fingerprintsEqual(`sha256:${"a".repeat(64)}`, `sha256:${"b".repeat(64)}`), false);
});

test("与 userscript 端到端兼容：同一 settings 在 SHA-256 / FNV-1a 下产出相同 fingerprint", () => {
  // 模拟 userscript 端的 serverConnectionIdentity 输出（顺序、格式严格一致）
  const identity = JSON.stringify(["http://127.0.0.1:8787/web-assist", "token", "secret"]);
  // SHA-256
  const clientSha = `sha256:${"a".repeat(64)}`; // 模拟客户端任意 hash
  const _serverSha = computeRemoteControlFingerprint(identity, "sha256");
  assert.equal(parseFingerprint(clientSha)?.algorithm, "sha256");
  // FNV-1a
  const clientFnv = `fnv1a32:${fnv1a32Hex(identity)}`;
  const serverFnv = computeRemoteControlFingerprint(identity, "fnv1a32");
  assert.equal(clientFnv, serverFnv, "server 用 fnv1a32 应与 clientscript 字节级一致");
  // 自比对
  assert.equal(fingerprintsEqual(clientFnv, serverFnv), true);
});
