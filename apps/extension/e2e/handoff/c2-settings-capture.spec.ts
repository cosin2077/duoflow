/**
 * HANDOFF AUXILIARY CAPTURE — not part of the default Playwright gate.
 *
 * Temporary C2 settings capture used to produce accurate-width light/dark
 * evidence for 0.87.7/C2 candidate 595d6b6. Kept in the branch so later
 * acceptance agents can rerun it without depending on a VPS-only untracked
 * copy. Playwright `testIgnore` excludes `e2e/handoff/**` from the default
 * suite; invoke this file explicitly if recapture is needed.
 *
 * Default output path is the historical VPS evidence directory
 * `/root/worktrees/t98-shots/t116/c2-595d6b6`. Existing shots already live
 * there and on the box at `/workspace/t116/c2-595d6b6/`. Do not commit
 * generated PNG/tarball output with this helper.
 */
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page } from "@playwright/test";
import { test } from "../fixtures/extension";

const output = "/root/worktrees/t98-shots/t116/c2-595d6b6";
const optionsCategories = [
  ["overview", "概览"],
  ["model", "模型"],
  ["agent", "Agent 与安全"],
  ["interaction", "交互"],
  ["extensions", "自定义扩展"],
  ["tasks", "任务"],
  ["services", "服务与备份"],
] as const;
const sideCategories = [
  ["model", "模型"],
  ["agent", "Agent 与安全"],
  ["interaction", "交互"],
  ["extensions", "扩展"],
  ["tasks", "任务"],
  ["services", "备份"],
] as const;
type CapturePage = Page;

async function measuredSize(page: CapturePage, viewportWidth: number, kind: string) {
  let appliedWidth = viewportWidth;
  let metrics = { clientWidth: 0, innerWidth: 0, rootWidth: 0, height: 0 };
  for (let attempt = 0; attempt < 4; attempt += 1) {
    await page.setViewportSize({ width: appliedWidth, height: 1000 });
    await page.waitForTimeout(40);
    const pageMetrics = await page.evaluate((surfaceKind) => {
      const scroller =
        surfaceKind === "side" ? document.querySelector<HTMLElement>(".wa-set-scroll") : null;
      return {
        clientWidth: document.documentElement.clientWidth,
        innerWidth: window.innerWidth,
        height: scroller?.clientHeight ?? document.documentElement.clientHeight,
      };
    }, kind);
    const root = await page
      .locator(kind === "side" ? ".wa-set-layout" : ".wa-settings-view > .wa-settings-card")
      .boundingBox();
    metrics = { ...pageMetrics, rootWidth: root?.width ?? 0 };
    const delta = viewportWidth - Math.min(metrics.clientWidth, metrics.rootWidth);
    if (
      Math.abs(metrics.clientWidth - viewportWidth) <= 2 &&
      Math.abs(metrics.rootWidth - viewportWidth) <= 2
    )
      return { requestedWidth: viewportWidth, appliedWidth, ...metrics };
    appliedWidth += delta;
  }
  return { requestedWidth: viewportWidth, appliedWidth, ...metrics };
}

async function captureCategory(
  page: CapturePage,
  surface: "options" | "side",
  width: number,
  theme: "light" | "dark",
  key: string,
  label: string,
  measurements: unknown[],
) {
  const nav = page.getByRole("navigation", { name: "设置分类" });
  const tab = nav.getByRole("button", { name: label, exact: true });
  await tab.click();
  await expect(tab).toHaveAttribute("aria-current", surface === "options" ? "true" : "page");
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.evaluate(() => {
    const scroller = document.querySelector<HTMLElement>(".wa-set-scroll");
    if (scroller) scroller.scrollTop = 0;
  });

  const size = await measuredSize(page, width, surface);
  const fileWidth = Math.round(size.rootWidth);
  const mismatch = Math.abs(size.clientWidth - width) > 2 || Math.abs(size.rootWidth - width) > 2;
  const stem = `${surface}-${fileWidth}-${theme}-${key}`;
  const common = {
    surface,
    requestedWidth: width,
    viewportWidth: size.innerWidth,
    documentClientWidth: size.clientWidth,
    settingsRootWidth: size.rootWidth,
    theme,
    category: key,
    label,
    widthMatchedRequest: !mismatch,
  };
  const capture = async (suffix: string) => {
    const filename = `${stem}-${suffix}.png`;
    await page.screenshot({ path: join(output, filename), animations: "disabled" });
    measurements.push({ ...common, filename, position: suffix });
  };
  await capture("top");

  const overflow = await page.evaluate((surfaceKind) => {
    const element =
      surfaceKind === "side"
        ? document.querySelector<HTMLElement>(".wa-set-scroll")
        : document.scrollingElement;
    if (!element) return { hasOverflow: false, scrollHeight: 0, clientHeight: 0 };
    return {
      hasOverflow: element.scrollHeight > element.clientHeight + 80,
      scrollHeight: element.scrollHeight,
      clientHeight: element.clientHeight,
    };
  }, surface);
  if (overflow.hasOverflow) {
    await page.evaluate((surfaceKind) => {
      if (surfaceKind === "side") {
        const element = document.querySelector<HTMLElement>(".wa-set-scroll");
        if (element) element.scrollTop = element.scrollHeight;
      } else {
        window.scrollTo(0, document.documentElement.scrollHeight);
      }
    }, surface);
    await capture("overflow");
    await page.evaluate(() => window.scrollTo(0, 0));
  }
}

test("capture accurate light and dark settings widths for C2 review", async ({ extension }) => {
  test.setTimeout(300_000);
  await mkdir(output, { recursive: true });
  const measurements: unknown[] = [];
  const options = await extension.openExtensionPage("options.html");
  await expect(options.getByRole("navigation", { name: "设置分类" })).toBeVisible();
  for (const width of [1280, 390, 320, 360]) {
    for (const theme of ["light", "dark"] as const) {
      await options.emulateMedia({ colorScheme: theme });
      for (const [key, label] of optionsCategories) {
        await captureCategory(options, "options", width, theme, key, label, measurements);
      }
    }
  }
  await options.close();

  const side = await extension.openExtensionPage("sidepanel.html");
  await side.getByRole("button", { name: "更多对话操作" }).click();
  await side.getByRole("menuitem", { name: "设置", exact: true }).click();
  await expect(side.getByRole("navigation", { name: "设置分类" })).toBeVisible();
  for (const width of [340, 440]) {
    for (const theme of ["light", "dark"] as const) {
      await side.emulateMedia({ colorScheme: theme });
      for (const [key, label] of sideCategories) {
        await captureCategory(side, "side", width, theme, key, label, measurements);
        if (width === 340 && key === "agent") {
          const mode = side.locator('[data-settings-label="工具执行模式"]');
          await expect(mode.locator(".wa-set-field-head > label")).toHaveCSS(
            "white-space",
            "nowrap",
          );
          await expect(mode.locator(".wa-sidepanel-execution-segments")).toBeVisible();
          await expect(mode.locator(".wa-sidepanel-execution-segments button")).toHaveCount(3);
        }
      }
    }
  }
  await side.close();

  const mismatches = measurements.filter(
    (item) => !(item as { widthMatchedRequest: boolean }).widthMatchedRequest,
  );
  const index = [
    "# C2 595d6b6 settings capture inventory",
    "",
    `Captured screenshots: ${measurements.length}`,
    `Requested widths: Options 1280/390/320/360; Side Panel 340/440. Colors: light and dark via prefers-color-scheme.`,
    `Width mismatches: ${mismatches.length}`,
    "",
    "Each entry records requested width, window.innerWidth, document.documentElement.clientWidth, and measured .wa-settings-view width. Filenames use the rounded measured root width; overflow screenshots are separate scrolled-to-bottom captures.",
    "",
    "| File | Surface | Category | Theme | Requested | innerWidth | clientWidth | settings root width | position |",
    "|---|---|---|---|---:|---:|---:|---:|---|",
    ...measurements.map((value) => {
      const row = value as {
        filename: string;
        surface: string;
        category: string;
        theme: string;
        requestedWidth: number;
        viewportWidth: number;
        documentClientWidth: number;
        settingsRootWidth: number;
        position: string;
      };
      return `| ${row.filename} | ${row.surface} | ${row.category} | ${row.theme} | ${row.requestedWidth} | ${row.viewportWidth} | ${row.documentClientWidth} | ${row.settingsRootWidth.toFixed(1)} | ${row.position} |`;
    }),
  ].join("\n");
  await writeFile(join(output, "index.md"), `${index}\n`);
  assert.equal(measurements.length > 0, true);
});
