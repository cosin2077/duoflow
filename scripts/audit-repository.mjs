#!/usr/bin/env node

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import process from "node:process";
import { pathToFileURL } from "node:url";

const rules = [
  { label: "AnySearch API key", pattern: /as_sk_[A-Za-z0-9_-]{8,}/g },
  { label: "Google OAuth client secret", pattern: /GOCSPX-[A-Za-z0-9_-]{8,}/g },
  { label: "GitHub token", pattern: /gh[pousr]_[A-Za-z0-9]{30,}/g },
  { label: "GitHub fine-grained token", pattern: /github_pat_[A-Za-z0-9_]{50,}/g },
  { label: "AWS access key id", pattern: /(?:AKIA|ASIA)[0-9A-Z]{16}/g },
  { label: "Slack token", pattern: /xox[abprs]-[A-Za-z0-9-]{10,}/g },
  { label: "OpenAI API key", pattern: /sk-[A-Za-z0-9]{32,}/g },
  { label: "Anthropic API key", pattern: /sk-ant-[A-Za-z0-9_-]{20,}/g },
  {
    label: "non-empty client_secret",
    pattern: /["']client_secret["']\s*:\s*["'](?!\s*["'])[^"'\r\n]{8,}["']/g,
  },
  { label: "private key", pattern: /-{5}BEGIN [A-Z ]+PRIVATE KEY-{5}/g },
];

function git(arguments_, encoding = "utf8") {
  return execFileSync("git", arguments_, {
    cwd: process.cwd(),
    encoding,
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function gitBuffer(arguments_, input) {
  return execFileSync("git", arguments_, {
    cwd: process.cwd(),
    input,
    maxBuffer: 256 * 1024 * 1024,
    stdio: ["pipe", "pipe", "pipe"],
  });
}

function nullSeparated(value) {
  return value.split("\0").filter(Boolean);
}

/**
 * Binary-ish files are no longer skipped wholesale: a credential pasted into a file
 * that happens to contain a NUL byte is still a leak. The text is scanned as Latin-1
 * so every byte maps to one character and no encoding can hide a match.
 */
export function scanEntries(entries) {
  const findings = [];
  for (const { path, text, revision } of entries) {
    const scanText = text.includes("\0") ? Buffer.from(text, "utf8").toString("latin1") : text;
    for (const rule of rules) {
      rule.pattern.lastIndex = 0;
      if (rule.pattern.test(scanText)) findings.push({ label: rule.label, path, revision });
    }
  }
  return findings;
}

function currentEntries() {
  const paths = nullSeparated(
    git(["ls-files", "--cached", "--others", "--exclude-standard", "-z"]),
  );
  return paths
    .filter((path) => existsSync(path))
    .map((path) => ({ path, text: readFileSync(path, "utf8") }));
}

function historicalEntries() {
  const objects = git(["rev-list", "--objects", "--all"]).trim().split("\n").filter(Boolean);
  const paths = new Map();
  for (const object of objects) {
    const separator = object.indexOf(" ");
    const hash = separator === -1 ? object : object.slice(0, separator);
    const path = separator === -1 ? undefined : object.slice(separator + 1);
    if (path && !paths.has(hash)) paths.set(hash, path);
  }
  const hashes = [...paths.keys()];
  const batch = gitBuffer(["cat-file", "--batch"], `${hashes.join("\n")}\n`);
  const entries = [];
  let offset = 0;
  for (const expectedHash of hashes) {
    const headerEnd = batch.indexOf(10, offset);
    if (headerEnd === -1) throw new Error("Unexpected git cat-file output");
    const [hash, type, sizeText] = batch.subarray(offset, headerEnd).toString("utf8").split(" ");
    const size = Number(sizeText);
    const contentStart = headerEnd + 1;
    const contentEnd = contentStart + size;
    if (hash !== expectedHash || !Number.isSafeInteger(size) || contentEnd > batch.length) {
      throw new Error("Invalid git cat-file batch record");
    }
    if (type === "blob") {
      entries.push({
        path: paths.get(hash),
        revision: "history",
        text: batch.subarray(contentStart, contentEnd).toString("utf8"),
      });
    }
    offset = contentEnd + 1;
  }
  return entries;
}

export function auditRepository() {
  const findings = scanEntries([...currentEntries(), ...historicalEntries()]);
  const unique = new Map(
    findings.map((finding) => [
      `${finding.label}:${finding.revision ?? "worktree"}:${finding.path}`,
      finding,
    ]),
  );
  if (unique.size === 0) return;
  const summary = [...unique.values()]
    .map(({ label, path, revision }) => `${label}: ${revision ? `${revision}:` : ""}${path}`)
    .join("\n");
  throw new Error(`Repository credential audit failed:\n${summary}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    auditRepository();
    process.stdout.write("Repository credential audit passed.\n");
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : "Audit failed"}\n`);
    process.exitCode = 1;
  }
}
