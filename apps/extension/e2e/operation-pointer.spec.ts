import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { type ExtensionHarness, expect, test } from "./fixtures/extension";
import { reserveRegionAcceptanceRunner } from "./fixtures/region-runner";

test.beforeEach(async ({ extension, providerServer }) => {
  const check = await reserveRegionAcceptanceRunner(extension, "playwright-operation-pointer-e2e");
  await check();
  await extension.configureProvider(providerServer.primaryUrl);
  providerServer.agentResponder = ({ prompt }) =>
    prompt.startsWith("POINTER_")
      ? { hold: true, progress: "Waiting for explicit pointer control" }
      : undefined;
});
test.afterEach(async ({ providerServer }) => {
  delete providerServer.agentResponder;
});
async function startRun(extension: ExtensionHarness, prompt: string) {
  const panel = await extension.openExtensionPage("sidepanel.html");
  const input = panel.locator("textarea[role=combobox]").first();
  await input.fill(prompt);
  await input.press("Enter");
  await expect.poll(() => extension.runStatuses()).toContain("waiting_model");
  return panel;
}

async function sendPageCommandToActive(
  extension: ExtensionHarness,
  command: Record<string, unknown>,
) {
  const pageUrl = extension.page.url();
  const worker = await extension.worker();
  const tabId = await worker.evaluate(
    async ({ url }) => (await chrome.tabs.query({})).find((tab) => tab.url === url)?.id,
    { url: pageUrl },
  );
  if (tabId === undefined) throw new Error(`Missing tab for ${pageUrl}`);
  const identityRes = (await worker.evaluate(
    async ({ targetTabId }) =>
      chrome.tabs.sendMessage(
        targetTabId,
        {
          version: 1,
          id: `request_${crypto.randomUUID()}`,
          method: "document.identity",
          params: {},
        },
        { frameId: 0 },
      ),
    { targetTabId: tabId },
  )) as { ok?: boolean; value?: { documentId?: string } };
  const documentId = identityRes?.value?.documentId;
  if (!documentId) throw new Error(`Missing documentId: ${JSON.stringify(identityRes)}`);
  return worker.evaluate(
    async ({ targetTabId, docId, cmd }) =>
      chrome.tabs.sendMessage(
        targetTabId,
        {
          version: 1,
          id: `request_${crypto.randomUUID()}`,
          method: "page.execute",
          params: { documentId: docId, command: cmd },
        },
        { frameId: 0 },
      ),
    { targetTabId: tabId, docId: documentId, cmd: command },
  );
}

async function stopInChat(panel: ExtensionHarness["page"]) {
  await panel.getByRole("button", { name: "停止任务", exact: true }).click();
  await panel.getByRole("button", { name: "确认停止", exact: true }).click();
}

async function hoverArrow(page: ExtensionHarness["page"]) {
  const icon = page.locator(".wa-agent-operation-pointer__icon");
  const close = page.locator(".wa-agent-operation-pointer__close");
  await expect(async () => {
    const rect = await icon.boundingBox();
    if (!rect) throw Error("missing arrow");
    await page.mouse.move(rect.x + 20, rect.y + 22);
    await expect(close).toBeVisible({ timeout: 600 });
  }).toPass({ timeout: 5000 });
  return close;
}

test("stays hidden during chat-only turns, reveals on page action, and stops only from chat", async ({
  extension,
  providerServer,
}) => {
  const page = extension.page;
  const panel = await startRun(extension, "POINTER_MAIN");
  const pointer = page.locator("#webassist-agent-pointer");
  // Pure chat/streaming must not show the cursor or viewport glow.
  await expect(pointer).toHaveCount(0);
  // Once a real page action occurs, the pointer and glow appear cleanly.
  await sendPageCommandToActive(extension, {
    type: "pointerCue",
    x: 260,
    y: 260,
    action: "点击",
    effect: "click",
  });
  await expect(pointer).toHaveClass(/is-visible/);
  await expect(pointer).toHaveClass(/is-engaged/);
  await expect(
    pointer.locator(
      ".wa-agent-operation-pointer__status, .wa-agent-operation-pointer__pause, .wa-agent-operation-pointer__undo",
    ),
  ).toHaveCount(0);
  await expect(pointer.locator("button")).toHaveCount(1);
  await expect(pointer.locator("button")).toBeHidden();
  if (process.env.POINTER_SCREENSHOT_DIR)
    await page.screenshot({ path: `${process.env.POINTER_SCREENSHOT_DIR}/1-passive-working.png` });
  const close = await hoverArrow(page);
  if (process.env.POINTER_SCREENSHOT_DIR)
    await page.screenshot({ path: `${process.env.POINTER_SCREENSHOT_DIR}/close.png` });
  await close.evaluate((el: HTMLButtonElement) => el.click());
  await expect(close).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(close).toBeHidden();
  await hoverArrow(page);
  await page.mouse.move(2, 2);
  await expect(close).toBeHidden();
  expect(providerServer.streamCloses.get("POINTER_MAIN") ?? 0).toBe(0);
  await stopInChat(panel);
  await expect.poll(() => extension.runStatuses()).toContain("aborted");
  await expect.poll(() => providerServer.streamCloses.get("POINTER_MAIN")).toBe(1);
});

test("hiding the pointer persists without cancelling the active conversation or clicking through", async ({
  extension,
  providerServer,
}) => {
  const page = extension.page;
  const panel = await startRun(extension, "POINTER_HIDE");
  const pointer = page.locator("#webassist-agent-pointer");
  const initial = await extension.rpc<{ capabilities: Record<string, unknown> }>(
    "settings.get",
    {},
  );
  expect(initial.capabilities.agentOperationPointerEnabled).toBe(true);
  await sendPageCommandToActive(extension, {
    type: "pointerCue",
    x: 320,
    y: 300,
    action: "点击",
    effect: "click",
  });
  await expect(pointer).toHaveClass(/is-visible/);
  const icon = await pointer.locator(".wa-agent-operation-pointer__icon").boundingBox();
  if (!icon) throw Error("missing arrow");
  // A host control directly under both the glyph and its close button.
  await page.evaluate(({ x, y }) => {
    const target = document.createElement("button");
    target.id = "under-pointer";
    target.style.cssText = `position:fixed;left:${x}px;top:${y - 12}px;width:80px;height:80px;z-index:100`;
    target.textContent = "0";
    target.onclick = () => {
      target.textContent = String(Number(target.textContent) + 1);
    };
    document.body.append(target);
  }, icon);
  const close = await hoverArrow(page);
  await page.mouse.click(icon.x + 20, icon.y + 22);
  await expect(page.locator("#under-pointer")).toHaveText("1");
  await close.hover();
  if (process.env.POINTER_SCREENSHOT_DIR)
    await page.screenshot({ path: `${process.env.POINTER_SCREENSHOT_DIR}/hover.png` });
  await close.click();
  await expect
    .poll(
      async () =>
        (await extension.rpc<typeof initial>("settings.get", {})).capabilities
          .agentOperationPointerEnabled,
    )
    .toBe(false);
  await expect(pointer).toHaveCount(0);
  await expect(page.locator("#under-pointer")).toHaveText("1");
  expect(providerServer.streamCloses.get("POINTER_HIDE") ?? 0).toBe(0);
  expect(await extension.runStatuses()).not.toContain("aborted");
  if (process.env.POINTER_SCREENSHOT_DIR)
    await page.screenshot({ path: `${process.env.POINTER_SCREENSHOT_DIR}/hidden.png` });
  await extension.rpc("settings.capabilities.save", {
    settings: { ...initial.capabilities, agentOperationPointerEnabled: true },
  });
  // Re-enabling stays quiet until another real page action occurs.
  await expect(pointer).toHaveCount(0);
  await sendPageCommandToActive(extension, {
    type: "pointerCue",
    x: 320,
    y: 300,
    action: "点击",
    effect: "click",
  });
  await expect(pointer).toHaveClass(/is-visible/);
  await stopInChat(panel);
  await expect.poll(() => providerServer.streamCloses.get("POINTER_HIDE")).toBe(1);
});

test("loads the fixed 128px brand locally and uses it for all installed icons without Server", async ({
  extension,
}) => {
  const failures: string[] = [];
  extension.page.on("request", (request) => {
    const url = request.url();
    if (/^https?:/u.test(url) && !url.startsWith(extension.page.url().replace(/\/basic$/u, "")))
      failures.push(url);
  });
  const welcome = await extension.context.newPage();
  await welcome.goto(`chrome-extension://${extension.id}/welcome.html`);
  const logo = welcome.locator('img[src*="icons/duoflow-logo.png"]').first();
  await expect(logo).toBeVisible();
  expect(
    await logo.evaluate(async (image: HTMLImageElement) => {
      await image.decode();
      return {
        width: image.naturalWidth,
        height: image.naturalHeight,
        local: image.src.startsWith("chrome-extension://"),
      };
    }),
  ).toEqual({ width: 128, height: 128, local: true });
  await welcome.close();
  const options = await extension.openExtensionPage("options.html");
  try {
    const image = options.locator('img[src*="icons/duoflow-logo.png"]').first();
    await expect(image).toBeVisible();
    expect(
      await image.evaluate(async (image: HTMLImageElement) => {
        await image.decode();
        return image.naturalWidth;
      }),
    ).toBe(128);
  } finally {
    await options.close();
  }
  for (const size of [16, 32, 48, 128]) {
    const bytes = await readFile(join(".output/chrome-mv3/icons", `icon-${size}.png`));
    expect(bytes.readUInt32BE(16)).toBe(size);
    expect(bytes.readUInt32BE(20)).toBe(size);
    if (size === 128)
      expect(createHash("sha256").update(bytes).digest("hex")).toBe(
        "e27db103b7a4119205c2d40e685b5b7d84538eeaa391a2f0b339939e6b186860",
      );
  }
  expect(failures).toEqual([]);
});

test("keeps close reachable after resize, shows per-action badges and observes run_js", async ({
  extension,
}) => {
  test.setTimeout(90_000);
  const page = extension.page;
  await page.setViewportSize({ width: 900, height: 640 });
  const shotDir = process.env.POINTER_SCREENSHOT_DIR;
  const panel = await startRun(extension, "POINTER_EDGE");

  const pageUrl = page.url();
  const worker = await extension.worker();
  const tabId = await worker.evaluate(
    async ({ url }) => (await chrome.tabs.query({})).find((tab) => tab.url === url)?.id,
    { url: pageUrl },
  );
  if (tabId === undefined) throw new Error(`Missing tab for ${pageUrl}`);

  const identityRes = (await worker.evaluate(
    async ({ targetTabId }) =>
      chrome.tabs.sendMessage(
        targetTabId,
        {
          version: 1,
          id: `request_${crypto.randomUUID()}`,
          method: "document.identity",
          params: {},
        },
        { frameId: 0 },
      ),
    { targetTabId: tabId },
  )) as { ok?: boolean; value?: { documentId?: string } };
  const documentId = identityRes?.value?.documentId;
  if (!documentId) throw new Error(`Missing documentId: ${JSON.stringify(identityRes)}`);

  const sendPageCommand = async (command: Record<string, unknown>) =>
    worker.evaluate(
      async ({ targetTabId, docId, cmd }) =>
        chrome.tabs.sendMessage(
          targetTabId,
          {
            version: 1,
            id: `request_${crypto.randomUUID()}`,
            method: "page.execute",
            params: { documentId: docId, command: cmd },
          },
          { frameId: 0 },
        ),
      { targetTabId: tabId, docId: documentId, cmd: command },
    );

  const pointer = page.locator("#webassist-agent-pointer");
  const button = page.getByRole("button", { name: "Primary action" });
  const btnBox = await button.boundingBox();
  if (!btnBox) throw new Error("Missing Primary action button");

  await sendPageCommand({ type: "pointerCue", x: 872, y: 570, action: "移动", effect: "hover" });
  await page.setViewportSize({ width: 840, height: 550 });
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
  await sendPageCommand({ type: "pointerCue", x: 804, y: 388, action: "移动", effect: "hover" });
  const close = await hoverArrow(page);
  if (shotDir) await page.screenshot({ path: shotDir + "/edge-dark.png" });
  const anchor = await close.boundingBox();
  if (!anchor) throw Error("missing close");
  expect(anchor.width).toBeGreaterThanOrEqual(24);
  expect(anchor.x + anchor.width).toBeLessThanOrEqual(840);
  await sendPageCommand({ type: "pointerCue", x: 300, y: 280, action: "移动", effect: "hover" });
  await expect(close).toBeVisible();
  expect(await close.boundingBox()).toEqual(anchor);
  await page.mouse.move(1, 1);
  await expect(close).toBeHidden();
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "no-preference" });
  await page.setViewportSize({ width: 900, height: 640 });

  // 1a. Left-click cue on Primary action button.
  await sendPageCommand({
    type: "pointerCue",
    x: btnBox.x + btnBox.width / 2,
    y: btnBox.y + btnBox.height / 2,
    action: "点击",
    effect: "click",
    pulse: true,
  });
  await expect(pointer).toHaveAttribute("data-mode", "interactive");
  await expect(pointer).toHaveAttribute("data-effect", "click");
  if (shotDir) {
    await page.waitForTimeout(340);
    await page.screenshot({ path: `${shotDir}/2-left-click.png` });
  }

  // 1b. Right-click cue on Primary action button.
  await sendPageCommand({
    type: "pointerCue",
    x: btnBox.x + btnBox.width / 2,
    y: btnBox.y + btnBox.height / 2,
    action: "右键点击",
    effect: "right-click",
    pulse: true,
  });
  await expect(pointer).toHaveAttribute("data-mode", "interactive");
  await expect(pointer).toHaveAttribute("data-effect", "right-click");
  const badge = pointer.locator(".wa-agent-operation-pointer__badge");
  await expect(badge).toHaveClass(/is-shown/);
  await expect(badge).toHaveAttribute("data-kind", "right-click");
  await expect(badge).toContainText("右键");
  const closeRadius = await pointer
    .locator(".wa-agent-operation-pointer__close")
    .evaluate((el) => getComputedStyle(el).borderRadius);
  expect(Number.parseFloat(closeRadius)).toBeGreaterThanOrEqual(10);
  if (shotDir) {
    await page.waitForTimeout(120);
    await page.screenshot({ path: `${shotDir}/3-right-click.png` });
  }

  // 2. Scroll command moves cursor onto viewport and displays directional scroll badge.
  await sendPageCommand({
    type: "scroll",
    direction: "down",
  });
  await expect(badge).toHaveClass(/is-shown/);
  await expect(badge).toHaveAttribute("data-kind", "scroll");
  await expect(badge).toContainText("↓");
  if (shotDir) {
    await page.waitForTimeout(260);
    await page.screenshot({ path: `${shotDir}/4-scroll.png` });
  }

  // 3. Keycap cue renders tactile keycap badge.
  await sendPageCommand({
    type: "pointerCue",
    action: "⌨ Ctrl+K",
    effect: "key",
    detail: "Ctrl+K",
    pulse: true,
  });
  await expect(badge).toHaveAttribute("data-kind", "key");
  await expect(badge).toHaveText("Ctrl+K");
  if (shotDir) {
    await page.waitForTimeout(120);
    await page.screenshot({ path: `${shotDir}/5-keycap.png` });
  }

  // 4. run_js observer window: catches synthetic el.click() and shows JS badge on target.
  await sendPageCommand({
    type: "pointerCue",
    action: "脚本操作页面元素",
    effect: "script",
    scriptPhase: "start",
  });
  await page.evaluate(() => {
    document.querySelector<HTMLButtonElement>("button")?.click();
  });
  await expect(pointer).toHaveAttribute("data-effect", "script");
  await expect(badge).toHaveAttribute("data-kind", "script");
  await expect(badge).toContainText("JS");
  if (shotDir) {
    await page.waitForTimeout(220);
    await page.screenshot({ path: `${shotDir}/6-run-js-click.png` });
  }
  await sendPageCommand({
    type: "pointerCue",
    action: "脚本操作页面元素",
    effect: "script",
    scriptPhase: "end",
  });

  // 5. Pure-read run_js (no DOM click/scroll/mutation): triggers VISIBLE scan sweep beam.
  await sendPageCommand({
    type: "pointerCue",
    action: "扫描页面数据",
    effect: "script",
    scriptPhase: "start",
  });
  await sendPageCommand({
    type: "pointerCue",
    action: "扫描页面数据",
    effect: "script",
    scriptPhase: "end",
  });
  await expect(pointer).toHaveClass(/is-scanning/);
  // Sample mid-animation to verify the scan beam is genuinely visible and sweeping through viewport.
  await page.waitForTimeout(260);
  const scanSample = await pointer.locator(".wa-agent-operation-pointer__scan").evaluate((el) => {
    const style = getComputedStyle(el);
    const rect = el.getBoundingClientRect();
    return { opacity: Number.parseFloat(style.opacity), top: rect.top, bottom: rect.bottom };
  });
  expect(scanSample.opacity).toBeGreaterThan(0.2);
  expect(scanSample.bottom).toBeGreaterThan(20);
  expect(scanSample.top).toBeLessThan(640);
  if (shotDir) {
    await page.screenshot({ path: `${shotDir}/7-run-js-scan.png` });
  }
  await stopInChat(panel);
});

test("toggles Agent operation pointer visibility and demo pace from Side Panel quick settings (General -> Display)", async ({
  extension,
}) => {
  const page = extension.page;
  const pointer = page.locator("#webassist-agent-pointer");
  const shotDir = process.env.POINTER_SCREENSHOT_DIR;
  const panel = await extension.openExtensionPage("sidepanel.html");
  try {
    await panel.setViewportSize({ width: 360, height: 820 });
    await panel.getByRole("button", { name: "更多对话操作" }).click();
    await panel.getByRole("menuitem", { name: "设置", exact: true }).click();
    await expect(panel.getByRole("heading", { name: "快捷配置" })).toBeVisible();
    await panel.getByRole("button", { name: "通用", exact: true }).click();

    const pointerSwitch = panel.getByRole("switch", { name: "显示 Agent 操作指针" });
    const paceSelect = panel.getByRole("combobox", { name: "操作演示节奏" });
    await expect(pointerSwitch).toBeVisible();
    await expect(pointerSwitch).toBeChecked();
    await expect(paceSelect).toBeVisible();
    await expect(paceSelect).toBeEnabled();

    // Verify zero horizontal overflow in light and dark narrow Side Panel themes
    for (const colorScheme of ["light", "dark"] as const) {
      await panel.emulateMedia({ colorScheme });
      const fits = await panel.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
      expect(fits).toBe(true);
      if (shotDir) {
        await panel.screenshot({ path: `${shotDir}/sidepanel-quick-pointer-${colorScheme}.png` });
      }
    }
    await panel.emulateMedia({ colorScheme: "light" });

    // Show pointer on active page, then hide it live from Side Panel Quick Settings -> General
    await page.bringToFront();
    await sendPageCommandToActive(extension, {
      type: "pointerCue",
      x: 280,
      y: 260,
      action: "点击",
      effect: "click",
    });
    await expect(pointer).toHaveClass(/is-visible/);

    await panel.bringToFront();
    await pointerSwitch.click();
    await expect(pointerSwitch).not.toBeChecked();
    await expect(paceSelect).toBeDisabled();
    await expect(pointer).toHaveCount(0);

    // Stays synced with Safety tab
    await panel.getByRole("button", { name: "安全", exact: true }).click();
    await expect(panel.getByRole("switch", { name: "显示 Agent 操作指针" })).not.toBeChecked();

    // Re-enable from General tab and switch pace to demo
    await panel.getByRole("button", { name: "通用", exact: true }).click();
    await pointerSwitch.click();
    await expect(pointerSwitch).toBeChecked();
    await expect(paceSelect).toBeEnabled();
    await paceSelect.click();
    await panel.getByRole("option", { name: "慢速演示" }).click();
    await expect
      .poll(async () => {
        const snap = await extension.rpc<{
          capabilities: {
            agentOperationPointerEnabled: boolean;
            agentOperationPointerPace: string;
          };
        }>("settings.get", {});
        return snap.capabilities;
      })
      .toMatchObject({
        agentOperationPointerEnabled: true,
        agentOperationPointerPace: "demo",
      });

    // Next real page action shows the pointer again
    await page.bringToFront();
    await sendPageCommandToActive(extension, {
      type: "pointerCue",
      x: 320,
      y: 300,
      action: "点击",
      effect: "click",
    });
    await expect(pointer).toHaveClass(/is-visible/);
  } finally {
    await panel.close();
  }
});
