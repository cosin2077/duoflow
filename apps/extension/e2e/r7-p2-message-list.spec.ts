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

  // The button must be pinned to the scroller's viewport corner — not a child of the scrolled
  // content. Verified in two states: at the top, and after an explicit mid-list scroll.
  const measureScrollButton = (scrollTop: number) =>
    scrollButton.evaluate((button, top) => {
      const scroller = button
        .closest(".wa-message-scroll-wrap")
        ?.querySelector(".wa-message-scroll");
      if (!(scroller instanceof HTMLElement)) return null;
      scroller.scrollTop = top;
      scroller.dispatchEvent(new Event("scroll", { bubbles: true }));
      const scrollerBox = scroller.getBoundingClientRect();
      const buttonBox = button.getBoundingClientRect();
      const iconBox = button.querySelector("svg")?.getBoundingClientRect();
      const style = getComputedStyle(button);
      return {
        scrollTop: scroller.scrollTop,
        distanceFromBottom: scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight,
        insideScroller: scroller.contains(button),
        rightGap: scrollerBox.right - buttonBox.right,
        bottomGap: scrollerBox.bottom - buttonBox.bottom,
        top: buttonBox.top,
        iconCenterOffset: iconBox
          ? Math.abs(iconBox.left + iconBox.width / 2 - (buttonBox.left + buttonBox.width / 2))
          : Number.POSITIVE_INFINITY,
        position: style.position,
        margin: style.margin,
        borderRadius: style.borderRadius,
        fontSize: style.fontSize,
        fontWeight: style.fontWeight,
      };
    }, scrollTop);

  const topState = await measureScrollButton(0);
  expect(topState).not.toBeNull();
  expect(topState).toMatchObject({
    insideScroller: false,
    rightGap: 16,
    bottomGap: 12,
    position: "absolute",
    margin: "0px",
    borderRadius: "999px",
  });
  expect(topState?.iconCenterOffset).toBeLessThanOrEqual(0.5);

  const scrolledState = await measureScrollButton(400);
  await page.waitForTimeout(180);
  expect(scrolledState).not.toBeNull();
  expect(scrolledState?.scrollTop).toBeGreaterThan(0);
  expect(scrolledState?.distanceFromBottom).toBeGreaterThan(40);
  // Same corner while scrolled: right/bottom gaps are relative to the visible box, so they
  // stay identical even though the content moved by 400px.
  expect(scrolledState).toMatchObject({
    insideScroller: false,
    rightGap: 16,
    bottomGap: 12,
  });
  await expect(scrollButton).toBeVisible();
  const scrolledBox = await scrollButton.boundingBox();
  const scrollerBox = await scroller.boundingBox();
  expect(scrolledBox).not.toBeNull();
  expect(scrollerBox).not.toBeNull();
  if (scrolledBox && scrollerBox) {
    expect(scrolledBox.y).toBeGreaterThanOrEqual(scrollerBox.y);
    expect(scrolledBox.y + scrolledBox.height).toBeLessThanOrEqual(
      scrollerBox.y + scrollerBox.height,
    );
  }
  await mkdir(REVIEW_SHOTS, { recursive: true });
  await panel.screenshot({ path: resolve(REVIEW_SHOTS, "message-list-scrolled.png") });

  await scrollButton.click();
  await expect(panel.getByRole("button", { name: "收起" })).toBeVisible();
  await panel.getByRole("button", { name: "收起" }).click();
  await expect(panel.getByRole("button", { name: "展开全文" })).toBeVisible();

  for (const width of [360, 320, 600]) {
    await page.setViewportSize({ width, height: 800 });
    await page.evaluate(() => document.fonts.ready);
    await panel.screenshot({ path: resolve(REVIEW_SHOTS, `message-list-${width}.png`) });
  }
  await page.emulateMedia({ colorScheme: "dark" });
  await page.evaluate(() => document.fonts.ready);
  await panel.screenshot({ path: resolve(REVIEW_SHOTS, "message-list-dark.png") });

  // Dark fade must terminate on the assistant bubble fill (--wa-paper-muted), not --wa-paper:
  // in dark mode the two differ (#191b28 vs #222534) and the mismatch shows as a fog band.
  const darkFade = await expand.evaluate((button) => {
    const wrapper = button.parentElement;
    const style = wrapper ? getComputedStyle(wrapper, "::after") : null;
    return {
      paperMuted: getComputedStyle(button).getPropertyValue("--wa-paper-muted").trim(),
      paper: getComputedStyle(button).getPropertyValue("--wa-paper").trim(),
      background: style?.backgroundImage ?? "",
      borderRadius: getComputedStyle(button).borderRadius,
      fontSize: getComputedStyle(button).fontSize,
      fontWeight: getComputedStyle(button).fontWeight,
    };
  });
  expect(darkFade.paperMuted).toBe("#191b28");
  expect(darkFade.paper).toBe("#222534");
  expect(darkFade.background).toContain("rgb(25, 27, 40)"); // #191b28
  expect(darkFade.background).not.toContain("rgb(34, 37, 52)"); // #222534
  expect(darkFade.borderRadius).toBe("999px");
  expect(darkFade.fontSize).toBe("12px");
  expect(darkFade.fontWeight).toBe("500");

  // Dark-mode scrolled state: the same corner pinning, captured for the review doc. The
  // collapsed 300px cap leaves too little overflow, so the reply is expanded first.
  await panel.getByRole("button", { name: "展开全文" }).click();
  await scroller.evaluate((element) => {
    element.scrollTop = 0;
    element.dispatchEvent(new Event("scroll", { bubbles: true }));
  });
  await expect(scrollButton).toBeVisible();
  await page.waitForTimeout(180);
  const darkScrolled = await scrollButton.evaluate((button) => {
    const scroller = button.closest(".wa-message-scroll-wrap")?.querySelector(".wa-message-scroll");
    if (!(scroller instanceof HTMLElement)) return null;
    scroller.scrollTop = 400;
    scroller.dispatchEvent(new Event("scroll", { bubbles: true }));
    const scrollerBox = scroller.getBoundingClientRect();
    const buttonBox = button.getBoundingClientRect();
    return {
      scrollTop: scroller.scrollTop,
      distanceFromBottom: scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight,
      insideScroller: scroller.contains(button),
      rightGap: scrollerBox.right - buttonBox.right,
      bottomGap: scrollerBox.bottom - buttonBox.bottom,
    };
  });
  await page.waitForTimeout(180);
  expect(darkScrolled).toMatchObject({ insideScroller: false, rightGap: 16, bottomGap: 12 });
  expect(darkScrolled?.scrollTop).toBeGreaterThan(0);
  expect(darkScrolled?.distanceFromBottom).toBeGreaterThan(40);
  await panel.screenshot({ path: resolve(REVIEW_SHOTS, "message-list-scrolled-dark.png") });
});
