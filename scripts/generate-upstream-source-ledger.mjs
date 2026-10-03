#!/usr/bin/env node

import { createHash } from "node:crypto";
import { readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { readStableTextFile } from "./read-stable-file.mjs";
import { readPinnedUpstreamSnapshot, UPSTREAM_COMMIT } from "./upstream-snapshot.mjs";

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

export function sourceLineAnchor(value) {
  return new RegExp(`^[\\t ]*${escapeRegExp(value)}[\\t ]*$`, "mu");
}

const CLIENT_REGIONS = [
  {
    id: "metadata-bootstrap",
    domain: "metadata/bootstrap",
    anchor: sourceLineAnchor("// ==UserScript=="),
  },
  {
    id: "constants-shared-state",
    domain: "state",
    anchor: sourceLineAnchor("// ---------- A. 常量与共享状态 ----------"),
  },
  {
    id: "trajectory-recorder",
    domain: "trajectory",
    anchor: sourceLineAnchor("// ---------- Trajectory: isolated recording and storage ----------"),
  },
  {
    id: "multi-session-runtime",
    domain: "runtime",
    anchor: sourceLineAnchor("// ---------- 多会话并行基础设施 ----------"),
  },
  {
    id: "config-storage",
    domain: "storage",
    anchor: sourceLineAnchor("// ---------- B. 配置与存储 ----------"),
  },
  {
    id: "drive-backup",
    domain: "drive",
    anchor: sourceLineAnchor(
      "// ---------- Google Drive 云端备份（OAuth 统一由 drive-auth 托管） ----------",
    ),
  },
  {
    id: "long-running-state-tools",
    domain: "state-tools",
    anchor: sourceLineAnchor(
      "// ---------- 长程任务状态存档（var_save/var_load/var_clear）----------",
    ),
  },
  {
    id: "dom-snapshot",
    domain: "page-snapshot",
    anchor: sourceLineAnchor(
      "// ---------- C. DOM 快照引擎（参考 page-agent 元素定位策略） ----------",
    ),
  },
  {
    id: "page-events",
    domain: "page-events",
    anchor: sourceLineAnchor(
      "// ---------- 页面操作事件引擎（对齐 page-agent / user-event / puppeteer USKeyboardLayout 精简版） ----------",
    ),
  },
  {
    id: "selection-context",
    domain: "selection",
    anchor: sourceLineAnchor(
      "// ---------- C2. 页面选中内容（用户选中元素/文字 → LLM 上下文） ----------",
    ),
  },
  {
    id: "network-dom-observer",
    domain: "observers",
    anchor: sourceLineAnchor(
      "// ---------- D2.5. 网络/DOM 观察（记录页面请求与 DOM 变化，供 Agent 推断功能与底层 API） ----------",
    ),
  },
  {
    id: "dom-edit-helpers",
    domain: "page-edit",
    anchor: sourceLineAnchor(
      "// ---------- D2. DOM 编辑工具辅助（确认 / 消毒 / 属性归一） ----------",
    ),
  },
  {
    id: "structured-ui",
    domain: "page-ui",
    anchor: sourceLineAnchor(
      "// ---------- D3. create_ui：结构化 UI 构建（白名单元素/事件/动作，零 JS 注入） ----------",
    ),
  },
  {
    id: "magnet-search",
    domain: "search",
    anchor: sourceLineAnchor(
      "// ---- search_magnet 磁力搜索：多站并发（站点池实测无盾/SSR 可抓；新增站点只需加一条） ----",
    ),
  },
  {
    id: "console-capture",
    domain: "observers",
    anchor: sourceLineAnchor(
      "// ---- console 捕获：页面脚本日志诊断（console_logs 工具数据源，LRU 500 条） ----",
    ),
  },
  {
    id: "builtin-tools",
    domain: "tools",
    anchor: sourceLineAnchor(
      "// ---- D3.2 内置操作工具（TOOL_IMPL：快照/点击/输入/按键/下拉/滚动/读取/跳转/搜索…） ----",
    ),
  },
  {
    id: "verification-tools",
    domain: "verification",
    anchor: sourceLineAnchor(
      "// ---- D3.3 校验工具：verify_html（静态/iframe 渲染/视觉）/ verify_js ----",
    ),
  },
  {
    id: "result-timeout",
    domain: "tool-runtime",
    anchor: sourceLineAnchor("// ---- D3.4 结果序列化 / 工具超时保护 ----"),
  },
  {
    id: "tool-execution-boundary",
    domain: "tool-runtime",
    anchor: /^[\t ]*\/\*\*\r?\n[\t ]*\* 注册工具的同址运行时描述符。/mu,
  },
  {
    id: "server-tools",
    domain: "server-client",
    anchor: sourceLineAnchor(
      "// ---------- 可插拔本地 Server（server 工具：抓取/批量/文件读写） ----------",
    ),
  },
  {
    id: "tool-registry",
    domain: "tool-runtime",
    anchor: sourceLineAnchor("// ---- D3.6 Tool Registry / memorize ----"),
  },
  {
    id: "screenshot-engine",
    domain: "screenshot",
    anchor: sourceLineAnchor("// ---------- D4. 截图引擎（take_screenshot 的渲染层） ----------"),
  },
  {
    id: "screenshot-recognition",
    domain: "screenshot-ui",
    anchor: sourceLineAnchor(
      "// ---------- 截图识别（快捷键选区截图：页面内选区 / 屏幕级；复制 / 下载 / 问 Agent） ----------",
    ),
  },
  {
    id: "attachments",
    domain: "attachments",
    anchor: sourceLineAnchor("// ---------- 输入框附件（主 Agent / Inline 通用） ----------"),
  },
  {
    id: "iframe-renderer",
    domain: "preview",
    anchor: sourceLineAnchor("// ---------- 可复用 HTML iframe 渲染组件 ----------"),
  },
  {
    id: "custom-tools",
    domain: "custom-tools",
    anchor: sourceLineAnchor("// ---------- E. 自定义工具系统 ----------"),
  },
  {
    id: "network-layer",
    domain: "provider-network",
    anchor: sourceLineAnchor("function gmFetch(url, options = {}) {"),
  },
  {
    id: "annotations",
    domain: "research",
    anchor: sourceLineAnchor(
      "// ---------- F1. 阅读标注系统（V3 DB projection + 用户操作 facade） ----------",
    ),
  },
  {
    id: "conversation-anchors",
    domain: "research",
    anchor: sourceLineAnchor(
      "// ---------- F2. 对话锚点（「问 Agent」绑定选中段落：持久化对话 + hover 继续/删除） ----------",
    ),
  },
  {
    id: "selection-toolbar",
    domain: "ui",
    anchor: sourceLineAnchor(
      "// ---------- 选区上下文浮条：选中文本后在选区附近浮现（高亮/注释），替代面板内按钮 ----------",
    ),
  },
  {
    id: "mouse-activity",
    domain: "observers",
    anchor: sourceLineAnchor(
      "// ---------- 鼠标活动追踪（get_mouse_activity 工具数据源） ----------",
    ),
  },
  {
    id: "annotation-toolbar",
    domain: "ui",
    anchor: sourceLineAnchor("// ---------- 对话锚点 hover 浮条 ----------"),
  },
  {
    id: "translation",
    domain: "research",
    anchor: sourceLineAnchor(
      "// ---------- F2.5. 翻译（复用原 generation，结果提交为 V3 annotation） ----------",
    ),
  },
  {
    id: "inline-agent",
    domain: "ui",
    anchor: sourceLineAnchor(
      "// ---------- Inline Agent Shell（共享 Agent Core 的紧凑视图） ----------",
    ),
  },
  {
    id: "llm-client",
    domain: "provider",
    anchor: sourceLineAnchor("// ---------- F. LLM 客户端 (SSE + 超时重试) ----------"),
  },
  {
    id: "agent-subagents",
    domain: "agent",
    anchor: sourceLineAnchor("// ---------- G. 系统提示与 Agent 循环 ----------"),
  },
  {
    id: "usage",
    domain: "usage",
    anchor: sourceLineAnchor(
      "// ---------- 用量统计：轮次 / 上下文 / 累计 token / 单轮耗时（设置「显示用量总览」开启后展示） ----------",
    ),
  },
  {
    id: "auto-steering",
    domain: "agent",
    anchor: sourceLineAnchor(
      "// ---- Auto Steering：run 结束后（除用户主动停止外任何停止）judge 分析停止原因并决定是否开新一轮 ----",
    ),
  },
  {
    id: "reasoning-bank",
    domain: "agent",
    anchor: sourceLineAnchor(
      "// ---- 失败自动反思（借鉴 ReasoningBank）：用户显式开启后，run 以非瞬时 error 收尾时追加一条经验 ----",
    ),
  },
  {
    id: "markdown",
    domain: "ui",
    anchor: sourceLineAnchor("// ---------- H. Markdown 渲染 (XSS 安全) ----------"),
  },
  {
    id: "ui-css",
    domain: "ui",
    anchor: sourceLineAnchor("// ---------- I. UI / DOM / CSS ----------"),
  },
  {
    id: "floating-layout",
    domain: "ui",
    anchor: sourceLineAnchor(
      "// ---------- I1. 浮动布局（FAB 图标可拖动，位置持久化；面板按 FAB 位置智能弹出） ----------",
    ),
  },
  {
    id: "host-accommodation",
    domain: "ui",
    anchor: sourceLineAnchor(
      "// ---------- I1.5. 宿主站点让位 + 选中动作快捷键 + 标注分档降级 ----------",
    ),
  },
  {
    id: "conversation-list",
    domain: "ui",
    anchor: sourceLineAnchor(
      "// ---------- 会话列表下拉（切换 / 重命名 / 删除；运行中可切换/新建——并行语义） ----------",
    ),
  },
  {
    id: "message-render",
    domain: "ui",
    anchor: sourceLineAnchor("// ---- I1.5.2 消息渲染：用户/助手/编辑/转向标记 ----"),
  },
  {
    id: "stream-render",
    domain: "ui",
    anchor: sourceLineAnchor(
      "// ---- I1.5.3 流式渲染：思考/内容/状态/文件卡片/页面内预览/lightbox ----",
    ),
  },
  {
    id: "tool-render",
    domain: "ui",
    anchor: sourceLineAnchor("// ---- I1.5.4 工具调用渲染 / 消息折叠 / 附件缩略条 ----"),
  },
  {
    id: "attachment-tray",
    domain: "ui",
    anchor: sourceLineAnchor("// ---------- 附件缩略条 ----------"),
  },
  {
    id: "settings-ui",
    domain: "ui",
    anchor: sourceLineAnchor("// ---- I1.5.5 设置弹窗：概览/打开/连接测试/表单读写 ----"),
  },
  {
    id: "conversation-operations",
    domain: "ui",
    anchor: sourceLineAnchor("// ---- I1.5.6 会话操作：新建/发送/转向/停止/工具徽标 ----"),
  },
  {
    id: "custom-tool-modal",
    domain: "ui",
    anchor: sourceLineAnchor("// ---- I1.5.7 自定义工具管理弹窗：查看/配置 JSON ----"),
  },
  {
    id: "mount-chat",
    domain: "ui",
    anchor: sourceLineAnchor("// ---- I1.5.8 mountChat：面板/FAB/各弹窗 DOM 装配 ----"),
  },
  {
    id: "lifecycle-hooks",
    domain: "lifecycle-hooks",
    anchor: sourceLineAnchor("// ---------- Persistent Lifecycle Hooks ----------"),
  },
  {
    id: "startup",
    domain: "startup",
    anchor: sourceLineAnchor("// ---------- J. 启动 ----------"),
  },
];

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function linesOf(source) {
  const lines = source.split(/\r?\n/u);
  if (lines.at(-1) === "") lines.pop();
  return lines;
}

function matchIndexes(source, anchor) {
  const flags = anchor.flags.includes("g") ? anchor.flags : `${anchor.flags}g`;
  return [...source.matchAll(new RegExp(anchor.source, flags))].map((match) => match.index);
}

function resolveRegionSpecs(file, source, specs) {
  const resolved = [];
  let previousStart = 0;
  for (const spec of specs) {
    const indexes = matchIndexes(source, spec.anchor);
    if (indexes.length === 0) throw new Error(`${file} region ${spec.id} anchor is missing`);
    if (indexes.length !== 1) throw new Error(`${file} region ${spec.id} anchor is not unique`);
    const startLine = linesOf(source.slice(0, indexes[0])).length + 1;
    if (startLine <= previousStart) {
      throw new Error(`${file} region ${spec.id} anchor is out of order`);
    }
    previousStart = startLine;
    resolved.push({ ...spec, startLine });
  }
  if (resolved[0]?.startLine !== 1) {
    throw new Error(`${file} first region anchor must resolve to line 1`);
  }
  return resolved;
}

function buildRegions(file, source, specs, existingById) {
  const lines = linesOf(source);
  return specs.map(({ id, startLine, domain }, index) => {
    const endLine = (specs[index + 1]?.startLine ?? lines.length + 1) - 1;
    const sourceSha256 = sha256(lines.slice(startLine - 1, endLine).join("\n"));
    const existing = existingById.get(`${file}:${id}`);
    if (existing?.sourceSha256 === sourceSha256) {
      return { ...existing, startLine, endLine, domain };
    }
    return {
      file,
      id,
      startLine,
      endLine,
      sourceSha256,
      domain,
      status: "unreviewed",
      upstreamSymbols: [],
      extensionPaths: [],
      testPaths: [],
      visualStates: [],
      serverLinks: [],
      nativeUpgrade: null,
      reviewNotes: "",
    };
  });
}

function buildWholeFileRegion(file, source, { id, domain }, existingById) {
  const lines = linesOf(source);
  if (lines.length === 0) throw new Error(`${file} source is empty`);
  const sourceSha256 = sha256(lines.join("\n"));
  const existing = existingById.get(`${file}:${id}`);
  if (existing?.sourceSha256 === sourceSha256) {
    return { ...existing, startLine: 1, endLine: lines.length, domain };
  }
  return {
    file,
    id,
    startLine: 1,
    endLine: lines.length,
    sourceSha256,
    domain,
    status: "unreviewed",
    upstreamSymbols: [],
    extensionPaths: [],
    testPaths: [],
    visualStates: [],
    serverLinks: [],
    nativeUpgrade: null,
    reviewNotes: "",
  };
}

const SERVER_DOMAINS = {
  app: "server-http",
  auth: "server-auth",
  config: "server-config",
  fetch: "server-fetch",
  files: "server-files",
  main: "server-startup",
  "remote-control": "server-remote",
  shared: "server-shared",
  storage: "server-storage",
  tools: "server-tools",
  tts: "server-tts",
  version: "server-config",
};

function serverSourceIdentity(relativePath) {
  const stem = relativePath.replace(/\.ts$/u, "").replaceAll(path.sep, "/");
  const root = stem.split("/")[0];
  return {
    key: `server/${stem}`,
    id: `server-module-${stem.replace(/[^a-z0-9]+/giu, "-").toLowerCase()}`,
    domain: SERVER_DOMAINS[root] ?? "server",
  };
}

async function listTypeScriptSources(directory, prefix = "") {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const relativePath = prefix ? path.join(prefix, entry.name) : entry.name;
    if (entry.isDirectory()) {
      files.push(...(await listTypeScriptSources(path.join(directory, entry.name), relativePath)));
    } else if (entry.isFile() && entry.name.endsWith(".ts") && !entry.name.endsWith(".d.ts")) {
      files.push(relativePath);
    }
  }
  return files;
}

export async function discoverServerSources(root, serverRootPath) {
  const absoluteRoot = path.resolve(root, serverRootPath);
  const relativeFiles = (await listTypeScriptSources(absoluteRoot)).sort((left, right) =>
    left.localeCompare(right),
  );
  return Promise.all(
    relativeFiles.map(async (relativePath) => ({
      ...serverSourceIdentity(relativePath),
      path: path.posix.join(
        serverRootPath.replaceAll(path.sep, "/"),
        relativePath.replaceAll(path.sep, "/"),
      ),
      source: await readStableTextFile(path.join(absoluteRoot, relativePath)),
    })),
  );
}

export function generateSourceLedger({
  clientSource,
  serverSources,
  existing = { regions: [] },
  baselineDate,
  clientPath,
  clientRegionSpecs = CLIENT_REGIONS,
}) {
  if (!Array.isArray(serverSources) || serverSources.length === 0) {
    throw new Error("server source files are missing");
  }
  const serverKeys = new Set();
  const serverIds = new Set();
  for (const descriptor of serverSources) {
    if (!descriptor.key || !descriptor.path || !descriptor.id || !descriptor.domain) {
      throw new Error("invalid server source descriptor");
    }
    if (serverKeys.has(descriptor.key))
      throw new Error(`duplicate server file key: ${descriptor.key}`);
    if (serverIds.has(descriptor.id))
      throw new Error(`duplicate server region id: ${descriptor.id}`);
    serverKeys.add(descriptor.key);
    serverIds.add(descriptor.id);
  }
  const existingById = new Map(
    (existing.regions ?? []).map((region) => [`${region.file}:${region.id}`, region]),
  );
  const resolvedClientRegions = resolveRegionSpecs("client", clientSource, clientRegionSpecs);
  const clientIds = new Set(resolvedClientRegions.map(({ id }) => id));
  for (const id of serverIds) {
    if (clientIds.has(id)) throw new Error(`duplicate source region id: ${id}`);
  }
  const files = {
    client: {
      path: clientPath,
      lineCount: linesOf(clientSource).length,
      sha256: sha256(clientSource),
    },
  };
  for (const descriptor of serverSources) {
    files[descriptor.key] = {
      path: descriptor.path,
      lineCount: linesOf(descriptor.source).length,
      sha256: sha256(descriptor.source),
    };
  }
  return {
    schemaVersion: 1,
    baselineDate,
    files,
    regions: [
      ...buildRegions("client", clientSource, resolvedClientRegions, existingById),
      ...serverSources.map((descriptor) =>
        buildWholeFileRegion(descriptor.key, descriptor.source, descriptor, existingById),
      ),
    ],
  };
}

async function main() {
  const root = process.cwd();
  const ledgerPath = path.resolve(root, "docs/upstream-source-ledger.json");
  const snapshot = await readPinnedUpstreamSnapshot(root);
  const { clientSource, clientPath } = snapshot;
  const serverSources = snapshot.serverSources.map(({ path: file, source }) => ({
    ...serverSourceIdentity(file.slice(4)),
    path: `git:${UPSTREAM_COMMIT}:${file}`,
    source,
  }));
  const existingSource = await readFile(ledgerPath, "utf8").catch(() => '{"regions":[]}');
  const ledger = generateSourceLedger({
    clientSource,
    serverSources,
    existing: JSON.parse(existingSource),
    baselineDate: new Date().toISOString().slice(0, 10),
    clientPath,
  });
  ledger.baselineCommit = snapshot.commit;
  await writeFile(ledgerPath, `${JSON.stringify(ledger, null, 2)}\n`);
  process.stdout.write(
    `Updated ${path.relative(root, ledgerPath)}: ${Object.values(ledger.files).reduce((total, file) => total + file.lineCount, 0)} lines, ${ledger.regions.length} regions.\n`,
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    process.stderr.write(
      `${error instanceof Error ? error.message : "Source ledger generation failed"}\n`,
    );
    process.exitCode = 1;
  });
}
