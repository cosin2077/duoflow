import { expect, test } from "./fixtures/extension";

test("submits browser-trusted click, text, and key events through CDP", async ({
  extension,
  providerServer,
}) => {
  await extension.configureProvider(providerServer.primaryUrl);
  await extension.page.goto(`${providerServer.primaryUrl}/trusted-input`);
  await extension.page.getByRole("button", { name: "打开 Web Assist" }).click();

  const execute = async (prompt: string) => {
    const before = (await extension.messages()).filter(
      ({ content }) => content === "可信输入已完成",
    ).length;
    await extension.page.getByRole("textbox", { name: "给 Agent 的指令" }).fill(prompt);
    await extension.page.getByRole("button", { name: "发送指令" }).click();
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
  await extension.page.getByRole("button", { name: "打开 Web Assist" }).click();
  await extension.page.getByRole("textbox", { name: "给 Agent 的指令" }).fill("TRUSTED_NAVIGATION");
  await extension.page.getByRole("button", { name: "发送指令" }).click();
  await expect
    .poll(() => extension.toolCalls("click_element"))
    .toContainEqual(expect.objectContaining({ status: "committed" }));
  await expect(extension.page).toHaveURL(`${providerServer.secondaryUrl}/next`);

  await extension.page.goto(`${providerServer.primaryUrl}/trusted-overlay`);
  await extension.page.getByRole("button", { name: "打开 Web Assist" }).click();
  await extension.page.getByRole("textbox", { name: "给 Agent 的指令" }).fill("TRUSTED_OVERLAY");
  await extension.page.getByRole("button", { name: "发送指令" }).click();
  await expect
    .poll(() => extension.toolCalls("click_element"))
    .toContainEqual(expect.objectContaining({ status: "failed" }));
  await expect(extension.page.locator("body")).not.toHaveAttribute("data-covered", "button");
});
