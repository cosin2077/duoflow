import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const script = path.join(root, "scripts/publish-oss.mjs");

function runPublish(dest, ...flags) {
  const output = execFileSync(process.execPath, [script, "--dest", dest, ...flags], {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  return JSON.parse(output);
}

test("dry-run reports selection without touching the destination", async (t) => {
  const dest = await mkdtemp(path.join(tmpdir(), "wa-oss-dry-"));
  t.after(() => rm(dest, { recursive: true, force: true }));

  const summary = runPublish(dest);
  assert.equal(summary.mode, "dry-run");
  assert.ok(summary.selected > 0, "expected at least one published file");
  assert.equal(summary.verifiedIdentical, 0, "dry-run must not verify anything");

  const leftovers = execFileSync("ls", ["-A", dest], { encoding: "utf8" }).trim();
  assert.equal(leftovers, "", "dry-run must leave the destination empty");
});

test("private archive paths never reach the published tree", async (t) => {
  const dest = await mkdtemp(path.join(tmpdir(), "wa-oss-select-"));
  t.after(() => rm(dest, { recursive: true, force: true }));

  runPublish(dest, "--write");

  const mustBeAbsent = [
    "docs/reviews",
    "docs/validation",
    "docs/deployments",
    "docs/t116-handoff",
    "docs/research",
    "docs/upstream-source-ledger.json",
    "docs/alignment-plan.md",
    "qa.md",
    "todo.md",
    "upgrade.md",
    "local-LLM-key.md",
  ];
  const tracked = execFileSync("git", ["ls-files", "-z"], {
    cwd: root,
    encoding: "utf8",
  })
    .split("\0")
    .filter(Boolean);

  for (const prefix of mustBeAbsent) {
    const hits = tracked.filter((rel) => rel === prefix || rel.startsWith(`${prefix}/`));
    if (hits.length === 0) continue; // 私仓里本来就没有这个路径，跳过
    // 只要目标目录里存在任意一个对应文件，就说明泄漏了。
    const leaked = [];
    for (const rel of hits.slice(0, 5)) {
      try {
        await readFile(path.join(dest, rel));
        leaked.push(rel);
      } catch (error) {
        if (error?.code !== "ENOENT") throw error;
      }
    }
    assert.equal(
      leaked.length,
      0,
      `${prefix} leaked into the published tree: ${leaked.join(", ")}`,
    );
  }
});

test("shared files are byte-identical; overlays may differ", async (t) => {
  const dest = await mkdtemp(path.join(tmpdir(), "wa-oss-ident-"));
  t.after(() => rm(dest, { recursive: true, force: true }));

  const summary = runPublish(dest, "--write");
  assert.ok(summary.verifiedIdentical > 0);

  // 抽验一个共享文件逐字节一致。
  const sample = path.join("packages", "brand", "src", "index.ts");
  const [source, copy] = await Promise.all([
    readFile(path.join(root, sample), "utf8"),
    readFile(path.join(dest, sample), "utf8"),
  ]);
  assert.equal(copy, source);

  // overlay 文件应被拷贝，但不计入 verifiedIdentical（允许公仓独立维护）。
  const license = await readFile(path.join(dest, "LICENSE"), "utf8");
  assert.match(license, /MIT License/);
});

test("--clean removes stale managed files but keeps unmanaged ones", async (t) => {
  const dest = await mkdtemp(path.join(tmpdir(), "wa-oss-clean-"));
  t.after(() => rm(dest, { recursive: true, force: true }));

  runPublish(dest, "--write");

  // 模拟上一版留下的受管文件 + 公仓自有文件。
  const stale = path.join(dest, "apps", "extension", "STALE.md");
  await mkdir(path.dirname(stale), { recursive: true });
  await writeFile(stale, "stale\n");
  const unmanaged = path.join(dest, "PUBLIC_ONLY.md");
  await writeFile(unmanaged, "keep me\n");

  runPublish(dest, "--write", "--clean");

  await assert.rejects(readFile(stale), { code: "ENOENT" });
  assert.equal(await readFile(unmanaged, "utf8"), "keep me\n");
});

test("refuses to publish into the source tree", async (t) => {
  assert.throws(() => runPublish(root), /Refusing to publish into the source tree/);
});

test("publishing pipeline files and private-only docs are excluded", async (t) => {
  const dest = await mkdtemp(path.join(tmpdir(), "wa-oss-excl-"));
  t.after(() => rm(dest, { recursive: true, force: true }));

  runPublish(dest, "--write");

  for (const rel of [
    "scripts/publish-oss.mjs",
    "scripts/publish-oss.test.mjs",
    "docs/oss-release-manifest.md",
    "docs/alignment.md",
  ]) {
    await assert.rejects(
      readFile(path.join(dest, rel)),
      { code: "ENOENT" },
      `${rel} must not ship`,
    );
  }
});

test("public docs/README is the trimmed overlay, not the private one", async (t) => {
  const dest = await mkdtemp(path.join(tmpdir(), "wa-oss-overlay-"));
  t.after(() => rm(dest, { recursive: true, force: true }));

  runPublish(dest, "--write");

  const publicReadme = await readFile(path.join(dest, "docs", "README.md"), "utf8");
  const privateReadme = await readFile(path.join(root, "docs", "README.md"), "utf8");
  assert.notEqual(publicReadme, privateReadme, "docs/README.md should be replaced by the overlay");
  // 私仓 README 链接到 todo/qa/upgrade/reviews；公仓版本不应指向这些不存在的文件。
  for (const dangling of ["../todo.md", "../qa.md", "../upgrade.md", "reviews/"]) {
    assert.ok(!publicReadme.includes(dangling), `public docs/README must not link to ${dangling}`);
  }
});

test("public .gitignore ignores docs/reviews so e2e screenshots stay untracked", async (t) => {
  const dest = await mkdtemp(path.join(tmpdir(), "wa-oss-ignore-"));
  t.after(() => rm(dest, { recursive: true, force: true }));

  runPublish(dest, "--write");

  const gitignore = await readFile(path.join(dest, ".gitignore"), "utf8");
  assert.match(gitignore, /^\/docs\/reviews\/$/mu);
});
