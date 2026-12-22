import { type ChildProcess, spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PRODUCT_NAME } from "@duoflow/brand";

import { expect, isolatedBrowser, test } from "./fixtures/extension";
import { reserveRegionAcceptanceRunner } from "./fixtures/region-runner";
import { stopExtensionWorkerWithoutNavigating } from "./fixtures/worker-lifecycle";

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
      WA_A2A_ORIGIN: `http://127.0.0.1:${port}`,
      WA_ROOT: root,
      WA_AUTH_TOKEN: token,
      WA_AUTH_USERS: "",
      WA_AUTH_USERNAME: "",
      WA_AUTH_PASSWORD: "",
      WA_BASE_PATH: "/duoflow",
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
      const response = await fetch(`${origin}/duoflow/api/health/live`);
      if (response.ok) break;
    } catch {
      // Server is still starting.
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  if (child.exitCode !== null) {
    throw new Error(`Server exited before readiness (${child.exitCode}): ${diagnostics}`);
  }
  const ready = await fetch(`${origin}/duoflow/api/health/live`).catch(() => undefined);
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

test("recovers an upstream Remote Control task after the extension Worker restarts", async ({
  extension,
  providerServer,
}) => {
  test.setTimeout(120_000);
  const root = await mkdtemp(path.join(tmpdir(), "web-assist-remote-e2e-"));
  const token = "remote-e2e-token";
  const server = await startServer(root, token);
  const origin = server.origin;
  const api = `${origin}/duoflow/api`;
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
    const checkRunner = await reserveRegionAcceptanceRunner(
      extension,
      "playwright-live-mv3-production",
    );
    await checkRunner();
    await extension.configureProvider(providerServer.primaryUrl);
    await checkRunner();
    await extension.page.goto(`${providerServer.primaryUrl}/basic`);
    await checkRunner();
    await expect(
      extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }),
    ).toBeVisible();
    await extension.configureServer(`${origin}/duoflow`, token);
    await checkRunner();
    await extension.enablePermissions(["remoteControl"]);
    await checkRunner();
    const agentSettings = await extension.rpc<{ agent: { resumeInterruptedRuns: boolean } }>(
      "settings.get",
      {},
    );
    expect(agentSettings.agent.resumeInterruptedRuns).toBe(false);

    await expect
      .poll(async () => {
        const response = await request("/remote-control/clients");
        const payload = (await response.json()) as { clients?: unknown[] };
        return payload.clients?.length ?? 0;
      })
      .toBeGreaterThan(0);

    providerServer.agentResponder = ({ prompt }) =>
      prompt === "REMOTE_RUN_WORKER_RECOVERY"
        ? providerServer.requestCount(prompt) === 1
          ? { hold: true, progress: "Remote task is waiting for Worker recovery" }
          : { content: "Remote task recovered after Worker restart" }
        : undefined;
    const created = await request("/remote-control/tasks", {
      idempotencyKey: "remote-e2e-worker-recovery",
      action: "agent.run",
      target: {
        clientId: "",
        tabId: "",
        host: new URL(extension.page.url()).host,
        conversation: { mode: "new", id: "" },
      },
      input: { text: "REMOTE_RUN_WORKER_RECOVERY", url: "" },
      expiresInMs: 60_000,
    });
    expect(created.status).toBe(201);
    const createdBody = (await created.json()) as { task: { taskId: string } };

    await expect
      .poll(() => providerServer.requestCount("REMOTE_RUN_WORKER_RECOVERY"), { timeout: 45_000 })
      .toBe(1);
    await expect
      .poll(
        async () => {
          const response = await request(
            `/remote-control/tasks/${encodeURIComponent(createdBody.task.taskId)}`,
          );
          const payload = (await response.json()) as { task?: { status?: string } };
          return payload.task?.status;
        },
        { timeout: 15_000 },
      )
      .toBe("running");

    const runsBeforeRestart = await extension.rpc<Array<{ id: string; status: string }>>(
      "run.list",
      {},
    );
    const activeRunsBeforeRestart = runsBeforeRestart.filter(({ status }) =>
      ["running", "waiting_model", "waiting_tool"].includes(status),
    );
    expect(activeRunsBeforeRestart).toHaveLength(1);
    const persistedRunId = activeRunsBeforeRestart[0]?.id;
    expect(persistedRunId).toBeDefined();

    await stopExtensionWorkerWithoutNavigating(extension);
    await checkRunner();
    await extension.rpc("settings.get", {});
    try {
      await expect
        .poll(() => providerServer.requestCount("REMOTE_RUN_WORKER_RECOVERY"), {
          timeout: 45_000,
        })
        .toBe(2);
    } catch (error) {
      const response = await request(
        `/remote-control/tasks/${encodeURIComponent(createdBody.task.taskId)}`,
      );
      const payload = (await response.json()) as { task?: { status?: string } };
      throw new Error(
        `Remote task did not resume after Worker restart: ${JSON.stringify({
          taskStatus: payload.task?.status,
          providerRequests: providerServer.requestCount("REMOTE_RUN_WORKER_RECOVERY"),
          runStatuses: await extension.runStatuses(),
        })}`,
        { cause: error },
      );
    }
    await expect
      .poll(
        async () => {
          const response = await request(
            `/remote-control/tasks/${encodeURIComponent(createdBody.task.taskId)}`,
          );
          const payload = (await response.json()) as { task?: { status?: string } };
          return payload.task?.status;
        },
        { timeout: 45_000 },
      )
      .toBe("completed");
    expect(providerServer.requestCount("REMOTE_RUN_WORKER_RECOVERY")).toBe(2);
    const runsAfterRestart = await extension.rpc<Array<{ id: string; status: string }>>(
      "run.list",
      {},
    );
    expect(runsAfterRestart.map(({ id }) => id)).toEqual(runsBeforeRestart.map(({ id }) => id));
    await expect(extension.rpc("run.get", { id: persistedRunId })).resolves.toMatchObject({
      id: persistedRunId,
      status: "completed",
    });
    await expect
      .poll(() => extension.messages())
      .toContainEqual(
        expect.objectContaining({ content: "Remote task recovered after Worker restart" }),
      );
  } finally {
    delete providerServer.agentResponder;
    await server.close();
    await rm(root, { recursive: true });
  }
});

test("A2A dispatches a single guarded background tab and returns its artifact", async ({
  extension,
  providerServer,
}) => {
  test.setTimeout(90_000);
  const root = await mkdtemp(path.join(tmpdir(), "duoflow-a2a-e2e-"));
  const token = crypto.randomUUID();
  const server = await startServer(root, token);
  const api = `${server.origin}/duoflow/api`;
  const headers = { authorization: `Bearer ${token}`, "A2A-Version": "1.0" };
  try {
    const check = await reserveRegionAcceptanceRunner(extension, "playwright-live-mv3-production");
    await check();
    await extension.configureProvider(providerServer.primaryUrl);
    await extension.configureServer(`${server.origin}/duoflow`, token);
    await extension.enablePermissions(["remoteControl"]);
    await extension.page.bringToFront();
    await check();
    let clientId = "";
    await expect
      .poll(async () => {
        const response = await fetch(`${api}/remote-control/clients`, { headers });
        const data = (await response.json()) as { clients: { clientId: string }[] };
        clientId = data.clients[0]?.clientId ?? "";
        return clientId;
      })
      .not.toBe("");
    providerServer.agentResponder = ({ prompt }) => {
      if (prompt === "A2A_BACKGROUND") return { content: "A2A_RESULT" };
      if (prompt === "A2A_HOLD") return { hold: true, progress: "Waiting for cancellation" };
      if (prompt === "A2A_APPROVAL")
        return providerServer.requestCount(prompt) === 1
          ? { name: "var_save", args: { name: "approval_fixture", value: "test" } }
          : { content: "A2A_APPROVED" };
      return undefined;
    };
    const activeTab = async () =>
      (await extension.worker()).evaluate(
        async () => (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0]?.id,
      );
    const before = await activeTab();
    expect(before).toBeDefined();
    const send = async (prompt = "A2A_BACKGROUND") => {
      const res = await fetch(`${api}/a2a/message:send`, {
        method: "POST",
        headers: { ...headers, "content-type": "application/a2a+json" },
        body: JSON.stringify({
          message: {
            messageId: prompt,
            role: "ROLE_USER",
            parts: [{ text: prompt }],
          },
          configuration: { returnImmediately: true },
          metadata: { duoflow: { clientId, url: `${providerServer.primaryUrl}/basic?a2a=1` } },
        }),
      });
      expect(res.status).toBe(200);
      return ((await res.json()) as { task: { id: string } }).task.id;
    };
    const id = await send();
    expect(await send()).toBe(id);
    const get = async (taskId = id) =>
      (await (await fetch(`${api}/a2a/tasks/${taskId}`, { headers })).json()) as {
        status: { state: string };
        artifacts?: { parts: { text: string }[] }[];
        metadata: unknown;
      };
    await expect
      .poll(
        async () => {
          const result = await get();
          return [result.status.state, result.metadata];
        },
        { timeout: 35000 },
      )
      .toEqual(["TASK_STATE_COMPLETED", expect.anything()]);
    expect((await get()).artifacts?.[0]?.parts[0]?.text).toBe("A2A_RESULT");
    expect(providerServer.requestCount("A2A_BACKGROUND")).toBe(1);
    expect(await activeTab()).toBe(before);
    const runs = await extension.rpc<Array<{ mode: string; source: string }>>("run.list", {});
    expect(runs).toContainEqual(
      expect.objectContaining({ mode: "guarded", source: "server-remote" }),
    );
    const pending = await send("A2A_APPROVAL");
    await expect
      .poll(async () => (await get(pending)).status.state, { timeout: 20000 })
      .toBe("TASK_STATE_INPUT_REQUIRED");
    expect((await get(pending)).metadata).toMatchObject({ duoflow: { state: "approval" } });
    expect(providerServer.requestCount("A2A_APPROVAL")).toBe(1);
    const entries = await extension.rpc<Array<{ id: string; childRunId: string }>>(
      "system.background-tabs.list",
      {},
    );
    const entry = entries.find((item) => item.id === `remote:${pending}`);
    if (!entry) throw new Error("Missing assigned approval Run");
    const approval = await extension.rpc<{ toolName?: string }>("agent.approval.get", {
      runId: entry.childRunId,
    });
    expect(approval).toBeTruthy();
    const center = await extension.openExtensionPage("sidepanel.html");
    await center.setViewportSize({ width: 320, height: 780 });
    await center.getByRole("button", { name: "更多对话操作" }).click();
    await center.getByRole("menuitem", { name: "任务", exact: true }).click();
    await center.getByRole("button", { name: /待处理/ }).click({ timeout: 12000 });
    const approve = center.getByRole("button", { name: "批准并继续" });
    await expect(approve).toBeVisible();
    await approve.scrollIntoViewIfNeeded();
    await center.screenshot({ path: test.info().outputPath("approval.png") });
    await approve.click();
    await center.close();
    await expect.poll(async () => (await get(pending)).status.state).toBe("TASK_STATE_COMPLETED");
    expect((await get(pending)).artifacts?.[0]?.parts[0]?.text).toBe("A2A_APPROVED");
    const held = await send("A2A_HOLD");
    await expect.poll(() => providerServer.requestCount("A2A_HOLD")).toBe(1);
    await expect(extension.rpc("system.background-tabs.list", {})).resolves.toContainEqual(
      expect.objectContaining({ channel: "a2a", state: "working" }),
    );
    const panel = await extension.openExtensionPage("sidepanel.html");
    await panel.setViewportSize({ width: 320, height: 680 });
    const row = panel.locator(".wa-bg-tab-task-row").filter({ hasText: "A2A" });
    await expect(row).toContainText("后台运行中");
    await expect(row.getByRole("button", { name: "查看" })).toBeVisible();
    for (const width of [320, 400, 760]) {
      await panel.setViewportSize({ width, height: 680 });
      for (const colorScheme of ["light", "dark"] as const) {
        await panel.emulateMedia({ colorScheme });
        const bounds = await row.evaluate((element) => {
          const slot = element.closest(".wa-chat-composer-slot");
          if (!slot) throw new Error("Missing composer slot");
          return [
            element,
            slot.querySelector(".wa-r9-page-context"),
            slot.querySelector(".wa-composer-card"),
          ].map((node) => {
            if (!node) throw new Error("Missing composer surface");
            const { left, right } = node.getBoundingClientRect();
            return [left, right, node.scrollWidth <= node.clientWidth];
          });
        });
        console.log("background geometry", width, colorScheme, JSON.stringify(bounds));
        await panel.screenshot({ path: test.info().outputPath(`a2a-${width}-${colorScheme}.png`) });
        expect(bounds[0]).toEqual(bounds[1]);
        expect(bounds[0]).toEqual(bounds[2]);
        expect(bounds[0]?.[2]).toBe(true);
      }
    }
    await row.getByRole("button", { name: /停止/ }).click();
    await expect(row).toHaveCount(0);
    await expect
      .poll(async () => {
        const res = await fetch(`${api}/a2a/tasks/${held}`, { headers });
        return ((await res.json()) as { status: { state: string } }).status.state;
      })
      .toBe("TASK_STATE_CANCELED");
  } finally {
    delete providerServer.agentResponder;
    await server.close();
    await rm(root, { recursive: true });
  }
});

test("the assigned browser completes a hosted task after the controller exits", async ({
  extension,
  providerServer,
}) => {
  test.setTimeout(155000);
  const root = await mkdtemp(path.join(tmpdir(), "duoflow-hosted-e2e-"));
  const token = crypto.randomUUID();
  const server = await startServer(root, token);
  const base = server.origin + "/duoflow";
  const headers = { authorization: `Bearer ${token}`, "A2A-Version": "1.0" };
  const prompt = "HOSTED_ON_OTHER_BROWSER";
  let controllerClosed = false;
  let sawClosed = false;
  try {
    const check = await reserveRegionAcceptanceRunner(extension, "playwright-live-mv3-production");
    await check();
    await extension.configureProvider(providerServer.primaryUrl);
    await extension.configureServer(base, token);
    await extension.enablePermissions(["remoteControl"]);
    providerServer.agentResponder = ({ prompt: incoming }) => {
      if (incoming !== prompt) return undefined;
      sawClosed = controllerClosed;
      return { content: "REMOTE_RECEIPT" };
    };
    let id = "";
    await isolatedBrowser.run({ providerServer }, async (controller) => {
      const checked = await reserveRegionAcceptanceRunner(
        controller,
        "playwright-live-mv3-production",
      );
      await checked();
      await controller.configureServer(base, token);
      await controller.enablePermissions(["remoteControl"]);
      const panel = await controller.openExtensionPage("sidepanel.html");
      await panel.setViewportSize({ width: 320, height: 780 });
      await panel.getByRole("button", { name: "更多对话操作" }).click();
      await panel.getByRole("menuitem", { name: "任务", exact: true }).click();
      await panel.getByText("托管到另一台浏览器", { exact: true }).click();
      const nodes = panel.getByLabel("执行节点");
      await expect(nodes.locator("option")).toHaveCount(2);
      await nodes.selectOption({ index: 1 });
      await panel.getByLabel("托管网址").fill(providerServer.primaryUrl + "/basic");
      await panel.getByLabel("托管指令").fill(prompt);
      const when = new Date(Date.now() + 22000);
      const local = new Date(when.getTime() - when.getTimezoneOffset() * 60000)
        .toISOString()
        .slice(0, 19);
      await panel.locator('input[type="datetime-local"]').fill(local);
      await panel.getByRole("button", { name: "确认托管" }).click();
      await expect(panel.getByText("已提交", { exact: true })).toBeVisible();
      await expect(panel.getByText("查看回执", { exact: true })).toBeVisible();
      await panel.screenshot({ path: test.info().outputPath("hosted.png") });
      id = (await panel.locator(".wa-delegation-result small").first().innerText()).trim();
      expect(id).toMatch(/^a2a_/);
      expect(providerServer.requestCount(prompt)).toBe(0);
    });
    controllerClosed = true;
    const rebound = await reserveRegionAcceptanceRunner(
      extension,
      "playwright-live-mv3-production",
    );
    await rebound();
    const task = async () =>
      (await (await fetch(`${base}/api/a2a/tasks/${id}`, { headers })).json()) as {
        status: { state: string };
        artifacts: { parts: { text: string }[] }[];
      };
    await expect
      .poll(async () => (await task()).status.state, { timeout: 105000, intervals: [1000, 3000] })
      .toBe("TASK_STATE_COMPLETED");
    expect((await task()).artifacts[0]?.parts[0]?.text).toBe("REMOTE_RECEIPT");
    expect(sawClosed).toBe(true);
    expect(providerServer.requestCount(prompt)).toBe(1);
    expect(await extension.runStatuses()).toContain("completed");
  } finally {
    delete providerServer.agentResponder;
    await server.close();
    await rm(root, { recursive: true });
  }
});
