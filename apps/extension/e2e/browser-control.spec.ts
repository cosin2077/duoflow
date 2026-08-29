import { expect, test } from "./fixtures/extension";

test("lists ordinary and protected tabs through the native browser control tool", async ({
  extension,
  providerServer,
}) => {
  await extension.enablePermissions(["browserControl"]);
  await extension.configureProvider(providerServer.primaryUrl);
  const protectedPage = await extension.context.newPage();
  await protectedPage.goto("chrome://extensions/");
  try {
    await extension.page.goto(`${providerServer.primaryUrl}/basic`);
    await extension.page.getByRole("button", { name: "打开 Web Assist" }).click();
    await extension.page.getByRole("textbox", { name: "给 Agent 的指令" }).fill("BROWSER_TAB_LIST");
    await extension.page.getByRole("button", { name: "发送指令" }).click();

    await expect
      .poll(async () => extension.toolCalls("browser_tabs_list"))
      .toEqual([expect.objectContaining({ status: "committed" })]);
    const [call] = await extension.toolCalls("browser_tabs_list");
    expect(call?.observation).toContain('"targetClass":"injectable"');
    expect(call?.observation).toContain('"targetClass":"protected"');
    expect(call?.observation).toContain("chrome://extensions/");
  } finally {
    await protectedPage.close();
  }
});
