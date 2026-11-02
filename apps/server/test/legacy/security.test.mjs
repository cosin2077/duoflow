import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

const SERVER_JS = new URL("../../dist/main.js", import.meta.url).pathname;
const BASE = "/web-assist/api";
const { fetchHttpOnce, isPublicIp } = await import("../../dist/fetch/fetch-gateway.js");
const { storagePaths } = await import("../../dist/storage/tenant-storage.js");

// 多用户模式下 alice 的文件目录；不再从 /health 读取，因为该字段已改为逻辑根。
function aliceFiles(root) {
  return storagePaths(root, { username: "alice" }, true).files;
}

async function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
    server.on("error", reject);
  });
}

function basic(username, password) {
  return `Basic ${Buffer.from(`${username}:${password}`, "utf8").toString("base64")}`;
}

async function waitForServer(url, headers, timeoutMs = 30000) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    try {
      const response = await fetch(`${url}/health`, { headers });
      if (response.status !== 503) return;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 80));
  }
  throw new Error("server 未在超时内就绪");
}

async function startServer(
  t,
  { users = "alice|alice-pass|token-a\nbob|bob-pass|token-b", authFile, root: suppliedRoot } = {},
) {
  const root = suppliedRoot || (await mkdtemp(path.join(tmpdir(), "wa-server-security-root-")));
  const port = await freePort();
  const args = [SERVER_JS, "--port", String(port), "--root", root];
  if (authFile) args.push("--auth-file", authFile);
  const child = spawn(process.execPath, args, {
    env: {
      ...process.env,
      WA_AUTH_USERS: authFile ? "" : users,
      WA_AUTH_TOKEN: "",
      WA_AUTH_USERNAME: "",
      WA_AUTH_PASSWORD: "",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout.on("data", (chunk) => {
    output += chunk;
  });
  child.stderr.on("data", (chunk) => {
    output += chunk;
  });
  const url = `http://127.0.0.1:${port}${BASE}`;
  const headers = { authorization: "Bearer token-a" };
  await waitForServer(url, headers);
  t.after(async () => {
    child.kill("SIGTERM");
    if (!suppliedRoot) await rm(root, { recursive: true, force: true });
  });
  return { url, root, headers, output: () => output };
}

function post(url, body, headers = {}) {
  return fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

/**
 * 用真实 socket 分块上传，并把「连接被重置」和「服务端状态码」分开记录。
 * fetch 在服务端提前断开连接时只会抛 TypeError: fetch failed，丢掉状态码；
 * 这里必须区分二者，否则 413 用例无法证明响应是干净的。
 */
function postChunked(url, body, headers = {}, chunkSize = 64 * 1024) {
  const payload = Buffer.from(JSON.stringify(body), "utf8");
  return new Promise((resolve) => {
    const target = new URL(url);
    const request = http.request(
      {
        host: target.hostname,
        port: target.port,
        path: target.pathname,
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...headers,
          "content-length": String(payload.length),
        },
      },
      (response) => {
        let text = "";
        response.on("data", (chunk) => {
          text += chunk;
        });
        response.on("end", () =>
          resolve({ status: response.statusCode, body: text, error: undefined }),
        );
        response.on("error", (error) => resolve({ status: undefined, body: text, error }));
      },
    );
    request.on("error", (error) => resolve({ status: undefined, body: "", error }));
    let offset = 0;
    const pump = () => {
      while (offset < payload.length) {
        const slice = payload.subarray(offset, offset + chunkSize);
        offset += chunkSize;
        if (!request.write(slice)) {
          request.once("drain", pump);
          return;
        }
      }
      request.end();
    };
    pump();
  });
}

test("SSRF 地址判定拒绝特殊用途网段但保留普通公网 IPv6", () => {
  for (const address of [
    "192.88.99.1",
    "100::1",
    "100:0:0:1::1",
    "2001:2::1",
    "3fff::1",
    "4000::1",
    "5f00::1",
    "6000::1",
    "fec0::1",
    "fe00::1",
    "fc00::1",
    "fe80::1",
  ])
    assert.equal(isPublicIp(address), false, address);

  for (const address of ["8.8.8.8", "2606:4700:4700::1111", "2001:3::1", "2001:20::1"]) {
    assert.equal(isPublicIp(address), true, address);
  }
});

test("单次抓取使用绝对 deadline，持续滴流也必须中止", async (t) => {
  const server = http.createServer((_request, response) => {
    response.writeHead(200, { "content-type": "text/plain" });
    const interval = setInterval(() => response.write("x"), 20);
    response.on("close", () => clearInterval(interval));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const { port } = server.address();
  const startedAt = Date.now();

  await assert.rejects(
    fetchHttpOnce(`http://public.test:${port}/drip`, 1024, startedAt + 100, {
      resolveAddresses: async () => [{ address: "127.0.0.1", family: 4 }],
    }),
    (error) => error?.name === "AbortError",
  );
  assert.ok(Date.now() - startedAt < 400, "滴流响应绕过了绝对 deadline");
});

test("单次抓取的绝对 deadline 覆盖 DNS 解析阶段", async () => {
  const startedAt = Date.now();
  await assert.rejects(
    fetchHttpOnce("http://public.test/slow-dns", 1024, startedAt + 50, {
      resolveAddresses: async () => {
        await new Promise((resolve) => setTimeout(resolve, 180));
        return [{ address: "127.0.0.1", family: 4 }];
      },
    }),
    (error) => error?.name === "AbortError",
  );
  assert.ok(Date.now() - startedAt < 150, "DNS 解析绕过了绝对 deadline");
});

test("所有 JSON API 响应明确禁止缓存", async (t) => {
  const { url, headers } = await startServer(t);
  const health = await fetch(`${url}/health`, { headers });
  const unauthorized = await fetch(`${url}/health`);

  assert.equal(health.headers.get("cache-control"), "no-store");
  assert.equal(unauthorized.headers.get("cache-control"), "no-store");
});

test("--auth-file 加载 ROOT 外的原始鉴权文件且文件工具不能读写它", async (t) => {
  const authDir = await mkdtemp(path.join(tmpdir(), "wa-server-auth-file-"));
  const authFile = path.join(authDir, "wa_auth_users.env");
  await writeFile(authFile, "alice|alice-pass|token-a\n", { mode: 0o600 });
  const { url } = await startServer(t, { authFile });
  t.after(() => rm(authDir, { recursive: true, force: true }));
  const headers = { authorization: basic("alice", "alice-pass") };

  assert.equal((await fetch(`${url}/health`, { headers })).status, 200);

  const read = await post(`${url}/fs/read`, { path: authFile }, headers);
  assert.equal(read.status, 403);
  assert.match((await read.json()).error, /敏感文件/);

  const write = await post(`${url}/fs/write`, { path: authFile, content: "replaced" }, headers);
  assert.equal(write.status, 403);
  assert.match((await write.json()).error, /敏感文件/);
});

test("显式 --auth-file 为空时拒绝启动，不能被环境变量鉴权配置绕过", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "wa-server-empty-auth-root-"));
  const authDir = await mkdtemp(path.join(tmpdir(), "wa-server-empty-auth-file-"));
  const authFile = path.join(authDir, "wa_auth_users.env");
  await writeFile(authFile, "# no users\n", { mode: 0o600 });
  const child = spawn(
    process.execPath,
    [SERVER_JS, "--port", String(await freePort()), "--root", root, "--auth-file", authFile],
    {
      env: {
        ...process.env,
        WA_AUTH_USERS: "alice|alice-pass|token-a",
        WA_AUTH_TOKEN: "",
        WA_AUTH_USERNAME: "",
        WA_AUTH_PASSWORD: "",
      },
      stdio: ["ignore", "ignore", "pipe"],
    },
  );
  let stderr = "";
  child.stderr.on("data", (chunk) => {
    stderr += chunk;
  });
  const code = await new Promise((resolve) => child.on("close", resolve));
  await Promise.all([
    rm(root, { recursive: true, force: true }),
    rm(authDir, { recursive: true, force: true }),
  ]);

  assert.notEqual(code, 0);
  assert.match(stderr, /鉴权文件.*至少一个用户/);
});

test("多用户文件工具使用各自目录，不能读取其他用户文件", async (t) => {
  const { url } = await startServer(t);
  const alice = { authorization: "Bearer token-a" };
  const bob = { authorization: "Bearer token-b" };

  assert.equal(
    (await post(`${url}/fs/write`, { path: "notes.txt", content: "alice-only" }, alice)).status,
    200,
  );
  const bobBeforeWrite = await post(`${url}/fs/read`, { path: "notes.txt" }, bob);
  assert.equal(bobBeforeWrite.status, 400);

  assert.equal(
    (await post(`${url}/fs/write`, { path: "notes.txt", content: "bob-only" }, bob)).status,
    200,
  );
  assert.equal(
    (await (await post(`${url}/fs/read`, { path: "notes.txt" }, alice)).json()).content,
    "alice-only",
  );
  assert.equal(
    (await (await post(`${url}/fs/read`, { path: "notes.txt" }, bob)).json()).content,
    "bob-only",
  );
});

test("文件工具底层读写错误不会向客户端泄露 Server 路径", async (t) => {
  const { url, root, headers } = await startServer(t);

  const read = await post(`${url}/fs/read`, { path: "missing.txt" }, headers);
  const readBody = await read.json();
  assert.equal(read.status, 400);
  assert.equal(readBody.code, "FILE_READ_FAILED");
  assert.equal(readBody.error, "文件不存在或不可读取");
  assert.equal(JSON.stringify(readBody).includes(root), false);

  const health = await (await fetch(`${url}/health`, { headers })).json();
  // /health 只回逻辑根，不再回显部署绝对路径（避免泄露 users/<段>--<hash> 布局）。
  assert.equal(health.root, "/");
  await mkdir(path.join(aliceFiles(root), "existing-directory"), { recursive: true });
  const write = await post(
    `${url}/fs/write`,
    { path: "existing-directory", content: "invalid" },
    headers,
  );
  const writeBody = await write.json();
  assert.equal(write.status, 400);
  assert.equal(writeBody.code, "FILE_WRITE_FAILED");
  assert.equal(writeBody.error, "文件无法写入");
  assert.equal(JSON.stringify(writeBody).includes(root), false);
});

test("单用户文件工具不能读写 Server 内部数据目录", async (t) => {
  const { url, headers } = await startServer(t, { users: "" });

  const write = await post(
    `${url}/fs/write`,
    { path: "web-assist-data/remote-control/tasks/forged.json", content: "{}" },
    headers,
  );
  assert.equal(write.status, 403);
  assert.equal((await write.json()).code, "SENSITIVE_FILE");

  const read = await post(
    `${url}/fs/read`,
    { path: "web-assist-data/config/web-assist.json" },
    headers,
  );
  assert.equal(read.status, 403);
  assert.equal((await read.json()).code, "SENSITIVE_FILE");
});

test("普通文件写入恢复 2 MiB 请求体上限", async (t) => {
  const { url, headers } = await startServer(t);
  // 3 MiB > 2 MiB bodyLimit：客户端仍在写时服务端就要拒绝，必须先把请求体
  // drain 掉再回包，否则 socket 被 RST，客户端只会拿到 fetch failed / EPIPE。
  // 该竞态与客户端写入节奏相关，单次调用常常侥幸拿到 413，因此重复多次；
  // 修复前这里稳定出现连接重置（EPIPE/ECONNRESET）。
  const attempts = 8;
  const failures = [];
  for (let index = 0; index < attempts; index += 1) {
    const response = await postChunked(
      `${url}/fs/write`,
      { path: "large.txt", content: "x".repeat(3 * 1024 * 1024) },
      headers,
    );
    if (response.error || response.status !== 413) {
      failures.push(
        `第 ${index + 1} 次：${response.error?.code ?? response.error?.message ?? response.status}`,
      );
      continue;
    }
    assert.equal(JSON.parse(response.body).ok, false, "413 响应体必须是标准错误结构");
  }

  assert.deepEqual(
    failures,
    [],
    `超限上传必须收到干净 413，实际出现连接错误或异常状态：${failures.join("；")}`,
  );

  // 超限响应之后连接仍可用（请求体残留没有污染 keep-alive）。
  assert.equal((await fetch(`${url}/health`, { headers })).status, 200);
});

test("错误响应不会因为客户端不写完请求体而无限等待", async (t) => {
  const { url, headers } = await startServer(t);
  const target = new URL(url);
  const started = Date.now();
  const outcome = await new Promise((resolve) => {
    const request = http.request(
      {
        host: target.hostname,
        port: target.port,
        path: "/fs/write",
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...headers,
          // 声明 3 MiB 但只发一小段就停手：服务端已决定回 413，客户端却永远不 end。
          "content-length": String(3 * 1024 * 1024),
        },
      },
      (response) => {
        response.resume();
        resolve({ status: response.statusCode });
      },
    );
    request.on("error", (error) => resolve({ error: error.code ?? error.message }));
    request.write('{"path":"slow.txt","content":"');
    // 不再 write / end，保持半开连接。
  });

  const elapsed = Date.now() - started;
  // 没有 drain 期限时这里会挂到 socket 超时（默认数十秒以上）。
  assert.ok(elapsed < 15_000, `错误响应必须及时返回，实际耗时 ${elapsed}ms`);
  assert.ok(
    outcome.status === 413 || outcome.error !== undefined,
    `错误响应必须落地（413 或明确断开），实际 ${JSON.stringify(outcome)}`,
  );
});

test("文件工具拒绝通过符号链接逃逸用户目录", async (t) => {
  const outside = await mkdtemp(path.join(tmpdir(), "wa-server-outside-"));
  const outsideFile = path.join(outside, "secret.txt");
  await writeFile(outsideFile, "outside-secret", { mode: 0o600 });
  const { url, root, headers } = await startServer(t);
  await mkdir(aliceFiles(root), { recursive: true });
  await symlink(outsideFile, path.join(aliceFiles(root), "escape.txt"));
  t.after(() => rm(outside, { recursive: true, force: true }));

  const response = await post(`${url}/fs/read`, { path: "escape.txt" }, headers);
  assert.equal(response.status, 400);
  assert.match((await response.json()).error, /路径越界/);
});

test("文件工具拒绝写入指向目录外不存在目标的悬空符号链接", async (t) => {
  const outside = await mkdtemp(path.join(tmpdir(), "wa-server-dangling-outside-"));
  const outsideFile = path.join(outside, "created.txt");
  const { url, root, headers } = await startServer(t);
  await mkdir(aliceFiles(root), { recursive: true });
  await symlink(outsideFile, path.join(aliceFiles(root), "escape.txt"));
  t.after(() => rm(outside, { recursive: true, force: true }));

  const response = await post(
    `${url}/fs/write`,
    { path: "escape.txt", content: "escaped" },
    headers,
  );
  assert.equal(response.status, 400);
  assert.match((await response.json()).error, /路径越界/);
});

test("服务端抓取拒绝 localhost 与私网目标", async (t) => {
  const { url, headers } = await startServer(t);
  const ownOrigin = url.slice(0, url.indexOf(BASE));

  for (const target of [
    `${ownOrigin}${BASE}/health`,
    "http://localhost:8787/private",
    "http://169.254.169.254/latest/meta-data/",
    "http://192.88.99.1/private",
    "http://[100::1]/private",
    "http://[64:ff9b:1::1]/private",
    "http://[2001:2::1]/private",
    "http://[3fff::1]/private",
    "http://[5f00::1]/private",
    "http://[fec0::1]/private",
  ]) {
    const response = await post(`${url}/fetch`, { url: target }, headers);
    assert.equal(response.status, 400, target);
    assert.match((await response.json()).error, /禁止访问本机、私网或保留地址/, target);
  }
});

test("请求日志不记录文件内容", async (t) => {
  const { url, headers, output } = await startServer(t);
  const fileSecret = "file-secret-value-7f2a";

  assert.equal(
    (await post(`${url}/fs/write`, { path: "notes.txt", content: fileSecret }, headers)).status,
    200,
  );
  await new Promise((resolve) => setTimeout(resolve, 50));

  assert.equal(output().includes(fileSecret), false);
});
