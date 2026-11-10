import { expect, test } from "./fixtures/extension";
import { openOptionsCategory } from "./fixtures/options-navigation";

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
      await openOptionsCategory(options, "模型");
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

test("keeps the API key site pin clear of the clear-key action", async ({
  extension,
  providerServer,
}) => {
  await extension.configureProvider(providerServer.primaryUrl);
  await extension.page.goto(`${providerServer.primaryUrl}/basic`);
  const options = await extension.openExtensionPage("options.html");
  try {
    await options.setViewportSize({ width: 1280, height: 900 });
    await extension.page.bringToFront();
    await options.reload();
    await openOptionsCategory(options, "模型");
    const pin = options.locator('.wa-site-toggle[data-site-key="apiKey"]');
    const eye = options.getByRole("button", { name: "显示 API Key", exact: true });
    const clear = options.getByRole("button", { name: "清除 API Key", exact: true });
    await expect(pin).toBeVisible();
    await expect(eye).toBeVisible();
    await expect(clear).toBeVisible();
    const geometry = await clear.evaluate((clearButton) => {
      const root = clearButton.getRootNode();
      if (!(root instanceof ShadowRoot)) return null;
      const pinButton = root.querySelector<HTMLElement>('.wa-site-toggle[data-site-key="apiKey"]');
      const eyeButton = root.querySelector<HTMLElement>('button[aria-label="显示 API Key"]');
      if (!pinButton || !eyeButton) return null;
      const clearBox = clearButton.getBoundingClientRect();
      const pinBox = pinButton.getBoundingClientRect();
      const eyeBox = eyeButton.getBoundingClientRect();
      const hit = root.elementFromPoint(
        clearBox.left + clearBox.width / 2,
        clearBox.top + clearBox.height / 2,
      );
      return {
        pinPosition: getComputedStyle(pinButton).position,
        overlapsEye:
          pinBox.left < eyeBox.right &&
          pinBox.right > eyeBox.left &&
          pinBox.top < eyeBox.bottom &&
          pinBox.bottom > eyeBox.top,
        overlaps:
          pinBox.left < clearBox.right &&
          pinBox.right > clearBox.left &&
          pinBox.top < clearBox.bottom &&
          pinBox.bottom > clearBox.top,
        centerHitsClear: hit === clearButton || clearButton.contains(hit),
      };
    });
    expect(geometry).toEqual({
      pinPosition: "static",
      overlapsEye: false,
      overlaps: false,
      centerHitsClear: true,
    });
    options.once("dialog", (dialog) => void dialog.accept());
    const clearBox = await clear.boundingBox();
    if (!clearBox) throw new Error("Clear API Key button has no geometry");
    await options.mouse.click(clearBox.x + clearBox.width / 2, clearBox.y + clearBox.height / 2);
    await expect(options.getByPlaceholder("已清除，保存后生效")).toBeVisible();
    await expect(pin).toBeVisible();
  } finally {
    await options.close();
  }
});
