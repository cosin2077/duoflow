import { mkdtemp, rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";

import { createWebAssistServer } from "../../server/src/app";
import type { ServerConfig } from "../../server/src/config";
import { expect, test } from "./fixtures/extension";

test("executes an upstream Remote Control task through the unpacked extension", async ({
  extension,
  providerServer,
}) => {
  const root = await mkdtemp(path.join(tmpdir(), "web-assist-remote-e2e-"));
  const token = "remote-e2e-token";
  const config: ServerConfig = {
    host: "127.0.0.1",
    port: 0,
    root,
    authFile: path.join(root, "wa_auth_users.env"),
    authUsers: [{ username: "e2e", password: "", token }],
  };
  const server = createWebAssistServer(config);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address() as AddressInfo;
  const origin = `http://127.0.0.1:${address.port}`;
  const api = `${origin}/remote/assist/api`;
  const request = (endpoint: string, body?: unknown) =>
    fetch(`${api}${endpoint}`, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        authorization: `Bearer ${token}`,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });

  try {
    await extension.configureProvider(providerServer.primaryUrl);
    await extension.page.goto(`${providerServer.primaryUrl}/basic`);
    await expect(extension.page.getByRole("button", { name: "打开 Web Assist" })).toBeVisible();
    await extension.configureServer(`${origin}/remote/assist`, token);
    await extension.enablePermissions(["remoteControl"]);

    await expect
      .poll(async () => {
        const response = await request("/remote-control/clients");
        const payload = (await response.json()) as { clients?: unknown[] };
        return payload.clients?.length ?? 0;
      })
      .toBeGreaterThan(0);

    const created = await request("/remote-control/tasks", {
      idempotencyKey: "remote-e2e-run",
      action: "agent.run",
      target: {
        clientId: "",
        tabId: "",
        host: new URL(extension.page.url()).host,
        conversation: { mode: "new", id: "" },
      },
      input: { text: "REMOTE_RUN", url: "" },
      expiresInMs: 60_000,
    });
    expect(created.status).toBe(201);
    const createdBody = (await created.json()) as { task: { taskId: string } };

    await expect
      .poll(async () => {
        const response = await request(
          `/remote-control/tasks/${encodeURIComponent(createdBody.task.taskId)}`,
        );
        const payload = (await response.json()) as { task?: { status?: string } };
        return payload.task?.status;
      })
      .toBe("completed");
    await expect.poll(() => providerServer.requestCount("REMOTE_RUN")).toBeGreaterThan(0);
    await expect
      .poll(() => extension.messages())
      .toContainEqual(expect.objectContaining({ content: "E2E fixture ready" }));
  } finally {
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(root, { recursive: true });
  }
});
