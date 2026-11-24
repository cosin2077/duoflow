import { PRODUCT_NAME } from "@web-assist/brand";
import { expect, test } from "./fixtures/extension";
import { reserveRegionAcceptanceRunner } from "./fixtures/region-runner";

test.beforeEach(async ({ extension }) => {
  const check = await reserveRegionAcceptanceRunner(extension, "playwright-live-wxt-dev");
  await check();
});

test("requires a user grant before autonomous cookie reveal", async ({
  extension,
  providerServer,
}) => {
  await extension.configureProvider(providerServer.primaryUrl);
  const settings = await extension.rpc<{ agent: Record<string, unknown> }>("settings.get", {});
  await extension.rpc("settings.agent.save", {
    settings: {
      ...settings.agent,
      executionMode: "autonomous",
      defaultConversationExecutionMode: "autonomous",
      fullAccessEnabled: true,
    },
  });

  const request = "BUILTIN_TOOLS_COOKIE_REVEAL";
  providerServer.agentResponder = ({ prompt }) =>
    prompt === request
      ? { name: "manage_cookies", args: { action: "list", reveal: true } }
      : undefined;

  try {
    await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
    await extension.page.getByRole("combobox", { name: "给 Agent 的指令" }).fill(request);
    await extension.page.getByRole("button", { name: "发送指令" }).click();

    await expect(extension.page.getByRole("heading", { name: "Agent 请求权限" })).toBeVisible();
    await expect
      .poll(async () => (await extension.toolCalls("manage_cookies"))[0]?.status)
      .toBe("planned");
    expect((await extension.toolCalls("manage_cookies"))[0]?.observation).toBeUndefined();
  } finally {
    delete providerServer.agentResponder;
  }
});

test("submits notify_user through the native browser tool and reports its notification ID", async ({
  extension,
  providerServer,
}) => {
  await extension.configureProvider(providerServer.primaryUrl);
  const settings = await extension.rpc<{ agent: Record<string, unknown> }>("settings.get", {});
  await extension.rpc("settings.agent.save", {
    settings: {
      ...settings.agent,
      executionMode: "autonomous",
      defaultConversationExecutionMode: "autonomous",
      fullAccessEnabled: false,
    },
  });

  const request = "BUILTIN_TOOLS_NOTIFY_USER";
  const title = "Web Assist fixture notification";
  providerServer.agentResponder = ({ prompt, messages }) => {
    if (prompt !== request) return undefined;
    const userIndex = messages.findLastIndex(
      (message) => message.role === "user" && message.content === request,
    );
    const hasToolResult = messages.slice(userIndex + 1).some(({ role }) => role === "tool");
    return hasToolResult
      ? { content: "Fixture notification submitted" }
      : { name: "notify_user", args: { title, text: "本地验收通知" } };
  };

  try {
    await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
    await extension.page.getByRole("combobox", { name: "给 Agent 的指令" }).fill(request);
    await extension.page.getByRole("button", { name: "发送指令" }).click();

    await expect
      .poll(async () => {
        const calls = await extension.toolCalls("notify_user");
        return calls.find((call) => call.status === "committed")?.observation;
      })
      .toContain('"status":"submitted"');
    const notificationCall = (await extension.toolCalls("notify_user")).find(
      (call) => call.status === "committed",
    );
    if (!notificationCall?.observation) throw new Error("notify_user did not return a receipt");
    const receipt = JSON.parse(notificationCall.observation) as { notificationId: string };
    const worker = await extension.worker();
    await expect
      .poll(() =>
        worker.evaluate(async (id) => {
          const notifications = await chrome.notifications.getAll();
          return Object.hasOwn(notifications, id);
        }, receipt.notificationId),
      )
      .toBe(true);
    await worker.evaluate(async (id) => chrome.notifications.clear(id), receipt.notificationId);
  } finally {
    delete providerServer.agentResponder;
  }
});
