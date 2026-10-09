import { expect, test } from "./fixtures/extension";

test.beforeEach(async ({ extension, providerServer }) => {
  await extension.configureProvider(providerServer.primaryUrl);
});
async function ask(extension: import("./fixtures/extension").ExtensionHarness, prompt: string) {
  await extension.page.getByRole("button", { name: "打开 Web Assist" }).click();
  await extension.page.getByRole("textbox", { name: "给 Agent 的指令" }).fill(prompt);
  await extension.page.getByRole("button", { name: "发送指令" }).click();
}
test("validates a durable form, restores it after reload and resumes only the originating task", async ({
  extension,
  providerServer,
}) => {
  providerServer.agentResponder = ({ messages }) =>
    messages.some((m) => m.role === "user" && String(m.content).includes('"requestId"'))
      ? { content: "FORM_RESUMED" }
      : {
          name: "ask_user",
          args: {
            title: "参数确认",
            fields: [
              {
                id: "format",
                type: "single_select",
                label: "格式",
                required: true,
                options: [
                  { value: "json", label: "JSON" },
                  { value: "html", label: "HTML" },
                ],
              },
              { id: "count", type: "number", label: "数量", required: true, min: 1, max: 3 },
              { id: "extra", type: "boolean", label: "附加内容", required: true },
            ],
          },
        };
  await ask(extension, "FORM_REQUEST");
  const card = extension.page.locator(".wa-user-input-card");
  await expect(card.getByRole("heading", { name: "参数确认" })).toBeVisible();
  await expect.poll(() => extension.runStatuses()).toContain("completed");
  const requests = providerServer.modelRequestBodies.length;
  await extension.page.reload();
  await extension.page.getByRole("button", { name: "打开 Web Assist" }).click();
  await expect(card).toBeVisible();
  await card.getByRole("button", { name: "提交并继续" }).click();
  await expect(card.getByText("请填写此项").first()).toBeVisible();
  expect(providerServer.modelRequestBodies.length).toBe(requests);
  await card.getByLabel("格式").selectOption("json");
  await card.getByLabel("数量").fill("2");
  await card.getByLabel("附加内容").selectOption("false");
  await card.getByRole("button", { name: "提交并继续" }).click();
  await expect(extension.page.getByText("FORM_RESUMED", { exact: true })).toBeVisible();
  expect(JSON.stringify(providerServer.modelRequestBodies)).toContain('\\"extra\\":false');
});
test("keeps card tabs, pure local actions and non-password drafts across refresh", async ({
  extension,
  providerServer,
}) => {
  providerServer.agentResponder = ({ messages }) =>
    messages.some((m) => m.role === "user" && String(m.content).includes('"requestId"'))
      ? { content: "CARD_RESUMED" }
      : {
          name: "render_ui",
          args: {
            title: "交互示例",
            fields: [{ id: "note", type: "text", label: "说明" }],
            tabs: [
              { id: "first", label: "第一页", content: "起始" },
              { id: "second", label: "第二页", content: "第二页正文" },
            ],
            actions: [
              { id: "set", label: "使用输入", type: "set_text", source: "note" },
              { id: "next", label: "换一句", type: "cycle_text", texts: ["甲", "乙"] },
              { id: "send", label: "确认选择", type: "submit" },
            ],
          },
        };
  await ask(extension, "CARD_REQUEST");
  const card = extension.page.locator(".wa-user-input-card");
  await expect(card.getByRole("tab", { name: "第一页" })).toHaveAttribute("aria-selected", "true");
  await card.getByLabel("说明", { exact: true }).fill("持久草稿");
  await card.getByRole("tab", { name: "第二页" }).click();
  await expect(card.getByRole("tab", { name: "第二页" })).toHaveAttribute("aria-selected", "true");
  await card.getByRole("button", { name: "使用输入" }).click();
  await expect(card.getByRole("tabpanel")).toHaveText("持久草稿");
  const requests = providerServer.modelRequestBodies.length;
  await extension.page.reload();
  await extension.page.getByRole("button", { name: "打开 Web Assist" }).click();
  await expect(card.getByLabel("说明", { exact: true })).toHaveValue("持久草稿");
  await expect(card.getByRole("tab", { name: "第二页" })).toHaveAttribute("aria-selected", "true");
  await expect(card.getByRole("tabpanel")).toHaveText("持久草稿");
  await card.getByRole("tab", { name: "第二页" }).press("Home");
  await expect(card.getByRole("tab", { name: "第一页" })).toHaveAttribute("aria-selected", "true");
  await card.getByRole("button", { name: "换一句" }).click();
  await expect(card.getByRole("tabpanel")).toHaveText("甲");
  expect(providerServer.modelRequestBodies.length).toBe(requests);
  await card.getByRole("button", { name: "确认选择" }).click();
  await expect(extension.page.getByText("CARD_RESUMED", { exact: true })).toBeVisible();
});
test("fills a synthetic password locally and sends only its provided/filled receipt", async ({
  extension,
  providerServer,
}) => {
  await extension.page.evaluate(() => {
    const input = document.createElement("input");
    input.type = "password";
    input.id = "local-secret";
    input.setAttribute("aria-label", "网页密码");
    document.body.append(input);
  });
  providerServer.agentResponder = ({ messages }) =>
    messages.some((m) => m.role === "user" && String(m.content).includes('"requestId"'))
      ? { content: "PASSWORD_RESUMED" }
      : {
          name: "ask_user",
          args: {
            title: "本地密码",
            fields: [
              {
                id: "secret",
                type: "password",
                label: "密码",
                required: true,
                target: { selector: "#local-secret" },
              },
            ],
          },
        };
  await ask(extension, "PASSWORD_REQUEST");
  const card = extension.page.locator(".wa-user-input-card");
  await expect(card.getByRole("heading", { name: "本地密码" })).toBeVisible();
  await card.getByLabel("密码", { exact: false }).fill("synthetic-local-value");
  await card.getByRole("button", { name: "提交并继续" }).click();
  await expect(extension.page.getByText("PASSWORD_RESUMED", { exact: true })).toBeVisible();
  await expect(extension.page.locator("#local-secret")).toHaveValue("synthetic-local-value");
  expect(JSON.stringify(providerServer.modelRequestBodies)).not.toContain("synthetic-local-value");
  expect(JSON.stringify(await extension.messages())).not.toContain("synthetic-local-value");
  expect(JSON.stringify(providerServer.modelRequestBodies)).toContain('\\"filled\\":true');
});
