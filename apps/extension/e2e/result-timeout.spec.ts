import { PRODUCT_NAME } from "@web-assist/brand";
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { type ExtensionHarness, expect, test } from "./fixtures/extension";
import { nativeArtifactDownload } from "./fixtures/native-download";

const execFileAsync = promisify(execFile);
const guardScript = process.env.WA_E2E_SESSION_GUARD ?? "";
const resource = "wa-region-acceptance-isolated-runner";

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
    "--backend",
    "playwright-live-wxt-dev",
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

function containsInlineImage(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(containsInlineImage);
  if (!value || typeof value !== "object") return false;
  const part = value as Record<string, unknown>;
  if (part.type === "image") return true;
  if (part.type === "image_url") {
    const image = part.image_url;
    return (
      typeof image === "object" &&
      image !== null &&
      "url" in image &&
      typeof image.url === "string" &&
      image.url.startsWith("data:image/")
    );
  }
  return Object.values(part).some(containsInlineImage);
}

function toolContents(body: unknown): string[] {
  if (!body || typeof body !== "object" || !("messages" in body) || !Array.isArray(body.messages))
    return [];
  return body.messages.flatMap((message) => {
    if (!message || typeof message !== "object") return [];
    const record = message as Record<string, unknown>;
    return record.role === "tool" && typeof record.content === "string" ? [record.content] : [];
  });
}

test.afterEach(async ({ providerServer }) => {
  delete providerServer.agentResponder;
});

test("persists screenshots and bounded file results through real model rounds", async ({
  extension,
  providerServer,
}) => {
  let check = await reserve(extension);
  await check();
  await extension.configureProvider(providerServer.primaryUrl);
  check = await reserve(extension);

  await check();
  await extension.page.goto(`${providerServer.primaryUrl}/wide`);
  await check();
  await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
  await check();
  await extension.page.getByRole("combobox", { name: "给 Agent 的指令" }).fill("CDP_SCREENSHOT");
  await check();
  await extension.page.getByRole("button", { name: "发送指令" }).click();

  await expect(extension.page.getByText("全页截图已保存", { exact: true })).toBeVisible();
  await expect.poll(() => extension.runStatuses()).toContain("completed");
  await expect
    .poll(() => extension.toolCalls("take_screenshot"))
    .toContainEqual(
      expect.objectContaining({ status: "committed", artifactIds: [expect.any(String)] }),
    );
  const screenshotMessage = (await extension.messages()).find(
    (message) => message.role === "tool" && message.toolResult?.name === "take_screenshot",
  );
  expect(screenshotMessage?.modelArtifactIds).toHaveLength(1);
  const requestSummary = providerServer.modelRequestBodies.map(({ path, body }) => {
    const messages =
      typeof body === "object" &&
      body !== null &&
      "messages" in body &&
      Array.isArray(body.messages)
        ? body.messages
        : [];
    return {
      path,
      messages: messages.map((message) => {
        if (!message || typeof message !== "object") return { type: typeof message };
        const content = "content" in message ? message.content : undefined;
        return {
          role: "role" in message ? message.role : undefined,
          contentType: Array.isArray(content) ? "parts" : typeof content,
          partTypes:
            Array.isArray(content) && content.every((part) => part && typeof part === "object")
              ? content.map((part) => ("type" in part ? part.type : "unknown"))
              : [],
        };
      }),
    };
  });
  expect(
    providerServer.modelRequestBodies.some(({ body }) => containsInlineImage(body)),
    JSON.stringify(requestSummary),
  ).toBe(true);

  await check();
  await extension.page.reload();
  await expect(extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` })).toBeVisible();
  await check();
  await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
  const previewButton = extension.page.getByRole("button", { name: /预览附件 1/u });
  await expect(previewButton).toBeVisible();
  await check();
  await previewButton.click();
  const preview = extension.page.getByRole("dialog", { name: "预览 full-page-hd.png" });
  await expect(preview).toBeVisible();
  const image = preview.locator("img");
  await expect
    .poll(() => image.evaluate((element) => (element as HTMLImageElement).naturalWidth))
    .toBeGreaterThan(0);
  await extension.page.screenshot({
    path: resolve(
      process.cwd(),
      "../../docs/validation/region-acceptance-result-timeout-dev-20261106.png",
    ),
  });

  const screenshots = (await extension.artifacts()).filter(
    ({ name }) => name === "full-page-hd.png",
  );
  expect(screenshots).toHaveLength(1);
  const screenshot = screenshots[0];
  if (!screenshot) throw new Error("Full-page screenshot artifact missing");
  const storedScreenshot = await extension.rpc<{ artifact: { size: number }; base64: string }>(
    "artifact.get",
    { id: screenshot.id },
  );
  await check();
  const { bytes } = await nativeArtifactDownload(extension, "full-page-hd.png", () =>
    preview.getByRole("button", { name: "下载 full-page-hd.png" }).click(),
  );
  expect(bytes.byteLength).toBe(storedScreenshot.artifact.size);
  expect(bytes).toEqual(Buffer.from(storedScreenshot.base64, "base64"));
  expect([...bytes.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
  await check();
  await preview.getByRole("button", { name: "关闭产物预览" }).click();

  const fileContent = `FILE_RESULT_BODY_START${"x".repeat(6_000)}FILE_RESULT_BODY_END`;
  const downloadContent = `CHROME_DOWNLOAD_CONTENT_${crypto.randomUUID()}`;
  const interruptedDownloadContent = `INTERRUPT_AFTER_ACCEPTANCE_${"x".repeat(4_096)}`;
  let fileRef: string | undefined;
  providerServer.agentResponder = ({ prompt }) => {
    if (prompt === "CREATE_FILE_RESULT_E2E") {
      if (providerServer.requestCount(prompt) === 1)
        return {
          name: "create_file",
          args: { filename: "bounded-output.txt", content: fileContent },
        };
      return { content: "文件已交付" };
    }
    if (prompt === "READ_FILE_AFTER_RELOAD") {
      if (!fileRef) throw new Error("The created file reference is missing");
      if (providerServer.requestCount(prompt) === 1)
        return {
          name: "file_system",
          args: { action: "read", fileRef, maxChars: 200 },
        };
      return { content: "文件重载后读取完成" };
    }
    if (prompt === "DOWNLOAD_FILE_ACCEPTED") {
      if (providerServer.requestCount(prompt) === 1)
        return {
          name: "download_file",
          args: {
            url: "https://8.8.8.8/fixture.txt",
            filename: "chrome-accepted.txt",
          },
        };
      return { content: "下载请求已提交给 Chrome" };
    }
    if (prompt === "DOWNLOAD_FILE_HTTP_FAILURE") {
      if (providerServer.requestCount(prompt) === 1)
        return {
          name: "download_file",
          args: { url: "https://8.8.8.8/failed.txt", filename: "chrome-failed.txt" },
        };
      return { content: "下载失败已记录" };
    }
    if (prompt === "DOWNLOAD_FILE_INTERRUPTED_AFTER_ACCEPTANCE") {
      if (providerServer.requestCount(prompt) === 1)
        return {
          name: "download_file",
          args: {
            url: "https://8.8.8.8/interrupted.txt",
            filename: "chrome-interrupted.txt",
          },
        };
      return { content: "下载终态由 Chrome 下载管理器维护" };
    }
    return undefined;
  };

  await check();
  await extension.page
    .getByRole("combobox", { name: "给 Agent 的指令" })
    .fill("CREATE_FILE_RESULT_E2E");
  await check();
  await extension.page.getByRole("button", { name: "发送指令" }).click();
  await expect(extension.page.getByRole("heading", { name: "Agent 请求权限" })).toBeVisible();
  await check();
  await extension.page.getByRole("button", { name: "批准并继续" }).click();
  await expect(extension.page.getByText("文件已交付", { exact: true })).toBeVisible();
  const createCall = (await extension.toolCalls("create_file")).find(
    ({ status }) => status === "committed",
  );
  if (!createCall?.observation) throw new Error("The create_file result is missing");
  const fileResult = JSON.parse(createCall.observation) as { fileRef?: unknown };
  if (typeof fileResult.fileRef !== "string") throw new Error("The fileRef was not returned");
  fileRef = fileResult.fileRef;

  const projectedFileResult = providerServer.modelRequestBodies
    .flatMap(({ body }) => toolContents(body))
    .filter((content) => content.includes(fileRef))
    .map((content) => {
      const envelope = JSON.parse(content) as { payload?: unknown };
      return typeof envelope.payload === "string" ? JSON.parse(envelope.payload) : undefined;
    })
    .find((value) => value && typeof value === "object" && "fileRef" in value);
  expect(projectedFileResult).toMatchObject({
    resultType: "file",
    fileRef,
    previewTruncated: true,
  });
  expect(JSON.stringify(projectedFileResult)).not.toContain(fileContent);

  await check();
  await extension.page.reload();
  await expect(extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` })).toBeVisible();
  await check();
  await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
  await check();
  await extension.page
    .getByRole("combobox", { name: "给 Agent 的指令" })
    .fill("READ_FILE_AFTER_RELOAD");
  await check();
  await extension.page.getByRole("button", { name: "发送指令" }).click();
  await expect
    .poll(() => extension.toolCalls("file_system"))
    .toContainEqual(
      expect.objectContaining({
        status: "committed",
        observation: expect.stringContaining("FILE_RESULT_BODY_START"),
      }),
    );
  await expect(extension.page.getByText("文件重载后读取完成", { exact: true })).toBeVisible();

  let worker = await extension.worker();
  await worker.evaluate(
    ({ downloadContent, interruptedDownloadContent }) => {
      const originalFetch = globalThis.fetch.bind(globalThis);
      globalThis.fetch = async (input, init) => {
        const url =
          typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        if (url === "https://8.8.8.8/fixture.txt")
          return new Response(downloadContent, {
            status: 200,
            headers: {
              "content-type": "text/plain",
              "content-length": String(downloadContent.length),
            },
          });
        if (url === "https://8.8.8.8/failed.txt")
          return new Response("fixture unavailable", {
            status: 503,
            headers: { "content-type": "text/plain" },
          });
        if (url === "https://8.8.8.8/interrupted.txt")
          return new Response(interruptedDownloadContent, {
            status: 200,
            headers: {
              "content-type": "text/plain",
              "content-length": String(interruptedDownloadContent.length),
            },
          });
        return originalFetch(input, init);
      };
    },
    {
      downloadContent,
      interruptedDownloadContent,
    },
  );
  await check();
  await extension.page
    .getByRole("combobox", { name: "给 Agent 的指令" })
    .fill("DOWNLOAD_FILE_ACCEPTED");
  await check();
  await extension.page.getByRole("button", { name: "发送指令" }).click();
  await expect(extension.page.getByRole("heading", { name: "Agent 请求权限" })).toBeVisible();
  await check();
  await extension.page.getByRole("button", { name: "批准并继续" }).click();
  await expect(extension.page.getByText("下载请求已提交给 Chrome", { exact: true })).toBeVisible();
  const downloadObservation = (await extension.toolCalls("download_file")).find(
    ({ status }) => status === "committed",
  )?.observation;
  if (!downloadObservation) throw new Error("The Chrome download receipt is missing");
  const receipt = JSON.parse(downloadObservation) as {
    downloadId?: unknown;
    accepted?: unknown;
    completionUnknown?: unknown;
    status?: unknown;
  };
  expect(receipt).toMatchObject({
    status: "accepted_by_chrome",
    accepted: true,
    completionUnknown: true,
  });
  if (typeof receipt.downloadId !== "number") throw new Error("Chrome download ID is missing");
  const downloadState = () =>
    worker.evaluate(
      async (downloadId) => (await chrome.downloads.search({ id: downloadId }))[0],
      receipt.downloadId as number,
    );
  await expect.poll(async () => (await downloadState())?.state).toBe("complete");
  const downloadedItem = await downloadState();
  if (!downloadedItem) throw new Error("Chrome download item is missing");
  await expect
    .poll(() => readFile(downloadedItem.filename, "utf8").catch(() => undefined))
    .toBe(downloadContent);

  const pauseForAgentReceiptHook = await worker.evaluate((slowDownloadUrl) => {
    // Replace only this fixture download URL and pause it before the Agent gets the Chrome ID.
    const downloads = chrome.downloads;
    const originalDownload = downloads.download.bind(downloads);
    const downloadAndPause = async (options: chrome.downloads.DownloadOptions) => {
      const interrupted = options.filename?.endsWith("chrome-interrupted.txt") === true;
      const downloadId = await originalDownload(
        interrupted ? { ...options, url: slowDownloadUrl } : options,
      );
      if (interrupted) await downloads.pause(downloadId);
      return downloadId;
    };
    Object.defineProperty(downloads, "download", {
      configurable: true,
      value: downloadAndPause,
      writable: true,
    });
    return downloads.download === downloadAndPause;
  }, `${providerServer.primaryUrl}/slow-download`);
  expect(pauseForAgentReceiptHook).toBe(true);
  await check();
  await extension.page
    .getByRole("combobox", { name: "给 Agent 的指令" })
    .fill("DOWNLOAD_FILE_INTERRUPTED_AFTER_ACCEPTANCE");
  await check();
  await extension.page.getByRole("button", { name: "发送指令" }).click();
  await expect(extension.page.getByRole("heading", { name: "Agent 请求权限" })).toBeVisible();
  await check();
  await extension.page.getByRole("button", { name: "批准并继续" }).click();
  await expect(
    extension.page.getByText("下载终态由 Chrome 下载管理器维护", { exact: true }),
  ).toBeVisible();
  const interruptedObservation = (await extension.toolCalls("download_file"))
    .map(({ observation }) => (observation ? JSON.parse(observation) : undefined))
    .find((receipt) => receipt?.filename === "chrome-interrupted.txt") as
    | { accepted?: unknown; completionUnknown?: unknown; downloadId?: unknown; status?: unknown }
    | undefined;
  expect(interruptedObservation).toMatchObject({
    status: "accepted_by_chrome",
    accepted: true,
    completionUnknown: true,
  });
  if (typeof interruptedObservation?.downloadId !== "number")
    throw new Error("The interrupted Chrome download ID is missing");
  await expect
    .poll(() =>
      worker.evaluate(
        async (downloadId) => (await chrome.downloads.search({ id: downloadId }))[0]?.paused,
        interruptedObservation.downloadId as number,
      ),
    )
    .toBe(true);
  await extension.reload();
  worker = await extension.worker();
  await worker.evaluate(() => {
    const originalFetch = globalThis.fetch.bind(globalThis);
    globalThis.fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url === "https://8.8.8.8/failed.txt")
        return new Response("fixture unavailable", {
          status: 503,
          headers: { "content-type": "text/plain" },
        });
      return originalFetch(input, init);
    };
  });
  await expect
    .poll(() =>
      worker.evaluate(async (downloadId) => {
        const item = (await chrome.downloads.search({ id: downloadId }))[0];
        return { paused: item?.paused, state: item?.state };
      }, interruptedObservation.downloadId as number),
    )
    .toEqual({ paused: true, state: "in_progress" });
  await worker.evaluate(
    async (downloadId) => chrome.downloads.cancel(downloadId),
    interruptedObservation.downloadId as number,
  );
  await expect
    .poll(() =>
      worker.evaluate(
        async (downloadId) => (await chrome.downloads.search({ id: downloadId }))[0]?.state,
        interruptedObservation.downloadId as number,
      ),
    )
    .toBe("interrupted");
  const acceptedReceiptAfterInterruption = (await extension.toolCalls("download_file"))
    .map(({ observation }) => (observation ? JSON.parse(observation) : undefined))
    .find((receipt) => receipt?.filename === "chrome-interrupted.txt");
  expect(acceptedReceiptAfterInterruption).toMatchObject({
    status: "accepted_by_chrome",
    completionUnknown: true,
  });
  await expect(extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` })).toBeVisible();
  await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
  await expect(extension.page.getByRole("combobox", { name: "给 Agent 的指令" })).toBeVisible();

  const downloadsBeforeFailure = await worker.evaluate(
    async () => (await chrome.downloads.search({})).length,
  );
  await check();
  await extension.page
    .getByRole("combobox", { name: "给 Agent 的指令" })
    .fill("DOWNLOAD_FILE_HTTP_FAILURE");
  await check();
  await extension.page.getByRole("button", { name: "发送指令" }).click();
  await expect(extension.page.getByRole("heading", { name: "Agent 请求权限" })).toBeVisible();
  await check();
  await extension.page.getByRole("button", { name: "批准并继续" }).click();
  await expect(extension.page.getByText("下载失败已记录", { exact: true })).toBeVisible();
  await expect
    .poll(() => extension.toolCalls("download_file"))
    .toContainEqual(
      expect.objectContaining({
        status: "failed",
        observation: expect.stringContaining("503"),
      }),
    );
  await expect
    .poll(() => worker.evaluate(async () => (await chrome.downloads.search({})).length))
    .toBe(downloadsBeforeFailure);

  await extension.reload();
  const finalWorker = await extension.worker();
  await expect
    .poll(() =>
      finalWorker.evaluate(async (downloadId) => {
        const items = await chrome.downloads.search({ id: downloadId });
        return { count: items.length, state: items[0]?.state };
      }, receipt.downloadId as number),
    )
    .toEqual({ count: 1, state: "complete" });
  expect(providerServer.requestCount("DOWNLOAD_FILE_ACCEPTED")).toBe(2);
  expect(providerServer.requestCount("DOWNLOAD_FILE_INTERRUPTED_AFTER_ACCEPTANCE")).toBe(2);
  expect(providerServer.requestCount("DOWNLOAD_FILE_HTTP_FAILURE")).toBe(2);
});
