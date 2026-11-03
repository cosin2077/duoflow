import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures/extension";

test("slash menu stays input-card width and switches to two-line rows at 320px", async ({
  extension,
  providerServer,
}) => {
  await extension.configureProvider(providerServer.primaryUrl);
  const panel = await extension.openExtensionPage("sidepanel.html");
  await panel.setViewportSize({ width: 320, height: 820 });
  const input = panel.locator(".wa-composer textarea");
  await expect(input).toBeVisible();
  await input.fill("/co");
  const menu = panel.getByRole("listbox", { name: "斜杠命令" });
  await expect(menu).toBeVisible();
  await expect(panel.locator(".wa-composer-ghost")).toContainText("mpact");
  const widths = await panel.evaluate(() => {
    const root = document.querySelector("#root")?.shadowRoot;
    const card = root?.querySelector(".wa-composer-card");
    const suggestions = root?.querySelector(".wa-slash");
    const row = root?.querySelector(".wa-slash-opt");
    const label = row?.querySelector(".wa-slash-name")?.getBoundingClientRect();
    const description = row?.querySelector(".wa-slash-description")?.getBoundingClientRect();
    if (!card || !suggestions || !row || !label || !description) return null;
    return {
      card: Math.round(card.getBoundingClientRect().width),
      menu: Math.round(suggestions.getBoundingClientRect().width),
      twoLines: description.top > label.bottom,
    };
  });
  expect(widths?.menu).toBe(widths?.card);
  expect(widths?.twoLines).toBe(true);
  await input.press("ArrowRight");
  await expect(input).toHaveValue("/compact ");
  await expect(menu).toHaveCount(0);
});

async function assertViewport(page: Page) {
  const overflow = await page.evaluate(() => {
    const failures: string[] = [];
    const walk = (root: Document | ShadowRoot) => {
      for (const element of root.querySelectorAll<HTMLElement>("*")) {
        const rect = element.getBoundingClientRect();
        // Strip contents may be offscreen; their scroll containers must still fit the viewport.
        if (
          rect.width &&
          rect.height &&
          rect.right > innerWidth + 1 &&
          !element.closest(
            ".wa-attachment-tray li, .wa-settings-category-nav button, .wa-run-summary button",
          )
        ) {
          failures.push(`${element.tagName}.${element.className}: ${Math.round(rect.right)}`);
        }
        if (element.shadowRoot) walk(element.shadowRoot);
      }
    };
    walk(document);
    return { failures, scroll: document.documentElement.scrollWidth > innerWidth };
  });
  expect(overflow.failures).toEqual([]);
  expect(overflow.scroll).toBe(false);
}

test("native extension page keeps header, attachments, settings and tasks inside five narrow widths", async ({
  extension,
  providerServer,
}, testInfo) => {
  test.setTimeout(120_000);
  providerServer.agentResponder = ({ prompt }) =>
    prompt.startsWith("NARROW_RUNNING") ? { hold: true, progress: "正在分析页面结构…" } : undefined;
  await extension.configureProvider(providerServer.primaryUrl);
  const panel = await extension.openExtensionPage("sidepanel.html");
  panel.setDefaultTimeout(10_000);
  await extension.page.bringToFront();
  const nav = panel.getByRole("navigation", { name: "Web Assist 导航" });
  await expect(panel.getByRole("button", { name: "新建会话" })).toBeVisible();
  for (const width of [320, 360, 400, 480, 600]) {
    await panel.setViewportSize({ width, height: 820 });
    await assertViewport(panel);
    const geometry = await panel.evaluate(() => {
      const nav = document
        .querySelector("#root")
        ?.shadowRoot?.querySelector(".wa-extension-nav")
        ?.getBoundingClientRect();
      const header = document
        .querySelector("#root")
        ?.shadowRoot?.querySelector(".wa-chat-header")
        ?.getBoundingClientRect();
      return {
        height: (nav?.height ?? 999) + (header?.height ?? 999),
        gap: (header?.top ?? 999) - (nav?.bottom ?? 0),
      };
    });
    expect(geometry.height).toBeLessThanOrEqual(80);
    expect(geometry.gap).toBe(0);
    const controls = await nav
      .locator(":scope > button, .wa-header-actions > button, .wa-header-actions > div > button")
      .evaluateAll((buttons) =>
        buttons.map((button) => ({
          name: button.getAttribute("aria-label"),
          width: button.getBoundingClientRect().width,
          height: button.getBoundingClientRect().height,
          left: button.getBoundingClientRect().left,
        })),
      );
    await testInfo.attach(`header-${width}.json`, {
      body: Buffer.from(JSON.stringify(controls, null, 2)),
      contentType: "application/json",
    });
    expect(controls).toHaveLength(7);
    expect(controls.every((control) => control.width === 32 && control.height === 32)).toBe(true);
    expect(controls.map((control) => control.name)).toEqual([
      "对话",
      "打开设置",
      "任务",
      "源码",
      "新建会话",
      "历史",
      "更多对话操作",
    ]);
    expect(controls.map((control) => control.left)).toEqual(
      controls.map((control) => control.left).sort((a, b) => a - b),
    );
    await nav.getByRole("button", { name: "打开设置" }).click();
    await expect(panel.locator(".wa-settings-sidepanel")).toBeVisible();
    await assertViewport(panel);
    await nav.getByRole("button", { name: "任务", exact: true }).click();
    await expect(panel.getByRole("heading", { name: "浏览器任务" })).toBeVisible();
    await assertViewport(panel);
    await nav.getByRole("button", { name: "对话", exact: true }).click();
  }
  await panel.locator('.wa-composer input[type="file"]').setInputFiles([
    {
      name: "照片.png",
      mimeType: "image/png",
      buffer: Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII=",
        "base64",
      ),
    },
    ...Array.from({ length: 5 }, (_, index) => ({
      name: `很长的附件文件名称-${index}.txt`,
      mimeType: "text/plain",
      buffer: Buffer.from(`layout fixture ${index}`),
    })),
  ]);
  await expect(panel.getByRole("img", { name: "照片.png" })).toBeVisible();
  for (const width of [320, 360, 400, 480, 600]) {
    await panel.setViewportSize({ width, height: 820 });
    await assertViewport(panel);
    const rows = await panel
      .locator(".wa-attachment-tray li")
      .evaluateAll(
        (items) => new Set(items.map((item) => Math.round(item.getBoundingClientRect().top))).size,
      );
    expect(rows).toBe(1);
    await panel.screenshot({ path: testInfo.outputPath(`attachments-${width}.png`) });
  }
  await panel.getByRole("button", { name: "移除附件 照片.png" }).click();
  await expect(panel.getByRole("img", { name: "照片.png" })).toHaveCount(0);
  await panel.getByRole("button", { name: "会话标题：打开历史与重命名" }).click();
  await expect(panel.getByRole("dialog", { name: "工作台" })).toBeVisible();
  for (const width of [320, 360, 400, 480, 600]) {
    await panel.setViewportSize({ width, height: 820 });
    await assertViewport(panel);
    const popover = panel.locator(".wa-conversation-popover");
    await popover.evaluate((element) =>
      Promise.all(element.getAnimations().map((animation) => animation.finished)),
    );
    const bounds = await popover.boundingBox();
    expect(bounds?.x).toBeGreaterThanOrEqual(0);
    expect(bounds && Math.round(bounds.x + bounds.width)).toBe(width - 8);
  }
  await panel.getByRole("button", { name: "关闭工作台" }).click();
  const removers = panel.getByRole("button", { name: /^移除附件 /u });
  while (await removers.count()) {
    const before = await removers.count();
    await removers.first().click();
    await expect(removers).toHaveCount(before - 1);
  }
  await panel
    .getByRole("combobox", { name: "给 Agent 的指令" })
    .fill("NARROW_RUNNING 请总结这段很长的页面内容，并列出需要关注的要点");
  await panel.getByRole("button", { name: "发送指令", exact: true }).click();
  await expect(panel.getByText("正在分析页面结构…", { exact: true })).toBeVisible();
  // Handoff ownership may hide the composer in the isolated extension-page harness.
  // Measure the real running/handoff layout; composer geometry has its own Chromium test.
  for (const width of [320, 360, 400, 480, 600]) {
    await panel.setViewportSize({ width, height: 820 });
    await assertViewport(panel);
    await panel.screenshot({ path: testInfo.outputPath(`running-${width}.png`) });
  }
  await panel
    .getByRole("button", { name: /^停止(当前)?任务$/u })
    .first()
    .click();
  await panel
    .getByRole("alertdialog", { name: "停止当前任务？" })
    .getByRole("button", { name: "确认停止", exact: true })
    .click();
  await expect(panel.getByRole("button", { name: "停止任务", exact: true })).toHaveCount(0);
  delete providerServer.agentResponder;
});

test("320px configured API Key placeholder is fully readable", async ({
  extension,
  providerServer,
}, testInfo) => {
  await extension.configureProvider(providerServer.primaryUrl);
  const panel = await extension.openExtensionPage("sidepanel.html");
  await panel.setViewportSize({ width: 320, height: 820 });
  await panel
    .getByRole("navigation", { name: "Web Assist 导航" })
    .getByRole("button", { name: "打开设置", exact: true })
    .click();
  const key = panel.locator("#wa-provider-api-key");
  await expect(key).toBeVisible();
  const metrics = await key.evaluate((input: HTMLInputElement) => {
    const style = getComputedStyle(input);
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Canvas text measurement unavailable");
    context.font = style.font;
    const spacing = Number.parseFloat(style.letterSpacing) || 0;
    return {
      placeholder: input.placeholder,
      text:
        context.measureText(input.placeholder).width +
        Math.max(0, input.placeholder.length - 1) * spacing,
      available:
        input.clientWidth -
        Number.parseFloat(style.paddingLeft) -
        Number.parseFloat(style.paddingRight),
    };
  });
  await testInfo.attach("key-320-metrics.json", {
    body: Buffer.from(JSON.stringify(metrics, null, 2)),
    contentType: "application/json",
  });
  expect(metrics.placeholder).toBe("已配置");
  expect(metrics.text).toBeLessThanOrEqual(metrics.available);
  await key.screenshot({ path: testInfo.outputPath("key-320.png") });
});
