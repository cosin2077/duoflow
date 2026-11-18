import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures/extension";

test("unconfigured provider onboarding stays centered at narrow sidepanel widths", async ({
  extension,
}, testInfo) => {
  const panel = await extension.openExtensionPage("sidepanel.html");
  await expect(panel.getByRole("button", { name: "连接模型", exact: true })).toBeVisible();
  for (const width of [320, 360, 400]) {
    await panel.setViewportSize({ width, height: 820 });
    const centers = await Promise.all(
      [
        panel.locator(".wa-provider-connect"),
        panel.locator(".wa-provider-connect > button"),
        panel.locator(".wa-onboarding-permissions summary"),
      ].map(async (element) => {
        const bounds = await element.boundingBox();
        if (!bounds) throw new Error("Provider onboarding geometry is unavailable");
        return bounds.x + bounds.width / 2;
      }),
    );
    expect(centers.every((center) => Math.abs(center - width / 2) <= 8)).toBe(true);
    for (const height of [600, 820]) {
      await panel.setViewportSize({ width, height });
      await expect(async () => {
        const scroll = await panel.locator(".wa-message-scroll").boundingBox();
        const onboarding = await panel.locator(".wa-provider-connect").boundingBox();
        if (!scroll || !onboarding) throw new Error("Provider onboarding geometry is unavailable");
        expect(
          Math.abs(onboarding.y + onboarding.height / 2 - (scroll.y + scroll.height / 2)),
        ).toBeLessThanOrEqual(2);
      }).toPass();
    }
    await panel.screenshot({ path: testInfo.outputPath(`onboarding-${width}.png`) });
  }
});

test("native Side execution mode stacks its label above three usable segments from 320 to 600px", async ({
  extension,
}, testInfo) => {
  const panel = await extension.openExtensionPage("sidepanel.html");
  await panel.getByRole("button", { name: "更多对话操作" }).click();
  await panel.getByRole("menuitem", { name: "设置", exact: true }).click();
  await panel
    .getByRole("navigation", { name: "设置分类" })
    .getByRole("button", { name: "Agent 与安全", exact: true })
    .click();
  const mode = panel.locator(
    '.wa-set-body:not([hidden]) .wa-set-field[data-settings-label="工具执行模式"]',
  );
  const labels = ["只读", "按需确认", "自动执行"];

  for (const width of [320, 340, 360, 380, 400, 440, 600]) {
    await panel.setViewportSize({ width, height: 900 });
    for (const theme of ["light", "dark"] as const) {
      await panel.emulateMedia({ colorScheme: theme });
      await expect(mode).toBeVisible();
      const label = mode.locator(".wa-set-field-head > label");
      const labelBox = await label.boundingBox();
      const control = mode.locator(".wa-sidepanel-execution-segments");
      const controlBox = await control.boundingBox();
      const fieldMetrics = await mode.evaluate((element) => {
        const wrapper = element.querySelector<HTMLElement>(".wa-sidepanel-execution-mode");
        if (!wrapper) throw new Error("Execution mode control wrapper is missing");
        const style = getComputedStyle(wrapper);
        return {
          contentWidth:
            wrapper.clientWidth -
            Number.parseFloat(style.paddingLeft) -
            Number.parseFloat(style.paddingRight),
          clientWidth: wrapper.clientWidth,
          paddingLeft: style.paddingLeft,
          paddingRight: style.paddingRight,
          gap: style.gap,
          controlWidth: element
            .querySelector(".wa-sidepanel-execution-segments")
            ?.getBoundingClientRect().width,
        };
      });
      await testInfo.attach(`execution-geometry-${width}-${theme}.json`, {
        body: Buffer.from(JSON.stringify({ labelBox, controlBox, fieldMetrics }, null, 2)),
        contentType: "application/json",
      });
      expect(labelBox).not.toBeNull();
      expect(controlBox).not.toBeNull();
      expect(labelBox!.height).toBeLessThanOrEqual(24);
      expect(controlBox!.y).toBeGreaterThanOrEqual(labelBox!.y + labelBox!.height);
      expect(Math.abs(controlBox!.width - fieldMetrics.contentWidth)).toBeLessThanOrEqual(1);

      const buttons = control.getByRole("button");
      await expect(buttons).toHaveCount(3);
      for (let index = 0; index < labels.length; index += 1) {
        const button = buttons.nth(index);
        await expect(button).toHaveText(labels[index]!);
        await expect(button).toBeVisible();
        await expect(button).toBeEnabled();
        const box = await button.boundingBox();
        expect(box?.width ?? 0).toBeGreaterThanOrEqual(60);
        expect(box?.height ?? 0).toBeGreaterThanOrEqual(28);
      }
    }
  }
});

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
  await expect(panel.getByRole("button", { name: "新建会话" })).toBeVisible();
  for (const width of [320, 360, 400, 480, 600]) {
    await panel.setViewportSize({ width, height: 820 });
    await assertViewport(panel);
    const geometry = await panel.evaluate(() => {
      const header = document
        .querySelector("#root")
        ?.shadowRoot?.querySelector(".wa-chat-header")
        ?.getBoundingClientRect();
      return { height: header?.height ?? 999 };
    });
    expect(geometry.height).toBe(48);
    const controls = await panel.locator(".wa-chat-header button").evaluateAll((buttons) =>
      buttons
        .map((button) => ({
          name: button.getAttribute("aria-label"),
          height: button.getBoundingClientRect().height,
        }))
        .filter((button) => button.height > 0),
    );
    await testInfo.attach(`header-${width}.json`, {
      body: Buffer.from(JSON.stringify(controls, null, 2)),
      contentType: "application/json",
    });
    expect(controls.map((control) => control.name)).toEqual([
      "会话标题：打开历史与重命名",
      "新建会话",
      "打开历史会话",
      "更多对话操作",
    ]);
    expect(controls.every((control) => control.height === 32)).toBe(true);
    await panel.getByRole("button", { name: "更多对话操作" }).click();
    await panel.getByRole("menuitem", { name: "设置" }).click();
    await expect(panel.locator(".wa-settings-sidepanel")).toBeVisible();
    await assertViewport(panel);
    await panel.getByRole("button", { name: "返回对话" }).click();
    await panel.getByRole("button", { name: "更多对话操作" }).click();
    await panel.getByRole("menuitem", { name: "任务" }).click();
    await expect(panel.getByRole("heading", { name: "浏览器任务" })).toBeVisible();
    await assertViewport(panel);
    await panel.getByRole("button", { name: "返回对话" }).click();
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
    const tray = panel.locator(".wa-attachment-tray");
    const trayLayout = await tray.evaluate((element) => {
      const style = getComputedStyle(element);
      return {
        clientWidth: element.clientWidth,
        scrollWidth: element.scrollWidth,
        overflowX: style.overflowX,
        overflowY: style.overflowY,
      };
    });
    expect(trayLayout.scrollWidth).toBeLessThanOrEqual(trayLayout.clientWidth + 1);
    expect(trayLayout.overflowX).toBe("hidden");
    expect(trayLayout.overflowY).toBe("auto");
    const attachmentChips = tray.locator("li");
    await expect(attachmentChips).toHaveCount(6);
    for (const chip of await attachmentChips.all()) {
      await chip.evaluate((element) =>
        element.scrollIntoView({ block: "nearest", inline: "nearest" }),
      );
      const chipBounds = await chip.boundingBox();
      const trayBounds = await tray.boundingBox();
      expect(chipBounds).not.toBeNull();
      expect(trayBounds).not.toBeNull();
      expect(chipBounds?.x).toBeGreaterThanOrEqual((trayBounds?.x ?? 0) - 1);
      expect((chipBounds?.x ?? 0) + (chipBounds?.width ?? 0)).toBeLessThanOrEqual(
        (trayBounds?.x ?? 0) + (trayBounds?.width ?? 0) + 1,
      );
      expect(chipBounds?.y).toBeGreaterThanOrEqual((trayBounds?.y ?? 0) - 1);
      expect((chipBounds?.y ?? 0) + (chipBounds?.height ?? 0)).toBeLessThanOrEqual(
        (trayBounds?.y ?? 0) + (trayBounds?.height ?? 0) + 1,
      );
    }
    await tray.evaluate((element) => {
      element.scrollTop = 0;
    });
    await panel.screenshot({ path: testInfo.outputPath(`attachments-${width}.png`) });
  }
  await panel.getByRole("button", { name: "移除附件 照片.png" }).click();
  await expect(panel.getByRole("img", { name: "照片.png" })).toHaveCount(0);
  await panel.getByRole("button", { name: "会话标题：打开历史与重命名" }).click();
  await expect(panel.getByRole("dialog", { name: "历史会话" })).toBeVisible();
  for (const width of [320, 360, 400, 480, 600]) {
    await panel.setViewportSize({ width, height: 820 });
    await assertViewport(panel);
    const popover = panel.locator(".wa-conversation-popover");
    await popover.evaluate((element) =>
      Promise.all(element.getAnimations().map((animation) => animation.finished)),
    );
    const bounds = await popover.boundingBox();
    expect(bounds?.x).toBeGreaterThanOrEqual(0);
    expect(bounds && Math.round(bounds.x + bounds.width)).toBe(width);
  }
  await panel.keyboard.press("Escape");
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
  await panel.getByRole("button", { name: "更多对话操作" }).click();
  await panel.getByRole("menuitem", { name: "设置" }).click();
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
