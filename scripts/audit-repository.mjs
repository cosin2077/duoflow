#!/usr/bin/env node

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";

const BYTES_PER_MIB = 1024 * 1024;

/**
 * Hard ceiling for the output of a single git invocation. Node's default is 1 MiB,
 * which this repository's history blows through; an unbounded buffer would trade the
 * ENOBUFS crash for an OOM, so the ceiling stays finite and every git read stays below it.
 */
const DEFAULT_MAX_OUTPUT_BYTES = 64 * BYTES_PER_MIB;

/** Hashes per `cat-file --batch-check` call; its per-object line stays tiny. */
const BATCH_CHECK_CHUNK_OBJECTS = 2000;

/** Bytes reserved per object for the `<hash> <type> <size>\n` header. */
const RECORD_OVERHEAD_BYTES = 64;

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
  {
    label: "private key",
    pattern:
      /-{5}BEGIN (?:[A-Z ]+PRIVATE KEY-{5}|PRIVATE KEY-{5}(?:\\r?\\n|\r?\n)[A-Za-z0-9+/=]{16,})/g,
  },
];

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < BYTES_PER_MIB) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / BYTES_PER_MIB).toFixed(1)} MiB`;
}

function runGit(arguments_, { cwd, encoding, input, maxOutputBytes = DEFAULT_MAX_OUTPUT_BYTES }) {
  const options = {
    cwd,
    maxBuffer: maxOutputBytes,
    stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
  };
  if (encoding !== undefined) options.encoding = encoding;
  if (input !== undefined) options.input = input;
  try {
    return execFileSync("git", arguments_, options);
  } catch (error) {
    if (error?.code === "ENOBUFS") {
      throw new Error(
        `git ${arguments_.join(" ")} exceeded the ${formatBytes(maxOutputBytes)} output limit; ` +
          "read it in smaller batches or raise the audit buffer limit",
      );
    }
    throw error;
  }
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

export function currentEntries({ cwd = process.cwd(), maxOutputBytes } = {}) {
  const paths = nullSeparated(
    runGit(["ls-files", "--cached", "--others", "--exclude-standard", "-z"], {
      cwd,
      encoding: "utf8",
      maxOutputBytes,
    }),
  );
  return paths
    .filter((path) => existsSync(resolve(cwd, path)))
    .map((path) => ({ path, text: readFileSync(resolve(cwd, path), "utf8") }));
}

/** Size in bytes of every blob among the given hashes; non-blobs and unknown objects are omitted. */
function blobSizes(hashes, { cwd, maxOutputBytes }) {
  const sizes = new Map();
  for (let index = 0; index < hashes.length; index += BATCH_CHECK_CHUNK_OBJECTS) {
    const chunk = hashes.slice(index, index + BATCH_CHECK_CHUNK_OBJECTS);
    const output = runGit(["cat-file", "--batch-check=%(objectname) %(objecttype) %(objectsize)"], {
      cwd,
      encoding: "utf8",
      input: `${chunk.join("\n")}\n`,
      maxOutputBytes,
    });
    for (const line of output.split("\n")) {
      if (!line) continue;
      const [hash, type, sizeText] = line.split(" ");
      const size = Number(sizeText);
      if (type === "blob" && Number.isSafeInteger(size)) sizes.set(hash, size);
      // 非 blob（tree/tag）按契约省略；但缺失对象不能静默跳过 ——
      // 那会让它从审计范围里消失，把"没扫到"误报成"没问题"。
      else if (type === "missing" || type === undefined)
        throw new Error(`git object ${hash} is missing or unreadable`);
    }
  }
  return sizes;
}

/** Read one `cat-file --batch` response whose object count and byte size were bounded up front. */
function readBatch(hashes, paths, { cwd, maxOutputBytes }) {
  const batch = runGit(["cat-file", "--batch"], {
    cwd,
    input: `${hashes.join("\n")}\n`,
    maxOutputBytes,
  });
  const entries = [];
  let offset = 0;
  for (const expectedHash of hashes) {
    const headerEnd = batch.indexOf(10, offset);
    if (headerEnd === -1) throw new Error("Unexpected git cat-file output");
    const [hash, type, sizeText] = batch.subarray(offset, headerEnd).toString("utf8").split(" ");
    if (hash !== expectedHash) throw new Error("Invalid git cat-file batch record");
    if (type !== "blob") {
      throw new Error(`git object ${hash} resolved to ${type} instead of blob`);
    }
    const size = Number(sizeText);
    const contentStart = headerEnd + 1;
    const contentEnd = contentStart + size;
    if (!Number.isSafeInteger(size) || contentEnd > batch.length) {
      throw new Error("Invalid git cat-file batch record");
    }
    entries.push({
      path: paths.get(hash),
      revision: "history",
      text: batch.subarray(contentStart, contentEnd).toString("utf8"),
    });
    offset = contentEnd + 1;
  }
  return entries;
}

export function historicalEntries({ cwd = process.cwd(), maxOutputBytes } = {}) {
  const objects = runGit(["rev-list", "--objects", "--all"], {
    cwd,
    encoding: "utf8",
    maxOutputBytes,
  })
    .trim()
    .split("\n")
    .filter(Boolean);
  const paths = new Map();
  for (const object of objects) {
    const separator = object.indexOf(" ");
    const hash = separator === -1 ? object : object.slice(0, separator);
    const path = separator === -1 ? undefined : object.slice(separator + 1);
    if (path && !paths.has(hash)) paths.set(hash, path);
  }
  const limit = maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;
  // Half the ceiling, so pipe overhead and the batch header can never push past it.
  const batchBudget = Math.max(1, Math.floor(limit / 2));
  const entries = [];
  let batch = [];
  let batchBytes = 0;
  const flush = () => {
    if (batch.length === 0) return;
    // 逐条追加而不是 entries.push(...readBatch(...))：分批只按字节数封顶，
    // 大量极小的 blob 会让展开的参数个数超过 JS 上限并抛 RangeError。
    for (const entry of readBatch(batch, paths, { cwd, maxOutputBytes })) entries.push(entry);
    batch = [];
    batchBytes = 0;
  };
  for (const [hash, size] of blobSizes([...paths.keys()], { cwd, maxOutputBytes })) {
    if (batch.length > 0 && batchBytes + size + RECORD_OVERHEAD_BYTES > batchBudget) flush();
    if (size + RECORD_OVERHEAD_BYTES > batchBudget) {
      throw new Error(
        `git object ${paths.get(hash) ?? hash} is ${formatBytes(size)}, above the ` +
          `${formatBytes(batchBudget)} batch budget; raise AUDIT_MAX_OUTPUT_BYTES or ` +
          `DEFAULT_MAX_OUTPUT_BYTES to scan it`,
      );
    }
    batch.push(hash);
    batchBytes += size + RECORD_OVERHEAD_BYTES;
  }
  flush();
  return entries;
}

export function auditRepository(options = {}) {
  const findings = scanEntries([...currentEntries(options), ...historicalEntries(options)]);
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
