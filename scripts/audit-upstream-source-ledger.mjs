#!/usr/bin/env node

import { createHash } from "node:crypto";
import { readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";

import { readUpstreamFile, upstreamGitPath } from "./upstream-snapshot.mjs";

const COMPLETE_STATUSES = new Set([
  "oracle-verified",
  "native-upgrade-verified",
  "platform-limited",
  "source-verified",
]);

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function sourceLines(source) {
  const lines = source.split(/\r?\n/u);
  if (lines.at(-1) === "") lines.pop();
  return lines;
}

function assertNonEmptyStrings(region, field) {
  const value = region[field];
  if (!Array.isArray(value) || value.length === 0 || value.some((item) => !item?.trim())) {
    throw new Error(`${region.id} is missing ${field}`);
  }
}

async function validateCompleteEvidence(region, rootDirectory) {
  if (COMPLETE_STATUSES.has(region.status)) {
    assertNonEmptyStrings(region, "upstreamSymbols");
    assertNonEmptyStrings(region, "extensionPaths");
    assertNonEmptyStrings(region, "testPaths");
    if (region.domain === "ui") assertNonEmptyStrings(region, "visualStates");
    if (!region.reviewNotes?.trim()) throw new Error(`${region.id} is missing reviewNotes`);
    if (region.status === "native-upgrade-verified" && !region.nativeUpgrade?.trim()) {
      throw new Error(`${region.id} is missing nativeUpgrade`);
    }
  }
  const auditRoot = await realpath(rootDirectory);
  for (const field of ["extensionPaths", "testPaths"]) {
    const evidencePaths = Array.isArray(region[field]) ? region[field] : [];
    for (const relativePath of evidencePaths) {
      const lexicalPath = path.resolve(rootDirectory, relativePath);
      const relativeToRoot = path.relative(rootDirectory, lexicalPath);
      if (
        path.isAbsolute(relativePath) ||
        relativeToRoot === ".." ||
        relativeToRoot.startsWith(`..${path.sep}`)
      ) {
        throw new Error(
          `${region.id} references ${field} path outside audit root: ${relativePath}`,
        );
      }
      let absolutePath;
      try {
        absolutePath = await realpath(lexicalPath);
      } catch {
        throw new Error(`${region.id} references missing ${field} file: ${relativePath}`);
      }
      const realRelativeToRoot = path.relative(auditRoot, absolutePath);
      if (
        realRelativeToRoot === ".." ||
        realRelativeToRoot.startsWith(`..${path.sep}`) ||
        path.isAbsolute(realRelativeToRoot)
      ) {
        throw new Error(
          `${region.id} references ${field} path outside audit root: ${relativePath}`,
        );
      }
      try {
        const metadata = await stat(absolutePath);
        if (!metadata.isFile()) throw new Error("not a file");
      } catch {
        throw new Error(`${region.id} references missing ${field} file: ${relativePath}`);
      }
    }
  }
}

function validateLedgerShape(ledger) {
  if (ledger?.schemaVersion !== 1) throw new Error("unsupported source ledger schema");
  if (!ledger.files || typeof ledger.files !== "object") {
    throw new Error("source ledger files are missing");
  }
  if (!Array.isArray(ledger.regions)) throw new Error("source ledger regions are missing");
}

export async function auditSourceLedger({
  ledger,
  requireComplete = false,
  rootDirectory = process.cwd(),
}) {
  validateLedgerShape(ledger);
  const entries = await Promise.all(
    Object.entries(ledger.files).map(async ([key, descriptor]) => {
      const source = descriptor.path.startsWith("git:")
        ? (await readUpstreamFile(upstreamGitPath(descriptor.path), rootDirectory)).toString("utf8")
        : await readFile(path.resolve(rootDirectory, descriptor.path), "utf8");
      const lines = sourceLines(source);
      if (lines.length !== descriptor.lineCount) {
        throw new Error(
          `${key} line count drift: expected ${descriptor.lineCount}, received ${lines.length}`,
        );
      }
      const fileSha256 = sha256(source);
      if (fileSha256 !== descriptor.sha256) {
        throw new Error(
          `${key} file SHA-256 drift: expected ${descriptor.sha256}, received ${fileSha256}`,
        );
      }
      return [key, { descriptor, lines }];
    }),
  );
  const sources = new Map(entries);
  const ids = new Set();
  for (const region of ledger.regions) {
    if (ids.has(region.id)) throw new Error(`duplicate region id: ${region.id}`);
    ids.add(region.id);
    const file = sources.get(region.file);
    if (!file) throw new Error(`unknown ledger file: ${region.file}`);
    if (
      !Number.isInteger(region.startLine) ||
      !Number.isInteger(region.endLine) ||
      region.startLine < 1 ||
      region.endLine < region.startLine ||
      region.endLine > file.lines.length
    ) {
      throw new Error(`${region.file} region ${region.id} is out of bounds`);
    }
    if (
      region.status === "source-verified" &&
      region.file !== "server" &&
      !region.file.startsWith("server/")
    ) {
      throw new Error(`${region.id} uses source-verified outside a Server module`);
    }
  }

  const reportFiles = {};
  for (const [key, file] of sources) {
    const regions = ledger.regions
      .filter((region) => region.file === key)
      .sort((left, right) => left.startLine - right.startLine);
    let expectedStart = 1;
    let coveredLines = 0;
    for (const region of regions) {
      if (region.startLine > expectedStart) {
        throw new Error(`${key} line gap: expected ${expectedStart}, received ${region.startLine}`);
      }
      if (region.startLine < expectedStart) {
        throw new Error(
          `${key} line overlap: expected ${expectedStart}, received ${region.startLine}`,
        );
      }
      coveredLines += region.endLine - region.startLine + 1;
      expectedStart = region.endLine + 1;
    }
    if (expectedStart <= file.lines.length) {
      throw new Error(`${key} line gap: expected ${expectedStart}, received EOF`);
    }
    reportFiles[key] = {
      lineCount: file.lines.length,
      coveredLines,
      coverage: coveredLines / file.lines.length,
    };
  }

  for (const region of ledger.regions) {
    const file = sources.get(region.file);
    const regionSource = file.lines.slice(region.startLine - 1, region.endLine).join("\n");
    const regionSha256 = sha256(regionSource);
    if (regionSha256 !== region.sourceSha256) {
      throw new Error(
        `${region.file} region ${region.id} SHA-256 drift: expected ${region.sourceSha256}, received ${regionSha256}`,
      );
    }
    await validateCompleteEvidence(region, rootDirectory);
  }

  const statuses = {};
  const incompleteRegions = [];
  for (const region of ledger.regions) {
    statuses[region.status] = (statuses[region.status] ?? 0) + 1;
    if (!COMPLETE_STATUSES.has(region.status)) incompleteRegions.push(region.id);
  }
  const sortedStatuses = Object.fromEntries(
    Object.entries(statuses).sort(([left], [right]) => left.localeCompare(right)),
  );
  if (requireComplete && incompleteRegions.length > 0) {
    throw new Error(`incomplete source regions: ${incompleteRegions.join(", ")}`);
  }

  return { files: reportFiles, statuses: sortedStatuses, incompleteRegions };
}

const KNOWN_FLAGS = new Set(["--allow-incomplete", "--ledger"]);

/**
 * Arguments are parsed explicitly: guessing "the first argument that ends in .json"
 * silently audits the wrong file as soon as another JSON path (a report destination,
 * for example) appears on the command line.
 */
export function parseLedgerArguments(argv) {
  const positional = [];
  let ledger;
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--ledger") {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith("--")) {
        throw new Error("--ledger requires a path argument");
      }
      ledger = value;
      index += 1;
      continue;
    }
    if (argument.startsWith("--")) {
      if (!KNOWN_FLAGS.has(argument)) throw new Error(`unknown argument: ${argument}`);
      continue;
    }
    positional.push(argument);
  }
  if (positional.length > 1) {
    throw new Error(`unexpected argument: ${positional[1]}`);
  }
  const selected = ledger ?? positional[0] ?? "docs/upstream-source-ledger.json";
  return { ledgerPath: path.resolve(process.cwd(), selected) };
}

async function main() {
  const { ledgerPath } = parseLedgerArguments(process.argv.slice(2));
  const ledger = JSON.parse(await readFile(ledgerPath, "utf8"));
  const result = await auditSourceLedger({
    ledger,
    requireComplete: !process.argv.includes("--allow-incomplete"),
  });
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    process.stderr.write(
      `${error instanceof Error ? error.message : "Source ledger audit failed"}\n`,
    );
    process.exitCode = 1;
  });
}
