import { PRODUCT_NAME } from "@web-assist/brand";
import { expect, test } from "./fixtures/extension";
import { regionAcceptanceBackend, reserveRegionAcceptanceRunner } from "./fixtures/region-runner";

test("sets and clears the persisted conversation model without sending slash commands to the provider", async ({
  extension,
  providerServer,
}) => {
  const check = await reserveRegionAcceptanceRunner(extension, regionAcceptanceBackend());
  await check();
  await extension.configureProvider(providerServer.primaryUrl);
  await check();
  providerServer.agentResponder = ({ prompt }) =>
    prompt.startsWith("MODEL_") ? { content: `done ${prompt}` } : undefined;
  const page = extension.page;
  const requestFor = (prompt: string) =>
    providerServer.modelRequestBodies
      .map((row) => row.body as { model?: string; messages?: Array<{ content?: unknown }> })
      .find((body) => body.messages?.some((message) => message.content === prompt));
  try {
    await page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
    await check();
    const input = page.getByRole("combobox", { name: "给 Agent 的指令" });
    const submit = async (text: string) => {
      await input.fill(text);
      await page.getByRole("button", { name: "发送指令" }).click();
      await check();
    };
    await submit("MODEL_FIRST");
    await expect(page.getByText("done MODEL_FIRST", { exact: true })).toBeVisible();
    const defaultModel = requestFor("MODEL_FIRST")?.model;
    expect(defaultModel).toBeTruthy();
    await submit("/model next-model");
    await expect(input).toHaveValue("");
    await submit("MODEL_NEXT");
    await expect(page.getByText("done MODEL_NEXT", { exact: true })).toBeVisible();
    expect(requestFor("MODEL_NEXT")?.model).toBe("next-model");
    await page.reload();
    await page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
    await submit("/model");
    await expect(page.getByText(/当前会话模型：next-model/u)).toBeVisible();
    await expect(input).toHaveValue("");
    await submit("/model --clear");
    await expect(input).toHaveValue("");
    await submit("MODEL_DEFAULT");
    await expect(page.getByText("done MODEL_DEFAULT", { exact: true })).toBeVisible();
    expect(requestFor("MODEL_DEFAULT")?.model).toBe(defaultModel);
    expect(
      providerServer.modelRequestBodies.some((row) =>
        JSON.stringify(row.body).includes('"content":"/model'),
      ),
    ).toBe(false);
  } finally {
    delete providerServer.agentResponder;
  }
});
