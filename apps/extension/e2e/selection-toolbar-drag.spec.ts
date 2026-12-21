import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { PRODUCT_NAME } from "@duoflow/brand";
import { expect, test } from "./fixtures/extension";
import { regionAcceptanceBackend, reserveRegionAcceptanceRunner } from "./fixtures/region-runner";

const SHOT_DIR = process.env.SELECTION_DRAG_SHOT_DIR;

async function selectElementText(
  page: import("@playwright/test").Page,
  selector: string,
): Promise<{ left: number; top: number; bottom: number; width: number }> {
  await page.locator(".wa-fab").waitFor({ state: "attached" });
  const bounds = await page.locator(selector).boundingBox();
  if (!bounds) throw new Error(`Selection target is missing: ${selector}`);
  const y = bounds.y + bounds.height / 2;
  await page.mouse.move(bounds.x + 2, y);
  await page.mouse.down();
  await page.mouse.move(bounds.x + bounds.width - 2, y, { steps: 10 });
  await page.mouse.up();
  const rect = await page.evaluate(() => {
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0) return null;
    const r = sel.getRangeAt(0).getClientRects()[0] ?? sel.getRangeAt(0).getBoundingClientRect();
    return { left: r.left, top: r.top, bottom: r.bottom, width: r.width };
  });
  if (!rect) throw new Error(`Selection failed on ${selector}`);
  return rect;
}

async function clearSelection(page: import("@playwright/test").Page): Promise<void> {
  await page.mouse.click(24, 24);
  await expect(page.locator("#wa-sel-bar")).toHaveCount(0);
}

async function saveShot(page: import("@playwright/test").Page, filename: string): Promise<void> {
  if (!SHOT_DIR) return;
  await mkdir(SHOT_DIR, { recursive: true });
  await page.screenshot({ path: join(SHOT_DIR, filename) });
}

test.beforeEach(async ({ extension, providerServer }) => {
  const check = await reserveRegionAcceptanceRunner(extension, regionAcceptanceBackend());
  await check();
  await extension.page.waitForLoadState("domcontentloaded");
  const pageUrl = new URL("/basic", providerServer.primaryUrl).href;
  if (extension.page.url() !== pageUrl) {
    await extension.page.goto(pageUrl, { waitUntil: "domcontentloaded" });
  }
  await expect(extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` })).toBeVisible();
  await check();
});

test("drags selection toolbar via top-left handle, remembers relative position across selections, clamps to viewport, and resets on double-click", async ({
  extension,
  providerServer,
}) => {
  const { page } = extension;
  await page.setViewportSize({ width: 960, height: 640 });
  await page.route("**/selection-drag-showcase", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: `<!doctype html>
        <html lang="zh-CN">
          <head>
            <meta charset="utf-8" />
            <title>Selection Toolbar Drag Showcase</title>
            <style>
              * { box-sizing: border-box; }
              body {
                margin: 0;
                padding: 44px 56px;
                font: 16px/1.75 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
                background: #f8fafc;
                color: #0f172a;
              }
              body.dark-demo {
                background: #0f172a;
                color: #e2e8f0;
              }
              .article {
                max-width: 780px;
                margin: 0 auto;
                padding: 28px 34px 40px;
                border-radius: 16px;
                background: #ffffff;
                border: 1px solid #e2e8f0;
                box-shadow: 0 4px 20px rgba(15, 23, 42, 0.05);
              }
              body.dark-demo .article {
                background: #1e293b;
                border-color: #334155;
                box-shadow: 0 4px 20px rgba(0, 0, 0, 0.35);
              }
              h1 {
                margin: 0 0 18px;
                font-size: 20px;
                font-weight: 650;
              }
              p {
                margin: 0 0 44px;
              }
              p:last-child {
                margin-bottom: 0;
              }
              .target {
                display: inline-block;
                padding: 1px 2px;
                border-radius: 3px;
              }
              .edge-row {
                display: flex;
                justify-content: flex-end;
                margin-top: 24px;
              }
              /* 模拟其他划词插件或站点自身在选区正上方弹出的悬浮工具条 */
              .mock-other-toolbar {
                position: fixed;
                display: none;
                align-items: center;
                gap: 10px;
                padding: 6px 12px;
                border-radius: 999px;
                background: #111827;
                color: #f8fafc;
                font-size: 12px;
                font-weight: 500;
                box-shadow: 0 8px 20px rgba(0, 0, 0, 0.22);
                z-index: 1000;
                pointer-events: none;
              }
              .mock-other-toolbar .badge {
                display: inline-block;
                width: 7px;
                height: 7px;
                border-radius: 999px;
                background: #f59e0b;
              }
            </style>
          </head>
          <body>
            <article class="article">
              <h1>浏览网页时避免划词面板与其他悬浮条重叠</h1>
              <p>
                在多扩展并行阅读长文时，选中
                <span id="seg-1" class="target">WebGPU compute pipeline architecture</span>
                常会出现多个悬浮工具条叠在同一位置的情况，导致按钮互相遮挡。
              </p>
              <p>
                拖动面板避开冲突后，后续选中另一段
                <span id="seg-2" class="target">incremental layout invalidation strategy</span>
                会自动沿用记住的相对弹出位置，无需每次重复拖动。
              </p>
              <p>
                你也可以把面板拖到选区下方；再选中
                <span id="seg-3" class="target">browser extension shadow DOM isolation</span>
                时，面板会稳定地从选区下方对应位置弹出。
              </p>
              <div class="edge-row">
                <span id="seg-edge" class="target">right viewport edge clamping check</span>
              </div>
            </article>
            <div id="mock-other" class="mock-other-toolbar">
              <span class="badge"></span>
              <span>第三方划词条：复制 · 词典 · 搜一搜</span>
            </div>
            <script>
              const mockOther = document.getElementById("mock-other");
              document.addEventListener("pointerup", () => {
                setTimeout(() => {
                  const sel = window.getSelection();
                  if (!sel || sel.rangeCount === 0 || sel.isCollapsed) {
                    mockOther.style.display = "none";
                    return;
                  }
                  const rect = sel.getRangeAt(0).getBoundingClientRect();
                  if (rect.width === 0 && rect.height === 0) return;
                  mockOther.style.display = "inline-flex";
                  mockOther.style.left = Math.max(12, rect.left) + "px";
                  mockOther.style.top = Math.max(12, rect.top - 40) + "px";
                }, 20);
              });
            </script>
          </body>
        </html>`,
    }),
  );

  // Ensure clean starting offset.
  await extension.rpc("settings.public.patch", {
    patch: { pageLayout: { selectionToolbarOffset: null } },
  });

  await page.goto(`${providerServer.primaryUrl}/selection-drag-showcase`, {
    waitUntil: "domcontentloaded",
  });

  // Scenario 1: Default overlap with third-party floating bar + hover reveals top-left drag handle.
  const seg1Rect = await selectElementText(page, "#seg-1");
  const toolbar = page.locator("#wa-sel-bar");
  await expect(toolbar).toBeVisible();
  const initialBox = await toolbar.boundingBox();
  if (!initialBox) throw new Error("Missing initial toolbar box");

  // Hover near top-left of toolbar to reveal the symmetric drag handle.
  await page.mouse.move(initialBox.x + 12, initialBox.y + 8);
  const dragHandle = toolbar.getByRole("button", { name: "移动划词操作面板" });
  await expect(dragHandle).toBeVisible();
  const dragBox = await dragHandle.boundingBox();
  if (!dragBox) throw new Error("Missing drag handle box");
  await page.mouse.move(dragBox.x + dragBox.width / 2, dragBox.y + dragBox.height / 2);
  await page.waitForTimeout(160);
  await saveShot(page, "01-hover-handle-overlap.png");

  // Scenario 2: Drag up & right to clear the third-party bar (capture mid-drag + dropped).
  const startX = dragBox.x + dragBox.width / 2;
  const startY = dragBox.y + dragBox.height / 2;
  await page.mouse.down();
  await page.mouse.move(startX + 140, startY - 48, { steps: 12 });
  await expect(toolbar).toHaveClass(/is-dragging/u);
  await saveShot(page, "02-dragging-active.png");

  await page.mouse.up();
  await expect(toolbar).not.toHaveClass(/is-dragging/u);
  await expect(toolbar).toHaveAttribute("data-custom-offset", "true");
  // Live text selection must stay intact after dragging.
  expect(await page.evaluate(() => window.getSelection()?.toString().trim())).toBe(
    "WebGPU compute pipeline architecture",
  );
  const droppedTopBox = await toolbar.boundingBox();
  if (!droppedTopBox) throw new Error("Missing dropped toolbar box");
  expect(droppedTopBox.x).toBeGreaterThan(initialBox.x + 110);
  expect(droppedTopBox.y).toBeLessThan(initialBox.y - 30);
  await page.waitForTimeout(140);
  await saveShot(page, "03-dropped-clear-of-overlap.png");

  // Verify persisted offset in extension settings.
  const storedTop = await extension.rpc<{
    pageLayout: { selectionToolbarOffset?: { anchor: string; dx: number; dy: number } | null };
  }>("settings.get", {});
  expect(storedTop.pageLayout.selectionToolbarOffset?.anchor).toBe("top");
  expect(storedTop.pageLayout.selectionToolbarOffset?.dx).toBeGreaterThan(100);
  expect(storedTop.pageLayout.selectionToolbarOffset?.dy).toBeLessThan(-30);

  // Scenario 3: Select another paragraph -> pops up at the exact same relative offset!
  await clearSelection(page);
  const seg2Rect = await selectElementText(page, "#seg-2");
  await expect(toolbar).toBeVisible();
  await expect(toolbar).toHaveAttribute("data-custom-offset", "true");
  const seg2Box = await toolbar.boundingBox();
  if (!seg2Box) throw new Error("Missing seg-2 toolbar box");
  const expectedDx = droppedTopBox.x - seg1Rect.left;
  expect(Math.abs(seg2Box.x - (seg2Rect.left + expectedDx))).toBeLessThanOrEqual(4);
  expect(seg2Box.y + seg2Box.height).toBeLessThan(seg2Rect.top - 36);
  await page.waitForTimeout(140);
  await saveShot(page, "04-remembered-top-right-new-selection.png");

  // Scenario 4: Drag freely below the selection, then switch to dark page & select seg-3 -> pops up below!
  await page.mouse.move(seg2Box.x + 10, seg2Box.y + 8);
  const dragBox2 = await dragHandle.boundingBox();
  if (!dragBox2) throw new Error("Missing drag handle box on seg-2");
  await page.mouse.move(dragBox2.x + dragBox2.width / 2, dragBox2.y + dragBox2.height / 2);
  await page.mouse.down();
  await page.mouse.move(dragBox2.x - 100, seg2Rect.bottom + 54, { steps: 14 });
  await page.mouse.up();

  const storedBottom = await extension.rpc<{
    pageLayout: { selectionToolbarOffset?: { anchor: string; dx: number; dy: number } | null };
  }>("settings.get", {});
  expect(storedBottom.pageLayout.selectionToolbarOffset?.anchor).toBe("bottom");

  await clearSelection(page);
  await page.evaluate(() => document.body.classList.add("dark-demo"));
  await extension.rpc("settings.public.patch", { patch: { agent: { uiTheme: "dark" } } });
  await page.waitForTimeout(160);

  const seg3Rect = await selectElementText(page, "#seg-3");
  await expect(toolbar).toBeVisible();
  const seg3Box = await toolbar.boundingBox();
  if (!seg3Box) throw new Error("Missing seg-3 toolbar box");
  expect(seg3Box.y).toBeGreaterThan(seg3Rect.bottom + 12);
  await page.waitForTimeout(140);
  await saveShot(page, "05-remembered-below-dark-theme.png");

  // Scenario 5: Edge clamping when offset would push toolbar past right edge + double-click reset.
  await page.evaluate(() => document.body.classList.remove("dark-demo"));
  await extension.rpc("settings.public.patch", {
    patch: {
      agent: { uiTheme: "light" },
      pageLayout: { selectionToolbarOffset: { anchor: "top", dx: 260, dy: -40 } },
    },
  });
  await page.waitForTimeout(160);
  await clearSelection(page);
  await selectElementText(page, "#seg-edge");
  await expect(toolbar).toBeVisible();
  const edgeBox = await toolbar.boundingBox();
  if (!edgeBox) throw new Error("Missing edge toolbar box");
  expect(edgeBox.x + edgeBox.width).toBeLessThanOrEqual(960 - 10);
  expect(edgeBox.y).toBeGreaterThanOrEqual(12);
  await page.waitForTimeout(140);
  await saveShot(page, "06-edge-clamped-and-ready-to-reset.png");

  // Double-click the top-left drag handle to reset back to default placement.
  await page.mouse.move(edgeBox.x + 10, edgeBox.y + 8);
  const resetHandleBox = await dragHandle.boundingBox();
  if (!resetHandleBox) throw new Error("Missing reset handle box");
  await page.mouse.dblclick(
    resetHandleBox.x + resetHandleBox.width / 2,
    resetHandleBox.y + resetHandleBox.height / 2,
  );
  await expect(toolbar).not.toHaveAttribute("data-custom-offset", "true");
  const afterResetStored = await extension.rpc<{
    pageLayout: { selectionToolbarOffset?: unknown };
  }>("settings.get", {});
  expect(afterResetStored.pageLayout.selectionToolbarOffset).toBeNull();
  await page.waitForTimeout(140);
  await saveShot(page, "07-double-click-reset-default.png");
});
