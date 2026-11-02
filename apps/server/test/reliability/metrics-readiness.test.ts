import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { buildApp, METRICS_RATE_LIMIT_MAX, METRICS_SNAPSHOT_TTL_MS } from "../../src/app.js";
import { loadConfig } from "../../src/config/config.js";
import { JsonRemoteTaskRepository } from "../../src/remote-control/json-task-repository.js";
import { StoragePolicy } from "../../src/storage/storage-policy.js";
import { userStorageSegment } from "../../src/storage/tenant-storage.js";

const API = "/web-assist/api";

test("所有租户 remote 不可用时 readiness 返回 503，恢复一个租户后返回 200", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "wa-ready-remote-outage-"));
  const config = loadConfig(
    [],
    {
      WA_ROOT: root,
      WA_AUTH_USERS: "alice|alice-pass|alice-token\nbob|bob-pass|bob-token",
      WA_DISK_MIN_FREE_BYTES: "0",
    },
    { projectDir: root },
  );
  const app = await buildApp({ config, logger: false });
  t.after(async () => {
    await app.close();
    await rm(root, { recursive: true, force: true });
  });
  const original = JsonRemoteTaskRepository.prototype.ready;
  const failing = t.mock.method(JsonRemoteTaskRepository.prototype, "ready", async () => {
    throw new Error("synthetic storage outage");
  });
  assert.equal((await app.inject({ method: "GET", url: `${API}/health/ready` })).statusCode, 503);
  let failedRepository: JsonRemoteTaskRepository | undefined;
  failing.mock.mockImplementation(async function (this: JsonRemoteTaskRepository) {
    failedRepository ??= this;
    if (this === failedRepository) throw new Error("synthetic single tenant outage");
    await original.call(this);
  });
  assert.equal((await app.inject({ method: "GET", url: `${API}/health/ready` })).statusCode, 200);
});

test("未配置 metrics token 时路由不可用", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "wa-metrics-disabled-"));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const config = loadConfig(
    [],
    { WA_ROOT: root, WA_AUTH_TOKEN: "tenant-secret", WA_DISK_MIN_FREE_BYTES: "0" },
    { projectDir: root },
  );
  const app = await buildApp({ config, logger: false });
  t.after(() => app.close());

  assert.equal((await app.inject({ method: "GET", url: `${API}/metrics` })).statusCode, 404);
  assert.equal(
    (
      await app.inject({
        method: "GET",
        url: `${API}/metrics`,
        headers: { authorization: "Bearer tenant-secret" },
      })
    ).statusCode,
    404,
  );
});

test("metrics 只接受独立 Bearer token、使用有界标签且不泄露用户、凭据、路径或任务内容", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "wa-metrics-secret-root-"));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const secret = "metric-secret-token";
  const tenantToken = "tenant-secret-token";
  const username = "metric-private-user";
  const prompt = "metric-private-prompt";
  const config = loadConfig(
    [],
    {
      WA_ROOT: root,
      WA_AUTH_USERS: `${username}|password|${tenantToken}`,
      WA_METRICS_TOKEN: secret,
      WA_DISK_MIN_FREE_BYTES: "0",
    },
    { projectDir: root },
  );
  const app = await buildApp({ config, logger: false });
  t.after(() => app.close());
  const tenantHeaders = { authorization: `Bearer ${tenantToken}` };
  const metricsHeaders = { authorization: `Bearer ${secret}` };

  assert.equal((await app.inject({ method: "GET", url: `${API}/metrics` })).statusCode, 401);
  assert.equal(
    (await app.inject({ method: "GET", url: `${API}/metrics`, headers: tenantHeaders })).statusCode,
    401,
  );
  assert.equal(
    (
      await app.inject({
        method: "GET",
        url: `${API}/metrics`,
        headers: { authorization: "Basic dXNlcjpwYXNz" },
      })
    ).statusCode,
    401,
  );
  assert.equal(
    (
      await app.inject({
        method: "GET",
        url: `${API}/metrics`,
        headers: { authorization: "Bearer wrong" },
      })
    ).statusCode,
    401,
  );
  await app.inject({
    method: "POST",
    url: `${API}/remote-control/tasks`,
    headers: tenantHeaders,
    payload: { action: "agent.run", input: { text: prompt } },
  });
  await app.inject({ method: "GET", url: `${API}/health`, headers: tenantHeaders });
  const response = await app.inject({
    method: "GET",
    url: `${API}/metrics`,
    headers: metricsHeaders,
  });
  assert.equal(response.statusCode, 200);
  assert.match(String(response.headers["content-type"]), /^text\/plain/);
  assert.match(response.body, /web_assist_http_requests_total/);
  assert.match(response.body, /web_assist_http_request_duration_seconds_sum/);
  assert.match(response.body, /web_assist_remote_tasks\{status="queued"\} 1/);
  assert.match(response.body, /web_assist_storage_usage_bytes/);
  assert.match(response.body, /web_assist_disk_available_bytes/);
  for (const sensitive of [secret, username, "password", prompt, root])
    assert.doesNotMatch(response.body, new RegExp(sensitive));
});

test("metrics 与探针不消耗业务限流额度", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "wa-metrics-rate-"));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const config = loadConfig(
    [],
    {
      WA_ROOT: root,
      WA_AUTH_TOKEN: "secret",
      WA_METRICS_TOKEN: "metrics-secret",
      WA_RATE_LIMIT_MAX: "1",
      WA_DISK_MIN_FREE_BYTES: "0",
    },
    { projectDir: root },
  );
  const app = await buildApp({ config, logger: false });
  t.after(() => app.close());
  const headers = { authorization: "Bearer secret" };
  const metricsHeaders = { authorization: "Bearer metrics-secret" };

  assert.equal((await app.inject({ method: "GET", url: `${API}/health/live` })).statusCode, 200);
  assert.equal((await app.inject({ method: "GET", url: `${API}/health/ready` })).statusCode, 200);
  assert.equal(
    (await app.inject({ method: "GET", url: `${API}/metrics`, headers: metricsHeaders }))
      .statusCode,
    200,
  );
  assert.equal(
    (await app.inject({ method: "GET", url: `${API}/health`, headers })).statusCode,
    200,
  );
  assert.equal((await app.inject({ method: "GET", url: `${API}/tools`, headers })).statusCode, 429);
});

test("metrics 按 IP 使用独立低频限流", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "wa-metrics-ip-rate-"));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const config = loadConfig(
    [],
    {
      WA_ROOT: root,
      WA_METRICS_TOKEN: "metrics-secret",
      WA_TRUST_PROXY: "true",
      WA_DISK_MIN_FREE_BYTES: "0",
    },
    { projectDir: root },
  );
  const app = await buildApp({ config, logger: false });
  t.after(() => app.close());
  const headers = { authorization: "Bearer metrics-secret", "x-forwarded-for": "198.51.100.10" };

  for (let attempt = 0; attempt < METRICS_RATE_LIMIT_MAX; attempt += 1) {
    assert.equal(
      (await app.inject({ method: "GET", url: `${API}/metrics`, headers })).statusCode,
      200,
    );
  }
  assert.equal(
    (await app.inject({ method: "GET", url: `${API}/metrics`, headers })).statusCode,
    429,
  );
  assert.equal(
    (
      await app.inject({
        method: "GET",
        url: `${API}/metrics`,
        headers: { ...headers, "x-forwarded-for": "198.51.100.11" },
      })
    ).statusCode,
    200,
  );
});

test("metrics snapshot 在 TTL 内复用并对并发请求 single-flight", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "wa-metrics-cache-"));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const policies: Array<StoragePolicy & { usageCalls: number; availableCalls: number }> = [];
  const config = loadConfig(
    [],
    { WA_ROOT: root, WA_METRICS_TOKEN: "metrics-secret", WA_DISK_MIN_FREE_BYTES: "0" },
    { projectDir: root },
  );
  const app = await buildApp({
    config,
    logger: false,
    storagePolicyFactory: (options) => {
      const policy = new (class extends StoragePolicy {
        usageCalls = 0;
        availableCalls = 0;

        override async usageBytes(): Promise<number> {
          this.usageCalls += 1;
          await new Promise((resolve) => setTimeout(resolve, 20));
          return super.usageBytes();
        }

        override async availableBytes(): Promise<number> {
          this.availableCalls += 1;
          return super.availableBytes();
        }
      })(options);
      policies.push(policy);
      return policy;
    },
  });
  t.after(() => app.close());
  const headers = { authorization: "Bearer metrics-secret" };

  const concurrent = await Promise.all([
    app.inject({ method: "GET", url: `${API}/metrics`, headers }),
    app.inject({ method: "GET", url: `${API}/metrics`, headers }),
  ]);
  assert.deepEqual(
    concurrent.map((response) => response.statusCode),
    [200, 200],
  );
  assert.equal(policies.length, 1);
  assert.equal(policies[0]?.usageCalls, 1);
  assert.equal(policies[0]?.availableCalls, 1);

  await app.inject({ method: "GET", url: `${API}/metrics`, headers });
  assert.equal(policies[0]?.usageCalls, 1);
  await new Promise((resolve) => setTimeout(resolve, METRICS_SNAPSHOT_TTL_MS + 20));
  await app.inject({ method: "GET", url: `${API}/metrics`, headers });
  assert.equal(policies[0]?.usageCalls, 2);
});

test("readiness 在磁盘低于下限时返回 503，并在恢复后返回 200", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "wa-readiness-disk-"));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  let available = 0;
  const config = loadConfig(
    [],
    { WA_ROOT: root, WA_DISK_MIN_FREE_BYTES: "100" },
    { projectDir: root },
  );
  const app = await buildApp({
    config,
    logger: false,
    storagePolicyFactory: (options) =>
      new StoragePolicy({ ...options, statfs: async () => ({ bavail: available, bsize: 1 }) }),
  });
  t.after(() => app.close());

  assert.equal((await app.inject({ method: "GET", url: `${API}/health/ready` })).statusCode, 503);
  available = 1000;
  assert.equal((await app.inject({ method: "GET", url: `${API}/health/ready` })).statusCode, 200);
});

test("多用户重启后 metrics 汇总尚未访问租户的持久任务", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "wa-metrics-all-tenants-"));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const environment = {
    WA_ROOT: root,
    WA_AUTH_USERS: "alice|alice-pass|alice-token\nbob|bob-pass|bob-token",
    WA_METRICS_TOKEN: "metrics-secret",
    WA_DISK_MIN_FREE_BYTES: "0",
  };
  const config = loadConfig([], environment, { projectDir: root });
  const first = await buildApp({ config, logger: false });
  await first.inject({
    method: "POST",
    url: `${API}/remote-control/tasks`,
    headers: { authorization: "Bearer bob-token" },
    payload: { action: "agent.run", input: { text: "persisted" } },
  });
  await first.close();

  const restarted = await buildApp({ config, logger: false });
  t.after(() => restarted.close());
  const response = await restarted.inject({
    method: "GET",
    url: `${API}/metrics`,
    headers: { authorization: "Bearer metrics-secret" },
  });
  assert.equal(response.statusCode, 200);
  assert.match(response.body, /web_assist_remote_tasks\{status="queued"\} 1/);
});

test("多用户 readiness 探测所有租户而不是只探测首个用户", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "wa-ready-all-tenants-"));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const config = loadConfig(
    [],
    {
      WA_ROOT: root,
      WA_AUTH_USERS: "alice|alice-pass|alice-token\nbob|bob-pass|bob-token",
      WA_DISK_MIN_FREE_BYTES: "100",
    },
    { projectDir: root },
  );
  const app = await buildApp({
    config,
    logger: false,
    storagePolicyFactory: (options) =>
      new StoragePolicy({
        ...options,
        statfs: async () => ({ bavail: options.root.includes("bob--") ? 0 : 1000, bsize: 1 }),
      }),
  });
  t.after(() => app.close());

  assert.equal((await app.inject({ method: "GET", url: `${API}/health/ready` })).statusCode, 503);
});
test("单租户损坏 task 文件不再毒化全局 readiness，且修复后自愈", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "wa-ready-corrupt-task-"));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const config = loadConfig(
    [],
    {
      WA_ROOT: root,
      WA_AUTH_USERS: "alice|alice-pass|alice-token\nbob|bob-pass|bob-token",
      WA_DISK_MIN_FREE_BYTES: "0",
    },
    { projectDir: root },
  );
  const tasksDir = (username: string) =>
    path.join(
      root,
      "web-assist-data",
      "users",
      userStorageSegment(username),
      "remote-control",
      "tasks",
    );
  await mkdir(tasksDir("alice"), { recursive: true });
  await mkdir(tasksDir("bob"), { recursive: true });
  // alice 的 tasks 目录里放一个结构完全对不上的文件（升级新增必填字段后的典型历史残留）。
  await writeFile(path.join(tasksDir("alice"), "rt-broken.json"), "{", "utf8");
  const aliceHeaders = { authorization: "Bearer alice-token" };
  const bobHeaders = { authorization: "Bearer bob-token" };

  const app = await buildApp({ config, logger: false });
  t.after(() => app.close());

  // 全局 readiness 不因 alice 的坏文件而 503。
  assert.equal((await app.inject({ method: "GET", url: `${API}/health/ready` })).statusCode, 200);
  // alice 的 remote 路由仍可用：坏文件被隔离，不阻塞初始化。
  assert.equal(
    (
      await app.inject({
        method: "POST",
        url: `${API}/remote-control/tasks`,
        headers: aliceHeaders,
        payload: { action: "agent.run", input: { text: "after-quarantine" } },
      })
    ).statusCode,
    201,
  );
  // bob 完全不受影响。
  assert.equal(
    (
      await app.inject({
        method: "GET",
        url: `${API}/remote-control/clients`,
        headers: bobHeaders,
      })
    ).statusCode,
    200,
  );
  // 自愈：隔离后目录里不再有坏文件，再探一次仍然 200。
  assert.equal((await app.inject({ method: "GET", url: `${API}/health/ready` })).statusCode, 200);
});
