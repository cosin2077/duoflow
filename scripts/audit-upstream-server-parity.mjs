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
    testPaths: [
      "apps/server/test/legacy/security.test.mjs",
      "apps/server/test/fetch/fetch-client-abort.test.ts",
    ],
    requiredLocalEvidence: ["drainRequestBody", "DRAIN_LIMIT_BYTES", "options.fetchGateway"],
    nativeUpgrade:
      "错误响应前排空未读完的请求体（上限 8 MiB），避免 bodyLimit 超限时 socket 被 RST，客户端只能拿到 fetch failed / EPIPE 而看不到 413；允许测试在真实 HTTP/auth 路由内注入抓取传输以验证调用断连取消。",
    reviewNotes:
      "Fastify 在 bodyLimit 触发后移除解析器监听并立即回包，此时客户端仍在写。security.test.mjs 断言超限上传必须收到干净 413 而非连接错误。fetch-client-abort.test.ts 经真实回环 HTTP client close 验证取消进入 fetch gateway。",
  },
  "server/fetch/fetch-gateway": {
    testPaths: [
      "apps/server/test/fetch/fetch-gateway.test.ts",
      "apps/server/test/fetch/fetch-client-abort.test.ts",
      "apps/extension/src/features/server/magnet-fetch-http.test.ts",
    ],
    requiredLocalEvidence: ["readonly fetchOnce", "options.signal", "signal?.throwIfAborted()"],
    nativeUpgrade:
      "fetchOne/fetchBatch 接收可选 AbortSignal；DNS 等待与 Node HTTP(S) request 均可取消，并在 redirect 循环与失败回退前再次检查取消。fetchOnce 注入仅为确定性回归测试 seam。",
    reviewNotes:
      "生产请求仍固定公用 fetchHttpOnce；接口断连由 fetch-file-routes 的 reply close/request aborted 驱动 signal。真实路由断连用例与确定性网关用例覆盖取消和顺序。磁力适配器有效读取上限为200 KiB（Server cap），每次Server请求显式16s（共享Client默认8s），在Agent 20s总预算内容忍慢索引；Server UA为web-assist-server/版本。",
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
  "server/branding/logo": {
    testPaths: ["apps/server/test/http/openapi-contract.test.ts"],
    requiredLocalEvidence: ["duoflow-icon.png", "DUOFLOW_LOGO_DATA_URL"],
    nativeUpgrade: "Server 内嵌品牌图标与常量同步升级为 DuoFlow（duoflow-icon.png / DUOFLOW_LOGO_DATA_URL）。",
    reviewNotes: "仅更新品牌文件名与导出常量名，运行时行为与 base64 内嵌逻辑保持一致。",
  },
  "server/config/config": {
    testPaths: ["apps/server/test/auth/server-auth.test.mjs"],
    requiredLocalEvidence: ['"/duoflow"', "duoflow-server"],
    nativeUpgrade: "Server 默认 basePath 升级为 /duoflow，错误提示同步为 duoflow-server。",
    reviewNotes: "保持 WA_BASE_PATH / --base-path 覆盖语义与路径归一化校验一致。",
  },
  "server/main": {
    testPaths: ["apps/server/test/auth/server-auth.test.mjs"],
    requiredLocalEvidence: ["duoflow server started"],
    nativeUpgrade: "启动日志文案同步品牌升级为 duoflow server started。",
    reviewNotes: "仅更新结构化日志消息文案，不改变启动与优雅退出流程。",
  },
  "server/storage/tenant-storage": {
    testPaths: ["apps/server/test/storage/tenant-storage.test.ts"],
    requiredLocalEvidence: ["duoflow-data"],
    nativeUpgrade: "租户数据根目录名同步品牌升级为 duoflow-data。",
    reviewNotes: "公开发布前一次性切换，保持多租户隔离与路径约束逻辑不变。",
  },
  "server/http/openapi": {
    testPaths: ["apps/server/test/http/openapi-contract.test.ts"],
    requiredLocalEvidence: ["DuoFlow Server", "DuoFlow Server · API 文档"],
    nativeUpgrade: "OpenAPI 文档标题、描述与 Scalar 页眉同步品牌升级为 DuoFlow Server。",
    reviewNotes: "保持鉴权与路由结构契约不变（默认挂载路径已升级为 /duoflow/api），并更新对外可见的产品品牌名称。",
  },
  "server/http/archive-contracts": {
    testPaths: ["apps/server/test/http/openapi-contract.test.ts"],
    requiredLocalEvidence: ["原始 UTF-8 文本明文", "上传时的同一份原始 UTF-8 文本明文"],
    nativeUpgrade:
      "补充 Archive v5 chunk 的编码说明：data 是原始 UTF-8 文本明文而非 base64，chunk hash 对应其 UTF-8 字节。",
    reviewNotes:
      "运行时 schema 值未改；仅补充 OpenAPI 描述，减少集成者按 base64 发送后得到 hash mismatch 的试错。openapi-contract.test.ts 锁定文档。",
  },
  "server/http/contracts": {
    testPaths: [
      "apps/server/test/files/file-workspace.test.ts",
      "apps/server/test/remote-control/task-coordinator.test.ts",
      "apps/server/test/http/remote-control-contract-parity.test.ts",
    ],
    requiredLocalEvidence: [
      "nextOffset",
      "TTS_TEXT_MAX_CHARS",
      "TTS_VOICE_PATTERN",
      '"output_limit"',
    ],
    nativeUpgrade:
      "fs/read 增加 offset/length/nextOffset 分页（nextOffset 按完整码点对齐）、TTS text 上限与 voice 形状校验、VPS exec 结果区分 timeout/output_limit。",
    reviewNotes:
      "上游读侧硬截断 500 KiB 且无分页参数，写入 0.5–2 MiB 的文件永远读不回来（数据丢失）。本地补齐分页并把续读偏移按码点对齐，避免多字节字符被切断。TTS 侧上游把任意 text/voice 直接拼进单条 SSML，本地加上限与形状校验。remote-control-contract-parity.test.ts 锁定契约包与 server 手写 schema 不再漂移。",
  },
  "server/files/file-workspace": {
    testPaths: ["apps/server/test/files/file-workspace.test.ts"],
    requiredLocalEvidence: ["nextOffset", "FILE_WORKSPACE_MAX_BYTES"],
    nativeUpgrade:
      "read 支持 offset/length 分页并返回按码点对齐的 nextOffset，使超过单次读取上限的文件可被完整读回。",
    reviewNotes:
      "上游 read 固定从头读 MAX_BYTES 且 FileReadBodySchema 无分页参数，写读上限不对称造成事实上的数据丢失。file-workspace.test.ts 覆盖分页往返、跨分页多字节边界与参数越界。",
  },
  "server/http/routes/fetch-file-routes": {
    testPaths: [
      "apps/server/test/files/file-workspace.test.ts",
      "apps/server/test/fetch/fetch-client-abort.test.ts",
    ],
    requiredLocalEvidence: [
      "request.body.offset",
      "request.body.length",
      "whileConnected",
      'reply.raw.once("close"',
      'request.raw.once("aborted"',
    ],
    nativeUpgrade:
      "fs/read 路由透传 offset/length 分页参数；/fetch 与 /fetch-batch 将请求体断连传播为下游 AbortSignal，并清理断连监听。",
    reviewNotes:
      "分页语义由 file-workspace.read 实现并测试；fetch-client-abort.test.ts 使用真实 loopback HTTP socket 中断验证 onRequest disconnect 会取消抓取层；路由 signal 在成功和失败路径均移除监听。",
  },
  "server/http/routes/tts-routes": {
    testPaths: ["apps/server/test/tts/edge-tts-adapter.test.ts"],
    requiredLocalEvidence: ["SYNTHESIS_FAILED", "request.log.warn"],
    nativeUpgrade:
      "合成失败时返回固定文案，上游错误细节只写服务端日志（附 requestId），不再把 ws/上游原文回显给客户端。",
    reviewNotes:
      "上游 catch 里直接 errorMessage(error) 回显，可能泄露上游与连接细节。行为改动仅在错误文案，成功路径不变。",
  },
  "server/storage/storage-policy": {
    testPaths: [
      "apps/server/test/storage/storage-policy.test.ts",
      "apps/server/test/files/file-workspace.test.ts",
      "apps/server/test/storage/archive-repository.test.ts",
    ],
    requiredLocalEvidence: ["#rescanUsage", "#applyUsageDelta", "usageRecheckIntervalMs"],
    nativeUpgrade:
      "受控写入用增量计数代替每次全树 readdir+lstat，并保留周期性全量对账；外部写入路径仍然强制重扫。",
    reviewNotes:
      "上游每次 #assertCanWriteMany 都递归整棵租户目录，archive 分块上传等于把 O(文件数) 乘以分块数。增量只覆盖经 StoragePolicy 的写入；reservation/子进程写入走 #rescanUsage，语义不变。storage-policy.test.ts 覆盖配额、磁盘下限、reservation 串行化与并发上传。",
  },
  "server/storage/archive-repository": {
    testPaths: ["apps/server/test/storage/archive-repository.test.ts"],
    requiredLocalEvidence: ["originPrefix", "不属于站点来源"],
    nativeUpgrade:
      "FileSystem catalog 中自称 origin 派生的 workspaceId 必须与所属 site.origin 一致，否则拒绝快照。",
    reviewNotes:
      "上游把 origin 传入 #validateFileSystem 后 void 掉，fileSystem 与站点来源没有任何绑定，同一份 catalog 可挂到任意 site。非 origin: 前缀的历史 workspace 不在此校验范围（服务端不按这些路径落盘，无穿越后果）。",
  },
  "server/tools": {
    testPaths: ["apps/server/test/http/vps-routes.test.ts"],
    requiredLocalEvidence: ["Server Workspace", "启发式"],
    nativeUpgrade:
      "server_fs_write 不再向模型声明服务端未校验的 confirmed 参数；server_shell 描述改为实际默认目录 Server Workspace，并声明受保护路径检查只是启发式。",
    reviewNotes:
      "上游工具描述让模型以为默认在 Agent Home（~）执行、且 confirmed 是服务端闸门，两者都与实现不符。vps-routes.test.ts 已断言不得暴露 confirmed。",
  },
  "server/vps/exec-gateway": {
    testPaths: [
      "apps/server/test/security/vps-exec-limits.test.ts",
      "apps/server/test/security/vps-exec-gateway.test.ts",
    ],
    requiredLocalEvidence: ["VpsExecStopReason", "output_limit", "启发式"],
    nativeUpgrade:
      "执行结果新增 reason: timeout|output_limit 区分终止原因；L1 受保护路径检查明确标注为降低误触的启发式而非安全边界。",
    reviewNotes:
      "上游把超时与输出超限都写成 truncated=true + exit:-1，调用方无法区分。truncated 保留以兼容旧调用方；reason 仅在主动终止时出现。",
  },
  "server/remote-control/endpoint-registry": {
    testPaths: [
      "apps/server/test/remote-control/ws-integration.test.mjs",
      "apps/server/test/remote-control/cancellation.test.ts",
    ],
    requiredLocalEvidence: ["upsert(endpoint: RemoteEndpoint)", "touchClient(clientId: string)"],
    nativeUpgrade:
      "0.90.0 的 Remote Control WebSocket 复用通道需要两条入口：`upsert` 让客户端经 WS 建连时直接注册/更新端点（无需先走 HTTP pull），`touchClient` 让心跳能刷新该客户端下所有端点的存活时间，避免 90s TTL 把正在活跃的长连接误回收。原有 pull 路径与 TTL 语义不变。",
    reviewNotes:
      "上游只提供 poll 驱动的端点生命周期，WS 模式下没有这两条入口就会退化成「建连即等 TTL」。ws-integration.test.mjs 覆盖 WS 建连、心跳续期与端点移除；HTTP pull 路径仍由现有用例覆盖。",
  },
  "server/http/routes/remote-control-routes": {
    testPaths: ["apps/server/test/remote-control/ws-integration.test.mjs"],
    requiredLocalEvidence: [
      "remote-control/ws-ticket",
      "remote-control/tasks/:taskId/stream",
      "clients/:clientId/conversations",
    ],
    nativeUpgrade:
      "新增三个路由支撑 WebSocket 化后的 Remote Control：`POST …/ws-ticket` 签发 30s 一次性票据（避免长期静态 Token 出现在 WS URL query 中）、`GET …/tasks/:taskId/stream` 提供 SSE 状态与增量推送、`GET …/clients/:clientId/conversations` 与其 `/:convId` 变体经 WS `rpc.call` 按需查询扩展本地会话。原 pull / cancel / handoff 等路由保持不变。",
    reviewNotes:
      "ws-integration.test.mjs 覆盖票据鉴权、任务实时派发与 result 回传、SSE 流以及 rpc 会话查询；HTTP pull 仍作为 WS 不可用时的降级路径由既有用例覆盖。",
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
      throw new Error(`${key} upstream path is outside the upstream repository`);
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
              await upstreamRepository(rootDirectory),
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
