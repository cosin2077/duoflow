#!/usr/bin/env node

import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";

import { auditUpstreamFiles } from "./audit-upstream-alignment.mjs";
import { readStableTextFile } from "./read-stable-file.mjs";

function sourceLines(source) {
  const lines = source.split(/\r?\n/u);
  if (lines.at(-1) === "") lines.pop();
  return lines;
}

function buildLineResolver(source) {
  const starts = [0];
  for (let index = 0; index < source.length; index += 1) {
    if (source[index] === "\n") starts.push(index + 1);
  }
  return (offset) => {
    let low = 0;
    let high = starts.length;
    while (low + 1 < high) {
      const middle = Math.floor((low + high) / 2);
      if ((starts[middle] ?? 0) <= offset) low = middle;
      else high = middle;
    }
    return low + 1;
  };
}

function collectMatches(source, pattern, project) {
  const lineOf = buildLineResolver(source);
  return [...source.matchAll(pattern)].map((match) => project(match, lineOf(match.index ?? 0)));
}

function uniqueFirst(items, keyOf) {
  const seen = new Set();
  return items.filter((item) => {
    const key = keyOf(item);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function groupLines(items, valueKey, outputKey) {
  const grouped = new Map();
  for (const item of items) {
    const value = item[valueKey];
    const lines = grouped.get(value) ?? new Set();
    lines.add(item.line);
    grouped.set(value, lines);
  }
  return [...grouped.entries()]
    .map(([value, lines]) => ({ [outputKey]: value, lines: [...lines].sort((a, b) => a - b) }))
    .sort((left, right) => String(left[outputKey]).localeCompare(String(right[outputKey])));
}

function decodeStaticLiteral(value) {
  return value
    .replace(/\\n/gu, "\n")
    .replace(/\\r/gu, "\r")
    .replace(/\\t/gu, "\t")
    .replace(/\\([\\"'`])/gu, "$1");
}

function declarations(source) {
  const functions = collectMatches(
    source,
    /\b(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)\s*\(/gu,
    (match, line) => ({ name: match[1], line }),
  );
  const classes = collectMatches(source, /\bclass\s+([A-Za-z_$][\w$]*)\b/gu, (match, line) => ({
    name: match[1],
    line,
  }));
  const constants = collectMatches(source, /\bconst\s+([A-Za-z_$][\w$]*)\s*=/gu, (match, line) => ({
    name: match[1],
    line,
  }));
  return {
    functions: uniqueFirst(functions, ({ name }) => name),
    classes: uniqueFirst(classes, ({ name }) => name),
    constants: uniqueFirst(constants, ({ name }) => name),
  };
}

function storageKeys(source) {
  return uniqueFirst(
    collectMatches(
      source,
      /\bconst\s+((?:LS|GM|SS|IDB)_[A-Z0-9_]+)\s*=\s*(["'`])([^\r\n]*?)\2/gu,
      (match, line) => ({
        constant: match[1],
        key: decodeStaticLiteral(match[3] ?? ""),
        line,
      }),
    ),
    ({ constant, key }) => `${constant}\0${key}`,
  );
}

function gmApis(source) {
  return groupLines(
    collectMatches(source, /\b(GM_[A-Za-z][A-Za-z0-9_]*)\b/gu, (match, line) => ({
      name: match[1],
      line,
    })),
    "name",
    "name",
  );
}

function domSelectors(source) {
  const callSelectors = collectMatches(
    source,
    /\b(?:querySelector(?:All)?|closest|matches)\s*\(\s*(["'`])([^\r\n]*?)\1/gu,
    (match, line) => ({ selector: decodeStaticLiteral(match[2] ?? ""), line }),
  );
  const ids = collectMatches(
    source,
    /\bgetElementById\s*\(\s*(["'`])([^\r\n]*?)\1/gu,
    (match, line) => ({ selector: `#${decodeStaticLiteral(match[2] ?? "")}`, line }),
  );
  return groupLines([...callSelectors, ...ids], "selector", "selector");
}

function uiSelectorTokens(source) {
  return groupLines(
    collectMatches(
      source,
      /(?<![\w-])([.#](?:pc|wa|webassist)[A-Za-z0-9_-]*)/gu,
      (match, line) => ({ selector: match[1], line }),
    ),
    "selector",
    "selector",
  );
}

function events(source) {
  return groupLines(
    collectMatches(
      source,
      /\b(?:addEventListener|removeEventListener)\s*\(\s*(["'`])([A-Za-z][A-Za-z0-9:_-]*)\1/gu,
      (match, line) => ({ name: match[2], line }),
    ),
    "name",
    "name",
  );
}

function errorMessages(source) {
  const patterns = [
    /\bthrow\s+new\s+(?:Error|TypeError|RangeError)\s*\(\s*(["'])([^\r\n]*?)\1/gu,
    /\berror\s*:\s*(["'])([^\r\n]*?)\1/gu,
    /\bshowToast\s*\(\s*(["'])([^\r\n]*?)\1/gu,
  ];
  return groupLines(
    patterns.flatMap((pattern) =>
      collectMatches(source, pattern, (match, line) => ({
        message: decodeStaticLiteral(match[2] ?? ""),
        line,
      })),
    ),
    "message",
    "message",
  );
}

export function buildUpstreamSurfaceIndex({
  clientSource,
  clientVersion,
  clientSha256,
  toolContracts,
  settingsFields,
  serverVersion,
  serverSha256,
  serverRoutes,
  serverTools,
}) {
  return {
    schemaVersion: 1,
    source: {
      client: {
        version: clientVersion,
        sha256: clientSha256,
        lineCount: sourceLines(clientSource).length,
      },
      server: { version: serverVersion, sha256: serverSha256 },
    },
    tools: toolContracts,
    settingsFields,
    storageKeys: storageKeys(clientSource),
    gmApis: gmApis(clientSource),
    declarations: declarations(clientSource),
    domSelectors: domSelectors(clientSource),
    uiSelectorTokens: uiSelectorTokens(clientSource),
    events: events(clientSource),
    errorMessages: errorMessages(clientSource),
    server: { routes: serverRoutes, tools: serverTools },
  };
}

export async function readCurrentUpstreamSurfaceIndex(root = process.cwd()) {
  const clientPath = path.resolve(
    root,
    "../web-assist-server/userscript/tampermonkey.web-assist.js",
  );
  const serverDir = path.resolve(root, "../web-assist-server");
  const clientSource = await readStableTextFile(clientPath, {
    validate: (source) => /^\s*\/\/\s*@version\s+[^\s]+\s*$/mu.test(source),
  });
  const audit = await auditUpstreamFiles({ clientPath, clientSource, serverDir });
  return buildUpstreamSurfaceIndex({
    clientSource,
    clientVersion: audit.client.version,
    clientSha256: audit.client.sha256,
    toolContracts: audit.client.toolContracts,
    settingsFields: audit.client.settingsFields,
    serverVersion: audit.server.version,
    serverSha256: audit.server.sha256,
    serverRoutes: audit.server.routes,
    serverTools: audit.server.tools,
  });
}

async function main() {
  const mode = process.argv[2];
  if (mode !== "--write" && mode !== "--check") {
    throw new Error("usage: generate-upstream-surface-index.mjs --write|--check");
  }
  const root = process.cwd();
  const target = path.resolve(root, "docs/upstream-surface-index.json");
  const serialized = `${JSON.stringify(await readCurrentUpstreamSurfaceIndex(root), null, 2)}\n`;
  if (mode === "--write") {
    await writeFile(target, serialized);
    process.stdout.write(`Updated ${path.relative(root, target)}\n`);
    return;
  }
  const current = await readFile(target, "utf8").catch(() => "");
  if (current !== serialized) throw new Error("upstream surface index drifted; run --write");
  process.stdout.write("Upstream surface index is current.\n");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : "Surface index failed"}\n`);
    process.exitCode = 1;
  });
}
