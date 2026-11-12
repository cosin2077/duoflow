import { mkdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "./fixtures/extension";
import { isolateSidepanelEditorPort } from "./fixtures/sidepanel-editor";
import {
  baselineSourceCommit,
  type IdleToolbarBaseline,
  measureIdleToolbar,
  recordIdleToolbarBaseline,
} from "./helpers/r2-toolbar-baseline";

const screenshotDirectory =
  process.env.WEB_ASSIST_R2_SCREENSHOT_DIR ?? resolve("test-results/r2-running-toolbar-shots");
const themes = ["light", "dark"] as const;
const pageWidths = [320, 360, 400] as const;
const idleWidths = [320, 360, 400, 480, 800] as const;
const baselinePath = fileURLToPath(
  new URL("./fixtures/r2-running-toolbar-baseline-8c89e1a.json", import.meta.url),
);

async function finishFiniteAnimations(page: import("@playwright/test").Page) {
  const composer = page.locator(".wa-composer").first();
  if ((await composer.count()) === 0) return;
  await Promise.all([
    page.evaluate(async () => {
      await document.fonts.ready;
      const finite = document.getAnimations().filter((animation) => {
        const timing = animation.effect?.getComputedTiming();
        return animation.playState === "running" && timing?.iterations !== Infinity;
      });
      await Promise.all(finite.map((animation) => animation.finished.catch(() => undefined)));
    }),
    composer.evaluate(async (root) => {
      const runningFiniteAnimations = () => {
        const animations = new Set<Animation>();
        let ancestor: Element | null = root;
        while (ancestor) {
          for (const animation of ancestor.getAnimations({ subtree: true })) {
            animations.add(animation);
          }
          ancestor = ancestor.parentElement;
        }
        const tree = root.getRootNode();
        if (tree instanceof ShadowRoot) {
          for (const animation of tree.getAnimations()) animations.add(animation);
        }
        return [...animations].filter((animation) => {
          const timing = animation.effect?.getComputedTiming();
          return animation.playState === "running" && timing?.iterations !== Infinity;
        });
      };
      for (let attempt = 0; attempt < 20; attempt += 1) {
        const running = runningFiniteAnimations();
        if (running.length > 0) {
          await Promise.all(running.map((animation) => animation.finished.catch(() => undefined)));
        } else {
          await new Promise<void>((resolveFrame) => requestAnimationFrame(() => resolveFrame()));
          if (runningFiniteAnimations().length === 0) return;
        }
      }
      throw new Error("Composer and panel animations did not settle");
    }),
  ]);
}

async function capture(
  page: import("@playwright/test").Page,
  state: string,
  theme: string,
  width: number,
) {
  await page.mouse.move(1, 1);
  await page.evaluate(() => {
    let active = document.activeElement;
    while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
    if (active instanceof HTMLElement) active.blur();
  });
  await finishFiniteAnimations(page);
  await page.screenshot({ path: resolve(screenshotDirectory, `${state}-${theme}-${width}.png`) });
  await page.locator(".wa-composer textarea").focus();
  await page.keyboard.press("Tab");
  await expect
    .poll(() =>
      page.evaluate(() => {
        let active = document.activeElement;
        while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
        return (
          active instanceof HTMLElement &&
          active.matches(":focus-visible") &&
          Boolean(active.closest(".wa-composer"))
        );
      }),
    )
    .toBe(true);
  await page.mouse.move(1, 1);
  await finishFiniteAnimations(page);
  await page.screenshot({
    path: resolve(screenshotDirectory, `${state}-${theme}-${width}-focus.png`),
  });
  await page.evaluate(() => {
    let active = document.activeElement;
    while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
    if (active instanceof HTMLElement) active.blur();
  });
}

async function toolbarGeometry(
  page: import("@playwright/test").Page,
  composer: import("@playwright/test").Locator,
  sidepanel = false,
) {
  await page.mouse.move(1, 1);
  await finishFiniteAnimations(page);
  let previousLayout = "";
  let consecutiveStableLayouts = 0;
  await expect
    .poll(
      async () => {
        const layout = await composer.evaluate((root) =>
          JSON.stringify(
            [
              root,
              ...root.querySelectorAll(
                ".wa-composer-card, .wa-composer-toolbar, .wa-composer-hint, .wa-composer-toolbar *",
              ),
            ].map((element) => {
              const { x, y, width, height } = element.getBoundingClientRect();
              return [x, y, width, height];
            }),
          ),
        );
        consecutiveStableLayouts = layout === previousLayout ? consecutiveStableLayouts + 1 : 0;
        previousLayout = layout;
        return consecutiveStableLayouts >= 3;
      },
      { intervals: [16, 32, 64], timeout: 3000 },
    )
    .toBe(true);
  return composer.evaluate((root, isSidepanel) => {
    const card = root.querySelector<HTMLElement>(".wa-composer-card");
    const toolbar = root.querySelector<HTMLElement>(".wa-composer-toolbar");
    const hint = root.querySelector<HTMLElement>(".wa-composer-hint");
    if (!card || !toolbar || !hint) throw new Error("Composer card, toolbar or hint missing");
    const definitions = [
      ["attachment", ".wa-attach-button"],
      ["research", ".wa-deep-research-toggle"],
      ["permission", ".wa-permission-control .wa-more-button"],
      ["stop", ".wa-composer-stop"],
      ["send", ".wa-send-button"],
      [
        "mode",
        isSidepanel
          ? ".wa-r11-queue-mode button, .wa-r11-queue-mode-compact"
          : ".wa-send-mode button",
      ],
    ] as const;
    const rect = (element: Element) => {
      const { x, y, width, height, top, right, bottom, left } = element.getBoundingClientRect();
      return { x, y, width, height, top, right, bottom, left };
    };
    const visible = (element: Element) => {
      const style = getComputedStyle(element);
      return (
        style.display !== "none" &&
        style.visibility !== "hidden" &&
        !element.closest(".wa-sr-only") &&
        !(element instanceof HTMLInputElement && element.type === "file") &&
        element.getClientRects().length > 0
      );
    };
    const controls = definitions.flatMap(([name, selector]) =>
      Array.from(root.querySelectorAll(selector))
        .filter(visible)
        .map((element) => ({ name, rect: rect(element) })),
    );
    const overflow = Array.from(toolbar.querySelectorAll<HTMLElement>("*"))
      .filter(visible)
      .filter((element) => element.scrollWidth > element.clientWidth + 1)
      .map(
        (element) =>
          `${element.className || element.tagName}:${element.scrollWidth}/${element.clientWidth}`,
      );
    const wrappedLabels = Array.from(
      toolbar.querySelectorAll<HTMLElement>(".wa-r9-tool-label, .wa-r9-permission-label"),
    )
      .filter(visible)
      .filter((element) => {
        const lineHeight = Number.parseFloat(getComputedStyle(element).lineHeight);
        return element.getBoundingClientRect().height > lineHeight + 1;
      })
      .map((element) => element.className);
    const selected = root.querySelector<HTMLElement>(
      isSidepanel
        ? ".wa-r11-queue-mode button[aria-checked='true']"
        : ".wa-send-mode button[aria-checked='true']",
    );
    const selectedPill = selected?.querySelector<HTMLElement>(".wa-send-mode-visual");
    const send = root.querySelector<HTMLButtonElement>(".wa-send-button");
    const stop = root.querySelector<HTMLButtonElement>(".wa-composer-stop");
    return {
      card: rect(card),
      toolbar: rect(toolbar),
      hint: rect(hint),
      controls,
      overflow,
      wrappedLabels,
      selectedPill: selectedPill ? rect(selectedPill) : null,
      selectedTarget: selected ? rect(selected) : null,
      send: send ? { visible: visible(send), disabled: send.disabled } : null,
      stop: stop ? { visible: visible(stop), disabled: stop.disabled } : null,
    };
  }, sidepanel);
}

function assertToolbarGeometry(geometry: Awaited<ReturnType<typeof toolbarGeometry>>) {
  expect(geometry.controls.length).toBeGreaterThan(0);
  for (const control of geometry.controls) {
    expect(control.rect.width, `${control.name} target width`).toBeGreaterThanOrEqual(44);
    expect(control.rect.height, `${control.name} target height`).toBeGreaterThanOrEqual(44);
    expect(control.rect.left).toBeGreaterThanOrEqual(geometry.card.left - 1);
    expect(control.rect.top).toBeGreaterThanOrEqual(geometry.card.top - 1);
    expect(control.rect.right).toBeLessThanOrEqual(geometry.card.right + 1);
    expect(control.rect.bottom).toBeLessThanOrEqual(geometry.card.bottom + 1);
  }
  const centers = geometry.controls.map(({ rect }) => rect.top + rect.height / 2);
  expect(Math.max(...centers) - Math.min(...centers)).toBeLessThanOrEqual(1);
  for (let first = 0; first < geometry.controls.length; first += 1) {
    for (let second = first + 1; second < geometry.controls.length; second += 1) {
      const firstControl = geometry.controls[first];
      const secondControl = geometry.controls[second];
      if (!firstControl || !secondControl) throw new Error("Toolbar control disappeared");
      const a = firstControl.rect;
      const b = secondControl.rect;
      expect(a.right <= b.left + 1 || b.right <= a.left + 1).toBe(true);
    }
  }
  expect(geometry.overflow).toEqual([]);
  expect(geometry.wrappedLabels).toEqual([]);
  if (geometry.selectedPill && geometry.selectedTarget) {
    expect(geometry.selectedPill.height).toBe(30);
    expect(geometry.selectedPill.left).toBeGreaterThanOrEqual(geometry.selectedTarget.left);
    expect(geometry.selectedPill.right).toBeLessThanOrEqual(geometry.selectedTarget.right);
    expect(geometry.selectedPill.top).toBeGreaterThanOrEqual(geometry.selectedTarget.top);
    expect(geometry.selectedPill.bottom).toBeLessThanOrEqual(geometry.selectedTarget.bottom);
  }
  const verticalOverlap =
    geometry.toolbar.bottom > geometry.hint.top && geometry.toolbar.top < geometry.hint.bottom;
  expect(verticalOverlap).toBe(false);
}

test("in-page running toolbar stays aligned at narrow widths and idle geometry is unchanged", async ({
  extension,
  providerServer,
}) => {
  test.setTimeout(240_000);
  await mkdir(screenshotDirectory, { recursive: true });
  await extension.configureProvider(providerServer.primaryUrl);
  providerServer.agentResponder = () => ({ hold: true, progress: "R2 running toolbar" });
  const page = extension.page;
  await page.setViewportSize({ width: 320, height: 820 });
  await page.getByRole("button", { name: "打开 Web Assist" }).click();
  const panel = page.locator(".wa-page-panel");
  const composer = panel.locator(".wa-composer");
  const idle = new Map<string, Awaited<ReturnType<typeof toolbarGeometry>>>();
  const idleBaselineMismatches: string[] = [];
  const baseline = JSON.parse(await readFile(baselinePath, "utf8")) as IdleToolbarBaseline;
  expect(baseline.sourceCommit).toBe(baselineSourceCommit);
  expect(baseline.status).toBe("recorded");

  for (const width of idleWidths) {
    for (const theme of themes) {
      await page.setViewportSize({ width, height: 820 });
      await page.emulateMedia({ colorScheme: theme });
      await expect(composer).not.toHaveClass(/\bis-active\b/u);
      await page.mouse.move(1, 1);
      const key = `${theme}-${width}` as const;
      const expected = baseline.measurements[key];
      expect(expected, `8c89e1a baseline missing ${key}`).toBeDefined();
      try {
        const measured = await measureIdleToolbar(page, composer);
        if (width === 800 && expected) {
          // Intentional fix: 8c89e1a showed the research label inside a narrow 800px panel;
          // the toolbar container now keeps it icon-only while preserving other baseline geometry.
          expect(measured).toEqual({
            ...expected,
            labels: { ...expected.labels, research: false },
          });
          const research = composer.locator(".wa-deep-research-toggle");
          await expect(research.locator(".wa-r9-tool-label")).toBeHidden();
          const iconOnly = await research.evaluate((button) => {
            const box = button.getBoundingClientRect();
            const cardElement = button.closest(".wa-composer-card");
            if (!cardElement) return false;
            const card = cardElement.getBoundingClientRect();
            return (
              box.width >= 28 &&
              box.height >= 28 &&
              box.left >= card.left &&
              box.right <= card.right
            );
          });
          expect(iconOnly).toBe(true);
        } else {
          expect(measured).toEqual(expected);
        }
      } catch (error) {
        idleBaselineMismatches.push(`${key}: ${String(error)}`);
      }
      const geometry = await toolbarGeometry(page, composer);
      if (width === 800) {
        expect(geometry.overflow).toEqual([]);
        expect(geometry.wrappedLabels).toEqual([]);
      }
      idle.set(key, geometry);
      if (width === 360 || width === 800) await capture(page, "page-idle", theme, width);
    }
  }
  await page.setViewportSize({ width: 320, height: 820 });
  await composer.locator("textarea").fill("R2RT_HOLD");
  await composer.getByRole("button", { name: "发送指令" }).click();
  await expect(page.getByText("R2 running toolbar", { exact: true })).toBeVisible();
  for (const width of pageWidths) {
    for (const theme of themes) {
      await page.setViewportSize({ width, height: 820 });
      await page.emulateMedia({ colorScheme: theme });
      await expect(composer).toHaveClass(/\bis-active\b/u);
      assertToolbarGeometry(await toolbarGeometry(page, composer));
      await capture(page, "page-running", theme, width);
      if (width === 320) {
        await expect(composer.locator(".wa-deep-research-toggle")).toBeHidden();
        await panel.getByRole("button", { name: "更多对话操作" }).click();
        const researchMenuItem = page.getByRole("menuitemcheckbox", { name: "单次深度调研" });
        await expect(researchMenuItem).toBeVisible();
        await expect(researchMenuItem).toBeDisabled();
        await panel.getByRole("button", { name: "更多对话操作" }).click();
      }
    }
  }

  await composer.locator("textarea").fill("排队验证消息");
  await composer.locator("textarea").press("Enter");
  await expect(
    page.getByRole("region", { name: "排队中的指令" }).getByRole("listitem"),
  ).toHaveCount(1);
  for (const width of pageWidths) {
    for (const theme of themes) {
      await page.setViewportSize({ width, height: 820 });
      await page.emulateMedia({ colorScheme: theme });
      assertToolbarGeometry(await toolbarGeometry(page, composer));
      await capture(page, "page-running-queued", theme, width);
      await composer.getByRole("button", { name: "停止任务", exact: true }).click();
      const confirmation = page.getByRole("alertdialog", { name: "停止当前任务？" });
      await expect(confirmation).toBeVisible();
      const confirmBox = await confirmation.boundingBox();
      const cardBox = await composer.locator(".wa-composer-card").boundingBox();
      expect(confirmBox).not.toBeNull();
      expect(cardBox).not.toBeNull();
      expect((confirmBox?.y ?? 0) + (confirmBox?.height ?? 0)).toBeLessThanOrEqual(cardBox?.y ?? 0);
      await capture(page, "page-stop-confirm", theme, width);
      await confirmation.getByRole("button", { name: "继续运行", exact: true }).click();
    }
  }
  await composer.getByRole("button", { name: "停止任务", exact: true }).click();
  await page
    .getByRole("alertdialog", { name: "停止当前任务？" })
    .getByRole("button", { name: "确认停止", exact: true })
    .click();
  await expect.poll(() => extension.runStatuses()).toContain("aborted");

  for (const width of idleWidths) {
    for (const theme of themes) {
      await page.setViewportSize({ width, height: 820 });
      await page.emulateMedia({ colorScheme: theme });
      await expect(composer).not.toHaveClass(/\bis-active\b/u);
      expect(await toolbarGeometry(page, composer)).toEqual(idle.get(`${theme}-${width}`));
    }
  }
  expect(idleBaselineMismatches).toEqual([]);
});

test("record 8c89e1a idle toolbar baseline (explicit opt-in only)", async ({
  extension,
  providerServer,
}) => {
  test.skip(
    process.env.R2_RECORD_IDLE_BASELINE !== "1",
    "Use only with the 8c89e1a extension build at BROWSER GO",
  );
  if (process.env.R2_IDLE_BASELINE_SOURCE_COMMIT !== baselineSourceCommit) {
    throw new Error(`Refusing to record without source commit ${baselineSourceCommit}`);
  }
  await extension.configureProvider(providerServer.primaryUrl);
  await extension.page.setViewportSize({ width: 320, height: 820 });
  await extension.page.getByRole("button", { name: "打开 Web Assist" }).click();
  const composer = extension.page.locator(".wa-composer");
  await expect(composer).toBeVisible();
  await recordIdleToolbarBaseline(
    extension.page,
    composer,
    process.env.R2_IDLE_BASELINE_OUTPUT ?? baselinePath,
  );
});

test("side-panel running toolbar keeps send on the composer row with empty and non-empty drafts", async ({
  extension,
  providerServer,
}) => {
  test.setTimeout(180_000);
  await mkdir(screenshotDirectory, { recursive: true });
  await extension.configureProvider(providerServer.primaryUrl);
  providerServer.agentResponder = () => ({ hold: true, progress: "R2 sidepanel running toolbar" });
  await isolateSidepanelEditorPort(extension.page);
  const panel = await extension.openExtensionPage("sidepanel.html");
  const composer = panel.locator(".wa-composer");
  const input = composer.locator("textarea");
  await input.fill("R2RT_SIDEPANEL_HOLD");
  await input.press("Enter");
  await expect(panel.getByText("R2 sidepanel running toolbar", { exact: true })).toBeVisible();

  for (const width of pageWidths) {
    for (const theme of themes) {
      await panel.setViewportSize({ width, height: 820 });
      await panel.emulateMedia({ colorScheme: theme });
      await input.fill("");
      const geometry = await toolbarGeometry(panel, composer, true);
      assertToolbarGeometry(geometry);
      expect(geometry.stop).toMatchObject({ visible: true, disabled: false });
      expect(geometry.send).toBeNull();
      const compactMode = composer.locator(".wa-r11-queue-mode-compact");
      if (await compactMode.isVisible()) {
        await expect(compactMode).toHaveAttribute("aria-label", "插话模式");
        await expect(compactMode).toHaveAttribute("aria-pressed", "false");
        await expect(compactMode).toHaveAttribute("data-tip", "当前排队，切换到插话");
        await expect(compactMode).toHaveText("排队");
        await compactMode.focus();
        await compactMode.press("ArrowRight");
        await expect(compactMode).toHaveAttribute("aria-pressed", "true");
        await expect(compactMode).toHaveAttribute("data-tip", "当前插话，切换到排队");
        await expect(compactMode).toHaveText("插话");
        await compactMode.press("ArrowLeft");
        await expect(compactMode).toHaveAttribute("aria-pressed", "false");
      }
      await capture(panel, "sidepanel-running-empty", theme, width);

      await input.fill("侧栏队列消息");
      const draftGeometry = await toolbarGeometry(panel, composer, true);
      assertToolbarGeometry(draftGeometry);
      expect(draftGeometry.stop).toMatchObject({ visible: true, disabled: false });
      expect(draftGeometry.send).toMatchObject({ visible: true, disabled: false });
      if (!(await compactMode.isVisible())) {
        const selectedMode = composer.locator(
          '.wa-r11-queue-mode [role="radio"][aria-checked="true"]',
        );
        await selectedMode.focus();
        await selectedMode.press("ArrowRight");
        await expect(
          composer.locator('.wa-r11-queue-mode [role="radio"][aria-checked="true"]'),
        ).toHaveText("插话");
        await selectedMode.press("ArrowLeft");
        await expect(
          composer.locator('.wa-r11-queue-mode [role="radio"][aria-checked="true"]'),
        ).toHaveText("排队");
      }
      await capture(panel, "sidepanel-running-draft", theme, width);
    }
  }
});
