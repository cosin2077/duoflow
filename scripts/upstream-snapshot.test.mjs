import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { readUpstreamFile, UPSTREAM_COMMIT, upstreamRepository } from "./upstream-snapshot.mjs";

const git = (cwd, args, options = {}) =>
  execFileSync("git", args, { cwd, encoding: "utf8", ...options }).trim();

// 本仓库自包含，默认不附带上游 git 仓库；没有上游时跳过而不是失败。
// 要运行：在 WEB_ASSIST_UPSTREAM_REPO 指向含固定提交 7ad6548 的检出。
async function requireUpstream(t) {
  try {
    const repository = await upstreamRepository();
    git(repository, ["cat-file", "-e", `${UPSTREAM_COMMIT}^{commit}`]);
  } catch {
    t.skip("上游 git 仓库不可用（设置 WEB_ASSIST_UPSTREAM_REPO 后可运行）");
    return false;
  }
  return true;
}

test("pins Git objects even when the sibling has a replacement ref", async (t) => {
  if (!(await requireUpstream(t))) return;
  const directory = await mkdtemp(path.join(tmpdir(), "wa-upstream-git-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const project = path.join(directory, "web-assist");
  const sibling = path.join(directory, "web-assist-server");
  await mkdir(project);
  git(project, ["init", "--quiet"]);
  git(directory, [
    "clone",
    "--quiet",
    "--shared",
    "--no-checkout",
    await upstreamRepository(),
    sibling,
  ]);
  const expected = await readUpstreamFile(undefined, project);
  const blob = git(sibling, ["hash-object", "-w", "--stdin"], { input: "replacement source\n" });
  const child = git(sibling, ["mktree"], {
    input: `100644 blob ${blob}\ttampermonkey.web-assist.js\n`,
  });
  const tree = git(sibling, ["mktree"], { input: `040000 tree ${child}\tuserscript\n` });
  const replacement = git(
    sibling,
    ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.test", "commit-tree", tree],
    { input: "replacement fixture\n" },
  );
  git(sibling, ["replace", UPSTREAM_COMMIT, replacement]);
  assert.equal(
    git(sibling, ["show", `${UPSTREAM_COMMIT}:userscript/tampermonkey.web-assist.js`]),
    "replacement source",
  );
  assert.deepEqual(await readUpstreamFile(undefined, project), expected);
});
test("rejects paths outside the committed upstream tree", async () => {
  for (const file of ["../.env", "/tmp/source", "HEAD:source"])
    await assert.rejects(readUpstreamFile(file), /Invalid upstream file path/u);
});
