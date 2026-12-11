import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { PRODUCT_NAME } from "@duoflow/brand";
import { expect, test } from "./fixtures/extension";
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
async function selectText(page: import("@playwright/test").Page) {
  const target = page.locator("h1"),
    bounds = await target.boundingBox();
  if (!bounds) throw Error("fixture heading missing");
  await page.mouse.move(bounds.x + 3, bounds.y + bounds.height / 2);
  await page.mouse.down();
  await page.mouse.move(bounds.x + bounds.width - 3, bounds.y + bounds.height / 2, { steps: 8 });
  await page.mouse.up();
}

test("syncs Main streaming and terminal status, while only a trusted explicit pause stops the run", async ({
  extension,
  providerServer,
}) => {
  const pointer = extension.page.locator("#webassist-agent-pointer");
  await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
  await extension.page.getByRole("combobox", { name: "给 Agent 的指令" }).fill("POINTER_MAIN");
  await extension.page.getByRole("button", { name: "发送指令" }).click();
  await expect(pointer).toHaveAttribute("data-agent-phase", "streaming");
  const runId = await pointer.getAttribute("data-run-id");
  expect(runId).toBeTruthy();
  await extension.page.getByRole("button", { name: "Primary action" }).click();
  await extension.page.getByRole("textbox", { name: "E2E input" }).fill("ordinary user input");
  await pointer
    .getByRole("button", { name: "暂停 Agent 并由我接管" })
    .evaluate((element: HTMLButtonElement) => element.click());
  await expect(pointer).toHaveAttribute("data-agent-phase", "streaming");
  expect(await extension.runStatuses()).not.toContain("aborted");
  expect(providerServer.streamCloses.get("POINTER_MAIN") ?? 0).toBe(0);
  await pointer.getByRole("button", { name: "暂停 Agent 并由我接管" }).click();
  await expect.poll(() => extension.runStatuses()).toContain("aborted");
  await expect(pointer).toHaveAttribute("data-agent-phase", "aborted");
  await expect(pointer).toHaveAttribute("data-run-id", runId ?? "");
  await expect.poll(() => providerServer.streamCloses.get("POINTER_MAIN")).toBe(1);
  expect(providerServer.requests.get("POINTER_MAIN")).toBe(1);
});

test("follows a Main conversation switch while another run remains active", async ({
  extension,
  providerServer,
}) => {
  const pointer = extension.page.locator("#webassist-agent-pointer");
  await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
  await extension.page.getByRole("combobox", { name: "给 Agent 的指令" }).fill("POINTER_FIRST");
  await extension.page.getByRole("button", { name: "发送指令" }).click();
  await expect(pointer).toHaveAttribute("data-agent-phase", "streaming");
  const first = await pointer.getAttribute("data-run-id");
  await extension.page.getByRole("button", { name: "新建会话" }).click();
  await expect(pointer).toHaveAttribute("data-agent-phase", "idle");
  expect(await pointer.getAttribute("data-run-id")).not.toBe(first);
  expect(providerServer.streamCloses.get("POINTER_FIRST") ?? 0).toBe(0);
  await extension.page.getByRole("combobox", { name: "给 Agent 的指令" }).fill("POINTER_SECOND");
  await extension.page.getByRole("button", { name: "发送指令" }).click();
  await expect(pointer).toHaveAttribute("data-agent-phase", "streaming");
  const second = await pointer.getAttribute("data-run-id");
  expect(second).not.toBe(first);
  await pointer.getByRole("button", { name: "暂停 Agent 并由我接管" }).click();
  await expect.poll(() => providerServer.streamCloses.get("POINTER_SECOND")).toBe(1);
  expect(providerServer.streamCloses.get("POINTER_FIRST") ?? 0).toBe(0);
  expect(providerServer.requests.get("POINTER_FIRST")).toBe(1);
  expect(providerServer.requests.get("POINTER_SECOND")).toBe(1);
});

test("uses Inline ownership and returns to Main when Inline closes, without stopping the hidden run", async ({
  extension,
  providerServer,
}) => {
  await selectText(extension.page);
  await extension.page.getByRole("button", { name: "问 Agent" }).click();
  const inline = extension.page.getByRole("dialog", { name: "Inline Agent" });
  await inline.getByRole("combobox", { name: "围绕选区提问" }).fill("POINTER_INLINE");
  await inline.getByRole("button", { name: "发送 Inline 问题" }).click();
  const pointer = extension.page.locator("#webassist-agent-pointer");
  await expect(pointer).toHaveAttribute("data-surface", "inline");
  await expect(pointer).toHaveAttribute("data-agent-phase", "streaming");
  const inlineRunId = await pointer.getAttribute("data-run-id");
  expect(inlineRunId).toBeTruthy();
  await inline.getByRole("button", { name: "关闭 Inline Agent" }).click();
  await expect(pointer).toHaveAttribute("data-agent-phase", "idle");
  expect(providerServer.streamCloses.get("POINTER_INLINE") ?? 0).toBe(0);
  expect(await extension.runStatuses()).not.toContain("aborted");
  await extension.page.getByRole("button", { name: "打开已保存 Inline 对话" }).click();
  await expect(pointer).toHaveAttribute("data-run-id", inlineRunId ?? "");
  await expect(pointer).toHaveAttribute("data-surface", "inline");
  await pointer.getByRole("button", { name: "暂停 Agent 并由我接管" }).click();
  await expect.poll(() => extension.runStatuses()).toContain("aborted");
  await expect.poll(() => providerServer.streamCloses.get("POINTER_INLINE")).toBe(1);
});

test("lets a user undo hiding, then persists the preference and restores it when re-enabled", async ({
  extension,
}) => {
  const pointer = extension.page.locator("#webassist-agent-pointer");
  await expect(pointer).not.toHaveClass(/is-visible/);
  await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
  await extension.page.getByRole("combobox", { name: "给 Agent 的指令" }).fill("POINTER_HIDE");
  await extension.page.getByRole("button", { name: "发送指令" }).click();
  await expect(pointer).toHaveClass(/is-visible/);
  await pointer.locator(".wa-agent-operation-pointer__status").hover();
  await pointer.getByRole("button", { name: "隐藏 Agent 操作指针" }).click();
  await expect(pointer.getByRole("button", { name: "撤销隐藏操作指针" })).toBeVisible();
  await pointer.getByRole("button", { name: "撤销隐藏操作指针" }).click();
  await expect(pointer.getByRole("button", { name: "隐藏 Agent 操作指针" })).toBeVisible();
  const initial = await extension.rpc<{ capabilities: Record<string, unknown> }>(
    "settings.get",
    {},
  );
  expect(initial.capabilities.agentOperationPointerEnabled).toBe(true);
  await pointer.locator(".wa-agent-operation-pointer__status").hover();
  await pointer.getByRole("button", { name: "隐藏 Agent 操作指针" }).click();
  await expect
    .poll(
      async () =>
        (await extension.rpc<{ capabilities: Record<string, unknown> }>("settings.get", {}))
          .capabilities.agentOperationPointerEnabled,
    )
    .toBe(false);
  await expect(pointer).toHaveCount(0);
  await extension.rpc("settings.capabilities.save", {
    settings: { ...initial.capabilities, agentOperationPointerEnabled: true },
  });
  await expect(pointer).toHaveCount(1);
  await expect(pointer).toHaveAttribute("data-agent-phase", "streaming");
  await expect(pointer).toHaveClass(/is-visible/);
  await expect(pointer.getByRole("button", { name: "隐藏 Agent 操作指针" })).toBeVisible();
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
  await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
  const logo = extension.page.locator('img[src*="icons/duoflow-logo.png"]').first();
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

test("keeps edge controls visible through resize and accepts a trusted pause", async ({
  extension,
  providerServer,
}) => {
  const pointer = extension.page.locator("#webassist-agent-pointer");
  const status = pointer.locator(".wa-agent-operation-pointer__status");
  for (const [x, y] of [
    [0, 0],
    [1280, 0],
    [0, 900],
    [1280, 900],
  ] as const) {
    await extension.page.evaluate(
      ({ x, y }) => {
        sessionStorage.setItem("wa_agent_operation_pointer_position_v1", JSON.stringify({ x, y }));
      },
      { x, y },
    );
    await extension.page.reload();
    await expect(pointer).not.toHaveClass(/is-visible/);
    const bounds = await pointer.evaluate((root) => {
      const status = root.shadowRoot?.querySelector<HTMLElement>(
        ".wa-agent-operation-pointer__status",
      );
      const rect = status?.getBoundingClientRect();
      if (!rect) return null;
      return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
    });
    if (!bounds) throw Error("pointer controls missing");
    expect(bounds.x).toBeGreaterThanOrEqual(0);
    expect(bounds.y).toBeGreaterThanOrEqual(0);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(1280);
    expect(bounds.y + bounds.height).toBeLessThanOrEqual(900);
  }
  await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
  await extension.page.getByRole("combobox", { name: "给 Agent 的指令" }).fill("POINTER_EDGE");
  await extension.page.getByRole("button", { name: "发送指令" }).click();
  await expect(pointer).toHaveAttribute("data-agent-phase", "streaming");
  await extension.page.setViewportSize({ width: 600, height: 500 });
  await expect
    .poll(async () => {
      const bounds = await status.boundingBox();
      return Boolean(bounds && bounds.x + bounds.width <= 600 && bounds.y + bounds.height <= 500);
    })
    .toBe(true);
  await pointer.getByRole("button", { name: "暂停 Agent 并由我接管" }).click();
  await expect.poll(() => providerServer.streamCloses.get("POINTER_EDGE")).toBe(1);
});

test("renders breathing working glow, hides passive ghost cursor, shows per-action badges, and observes run_js", async ({
  extension,
}) => {
  test.setTimeout(90_000);
  const page = extension.page;
  await page.setViewportSize({ width: 900, height: 640 });
  const shotDir = process.env.POINTER_SCREENSHOT_DIR;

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

  // Trigger a live working state via SidePanel or pointerCue and verify ambient glow + circular pill buttons.
  const pointer = page.locator("#webassist-agent-pointer");
  const button = page.getByRole("button", { name: "Primary action" });
  const btnBox = await button.boundingBox();
  if (!btnBox) throw new Error("Missing Primary action button");

  // 0. Passive working state screenshot (ambient breathing edge glow + enlarged 54px cursor visible + thinking tag + fixed bottom-center dock).
  await page.evaluate(() => {
    const host = document.querySelector<HTMLElement>("#webassist-agent-pointer");
    if (!host) return;
    host.classList.add("is-visible", "is-operating");
    host.dataset.mode = "passive";
    host.dataset.phase = "agent";
    host.dataset.agentPhase = "requesting";
    host.style.setProperty("opacity", "1", "important");
    host.style.setProperty("visibility", "visible", "important");
    const text = host.shadowRoot?.querySelector<HTMLElement>(
      ".wa-agent-operation-pointer__status-text",
    );
    if (text) text.textContent = "Agent · 模型正在思考";
    const pause = host.shadowRoot?.querySelector<HTMLButtonElement>(
      ".wa-agent-operation-pointer__pause",
    );
    if (pause) pause.hidden = false;
    const badgeEl = host.shadowRoot?.querySelector<HTMLElement>(
      ".wa-agent-operation-pointer__badge",
    );
    const cursorEl = host.shadowRoot?.querySelector<HTMLElement>(
      ".wa-agent-operation-pointer__cursor",
    );
    if (badgeEl && cursorEl) {
      const rect = cursorEl.getBoundingClientRect();
      badgeEl.dataset.kind = "thinking";
      badgeEl.innerHTML =
        '<span class="wa-agent-operation-pointer__badge-dot"></span><span>思考中…</span>';
      badgeEl.style.setProperty("left", `${Math.round(rect.left + 44)}px`, "important");
      badgeEl.style.setProperty("top", `${Math.round(rect.top + 42)}px`, "important");
      badgeEl.classList.add("is-shown");
    }
  });
  const passiveIconBox = await pointer
    .locator(".wa-agent-operation-pointer__icon")
    .evaluate((el) => {
      const style = getComputedStyle(el);
      const rect = el.getBoundingClientRect();
      return {
        opacity: Number.parseFloat(style.opacity),
        width: rect.width,
        height: rect.height,
        right: rect.right,
        bottom: rect.bottom,
      };
    });
  expect(passiveIconBox.opacity).toBe(1);
  expect(Math.round(passiveIconBox.width)).toBe(54);
  expect(passiveIconBox.right).toBeLessThanOrEqual(900);
  expect(passiveIconBox.bottom).toBeLessThanOrEqual(640);
  if (shotDir) {
    await page.screenshot({ path: `${shotDir}/1-passive-working.png` });
  }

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
});
