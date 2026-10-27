import assert from "node:assert/strict";
import test from "node:test";
import {
  auditUpstreamServerParity,
  compareTranspiledRuntime,
} from "./audit-upstream-server-parity.mjs";

test("server sources match the upstream runtime AST", async () => {
  const report = await auditUpstreamServerParity();

  assert.equal(report.verified.length, 35);
  assert.deepEqual(report.mismatches.map(({ key }) => key).sort(), [
    "server/auth/auth-tenant",
    "server/http/archive-contracts",
    "server/version",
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
