import { SettingsSnapshotSchema } from "@web-assist/contracts";
import { expect, test } from "./fixtures/extension";

test("opens Options for the original website and saves its model override", async ({
  extension,
  providerServer,
}, testInfo) => {
  await extension.configureProvider(providerServer.primaryUrl);
  const site = new URL(extension.page.url());
  const panel = await extension.openExtensionPage("sidepanel.html");
  await panel.getByRole("button", { name: "更多对话操作" }).click();
  await panel.getByRole("menuitem", { name: "设置", exact: true }).click();
  await extension.page.bringToFront();

  const opened = extension.context.waitForEvent("page");
  await panel.getByRole("button", { name: "在新标签页打开完整设置" }).click();
  const options = await opened;
  try {
    await expect(options).toHaveURL(
      (value) =>
        value.pathname === "/options.html" &&
        value.searchParams.get("focus") === "model" &&
        value.searchParams.get("siteOrigin") === site.origin,
    );
    const model = options.getByRole("textbox", { name: "主模型", exact: true });
    const scope = options.getByRole("button", { name: "此配置仅本站生效：主模型", exact: true });
    await options.setViewportSize({ width: 360, height: 820 });
    await expect(scope).toBeEnabled();
    const bounds = await scope.boundingBox();
    expect(bounds?.x ?? -1).toBeGreaterThanOrEqual(0);
    expect((bounds?.x ?? 0) + (bounds?.width ?? 0)).toBeLessThanOrEqual(360);
    await model.fill("site-override-model");
    await scope.click();
    await expect(scope).toHaveAttribute("aria-pressed", "true");
    await expect
      .poll(async () => {
        const settings = SettingsSnapshotSchema.parse(await extension.rpc("settings.get", {}));
        return {
          global: settings.providers.profiles.find((profile) => profile.id === "e2e")?.model,
          site: settings.providers.siteOverrides[site.host]?.model,
        };
      })
      .toEqual({ global: "e2e-agent", site: "site-override-model" });
    await options.reload();
    await expect(model).toHaveValue("site-override-model");
    await expect(scope).toHaveAttribute("aria-pressed", "true");
    await options.screenshot({ path: testInfo.outputPath("options-site-scope-360.png") });
  } finally {
    await options.close();
  }
});
