import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { expect, test } from "./fixtures/extension";

const LONG_REPLY = Array.from(
  { length: 34 },
  (_, index) => `第 ${index + 1} 行：检查长消息渐隐、折叠胶囊与滚动提示在窄窗口下的布局。`,
).join("\n\n");
const REVIEW_SHOTS = resolve("../../docs/reviews/r7-p2");

test("R7 P2 folds long replies and floats the scroll action at the scroller corner", async ({
  extension,
  providerServer,
}) => {
  test.setTimeout(120_000);
  providerServer.agentResponder = () => ({ content: LONG_REPLY });
  await extension.configureProvider(providerServer.primaryUrl);
  const page = extension.page;
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto(`${providerServer.primaryUrl}/basic`);
  await page.getByRole("button", { name: "打开 Web Assist" }).click();
  const panel = page.locator(".wa-page-panel");
  await expect(panel).toBeVisible();
  await panel.getByRole("combobox", { name: "给 Agent 的指令" }).fill("生成长回复");
  await panel.getByRole("combobox", { name: "给 Agent 的指令" }).press("Enter");
  await expect(
    panel.getByText("第 34 行：检查长消息渐隐、折叠胶囊与滚动提示在窄窗口下的布局。"),
  ).toBeVisible({ timeout: 30_000 });

  const expand = panel.getByRole("button", { name: "展开全文" });
  await expect(expand).toBeVisible();
  const collapseMetrics = await expand.evaluate((button) => {
    const wrapper = button.parentElement;
    const fade = wrapper ? getComputedStyle(wrapper, "::after") : undefined;
    const buttonBox = button.getBoundingClientRect();
    const wrapperBox = wrapper?.getBoundingClientRect();
    return {
      buttonHeight: buttonBox.height,
      centerOffset: wrapperBox
        ? Math.abs(buttonBox.left + buttonBox.width / 2 - (wrapperBox.left + wrapperBox.width / 2))
        : Infinity,
      fadeHeight: fade?.height,
      fadeImage: fade?.backgroundImage,
    };
  });
  expect(collapseMetrics.buttonHeight).toBeGreaterThanOrEqual(28);
  expect(collapseMetrics.centerOffset).toBeLessThanOrEqual(0.5);
  expect(collapseMetrics.fadeHeight).toBe("72px");
  expect(collapseMetrics.fadeImage).toContain("linear-gradient");
  await expect(expand).toHaveAttribute("aria-expanded", "false");
  await expand.click();

  const scroller = panel.locator(".wa-message-scroll");
  await scroller.evaluate((element) => {
    element.scrollTop = 0;
    element.dispatchEvent(new Event("scroll", { bubbles: true }));
  });
  const scrollButton = panel.getByRole("button", { name: "滚动到底部" });
  await expect(scrollButton).toBeVisible();
  await page.waitForTimeout(180);
  const geometry = await scrollButton.evaluate((button) => {
    const scrollerBox = button.parentElement?.getBoundingClientRect();
    const buttonBox = button.getBoundingClientRect();
    const iconBox = button.querySelector("svg")?.getBoundingClientRect();
    const style = getComputedStyle(button);
    return {
      rightGap: scrollerBox ? scrollerBox.right - buttonBox.right : Infinity,
      bottomGap: scrollerBox ? scrollerBox.bottom - buttonBox.bottom : Infinity,
      iconCenterOffset: iconBox
        ? Math.abs(iconBox.left + iconBox.width / 2 - (buttonBox.left + buttonBox.width / 2))
        : Infinity,
      position: style.position,
      margin: style.margin,
    };
  });
  expect(geometry).toMatchObject({
    rightGap: 16,
    bottomGap: 12,
    position: "absolute",
    margin: "0px",
  });
  expect(geometry.iconCenterOffset).toBeLessThanOrEqual(0.5);
  await scrollButton.click();
  await expect(panel.getByRole("button", { name: "收起" })).toBeVisible();
  await panel.getByRole("button", { name: "收起" }).click();
  await expect(panel.getByRole("button", { name: "展开全文" })).toBeVisible();

  await mkdir(REVIEW_SHOTS, { recursive: true });
  for (const width of [360, 320, 600]) {
    await page.setViewportSize({ width, height: 800 });
    await page.evaluate(() => document.fonts.ready);
    await panel.screenshot({ path: resolve(REVIEW_SHOTS, `message-list-${width}.png`) });
  }
  await page.emulateMedia({ colorScheme: "dark" });
  await page.evaluate(() => document.fonts.ready);
  await panel.screenshot({ path: resolve(REVIEW_SHOTS, "message-list-dark.png") });

  const darkFade = await expand.evaluate((button) => {
    const style = button.parentElement ? getComputedStyle(button.parentElement, "::after") : null;
    return {
      paper: button.closest(".wa-root")
        ? getComputedStyle(button.closest(".wa-root") as Element)
            .getPropertyValue("--wa-paper")
            .trim()
        : "",
      background: style?.backgroundImage ?? "",
    };
  });
  expect(darkFade.paper).not.toBe("");
  expect(darkFade.background).toContain("linear-gradient");
});
