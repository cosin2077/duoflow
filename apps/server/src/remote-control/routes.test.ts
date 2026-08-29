import { mkdtemp, rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";

import { createWebAssistServer } from "../app";
import type { ServerConfig } from "../config";

const directories: string[] = [];
const servers: ReturnType<typeof createWebAssistServer>[] = [];

afterEach(async () => {
  await Promise.all(
    servers
      .splice(0)
      .map((server) => new Promise<void>((resolve) => server.close(() => resolve()))),
  );
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })));
});

async function setup() {
  const root = await mkdtemp(path.join(tmpdir(), "web-assist-remote-routes-"));
  directories.push(root);
  const config: ServerConfig = {
    host: "127.0.0.1",
    port: 0,
    root,
    authFile: path.join(root, "wa_auth_users.env"),
    authUsers: [
      { username: "alice", password: "alice-pass", token: "alice-token" },
      { username: "bob", password: "bob-pass", token: "bob-token" },
    ],
  };
  const server = createWebAssistServer(config);
  servers.push(server);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address() as AddressInfo;
  return `http://127.0.0.1:${address.port}/remote/assist/api/remote-control`;
}

function request(base: string, endpoint: string, token: string, body?: unknown) {
  return fetch(`${base}${endpoint}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

const client = {
  clientId: "client_a",
  clientName: "Test Chrome",
  leaderTabId: "tab_1",
  tabs: [
    {
      tabId: "tab_1",
      host: "example.com",
      url: "https://example.com/page",
      title: "Example",
      state: "idle",
      activeConvId: "conv_1",
      recentConversations: [{ id: "conv_1", title: "Research", updatedAt: 1 }],
    },
  ],
};

function task(action: "agent.run" | "agent.steer" | "tab.open_run", key: string) {
  return {
    idempotencyKey: key,
    action,
    target: {
      clientId: "client_a",
      tabId: action === "tab.open_run" ? "" : "tab_1",
      host: action === "tab.open_run" ? "" : "example.com",
      conversation: { mode: action === "agent.steer" ? "id" : "last", id: "conv_1" },
    },
    input: {
      text: `${action} instruction`,
      url: action === "tab.open_run" ? "https://example.org/new" : "",
    },
    expiresInMs: 60_000,
  };
}

describe("Remote Control HTTP routes", () => {
  it("rejects invalid actions and never echoes credentials", async () => {
    const base = await setup();
    const response = await request(base, "/tasks", "alice-token", {
      ...task("agent.run", "create-key"),
      action: "agent.delete",
      password: "should-not-leak",
    });

    expect(response.status).toBe(400);
    expect(JSON.stringify(await response.json())).not.toContain("should-not-leak");
  });

  it("rejects non-HTTP tab.open_run URLs", async () => {
    const base = await setup();
    const response = await request(base, "/tasks", "alice-token", {
      ...task("tab.open_run", "ftp-key"),
      input: { text: "打开", url: "ftp://example.com" },
    });

    expect(response.status).toBe(400);
  });

  it.each(["agent.run", "agent.steer", "tab.open_run"] as const)(
    "executes the upstream claim, accept, and event contract for %s",
    async (action) => {
      const base = await setup();
      const input = task(action, `create-${action}`);
      const created = await request(base, "/tasks", "alice-token", input);
      expect(created.status).toBe(201);
      const createdBody = (await created.json()) as { task: { taskId: string; action: string } };
      expect(createdBody.task).toMatchObject({ action, status: "queued" });
      expect(createdBody.task).not.toHaveProperty("claim.token");

      const duplicate = await request(base, "/tasks", "alice-token", input);
      expect(duplicate.status).toBe(200);
      await expect(duplicate.json()).resolves.toMatchObject({
        task: { taskId: createdBody.task.taskId },
      });

      const pulled = await request(base, "/pull", "alice-token", { client, waitMs: 0 });
      const pullBody = (await pulled.json()) as {
        task: { taskId: string };
        claimToken: string;
        cancelCommands: unknown[];
      };
      expect(pullBody).toMatchObject({
        ok: true,
        task: { taskId: createdBody.task.taskId, status: "claimed" },
        cancelCommands: [],
      });
      expect(pullBody.claimToken).toMatch(/^claim_/u);

      const accepted = await request(
        base,
        `/tasks/${encodeURIComponent(createdBody.task.taskId)}/accept`,
        "alice-token",
        {
          claimToken: pullBody.claimToken,
          clientId: "client_a",
          tabId: "tab_1",
          convId: "conv_1",
        },
      );
      const acceptedBody = (await accepted.json()) as { executionToken: string };
      expect(acceptedBody.executionToken).toMatch(/^exec_/u);

      const event = {
        executionToken: acceptedBody.executionToken,
        sequence: 1,
        type: "running",
      };
      const running = await request(
        base,
        `/tasks/${encodeURIComponent(createdBody.task.taskId)}/event`,
        "alice-token",
        event,
      );
      expect(running.status).toBe(200);
      await expect(running.json()).resolves.toMatchObject({ task: { status: "running" } });

      const duplicateEvent = await request(
        base,
        `/tasks/${encodeURIComponent(createdBody.task.taskId)}/event`,
        "alice-token",
        event,
      );
      await expect(duplicateEvent.json()).resolves.toMatchObject({ duplicate: true });
    },
  );

  it("isolates users, exposes clients, delivers cancellation, and disconnects cleanly", async () => {
    const base = await setup();
    const created = await request(base, "/tasks", "alice-token", task("agent.run", "cancel"));
    const { task: createdTask } = (await created.json()) as { task: { taskId: string } };

    await expect(
      (await request(base, "/pull", "bob-token", { client, waitMs: 0 })).json(),
    ).resolves.toMatchObject({ task: null });
    const pull = (await (
      await request(base, "/pull", "alice-token", { client, waitMs: 0 })
    ).json()) as { claimToken: string };
    const accepted = (await (
      await request(base, `/tasks/${createdTask.taskId}/accept`, "alice-token", {
        claimToken: pull.claimToken,
        clientId: "client_a",
        tabId: "tab_1",
        convId: "conv_1",
      })
    ).json()) as { executionToken: string };

    const cancelled = await request(base, `/tasks/${createdTask.taskId}/cancel`, "alice-token", {});
    await expect(cancelled.json()).resolves.toMatchObject({
      task: { status: "cancel_requested" },
    });
    await expect(
      (await request(base, "/pull", "alice-token", { client, waitMs: 0 })).json(),
    ).resolves.toMatchObject({
      cancelCommands: [
        {
          taskId: createdTask.taskId,
          executionToken: accepted.executionToken,
          tabId: "tab_1",
        },
      ],
    });
    await expect((await request(base, "/clients", "alice-token")).json()).resolves.toMatchObject({
      clients: [expect.objectContaining({ clientId: "client_a" })],
    });

    const disconnected = await request(base, "/clients/disconnect", "alice-token", {
      clientId: "client_a",
    });
    await expect(disconnected.json()).resolves.toMatchObject({ disconnected: true, changed: 1 });
    await expect((await request(base, "/clients", "alice-token")).json()).resolves.toMatchObject({
      clients: [],
    });
    await expect(
      (await request(base, `/tasks/${createdTask.taskId}`, "alice-token")).json(),
    ).resolves.toMatchObject({ task: { status: "uncertain" } });
  });

  it("wakes the authenticated browser over WebSocket when a task is created", async () => {
    const base = await setup();
    const socket = new WebSocket(`${base.replace(/^http/iu, "ws")}/socket`, {
      headers: { authorization: "Bearer alice-token" },
    });
    await new Promise<void>((resolve, reject) => {
      socket.once("open", resolve);
      socket.once("error", reject);
    });
    const message = new Promise<Record<string, unknown>>((resolve, reject) => {
      socket.once("message", (data) =>
        resolve(JSON.parse(data.toString()) as Record<string, unknown>),
      );
      socket.once("error", reject);
    });

    const created = await request(base, "/tasks", "alice-token", task("agent.run", "wake"));
    const createdBody = (await created.json()) as { task: { taskId: string } };

    await expect(message).resolves.toEqual({
      type: "remote-control.task.available",
      taskId: createdBody.task.taskId,
    });
    await new Promise<void>((resolve) => {
      socket.once("close", () => resolve());
      socket.close();
    });
  });
});
