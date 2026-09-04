import assert from "node:assert/strict";
import test from "node:test";

import { buildUpstreamSurfaceIndex } from "./generate-upstream-surface-index.mjs";

test("indexes the upstream public surface with source line evidence", () => {
  const clientSource = [
    "// @version 1.2.3",
    "// @grant GM_getValue",
    'const SCRIPT_VERSION = "1.2.3";',
    'const LS_SETTINGS = "wa_settings";',
    'const DEFAULT_CHAT_SETTINGS = { model: "", maxTurns: 10 };',
    'const TOOL_DEFS_BASE = [{ name: "page_snapshot", parameters: { type: "object", properties: {}, required: [] } }];',
    "function mountChat() {",
    '  const root = document.querySelector("#webassist-root");',
    '  root?.addEventListener("click", onClick);',
    '  if (!root) throw new Error("主面板缺失");',
    "}",
  ].join("\n");

  const index = buildUpstreamSurfaceIndex({
    clientSource,
    clientVersion: "1.2.3",
    clientSha256: "client-sha",
    toolContracts: [{ name: "page_snapshot", properties: [], required: [], enums: {} }],
    settingsFields: ["maxTurns", "model"],
    serverSha256: "server-sha",
    serverVersion: "2.0.0",
    serverRoutes: ["GET /health"],
    serverTools: ["server_info"],
  });

  assert.deepEqual(index.source, {
    client: { version: "1.2.3", sha256: "client-sha", lineCount: 11 },
    server: { version: "2.0.0", sha256: "server-sha" },
  });
  assert.deepEqual(index.tools, [
    { name: "page_snapshot", properties: [], required: [], enums: {} },
  ]);
  assert.deepEqual(index.settingsFields, ["maxTurns", "model"]);
  assert.deepEqual(index.storageKeys, [{ constant: "LS_SETTINGS", key: "wa_settings", line: 4 }]);
  assert.deepEqual(index.gmApis, [{ name: "GM_getValue", lines: [2] }]);
  assert.deepEqual(index.declarations.functions, [{ name: "mountChat", line: 7 }]);
  assert.deepEqual(index.domSelectors, [{ selector: "#webassist-root", lines: [8] }]);
  assert.deepEqual(index.events, [{ name: "click", lines: [9] }]);
  assert.deepEqual(index.errorMessages, [{ message: "主面板缺失", lines: [10] }]);
  assert.deepEqual(index.server, {
    routes: ["GET /health"],
    tools: ["server_info"],
  });
});
