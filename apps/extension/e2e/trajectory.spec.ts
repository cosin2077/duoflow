import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { promisify } from "node:util";
import { PRODUCT_NAME } from "@duoflow/brand";
import { PNG } from "pngjs";
import { expandRequestBody, type InputDefinition } from "../src/features/trajectory/input-codec";
import { type ExtensionHarness, expect, test } from "./fixtures/extension";
import { stopExtensionWorkerWithoutNavigating } from "./fixtures/worker-lifecycle";
import { readZip } from "./fixtures/zip-reader";

const execFileAsync = promisify(execFile);
const guardScript = process.env.WA_E2E_SESSION_GUARD ?? "";
const resource = "wa-region-acceptance-isolated-runner";
const backend = process.env.WA_REGION_ACCEPTANCE_BACKEND ?? "playwright-live-wxt-dev";

async function reserve(extension: ExtensionHarness) {
  const session = process.env.WA_REGION_ACCEPTANCE_SESSION;
  if (!session || !guardScript) return async () => undefined;
  const binding = await extension.computerBinding();
  const common = ["--session", session];
  await execFileAsync("python3", [
    guardScript,
    "bind",
    resource,
    ...common,
    "--replace",
    "--backend",
    backend,
    "--browser-pid",
    String(binding.browserPid),
    "--profile",
    binding.profile,
    "--target-id",
    binding.targetId,
  ]);
  const check = async () =>
    execFileAsync("python3", [
      guardScript,
      "check",
      resource,
      ...common,
      "--browser-pid",
      String(binding.browserPid),
      "--target-id",
      binding.targetId,
    ]);
  await check();
  return check;
}

async function completedBackgroundDownload(extension: ExtensionHarness, suffix: string) {
  const worker = await extension.worker();
  const read = () =>
    worker.evaluate(async () => {
      const matches = (await chrome.downloads.search({})).filter((item) =>
        item.url.startsWith("blob:chrome-extension://"),
      );
      const latest = matches.sort((a, b) => b.id - a.id)[0];
      return latest && { state: latest.state, filename: latest.filename, mime: latest.mime };
    }, suffix);
  await expect.poll(read).toMatchObject({
    state: "complete",
    mime: expect.stringContaining(suffix.endsWith("json") ? "json" : "zip"),
  });
  const download = await read();
  if (!download) throw new Error("Chromium did not register the background download");
  expect(download.mime).toContain(suffix.endsWith("json") ? "json" : "zip");
  return download.filename;
}

async function trajectoryState(page: import("@playwright/test").Page) {
  return page.evaluate(async () => {
    const database = await new Promise<IDBDatabase>((resolveDatabase, reject) => {
      const request = indexedDB.open("duoflow");
      request.onsuccess = () => resolveDatabase(request.result);
      request.onerror = () => reject(request.error);
    });
    const readAll = <T>(store: string) =>
      new Promise<T[]>((resolveRecords, reject) => {
        const request = database.transaction(store).objectStore(store).getAll();
        request.onsuccess = () => resolveRecords(request.result as T[]);
        request.onerror = () => reject(request.error);
      });
    try {
      const [traces, events] = await Promise.all([
        readAll<{
          complete: boolean;
          id: string;
          traceId: string;
          conversationId: string;
          eventCount: number;
          status: string;
          scope: "site" | "global";
          storageOrigin: string;
          failureReasons: string[];
        }>("trajectoryTraces"),
        readAll<{ type: string; data: unknown }>("trajectoryEvents"),
      ]);
      return {
        traces: traces.map(
          ({
            id,
            traceId,
            complete,
            conversationId,
            eventCount,
            status,
            scope,
            storageOrigin,
            failureReasons,
          }) => ({
            id,
            traceId,
            complete,
            conversationId,
            eventCount,
            status,
            scope,
            storageOrigin,
            failureReasons,
          }),
        ),
        events: events.map(({ type }) => type),
        serialized: JSON.stringify(events),
      };
    } finally {
      database.close();
    }
  });
}

let checkTrajectoryRunner: () => Promise<unknown> = async () => undefined;

test.beforeEach(async ({ extension, providerServer }) => {
  checkTrajectoryRunner = await reserve(extension);
  await checkTrajectoryRunner();
  await extension.configureProvider(providerServer.primaryUrl);
  await checkTrajectoryRunner();
});

test.afterEach(async () => {
  await checkTrajectoryRunner();
});

test("records an Agent run in extension storage and exports a ZIP trace", async ({
  extension,
  providerServer,
}) => {
  const settings = await extension.rpc<{ agent: Record<string, unknown> }>("settings.get", {});
  await extension.rpc("settings.agent.save", {
    settings: { ...settings.agent, trajectoryEnabled: true },
  });

  await extension.page.goto(`${providerServer.primaryUrl}/basic`);
  await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
  await extension.page.getByRole("combobox", { name: "给 Agent 的指令" }).fill("READ_TITLE");
  await extension.page.getByRole("button", { name: "发送指令" }).click();
  await expect(extension.page.getByText("标题为 E2E Basic")).toBeVisible();
  await expect.poll(() => extension.runStatuses()).toContain("completed");

  await extension.page.getByRole("button", { name: "工作台" }).click();
  const optionsOpened = extension.context.waitForEvent("page");
  await extension.page.getByRole("button", { name: "管理执行轨迹" }).click();
  const options = await optionsOpened;
  try {
    await expect(options).toHaveURL(new RegExp(`${extension.id}/options\\.html`, "u"));
    const optionsUrl = new URL(options.url());
    const conversationId = (await trajectoryState(options)).traces[0]?.conversationId;
    if (!conversationId) throw new Error("轨迹记录缺少会话 ID");
    expect(optionsUrl.searchParams.get("focus")).toBe("trajectory");
    expect(optionsUrl.searchParams.get("conversationId")).toBe(conversationId);
    const manager = options.getByRole("dialog", { name: "执行轨迹管理" });
    await expect(manager.getByRole("searchbox", { name: "筛选执行轨迹" })).toHaveValue(
      conversationId,
    );
    await expect
      .poll(() => trajectoryState(options))
      .toMatchObject({
        traces: [expect.objectContaining({ complete: true, status: "complete" })],
        events: expect.arrayContaining([
          "run_start",
          "model.http_request",
          "model.response",
          "tool.call",
          "tool.result",
        ]),
      });
    const stored = await trajectoryState(options);
    expect(stored.serialized).not.toContain("e2e-local-key");

    await expect(
      options.getByRole("navigation", { name: "设置分类" }).getByRole("button", {
        name: "交互",
        exact: true,
      }),
    ).toHaveAttribute("aria-current", "true");
    const trajectorySettings = options.locator('[data-settings-section="trajectory"]');
    await expect(trajectorySettings).toBeVisible();
    await expect(trajectorySettings).toBeInViewport();
    const row = manager.locator(".wa-trajectory-row");
    try {
      await expect(row).toHaveCount(1);
    } catch (error) {
      const scope = await manager.getByRole("combobox", { name: "查看范围" }).getAttribute("value");
      throw new Error(
        `轨迹记录未显示：${JSON.stringify({ scope, records: stored.traces, dialog: await manager.innerText() })}`,
        { cause: error },
      );
    }
    const downloadPromise = options.waitForEvent("download");
    await manager.getByRole("button", { name: "导出 ZIP" }).click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toMatch(/-trajectory\.zip$/u);
    const archivePath = await download.path();
    if (!archivePath) throw new Error("轨迹 ZIP 没有写入 Chromium 下载目录");
    const archive = await readFile(archivePath);
    expect(archive.subarray(0, 2).toString("ascii")).toBe("PK");
    expect(archive.byteLength).toBeGreaterThan(100);
    const files = readZip(archive);
    expect([...files.keys()].some((name) => name.endsWith("/session.jsonl"))).toBe(true);
    expect([...files.keys()].some((name) => name.endsWith("report.json"))).toBe(false);
  } finally {
    await options.close();
  }
});

test("opts in to lightweight requests, exports actual latest JSON and previews it without scripts after Worker restart", async ({
  extension,
  providerServer,
}) => {
  const initial = await extension.rpc<{ agent: Record<string, unknown> }>("settings.get", {});
  expect(initial.agent.llmRequestRecordingEnabled).toBe(false);
  await extension.rpc("settings.agent.save", {
    settings: { ...initial.agent, llmRequestRecordingEnabled: true, trajectoryEnabled: false },
  });
  providerServer.agentResponder = ({ prompt }) =>
    prompt.startsWith("WIRE_EXPORT_") ? { content: "Actual request completed" } : undefined;
  try {
    await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
    const lastPrompt =
      "WIRE_EXPORT_SECOND</pre><script>parent.document.body.dataset.previewInjection='ran'</script>" +
      " preview-text".repeat(2200);
    for (const prompt of ["WIRE_EXPORT_FIRST", lastPrompt]) {
      await extension.page.getByRole("combobox", { name: "给 Agent 的指令" }).fill(prompt);
      await extension.page.getByRole("button", { name: "发送指令" }).click();
      await expect
        .poll(async () => (await extension.runStatuses()).every((status) => status === "completed"))
        .toBe(true);
    }
    const pageStateBefore = await extension.page.evaluate(() => {
      document.body.dataset.trajectoryNonce = crypto.randomUUID();
      return {
        url: location.href,
        timeOrigin: performance.timeOrigin,
        nonce: document.body.dataset.trajectoryNonce,
      };
    });
    await stopExtensionWorkerWithoutNavigating(extension);
    await extension.rpc("settings.get", {});
    const pageStateAfter = await extension.page.evaluate(() => ({
      url: location.href,
      timeOrigin: performance.timeOrigin,
      nonce: document.body.dataset.trajectoryNonce,
    }));
    expect(pageStateAfter).toEqual(pageStateBefore);
    await extension.page.getByRole("button", { name: "工作台" }).click();
    const row = extension.page.locator(".wa-conversation-row").first();
    await row.getByRole("button", { name: /会话操作/ }).click();
    await extension.page.getByRole("menuitem", { name: "导出最新请求" }).first().click();
    const path = await completedBackgroundDownload(extension, "-llm-request.json");
    const exported = JSON.parse(await readFile(path, "utf8"));
    expect(exported.body).toEqual(providerServer.modelRequestBodies.at(-1)?.body);
    expect(
      exported.body.messages
        .filter(
          (message: { content: unknown }) =>
            typeof message.content === "string" && message.content.startsWith("WIRE_EXPORT_"),
        )
        .at(-1).content,
    ).toBe(lastPrompt);
    expect(exported.requestId).toBeTruthy();
    await row.getByRole("button", { name: /会话操作/ }).click();
    await extension.page.getByRole("menuitem", { name: /查看会话 .* 的最新请求/ }).click();
    const dialog = extension.page.getByRole("dialog", { name: "最新LLM请求" });
    await expect(dialog).toBeVisible();
    await expect(dialog.locator("iframe")).toHaveAttribute("sandbox", "");
    await expect(dialog.locator("iframe")).toHaveAttribute("srcdoc", /WIRE_EXPORT_SECOND/);
    await expect(dialog.locator("iframe")).toHaveAttribute("srcdoc", /预览仅显示前16000字符/);
    await expect(dialog.frameLocator("iframe").locator("script")).toHaveCount(0);
    await expect(dialog.frameLocator("iframe").locator("pre")).toContainText(
      "<script>parent.document.body.dataset.previewInjection='ran'</script>",
    );
    expect(await extension.page.getAttribute("body", "data-preview-injection")).toBeNull();
    await dialog.getByRole("button", { name: "关闭" }).click();
    await expect(dialog).toHaveCount(0);
    const options = await extension.openExtensionPage("options.html");
    try {
      const state = await trajectoryState(options);
      expect(state.events).not.toContain("browser.dom");
      expect(state.events).not.toContain("tool.call");
    } finally {
      await options.close();
    }
    await extension.rpc("settings.agent.save", {
      settings: { ...initial.agent, llmRequestRecordingEnabled: false, trajectoryEnabled: false },
    });
    const unrecorded = `WIRE_EXPORT_UNRECORDED_PRIVATE_${crypto.randomUUID()}`;
    await extension.page.getByRole("combobox", { name: "给 Agent 的指令" }).fill(unrecorded);
    await extension.page.getByRole("button", { name: "发送指令" }).click();
    await expect
      .poll(() =>
        JSON.stringify(providerServer.modelRequestBodies.at(-1)?.body).includes(unrecorded),
      )
      .toBe(true);
    await expect
      .poll(async () => (await extension.runStatuses()).every((status) => status === "completed"))
      .toBe(true);
    const worker = await extension.worker();
    const before = await worker.evaluate(async () => (await chrome.downloads.search({})).length);
    await extension.page.getByRole("button", { name: "工作台" }).click();
    await row.getByRole("button", { name: /会话操作/ }).click();
    await extension.page.getByRole("menuitem", { name: "导出最新请求" }).click();
    await expect(extension.page.locator(".wa-trajectory-menu-status")).toContainText(
      /最新.*(未被保存|缺少)/,
    );
    expect(await worker.evaluate(async () => (await chrome.downloads.search({})).length)).toBe(
      before,
    );
    const checking = await extension.openExtensionPage("options.html");
    try {
      expect((await trajectoryState(checking)).serialized).not.toContain(unrecorded);
    } finally {
      await checking.close();
    }
  } finally {
    delete providerServer.agentResponder;
  }
});

test("exports five browser observation streams with actual input and network bodies excluded", async ({
  extension,
  providerServer,
}) => {
  await extension.enableUserScripts();
  await extension.enableEnhancedControl();
  const initial = await extension.rpc<{ agent: Record<string, unknown> }>("settings.get", {});
  await extension.rpc("settings.agent.save", {
    settings: { ...initial.agent, trajectoryEnabled: true, llmRequestRecordingEnabled: false },
  });
  const marker = crypto.randomUUID();
  providerServer.agentResponder = ({ prompt, messages }) => {
    if (prompt !== "BROWSER_STREAM_CAPTURE") return undefined;
    if (messages.some((message) => message.role === "tool"))
      return { content: "Browser capture complete" };
    return {
      name: "run_js",
      args: {
        code: `(async()=>{const section=document.createElement('section');section.innerHTML='<span>Observed result ${marker}</span><input value="input-private"><textarea>textarea-private</textarea><div contenteditable>editable-private</div><button id="release-trace">Release trace</button>';document.body.append(section);await fetch('/network-data?marker=${marker}',{method:'POST',body:'network-private'}).then(r=>r.text());const xhr=new XMLHttpRequest();xhr.open('GET','/network-xhr-binary');xhr.send();document.body.dataset.captureReady='yes';await new Promise(resolve=>document.getElementById('release-trace').addEventListener('click',resolve,{once:true}));return {done:true};})()`,
      },
    };
  };
  try {
    await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
    await extension.page
      .getByRole("combobox", { name: "给 Agent 的指令" })
      .fill("BROWSER_STREAM_CAPTURE");
    await extension.page.getByRole("button", { name: "发送指令" }).click();
    await expect(extension.page.getByRole("button", { name: "批准并继续" })).toBeVisible();
    await extension.page.getByRole("button", { name: "批准并继续" }).click();
    await expect(extension.page.locator("body")).toHaveAttribute("data-capture-ready", "yes");
    await extension.page.mouse.move(150, 150);
    await extension.page.getByRole("button", { name: "Release trace" }).click();
    await expect
      .poll(async () => (await extension.runStatuses()).every((status) => status === "completed"))
      .toBe(true);
    await extension.page.getByRole("button", { name: "工作台" }).click();
    await extension.page.getByRole("button", { name: "导出本会话轨迹" }).click();
    const path = await completedBackgroundDownload(extension, "-trajectory.zip");
    const files = readZip(new Uint8Array(await readFile(path)));
    for (const category of ["session", "tools", "dom", "mouse", "network"])
      expect([...files.keys()].some((name) => name.endsWith(`/${category}.jsonl`))).toBe(true);
    const find = (suffix: string) =>
      new TextDecoder().decode([...files].find(([name]) => name.endsWith(suffix))?.[1]);
    const dom = find("/dom.jsonl"),
      network = find("/network.jsonl");
    expect(dom).toContain(marker);
    expect(dom).not.toMatch(/input-private|textarea-private|editable-private/);
    expect(network).toContain(marker);
    expect(network).not.toContain("network-private");
    expect(network).not.toContain("network-fixture-response");
    expect(find("/mouse.jsonl")).toContain('"source":"page"');
    expect(providerServer.networkDataRequests.get(marker)).toBe(1);
  } finally {
    delete providerServer.agentResponder;
  }
});

test("retains actual image bytes in request JSON and deduplicated ZIP assets", async ({
  extension,
  providerServer,
}) => {
  const initial = await extension.rpc<{ agent: Record<string, unknown> }>("settings.get", {});
  await extension.rpc("settings.agent.save", {
    settings: { ...initial.agent, trajectoryEnabled: true, llmRequestRecordingEnabled: false },
  });
  const image = new PNG({ width: 2, height: 2 });
  image.data.fill(180);
  const bytes = PNG.sync.write(image),
    dataUrl = `data:image/png;base64,${bytes.toString("base64")}`;
  providerServer.agentResponder = ({ prompt }) =>
    prompt.startsWith("TRAJECTORY_IMAGE_ASSET")
      ? { content: prompt.endsWith("SECOND") ? "Image history captured" : "Image bytes captured" }
      : undefined;
  try {
    await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
    await extension.page.getByLabel("添加附件").setInputFiles([
      { name: "one.png", mimeType: "image/png", buffer: bytes },
      { name: "two.png", mimeType: "image/png", buffer: bytes },
    ]);
    await extension.page
      .getByRole("combobox", { name: "给 Agent 的指令" })
      .fill("TRAJECTORY_IMAGE_ASSET");
    await extension.page.getByRole("button", { name: "发送指令" }).click();
    await expect(extension.page.getByText("Image bytes captured")).toBeVisible();
    await expect
      .poll(async () => (await extension.runStatuses()).every((status) => status === "completed"))
      .toBe(true);
    expect(
      providerServer.modelRequestBodies.some(({ body }) => JSON.stringify(body).includes(dataUrl)),
    ).toBe(true);
    await extension.page
      .getByRole("combobox", { name: "给 Agent 的指令" })
      .fill("TRAJECTORY_IMAGE_ASSET_SECOND");
    await extension.page.getByRole("button", { name: "发送指令" }).click();
    await expect(extension.page.getByText("Image history captured")).toBeVisible();
    await expect
      .poll(async () => (await extension.runStatuses()).every((status) => status === "completed"))
      .toBe(true);
    expect(JSON.stringify(providerServer.modelRequestBodies.at(-1)?.body)).toContain(dataUrl);
    await extension.page.getByRole("button", { name: "工作台" }).click();
    const row = extension.page.locator(".wa-conversation-row").first();
    await row.getByRole("button", { name: /会话操作/ }).click();
    await extension.page.getByRole("menuitem", { name: "导出最新请求" }).click();
    const requestPath = await completedBackgroundDownload(extension, "-llm-request.json");
    const exported = JSON.parse(await readFile(requestPath, "utf8"));
    expect(exported.body).toEqual(providerServer.modelRequestBodies.at(-1)?.body);
    expect(JSON.stringify(exported.body)).toContain(dataUrl);
    await extension.page.getByRole("button", { name: "导出本会话轨迹" }).click();
    const zipPath = await completedBackgroundDownload(extension, "-trajectory.zip");
    const files = readZip(new Uint8Array(await readFile(zipPath))),
      assets = [...files].filter(([path]) => path.includes("/assets/"));
    expect(assets).toHaveLength(1);
    expect(Buffer.from(assets[0]?.[1] ?? [])).toEqual(bytes);
    expect(assets[0]?.[0]).toContain(createHash("sha256").update(bytes).digest("hex"));
    const session = new TextDecoder().decode(
      [...files].find(([name]) => name.endsWith("/session.jsonl"))?.[1],
    );
    const inputs = new TextDecoder().decode(
      [...files].find(([name]) => name.endsWith("/inputs.jsonl"))?.[1],
    );
    expect(session).not.toContain(dataUrl);
    expect(inputs.match(/assets\/[a-f0-9]+\.png/gu)?.length).toBeGreaterThanOrEqual(2);
  } finally {
    delete providerServer.agentResponder;
  }
});

test("captures a failed main request and its terminal reflection before closing the trace", async ({
  extension,
  providerServer,
}) => {
  const requestOffset = providerServer.modelRequestBodies.length;
  const initial = await extension.rpc<{ agent: Record<string, unknown> }>("settings.get", {});
  await extension.rpc("settings.agent.save", {
    settings: { ...initial.agent, trajectoryEnabled: true, reasoningBankEnabled: true },
  });
  providerServer.agentResponder = ({ prompt, messages }) => {
    if (prompt === "TRAJECTORY_FAILURE")
      return { error: "fixture permanent tool schema rejection" };
    if (
      typeof messages[0]?.content === "string" &&
      messages[0].content.startsWith("你是浏览器 Agent 的失败经验蒸馏器")
    )
      return { content: '{"scope":"site","skip":true}' };
    return undefined;
  };
  try {
    await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
    await extension.page
      .getByRole("combobox", { name: "给 Agent 的指令" })
      .fill("TRAJECTORY_FAILURE");
    await extension.page.getByRole("button", { name: "发送指令" }).click();
    await expect.poll(() => extension.runStatuses()).toContain("failed");
    await expect.poll(() => providerServer.modelRequestBodies.length - requestOffset).toBe(2);
    const options = await extension.openExtensionPage("options.html");
    try {
      await expect
        .poll(() => trajectoryState(options))
        .toMatchObject({
          traces: [expect.objectContaining({ status: "complete", complete: true })],
        });
    } finally {
      await options.close();
    }
    await extension.page.getByRole("button", { name: "工作台" }).click();
    const row = extension.page.locator(".wa-conversation-row").first();
    await row.getByRole("button", { name: /会话操作/ }).click();
    await extension.page.getByRole("menuitem", { name: "导出最新请求" }).click();
    const requestPath = await completedBackgroundDownload(extension, "-llm-request.json");
    expect(JSON.parse(await readFile(requestPath, "utf8")).body).toEqual(
      providerServer.modelRequestBodies.at(-1)?.body,
    );
    await extension.page.getByRole("button", { name: "导出本会话轨迹" }).click();
    const zipPath = await completedBackgroundDownload(extension, "-trajectory.zip");
    const files = readZip(new Uint8Array(await readFile(zipPath)));
    const session = new TextDecoder().decode(
      [...files].find(([name]) => name.endsWith("/session.jsonl"))?.[1],
    );
    const rows = session
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    const definitions = new Map<string, InputDefinition>(
      new TextDecoder()
        .decode([...files].find(([name]) => name.endsWith("/inputs.jsonl"))?.[1])
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((line) => {
          const definition = JSON.parse(line);
          return [definition.id, definition];
        }),
    );
    const restored = await Promise.all(
      rows
        .filter((row) => row.type === "request")
        .map((row) => expandRequestBody(row, (id) => definitions.get(id))),
    );
    expect(restored).toEqual(
      providerServer.modelRequestBodies.slice(requestOffset).map(({ body }) => body),
    );
    expect(rows.at(-1)).toMatchObject({ complete: true, taskOutcome: "not_evaluated" });
    expect(rows.find((row) => row.type === "run_end").data.status).toBe("failed");
  } finally {
    delete providerServer.agentResponder;
  }
});

test("persists HTTP response metadata before a held diagnostic body finishes and exports actual byte counters", async ({
  extension,
  providerServer,
}) => {
  await extension.enableUserScripts();
  await extension.enableEnhancedControl();
  const settings = await extension.rpc<{ agent: Record<string, unknown> }>("settings.get", {});
  await extension.rpc("settings.agent.save", {
    settings: { ...settings.agent, trajectoryEnabled: true, llmRequestRecordingEnabled: false },
  });
  const marker = crypto.randomUUID();
  providerServer.agentResponder = ({ prompt, messages }) => {
    if (prompt !== "NETWORK_META_BEFORE_BODY") return undefined;
    if (messages.some(({ role }) => role === "tool"))
      return { content: "Headers complete; body remains held" };
    return {
      name: "run_js",
      args: {
        code: `(async()=>{const response=await fetch('/network-metrics-hold/${marker}',{method:'POST',body:'你😀'});window.metricsOriginalResponse=response;document.body.dataset.metricsHeaders='yes';return {status:response.status};})()`,
      },
    };
  };
  let options: import("@playwright/test").Page | undefined;
  try {
    await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
    await extension.page
      .getByRole("combobox", { name: "给 Agent 的指令" })
      .fill("NETWORK_META_BEFORE_BODY");
    await extension.page.getByRole("button", { name: "发送指令" }).click();
    await extension.page.getByRole("button", { name: "批准并继续" }).click();
    await expect(extension.page.locator("body")).toHaveAttribute("data-metrics-headers", "yes");
    await expect.poll(() => extension.runStatuses()).toContain("completed");
    options = await extension.openExtensionPage("options.html");
    const read = async () => {
      if (!options) throw Error("fixture storage page missing");
      const state = await trajectoryState(options);
      return (
        JSON.parse(state.serialized) as Array<{
          type: string;
          data?: {
            url?: string;
            protocol?: string;
            phase?: string;
            requestBytes?: number;
            responseBytes?: number;
            durationMs?: number;
          };
        }>
      ).filter(
        (event) =>
          event.type === "browser.network" &&
          event.data?.protocol === "http" &&
          event.data?.url?.includes(marker),
      );
    };
    await expect
      .poll(async () => (await read()).map(({ data }) => data?.phase))
      .toEqual(["request", "response"]);
    expect(providerServer.metricsHeld(marker)).toBe(true);
    const rows = await read();
    expect(rows[0]?.data?.requestBytes).toBe(7);
    expect(rows[1]?.data?.responseBytes).toBe(10);
    expect(rows[1]?.data?.durationMs).toBeGreaterThanOrEqual(0);
    expect(providerServer.metricRequests.get(marker)).toEqual({
      count: 1,
      requestBytes: 7,
      responseBytes: 10,
    });
    providerServer.releaseMetrics(marker);
    expect(
      await extension.page.evaluate(
        async () => (await Reflect.get(window, "metricsOriginalResponse").text()) as string,
      ),
    ).toBe("响应😀");
    await options.close();
    options = undefined;
    await extension.page.getByRole("button", { name: "工作台" }).click();
    await extension.page.getByRole("button", { name: "导出本会话轨迹" }).click();
    const path = await completedBackgroundDownload(extension, "-trajectory.zip"),
      files = readZip(new Uint8Array(await readFile(path)));
    const network = new TextDecoder().decode(
      [...files].find(([name]) => name.endsWith("/network.jsonl"))?.[1],
    );
    const exported = network
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line))
      .filter((event) => event.data?.url?.includes(marker));
    expect(
      exported.filter((event) => event.data.protocol === "http").map((event) => event.data.phase),
    ).toEqual(["request", "response"]);
    expect(
      exported.filter((event) => event.data.protocol === "fetch").map((event) => event.data.phase),
    ).toEqual(["request", "response"]);
    // Two explicitly distinct observation sources describe one server request.
    expect(providerServer.metricRequests.get(marker)?.count).toBe(1);
    expect(JSON.stringify(exported)).not.toContain("你😀");
    expect(JSON.stringify(exported)).not.toContain("响应😀");
  } finally {
    await options?.close();
    if (providerServer.metricsHeld(marker)) providerServer.releaseMetrics(marker);
    delete providerServer.agentResponder;
  }
});

test("keeps a real WebSocket activity bound to the first running tool while a second conversation sends on it", async ({
  extension,
  providerServer,
}) => {
  await extension.enableUserScripts();
  await extension.enableEnhancedControl();
  const settings = await extension.rpc<{ agent: Record<string, unknown> }>("settings.get", {});
  await extension.rpc("settings.agent.save", {
    settings: { ...settings.agent, trajectoryEnabled: true, llmRequestRecordingEnabled: false },
  });
  const marker = crypto.randomUUID();
  providerServer.agentResponder = ({ prompt, messages }) => {
    if (prompt !== "STREAM_OWNER_OPEN" && prompt !== "STREAM_OWNER_SEND") return undefined;
    if (messages.some(({ role }) => role === "tool")) return { content: "Stream owner finished" };
    const code =
      prompt === "STREAM_OWNER_OPEN"
        ? `(async()=>{const socket=new WebSocket(location.origin.replace('http','ws')+'/network-socket?marker=${marker}');window.ownerFixtureSocket=socket;await new Promise((resolve,reject)=>{socket.addEventListener('open',resolve,{once:true});socket.addEventListener('error',reject,{once:true});});document.body.dataset.ownerSocketReady='yes';await new Promise(resolve=>{const button=document.createElement('button');button.textContent='Finish first owner';button.onclick=resolve;document.body.append(button);});await new Promise(resolve=>{socket.addEventListener('close',resolve,{once:true});socket.close();});return {done:true};})()`
        : `(async()=>{const socket=window.ownerFixtureSocket;const incoming=new Promise(resolve=>socket.addEventListener('message',resolve,{once:true}));socket.send('owner-fixture-message');await incoming;document.body.dataset.secondOwnerReady='yes';await new Promise(resolve=>{const button=document.createElement('button');button.textContent='Finish second owner';button.onclick=resolve;document.body.append(button);});return {done:true};})()`;
    return { name: "run_js", args: { code } };
  };
  let options: import("@playwright/test").Page | undefined;
  try {
    await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
    await extension.page
      .getByRole("combobox", { name: "给 Agent 的指令" })
      .fill("STREAM_OWNER_OPEN");
    await extension.page.getByRole("button", { name: "发送指令" }).click();
    await extension.page.getByRole("button", { name: "批准并继续" }).click();
    await expect(extension.page.locator("body")).toHaveAttribute("data-owner-socket-ready", "yes");
    await extension.page.getByRole("button", { name: "新建会话" }).click();
    await extension.page
      .getByRole("combobox", { name: "给 Agent 的指令" })
      .fill("STREAM_OWNER_SEND");
    await extension.page.getByRole("button", { name: "发送指令" }).click();
    await extension.page.getByRole("button", { name: "批准并继续" }).click();
    await expect(extension.page.locator("body")).toHaveAttribute("data-second-owner-ready", "yes");
    await expect.poll(() => extension.runStatuses()).toEqual(["waiting_tool", "waiting_tool"]);
    options = await extension.openExtensionPage("options.html");
    const read = async () => {
      if (!options) throw Error("fixture storage page missing");
      const state = await trajectoryState(options);
      return (
        JSON.parse(state.serialized) as Array<{
          type: string;
          runId: string;
          data?: {
            url?: string;
            protocol?: string;
            phase?: string;
            networkId?: string;
            callId?: string;
            incoming?: number;
            outgoing?: number;
          };
        }>
      ).filter(
        (event) =>
          event.type === "browser.network" &&
          event.data?.protocol === "ws" &&
          event.data?.url?.includes(marker),
      );
    };
    await expect
      .poll(async () => (await read()).some((event) => event.data?.phase === "activity"))
      .toBe(true);
    const rows = await read(),
      open = rows.find((event) => event.data?.phase === "open"),
      activity = rows.find((event) => event.data?.phase === "activity");
    expect(open?.runId).toBeTruthy();
    expect(activity?.runId).toBe(open?.runId);
    expect(activity?.data?.callId).toBe(open?.data?.callId);
    expect(activity?.data).toMatchObject({
      networkId: open?.data?.networkId,
      incoming: 1,
      outgoing: 1,
    });
    expect(JSON.stringify(activity)).not.toContain("owner-fixture-message");
    await extension.page.getByRole("button", { name: "Finish second owner" }).click();
    await extension.page.getByRole("button", { name: "Finish first owner" }).click();
    await expect.poll(() => extension.runStatuses()).toEqual(["completed", "completed"]);
    await expect
      .poll(async () => (await read()).some((event) => event.data?.phase === "close"))
      .toBe(true);
    expect((await read()).find((event) => event.data?.phase === "close")?.runId).toBe(open?.runId);
  } finally {
    await options?.close();
    await extension.page
      .evaluate(() => {
        Reflect.get(window, "ownerFixtureSocket")?.close();
        document.querySelectorAll("button").forEach((button) => {
          if (button.textContent?.startsWith("Finish ")) button.click();
        });
      })
      .catch(() => undefined);
    delete providerServer.agentResponder;
  }
});

test("keeps a real reconnecting EventSource owned by its original run through an error and explicit close", async ({
  extension,
  providerServer,
}) => {
  await extension.enableUserScripts();
  await extension.enableEnhancedControl();
  const settings = await extension.rpc<{ agent: Record<string, unknown> }>("settings.get", {});
  await extension.rpc("settings.agent.save", {
    settings: { ...settings.agent, trajectoryEnabled: true, llmRequestRecordingEnabled: false },
  });
  const marker = crypto.randomUUID();
  providerServer.agentResponder = ({ prompt, messages }) => {
    if (prompt !== "SSE_OWNER_OPEN" && prompt !== "SSE_OWNER_SEND") return undefined;
    if (messages.some(({ role }) => role === "tool")) return { content: "Stream owner finished" };
    const code =
      prompt === "SSE_OWNER_OPEN"
        ? `(async()=>{const events=new EventSource('/network-reconnect/${marker}');window.ownerFixtureEvents=events;events.addEventListener('message',event=>{if(event.data==='stage-one')document.body.dataset.ownerSocketReady='yes';if(event.data==='stage-two')document.body.dataset.secondOwnerReady='yes';});await new Promise(resolve=>{const button=document.createElement('button');button.textContent='Finish first owner';button.onclick=resolve;document.body.append(button);});events.close();return {done:true};})()`
        : `(async()=>{await fetch('/network-reconnect-release/${marker}');while(document.body.dataset.secondOwnerReady!=='yes')await new Promise(resolve=>setTimeout(resolve,10));await new Promise(resolve=>{const button=document.createElement('button');button.textContent='Finish second owner';button.onclick=resolve;document.body.append(button);});return {done:true};})()`;
    return { name: "run_js", args: { code } };
  };
  let options: import("@playwright/test").Page | undefined;
  try {
    await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
    await extension.page.getByRole("combobox", { name: "给 Agent 的指令" }).fill("SSE_OWNER_OPEN");
    await extension.page.getByRole("button", { name: "发送指令" }).click();
    await extension.page.getByRole("button", { name: "批准并继续" }).click();
    await expect(extension.page.locator("body")).toHaveAttribute("data-owner-socket-ready", "yes");
    await expect.poll(() => providerServer.reconnectRequests.get(marker)).toBe(2);
    await extension.page.getByRole("button", { name: "新建会话" }).click();
    await extension.page.getByRole("combobox", { name: "给 Agent 的指令" }).fill("SSE_OWNER_SEND");
    await extension.page.getByRole("button", { name: "发送指令" }).click();
    await extension.page.getByRole("button", { name: "批准并继续" }).click();
    await expect(extension.page.locator("body")).toHaveAttribute("data-second-owner-ready", "yes");
    await expect.poll(() => extension.runStatuses()).toEqual(["waiting_tool", "waiting_tool"]);
    options = await extension.openExtensionPage("options.html");
    const read = async () => {
      if (!options) throw Error("fixture storage page missing");
      const state = await trajectoryState(options);
      return (
        JSON.parse(state.serialized) as Array<{
          type: string;
          runId: string;
          data?: {
            url?: string;
            protocol?: string;
            phase?: string;
            networkId?: string;
            callId?: string;
            incoming?: number;
            outgoing?: number;
          };
        }>
      ).filter(
        (event) =>
          event.type === "browser.network" &&
          event.data?.protocol === "sse" &&
          event.data?.url?.includes(marker),
      );
    };
    await expect
      .poll(async () => (await read()).filter((event) => event.data?.phase === "activity").length)
      .toBeGreaterThanOrEqual(2);
    const rows = await read(),
      open = rows.find((event) => event.data?.phase === "open"),
      activity = rows.find((event) => event.data?.phase === "activity");
    expect(open?.runId).toBeTruthy();
    expect(activity?.runId).toBe(open?.runId);
    expect(activity?.data?.callId).toBe(open?.data?.callId);
    expect(activity?.data).toMatchObject({
      networkId: open?.data?.networkId,
      incoming: expect.any(Number),
      outgoing: 0,
    });
    expect(JSON.stringify(rows)).not.toMatch(/stage-one|stage-two/);
    expect(
      rows
        .filter((event) => event.data?.phase === "activity" || event.data?.phase === "error")
        .every((event) => event.runId === open?.runId),
    ).toBe(true);
    await extension.page.getByRole("button", { name: "Finish second owner" }).click();
    await extension.page.getByRole("button", { name: "Finish first owner" }).click();
    await expect.poll(() => extension.runStatuses()).toEqual(["completed", "completed"]);
    await expect
      .poll(async () => (await read()).some((event) => event.data?.phase === "close"))
      .toBe(true);
    expect((await read()).find((event) => event.data?.phase === "close")?.runId).toBe(open?.runId);
  } finally {
    await options?.close();
    await extension.page
      .evaluate(() => {
        Reflect.get(window, "ownerFixtureEvents")?.close();
        document.querySelectorAll("button").forEach((button) => {
          if (button.textContent?.startsWith("Finish ")) button.click();
        });
      })
      .catch(() => undefined);
    delete providerServer.agentResponder;
  }
});
