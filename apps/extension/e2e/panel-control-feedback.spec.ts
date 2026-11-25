import { PRODUCT_NAME } from "@duoflow/brand";
import { expect, test } from "./fixtures/extension";
import { isolateSidepanelEditorPort } from "./fixtures/sidepanel-editor";

test("wide page headers expose actions and narrow headers keep their menu", async ({
  extension,
  providerServer,
}, testInfo) => {
  await extension.configureProvider(providerServer.primaryUrl);
  const page = extension.page;
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
  const header = page.locator(".wa-chat-header");
  const actions = header.getByRole("group", { name: "更多对话操作" });
  await expect
    .poll(async () =>
      header.evaluate((el) => ({
        width: el.getBoundingClientRect().width,
        actions: el.querySelector(".wa-header-expanded-actions") !== null,
      })),
    )
    .toEqual({ width: 720, actions: true });
  await expect(actions).toBeVisible();
  await expect(header.getByRole("button", { name: "更多对话操作" })).toHaveCount(0);
  for (const name of ["导出会话为 Markdown", "导出会话为 JSON", "打开文件工作区", "压缩上下文"]) {
    await expect(actions.getByRole("button", { name, exact: true })).toBeVisible();
  }
  expect(await header.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath("wide-header-actions.png") });

  await page.setViewportSize({ width: 900, height: 900 });
  const trigger = header.getByRole("button", { name: "更多对话操作" });
  await expect(trigger).toBeVisible();
  await trigger.click();
  await expect(page.getByRole("menuitem", { name: "导出会话为 JSON" })).toBeVisible();
  await expect(page.getByRole("menuitemcheckbox", { name: "单次深度调研" })).toHaveCount(0);
  await page.keyboard.press("Escape");
});

for (const variant of ["page", "sidepanel"] as const) {
  test(`${variant} sends without decorative tooltips and spins a dedicated stop ring`, async ({
    extension,
    providerServer,
  }, testInfo) => {
    await extension.configureProvider(providerServer.primaryUrl);
    providerServer.agentResponder = () => ({ hold: true, progress: "CONTROL_FEEDBACK_RUNNING" });
    const host = extension.page;
    await host.goto(`${providerServer.primaryUrl}/basic`);
    if (variant === "sidepanel") await isolateSidepanelEditorPort(host);
    const page = variant === "page" ? host : await extension.openExtensionPage("sidepanel.html");
    await page.setViewportSize({ width: variant === "page" ? 1280 : 360, height: 900 });
    if (variant === "page")
      await page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
    const composer = page.locator(".wa-composer");
    await expect(composer.locator(".wa-deep-research-toggle")).toHaveCount(0);
    const input = composer.locator("textarea");
    await input.fill("核对页面内容");
    const send = composer.getByRole("button", { name: "发送指令", exact: true });
    await expect(send).not.toHaveAttribute("data-tip");
    await send.hover();
    expect(
      await send.evaluate((el) =>
        ["::before", "::after"].map((pseudo) => getComputedStyle(el, pseudo).content),
      ),
    ).toEqual(["none", "none"]);
    await send.click();
    await expect(page.getByText("CONTROL_FEEDBACK_RUNNING", { exact: true })).toBeVisible();
    const stop = composer.getByRole("button", { name: "停止任务", exact: true });
    const ring = stop.locator(".wa-composer-stop-ring");
    await expect(ring).toBeVisible();
    await expect(stop.locator(".wa-composer-stop-square")).toBeVisible();
    const rotation = await ring.evaluate(async (el) => {
      const style = getComputedStyle(el);
      const animation = el
        .getAnimations()
        .find((a) => a.effect?.getComputedTiming().iterations === Infinity);
      if (!animation) throw new Error("Running stop ring has no repeating animation");
      const before = getComputedStyle(el).strokeDashoffset;
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      return {
        name: style.animationName,
        state: animation.playState,
        before,
        after: getComputedStyle(el).strokeDashoffset,
      };
    });
    expect(rotation.name).toBe("wa-stop-ring");
    expect(rotation.state).toBe("running");
    expect(rotation.before).not.toBe(rotation.after);
    await stop.hover();
    await expect(ring).toHaveCSS("animation-name", "wa-stop-ring");
    await page.screenshot({ path: testInfo.outputPath(`${variant}-stop-ring.png`) });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await expect(ring).toHaveCSS("animation-name", "none");
    await stop.click();
    const confirmation = page.getByRole("alertdialog", { name: "停止当前任务？" });
    await expect(confirmation).toBeVisible();
    await confirmation.getByRole("button", { name: "确认停止", exact: true }).click();
    await expect(stop).toHaveCount(0);
  });
}
