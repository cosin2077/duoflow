#!/usr/bin/env node
/**
 * 从私仓按 `docs/oss-release-manifest.md` 的白名单生成公仓工作树。
 *
 * 设计约束（与清单一致）：
 * - 私仓是唯一真相源；本脚本只做「拷贝 + 校验」，不写 git 历史、不 push。
 * - 共享文件逐字节一致：拷贝后重新比对 sha256，不一致即失败。
 * - 公仓 overlay（LICENSE / README / CONTRIBUTING / SECURITY / .github）由本脚本从
 *   私仓拷贝，但允许它们与私仓「不同」——它们在公仓本就独立维护。
 * - 默认 dry-run：只报告会拷贝什么、会排除什么；`--write` 才真正落盘。
 *
 * 用法：
 *   node scripts/publish-oss.mjs --dest ../web-assist-oss              # dry-run
 *   node scripts/publish-oss.mjs --dest ../web-assist-oss --write      # 落盘
 *   node scripts/publish-oss.mjs --dest ../web-assist-oss --write --clean
 *                                                                      # 落盘前清空目标目录中的
 *                                                                      # 受管文件（保留 .git 与
 *                                                                      # 目标目录里公仓独有的未受管文件）
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/**
 * 随公仓发布的白名单（glob 由 git ls-files 的 pathspec 表达）。
 * 与 docs/oss-release-manifest.md 保持一致。
 */
export const PUBLISH_PATHS = [
  "apps/extension",
  "apps/server",
  "apps/companion",
  "apps/website",
  "packages",
  "scripts",
  "assets",
  "docs/README.md",
  "docs/architecture.md",
  "docs/security.md",
  "docs/alignment.md",
  "docs/agent-evaluation.md",
  "docs/design",
  "docs/remote-control-ws-architecture.md",
  "docs/oss-release-manifest.md",
  "biome.json",
  "tsconfig.base.json",
  "package.json",
  "pnpm-workspace.yaml",
  "pnpm-lock.yaml",
  ".gitignore",
  "AGENTS.md",
  // overlay：这些文件在公仓独立维护，允许与私仓不同。
  "LICENSE",
  "README.md",
  "CONTRIBUTING.md",
  "SECURITY.md",
  ".github",
];

/**
 * 不发布的私仓专属文件。
 *
 * - `scripts/publish-oss.*`：描述「私仓 → 公仓」的发布过程，在公仓里既无意义，
 *   也会让公仓的 `test:scripts` 反过来尝试再次发布。
 * - `docs/oss-release-manifest.md`：发布清单本身，含私仓的排除规则。
 * - `docs/alignment.md`：上游对齐清单，逐条引用私仓的验证记录与内部账本，公仓里链接会全部断裂。
 */
export const PUBLISH_EXCLUDED_FILES = new Set([
  "scripts/publish-oss.mjs",
  "scripts/publish-oss.test.mjs",
  "docs/oss-release-manifest.md",
  "docs/alignment.md",
]);

/**
 * overlay 内容：公仓用这些文件替换私仓版本（不参与逐字节校验）。
 * 键是公仓内相对路径，值是 `scripts/oss-overlay/` 下的模板文件名。
 */
export const OVERLAY_TEMPLATES = new Map([["docs/README.md", "docs/README.md"]]);

/** overlay 路径：公仓可独立修改，不参与「逐字节一致」校验。 */
export const OVERLAY_PATHS = new Set([
  "LICENSE",
  "README.md",
  "CONTRIBUTING.md",
  "SECURITY.md",
  ".gitignore",
]);

/**
 * 公仓专用 `.gitignore` 追加块。
 *
 * 私仓把 `docs/reviews/**` 入库（它是开发期评审档案），但公仓不发布该目录；e2e 用例仍会
 * 往 `docs/reviews/` 写截图，因此公仓必须忽略它，否则跑完 e2e 会让工作树变脏。
 */
export const PUBLIC_GITIGNORE_APPENDIX = [
  "",
  "# 公仓不发布 docs/reviews（内部评审档案），但 e2e 会往这里写截图，必须忽略。",
  "/docs/reviews/",
].join("\n");

/** 公仓构建永远不会用到的私仓产物，即使出现在白名单目录里也要排除。 */
const EXCLUDED_SUFFIXES = [".test-results", "/test-results/", "/playwright-report/"];
const EXCLUDED_PATH_SEGMENTS = [
  "node_modules/",
  "/.output/",
  "/.wxt/",
  "/dist/",
  "/release/",
  "/coverage/",
  "/test-results/",
  "/playwright-report/",
];

function isOverlayPath(relPath) {
  const [first] = relPath.split("/");
  if (OVERLAY_PATHS.has(relPath)) return true;
  if (first === ".github") return true;
  return false;
}

function isExcluded(relPath) {
  if (relPath.startsWith("node_modules/")) return true;
  if (EXCLUDED_SUFFIXES.some((suffix) => relPath.endsWith(suffix))) return true;
  return EXCLUDED_PATH_SEGMENTS.some((segment) => `/${relPath}/`.includes(segment));
}

/** 已跟踪文件 + 未跟踪但未忽略的文件（发布要包含新增但尚未提交的改动时用）。 */
function listSourceFiles() {
  const tracked = execFileSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8" })
    .split("\0")
    .filter(Boolean);
  const untracked = execFileSync("git", ["ls-files", "--others", "--exclude-standard", "-z"], {
    cwd: root,
    encoding: "utf8",
  })
    .split("\0")
    .filter(Boolean);
  return [...new Set([...tracked, ...untracked])].sort();
}

function matchesPublishPath(relPath) {
  return PUBLISH_PATHS.some((prefix) => relPath === prefix || relPath.startsWith(`${prefix}/`));
}

export function selectPublishFiles(allFiles) {
  const selected = [];
  const excluded = [];
  for (const relPath of allFiles) {
    if (!matchesPublishPath(relPath)) {
      excluded.push({ relPath, reason: "不在白名单" });
      continue;
    }
    if (PUBLISH_EXCLUDED_FILES.has(relPath)) {
      excluded.push({ relPath, reason: "发布流程自身/私仓专属" });
      continue;
    }
    if (isExcluded(relPath)) {
      excluded.push({ relPath, reason: "构建/缓存产物" });
      continue;
    }
    selected.push(relPath);
  }
  return { selected, excluded };
}

async function sha256(filePath) {
  return createHash("sha256")
    .update(await readFile(filePath))
    .digest("hex");
}

function parseArgs(argv) {
  const args = { dest: undefined, write: false, clean: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--write") args.write = true;
    else if (arg === "--clean") args.clean = true;
    else if (arg === "--dest") {
      args.dest = argv[index + 1];
      index += 1;
    } else if (arg.startsWith("--dest=")) args.dest = arg.slice("--dest=".length);
    else throw new Error(`Unknown argument: ${arg}`);
  }
  if (!args.dest) throw new Error("Missing --dest <public-repo-worktree>");
  if (args.clean && !args.write) throw new Error("--clean requires --write");
  return args;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const destRoot = isAbsolute(args.dest) ? args.dest : resolve(process.cwd(), args.dest);
  if (destRoot === root || root.startsWith(`${destRoot}/`)) {
    throw new Error(`Refusing to publish into the source tree: ${destRoot}`);
  }

  const allFiles = listSourceFiles();
  const { selected, excluded } = selectPublishFiles(allFiles);

  const copied = [];
  const verified = [];
  const overlays = [];

  for (const relPath of selected) {
    const source = join(root, relPath);
    const target = join(destRoot, relPath);
    const overlay = isOverlayPath(relPath);
    if (overlay) overlays.push(relPath);
    if (!args.write) {
      copied.push(relPath);
      continue;
    }
    await mkdir(dirname(target), { recursive: true });
    await copyFile(source, target);
    copied.push(relPath);
    if (!overlay) {
      const [sourceHash, targetHash] = await Promise.all([sha256(source), sha256(target)]);
      if (sourceHash !== targetHash) {
        throw new Error(`Copy mismatch after writing ${relPath}`);
      }
      verified.push(relPath);
    }
  }

  if (args.write) {
    // overlay 模板：公仓用模板替换私仓版本（例如 docs/README.md 只列公仓真实存在的文档）。
    for (const [destRel, templateRel] of OVERLAY_TEMPLATES) {
      const target = join(destRoot, destRel);
      await mkdir(dirname(target), { recursive: true });
      await copyFile(join(root, "scripts/oss-overlay", templateRel), target);
    }
    // `.gitignore` 从私仓拷贝后追加公仓专用条目（忽略 e2e 会重写的 docs/reviews）。
    const gitignoreTarget = join(destRoot, ".gitignore");
    const current = await readFile(gitignoreTarget, "utf8");
    if (!current.includes("/docs/reviews/")) {
      await writeFile(gitignoreTarget, `${current.trimEnd()}\n${PUBLIC_GITIGNORE_APPENDIX}\n`);
    }
  }

  if (args.clean && args.write) {
    // 清掉目标目录里「受管但本轮不再发布」的遗留文件（例如上一版还在、这一版已从白名单移除）。
    // 只删受管路径下的文件，公仓独有的未受管文件不动。
    const removed = [];
    const existing = await listDestFiles(destRoot);
    for (const relPath of existing) {
      if (!matchesPublishPath(relPath)) continue;
      if (selected.includes(relPath)) continue;
      await rm(join(destRoot, relPath), { force: true });
      removed.push(relPath);
    }
    if (removed.length > 0) {
      process.stderr.write(`Removed ${removed.length} stale managed file(s):\n`);
      for (const relPath of removed.slice(0, 20)) process.stderr.write(`  - ${relPath}\n`);
      if (removed.length > 20) process.stderr.write(`  … ${removed.length - 20} more\n`);
    }
  }

  const summary = {
    mode: args.write ? "write" : "dry-run",
    destination: relative(process.cwd(), destRoot) || destRoot,
    selected: copied.length,
    overlays: overlays.length,
    verifiedIdentical: verified.length,
    excluded: excluded.length,
    excludedByReason: tally(excluded.map((entry) => entry.reason)),
    excludedSample: excluded.slice(0, 10).map((entry) => entry.relPath),
  };
  process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
}

async function listDestFiles(dir) {
  const out = [];
  const walk = async (current) => {
    const entries = await readdirSafe(current);
    for (const entry of entries) {
      const full = join(current, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === ".git" || entry.name === "node_modules") continue;
        await walk(full);
      } else {
        out.push(relative(dir, full).split("\\").join("/"));
      }
    }
  };
  await walk(dir);
  return out.sort();
}

async function readdirSafe(dir) {
  try {
    return await readdir(dir, { withFileTypes: true });
  } catch (error) {
    if (error?.code === "ENOENT") return [];
    throw error;
  }
}

function tally(values) {
  const counts = {};
  for (const value of values) counts[value] = (counts[value] ?? 0) + 1;
  return counts;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
