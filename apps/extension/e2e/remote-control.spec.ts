import { type ChildProcess, spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test } from "./fixtures/extension";

const SERVER_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../server");

async function allocatePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    (probe as unknown as { on(event: "error", listener: (error: Error) => void): void }).on(
      "error",
      reject,
    );
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      if (address === null || typeof address === "string") {
        reject(new Error("failed to allocate an ephemeral port"));
        return;
      }
      probe.close((error) => (error ? reject(error) : resolve(address.port)));
    });
  });
}

async function startServer(
  root: string,
  token: string,
): Promise<{
  child: ChildProcess;
  origin: string;
  close: () => Promise<void>;
}> {
  const port = await allocatePort();
  const child = spawn(process.execPath, [path.join(SERVER_ROOT, "dist/main.js")], {
    cwd: SERVER_ROOT,
    env: {
      ...process.env,
      WA_PORT: String(port),
      WA_ROOT: root,
      WA_AUTH_TOKEN: token,
      WA_AUTH_USERS: "",
      WA_AUTH_USERNAME: "",
      WA_AUTH_PASSWORD: "",
      WA_BASE_PATH: "/web-assist",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let diagnostics = "";
  child.stdout?.on("data", (chunk: Buffer) => {
    diagnostics += chunk.toString();
  });
  child.stderr?.on("data", (chunk: Buffer) => {
    diagnostics += chunk.toString();
  });
  const origin = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 12_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`Server exited before readiness (${child.exitCode}): ${diagnostics}`);
    }
    try {
      const response = await fetch(`${origin}/web-assist/api/health/live`);
      if (response.ok) break;
    } catch {
      // Server is still starting.
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  if (child.exitCode !== null) {
    throw new Error(`Server exited before readiness (${child.exitCode}): ${diagnostics}`);
  }
  const ready = await fetch(`${origin}/web-assist/api/health/live`).catch(() => undefined);
  if (!ready?.ok) throw new Error(`Server readiness timeout: ${diagnostics}`);
  const close = async () => {
    if (child.exitCode !== null) return;
    child.kill("SIGTERM");
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        resolve();
      }, 5_000);
      (child as unknown as { on(event: "exit", listener: () => void): void }).on("exit", () => {
        clearTimeout(timer);
        resolve();
      });
    });
  };
  return { child, origin, close };
}

test("executes an upstream Remote Control task through the unpacked extension", async ({
  extension,
  providerServer,
}) => {
  const root = await mkdtemp(path.join(tmpdir(), "web-assist-remote-e2e-"));
  const token = "remote-e2e-token";
  const server = await startServer(root, token);
  const origin = server.origin;
  const api = `${origin}/web-assist/api`;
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
    await extension.configureServer(`${origin}/web-assist`, token);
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
      .poll(
        async () => {
          const response = await request(
            `/remote-control/tasks/${encodeURIComponent(createdBody.task.taskId)}`,
          );
          const payload = (await response.json()) as { task?: { status?: string } };
          return payload.task?.status;
        },
        { timeout: 30_000 },
      )
      .toBe("completed");
    await expect.poll(() => providerServer.requestCount("REMOTE_RUN")).toBeGreaterThan(0);
    await expect
      .poll(() => extension.messages())
      .toContainEqual(expect.objectContaining({ content: "E2E fixture ready" }));
  } finally {
    await server.close();
    await rm(root, { recursive: true });
  }
});
