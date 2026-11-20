import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import path from "node:path";
import { promisify } from "node:util";

const exec = promisify(execFile);
export const UPSTREAM_COMMIT = "7ad6548e6678b47423d71118936c59d99dd37b89";
const CLIENT_PATH = "userscript/tampermonkey.web-assist.js";
const sha256 = (value) => createHash("sha256").update(value).digest("hex");

export function upstreamGitPath(descriptor) {
  const prefix = `git:${UPSTREAM_COMMIT}:`;
  if (!descriptor.startsWith(prefix)) throw new Error("Unexpected upstream Git descriptor");
  return descriptor.slice(prefix.length);
}

export async function upstreamRepository(root = process.cwd()) {
  // 本仓库自包含；这里只在显式运行对齐审计（audit:upstream* / Oracle 测试）时，
  // 按固定提交号读取外部上游 git 仓库。默认仍按历史习惯找相邻目录，可用
  // WEB_ASSIST_UPSTREAM_REPO 覆盖到任意检出位置。
  if (process.env.WEB_ASSIST_UPSTREAM_REPO)
    return path.resolve(process.env.WEB_ASSIST_UPSTREAM_REPO);
  const { stdout } = await exec(
    "git",
    ["rev-parse", "--path-format=absolute", "--git-common-dir"],
    { cwd: root },
  );
  return path.resolve(stdout.trim(), "../../web-assist-server");
}

export async function readUpstreamFile(
  file = CLIENT_PATH,
  root = process.cwd(),
  commit = UPSTREAM_COMMIT,
) {
  if (!/^[0-9a-f]{40}$/u.test(commit)) throw new Error("Invalid upstream commit");
  if (file.startsWith("/") || file.split("/").includes("..") || file.includes(":")) {
    throw new Error("Invalid upstream file path");
  }
  const repository = await upstreamRepository(root);
  const { stdout } = await exec("git", ["--no-replace-objects", "show", `${commit}:${file}`], {
    cwd: repository,
    encoding: "buffer",
    maxBuffer: 16 * 1024 * 1024,
  });
  return stdout;
}

/**
 * 无上游时返回 `undefined` 而不是抛错，供参数化差分的测试文件在顶层调用：
 *
 * ```ts
 * const upstreamSource = (await tryReadUpstreamFile())?.toString("utf8");
 * describe.skipIf(!upstreamSource)("… against upstream", () => { … });
 * ```
 *
 * 本仓库自包含；公仓默认没有上游 git 仓库，这些差分测试应整份跳过而不是让整份文件加载失败。
 */
export async function tryReadUpstreamFile(
  file = CLIENT_PATH,
  root = process.cwd(),
  commit = UPSTREAM_COMMIT,
) {
  try {
    return await readUpstreamFile(file, root, commit);
  } catch {
    return undefined;
  }
}

export async function readPinnedUpstreamSnapshot(root = process.cwd()) {
  const repository = await upstreamRepository(root);
  const { stdout } = await exec(
    "git",
    ["--no-replace-objects", "ls-tree", "-r", "--name-only", UPSTREAM_COMMIT],
    {
      cwd: repository,
    },
  );
  const paths = stdout.trim().split("\n");
  const serverPaths = paths
    .filter((file) => file.startsWith("src/") && file.endsWith(".ts") && !file.endsWith(".d.ts"))
    .sort();
  const testPaths = paths
    .filter((file) => /^userscript\/test\/tampermonkey\.web-assist.*\.test\.mjs$/u.test(file))
    .sort();
  const sources = await Promise.all(
    serverPaths.map(async (file) => ({
      path: file,
      source: (await readUpstreamFile(file, root)).toString("utf8"),
    })),
  );
  const tests = await Promise.all(
    testPaths.map(async (file) => [
      path.basename(file),
      sha256(await readUpstreamFile(file, root)),
    ]),
  );
  const uiPath = "userscript/assets/tampermonkey.web-assist-ui.png";
  const [client, manifest, ui] = await Promise.all([
    readUpstreamFile(CLIENT_PATH, root),
    readUpstreamFile("package.json", root),
    paths.includes(uiPath) ? readUpstreamFile(uiPath, root) : undefined,
  ]);
  return {
    commit: UPSTREAM_COMMIT,
    clientPath: `git:${UPSTREAM_COMMIT}:${CLIENT_PATH}`,
    clientSource: client.toString("utf8"),
    serverDir: repository,
    serverSources: sources,
    serverProject: {
      version: JSON.parse(manifest.toString("utf8")).version,
      fileCount: sources.length,
      sha256: sha256(
        sources.map(({ path: file, source }) => `${file}\0${sha256(source)}\n`).join(""),
      ),
      source: sources.map(({ source }) => source).join("\n"),
    },
    ...(ui
      ? { uiReference: { path: `git:${UPSTREAM_COMMIT}:${uiPath}`, sha256: sha256(ui) } }
      : {}),
    behaviorTests: {
      directory: `git:${UPSTREAM_COMMIT}:userscript/test`,
      count: tests.length,
      sha256: sha256(tests.map(([file, hash]) => `${file}\0${hash}\n`).join("")),
    },
  };
}
