import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { loadConfig } from "../../src/config/config.js";

test("CLI 参数覆盖环境变量且保留显式 auth-file", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "wa-config-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const config = loadConfig(
    ["--port", "9000", "--root", root, "--auth-file", path.join(root, "users.env")],
    { WA_PORT: "8000", WA_ROOT: "/ignored" },
    { projectDir: root },
  );
  assert.equal(config.port, 9000);
  assert.equal(config.root, root);
  assert.equal(config.authFileExplicit, true);
  assert.equal(config.authFile, path.join(root, "users.env"));
});

test("env 文件只填充未显式提供的环境变量", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "wa-config-env-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const envFile = path.join(root, ".env");
  await writeFile(envFile, "WA_PORT=7000\nWA_RATE_LIMIT_MAX=42\n", "utf8");
  const config = loadConfig(["--env-file", envFile], { WA_PORT: "7100" }, { projectDir: root });
  assert.equal(config.port, 7100);
  assert.equal(config.rateLimitMax, 42);
});

test("metrics token 独立读取并忽略空白配置", () => {
  assert.equal(loadConfig([], {}, { projectDir: "/tmp/web-assist" }).metricsToken, "");
  assert.equal(
    loadConfig([], { WA_METRICS_TOKEN: "  metrics-secret  " }, { projectDir: "/tmp/web-assist" })
      .metricsToken,
    "metrics-secret",
  );
  assert.equal(
    loadConfig([], { WA_METRICS_TOKEN: "   " }, { projectDir: "/tmp/web-assist" }).metricsToken,
    "",
  );
});

test("Archive 保留策略使用有界默认值并拒绝不合理组合", () => {
  const defaults = loadConfig([], {}, { projectDir: "/tmp/web-assist" });
  assert.equal(defaults.archiveRetentionSnapshots, 30);
  assert.equal(defaults.archiveRetentionBytes, 2 * 1024 * 1024 * 1024);
  assert.equal(defaults.archiveMaxTenantBytes, 2 * 1024 * 1024 * 1024);

  const configured = loadConfig(
    [],
    {
      WA_ARCHIVE_RETENTION_SNAPSHOTS: "5",
      WA_ARCHIVE_RETENTION_BYTES: "0",
      WA_ARCHIVE_MAX_TENANT_BYTES: "1048576",
    },
    { projectDir: "/tmp/web-assist" },
  );
  assert.equal(configured.archiveRetentionSnapshots, 5);
  assert.equal(configured.archiveRetentionBytes, 0);
  assert.equal(configured.archiveMaxTenantBytes, 1_048_576);

  assert.throws(
    () =>
      loadConfig(
        [],
        { WA_ARCHIVE_RETENTION_BYTES: "2048", WA_ARCHIVE_MAX_TENANT_BYTES: "1024" },
        { projectDir: "/tmp/web-assist" },
      ),
    /WA_ARCHIVE_RETENTION_BYTES/,
  );
  assert.throws(
    () =>
      loadConfig([], { WA_ARCHIVE_RETENTION_SNAPSHOTS: "-1" }, { projectDir: "/tmp/web-assist" }),
    /WA_ARCHIVE_RETENTION_SNAPSHOTS/,
  );
});

test("无效端口在启动前失败", () => {
  assert.throws(
    () => loadConfig([], { WA_PORT: "70000" }, { projectDir: "/tmp/web-assist" }),
    /WA_PORT/,
  );
});

test("存储策略配置具有安全默认值并拒绝负数", () => {
  const defaults = loadConfig([], {}, { projectDir: "/tmp/web-assist" });
  assert.equal(defaults.storageQuotaBytes, 0);
  assert.equal(defaults.diskMinFreeBytes, 268_435_456);
  const configured = loadConfig(
    [],
    {
      WA_STORAGE_QUOTA_BYTES: "1048576",
      WA_DISK_MIN_FREE_BYTES: "4096",
    },
    { projectDir: "/tmp/web-assist" },
  );
  assert.equal(configured.storageQuotaBytes, 1_048_576);
  assert.equal(configured.diskMinFreeBytes, 4096);
  for (const [name, value] of [
    ["WA_STORAGE_QUOTA_BYTES", "-1"],
    ["WA_DISK_MIN_FREE_BYTES", "-1"],
  ] as const) {
    assert.throws(
      () => loadConfig([], { [name]: value }, { projectDir: "/tmp/web-assist" }),
      new RegExp(name),
    );
  }
});

test("托管 Drive OAuth 配置必须三项同时存在", () => {
  const base = {
    WA_DRIVE_AUTH_URL: "https://drive-auth.example.test",
    WA_DRIVE_AUTH_API_KEY: "server-only-key",
    WA_DRIVE_AUTH_CLIENT_ID: "web-assist",
  };
  const config = loadConfig([], base, { projectDir: "/tmp/web-assist" });
  assert.equal(config.driveAuthUrl, base.WA_DRIVE_AUTH_URL);
  for (const name of Object.keys(base)) {
    const partial = { ...base };
    delete partial[name as keyof typeof partial];
    assert.throws(
      () => loadConfig([], partial, { projectDir: "/tmp/web-assist" }),
      /托管 Drive OAuth 配置不完整/,
    );
  }
});

test("托管 Drive OAuth 只校验服务地址，回调由 drive-auth 固定配置管理", () => {
  const base = {
    WA_DRIVE_AUTH_URL: "https://drive-auth.example.test",
    WA_DRIVE_AUTH_API_KEY: "server-only-key",
    WA_DRIVE_AUTH_CLIENT_ID: "web-assist",
  };
  const config = loadConfig([], base, { projectDir: "/tmp/web-assist" });
  assert.equal(config.driveAuthUrl, base.WA_DRIVE_AUTH_URL);
});

test("托管 Drive OAuth 配置拒绝不安全、带凭据或 query 的服务地址", () => {
  const base = {
    WA_DRIVE_AUTH_URL: "https://drive-auth.example.test",
    WA_DRIVE_AUTH_API_KEY: "server-only-key",
    WA_DRIVE_AUTH_CLIENT_ID: "web-assist",
  };
  assert.throws(
    () =>
      loadConfig(
        [],
        { ...base, WA_DRIVE_AUTH_URL: "https://user:pass@drive-auth.example.test" },
        { projectDir: "/tmp/web-assist" },
      ),
    /WA_DRIVE_AUTH_URL/,
  );
  assert.throws(
    () =>
      loadConfig(
        [],
        { ...base, WA_DRIVE_AUTH_URL: "http://drive-auth.example.test", NODE_ENV: "production" },
        { projectDir: "/tmp/web-assist" },
      ),
    /HTTPS/,
  );
  assert.throws(
    () =>
      loadConfig(
        [],
        { ...base, WA_DRIVE_AUTH_URL: "https://drive-auth.example.test?tenant=test" },
        { projectDir: "/tmp/web-assist" },
      ),
    /WA_DRIVE_AUTH_URL 配置无效/,
  );
});

test("托管 Drive OAuth client id 使用 drive-auth 支持的格式", () => {
  const base = {
    WA_DRIVE_AUTH_URL: "https://drive-auth.example.test",
    WA_DRIVE_AUTH_API_KEY: "server-only-key",
    WA_DRIVE_AUTH_CLIENT_ID: "web-assist",
  };
  assert.throws(
    () =>
      loadConfig(
        [],
        { ...base, WA_DRIVE_AUTH_CLIENT_ID: "web assist" },
        { projectDir: "/tmp/web-assist" },
      ),
    /WA_DRIVE_AUTH_CLIENT_ID/,
  );
  assert.throws(
    () =>
      loadConfig(
        [],
        { ...base, WA_DRIVE_AUTH_CLIENT_ID: "x".repeat(65) },
        { projectDir: "/tmp/web-assist" },
      ),
    /WA_DRIVE_AUTH_CLIENT_ID/,
  );
});

test("base path 默认 /web-assist，支持 env 与 CLI 配置并归一化尾斜杠", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "wa-basepath-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const defaults = loadConfig([], {}, { projectDir: root });
  assert.equal(defaults.basePath, "/web-assist");
  const viaEnv = loadConfig([], { WA_BASE_PATH: "/custom-root/" }, { projectDir: root });
  assert.equal(viaEnv.basePath, "/custom-root");
  const viaCli = loadConfig(
    ["--base-path", "/cli/path"],
    { WA_BASE_PATH: "/env-path" },
    { projectDir: root },
  );
  assert.equal(viaCli.basePath, "/cli/path");
});

test("非法 base path 在启动前失败", () => {
  const options = { projectDir: "/tmp/web-assist" };
  for (const bad of [
    "web-assist",
    "/has space",
    "/../up",
    "/a/./b",
    "//double",
    "/api",
    "/web-assist/api",
  ]) {
    assert.throws(
      () => loadConfig([], { WA_BASE_PATH: bad }, options),
      /WA_BASE_PATH/,
      `应拒绝 ${bad}`,
    );
  }
});

test("默认 root 锚定 server 目录（含 package.json），不随 dev/build 结构漂移", () => {
  const config = loadConfig([]);
  assert.ok(
    existsSync(path.join(config.root, "package.json")),
    `默认 root 应为 server 目录：${config.root}`,
  );
});
