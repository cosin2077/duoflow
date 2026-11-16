import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { type ExtensionHarness, expect, test } from "./fixtures/extension";
import { openOptionsCategory } from "./fixtures/options-navigation";

async function capture(page: import("@playwright/test").Page, name: string) {
  const directory = "/tmp/r4a-artifacts/shots";
  await mkdir(directory, { recursive: true });
  await page.screenshot({ path: join(directory, name) });
}

/**
 * 走生产通道触发页面 toast：background 的 chrome.tabs.sendMessage 由
 * entrypoints/content.content/index.ts 的 onMessage 消费后 publishShellCommand。
 * 页面 window 上的同名 CustomEvent 已不再有任何监听器，伪造它必然超时。
 */
async function sendShellNotifications(
  extension: ExtensionHarness,
  kind: "info" | "success" | "warning" | "error",
  prefix: string,
  count: number,
) {
  const pageUrl = extension.page.url();
  const worker = await extension.worker();
  await worker.evaluate(
    async (options) => {
      const tab = (await chrome.tabs.query({})).find(
        (candidate) => candidate.url === options.pageUrl,
      );
      if (tab?.id === undefined) throw new Error("E2E tab is missing");
      for (let index = 0; index < options.count; index += 1) {
        await chrome.tabs.sendMessage(tab.id, {
          type: "web-assist.shell.notify",
          kind: options.kind,
          message: `${options.prefix}${index}`,
        });
      }
    },
    { kind, prefix, count, pageUrl },
  );
}

test("toast collapse row accepts a real pointer click without leaking it to the page", async ({
  extension,
  providerServer,
}) => {
  await extension.page.goto(`${providerServer.primaryUrl}/basic`);
  await extension.page.getByRole("button", { name: "打开 Web Assist" }).waitFor();
  await sendShellNotifications(extension, "info", "R4A toast ", 5);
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
    await sendShellNotifications(extension, "warning", "R4A ", 5);
    await expect(extension.page.locator(".wa-page-toast-more")).toBeVisible();
    await expect(extension.page.locator(".wa-page-toast.is-warning")).toHaveCount(3);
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
  await sendShellNotifications(extension, "info", "R4A dark ", 5);
  await expect(extension.page.locator(".wa-page-toast-more")).toBeVisible();
  const stack = await extension.page.locator(".wa-page-toasts").boundingBox();
  expect(stack?.x).toBeGreaterThanOrEqual(0);
  expect((stack?.x ?? 0) + (stack?.width ?? 361)).toBeLessThanOrEqual(360);
  await capture(extension.page, "toast-360-dark.png");
});

test("options save toast remains fixed while the options body is scrolled", async ({
  extension,
}) => {
  const options = await extension.openExtensionPage("options.html");
  try {
    await options.setViewportSize({ width: 1280, height: 600 });
    await openOptionsCategory(options, "交互");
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
        scrollTop: document.scrollingElement?.scrollTop ?? 0,
      };
    });
    expect(geometry.position).toBe("fixed");
    expect(geometry.scrollTop).toBeGreaterThan(0);
    expect(geometry.top).toBeGreaterThanOrEqual(0);
    expect(geometry.bottom).toBeLessThanOrEqual(geometry.viewportHeight);
    await capture(options, "options-save-scrolled.png");
  } finally {
    await options.close();
  }
});

test("side-panel conversation reflects permission without a redundant success toast", async ({
  extension,
  providerServer,
}) => {
  await extension.configureProvider(providerServer.primaryUrl);
  await extension.page.goto(`${providerServer.primaryUrl}/basic`);
  const panel = await extension.openExtensionPage("sidepanel.html");
  expect(
    await panel.evaluate(
      async () => (await chrome.tabs.query({ active: true, currentWindow: true }))[0]?.url,
    ),
  ).toBe(extension.page.url());
  await panel.emulateMedia({ reducedMotion: "reduce" });
  await extension.page.bringToFront();
  try {
    await expect(panel.getByRole("button", { name: "切换到当前网页" })).toContainText(
      await extension.page.title(),
    );
    const continueHere = panel.getByRole("button", { name: "在这里继续" });
    if (await continueHere.isVisible()) await continueHere.click();
    await panel.locator(".wa-permission-control button").click();
    await panel.getByRole("menuitemradio", { name: "只读" }).click();
    await expect(panel.locator(".wa-permission-control button")).toContainText("只读");
    await expect(panel.locator(".wa-page-toasts").getByText("会话权限已更新")).toHaveCount(0);
    await capture(panel, "sidepanel-toast-live.png");
  } finally {
    await panel.close();
  }
});
