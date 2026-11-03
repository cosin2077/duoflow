import { readFileSync } from "node:fs";
import path from "node:path";
import { type Browser, chromium } from "@playwright/test";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const styles = path.resolve(__dirname, "../../styles");
const css = () =>
  readFileSync(path.join(styles, "tokens.css"), "utf8") +
  readFileSync(path.join(styles, "surfaces.css"), "utf8").replace(/@import[^;]+;/g, "");
const button = (label: string) =>
  `<button aria-label="${label}"><svg width="15" height="15"></svg></button>`;
// Mirrors the two header slots (the live React portal is covered by ExtensionShell tests).
const markup = `<main class="wa-root wa-extension-shell is-chat">
<nav class="wa-extension-nav">${["对话", "打开设置", "任务", "源码"].map(button).join("")}<div class="wa-sidepanel-actions-host"><div class="wa-header-actions">${["新建会话", "历史", "更多对话操作"].map((label) => `<div class="wa-action-menu">${button(label).replace("<button", '<button class="wa-header-button"')}</div>`).join("")}</div></div></nav>
<div class="wa-extension-chat"><section class="wa-sidepanel-chat"><section class="wa-chat-shell is-sidepanel">
<header class="wa-chat-header"><div class="wa-chat-identity"><h1><button>非常长的会话标题这是页面摘要这是页面摘要这是页面摘要</button></h1></div><button class="wa-target-chip"><span class="wa-target-label">very-long-domain.example.test</span><span role="img" aria-label="页面不可用"><svg width="12" height="12"></svg></span></button></header>
<div class="wa-selection-context-bar">选中的上下文</div><div class="wa-editor-handoff-notice">当前浏览页面与任务目标不同，请确认执行页面。</div>
<div class="wa-message-scroll"><ol class="wa-message-list"><li>消息内容</li></ol></div>
<div class="wa-chat-composer-slot"><form class="wa-composer"><div class="wa-composer-card">
<ul class="wa-attachment-tray">${Array.from({ length: 8 }, (_, i) => `<li><img width="40" height="40" alt="图片${i}" src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg'/%3E"><span>很长的图片附件名称${i}.png</span><button aria-label="移除附件 ${i}">×</button></li>`).join("")}</ul>
<textarea aria-label="指令" rows="1"></textarea><div class="wa-composer-toolbar">${button("添加附件")}${button("发送")}</div>
</div></form></div></section></section></div></main>`;

describe("sidepanel narrow geometry (source CSS, real Chromium)", () => {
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
    it(`keeps both header rows and a single attachment strip inside ${width}px`, async () => {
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
          const removers = [...tray.querySelectorAll("button")];
          return {
            header: rect(".wa-chat-header"),
            nav: rect(".wa-extension-nav"),
            tray: rect(".wa-attachment-tray"),
            message: rect(".wa-message-scroll"),
            notice: rect(".wa-editor-handoff-notice"),
            composer: rect(".wa-composer-card"),
            overflow: document.documentElement.scrollWidth > innerWidth,
            headerButtons: [...document.querySelectorAll("nav button, header button")].map(
              (el) => el.getBoundingClientRect().right,
            ),
            headerActionSizes: [...document.querySelectorAll("nav button")].map((el) => ({
              width: el.getBoundingClientRect().width,
              height: el.getBoundingClientRect().height,
            })),
            headerPartRights: [...document.querySelectorAll("header *")].map(
              (el) => el.getBoundingClientRect().right,
            ),
            rows: new Set(
              [...tray.children].map((el) => Math.round(el.getBoundingClientRect().top)),
            ).size,
            scrollable: tray.scrollWidth > tray.clientWidth,
            removeSizes: removers.map((el) => ({
              width: el.getBoundingClientRect().width,
              height: el.getBoundingClientRect().height,
            })),
            thumbnail: rect(".wa-attachment-tray img"),
          };
        });
        expect(result.header.height + result.nav.height).toBeLessThanOrEqual(80);
        expect(result.header.top).toBe(result.nav.bottom);
        expect(result.headerButtons.every((right) => right <= width)).toBe(true);
        expect(result.headerActionSizes).toHaveLength(7);
        expect(result.headerActionSizes.every((r) => r.width === 32 && r.height === 32)).toBe(true);
        expect(result.headerPartRights.every((right) => right <= width)).toBe(true);
        expect(result.overflow).toBe(false);
        expect(result.tray.right).toBeLessThanOrEqual(width);
        expect(result.composer.right).toBeLessThanOrEqual(width);
        expect(result.rows).toBe(1);
        expect(result.scrollable).toBe(true);
        expect(result.tray.height).toBeLessThanOrEqual(65);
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
});
