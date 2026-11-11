import { expect, test } from "./fixtures/extension";

test.afterEach(({ providerServer }) => {
  delete providerServer.agentResponder;
});

test("R2 timeout: cooperative callable times out without a late page write", async ({
  extension,
  providerServer,
}) => {
  await extension.enableUserScripts();
  await extension.enableEnhancedControl();
  await extension.configureProvider(providerServer.primaryUrl);

  const hookId = "r2_timeout_coverage";
  await extension.rpc("settings.lifecycle-hooks.save", {
    hooks: [
      {
        id: hookId,
        type: "callable",
        name: "R2 timeout probe",
        description: "coverage fixture",
        scope: "global",
        triggers: [],
        parameters: { type: "object", properties: {}, additionalProperties: false },
        source:
          "async (_args,{runtime})=>{document.body.dataset.r2TimeoutStarted='yes';await runtime.sleep(3000);document.body.dataset.r2TimeoutLate='yes';return {ok:true};}",
        executionWorld: "USER_SCRIPT",
        enabled: true,
        revision: 1,
        options: { timeoutMs: 300, debounceMs: 200, maxRunsPerDocument: 100 },
        createdAt: Date.now(),
        updatedAt: Date.now(),
      },
    ],
  });
  const prompt = "R2_TIMEOUT_COVERAGE";
  providerServer.agentResponder = ({ prompt: current }) =>
    current !== prompt
      ? undefined
      : providerServer.requestCount(prompt) === 1
        ? { name: "call_script", args: { id: hookId, expectedRevision: 1 } }
        : { content: "timeout was reported and the run resumed" };

  const page = extension.page;
  await page.goto(`${providerServer.primaryUrl}/basic`);
  await page.getByRole("button", { name: "打开 Web Assist" }).click();
  await page.getByRole("combobox", { name: "给 Agent 的指令" }).fill(prompt);
  await page.getByRole("button", { name: "发送指令" }).click();
  await page.getByRole("button", { name: "批准并继续" }).click();
  await expect(page.locator("body")).toHaveAttribute("data-r2-timeout-started", "yes");
  await expect
    .poll(() => extension.toolCalls("call_script"))
    .toContainEqual(expect.objectContaining({ status: "failed" }));
  await expect(page.getByText("timeout was reported and the run resumed", { exact: true })).toBeVisible();
  await expect(page.locator("body")).not.toHaveAttribute("data-r2-timeout-late", /.+/u);
});

test("R2 retry: provider failure retry restores the prompt and a manual resend succeeds", async ({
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
  await expect(composer).toHaveValue(prompt);
  await expect.poll(() => providerServer.requestCount(prompt)).toBe(1);

  await page.getByRole("button", { name: "发送指令" }).click();
  await expect(page.getByText("R2 retry succeeded", { exact: true })).toBeVisible();
  await expect.poll(() => extension.runStatuses()).toContain("completed");
  await expect.poll(() => providerServer.requestCount(prompt)).toBe(2);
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
  await expect.poll(() => extension.runStatuses()).toContain("running");

  const panel = await extension.openExtensionPage("sidepanel.html");
  await panel.getByRole("button", { name: "更多对话操作" }).click();
  await panel.getByRole("menuitem", { name: "任务", exact: true }).click();
  await expect(panel.getByRole("heading", { name: "浏览器任务" })).toBeVisible();
  await panel.getByRole("button", { name: /^运行中 [1-9]/u }).click();
  const list = panel.getByRole("navigation", { name: "运行列表" });
  await expect(list).toContainText("R2_SIDE_PANEL_RUNNING_TASK");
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

  let enteredShadowRoot = false;
  for (let tab = 0; tab < 12 && !enteredShadowRoot; tab += 1) {
    await page.keyboard.press("Tab");
    enteredShadowRoot = await page.evaluate(() => {
      const host = document.querySelector<HTMLElement>("[data-web-assist-root]");
      return host?.shadowRoot?.activeElement !== null && host?.shadowRoot?.activeElement !== undefined;
    });
  }
  expect(enteredShadowRoot).toBe(true);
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
