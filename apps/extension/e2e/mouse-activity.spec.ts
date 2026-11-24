import { PRODUCT_NAME } from "@web-assist/brand";
import { expect, test } from "./fixtures/extension";
import { reserveRegionAcceptanceRunner } from "./fixtures/region-runner";

test.beforeEach(async ({ extension }) => {
  const check = await reserveRegionAcceptanceRunner(extension, "playwright-mouse-activity-e2e");
  await check();
});

test("reports useful mouse activity without form values and resets it on navigation", async ({
  extension,
  providerServer,
}) => {
  await extension.configureProvider(providerServer.primaryUrl);
  await extension.page.goto(`${providerServer.primaryUrl}/basic`);
  await extension.page.getByLabel("E2E input").fill("never-expose-this-secret");
  await extension.page.getByLabel("E2E input").hover();
  await extension.page.mouse.move(18, 42);
  await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
  await extension.page.getByRole("combobox", { name: "给 Agent 的指令" }).fill("MOUSE_ACTIVITY");
  await extension.page.getByRole("button", { name: "发送指令" }).click();

  await expect.poll(() => extension.toolCalls("get_mouse_activity")).toHaveLength(1);
  const first = (await extension.toolCalls("get_mouse_activity")).find(
    ({ idempotencyKey }) => idempotencyKey === "provider-mouse-activity",
  );
  expect(first?.observation).toContain("E2E input");
  expect(first?.observation).not.toContain("never-expose-this-secret");
  await expect.poll(() => extension.runStatuses()).toContain("completed");

  await extension.page.reload();
  await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
  await extension.page
    .getByRole("combobox", { name: "给 Agent 的指令" })
    .fill("MOUSE_ACTIVITY_RESET");
  await extension.page.getByRole("button", { name: "发送指令" }).click();
  await expect.poll(() => extension.toolCalls("get_mouse_activity")).toHaveLength(2);
  const reset = (await extension.toolCalls("get_mouse_activity")).find(
    ({ idempotencyKey }) => idempotencyKey === "provider-mouse-activity-reset",
  );
  expect(reset?.observation).not.toContain("E2E input");
  expect(reset?.observation).not.toContain("never-expose-this-secret");
});
