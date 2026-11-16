import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import type { Locator, Page } from "@playwright/test";
import { type ExtensionHarness, expect, test } from "./fixtures/extension";

const reviewDirectory = resolve("../../docs/reviews/r7-p1");
const overview = [
  "## 服务器概览",
  "| 节点 | 系统 | CPU | 内存 |",
  "|---|---|---|---|",
  ...Array.from(
    { length: 6 },
    (_, i) => `| node-${i} | Debian 12 | ${i + 1}.2% | ${30 + i * 7}% |`,
  ),
].join("\n");
const answer =
  overview +
  "\n\n" +
  Array.from(
    { length: 30 },
    (_, i) => `第 ${i + 1} 项观察：服务器资源正常，继续查看节点与部署记录。`,
  ).join("\n\n");

async function rect(locator: Locator) {
  const box = await locator.boundingBox();
  if (!box) throw new Error("Expected a visible panel");
  return [box.x, box.y, box.width, box.height].map(Math.round);
}

async function resize(page: Page, edge: Locator, deltaX: number, deltaY: number) {
  const box = await edge.boundingBox();
  if (!box) throw new Error("Resize handle is missing");
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + deltaX, y + deltaY, { steps: 8 });
}

async function openWindow(extension: ExtensionHarness, width = 400, height = 640) {
  await extension.page.setViewportSize({ width: 1440, height: 900 });
  await extension.rpc("settings.public.patch", {
    patch: { pageLayout: { panel: { x: 12, y: 12, width, height } } },
  });
  await extension.page.getByRole("button", { name: "打开 Web Assist" }).click();
  const panel = extension.page.locator(".wa-page-panel");
  await expect.poll(() => rect(panel)).toEqual([12, 12, width, height]);
  return panel;
}

async function capture(page: Page, name: string) {
  await mkdir(reviewDirectory, { recursive: true });
  await page.evaluate(async () => document.fonts.ready);
  await page.screenshot({ path: resolve(reviewDirectory, `${name}.png`) });
}

async function expectHeaderFits(panel: Locator) {
  const bounds = await panel.boundingBox();
  if (!bounds) throw new Error("Panel is missing");
  const sheetHandle = panel.locator(".wa-sheet-handle");
  const handle = (await sheetHandle.isVisible()) ? await sheetHandle.boundingBox() : null;
  for (const button of await panel.locator(".wa-chat-header .wa-header-button").all()) {
    if (!(await button.isVisible())) continue;
    const box = await button.boundingBox();
    if (!box) throw new Error("Header button is missing");
    expect(box.x).toBeGreaterThanOrEqual(bounds.x);
    expect(box.x + box.width).toBeLessThanOrEqual(bounds.x + bounds.width);
    if (handle) expect(box.y).toBeGreaterThanOrEqual(handle.y + handle.height);
  }
}

test("page maximum uses an inset, preserves storage and follows viewport resize", async ({
  extension,
}) => {
  const panel = await openWindow(extension);
  const before = await extension.rpc<{ pageLayout: { panel: unknown } }>("settings.get", {});
  await extension.page.getByRole("button", { name: "最大化对话面板" }).click();
  await expect.poll(() => rect(panel)).toEqual([8, 8, 1424, 884]);
  const restore = extension.page.getByRole("button", { name: "恢复原始尺寸" });
  await expect(restore).toHaveAttribute("aria-pressed", "true");
  await expect(panel).toHaveCSS("border-radius", "12px");
  expect(
    (await extension.rpc<{ pageLayout: { panel: unknown } }>("settings.get", {})).pageLayout.panel,
  ).toEqual(before.pageLayout.panel);
  await extension.page.keyboard.press("Escape");
  await expect(panel).toBeVisible();
  await extension.page.locator(".wa-page-panel-scrim").click({ position: { x: 2, y: 2 } });
  await expect(panel).toBeVisible();
  expect(await extension.page.evaluate(() => document.body.style.overflow)).toBe("");
  await extension.page.setViewportSize({ width: 1000, height: 700 });
  await expect.poll(() => rect(panel)).toEqual([8, 8, 984, 684]);
  await extension.page.setViewportSize({ width: 1440, height: 900 });
  await restore.click();
  await expect.poll(() => rect(panel)).toEqual([12, 12, 400, 640]);
  expect(
    (await extension.rpc<{ pageLayout: { panel: unknown } }>("settings.get", {})).pageLayout.panel,
  ).toEqual(before.pageLayout.panel);
  await extension.page.getByRole("button", { name: "最大化对话面板" }).click();
  await expect
    .poll(
      async () =>
        (await extension.rpc<{ pageLayout: { pageAgentPanelMode: string } }>("settings.get", {}))
          .pageLayout.pageAgentPanelMode,
    )
    .toBe("max");
  await extension.page.reload();
  await extension.page.getByRole("button", { name: "打开 Web Assist" }).click();
  await expect.poll(() => rect(panel)).toEqual([8, 8, 1424, 884]);
  await extension.page.getByRole("button", { name: "恢复原始尺寸" }).click();
  await expect.poll(() => rect(panel)).toEqual([12, 12, 400, 640]);
});

test("eight resize handles reach viewport bounds, respect the minimum and show live dimensions", async ({
  extension,
}) => {
  const panel = await openWindow(extension);
  const page = extension.page;
  await expect(panel.locator(".wa-panel-resize")).toHaveCount(8);
  await resize(page, panel.locator('[data-edge="se"]'), 2000, 2000);
  await expect.poll(() => rect(panel)).toEqual([12, 12, 1416, 876]);
  await expect(panel.locator(".wa-panel-size-badge")).toHaveText("1416 × 876");
  await expect(panel).toHaveCSS("transition-duration", "0s");
  await expect(panel.locator('[data-edge="e"]')).toHaveCSS("width", "6px");
  await capture(page, "resize-live-1440");
  await page.mouse.up();
  await expect(panel.locator(".wa-panel-size-badge")).toHaveCount(0);
  await resize(page, panel.locator('[data-edge="se"]'), -2000, -2000);
  await page.mouse.up();
  await expect.poll(() => rect(panel)).toEqual([12, 12, 400, 600]);
});

test("message and input columns share the adaptive width at every acceptance size", async ({
  extension,
  providerServer,
}) => {
  providerServer.agentResponder = () => ({ content: answer });
  await extension.configureProvider(providerServer.primaryUrl);
  const panel = await openWindow(extension);
  const page = extension.page;
  await panel.getByRole("combobox", { name: "给 Agent 的指令" }).fill("帮我整理服务器状态");
  await panel.getByRole("button", { name: "发送指令" }).click();
  await expect(panel.getByRole("heading", { name: "服务器概览", exact: true })).toBeVisible();
  let currentWidth = 400;
  for (const [width, expected] of [
    [400, 368],
    [640, 560],
    [900, 696],
    [1088, 801],
    [1280, 880],
  ] as const) {
    if (width !== currentWidth) {
      await resize(page, panel.locator('[data-edge="e"]'), width - currentWidth, 0);
      await page.mouse.up();
    }
    currentWidth = width;
    await expect.poll(() => rect(panel).then((r) => r[2])).toBe(width);
    await expect
      .poll(() =>
        panel
          .locator(".wa-message-list")
          .evaluate((el) => Math.round(el.getBoundingClientRect().width)),
      )
      .toBe(expected);
    await expect
      .poll(() =>
        panel
          .locator(".wa-composer-card")
          .evaluate((el) => Math.round(el.getBoundingClientRect().width)),
      )
      .toBe(expected);
    if (width === 900) {
      await panel.locator(".wa-message-scroll").hover();
      await page.mouse.wheel(0, -10000);
      await expect
        .poll(() => panel.locator(".wa-message-scroll").evaluate((el) => el.scrollTop))
        .toBe(0);
      await capture(page, "reading-width-900");
    }
  }
  await panel.getByRole("button", { name: "最大化对话面板" }).click();
  await expect.poll(() => rect(panel)).toEqual([8, 8, 1424, 884]);
  await capture(page, "max-1440-light");
});

test("the maximize shortcut never fires while typing in the composer", async ({
  extension,
  providerServer,
}) => {
  providerServer.agentResponder = () => ({ content: answer });
  await extension.configureProvider(providerServer.primaryUrl);
  const panel = await openWindow(extension);
  const page = extension.page;
  const composer = panel.getByRole("combobox", { name: "给 Agent 的指令" });
  await composer.click();
  await composer.type("快捷键不应打断输入");
  expect(
    await composer.evaluate((element) => {
      const root = element.getRootNode();
      return root instanceof ShadowRoot && root.activeElement === element;
    }),
  ).toBe(true);

  // A real key press inside a shadow-root textarea: the browser retargets `event.target`, so this
  // is exactly the path the unit test cannot reproduce.
  await page.keyboard.press("Alt+Shift+M");
  await expect.poll(() => rect(panel)).toEqual([12, 12, 400, 640]);
  await expect(panel).not.toHaveClass(/is-maximized/);
  await expect(composer).toHaveValue("快捷键不应打断输入");

  // Moving focus to non-text chrome keeps the shortcut working.
  await panel.getByRole("button", { name: "新建会话" }).focus();
  await page.keyboard.press("Alt+Shift+M");
  await expect(panel).toHaveClass(/is-maximized/);
  await expect.poll(() => rect(panel)).toEqual([8, 8, 1424, 884]);
});

test("mini, window and page maximum keep the same conversation, draft and reading position", async ({
  extension,
  providerServer,
}) => {
  providerServer.agentResponder = () => ({ content: answer });
  await extension.configureProvider(providerServer.primaryUrl);
  const panel = await openWindow(extension, 420, 600);
  const page = extension.page;
  await panel.getByRole("combobox", { name: "给 Agent 的指令" }).fill("服务器状态");
  await panel.getByRole("button", { name: "发送指令" }).click();
  await expect(panel.getByRole("heading", { name: "服务器概览", exact: true })).toBeVisible();
  const composer = panel.getByRole("combobox", { name: "给 Agent 的指令" });
  await composer.fill("保留这份草稿");
  // P2 folds long answers by default; expand first so the conversation is actually scrollable
  // and the reading position below has something to preserve.
  await panel.getByRole("button", { name: "展开全文" }).click();
  const scroll = panel.locator(".wa-message-scroll");
  // P2 keeps following the newest content while it streams, which snaps a wheel-up back to the
  // bottom. Pin an explicit mid-document position instead of relying on the wheel.
  await scroll.evaluate((element) => {
    element.scrollTop = Math.floor((element.scrollHeight - element.clientHeight) / 2);
  });
  await scroll.hover();
  await expect.poll(() => scroll.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
  const scrollTop = await scroll.evaluate((el) => el.scrollTop);
  const title = await panel.locator(".wa-chat-header h1").textContent();
  await panel.getByRole("button", { name: "最小化为迷你条" }).click();
  const mini = page.locator(".mini-composer");
  await expect(mini.getByRole("textbox", { name: "给 Agent 的指令" })).toHaveValue("保留这份草稿");
  // R8 #16: the mini bar exits via 展开为窗口, landing in plain window mode.
  const exitButton = mini.getByRole("button", { name: "展开为窗口" });
  await expect(exitButton.locator("svg")).toHaveClass(/lucide-maximize-2/);
  await exitButton.click();
  await expect.poll(() => rect(panel)).toEqual([12, 12, 420, 600]);
  await expect(composer).toHaveValue("保留这份草稿");
  await panel.getByRole("button", { name: "最小化为迷你条" }).click();
  await mini.getByRole("button", { name: "展开为窗口" }).click();
  await expect.poll(() => rect(panel)).toEqual([12, 12, 420, 600]);
  // Surface switches run on an already mounted panel: opacity must stay high across max ->
  // restore, i.e. the 260ms `wa-panel-enter` move never replays.
  const opacitySamples = page.evaluate(async () => {
    const samples: number[] = [];
    const start = performance.now();
    while (performance.now() - start < 1200) {
      const element = document.querySelector<HTMLElement>(".wa-page-panel");
      samples.push(element ? Number(getComputedStyle(element).opacity) : 1);
      await new Promise((resolve) => requestAnimationFrame(resolve));
    }
    return samples;
  });
  await panel.getByRole("button", { name: "最大化对话面板" }).click();
  await expect.poll(() => rect(panel)).toEqual([8, 8, 1424, 884]);
  await panel.getByRole("button", { name: "恢复原始尺寸" }).click();
  await expect.poll(() => rect(panel)).toEqual([12, 12, 420, 600]);
  const samples = await opacitySamples;
  expect(samples.length).toBeGreaterThan(10);
  expect(Math.min(...samples)).toBeGreaterThan(0.5);
  // The mounted marker is the mechanism that suppresses the entrance keyframes on a switch.
  await expect(panel).toHaveAttribute("data-surface-mounted", "");
  await expect(composer).toHaveValue("保留这份草稿");
  await expect(panel.locator(".wa-chat-header h1")).toHaveText(title ?? "");
  await expect.poll(() => scroll.evaluate((el) => el.scrollTop)).toBeCloseTo(scrollTop, 0);
  await panel.locator(".wa-chat-header h1").dblclick();
  await expect(panel).toHaveClass(/is-maximized/);
  // The shortcut is deliberately inert while a text field has focus, so blur the composer first.
  await composer.blur();
  await panel.locator(".wa-chat-header h1").click();
  await page.keyboard.press("Alt+Shift+M");
  await expect(panel).not.toHaveClass(/is-maximized/);
  await page.reload();
  await page.getByRole("button", { name: "打开 Web Assist" }).click();
  await expect(panel).not.toHaveClass(/is-maximized/);
});

for (const width of [320, 360, 600]) {
  test(`three modes fit ${width}px in light and dark and honor reduced motion`, async ({
    extension,
    providerServer,
  }) => {
    providerServer.agentResponder = () => ({ content: `${overview}\n\n节点资源正常。` });
    await extension.configureProvider(providerServer.primaryUrl);
    const page = extension.page;
    await page.setViewportSize({ width, height: 800 });
    await page.getByRole("button", { name: "打开 Web Assist" }).click();
    const panel = page.locator(".wa-page-panel");
    await panel.getByRole("combobox", { name: "给 Agent 的指令" }).fill("服务器概览");
    await panel.getByRole("button", { name: "发送指令" }).click();
    await expect(panel.locator(".wa-message-assistant")).toContainText("节点资源正常");
    await expect(panel.locator(".wa-chat-header h1")).not.toContainText(/[#*`|]/);
    for (const colorScheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
      await expect(panel).toHaveCSS("transition-duration", "0s");
      await expectHeaderFits(panel);
      await capture(page, `window-${width}-${colorScheme}`);
      await panel.getByRole("button", { name: "最大化对话面板" }).click();
      await expect.poll(() => rect(panel)).toEqual([8, 8, width - 16, 784]);
      await expectHeaderFits(panel);
      await capture(page, `max-${width}-${colorScheme}`);
      await panel.getByRole("button", { name: "最小化为迷你条" }).click();
      const mini = page.locator(".mini-composer");
      await expect(mini).toBeVisible();
      // R8 #16: 展开为窗口 is the single panel exit; its icon must stay optically centered.
      for (const name of ["展开为窗口"]) {
        const button = mini.getByRole("button", { name });
        const [buttonBox, iconBox] = await Promise.all([
          button.boundingBox(),
          button.locator("svg").boundingBox(),
        ]);
        if (!buttonBox || !iconBox) throw new Error("Mini mode control is missing");
        expect(iconBox.width).toBe(14);
        expect(iconBox.height).toBe(14);
        expect(
          Math.abs(buttonBox.x + buttonBox.width / 2 - iconBox.x - iconBox.width / 2),
        ).toBeLessThanOrEqual(0.5);
        expect(
          Math.abs(buttonBox.y + buttonBox.height / 2 - iconBox.y - iconBox.height / 2),
        ).toBeLessThanOrEqual(0.5);
      }
      const bounds = await rect(mini);
      expect(bounds).toEqual([
        width - Math.min(500, width - 32) - 16,
        740,
        Math.min(500, width - 32),
        44,
      ]);
      await capture(page, `mini-${width}-${colorScheme}`);
      await mini.getByRole("button", { name: "展开为窗口" }).click();
    }
  });
}
