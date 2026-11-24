import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { buildApp } from "../../src/app.js";
import { loadConfig } from "../../src/config/config.js";
import { SERVER_VERSION } from "../../src/version.js";

const API = "/duoflow/api";

test("OpenAPI 与 Scalar 使用运行时路由契约并受鉴权保护", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "wa-openapi-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const config = loadConfig(
    [],
    { WA_ROOT: root, WA_AUTH_TOKEN: "secret", WA_METRICS_TOKEN: "metrics-secret" },
    { projectDir: root },
  );
  const app = await buildApp({ config, logger: false });
  t.after(() => app.close());

  const authorization = "Bearer secret";
  const unauthenticatedDocs = await app.inject({ method: "GET", url: `${API}/docs` });
  assert.equal(unauthenticatedDocs.statusCode, 401);

  const openapi = await app.inject({
    method: "GET",
    url: `${API}/openapi.json`,
    headers: { authorization },
  });
  assert.equal(openapi.statusCode, 200);
  const document = openapi.json();
  assert.equal(document.openapi, "3.1.0");
  assert.equal(document.info.title, "DuoFlow Server");
  assert.equal(document.info.version, SERVER_VERSION);
  assert.deepEqual(Object.keys(document.components.securitySchemes).sort(), [
    "basicAuth",
    "bearerAuth",
  ]);
  for (const route of [
    "/duoflow/api/health",
    "/duoflow/api/tools",
    "/duoflow/api/fetch",
    "/duoflow/api/fs/write",
    "/duoflow/api/remote-control/tasks",
    "/duoflow/api/remote-control/tasks/{taskId}/event",
    "/duoflow/api/tts/edge",
  ]) {
    assert.ok(document.paths[route], `OpenAPI 应包含 ${route}`);
  }
  for (const route of [
    "/duoflow/api/config/dump",
    "/duoflow/api/config/load",
    "/duoflow/api/state/dump",
    "/duoflow/api/state/load",
    "/duoflow/api/conversations/dump",
    "/duoflow/api/conversations/search",
    "/duoflow/api/conversations/get",
    "/duoflow/api/storage/files",
    "/duoflow/api/storage/files/export",
    "/duoflow/api/storage/file",
    "/duoflow/api/storage/revisions",
  ]) {
    assert.equal(document.paths[route], undefined, `OpenAPI 不应再包含 ${route}`);
  }
  assert.deepEqual(document.paths[`${API}/health/live`].get.security, []);
  assert.deepEqual(document.paths[`${API}/metrics`].get.security, [{ bearerAuth: [] }]);
  const archiveManifestSchema =
    document.paths[`${API}/backups/snapshots`].post.requestBody.content["application/json"].schema;
  assert.match(JSON.stringify(archiveManifestSchema), /"enum":\[5\]/);
  const archiveChunkPut =
    document.paths[`${API}/backups/chunks/{hash}`].post.requestBody.content["application/json"]
      .schema;
  assert.match(JSON.stringify(archiveChunkPut), /原始 UTF-8 文本明文/);
  assert.ok(document.paths[`${API}/backups/snapshots/{id}`].delete);
  assert.match(
    JSON.stringify(document.paths[`${API}/backups/snapshots`].get.responses["200"]),
    /siteCount/,
  );
  assert.deepEqual(
    document.paths[`${API}/health`].get.responses["200"].content["application/json"].schema
      .required,
    ["ok", "name", "version", "serverVersion", "basePath", "capabilities", "root", "uptime"],
  );
  assert.equal(
    document.paths[`${API}/tts/edge`].post.responses["200"].content["audio/mpeg"].schema.format,
    "binary",
  );

  const docs = await app.inject({ method: "GET", url: `${API}/docs/`, headers: { authorization } });
  assert.equal(docs.statusCode, 200);
  assert.match(String(docs.headers["content-type"]), /^text\/html/);
  assert.match(docs.body, /DuoFlow Server|scalar/i);
  assert.match(docs.body, /<title>DuoFlow Server · API 文档<\/title>/);
  assert.match(docs.body, /<link rel="icon" type="image\/png" href="data:image\/png;base64,/);
  assert.match(docs.body, /<header class="wa-server-brand"><img src="data:image\/png;base64,/);
  const expectedLogo = await readFile(new URL("../../assets/duoflow-icon.png", import.meta.url));
  for (const pattern of [
    /<link rel="icon" type="image\/png" href="data:image\/png;base64,([A-Za-z0-9+/=]+)"/,
    /<header class="wa-server-brand"><img src="data:image\/png;base64,([A-Za-z0-9+/=]+)"/,
  ]) {
    const match = docs.body.match(pattern);
    assert.ok(match, "API 文档应内嵌品牌图像");
    const encoded = match[1];
    assert.ok(encoded, "API 文档品牌图像应包含 Base64 数据");
    assert.deepEqual(Buffer.from(encoded, "base64"), expectedLogo);
  }
});

test("health 使用 package.json 的唯一 Server 版本", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "wa-version-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const config = loadConfig([], { WA_ROOT: root }, { projectDir: root });
  const app = await buildApp({ config, logger: false });
  t.after(() => app.close());
  const response = await app.inject({ method: "GET", url: `${API}/health` });
  assert.equal(response.statusCode, 200);
  assert.equal(response.json().version, SERVER_VERSION);
  assert.equal(response.json().capabilities.includes("agent_home_v1"), false);
  assert.equal(response.json().capabilities.includes("archive_v4"), false);
  assert.ok(response.json().capabilities.includes("archive_v5"));
});
