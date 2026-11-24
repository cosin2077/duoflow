import { PRODUCT_NAME } from "@web-assist/brand";
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures/extension";
import { stopExtensionWorkerWithoutNavigating } from "./fixtures/worker-lifecycle";

async function expectApprovalTool(page: Page, name: string) {
  const prompt = page.locator(".wa-approval-prompt:visible");
  await expect(prompt).toBeVisible();
  const tool = prompt.getByText(new RegExp(`工具：${name} ·`, "u"));
  if (!(await tool.isVisible())) await prompt.getByText("技术信息", { exact: true }).click();
  await expect(tool).toBeVisible();
}

function receipt(content: unknown): Record<string, unknown> {
  if (typeof content !== "string") return {};
  try {
    const value = JSON.parse(content) as Record<string, unknown>;
    return typeof value.payload === "string" ? receipt(value.payload) : value;
  } catch {
    return { error: content };
  }
}

test("reuses explicit Main manager consent across scopes, actions, runs and Worker restart, then expires on refresh", async ({
  extension,
  providerServer,
}) => {
  await extension.configureProvider(providerServer.primaryUrl);
  providerServer.agentResponder = ({ prompt, messages }) => {
    if (!["SESSION_MANAGER_A", "SESSION_MANAGER_B", "SESSION_MANAGER_C"].includes(prompt))
      return undefined;
    const index = messages.findLastIndex(
      (message) => message.role === "user" && message.content === prompt,
    );
    const results = messages
      .slice(index + 1)
      .filter((message) => message.role === "tool")
      .map((message) => receipt(message.content));
    const step = results.length;
    if (prompt === "SESSION_MANAGER_A") {
      if (step === 0)
        return { name: "manage_system_prompt", args: { action: "get", scope: "global" } };
      if (step === 1)
        return {
          name: "manage_system_prompt",
          args: {
            action: "update",
            scope: "global",
            content: "fixture global A",
            expectedVersion: results[0]?.version,
          },
        };
      if (step === 2)
        return { name: "manage_system_prompt", args: { action: "get", scope: "site" } };
      if (step === 3)
        return {
          name: "manage_system_prompt",
          args: {
            action: "set",
            scope: "site",
            content: "fixture site A",
            expectedVersion: results[2]?.version,
          },
        };
      if (step === 4)
        return { name: "manage_system_prompt", args: { action: "get", scope: "global" } };
      if (step === 5)
        return {
          name: "manage_system_prompt",
          args: { action: "delete", scope: "global", expectedVersion: results[4]?.version },
        };
    } else {
      if (step === 0)
        return { name: "manage_system_prompt", args: { action: "get", scope: "global" } };
      if (step === 1)
        return {
          name: "manage_system_prompt",
          args: {
            action: "update",
            scope: "global",
            content: `fixture global ${prompt}`,
            expectedVersion: results[0]?.version,
          },
        };
    }
    return { content: `${prompt} done` };
  };
  const page = extension.page;
  try {
    await page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
    const send = async (prompt: string) => {
      await page.getByRole("combobox", { name: "给 Agent 的指令" }).fill(prompt);
      await page.getByRole("button", { name: "发送指令" }).click();
    };
    await send("SESSION_MANAGER_A");
    const allow = page.getByRole("button", { name: "本会话允许", exact: true });
    await expect(allow).toBeVisible();
    await allow.evaluate((button: HTMLButtonElement) => button.click());
    expect(
      (await extension.rpc<{ extensions: { systemPrompt?: string } }>("settings.get", {}))
        .extensions.systemPrompt,
    ).toBe("");
    expect(
      (await extension.toolCalls("manage_system_prompt")).filter((call) => call.approvalGrantId),
    ).toHaveLength(0);
    await allow.click();
    await expect(page.getByText("SESSION_MANAGER_A done", { exact: true })).toBeVisible();
    const approved = (await extension.toolCalls("manage_system_prompt")).filter(
      (call) => call.approvalGrantId,
    );
    expect(approved).toHaveLength(3);
    expect(approved.every((call) => call.status === "committed")).toBe(true);
    expect(new Set(approved.map((call) => call.approvalGrantId)).size).toBe(3);
    const nonce = await page.evaluate(() => {
      const value = crypto.randomUUID();
      Reflect.set(window, "managerApprovalFixtureNonce", value);
      return value;
    });
    await stopExtensionWorkerWithoutNavigating(extension);
    await send("SESSION_MANAGER_B");
    await expect(page.getByText("SESSION_MANAGER_B done", { exact: true })).toBeVisible();
    expect(await page.evaluate(() => Reflect.get(window, "managerApprovalFixtureNonce"))).toBe(
      nonce,
    );
    expect(
      (await extension.toolCalls("manage_system_prompt")).filter((call) => call.approvalGrantId),
    ).toHaveLength(4);
    await page.reload();
    await page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
    await send("SESSION_MANAGER_C");
    await expect(page.getByRole("button", { name: "本会话允许", exact: true })).toBeVisible();
    expect(
      (await extension.rpc<{ extensions: { systemPrompt?: string } }>("settings.get", {}))
        .extensions.systemPrompt,
    ).toBe("fixture global SESSION_MANAGER_B");
    await page.getByRole("button", { name: "拒绝", exact: true }).click();
    await expect(page.getByText("SESSION_MANAGER_C done", { exact: true })).toBeVisible();
    expect(
      (await extension.rpc<{ extensions: { systemPrompt?: string } }>("settings.get", {}))
        .extensions.systemPrompt,
    ).toBe("fixture global SESSION_MANAGER_B");
  } finally {
    delete providerServer.agentResponder;
  }
});

test("expires SidePanel manager consent when its approving UI closes and keeps other tools separate", async ({
  extension,
  providerServer,
}) => {
  await extension.configureProvider(providerServer.primaryUrl);
  providerServer.agentResponder = ({ prompt, messages }) => {
    if (!["SIDE_MANAGER_A", "SIDE_MANAGER_B"].includes(prompt)) return undefined;
    const index = messages.findLastIndex(
      (message) => message.role === "user" && message.content === prompt,
    );
    const results = messages
      .slice(index + 1)
      .filter((message) => message.role === "tool")
      .map((message) => receipt(message.content));
    if (results.length === 0)
      return { name: "manage_system_prompt", args: { action: "get", scope: "site" } };
    if (results.length === 1)
      return {
        name: "manage_system_prompt",
        args: {
          action: "update",
          scope: "site",
          content: prompt,
          expectedVersion: results[0]?.version,
        },
      };
    if (results.length === 2)
      return {
        name: "create_file",
        args: { filename: "separate.txt", content: "separate tool fixture" },
      };
    return { content: `${prompt} done` };
  };
  const panel = await extension.openExtensionPage("sidepanel.html");
  try {
    await panel.getByRole("button", { name: "更多对话操作" }).click();
    await panel.getByRole("menuitem", { name: "任务", exact: true }).click();
    await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
    const send = async (prompt: string) => {
      await extension.page.getByRole("combobox", { name: "给 Agent 的指令" }).fill(prompt);
      await extension.page.getByRole("button", { name: "发送指令" }).click();
    };
    await send("SIDE_MANAGER_A");
    await expect(panel.getByRole("button", { name: "本会话允许", exact: true })).toBeVisible();
    await panel.getByRole("button", { name: "本会话允许", exact: true }).click();
    await expectApprovalTool(panel, "create_file");
    await expect(panel.getByRole("button", { name: "批准并继续", exact: true })).toBeVisible();
    await expect(panel.getByRole("button", { name: "本会话允许", exact: true })).toHaveCount(0);
    await panel.getByRole("button", { name: "批准并继续", exact: true }).click();
    await expect(extension.page.getByText("SIDE_MANAGER_A done", { exact: true })).toBeVisible();
    await panel.close();
    await send("SIDE_MANAGER_B");
    await expect(
      extension.page.getByRole("button", { name: "本会话允许", exact: true }),
    ).toBeVisible();
    await extension.page.getByRole("button", { name: "拒绝", exact: true }).click();
    await expectApprovalTool(extension.page, "create_file");
    await expect(
      extension.page.getByRole("button", { name: "批准并继续", exact: true }),
    ).toBeVisible();
    await extension.page.getByRole("button", { name: "拒绝", exact: true }).click();
    await expect(extension.page.getByText("SIDE_MANAGER_B done", { exact: true })).toBeVisible();
  } finally {
    if (!panel.isClosed()) await panel.close();
    delete providerServer.agentResponder;
  }
});

test("keeps managers separate and expires consent when Main switches away and back", async ({
  extension,
  providerServer,
}) => {
  await extension.configureProvider(providerServer.primaryUrl);
  providerServer.agentResponder = ({ prompt, messages }) => {
    if (!["MANAGER_SWITCH_A", "MANAGER_SWITCH_B"].includes(prompt)) return undefined;
    const index = messages.findLastIndex(
      (message) => message.role === "user" && message.content === prompt,
    );
    const results = messages
      .slice(index + 1)
      .filter((message) => message.role === "tool")
      .map((message) => receipt(message.content));
    if (results.length === 0)
      return { name: "manage_system_prompt", args: { action: "get", scope: "global" } };
    if (results.length === 1)
      return {
        name: "manage_system_prompt",
        args: {
          action: "update",
          scope: "global",
          content: prompt,
          expectedVersion: results[0]?.version,
        },
      };
    if (prompt === "MANAGER_SWITCH_A" && results.length === 2)
      return {
        name: "manage_skills",
        args: {
          action: "create",
          scope: "global",
          skill: {
            name: "separate_manager",
            description: "fixture guide",
            steps: [{ instruction: "read the title" }],
          },
        },
      };
    return { content: `${prompt} done` };
  };
  const page = extension.page;
  const send = async (prompt: string) => {
    await page.getByRole("combobox", { name: "给 Agent 的指令" }).fill(prompt);
    await page.getByRole("button", { name: "发送指令" }).click();
  };
  try {
    await page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
    await send("MANAGER_SWITCH_A");
    await page.getByRole("button", { name: "本会话允许", exact: true }).click();
    await expectApprovalTool(page, "manage_skills");
    expect(
      (await extension.toolCalls("manage_skills")).every((call) => !call.approvalGrantId),
    ).toBe(true);
    await page.getByRole("button", { name: "拒绝", exact: true }).click();
    await expect(page.getByText("MANAGER_SWITCH_A done", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "工作台", exact: true }).click();
    await page.getByRole("button", { name: /^会话操作：/u }).click();
    await page.getByRole("menuitem", { name: /^重命名 /u }).click();
    const title = "管理许可切换验收";
    await page.getByRole("textbox", { name: "重命名会话" }).fill(title);
    await page.getByRole("button", { name: "保存会话名称" }).click();
    await page.getByRole("button", { name: "关闭工作台" }).click();
    await page.getByRole("button", { name: "新建会话" }).click();
    await page.getByRole("button", { name: "工作台", exact: true }).click();
    await page.getByRole("menuitem", { name: `切换到 ${title}`, exact: true }).click();
    await send("MANAGER_SWITCH_B");
    await expectApprovalTool(page, "manage_system_prompt");
    expect(
      (await extension.rpc<{ extensions: { systemPrompt?: string } }>("settings.get", {}))
        .extensions.systemPrompt,
    ).toBe("MANAGER_SWITCH_A");
    await page.getByRole("button", { name: "拒绝", exact: true }).click();
    await expect(page.getByText("MANAGER_SWITCH_B done", { exact: true })).toBeVisible();
    expect(
      (await extension.toolCalls("manage_system_prompt")).filter((call) => call.approvalGrantId),
    ).toHaveLength(1);
  } finally {
    delete providerServer.agentResponder;
  }
});
