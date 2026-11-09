import { expect, test } from "./fixtures/extension";

for (const width of [360, 1280]) {
  test(`pins a model draft to the current site at ${width}px`, async ({
    extension,
    providerServer,
  }) => {
    await extension.configureProvider(providerServer.primaryUrl);
    const options = await extension.openExtensionPage("options.html");
    try {
      await options.setViewportSize({ width, height: 900 });
      await extension.page.bringToFront();
      await options.reload();
      await options
        .getByRole("navigation", { name: "设置分类" })
        .getByRole("button", { name: "模型", exact: true })
        .click();
      await options.getByRole("textbox", { name: "主模型" }).fill("site-draft");
      const pin = options.locator('.wa-site-toggle[data-site-key="model"]');
      await pin.click({ timeout: 8_000 });
      await expect(pin).toHaveAttribute("aria-pressed", "true");
      const site = new URL(providerServer.primaryUrl).host;
      await expect
        .poll(async () => {
          const settings = await extension.rpc<{
            providers: {
              profiles: Array<{ model: string }>;
              siteOverrides: Record<string, { model?: string }>;
            };
          }>("settings.get", {});
          return {
            global: settings.providers.profiles[0]?.model,
            site: settings.providers.siteOverrides[site]?.model,
          };
        })
        .toEqual({ global: "e2e-agent", site: "site-draft" });
    } finally {
      await options.close();
    }
  });
}
