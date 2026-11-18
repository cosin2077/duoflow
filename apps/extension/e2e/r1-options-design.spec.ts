import { expect, test } from "./fixtures/extension";

test("Options provider fields stay aligned and the protocol supports keyboard input", async ({
  extension,
  providerServer,
}) => {
  await extension.configureProvider(providerServer.primaryUrl);
  const page = await extension.openExtensionPage("options.html");
  await page.getByRole("button", { name: "模型与 API 引擎" }).click();
  const protocols = page.getByRole("group", { name: "Provider 协议" }).getByRole("radio");
  await expect(protocols).toHaveCount(3);
  await protocols.nth(1).focus();
  await protocols.nth(1).press("ArrowLeft");
  await expect(protocols.first()).toBeChecked();
  await protocols.first().press("ArrowRight");
  await expect(protocols.nth(1)).toBeChecked();
  const advanced = page.getByRole("checkbox", { name: "显示高级选项" });
  await advanced.check();
  await expect(page.getByPlaceholder(/X-Org-Id/)).toBeVisible();
  await advanced.uncheck();
  await expect(page.getByPlaceholder(/X-Org-Id/)).toBeHidden();

  for (const width of [430, 800, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    const model = page.getByRole("textbox", { name: "主模型", exact: true });
    const base = page.getByRole("textbox", { name: /API Base/ }).first();
    const modelBox = await model.boundingBox();
    const baseBox = await base.boundingBox();
    if (!modelBox || !baseBox) throw new Error("Missing provider field geometry");
    for (const [field, box] of [
      ["wa-provider-model", modelBox],
      ["wa-provider-base-url", baseBox],
    ] as const) {
      const label = page.locator(`label[for="${field}"]`);
      await expect(label).toBeVisible();
      const labelBox = await label.boundingBox();
      if (!labelBox) throw new Error(`Missing label geometry for ${field}`);
      expect(box.y).toBeGreaterThanOrEqual(labelBox.y + labelBox.height);
    }
    if (width === 430) {
      expect(baseBox.y).toBeGreaterThan(modelBox.y + modelBox.height);
      expect(baseBox.x).toBeCloseTo(modelBox.x);
    } else {
      expect(baseBox.x).toBeGreaterThan(modelBox.x + modelBox.width);
      expect(Math.abs(baseBox.y - modelBox.y)).toBeLessThanOrEqual(3);
    }
    expect(baseBox.x + baseBox.width).toBeLessThanOrEqual(width);
  }
});
