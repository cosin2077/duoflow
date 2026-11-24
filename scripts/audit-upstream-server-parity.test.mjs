import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import path from "node:path";
import test from "node:test";
import {
  auditUpstreamServerParity,
  compareTranspiledRuntime,
} from "./audit-upstream-server-parity.mjs";
import { UPSTREAM_COMMIT } from "./upstream-snapshot.mjs";

// 本仓库自包含，默认不附带上游 git 仓库；没有上游时跳过而不是失败。
// 要运行：在 WEB_ASSIST_UPSTREAM_REPO 指向含上游 Server/Client 的检出。
function upstreamAvailable() {
  const repository =
    process.env.WEB_ASSIST_UPSTREAM_REPO ?? path.resolve(process.cwd(), "../web-assist-server");
  try {
    execFileSync("git", ["cat-file", "-e", `${UPSTREAM_COMMIT}^{commit}`], {
      cwd: repository,
      stdio: "ignore",
    });
    return true;
  } catch {
    return false;
  }
}

test("server sources match the upstream runtime AST", async (t) => {
  if (!upstreamAvailable()) {
    t.skip("上游 git 仓库不可用（设置 WEB_ASSIST_UPSTREAM_REPO 后可运行）");
    return;
  }
  const report = await auditUpstreamServerParity();

  assert.equal(report.verified.length, 15);
  assert.deepEqual(report.mismatches.map(({ key }) => key).sort(), [
    "server/app",
    "server/auth/auth-tenant",
    "server/branding/logo",
    "server/config/config",
    "server/fetch/fetch-gateway",
    "server/files/file-workspace",
    "server/http/archive-contracts",
    "server/http/contracts",
    "server/http/openapi",
    "server/http/routes/fetch-file-routes",
    "server/http/routes/health-routes",
    "server/http/routes/remote-control-routes",
    "server/http/routes/tts-routes",
    "server/main",
    "server/remote-control/endpoint-registry",
    "server/remote-control/json-task-repository",
    "server/remote-control/task-coordinator",
    "server/storage/archive-repository",
    "server/storage/storage-policy",
    "server/storage/tenant-storage",
    "server/tools",
    "server/version",
    "server/vps/exec-gateway",
  ]);
});

test("runtime comparison ignores formatting and erased TypeScript types", () => {
  const upstream = 'export const value: string = "same";';
  const local = `export const value: string = "same";\n`;

  assert.equal(compareTranspiledRuntime(upstream, local), true);
});

test("runtime comparison detects behavior changes", () => {
  assert.equal(
    compareTranspiledRuntime("export const limit = 3;", "export const limit = 4;"),
    false,
  );
});
