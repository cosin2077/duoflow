import { PRODUCT_NAME } from "@web-assist/brand";
import { expect, test } from "./fixtures/extension";

test("keeps the collapsed status pill aligned to either FAB edge", async ({
  extension,
  providerServer,
}, testInfo) => {
  const { page } = extension;
  await extension.configureProvider(providerServer.primaryUrl);
  const anchor = page.locator(".wa-fab-anchor");
  const launcher = anchor.locator(".wa-fab");
  const pill = anchor.locator(".af-pill");
  const moveToTop = async (side: "left" | "right") => {
    const from = await launcher.boundingBox();
    if (!from) throw new Error("FAB bounds missing");
    await page.mouse.move(from.x + 32, from.y + 32);
    await page.mouse.down();
    await page.mouse.move(side === "left" ? 56 : 1224, 70, { steps: 8 });
    await page.mouse.up();
    await expect(anchor).toHaveAttribute("data-side", side);
    await expect(anchor).toHaveAttribute("data-near-top", "");
    await expect(anchor).not.toHaveAttribute("data-snapping", "");
  };

  await expect(launcher).toBeVisible();
  await moveToTop("right");
  await page.mouse.click(5, 5);
  await page.keyboard.press("x");
  const panel = page.getByRole("dialog", { name: `${PRODUCT_NAME} 面板` });
  await expect(panel).toBeVisible();
  await panel.getByRole("combobox", { name: "给 Agent 的指令" }).fill("NOTIFICATION_ACTIVE");
  await panel.getByRole("button", { name: "发送指令" }).click();
  await expect(anchor).toHaveAttribute("data-phase", "waiting");
  await panel.getByRole("button", { name: `关闭 ${PRODUCT_NAME}` }).click();
  await expect(pill).toHaveText("等待响应");

  for (const side of ["right", "left"] as const) {
    if (side === "left") await moveToTop(side);
    await expect(pill).toBeVisible();
    await expect
      .poll(async () => {
        const [fab, label] = await Promise.all([anchor.boundingBox(), pill.boundingBox()]);
        if (!fab || !label) return null;
        return {
          inViewport: label.x >= 0 && label.x + label.width <= 1280,
          gap: Math.round(label.y - fab.y - fab.height),
          alignment: Math.round(
            side === "left" ? label.x - fab.x : label.x + label.width - fab.x - fab.width,
          ),
        };
      })
      .toEqual({ gap: 8, alignment: 0, inViewport: true });
    await page.screenshot({ path: testInfo.outputPath(`fab-top-${side}.png`) });
  }

  await page.setViewportSize({ width: 390, height: 650 });
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
  await expect(anchor).not.toHaveAttribute("data-near-top", "");
  const [fab, label] = await Promise.all([anchor.boundingBox(), pill.boundingBox()]);
  if (!fab || !label) throw new Error("Narrow launcher bounds missing");
  expect(label.x - fab.x - fab.width).toBeCloseTo(12, 0);
  expect(label.x + label.width).toBeLessThanOrEqual(390);
  await page.screenshot({ path: testInfo.outputPath("fab-390-dark.png") });
});

test("anchors one reply footer after tool steps and keeps the sidepanel controls aligned", async ({
  extension,
  providerServer,
}, testInfo) => {
  await extension.configureProvider(providerServer.primaryUrl);
  providerServer.agentResponder = ({ messages }) => {
    const results = messages.filter((message) => message.role === "tool").length;
    if (results < 2) {
      return { name: "page_snapshot", args: {}, progress: `读取页面，第 ${results + 1} 步。` };
    }
    return { content: "页面摘要已完成。" };
  };

  const { page } = extension;
  await page.getByRole("button", { name: `打开 ${PRODUCT_NAME}`, exact: true }).click();
  const panel = page.getByRole("dialog", { name: `${PRODUCT_NAME} 面板` });
  const measureComposer = () =>
    panel.evaluate((container) => {
      const origin = container.getBoundingClientRect();
      return [
        ...container.querySelectorAll(
          ".wa-composer-card, .wa-composer-card textarea, .wa-composer-toolbar, .wa-attach-button, .wa-composer-page-context, .wa-permission-control .wa-more-button, .wa-composer-stop, .wa-send-button",
        ),
      ].map((control) => {
        const { x, bottom, width, height } = control.getBoundingClientRect();
        return [x - origin.x, origin.bottom - bottom, width, height].map(Math.round);
      });
    });
  await expect(panel.getByRole("combobox", { name: "给 Agent 的指令" })).toBeVisible();
  const welcomeControls = await measureComposer();
  await page.screenshot({ path: testInfo.outputPath("page-agent-welcome.png") });
  await panel.getByRole("combobox", { name: "给 Agent 的指令" }).fill("请阅读并总结页面");
  await panel.getByRole("button", { name: "发送指令" }).click();
  for (const text of ["读取页面，第 1 步。", "读取页面，第 2 步。", "页面摘要已完成。"]) {
    await expect(panel.getByText(text, { exact: true })).toBeVisible();
  }
  const footer = panel.locator(".wa-message-assistant .wa-message-actions");
  await expect(footer).toHaveCount(1);
  const [replyBounds, footerBounds] = await Promise.all([
    panel.getByText("页面摘要已完成。", { exact: true }).boundingBox(),
    footer.boundingBox(),
  ]);
  if (!replyBounds || !footerBounds) throw new Error("Reply or footer bounds missing");
  expect(footerBounds.y).toBeGreaterThanOrEqual(replyBounds.y + replyBounds.height);
  await expect(panel.locator(".wa-message-scroll-wrap")).toHaveCSS("border-bottom-width", "0px");
  const regenerate = panel.getByRole("button", { name: "重新生成这条回复", exact: true }).first();
  await regenerate.hover();
  await expect
    .poll(() =>
      regenerate.evaluate((button) => {
        const tip = getComputedStyle(button, "::after");
        const trigger = button.getBoundingClientRect();
        return (
          tip.position === "fixed" &&
          Math.abs(Number.parseFloat(tip.top) - trigger.top) < 40 &&
          Math.abs(Number.parseFloat(tip.left) - trigger.left) < 80
        );
      }),
    )
    .toBe(true);
  await page.screenshot({ path: testInfo.outputPath("page-agent-reply.png") });

  await page.mouse.move(1, 1);
  await expect.poll(measureComposer).toEqual(welcomeControls);
  await page.screenshot({ path: testInfo.outputPath("page-agent-idle.png") });
  providerServer.agentResponder = () => ({ hold: true });
  await panel.getByRole("combobox", { name: "给 Agent 的指令" }).fill("继续检查页面");
  await panel.getByRole("button", { name: "发送指令" }).click();
  await expect(panel.getByRole("button", { name: "停止任务" })).toBeVisible();
  await expect.poll(measureComposer).toEqual(welcomeControls);
  await page.screenshot({ path: testInfo.outputPath("page-agent-running.png") });

  await page.setViewportSize({ width: 320, height: 780 });
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
  const copy = panel.getByRole("button", { name: "复制这条消息", exact: true }).first();
  await copy.hover();
  await expect
    .poll(() =>
      copy.evaluate((button) => {
        const tip = getComputedStyle(button, "::after");
        const trigger = button.getBoundingClientRect();
        const left = Number.parseFloat(tip.left);
        const top = Number.parseFloat(tip.top);
        const width = Number.parseFloat(tip.width);
        return (
          tip.position === "fixed" &&
          left >= 0 &&
          left + width <= innerWidth &&
          Math.abs(top - trigger.top) < 40 &&
          left < trigger.right &&
          left + width > trigger.left
        );
      }),
    )
    .toBe(true);
  await page.screenshot({ path: testInfo.outputPath("page-tooltip-320-dark.png") });
  await panel.getByRole("button", { name: `关闭 ${PRODUCT_NAME}` }).click();

  const sidepanel = await extension.openExtensionPage("sidepanel.html");
  for (const [width, colorScheme] of [
    [320, "dark"],
    [360, "light"],
    [520, "light"],
  ] as const) {
    await sidepanel.setViewportSize({ width, height: 780 });
    await sidepanel.emulateMedia({ colorScheme, reducedMotion: "reduce" });
    const trigger = sidepanel.getByRole("button", { name: "更多对话操作" });
    await trigger.click();
    const menu = sidepanel.getByRole("menu", { name: "更多对话操作" });
    const pageSource = menu.getByRole("menuitem", { name: "页面源码" });
    const tasks = menu.getByRole("menuitem", { name: "任务" });
    const [sourceBounds, tasksBounds] = await Promise.all([
      pageSource.boundingBox(),
      tasks.boundingBox(),
    ]);
    if (!sourceBounds || !tasksBounds) throw new Error("Sidepanel menu row bounds missing");
    expect(tasksBounds.height).toEqual(sourceBounds.height);
    expect(sourceBounds.height).toBe(34);
    await sidepanel.screenshot({
      path: testInfo.outputPath(`sidepanel-menu-${width}-${colorScheme}.png`),
    });
    await sidepanel.keyboard.press("Escape");
    await expect(menu).toBeHidden();
  }
});
