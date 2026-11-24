import { PRODUCT_NAME } from "@web-assist/brand";
import { expect, test } from "./fixtures/extension";
import { reserveRegionAcceptanceRunner } from "./fixtures/region-runner";

test.beforeEach(async ({ extension }) => {
  const check = await reserveRegionAcceptanceRunner(extension, "playwright-trusted-input-e2e");
  await check();
});

test("replaces existing input contents rather than appending", async ({
  extension,
  providerServer,
}, testInfo) => {
  await extension.configureProvider(providerServer.primaryUrl);
  await extension.page.goto(`${providerServer.primaryUrl}/trusted-input`);
  await extension.page.locator("#trusted-input").fill("existing content");
  await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
  await extension.page.getByRole("combobox", { name: "给 Agent 的指令" }).fill("TRUSTED_INPUT");
  await extension.page.getByRole("button", { name: "发送指令" }).click();
  await expect
    .poll(() => extension.toolCalls("input_text"))
    .toContainEqual(expect.objectContaining({ status: expect.stringMatching(/committed|failed/) }));
  await testInfo.attach("input-receipts", {
    body: JSON.stringify((await extension.messages()).map((m) => m.content)),
    contentType: "application/json",
  });
  expect(await extension.toolCalls("input_text")).toContainEqual(
    expect.objectContaining({ status: "committed" }),
  );
  await expect(extension.page.locator("#trusted-input")).toHaveValue("trusted input");
});

test("does not type into a password field when the page redirects focus after the planned input click", async ({
  extension,
  providerServer,
}) => {
  await extension.configureProvider(providerServer.primaryUrl);
  await extension.page.goto(`${providerServer.primaryUrl}/trusted-input`);
  await extension.page.evaluate(() => {
    const original = document.querySelector<HTMLInputElement>("#trusted-input");
    const redirected = document.createElement("input");
    redirected.id = "redirected-password";
    redirected.type = "password";
    document.body.append(redirected);
    original?.addEventListener("click", () => {
      document.body.dataset.focusRedirected = "true";
      redirected.focus();
    });
  });
  await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
  await extension.page.getByRole("combobox", { name: "给 Agent 的指令" }).fill("TRUSTED_INPUT");
  await extension.page.getByRole("button", { name: "发送指令" }).click();
  await expect
    .poll(() => extension.toolCalls("input_text"))
    .toContainEqual(expect.objectContaining({ status: "failed" }));
  await expect(extension.page.locator("#redirected-password")).toHaveValue("");
  await expect(extension.page.locator("body")).toHaveAttribute("data-focus-redirected", "true");
  await expect(extension.page.locator("#trusted-input")).toHaveValue("");
});

test("submits browser-trusted click, text, and key events through CDP", async ({
  extension,
  providerServer,
}) => {
  await extension.configureProvider(providerServer.primaryUrl);
  await extension.page.goto(`${providerServer.primaryUrl}/trusted-input`);
  await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();

  const execute = async (prompt: string) => {
    const before = (await extension.messages()).filter(
      ({ content }) => content === "可信输入已完成",
    ).length;
    await extension.page.getByRole("combobox", { name: "给 Agent 的指令" }).fill(prompt);
    await extension.page.getByRole("button", { name: "发送指令" }).click();
    if (prompt === "TRUSTED_KEY") {
      await expect(extension.page.getByRole("heading", { name: "Agent 请求权限" })).toBeVisible();
      await extension.page.getByRole("button", { name: "批准并继续", exact: true }).click();
    }
    await expect
      .poll(
        async () =>
          (await extension.messages()).filter(({ content }) => content === "可信输入已完成").length,
      )
      .toBeGreaterThan(before);
  };

  await execute("TRUSTED_CLICK");
  await execute("TRUSTED_INPUT");
  await execute("TRUSTED_KEY");

  await expect
    .poll(() =>
      extension.page.evaluate(
        () =>
          (window as Window & { __webAssistTrustedEvents?: unknown[] }).__webAssistTrustedEvents,
      ),
    )
    .toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: "click", isTrusted: true }),
        expect.objectContaining({ type: "input", isTrusted: true, value: "trusted input" }),
        expect.objectContaining({ type: "keydown", isTrusted: true, key: "Enter" }),
        expect.objectContaining({ type: "keyup", isTrusted: true, key: "Enter" }),
      ]),
    );
});

test("keeps trusted navigation and refuses covered targets", async ({
  extension,
  providerServer,
}) => {
  await extension.configureProvider(providerServer.primaryUrl);
  await extension.page.goto(`${providerServer.primaryUrl}/trusted-navigate`);
  await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
  await extension.page
    .getByRole("combobox", { name: "给 Agent 的指令" })
    .fill("TRUSTED_NAVIGATION");
  await extension.page.getByRole("button", { name: "发送指令" }).click();
  await expect
    .poll(() => extension.toolCalls("click_element"))
    .toContainEqual(expect.objectContaining({ status: "committed" }));
  await expect(extension.page).toHaveURL(`${providerServer.secondaryUrl}/next`);

  await extension.page.goto(`${providerServer.primaryUrl}/trusted-overlay`);
  await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
  await extension.page.getByRole("combobox", { name: "给 Agent 的指令" }).fill("TRUSTED_OVERLAY");
  await extension.page.getByRole("button", { name: "发送指令" }).click();
  await expect
    .poll(() => extension.toolCalls("click_element"))
    .toContainEqual(expect.objectContaining({ status: "failed" }));
  await expect(extension.page.locator("body")).not.toHaveAttribute("data-covered", "button");
});

test("rejects invalid and inherited false contenteditable targets using native browser semantics", async ({
  extension,
  providerServer,
}) => {
  await extension.configureProvider(providerServer.primaryUrl);
  await extension.page.goto(`${providerServer.primaryUrl}/trusted-input`);
  await extension.page.evaluate(() => {
    const input = document.querySelector("#trusted-input");
    const wrapper = document.createElement("div");
    wrapper.contentEditable = "false";
    const target = document.createElement("div");
    target.id = "trusted-input";
    target.setAttribute("role", "textbox");
    target.setAttribute("aria-label", "Trusted input");
    target.setAttribute("tabindex", "0");
    target.setAttribute("contenteditable", "invalid");
    target.textContent = "original";
    wrapper.append(target);
    input?.replaceWith(wrapper);
  });
  await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
  await extension.page.getByRole("combobox", { name: "给 Agent 的指令" }).fill("TRUSTED_INPUT");
  await extension.page.getByRole("button", { name: "发送指令" }).click();
  await expect
    .poll(() => extension.toolCalls("input_text"))
    .toContainEqual(expect.objectContaining({ status: "failed" }));
  await expect(extension.page.locator("#trusted-input")).toHaveText("original");
  expect(
    await extension.page
      .locator("#trusted-input")
      .evaluate((el) => (el as HTMLElement).isContentEditable),
  ).toBe(false);
});
