import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { expect, test } from "./fixtures/extension";
import { installVisualSeed } from "./helpers/r11-seed";
import { reviewRoot } from "./helpers/r11-visual";

test.use({ deviceScaleFactor: 2 });

test("R11 Meta+Enter steers the real active run while Enter persists a queued instruction", async ({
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
  expect(await extension.rpc("agent.queue.list", { runId: params.runId })).toEqual([]);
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
  expect(await extension.rpc("agent.queue.list", { runId: params.runId })).toEqual([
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

test("R11 real stream, conditional queue toolbar, persisted queue and stop", async ({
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
  await expect(permissions).toContainText("按需确认");
  await permissions.click();
  const permissionMenu = panel.getByRole("menu", {
    name: "会话运行权限：跟随全局设置",
    exact: true,
  });
  await expect(permissionMenu.getByRole("menuitemradio")).toHaveCount(4);
  await permissionMenu.getByRole("menuitemradio", { name: "只读", exact: true }).click();
  await expect(
    panel.getByRole("button", { name: "会话运行权限：只读", exact: true }),
  ).toBeVisible();
  await panel.getByRole("button", { name: "会话运行权限：只读", exact: true }).click();
  await panel.getByRole("menuitemradio", { name: "跟随全局设置", exact: true }).click();
  await expect(permissions).toContainText("按需确认");
  await input.fill("R11 检查页面表单校验");
  await input.press("Enter");
  await expect(panel.getByText("正在检查表单校验逻辑", { exact: true })).toBeVisible();
  await expect(panel.getByRole("radiogroup", { name: "运行中发送方式" })).toBeHidden();
  await input.fill("顺便整理必填项");
  await expect(panel.getByRole("radiogroup", { name: "运行中发送方式" })).toBeVisible();
  await input.press("Enter");
  const queue = panel.getByRole("region", { name: "排队中的指令" });
  await expect(queue.getByRole("listitem")).toHaveCount(1);
  await expect(queue).toContainText("顺便整理必填项");
  await expect(input).toHaveValue("");
  const directory = resolve(reviewRoot, "behavior");
  await mkdir(directory, { recursive: true });
  await panel.screenshot({
    path: resolve(directory, "real-stream-queued.png"),
    animations: "disabled",
  });
  await panel.reload();
  await expect(queue).toContainText("顺便整理必填项");
  await panel.getByRole("button", { name: "停止任务", exact: true }).click();
  const confirm = panel.getByRole("alertdialog", { name: "停止当前任务？" });
  await expect(confirm).toBeVisible();
  await confirm.getByRole("button", { name: "确认停止", exact: true }).click();
  await expect.poll(() => extension.runStatuses()).toContain("aborted");
  expect(providerServer.requestCount("R11 检查页面表单校验")).toBe(1);
});
