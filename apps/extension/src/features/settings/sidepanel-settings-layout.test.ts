import { readFileSync } from "node:fs";
import path from "node:path";
import { type Browser, chromium } from "@playwright/test";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const styles = path.resolve(__dirname, "../../styles");
const polish = path.join(styles, "sidepanel-polish.css");
const stylesheet = path.resolve(__dirname, "sidepanel-settings-r11.css");
const saveErrorText = "syntheticstoragefailurewithoutspaces".repeat(8);
const css = () =>
  [
    path.join(styles, "tokens-vars.css"),
    path.join(styles, "tokens.css"),
    path.join(styles, "surfaces.css"),
    polish,
    stylesheet,
  ]
    .map((file) => readFileSync(file, "utf8").replace(/@import[^;]+;/g, ""))
    .join("\n");

const markup = `<main class="wa-root wa-settings-view wa-settings-sidepanel" style="width:100vw">
  <section class="wa-set-body">
    <form class="wa-provider-form">
      <div class="wa-set-field" data-field="api-base">
        <div class="wa-set-field-head"><label>API Base</label></div>
        <input aria-label="API Base" value="https://example.test/v1">
      </div>
      <div class="wa-set-field" data-field="api-key">
        <div class="wa-set-field-head"><label>API Key</label></div>
        <div class="wa-secret-input">
          <input aria-label="API Key" placeholder="已清除，保存后生效">
          <button type="button" aria-label="显示 API Key">显示</button>
        </div>
        <span class="wa-set-field-actions">
          <button type="button" class="wa-site-toggle">仅本站</button>
          <button type="button" class="wa-set-text-btn">清除</button>
        </span>
      </div>
      <div class="wa-set-field" data-field="model">
        <div class="wa-set-field-head"><label>主模型</label></div>
        <input aria-label="主模型" value="model-name">
      </div>
    </form>
    <div class="wa-set-field" data-field="appearance">
      <div class="wa-set-field-head"><label>界面模式</label></div>
      <div class="wa-set-seg" role="radiogroup" aria-label="界面模式">
        <label><input type="radio" checked>完整面板</label>
        <label><input type="radio">Mini HUD</label>
      </div>
    </div>
  </section>
</main>`;

describe("sidepanel settings responsive layout (source CSS, real Chromium)", () => {
  let browser: Browser;

  beforeAll(async () => {
    browser = await chromium.launch({
      executablePath: chromium.executablePath(),
      args: ["--no-sandbox"],
    });
  });

  afterAll(async () => {
    await browser.close();
  });

  it("measures the actual sidepanel settings stylesheet", () => {
    expect(readFileSync(stylesheet, "utf8")).toContain("wa-settings-view.wa-settings-sidepanel");
  });

  for (const width of [320, 360, 380, 400, 420, 480, 500, 520, 521, 540, 574]) {
    it(`keeps provider fields in the single-column layout at ${width}px`, async () => {
      const page = await browser.newPage({ viewport: { width, height: 760 } });
      try {
        await page.setContent(
          `<html><head><style>${css()}</style></head><body style="margin:0">${markup}</body></html>`,
        );
        const result = await page.evaluate(() => {
          const pick = (selector: string) => document.querySelector(selector) as HTMLElement;
          const rect = (element: HTMLElement) => {
            const bounds = element.getBoundingClientRect();
            return { left: bounds.left, right: bounds.right, width: bounds.width };
          };
          const field = pick('[data-field="api-base"]');
          const input = pick('[data-field="api-base"] > input');
          const key = pick('[data-field="api-key"]');
          const keyInput = pick('[data-field="api-key"] .wa-secret-input');
          const actions = pick('[data-field="api-key"] .wa-set-text-btn');
          const appearance = pick('[data-field="appearance"]');
          const segment = pick('[data-field="appearance"] .wa-set-seg');
          const fieldStyle = getComputedStyle(field);
          const noActionsGrid = getComputedStyle(pick('[data-field="model"]')).gridTemplateColumns;
          return {
            viewport: innerWidth,
            overflow: document.documentElement.scrollWidth > innerWidth,
            field: rect(field),
            input: rect(input),
            fieldPaddingLeft: Number.parseFloat(fieldStyle.paddingLeft),
            fieldPaddingRight: Number.parseFloat(fieldStyle.paddingRight),
            key: rect(key),
            keyInput: rect(keyInput),
            actionMarginTop: getComputedStyle(actions).marginTop,
            appearance: rect(appearance),
            segment: rect(segment),
            noActionsGrid,
          };
        });

        expect(result.overflow).toBe(false);
        expect(result.segment.left).toBeGreaterThanOrEqual(result.appearance.left);
        expect(result.segment.right).toBeLessThanOrEqual(result.appearance.right);
        expect(result.segment.width).toBeGreaterThan(0);
        expect(result.noActionsGrid.trim().split(/\s+/u)).toHaveLength(1);
        if (width <= 520) {
          expect(result.input.left).toBeCloseTo(result.field.left + result.fieldPaddingLeft, 0);
          expect(result.input.right).toBeCloseTo(result.field.right - result.fieldPaddingRight, 0);
          expect(result.keyInput.width).toBeGreaterThan(result.input.width - 1);
          expect(result.actionMarginTop).toBe("0px");
        } else {
          expect(result.input.width).toBeGreaterThanOrEqual(190);
          expect(result.keyInput.width).toBeGreaterThanOrEqual(170);
        }
        await page.screenshot({ path: `/tmp/r11-sidepanel-settings-${width}.png` });
      } finally {
        await page.close();
      }
    });
  }

  it("wraps a long sidepanel save error without horizontal overflow", async () => {
    const width = 320;
    const page = await browser.newPage({ viewport: { width, height: 760 } });
    try {
      await page.setContent(
        `<html><head><style>${css()}</style></head><body style="margin:0"><main class="wa-root wa-settings-view wa-settings-sidepanel" style="width:100vw"><div class="wa-save-error-detail" role="alert">${saveErrorText}</div></main></body></html>`,
      );
      const result = await page.locator(".wa-save-error-detail").evaluate((element) => {
        const bounds = element.getBoundingClientRect();
        return {
          left: bounds.left,
          right: bounds.right,
          width: bounds.width,
          clientWidth: element.clientWidth,
          scrollWidth: element.scrollWidth,
          documentWidth: document.documentElement.scrollWidth,
        };
      });
      expect(result.left).toBeGreaterThanOrEqual(0);
      expect(result.right).toBeLessThanOrEqual(width);
      expect(result.width).toBeLessThanOrEqual(width);
      expect(result.scrollWidth).toBeLessThanOrEqual(result.clientWidth);
      expect(result.documentWidth).toBeLessThanOrEqual(width);
    } finally {
      await page.close();
    }
  });
});
