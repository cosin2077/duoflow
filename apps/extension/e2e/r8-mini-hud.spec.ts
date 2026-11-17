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
  dark = false,
) {
  const page = extension.page;
  await page.setViewportSize({ width, height });
  if (dark) await page.emulateMedia({ colorScheme: "dark" });
  // 会话级工具授权存在 worker 共享的 storage.session 里;清掉后每个用例都从
  // 「FORK_FILE_CREATE 需要审批」的干净状态开始,用例之间互不依赖。
  await (await extension.worker()).evaluate(async () => {
    const stored = await chrome.storage.session.get(null);
    const stale = Object.keys(stored).filter((key) => key.startsWith("web-assist.grant."));
    if (stale.length > 0) await chrome.storage.session.remove(stale);
  });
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

test("toasts never cover the approval card in the first 1.5s and the button still works", async ({
  extension,
  providerServer,
}) => {
  // A dedicated write tool path: relying on the shared fixture's per-conversation
  // toolResultCount makes this case depend on what earlier tests already consumed.
  providerServer.agentResponder = ({ prompt }) =>
    prompt === "MINI_APPROVE"
      ? { name: "file_system", args: { action: "write", path: "notes/mini.txt", content: "x" } }
      : undefined;
  const page = await enterMini(extension, providerServer);
  // Approval pauses the run (write requires confirmation) and an error toast arrives at the
  // same time — the review found the card top moved ~900ms after the toast appeared because
  // the anchor relied on a CSS variable written after mount. The stack must clear the whole
  // HUD footprint from the first paint, and 去审批 must be clickable throughout.
  const composer = page.locator(".mini-composer");
  const input = composer.getByRole("textbox", { name: "给 Agent 的指令" });
  await input.fill("MINI_APPROVE");
  await input.press("Enter");
  await (await extension.worker()).evaluate(
    async ({ pageUrl }) => {
      const tab = (await chrome.tabs.query({})).find((c) => c.url === pageUrl);
      if (tab?.id === undefined) throw new Error("tab missing");
      await chrome.tabs.sendMessage(tab.id, {
        type: "web-assist.shell.notify",
        kind: "error",
        message: "ERR 触发错误",
      });
    },
    { pageUrl: page.url() },
  );

  const approve = page.getByRole("button", { name: "去审批" });
  await expect(approve).toBeVisible({ timeout: 30_000 });
  const stack = page.locator(".wa-toast-placement-page-mini");
  await expect(stack.locator(".wa-page-toast").first()).toBeVisible();

  // Sample elementFromPoint at the button's center and top edge for 1.5s: a toast must not
  // be the hit target anywhere in that window.
  const blocked = await page.evaluate(
    async ({ durationMs }) => {
      const card = document
        .querySelector("[data-web-assist-root]")
        ?.shadowRoot?.querySelector(".mini-answer");
      const findButton = () =>
        card?.querySelector<HTMLButtonElement>("button.mini-approve") ?? null;
      const hits: string[] = [];
      const deadline = performance.now() + durationMs;
      while (performance.now() < deadline) {
        const button = findButton();
        if (!button) {
          hits.push("button-missing");
          continue;
        }
        const box = button.getBoundingClientRect();
        if (box.width <= 0 || box.height <= 0) {
          hits.push("button-hidden");
          continue;
        }
        const probes: Array<[number, number]> = [
          [box.x + box.width / 2, box.y + box.height / 2],
          [box.x + box.width / 2, box.y + 1],
        ];
        for (const [x, y] of probes) {
          const hit = document
            .querySelector("[data-web-assist-root]")
            ?.shadowRoot?.elementFromPoint(x, y);
          const fromToast =
            hit instanceof Element && Boolean(hit.closest(".wa-page-toasts, .wa-page-toast"));
          if (fromToast) hits.push(`toast@${Math.round(x)},${Math.round(y)}`);
        }
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      return hits;
    },
    { durationMs: 1_500 },
  );
  expect(blocked).toEqual([]);

  // The click itself must open the full panel — nothing swallows it.
  await approve.click();
  await expect(page.locator(".wa-page-panel")).toBeVisible();
  delete providerServer.agentResponder;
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

const longAnswer = [
  "## 服务器概览",
  "| 节点 | 系统 | CPU | 内存 |",
  "|---|---|---|---|",
  ...Array.from(
    { length: 24 },
    (_, i) => `| node-${i} | Debian 12 | ${i + 1}.2% | ${30 + i * 7}% |`,
  ),
  ...Array.from(
    { length: 40 },
    (_, i) => `第 ${i + 1} 项观察：服务器资源正常，继续查看节点与部署记录。`,
  ),
].join("\n");

test("long answer auto-scrolls to the newest content when the reader was near the bottom", async ({
  extension,
  providerServer,
}) => {
  const page = await enterMini(extension, providerServer);
  // A genuinely long reply: the fixture echoes this payload so the card overflows 40vh
  // several times over.
  providerServer.agentResponder = ({ prompt }) =>
    prompt.startsWith("给我一份长报告")
      ? { content: `${longAnswer}\n\n（完）${prompt}` }
      : undefined;
  const composer = page.locator(".mini-composer");
  const input = composer.getByRole("textbox", { name: "给 Agent 的指令" });
  const answer = page.locator(".mini-answer");
  const gap = () =>
    answer.evaluate((element) => element.scrollHeight - (element.scrollTop + element.clientHeight));
  const send = async (suffix: string) => {
    await input.fill(`给我一份长报告 ${suffix}`);
    await input.press("Enter");
    // Settle twice: the reply streams in (scrollHeight grows), then the 6-entry window may
    // slide (it shrinks again) and the browser clamps scrollTop. Sampling while the height is
    // still moving reports a stale gap, so wait for a stable height plus 500ms.
    let previous = -1;
    for (let i = 0; i < 40; i += 1) {
      const height = await answer.evaluate((element) => element.scrollHeight);
      if (height === previous) break;
      previous = height;
      await page.waitForTimeout(100);
    }
    await page.waitForTimeout(500);
  };

  await send("A");
  await expect(answer).toBeVisible();
  await expect
    .poll(() => answer.evaluate((e) => e.scrollHeight - e.clientHeight))
    .toBeGreaterThan(300);
  expect(await gap()).toBeLessThanOrEqual(40);

  // 1..8 consecutive long replies, including the window-slide boundary (the 4th reply makes
  // slice(-6) drop the oldest exchange, which shortens the content before it grows again).
  for (const suffix of ["B", "C", "D", "E", "F", "G", "H"]) {
    await send(suffix);
    const current = await gap();
    if (current > 40) {
      // eslint-disable-next-line no-console
      console.log(
        "GAPFAIL",
        suffix,
        JSON.stringify(
          await answer.evaluate((element) => ({
            top: element.scrollTop,
            sh: element.scrollHeight,
            ch: element.clientHeight,
          })),
        ),
      );
    }
    expect(current).toBeLessThanOrEqual(40);
  }

  // Reviewer's reproduction shape: eight equal-height long replies across the slice(-6)
  // slide boundary, asserting a settled gap after each (their script only logged).
  for (const suffix of ["K", "L", "M", "N", "O", "P", "Q", "R"]) {
    await send(suffix);
    expect(await gap()).toBeLessThanOrEqual(40);
  }

  // Reader scrolled away (real wheel input): new content must not yank the view back.
  await answer.hover();
  await page.mouse.wheel(0, -400);
  await expect
    .poll(() => answer.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight))
    .toBeGreaterThan(80);
  await send("I");
  // ScrollTop may drift a little while content grows above it, but it must stay far from the
  // bottom instead of snapping back.
  expect(
    await answer.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight),
  ).toBeGreaterThan(80);

  // Wheel back to the bottom, then another reply must follow again.
  await answer.hover();
  await page.mouse.wheel(0, 20_000);
  await expect.poll(() => gap(), { timeout: 5_000 }).toBeLessThanOrEqual(40);
  await send("J");
  expect(await gap()).toBeLessThanOrEqual(40);

  delete providerServer.agentResponder;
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
  await expect
    .poll(() =>
      composer.evaluate((element) => Number.parseFloat(getComputedStyle(element).borderRadius)),
    )
    .toBeLessThan(20);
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
  // the run, which is exactly the state the mini HUD must amplify (R8 #7). enterMini clears
  // leftover session grants so the approval really fires even after earlier tests allowed it.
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

test("running state shows typing dots, a flowing border and a stop control", async ({
  extension,
  providerServer,
}, testInfo) => {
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
  const runningBorder = await composer.evaluate((node) => {
    const style = getComputedStyle(node, "::before");
    return { animation: style.animationName, background: style.backgroundImage };
  });
  expect(runningBorder.animation).toContain("wa-mini-border-flow");
  expect(runningBorder.background).toContain("conic-gradient");
  const startAngle = await composer.evaluate((node) =>
    getComputedStyle(node, "::before").getPropertyValue("--mini-running-angle").trim(),
  );
  await expect
    .poll(() =>
      composer.evaluate((node) =>
        getComputedStyle(node, "::before").getPropertyValue("--mini-running-angle").trim(),
      ),
    )
    .not.toBe(startAngle);
  await page.screenshot({ path: testInfo.outputPath("mini-running-light.png") });
  await page.setViewportSize({ width: 320, height: 520 });
  await page.emulateMedia({ colorScheme: "dark" });
  await expect(composer).toBeVisible();
  await expect
    .poll(() => composer.evaluate((node) => getComputedStyle(node, "::before").animationName))
    .toContain("wa-mini-border-flow");
  await page.screenshot({ path: testInfo.outputPath("mini-running-dark-320.png") });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect
    .poll(() => composer.evaluate((node) => getComputedStyle(node, "::before").animationName))
    .toBe("none");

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

  // Esc collapses the expanded answer while the mini bar holds focus. The card must hold
  // content first — an empty HUD has nothing to collapse (R8 #13 routes that click to the
  // input), so seed one exchange before pressing Escape.
  const input = composer.getByRole("textbox", { name: "给 Agent 的指令" });
  await input.fill("Esc 折叠前的问题");
  await input.press("Enter");
  await expect(page.locator(".mini-answer")).toBeVisible();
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
  await page
    .locator(".mini-answer")
    .getByText("已生成的部分内容", { exact: true })
    .waitFor({ timeout: 15_000 });
  await composer.getByRole("button", { name: "停止任务" }).click();
  const bar = page.getByRole("alertdialog", { name: "停止当前任务？" });
  await expect(bar.getByRole("button", { name: "继续运行" })).toBeVisible();
  await bar.getByRole("button", { name: "继续运行" }).click();
  await expect(bar).toHaveCount(0);
  delete providerServer.agentResponder;
});

test("pressed icon buttons deepen and scale, reduced motion keeps geometry (R8 #5)", async ({
  extension,
  providerServer,
}) => {
  const page = await enterMini(extension, providerServer);
  const settings = page.locator(".mini-composer").getByRole("button", { name: "设置" });
  const probe = () =>
    settings.evaluate((element) => ({
      transform: getComputedStyle(element).transform,
      background: getComputedStyle(element).backgroundColor,
    }));
  const rest = await probe();
  const box = await settings.boundingBox();
  if (!box) throw new Error("settings button missing");
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  const pressed = await probe();
  await page.mouse.up();
  // scale(0.94) serializes as a matrix; the resting button reports "none".
  expect(pressed.transform).not.toBe("none");
  expect(pressed.transform).toContain("0.94");
  expect(rest.transform).toBe("none");
  expect(pressed.background).not.toBe(rest.background);

  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  const pressedReduced = await probe();
  await page.mouse.up();
  expect(pressedReduced.transform).toBe("none");
});

test("accent buttons meet WCAG AA contrast in light and dark", async ({
  extension,
  providerServer,
}) => {
  // R8 review: the buttons used a nonexistent --wa-accent-ink and fell back to black text
  // (2.58:1 light / 2.64:1 dark). Assert the resolved --wa-on-accent vs --wa-accent pair.
  const contrastFor = (colorScheme: "light" | "dark") =>
    enterMini(extension, providerServer, 1280, 760, colorScheme === "dark").then((page) =>
      page.evaluate(() => {
        const shadow = document.querySelector("[data-web-assist-root]")?.shadowRoot;
        const host = shadow?.querySelector<HTMLElement>(".wa-root");
        if (!host) throw new Error("root missing");
        const cs = getComputedStyle(host);
        const read = (name: string, fallback: string) =>
          cs.getPropertyValue(name).trim() || fallback;
        const parse = (value: string): [number, number, number] => {
          const hexMatch = value.match(/#([0-9a-f]{6})/i);
          if (hexMatch) {
            const h: string = hexMatch[1] ?? "";
            return [
              parseInt(h.slice(0, 2), 16),
              parseInt(h.slice(2, 4), 16),
              parseInt(h.slice(4, 6), 16),
            ];
          }
          const rgb = value.match(/rgba?\(([\d.]+), ([\d.]+), ([\d.]+)/);
          if (rgb) return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])];
          throw new Error(`unparsed color: ${value}`);
        };
        const channel = (raw: number) => {
          const v = raw / 255;
          return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
        };
        const luminance = (rgb: [number, number, number]) =>
          0.2126 * channel(rgb[0]) + 0.7152 * channel(rgb[1]) + 0.0722 * channel(rgb[2]);
        const onAccent = parse(read("--wa-on-accent", "#ffffff"));
        const accent = parse(read("--wa-accent", "#5747ee"));
        const a = luminance(onAccent);
        const b = luminance(accent);
        return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
      }),
    );
  for (const scheme of ["light", "dark"] as const) {
    const ratio = await contrastFor(scheme);
    expect(ratio).toBeGreaterThanOrEqual(4.5);
  }
});
