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
  await extension.page.setViewportSize({ width: 320, height: 820 });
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
      const sheet = page.locator(".wa-page-panel");
      await expect
        .poll(async () => {
          const box = await sheet.boundingBox();
          return box ? { x: box.x, width: box.width } : null;
        })
        .toEqual({ x: 0, width });
      const sheetBox = await sheet.boundingBox();
      expect(sheetBox).not.toBeNull();
      expect(sheetBox?.x).toBe(0);
      expect(sheetBox?.width).toBe(width);
      expect((sheetBox?.x ?? 0) + (sheetBox?.width ?? 0)).toBeLessThanOrEqual(width);
      const close = page.getByRole("button", { name: "关闭 Web Assist" });
      await expect(close).toBeVisible();
      const closeBox = await close.boundingBox();
      expect((closeBox?.x ?? 0) + (closeBox?.width ?? 0)).toBeLessThanOrEqual(width);
      const titleBox = await panel.locator(".wa-chat-header h1").boundingBox();
      expect(titleBox?.width ?? 0, `header title at ${width}px`).toBeGreaterThanOrEqual(72);
      const emptySubtitle = panel.getByText("我能阅读并操作当前页面。", { exact: true });
      await expect(emptySubtitle).toBeVisible();
      await expect(emptySubtitle).toHaveCSS("font-size", "13px");
      const visibleHeaderButtons = await panel
        .locator(".wa-chat-header .wa-header-actions button:visible")
        .evaluateAll((buttons) => buttons.map((button) => button.getBoundingClientRect().toJSON()));
      expect(visibleHeaderButtons.length).toBeGreaterThan(0);
      expect(visibleHeaderButtons.every((box) => box.width === 28 && box.height === 28)).toBe(true);
      expect(new Set(visibleHeaderButtons.map((box) => Math.round(box.y))).size).toBe(1);
      if (width >= 400) {
        await expect(panel.getByRole("button", { name: "在侧栏输入" })).toBeVisible();
        await expect(panel.locator(".wa-conversation-menu > .wa-header-button")).toBeVisible();
        if (width === 400) {
          const headerGap = await panel.locator(".wa-header-actions").evaluate((actions) => {
            const history = actions.querySelector<HTMLElement>(".wa-conversation-menu");
            const newConversation = actions.querySelector<HTMLElement>(
              ":scope > .wa-header-button",
            );
            if (!history || !newConversation) throw new Error("Header actions missing");
            const historyBox = history.getBoundingClientRect();
            const newConversationBox = newConversation.getBoundingClientRect();
            return newConversationBox.left - historyBox.right;
          });
          expect(headerGap).toBe(4);
        }
      }
      await page.screenshot({ path: resolve(shotDir, `empty-${theme}-${width}.png`) });

      const more = panel.getByRole("button", { name: "更多对话操作" });
      await more.click();
      const menu = page.getByRole("menu", { name: "更多对话操作" });
      await expect
        .poll(() =>
          menu.evaluate((element) =>
            element.getAnimations().every((animation) => animation.playState === "finished"),
          ),
        )
        .toBe(true);
      const menuStyle = await menu.evaluate((element) => {
        const style = getComputedStyle(element);
        const channels = style.backgroundColor.match(/[\d.]+/gu)?.map(Number) ?? [];
        const rows = [...element.querySelectorAll<HTMLElement>(":scope > button")]
          .map((button) => {
            const rect = button.getBoundingClientRect();
            const rowStyle = getComputedStyle(button);
            return {
              fontSize: rowStyle.fontSize,
              fontWeight: rowStyle.fontWeight,
              height: rect.height,
              visible: rect.width > 0 && rect.height > 0,
            };
          })
          .filter((row) => row.visible);
        return {
          width: element.getBoundingClientRect().width,
          alpha: channels.length === 4 ? channels[3] : 1,
          opacity: style.opacity,
          radius: style.borderRadius,
          shadow: style.boxShadow,
          rows,
        };
      });
      expect(menuStyle.width).toBe(216);
      expect(menuStyle.alpha).toBe(1);
      expect(menuStyle.opacity).toBe("1");
      expect(menuStyle.radius).toBe("12px");
      expect(menuStyle.shadow).not.toBe("none");
      expect(new Set(menuStyle.rows.map((row) => row.fontSize))).toEqual(new Set(["13px"]));
      expect(new Set(menuStyle.rows.map((row) => row.fontWeight))).toEqual(new Set(["400"]));
      expect(new Set(menuStyle.rows.map((row) => row.height))).toEqual(new Set([32]));
      expect(await more.evaluate((button) => getComputedStyle(button, "::before").display)).toBe(
        "none",
      );
      if (width < 400) {
        const compactItems = page.locator(".wa-action-popover > .wa-r1-compact-header-item");
        await expect(compactItems).toHaveCount(2);
        await expect(compactItems.nth(0)).toHaveText("切换到侧边栏");
        await expect(compactItems.nth(1)).toHaveText("历史会话");
        await expect(
          page.locator('.wa-action-popover[aria-label="更多对话操作"] > button').nth(2),
        ).toHaveCSS("border-top-style", "solid");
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
        const sendVisual = getComputedStyle(
          root.querySelector<HTMLElement>(".wa-send-button")!,
          "::before",
        );
        const hint = bounds(".wa-composer-hint");
        const placeholder = bounds("textarea");
        return {
          sendInside:
            send.left >= card.left &&
            send.right <= card.right &&
            send.top >= card.top &&
            send.bottom <= card.bottom,
          sendSize: { width: send.width, height: send.height },
          sendVisualSize: {
            width: Number.parseFloat(sendVisual.width),
            height: Number.parseFloat(sendVisual.height),
          },
          hintBelow: hint.top >= card.bottom + 5,
          hintDoesNotOverlapInput: hint.top >= placeholder.bottom,
        };
      });
      expect(geometry).toEqual({
        sendInside: true,
        sendSize: { width: 44, height: 44 },
        sendVisualSize: { width: 32, height: 32 },
        hintBelow: true,
        hintDoesNotOverlapInput: true,
      });
      await page.mouse.move(0, 0);
      await page.screenshot({ path: resolve(shotDir, `input-${theme}-${width}.png`) });

      await more.hover();
      const tip = await more.evaluate((button) => {
        const pseudo = getComputedStyle(button, "::after");
        const pointer = getComputedStyle(button, "::before");
        const canvas = document.createElement("canvas");
        const context = canvas.getContext("2d");
        if (!context) throw new Error("Tooltip measurement canvas unavailable");
        const style = getComputedStyle(button);
        context.font = `${style.getPropertyValue("--wa-font-2xs") || "11px"} ${style.fontFamily}`;
        const width = Math.min(
          Math.ceil(context.measureText(button.dataset.tip ?? "").width) + 16,
          innerWidth - 16,
        );
        const rect = button.getBoundingClientRect();
        const left = rect.left + Number.parseFloat(pseudo.left);
        const top = rect.top + Number.parseFloat(pseudo.top);
        const pointerTop = rect.top + Number.parseFloat(pointer.top);
        const boxHeight =
          Number.parseFloat(pseudo.lineHeight) +
          Number.parseFloat(pseudo.paddingTop) +
          Number.parseFloat(pseudo.paddingBottom);
        return {
          left,
          right: left + width,
          viewport: innerWidth,
          whiteSpace: pseudo.whiteSpace,
          height: boxHeight,
          center: rect.left + rect.width / 2,
          pointerCenter: rect.left + Number.parseFloat(pointer.left),
          top,
          pointerTop,
          pointerHeight: Number.parseFloat(pointer.height),
        };
      });
      expect(tip.left).toBeGreaterThanOrEqual(8);
      expect(tip.right).toBeLessThanOrEqual(tip.viewport - 8);
      expect(tip.whiteSpace).toBe("nowrap");
      expect(tip.height).toBeLessThanOrEqual(28);
      expect(Math.abs(tip.pointerCenter - tip.center)).toBeLessThanOrEqual(0.5);
      expect(tip.pointerTop).toBeLessThanOrEqual(tip.top);
      expect(tip.pointerTop + tip.pointerHeight).toBeGreaterThanOrEqual(tip.top);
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
      await expect(composer.locator(".wa-r9-permission-label")).toHaveText("跟随全局");
      const permissionGeometry = await permission.evaluate((button) => {
        const label = button.querySelector<HTMLElement>(".wa-r9-permission-label");
        const chevron = button.querySelector<HTMLElement>(".wa-r9-chevron");
        if (!label || !chevron) throw new Error("Permission label or chevron missing");
        return {
          labelOverflow: label.scrollWidth - label.clientWidth,
          chevronGap: chevron.getBoundingClientRect().left - label.getBoundingClientRect().right,
          iconWidth: button.querySelector<SVGElement>("svg")?.getBoundingClientRect().width ?? 0,
        };
      });
      expect(permissionGeometry.labelOverflow).toBeLessThanOrEqual(0);
      expect(permissionGeometry.chevronGap).toBeLessThanOrEqual(3);
      expect(permissionGeometry.iconWidth).toBe(14);
      if (width === 400) {
        const typography = await composer.evaluate((root) => {
          const research = root.querySelector<HTMLElement>(".wa-deep-research-toggle");
          const researchLabel = root.querySelector<HTMLElement>(".wa-r9-tool-label");
          const permissionButton = root.querySelector<HTMLElement>(
            ".wa-permission-control .wa-more-button",
          );
          const permissionLabel = root.querySelector<HTMLElement>(".wa-r9-permission-label");
          if (!research || !researchLabel || !permissionButton || !permissionLabel) {
            throw new Error("Composer labels missing");
          }
          const researchStyle = getComputedStyle(researchLabel);
          const permissionStyle = getComputedStyle(permissionLabel);
          const icon = research.querySelector<SVGElement>("svg");
          const shield = permissionButton.querySelector<SVGElement>("svg");
          if (!icon || !shield) throw new Error("Composer icons missing");
          return {
            researchSize: researchStyle.fontSize,
            researchWeight: researchStyle.fontWeight,
            permissionSize: permissionStyle.fontSize,
            permissionWeight: permissionStyle.fontWeight,
            researchColor: researchStyle.color,
            permissionColor: permissionStyle.color,
            shieldGap:
              permissionLabel.getBoundingClientRect().left - shield.getBoundingClientRect().right,
          };
        });
        expect(typography.researchSize).toBe("13px");
        expect(typography.researchWeight).toBe("400");
        expect(typography.permissionSize).toBe("13px");
        expect(typography.permissionWeight).toBe("400");
        expect(typography.researchColor).toBe(typography.permissionColor);
        expect(typography.shieldGap).toBe(4);
      }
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
        const sideSend = await sidepanel.locator(".wa-composer .wa-send-button").boundingBox();
        expect(sideSend).toMatchObject({ width: 32, height: 32 });
        await sidepanel.getByRole("button", { name: "更多对话操作" }).click();
        await sidepanel.getByRole("menuitem", { name: "历史会话" }).click();
        await expect(sidepanel.getByRole("heading", { name: "历史会话" })).toBeVisible();
        await expect(sidepanel.getByRole("button", { name: "返回对话" })).toBeVisible();
        const history = sidepanel.locator(".wa-conversation-popover");
        await expect(history.getByRole("button", { name: "新建会话" })).toBeVisible();
        await expect(history.getByRole("button", { name: "更多历史操作" })).toBeVisible();
        await expect(sidepanel.getByText("这个标签页还没有会话")).toBeVisible();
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
