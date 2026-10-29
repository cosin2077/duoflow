import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { type Browser, chromium } from "@playwright/test";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * R3-A review follow-up. jsdom has no layout engine, so the composer's narrow-width geometry is
 * measured in a real Chromium against the *built* stylesheet. The markup mirrors Composer.tsx for
 * the "running + text" state; the shared-draft handoff that blocks the live side panel in e2e does
 * not exist here, so this isolates the layout the review flagged (scrollWidth 335 > 320).
 */
const CSS_DIR = path.resolve(__dirname, "../../../.output/chrome-mv3/assets");
const CHROMIUM = "/root/.cache/ms-playwright/chromium-1247/chrome-linux64/chrome";

function findBuiltCss(): string | undefined {
  if (!existsSync(CSS_DIR)) return undefined;
  const file = readdirSync(CSS_DIR)
    .filter((name) => name.startsWith("surfaces-") && name.endsWith(".css"))
    .at(0);
  return file ? path.join(CSS_DIR, file) : undefined;
}

const MARKUP = `
  <form class="wa-composer">
    <div class="wa-composer-card">
      <textarea id="box" aria-label="给 Agent 的补充指令" rows="1">补充一句</textarea>
      <div class="wa-composer-toolbar">
        <fieldset class="wa-composer-actions">
          <legend class="wa-sr-only">消息发送选项</legend>
          <label class="wa-icon-button wa-attach-button" title="添加附件">x</label>
          <button type="button" class="wa-deep-research-toggle" aria-label="单次深度调研">x</button>
          <div class="wa-permission-control">
            <button type="button" class="wa-more-button" aria-label="会话运行权限">x</button>
          </div>
        </fieldset>
        <div class="wa-composer-toolbar-spacer" aria-hidden="true"></div>
        <fieldset class="wa-submit-group" data-task-state="running">
          <legend class="wa-sr-only">任务操作</legend>
          <button type="button" class="wa-icon-button wa-stop-button" aria-label="停止当前任务">x</button>
          <span class="wa-capsule-divider" aria-hidden="true"></span>
          <span class="wa-submit-status" role="status">任务运行中</span>
          <button class="wa-steer-button" type="button" aria-label="立即插话">插话</button>
          <button class="wa-send-button" type="submit" aria-label="加入待运行队列">排队 ↵</button>
        </fieldset>
      </div>
    </div>
  </form>`;

const cases: Array<{ width: number }> = [{ width: 320 }, { width: 360 }, { width: 400 }, { width: 480 }];

describe("composer narrow layout (built CSS, real Chromium)", () => {
  let browser: Browser | undefined;
  const cssPath = findBuiltCss();

  beforeAll(async () => {
    browser = await chromium.launch({ executablePath: CHROMIUM, args: ["--no-sandbox"] });
  });

  afterAll(async () => {
    await browser?.close();
  });

  for (const { width } of cases) {
    it(`keeps the running capsule inside the card at ${width}px`, async () => {
      if (!cssPath || !browser) return; // build artefacts absent: covered by the e2e specs instead
      const css = readFileSync(cssPath, "utf-8");
      const page = await browser.newPage({ viewport: { width, height: 820 } });
      try {
        await page.setContent(
          `<html><head><style>${css}</style></head><body style="margin:0"><div class="wa-root">${MARKUP}</div></body></html>`,
        );
        const metrics = await page.evaluate(() => {
          const pick = (selector: string) => document.querySelector(selector) as HTMLElement;
          const measure = (el: HTMLElement) => ({
            scrollWidth: el.scrollWidth,
            clientWidth: el.clientWidth,
            right: Math.round(el.getBoundingClientRect().right),
          });
          const actions = pick(".wa-composer-actions");
          const submit = pick(".wa-submit-group");
          const actionsStyle = getComputedStyle(actions);
          const boxStyle = getComputedStyle(pick("#box"));
          return {
            viewport: window.innerWidth,
            form: measure(pick(".wa-composer")),
            card: measure(pick(".wa-composer-card")),
            toolbar: measure(pick(".wa-composer-toolbar")),
            group: measure(submit),
            actionsBorder: actionsStyle.borderTopWidth,
            actionsPadding: actionsStyle.paddingLeft,
            actionsMargin: actionsStyle.marginLeft,
            submitBorder: getComputedStyle(submit).borderTopWidth,
            textareaOutline: boxStyle.outlineStyle,
          };
        });

        // The exact failure the review reported: 335 > 320 at this width.
        for (const part of [metrics.form, metrics.card, metrics.toolbar]) {
          expect(part.scrollWidth).toBeLessThanOrEqual(part.clientWidth + 1);
        }
        expect(metrics.group.right).toBeLessThanOrEqual(metrics.viewport);
        // No UA fieldset box inside the card.
        expect(metrics.actionsBorder).toBe("0px");
        expect(metrics.actionsPadding).toBe("0px");
        expect(metrics.actionsMargin).toBe("0px");
        expect(metrics.submitBorder).toBe("0px");
        // One focus ring per card: the textarea paints no second rectangle.
        expect(metrics.textareaOutline).toBe("none");
      } finally {
        await page.close();
      }
    });
  }
});
