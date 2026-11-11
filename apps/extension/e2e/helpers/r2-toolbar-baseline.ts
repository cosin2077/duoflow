import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

import type { Locator, Page } from "@playwright/test";

export const baselineSourceCommit = "8c89e1a";
export const baselineWidths = [320, 360, 400, 480, 800] as const;
export const baselineThemes = ["light", "dark"] as const;

export interface IdleToolbarMeasurement {
  controls: Record<string, { x: number; y: number; width: number; height: number }>;
  labels: { research: boolean; permission: boolean };
  attachStyle: { border: string; backgroundColor: string; padding: string };
  permissionStyle: { border: string; backgroundColor: string; padding: string };
}

export interface IdleToolbarBaseline {
  sourceCommit: typeof baselineSourceCommit;
  status: "recorded" | "pending-browser-recording";
  measurements: Partial<Record<`${(typeof baselineThemes)[number]}-${(typeof baselineWidths)[number]}`, IdleToolbarMeasurement>>;
}

export async function measureIdleToolbar(page: Page, composer: Locator): Promise<IdleToolbarMeasurement> {
  await page.evaluate(async () => {
    await document.fonts.ready;
    const finiteAnimations = document.getAnimations().filter((animation) => {
      const timing = animation.effect?.getComputedTiming();
      return animation.playState === "running" && timing?.iterations !== Infinity;
    });
    await Promise.all(finiteAnimations.map((animation) => animation.finished.catch(() => undefined)));
  });
  return composer.evaluate((root) => {
    const rect = (element: Element) => {
      const box = element.getBoundingClientRect();
      const round = (value: number) => Math.round(value * 100) / 100;
      return {
        x: round(box.x),
        y: round(box.y),
        width: round(box.width),
        height: round(box.height),
      };
    };
    const visible = (element: Element | null) =>
      element !== null &&
      getComputedStyle(element).display !== "none" &&
      getComputedStyle(element).visibility !== "hidden" &&
      element.getClientRects().length > 0;
    const controls: IdleToolbarMeasurement["controls"] = {};
    const selectors = {
      attachment: ".wa-attach-button",
      research: ".wa-deep-research-toggle",
      permission: ".wa-permission-control .wa-more-button",
      send: ".wa-send-button",
      queueMode: ".wa-send-mode button",
      stop: ".wa-composer-stop",
    };
    for (const [name, selector] of Object.entries(selectors)) {
      const element = root.querySelector(selector);
      if (element && visible(element)) controls[name] = rect(element);
    }
    const attach = root.querySelector(".wa-attach-button");
    const permission = root.querySelector(".wa-permission-control .wa-more-button");
    if (!attach || !permission) throw new Error("Baseline composer controls are missing");
    const style = (element: Element) => {
      const computed = getComputedStyle(element);
      return {
        border: computed.border,
        backgroundColor: computed.backgroundColor,
        padding: computed.padding,
      };
    };
    return {
      controls,
      labels: {
        research: visible(root.querySelector(".wa-r9-tool-label")),
        permission: visible(root.querySelector(".wa-r9-permission-label")),
      },
      attachStyle: style(attach),
      permissionStyle: style(permission),
    };
  });
}

export async function recordIdleToolbarBaseline(
  page: Page,
  composer: Locator,
  outputPath: string,
): Promise<IdleToolbarBaseline> {
  if (process.env.R2_IDLE_BASELINE_SOURCE_COMMIT !== baselineSourceCommit) {
    throw new Error(`Set R2_IDLE_BASELINE_SOURCE_COMMIT=${baselineSourceCommit} for the baseline build`);
  }
  const measurements: IdleToolbarBaseline["measurements"] = {};
  for (const width of baselineWidths) {
    for (const theme of baselineThemes) {
      await page.setViewportSize({ width, height: 820 });
      await page.emulateMedia({ colorScheme: theme });
      await page.mouse.move(1, 1);
      measurements[`${theme}-${width}`] = await measureIdleToolbar(page, composer);
    }
  }
  const baseline: IdleToolbarBaseline = {
    sourceCommit: baselineSourceCommit,
    status: "recorded",
    measurements,
  };
  await mkdir(dirname(outputPath), { recursive: true });
  try {
    const previous = JSON.parse(await readFile(outputPath, "utf8")) as IdleToolbarBaseline;
    if (previous.status !== "pending-browser-recording") {
      throw new Error(`Refusing to replace an existing recorded baseline at ${outputPath}`);
    }
  } catch (error) {
    if (error instanceof Error && !("code" in error && error.code === "ENOENT")) throw error;
  }
  await writeFile(outputPath, `${JSON.stringify(baseline, null, 2)}\n`);
  return baseline;
}
