import { expect, test } from "./fixtures/extension";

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
        Boolean((window as Window & { webAssistAgent?: { version: number } }).webAssistAgent),
      ),
    )
    .toBe(true);
  await extension.page.evaluate(() => {
    const target = window as Window & {
      webAssistAgent?: {
        registerTools(input: unknown): { ok: boolean };
      };
    };
    const result = target.webAssistAgent?.registerTools({
      context: { marker: "page-closure" },
      tools: [
        {
          name: "site_runtime_marker",
          description: "写入页面运行时标记",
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
          implementation: (args: { value: string }, context: { marker: string }) => {
            document.body.dataset.pageRuntimeTool = `${context.marker}:${args.value}`;
            return document.body.dataset.pageRuntimeTool;
          },
        },
      ],
    });
    if (!result?.ok) throw new Error("Page runtime tool registration failed");
  });

  await extension.page.getByRole("button", { name: "打开 Web Assist" }).click();
  await extension.page.getByRole("textbox", { name: "给 Agent 的指令" }).fill("PAGE_RUNTIME_TOOL");
  await extension.page.getByRole("button", { name: "发送指令" }).click();
  await expect.poll(() => extension.runStatuses()).toContain("paused");

  const sidepanel = await extension.openExtensionPage("sidepanel.html");
  try {
    await sidepanel.getByRole("button", { name: "任务" }).click();
    await sidepanel.getByRole("button", { name: "批准并继续" }).click();
  } finally {
    await sidepanel.close();
  }

  await expect(extension.page.locator("body")).toHaveAttribute(
    "data-page-runtime-tool",
    "page-closure:registered",
  );
  await expect(extension.page.getByText("页面动态工具已完成")).toBeVisible();
});
