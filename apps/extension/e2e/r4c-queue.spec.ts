import { execFile } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import type { Page } from "@playwright/test";
import { type ExtensionHarness, expect, test } from "./fixtures/extension";

const execFileAsync = promisify(execFile);
const guardScript = "/root/.codex/skills/computer-use-coordination/scripts/session_guard.py";
const resource = "wa-region-acceptance-isolated-runner";

async function reserve(extension: ExtensionHarness) {
  const session = process.env.WA_REGION_ACCEPTANCE_SESSION;
  if (!session) return async () => undefined;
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
    const luminance = (rgb: number[]) =>
      rgb.slice(0, 3).reduce((sum, c, i) => {
        const v = c / 255;
        return (
          sum +
          (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4) * [0.2126, 0.7152, 0.0722][i]!
        );
      }, 0);
    return [
      // R11 side panel renders its queue/steer segmented control as .wa-r11-queue-mode;
      // the shared .wa-send-mode markup still exists for the in-page composer.
      [".wa-r11-queue-mode button[aria-checked='false']", 4.5],
      [".wa-queue-number", 4.5],
      [".wa-message-queue > header", 4.5],
      [".wa-message-queue > header strong", 4.5],
      [".wa-composer-hint", 4.5],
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
  const close = page.getByRole("button", { name: "关闭 Web Assist" });
  if (await close.isVisible()) await close.click();
  await check();
  // The existing tab-based sidepanel harness loses its editor-handoff port on run start.
  // Isolate that unrelated protocol only; all agent/queue RPCs and IndexedDB stay real.
  await page.context().addInitScript(() => {
    if (!location.pathname.endsWith("sidepanel.html")) return;
    const connect = chrome.runtime.connect.bind(chrome.runtime);
    chrome.runtime.connect = ((info: { name?: string }) => {
      if (info.name !== "web-assist.conversation-editors") return connect(info);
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
  await expect(panel.getByRole("button", { name: "切换到当前网页" })).toContainText(
    await page.title(),
  );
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
  await page.getByRole("button", { name: "打开 Web Assist" }).click();
  const pageInput = page.locator(".wa-composer textarea");
  await pageInput.fill("R4C_RUNNING 页面内验证");
  await pageInput.press("Enter");
  await expect(page.getByRole("button", { name: "停止任务", exact: true })).toBeVisible();
  await page.screenshot({ path: join(screenshotDirectory, "inpage-running.png") });
  delete providerServer.agentResponder;
});
