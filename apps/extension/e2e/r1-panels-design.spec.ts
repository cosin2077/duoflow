import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { expect, test } from "./fixtures/extension";

const shotDir = "/root/worktrees/t98-shots/r1-panels";

test("R1 panel geometry and approved narrow history layout", async ({
  extension,
  providerServer,
}) => {
  test.setTimeout(180_000);
  await mkdir(shotDir, { recursive: true });
  await extension.configureProvider(providerServer.primaryUrl);
  await extension.page.goto(`${providerServer.primaryUrl}/basic`);
  await extension.page.getByRole("button", { name: "打开 Web Assist" }).click();
  const page = extension.page;
  const panel = page.getByRole("region", { name: "Web Assist 对话" });

  for (const width of [320, 360, 400]) {
    for (const theme of ["light", "dark"] as const) {
      await page.setViewportSize({ width, height: 820 });
      await page.emulateMedia({ colorScheme: theme });
      await expect(panel).toBeVisible();
      await page.mouse.move(0, 0);
      const titleBox = await panel.locator(".wa-chat-header h1").boundingBox();
      expect(titleBox?.width ?? 0, `header title at ${width}px`).toBeGreaterThanOrEqual(72);
      const visibleHeaderButtons = await panel
        .locator(".wa-chat-header .wa-header-actions button:visible")
        .evaluateAll((buttons) => buttons.map((button) => button.getBoundingClientRect().toJSON()));
      expect(visibleHeaderButtons.length).toBeGreaterThan(0);
      expect(visibleHeaderButtons.every((box) => box.width === 28 && box.height === 28)).toBe(true);
      expect(new Set(visibleHeaderButtons.map((box) => Math.round(box.y))).size).toBe(1);
      if (width >= 400) {
        await expect(panel.getByRole("button", { name: "在侧栏输入" })).toBeVisible();
        await expect(panel.locator(".wa-conversation-menu > .wa-header-button")).toBeVisible();
      }
      await page.screenshot({ path: resolve(shotDir, `empty-${theme}-${width}.png`) });

      const more = panel.getByRole("button", { name: "更多对话操作" });
      await more.click();
      if (width < 400) {
        const compactItems = page.locator(".wa-action-popover > .wa-r1-compact-header-item");
        await expect(compactItems).toHaveCount(2);
        await expect(compactItems.nth(0)).toContainText(/侧边栏|侧栏/u);
        await expect(compactItems.nth(1)).toHaveText("历史会话");
        await expect(page.getByRole("menuitem", { name: "停靠面板" })).toBeVisible();
      }
      await page.screenshot({ path: resolve(shotDir, `more-${theme}-${width}.png`) });
      if (width < 400) {
        await page.getByRole("menuitem", { name: "历史会话" }).click();
        await expect(page.getByRole("dialog", { name: "工作台" })).toBeVisible();
        await page.getByRole("button", { name: "关闭工作台" }).click();
      } else {
        await more.click();
      }

      const composer = panel.locator(".wa-composer");
      const input = composer.getByRole("combobox", { name: "给 Agent 的指令" });
      await input.fill("检查紧凑输入布局");
      const geometry = await composer.evaluate((root) => {
        const bounds = (selector: string) => {
          const element = root.querySelector<HTMLElement>(selector);
          if (!element) throw new Error(`Missing geometry target: ${selector}`);
          return element.getBoundingClientRect();
        };
        const card = bounds(".wa-composer-card");
        const send = bounds(".wa-send-button");
        const hint = bounds(".wa-composer-hint");
        const placeholder = bounds("textarea");
        return {
          sendInside:
            send.left >= card.left &&
            send.right <= card.right &&
            send.top >= card.top &&
            send.bottom <= card.bottom,
          hintBelow: hint.top >= card.bottom + 5,
          hintDoesNotOverlapInput: hint.top >= placeholder.bottom,
        };
      });
      expect(geometry).toEqual({
        sendInside: true,
        hintBelow: true,
        hintDoesNotOverlapInput: true,
      });
      await page.screenshot({ path: resolve(shotDir, `input-${theme}-${width}.png`) });

      await more.hover();
      const tip = await more.evaluate((button) => {
        const pseudo = getComputedStyle(button, "::after");
        const canvas = document.createElement("canvas");
        const context = canvas.getContext("2d");
        if (!context) throw new Error("Tooltip measurement canvas unavailable");
        const style = getComputedStyle(button);
        context.font = `${style.getPropertyValue("--wa-font-2xs") || "11px"} ${style.fontFamily}`;
        const width = Math.min(
          Math.ceil(context.measureText(button.dataset.tip ?? "").width) + 16,
          innerWidth - 16,
        );
        const left = button.getBoundingClientRect().left + Number.parseFloat(pseudo.left);
        return { left, right: left + width, viewport: innerWidth };
      });
      expect(tip.left).toBeGreaterThanOrEqual(7);
      expect(tip.right).toBeLessThanOrEqual(tip.viewport - 7);
      await page.screenshot({ path: resolve(shotDir, `tooltip-${theme}-${width}.png`) });
      await page.mouse.move(0, 0);

      const permission = composer.locator(".wa-permission-control > .wa-action-menu > button");
      await permission.hover();
      const permissionTip = await permission.evaluate((button) => {
        const pseudo = getComputedStyle(button, "::after");
        const style = getComputedStyle(button);
        const context = document.createElement("canvas").getContext("2d");
        if (!context) throw new Error("Tooltip measurement canvas unavailable");
        context.font = `${style.getPropertyValue("--wa-font-2xs") || "11px"} ${style.fontFamily}`;
        const width = Math.min(
          Math.ceil(context.measureText(button.dataset.tip ?? "").width) + 16,
          innerWidth - 16,
        );
        const rect = button.getBoundingClientRect();
        const left = rect.left + Number.parseFloat(pseudo.left);
        const textarea = button.closest(".wa-composer")?.querySelector("textarea");
        if (!textarea) throw new Error("Composer textarea missing");
        return {
          left,
          right: left + width,
          top: rect.top + Number.parseFloat(pseudo.top),
          textareaBottom: textarea.getBoundingClientRect().bottom,
          viewport: innerWidth,
        };
      });
      expect(permissionTip.left).toBeGreaterThanOrEqual(7);
      expect(permissionTip.right).toBeLessThanOrEqual(permissionTip.viewport - 7);
      expect(permissionTip.top).toBeGreaterThan(permissionTip.textareaBottom);
      await page.screenshot({ path: resolve(shotDir, `permission-tip-${theme}-${width}.png`) });
      await page.mouse.move(0, 0);
    }
  }

  const sidepanel = await extension.openExtensionPage("sidepanel.html");
  try {
    for (const width of [320, 360, 400]) {
      for (const theme of ["light", "dark"] as const) {
        await sidepanel.setViewportSize({ width, height: 820 });
        await sidepanel.emulateMedia({ colorScheme: theme });
        await sidepanel.getByRole("button", { name: "更多对话操作" }).click();
        await sidepanel.getByRole("menuitem", { name: "历史会话" }).click();
        await expect(sidepanel.getByRole("heading", { name: "历史会话" })).toBeVisible();
        await expect(sidepanel.getByRole("button", { name: "返回对话" })).toBeVisible();
        await expect(sidepanel.getByText("这个标签页还没有会话")).toBeVisible();
        const history = sidepanel.locator(".wa-conversation-popover");
        await expect
          .poll(() =>
            history.evaluate((root) =>
              root.getAnimations().every((animation) => animation.playState === "finished"),
            ),
          )
          .toBe(true);
        const lefts = await history.evaluate((root) => {
          const title = root.querySelector<HTMLElement>(".wa-conversation-popover-title");
          const search = root.querySelector<HTMLElement>(".wa-conversation-tools");
          const searchInput = root.querySelector<HTMLElement>(".wa-conversation-search");
          if (!title || !search || !searchInput)
            throw new Error("History header or search controls missing");
          return {
            title: title.getBoundingClientRect().left,
            search: search.getBoundingClientRect().left,
            input: searchInput.getBoundingClientRect().left,
          };
        });
        expect(lefts.search).toBeCloseTo(lefts.title, 0);
        expect(lefts.input - lefts.title).toBeCloseTo(16, 0);
        await sidepanel.screenshot({ path: resolve(shotDir, `history-${theme}-${width}.png`) });
        await sidepanel.getByRole("button", { name: "返回对话" }).click();
        await expect(sidepanel.getByRole("region", { name: "Web Assist 对话" })).toBeVisible();
      }
    }
  } finally {
    await sidepanel.close();
  }
});
