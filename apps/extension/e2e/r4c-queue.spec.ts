import { execFile } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { PRODUCT_NAME } from "@duoflow/brand";
import type { Page } from "@playwright/test";
import { type ExtensionHarness, expect, test } from "./fixtures/extension";

const execFileAsync = promisify(execFile);
const guardScript = process.env.WA_E2E_SESSION_GUARD ?? "";
const resource = "wa-region-acceptance-isolated-runner";

async function reserve(extension: ExtensionHarness) {
  const session = process.env.WA_REGION_ACCEPTANCE_SESSION;
  if (!session || !guardScript) return async () => undefined;
  const binding = await extension.computerBinding();
  const common = ["--session", session];
  await execFileAsync("python3", [
    guardScript,
    "bind",
    resource,
    ...common,
    "--replace",
    "--backend",
    "playwright-live-wxt-dev",
    "--browser-pid",
    String(binding.browserPid),
    "--profile",
    binding.profile,
    "--target-id",
    binding.targetId,
  ]);
  const check = async () =>
    execFileAsync("python3", [
      guardScript,
      "check",
      resource,
      ...common,
      "--browser-pid",
      String(binding.browserPid),
      "--target-id",
      binding.targetId,
    ]);
  await check();
  return check;
}

async function assertQueueContrast(page: Page) {
  const ratios = await page.locator(".wa-chat-composer-slot").evaluate((root) => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 1;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) throw new Error("Canvas colors unavailable");
    const pixel = (color: string) => {
      context.clearRect(0, 0, 1, 1);
      context.fillStyle = color;
      context.fillRect(0, 0, 1, 1);
      return [...context.getImageData(0, 0, 1, 1).data];
    };
    const weights = [0.2126, 0.7152, 0.0722];
    const luminance = (rgb: number[]) =>
      rgb.slice(0, 3).reduce((sum, c, i) => {
        const v = c / 255;
        return sum + (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4) * (weights[i] ?? 0);
      }, 0);
    return [
      // R11 side panel renders its queue/steer segmented control as .wa-r11-queue-mode;
      // the shared .wa-send-mode markup still exists for the in-page composer.
      [".wa-r11-queue-mode button[aria-checked='false']", 4.5],
      [".wa-queue-number", 4.5],
      [".wa-message-queue > header", 4.5],
      [".wa-message-queue > header strong", 4.5],
      [".wa-queue-grip", 3],
    ].map(([selector, minimum]) => {
      const el = root.querySelector(String(selector));
      if (!el) throw new Error(`Missing contrast target ${selector}`);
      const ancestors: Element[] = [];
      for (let node: Element | null = el; node; node = node.parentElement) ancestors.unshift(node);
      context.fillStyle = "white";
      context.fillRect(0, 0, 1, 1);
      for (const node of ancestors) {
        context.fillStyle = getComputedStyle(node).backgroundColor;
        context.fillRect(0, 0, 1, 1);
      }
      const bg = luminance([...context.getImageData(0, 0, 1, 1).data]);
      const fg = luminance(pixel(getComputedStyle(el).color));
      return {
        selector,
        minimum: Number(minimum),
        ratio: (Math.max(bg, fg) + 0.05) / (Math.min(bg, fg) + 0.05),
      };
    });
  });
  for (const result of ratios)
    expect(result.ratio, `${result.selector} contrast`).toBeGreaterThanOrEqual(result.minimum);
  return ratios;
}

test.use({ deviceScaleFactor: 2 });

test("sidepanel persists queue edits and keyboard/drag reordering, preserves queue after stop", async ({
  extension,
  providerServer,
}) => {
  test.setTimeout(120_000);
  const check = await reserve(extension);
  await check();
  const screenshotDirectory = test.info().outputPath("screenshots");
  await mkdir(screenshotDirectory, { recursive: true });
  let holdRunning = true;
  providerServer.agentResponder = ({ prompt }) =>
    holdRunning && prompt.includes("R4C_RUNNING")
      ? { hold: true, progress: "正在检查表单校验逻辑" }
      : { content: "已处理排队指令" };
  await extension.configureProvider(providerServer.primaryUrl);
  const page = extension.page;
  // Hide the in-page UI through its UI before the sidepanel acquires the shared editor.
  const close = page.getByRole("button", { name: `关闭 ${PRODUCT_NAME}` });
  if (await close.isVisible()) await close.click();
  await check();
  // The existing tab-based sidepanel harness loses its editor-handoff port on run start.
  // Isolate that unrelated protocol only; all agent/queue RPCs and IndexedDB stay real.
  await page.context().addInitScript(() => {
    if (!location.pathname.endsWith("sidepanel.html")) return;
    const connect = chrome.runtime.connect.bind(chrome.runtime);
    chrome.runtime.connect = ((info: { name?: string }) => {
      if (info.name !== "duoflow.conversation-editors") return connect(info);
      const listeners = new Set<(message: unknown) => void>();
      const emit = (message: unknown) =>
        queueMicrotask(() => {
          for (const listener of listeners) listener(message);
        });
      return {
        name: info.name,
        onMessage: {
          addListener: (listener: (message: unknown) => void) => listeners.add(listener),
          removeListener: (listener: (message: unknown) => void) => listeners.delete(listener),
        },
        onDisconnect: { addListener() {}, removeListener() {} },
        disconnect() {},
        postMessage(message: { type: string; windowId?: number; requestId?: string }) {
          if (message.type === "hello") emit({ type: "welcome", windowId: message.windowId ?? 1 });
          else if (message.requestId)
            emit({ type: "result", requestId: message.requestId, ok: true });
        },
      };
    }) as typeof chrome.runtime.connect;
  });
  const panel = await extension.openExtensionPage("sidepanel.html");
  await check();
  expect(
    await panel.evaluate(
      async () => (await chrome.tabs.query({ active: true, currentWindow: true }))[0]?.url,
    ),
  ).toBe(page.url());
  await page.bringToFront();
  await panel.setViewportSize({ width: 360, height: 760 });
  await expect(panel.getByRole("button", { name: "回到该页" })).toContainText(await page.title());
  const input = panel.locator(".wa-composer textarea");
  const take = panel.getByRole("button", { name: "在这里继续" });
  if (await take.isVisible()) await take.click();
  await expect(input).toBeEnabled();
  const shot = async (name: string) => {
    await check();
    await panel.evaluate(async () => {
      await document.fonts.ready;
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    });
    await panel.screenshot({ path: join(screenshotDirectory, `${name}.png`) });
  };
  await input.focus();
  await input.fill("/re");
  await expect(panel.getByRole("listbox")).toBeVisible();
  await input.press("Escape");
  await expect(panel.getByRole("listbox")).toHaveCount(0);
  await expect(input).toBeFocused();
  await input.fill("");
  await shot("idle-360");
  await input.fill("R4C_RUNNING 检查注册表单");
  await input.press("Enter");
  await expect(panel.getByText("正在检查表单校验逻辑", { exact: true })).toBeVisible();
  if (await take.isVisible()) await take.click();
  await expect(input).toBeVisible();
  await input.fill("顺便把表单的必填项整理成表格");
  await input.press("Enter");
  const queue = panel.getByRole("region", { name: "排队中的指令" });
  await expect(queue.getByRole("listitem")).toHaveCount(1);
  await input.fill("/research 最后生成修复清单");
  await input.press("Enter");
  await expect(queue.getByRole("listitem")).toHaveCount(2);
  await input.fill("再帮我检查邮箱格式校验");
  await queue.getByRole("listitem").first().hover();
  const lightContrast = await assertQueueContrast(panel);
  console.log("R4C_LIGHT_CONTRAST", JSON.stringify(lightContrast));
  await shot("running-queue-360");
  await input.fill("");
  await shot("running-empty-360");
  await queue.getByRole("button", { name: "编辑：最后生成修复清单" }).focus();
  await queue.getByRole("button", { name: "编辑：最后生成修复清单" }).click();
  await expect(queue.getByRole("textbox", { name: "编辑排队项" })).toBeFocused();
  await queue
    .getByRole("textbox", { name: "编辑排队项" })
    .fill("最后生成一份可直接复制给开发的修复清单，按优先级排序");
  await shot("editing-360");
  await queue.getByRole("button", { name: "保存", exact: true }).click();
  await expect(queue.getByRole("listitem").nth(1)).toContainText("按优先级排序");
  await expect(queue.getByRole("listitem").nth(1)).toBeFocused();
  await queue.getByRole("listitem").nth(1).focus();
  await queue.getByRole("listitem").nth(1).press("Alt+ArrowUp");
  await expect(queue.getByRole("listitem").first()).toContainText("按优先级排序");
  await expect(queue.getByRole("listitem").first()).toBeFocused();
  // Reload checks persistence through the actual background RPC rather than optimistic DOM order.
  await panel.reload();
  await page.bringToFront();
  if (await take.isVisible()) await take.click();
  await expect(input).toBeVisible();
  await expect(queue.getByRole("listitem").first()).toContainText("按优先级排序");
  await expect(queue.getByRole("listitem").nth(1)).toContainText("必填项整理成表格");
  await queue.getByRole("listitem").first().focus();
  await panel
    .getByRole("button", { name: /拖动排序：.*按优先级排序/ })
    .dragTo(queue.getByRole("listitem").nth(1));
  await expect(queue.getByRole("listitem").first()).toContainText("必填项整理成表格");
  await expect(queue.getByRole("listitem").nth(1)).toBeFocused();
  // R11 only shows the queue/steer segmented control once the composer has text, so
  // type first, then switch the mode (the steered send still uses the same ↵ path).
  await input.fill("先别管样式，只看校验逻辑");
  await panel.getByRole("radio", { name: "插话", exact: true }).click();
  await expect(panel.getByRole("radio", { name: "插话", exact: true })).toBeChecked();
  await panel.getByRole("button", { name: "停止任务", exact: true }).hover();
  await shot("running-steer-360");
  await input.press("Escape");
  await expect(panel.getByRole("button", { name: "停止任务", exact: true })).toBeVisible();
  await panel.getByRole("radio", { name: "排队", exact: true }).click();
  for (const width of [320, 600]) {
    await panel.setViewportSize({ width, height: width === 320 ? 720 : 760 });
    if (width === 600) {
      await input.fill("把结论同步到侧栏的任务记录里");
      await input.press("Enter");
      await expect(queue.getByRole("listitem")).toHaveCount(3);
      await input.fill("再帮我检查邮箱格式校验");
      await queue.getByRole("listitem").nth(2).hover();
    } else {
      await input.fill("再检查邮箱格式");
      await queue.getByRole("listitem").nth(1).hover();
    }
    await shot(`running-queue-${width}`);
    expect(await input.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    if (width === 600) {
      await queue.getByRole("button", { name: "删除：把结论同步到侧栏的任务记录里" }).click();
      await expect(queue.getByRole("listitem")).toHaveCount(2);
      await expect(queue.getByRole("listitem").nth(1)).toBeFocused();
    }
  }
  await panel.setViewportSize({ width: 320, height: 720 });
  // R11 hides the segmented control on an empty composer, so switch modes while the
  // text from the previous step is still there, then clear it for the edit flow.
  await panel.getByRole("radio", { name: "插话", exact: true }).click();
  await input.fill("");
  await queue.getByRole("button", { name: /编辑：.*必填项/ }).focus();
  await queue.getByRole("button", { name: /编辑：.*必填项/ }).click();
  await shot("editing-320");
  await queue.getByRole("textbox").press("Escape");
  await expect(queue.getByRole("listitem").first()).toBeFocused();
  await panel.setViewportSize({ width: 360, height: 760 });
  // The composer is empty here, so the R11 segmented control is hidden; queue the
  // text first and then assert the mode switch on the visible control.
  await input.fill("再帮我检查邮箱格式校验");
  await panel.getByRole("radio", { name: "排队", exact: true }).click();
  await panel.emulateMedia({ colorScheme: "dark" });
  const darkContrast = await assertQueueContrast(panel);
  console.log("R4C_DARK_CONTRAST", JSON.stringify(darkContrast));
  await shot("running-queue-360-dark");
  await panel.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
  expect(
    await panel
      .locator(".wa-composer-stop")
      .evaluate((el) => getComputedStyle(el, "::after").animationName),
  ).toBe("none");
  expect(
    await panel
      .locator(".wa-send-button")
      .evaluate((el) => getComputedStyle(el).transitionProperty),
  ).toBe("none");
  await panel.emulateMedia({ reducedMotion: "no-preference" });
  // Simulated slow transport makes the real stopping UI observable without changing app state.
  await panel.evaluate(() => {
    const send = chrome.runtime.sendMessage.bind(chrome.runtime);
    chrome.runtime.sendMessage = ((request: { method?: string }) =>
      request.method === "agent.stop"
        ? new Promise((resolve) =>
            setTimeout(() => {
              void send(request).then(resolve);
            }, 1500),
          )
        : send(request)) as typeof chrome.runtime.sendMessage;
  });
  await panel.getByRole("button", { name: "停止任务", exact: true }).click();
  const confirm = panel.getByRole("button", { name: "确认停止", exact: true });
  if (await confirm.isVisible()) await confirm.click();
  await expect(panel.locator('.wa-composer[data-task-state="stopping"]')).toBeVisible();
  await shot("stopping-360");
  await expect(queue.getByRole("button", { name: "发送下一条" })).toBeVisible();
  await shot("stopped-360");
  // Keep one ordinary head so research auto-continuation does not obscure this manual-send regression.
  await queue.getByRole("button", { name: /删除：.*按优先级排序/ }).focus();
  await queue.getByRole("button", { name: /删除：.*按优先级排序/ }).click();
  await expect(queue.getByRole("listitem")).toHaveCount(1);
  await expect(queue.getByRole("listitem").first()).toBeFocused();
  holdRunning = false;
  await queue.getByRole("button", { name: "发送下一条" }).click();
  await expect
    .poll(() => extension.messages())
    .toEqual(
      expect.arrayContaining([
        expect.objectContaining({ role: "user", content: "顺便把表单的必填项整理成表格" }),
      ]),
    );
  await expect(queue).toHaveCount(0);
  await expect.poll(() => extension.runStatuses()).toContain("completed");
  await shot("manual-next-after-stop-360");
  await panel.close();
  holdRunning = true;
  await page.reload();
  // In-page panel uses the same composer and production stylesheet.
  await page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
  const pageInput = page.locator(".wa-composer textarea");
  await pageInput.fill("R4C_RUNNING 页面内验证");
  await pageInput.press("Enter");
  await expect(page.getByRole("button", { name: "停止任务", exact: true })).toBeVisible();
  await page.screenshot({ path: join(screenshotDirectory, "inpage-running.png") });
  delete providerServer.agentResponder;
});

async function openSidePanelForQueueTest(extension: ExtensionHarness): Promise<Page> {
  const page = extension.page;
  const close = page.getByRole("button", { name: `关闭 ${PRODUCT_NAME}` });
  if (await close.isVisible()) await close.click();
  await page.context().addInitScript(() => {
    if (!location.pathname.endsWith("sidepanel.html")) return;
    const connect = chrome.runtime.connect.bind(chrome.runtime);
    chrome.runtime.connect = ((info: { name?: string }) => {
      if (info.name !== "duoflow.conversation-editors") return connect(info);
      const listeners = new Set<(message: unknown) => void>();
      const emit = (message: unknown) =>
        queueMicrotask(() => {
          for (const listener of listeners) listener(message);
        });
      return {
        name: info.name,
        onMessage: {
          addListener: (listener: (message: unknown) => void) => listeners.add(listener),
          removeListener: (listener: (message: unknown) => void) => listeners.delete(listener),
        },
        onDisconnect: { addListener() {}, removeListener() {} },
        disconnect() {},
        postMessage(message: { type: string; windowId?: number; requestId?: string }) {
          if (message.type === "hello") emit({ type: "welcome", windowId: message.windowId ?? 1 });
          else if (message.requestId)
            emit({ type: "result", requestId: message.requestId, ok: true });
        },
      };
    }) as typeof chrome.runtime.connect;
  });
  const panel = await extension.openExtensionPage("sidepanel.html");
  await page.bringToFront();
  await panel.setViewportSize({ width: 390, height: 780 });
  const take = panel.getByRole("button", { name: "在这里继续" });
  if (await take.isVisible()) await take.click();
  await expect(panel.locator(".wa-composer textarea")).toBeEnabled();
  return panel;
}

async function stopActiveRun(panel: Page): Promise<void> {
  await panel.getByRole("button", { name: "停止任务", exact: true }).click();
  const confirm = panel.getByRole("button", { name: "确认停止", exact: true });
  if (await confirm.isVisible()) await confirm.click();
}

test("stopping an auto-drained queued instruction never resurrects it across single-item, multi-queue edit/reorder/delete, and reload", async ({
  extension,
  providerServer,
}) => {
  test.setTimeout(120_000);
  const screenshotDirectory = test.info().outputPath("screenshots");
  await mkdir(screenshotDirectory, { recursive: true });

  const singleRun1 = Promise.withResolvers<string>();
  const multiRun1 = Promise.withResolvers<string>();
  let singleQ1Turns = 0;

  providerServer.agentResponder = ({ prompt }) => {
    if (prompt.includes("SINGLE_RUN_1")) {
      return { hold: true, progress: "第一轮正在分析当前页面", wait: singleRun1.promise };
    }
    if (prompt.includes("有没有同类型文章")) {
      singleQ1Turns += 1;
      if (singleQ1Turns === 1) {
        return {
          name: "page_snapshot",
          args: {},
          progress: "我来检索同类型的长文和实证复盘。",
        };
      }
      return { hold: true, progress: "正在扩展检索范围，补充论文和代码仓库两个角度。" };
    }
    if (prompt.includes("MULTI_RUN_1")) {
      return { hold: true, progress: "多队列基线任务执行中", wait: multiRun1.promise };
    }
    if (prompt.includes("第一条：自动出队并被手动停止")) {
      return { hold: true, progress: "正在执行第一条排队任务" };
    }
    if (prompt.includes("第二条（已修改）")) {
      return { hold: true, progress: "正在执行修改后的第二条任务" };
    }
    return { content: "已完成" };
  };

  await extension.configureProvider(providerServer.primaryUrl);
  const panel = await openSidePanelForQueueTest(extension);
  const page = extension.page;
  const input = panel.locator(".wa-composer textarea");
  const queue = panel.getByRole("region", { name: "排队中的指令" });
  const take = panel.getByRole("button", { name: "在这里继续" });

  // 1. Exact reproduction of user screenshot: single queued item auto-drains, runs a tool turn, then user clicks Stop.
  await input.fill("SINGLE_RUN_1 先概览当前文章");
  await input.press("Enter");
  await expect(panel.getByText("第一轮正在分析当前页面")).toBeVisible();
  if (await take.isVisible()) await take.click();

  await input.fill("有没有同类型文章，搜索调研下呢");
  await input.press("Enter");
  await expect(queue.getByRole("listitem")).toHaveCount(1);

  singleRun1.resolve("当前文章概览已完成。");
  await expect(panel.getByText("正在扩展检索范围，补充论文和代码仓库两个角度。")).toBeVisible();
  await expect(queue).toHaveCount(0);

  await stopActiveRun(panel);
  await expect(panel.getByRole("button", { name: "停止任务", exact: true })).toHaveCount(0);
  await expect(queue).toHaveCount(0);
  await panel.screenshot({ path: join(screenshotDirectory, "single-stopped-no-resurrect.png") });

  // Reload sidepanel to verify IndexedDB has zero resurrected queue items.
  await panel.reload();
  await page.bringToFront();
  if (await take.isVisible()) await take.click();
  await expect(input).toBeEnabled();
  await expect(queue).toHaveCount(0);

  // 2. Multi-queue boundary flow: stop auto-drained head, assert no steer button on stopped items,
  // reorder, delete, edit, reload persistence, manual resume, stop again, and clear queue.
  await input.fill("MULTI_RUN_1 整理调研大纲");
  await input.press("Enter");
  await expect(panel.getByText("多队列基线任务执行中")).toBeVisible();
  if (await take.isVisible()) await take.click();

  await input.fill("第一条：自动出队并被手动停止");
  await input.press("Enter");
  await expect(queue.getByRole("listitem")).toHaveCount(1);
  await input.fill("第二条：将被编辑并保留");
  await input.press("Enter");
  await expect(queue.getByRole("listitem")).toHaveCount(2);
  await input.fill("第三条：将被上移并删除");
  await input.press("Enter");
  await expect(queue.getByRole("listitem")).toHaveCount(3);

  multiRun1.resolve("大纲整理完成。");
  await expect(panel.getByText("正在执行第一条排队任务")).toBeVisible();
  await expect(queue.getByRole("listitem")).toHaveCount(2);
  await expect(queue.getByRole("listitem").first()).toContainText("第二条：将被编辑并保留");
  await expect(queue.getByRole("listitem").nth(1)).toContainText("第三条：将被上移并删除");

  // While running, steer action is available on hover.
  await queue.getByRole("listitem").first().hover();
  await expect(queue.getByRole("button", { name: /插话：.*第二条/ })).toBeVisible();

  await stopActiveRun(panel);
  await expect(queue.getByRole("button", { name: "发送下一条" })).toBeVisible();
  await expect(queue.getByRole("listitem")).toHaveCount(2);
  await expect(queue).not.toContainText("第一条：自动出队并被手动停止");

  // Once stopped, steer action must be hidden so users cannot hit an invalid active-run RPC.
  await queue.getByRole("listitem").first().hover();
  await expect(queue.getByRole("button", { name: /插话：/ })).toHaveCount(0);
  await panel.screenshot({ path: join(screenshotDirectory, "multi-stopped-remaining.png") });

  // Reorder third above second via keyboard, then delete third, then edit second.
  await queue.getByRole("listitem").nth(1).focus();
  await queue.getByRole("listitem").nth(1).press("Alt+ArrowUp");
  await expect(queue.getByRole("listitem").first()).toContainText("第三条：将被上移并删除");

  await queue.getByRole("button", { name: /删除：.*第三条/ }).click();
  await expect(queue.getByRole("listitem")).toHaveCount(1);
  await expect(queue.getByRole("listitem").first()).toContainText("第二条：将被编辑并保留");

  await queue.getByRole("button", { name: /编辑：.*第二条/ }).click();
  await queue.getByRole("textbox", { name: "编辑排队项" }).fill("第二条（已修改）：手动发送下一条");
  await queue.getByRole("button", { name: "保存", exact: true }).click();
  await expect(queue.getByRole("listitem").first()).toContainText(
    "第二条（已修改）：手动发送下一条",
  );

  // Reload to confirm stopped mutations persisted cleanly without resurrecting Q1 or Q3.
  await panel.reload();
  await page.bringToFront();
  if (await take.isVisible()) await take.click();
  await expect(queue.getByRole("listitem")).toHaveCount(1);
  await expect(queue.getByRole("listitem").first()).toContainText(
    "第二条（已修改）：手动发送下一条",
  );

  // Manually resume edited Q2, enqueue Q4 while running, stop Q2, and delete Q4 to empty the queue.
  await queue.getByRole("button", { name: "发送下一条", exact: true }).click();
  await expect(panel.getByText("正在执行修改后的第二条任务")).toBeVisible();
  await expect(queue).toHaveCount(0);

  await input.fill("第四条：停止后清空");
  await input.press("Enter");
  await expect(queue.getByRole("listitem")).toHaveCount(1);

  await stopActiveRun(panel);
  await expect(queue.getByRole("button", { name: "发送下一条" })).toBeVisible();
  await expect(queue.getByRole("listitem")).toHaveCount(1);
  await expect(queue.getByRole("listitem").first()).toContainText("第四条：停止后清空");
  await expect(queue).not.toContainText("第二条（已修改）");

  await queue.getByRole("button", { name: /删除：.*第四条/ }).click();
  await expect(queue).toHaveCount(0);

  const userMessages = (await extension.messages())
    .filter((message) => message.role === "user")
    .map((message) => message.content);
  expect(userMessages.filter((text) => text === "有没有同类型文章，搜索调研下呢")).toHaveLength(1);
  expect(userMessages.filter((text) => text === "第一条：自动出队并被手动停止")).toHaveLength(1);
  expect(userMessages.filter((text) => text === "第二条（已修改）：手动发送下一条")).toHaveLength(
    1,
  );

  await panel.close();
  delete providerServer.agentResponder;
});

test("failed auto-drained queued instruction never resurrects and remaining queue stays manually resumable", async ({
  extension,
  providerServer,
}) => {
  test.setTimeout(90_000);
  const run1 = Promise.withResolvers<string>();

  providerServer.agentResponder = ({ prompt }) => {
    if (prompt.includes("FAIL_CHAIN_RUN_1")) {
      return { hold: true, progress: "首轮分析进行中", wait: run1.promise };
    }
    if (prompt.includes("失败测试队首")) {
      return { error: "upstream model failure" };
    }
    if (prompt.includes("失败后保留的下一条")) {
      return { content: "后续排队指令已正常执行完成" };
    }
    return { content: "已完成" };
  };

  await extension.configureProvider(providerServer.primaryUrl);
  const panel = await openSidePanelForQueueTest(extension);
  const input = panel.locator(".wa-composer textarea");
  const queue = panel.getByRole("region", { name: "排队中的指令" });
  const take = panel.getByRole("button", { name: "在这里继续" });

  await input.fill("FAIL_CHAIN_RUN_1 启动任务");
  await input.press("Enter");
  await expect(panel.getByText("首轮分析进行中")).toBeVisible();
  if (await take.isVisible()) await take.click();

  await input.fill("失败测试队首：自动出队后报错");
  await input.press("Enter");
  await expect(queue.getByRole("listitem")).toHaveCount(1);
  await input.fill("失败后保留的下一条");
  await input.press("Enter");
  await expect(queue.getByRole("listitem")).toHaveCount(2);

  run1.resolve("首轮完成。");

  // Q1 fails after commit: Q1 must NOT resurrect, only Q2 remains paused with 发送下一条 and no 插话.
  await expect(queue.getByRole("button", { name: "发送下一条" })).toBeVisible();
  await expect(queue.getByRole("listitem")).toHaveCount(1);
  await expect(queue.getByRole("listitem").first()).toContainText("失败后保留的下一条");
  await expect(queue).not.toContainText("失败测试队首");
  await queue.getByRole("listitem").first().hover();
  await expect(queue.getByRole("button", { name: /插话：/ })).toHaveCount(0);

  await queue.getByRole("button", { name: "发送下一条", exact: true }).click();
  await expect(panel.getByText("后续排队指令已正常执行完成")).toBeVisible();
  await expect(queue).toHaveCount(0);

  const userMessages = (await extension.messages())
    .filter((message) => message.role === "user")
    .map((message) => message.content);
  expect(userMessages.filter((text) => text === "失败测试队首：自动出队后报错")).toHaveLength(1);
  expect(userMessages.filter((text) => text === "失败后保留的下一条")).toHaveLength(1);

  await panel.close();
  delete providerServer.agentResponder;
});

test("approval-paused queue hides stopped/steer controls, transitions cleanly on stop, supports drag reorder and full resume", async ({
  extension,
  providerServer,
}) => {
  test.setTimeout(120_000);
  const screenshotDirectory = test.info().outputPath("screenshots");
  await mkdir(screenshotDirectory, { recursive: true });

  const holdBeforeApproval = Promise.withResolvers<string>();
  let approvalTurn = 0;
  providerServer.agentResponder = ({ prompt, messages }) => {
    if (prompt.includes("APPROVAL_QUEUE_FLOW")) {
      const toolResults = messages.filter((m) => m.role === "tool").length;
      if (toolResults === 0) {
        approvalTurn += 1;
        if (approvalTurn === 1) {
          return {
            name: "page_snapshot",
            args: {},
            progress: "先读取受保护输入框页面状态",
          };
        }
      }
      if (toolResults === 1) {
        return {
          name: "press_key",
          args: { key: "Enter", idx: 2 },
          progress: "准备按 Enter 提交，等待确认",
        };
      }
      return { content: "审批步骤已完成" };
    }
    if (prompt.includes("HOLD_BEFORE_APPROVAL")) {
      return {
        hold: true,
        progress: "第一阶段运行中，准备进入需要审批的步骤",
        wait: holdBeforeApproval.promise,
      };
    }
    return { content: "已完成" };
  };

  await extension.configureProvider(providerServer.primaryUrl);
  await extension.page.goto(`${providerServer.primaryUrl}/trusted-input`);
  const panel = await openSidePanelForQueueTest(extension);
  const input = panel.locator(".wa-composer textarea");
  const queue = panel.getByRole("region", { name: "排队中的指令" });
  const take = panel.getByRole("button", { name: "在这里继续" });

  // Run 1 holds so we can enqueue the approval-triggering task + 2 follow-ups cleanly.
  await input.fill("HOLD_BEFORE_APPROVAL 先检查页面");
  await input.press("Enter");
  await expect(panel.getByText("第一阶段运行中，准备进入需要审批的步骤")).toBeVisible();
  if (await take.isVisible()) await take.click();

  await input.fill("APPROVAL_QUEUE_FLOW 提交表单");
  await input.press("Enter");
  await expect(queue.getByRole("listitem")).toHaveCount(1);
  await input.fill("暂停期间排队A");
  await input.press("Enter");
  await expect(queue.getByRole("listitem")).toHaveCount(2);
  await input.fill("暂停期间排队B");
  await input.press("Enter");
  await expect(queue.getByRole("listitem")).toHaveCount(3);

  // Release Run 1 -> APPROVAL_QUEUE_FLOW auto-drains, runs page_snapshot, then pauses on press_key approval!
  holdBeforeApproval.resolve("第一阶段完成。");
  await expect(panel.getByRole("heading", { name: "Agent 请求权限" })).toBeVisible();
  await expect(queue.getByRole("listitem")).toHaveCount(2);
  await expect(queue).not.toContainText("APPROVAL_QUEUE_FLOW");

  // While status === "paused", queue must NOT claim 任务已停止 / 发送下一条 and must NOT show 插话.
  await expect(queue.getByRole("button", { name: "发送下一条", exact: true })).toHaveCount(0);
  await expect(queue).not.toContainText("任务已停止");
  await queue.getByRole("listitem").first().hover();
  await expect(queue.getByRole("button", { name: /插话：/ })).toHaveCount(0);
  await panel.screenshot({ path: join(screenshotDirectory, "approval-paused-queue.png") });

  // Stop the approval-paused run: approval clears, queue transitions to stopped without resurrecting APPROVAL_QUEUE_FLOW.
  await stopActiveRun(panel);
  await expect(panel.getByRole("heading", { name: "Agent 请求权限" })).toHaveCount(0);
  await expect(queue.getByRole("button", { name: "发送下一条", exact: true })).toBeVisible();
  await expect(queue.getByRole("listitem")).toHaveCount(2);
  await expect(queue).not.toContainText("APPROVAL_QUEUE_FLOW");

  // Pointer-drag reorder: drag A past B's midpoint (order becomes [B, A]), then resume via 发送下一条.
  await queue.getByRole("listitem").first().hover();
  const gripA = panel.getByRole("button", { name: /拖动排序：.*暂停期间排队A/ });
  const gripBox = await gripA.boundingBox();
  const rowBBox = await queue.getByRole("listitem").nth(1).boundingBox();
  if (!gripBox || !rowBBox) throw new Error("Missing drag bounding boxes");
  await panel.mouse.move(gripBox.x + gripBox.width / 2, gripBox.y + gripBox.height / 2);
  await panel.mouse.down();
  await panel.mouse.move(rowBBox.x + rowBBox.width / 2, rowBBox.y + rowBBox.height - 2, {
    steps: 8,
  });
  await panel.mouse.up();
  await expect(queue.getByRole("listitem").first()).toContainText("暂停期间排队B");
  await expect(queue.getByRole("listitem").nth(1)).toContainText("暂停期间排队A");

  await queue.getByRole("button", { name: "发送下一条", exact: true }).click();
  await expect(queue).toHaveCount(0);
  await expect
    .poll(async () =>
      (await extension.messages())
        .filter((message) => message.role === "user")
        .map((message) => message.content),
    )
    .toEqual([
      "HOLD_BEFORE_APPROVAL 先检查页面",
      "APPROVAL_QUEUE_FLOW 提交表单",
      "暂停期间排队B",
      "暂停期间排队A",
    ]);

  await panel.close();
  delete providerServer.agentResponder;
});

test("steering an item from a multi-item queue removes it immediately without resurrecting on stop", async ({
  extension,
  providerServer,
}) => {
  test.setTimeout(90_000);
  let turn = 0;
  providerServer.agentResponder = ({ prompt, messages }) => {
    if (prompt.includes("STEER_QUEUE_RUN")) {
      turn += 1;
      if (turn === 1) {
        return { name: "wait", args: { ms: 600 }, progress: "正在执行主任务第一步" };
      }
      const steered = messages.some(
        (m) => typeof m.content === "string" && m.content.includes("优先插话的排队B"),
      );
      return {
        hold: true,
        progress: steered ? "已收到插话：优先插话的排队B" : "继续执行主任务",
      };
    }
    return { content: "已完成" };
  };

  await extension.configureProvider(providerServer.primaryUrl);
  const panel = await openSidePanelForQueueTest(extension);
  const input = panel.locator(".wa-composer textarea");
  const queue = panel.getByRole("region", { name: "排队中的指令" });
  const take = panel.getByRole("button", { name: "在这里继续" });

  await input.fill("STEER_QUEUE_RUN 开始主任务");
  await input.press("Enter");
  await expect(panel.getByText("正在执行主任务第一步")).toBeVisible();
  if (await take.isVisible()) await take.click();

  await input.fill("普通排队A");
  await input.press("Enter");
  await expect(queue.getByRole("listitem")).toHaveCount(1);
  await input.fill("优先插话的排队B");
  await input.press("Enter");
  await expect(queue.getByRole("listitem")).toHaveCount(2);

  // Promote item B via hover steer button.
  await queue.getByRole("listitem").nth(1).hover();
  await queue.getByRole("button", { name: /插话：.*优先插话的排队B/ }).click();
  await expect(queue.getByRole("listitem")).toHaveCount(1);
  await expect(queue.getByRole("listitem").first()).toContainText("普通排队A");

  // Stop the run: steered item B must NOT resurrect into the queue; only item A remains.
  await stopActiveRun(panel);
  await expect(queue.getByRole("button", { name: "发送下一条", exact: true })).toBeVisible();
  await expect(queue.getByRole("listitem")).toHaveCount(1);
  await expect(queue.getByRole("listitem").first()).toContainText("普通排队A");
  await expect(queue).not.toContainText("优先插话的排队B");

  await panel.close();
  delete providerServer.agentResponder;
});
