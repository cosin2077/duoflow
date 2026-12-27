import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { historicalEntries, scanEntries } from "./audit-repository.mjs";

/** Node's default spawnSync/execFileSync maxBuffer; the old audit crashed above it. */
const DEFAULT_MAX_BUFFER_BYTES = 1024 * 1024;

function git(directory, arguments_) {
  return execFileSync("git", arguments_, {
    cwd: directory,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

/**
 * A repository whose `git cat-file --batch` output alone exceeds Node's default
 * 1 MiB spawnSync buffer, so an audit that does not bound its reads would ENOBUFS.
 */
async function createLargeHistoryRepository(branchCount) {
  const directory = await mkdtemp(path.join(tmpdir(), "web-assist-audit-buffer-"));
  git(directory, ["init", "--quiet", "--initial-branch=main"]);
  git(directory, ["config", "user.email", "audit@example.com"]);
  git(directory, ["config", "user.name", "Audit Fixture"]);
  const payload = "0123456789abcdef".repeat(4096);
  for (let branch = 0; branch < branchCount; branch += 1) {
    const name = `branch-${branch}`;
    git(directory, ["checkout", "--quiet", "--orphan", name]);
    for (let revision = 0; revision < 4; revision += 1) {
      const file = path.join(directory, `payload-${revision}.txt`);
      await writeFile(file, `${name}-${revision}\n${payload}`);
      git(directory, ["add", "--all"]);
      git(directory, ["commit", "--quiet", "-m", `${name} ${revision}`]);
    }
  }
  return directory;
}

function blobHashes(directory) {
  return git(directory, ["rev-list", "--objects", "--all"])
    .split("\n")
    .filter(Boolean)
    .map((line) => line.slice(0, line.indexOf(" ") === -1 ? undefined : line.indexOf(" ")));
}

function batchBytes(directory) {
  return execFileSync("git", ["cat-file", "--batch"], {
    cwd: directory,
    input: `${blobHashes(directory).join("\n")}\n`,
    stdio: ["pipe", "pipe", "pipe"],
    maxBuffer: 512 * 1024 * 1024,
  }).length;
}

test("repository audit detects credentials without returning their values", () => {
  const value = `as${"_sk_"}${"sensitive-value"}`;
  const findings = scanEntries([{ path: "fixture.txt", text: value }]);

  assert.deepEqual(findings, [
    { label: "AnySearch API key", path: "fixture.txt", revision: undefined },
  ]);
  assert.equal(JSON.stringify(findings).includes(value), false);
});

test("repository audit still scans files that contain NUL bytes", () => {
  const value = `as${"_sk_"}${"sensitive-value"}`;
  const findings = scanEntries([{ path: "fixture.bin", text: `\0binary\0${value}\0` }]);

  assert.deepEqual(findings, [
    { label: "AnySearch API key", path: "fixture.bin", revision: undefined },
  ]);
});

test("repository audit recognizes common provider token prefixes", () => {
  const findings = scanEntries([
    { path: "a.txt", text: `ghp_${"a".repeat(36)}` },
    { path: "b.txt", text: `AKIA${"A".repeat(16)}` },
    { path: "c.txt", text: `xoxb-${"1".repeat(12)}` },
    {
      path: "d.pem",
      text: `-----BEGIN ${"PRIVATE KEY"}-----\n${"MIIEvQIBADANBgkqhkiG9w0B"}\n-----END ${"PRIVATE KEY"}-----`,
    },
  ]);

  assert.deepEqual(
    findings.map(({ label, path }) => [label, path]),
    [
      ["GitHub token", "a.txt"],
      ["AWS access key id", "b.txt"],
      ["Slack token", "c.txt"],
      ["private key", "d.pem"],
    ],
  );
});

test("repository audit accepts empty credential configuration", () => {
  const findings = scanEntries([
    { path: "config.json", text: JSON.stringify({ client_secret: "" }) },
  ]);

  assert.deepEqual(findings, []);
});

test("repository audit reads history larger than the default spawnSync buffer", async () => {
  const directory = await createLargeHistoryRepository(8);
  try {
    assert.ok(
      batchBytes(directory) > DEFAULT_MAX_BUFFER_BYTES,
      "fixture history must exceed Node's default maxBuffer for this test to mean anything",
    );

    const entries = historicalEntries({ cwd: directory });

    assert.equal(entries.length, 32);
    assert.deepEqual([...new Set(entries.map((entry) => entry.path))].sort(), [
      "payload-0.txt",
      "payload-1.txt",
      "payload-2.txt",
      "payload-3.txt",
    ]);
    assert.deepEqual(
      entries.every((entry) => entry.revision === "history" && entry.text.length > 65000),
      true,
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("repository audit splits oversized history into bounded batches", async () => {
  const directory = await createLargeHistoryRepository(8);
  try {
    const whole = historicalEntries({ cwd: directory });
    const chunked = historicalEntries({ cwd: directory, maxOutputBytes: 512 * 1024 });

    assert.equal(chunked.length, whole.length);
    assert.deepEqual(
      chunked.map((entry) => entry.path),
      whole.map((entry) => entry.path),
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("repository audit reports a batch above the configured limit instead of truncating", async () => {
  const directory = await createLargeHistoryRepository(1);
  try {
    assert.throws(
      () => historicalEntries({ cwd: directory, maxOutputBytes: 8 * 1024 }),
      /above the .* batch budget; raise AUDIT_MAX_OUTPUT_BYTES or DEFAULT_MAX_OUTPUT_BYTES to scan it/,
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
