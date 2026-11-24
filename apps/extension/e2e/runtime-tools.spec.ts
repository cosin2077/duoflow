import { PRODUCT_NAME } from "@web-assist/brand";
import { expect, test } from "./fixtures/extension";
import { registerPageSiteToolsWithApproval } from "./fixtures/page-site-tools";
import { regionAcceptanceBackend, reserveRegionAcceptanceRunner } from "./fixtures/region-runner";

test.beforeEach(async ({ extension }) => {
  const check = await reserveRegionAcceptanceRunner(extension, regionAcceptanceBackend());
  await check();
});

test("clicks a visual target by viewport coordinates and verifies the page effect", async ({
  extension,
  providerServer,
}) => {
  await extension.configureProvider(providerServer.primaryUrl);
  await extension.page.goto(`${providerServer.primaryUrl}/coordinate`);
  await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
  await extension.page.getByRole("combobox", { name: "给 Agent 的指令" }).fill("CLICK_AT");
  await extension.page.getByRole("button", { name: "发送指令" }).click();
  await expect(extension.page.locator("body")).toHaveAttribute(
    "data-coordinate-click",
    "350,250,false",
  );
  await expect(extension.page.getByText("坐标点击已完成")).toBeVisible();
  await expect
    .poll(() => extension.toolCalls("click_at"))
    .toContainEqual(
      expect.objectContaining({
        status: "committed",
        observation: expect.stringContaining('"hit":"button#coordinate-target"'),
      }),
    );
  await expect
    .poll(() => extension.toolCalls("click_at"))
    .toContainEqual(
      expect.objectContaining({
        status: "committed",
        observation: expect.stringContaining('"verified":"trusted-input-submitted"'),
      }),
    );
});

test("executes an explicitly approved page-provided runtime tool", async ({
  extension,
  providerServer,
}) => {
  await extension.enableUserScripts();
  await extension.enableEnhancedControl();
  await extension.configureProvider(providerServer.primaryUrl);
  await extension.page.goto(`${providerServer.primaryUrl}/basic`);
  await expect
    .poll(() =>
      extension.page.evaluate(() =>
        Boolean((window as Window & { webAssistBridge?: { version: string } }).webAssistBridge),
      ),
    )
    .toBe(true);
  await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
  await registerPageSiteToolsWithApproval(extension.page, {
    context: { marker: "page-bridge" },
    tools: [
      {
        name: "site_runtime_marker",
        description: "写入页面运行时标记",
        runtime: "page",
        connectOrigins: [],
        manifest: {
          dom: "write",
          connectOrigins: [],
          storage: "none",
          surfaces: ["agent"],
          timeoutMs: 10_000,
        },
        parameters: {
          type: "object",
          properties: { value: { type: "string" } },
          required: ["value"],
          additionalProperties: false,
        },
        implementation:
          "async (args, context) => { document.body.dataset.pageRuntimeTool = context.marker + ':' + args.value; return document.body.dataset.pageRuntimeTool; }",
      },
    ],
  });

  await extension.page.getByRole("combobox", { name: "给 Agent 的指令" }).fill("PAGE_RUNTIME_TOOL");
  await extension.page.getByRole("button", { name: "发送指令" }).click();
  await expect.poll(() => extension.runStatuses()).toContain("paused");
  const runs = await extension.rpc<Array<{ target?: { chromeDocumentId?: string } }>>(
    "run.list",
    {},
  );
  expect(runs.at(-1)?.target?.chromeDocumentId).toMatch(/^[0-9A-F-]+$/iu);

  const sidepanel = await extension.openExtensionPage("sidepanel.html");
  try {
    await sidepanel.getByRole("button", { name: "更多对话操作", exact: true }).click();
    await sidepanel.getByRole("menuitem", { name: "任务", exact: true }).click();
    await sidepanel.getByRole("button", { name: "批准并继续" }).click();
    await expect
      .poll(() => extension.toolCalls("site_runtime_marker"))
      .toContainEqual(
        expect.objectContaining({
          status: "committed",
          observation: expect.stringContaining("page-bridge:registered"),
        }),
      );
  } finally {
    await sidepanel.close();
  }

  await expect(extension.page.locator("body")).toHaveAttribute(
    "data-page-runtime-tool",
    "page-bridge:registered",
  );
  await expect(extension.page.getByText("页面动态工具已完成")).toBeVisible();
});

test("restores an approved persistent site tool in a new document on the same origin", async ({
  extension,
  providerServer,
}) => {
  await extension.enableUserScripts();
  await extension.enableEnhancedControl();
  await extension.configureProvider(providerServer.primaryUrl);
  await extension.page.goto(`${providerServer.primaryUrl}/basic`);
  await expect
    .poll(() =>
      extension.page.evaluate(() =>
        Boolean((window as Window & { webAssistBridge?: { version: string } }).webAssistBridge),
      ),
    )
    .toBe(true);
  await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();

  await registerPageSiteToolsWithApproval(extension.page, {
    persist: true,
    context: { marker: "persisted" },
    tools: [
      {
        name: "site_runtime_marker",
        description: "跨文档写入页面运行时标记",
        runtime: "page",
        connectOrigins: [],
        manifest: {
          dom: "write",
          connectOrigins: [],
          storage: "none",
          surfaces: ["agent"],
          timeoutMs: 10_000,
        },
        parameters: {
          type: "object",
          properties: { value: { type: "string" } },
          required: ["value"],
          additionalProperties: false,
        },
        implementation:
          "async (args, context) => { document.body.dataset.pageRuntimeTool = context.marker + ':' + args.value; return document.body.dataset.pageRuntimeTool; }",
      },
    ],
  });

  await extension.page.reload();
  await expect
    .poll(() =>
      extension.page.evaluate(() =>
        Boolean((window as Window & { webAssistBridge?: { version: string } }).webAssistBridge),
      ),
    )
    .toBe(true);
  await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
  await extension.page.getByRole("combobox", { name: "给 Agent 的指令" }).fill("PAGE_RUNTIME_TOOL");
  await extension.page.getByRole("button", { name: "发送指令" }).click();
  await expect.poll(() => extension.runStatuses()).toContain("paused");

  const sidepanel = await extension.openExtensionPage("sidepanel.html");
  try {
    await sidepanel.getByRole("button", { name: "更多对话操作", exact: true }).click();
    await sidepanel.getByRole("menuitem", { name: "任务", exact: true }).click();
    await sidepanel.getByRole("button", { name: "批准并继续" }).click();
  } finally {
    await sidepanel.close();
  }

  await expect
    .poll(() => extension.toolCalls("site_runtime_marker"))
    .toContainEqual(
      expect.objectContaining({
        status: "committed",
        observation: expect.stringContaining('"persisted:registered"'),
      }),
    );
  await expect(extension.page.locator("body")).toHaveAttribute(
    "data-page-runtime-tool",
    "persisted:registered",
  );
  await expect(extension.page.getByText("页面动态工具已完成")).toBeVisible();
});

test("executes an approved privileged custom tool through the background origin broker", async ({
  extension,
  providerServer,
}) => {
  await extension.enableUserScripts();
  await extension.enableEnhancedControl();
  await extension.configureProvider(providerServer.primaryUrl);
  const snapshot = await extension.rpc<{ extensions: Record<string, unknown> }>("settings.get", {});
  await extension.rpc("settings.extensions.save", {
    settings: {
      ...snapshot.extensions,
      globalToolsRaw: JSON.stringify([
        {
          name: "fetch_fixture",
          description: "读取已批准的 E2E 数据源",
          parameters: {
            type: "object",
            properties: { url: { type: "string" } },
            required: ["url"],
            additionalProperties: false,
          },
          implementation:
            "async (args, wa) => { const response = await wa.fetch(args.url, { headers: { 'x-web-assist-tool': 'approved' } }); return { status: response.status, data: await response.json() }; }",
          runtime: "privileged",
          connectOrigins: [providerServer.secondaryUrl],
        },
      ]),
    },
  });

  await extension.page.goto(`${providerServer.primaryUrl}/basic`);
  await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
  await extension.page
    .getByRole("combobox", { name: "给 Agent 的指令" })
    .fill("PRIVILEGED_CUSTOM_FETCH");
  await extension.page.getByRole("button", { name: "发送指令" }).click();
  await expect.poll(() => extension.runStatuses()).toContain("paused");

  const privilegedRuns = await extension.rpc<Array<{ target?: { chromeDocumentId?: string } }>>(
    "run.list",
    {},
  );
  expect(privilegedRuns.at(-1)?.target?.chromeDocumentId).toMatch(/^[0-9A-F-]+$/iu);

  const sidepanel = await extension.openExtensionPage("sidepanel.html");
  try {
    await sidepanel.getByRole("button", { name: "更多对话操作", exact: true }).click();
    await sidepanel.getByRole("menuitem", { name: "任务", exact: true }).click();
    await sidepanel.getByRole("button", { name: "批准并继续" }).click();
  } finally {
    await sidepanel.close();
  }

  await expect
    .poll(() => extension.toolCalls("fetch_fixture"))
    .toEqual([
      expect.objectContaining({
        status: "committed",
        observation: expect.stringContaining('"fixture":"privileged-network"'),
      }),
    ]);
  await expect.poll(() => providerServer.customToolFetchRequests).toEqual([{ marker: "approved" }]);
  await expect(extension.page.getByText("特权自定义工具已完成")).toBeVisible();
});

test("cancels a page custom-tool fetch and recovers on the next invocation", async ({
  extension,
  providerServer,
}) => {
  await extension.enableUserScripts();
  await extension.enableEnhancedControl();
  await extension.configureProvider(providerServer.primaryUrl);
  const snapshot = await extension.rpc<{ extensions: Record<string, unknown> }>("settings.get", {});
  await extension.rpc("settings.extensions.save", {
    settings: {
      ...snapshot.extensions,
      globalToolsRaw: JSON.stringify([
        {
          name: "page_gm_fetch",
          description: "读取页面授权的数据源",
          parameters: {
            type: "object",
            properties: { url: { type: "string" } },
            required: ["url"],
            additionalProperties: false,
          },
          implementation:
            "async (args) => { const response = await runtime.gmFetch(args.url); return await response.json(); }",
          runtime: "page",
          connectOrigins: [new URL(providerServer.primaryUrl).origin],
        },
      ]),
    },
  });
  providerServer.agentResponder = ({ prompt }) => {
    if (prompt === "PAGE_GM_FETCH_CANCEL") {
      return {
        name: "page_gm_fetch",
        args: { url: `${providerServer.primaryUrl}/page-tool-slow` },
      };
    }
    if (prompt === "PAGE_GM_FETCH_RECOVER") {
      return providerServer.requestCount(prompt) > 1
        ? { content: "页面工具取消后可以恢复" }
        : {
            name: "page_gm_fetch",
            args: { url: `${providerServer.primaryUrl}/page-tool-fast` },
          };
    }
    return undefined;
  };

  try {
    await extension.page.goto(`${providerServer.primaryUrl}/basic`);
    await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
    await extension.page
      .getByRole("combobox", { name: "给 Agent 的指令" })
      .fill("PAGE_GM_FETCH_CANCEL");
    await extension.page.getByRole("button", { name: "发送指令" }).click();
    await expect.poll(() => extension.runStatuses()).toContain("paused");
    await extension.page.getByRole("button", { name: "批准并继续" }).click();
    await expect.poll(() => providerServer.pageToolSlowFetchRequests).toBe(1);

    await extension.page.getByRole("button", { name: "停止任务" }).click();
    await extension.page
      .getByRole("alertdialog", { name: "停止当前任务？" })
      .getByRole("button", { name: "确认停止" })
      .click();
    await expect.poll(() => extension.runStatuses()).toContain("aborted");
    await expect.poll(() => providerServer.pageToolSlowFetchAborts).toBe(1);

    await extension.page
      .getByRole("combobox", { name: "给 Agent 的指令" })
      .fill("PAGE_GM_FETCH_RECOVER");
    await extension.page.getByRole("button", { name: "发送指令" }).click();
    await expect.poll(() => extension.runStatuses()).toContain("paused");
    await extension.page.getByRole("button", { name: "批准并继续" }).click();
    await expect
      .poll(() => extension.toolCalls("page_gm_fetch"))
      .toContainEqual(
        expect.objectContaining({
          status: "committed",
          observation: expect.stringContaining('"source":"page-tool-fast"'),
        }),
      );
    await expect(extension.page.getByText("页面工具取消后可以恢复")).toBeVisible();
  } finally {
    delete providerServer.agentResponder;
  }
});
