import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { type Browser, chromium } from "@playwright/test";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * R3-A review follow-up. jsdom has no layout engine, so the composer's narrow-width geometry is
 * measured in a real Chromium. The stylesheet is read from source (`surfaces.css` @imports
 * `tokens.css`), never from `.output/`, so a stale build can never turn this green. The browser
 * comes from Playwright's own install discovery instead of a pinned absolute path.
 */
const STYLES_DIR = path.resolve(__dirname, "../../styles");
const STYLESHEET = path.join(STYLES_DIR, "surfaces.css");
const TOKENS = path.join(STYLES_DIR, "tokens.css");

/**
 * surfaces.css starts with `@import "./tokens.css"`, which cannot resolve inside a setContent
 * document. Inline the imported sheet first so the measured cascade is the real one.
 */
function loadStylesheet(): string {
  const surfaces = readFileSync(STYLESHEET, "utf-8");
  const tokens = readFileSync(TOKENS, "utf-8");
  return `${tokens}\n${surfaces.replace(/@import\s+["']\.\/tokens\.css["'];?/g, "")}`;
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
        </fieldset>
      </div>
    </div>
  </form>`;

/** Composer's "running, empty input" state: capsule status + stop, no steer/queue buttons. */
const WIDTHS = [320, 360, 400, 480];

describe("composer narrow layout (source CSS, real Chromium)", () => {
  let browser: Browser | undefined;

  beforeAll(async () => {
    // Playwright's own install discovery: no pinned absolute path in the repo.
    browser = await chromium.launch({
      executablePath: chromium.executablePath(),
      args: ["--no-sandbox"],
    });
  });

  afterAll(async () => {
    await browser?.close();
  });

  // A missing stylesheet is a broken checkout, not a pass: fail loudly instead of returning.
  it("finds the source stylesheet it measures", () => {
    expect(existsSync(STYLESHEET), `missing stylesheet: ${STYLESHEET}`).toBe(true);
    expect(readFileSync(STYLESHEET, "utf-8")).toContain('@import "./tokens.css"');
  });

  for (const width of WIDTHS) {
    it(`keeps the running capsule inside the card at ${width}px`, async () => {
      if (!browser) throw new Error("chromium did not start");
      const css = loadStylesheet();
      const page = await browser.newPage({ viewport: { width, height: 820 } });
      try {
        await page.setContent(
          `<html><head><style>${css}</style></head><body style="margin:0"><div class="wa-root">${MARKUP}</div></body></html>`,
        );
        // Focus the textarea so the card's single focus ring is part of the measurement.
        await page.locator("#box").focus();
        const metrics = await page.evaluate(() => {
          const pick = (selector: string) => document.querySelector(selector) as HTMLElement;
          const measure = (el: HTMLElement) => ({
            scrollWidth: el.scrollWidth,
            clientWidth: el.clientWidth,
            right: Math.round(el.getBoundingClientRect().right),
          });
          const actionsStyle = getComputedStyle(pick(".wa-composer-actions"));
          const submit = pick(".wa-submit-group");
          const box = pick("#box");
          const cardStyle = getComputedStyle(pick(".wa-composer-card"));
          const boxStyle = getComputedStyle(box);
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
            textareaShadow: boxStyle.boxShadow,
            cardShadow: cardStyle.boxShadow,
            focused: document.activeElement === box,
          };
        });

        expect(metrics.focused).toBe(true);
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
        // One focus ring per card: the focused textarea paints no inner rectangle...
        expect(metrics.textareaOutline).toBe("none");
        expect(metrics.textareaShadow).toBe("none");
        // ...because the card itself carries it.
        expect(metrics.cardShadow).not.toBe("none");
      } finally {
        await page.close();
      }
    });
  }
});
