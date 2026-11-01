#!/usr/bin/env node

import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { readUpstreamFile, upstreamGitPath, upstreamRepository } from "./upstream-snapshot.mjs";

const rootDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ledgerPath = path.join(rootDirectory, "docs/upstream-source-ledger.json");
const workspaceRequire = createRequire(path.join(rootDirectory, "package.json"));
const ts = workspaceRequire("typescript");
const compilerOptions = {
  target: ts.ScriptTarget.ES2023,
  module: ts.ModuleKind.NodeNext,
  removeComments: true,
};
const EXPECTED_NATIVE_UPGRADES = {
  "server/auth/auth-tenant": {
    testPaths: ["apps/server/test/auth/auth-tenant.test.ts"],
    requiredLocalEvidence: ["allowsUnauthenticatedHost", "未配置鉴权时只能监听 localhost"],
    nativeUpgrade:
      "未配置鉴权时限制监听地址为 localhost、127.0.0.1 或 ::1，避免服务意外暴露到远程网络。",
    reviewNotes:
      "除排版外，本地增加未鉴权远程监听拒绝逻辑；auth-tenant.test.ts 覆盖拒绝路径。其余上游功能保留，仍需生产配置验收。",
  },
  "server/version": {
    testPaths: ["apps/server/test/http/openapi-contract.test.ts"],
    requiredLocalEvidence: [
      "function readVersion()",
      '"../../package.json"',
      '"../../../package.json"',
    ],
    nativeUpgrade:
      "版本读取兼容源码、构建输出和测试目录的包根位置，避免独立测试/构建布局读取错误 manifest。",
    reviewNotes:
      "本地以有界候选路径替代单一 package.json 相对路径；OpenAPI contract test 验证 /health 和 OpenAPI 暴露的版本。",
  },
  "server/app": {
    testPaths: ["apps/server/test/legacy/security.test.mjs"],
    requiredLocalEvidence: ["drainRequestBody", "DRAIN_LIMIT_BYTES"],
    nativeUpgrade:
      "错误响应前排空未读完的请求体（上限 8 MiB），避免 bodyLimit 超限时 socket 被 RST，客户端只能拿到 fetch failed / EPIPE 而看不到 413。",
    reviewNotes:
      "Fastify 在 bodyLimit 触发后移除解析器监听并立即回包，此时客户端仍在写。security.test.mjs 断言超限上传必须收到干净 413 而非连接错误。",
  },
  "server/remote-control/task-coordinator": {
    testPaths: ["apps/server/test/remote-control/task-coordinator.test.ts"],
    requiredLocalEvidence: ["TERMINAL_TASK_MAX", "SWEEP_INTERVAL_MS", "sweepDue"],
    nativeUpgrade:
      "initialize 不缓存 rejection 以便瞬时 IO 失败后自愈；sweep 先判定后 clone 并移出请求路径；终态任务按 finishedAt 从旧到新淘汰。",
    reviewNotes:
      "原实现每次请求都全量 structuredClone 所有任务，且 initializePromise 会永久缓存 rejection。task-coordinator.test.ts 覆盖自愈、终态上限与零克隆路径。",
  },
  "server/remote-control/json-task-repository": {
    testPaths: ["apps/server/test/remote-control/json-task-repository.test.ts"],
    requiredLocalEvidence: ["CORRUPT_DIR", "已隔离"],
    nativeUpgrade:
      "loadAll 逐文件容错：损坏或文件名不匹配的 task 文件隔离进 .corrupt/ 并告警，不再阻塞启动。",
    reviewNotes:
      "原实现遇到单个坏文件即抛 AppError，配合 initializePromise 缓存 rejection 会让该租户 remote-control 恒 500 并拖垮全局 readiness。",
  },
  "server/http/routes/health-routes": {
    testPaths: ["apps/server/test/reliability/metrics-readiness.test.ts"],
    requiredLocalEvidence: ["probeTenants", "Promise.allSettled"],
    nativeUpgrade:
      "/health/ready 按租户聚合探测结果：单租户 remote 故障只记日志，不再让全局探针 503。",
    reviewNotes:
      "原实现对所有配置用户 await 且用 Promise.all 短路，任一租户异常即全局不可用。metrics-readiness.test.ts 覆盖聚合语义。",
  },
  "server/http/archive-contracts": {
    testPaths: ["apps/server/test/http/openapi-contract.test.ts"],
    requiredLocalEvidence: ["原始 UTF-8 文本明文", "上传时的同一份原始 UTF-8 文本明文"],
    nativeUpgrade:
      "补充 Archive v5 chunk 的编码说明：data 是原始 UTF-8 文本明文而非 base64，chunk hash 对应其 UTF-8 字节。",
    reviewNotes:
      "运行时 schema 值未改；仅补充 OpenAPI 描述，减少集成者按 base64 发送后得到 hash mismatch 的试错。openapi-contract.test.ts 锁定文档。",
  },
};
const SERVER_RUNTIME_ALIASES = {
  "server/vps/exec-gateway": { childEvents: "child" },
};

function runtimeAst(source, fileName, aliases = {}) {
  const result = ts.transpileModule(source, { compilerOptions, fileName });
  const diagnostics = result.diagnostics ?? [];
  if (diagnostics.some((diagnostic) => diagnostic.category === ts.DiagnosticCategory.Error)) {
    throw new Error(`TypeScript could not emit runtime AST for ${fileName}`);
  }
  const emitted = ts.createSourceFile(
    `${fileName}.js`,
    result.outputText,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.JS,
  );
  return normalizeNode(emitted, aliases);
}

function normalizeNode(node, aliases) {
  if (ts.isParenthesizedExpression(node)) return normalizeNode(node.expression, aliases);
  if (
    ts.isVariableStatement(node) &&
    node.declarationList.declarations.length === 1 &&
    isRuntimeAlias(node.declarationList.declarations[0], aliases)
  ) {
    return null;
  }
  if (ts.isIdentifier(node) && aliases[node.text]) {
    return [ts.SyntaxKind[node.kind], aliases[node.text]];
  }
  const children = [];
  ts.forEachChild(node, (child) => {
    const normalized = normalizeNode(child, aliases);
    if (normalized) children.push(normalized);
  });
  return children.length > 0
    ? [ts.SyntaxKind[node.kind], children]
    : [ts.SyntaxKind[node.kind], node.getText()];
}

function isRuntimeAlias(declaration, aliases) {
  return (
    declaration &&
    ts.isVariableDeclaration(declaration) &&
    ts.isIdentifier(declaration.name) &&
    declaration.initializer &&
    ts.isIdentifier(declaration.initializer) &&
    aliases[declaration.name.text] === declaration.initializer.text
  );
}

export function compareTranspiledRuntime(
  upstreamSource,
  localSource,
  fileName = "server.ts",
  aliases = {},
) {
  return (
    JSON.stringify(runtimeAst(upstreamSource, fileName)) ===
    JSON.stringify(runtimeAst(localSource, fileName, aliases))
  );
}

function exportedSymbols(source, fileName) {
  const sourceFile = ts.createSourceFile(
    fileName,
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const symbols = new Set();
  const hasExport = (node) =>
    ts.canHaveModifiers(node) &&
    (ts.getModifiers(node) ?? []).some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword);

  for (const statement of sourceFile.statements) {
    if (!hasExport(statement)) continue;
    if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        symbols.add(declaration.name.getText(sourceFile));
      }
    } else if ("name" in statement && statement.name) {
      symbols.add(statement.name.getText(sourceFile));
    } else {
      symbols.add("default export");
    }
  }
  return [...symbols].sort();
}

export async function auditUpstreamServerParity({ root = rootDirectory, ledger } = {}) {
  const currentLedger =
    ledger ??
    JSON.parse(await readFile(path.join(root, "docs/upstream-source-ledger.json"), "utf8"));
  const upstreamRoot = await upstreamRepository(root);
  const serverFiles = Object.entries(currentLedger.files).filter(([key]) => key !== "client");
  const verified = [];
  const mismatches = [];

  for (const [key, descriptor] of serverFiles) {
    const upstreamPath = path.resolve(root, descriptor.path);
    const relativePath = descriptor.path.startsWith("git:")
      ? upstreamGitPath(descriptor.path)
      : path.relative(upstreamRoot, upstreamPath);
    if (relativePath.startsWith(`..${path.sep}`) || path.isAbsolute(relativePath)) {
      throw new Error(`${key} upstream path is outside ../web-assist-server`);
    }
    const localPath = path.join(root, "apps/server", relativePath);
    const [upstreamSource, localSource] = await Promise.all([
      descriptor.path.startsWith("git:")
        ? readUpstreamFile(relativePath, root).then((buffer) => buffer.toString("utf8"))
        : readFile(upstreamPath, "utf8"),
      readFile(localPath, "utf8"),
    ]);
    const sourceHash = createHash("sha256").update(upstreamSource).digest("hex");
    const lineCount = upstreamSource
      .split(/\r?\n/u)
      .filter((line, index, lines) => !(index === lines.length - 1 && line === "")).length;
    if (sourceHash !== descriptor.sha256 || lineCount !== descriptor.lineCount) {
      throw new Error(`${key} upstream source drifted; refresh and review the source ledger first`);
    }
    const matches = compareTranspiledRuntime(
      upstreamSource,
      localSource,
      relativePath,
      SERVER_RUNTIME_ALIASES[key],
    );
    if (!matches) {
      mismatches.push({
        key,
        upstreamPath: descriptor.path,
        localPath: path.relative(root, localPath),
        symbols: exportedSymbols(upstreamSource, relativePath),
      });
      continue;
    }
    verified.push({
      key,
      upstreamPath: descriptor.path,
      localPath: path.relative(root, localPath),
      symbols: exportedSymbols(upstreamSource, relativePath),
    });
  }

  const expectedMismatches = new Set(Object.keys(EXPECTED_NATIVE_UPGRADES));
  const actualMismatches = new Set(mismatches.map(({ key }) => key));
  for (const key of expectedMismatches) {
    const evidence = EXPECTED_NATIVE_UPGRADES[key];
    const module = serverFiles.find(([moduleKey]) => moduleKey === key);
    if (!module || !actualMismatches.has(key)) {
      throw new Error(`${key} native-upgrade evidence no longer matches the expected source diff`);
    }
    const localPath = path.join(
      root,
      "apps/server",
      module[1].path.startsWith("git:")
        ? upstreamGitPath(module[1].path)
        : path.relative(upstreamRoot, path.resolve(root, module[1].path)),
    );
    const localSource = await readFile(localPath, "utf8");
    if (evidence.requiredLocalEvidence.some((text) => !localSource.includes(text))) {
      throw new Error(`${key} is missing its documented native-upgrade implementation`);
    }
  }
  const unexpected = mismatches.filter(({ key }) => !expectedMismatches.has(key));
  if (unexpected.length > 0 || actualMismatches.size !== expectedMismatches.size) {
    throw new Error(
      `Server runtime parity diverged beyond reviewed upgrades: ${mismatches.map(({ key }) => key).join(", ")}`,
    );
  }
  return { verified, nativeUpgrades: EXPECTED_NATIVE_UPGRADES, mismatches };
}

async function updateLedger(report) {
  const ledger = JSON.parse(await readFile(ledgerPath, "utf8"));
  const verifiedFiles = new Map(report.verified.map((item) => [item.key, item]));
  let updatedRegions = 0;

  for (const region of ledger.regions) {
    const evidence = verifiedFiles.get(region.file);
    if (!evidence) continue;
    region.status = "source-verified";
    region.upstreamSymbols = evidence.symbols.length > 0 ? evidence.symbols : [evidence.key];
    region.extensionPaths = [evidence.localPath];
    region.testPaths = ["scripts/audit-upstream-server-parity.test.mjs"];
    region.visualStates = [];
    region.reviewNotes =
      "同一 TypeScript 编译器转译后的 JavaScript AST 与当前上游相同；专用审计测试锁定此证据。源码一致不代表生产配置、跨进程互操作或真实 OAuth 已验收。";
    updatedRegions += 1;
  }

  for (const region of ledger.regions) {
    const upgrade = report.nativeUpgrades[region.file];
    if (!upgrade) continue;
    const evidence = report.mismatches.find(({ key }) => key === region.file);
    if (!evidence) continue;
    const descriptor = ledger.files[region.file];
    const relativePath = path.relative(
      rootDirectory,
      path.join(
        rootDirectory,
        "apps/server",
        descriptor.path.startsWith("git:")
          ? upstreamGitPath(descriptor.path)
          : path.relative(
              path.resolve(rootDirectory, "../web-assist-server"),
              path.resolve(rootDirectory, descriptor.path),
            ),
      ),
    );
    region.status = "native-upgrade-verified";
    region.upstreamSymbols = evidence.symbols.length > 0 ? evidence.symbols : [region.file];
    region.extensionPaths = [relativePath];
    region.testPaths = upgrade.testPaths;
    region.nativeUpgrade = upgrade.nativeUpgrade;
    region.reviewNotes = upgrade.reviewNotes;
    updatedRegions += 1;
  }

  await writeFile(ledgerPath, `${JSON.stringify(ledger, null, 2)}\n`, "utf8");
  return updatedRegions;
}

async function main() {
  const report = await auditUpstreamServerParity();
  const updatedRegions = process.argv.includes("--write-ledger") ? await updateLedger(report) : 0;
  process.stdout.write(
    `${JSON.stringify(
      {
        sourceVerifiedFiles: report.verified.length,
        nativeUpgradeFiles: Object.keys(report.nativeUpgrades).length,
        remainingReviewedDifferences: report.mismatches.map(({ key }) => key),
        updatedRegions,
      },
      null,
      2,
    )}\n`,
  );
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
