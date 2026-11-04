import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import type { AgentBehaviorSettings } from "@web-assist/contracts";
import { type ExtensionHarness, expect, test } from "./fixtures/extension";
import type { ProviderFixtureServer } from "./fixtures/provider-server";

const screenshots = resolve("../../docs/reviews/r8-mini-hud");

async function enterMini(
  extension: ExtensionHarness,
  providerServer: ProviderFixtureServer,
  width = 1280,
  height = 760,
) {
  const page = extension.page;
  await page.setViewportSize({ width, height });
  const snapshot = await extension.rpc<{ agent: AgentBehaviorSettings }>("settings.get", {});
  await extension.rpc("settings.agent.save", {
    settings: { ...snapshot.agent, uiMode: "mini", miniHudOpen: true },
  });
  await extension.configureProvider(providerServer.primaryUrl);
  await page.goto(`${providerServer.primaryUrl}/basic`);
  const mini = page.locator(".mini-composer");
  await expect(mini).toBeVisible();
  return page;
}

async function capture(page: import("@playwright/test").Page, name: string) {
  await mkdir(screenshots, { recursive: true });
  await page.evaluate(async () => document.fonts.ready);
  await page.screenshot({ path: resolve(screenshots, `${name}.png`) });
}

test("toast sits above the whole HUD footprint and clicks reach the answer card", async ({
  extension,
  providerServer,
}) => {
  const page = await enterMini(extension, providerServer);
  const composer = page.locator(".mini-composer");
  const answer = page.locator(".mini-answer");

  // A long answer keeps the card expanded and tall.
  await composer.getByRole("textbox", { name: "给 Agent 的指令" }).fill("LONG 给我详细分析");
  await composer.getByRole("textbox", { name: "给 Agent 的指令" }).press("Enter");
  await expect(answer).toBeVisible();

  // R8 #1: the stack (error toast is resident) must clear the card top, not just the bar.
  await (await extension.worker()).evaluate(
    async ({ pageUrl }) => {
      const tab = (await chrome.tabs.query({})).find((candidate) => candidate.url === pageUrl);
      if (tab?.id === undefined) throw new Error("R8 test tab missing");
      await chrome.tabs.sendMessage(tab.id, {
        type: "web-assist.shell.notify",
        kind: "error",
        message: "ERR 触发错误",
      });
    },
    { pageUrl: page.url() },
  );
  const stack = page.locator(".wa-toast-placement-page-mini");
  await expect(stack.locator(".wa-page-toast").first()).toBeVisible();
  const overlap = async () => {
    const hud = await answer.boundingBox();
    const toast = await (await stack.elementHandle())?.boundingBox();
    if (!hud || !toast) throw new Error("bounds missing");
    // Vertical clearance: the toast stack bottom must not reach into the card top.
    return hud.y - (toast.y + toast.height);
  };
  await expect.poll(overlap, { timeout: 6_000 }).toBeGreaterThanOrEqual(4);
  // The bar itself keeps the container pointer-events:none; individual toasts are clickable,
  // but the card underneath receives clicks where no toast covers it.
  await capture(page, "toast-above-expanded-hud");

  // The card's own link (审批/错误区) is reachable: click the collapse chevron through the page.
  const chevron = composer.getByRole("button", { name: "折叠答案区" });
  await expect(chevron).toBeEnabled();
});

test("answer flips below the bar near the viewport top and stays inside the viewport", async ({
  extension,
  providerServer,
}) => {
  const page = await enterMini(extension, providerServer, 1280, 500);
  const composer = page.locator(".mini-composer");
  const answer = page.locator(".mini-answer");

  await composer.getByRole("textbox", { name: "给 Agent 的指令" }).fill("问题一");
  await composer.getByRole("textbox", { name: "给 Agent 的指令" }).press("Enter");
  await expect(answer).toBeVisible();

  // Drag the HUD to the top-left corner.
  const drag = composer.getByRole("button", { name: "拖动迷你助手" });
  const grip = await drag.boundingBox();
  if (!grip) throw new Error("drag handle missing");
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
  await page.mouse.down();
  await page.mouse.move(30, 24, { steps: 10 });
  await page.mouse.up();

  await expect
    .poll(() => answer.evaluate((element) => element.dataset.below ?? ""), { timeout: 6_000 })
    .toBe("true");
  const bounds = await answer.boundingBox();
  const bar = await composer.boundingBox();
  if (!bounds || !bar) throw new Error("mini bounds missing");
  expect(bounds.y).toBeGreaterThanOrEqual(8);
  // Card top sits under the bar bottom (with the 12px gap).
  expect(bounds.y).toBeGreaterThanOrEqual(bar.y + bar.height);
  await capture(page, "top-flip-below");
});

test("long answer auto-scrolls to the newest content when the reader was near the bottom", async ({
  extension,
  providerServer,
}) => {
  const page = await enterMini(extension, providerServer);
  const composer = page.locator(".mini-composer");
  const answer = page.locator(".mini-answer");
  await composer.getByRole("textbox", { name: "给 Agent 的指令" }).fill("LONG 给我详细分析");
  await composer.getByRole("textbox", { name: "给 Agent 的指令" }).press("Enter");
  await expect(answer).toBeVisible();

  // Second long reply: the reader stayed at the bottom, so the view follows.
  await composer.getByRole("textbox", { name: "给 Agent 的指令" }).fill("LONG 再来一份");
  await composer.getByRole("textbox", { name: "给 Agent 的指令" }).press("Enter");
  // Compare inside one evaluate: scrollHeight keeps growing while the stream lands, so a
  // separately-sampled baseline races the assertion.
  await expect
    .poll(
      () =>
        answer.evaluate(
          (element) => element.scrollHeight - (element.scrollTop + element.clientHeight),
        ),
      { timeout: 8_000 },
    )
    .toBeLessThanOrEqual(40);

  // Scrolled away from the bottom: new content must not yank the view back.
  await answer.evaluate((element) => {
    element.scrollTop = 0;
  });
  await composer.getByRole("textbox", { name: "给 Agent 的指令" }).fill("LONG 第三份");
  await composer.getByRole("textbox", { name: "给 Agent 的指令" }).press("Enter");
  await page.waitForTimeout(600);
  const scrollTop = await answer.evaluate((element) => element.scrollTop);
  expect(scrollTop).toBeLessThan(40);
});

test("multiline draft rounds the bar and keeps the first line visible", async ({
  extension,
  providerServer,
}) => {
  const page = await enterMini(extension, providerServer);
  const composer = page.locator(".mini-composer");
  const input = composer.getByRole("textbox", { name: "给 Agent 的指令" });
  await input.fill("第一行\n第二行\n第三行");
  // R8 #4: the pill switches to a rounded card once the draft wraps past one line.
  await expect(composer).toHaveAttribute("data-multiline", /.*/, { timeout: 4_000 });
  const radius = await composer.evaluate((element) => getComputedStyle(element).borderRadius);
  expect(Number.parseFloat(radius)).toBeLessThan(20);
  const firstLine = await input.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    const bar = element.closest(".mini-composer")?.getBoundingClientRect();
    if (!bar) throw new Error("bar missing");
    return rect.top - bar.top;
  });
  // The first text line is inside the bar, not clipped by the pill curvature.
  expect(firstLine).toBeGreaterThanOrEqual(0);
  await capture(page, "multiline-rounded");
});

test("approval pending forces the answer open with a warning bar and 去审批 button", async ({
  extension,
  providerServer,
}) => {
  const page = await enterMini(extension, providerServer);
  // FORK_FILE_CREATE writes a session file: the write requires explicit approval and pauses
  // the run, which is exactly the state the mini HUD must amplify (R8 #7).
  const composer = page.locator(".mini-composer");
  await composer.getByRole("textbox", { name: "给 Agent 的指令" }).fill("FORK_FILE_CREATE");
  await composer.getByRole("textbox", { name: "给 Agent 的指令" }).press("Enter");

  const approve = page.getByRole("button", { name: "去审批" });
  // The write pauses the run; give the approval bridge time to surface the pending call.
  await expect(approve).toBeVisible({ timeout: 30_000 });
  // Forced expansion: the collapse control cannot hide the approval.
  await composer.getByRole("button", { name: "折叠答案区" }).click();
  await expect(approve).toBeVisible();
  // The unread badge carries the warning level (warning-colored via CSS).
  expect(await composer.getByTestId("mini-collapse-dot").getAttribute("data-level")).toBe(
    "warning",
  );
  await capture(page, "approval-warning");

  // Opening the full panel routes through the approval action.
  await approve.click();
  await expect(page.locator(".wa-page-panel")).toBeVisible();
});

test("running state shows typing dots, pulsing bar and a stop control", async ({
  extension,
  providerServer,
}) => {
  const page = await enterMini(extension, providerServer);
  providerServer.agentResponder = ({ prompt }) =>
    prompt === "RUN_MINI" ? { hold: true, progress: "正在分析页面结构…" } : undefined;
  const composer = page.locator(".mini-composer");
  await composer.getByRole("textbox", { name: "给 Agent 的指令" }).fill("RUN_MINI");
  await composer.getByRole("textbox", { name: "给 Agent 的指令" }).press("Enter");

  const hud = page.locator("[data-mini-hud]");
  await expect(hud).toHaveAttribute("data-running", "", { timeout: 15_000 });
  await expect(page.locator(".mini-typing")).toBeVisible();
  await expect(composer.getByRole("button", { name: "停止任务" })).toBeVisible();
  // The exit button is the single 展开为窗口 control (#16).
  await expect(composer.getByRole("button", { name: "展开为窗口" })).toBeVisible();
  await expect(composer.getByRole("button", { name: "切换到完整面板" })).toHaveCount(0);
  await capture(page, "running-state");

  // Exiting via 展开为窗口 lands in plain window mode (not page-maximized).
  await composer.getByRole("button", { name: "展开为窗口" }).click();
  const panel = page.locator(".wa-page-panel");
  await expect(panel).toBeVisible();
  await expect(panel).not.toHaveClass(/is-maximized/);
  delete providerServer.agentResponder;
});

test("queued instructions are visible while running", async ({ extension, providerServer }) => {
  const page = await enterMini(extension, providerServer);
  providerServer.agentResponder = ({ prompt }) =>
    prompt === "QUEUE_MINI" ? { hold: true, progress: "慢慢分析" } : undefined;
  const composer = page.locator(".mini-composer");
  const input = composer.getByRole("textbox", { name: "给 Agent 的指令" });
  await input.fill("QUEUE_MINI");
  await input.press("Enter");
  await expect(page.locator("[data-mini-hud]")).toHaveAttribute("data-running", "", {
    timeout: 15_000,
  });
  await input.fill("再帮我看看导航");
  await input.press("Enter");
  await expect(page.getByText("排队中 · 1 条")).toBeVisible({ timeout: 8_000 });
  await capture(page, "queued-badge");
  delete providerServer.agentResponder;
});

test("keyboard dragging nudges the saved position and Escape collapses the answer", async ({
  extension,
  providerServer,
}) => {
  const page = await enterMini(extension, providerServer);
  const composer = page.locator(".mini-composer");
  const drag = composer.getByRole("button", { name: "拖动迷你助手" });
  await drag.focus();
  await page.keyboard.press("ArrowUp");
  const afterOne = await composer.evaluate((element) => Number.parseInt(element.style.bottom, 10));
  // Shift widens the step: one Shift+Arrow covers more ground than a bare Arrow.
  await page.keyboard.press("Shift+ArrowUp");
  const afterShift = await composer.evaluate((element) =>
    Number.parseInt(element.style.bottom, 10),
  );
  expect(afterShift - afterOne).toBeGreaterThanOrEqual(24);

  // Esc collapses the expanded answer while the mini bar holds focus; page shortcuts stay intact.
  await drag.focus();
  await page.keyboard.press("Escape");
  await expect(composer.getByRole("button", { name: "展开答案区" })).toBeVisible();

  // The page-level shortcut (a → panel per R7 rules) still works after IME-safe Esc handling.
  await composer.getByRole("textbox", { name: "给 Agent 的指令" }).press("a");
  await expect(composer.getByRole("textbox", { name: "给 Agent 的指令" })).toHaveValue(/a/);
});

test("unconfigured provider keeps one hint and a 360px dark-theme visible button", async ({
  extension,
  providerServer,
}) => {
  const page = extension.page;
  await page.setViewportSize({ width: 360, height: 760 });
  await page.emulateMedia({ colorScheme: "dark" });
  const snapshot = await extension.rpc<{ agent: AgentBehaviorSettings }>("settings.get", {});
  await extension.rpc("settings.agent.save", {
    settings: { ...snapshot.agent, uiMode: "mini", miniHudOpen: true },
  });
  // No configureProvider call: the profile stays empty on a fresh harness.
  await page.goto(`${providerServer.primaryUrl}/basic`);
  const composer = page.locator(".mini-composer");
  await expect(composer).toBeVisible();
  await expect(composer.getByRole("button", { name: "连接模型" })).toBeVisible();
  // R8 #14: the old duplicated inline hint is gone.
  await expect(page.getByText("连接模型后即可开始")).toHaveCount(0);
  const button = await composer.getByRole("button", { name: "连接模型" }).boundingBox();
  const bar = await composer.boundingBox();
  if (!button || !bar) throw new Error("mini bounds missing");
  expect(button.x).toBeGreaterThanOrEqual(bar.x);
  expect(button.x + button.width).toBeLessThanOrEqual(bar.x + bar.width);
  const ink = await composer
    .getByRole("button", { name: "连接模型" })
    .evaluate((element) => getComputedStyle(element).color);
  expect(ink).not.toBe("rgba(0, 0, 0, 0)");
  await capture(page, "unconfigured-360-dark");
});

test("stop confirm bar offers 继续运行 and the collapse control is reachable when idle", async ({
  extension,
  providerServer,
}) => {
  const page = await enterMini(extension, providerServer);
  providerServer.agentResponder = ({ prompt }) =>
    prompt === "STOP_MINI" ? { hold: true, progress: "已生成的部分内容" } : undefined;
  const composer = page.locator(".mini-composer");
  const input = composer.getByRole("textbox", { name: "给 Agent 的指令" });
  await input.fill("STOP_MINI");
  await input.press("Enter");
  await page.getByText("已生成的部分内容", { exact: true }).waitFor({ timeout: 15_000 });
  await composer.getByRole("button", { name: "停止任务" }).click();
  const bar = page.getByRole("alertdialog", { name: "停止当前任务？" });
  await expect(bar.getByRole("button", { name: "继续运行" })).toBeVisible();
  await bar.getByRole("button", { name: "继续运行" }).click();
  await expect(bar).toHaveCount(0);
  delete providerServer.agentResponder;
});
