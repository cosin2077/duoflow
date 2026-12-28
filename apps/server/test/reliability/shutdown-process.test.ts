import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        reject(new Error("无法分配测试端口"));
        return;
      }
      server.close(() => resolve(address.port));
    });
  });
}

async function waitForExit(
  child: ReturnType<typeof spawn>,
  timeoutMessage: string,
  timeoutMs = 6000,
): Promise<{ code: number | null; signal: NodeJS.Signals | null }> {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error(timeoutMessage)), timeoutMs);
    child.once("exit", (code, signal) => {
      clearTimeout(timeout);
      resolve({ code, signal });
    });
  });
}

test("SIGTERM 唤醒服务并在截止时间内干净退出", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "wa-shutdown-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const port = await freePort();
  const child = spawn(
    process.execPath,
    [
      new URL("../../dist/main.js", import.meta.url).pathname,
      "--port",
      String(port),
      "--root",
      root,
    ],
    {
      env: {
        ...process.env,
        WA_AUTH_USERS: "",
        WA_AUTH_TOKEN: "",
        WA_AUTH_USERNAME: "",
        WA_AUTH_PASSWORD: "",
      },
      stdio: "ignore",
    },
  );
  t.after(() => {
    if (!child.killed) child.kill("SIGKILL");
  });
  const url = `http://127.0.0.1:${port}/duoflow/api/health/live`;
  let started = false;
  for (let attempt = 0; attempt < 80; attempt += 1) {
    try {
      if ((await fetch(url)).ok) {
        started = true;
        break;
      }
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }
  assert.equal(started, true, "Server 未在测试截止时间内启动");
  child.kill("SIGTERM");
  const exit = await waitForExit(child, "Server 未在 6 秒内退出");
  assert.deepEqual(exit, { code: 0, signal: null });
});

test("短轮询结束后 SIGTERM 正常关闭 Server", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "wa-shutdown-pull-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const port = await freePort();
  const child = spawn(
    process.execPath,
    [
      new URL("../../dist/main.js", import.meta.url).pathname,
      "--port",
      String(port),
      "--root",
      root,
    ],
    {
      env: {
        ...process.env,
        WA_AUTH_USERS: "",
        WA_AUTH_TOKEN: "",
        WA_AUTH_USERNAME: "",
        WA_AUTH_PASSWORD: "",
      },
      stdio: "ignore",
    },
  );
  t.after(() => {
    if (!child.killed) child.kill("SIGKILL");
  });
  const base = `http://127.0.0.1:${port}/duoflow/api`;
  for (let attempt = 0; attempt < 80; attempt += 1) {
    try {
      if ((await fetch(`${base}/health/live`)).ok) break;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }
  const pull = fetch(`${base}/remote-control/pull`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      endpoint: {
        clientId: "client-a",
        documentId: "document",
        documentSequence: 1,
        tab: { tabId: "tab-a" },
      },
    }),
  }).catch(() => null);
  await new Promise((resolve) => setTimeout(resolve, 100));
  const startedAt = Date.now();
  child.kill("SIGTERM");
  const exit = await waitForExit(child, "pull 后 Server 未及时退出");
  await pull;
  assert.deepEqual(exit, { code: 0, signal: null });
  assert.ok(Date.now() - startedAt < 6000);
});
