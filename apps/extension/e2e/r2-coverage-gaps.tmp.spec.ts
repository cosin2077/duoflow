import { expect, test } from "./fixtures/extension";

test.afterEach(({ providerServer }) => {
  delete providerServer.agentResponder;
});

test("R2 provider timeout: idle partial SSE is aborted and shown as a retryable timeout", async ({
  extension,
  providerServer,
}) => {
  test.setTimeout(240_000);
  await extension.configureProvider(providerServer.primaryUrl);
  const prompt = "R2_PROVIDER_HTTP_STREAM_TIMEOUT";
  const initialCloses = providerServer.streamCloses.get(prompt) ?? 0;
  // The fixture sends HTTP 200 + a real partial SSE text event, then leaves the
  // response open. The production 180s stream-idle timer must abort this body.
  providerServer.agentResponder = ({ prompt: current }) =>
    current === prompt ? { hold: true, progress: "R2 partial output before timeout" } : undefined;

  const page = extension.page;
  await page.goto(`${providerServer.primaryUrl}/basic`);
  await page.getByRole("button", { name: "打开 Web Assist" }).click();
  await page.getByRole("combobox", { name: "给 Agent 的指令" }).fill(prompt);
  await page.getByRole("button", { name: "发送指令" }).click();
  await expect(page.getByText("R2 partial output before timeout", { exact: true })).toBeVisible();
  await expect
    .poll(() => extension.runStatuses(), { timeout: 240_000 })
    .toContain("failed");
  await expect
    .poll(() => providerServer.streamCloses.get(prompt) ?? 0, { timeout: 10_000 })
    .toBe(initialCloses + 1);
  expect(providerServer.requestCount(prompt)).toBe(1);
  const timeoutNotice = page.getByRole("alert").filter({ hasText: "请求超时" });
  await expect(timeoutNotice).toBeVisible();
  await expect(timeoutNotice.getByRole("button", { name: "重试", exact: true })).toBeVisible();
});

test("R2 retry: retry immediately resends the failed prompt and completes", async ({
  extension,
  providerServer,
}) => {
  await extension.configureProvider(providerServer.primaryUrl);
  const prompt = "R2_PROVIDER_RETRY";
  providerServer.agentResponder = ({ prompt: current }) =>
    current !== prompt
      ? undefined
      : providerServer.requestCount(prompt) === 1
        ? { error: "R2 deterministic provider failure" }
        : { content: "R2 retry succeeded" };

  const page = extension.page;
  await page.goto(`${providerServer.primaryUrl}/basic`);
  await page.getByRole("button", { name: "打开 Web Assist" }).click();
  const composer = page.getByRole("combobox", { name: "给 Agent 的指令" });
  await composer.fill(prompt);
  await page.getByRole("button", { name: "发送指令" }).click();
  await expect.poll(() => extension.runStatuses()).toContain("failed");
  await expect.poll(() => providerServer.requestCount(prompt)).toBe(1);
  await page.getByRole("button", { name: "重试", exact: true }).click();
  // Retry invokes PageAgentApp's onEdit -> browserAgentSource.restart immediately;
  // the composer remains clear because the failed prompt is sent from history.
  await expect(composer).toHaveValue("");
  await expect.poll(() => providerServer.requestCount(prompt)).toBe(2);
  await expect(page.getByText("R2 retry succeeded", { exact: true })).toBeVisible();
  await expect.poll(() => extension.runStatuses()).toContain("completed");
});

test("R2 side panel exposes a real in-page run while it is running", async ({
  extension,
  providerServer,
}) => {
  await extension.configureProvider(providerServer.primaryUrl);
  const prompt = "R2_SIDE_PANEL_RUNNING_TASK";
  providerServer.agentResponder = ({ prompt: current }) =>
    current === prompt ? { hold: true, progress: "R2 side-panel task is running" } : undefined;

  const page = extension.page;
  await page.goto(`${providerServer.primaryUrl}/basic`);
  await page.getByRole("button", { name: "打开 Web Assist" }).click();
  await page.getByRole("combobox", { name: "给 Agent 的指令" }).fill(prompt);
  await page.getByRole("button", { name: "发送指令" }).click();
  await expect(page.getByText("R2 side-panel task is running", { exact: true })).toBeVisible();
  // waiting_model is the normal active phase while awaiting the held provider.
  await expect
    .poll(() => extension.runStatuses())
    .toEqual(expect.arrayContaining(["waiting_model"]));
  expect(providerServer.requestCount(prompt)).toBe(1);

  const panel = await extension.openExtensionPage("sidepanel.html");
  await panel.getByRole("button", { name: "更多对话操作" }).click();
  await panel.getByRole("menuitem", { name: "任务", exact: true }).click();
  await expect(panel.getByRole("heading", { name: "浏览器任务" })).toBeVisible();
  await panel.getByRole("button", { name: /^运行中 [1-9]/u }).click();
  const list = panel.getByRole("navigation", { name: "运行列表" });
  // SidePanelApp normalizes the first user message and shows its 20-char title.
  await expect(list).toContainText("R2SIDEPANELRUNNIN");
  await expect(list.locator(".wa-r11-status")).toContainText("运行中");
});

test("R2 keyboard: Tab from the page input eventually enters the page Agent shadow root", async ({
  extension,
  providerServer,
}) => {
  await extension.configureProvider(providerServer.primaryUrl);
  const page = extension.page;
  await page.goto(`${providerServer.primaryUrl}/basic`);
  await page.getByRole("button", { name: "打开 Web Assist" }).click();
  const outsideInput = page.getByRole("textbox", { name: "E2E input" });
  await outsideInput.focus();
  await expect(outsideInput).toBeFocused();
  await outsideInput.press("Tab");
  await expect(page.locator("iframe")).toBeFocused();
  await page.keyboard.press("Tab");
  const focus = await page.evaluate(() => {
    const host = document.querySelector<HTMLElement>("[data-web-assist-root]");
    const active = host?.shadowRoot?.activeElement;
    return {
      enteredShadowRoot: active !== null && active !== undefined,
      enteredVisiblePanel: active instanceof HTMLElement && active.closest(".wa-page-panel") !== null,
    };
  });
  expect(focus).toEqual({ enteredShadowRoot: true, enteredVisiblePanel: true });
});

test("R2 disabled send: the in-page send button follows the empty draft state", async ({
  extension,
  providerServer,
}) => {
  await extension.configureProvider(providerServer.primaryUrl);
  const page = extension.page;
  await page.goto(`${providerServer.primaryUrl}/basic`);
  await page.getByRole("button", { name: "打开 Web Assist" }).click();

  const composer = page.getByRole("combobox", { name: "给 Agent 的指令" });
  const send = page.getByRole("button", { name: "发送指令", exact: true });
  await expect(send).toBeDisabled();
  await composer.fill("R2 disabled-send probe");
  await expect(send).toBeEnabled();
  await composer.fill("");
  await expect(send).toBeDisabled();
});
