import { PRODUCT_NAME } from "@web-assist/brand";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures/extension";
import { isolateSidepanelEditorPort } from "./fixtures/sidepanel-editor";

const shots = resolve("../../docs/reviews/r6-ui");

/** Locator bounding box, failing loudly instead of asserting non-null. */
async function box(locator: import("@playwright/test").Locator) {
  const rect = await locator.boundingBox();
  if (!rect) throw new Error("element has no bounding box");
  return rect;
}

// Read through the already-open panel. The general harness readers open options/extra
// panels, which changes the active tab and therefore the real side-panel execution target.
async function runStatuses(page: Page) {
  return page.evaluate(async () => {
    const response = await chrome.runtime.sendMessage({
      version: 1,
      id: `request_${crypto.randomUUID()}`,
      method: "run.list",
      params: {},
    });
    if (!response?.ok) throw new Error(response?.error?.message ?? "Unable to read runs");
    return (response.value as Array<{ status: string }>).map(({ status }) => status);
  });
}

async function messageCount(page: Page) {
  return page.evaluate(async () => {
    const database = await new Promise<IDBDatabase>((done, reject) => {
      const request = indexedDB.open("web-assist");
      request.onsuccess = () => done(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      return await new Promise<number>((done, reject) => {
        const request = database
          .transaction("messages", "readonly")
          .objectStore("messages")
          .count();
        request.onsuccess = () => done(request.result);
        request.onerror = () => reject(request.error);
      });
    } finally {
      database.close();
    }
  });
}
test.use({ deviceScaleFactor: 2 });
test.afterEach(({ providerServer }) => {
  providerServer.summaryDelayMs = 0;
  delete providerServer.agentResponder;
});

async function screenshot(page: Page, name: string) {
  await mkdir(shots, { recursive: true });
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
  await page.screenshot({ path: resolve(shots, `${name}.png`) });
}

for (const { width, dark } of [
  { width: 360, dark: false },
  { width: 320, dark: false },
  { width: 600, dark: false },
  { width: 360, dark: true },
]) {
  test(`R6 menu, ghost, stop and responsive layout ${width}${dark ? " dark" : ""}`, async ({
    extension,
    providerServer,
  }) => {
    test.setTimeout(120_000);
    providerServer.agentResponder = ({ prompt }) =>
      prompt.includes("R6_RUNNING")
        ? { hold: true, progress: "正在检查表单校验逻辑" }
        : { content: "已收到普通消息" };
    await extension.configureProvider(providerServer.primaryUrl);
    const page = extension.page;
    const close = page.getByRole("button", { name: `关闭 ${PRODUCT_NAME}` });
    if (await close.isVisible()) await close.click();
    await isolateSidepanelEditorPort(page);
    const panel = await extension.openExtensionPage("sidepanel.html");
    await panel.setViewportSize({ width, height: 640 });
    await panel.emulateMedia({ colorScheme: dark ? "dark" : "light" });
    const take = panel.getByRole("button", { name: "在这里继续" });
    if (await take.isVisible()) await take.click();
    const input = panel.locator(".wa-composer textarea");
    const prefix = `${width}${dark ? "-dark" : ""}`;
    await expect(input).toBeVisible();
    await input.fill("/");
    await expect(panel.locator(".wa-composer-ghost .rest")).toHaveText("help");
    await expect(panel.getByRole("option")).toHaveCount(11);
    await expect(panel.locator(".wa-slash-count")).toHaveText("11 个命令");
    const options = panel.getByRole("option");
    await options.nth(2).hover();
    await expect(panel.getByRole("option", { selected: true })).toHaveCount(1);
    await expect(options.nth(2)).toHaveAttribute("aria-selected", "true");
    await input.press("ArrowDown");
    await expect(options.nth(3)).toHaveAttribute("aria-selected", "true");
    const geometry = await options.first().evaluate((row) => {
      const name = row.querySelector(".wa-slash-name");
      if (!name) throw new Error("missing .wa-slash-name");
      return {
        height: row.getBoundingClientRect().height,
        border: getComputedStyle(row).borderBottomWidth,
        mono: getComputedStyle(name).fontFamily,
      };
    });
    expect(geometry.border).toBe("0px");
    expect(geometry.mono).toContain("mono");
    if (width !== 320) expect(geometry.height).toBe(32);
    else expect(geometry.height).toBe(46);
    await input.press("ArrowUp");
    await input.press("ArrowUp");
    await input.press("ArrowUp");
    await screenshot(panel, `${prefix}-slash`);
    await input.fill("/co");
    await expect(panel.locator(".wa-composer-ghost .rest")).toHaveText("mpact");
    const ghost = await input.evaluate((textarea) => {
      const root = textarea.getRootNode() as Document | ShadowRoot;
      const layer = root.querySelector(".wa-composer-ghost");
      const spacer = layer?.querySelector(".spacer");
      const rest = layer?.querySelector(".rest");
      if (!layer || !spacer || !rest) throw new Error("ghost layer is incomplete");
      const style = getComputedStyle(textarea);
      const canvas = document.createElement("canvas");
      canvas.lang = textarea.ownerDocument.documentElement.lang;
      const context = canvas.getContext("2d");
      if (!context) throw new Error("2d context unavailable");
      Reflect.set(context, "lang", canvas.lang);
      context.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
      context.letterSpacing = style.letterSpacing;
      return {
        fontSize: style.fontSize,
        layerSize: getComputedStyle(layer).fontSize,
        spacerSize: getComputedStyle(spacer).fontSize,
        family: style.fontFamily,
        layerFamily: getComputedStyle(layer).fontFamily,
        layerStyle: layer.getAttribute("style"),
        letterSpacing: style.letterSpacing,
        color: style.color,
        restColor: getComputedStyle(rest).color,
        font: getComputedStyle(layer).font,
        textareaFont: style.font,
        spacer: spacer.getBoundingClientRect().width,
        text: context.measureText("/co").width,
        baselineOffset: rest.getBoundingClientRect().top - spacer.getBoundingClientRect().top,
        z: Number(getComputedStyle(layer).zIndex) < Number(style.zIndex),
      };
    });
    await writeFile(
      resolve(shots, `${prefix}-metrics.json`),
      `${JSON.stringify({ geometry, ghost }, null, 2)}\n`,
    );
    expect(ghost.color).not.toBe("rgba(0, 0, 0, 0)");
    expect(ghost.z).toBe(true);
    expect(ghost.layerSize).toBe(ghost.fontSize);
    expect(ghost.spacerSize).toBe(ghost.fontSize);
    expect(ghost.layerFamily).toBe(ghost.family);
    expect(Math.abs(ghost.spacer - ghost.text)).toBeLessThanOrEqual(0.5);
    expect(ghost.baselineOffset).toBe(0);
    if (dark) {
      expect(ghost.restColor).toBe("rgb(124, 129, 150)");
      const contrast = await panel.locator(".wa-slash").evaluate((menu) => {
        const weights = [0.2126, 0.7152, 0.0722];
        const luminance = (color: string) =>
          (color.match(/[\d.]+/g) ?? []).slice(0, 3).reduce((sum, channel, i) => {
            const value = Number(channel) / 255;
            return (
              sum +
              (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4) *
                (weights[i] ?? 0)
            );
          }, 0);
        const bg = luminance(getComputedStyle(menu).backgroundColor);
        return [".wa-slash-name", ".wa-slash-description"].map((selector) => {
          const target = menu.querySelector(selector);
          if (!target) throw new Error(`missing ${selector}`);
          const fg = luminance(getComputedStyle(target).color);
          return (Math.max(bg, fg) + 0.05) / (Math.min(bg, fg) + 0.05);
        });
      });
      for (const ratio of contrast) expect(ratio).toBeGreaterThanOrEqual(4.5);
    }
    await screenshot(panel, `${prefix}-ghost`);
    await input.press("ArrowLeft");
    await expect(panel.locator(".wa-composer-ghost")).toHaveCount(0);
    await input.press("End");
    await input.press("Escape");
    await expect(panel.locator(".wa-slash")).toHaveCount(0);
    await expect(input).toHaveValue("/co");
    await expect(input).toBeFocused();
    await input.fill("/superc");
    await expect(panel.locator(".wa-slash-alias")).toHaveText("别名 /supercompact");
    await screenshot(panel, `${prefix}-alias`);
    await input.press("Tab");
    await expect(input).toHaveValue("/supercompact ");
    await input.fill("/model ");
    await expect(panel.getByRole("note")).toContainText("/model [模型名] | --clear");
    await screenshot(panel, `${prefix}-argument`);
    await input.fill("/st");
    await expect(panel.locator(".wa-slash-empty")).toContainText("没有匹配的命令");
    await input.dispatchEvent("compositionstart");
    await input.press("Enter");
    expect(await runStatuses(panel)).toEqual([]);
    await input.dispatchEvent("compositionend");
    await input.fill("/xyz");
    await expect(panel.locator(".wa-slash-empty")).toHaveCSS("height", "40px");
    expect((await panel.locator(".wa-slash").boundingBox())?.height).toBe(42);
    await screenshot(panel, `${prefix}-no-match`);
    await input.press("Enter");
    await expect(
      panel.locator(".wa-message-content").getByText("已收到普通消息", { exact: true }),
    ).toBeVisible();
    await expect.poll(async () => (await runStatuses(panel)).at(-1)).toBe("completed");
    await expect(panel.locator(".wa-composer-stop")).toHaveCount(0);
    await input.fill("R6_RUNNING 检查表单");
    await input.press("Enter");
    await expect(
      panel.locator(".wa-message-content").getByText("正在检查表单校验逻辑", { exact: true }),
    ).toBeVisible();
    if (await take.isVisible()) await take.click();
    await input.fill("/");
    await expect(panel.locator(".wa-slash-count")).toHaveText("12 个命令");
    await input.fill("/stop");
    const height = (await box(panel.locator(".wa-composer-card"))).height;
    await input.press("Enter");
    const bar = panel.getByRole("alertdialog", { name: "停止当前任务？" });
    await expect(bar).toBeVisible();
    await expect(input).toHaveAttribute("readonly");
    expect((await box(panel.locator(".wa-composer-card"))).height).toBe(height);
    await expect(bar.getByRole("button", { name: "确认停止" })).toBeFocused();
    const layout = await bar.evaluate((node) => {
      const text = node.querySelector(".wa-stop-confirm-text");
      const actions = node.querySelector(".wa-stop-confirm-actions");
      if (!text || !actions) throw new Error("stop confirm is incomplete");
      const textRect = text.getBoundingClientRect();
      const actionsRect = actions.getBoundingClientRect();
      return {
        secondRow: actionsRect.top >= textRect.bottom,
        width: node.getBoundingClientRect().width,
      };
    });
    expect(layout.secondRow).toBe(width !== 600);
    expect(layout.width).toBe((await box(panel.locator(".wa-composer-card"))).width);
    await screenshot(panel, `${prefix}-stop`);
    await bar.getByRole("button", { name: "继续运行" }).click();
    await expect(input).toHaveValue("/stop");
    await expect(input).toBeFocused();
    await input.press("Enter");
    await bar.getByRole("button", { name: "确认停止" }).press("Escape");
    await expect(input).toHaveValue("/stop");
    await expect(input).toBeFocused();
    await panel.getByRole("button", { name: "停止任务", exact: true }).click();
    await bar.getByRole("button", { name: "确认停止" }).click();
    await expect(input).toHaveValue("");
    await expect.poll(() => runStatuses(panel)).toContain("aborted");
  });
}

test("R6 compression persists summary metadata, shows progress/success and warns on short history", async ({
  extension,
  providerServer,
}) => {
  test.setTimeout(120_000);
  let summaryCalls = 0;
  providerServer.summaryDelayMs = 1500;
  const summary = [
    "1. 用户的最终目标与偏好：检查页面并核对表单校验。",
    "2. 关键技术概念与使用的工具：浏览器表单。",
    "3. 涉及的页面与操作：已检查当前页面。",
    "4. 错误与修复：无。",
    "5. 已解决的问题与进行中的排查：页面分析完成。",
    "6. 所有用户消息：先检查页面字段，再检查表单校验。",
    "7. 待办任务：继续核对校验。",
    "8. 当前工作：等待确认。",
    "9. 可选的下一步：完成验证。",
  ].join("\n");
  providerServer.agentResponder = ({ messages }) => {
    if (String(messages[0]?.content).startsWith("你是对话摘要助手")) {
      summaryCalls++;
      return { content: summary };
    }
    return { content: `页面分析完成。${"已核对表单字段及校验流程。".repeat(180)}` };
  };
  await extension.configureProvider(providerServer.primaryUrl);
  const close = extension.page.getByRole("button", { name: `关闭 ${PRODUCT_NAME}` });
  if (await close.isVisible()) await close.click();
  await isolateSidepanelEditorPort(extension.page);
  const panel = await extension.openExtensionPage("sidepanel.html");
  panel.setDefaultTimeout(10_000);
  await panel.setViewportSize({ width: 360, height: 640 });
  const take = panel.getByRole("button", { name: "在这里继续" });
  if (await take.isVisible()) await take.click();
  const input = panel.locator(".wa-composer textarea");
  await input.fill("/compact");
  await input.press("Enter");
  await expect(panel.locator(".wa-page-toast.is-warning")).toContainText("当前历史无需压缩");
  expect(await messageCount(panel)).toBe(0);
  let turn = 0;
  for (const prompt of ["先检查页面字段", "再检查表单校验"]) {
    await extension.page.bringToFront();
    await expect(panel.getByRole("button", { name: "回到该页" })).toContainText("E2E Basic");
    await input.fill(prompt);
    await input.press("Enter");
    turn++;
    await expect.poll(async () => await messageCount(panel)).toBe(turn * 2);
    await expect.poll(async () => (await runStatuses(panel)).at(-1)).toBe("completed");
    await expect(panel.locator(".wa-composer-stop")).toHaveCount(0);
  }
  await extension.page.bringToFront();
  // Hold the HTTP summary body long enough to inspect the real pending UI, then fail it.
  let fail = true;
  const responder = providerServer.agentResponder;
  providerServer.agentResponder = (request) => {
    if (String(request.messages[0]?.content).startsWith("你是对话摘要助手") && fail)
      return { content: "" };
    return responder(request);
  };
  await input.fill("/super-compact");
  await input.press("Enter");
  await expect(panel.locator(".wa-sysline")).toContainText(/正在压缩 .* 条消息/u);
  await expect(panel.locator(".wa-compaction-activity")).toContainText("正在压缩上下文…");
  await expect(input).toHaveAttribute("readonly");
  await expect(input).toHaveAttribute("placeholder", "压缩完成后可继续对话");
  await screenshot(panel, "360-compaction-pending");
  await expect(panel.locator(".wa-sysline.is-error")).toContainText("压缩失败，继续使用原始历史");
  await screenshot(panel, "360-compaction-error");
  fail = false;
  await panel.locator(".wa-sysline").getByRole("button", { name: "重试" }).click();
  await expect.poll(() => summaryCalls).toBeGreaterThan(0);
  const card = panel.locator(".wa-context-summary-card");
  const toggle = card.getByRole("button", { name: "展开较早对话摘要" });
  await expect(card).toBeVisible();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(card).toContainText(/条消息 · 约 .* tokens/u);
  await expect(panel.locator(".wa-sysline.is-success")).toContainText(/已彻底压缩 .* 条 · 节省/u);
  await expect(panel.locator(".wa-page-toast.is-success")).toContainText(
    "已彻底压缩上下文（模型侧仅保留摘要）",
  );
  await expect(panel.locator(".wa-page-toast.is-error")).toHaveCount(0);
  expect(summaryCalls).toBeGreaterThan(0);
  await screenshot(panel, "360-compaction-success");
  await toggle.click();
  await expect(card.getByRole("button", { name: "收起较早对话摘要" })).toHaveAttribute(
    "aria-expanded",
    "true",
  );
  await screenshot(panel, "360-compaction-expanded");
  // The header must still be inside the scroller after expanding: that is the defect this
  // replaced — a tall summary used to push its own collapse control out of view.
  await expect(card.locator(".wa-summary-toggle")).toBeInViewport();
  await card.getByRole("button", { name: "收起较早对话摘要" }).click();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(card.locator(".wa-summary-body")).toHaveCount(0);
  for (const { width, dark } of [
    { width: 320, dark: false },
    { width: 600, dark: false },
    { width: 360, dark: true },
  ]) {
    await panel.setViewportSize({ width, height: 640 });
    await panel.emulateMedia({ colorScheme: dark ? "dark" : "light" });
    await expect(card).toBeVisible();
    await screenshot(panel, `${width}${dark ? "-dark" : ""}-compaction-success`);
  }
});
