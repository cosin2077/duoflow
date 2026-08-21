import { expect, test } from "./fixtures/extension";

async function openAgent(page: import("@playwright/test").Page): Promise<void> {
  await page.getByRole("button", { name: "打开 Web Assist" }).click();
}

async function send(page: import("@playwright/test").Page, prompt: string): Promise<void> {
  await page.getByRole("textbox", { name: "给 Agent 的指令" }).fill(prompt);
  await page.getByRole("button", { name: "发送指令" }).click();
}

test.beforeEach(async ({ extension, providerServer }) => {
  await extension.configureProvider(providerServer.primaryUrl);
});

test("executes a page tool through the real provider and injected UI", async ({
  extension,
  providerServer,
}) => {
  await extension.page.goto(`${providerServer.primaryUrl}/basic`);
  await openAgent(extension.page);
  await send(extension.page, "READ_TITLE");

  const answer = extension.page.getByText("标题为 E2E Basic");
  await expect(answer).toBeVisible();
  await expect
    .poll(() =>
      answer.evaluate((element) => {
        const scroll = element.closest("[data-testid=message-scroll-boundary]");
        if (!scroll) return false;
        const messageBounds = element.getBoundingClientRect();
        const scrollBounds = scroll.getBoundingClientRect();
        return messageBounds.top >= scrollBounds.top && messageBounds.bottom <= scrollBounds.bottom;
      }),
    )
    .toBe(true);
  await expect(extension.page.locator(".wa-tool-result pre")).toBeHidden();
  await expect.poll(() => extension.runStatuses()).toContain("completed");
});

test("keeps the run across a cross-origin navigation", async ({ extension, providerServer }) => {
  await extension.page.goto(`${providerServer.primaryUrl}/basic`);
  await openAgent(extension.page);
  await send(extension.page, "NAVIGATE_NEXT");

  await expect(extension.page).toHaveURL(`${providerServer.secondaryUrl}/next`);
  await openAgent(extension.page);
  await expect(extension.page.getByText("跨页面导航已完成")).toBeVisible();
  await expect.poll(() => extension.runStatuses()).toContain("completed");
});

test("keeps the run while returning through browser history", async ({
  extension,
  providerServer,
}) => {
  await extension.page.goto(`${providerServer.primaryUrl}/basic`);
  await extension.page.goto(`${providerServer.secondaryUrl}/next`);
  await openAgent(extension.page);
  await send(extension.page, "GO_BACK");

  await expect(extension.page).toHaveURL(`${providerServer.primaryUrl}/basic`);
  await openAgent(extension.page);
  await expect(extension.page.getByText("返回上一页已完成")).toBeVisible();
  await expect.poll(() => extension.runStatuses()).toContain("completed");
});

test("moves the run into an agent-created tab and continues there", async ({
  extension,
  providerServer,
}) => {
  await extension.page.goto(`${providerServer.primaryUrl}/basic`);
  await openAgent(extension.page);
  const opened = extension.context.waitForEvent(
    "page",
    (page) => page.url() === `${providerServer.secondaryUrl}/next`,
  );

  await send(extension.page, "OPEN_TAB");

  const newPage = await opened;
  await expect(newPage).toHaveURL(`${providerServer.secondaryUrl}/next`);
  await expect(newPage.getByRole("heading", { name: "跨域导航后的页面" })).toBeVisible();
  await openAgent(newPage);
  await expect(newPage.getByText("新标签页任务已完成")).toBeVisible();
  await expect.poll(() => extension.runStatuses()).toContain("completed");
});
