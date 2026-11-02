import assert from "node:assert/strict";
import fs from "node:fs";
import { mkdir, mkdtemp, open, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { FileWorkspace } from "../../src/files/file-workspace.js";
import { StoragePolicy } from "../../src/storage/storage-policy.js";

const MAX_BYTES = 500 * 1024;
const TRUNCATION_SUFFIX = "\n…(已截断，可分段读取)";

test("文件工作区拒绝路径穿越、敏感文件和符号链接逃逸", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "wa-files-"));
  const outside = await mkdtemp(path.join(tmpdir(), "wa-files-outside-"));
  t.after(() =>
    Promise.all([
      rm(root, { recursive: true, force: true }),
      rm(outside, { recursive: true, force: true }),
    ]),
  );
  const escaped = path.join(outside, "escaped.txt");
  const secret = path.join(outside, "secret.env");
  await writeFile(escaped, "outside", "utf8");
  await writeFile(secret, "secret", "utf8");
  await symlink(escaped, path.join(root, "escape"));
  const workspace = new FileWorkspace(root, [secret]);
  await assert.rejects(workspace.read("../outside"), /路径越界/);
  await assert.rejects(workspace.read("escape"), /路径越界/);
  await assert.rejects(workspace.read(secret), /敏感文件/);
});

test("小文件保持完整内容和真实字节数", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "wa-files-read-small-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const content = "你好，Web Assist";
  await writeFile(path.join(root, "small.txt"), content, "utf8");
  const workspace = new FileWorkspace(root, []);

  assert.deepEqual(await workspace.read("small.txt"), {
    ok: true,
    path: "small.txt",
    size: Buffer.byteLength(content),
    truncated: false,
    content,
    offset: 0,
    nextOffset: Buffer.byteLength(content),
  });
});

test("exact UTF-8 字节上限不截断", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "wa-files-read-exact-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const content = `${"a".repeat(MAX_BYTES - Buffer.byteLength("界"))}界`;
  assert.equal(Buffer.byteLength(content), MAX_BYTES);
  await writeFile(path.join(root, "exact.txt"), content, "utf8");
  const workspace = new FileWorkspace(root, []);

  const result = await workspace.read("exact.txt");
  assert.equal(result.size, MAX_BYTES);
  assert.equal(result.truncated, false);
  assert.equal(result.content, content);
});

test("大文件按 UTF-8 字节分块读取并在多字节边界安全截断", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "wa-files-read-large-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const prefix = "a".repeat(MAX_BYTES - 1);
  const content = `${prefix}界tail`;
  const target = path.join(root, "large.txt");
  await writeFile(target, content, "utf8");
  const workspace = new FileWorkspace(root, []);
  t.mock.method(fs.promises, "readFile", () => {
    throw new Error("FileWorkspace.read 不应调用全量 readFile");
  });

  const result = await workspace.read("large.txt");
  assert.equal(result.size, Buffer.byteLength(content));
  assert.equal(result.truncated, true);
  assert.equal(result.content, `${prefix}${TRUNCATION_SUFFIX}`);
  assert.equal(result.content.includes("\uFFFD"), false);
});

test("写读上限对齐：超过单次读取上限的文件可以靠 offset 完整读回", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "wa-files-paging-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const workspace = new FileWorkspace(root, []);
  // 两页多一点，覆盖"分页边界不在块边界"的情况。
  const content = "x".repeat(MAX_BYTES * 2 + 1234);

  const written = await workspace.write("big.txt", content);
  assert.equal(written.bytes, Buffer.byteLength(content));

  const first = await workspace.read("big.txt");
  assert.equal(first.truncated, true);
  assert.equal(first.size, Buffer.byteLength(content));
  assert.equal(first.offset, 0);
  assert.equal(first.nextOffset, MAX_BYTES);
  assert.equal(first.content, "x".repeat(MAX_BYTES) + TRUNCATION_SUFFIX);

  const second = await workspace.read("big.txt", { offset: first.nextOffset });
  assert.equal(second.truncated, true);
  const third = await workspace.read("big.txt", { offset: second.nextOffset });
  assert.equal(third.truncated, false);
  assert.equal(third.nextOffset, Buffer.byteLength(content));
  assert.equal(
    first.content.replace(TRUNCATION_SUFFIX, "") +
      second.content.replace(TRUNCATION_SUFFIX, "") +
      third.content,
    content,
  );
});

test("多字节字符跨分页边界时不产生替换字符", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "wa-files-paging-utf8-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const workspace = new FileWorkspace(root, []);
  // 让一个 3 字节字符正好跨在 MAX_BYTES 边界上。
  const content = `${"a".repeat(MAX_BYTES - 1)}界tail`;
  await writeFile(path.join(root, "utf8.txt"), content, "utf8");

  const first = await workspace.read("utf8.txt");
  assert.equal(first.content.includes("\uFFFD"), false);
  // 续读位置必须按码点对齐，否则会从"界"的中间切开。
  assert.ok(first.nextOffset < MAX_BYTES);
  const rest = await workspace.read("utf8.txt", { offset: first.nextOffset });
  assert.equal(rest.content.includes("\uFFFD"), false);
  assert.equal(first.content.replace(TRUNCATION_SUFFIX, "") + rest.content, content);
});

test("分页参数越界或越权时被拒绝", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "wa-files-paging-invalid-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(path.join(root, "small.txt"), "abc", "utf8");
  const workspace = new FileWorkspace(root, []);

  await assert.rejects(workspace.read("small.txt", { offset: -1 }), /offset/);
  await assert.rejects(workspace.read("small.txt", { length: 0 }), /length/);
  await assert.rejects(workspace.read("small.txt", { length: MAX_BYTES + 1 }), /length/);
  await assert.rejects(workspace.read("small.txt", { offset: 4 }), /offset 超出文件大小/);
});

test("目录别名不能在保护目录内创建新文件或子目录", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "wa-files-alias-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const protectedDir = path.join(root, "web-assist-data");
  await mkdir(protectedDir);
  await symlink(protectedDir, path.join(root, "alias"));
  const workspace = new FileWorkspace(root, [], [protectedDir]);
  for (const target of ["alias/new.json", "alias/new-dir/nested.json"]) {
    await assert.rejects(workspace.write(target, "demo"), /敏感文件/);
  }
  await assert.rejects(readFile(path.join(protectedDir, "new.json")), /ENOENT/);
});

test("并发文件写入共享租户配额，失败后仍能继续写入", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "wa-files-quota-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const policy = new StoragePolicy({ root, quotaBytes: 10 });
  const workspace = new FileWorkspace(root, [], [], policy);
  const writes = await Promise.allSettled([
    workspace.write("a", "12345678"),
    workspace.write("b", "12345678"),
  ]);
  assert.equal(writes.filter((item) => item.status === "fulfilled").length, 1);
  assert.equal(await policy.usageBytes(), 8);
  await workspace.write("c", "12");
  assert.equal(await policy.usageBytes(), 10);
});

test("文件工作区以耐久原子替换写入，不会先截断旧文件", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "wa-files-durable-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const target = path.join(root, "notes.txt");
  await writeFile(target, "old", "utf8");
  const oldHandle = await open(target, "r");
  t.after(() => oldHandle.close());
  const workspace = new FileWorkspace(root, []);

  await workspace.write("notes.txt", "new");

  assert.equal(await oldHandle.readFile("utf8"), "old");
  assert.equal(await readFile(target, "utf8"), "new");
});
