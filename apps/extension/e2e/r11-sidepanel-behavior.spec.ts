import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { expect, test, trustedRpc } from "./fixtures/extension";
import { installVisualSeed } from "./helpers/r11-seed";
import { reviewRoot } from "./helpers/r11-visual";

test.use({ deviceScaleFactor: 2 });

test("R11 Meta+Enter steers the real active run while Enter persists a queued instruction", async ({
  extension,
  providerServer,
}) => {
  await extension.configureProvider(providerServer.primaryUrl);
  await extension.page.goto(`${providerServer.primaryUrl}/basic`);
  await extension.page.bringToFront();
  const close = extension.page.getByRole("button", { name: "关闭 Web Assist", exact: true });
  if (await close.isVisible()) await close.click();
  const tabId = await (await extension.worker()).evaluate(
    async () => (await chrome.tabs.query({ active: true, currentWindow: true }))[0]?.id,
  );
  if (tabId === undefined) throw new Error("Missing host tab");
  await installVisualSeed(extension.context, tabId, "live");
  // Observe requests and their real background responses; never stub agent RPC.
  await extension.context.addInitScript(() => {
    if (!location.pathname.endsWith("sidepanel.html")) return;
    const responses: unknown[] = [];
    Object.assign(window, { r11InstructionResponses: responses });
    const send = chrome.runtime.sendMessage.bind(chrome.runtime);
    chrome.runtime.sendMessage = (async (request: { method?: string; params?: unknown }) => {
      const response = await send(request);
      if (request.method === "agent.steer" || request.method === "agent.queue.add")
        responses.push({ method: request.method, params: request.params, response });
      return response;
    }) as typeof chrome.runtime.sendMessage;
  });
  providerServer.agentResponder = () => ({ hold: true, progress: "R11 快捷键验证运行中" });
  const panel = await extension.openExtensionPage("sidepanel.html");
  const input = panel.locator(".wa-composer textarea");
  await input.fill("R11_KEYBOARD_ACTIVE_RUN");
  await input.press("Enter");
  await expect(panel.getByText("R11 快捷键验证运行中", { exact: true })).toBeVisible();
  await input.fill("优先检查校验逻辑");
  await expect(panel.getByRole("radio", { name: "排队", exact: true })).toBeChecked();
  await input.press("Meta+Enter");
  await expect(input).toHaveValue("");
  await expect(panel.getByText("已插话，下一步生效", { exact: true })).toBeVisible();
  const readResponses = () =>
    panel.evaluate(
      () =>
        Reflect.get(window, "r11InstructionResponses") as Array<{
          method: string;
          params: { runId: string; message?: string; content?: string };
          response: { ok: boolean; value: { accepted?: boolean; content?: string } };
        }>,
    );
  await expect.poll(readResponses).toEqual([
    expect.objectContaining({
      method: "agent.steer",
      params: expect.objectContaining({ message: "优先检查校验逻辑" }),
      response: expect.objectContaining({ ok: true, value: { accepted: true } }),
    }),
  ]);
  const accepted = (await readResponses())[0];
  if (!accepted) throw new Error("Missing accepted steering response");
  const { params } = accepted;
  const queue = panel.getByRole("region", { name: "排队中的指令" });
  await expect(queue).toBeHidden();
  expect(await trustedRpc(panel, "agent.queue.list", { runId: params.runId })).toEqual([]);
  await input.fill("随后整理必填项");
  await input.press("Enter");
  await expect(queue.getByRole("listitem")).toHaveCount(1);
  await expect(queue).toContainText("随后整理必填项");
  await expect(input).toHaveValue("");
  await expect.poll(readResponses).toEqual([
    expect.objectContaining({ method: "agent.steer" }),
    expect.objectContaining({
      method: "agent.queue.add",
      params: expect.objectContaining({ runId: params.runId, content: "随后整理必填项" }),
      response: expect.objectContaining({
        ok: true,
        value: expect.objectContaining({ content: "随后整理必填项" }),
      }),
    }),
  ]);
  expect(await trustedRpc(panel, "agent.queue.list", { runId: params.runId })).toEqual([
    expect.objectContaining({ content: "随后整理必填项", position: 0 }),
  ]);
  const directory = resolve(reviewRoot, "behavior");
  await mkdir(directory, { recursive: true });
  await panel.screenshot({ path: resolve(directory, "keyboard-steer-and-queue.png") });
  await panel.getByRole("button", { name: "停止任务", exact: true }).click();
  await panel
    .getByRole("alertdialog", { name: "停止当前任务？" })
    .getByRole("button", { name: "确认停止", exact: true })
    .click();
  await expect.poll(() => extension.runStatuses()).toContain("aborted");
});

test("R11 real stream keeps the queue toolbar stable, persists queue items, and stops", async ({
  extension,
  providerServer,
}) => {
  test.setTimeout(90_000);
  await extension.configureProvider(providerServer.primaryUrl);
  await extension.page.bringToFront();
  const close = extension.page.getByRole("button", { name: "关闭 Web Assist", exact: true });
  if (await close.isVisible()) await close.click();
  const tabId = await (await extension.worker()).evaluate(
    async () => (await chrome.tabs.query({ active: true, currentWindow: true }))[0]?.id,
  );
  if (tabId === undefined) throw new Error("Missing host tab");
  // Only the tab-based harness's editor ownership port is isolated. Runtime RPC,
  // actual HTTP SSE, IndexedDB and queue operations all remain real.
  await installVisualSeed(extension.context, tabId, "live");
  providerServer.agentResponder = () => ({ hold: true, progress: "正在检查表单校验逻辑" });
  const panel = await extension.openExtensionPage("sidepanel.html");
  await panel.setViewportSize({ width: 400, height: 820 });
  const input = panel.locator(".wa-composer textarea");
  await expect(input).toBeEnabled();
  const permissions = panel.getByRole("button", {
    name: "会话运行权限：跟随全局设置",
    exact: true,
  });
  await expect(permissions).toContainText("跟随全局");
  await expect(permissions).toHaveAttribute("aria-description", /当前生效：按需确认/u);
  await expect(permissions).toHaveAttribute("data-tip", /当前：按需确认/u);
  await panel.setViewportSize({ width: 280, height: 820 });
  await permissions.click();
  const permissionMenu = panel.getByRole("menu", {
    name: "会话运行权限：跟随全局设置",
    exact: true,
  });
  await expect(permissionMenu.getByRole("menuitemradio")).toHaveCount(4);
  const menuLayout = await permissionMenu.evaluate((menu) => {
    const bounds = menu.getBoundingClientRect();
    return {
      viewportWidth: innerWidth,
      documentWidth: document.documentElement.scrollWidth,
      menu: { left: bounds.left, right: bounds.right },
      items: [...menu.querySelectorAll<HTMLElement>(".wa-permission-item")].map((item) => {
        const itemBounds = item.getBoundingClientRect();
        return {
          left: itemBounds.left,
          right: itemBounds.right,
          clientWidth: item.clientWidth,
          scrollWidth: item.scrollWidth,
          text: item.textContent?.trim() ?? "",
        };
      }),
    };
  });
  expect(menuLayout.menu.left).toBeGreaterThanOrEqual(0);
  expect(menuLayout.menu.right).toBeLessThanOrEqual(menuLayout.viewportWidth);
  expect(menuLayout.documentWidth).toBeLessThanOrEqual(menuLayout.viewportWidth);
  for (const item of menuLayout.items) {
    expect(item.left).toBeGreaterThanOrEqual(menuLayout.menu.left);
    expect(item.right).toBeLessThanOrEqual(menuLayout.menu.right);
    expect(item.scrollWidth).toBeLessThanOrEqual(item.clientWidth + 1);
    expect(item.text).not.toBe("");
  }
  await permissionMenu.getByRole("menuitemradio", { name: "只读", exact: true }).click();
  await expect(
    panel.getByRole("button", { name: "会话运行权限：只读", exact: true }),
  ).toBeVisible();
  await panel.getByRole("button", { name: "会话运行权限：只读", exact: true }).click();
  await panel.getByRole("menuitemradio", { name: "跟随全局设置", exact: true }).click();
  await expect(permissions).toContainText("跟随全局");
  await expect(permissions).toHaveAttribute("aria-description", /当前生效：按需确认/u);
  await expect(permissions).toHaveAttribute("data-tip", /当前：按需确认/u);
  await panel.setViewportSize({ width: 400, height: 820 });
  await input.fill("R11 检查页面表单校验");
  await input.press("Enter");
  await expect(panel.getByText("正在检查表单校验逻辑", { exact: true })).toBeVisible();
  const sendMode = panel.getByRole("radiogroup", { name: "运行中发送方式" });
  await expect(sendMode).toBeVisible();
  const send = panel.locator(".wa-send-button");
  await expect(send).toHaveCount(0);
  const stop = panel.getByRole("button", { name: "停止任务", exact: true });
  const assertToolbarGeometry = async () => {
    const geometry = await panel.locator(".wa-composer").evaluate((root) => {
      const card = root.querySelector(".wa-composer-card");
      const toolbar = root.querySelector(".wa-composer-toolbar");
      if (!card || !toolbar) throw new Error("Composer card or toolbar is missing");
      const cardBounds = card.getBoundingClientRect();
      const controls = [
        ...root.querySelectorAll<HTMLElement>(
          ".wa-attach-button, .wa-deep-research-toggle, .wa-permission-control button, .wa-r11-queue-mode button, .wa-r11-queue-mode-compact, .wa-composer-stop, .wa-send-button",
        ),
      ]
        .filter((element) => {
          const style = getComputedStyle(element);
          return (
            style.display !== "none" &&
            style.visibility !== "hidden" &&
            element.getClientRects().length > 0
          );
        })
        .map((element) => {
          const bounds = element.getBoundingClientRect();
          return { left: bounds.left, right: bounds.right, top: bounds.top, bottom: bounds.bottom };
        });
      return {
        card: {
          left: cardBounds.left,
          right: cardBounds.right,
          top: cardBounds.top,
          bottom: cardBounds.bottom,
        },
        toolbarWidth: toolbar.clientWidth,
        toolbarScrollWidth: toolbar.scrollWidth,
        controls,
      };
    });
    expect(geometry.controls.length).toBeGreaterThan(0);
    expect(geometry.toolbarScrollWidth).toBeLessThanOrEqual(geometry.toolbarWidth);
    const centers = geometry.controls.map(
      (control) => control.top + (control.bottom - control.top) / 2,
    );
    expect(Math.max(...centers) - Math.min(...centers)).toBeLessThanOrEqual(1);
    for (let i = 0; i < geometry.controls.length; i += 1) {
      const first = geometry.controls[i];
      if (!first) throw new Error("Toolbar control is missing");
      expect(first.left).toBeGreaterThanOrEqual(geometry.card.left - 1);
      expect(first.right).toBeLessThanOrEqual(geometry.card.right + 1);
      expect(first.top).toBeGreaterThanOrEqual(geometry.card.top - 1);
      expect(first.bottom).toBeLessThanOrEqual(geometry.card.bottom + 1);
      for (const second of geometry.controls.slice(i + 1)) {
        expect(first.right <= second.left + 1 || second.right <= first.left + 1).toBe(true);
      }
    }
  };
  await assertToolbarGeometry();
  await input.fill("顺便整理必填项");
  await expect(sendMode).toBeVisible();
  await expect(send).toBeVisible();
  await expect(send).toBeEnabled();
  await assertToolbarGeometry();
  for (const width of [280, 320, 360, 400]) {
    await panel.setViewportSize({ width, height: 820 });
    const compactMode = panel.locator(".wa-r11-queue-mode-compact");
    await expect
      .poll(async () =>
        sendMode
          .isVisible()
          .then(Boolean)
          .catch(() => false)
          .then((visible) => visible || compactMode.isVisible()),
      )
      .toBe(true);
    await assertToolbarGeometry();
  }
  await panel.setViewportSize({ width: 400, height: 820 });
  await input.press("Enter");
  const queue = panel.getByRole("region", { name: "排队中的指令" });
  await expect(queue.getByRole("listitem")).toHaveCount(1);
  await expect(queue).toContainText("顺便整理必填项");
  await expect(input).toHaveValue("");
  await expect(send).toHaveCount(0);
  await expect(sendMode).toBeVisible();
  await assertToolbarGeometry();
  const directory = resolve(reviewRoot, "behavior");
  await mkdir(directory, { recursive: true });
  await panel.screenshot({
    path: resolve(directory, "real-stream-queued.png"),
    animations: "disabled",
  });
  await panel.reload();
  await expect(queue).toContainText("顺便整理必填项");
  await stop.click();
  const confirm = panel.getByRole("alertdialog", { name: "停止当前任务？" });
  await expect(confirm).toBeVisible();
  await confirm.getByRole("button", { name: "确认停止", exact: true }).click();
  await expect.poll(() => extension.runStatuses()).toContain("aborted");
  expect(providerServer.requestCount("R11 检查页面表单校验")).toBe(1);
});

test("R11 expanding a long sidepanel reply preserves its horizontal position", async ({
  extension,
  providerServer,
}) => {
  await extension.configureProvider(providerServer.primaryUrl);
  await extension.page.bringToFront();
  const close = extension.page.getByRole("button", { name: "关闭 Web Assist", exact: true });
  if (await close.isVisible()) await close.click();
  const tabId = await (await extension.worker()).evaluate(
    async () => (await chrome.tabs.query({ active: true, currentWindow: true }))[0]?.id,
  );
  if (tabId === undefined) throw new Error("Missing host tab");
  await installVisualSeed(extension.context, tabId, "live");

  const response = Array.from(
    { length: 32 },
    (_, index) =>
      `第 ${index + 1} 段：这是一段用于验证侧栏长回复展开后横向位置稳定的完整测试内容。`,
  ).join("\n\n");
  providerServer.agentResponder = ({ prompt }) =>
    prompt === "R11_LONG_EXPAND" ? { content: response } : undefined;
  const panel = await extension.openExtensionPage("sidepanel.html");
  await panel.setViewportSize({ width: 360, height: 820 });
  const input = panel.locator(".wa-composer textarea");
  await input.fill("R11_LONG_EXPAND");
  await input.press("Enter");

  await expect(panel.getByRole("button", { name: "收起", exact: true })).toBeVisible();
  await panel.getByRole("button", { name: "收起", exact: true }).click();
  const expand = panel.getByRole("button", { name: "展开全文", exact: true });
  await expect(expand).toBeVisible();
  const inner = panel.locator(".wa-message-assistant .wa-message-content-inner").last();
  const before = await inner.evaluate((element) =>
    Math.round(element.getBoundingClientRect().left),
  );
  await expand.click();
  await expect(panel.getByRole("button", { name: "收起", exact: true }).last()).toBeVisible();
  await expect
    .poll(() => inner.evaluate((element) => (element as HTMLElement).style.maxHeight))
    .toBe("");
  const after = await inner.evaluate((element) => Math.round(element.getBoundingClientRect().left));
  expect(after).toBe(before);
});

test("R11 hovering message actions keeps them in flow above the next message", async ({
  extension,
  providerServer,
}) => {
  await extension.configureProvider(providerServer.primaryUrl);
  await extension.page.goto(`${providerServer.primaryUrl}/basic`);
  await extension.page.bringToFront();
  const close = extension.page.getByRole("button", { name: "关闭 Web Assist", exact: true });
  if (await close.isVisible()) await close.click();
  const tabId = await (await extension.worker()).evaluate(
    async () => (await chrome.tabs.query({ active: true, currentWindow: true }))[0]?.id,
  );
  if (tabId === undefined) throw new Error("Missing host tab");
  await installVisualSeed(extension.context, tabId, "live");

  const firstReply = "第一条回复的操作区必须留在自己的消息流里。";
  const secondReply = "第二条回复已经追加。";
  providerServer.agentResponder = ({ prompt }) => ({
    content: prompt === "R11_HOVER_FIRST" ? firstReply : secondReply,
  });
  const panel = await extension.openExtensionPage("sidepanel.html");
  await panel.setViewportSize({ width: 360, height: 820 });
  const input = panel.locator(".wa-composer textarea");
  // Read through this panel: opening an options tab for diagnostics would change
  // the active browsing target followed by the tab-based side-panel fixture.
  const seenRuns = new Set(
    ((await trustedRpc(panel, "run.list", {})) as Array<{ id: string }>).map((run) => run.id),
  );
  await input.fill("R11_HOVER_FIRST");
  await input.press("Enter");
  await expect(panel.getByText(firstReply, { exact: true })).toBeVisible();
  const waitForCompletedRun = async (prompt: string) => {
    await expect
      .poll(async () => {
        const runs = (await trustedRpc(panel, "run.list", {})) as Array<{
          id: string;
          status: string;
        }>;
        const next = runs.filter((run) => !seenRuns.has(run.id));
        return next.length === 1 && next[0]?.status === "completed";
      })
      .toBe(true);
    for (const run of (await trustedRpc(panel, "run.list", {})) as Array<{ id: string }>)
      seenRuns.add(run.id);
    expect(providerServer.requestCount(prompt)).toBe(1);
    await expect(panel.locator(".wa-composer")).not.toHaveClass(/\bis-active\b/u);
    await expect(panel.getByRole("button", { name: "停止任务", exact: true })).toBeHidden();
  };
  await waitForCompletedRun("R11_HOVER_FIRST");
  await input.fill("R11_HOVER_SECOND");
  await input.press("Enter");
  await expect(panel.getByText(secondReply, { exact: true })).toBeVisible();
  await waitForCompletedRun("R11_HOVER_SECOND");

  const firstMessage = panel.locator(".wa-message-assistant[data-message-id]").filter({
    hasText: firstReply,
  });
  const nextUserMessage = panel.locator(".wa-message-user[data-message-id]").filter({
    hasText: "R11_HOVER_SECOND",
  });
  await firstMessage.scrollIntoViewIfNeeded();
  await firstMessage.hover();
  const actions = firstMessage.getByRole("group", { name: "消息操作", exact: true });
  await expect(actions).toBeVisible();
  await expect
    .poll(async () => {
      const actionsBox = await actions.boundingBox();
      const nextBox = await nextUserMessage.boundingBox();
      return Boolean(actionsBox && nextBox && actionsBox.y + actionsBox.height <= nextBox.y + 1);
    })
    .toBe(true);
  await actions.getByRole("button", { name: "复制这条消息", exact: true }).click();
  await expect(actions.getByRole("button", { name: "已复制", exact: true })).toBeVisible();
});
