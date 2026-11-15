import { expect, test } from "./fixtures/extension";

test("lays out the empty page panel at wide and narrow widths", async ({
  extension,
  providerServer,
}, testInfo) => {
  const page = extension.page;
  await page.setViewportSize({ width: 1030, height: 933 });
  await extension.configureProvider(providerServer.primaryUrl);
  await page.goto(`${providerServer.primaryUrl}/basic`);
  await page.getByRole("button", { name: "打开 Web Assist" }).click();

  const panel = page.getByRole("region", { name: "Web Assist 对话" });
  await panel.getByRole("button", { name: "最大化对话面板" }).click();
  await expect(panel.getByText("想在这个页面上做点什么？")).toBeVisible();
  await expect(panel.getByRole("button", { name: "更多对话操作" })).toBeVisible();
  await expect(panel.locator(".wa-header-expanded-actions")).toHaveCount(0);
  const cards = panel.locator(".wa-r9-template-list > button");
  await expect(cards).toHaveCount(4);

  const bounds = async () =>
    panel.evaluate((root) => {
      const rect = (selector: string) => {
        const node = root.querySelector(selector);
        if (!node) throw new Error(`Missing ${selector}`);
        const box = node.getBoundingClientRect();
        return { x: box.x, y: box.y, right: box.right, bottom: box.bottom, width: box.width };
      };
      const items = [...root.querySelectorAll(".wa-r9-template-list > button")].map((item) => {
        const box = item.getBoundingClientRect();
        return { x: box.x, y: box.y, right: box.right, bottom: box.bottom };
      });
      return {
        cards: items,
        heading: rect(".wa-conversation-empty-state > strong"),
        composer: rect(".wa-composer-card"),
        scroll: rect(".wa-message-scroll"),
        mark: rect(".wa-chat-mark"),
        title: rect(".wa-chat-header h1"),
      };
    });

  await expect
    .poll(async () => new Set((await bounds()).cards.map(({ y }) => Math.round(y))).size)
    .toBe(2);
  const wide = await bounds();
  expect(Math.abs(wide.cards[0]!.y - wide.cards[1]!.y)).toBeLessThan(2);
  expect(Math.abs(wide.cards[2]!.y - wide.cards[3]!.y)).toBeLessThan(2);
  expect(wide.cards[2]!.y).toBeGreaterThan(wide.cards[0]!.bottom);
  expect(Math.abs(wide.cards[0]!.x - wide.composer.x)).toBeLessThan(2);
  expect(Math.abs(wide.cards[1]!.right - wide.composer.right)).toBeLessThan(2);
  expect(wide.heading.y).toBeGreaterThan(wide.scroll.y + 90);
  expect(wide.title.x - wide.mark.right).toBeLessThan(18);
  await page.mouse.move(1, 1);
  await page.screenshot({ path: testInfo.outputPath("welcome-wide.png") });

  await page.setViewportSize({ width: 400, height: 820 });
  await expect
    .poll(async () => new Set((await bounds()).cards.map(({ y }) => Math.round(y))).size)
    .toBe(4);
  await expect
    .poll(async () => (await bounds()).cards.every((card) => card.right <= 400))
    .toBe(true);
  await expect.poll(async () => (await bounds()).composer.right).toBeLessThanOrEqual(400);
  await page.screenshot({ path: testInfo.outputPath("welcome-narrow.png") });

  await page.emulateMedia({ colorScheme: "dark" });
  await page.setViewportSize({ width: 1030, height: 933 });
  await expect
    .poll(async () => new Set((await bounds()).cards.map(({ y }) => Math.round(y))).size)
    .toBe(2);
  await page.screenshot({ path: testInfo.outputPath("welcome-dark.png") });
  await panel.getByRole("button", { name: "更多对话操作" }).click();
  await expect(page.getByRole("menuitem", { name: "停靠面板" })).toBeVisible();
  await page.keyboard.press("Escape");
  await cards.first().click();
  await expect(panel.locator(".wa-conversation-empty-state")).toHaveCount(0);
  await expect(
    panel.locator(".wa-message-content").getByText("总结当前页面", { exact: true }),
  ).toBeVisible();
});
