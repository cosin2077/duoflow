import { PRODUCT_NAME } from "@web-assist/brand";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import type { AgentBehaviorSettings } from "@web-assist/contracts";
import { type ExtensionHarness, expect, test } from "./fixtures/extension";
import { isolateSidepanelEditorPort } from "./fixtures/sidepanel-editor";

const screenshots = resolve(process.env.WA_TOAST_SCREENSHOTS ?? "../../docs/reviews/r7-p4");
type Kind = "info" | "success" | "warning" | "error";

async function notify(extension: ExtensionHarness, kind: Kind, messages: string[]) {
  await (await extension.worker()).evaluate(
    async ({ pageUrl, kind, messages }) => {
      const tab = (await chrome.tabs.query({})).find((candidate) => candidate.url === pageUrl);
      if (tab?.id === undefined) throw new Error("R7 test tab missing");
      for (const message of messages)
        await chrome.tabs.sendMessage(tab.id, { type: "web-assist.shell.notify", kind, message });
    },
    { pageUrl: extension.page.url(), kind, messages },
  );
}

for (const colorScheme of ["light", "dark"] as const) {
  for (const width of [320, 360, 600]) {
    test(`page toast placement, tokens and overflow: ${width} ${colorScheme}`, async ({
      extension,
      providerServer,
    }) => {
      const page = extension.page;
      await page.setViewportSize({ width, height: 760 });
      await page.emulateMedia({ colorScheme });
      await extension.configureProvider(providerServer.primaryUrl);
      await page.goto(`${providerServer.primaryUrl}/basic`);
      const launcher = page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` });
      await launcher.waitFor();
      await notify(extension, "error", [
        "页面脚本执行失败",
        "当前网页不支持该操作",
        "已开始朗读",
        "已高亮选中文本",
        "Agent 任务已完成",
      ]);
      const stack = page.locator(".wa-page-toasts");
      await expect(stack.locator(".wa-page-toast-more")).toContainText("还有 2 条通知");
      await expect(stack.locator(".wa-page-toast")).toHaveCount(3);
      // Wait for actual CSS animations, rather than disabling them for screenshots.
      await stack.evaluate(async (element) => {
        await Promise.all(
          element
            .getAnimations({ subtree: true })
            .map((animation) => animation.finished.catch(() => {})),
        );
      });
      const closed = await stack.boundingBox();
      expect(closed).not.toBeNull();
      expect(closed?.x).toBeCloseTo(width - Math.min(360, width - 32) - 16, 0);
      expect(closed?.y).toBeCloseTo(12, 0);
      await mkdir(screenshots, { recursive: true });
      await page.screenshot({
        path: resolve(screenshots, `page-closed-${width}-${colorScheme}.png`),
      });
      const fab = await launcher.boundingBox();
      expect(fab?.y).toBeGreaterThan((closed?.y ?? 0) + (closed?.height ?? 0));
      await launcher.click();
      const panel = page.locator(".wa-page-panel");
      const panelStack = panel.locator(".wa-toast-placement-page-panel");
      await expect(panelStack.locator(".wa-page-toast")).toHaveCount(3);
      await panel.evaluate(async (element) => {
        await Promise.all(
          element
            .getAnimations({ subtree: true })
            .map((animation) => animation.finished.catch(() => {})),
        );
      });
      const layout = await panelStack.evaluate((element) => {
        const panel = element.closest(".wa-page-panel");
        const composer = panel?.querySelector(".wa-composer-card");
        const header = panel?.querySelector(".wa-chat-header")?.getBoundingClientRect();
        if (!panel || !composer) throw new Error("Panel composer missing");
        const p = panel.getBoundingClientRect(),
          c = composer.getBoundingClientRect(),
          t = element.getBoundingClientRect();
        const toast = element.querySelector(".wa-page-toast");
        const close = element.querySelector(".wa-page-toast-close");
        if (!toast || !close) throw new Error("Toast controls missing");
        const style = getComputedStyle(toast);
        return {
          contained:
            t.left >= p.left && t.right <= p.right && t.top >= p.top && t.bottom <= p.bottom,
          belowHeader: t.top >= (header?.bottom ?? p.top),
          aboveComposer: t.bottom < c.top,
          documentWidth: document.documentElement.scrollWidth,
          viewport: innerWidth,
          radius: style.borderRadius,
          padding: style.padding,
          close: {
            width: close.getBoundingClientRect().width,
            height: close.getBoundingClientRect().height,
          },
          moreBackground: getComputedStyle(element.querySelector(".wa-page-toast-more") as Element)
            .backgroundColor,
        };
      });
      expect(layout.contained).toBe(true);
      expect(layout.belowHeader).toBe(true);
      expect(layout.aboveComposer).toBe(true);
      expect(layout.documentWidth).toBe(layout.viewport);
      expect(layout.radius).toBe("12px");
      expect(layout.padding).toBe("12px 8px 12px 12px");
      expect(layout.close).toEqual({ width: 28, height: 28 });
      if (colorScheme === "dark") {
        const channels = layout.moreBackground.match(/[\d.]+/g)?.map(Number) ?? [];
        expect(channels.length).toBeGreaterThanOrEqual(3);
        expect(Math.max(...channels.slice(0, 3))).toBeLessThan(
          layout.moreBackground.startsWith("color(") ? 0.4 : 100,
        );
      }
      await panelStack.evaluate(async (element) => {
        await Promise.all(
          element
            .getAnimations({ subtree: true })
            .map((animation) => animation.finished.catch(() => {})),
        );
      });
      await page.screenshot({
        path: resolve(screenshots, `page-panel-${width}-${colorScheme}.png`),
      });
      if (width === 600) {
        await panel.getByRole("button", { name: "最大化对话面板" }).click();
        await expect(panel.locator(".wa-toast-placement-page-panel")).toBeVisible();
        const max = await panelStack.boundingBox(),
          bounds = await panel.boundingBox();
        expect(
          max && bounds && max.x >= bounds.x && max.x + max.width <= bounds.x + bounds.width,
        ).toBe(true);
      }
    });
  }
}

test("sidepanel keeps notifications clear of the composer at 320, 360 and 600 in both themes", async ({
  extension,
  providerServer,
}) => {
  test.setTimeout(90_000);
  await extension.configureProvider(providerServer.primaryUrl);
  await extension.page.goto(`${providerServer.primaryUrl}/basic`);
  await isolateSidepanelEditorPort(extension.page);
  const panel = await extension.openExtensionPage("sidepanel.html");
  await expect(panel.locator(".wa-composer-card")).toBeVisible();
  await extension.page.bringToFront();
  try {
    for (const colorScheme of ["light", "dark"] as const) {
      for (const width of [320, 360, 600]) {
        await panel.setViewportSize({ width, height: 760 });
        await panel.emulateMedia({ colorScheme });
        await panel.locator(".wa-permission-control button").click();
        await panel
          .getByRole("menuitemradio", { name: width === 360 ? "自动执行" : "只读", exact: true })
          .click();
        await expect(panel.locator(".wa-page-toasts").getByText("会话权限已更新")).toHaveCount(0);
        // A toast floats over the top layout: capture the chat geometry before it arrives so the
        // comparison proves the header, transcript and composer do not move.
        const layout = () =>
          panel.evaluate(() => {
            const shadow = document.querySelector<HTMLElement>("#root")?.shadowRoot ?? null;
            const box = (selector: string) => {
              const el = shadow?.querySelector<HTMLElement>(selector);
              if (!el) return null;
              const rect = el.getBoundingClientRect();
              return { top: Math.round(rect.top), height: Math.round(rect.height) };
            };
            return {
              header: box(".wa-chat-header"),
              scrollWrap: box(".wa-message-scroll-wrap"),
              composerSlot: box(".wa-chat-composer-slot"),
            };
          });
        const before = await layout();
        const input = panel.getByRole("combobox", { name: "给 Agent 的指令" });
        await input.fill("/model");
        await panel.getByRole("button", { name: "发送指令" }).click();
        const toast = panel.locator(".wa-toast-placement-sidepanel .wa-page-toast");
        await expect(toast).toContainText("本会话模型");
        await toast.evaluate(async (element) => {
          await Promise.all(
            element.getAnimations().map((animation) => animation.finished.catch(() => {})),
          );
        });
        expect(await layout()).toEqual(before);
        const geometry = await toast.evaluate((element) => {
          const rect = element.getBoundingClientRect();
          const shell = element.closest(".wa-extension-shell");
          const header = shell?.querySelector(".wa-chat-header")?.getBoundingClientRect();
          const card = shell?.querySelector(".wa-composer-card")?.getBoundingClientRect();
          if (!header || !card) throw new Error("Sidepanel chrome missing");
          return {
            left: rect.left,
            right: rect.right,
            top: rect.top,
            bottom: rect.bottom,
            headerBottom: header.bottom,
            composerTop: card.top,
            viewport: innerWidth,
          };
        });
        expect(geometry.left).toBeGreaterThanOrEqual(0);
        expect(geometry.right).toBeLessThanOrEqual(geometry.viewport);
        // Floats just under the header; the 8px is the toast row's own top padding, not layout shift.
        expect(geometry.top).toBeGreaterThanOrEqual(geometry.headerBottom);
        expect(geometry.top).toBeLessThanOrEqual(geometry.headerBottom + 12);
        expect(geometry.bottom).toBeLessThan(geometry.composerTop);
        await mkdir(screenshots, { recursive: true });
        await panel.screenshot({
          path: resolve(screenshots, `sidepanel-${width}-${colorScheme}.png`),
        });
      }
    }
  } finally {
    await panel.close();
  }
});

test("timed notifications render a slim bottom progress bar and close normally", async ({
  extension,
  providerServer,
}, testInfo) => {
  const page = extension.page;
  await page.goto(`${providerServer.primaryUrl}/basic`);
  await page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).waitFor();
  await notify(extension, "success", ["背景进度"]);
  const toast = page.locator(".wa-page-toast").filter({ hasText: "背景进度" });
  const fill = toast.locator(".wa-page-toast-progress");
  await expect(fill).toBeVisible();
  const geometry = await toast.evaluate((cardEl) => {
    const fillEl = cardEl.querySelector(".wa-page-toast-progress");
    const card = cardEl.getBoundingClientRect();
    const progress = fillEl?.getBoundingClientRect();
    return progress
      ? {
          widthOk: progress.width >= card.width - 2,
          heightOk: progress.height >= 2 && progress.height <= 4,
          bottomOk: Math.abs(progress.bottom - card.bottom) <= 2,
        }
      : null;
  });
  expect(geometry).toEqual({ widthOk: true, heightOk: true, bottomOk: true });
  await toast.hover();
  await expect(fill.locator("i")).toHaveCSS("animation-play-state", "paused");
  await page.screenshot({ path: testInfo.outputPath("notification-background.png") });
  await toast.getByRole("button", { name: "关闭通知：背景进度" }).click();
  await expect(toast).toHaveCount(0);
});

test("five arrivals retain full overflow exits and keep the stack anchored", async ({
  extension,
  providerServer,
}) => {
  const page = extension.page;
  await page.goto(`${providerServer.primaryUrl}/basic`);
  await page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).waitFor();
  await notify(extension, "error", ["第一条", "第二条", "第三条"]);
  const stack = page.locator(".wa-page-toasts");
  await expect(stack.locator(".wa-page-toast")).toHaveCount(3);
  await stack.evaluate(async (element) => {
    await Promise.all(
      element
        .getAnimations({ subtree: true })
        .map((animation) => animation.finished.catch(() => {})),
    );
  });
  const framesPromise = stack.evaluate(async (element) => {
    const frames: {
      count: number;
      leaving: number;
      y: number | null;
      heights: number[];
      entering: number | null;
      exiting: number | null;
    }[] = [];
    const start = performance.now();
    while (performance.now() - start < 1000) {
      const rowHeight = (title: string) =>
        [...element.querySelectorAll(".wa-page-toast")]
          .find((row) => row.textContent?.includes(title))
          ?.closest(".wa-page-toast-row")
          ?.getBoundingClientRect().height ?? null;
      frames.push({
        count: element.querySelectorAll(".wa-page-toast").length,
        leaving: element.querySelectorAll(".wa-page-toast.is-leaving").length,
        y: element.getBoundingClientRect().top,
        heights: [...element.querySelectorAll(".wa-page-toast-row")].map(
          (row) => row.getBoundingClientRect().height,
        ),
        entering: rowHeight("第五条"),
        exiting: rowHeight("第一条"),
      });
      await new Promise(requestAnimationFrame);
    }
    return frames;
  });
  await notify(extension, "error", ["第四条", "第五条"]);
  const frames = await framesPromise;
  expect(frames.every((frame) => frame.count <= 3)).toBe(true);
  expect(frames.some((frame) => frame.leaving > 0)).toBe(true);
  expect(frames.some((frame) => frame.heights.some((height) => height > 0 && height < 40))).toBe(
    true,
  );
  expect(
    frames.some((frame) => frame.entering !== null && frame.entering > 8 && frame.entering < 50),
  ).toBe(true);
  const exits = frames.flatMap((frame) => (frame.exiting === null ? [] : [frame.exiting]));
  for (let index = 1; index < exits.length; index++)
    expect(exits[index]).toBeLessThanOrEqual((exits[index - 1] ?? 0) + 0.6);
  expect(frames.every((frame) => frame.y === 12)).toBe(true);
  await expect(stack.locator(".wa-page-toast-more")).toContainText("还有 2 条通知");
  await expect(stack.locator(".wa-page-toast").first()).toContainText("第三条");
});

test("mini notifications stay at the top and clear the HUD after dragging", async ({
  extension,
  providerServer,
}) => {
  const snapshot = await extension.rpc<{ agent: AgentBehaviorSettings }>("settings.get", {});
  await extension.rpc("settings.agent.save", {
    settings: { ...snapshot.agent, uiMode: "mini", miniHudOpen: true },
  });
  const page = extension.page;
  await page.setViewportSize({ width: 360, height: 760 });
  await page.goto(`${providerServer.primaryUrl}/basic`);
  const mini = page.locator(".mini-composer");
  await expect(mini).toBeVisible();
  await notify(extension, "error", ["通知放在迷你条上方"]);
  const stack = page.locator(".wa-toast-placement-page-mini");
  const checkPlacement = async () => {
    await expect.poll(async () => (await stack.boundingBox())?.y).toBeCloseTo(12, 0);
    const toast = await stack.boundingBox();
    const hud = (await page.locator(".mini-answer").boundingBox()) ?? (await mini.boundingBox());
    expect(toast && hud && toast.y + toast.height <= hud.y).toBe(true);
  };
  await checkPlacement();
  const drag = mini.getByRole("button", { name: "拖动迷你助手" });
  const grip = await drag.boundingBox();
  if (!grip) throw new Error("Mini drag handle missing");
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
  await page.mouse.down();
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2 - 80, { steps: 8 });
  await page.mouse.up();
  await checkPlacement();
  await page.screenshot({ path: resolve(screenshots, "page-mini-360-light.png") });
});

test("reduced motion uses only 120ms opacity and Escape closes newest without stealing page focus", async ({
  extension,
  providerServer,
}) => {
  const page = extension.page;
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(`${providerServer.primaryUrl}/basic`);
  const launcher = page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` });
  await launcher.focus();
  await notify(extension, "warning", ["第一条警告", "最新警告"]);
  await expect(launcher).toBeFocused();
  const stack = page.locator(".wa-page-toasts");
  await expect(stack).toHaveAttribute("aria-live", "polite");
  const motion = await stack
    .locator(".wa-page-toast")
    .first()
    .evaluate((element) => {
      const style = getComputedStyle(element);
      return {
        animation: style.animationName,
        duration: style.animationDuration,
        transform: style.transform,
        rowTransition: getComputedStyle(element.closest(".wa-page-toast-row") as Element)
          .transitionDuration,
      };
    });
  expect(motion).toEqual({
    animation: "wa-toast-fade-in",
    duration: "0.12s",
    transform: "none",
    rowTransition: "0s",
  });
  await expect(stack.getByRole("alert")).toHaveCount(2);
  await stack.getByRole("button", { name: "关闭通知：第一条警告" }).focus();
  await page.keyboard.press("Escape");
  await expect(stack.getByText("最新警告")).toHaveCount(0);
  await expect(stack.getByText("第一条警告")).toBeVisible();
});

test("an evicted toast stays queued and returns only when it enters the newest three", async ({
  extension,
  providerServer,
}) => {
  const page = extension.page;
  await page.setViewportSize({ width: 360, height: 760 });
  await page.goto(`${providerServer.primaryUrl}/basic`);
  await page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).waitFor();

  // Errors are persistent, so they stay ordered by insertion (unlike the dedupe
  // path, which only applies to non-keyed same-kind/same-title repeats).
  await notify(extension, "error", ["P1 持久", "P2", "P3", "P4", "P5"]);
  const stack = page.locator(".wa-page-toasts");
  await expect(stack.locator(".wa-page-toast")).toHaveCount(3);
  await expect(stack.locator(".wa-page-toast-more")).toContainText("还有 2 条通知");
  await expect(stack.locator(".wa-page-toast").first()).toContainText("P3");
  expect(await stack.locator(".wa-page-toast").allInnerTexts()).not.toContain("P1 持久");

  // Closing the oldest visible row (P3) frees one slot for the next queued entry (P2),
  // which claims the vacated row position before the survivors re-sort.
  const oldest = stack.locator(".wa-page-toast").first();
  await oldest.getByRole("button", { name: /^关闭通知/ }).click();
  await expect
    .poll(() => stack.locator(".wa-page-toast").allInnerTexts())
    .toEqual(["P2", "P4", "P5"]);

  // Close enough rows that P1 finally enters the newest-three window.
  await notify(extension, "error", ["P6", "P7"]);
  await expect(stack.locator(".wa-page-toast", { hasText: "P7" })).toBeVisible();
  await expect(stack.locator(".wa-page-toast-more")).toContainText("还有");
  for (let round = 0; round < 5; round++) {
    if ((await stack.locator(".wa-page-toast", { hasText: "P1 持久" }).count()) > 0) break;
    const row = stack.locator(".wa-page-toast").first();
    await row.getByRole("button", { name: /^关闭通知/ }).click();
    await page.waitForTimeout(500);
  }
  await expect(stack.locator(".wa-page-toast", { hasText: "P1 持久" })).toBeVisible();
});
