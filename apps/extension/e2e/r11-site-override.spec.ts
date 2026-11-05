import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { SettingsSnapshotSchema } from "@web-assist/contracts";
import { expect, test } from "./fixtures/extension";
import { reviewRoot } from "./helpers/r11-visual";
import { textContrast } from "./helpers/text-contrast";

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
      await panel.getByRole("textbox", { name: "主模型", exact: true }).focus();
      await panel.mouse.move(0, 0);
      const labels = panel.locator(".wa-site-toggle:not(:disabled):visible .wa-set-scope-label");
      await expect(labels).toHaveCount(3);
      for (const button of await panel.locator(".wa-site-toggle:not(:disabled):visible").all()) {
        await expect(button).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
        await expect(button).toHaveCSS(
          "color",
          scheme === "light" ? "rgb(82, 82, 91)" : "rgb(180, 180, 187)",
        );
      }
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
        expect((await textContrast(label)).ratio).toBeGreaterThanOrEqual(4.5);
      }
      await scope.hover();
      expect(
        (await textContrast(scope.locator(".wa-set-scope-label"))).ratio,
      ).toBeGreaterThanOrEqual(4.5);
      await scope.focus();
      expect(
        (await textContrast(scope.locator(".wa-set-scope-label"))).ratio,
      ).toBeGreaterThanOrEqual(4.5);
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
    await panel
      .getByRole("navigation", { name: "设置分类" })
      .getByRole("button", { name: "交互", exact: true })
      .click();
    const interactionScope = panel.getByRole("button", {
      name: "此配置仅本站生效：按住 Alt/Option 拖选后立即理解",
      exact: true,
    });
    for (const width of [320, 360, 400]) {
      await panel.setViewportSize({ width, height: 820 });
      await interactionScope.scrollIntoViewIfNeeded();
      await expect(interactionScope).toBeVisible();
      const geometry = await interactionScope.evaluate((button) => {
        const row = button.closest(".wa-capability-row");
        const label = row?.querySelector(".wa-capability-copy");
        if (!row || !label) throw new Error("Missing scope row");
        const rect = button.getBoundingClientRect();
        const rowRect = row.getBoundingClientRect();
        return {
          width: rect.width,
          height: rect.height,
          inRow:
            rect.left >= rowRect.left &&
            rect.right <= rowRect.right &&
            rect.left >= 0 &&
            rect.right <= innerWidth,
          secondRow: rect.top >= label.getBoundingClientRect().bottom,
        };
      });
      expect(geometry.width).toBeGreaterThanOrEqual(24);
      expect(geometry.height).toBeGreaterThanOrEqual(24);
      expect(geometry.inRow).toBe(true);
      expect(geometry.secondRow).toBe(true);
      expect(
        (await textContrast(interactionScope.locator(".wa-set-scope-label"))).ratio,
      ).toBeGreaterThanOrEqual(4.5);
      // SettingsView has no site-agent override callback, so this existing
      // control is genuinely disabled. Check its layout without inventing an action.
      await expect(interactionScope).toBeDisabled();
      await expect(interactionScope).toHaveAttribute("aria-pressed", "false");
      await panel.screenshot({
        path: resolve(directory, `site-scope-interaction-${scheme}-${width}.png`),
      });
    }
    await panel
      .getByRole("navigation", { name: "设置分类" })
      .getByRole("button", { name: "模型", exact: true })
      .click();
  }
});
