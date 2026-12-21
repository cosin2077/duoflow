import { type ChildProcess, spawn } from "node:child_process";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { SettingsSnapshot } from "@duoflow/contracts";

import { discoverTrajectories, loadTrajectory } from "../../../scripts/trajectory-eval-adapter.mjs";
import { expect, test } from "./fixtures/extension";
import { openOptionsCategory } from "./fixtures/options-navigation";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const SERVER_ROOT = path.join(REPO_ROOT, "apps/server");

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

async function startRealDuoFlowServer(
  root: string,
  token: string,
): Promise<{
  child: ChildProcess;
  origin: string;
  baseUrl: string;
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
  const baseUrl = `${origin}/duoflow`;
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${baseUrl}/api/health`, {
        headers: { authorization: `Bearer ${token}` },
      });
      if (response.ok) {
        return {
          child,
          origin,
          baseUrl,
          close: async () => {
            if (child.exitCode === null) {
              child.kill("SIGTERM");
              await new Promise<void>((resolve) => {
                const timer = setTimeout(() => {
                  child.kill("SIGKILL");
                  resolve();
                }, 4_000);
                child.once("exit", () => {
                  clearTimeout(timer);
                  resolve();
                });
              });
            }
          },
        };
      }
    } catch {
      /* Server still starting */
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  child.kill("SIGKILL");
  throw new Error(`DuoFlow Server did not become ready in time:\n${diagnostics}`);
}

interface TrajectoryListItem {
  id: string;
  runId: string;
  traceId: string;
  conversationId?: string;
  title?: string;
  outcome: string;
  taskOutcome: string;
  modelCalls: number;
  toolCalls: number;
  extensionVersion?: string;
  sizeBytes: number;
}

async function listServerTrajectories(
  baseUrl: string,
  token: string,
): Promise<{ ok: true; total: number; items: TrajectoryListItem[] }> {
  const response = await fetch(`${baseUrl}/api/trajectories`, {
    headers: { authorization: `Bearer ${token}` },
  });
  expect(response.status).toBe(200);
  return (await response.json()) as { ok: true; total: number; items: TrajectoryListItem[] };
}

test("auto-uploads real multi-round runtime JSON trajectories to DuoFlow Server by default and respects the Settings toggle", async ({
  extension,
  providerServer,
}) => {
  test.setTimeout(120_000);

  const serverRoot = await mkdtemp(path.join(tmpdir(), "duoflow-e2e-traj-server-"));
  const serverToken = "e2e-trajectory-server-secret-token";
  const server = await startRealDuoFlowServer(serverRoot, serverToken);

  try {
    // Verify real server health advertises trajectories capability
    const healthRes = await fetch(`${server.baseUrl}/api/health`, {
      headers: { authorization: `Bearer ${serverToken}` },
    });
    expect(healthRes.status).toBe(200);
    const health = (await healthRes.json()) as { capabilities: string[] };
    expect(health.capabilities).toContain("trajectories");

    // Configure provider + real DuoFlow Server; both trajectoryEnabled and trajectoryServerUploadEnabled default to false (opt-in)
    await extension.configureProvider(providerServer.primaryUrl);
    await extension.configureServer(server.baseUrl, serverToken);

    const initialSettings = await extension.rpc<SettingsSnapshot>("settings.get", {});
    expect(initialSettings.agent.trajectoryEnabled).toBe(false);
    expect(initialSettings.agent.trajectoryServerUploadEnabled).toBe(false);

    // Open Options -> 服务与集成 -> DuoFlow Server and verify the toggle starts unchecked, then explicitly opt in
    const optionsPage = await extension.openExtensionPage("options.html");
    await openOptionsCategory(optionsPage, "服务与集成");
    const serverDisclosure = optionsPage.locator('[data-service-disclosure="server"]');
    await expect(serverDisclosure).toBeVisible();
    if ((await serverDisclosure.getAttribute("open")) === null) {
      await serverDisclosure.locator("summary").click();
    }
    const uploadCheckbox = optionsPage.getByLabel("自动上传运行轨迹（JSON）到 Server");
    await expect(uploadCheckbox).toBeVisible();
    await expect(uploadCheckbox).not.toBeChecked();
    await uploadCheckbox.check();
    await expect
      .poll(
        async () =>
          (await extension.rpc<SettingsSnapshot>("settings.get", {})).agent
            .trajectoryServerUploadEnabled,
      )
      .toBe(true);

    // Open real page and DuoFlow Side Panel
    await extension.page.goto(`${providerServer.primaryUrl}/basic`);
    await extension.page.bringToFront();
    const sidepanel = await extension.openExtensionPage("sidepanel.html");
    const composer = sidepanel.getByRole("combobox", { name: "给 Agent 的指令" });
    const sendButton = sidepanel.getByRole("button", { name: "发送指令" });
    await expect(composer).toBeVisible({ timeout: 15_000 });

    // Round 1: real tool call (page_snapshot) + LLM response
    await composer.fill("READ_TITLE");
    await sendButton.click();
    await expect(sidepanel.getByText("标题为 E2E Basic")).toBeVisible({ timeout: 20_000 });

    await expect
      .poll(async () => (await listServerTrajectories(server.baseUrl, serverToken)).total, {
        timeout: 15_000,
      })
      .toBe(1);

    const afterRound1 = await listServerTrajectories(server.baseUrl, serverToken);
    const round1Item = afterRound1.items[0];
    expect(round1Item).toBeDefined();
    expect(round1Item?.outcome).toBe("completed");
    expect(round1Item?.modelCalls).toBeGreaterThanOrEqual(2);
    expect(round1Item?.toolCalls).toBeGreaterThanOrEqual(1);

    // Inspect the raw JSON fetched via API AND saved on server disk
    const round1ApiRes = await fetch(`${server.baseUrl}/api/trajectories/${round1Item?.id}`, {
      headers: { authorization: `Bearer ${serverToken}` },
    });
    expect(round1ApiRes.status).toBe(200);
    const round1Raw = await round1ApiRes.text();
    expect(round1Raw).not.toContain("e2e-local-key");
    expect(round1Raw).not.toContain(serverToken);
    const round1Json = JSON.parse(round1Raw) as {
      format: string;
      version: number;
      runs: Array<{
        runId: string;
        calls: unknown[];
        tools: Array<{ name: string }>;
      }>;
      meta: { id: string; extensionVersion: string; title: string };
    };
    expect(round1Json.format).toBe("duoflow-trajectory-report");
    expect(round1Json.version).toBe(1);
    expect(round1Json.runs).toHaveLength(1);
    expect(round1Json.runs[0]?.tools.map((tool) => tool.name)).toContain("page_snapshot");
    expect(round1Json.meta.id).toBe(round1Item?.id);

    const trajectoriesDir = path.join(serverRoot, "duoflow-data", "trajectories");
    const diskPathRound1 = path.join(trajectoriesDir, `${round1Item?.id}.json`);
    const diskContent = await readFile(diskPathRound1, "utf8");
    expect(JSON.parse(diskContent)).toEqual(round1Json);

    // Verify scripts/trajectory-eval-adapter.mjs parses the real saved server JSON cleanly
    const adapted = await loadTrajectory(diskPathRound1);
    expect(adapted.schemaVersion).toBe(1);
    expect(adapted.sourceFormat).toBe("duoflow-trajectory-report");
    expect(adapted.telemetry.toolCalls).toBeGreaterThanOrEqual(1);
    expect(adapted.telemetry.modelCalls).toBeGreaterThanOrEqual(2);

    // Round 2: streamed text response in the next turn
    await composer.fill("STREAM_REATTACH");
    await sendButton.click();
    await expect(sidepanel.getByText("第一段第二段")).toBeVisible({ timeout: 20_000 });

    await expect
      .poll(async () => (await listServerTrajectories(server.baseUrl, serverToken)).total, {
        timeout: 15_000,
      })
      .toBe(2);

    const diskFilesAfterRound2 = (await readdir(trajectoriesDir)).filter(
      (name) => name.endsWith(".json") && !name.startsWith("."),
    );
    expect(diskFilesAfterRound2).toHaveLength(2);

    // Round 3: toggle OFF in Settings UI -> run should NOT upload a 3rd trajectory
    await optionsPage.bringToFront();
    await uploadCheckbox.uncheck();
    await expect
      .poll(
        async () =>
          (await extension.rpc<SettingsSnapshot>("settings.get", {})).agent
            .trajectoryServerUploadEnabled,
      )
      .toBe(false);

    await extension.page.bringToFront();
    await composer.fill("TOOL_REATTACH");
    await sendButton.click();
    await expect
      .poll(async () => (await extension.runStatuses()).filter((s) => s === "completed").length, {
        timeout: 20_000,
      })
      .toBeGreaterThanOrEqual(3);
    // Wait briefly to be certain no asynchronous upload occurs
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    expect((await listServerTrajectories(server.baseUrl, serverToken)).total).toBe(2);

    // Round 4: toggle BACK ON in Settings UI -> next run uploads cleanly (total becomes 3)
    await optionsPage.bringToFront();
    await uploadCheckbox.check();
    await expect
      .poll(
        async () =>
          (await extension.rpc<SettingsSnapshot>("settings.get", {})).agent
            .trajectoryServerUploadEnabled,
      )
      .toBe(true);

    await extension.page.bringToFront();
    await composer.fill("CONSOLE_LOG_CAPTURE");
    await sendButton.click();
    await expect
      .poll(async () => (await listServerTrajectories(server.baseUrl, serverToken)).total, {
        timeout: 20_000,
      })
      .toBe(3);

    const afterRound4 = await listServerTrajectories(server.baseUrl, serverToken);
    const round4Item = afterRound4.items[0];
    const round4Res = await fetch(`${server.baseUrl}/api/trajectories/${round4Item?.id}`, {
      headers: { authorization: `Bearer ${serverToken}` },
    });
    const round4Json = (await round4Res.json()) as {
      runs: Array<{ tools: Array<{ name: string }> }>;
    };
    expect(round4Json.runs[0]?.tools.map((tool) => tool.name)).toContain("console_logs");

    // Verify discoverTrajectories() can scan the entire server trajectories folder directly
    const discoveredAll = await discoverTrajectories(trajectoriesDir);
    expect(discoveredAll).toHaveLength(3);

    // Print concrete summary for real-machine test verification
    console.log(
      "[E2E-TRAJECTORY-SUMMARY]",
      JSON.stringify(
        afterRound4.items.map((item) => ({
          id: item.id,
          runId: item.runId,
          title: item.title,
          outcome: item.outcome,
          modelCalls: item.modelCalls,
          toolCalls: item.toolCalls,
          sizeBytes: item.sizeBytes,
          extensionVersion: item.extensionVersion,
        })),
        null,
        2,
      ),
    );

    await sidepanel.close();
    await optionsPage.close();
  } finally {
    await server.close();
    await rm(serverRoot, { recursive: true, force: true });
  }
});
