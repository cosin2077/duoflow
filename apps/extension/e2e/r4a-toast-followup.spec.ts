import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "./fixtures/extension";

async function capture(page: import("@playwright/test").Page, name: string) {
  const directory = "/tmp/r4a-artifacts/shots";
  await mkdir(directory, { recursive: true });
  await page.screenshot({ path: join(directory, name) });
}

test("toast collapse row accepts a real pointer click without leaking it to the page", async ({
  extension,
  providerServer,
}) => {
  await extension.page.goto(`${providerServer.primaryUrl}/basic`);
  await extension.page.getByRole("button", { name: "打开 Web Assist" }).waitFor();
  for (let index = 0; index < 5; index += 1) {
    await extension.page.evaluate((n) => {
      window.dispatchEvent(
        new CustomEvent("web-assist:shell-command", {
          detail: { type: "web-assist.shell.notify", kind: "info", message: `R4A toast ${n}` },
        }),
      );
    }, index);
  }
  const more = extension.page.locator(".wa-page-toast-more");
  await expect(more).toContainText("还有 2 条通知");
  const before = await more.evaluate((element) => ({
    pointerEvents: getComputedStyle(element).pointerEvents,
    buttonPointerEvents: (() => {
      const button = element.querySelector("button");
      if (!button) throw new Error("Collapsed clear button is missing");
      return getComputedStyle(button).pointerEvents;
    })(),
  }));
  expect(before).toEqual({ pointerEvents: "auto", buttonPointerEvents: "auto" });
  await more.getByRole("button", { name: "全部清除" }).click();
  await expect(extension.page.locator(".wa-page-toast")).toHaveCount(0);
});

for (const width of [320, 360, 600]) {
  test(`toast viewport has no horizontal overflow at ${width}px`, async ({
    extension,
    providerServer,
  }) => {
    await extension.page.setViewportSize({ width, height: 760 });
    await extension.page.goto(`${providerServer.primaryUrl}/basic`);
    await extension.page.getByRole("button", { name: "打开 Web Assist" }).waitFor();
    for (let index = 0; index < 5; index += 1) {
      await extension.page.evaluate((n) => {
        window.dispatchEvent(
          new CustomEvent("web-assist:shell-command", {
            detail: { type: "web-assist.shell.notify", kind: "info", message: `R4A ${n}` },
          }),
        );
      }, index);
    }
    await expect(extension.page.locator(".wa-page-toast-more")).toBeVisible();
    const geometry = await extension.page.evaluate(() => ({
      viewport: innerWidth,
      document: document.documentElement.scrollWidth,
    }));
    const stack = await extension.page.locator(".wa-page-toasts").boundingBox();
    expect(geometry.document).toBe(geometry.viewport);
    expect(stack?.x).toBeGreaterThanOrEqual(0);
    expect((stack?.x ?? 0) + (stack?.width ?? width + 1)).toBeLessThanOrEqual(width);
    await capture(extension.page, `toast-${width}-light.png`);
  });
}

test("360px page toast stack uses dark tokens without horizontal overflow", async ({
  extension,
  providerServer,
}) => {
  await extension.page.setViewportSize({ width: 360, height: 760 });
  await extension.page.emulateMedia({ colorScheme: "dark" });
  await extension.page.goto(`${providerServer.primaryUrl}/basic`);
  await extension.page.getByRole("button", { name: "打开 Web Assist" }).waitFor();
  for (let index = 0; index < 5; index += 1) {
    await extension.page.evaluate((n) => {
      window.dispatchEvent(
        new CustomEvent("web-assist:shell-command", {
          detail: { type: "web-assist.shell.notify", kind: "warning", message: `R4A dark ${n}` },
        }),
      );
    }, index);
  }
  await expect(extension.page.locator(".wa-page-toast-more")).toBeVisible();
  const stack = await extension.page.locator(".wa-page-toasts").boundingBox();
  expect(stack?.x).toBeGreaterThanOrEqual(0);
  expect((stack?.x ?? 0) + (stack?.width ?? 361)).toBeLessThanOrEqual(360);
  await capture(extension.page, "toast-360-dark.png");
});

test("options save toast remains fixed while the options document is scrolled", async ({
  extension,
}) => {
  const options = await extension.openExtensionPage("options.html");
  try {
    const shortcut = options.getByLabel("面板快捷键");
    await shortcut.scrollIntoViewIfNeeded();
    await shortcut.fill("alt+z");
    await shortcut.blur();
    const toast = options.locator(".wa-toast-placement-settings .wa-page-toast");
    await expect(toast).toBeVisible();
    const geometry = await toast.evaluate((element) => {
      const viewport = element.closest<HTMLElement>(".wa-page-toasts");
      if (!viewport) throw new Error("Settings toast viewport is missing");
      const bounds = viewport.getBoundingClientRect();
      return {
        position: getComputedStyle(viewport).position,
        top: bounds.top,
        bottom: bounds.bottom,
        viewportHeight: innerHeight,
        scrollY,
      };
    });
    expect(geometry.position).toBe("fixed");
    expect(geometry.scrollY).toBeGreaterThan(0);
    expect(geometry.top).toBeGreaterThanOrEqual(0);
    expect(geometry.bottom).toBeLessThanOrEqual(geometry.viewportHeight);
    await capture(options, "options-save-scrolled.png");
  } finally {
    await options.close();
  }
});

test("side-panel conversation shows a toast after saving conversation permission", async ({
  extension,
  providerServer,
}) => {
  await extension.configureProvider(providerServer.primaryUrl);
  await extension.page.goto(`${providerServer.primaryUrl}/basic`);
  const panel = await extension.openExtensionPage("sidepanel.html");
  await panel.emulateMedia({ reducedMotion: "reduce" });
  await extension.page.bringToFront();
  try {
    const continueHere = panel.getByRole("button", { name: "在这里继续" });
    if (await continueHere.isVisible()) await continueHere.click();
    await panel.locator(".wa-permission-control button").click();
    await panel.getByRole("menuitemradio", { name: "只读" }).click();
    const stack = panel.locator(".wa-page-toasts");
    await expect(stack.getByText("会话权限已更新")).toBeVisible();
    await capture(panel, "sidepanel-toast-live.png");
  } finally {
    await panel.close();
  }
});
