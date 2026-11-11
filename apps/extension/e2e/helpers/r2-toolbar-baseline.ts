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
  provenance?: {
    sourceCommit: string;
    buildId: string;
    settleRule: string;
  };
  measurements: Partial<
    Record<
      `${(typeof baselineThemes)[number]}-${(typeof baselineWidths)[number]}`,
      IdleToolbarMeasurement
    >
  >;
}

export async function measureIdleToolbar(
  _page: Page,
  composer: Locator,
): Promise<IdleToolbarMeasurement> {
  await composer.evaluate(async (root) => {
    await root.ownerDocument.fonts.ready;
    const panel = root.closest<HTMLElement>(".wa-page-panel");
    const layoutSignature = () =>
      JSON.stringify(
        [
          panel,
          root,
          ...root.querySelectorAll(
            ".wa-composer-card, .wa-composer-toolbar, .wa-composer-toolbar-spacer, .wa-composer-toolbar *",
          ),
        ].map((element) => {
          if (!element) return null;
          const { x, y, width, height } = element.getBoundingClientRect();
          return [x, y, width, height];
        }),
      );
    const panelWidthTransitionRunning = () =>
      panel
        ?.getAnimations({ subtree: true })
        .some(
          (animation) =>
            animation.playState === "running" &&
            "transitionProperty" in animation &&
            (animation as CSSTransition).transitionProperty === "width",
        ) ?? false;
    const runningFiniteAnimations = () => {
      const animations = new Set<Animation>();
      let ancestor: Element | null = root;
      while (ancestor) {
        for (const animation of ancestor.getAnimations({ subtree: true }))
          animations.add(animation);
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
    let previous = "";
    let stableFrames = 0;
    for (let attempt = 0; attempt < 30; attempt += 1) {
      const animations = runningFiniteAnimations();
      if (animations.length > 0) {
        await Promise.all(animations.map((animation) => animation.finished.catch(() => undefined)));
      }
      await new Promise<void>((resolveFrame) => requestAnimationFrame(() => resolveFrame()));
      const current = layoutSignature();
      stableFrames =
        current === previous &&
        runningFiniteAnimations().length === 0 &&
        !panelWidthTransitionRunning()
          ? stableFrames + 1
          : 0;
      previous = current;
      if (stableFrames >= 2) return;
    }
    throw new Error("Idle composer geometry did not settle");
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
    throw new Error(
      `Set R2_IDLE_BASELINE_SOURCE_COMMIT=${baselineSourceCommit} for the baseline build`,
    );
  }
  const buildId = process.env.R2_IDLE_BASELINE_BUILD_ID;
  const sourceSha = process.env.R2_IDLE_BASELINE_SOURCE_SHA;
  if (!buildId) throw new Error("Set R2_IDLE_BASELINE_BUILD_ID for baseline provenance");
  if (!sourceSha) throw new Error("Set R2_IDLE_BASELINE_SOURCE_SHA for baseline provenance");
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
    provenance: {
      sourceCommit: sourceSha,
      buildId,
      settleRule:
        "Wait for finite animations, no running .wa-page-panel width transition, and stable panel/composer/card/toolbar/spacer rects across at least two animation frames.",
    },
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
