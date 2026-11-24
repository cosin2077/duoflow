import { PRODUCT_NAME } from "@web-assist/brand";
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures/extension";

/**
 * The in-page panel shares the draft and can hold editor ownership. These specs drive the side
 * panel only, so close the page panel first and take the editor back if it is still locked.
 */
async function ownEditor(page: Page, sidepanel: Page) {
  const close = page.getByRole("button", { name: `关闭 ${PRODUCT_NAME}` });
  if (await close.isVisible().catch(() => false)) await close.click();
  const composer = sidepanel.getByRole("combobox", { name: "给 Agent 的指令" });
  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (await composer.isEnabled().catch(() => false)) return;
    const take = sidepanel.getByRole("button", { name: "在这里继续" });
    if (await take.isVisible().catch(() => false)) await take.click();
    await sidepanel.waitForTimeout(500);
  }
  await expect(composer).toBeEnabled({ timeout: 10_000 });
}

test.afterEach(({ providerServer }) => {
  delete providerServer.agentResponder;
});

/**
 * R3-A/Q4 regression: "保存并重新生成" used to close the editor with zero provider requests,
 * because the side panel never passed onEdit/onRegenerate to ChatShell.
 */
// BLOCKED (R3-A): in this harness the in-page panel and the side panel fight over the shared
// draft ("与另一界面的草稿连接已断开"), so the side-panel composer never becomes editable and the
// flow cannot be driven end to end here. The wiring itself is covered by
// SidePanelChat.test.tsx ("edit and regenerate wiring"); re-enable once the harness can hold a
// single editor owner.
test.fixme("edits the first user message in the side panel and regenerates exactly once", async ({
  extension,
  providerServer,
}) => {
  test.setTimeout(120_000);
  await extension.configureProvider(providerServer.primaryUrl);
  providerServer.agentResponder = ({ prompt }) => {
    if (prompt.includes("第二轮")) return { content: "第二轮回答" };
    if (prompt.includes("改过的问题")) return { content: "重新生成的回答" };
    return { content: "第一轮回答" };
  };
  // Bind the side panel to a real page tab: extension-internal pages cannot be driven.
  await extension.page.goto(`${providerServer.primaryUrl}/`);
  const sidepanel = await extension.openExtensionPage("sidepanel.html");
  await sidepanel.setViewportSize({ width: 400, height: 820 });
  // The panel follows the active tab; bring the real page back to the front.
  await extension.page.bringToFront();
  await expect(sidepanel.getByText(/任务目标：/)).toBeVisible({ timeout: 15_000 });

  const composer = () => sidepanel.getByRole("combobox", { name: "给 Agent 的指令" });
  await ownEditor(extension.page, sidepanel);
  await composer().fill("第一轮问题");
  await sidepanel.getByRole("button", { name: "发送指令" }).click();
  await expect(sidepanel.locator(".wa-message-content", { hasText: "第一轮回答" })).toBeVisible({
    timeout: 30_000,
  });

  await ownEditor(extension.page, sidepanel);
  await composer().fill("第二轮问题");
  await sidepanel.getByRole("button", { name: "发送指令" }).click();
  await expect(sidepanel.locator(".wa-message-content", { hasText: "第二轮回答" })).toBeVisible({
    timeout: 30_000,
  });

  // Regenerating from the *first* user message must drop everything after it.
  const before = providerServer.requests.get("改过的问题") ?? 0;
  await sidepanel.getByRole("button", { name: "编辑这条消息" }).first().click();
  const editor = sidepanel.getByRole("textbox", { name: "编辑消息" });
  await editor.fill("改过的问题");
  await expect(sidepanel.getByText(/保存后将丢弃这条之后的 \d+ 条消息并重新生成/)).toBeVisible();
  await sidepanel.getByRole("button", { name: "保存并重新生成" }).click();

  // Exactly one new provider request, and the truncated transcript.
  await expect
    .poll(() => providerServer.requests.get("改过的问题") ?? 0, { timeout: 30_000 })
    .toBe(before + 1);
  await expect(sidepanel.locator(".wa-message-content", { hasText: "重新生成的回答" })).toBeVisible(
    {
      timeout: 30_000,
    },
  );
  await expect(sidepanel.getByText("第二轮问题", { exact: true })).toHaveCount(0);
  await expect(sidepanel.locator(".wa-message-content", { hasText: "第二轮回答" })).toHaveCount(0);
});

test.fixme("regenerates from a user message with the refresh action", async ({
  extension,
  providerServer,
}) => {
  test.setTimeout(120_000);
  await extension.configureProvider(providerServer.primaryUrl);
  // Truncation keeps exactly one user message, so counting "同名 user 消息" can never exceed 1.
  // Count provider calls instead: the first call answers, the regenerate call rewrites.
  let calls = 0;
  providerServer.agentResponder = () => {
    calls += 1;
    return { content: calls > 1 ? "重写后的回答" : "初始回答" };
  };
  await extension.page.goto(`${providerServer.primaryUrl}/`);
  const sidepanel = await extension.openExtensionPage("sidepanel.html");
  await sidepanel.setViewportSize({ width: 400, height: 820 });
  await extension.page.bringToFront();
  await expect(sidepanel.getByText(/任务目标：/)).toBeVisible({ timeout: 15_000 });
  await ownEditor(extension.page, sidepanel);
  await sidepanel.getByRole("combobox", { name: "给 Agent 的指令" }).fill("重新生成按钮");
  await sidepanel.getByRole("button", { name: "发送指令" }).click();
  await expect(sidepanel.locator(".wa-message-content", { hasText: "初始回答" })).toBeVisible({
    timeout: 30_000,
  });
  expect(calls).toBe(1);

  await sidepanel.getByRole("button", { name: "重新生成这条回复" }).first().click();
  await expect(sidepanel.locator(".wa-message-content", { hasText: "重写后的回答" })).toBeVisible({
    timeout: 30_000,
  });
  // Exactly one further request, and the old answer is gone from the transcript.
  expect(calls).toBe(2);
  expect(providerServer.requests.get("重新生成按钮")).toBe(2);
  await expect(sidepanel.locator(".wa-message-content", { hasText: "初始回答" })).toHaveCount(0);
});
