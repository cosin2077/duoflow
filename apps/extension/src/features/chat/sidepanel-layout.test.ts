import { readFileSync } from "node:fs";
import path from "node:path";
import { type Browser, chromium } from "@playwright/test";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const styles = path.resolve(__dirname, "../../styles");
const css = () =>
  readFileSync(path.join(styles, "tokens-vars.css"), "utf8") +
  readFileSync(path.join(styles, "tokens.css"), "utf8").replace(/@import[^;]+;/g, "") +
  readFileSync(path.join(styles, "surfaces.css"), "utf8").replace(/@import[^;]+;/g, "");
const sidepanelCss = () => css() + readFileSync(path.join(styles, "r11-chat.css"), "utf8");
const button = (label: string) =>
  `<button aria-label="${label}"><svg width="15" height="15"></svg></button>`;
// Mirrors the R9 single-row header; the live React navigation is covered by Playwright e2e.
const markup = `<main class="wa-root wa-extension-shell is-chat">
<nav class="wa-extension-nav">${["对话", "打开设置", "任务", "源码"].map(button).join("")}</nav>
<div class="wa-extension-chat"><section class="wa-sidepanel-chat"><section class="wa-chat-shell is-sidepanel">
<header class="wa-chat-header"><div class="wa-chat-identity"><h1><button aria-label="会话标题：打开历史与重命名">非常长的会话标题这是页面摘要这是页面摘要这是页面摘要</button></h1></div><div class="wa-r9-header-actions"><span class="wa-r9-run-state"><i></i>就绪</span><div class="wa-header-actions"><button class="wa-header-button" aria-label="新建会话"><svg width="15" height="15"></svg></button><div class="wa-conversation-menu"><button class="wa-header-button" aria-label="打开历史会话"><svg width="15" height="15"></svg></button></div><div class="wa-action-menu"><button class="wa-header-button wa-more-button" aria-label="更多对话操作"><svg width="15" height="15"></svg></button></div></div></div></header>
<div class="wa-selection-context-bar">选中的上下文</div><div class="wa-editor-handoff-notice">当前浏览页面与任务目标不同，请确认执行页面。</div>
<div class="wa-message-scroll"><ol class="wa-message-list"><li>消息内容</li></ol></div>
<div class="wa-chat-composer-slot"><div class="wa-r9-page-context"><span>当前页面</span><button class="wa-target-chip"><span class="wa-target-label">very-long-domain.example.test</span><span role="img" aria-label="页面不可用"><svg width="12" height="12"></svg></span></button></div><form class="wa-composer"><div class="wa-composer-card">
<ul class="wa-attachment-tray">${Array.from({ length: 8 }, (_, i) => `<li><button class="wa-attachment-preview" aria-label="预览附件 ${i}"><img width="40" height="40" alt="图片${i}" src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg'/%3E"><span>很长的图片附件名称${i}.png</span></button><button class="wa-attachment-remove" aria-label="移除附件 ${i}">×</button></li>`).join("")}</ul>
<textarea aria-label="指令" rows="1"></textarea><div class="wa-composer-toolbar">${button("添加附件")}${button("发送")}</div>
</div></form></div></section></section></div></main>`;

describe("R9 sidepanel narrow geometry (source CSS, real Chromium)", () => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await chromium.launch({
      executablePath: chromium.executablePath(),
      args: ["--no-sandbox"],
    });
  });
  afterAll(async () => {
    await browser?.close();
  });
  for (const width of [320, 360, 400, 480, 600]) {
    it(`keeps the single header row and wrapped attachments inside ${width}px`, async () => {
      const page = await browser.newPage({ viewport: { width, height: 820 } });
      try {
        await page.setContent(
          `<html><head><style>${css()}</style></head><body style="margin:0">${markup}</body></html>`,
        );
        const result = await page.evaluate(() => {
          const pick = (s: string) => document.querySelector(s) as HTMLElement;
          const rect = (s: string) => {
            const r = pick(s).getBoundingClientRect();
            return { top: r.top, bottom: r.bottom, right: r.right, height: r.height };
          };
          const tray = pick(".wa-attachment-tray");
          const removers = [...tray.querySelectorAll(".wa-attachment-remove")];
          return {
            header: rect(".wa-chat-header"),
            nav: rect(".wa-extension-nav"),
            tray: rect(".wa-attachment-tray"),
            message: rect(".wa-message-scroll"),
            notice: rect(".wa-editor-handoff-notice"),
            composer: rect(".wa-composer-card"),
            overflow: document.documentElement.scrollWidth > innerWidth,
            headerButtons: [...document.querySelectorAll(".wa-chat-header button")].map(
              (el) => el.getBoundingClientRect().right,
            ),
            headerActionSizes: [...document.querySelectorAll(".wa-chat-header button")]
              .map((el) => ({
                width: el.getBoundingClientRect().width,
                height: el.getBoundingClientRect().height,
              }))
              .filter((size) => size.height > 0),
            headerPartRights: [...document.querySelectorAll("header *")].map(
              (el) => el.getBoundingClientRect().right,
            ),
            rows: new Set(
              [...tray.children].map((el) => Math.round(el.getBoundingClientRect().top)),
            ).size,
            scrollable: tray.scrollHeight > tray.clientHeight,
            horizontalOverflow: tray.scrollWidth > tray.clientWidth,
            removeSizes: removers.map((el) => ({
              width: el.getBoundingClientRect().width,
              height: el.getBoundingClientRect().height,
            })),
            thumbnail: rect(".wa-attachment-tray img"),
          };
        });
        expect(result.header.height).toBe(48);
        expect(result.nav.height).toBe(0);
        expect(result.headerButtons.every((right) => right <= width)).toBe(true);
        expect(result.headerActionSizes).toHaveLength(4);
        expect(result.headerActionSizes.every((r) => r.height === 32)).toBe(true);
        expect(result.headerActionSizes.slice(1).every((r) => r.width >= 30 && r.width <= 32)).toBe(
          true,
        );
        expect(result.headerPartRights.every((right) => right <= width)).toBe(true);
        expect(result.overflow).toBe(false);
        expect(result.tray.right).toBeLessThanOrEqual(width);
        expect(result.composer.right).toBeLessThanOrEqual(width);
        expect(result.rows).toBeGreaterThan(1);
        expect(result.horizontalOverflow).toBe(false);
        expect(result.scrollable).toBe(result.rows > 3);
        expect(result.tray.height).toBeLessThanOrEqual(173);
        expect(result.thumbnail.height).toBe(40);
        expect(result.removeSizes.every((r) => r.width >= 24 && r.height >= 24)).toBe(true);
        expect(result.message.top).toBeGreaterThanOrEqual(result.notice.bottom);
        expect(result.message.bottom).toBeLessThanOrEqual(result.composer.top);
        expect(result.message.height).toBeGreaterThan(300);
        await page.screenshot({ path: `/tmp/r3b-layout-${width}.png` });
      } finally {
        await page.close();
      }
    });
  }

  it("opens the history drawer below the chat header", async () => {
    const page = await browser.newPage({ viewport: { width: 360, height: 820 } });
    try {
      const drawer = `<div class="wa-conversation-popover" style="position:fixed;left:0;right:0;bottom:0">
        <div class="wa-conversation-popover-title"><button class="wa-history-back" aria-label="返回对话">返回</button><h2>历史会话</h2><div class="wa-history-header-actions"><button class="wa-header-button" aria-label="新建会话">新建</button><button class="wa-header-button" aria-label="更多历史操作">更多</button></div></div>
      </div>`;
      // The live menu renders the drawer inside the header, so the hide rule must spare it.
      const openMarkup = markup.replace(
        `<div class="wa-header-actions"><button class="wa-header-button" aria-label="新建会话"><svg width="15" height="15"></svg></button><div class="wa-conversation-menu"><button class="wa-header-button" aria-label="打开历史会话"><svg width="15" height="15"></svg></button></div>`,
        `<div class="wa-header-actions"><button class="wa-header-button" aria-label="新建会话"><svg width="15" height="15"></svg></button><div class="wa-conversation-menu"><button class="wa-header-button" aria-label="打开历史会话"><svg width="15" height="15"></svg></button>${drawer}</div>`,
      );
      await page.setContent(
        `<html><head><style>${sidepanelCss()}</style></head><body style="margin:0">${openMarkup}</body></html>`,
      );
      const overlap = await page.evaluate(() => {
        const identity = document.querySelector(".wa-chat-identity") as HTMLElement | null;
        const menu = document.querySelector(".wa-conversation-menu") as HTMLElement | null;
        const back = document.querySelector(".wa-history-back") as HTMLElement | null;
        const title = document.querySelector(".wa-chat-identity button")?.getBoundingClientRect();
        const backBox = back?.getBoundingClientRect();
        if (!identity || !menu || !back || !title || !backBox) {
          return { titleHidden: false, drawerVisible: false, covered: false };
        }
        const titleStyle = getComputedStyle(identity);
        const backStyle = getComputedStyle(back);
        const menuStyle = getComputedStyle(menu);
        const intersects =
          backBox.top < title.bottom &&
          backBox.bottom > title.top &&
          backBox.left < title.right &&
          backBox.right > title.left;
        return {
          titleHidden: titleStyle.visibility === "hidden" && titleStyle.pointerEvents === "none",
          drawerVisible:
            menuStyle.visibility === "visible" &&
            menuStyle.pointerEvents !== "none" &&
            backStyle.visibility === "visible" &&
            backStyle.pointerEvents !== "none",
          covered: intersects && titleStyle.visibility === "hidden",
        };
      });
      expect(overlap).toEqual({ titleHidden: true, drawerVisible: true, covered: true });
    } finally {
      await page.close();
    }
  });

  for (const width of [320, 360, 400]) {
    it(`centers provider onboarding in the ${width}px empty state`, async () => {
      const page = await browser.newPage({ viewport: { width, height: 820 } });
      try {
        await page.setContent(`<html><head><style>${css()}</style></head><body style="margin:0">
          <main class="wa-root wa-extension-shell is-chat" style="width:100vw;height:820px">
            <div class="wa-message-scroll" style="height:100%">
              <div class="wa-conversation-empty-state">
                <div class="wa-provider-connect" role="status">
                  <strong>连接一个模型</strong><span>连接模型后即可开始</span>
                  <button type="button">连接模型</button>
                  <details class="wa-onboarding-permissions"><summary>权限说明</summary><p>权限内容</p></details>
                </div>
              </div>
            </div>
          </main>
        </body></html>`);
        const centers = await page.evaluate(() => {
          const center = (selector: string) => {
            const rect = document.querySelector(selector)?.getBoundingClientRect();
            if (!rect) throw new Error(`Missing element: ${selector}`);
            return rect.left + rect.width / 2;
          };
          const scroll = document.querySelector(".wa-message-scroll")?.getBoundingClientRect();
          const onboarding = document
            .querySelector(".wa-provider-connect")
            ?.getBoundingClientRect();
          if (!scroll || !onboarding) throw new Error("Missing onboarding geometry");
          return {
            viewport: innerWidth / 2,
            onboarding: center(".wa-provider-connect"),
            button: center(".wa-provider-connect > button"),
            permissions: center(".wa-onboarding-permissions summary"),
            verticalOffset:
              onboarding.top + onboarding.height / 2 - (scroll.top + scroll.height / 2),
          };
        });
        for (const center of [centers.onboarding, centers.button, centers.permissions]) {
          expect(Math.abs(center - centers.viewport)).toBeLessThanOrEqual(8);
        }
        expect(Math.abs(centers.verticalOffset)).toBeLessThanOrEqual(2);
      } finally {
        await page.close();
      }
    });
  }

  it("keeps the configured quick-start empty state left aligned", async () => {
    const page = await browser.newPage({ viewport: { width: 360, height: 820 } });
    try {
      await page.setContent(`<html><head><style>${sidepanelCss()}</style></head><body style="margin:0">
        <main class="wa-root wa-extension-shell is-chat wa-chat-shell" style="width:100vw;height:820px">
          <div class="wa-message-scroll" style="height:100%">
            <div class="wa-conversation-empty-state"><strong>有什么可以帮你？</strong>
              <div class="wa-r9-template-heading"><span>快速开始</span></div>
            </div>
          </div>
        </main>
      </body></html>`);
      const alignment = await page.locator(".wa-conversation-empty-state").evaluate((element) => ({
        items: getComputedStyle(element).alignItems,
        text: getComputedStyle(element).textAlign,
        titleLeft: element.querySelector("strong")?.getBoundingClientRect().left,
      }));
      expect(alignment.items).toBe("stretch");
      expect(alignment.text).toBe("left");
      expect(alignment.titleLeft).toBeGreaterThanOrEqual(15);
      expect(alignment.titleLeft).toBeLessThan(360 / 2 - 60);
    } finally {
      await page.close();
    }
  });

  it("keeps starter template title and badge on a single flex row without stretching the badge", async () => {
    const page = await browser.newPage({ viewport: { width: 360, height: 820 } });
    try {
      await page.setContent(`<html><head><style>${sidepanelCss()}</style></head><body style="margin:0">
        <main class="wa-root wa-extension-shell is-chat wa-chat-shell is-sidepanel" style="width:100vw;height:820px">
          <div class="wa-message-scroll" style="height:100%">
            <div class="wa-conversation-empty-state">
              <strong>有什么可以帮你？</strong>
              <div class="wa-r9-template-heading"><span>快速开始</span></div>
              <div class="wa-r9-template-list">
                <button type="button">
                  <svg width="16" height="16"></svg>
                  <span>
                    <span class="wa-starter-title-row">
                      <b>跨页生成对比看板</b>
                      <em class="wa-starter-badge">开箱即用</em>
                    </span>
                    <i>多个关联标签页聚合成交互式对比看板</i>
                  </span>
                </button>
              </div>
            </div>
          </div>
        </main>
      </body></html>`);
      const layout = await page.locator(".wa-starter-title-row").evaluate((row) => {
        const title = row.querySelector("b")?.getBoundingClientRect();
        const badge = row.querySelector(".wa-starter-badge")?.getBoundingClientRect();
        return {
          display: getComputedStyle(row).display,
          titleTop: title?.top ?? 0,
          badgeTop: badge?.top ?? 0,
          badgeWidth: badge?.width ?? 0,
          rowWidth: row.getBoundingClientRect().width,
        };
      });
      expect(layout.display).toBe("flex");
      expect(Math.abs(layout.titleTop - layout.badgeTop)).toBeLessThanOrEqual(6);
      expect(layout.badgeWidth).toBeLessThan(layout.rowWidth * 0.45);
    } finally {
      await page.close();
    }
  });

  it("keeps the assistant action row visible without moving the transcript", async () => {
    const page = await browser.newPage({ viewport: { width: 360, height: 795 } });
    try {
      await page.setContent(`<html><head><style>${sidepanelCss()}</style></head><body style="margin:0">
        <main class="wa-root" style="width:360px;height:795px">
          <section class="wa-chat-shell is-sidepanel" style="display:flex;height:100%;flex-direction:column">
            <div class="wa-message-scroll" style="height:100%">
              <ol class="wa-message-list">
                <li class="wa-message wa-message-assistant">
                  <div class="wa-message-bubble"><div class="wa-message-content-inner">
                    <p>助手的长回复包含多行内容，下面紧接着用户的新消息。</p>
                  </div></div>
                  <fieldset class="wa-message-actions" aria-label="消息操作">
                    <button aria-label="复制这条消息"><svg width="14" height="14"></svg></button>
                    <button aria-label="重新生成这条回复"><svg width="14" height="14"></svg></button>
                    <button aria-label="从这条消息分叉"><svg width="14" height="14"></svg></button>
                    <span class="wa-message-time">07:00:00</span>
                  </fieldset>
                </li>
                <li class="wa-message wa-message-user">
                  <div class="wa-message-bubble" data-testid="next-user-bubble">这是一条新消息</div>
                </li>
              </ol>
            </div>
          </section>
        </main>
      </body></html>`);
      const layout = () =>
        page.evaluate(() => {
          const actions = document.querySelector(".wa-message-assistant .wa-message-actions");
          const next = document.querySelector("[data-testid=next-user-bubble]");
          if (!actions || !next) throw new Error("Missing message action or next bubble");
          const style = getComputedStyle(actions);
          return {
            actionPosition: style.position,
            actionOpacity: style.opacity,
            actionVisibility: style.visibility,
            actionsBottom: Math.round(actions.getBoundingClientRect().bottom),
            nextTop: Math.round(next.getBoundingClientRect().top),
          };
        });
      const idle = await layout();
      expect(idle.actionPosition).toBe("static");
      expect(idle.actionOpacity).toBe("0.72");
      expect(idle.actionVisibility).toBe("visible");

      await page.locator(".wa-message-assistant").hover();
      await page.waitForFunction(() => {
        const actions = document.querySelector(".wa-message-assistant .wa-message-actions");
        return actions ? getComputedStyle(actions).opacity === "1" : false;
      });
      const hovered = await layout();
      expect(hovered.actionOpacity).toBe("1");
      expect(hovered.actionVisibility).toBe("visible");
      // Hovering does not shift the row or the next message.
      expect(hovered.actionsBottom).toBe(idle.actionsBottom);
      expect(hovered.nextTop).toBe(idle.nextTop);
      expect(hovered.actionsBottom).toBeLessThanOrEqual(hovered.nextTop);
    } finally {
      await page.close();
    }
  });

  it("keeps the inline card action row above its own composer at 320px", async () => {
    const page = await browser.newPage({ viewport: { width: 360, height: 640 } });
    try {
      await page.setContent(`<html><head><style>${css()}</style></head><body style="margin:0">
        <div class="wa-root">
          <section class="wa-inline-agent is-bottom is-left" style="position:relative;width:320px;height:442px">
            <header><h2>选区对话，不是当前主会话</h2></header>
            <p class="wa-inline-selection">This domain is for use in documentation examples.</p>
            <div class="wa-inline-messages">
              <div class="wa-message-scroll"><ol class="wa-message-list">
                <li class="wa-message wa-message-assistant">
                  <div class="wa-message-bubble"><div class="wa-message-content-inner"><p>example.com 是 IANA 保留的示例域名。</p></div></div>
                  <fieldset class="wa-message-actions" aria-label="消息操作">
                    <button aria-label="复制这条消息"><svg width="14" height="14"></svg></button>
                    <button aria-label="重新生成这条回复"><svg width="14" height="14"></svg></button>
                    <button aria-label="从这条消息分叉"><svg width="14" height="14"></svg></button>
                    <time class="wa-message-time"><span class="wa-message-time-full">2026-11-15 10:37:09</span><span class="wa-message-time-short">10:37</span></time>
                  </fieldset>
                </li>
              </ol></div>
            </div>
            <div class="wa-inline-composer-slot">
              <form>
                <div class="wa-composer-input-wrap"><textarea aria-label="围绕选区提问"></textarea></div>
                <label class="wa-icon-button wa-inline-attach-action">附件</label>
                <fieldset class="wa-inline-composer-actions">
                  <button class="wa-icon-button" type="button" aria-label="单次深度调研"></button>
                  <button class="wa-icon-button wa-inline-submit" type="submit" aria-label="发送 Inline 问题"></button>
                </fieldset>
              </form>
            </div>
            <button class="wa-inline-resize" type="button" aria-label="调整 Inline Agent 大小"></button>
          </section>
        </div>
      </body></html>`);
      const boxes = await page.evaluate(() => {
        const box = (selector: string) => {
          const node = document.querySelector(selector);
          if (!node) throw new Error(`missing ${selector}`);
          const rect = node.getBoundingClientRect();
          return {
            top: Math.round(rect.top),
            bottom: Math.round(rect.bottom),
            left: Math.round(rect.left),
            right: Math.round(rect.right),
            height: Math.round(rect.height),
          };
        };
        const time = getComputedStyle(document.querySelector(".wa-message-time-full") as Element);
        const short = getComputedStyle(document.querySelector(".wa-message-time-short") as Element);
        return {
          actions: box(".wa-message-actions"),
          button: box(".wa-message-actions button"),
          composer: box(".wa-inline-agent form"),
          input: box("textarea"),
          submit: box(".wa-inline-submit"),
          timeFull: time.display,
          timeShort: short.display,
          resize: box(".wa-inline-resize"),
          attach: box(".wa-inline-attach-action"),
          card: box(".wa-inline-agent"),
        };
      });
      const overlaps = (
        a: { top: number; bottom: number; left: number; right: number },
        b: { top: number; bottom: number; left: number; right: number },
      ) => a.top < b.bottom && a.bottom > b.top && a.left < b.right && a.right > b.left;
      expect(boxes.button.height).toBeLessThanOrEqual(boxes.actions.height);
      expect(boxes.actions.bottom).toBeLessThanOrEqual(boxes.composer.top);
      expect(boxes.input.bottom).toBeLessThanOrEqual(boxes.submit.top);
      expect(boxes.resize.left).toBeLessThanOrEqual(boxes.card.left + 8);
      expect(boxes.resize.bottom).toBeGreaterThanOrEqual(boxes.card.bottom - 8);
      expect(overlaps(boxes.resize, boxes.submit)).toBe(false);
      expect(overlaps(boxes.resize, boxes.attach)).toBe(false);
      expect(boxes.timeFull).toBe("none");
      expect(boxes.timeShort).not.toBe("none");
    } finally {
      await page.close();
    }
  });

  for (const width of [280, 320, 360, 420]) {
    it(`keeps the expanded text and toggle at the same horizontal position at ${width}px`, async () => {
      const page = await browser.newPage({ viewport: { width, height: 600 } });
      try {
        const paragraphs = Array.from(
          { length: 28 },
          (_, index) => `<p>长回复第 ${index + 1} 行，展开全文后应沿用折叠时的左边界。</p>`,
        ).join("");
        await page.setContent(`<html><head><style>${sidepanelCss()}</style></head><body style="margin:0">
        <main class="wa-root wa-extension-shell is-chat" style="width:${width}px;height:600px">
          <section class="wa-chat-shell is-sidepanel" style="display:flex;width:100%;height:100%;flex-direction:column">
            <header class="wa-chat-header" style="height:40px">Web Assist</header>
            <div class="wa-message-scroll" data-testid="message-scroll">
              <ol class="wa-message-list"><li class="wa-message wa-message-assistant">
                <div class="wa-message-bubble"><div class="wa-message-content-wrap is-collapsed">
                  <div class="wa-message-content-inner" style="max-height:300px">${paragraphs}</div>
                  <button class="wa-message-content-toggle" type="button" aria-label="展开全文">展开全文</button>
                </div></div>
              </li></ol>
            </div>
            <div class="wa-chat-composer-slot" style="height:100px"></div>
          </section>
        </main>
        <script>
          const toggle = document.querySelector('.wa-message-content-toggle');
          toggle.addEventListener('click', () => {
            document.querySelector('.wa-message-content-wrap').classList.remove('is-collapsed');
            document.querySelector('.wa-message-content-inner').style.maxHeight = 'none';
            toggle.classList.add('is-expanded');
          });
        </script>
      </body></html>`);
        const inner = page.locator(".wa-message-content-inner");
        const toggle = page.getByRole("button", { name: "展开全文" });
        const horizontalCenter = (element: Element) => {
          const rect = element.getBoundingClientRect();
          return Math.round(rect.left + rect.width / 2);
        };
        const before = await inner.evaluate((element) =>
          Math.round(element.getBoundingClientRect().left),
        );
        const toggleBefore = await toggle.evaluate(horizontalCenter);
        const toggleBox = await toggle.boundingBox();
        if (!toggleBox) throw new Error("toggle has no browser bounds");
        await page.mouse.move(
          toggleBox.x + toggleBox.width / 2,
          toggleBox.y + toggleBox.height / 2,
        );
        await page.mouse.down();
        const toggleActive = await toggle.evaluate(horizontalCenter);
        await page.mouse.up();
        const after = await inner.evaluate((element) =>
          Math.round(element.getBoundingClientRect().left),
        );
        const toggleAfterTextLeft = await page
          .locator(".wa-message-content-toggle")
          .evaluate((element) => {
            const rect = element.getBoundingClientRect();
            const paddingLeft = Number.parseFloat(getComputedStyle(element).paddingLeft) || 0;
            return Math.round(rect.left + paddingLeft);
          });

        expect(after).toBe(before);
        expect(toggleActive).toBe(toggleBefore);
        expect(toggleAfterTextLeft).toBe(after);
      } finally {
        await page.close();
      }
    });
  }

  it("fades collapsed sidepanel reply content with a background-agnostic mask", async () => {
    const page = await browser.newPage({ viewport: { width: 360, height: 795 } });
    try {
      await page.setContent(`<html><head><style>${sidepanelCss()}</style></head><body style="margin:0">
        <main class="wa-root wa-extension-shell is-chat" style="--wa-paper:rgb(10,20,30);--wa-paper-muted:rgb(60,70,80)">
          <section class="wa-chat-shell is-sidepanel">
            <div class="wa-message-assistant"><div class="wa-message-bubble">
              <div class="wa-message-content-wrap is-collapsed"><div class="wa-message-content-inner">长回复</div></div>
            </div></div>
          </section>
        </main>
      </body></html>`);
      const fade = await page.locator(".wa-message-content-wrap").evaluate((element) => {
        const content = element.querySelector(".wa-message-content-inner");
        return {
          mask: content ? getComputedStyle(content).maskImage : "",
          overlayContent: getComputedStyle(element, "::after").content,
        };
      });
      expect(fade.mask).toContain("linear-gradient");
      expect(fade.overlayContent).toBe("none");
    } finally {
      await page.close();
    }
  });
});
