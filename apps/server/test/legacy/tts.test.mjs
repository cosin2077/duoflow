import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

// Server 端 edge-tts 集成测试：真实合成中文 → 有效 MP3。
// 依赖能访问 speech.platform.bing.com（用户网络可访问）；网络不可用时测试会失败（功能测试，本地开发机跑）。

const SERVER_JS = new URL("../../dist/main.js", import.meta.url).pathname;
const BASE = "/web-assist/api";

async function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
    srv.on("error", reject);
  });
}
async function waitForHealth(url, timeoutMs = 30000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    try {
      const res = await fetch(`${url}/health`);
      if (res.ok) return res;
    } catch {}
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error("server 未就绪");
}
async function startServer() {
  const root = await mkdtemp(path.join(tmpdir(), "wa-server-tts-"));
  const port = await freePort();
  const child = spawn(process.execPath, [SERVER_JS, "--port", String(port), "--root", root], {
    stdio: "ignore",
  });
  const url = `http://127.0.0.1:${port}${BASE}`;
  await waitForHealth(url);
  return { child, url, root };
}
function stopServer(child, root, t) {
  t.after(async () => {
    child.kill("SIGTERM");
    try {
      await rm(root, { recursive: true, force: true });
    } catch {}
  });
}

test("health 声明 tts 能力", async (t) => {
  const { child, url, root } = await startServer();
  stopServer(child, root, t);
  const h = await (await fetch(`${url}/health`)).json();
  assert.ok(h.capabilities.includes("tts"), "capabilities 应含 tts");
});

test("tts/edge：合成中文返回有效 MP3", async (t) => {
  const { child, url, root } = await startServer();
  stopServer(child, root, t);
  const res = await fetch(`${url}/tts/edge`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ text: "你好，世界！这是语音合成测试。" }),
  });
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type"), /audio\/mpeg/);
  const buf = Buffer.from(await res.arrayBuffer());
  assert.ok(buf.length > 1000, `MP3 应足够长（实际 ${buf.length}）`);
  // MPEG 帧头 0xFF Ex 或 ID3 头
  const isMp3 =
    (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0) ||
    (buf[0] === 0x49 && buf[1] === 0x44 && buf[2] === 0x33);
  assert.ok(isMp3, `应返回有效 MP3 头（首字节 ${buf[0].toString(16)}）`);
});

test("tts/edge：缺 text 返回 400", async (t) => {
  const { child, url, root } = await startServer();
  stopServer(child, root, t);
  const res = await fetch(`${url}/tts/edge`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({}),
  });
  assert.equal(res.status, 400);
});
