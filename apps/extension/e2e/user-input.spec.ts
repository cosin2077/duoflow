import { PRODUCT_NAME } from "@web-assist/brand";
import { expect, test } from "./fixtures/extension";
import { stopExtensionWorkerWithoutNavigating } from "./fixtures/worker-lifecycle";

test.beforeEach(async ({ extension, providerServer }) => {
  await extension.configureProvider(providerServer.primaryUrl);
});
async function ask(extension: import("./fixtures/extension").ExtensionHarness, prompt: string) {
  await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
  await extension.page.getByRole("combobox", { name: "给 Agent 的指令" }).fill(prompt);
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
  await card.evaluate((root) => {
    root
      .querySelector("form")
      ?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    root.querySelector<HTMLButtonElement>("button")?.click();
  });
  await expect(card.getByText("请填写此项")).toHaveCount(0);
  expect(providerServer.modelRequestBodies.length).toBe(requests);
  await extension.page.reload();
  await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
  await expect(card).toBeVisible();
  await card.getByRole("button", { name: "提交并继续" }).click();
  await expect(card.getByText("请填写此项").first()).toBeVisible();
  expect(providerServer.modelRequestBodies.length).toBe(requests);
  await card.getByRole("radio", { name: "JSON", exact: true }).check();
  await card.getByLabel("数量").fill("2");
  await card.getByRole("radio", { name: "否", exact: true }).check();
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
  await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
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
  const passwordHost = card.locator('[data-password-field="secret"]');
  expect(await passwordHost.evaluate((host) => host.shadowRoot)).toBeNull();
  await passwordHost.click();
  await extension.page.keyboard.type("synthetic-local-value");
  await card.getByRole("button", { name: "提交并继续" }).click();
  await expect(extension.page.getByText("PASSWORD_RESUMED", { exact: true })).toBeVisible();
  await expect(extension.page.locator("#local-secret")).toHaveValue("synthetic-local-value");
  expect(JSON.stringify(providerServer.modelRequestBodies)).not.toContain("synthetic-local-value");
  expect(JSON.stringify(await extension.messages())).not.toContain("synthetic-local-value");
  expect(JSON.stringify(providerServer.modelRequestBodies)).toContain('\\"filled\\":true');
});

test("refuses a second password target mutated by the first field's page event", async ({
  extension,
  providerServer,
}) => {
  await extension.page.evaluate(() => {
    const first = document.createElement("input"),
      second = document.createElement("input");
    first.id = "password-one";
    second.id = "password-two";
    first.type = "password";
    second.type = "password";
    document.body.append(first, second);
    first.addEventListener(
      "input",
      () => {
        second.type = "text";
      },
      { once: true },
    );
  });
  providerServer.agentResponder = ({ messages }) =>
    messages.some((m) => m.role === "user" && String(m.content).includes('"requestId"'))
      ? { content: "MULTI_RESUMED" }
      : {
          name: "ask_user",
          args: {
            title: "两项本地填写",
            fields: [
              {
                id: "first",
                type: "password",
                label: "第一项",
                required: true,
                target: { selector: "#password-one" },
              },
              {
                id: "second",
                type: "password",
                label: "第二项",
                required: true,
                target: { selector: "#password-two" },
              },
            ],
          },
        };
  await ask(extension, "MULTI_PASSWORD_REQUEST");
  const card = extension.page.locator(".wa-user-input-card");
  await expect(card.getByRole("heading", { name: "两项本地填写" })).toBeVisible();
  for (const [id, value] of [
    ["first", "synthetic-first"],
    ["second", "synthetic-second"],
  ]) {
    await card.locator(`[data-password-field="${id}"]`).click();
    await extension.page.keyboard.type(value ?? "");
  }
  const requests = providerServer.modelRequestBodies.length;
  await card.getByRole("button", { name: "提交并继续" }).click();
  await expect(card.getByRole("alert")).toContainText("密码目标");
  await expect(extension.page.locator("#password-two")).toHaveAttribute("type", "text");
  await expect(extension.page.locator("#password-two")).toHaveValue("");
  expect(providerServer.modelRequestBodies.length).toBe(requests);
  expect(JSON.stringify(await extension.messages())).not.toContain("synthetic-second");
});

test("keeps an unanswered component through a real Worker stop and resumes it once", async ({
  extension,
  providerServer,
}) => {
  providerServer.agentResponder = ({ messages }) =>
    messages.some((m) => m.role === "user" && String(m.content).includes('"requestId"'))
      ? { content: "WORKER_INPUT_RESUMED" }
      : {
          name: "ask_user",
          args: {
            title: "Worker恢复参数",
            fields: [{ id: "note", type: "text", label: "备注", required: true }],
          },
        };
  await ask(extension, "WORKER_INPUT_REQUEST");
  const card = extension.page.locator(".wa-user-input-card");
  await expect(card.getByRole("heading", { name: "Worker恢复参数" })).toBeVisible();
  await expect.poll(() => extension.runStatuses()).toContain("completed");
  await stopExtensionWorkerWithoutNavigating(extension);
  await extension.rpc("settings.get", {});
  await card.getByLabel("备注").fill("恢复后的答案");
  await card.getByRole("button", { name: "提交并继续" }).click();
  await expect(extension.page.getByText("WORKER_INPUT_RESUMED", { exact: true })).toBeVisible();
  expect(
    (await extension.messages()).filter((m) => m.content.startsWith('{"requestId":')),
  ).toHaveLength(1);
});

test("renders and resumes structured input within the originating Inline conversation", async ({
  extension,
  providerServer,
}) => {
  providerServer.agentResponder = ({ messages }) =>
    messages.some((m) => m.role === "user" && String(m.content).includes('"requestId"'))
      ? { content: "INLINE_INPUT_RESUMED" }
      : {
          name: "ask_user",
          args: {
            title: "Inline参数",
            fields: [{ id: "subject", type: "text", label: "主题", required: true }],
          },
        };
  const heading = extension.page.locator("h1"),
    bounds = await heading.boundingBox();
  if (!bounds) throw new Error("fixture heading missing");
  await extension.page.mouse.move(bounds.x + 3, bounds.y + bounds.height / 2);
  await extension.page.mouse.down();
  await extension.page.mouse.move(bounds.x + bounds.width - 3, bounds.y + bounds.height / 2, {
    steps: 8,
  });
  await extension.page.mouse.up();
  await extension.page.getByRole("button", { name: "问 Agent" }).click();
  const inline = extension.page.getByRole("dialog", { name: "Inline Agent" });
  await inline.getByRole("combobox", { name: "围绕选区提问" }).fill("INLINE_INPUT_REQUEST");
  await inline.getByRole("button", { name: "发送 Inline 问题" }).click();
  const card = inline.locator(".wa-user-input-card");
  await expect(card.getByRole("heading", { name: "Inline参数" })).toBeVisible();
  await card.getByLabel("主题").fill("选区研究");
  await card.getByRole("button", { name: "提交并继续" }).click();
  await expect(inline.getByText("INLINE_INPUT_RESUMED", { exact: true })).toBeVisible();
});
