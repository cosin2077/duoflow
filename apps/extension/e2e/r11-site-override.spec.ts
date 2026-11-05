import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { SettingsSnapshotSchema } from "@web-assist/contracts";
import { expect, test } from "./fixtures/extension";
import { reviewRoot } from "./helpers/r11-visual";

test("R11 site scope remains readable and toggles a persisted real override", async ({
  extension,
  providerServer,
}) => {
  await extension.configureProvider(providerServer.primaryUrl);
  await extension.page.bringToFront();
  const close = extension.page.getByRole("button", { name: "关闭 Web Assist", exact: true });
  if (await close.isVisible()) await close.click();
  const panel = await extension.openExtensionPage("sidepanel.html");
  await panel.getByRole("button", { name: "更多对话操作" }).click();
  await panel.getByRole("menuitem", { name: "设置", exact: true }).click();
  const scope = panel.getByRole("button", { name: "此配置仅本站生效：主模型", exact: true });
  const siteKey = new URL(extension.page.url()).host;
  const readOverride = async () => {
    const settings = SettingsSnapshotSchema.parse(await extension.rpc("settings.get", {}));
    return settings.providers.siteOverrides[siteKey];
  };
  const directory = resolve(reviewRoot, "behavior");
  await mkdir(directory, { recursive: true });
  for (const scheme of ["light", "dark"] as const) {
    await panel.emulateMedia({ colorScheme: scheme });
    for (const width of [320, 360, 400]) {
      await panel.setViewportSize({ width, height: 820 });
      const labels = panel.locator(".wa-site-toggle:not(:disabled):visible .wa-set-scope-label");
      await expect(labels).toHaveCount(3);
      for (const label of await labels.all()) {
        await expect(label).toBeVisible();
        expect(
          await label.evaluate((node) => {
            const button = node.closest("button");
            if (!button) throw new Error("Missing scope button");
            const text = node.getBoundingClientRect();
            const target = button.getBoundingClientRect();
            return (
              text.width >= 36 &&
              text.height >= 12 &&
              target.height >= 32 &&
              text.left >= target.left &&
              text.right <= target.right &&
              target.left >= 0 &&
              target.right <= innerWidth
            );
          }),
        ).toBe(true);
      }
      await expect(scope).toHaveAttribute("aria-pressed", "false");
      await scope.click();
      await expect(scope).toHaveAttribute("aria-pressed", "true");
      await expect.poll(async () => (await readOverride())?.model).toBe("e2e-agent");
      await panel.screenshot({ path: resolve(directory, `site-scope-${scheme}-${width}.png`) });
      await scope.focus();
      await panel.keyboard.press("Space");
      await expect(scope).toHaveAttribute("aria-pressed", "false");
      await expect.poll(async () => (await readOverride())?.model).toBeUndefined();
    }
  }
});
