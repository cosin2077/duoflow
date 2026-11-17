import { expect, test } from "./fixtures/extension";

test("page panel shows one contained status after typing moves to side panel", async ({
  extension,
  providerServer,
}, testInfo) => {
  await extension.configureProvider(providerServer.primaryUrl);
  const page = extension.page;
  await page.getByRole("button", { name: "打开 Web Assist" }).click();
  await page.setViewportSize({ width: 710, height: 770 });
  const panel = page.locator(".wa-page-panel");
  await panel.getByRole("combobox", { name: "给 Agent 的指令" }).fill("检查交接状态");
  await panel.getByRole("button", { name: "发送指令" }).click();
  await expect(panel.locator(".wa-message-user")).toBeVisible();
  await panel.getByRole("button", { name: "在侧栏输入" }).click();
  const card = panel.getByRole("status", { name: "正在侧栏中输入" });
  await expect(card).toBeVisible();
  await expect(panel.locator('[role="status"]')).toHaveCount(1);
  await expect(card.getByRole("button", { name: "在页面输入" })).toBeVisible();
  const geometry = await panel.evaluate((element) => {
    const card = element.querySelector(".wa-handoff-card")?.getBoundingClientRect();
    const outer = element.getBoundingClientRect();
    return card
      ? { left: card.left, right: card.right, bottom: card.bottom, outer: outer.toJSON() }
      : null;
  });
  if (!geometry) throw new Error("Handoff card is missing");
  expect(geometry.left).toBeGreaterThanOrEqual(geometry.outer.left);
  expect(geometry.right).toBeLessThanOrEqual(geometry.outer.right);
  expect(geometry.bottom).toBeLessThanOrEqual(geometry.outer.bottom);
  await page.screenshot({ path: testInfo.outputPath("page-handoff-710x770.png") });
});
