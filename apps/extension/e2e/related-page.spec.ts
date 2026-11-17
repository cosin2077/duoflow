import { expect, test } from "./fixtures/extension";

test("selecting an open page adds its visible text to the next agent request", async ({
  extension,
  providerServer,
}, testInfo) => {
  await extension.configureProvider(providerServer.primaryUrl);
  const otherPage = await extension.context.newPage();
  await otherPage.goto(`${providerServer.primaryUrl}/annotation-retry`);
  await extension.page.goto(`${providerServer.primaryUrl}/basic`);
  await extension.page.getByRole("button", { name: "打开 Web Assist" }).click();
  await extension.page.getByRole("combobox", { name: "给 Agent 的指令" }).fill("请总结关联页 @");
  await expect(extension.page.getByRole("listbox", { name: "选择关联页面" })).toBeVisible();
  await extension.page.getByRole("combobox", { name: "给 Agent 的指令" }).press("Enter");
  await expect(extension.page.getByText("已关联：Annotation Retry E2E")).toBeVisible();
  await extension.page.screenshot({ path: testInfo.outputPath("related-page-selected.png") });
  await extension.page.getByRole("button", { name: "发送指令" }).click();
  await expect
    .poll(() =>
      providerServer.modelRequestBodies.some((entry) =>
        JSON.stringify(entry.body).includes("RETRY_PASSAGE_ONE"),
      ),
    )
    .toBe(true);
  await otherPage.close();
});
