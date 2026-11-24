import { expect, test } from "./fixtures/extension";
import { registerPageSiteToolsWithApproval } from "./fixtures/page-site-tools";

const registration = (description: string, marker: string, replace = false) => ({
  replace,
  context: { marker },
  tools: [
    {
      name: "site_runtime_marker",
      description,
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
      implementation: `async (args, context) => { document.body.dataset.pageRuntimeTool = context.marker + ':' + args.value; return document.body.dataset.pageRuntimeTool; }`,
    },
  ],
});

test("rejects a hot-replaced page tool before granting its former definition", async ({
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
        Boolean((window as Window & { duoflowBridge?: { version: string } }).duoflowBridge),
      ),
    )
    .toBe(true);
  await registerPageSiteToolsWithApproval(extension.page, registration("写入第一版页面标记", "v1"));

  const sidepanel = await extension.openExtensionPage("sidepanel.html");
  try {
    await expect(sidepanel.locator(".wa-target-chip")).toContainText("E2E Basic");
    const input = sidepanel.getByRole("combobox", { name: "给 Agent 的指令" });
    await input.fill("HOT_REPLACE_TOOL");
    await input.press("Enter");
    await expect.poll(() => extension.runStatuses()).toContain("paused");

    await registerPageSiteToolsWithApproval(
      extension.page,
      registration("第二版定义改变了工具身份", "v2", true),
    );

    await sidepanel.bringToFront();
    await sidepanel.getByRole("button", { name: "批准并继续" }).click();
  } finally {
    await sidepanel.close();
  }

  await expect
    .poll(() => extension.toolCalls("site_runtime_marker"))
    .toContainEqual(
      expect.objectContaining({
        status: "failed",
        observation: expect.stringContaining("definition changed"),
      }),
    );
  await expect(extension.page.locator("body")).not.toHaveAttribute("data-page-runtime-tool", /.+/u);
  expect((await extension.toolCalls("site_runtime_marker"))[0]).not.toHaveProperty(
    "approvalGrantId",
  );
});
