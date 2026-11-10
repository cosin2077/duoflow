import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import type { Locator, Page } from "@playwright/test";
import type { AgentBehaviorSettings } from "@web-assist/contracts";
import { PNG } from "pngjs";
import { expect, test } from "./fixtures/extension";
import { nativeArtifactDownload } from "./fixtures/native-download";
import { isolateSidepanelEditorPort } from "./fixtures/sidepanel-editor";

const shots = resolve(import.meta.dirname, "../output/t98-composer-hud");
async function capture(page: Page, name: string) {
  await mkdir(shots, { recursive: true });
  await page.screenshot({ path: resolve(shots, `${name}.png`), animations: "disabled" });
}
async function hitTarget(locator: Locator) {
  return locator.evaluate((element) => {
    const r = element.getBoundingClientRect();
    const root = element.getRootNode() as Document | ShadowRoot;
    const hit = root.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
    return !!hit && (hit === element || element.contains(hit));
  });
}
async function verifyTransparentPixels(page: Page, name: string) {
  await mkdir(shots, { recursive: true });
  // Keep transient hover tooltips out of the paint ablation comparison.
  await page.mouse.move(0, 0);
  await page.evaluate(() => document.fonts.ready);
  // Resizing and focus loss can still be transitioning the input bar's shadow.
  // Compare settled paint, keeping the exact zero-difference assertion below.
  await expect
    .poll(() =>
      page
        .locator("[data-mini-hud]")
        .evaluate((root) =>
          root
            .getAnimations({ subtree: true })
            .every(
              (animation) =>
                animation.effect?.getComputedTiming().endTime === Infinity ||
                animation.playState === "finished",
            ),
        ),
    )
    .toBe(true);
  // A resize updates the HUD's viewport state and its measured dimensions through React and
  // ResizeObserver. Wait for the actual layout signature to settle before comparing paint.
  let previousLayout = "";
  let stableLayoutReads = 0;
  await expect
    .poll(async () => {
      const layout = await page.locator(".mini-answer").evaluate((answer) => {
        const root = answer.getRootNode() as ShadowRoot;
        const composer = root.querySelector(".mini-composer");
        if (!composer) throw new Error("Mini composer missing");
        const rect = (element: Element) => {
          const value = element.getBoundingClientRect();
          return [value.x, value.y, value.width, value.height];
        };
        return JSON.stringify({
          answer: rect(answer),
          composer: rect(composer),
          bubbles: [...answer.querySelectorAll(".mini-entry, .mini-typing")].map(rect),
          scroll: [answer.scrollTop, answer.scrollHeight, answer.clientHeight],
        });
      });
      stableLayoutReads = layout === previousLayout ? stableLayoutReads + 1 : 0;
      previousLayout = layout;
      return stableLayoutReads >= 2;
    })
    .toBe(true);
  const geometry = await page.locator(".mini-answer").evaluate((answer) => {
    const root = answer.getRootNode() as ShadowRoot;
    const rect = (e: Element) =>
      e.getBoundingClientRect().toJSON() as { x: number; y: number; width: number; height: number };
    const composer = root.querySelector(".mini-composer");
    if (!composer) throw new Error("Mini composer missing");
    return {
      answer: rect(answer),
      bubbles: [...answer.querySelectorAll(".mini-entry, .mini-typing")].map(rect),
      composer: rect(composer),
    };
  });
  const visible = PNG.sync.read(await page.screenshot({ animations: "disabled" }));
  // Paint ablation only: hide the HUD without moving any host content. This is a
  // pixel reference, not a scripted substitute for exercising a product control.
  const hidden = PNG.sync.read(
    await page.screenshot({
      animations: "disabled",
      style: "[data-mini-hud] { visibility: hidden !important; }",
      path: resolve(shots, `${name}-hidden.png`),
    }),
  );
  // Negative control reproduces the previous clipped, broad bubble shadows.
  const previous = PNG.sync.read(
    await page.screenshot({
      animations: "disabled",
      style: ".mini-entry, .mini-typing { box-shadow: var(--wa-popover-shadow) !important; }",
    }),
  );
  const contains = (
    r: { x: number; y: number; width: number; height: number },
    x: number,
    y: number,
    padding: number,
  ) =>
    x >= r.x - padding &&
    x < r.x + r.width + padding &&
    y >= r.y - padding &&
    y < r.y + r.height + padding;
  let sampled = 0;
  let changed = 0;
  let previousChanged = 0;
  let maxDelta = 0;
  const a = geometry.answer;
  for (let y = Math.ceil(a.y); y < a.y + a.height; y += 3) {
    for (let x = Math.ceil(a.x); x < a.x + a.width; x += 3) {
      // Keep each bubble's compact shadow and the unchanged input bar shadow out
      // of the page-background comparison; include the scroller's outer edges.
      if (
        geometry.bubbles.some((b) => contains(b, x, y, 8)) ||
        contains(geometry.composer, x, y, 48)
      )
        continue;
      const i = (y * hidden.width + x) * 4;
      let delta = 0;
      let oldDelta = 0;
      for (let c = 0; c < 3; c += 1) {
        delta = Math.max(delta, Math.abs((visible.data[i + c] ?? 0) - (hidden.data[i + c] ?? 0)));
        oldDelta = Math.max(
          oldDelta,
          Math.abs((previous.data[i + c] ?? 0) - (hidden.data[i + c] ?? 0)),
        );
      }
      sampled += 1;
      if (delta) changed += 1;
      if (oldDelta) previousChanged += 1;
      maxDelta = Math.max(maxDelta, delta);
    }
  }
  await writeFile(
    resolve(shots, `${name}-pixels.json`),
    JSON.stringify({ sampled, changed, maxDelta, previousChanged }, null, 2),
  );
  expect(sampled).toBeGreaterThan(100);
  expect(previousChanged).toBeGreaterThan(0);
  expect(changed).toBe(0);
  expect(maxDelta).toBe(0);
}
function pdfFile() {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 400] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    "<< /Length 47 >>\nstream\nBT /F1 20 Tf 40 300 Td (T98 PDF Preview) Tj ET\nendstream",
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = [0];
  for (const [index, object] of objects.entries()) {
    offsets.push(Buffer.byteLength(pdf));
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
  }
  const start = Buffer.byteLength(pdf);
  pdf += `xref\n0 6\n0000000000 65535 f \n${offsets
    .slice(1)
    .map((n) => `${String(n).padStart(10, "0")} 00000 n \n`)
    .join("")}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${start}\n%%EOF`;
  return { name: "report.pdf", mimeType: "application/pdf", buffer: Buffer.from(pdf) };
}
function imageFile() {
  const png = new PNG({ width: 320, height: 200 });
  for (let y = 0; y < png.height; y += 1) {
    for (let x = 0; x < png.width; x += 1) {
      const i = (y * png.width + x) * 4;
      const circle = (x - 160) ** 2 + (y - 100) ** 2 < 45 ** 2;
      png.data.set(circle ? [245, 245, 255, 255] : [70 + x / 4, 55 + y / 3, 205, 255], i);
    }
  }
  return { name: "photo.png", mimeType: "image/png", buffer: PNG.sync.write(png) };
}
const files = [
  imageFile(),
  pdfFile(),
  {
    name: "notes.md",
    mimeType: "text/markdown",
    buffer: Buffer.from("# Attachment preview\n\n- one\n- two"),
  },
  { name: "data.csv", mimeType: "text/csv", buffer: Buffer.from("name,value\nalpha,42") },
  { name: "data.json", mimeType: "application/json", buffer: Buffer.from('{"value":42}') },
  {
    name: "example.ts",
    mimeType: "application/octet-stream",
    buffer: Buffer.from("const answer = 42;"),
  },
  { name: "archive.zip", mimeType: "application/zip", buffer: Buffer.from("binary fixture") },
  {
    name: `${"very-long-file-name-".repeat(8)}.txt`,
    mimeType: "text/plain",
    buffer: Buffer.from("Long filename"),
  },
];

for (const surface of ["page", "sidepanel"] as const) {
  test(`${surface}: compact left menu, centered chips, previews and responsive geometry`, async ({
    extension,
    providerServer,
  }) => {
    test.setTimeout(180_000);
    await extension.configureProvider(providerServer.primaryUrl);
    providerServer.agentResponder = () => ({ content: "Attachment received" });
    // sidepanel.html in a tab has no native side-panel editor-port lifecycle.
    // Use the existing fixture to isolate only that handshake; drafts, artifacts,
    // permissions, provider HTTP, downloads and UI interactions all remain real.
    if (surface === "sidepanel") await isolateSidepanelEditorPort(extension.page);
    const page =
      surface === "page" ? extension.page : await extension.openExtensionPage("sidepanel.html");
    if (surface === "page") await page.getByRole("button", { name: "打开 Web Assist" }).click();
    if (surface === "sidepanel") {
      // Permission writes need the real webpage target, not the sidepanel.html tab.
      await extension.page.bringToFront();
      await expect(page.locator(".wa-target-chip")).toContainText("127.0.0.1");
    }
    const take = page.getByRole("button", { name: "在这里继续" });
    if (await take.isVisible()) await take.click();
    if (surface === "sidepanel") {
      await page
        .getByRole("combobox", { name: "给 Agent 的指令", exact: true })
        .fill("Establish the permission-test conversation");
      await page.getByRole("button", { name: "发送指令", exact: true }).click();
      await expect(page.locator(".wa-message-assistant").last()).toContainText(
        "Attachment received",
        { timeout: 30_000 },
      );
      await expect(page.getByRole("button", { name: /^会话运行权限：/ })).toBeEnabled();
      await expect(
        page.getByRole("combobox", { name: "给 Agent 的指令", exact: true }),
      ).toBeEditable();
    }
    await page.locator('input[type="file"]').setInputFiles(files);
    const tray = page.getByRole("list", { name: "待发送附件" });
    await expect(tray.locator("li")).toHaveCount(8);
    for (const scheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      for (const width of surface === "sidepanel" ? [320, 360, 400] : [400, 1280]) {
        await page.setViewportSize({ width, height: 860 });
        const trigger = page.getByRole("button", { name: /^会话运行权限：/ });
        await trigger.click();
        const menu = page.getByRole("menu", { name: /^会话运行权限：/ });
        await expect(menu).toBeVisible();
        await trigger.hover();
        await expect(trigger).toHaveAttribute("aria-expanded", "true");
        // The pointer is still on the trigger while its menu owns keyboard focus.
        // Expanded menu/popover triggers must never paint a second tooltip.
        expect(
          await trigger.evaluate((button) => getComputedStyle(button, "::after").display),
        ).toBe("none");
        // Wait for the entrance animation before measuring final geometry.
        await expect
          .poll(() =>
            menu.evaluate((e) => e.getAnimations().every((a) => a.playState === "finished")),
          )
          .toBe(true);
        const t = await trigger.boundingBox();
        const m = await menu.boundingBox();
        if (!t || !m) throw new Error("Permission geometry missing");
        expect(Math.abs(m.x - Math.max(8, Math.min(t.x, width - m.width - 8)))).toBeLessThan(1);
        const intrinsic = await menu.evaluate((element) => {
          const labels = [...element.querySelectorAll(".wa-permission-item > span")].map(
            (label) => {
              const range = document.createRange();
              range.selectNodeContents(label);
              return range.getBoundingClientRect().width;
            },
          );
          // Two 16px icons, two 8px gaps, item inline padding 16px,
          // menu padding 8px and border 2px. There is no artificial minimum width.
          return Math.max(...labels) + 74;
        });
        expect(Math.abs(m.width - intrinsic)).toBeLessThan(1);
        if (t.x + m.width <= width - 8) expect(Math.abs(m.x - t.x)).toBeLessThan(1);
        await expect(trigger.locator(".wa-r9-permission-label")).toHaveText("跟随全局");
        await expect(trigger).toHaveAttribute("aria-description", /当前生效：/);
        await expect(trigger).toHaveAttribute("data-tip", /当前：/);
        await expect(menu.getByRole("menuitemradio", { name: "跟随全局设置" })).toHaveAttribute(
          "aria-checked",
          "true",
        );
        const items = menu.getByRole("menuitemradio");
        await expect(items).toHaveCount(4);
        for (const item of await items.all()) {
          const box = await item.boundingBox();
          expect(box?.height).toBeGreaterThanOrEqual(32);
          expect(box?.height).toBeLessThanOrEqual(36);
          expect(await hitTarget(item)).toBe(true);
          await expect(item).toHaveAttribute("aria-description", /.+/);
          await expect(item.locator("small")).toHaveCount(0);
        }
        const origin = await menu.evaluate((e) =>
          getComputedStyle(e).transformOrigin.split(" ").map(Number.parseFloat),
        );
        expect(origin[0]).toBe(0);
        expect(origin[1]).toBeCloseTo(m.y < t.y ? m.height : 0, 0);
        await capture(page, `${surface}-${width}-${scheme}-permission`);
        await page.keyboard.press("Escape");
        await expect(trigger).toBeFocused();
        await expect(trigger).toHaveAttribute("aria-expanded", "false");
        const tooltip = await trigger.evaluate((button) => {
          const s = getComputedStyle(button, "::after");
          const b = button.getBoundingClientRect();
          const extra =
            s.boxSizing === "border-box"
              ? 0
              : Number.parseFloat(s.paddingTop) +
                Number.parseFloat(s.paddingBottom) +
                Number.parseFloat(s.borderTopWidth) +
                Number.parseFloat(s.borderBottomWidth);
          const height = Number.parseFloat(s.height) + extra;
          const top =
            s.top !== "auto"
              ? b.top + Number.parseFloat(s.top)
              : b.bottom - Number.parseFloat(s.bottom) - height;
          const bottom = top + height;
          const textarea = button.closest(".wa-composer")?.querySelector("textarea");
          if (!textarea) throw new Error("Composer textarea missing");
          const input = textarea.getBoundingClientRect();
          return {
            display: s.display,
            content: s.content,
            top,
            bottom,
            triggerTop: b.top,
            triggerBottom: b.bottom,
            inputTop: input.top,
            inputBottom: input.bottom,
          };
        });
        expect(tooltip.display).not.toBe("none");
        expect(tooltip.content).toContain("当前：");
        expect(tooltip.top).toBeGreaterThanOrEqual(0);
        expect(tooltip.bottom <= tooltip.triggerTop || tooltip.top >= tooltip.triggerBottom).toBe(
          true,
        );
        expect(tooltip.bottom <= tooltip.inputTop || tooltip.top >= tooltip.inputBottom).toBe(true);
        await capture(page, `${surface}-${width}-${scheme}-permission-tooltip`);
        // Non-default selections used to escape the hide rule through CSS specificity.
        await trigger.click();
        await page.getByRole("menuitemradio", { name: "只读", exact: true }).click();
        const readOnly = page.getByRole("button", { name: "会话运行权限：只读" });
        await readOnly.click();
        await readOnly.hover();
        expect(
          await readOnly.evaluate((button) => getComputedStyle(button, "::after").display),
        ).toBe("none");
        await page.getByRole("menuitemradio", { name: "跟随全局设置", exact: true }).click();
        await expect(trigger.locator(".wa-r9-permission-label")).toHaveText("跟随全局");
        if (surface === "sidepanel") {
          const research = page.getByRole("button", { name: "单次深度调研" });
          const researchBox = await research.boundingBox();
          const triggerBox = await trigger.boundingBox();
          if (!researchBox || !triggerBox) throw new Error("Toolbar geometry missing");
          expect(triggerBox.x - researchBox.x - researchBox.width).toBeGreaterThanOrEqual(8);
          const ring = await trigger.evaluate((e) => {
            const s = getComputedStyle(e);
            return Number.parseFloat(s.outlineWidth) + Number.parseFloat(s.outlineOffset);
          });
          expect(triggerBox.x - ring).toBeGreaterThan(researchBox.x + researchBox.width);
        }
        const metrics = await tray.evaluate((list) => {
          const chip = list.querySelector("li");
          const remove = chip?.querySelector(".wa-attachment-remove");
          const name = chip?.querySelector(".wa-attachment-preview span");
          if (!chip || !remove || !name) throw new Error("Chip missing");
          const a = chip.getBoundingClientRect();
          const b = remove.getBoundingClientRect();
          const root = list.getRootNode() as ShadowRoot;
          return {
            centerDelta: Math.abs(a.y + a.height / 2 - b.y - b.height / 2),
            scrollable: list.scrollHeight > list.clientHeight,
            horizontalOverflow: list.scrollWidth > list.clientWidth,
            right: list.getBoundingClientRect().right,
            documentOverflow: document.documentElement.scrollWidth > innerWidth,
            rows: new Set([...list.children].map((e) => e.getBoundingClientRect().top)).size,
            hit: remove.contains(root.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2)),
          };
        });
        expect(metrics.centerDelta).toBeLessThan(1);
        if (width <= 400) expect(metrics.scrollable).toBe(true);
        expect(metrics.right).toBeLessThanOrEqual(width);
        expect(metrics.documentOverflow).toBe(false);
        expect(metrics.rows).toBeGreaterThan(1);
        expect(metrics.horizontalOverflow).toBe(false);
        expect(metrics.hit).toBe(true);
        const toolbar = await page.locator(".wa-composer-toolbar").evaluate((bar) => {
          const boxes = [...bar.querySelectorAll("button")]
            .map((e) => e.getBoundingClientRect())
            .filter((r) => r.width && r.height);
          const centers = boxes.map((r) => r.y + r.height / 2);
          return {
            centerDelta: Math.max(...centers) - Math.min(...centers),
            right: Math.max(...boxes.map((r) => r.right)),
            gaps: boxes.slice(1).map((r, i) => r.left - (boxes[i]?.right ?? 0)),
          };
        });
        expect(toolbar.centerDelta).toBeLessThanOrEqual(1);
        expect(toolbar.right).toBeLessThanOrEqual(width);
        if (surface === "sidepanel") expect(toolbar.gaps.every((gap) => gap >= 4)).toBe(true);
        // Every remove action is fully visible once its row is scrolled into view.
        // No horizontal scrolling or partly clipped chip is needed to reach it.
        for (const chip of await tray.locator("li").all()) {
          const remove = chip.getByRole("button", { name: /^移除附件/ });
          await chip.scrollIntoViewIfNeeded();
          const c = await chip.boundingBox();
          const b = await remove.boundingBox();
          const area = await tray.boundingBox();
          if (!c || !b || !area) throw new Error("Attachment geometry missing");
          expect(c.y).toBeGreaterThanOrEqual(area.y);
          expect(c.y + c.height).toBeLessThanOrEqual(area.y + area.height);
          expect(c.x).toBeGreaterThanOrEqual(area.x);
          expect(c.x + c.width).toBeLessThanOrEqual(area.x + area.width);
          expect(b.x).toBeGreaterThanOrEqual(c.x);
          expect(b.x + b.width).toBeLessThanOrEqual(c.x + c.width);
          expect(await hitTarget(remove)).toBe(true);
        }
        await tray.locator("li").first().scrollIntoViewIfNeeded();
        await capture(page, `${surface}-${width}-${scheme}-attachments`);
        const preview = tray.getByRole("button", { name: "预览附件 photo.png", exact: true });
        await preview.click();
        const dialog = page.getByRole("dialog", { name: "预览 photo.png", exact: true });
        await expect(dialog.getByRole("img")).toBeVisible();
        await expect
          .poll(() => dialog.getByRole("img").evaluate((e) => (e as HTMLImageElement).naturalWidth))
          .toBeGreaterThan(0);
        await expect(dialog).toHaveCSS("z-index", "2147483647");
        expect(await hitTarget(dialog.getByRole("button", { name: "关闭产物预览" }))).toBe(true);
        await capture(page, `${surface}-${width}-${scheme}-image-preview`);
        await page.keyboard.press("Escape");
        await expect(dialog).toBeHidden();
        await expect(preview).toBeFocused();
      }
    }
    for (const [name, content] of [
      ["notes.md", "# Attachment preview"],
      ["data.csv", "alpha,42"],
      ["data.json", '{"value":42}'],
      ["example.ts", "const answer = 42;"],
    ] as const) {
      await tray.getByRole("button", { name: `预览附件 ${name}`, exact: true }).click();
      await expect(page.getByRole("dialog", { name: /^预览 / }).locator("pre")).toContainText(
        content,
      );
      await page.keyboard.press("Escape");
    }
    await tray.getByRole("button", { name: "预览附件 archive.zip", exact: true }).click();
    const fallback = page.getByRole("dialog", { name: "预览 archive.zip" });
    await expect(fallback).toContainText("application/zip");
    await fallback.getByRole("button", { name: "下载 archive.zip" }).click();
    await page.keyboard.press("Escape");
    // The background/offscreen owner survives closing the preview. Verify Chrome's
    // completed file and pending-download cleanup instead of a page-local event.
    const worker = await extension.worker();
    // Playwright redirects Chrome's final filename to a UUID artifact. Identify
    // this extension's completed ZIP by its type/length, then verify exact bytes.
    const downloaded = () =>
      worker.evaluate(
        async (extensionId) =>
          (await chrome.downloads.search({ state: "complete" })).find(
            (item) =>
              item.byExtensionId === extensionId &&
              item.mime === "application/zip" &&
              item.totalBytes === 14,
          ),
        extension.id,
      );
    await expect.poll(downloaded).toBeTruthy();
    const item = await downloaded();
    if (!item) throw new Error("Attachment download missing");
    expect(await readFile(item.filename, "utf8")).toBe("binary fixture");
    await expect
      .poll(() =>
        worker.evaluate(async () => {
          const db = await new Promise<IDBDatabase>((resolve, reject) => {
            const request = indexedDB.open("web-assist");
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error);
          });
          try {
            if (!db.objectStoreNames.contains("pendingDownloads"))
              throw new Error("Download store missing");
            return await new Promise<number>((resolve, reject) => {
              const request = db
                .transaction("pendingDownloads")
                .objectStore("pendingDownloads")
                .count();
              request.onsuccess = () => resolve(request.result);
              request.onerror = () => reject(request.error);
            });
          } finally {
            db.close();
          }
        }),
      )
      .toBe(0);
    const lastChip = tray.locator("li").last();
    const longName = lastChip.locator(".wa-attachment-preview span");
    await lastChip.getByRole("button", { name: /^预览附件/ }).focus();
    await expect(longName).toHaveCSS("text-overflow", "ellipsis");
    expect(await longName.evaluate((e) => e.scrollWidth > e.clientWidth)).toBe(true);
    await page.keyboard.press("Tab");
    const removeLast = lastChip.getByRole("button", { name: /^移除附件/ });
    await expect(removeLast).toBeFocused();
    await expect(removeLast).toHaveCSS("outline-style", "solid");
    await removeLast.click();
    await expect(tray.locator("li")).toHaveCount(7);
    await expect(page.getByRole("dialog", { name: /^预览 / })).toHaveCount(0);
    // Sent-message buttons must share the same preview callback on both surfaces.
    await page
      .getByRole("combobox", { name: "给 Agent 的指令", exact: true })
      .fill("Preview these attachments");
    await page.getByRole("button", { name: "发送指令", exact: true }).click();
    await expect(page.locator(".wa-message-assistant").last()).toContainText(
      "Attachment received",
      {
        timeout: 30_000,
      },
    );
    await page
      .locator(".wa-message-artifacts")
      .getByRole("button", { name: /预览附件.*notes.md/ })
      .click();
    await expect(page.getByRole("dialog", { name: /^预览 / }).locator("pre")).toContainText(
      "# Attachment preview",
    );
    await page.keyboard.press("Escape");
    await capture(page, `${surface}-sent-attachments`);
  });
}

test("PDF opens from a strict-CSP host into a working extension-origin viewer", async ({
  extension,
  providerServer,
}) => {
  test.setTimeout(90_000);
  await extension.configureProvider(providerServer.primaryUrl);
  const page = extension.page;
  await page.route("**/t98-strict-csp", (route) =>
    route.fulfill({
      contentType: "text/html",
      headers: {
        "Content-Security-Policy":
          "default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src 'none'; frame-src 'none'; object-src 'none'",
      },
      body: "<!doctype html><title>Strict CSP</title><h1>PDF preview test</h1>",
    }),
  );
  await page.goto(`${providerServer.primaryUrl}/t98-strict-csp`);
  await page.getByRole("button", { name: "打开 Web Assist" }).click();
  await page.locator('input[type="file"]').setInputFiles(pdfFile());
  await page.getByRole("button", { name: "预览附件 report.pdf", exact: true }).click();
  const opened = extension.context.waitForEvent("page");
  await page.getByRole("button", { name: "在新标签页中预览 PDF" }).click();
  const viewer = await opened;
  await viewer.waitForURL(`chrome-extension://${extension.id}/attachment-preview.html#*`);
  const frame = viewer.locator('iframe[title="report.pdf PDF 预览"]');
  await expect(frame).toBeVisible();
  await expect(frame).toHaveAttribute("src", /^blob:chrome-extension:/);
  await capture(viewer, "pdf-extension-viewer");
  await expect
    .poll(() =>
      viewer.frames().some((f) => f.url().includes("mhjfbmdgcfjbbpaeojofohoefgiehjai/index.html")),
    )
    .toBe(true);
  const native = viewer
    .frames()
    .find((f) => f.url().includes("mhjfbmdgcfjbbpaeojofohoefgiehjai/index.html"));
  if (!native) throw new Error("Native PDF viewer did not load");
  await expect(native.locator("viewer-toolbar")).toBeVisible();
  // Recent Chromium runs the PDF UI in a native OOPIF, outside the blob embedder DOM.
  // A parsed page count proves the PDF bytes loaded, not merely an empty iframe.
  await expect(native.locator("viewer-toolbar")).toHaveJSProperty("docLength", 1);

  await capture(viewer, "pdf-extension-viewer");
  const released: string[] = [];
  viewer.on("console", (message) => {
    if (message.text() === "t98-preview-url-released") released.push(message.text());
  });
  await viewer.evaluate(
    (url) => {
      const revoke = URL.revokeObjectURL.bind(URL);
      URL.revokeObjectURL = (value) => {
        if (value === url) console.info("t98-preview-url-released");
        revoke(value);
      };
    },
    await frame.getAttribute("src"),
  );
  await viewer.close();
  await expect.poll(() => released.length).toBe(1);
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("button", { name: "预览附件 report.pdf", exact: true }),
  ).toBeFocused();
});

test("mini HUD has a transparent list with opaque, distinct left/right bubbles", async ({
  extension,
  providerServer,
}) => {
  test.setTimeout(90_000);
  const snapshot = await extension.rpc<{ agent: AgentBehaviorSettings }>("settings.get", {});
  await extension.rpc("settings.agent.save", {
    settings: { ...snapshot.agent, uiMode: "mini", miniHudOpen: true },
  });
  await extension.configureProvider(providerServer.primaryUrl);
  providerServer.agentResponder = () => ({
    content: "Agent answer\n\n- first\n- second\n\n```js\nconst answer = 42;\n```",
  });
  const page = extension.page;
  await page.route("**/t98-hud-background", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: "<!doctype html><style>body{margin:24px;background:#fff;color:#202439;font:16px sans-serif}@media(prefers-color-scheme:dark){body{background:#101216;color:#eeeaf5}}</style><h1>Web Assist E2E</h1><p>Transparent conversation surface</p>",
    }),
  );
  await page.goto(`${providerServer.primaryUrl}/t98-hud-background`);
  const input = page.locator(".mini-composer").getByRole("textbox", { name: "给 Agent 的指令" });
  await input.fill("User question");
  await input.press("Enter");
  await expect(page.locator('.mini-entry[data-role="assistant"]')).toContainText("Agent answer");
  await expect(page.locator(".mini-typing")).toHaveCount(0);
  for (const scheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    for (const width of [400, 1280]) {
      await page.setViewportSize({ width, height: 860 });
      const metrics = await page.locator(".mini-answer-inner").evaluate((list) => {
        const user = list.querySelector<HTMLElement>('[data-role="user"]');
        const agent = list.querySelector<HTMLElement>('[data-role="assistant"]');
        if (!user || !agent || !list.parentElement) throw new Error("Mini transcript missing");
        const u = user.getBoundingClientRect();
        const a = agent.getBoundingClientRect();
        const l = list.getBoundingClientRect();
        const bg = getComputedStyle(list.parentElement);
        return {
          userRight: u.right,
          agentLeft: a.left,
          listRight: l.right,
          listLeft: l.left,
          userBg: getComputedStyle(user).backgroundColor,
          agentBg: getComputedStyle(agent).backgroundColor,
          border: getComputedStyle(agent).borderLeftWidth,
          userTail: getComputedStyle(user).borderBottomRightRadius,
          agentTail: getComputedStyle(agent).borderBottomLeftRadius,
          background: bg.backgroundColor,
          shadow: bg.boxShadow,
          blur: bg.backdropFilter,
          filter: bg.filter,
          mask: bg.maskImage,
          backgroundImage: bg.backgroundImage,
          innerBackground: getComputedStyle(list).backgroundColor,
          innerShadow: getComputedStyle(list).boxShadow,
          listBorder: bg.borderTopWidth,
          agentRight: a.right,
          listOverflow: list.scrollWidth > list.clientWidth,
        };
      });
      expect(Math.abs(metrics.userRight - metrics.listRight)).toBeLessThan(1);
      expect(Math.abs(metrics.agentLeft - metrics.listLeft)).toBeLessThan(1);
      expect(metrics.userBg).not.toBe(metrics.agentBg);
      expect(metrics.userBg).not.toContain("rgba");
      expect(metrics.agentBg).not.toContain("rgba");
      expect(metrics.background).toBe("rgba(0, 0, 0, 0)");
      expect(metrics.shadow).toBe("none");
      expect(metrics.blur).toBe("none");
      expect(metrics.filter).toBe("none");
      expect(metrics.mask).toBe("none");
      expect(metrics.backgroundImage).toBe("none");
      expect(metrics.innerBackground).toBe("rgba(0, 0, 0, 0)");
      expect(metrics.innerShadow).toBe("none");
      expect(metrics.listBorder).toBe("0px");
      expect(metrics.border).toBe("1px");
      expect(metrics.userTail).toBe("4px");
      expect(metrics.agentTail).toBe("4px");
      expect(metrics.agentRight).toBeLessThan(metrics.listRight);
      expect(metrics.listOverflow).toBe(false);
      await expect(page.locator('.mini-entry[data-role="assistant"] li')).toHaveCount(2);
      await verifyTransparentPixels(page, `mini-${width}-${scheme}`);
      await capture(page, `mini-${width}-${scheme}`);
    }
  }
  // Check the disclosure after capturing paint references, so hovering a bar
  // control cannot perturb the existing pixel-ablation measurements.
  const collapse = page.getByRole("button", { name: "折叠答案区" });
  await collapse.hover();
  expect(await collapse.evaluate((button) => getComputedStyle(button, "::after").display)).not.toBe(
    "none",
  );
});

test("attachment persistent download is accepted by Chrome", async ({ extension }) => {
  const artifact = await extension.rpc<{ id: string }>("artifact.create", {
    name: "lifecycle.txt",
    mimeType: "text/plain",
    base64: Buffer.from("download lifecycle").toString("base64"),
  });
  let acceptedId: number | undefined;
  const { item, bytes } = await nativeArtifactDownload(extension, "lifecycle.txt", async () => {
    const result = await extension.rpc<{ downloadId: number }>("artifact.download", {
      id: artifact.id,
    });
    acceptedId = result.downloadId;
  });
  expect(item.id).toBe(acceptedId);
  expect(bytes.toString("utf8")).toBe("download lifecycle");
});
