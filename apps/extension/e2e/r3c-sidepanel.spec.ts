import { PRODUCT_NAME } from "@web-assist/brand";
import { writeFile } from "node:fs/promises";
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures/extension";

const OUT = "/tmp/r3c-shots";
const WIDTHS = [320, 360, 400, 480, 600];

async function overflowReport(page: Page) {
  return page.evaluate(() => {
    const vw = window.innerWidth;
    const out: string[] = [];
    const walk = (root: Document | ShadowRoot) => {
      for (const el of Array.from(root.querySelectorAll("*"))) {
        const r = (el as HTMLElement).getBoundingClientRect();
        let horizontallyScrollableClip = false;
        for (
          let parent = (el as HTMLElement).parentElement;
          parent;
          parent = parent.parentElement
        ) {
          const parentRect = parent.getBoundingClientRect();
          const overflowX = getComputedStyle(parent).overflowX;
          if (
            (overflowX === "auto" || overflowX === "scroll") &&
            r.right > parentRect.right + 1 &&
            parent.scrollWidth > parent.clientWidth
          ) {
            horizontallyScrollableClip = true;
            break;
          }
        }
        if (r.width > 0 && r.height > 0 && r.right > vw + 1 && !horizontallyScrollableClip) {
          const cls =
            typeof el.className === "string" ? el.className.split(/\s+/).slice(0, 3).join(".") : "";
          const label = (el.getAttribute("aria-label") || (el as HTMLElement).innerText || "")
            .slice(0, 20)
            .replace(/\s+/g, " ");
          out.push(
            `${el.tagName.toLowerCase()}.${cls} right=${Math.round(r.right)} w=${Math.round(r.width)} "${label}"`,
          );
        }
        if ((el as HTMLElement).shadowRoot) walk((el as HTMLElement).shadowRoot as ShadowRoot);
      }
    };
    walk(document);
    return { vw, count: out.length, items: out.slice(0, 40) };
  });
}

test("R3C settings switch hit-test, task tab redo, and screenshot evidence", async ({
  extension,
  providerServer,
}) => {
  test.setTimeout(240_000);
  await extension.configureProvider(providerServer.primaryUrl);
  providerServer.agentResponder = () => ({
    content: "## 任务总结要点\n1. 表单字段已识别\n2. 按钮状态正常\n3. 结果已提取完成",
  });

  const report: Record<string, unknown> = {};

  // First create a task conversation from page or sidepanel so we have task data
  await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
  await extension.page
    .getByRole("combobox", { name: "给 Agent 的指令" })
    .fill("分析当前页面结构并列出要点");
  await extension.page.getByRole("button", { name: "发送指令" }).click();
  await expect(extension.page.getByText("任务总结要点").first()).toBeVisible({ timeout: 20000 });

  const sidepanel = await extension.openExtensionPage("sidepanel.html");
  // R11 uses the header menu and a secondary page header; the legacy nav is hidden.
  const openSection = async (name: "设置" | "任务") => {
    const back = sidepanel.getByRole("button", { name: "返回对话", exact: true });
    if (await back.isVisible()) await back.click();
    await sidepanel.getByRole("button", { name: "更多对话操作" }).click();
    await sidepanel.getByRole("menuitem", { name, exact: true }).click();
    if (name === "设置")
      await sidepanel
        .getByRole("navigation", { name: "设置分类" })
        .getByRole("button", { name: "Agent 与安全", exact: true })
        .click();
  };

  // 1. Settings View Hit-Test and state toggle across 320, 400, 600 widths
  await openSection("设置");
  await sidepanel.waitForTimeout(600);

  const switchHitReport: Record<number, unknown> = {};
  for (const w of [320, 400, 600]) {
    await sidepanel.setViewportSize({ width: w, height: 820 });
    await sidepanel.waitForTimeout(300);

    await sidepanel.locator("#wa-extension-enabled").scrollIntoViewIfNeeded();

    const hit = await sidepanel.locator("#wa-extension-enabled").evaluate((inputElement) => {
      const input = inputElement as HTMLInputElement;
      const root = input.getRootNode() as ShadowRoot | Document;
      const row = input.closest(".wa-set-row");
      const track = row?.querySelector(".wa-set-switch > span") as HTMLElement | null;
      const discovery = root.querySelector(".wa-set-scroll") as HTMLElement | null;
      if (!track) return { error: "side-panel switch track not found" };

      const r = track.getBoundingClientRect();
      const topEl =
        root instanceof ShadowRoot
          ? root.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
          : root.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);

      return {
        checked: input.checked,
        trackRect: { top: r.top, left: r.left, width: r.width, height: r.height },
        cardRect: row?.getBoundingClientRect().toJSON(),
        discoveryRect: discovery?.getBoundingClientRect().toJSON(),
        topTagName: topEl?.tagName,
        topClassName: topEl?.className,
        isSwitchOrDescendant:
          topEl === track ||
          topEl === input ||
          topEl?.contains(track) ||
          track.contains(topEl) ||
          (topEl?.closest(".wa-set-switch") ?? null) !== null,
      };
    });

    switchHitReport[w] = hit;
    console.log(`[Width ${w}] hit:`, JSON.stringify(hit));
    expect(hit.isSwitchOrDescendant).toBe(true);

    // Click switch and verify state changes
    const switchInput = sidepanel.locator("#wa-extension-enabled");
    const initialChecked = await switchInput.isChecked();
    await sidepanel.locator('label.wa-set-switch[for="wa-extension-enabled"]').click();
    await sidepanel.waitForTimeout(400);
    expect(await switchInput.isChecked()).toBe(!initialChecked);

    // Toggle back so extension stays enabled
    await sidepanel.locator('label.wa-set-switch[for="wa-extension-enabled"]').click();
    await sidepanel.waitForTimeout(400);
    expect(await switchInput.isChecked()).toBe(initialChecked);
  }
  report.switchHit = switchHitReport;

  // 2. Screenshots for Settings top across 320, 360, 400, 480, 600
  for (const w of WIDTHS) {
    await sidepanel.setViewportSize({ width: w, height: 820 });
    await sidepanel.waitForTimeout(300);
    await sidepanel.screenshot({ path: `${OUT}/settings-${w}.png` });
  }

  // 3. Tasks Tab: navigation, detail, layout, buttons, overflow checks
  await openSection("任务");
  await sidepanel.locator(".wa-run-list button").first().click();
  await sidepanel.locator(".wa-r11-task-more > summary").click();
  await sidepanel.waitForTimeout(800);

  const tasksReport: Record<string, unknown> = {};

  for (const w of [320, 400, 600]) {
    await sidepanel.setViewportSize({ width: w, height: 820 });
    await sidepanel.waitForTimeout(400);

    const check = await sidepanel.locator(".wa-side-panel").evaluate((panelElement) => {
      const panel = panelElement as HTMLElement;
      const root = panel.getRootNode() as ShadowRoot | Document;
      const bar = root.querySelector('.wa-run-summary[role="toolbar"]') as HTMLElement | null;
      const list = panel.querySelector(".wa-run-list");
      const openBtn = root.querySelector(".wa-run-primary") as HTMLElement | null;

      const pRect = panel?.getBoundingClientRect();
      const bRect = bar?.getBoundingClientRect();
      const btnRect = openBtn?.getBoundingClientRect();
      const newBtn = root.querySelector(
        ".wa-surface-bar button, .wa-run-icon-button",
      ) as HTMLElement | null;

      return {
        panelTop: pRect ? Math.round(pRect.top) : null,
        barTop: bRect ? Math.round(bRect.top) : null,
        filterAboveList:
          pRect && bRect && list
            ? bRect.top >= pRect.top && bRect.bottom <= list.getBoundingClientRect().top
            : false,
        openBtnWidth: btnRect ? Math.round(btnRect.width) : null,
        openBtnHeight: btnRect ? Math.round(btnRect.height) : null,
        openBtnNotSquare: btnRect ? btnRect.width > btnRect.height + 10 : false,
        newBtnScrollWidth: newBtn?.scrollWidth ?? null,
        newBtnClientWidth: newBtn?.clientWidth ?? null,
        newBtnNotOverflow: newBtn ? newBtn.scrollWidth <= newBtn.clientWidth : false,
      };
    });

    tasksReport[w] = check;
    expect(check.filterAboveList).toBe(true);
    await expect(sidepanel.getByRole("navigation", { name: "运行列表" })).toBeVisible();
    await expect(sidepanel.locator(".wa-run-detail")).toBeVisible();
    expect(check.newBtnNotOverflow).toBe(true);
    const overflow = await overflowReport(sidepanel);
    console.log(`[Task width ${w}] overflow:`, JSON.stringify(overflow));
    expect(overflow.count).toBe(0);
  }
  report.tasksLayout = tasksReport;

  // 4. Capture Tasks screenshots: list & detail across WIDTHS
  for (const w of WIDTHS) {
    await sidepanel.setViewportSize({ width: w, height: 820 });
    await sidepanel.waitForTimeout(300);

    // R11 keeps list and detail together even on narrow viewports.
    await expect(sidepanel.getByRole("navigation", { name: "运行列表" })).toBeVisible();
    await sidepanel.screenshot({ path: `${OUT}/tasks-list-${w}.png` });

    // Select task to show detail view
    const item = sidepanel.locator(".wa-run-list button").first();
    if (await item.isVisible().catch(() => false)) {
      await item.click();
      await sidepanel.waitForTimeout(300);
    }
    const detailCheck = await sidepanel.locator(".wa-run-primary").evaluate((openElement) => {
      const openBtn = openElement as HTMLElement;
      const btnRect = openBtn?.getBoundingClientRect();
      return {
        openBtnWidth: btnRect ? Math.round(btnRect.width) : null,
        openBtnHeight: btnRect ? Math.round(btnRect.height) : null,
        openBtnNotSquare: btnRect ? btnRect.width > btnRect.height + 10 : false,
      };
    });
    expect(detailCheck.openBtnNotSquare).toBe(true);
    tasksReport[`${w}_detail`] = detailCheck;
    const detailOverflow = await overflowReport(sidepanel);
    expect(detailOverflow.count).toBe(0);
    await sidepanel.screenshot({ path: `${OUT}/tasks-detail-${w}.png` });
  }

  // 5. Filter state screenshot (explicitly set 360px viewport)
  await sidepanel.setViewportSize({ width: 360, height: 820 });
  await sidepanel.waitForTimeout(300);
  const more = sidepanel.locator(".wa-r11-task-more");
  if (!(await more.evaluate((element) => element.hasAttribute("open"))))
    await more.locator(":scope > summary").click();
  await sidepanel.locator(".wa-run-extra-filters > summary").click();
  const uncertainChip = sidepanel.getByRole("button", { name: /需确认/ });
  await expect(uncertainChip).toBeVisible();
  await uncertainChip.click();
  await expect(sidepanel.getByText("没有『需确认』的任务", { exact: true })).toBeVisible();
  const filterOverflow = await overflowReport(sidepanel);
  expect(filterOverflow.count).toBe(0);
  await sidepanel.screenshot({ path: `${OUT}/tasks-filtered-360.png` });
  await sidepanel
    .getByRole("toolbar", { name: "按状态筛选" })
    .getByRole("button", { name: /^全部/ })
    .click();
  await expect(sidepanel.getByRole("navigation", { name: "运行列表" })).toBeVisible();

  // 6. Paused extension capsule stays compact across narrow side-panel widths.
  // Disable extension via settings
  await openSection("设置");
  await sidepanel.waitForTimeout(400);
  const switchInput = sidepanel.locator("#wa-extension-enabled");
  if (await switchInput.isChecked()) {
    await sidepanel.locator('label.wa-set-switch[for="wa-extension-enabled"]').click();
    await sidepanel.waitForTimeout(400);
  }

  // Switch to chat view
  await sidepanel.getByRole("button", { name: "返回对话", exact: true }).click();
  await sidepanel.waitForTimeout(500);
  for (const w of WIDTHS) {
    await sidepanel.setViewportSize({ width: w, height: 820 });
    await sidepanel.waitForTimeout(200);
    const capsule = sidepanel.getByRole("button", { name: `恢复 ${PRODUCT_NAME}`, exact: true });
    await expect(capsule).toBeVisible();
    await expect(sidepanel.locator(".wa-r9-run-state")).toContainText("已暂停");
    const capsuleOverflow = await overflowReport(sidepanel);
    expect(capsuleOverflow.count, JSON.stringify(capsuleOverflow)).toBe(0);
    await sidepanel.screenshot({ path: `${OUT}/chat-paused-capsule-${w}.png` });
  }

  // The capsule enables the extension and offers an undo toast.
  await sidepanel.getByRole("button", { name: `恢复 ${PRODUCT_NAME}`, exact: true }).click();
  await expect(sidepanel.getByText(`${PRODUCT_NAME} 已开启`)).toBeVisible();
  await expect(sidepanel.getByRole("button", { name: `恢复 ${PRODUCT_NAME}`, exact: true })).toHaveCount(
    0,
  );

  // Write full report JSON
  await writeFile(`${OUT}/report.json`, JSON.stringify(report, null, 2));
  await sidepanel.close();
});
