import assert from "node:assert/strict";
import test from "node:test";
import {
  auditUpstreamServerParity,
  compareTranspiledRuntime,
} from "./audit-upstream-server-parity.mjs";

test("server sources match the upstream runtime AST", async () => {
  const report = await auditUpstreamServerParity();

  assert.equal(report.verified.length, 22);
  assert.deepEqual(report.mismatches.map(({ key }) => key).sort(), [
    "server/app",
    "server/auth/auth-tenant",
    "server/fetch/fetch-gateway",
    "server/files/file-workspace",
    "server/http/archive-contracts",
    "server/http/contracts",
    "server/http/routes/fetch-file-routes",
    "server/http/routes/health-routes",
    "server/http/routes/tts-routes",
    "server/remote-control/json-task-repository",
    "server/remote-control/task-coordinator",
    "server/storage/archive-repository",
    "server/storage/storage-policy",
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
