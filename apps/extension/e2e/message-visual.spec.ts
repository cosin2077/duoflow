import { PRODUCT_NAME } from "@web-assist/brand";
import { expect, test } from "./fixtures/extension";

test("error notice stays compact and offers recovery actions", async ({
  extension,
  providerServer,
}, testInfo) => {
  await extension.configureProvider(providerServer.primaryUrl);
  await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
  await extension.page
    .getByRole("combobox", { name: "给 Agent 的指令" })
    .fill("HTTP_ERROR_KEEP_OPEN");
  await extension.page.getByRole("button", { name: "发送指令" }).click();
  const notice = extension.page.locator(".wa-message-notice.is-error:visible");
  await expect(notice).toBeVisible();
  await extension.page.screenshot({ path: testInfo.outputPath("error-notice.png") });
  const panelWidth = await extension.page
    .locator(".wa-page-panel")
    .evaluate((node) => node.getBoundingClientRect().width);
  const noticeWidth = await notice.evaluate((node) => node.getBoundingClientRect().width);
  expect(noticeWidth).toBeLessThan(panelWidth);
  await expect(notice.getByRole("button", { name: "编辑后重发" })).toBeVisible();
  await notice.getByRole("button", { name: "详情" }).click();
  await expect(notice.locator(".wa-error-detail")).toBeVisible();
});

test("markdown, tables, code and raw HTML remain readable", async ({
  extension,
  providerServer,
}, testInfo) => {
  await extension.configureProvider(providerServer.primaryUrl);
  providerServer.agentResponder = ({ prompt }) =>
    prompt === "VISUAL_CONTENT"
      ? {
          content:
            "## 回复标题\n\n一段普通文字。\n\n| 字段 | 内容 |\n| --- | --- |\n| A | 一行内容 |\n\n```js\nconst value = 'a'.repeat(90)\n```\n\n<button id=\"raw-html-button\">不能执行</button>",
        }
      : undefined;
  try {
    await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
    await extension.page.getByRole("combobox", { name: "给 Agent 的指令" }).fill("VISUAL_CONTENT");
    await extension.page.getByRole("button", { name: "发送指令" }).click();
    await expect(extension.page.getByRole("heading", { name: "回复标题" })).toBeVisible();
    await expect(extension.page.locator("#raw-html-button")).toHaveCount(0);
    await extension.page.setViewportSize({ width: 400, height: 640 });
    await extension.page.screenshot({ path: testInfo.outputPath("message-content-400.png") });
    const overflow = await extension.page
      .locator(".wa-page-panel")
      .evaluate((node) => node.scrollWidth - node.clientWidth);
    expect(overflow).toBeLessThanOrEqual(1);
  } finally {
    delete providerServer.agentResponder;
  }
});
