import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { WebSocket } from "ws";

const SERVER_JS = new URL("../../dist/main.js", import.meta.url).pathname;
const BASE = "/duoflow/api";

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

async function waitForServer(url, headers = {}, timeoutMs = 30000) {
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

async function startServer(t, env = {}) {
  const root = await mkdtemp(path.join(tmpdir(), "wa-server-ws-test-"));
  const port = await freePort();
  const child = spawn(process.execPath, [SERVER_JS, "--port", String(port), "--root", root], {
    env: {
      ...process.env,
      WA_AUTH_USERS: "",
      WA_AUTH_TOKEN: "",
      WA_AUTH_USERNAME: "",
      WA_AUTH_PASSWORD: "",
      ...env,
    },
    stdio: "ignore",
  });
  const baseUrl = `http://127.0.0.1:${port}${BASE}`;
  const wsBaseUrl = `ws://127.0.0.1:${port}${BASE}`;
  const headers = env.WA_AUTH_TOKEN ? { authorization: `Bearer ${env.WA_AUTH_TOKEN}` } : {};
  await waitForServer(baseUrl, headers);
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = new Promise((resolve) => child.once("exit", resolve));
      child.kill("SIGTERM");
      await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 3000))]);
      if (child.exitCode === null && child.signalCode === null) {
        child.kill("SIGKILL");
        await new Promise((resolve) => child.once("exit", resolve));
      }
    }
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });
  return { baseUrl, wsBaseUrl, headers };
}

function createMessageQueue(ws) {
  const messages = [];
  const waiters = [];
  ws.on("message", (raw) => {
    const parsed = JSON.parse(raw.toString("utf8"));
    const idx = waiters.findIndex((w) => w.predicate(parsed));
    if (idx >= 0) {
      const [waiter] = waiters.splice(idx, 1);
      waiter.resolve(parsed);
    } else {
      messages.push(parsed);
    }
  });
  return {
    next(predicate = () => true, timeoutMs = 5000) {
      const idx = messages.findIndex(predicate);
      if (idx >= 0) return Promise.resolve(messages.splice(idx, 1)[0]);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          const i = waiters.findIndex((w) => w.resolve === resolve);
          if (i >= 0) waiters.splice(i, 1);
          reject(new Error("等待 WS 消息超时"));
        }, timeoutMs);
        waiters.push({
          predicate,
          resolve: (msg) => {
            clearTimeout(timer);
            resolve(msg);
          },
        });
      });
    },
  };
}

test("Remote Control WS 通过 ws-ticket 鉴权、实时派发任务并回传 result 与 SSE 流", async (t) => {
  const { baseUrl, wsBaseUrl, headers } = await startServer(t, {
    WA_AUTH_TOKEN: "secret-ws-token",
  });

  // 未鉴权升级被拒绝
  await assert.rejects(
    () =>
      new Promise((_resolve, reject) => {
        const badWs = new WebSocket(`${wsBaseUrl}/remote-control/ws`);
        badWs.once("open", () => reject(new Error("不应允许未鉴权连接")));
        badWs.once("error", reject);
      }),
  );

  // 获取一次性 ws-ticket
  const ticketRes = await fetch(`${baseUrl}/remote-control/ws-ticket`, {
    method: "POST",
    headers,
  });
  assert.equal(ticketRes.status, 200);
  const { ticket } = await ticketRes.json();
  assert.ok(ticket.startsWith("wst_"));

  const ws = new WebSocket(`${wsBaseUrl}/remote-control/ws?ticket=${encodeURIComponent(ticket)}`);
  const queue = createMessageQueue(ws);
  await new Promise((resolve, reject) => {
    ws.once("open", resolve);
    ws.once("error", reject);
  });

  const welcome = await queue.next((m) => m.type === "server.welcome");
  assert.equal(welcome.heartbeatMs, 18000);

  // 发送 client.hello 登记端点
  ws.send(
    JSON.stringify({
      type: "client.hello",
      requestId: "req-hello",
      clientId: "client-ws-1",
      clientName: "Chrome Ext",
      endpoints: [
        {
          clientId: "client-ws-1",
          clientName: "Chrome Ext",
          documentId: "doc-1",
          documentSequence: 1,
          tab: {
            tabId: "101",
            host: "example.test",
            url: "https://example.test/page",
            title: "Example",
            state: "idle",
            activeConvId: "",
            recentConversations: [],
          },
        },
      ],
    }),
  );
  const helloAck = await queue.next((m) => m.type === "ack" && m.requestId === "req-hello");
  assert.equal(helloAck.ok, true);

  // 验证在线 clients 可见
  const clientsRes = await fetch(`${baseUrl}/remote-control/clients`, { headers });
  const clientsBody = await clientsRes.json();
  assert.equal(clientsBody.clients.length, 1);
  assert.equal(clientsBody.clients[0].clientId, "client-ws-1");

  // 外部创建任务 -> 扩展 WS 立即收到 task.dispatch
  const createRes = await fetch(`${baseUrl}/remote-control/tasks`, {
    method: "POST",
    headers: { ...headers, "content-type": "application/json" },
    body: JSON.stringify({
      action: "agent.run",
      target: { clientId: "client-ws-1", host: "example.test" },
      input: { text: "总结当前页面" },
    }),
  });
  assert.equal(createRes.status, 201);
  const { task } = await createRes.json();

  // 打开 SSE 流订阅
  const sseRes = await fetch(`${baseUrl}/remote-control/tasks/${task.taskId}/stream`, { headers });
  assert.equal(sseRes.status, 200);

  const dispatched = await queue.next((m) => m.type === "task.dispatch");
  assert.equal(dispatched.task.taskId, task.taskId);
  assert.ok(dispatched.claimToken);

  // accept
  ws.send(
    JSON.stringify({
      type: "task.accept",
      requestId: "req-accept",
      taskId: task.taskId,
      claimToken: dispatched.claimToken,
      clientId: "client-ws-1",
      tabId: "101",
      documentId: "doc-1",
      convId: "conv-1",
    }),
  );
  const acceptAck = await queue.next((m) => m.type === "ack" && m.requestId === "req-accept");
  assert.equal(acceptAck.ok, true);
  const executionToken = acceptAck.data.executionToken;

  // running -> completed with result
  ws.send(
    JSON.stringify({
      type: "task.event",
      requestId: "req-run",
      taskId: task.taskId,
      executionToken,
      sequence: 1,
      eventType: "running",
    }),
  );
  await queue.next((m) => m.type === "ack" && m.requestId === "req-run");

  ws.send(
    JSON.stringify({
      type: "task.delta",
      taskId: task.taskId,
      executionToken,
      kind: "text",
      text: "正在分析页面...",
    }),
  );

  ws.send(
    JSON.stringify({
      type: "task.event",
      requestId: "req-done",
      taskId: task.taskId,
      executionToken,
      sequence: 2,
      eventType: "completed",
      result: "页面摘要已完成",
    }),
  );
  const doneAck = await queue.next((m) => m.type === "ack" && m.requestId === "req-done");
  assert.equal(doneAck.ok, true);

  // 验证 SSE 流收到 delta 与 completed 并结束
  const sseText = await sseRes.text();
  assert.match(sseText, /event: delta/);
  assert.match(sseText, /正在分析页面/);
  assert.match(sseText, /"status":"completed"/);
  assert.match(sseText, /"result":"页面摘要已完成"/);

  // 验证 Phase 2 双向 RPC：外部 Agent 查询会话列表
  const rpcPromise = fetch(`${baseUrl}/remote-control/clients/client-ws-1/conversations?limit=10`, {
    headers,
  });
  const rpcCall = await queue.next((m) => m.type === "rpc.call");
  assert.equal(rpcCall.method, "conversations.list");
  assert.equal(rpcCall.params.limit, 10);
  ws.send(
    JSON.stringify({
      type: "rpc.result",
      requestId: rpcCall.requestId,
      ok: true,
      data: {
        conversations: [{ id: "conv-1", title: "测试会话", messageCount: 2 }],
      },
    }),
  );
  const rpcRes = await rpcPromise;
  assert.equal(rpcRes.status, 200);
  const rpcBody = await rpcRes.json();
  assert.equal(rpcBody.ok, true);
  assert.equal(rpcBody.conversations[0].id, "conv-1");

  // 验证对话管理 CRUD + 切换 RPC：create / rename / select / delete
  const createConvPromise = fetch(`${baseUrl}/remote-control/clients/client-ws-1/conversations`, {
    method: "POST",
    headers: { ...headers, "content-type": "application/json" },
    body: JSON.stringify({ tabId: "101", title: "新建研究" }),
  });
  const createRpc = await queue.next((m) => m.type === "rpc.call");
  assert.equal(createRpc.method, "conversations.create");
  assert.equal(createRpc.params.tabId, "101");
  assert.equal(createRpc.params.title, "新建研究");
  ws.send(
    JSON.stringify({
      type: "rpc.result",
      requestId: createRpc.requestId,
      ok: true,
      data: {
        conversation: { id: "conv-new", title: "新建研究" },
        tabId: "101",
      },
    }),
  );
  const createConvRes = await createConvPromise;
  assert.equal(createConvRes.status, 201);
  assert.equal((await createConvRes.json()).conversation.id, "conv-new");

  const renameConvPromise = fetch(
    `${baseUrl}/remote-control/clients/client-ws-1/conversations/conv-new`,
    {
      method: "PATCH",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify({ title: "重命名研究" }),
    },
  );
  const renameRpc = await queue.next((m) => m.type === "rpc.call");
  assert.equal(renameRpc.method, "conversations.rename");
  assert.equal(renameRpc.params.convId, "conv-new");
  assert.equal(renameRpc.params.title, "重命名研究");
  ws.send(
    JSON.stringify({
      type: "rpc.result",
      requestId: renameRpc.requestId,
      ok: true,
      data: { conversation: { id: "conv-new", title: "重命名研究" } },
    }),
  );
  const renameConvRes = await renameConvPromise;
  assert.equal(renameConvRes.status, 200);
  assert.equal((await renameConvRes.json()).conversation.title, "重命名研究");

  const selectConvPromise = fetch(
    `${baseUrl}/remote-control/clients/client-ws-1/conversations/conv-new/select`,
    {
      method: "POST",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify({ tabId: "101" }),
    },
  );
  const selectRpc = await queue.next((m) => m.type === "rpc.call");
  assert.equal(selectRpc.method, "conversations.select");
  assert.equal(selectRpc.params.convId, "conv-new");
  assert.equal(selectRpc.params.tabId, "101");
  ws.send(
    JSON.stringify({
      type: "rpc.result",
      requestId: selectRpc.requestId,
      ok: true,
      data: { selected: true, tabId: "101", conversation: { id: "conv-new", title: "重命名研究" } },
    }),
  );
  const selectConvRes = await selectConvPromise;
  assert.equal(selectConvRes.status, 200);
  assert.equal((await selectConvRes.json()).selected, true);

  const deleteConvPromise = fetch(
    `${baseUrl}/remote-control/clients/client-ws-1/conversations/conv-new`,
    { method: "DELETE", headers },
  );
  const deleteRpc = await queue.next((m) => m.type === "rpc.call");
  assert.equal(deleteRpc.method, "conversations.delete");
  assert.equal(deleteRpc.params.convId, "conv-new");
  ws.send(
    JSON.stringify({
      type: "rpc.result",
      requestId: deleteRpc.requestId,
      ok: true,
      data: { deleted: true, convId: "conv-new" },
    }),
  );
  const deleteConvRes = await deleteConvPromise;
  assert.equal(deleteConvRes.status, 200);
  assert.equal((await deleteConvRes.json()).deleted, true);

  // 验证 P0 + P1 Fast Path Tab RPC 路由：snapshot / act / wait / batch / history / network / console / navigate(waitUntil) / content(readable)
  const snapPromise = fetch(`${baseUrl}/remote-control/clients/client-ws-1/tabs/101/snapshot`, {
    method: "POST",
    headers: { ...headers, "content-type": "application/json" },
    body: JSON.stringify({ viewportOnly: true, maxNodes: 50 }),
  });
  const snapRpc = await queue.next((m) => m.type === "rpc.call");
  assert.equal(snapRpc.method, "tabs.snapshot");
  assert.equal(snapRpc.params.tabId, "101");
  assert.equal(snapRpc.params.viewportOnly, true);
  assert.equal(snapRpc.params.maxNodes, 50);
  ws.send(
    JSON.stringify({
      type: "rpc.result",
      requestId: snapRpc.requestId,
      ok: true,
      data: { tabId: "101", revision: 2, nodes: [{ index: 1, role: "button", name: "Go" }] },
    }),
  );
  const snapRes = await snapPromise;
  assert.equal(snapRes.status, 200);
  assert.equal((await snapRes.json()).revision, 2);

  const actPromise = fetch(`${baseUrl}/remote-control/clients/client-ws-1/tabs/101/act`, {
    method: "POST",
    headers: { ...headers, "content-type": "application/json" },
    body: JSON.stringify({ action: "click", index: 1, revision: 2 }),
  });
  const actRpc = await queue.next((m) => m.type === "rpc.call");
  assert.equal(actRpc.method, "tabs.act");
  assert.equal(actRpc.params.action, "click");
  assert.equal(actRpc.params.index, 1);
  ws.send(
    JSON.stringify({
      type: "rpc.result",
      requestId: actRpc.requestId,
      ok: true,
      data: { tabId: "101", action: "click", result: { verified: true } },
    }),
  );
  assert.equal((await actPromise).status, 200);

  const waitPromise = fetch(`${baseUrl}/remote-control/clients/client-ws-1/tabs/101/wait`, {
    method: "POST",
    headers: { ...headers, "content-type": "application/json" },
    body: JSON.stringify({ selector: ".ready", state: "visible", timeoutMs: 3000 }),
  });
  const waitRpc = await queue.next((m) => m.type === "rpc.call");
  assert.equal(waitRpc.method, "tabs.wait");
  assert.equal(waitRpc.params.selector, ".ready");
  ws.send(
    JSON.stringify({
      type: "rpc.result",
      requestId: waitRpc.requestId,
      ok: true,
      data: { tabId: "101", condition: "selector", matched: true, elapsed: 40 },
    }),
  );
  assert.equal((await (await waitPromise).json()).matched, true);

  // 空 wait 条件应被 Zod 直接拦截返回 400
  const invalidWaitRes = await fetch(
    `${baseUrl}/remote-control/clients/client-ws-1/tabs/101/wait`,
    {
      method: "POST",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify({ timeoutMs: 1000 }),
    },
  );
  assert.equal(invalidWaitRes.status, 400);

  const batchPromise = fetch(`${baseUrl}/remote-control/clients/client-ws-1/tabs/101/batch`, {
    method: "POST",
    headers: { ...headers, "content-type": "application/json" },
    body: JSON.stringify({
      revision: 2,
      steps: [
        { action: "input", idx: 1, text: "abc" },
        { action: "click", idx: 2 },
      ],
    }),
  });
  const batchRpc = await queue.next((m) => m.type === "rpc.call");
  assert.equal(batchRpc.method, "tabs.batch");
  assert.equal(batchRpc.params.steps.length, 2);
  ws.send(
    JSON.stringify({
      type: "rpc.result",
      requestId: batchRpc.requestId,
      ok: true,
      data: { tabId: "101", completedCount: 2 },
    }),
  );
  assert.equal((await (await batchPromise).json()).completedCount, 2);

  const histPromise = fetch(`${baseUrl}/remote-control/clients/client-ws-1/tabs/101/history`, {
    method: "POST",
    headers: { ...headers, "content-type": "application/json" },
    body: JSON.stringify({ action: "reload", bypassCache: true, waitUntil: "load" }),
  });
  const histRpc = await queue.next((m) => m.type === "rpc.call");
  assert.equal(histRpc.method, "tabs.history");
  assert.equal(histRpc.params.action, "reload");
  assert.equal(histRpc.params.bypassCache, true);
  ws.send(
    JSON.stringify({
      type: "rpc.result",
      requestId: histRpc.requestId,
      ok: true,
      data: { tabId: "101", action: "reload", loaded: true },
    }),
  );
  assert.equal((await (await histPromise).json()).loaded, true);

  const netPromise = fetch(`${baseUrl}/remote-control/clients/client-ws-1/tabs/101/network`, {
    method: "POST",
    headers: { ...headers, "content-type": "application/json" },
    body: JSON.stringify({ action: "snapshot", statusRange: "4xx-5xx", limit: 10 }),
  });
  const netRpc = await queue.next((m) => m.type === "rpc.call");
  assert.equal(netRpc.method, "tabs.network");
  assert.equal(netRpc.params.statusRange, "4xx-5xx");
  ws.send(
    JSON.stringify({
      type: "rpc.result",
      requestId: netRpc.requestId,
      ok: true,
      data: { tabId: "101", action: "snapshot", entries: [] },
    }),
  );
  assert.equal((await netPromise).status, 200);

  const consolePromise = fetch(`${baseUrl}/remote-control/clients/client-ws-1/tabs/101/console`, {
    method: "POST",
    headers: { ...headers, "content-type": "application/json" },
    body: JSON.stringify({ level: "error", limit: 25 }),
  });
  const consoleRpc = await queue.next((m) => m.type === "rpc.call");
  assert.equal(consoleRpc.method, "tabs.console");
  assert.equal(consoleRpc.params.level, "error");
  ws.send(
    JSON.stringify({
      type: "rpc.result",
      requestId: consoleRpc.requestId,
      ok: true,
      data: { tabId: "101", logs: [], total: 0 },
    }),
  );
  assert.equal((await (await consolePromise).json()).total, 0);

  const readablePromise = fetch(`${baseUrl}/remote-control/clients/client-ws-1/tabs/101/content`, {
    method: "POST",
    headers: { ...headers, "content-type": "application/json" },
    body: JSON.stringify({ mode: "readable", scope: "article", maxChars: 8000 }),
  });
  const readableRpc = await queue.next((m) => m.type === "rpc.call");
  assert.equal(readableRpc.method, "tabs.content");
  assert.equal(readableRpc.params.mode, "readable");
  assert.equal(readableRpc.params.scope, "article");
  ws.send(
    JSON.stringify({
      type: "rpc.result",
      requestId: readableRpc.requestId,
      ok: true,
      data: { tabId: "101", mode: "readable", title: "Doc", markdown: "# Doc" },
    }),
  );
  assert.equal((await (await readablePromise).json()).markdown, "# Doc");

  // 验证 client.hello 全量快照替换：重连/重新 hello 后，已关闭的旧 Tab (101) 立即被清理
  ws.send(
    JSON.stringify({
      type: "client.hello",
      requestId: "req-hello-replace",
      clientId: "client-ws-1",
      clientName: "WS Test Chrome",
      endpoints: [
        {
          clientId: "client-ws-1",
          clientName: "WS Test Chrome",
          documentId: "doc-102",
          documentSequence: 1,
          tab: {
            tabId: "102",
            host: "example.com",
            url: "https://example.com/next",
            title: "Next",
            state: "idle",
            activeConvId: "",
            recentConversations: [],
          },
        },
      ],
    }),
  );
  const replaceAck = await queue.next(
    (m) => m.type === "ack" && m.requestId === "req-hello-replace",
  );
  assert.equal(replaceAck.ok, true);
  const replacedClients = await (
    await fetch(`${baseUrl}/remote-control/clients`, { headers })
  ).json();
  assert.deepEqual(
    replacedClients.clients[0].tabs.map((t) => t.tabId),
    ["102"],
  );

  // 验证 ping -> pong
  ws.send(JSON.stringify({ type: "ping", ts: 12345 }));
  const pong = await queue.next((m) => m.type === "pong");
  assert.equal(pong.ts, 12345);

  // 验证 endpoint.remove 校验 clientId 归属
  ws.send(
    JSON.stringify({
      type: "endpoint.remove",
      requestId: "req-remove-other",
      clientId: "other-client",
      tabId: "101",
    }),
  );
  const removeErrAck = await queue.next(
    (m) => m.type === "ack" && m.requestId === "req-remove-other",
  );
  assert.equal(removeErrAck.ok, false);
  assert.equal(removeErrAck.code, "REMOTE_CLIENT_MISMATCH");

  // 验证在途 RPC 在 WS 断开时立即失败（不等待 10s 超时）
  const disconnectedRpcPromise = fetch(
    `${baseUrl}/remote-control/clients/client-ws-1/conversations/conv-1?limit=20`,
    { headers },
  );
  const inflightRpc = await queue.next((m) => m.type === "rpc.call");
  assert.equal(inflightRpc.method, "conversations.get");
  assert.equal(inflightRpc.params.limit, 20);
  const closedAt = Date.now();
  ws.close();
  const disconnectedRpcRes = await disconnectedRpcPromise;
  assert.equal(disconnectedRpcRes.status, 502);
  const disconnectedRpcBody = await disconnectedRpcRes.json();
  assert.equal(disconnectedRpcBody.code, "REMOTE_CLIENT_DISCONNECTED");
  assert.ok(Date.now() - closedAt < 2000, "断线后 RPC 应立即失败而不是等待超时");

  // 等待服务端 close 清理在线态
  await new Promise((resolve) => setTimeout(resolve, 100));
  const afterClients = await (await fetch(`${baseUrl}/remote-control/clients`, { headers })).json();
  assert.equal(afterClients.clients.length, 0);

  // 验证 CSWSH 防护：未授权网页 Origin 发起 WS upgrade 返回 403
  const badOriginTicketRes = await fetch(`${baseUrl}/remote-control/ws-ticket`, {
    method: "POST",
    headers,
  });
  const { ticket: badOriginTicket } = await badOriginTicketRes.json();
  const badOriginStatus = await new Promise((resolve, reject) => {
    const evilWs = new WebSocket(
      `${wsBaseUrl}/remote-control/ws?ticket=${encodeURIComponent(badOriginTicket)}`,
      { headers: { origin: "https://evil.example.com" } },
    );
    evilWs.once("unexpected-response", (_req, res) => {
      resolve(res.statusCode);
      evilWs.terminate();
    });
    evilWs.once("open", () => {
      evilWs.close();
      reject(new Error("Expected 403 for untrusted Origin"));
    });
    evilWs.once("error", () => undefined);
  });
  assert.equal(badOriginStatus, 403);

  // 验证超大 WS 帧不会因未监听 socket error 导致 Server 进程崩溃
  const oversizeTicketRes = await fetch(`${baseUrl}/remote-control/ws-ticket`, {
    method: "POST",
    headers,
  });
  const { ticket: oversizeTicket } = await oversizeTicketRes.json();
  const oversizeWs = new WebSocket(
    `${wsBaseUrl}/remote-control/ws?ticket=${encodeURIComponent(oversizeTicket)}`,
  );
  await new Promise((resolve, reject) => {
    oversizeWs.once("open", resolve);
    oversizeWs.once("error", reject);
  });
  const oversizeClosed = new Promise((resolve) => oversizeWs.once("close", resolve));
  oversizeWs.on("error", () => undefined);
  oversizeWs.send("x".repeat(2 * 1024 * 1024 + 64 * 1024));
  await oversizeClosed;
  // Server 仍然存活并可响应请求
  const healthAfterOversize = await fetch(`${baseUrl}/health`, { headers });
  assert.equal(healthAfterOversize.status, 200);
});

test("Remote Control WS: 同会话连续多条自动排队、waiting_model 中途插话、完成后自动续派下一条", async (t) => {
  const { baseUrl, wsBaseUrl, headers } = await startServer(t, { WA_AUTH_TOKEN: "secret-token" });

  const ticketRes = await fetch(`${baseUrl}/remote-control/ws-ticket`, { method: "POST", headers });
  const { ticket } = await ticketRes.json();
  const ws = new WebSocket(`${wsBaseUrl}/remote-control/ws?ticket=${encodeURIComponent(ticket)}`);
  const queue = createMessageQueue(ws);
  await new Promise((resolve, reject) => {
    ws.once("open", resolve);
    ws.once("error", reject);
  });
  t.after(() => {
    if (ws.readyState === WebSocket.OPEN) ws.close();
  });

  await queue.next((m) => m.type === "server.welcome");
  ws.send(
    JSON.stringify({
      type: "client.hello",
      requestId: "req-hello",
      clientId: "client-q1",
      clientName: "Queue Test Chrome",
      endpoints: [
        {
          clientId: "client-q1",
          clientName: "Queue Test Chrome",
          documentId: "doc-q1",
          documentSequence: 1,
          tab: {
            tabId: "201",
            host: "example.com",
            url: "https://example.com/",
            title: "Example",
            state: "idle",
            activeConvId: "conv-q1",
            recentConversations: [],
          },
        },
      ],
    }),
  );
  await queue.next((m) => m.type === "ack" && m.requestId === "req-hello");

  // 一次性连续创建 2 条同一会话任务
  const createRun = async (text) => {
    const res = await fetch(`${baseUrl}/remote-control/tasks`, {
      method: "POST",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify({
        action: "agent.run",
        target: {
          clientId: "client-q1",
          tabId: "201",
          conversation: { mode: "id", id: "conv-q1" },
        },
        input: { text },
      }),
    });
    assert.equal(res.status, 201);
    return (await res.json()).task;
  };

  const task1 = await createRun("第一条消息");
  const task2 = await createRun("第二条消息");

  const dispatch1 = await queue.next(
    (m) => m.type === "task.dispatch" && m.task.taskId === task1.taskId,
  );
  assert.equal(
    (await (await fetch(`${baseUrl}/remote-control/tasks/${task2.taskId}`, { headers })).json())
      .task.status,
    "queued",
  );

  // 扩展接纳并运行 task1，同时上报 waiting_model
  ws.send(
    JSON.stringify({
      type: "task.accept",
      requestId: "req-acc-1",
      taskId: task1.taskId,
      claimToken: dispatch1.claimToken,
      clientId: "client-q1",
      tabId: "201",
      documentId: "doc-q1",
      convId: "conv-q1",
    }),
  );
  const acc1 = await queue.next((m) => m.type === "ack" && m.requestId === "req-acc-1");
  const execToken1 = acc1.data.executionToken;
  ws.send(
    JSON.stringify({
      type: "task.event",
      requestId: "req-run-1",
      taskId: task1.taskId,
      executionToken: execToken1,
      sequence: 1,
      eventType: "running",
    }),
  );
  await queue.next((m) => m.type === "ack" && m.requestId === "req-run-1");
  ws.send(
    JSON.stringify({
      type: "endpoint.upsert",
      requestId: "req-upsert-wait",
      endpoint: {
        clientId: "client-q1",
        clientName: "Queue Test Chrome",
        documentId: "doc-q1",
        documentSequence: 2,
        tab: {
          tabId: "201",
          host: "example.com",
          url: "https://example.com/",
          title: "Example",
          state: "waiting_model",
          activeConvId: "conv-q1",
          recentConversations: [],
        },
      },
    }),
  );
  await queue.next((m) => m.type === "ack" && m.requestId === "req-upsert-wait");

  // waiting_model 期间发起中途插话 agent.steer，必须立即派发
  const steerRes = await fetch(`${baseUrl}/remote-control/tasks`, {
    method: "POST",
    headers: { ...headers, "content-type": "application/json" },
    body: JSON.stringify({
      action: "agent.steer",
      target: { clientId: "client-q1", tabId: "201", conversation: { mode: "id", id: "conv-q1" } },
      input: { text: "顺便加一句总结" },
    }),
  });
  assert.equal(steerRes.status, 201);
  const steerTask = (await steerRes.json()).task;
  const steerDispatch = await queue.next(
    (m) => m.type === "task.dispatch" && m.task.taskId === steerTask.taskId,
  );
  assert.equal(steerDispatch.task.action, "agent.steer");

  // task2 在 task1 未结束前仍保持 queued
  assert.equal(
    (await (await fetch(`${baseUrl}/remote-control/tasks/${task2.taskId}`, { headers })).json())
      .task.status,
    "queued",
  );

  // task1 完成后，WS 自动立即派发排队的 task2
  ws.send(
    JSON.stringify({
      type: "task.event",
      requestId: "req-done-1",
      taskId: task1.taskId,
      executionToken: execToken1,
      sequence: 2,
      eventType: "completed",
      result: "第一条完成",
    }),
  );
  await queue.next((m) => m.type === "ack" && m.requestId === "req-done-1");
  const dispatch2 = await queue.next(
    (m) => m.type === "task.dispatch" && m.task.taskId === task2.taskId,
  );
  assert.equal(dispatch2.task.taskId, task2.taskId);

  if (ws.readyState === WebSocket.OPEN) {
    const closed = new Promise((resolve) => ws.once("close", resolve));
    ws.close();
    await closed;
  }
});
