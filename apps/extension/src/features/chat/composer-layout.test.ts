import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { type Browser, chromium, type Page } from "@playwright/test";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * R3-A review follow-up. jsdom has no layout engine, so the composer's narrow-width geometry is
 * measured in a real Chromium. The stylesheet is read from source (`surfaces.css` @imports
 * `tokens.css`), never from `.output/`, so a stale build can never turn this green. The browser
 * comes from Playwright's own install discovery instead of a pinned absolute path.
 */
const STYLES_DIR = path.resolve(__dirname, "../../styles");
const STYLESHEET = path.join(STYLES_DIR, "surfaces.css");
const TOKENS_VARS = path.join(STYLES_DIR, "tokens-vars.css");
const TOKENS = path.join(STYLES_DIR, "tokens.css");
const SIDEPANEL_POLISH = path.join(STYLES_DIR, "sidepanel-polish.css");
const R11_CHAT = path.join(STYLES_DIR, "r11-chat.css");

/**
 * surfaces.css starts with `@import "./tokens.css"`, which cannot resolve inside a setContent
 * document. Inline the imported sheets first so the measured cascade is the real one.
 */
function loadStylesheet(): string {
  const surfaces = readFileSync(STYLESHEET, "utf-8");
  const tokensVars = readFileSync(TOKENS_VARS, "utf-8");
  const tokens = readFileSync(TOKENS, "utf-8").replace(
    /@import\s+["']\.\/tokens-vars\.css["'];?/g,
    "",
  );
  return `${tokensVars}\n${tokens}\n${surfaces.replace(/@import\s+["']\.\/tokens\.css["'];?/g, "")}`;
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
        <button class="wa-composer-stop" aria-label="停止任务"><svg class="wa-composer-stop-ring" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10" /></svg><span class="wa-composer-stop-square"></span></button><button class="wa-send-button">排队</button>
      </div>
    </div>
  </form></div></div>`;

/** Composer's running controls keep their slots while the draft is empty or non-empty. */
const WIDTHS = [320, 360, 400, 480];

/**
 * Mirrors the real composer toolbar (Composer.tsx): attach fieldset, page context, permission
 * trigger, spacer, then send and stop in the side panel's order.
 */
function runningSidePanelMarkup(
  hasText: boolean,
  state: "running" | "locked" | "steering" = "running",
): string {
  const reserveSend = state === "locked";
  const sendButton =
    hasText || state !== "running"
      ? `<button class="wa-send-button${reserveSend ? " is-reserved" : ""}" aria-label="排队"${reserveSend ? ' aria-hidden="true" tabindex="-1" disabled' : ""}><svg width="16" height="16"></svg></button>`
      : "";
  return `
  <main class="wa-root wa-extension-shell is-chat">
    <section class="wa-chat-shell is-sidepanel" style="display:flex;width:100%">
      <form class="wa-composer is-active" data-task-state="${state === "steering" ? "steering" : "running"}">
        <div class="wa-composer-card">
          <div class="wa-composer-input-wrap"><textarea id="sidepanel-box" rows="1">${hasText ? "补充一句" : ""}</textarea></div>
          <div class="wa-composer-toolbar">
            <fieldset class="wa-composer-actions">
              <label class="wa-icon-button wa-attach-button"><svg width="16" height="16"></svg></label>
            </fieldset>
            <div class="wa-composer-permission is-running"><div class="wa-permission-control">
              <button class="wa-more-button"><svg width="14" height="14"></svg><span class="wa-r9-permission-label">跟随全局</span><svg class="wa-r9-chevron" width="12" height="12"></svg></button>
            </div></div>
            <div class="wa-composer-toolbar-spacer" aria-hidden="true"></div>
            ${sendButton}
            <button class="wa-composer-stop" aria-label="停止任务"${state === "locked" ? "" : ""}><svg class="wa-composer-stop-ring" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10" /></svg><span class="wa-composer-stop-square"></span></button>
          </div>
        </div>
      </form>
    </section>
  </main>`;
}

async function waitForToolbarLayout(page: Page) {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await Promise.all(
      document
        .getAnimations()
        .filter((animation) => animation.effect?.getComputedTiming().iterations !== Infinity)
        .map((animation) => animation.finished.catch(() => undefined)),
    );
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  });
}

async function measureRunningSidepanel(page: Page) {
  await waitForToolbarLayout(page);
  return page.evaluate(() => {
    const pick = (selector: string) => document.querySelector<HTMLElement>(selector);
    const rect = (element: Element) => {
      const { left, right, top, bottom, width, height } = element.getBoundingClientRect();
      return { left, right, top, bottom, width, height };
    };
    const toolbar = pick(".wa-composer-toolbar");
    const card = pick(".wa-composer-card");
    const stop = pick(".wa-composer-stop");
    const send = pick(".wa-send-button");
    if (!toolbar || !card || !stop) throw new Error("Running composer fixture is missing");
    const controls = [
      ...toolbar.querySelectorAll<HTMLElement>(
        ".wa-attach-button,.wa-deep-research-toggle,.wa-more-button,.wa-composer-stop,.wa-send-button",
      ),
    ].filter((element) => {
      const style = getComputedStyle(element);
      return style.display !== "none" && element.getClientRects().length > 0;
    });
    return {
      viewportWidth: innerWidth,
      documentWidth: document.documentElement.scrollWidth,
      toolbarWidth: toolbar.clientWidth,
      toolbarScrollWidth: toolbar.scrollWidth,
      card: rect(card),
      controls: controls.map(rect),
      stop: rect(stop),
      send: send ? rect(send) : null,
      sendReserved: pick(".wa-send-button")?.getAttribute("aria-hidden") === "true",
    };
  });
}

/**
 * The side panel's running toolbar keeps desktop sizing: 44px is the in-page drawer's touch
 * contract, not the side panel's. What must hold instead is that every control fits inside the
 * card, keeps its own box, and stays ordered without overlapping.
 */
function expectRunningSidepanelFits(bounds: Awaited<ReturnType<typeof measureRunningSidepanel>>) {
  expect(bounds.documentWidth).toBeLessThanOrEqual(bounds.viewportWidth);
  expect(bounds.toolbarScrollWidth).toBeLessThanOrEqual(bounds.toolbarWidth + 1);
  expect(bounds.controls.length).toBeGreaterThanOrEqual(3);
  for (const control of bounds.controls) {
    expect(control.width).toBeGreaterThanOrEqual(28);
    expect(control.height).toBeGreaterThanOrEqual(28);
    expect(control.left).toBeGreaterThanOrEqual(bounds.card.left);
    expect(control.right).toBeLessThanOrEqual(bounds.card.right);
    expect(control.top).toBeGreaterThanOrEqual(bounds.card.top);
    expect(control.bottom).toBeLessThanOrEqual(bounds.card.bottom);
  }
  for (let index = 1; index < bounds.controls.length; index++) {
    const previous = bounds.controls[index - 1];
    const current = bounds.controls[index];
    if (!previous || !current) throw new Error("Running control disappeared");
    expect(previous.right).toBeLessThanOrEqual(current.left + 1);
  }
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
    it(`keeps actual running controls inside the sidepanel at ${width}px`, async () => {
      if (!browser) throw new Error("chromium did not start");
      const page = await browser.newPage({ viewport: { width, height: 820 } });
      try {
        for (const hasText of [false, true]) {
          await page.setContent(
            `<html><head><style>${loadSidepanelStylesheet()}</style></head><body style="margin:0">${runningSidePanelMarkup(hasText)}</body></html>`,
          );
          const bounds = await measureRunningSidepanel(page);
          expectRunningSidepanelFits(bounds);
          expect(Boolean(bounds.send)).toBe(hasText);
        }
      } finally {
        await page.close();
      }
    });
  }

  it("keeps stop aligned while sending becomes available for a nonempty draft", async () => {
    if (!browser) throw new Error("chromium did not start");
    const page = await browser.newPage({ viewport: { width: 360, height: 820 } });
    try {
      const layouts = [];
      for (const hasText of [false, true]) {
        await page.setContent(
          `<html><head><style>${loadSidepanelStylesheet()}</style></head><body style="margin:0">${runningSidePanelMarkup(hasText)}</body></html>`,
        );
        const bounds = await measureRunningSidepanel(page);
        expectRunningSidepanelFits(bounds);
        expect(Boolean(bounds.send)).toBe(hasText);
        layouts.push(bounds);
      }
      const [empty, draft] = layouts;
      if (!empty || !draft) throw new Error("Both draft layouts are required");
      expect(draft.stop).toEqual(empty.stop);
      expect(draft.card).toEqual(empty.card);
    } finally {
      await page.close();
    }
  });

  it("reserves locked controls and keeps auto-steering controls inside the card", async () => {
    if (!browser) throw new Error("chromium did not start");
    const page = await browser.newPage({ viewport: { width: 360, height: 820 } });
    try {
      for (const state of ["running", "locked", "steering"] as const) {
        await page.setContent(
          `<html><head><style>${loadSidepanelStylesheet()}</style></head><body style="margin:0">${runningSidePanelMarkup(false, state)}</body></html>`,
        );
        const bounds = await measureRunningSidepanel(page);
        expectRunningSidepanelFits(bounds);
        expect(bounds.sendReserved).toBe(state === "locked");
        expect(Boolean(bounds.send)).toBe(state !== "running");
      }
    } finally {
      await page.close();
    }
  });
});

/**
 * The queue tray sits in the same shell as the composer, so it must share the composer card's
 * width and gutters. Before this contract it spanned the full slot (the global
 * `.wa-chat-shell .wa-message-queue { margin-inline: 0 }`) while `.wa-composer` carried its own
 * 12px side padding: the tray stuck out past the card on both sides.
 */
/**
 * The side panel keeps one control scale whether or not a run is active. The 44px touch target
 * contract belongs to the in-page drawer (`.wa-page-root`), not to the side panel: restating it as
 * a bare `.is-sidepanel .is-active` rule made every idle 28/32px control jump to 44px, drop its
 * background and label, and grow the toolbar from 36px to 44px mid-run.
 */
describe("sidepanel toolbar keeps one scale across run states (source CSS, real Chromium)", () => {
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

  const idleMarkup = `
    <html><head><style>${loadSidepanelStylesheet()}</style></head><body style="margin:0">
      <main class="wa-root wa-extension-shell is-chat">
        <section class="wa-chat-shell is-sidepanel" style="display:flex;width:100%">
          <form class="wa-composer" data-task-state="idle">
            <div class="wa-composer-card">
              <div class="wa-composer-input-wrap"><textarea id="idle-box" rows="1"></textarea></div>
              <div class="wa-composer-toolbar">
                <fieldset class="wa-composer-actions">
                  <label class="wa-icon-button wa-attach-button"><svg width="16" height="16"></svg></label>
                </fieldset>
                <div class="wa-composer-permission"><div class="wa-permission-control">
                  <button class="wa-more-button"><svg width="14" height="14"></svg><span class="wa-r9-permission-label">跟随全局</span><svg class="wa-r9-chevron" width="12" height="12"></svg></button>
                </div></div>
                <div class="wa-composer-toolbar-spacer" aria-hidden="true"></div>
                <button class="wa-send-button" aria-label="发送指令"><svg width="16" height="16"></svg></button>
              </div>
            </div>
          </form>
        </section>
      </main></body></html>`;

  const readToolbar = () => {
    const read = (selector: string) => {
      const element = document.querySelector<HTMLElement>(selector);
      if (!element || element.getClientRects().length === 0) return null;
      const rect = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      return {
        width: Math.round(rect.width),
        height: Math.round(rect.height),
        background: style.backgroundColor,
        radius: style.borderRadius,
      };
    };
    const toolbar = document.querySelector<HTMLElement>(".wa-composer-toolbar");
    return {
      toolbarHeight: toolbar ? Math.round(toolbar.getBoundingClientRect().height) : 0,
      // Compare the horizontal rhythm only: a two-value gap keeps the same column spacing.
      toolbarGap: toolbar ? getComputedStyle(toolbar).columnGap : "",
      attach: read(".wa-attach-button"),
      permission: read(".wa-permission-control .wa-more-button"),
      permissionLabel: read(".wa-r9-permission-label"),
      send: read(".wa-send-button"),
      stop: read(".wa-composer-stop"),
    };
  };

  for (const width of [320, 360, 400]) {
    it(`keeps the idle control scale while running at ${width}px`, async () => {
      if (!browser) throw new Error("chromium did not start");
      const page = await browser.newPage({ viewport: { width, height: 820 } });
      try {
        await page.setContent(idleMarkup);
        await waitForToolbarLayout(page);
        const idle = await page.evaluate(readToolbar);

        await page.setContent(
          `<html><head><style>${loadSidepanelStylesheet()}</style></head><body style="margin:0">${runningSidePanelMarkup(true)}</body></html>`,
        );
        await waitForToolbarLayout(page);
        const running = await page.evaluate(readToolbar);

        // Same toolbar rhythm: no height jump when a run starts or ends.
        expect(running.toolbarHeight).toBe(idle.toolbarHeight);
        expect(running.toolbarGap).toBe(idle.toolbarGap);
        // The same controls keep the same box, surface and label (attach narrows to 28px at <=385px).
        expect(idle.attach).toMatchObject({ width: width <= 385 ? 28 : 34, height: 34 });
        expect(running.attach).toEqual(idle.attach);
        expect(running.permission).toEqual(idle.permission);
        expect(running.permissionLabel).toEqual(idle.permissionLabel);
        expect(running.send).toEqual(idle.send);
        // The stop control is the send slot's twin, so it matches the send box.
        expect(running.stop?.width).toBe(idle.send?.width);
        expect(running.stop?.height).toBe(idle.send?.height);
        expect(running.stop?.radius).toBe(idle.send?.radius);
      } finally {
        await page.close();
      }
    });
  }
});

describe("sidepanel queue tray alignment (source CSS, real Chromium)", () => {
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

  const queueMarkup = (width: number) => `
    <html><head><style>${loadSidepanelStylesheet()}</style></head>
    <body style="margin:0"><main class="wa-root wa-extension-shell is-chat" style="width:${width}px;height:820px">
      <section class="wa-chat-shell is-sidepanel" style="display:flex;width:100%;height:100%;flex-direction:column">
        <div style="flex:1"></div>
        <div class="wa-chat-composer-slot">
          <section class="wa-message-queue" aria-label="排队中的指令">
            <header><strong>排队 1</strong><span>当前任务完成后依次发送</span></header>
            <ol><li>
              <span class="wa-queue-number">1</span>
              <span class="wa-queue-text">需要你帮我作为一个认知脚手架</span>
            </li></ol>
          </section>
          <div class="wa-chat-composer-content">
            <div class="wa-r9-page-context"><button class="wa-target-chip" type="button">
              <span class="wa-target-favicon"></span><span class="wa-target-label">当前页面 · www.nber.org</span>
            </button></div>
            <form class="wa-composer" data-task-state="running"><div class="wa-composer-card">
              <div class="wa-composer-input-wrap"><textarea rows="1" placeholder="继续补充指令"></textarea></div>
            </div></form>
          </div>
        </div>
      </section>
    </main></body></html>`;

  for (const width of [320, 360, 480]) {
    it(`aligns the queued tray with the composer card at ${width}px`, async () => {
      if (!browser) throw new Error("chromium did not start");
      const page = await browser.newPage({ viewport: { width, height: 820 } });
      try {
        await page.setContent(queueMarkup(width));
        const boxes = await page.evaluate(() => {
          const rect = (selector: string) => {
            const element = document.querySelector(selector);
            if (!element) throw new Error(`missing ${selector}`);
            const { left, right, width, top, bottom } = element.getBoundingClientRect();
            return {
              left: Math.round(left),
              right: Math.round(right),
              width: Math.round(width),
              top: Math.round(top),
              bottom: Math.round(bottom),
            };
          };
          return {
            tray: rect(".wa-message-queue"),
            card: rect(".wa-composer-card"),
            chip: rect(".wa-target-chip"),
            documentWidth: document.documentElement.scrollWidth,
          };
        });

        // Same left/right edges as the card: the tray is the card's extension, not a wider band.
        expect(boxes.tray.left).toBe(boxes.card.left);
        expect(boxes.tray.right).toBe(boxes.card.right);
        // No horizontal overflow at any supported width.
        expect(boxes.documentWidth).toBeLessThanOrEqual(width);
        // The target chip is its own row and must not overlap the tray above it.
        expect(boxes.chip.top).toBeGreaterThanOrEqual(boxes.tray.bottom);
      } finally {
        await page.close();
      }
    });
  }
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

  // Reading width follows `--wa-reading-width: clamp(560px, calc(56cqi + 192px), 880px)`
  // against the shell's content box (1px border each side in this fixture), inset by the 32px
  // gutter. Mirrors the panel contract in e2e/r7-page-modes.spec.ts.
  for (const [width, expected] of [
    [420, 386],
    [1200, 863],
  ] as const) {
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
        expect(boxes.composer.width).toBe(expected);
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
/**
 * The page panel injects ONLY tokens.css (`PageAgentApp.tsx` imports `tokens.css?inline`), so the
 * tray alignment it needs must live there as well — not just in the side panel's r11-chat.css.
 */
describe("in-page panel queue tray alignment (tokens.css only, real Chromium)", () => {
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

  for (const width of [320, 400, 480]) {
    it(`aligns the queued tray with the composer card at ${width}px`, async () => {
      if (!browser) throw new Error("chromium did not start");
      const page = await browser.newPage({ viewport: { width, height: 700 } });
      try {
        await page.setContent(
          `<html><head><style>${readFileSync(TOKENS, "utf-8")}</style></head><body style="margin:0">
            <main class="wa-root wa-page-root" style="width:${width}px;height:700px">
              <section class="wa-chat-shell" style="display:flex;width:100%;height:100%;flex-direction:column">
                <div style="flex:1"></div>
                <div class="wa-chat-composer-slot">
                  <section class="wa-message-queue" aria-label="排队中的指令">
                    <header><strong>排队 1</strong><span>当前任务完成后依次发送</span></header>
                    <ol><li><span class="wa-queue-number">1</span>
                      <span class="wa-queue-text">帮我做一个认知脚手架</span></li></ol>
                  </section>
                  <div class="wa-chat-composer-content">
                    <form class="wa-composer" data-task-state="running"><div class="wa-composer-card">
                      <div class="wa-composer-input-wrap"><textarea rows="1" placeholder="继续补充指令"></textarea></div>
                    </div></form>
                  </div>
                </div>
              </section>
            </main></body></html>`,
        );
        const boxes = await page.evaluate(() => {
          const rect = (selector: string) => {
            const element = document.querySelector(selector);
            if (!element) throw new Error(`missing ${selector}`);
            const { left, right } = element.getBoundingClientRect();
            return { left: Math.round(left), right: Math.round(right) };
          };
          return {
            tray: rect(".wa-message-queue"),
            card: rect(".wa-composer-card"),
            documentWidth: document.documentElement.scrollWidth,
          };
        });
        expect(boxes.tray).toEqual(boxes.card);
        expect(boxes.documentWidth).toBeLessThanOrEqual(width);
      } finally {
        await page.close();
      }
    });
  }

  it("keeps page context docked to the composer at both normal and compact heights while showing compact starters above the slot at compact height", async () => {
    if (!browser) throw new Error("chromium did not start");
    const markup = `
      <main class="wa-root wa-extension-shell is-chat" style="height:100vh">
        <div class="wa-extension-chat" style="height:100%">
          <section class="wa-sidepanel-chat" style="height:100%">
            <section class="wa-chat-shell is-sidepanel has-compact-starters" style="height:100%">
              <div class="wa-message-scroll"></div>
              <div class="wa-compact-starters">
                <button type="button"><span>精炼总结当前页面</span></button>
              </div>
              <div class="wa-chat-composer-slot">
                <div>
                  <div class="wa-r9-page-context">
                    <div class="wa-target-chips-row">
                      <button type="button" class="wa-target-chip"><span class="wa-target-label">当前页面 · 示例</span></button>
                    </div>
                  </div>
                  <div class="wa-chat-composer-content">
                    <form class="wa-composer">
                      <div class="wa-composer-card">
                        <div class="wa-composer-input-wrap"><textarea rows="1" placeholder="询问当前页面"></textarea></div>
                        <div class="wa-composer-toolbar"><div class="wa-composer-toolbar-spacer"></div></div>
                      </div>
                    </form>
                  </div>
                </div>
              </div>
            </section>
          </section>
        </div>
      </main>`;

    const measure = async (height: number) => {
      const page = await browser!.newPage({ viewport: { width: 420, height } });
      try {
        await page.setContent(
          `<!doctype html><html><head><style>${loadSidepanelStylesheet()}</style></head><body style="margin:0">${markup}</body></html>`,
        );
        return await page.evaluate(() => {
          const ctx = document.querySelector<HTMLElement>(".wa-r9-page-context")!;
          const starters = document.querySelector<HTMLElement>(".wa-compact-starters")!;
          const card = document.querySelector<HTMLElement>(".wa-composer-card")!;
          return {
            startersDisplay: getComputedStyle(starters).display,
            startersBottom: Math.round(starters.getBoundingClientRect().bottom),
            ctxTop: Math.round(ctx.getBoundingClientRect().top),
            cardBorderTopWidth: getComputedStyle(card).borderTopWidth,
            cardTopLeftRadius: getComputedStyle(card).borderTopLeftRadius,
            ctxBottom: Math.round(ctx.getBoundingClientRect().bottom),
            cardTop: Math.round(card.getBoundingClientRect().top),
          };
        });
      } finally {
        await page.close();
      }
    };

    const normal = await measure(760);
    expect(normal.startersDisplay).toBe("none");
    expect(normal.cardBorderTopWidth).toBe("0px");
    expect(normal.cardTopLeftRadius).toBe("0px");
    expect(normal.cardTop).toBe(normal.ctxBottom);

    const compact = await measure(600);
    expect(compact.startersDisplay).toBe("flex");
    expect(compact.startersBottom).toBeLessThanOrEqual(compact.ctxTop);
    expect(compact.cardBorderTopWidth).toBe("0px");
    expect(compact.cardTopLeftRadius).toBe("0px");
    expect(compact.cardTop).toBe(compact.ctxBottom);
  });
});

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
          const permissionLabel = pick(".wa-r9-permission-label");
          const textarea = pick("#panel-box");
          const permissionButton = pick(".wa-more-button");
          return {
            permissionLabelDisplay: getComputedStyle(permissionLabel).display,
            permissionOverflow: permissionButton.scrollHeight - permissionButton.clientHeight,
            labelOverlapsTextarea: overlaps(rect(permissionLabel), rect(textarea)),
          };
        });

        // Flex items report blockified display when visible; at 320/360 the compact copy is hidden.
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
