import { expect, test } from "./fixtures/extension";

const tool = (description: string, marker: string) => ({
  name: "site_runtime_marker",
  description,
  marker,
  manifest: {
    dom: "write" as const,
    connectOrigins: [] as string[],
    storage: "none" as const,
    surfaces: ["agent" as const],
    timeoutMs: 10_000,
  },
  parameters: {
    type: "object",
    properties: { value: { type: "string" } },
    required: ["value"],
    additionalProperties: false,
  },
});

test("rejects a hot-replaced page tool even after the old definition was approved", async ({
  extension,
  providerServer,
}) => {
  await extension.enableUserScripts();
  await extension.enableEnhancedControl();
  await extension.configureProvider(providerServer.primaryUrl);
  await extension.page.goto(`${providerServer.primaryUrl}/basic`);
  await expect.poll(() => extension.page.evaluate(() => Boolean(window.webAssistAgent))).toBe(true);
  await extension.page.evaluate(
    ({ marker, ...definition }) => {
      const result = window.webAssistAgent?.registerTools({
        tools: [
          {
            ...definition,
            implementation: (args: { value: string }) => {
              document.body.dataset.pageRuntimeTool = `${marker}:${args.value}`;
              return document.body.dataset.pageRuntimeTool;
            },
          },
        ],
      });
      if (!result?.ok) throw new Error(result?.errors.join("; ") ?? "registration failed");
    },
    tool("写入第一版页面标记", "v1"),
  );

  await extension.page.getByRole("button", { name: "打开 Web Assist" }).click();
  await extension.page.getByRole("textbox", { name: "给 Agent 的指令" }).fill("HOT_REPLACE_TOOL");
  await extension.page.getByRole("button", { name: "发送指令" }).click();
  await expect.poll(() => extension.runStatuses()).toContain("paused");

  await extension.page.evaluate(
    ({ marker, ...definition }) => {
      const result = window.webAssistAgent?.registerTools({
        replace: true,
        tools: [
          {
            ...definition,
            implementation: (args: { value: string }) => {
              document.body.dataset.pageRuntimeTool = `${marker}:${args.value}`;
              return document.body.dataset.pageRuntimeTool;
            },
          },
        ],
      });
      if (!result?.ok) throw new Error(result?.errors.join("; ") ?? "replacement failed");
    },
    tool("第二版定义改变了工具身份", "v2"),
  );
  const sidepanel = await extension.openExtensionPage("sidepanel.html");
  try {
    await sidepanel
      .getByRole("navigation", { name: "Web Assist 导航" })
      .getByRole("button", { name: "任务" })
      .click();
    await sidepanel.getByRole("button", { name: "批准并继续" }).click();
  } finally {
    await sidepanel.close();
  }

  await expect
    .poll(() => extension.toolCalls("site_runtime_marker"))
    .toContainEqual(
      expect.objectContaining({
        status: "failed",
        approvalGrantId: expect.stringMatching(/^grant_/u),
        observation: expect.stringContaining("definition changed"),
      }),
    );
  await expect(extension.page.locator("body")).not.toHaveAttribute("data-page-runtime-tool", /.+/u);
});
