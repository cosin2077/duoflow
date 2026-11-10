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
const SIDEPANEL_POLISH = path.join(STYLES_DIR, "sidepanel-polish.css");
const R11_CHAT = path.join(STYLES_DIR, "r11-chat.css");

/**
 * surfaces.css starts with `@import "./tokens.css"`, which cannot resolve inside a setContent
 * document. Inline the imported sheet first so the measured cascade is the real one.
 */
function loadStylesheet(): string {
  const surfaces = readFileSync(STYLESHEET, "utf-8");
  const tokens = readFileSync(TOKENS, "utf-8");
  return `${tokens}\n${surfaces.replace(/@import\s+["']\.\/tokens\.css["'];?/g, "")}`;
}

function loadSidepanelStylesheet(): string {
  return `${loadStylesheet()}\n${readFileSync(SIDEPANEL_POLISH, "utf-8")}\n${readFileSync(R11_CHAT, "utf-8")}`;
}

const MARKUP = `
  <div class="wa-extension-chat"><div class="wa-chat-composer-slot"><form class="wa-composer" data-task-state="running">
    <div class="wa-composer-card"><textarea id="box" rows="1">补充一句</textarea>
      <div class="wa-composer-toolbar">
        <div class="wa-send-mode" role="radiogroup" aria-label="运行中发送方式"><button role="radio" aria-checked="true">排队</button><button role="radio" aria-checked="false">插话</button></div>
        <div class="wa-composer-toolbar-spacer"></div>
        <button class="wa-composer-stop" aria-label="停止任务"><span></span></button><button class="wa-send-button">排队</button>
      </div>
    </div>
  </form></div></div>`;

/** Composer's running controls keep their slots while the draft is empty or non-empty. */
const WIDTHS = [320, 360, 400, 480];

function runningSidePanelMarkup(
  hasText: boolean,
  state: "running" | "locked" | "steering" = "running",
): string {
  const reserveMode = state !== "running";
  const reserveSend = state === "locked";
  const queueMode = `<div class="wa-r11-queue-mode${reserveMode ? " is-reserved" : ""}" role="radiogroup" aria-label="运行中发送方式"${reserveMode ? ' aria-hidden="true"' : ""}>
        <button role="radio" aria-checked="true"${reserveMode ? ' tabindex="-1" disabled' : ""}>排队</button><button role="radio" aria-checked="false"${reserveMode ? ' tabindex="-1" disabled' : ""}>插话</button>
      </div>`;
  const sendButton = `<button class="wa-send-button${reserveSend ? " is-reserved" : ""}" aria-label="排队"${reserveSend ? ' aria-hidden="true" tabindex="-1" disabled' : hasText ? "" : " disabled"}><svg width="16" height="16"></svg></button>`;
  return `
  <main class="wa-root wa-extension-shell is-chat">
    <section class="wa-chat-shell is-sidepanel">
      <form class="wa-composer" data-task-state="running">
        <div class="wa-composer-card">
          <div class="wa-composer-input-wrap"><textarea id="sidepanel-box" rows="1">${hasText ? "补充一句" : ""}</textarea></div>
          <div class="wa-composer-toolbar">
            <fieldset class="wa-composer-actions">
              <label class="wa-icon-button wa-attach-button"><svg width="16" height="16"></svg></label>
              <button class="wa-deep-research-toggle"><svg width="15" height="15"></svg><span class="wa-r9-tool-label">深度调研</span></button>
            </fieldset>
            <div class="wa-composer-permission is-running"><div class="wa-permission-control">
              <button class="wa-more-button"><svg width="16" height="16"></svg><span class="wa-r9-permission-label">权限</span></button>
            </div></div>
            <div class="wa-composer-toolbar-spacer" aria-hidden="true"></div>
            ${queueMode}
            <button class="wa-composer-stop" aria-label="停止任务"><span></span></button>
            ${sendButton}
          </div>
        </div>
      </form>
    </section>
  </main>`;
}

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
          const actionsStyle = getComputedStyle(pick(".wa-send-mode"));
          const submit = pick(".wa-composer-stop");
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
        expect(metrics.actionsPadding).toBe("2px");
        expect(metrics.actionsMargin).toBe("4px");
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

describe("sidepanel running composer controls (source CSS, real Chromium)", () => {
  let browser: Browser | undefined;

  beforeAll(async () => {
    browser = await chromium.launch({
      executablePath: chromium.executablePath(),
      args: ["--no-sandbox"],
    });
  });

  afterAll(async () => {
    await browser?.close();
  });

  it("loads the native sidepanel sizing tokens into the Chromium fixture", async () => {
    if (!browser) throw new Error("chromium did not start");
    const page = await browser.newPage({ viewport: { width: 360, height: 820 } });
    try {
      await page.setContent(
        `<html><head><style>${loadSidepanelStylesheet()}</style></head><body style="margin:0">${runningSidePanelMarkup(false)}</body></html>`,
      );
      const tokens = await page.locator(".wa-root.wa-extension-shell").evaluate((element) => {
        const style = getComputedStyle(element);
        return {
          actionSize: style.getPropertyValue("--wa-2xl").trim(),
          sendSize: style.getPropertyValue("--wa-size-send").trim(),
        };
      });
      expect(tokens).toEqual({ actionSize: "32px", sendSize: "36px" });
    } finally {
      await page.close();
    }
  });

  for (const width of [280, 320, 360, 400]) {
    it(`keeps the queue, stop, and send controls inside the sidepanel at ${width}px`, async () => {
      if (!browser) throw new Error("chromium did not start");
      const page = await browser.newPage({ viewport: { width, height: 820 } });
      try {
        await page.setContent(
          `<html><head><style>${loadSidepanelStylesheet()}</style></head><body style="margin:0">${runningSidePanelMarkup(true)}</body></html>`,
        );
        const bounds = await page.evaluate(() => {
          const pick = (selector: string) => document.querySelector(selector) as HTMLElement;
          const box = (element: HTMLElement) => {
            const rect = element.getBoundingClientRect();
            return { left: rect.left, right: rect.right };
          };
          const toolbar = pick(".wa-composer-toolbar");
          const card = pick(".wa-composer-card");
          return {
            viewportWidth: innerWidth,
            documentWidth: document.documentElement.scrollWidth,
            toolbarWidth: toolbar.clientWidth,
            toolbarScrollWidth: toolbar.scrollWidth,
            card: box(card),
            queue: box(pick(".wa-r11-queue-mode")),
            stop: box(pick(".wa-composer-stop")),
            send: box(pick(".wa-send-button")),
          };
        });

        expect(bounds.documentWidth).toBeLessThanOrEqual(bounds.viewportWidth);
        expect(bounds.toolbarScrollWidth).toBeLessThanOrEqual(bounds.toolbarWidth + 1);
        for (const control of [bounds.queue, bounds.stop, bounds.send]) {
          expect(control.left).toBeGreaterThanOrEqual(bounds.card.left);
          expect(control.right).toBeLessThanOrEqual(bounds.card.right);
        }
      } finally {
        await page.close();
      }
    });
  }

  it("keeps the queue, stop, and send controls in fixed slots while typing", async () => {
    if (!browser) throw new Error("chromium did not start");
    const page = await browser.newPage({ viewport: { width: 360, height: 820 } });
    try {
      const controls = async (hasText: boolean) => {
        await page.setContent(
          `<html><head><style>${loadSidepanelStylesheet()}</style></head><body style="margin:0">${runningSidePanelMarkup(hasText)}</body></html>`,
        );
        return page.evaluate(() => {
          const box = (selector: string) => {
            const rect = document.querySelector(selector)?.getBoundingClientRect();
            return rect ? { left: rect.left, right: rect.right } : null;
          };
          return {
            queue: box(".wa-r11-queue-mode"),
            stop: box(".wa-composer-stop"),
            send: box(".wa-send-button"),
            sendDisabled: (document.querySelector(".wa-send-button") as HTMLButtonElement).disabled,
          };
        });
      };

      const empty = await controls(false);
      const draft = await controls(true);
      expect(empty.sendDisabled).toBe(true);
      expect(draft.sendDisabled).toBe(false);
      for (const name of ["queue", "stop", "send"] as const) {
        expect(empty[name]).not.toBeNull();
        expect(draft[name]).not.toBeNull();
        const message = `${name}: empty=${JSON.stringify(empty[name])}, draft=${JSON.stringify(draft[name])}`;
        expect(draft[name]?.left, message).toBeCloseTo(empty[name]?.left ?? Number.NaN, 0);
        expect(draft[name]?.right, message).toBeCloseTo(empty[name]?.right ?? Number.NaN, 0);
      }
    } finally {
      await page.close();
    }
  });

  it("keeps hidden sidepanel controls in their slots while locked or auto-steering", async () => {
    if (!browser) throw new Error("chromium did not start");
    const page = await browser.newPage({ viewport: { width: 360, height: 820 } });
    try {
      const controls = async (state: "running" | "locked" | "steering") => {
        await page.setContent(
          `<html><head><style>${loadSidepanelStylesheet()}</style></head><body style="margin:0">${runningSidePanelMarkup(false, state)}</body></html>`,
        );
        return page.evaluate(() => {
          const box = (selector: string) => {
            const rect = document.querySelector(selector)?.getBoundingClientRect();
            return rect ? { left: rect.left, right: rect.right, width: rect.width } : null;
          };
          return {
            queue: box(".wa-r11-queue-mode"),
            stop: box(".wa-composer-stop"),
            send: box(".wa-send-button"),
          };
        });
      };

      const running = await controls("running");
      for (const state of ["locked", "steering"] as const) {
        const current = await controls(state);
        for (const name of ["queue", "stop", "send"] as const) {
          expect(current[name]).not.toBeNull();
          const message = `${state} ${name}: running=${JSON.stringify(running[name])}, current=${JSON.stringify(current[name])}`;
          expect(current[name]?.left, message).toBeCloseTo(running[name]?.left ?? Number.NaN, 0);
          expect(current[name]?.right, message).toBeCloseTo(running[name]?.right ?? Number.NaN, 0);
        }
      }
    } finally {
      await page.close();
    }
  });
});

describe("in-page reading column alignment (source CSS, real Chromium)", () => {
  let browser: Browser | undefined;

  beforeAll(async () => {
    browser = await chromium.launch({
      executablePath: chromium.executablePath(),
      args: ["--no-sandbox"],
    });
  });

  afterAll(async () => {
    await browser?.close();
  });

  for (const width of [420, 1200]) {
    it(`aligns the welcome content and composer at ${width}px`, async () => {
      if (!browser) throw new Error("chromium did not start");
      const page = await browser.newPage({ viewport: { width, height: 760 } });
      try {
        await page.setContent(`<html><head><style>${loadStylesheet()}</style></head><body style="margin:0">
          <main class="wa-root wa-page-root" style="width:${width}px;height:760px">
            <section class="wa-chat-shell" style="display:flex;width:100%;height:100%;flex-direction:column">
              <div class="wa-message-scroll"><div class="wa-conversation-empty-state">
                <strong>从当前页面开始</strong><div class="wa-r9-template-list"><button>快速开始</button></div>
              </div></div>
              <div class="wa-chat-composer-slot"><form class="wa-composer"><div class="wa-composer-card">输入框</div></form></div>
            </section>
          </main>
        </body></html>`);
        const boxes = await page.evaluate(() => {
          const read = (selector: string) => {
            const rect = document.querySelector(selector)?.getBoundingClientRect();
            if (!rect) throw new Error(`missing ${selector}`);
            return { left: Math.round(rect.left), width: Math.round(rect.width) };
          };
          return {
            welcome: read(".wa-conversation-empty-state"),
            composer: read(".wa-chat-composer-slot"),
          };
        });
        expect(boxes.welcome).toEqual(boxes.composer);
        expect(boxes.composer.width).toBe(width === 420 ? 370 : 800);
      } finally {
        await page.close();
      }
    });
  }
});

/**
 * The in-page panel injects ONLY tokens.css (`PageAgentApp.tsx` imports
 * `tokens.css?inline`), so any label the side panel hides in surfaces.css must
 * also be hidden there. Otherwise the 38-44px page controls squeeze each
 * character onto its own line and the text runs over the placeholder.
 */
describe("in-page panel composer labels (tokens.css only, real Chromium)", () => {
  const pagePanelMarkup = `
    <div class="wa-root wa-page-root">
      <section class="wa-chat-shell">
        <form class="wa-composer">
          <div class="wa-composer-card">
            <textarea id="panel-box" rows="1" placeholder="告诉我你想在页面上做什么..."></textarea>
            <div class="wa-composer-toolbar">
              <fieldset class="wa-composer-actions">
                <label class="wa-icon-button wa-attach-button"><svg width="16" height="16"></svg></label>
                <button class="wa-deep-research-toggle"><svg width="15" height="15"></svg><span class="wa-r9-tool-label">深度调研</span></button>
              </fieldset>
              <div class="wa-composer-permission"><div class="wa-permission-control">
              <button class="wa-more-button"><svg width="16" height="16"></svg><span class="wa-r9-permission-label">跟随全局设置</span></button>
              </div></div>
              <div class="wa-composer-toolbar-spacer" aria-hidden="true"></div>
              <button class="wa-send-button"><svg width="16" height="16"></svg></button>
            </div>
          </div>
        </form>
      </section>
    </div>`;

  let browser: Browser | undefined;

  beforeAll(async () => {
    browser = await chromium.launch({
      executablePath: chromium.executablePath(),
      args: ["--no-sandbox"],
    });
  });

  afterAll(async () => {
    await browser?.close();
  });

  for (const width of [320, 360, 400]) {
    it(`keeps the permission label visible inside the page panel at ${width}px`, async () => {
      if (!browser) throw new Error("chromium did not start");
      const page = await browser.newPage({ viewport: { width, height: 700 } });
      try {
        await page.setContent(
          `<html><head><style>${readFileSync(TOKENS, "utf-8")}</style></head><body style="margin:0">${pagePanelMarkup}</body></html>`,
        );
        const metrics = await page.evaluate(() => {
          const pick = (selector: string) => document.querySelector(selector) as HTMLElement;
          const rect = (element: HTMLElement) => {
            const box = element.getBoundingClientRect();
            return { left: box.left, right: box.right, top: box.top, bottom: box.bottom };
          };
          const overlaps = (a: ReturnType<typeof rect>, b: ReturnType<typeof rect>) =>
            !(a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top);
          const toolLabel = pick(".wa-r9-tool-label");
          const permissionLabel = pick(".wa-r9-permission-label");
          const textarea = pick("#panel-box");
          const permissionButton = pick(".wa-more-button");
          return {
            toolLabelDisplay: getComputedStyle(toolLabel).display,
            permissionLabelDisplay: getComputedStyle(permissionLabel).display,
            permissionOverflow: permissionButton.scrollHeight - permissionButton.clientHeight,
            labelOverlapsTextarea:
              overlaps(rect(toolLabel), rect(textarea)) ||
              overlaps(rect(permissionLabel), rect(textarea)),
          };
        });

        // Flex items report blockified display when visible; at 320/360 the compact copy is hidden.
        expect(metrics.toolLabelDisplay).toBe(width < 400 ? "none" : "block");
        expect(metrics.permissionLabelDisplay).not.toBe("none");
        // The text chip remains within the wrapping toolbar and cannot reach the textarea.
        expect(metrics.permissionOverflow).toBeLessThanOrEqual(0);
        expect(metrics.labelOverlapsTextarea).toBe(false);
      } finally {
        await page.close();
      }
    });
  }
});
