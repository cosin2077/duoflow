import { PRODUCT_NAME } from "@web-assist/brand";
import { expect, test } from "./fixtures/extension";
import { openOptionsCategory } from "./fixtures/options-navigation";

test("isolates Tools, guides and Prompt through real approvals, reload and protected history", async ({
  extension,
  providerServer,
}) => {
  await extension.configureProvider(providerServer.primaryUrl);
  const snapshot = await extension.rpc<{
    extensions: Record<string, unknown>;
    agent: Record<string, unknown>;
  }>("settings.get", {});
  const secret = "fixture-private-management-value";
  await extension.rpc("settings.extensions.save", {
    settings: {
      ...snapshot.extensions,
      systemPrompt: "original global instructions",
      globalToolsRaw: JSON.stringify([
        {
          name: "fixture_tool",
          description: "Fixture Tool",
          runtime: "page",
          connectOrigins: [],
          implementation: `async args => { const token='${secret}'; return args.value; }`,
          parameters: { type: "object", properties: {}, additionalProperties: false },
        },
      ]),
    },
  });
  // Full access remains subject to individual extension mutation approval.
  await extension.rpc("settings.agent.save", {
    settings: { ...snapshot.agent, fullAccessEnabled: true },
  });
  const receipts: Record<string, unknown>[] = [];
  providerServer.agentResponder = ({ prompt, messages }) => {
    if (prompt !== "MANAGEMENT_DOMAINS") return undefined;
    const toolMessages = messages.filter((message) => message.role === "tool");
    const rawResponses = toolMessages.map((message) => {
      try {
        return JSON.parse(String(message.content)) as Record<string, unknown>;
      } catch {
        return {};
      }
    });
    const responses = rawResponses.map((value) => {
      if (value.__wa_message && typeof value.payload === "string") {
        try {
          return JSON.parse(value.payload) as Record<string, unknown>;
        } catch {
          return {};
        }
      }
      return value;
    });
    const step = responses.length;
    if (rawResponses.length > 0) receipts.splice(0, receipts.length, ...rawResponses);
    if (step === 0)
      return {
        name: "manage_tools",
        args: { action: "get", scope: "global", name: "fixture_tool", view: "source" },
      };
    const tool = responses[0];
    if (step === 1) {
      if (
        !tool ||
        typeof tool.version !== "number" ||
        typeof tool.revision !== "string" ||
        typeof tool.sourceEditToken !== "string" ||
        typeof tool.implementation !== "string"
      )
        return { error: "Tool source result is incomplete" };
      return {
        name: "manage_tools",
        args: {
          action: "update",
          scope: "global",
          name: "fixture_tool",
          expectedVersion: tool.version,
          expectedRevision: tool.revision,
          sourceEditToken: tool.sourceEditToken,
          changes: { implementation: tool.implementation.replace("args.value", "args.value + 1") },
        },
      };
    }
    if (step === 2)
      return {
        name: "manage_skills",
        args: {
          action: "create",
          scope: "global",
          skill: {
            name: "fixture_guide",
            description: "检查页面",
            steps: [{ action: "verify", instruction: "确认结果" }],
          },
        },
      };
    if (step === 3)
      return {
        name: "manage_skills",
        args: { action: "get", scope: "global", name: "fixture_guide" },
      };
    if (step === 4) return { name: "manage_system_prompt", args: { action: "get", scope: "site" } };
    if (step === 5) {
      const sitePrompt = responses[4];
      if (!sitePrompt || typeof sitePrompt.version !== "string")
        return { error: "Site Prompt version is missing" };
      return {
        name: "manage_system_prompt",
        args: {
          action: "update",
          scope: "site",
          content: "new site instructions",
          expectedVersion: sitePrompt.version,
        },
      };
    }
    return { content: "三分区管理完成" };
  };
  try {
    await extension.page.goto(`${providerServer.primaryUrl}/basic`);
    await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
    await extension.page
      .getByRole("combobox", { name: "给 Agent 的指令" })
      .fill("MANAGEMENT_DOMAINS");
    await extension.page.getByRole("button", { name: "发送指令" }).click();
    for (let approval = 0; approval < 3; approval++) {
      const approve = extension.page.getByRole("button", { name: "批准并继续" });
      await expect(
        approve,
        `approval ${approval}, receipts ${JSON.stringify(receipts)}`,
      ).toBeVisible();
      await approve.click();
      const toolName = ["manage_tools", "manage_skills", "manage_system_prompt"][approval];
      if (!toolName) throw new Error("missing approval stage");
      await expect
        .poll(async () =>
          (await extension.toolCalls(toolName))
            .filter((call) => call.approvalGrantId)
            .map(({ status, observation }) => ({ status, observation })),
        )
        .toContainEqual(expect.objectContaining({ status: "committed" }));
    }
    await expect(extension.page.getByText("三分区管理完成", { exact: true })).toBeVisible();
    expect(JSON.stringify(receipts)).not.toContain(secret);
    const saved = await extension.rpc<{
      extensions: {
        globalToolsRaw: string;
        systemPrompt: string;
        sitePrompts: Record<string, string>;
      };
    }>("settings.get", {});
    expect(saved.extensions.globalToolsRaw).toContain(secret);
    expect(saved.extensions.globalToolsRaw).toContain("args.value + 1");
    expect(saved.extensions.systemPrompt).toBe("original global instructions");
    expect(saved.extensions.sitePrompts[new URL(providerServer.primaryUrl).host]).toBe(
      "new site instructions",
    );
    const calls = await extension.toolCalls("manage_tools");
    expect(calls).toHaveLength(2);
    expect(JSON.stringify(calls)).not.toContain(secret);
    const storagePage = await extension.openExtensionPage("options.html");
    const messages = await storagePage.evaluate(async () => {
      const database = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open("web-assist");
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      try {
        return await new Promise<unknown[]>((resolve, reject) => {
          const request = database.transaction("messages").objectStore("messages").getAll();
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error);
        });
      } finally {
        database.close();
      }
    });
    expect(JSON.stringify(messages)).not.toContain(secret);
    await storagePage.close();
    await extension.page.reload();
    await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
    await expect(extension.page.getByText("三分区管理完成", { exact: true })).toBeVisible();
  } finally {
    delete providerServer.agentResponder;
  }
});

test("keeps five editable domains separate and rejects stale Skills editors", async ({
  extension,
}) => {
  const snapshot = await extension.rpc<{ extensions: Record<string, unknown> }>("settings.get", {});
  const originalTool = [
    {
      name: "retained_tool",
      description: "Retained",
      implementation: "async()=>1",
      runtime: "page",
      connectOrigins: [],
    },
  ];
  await extension.rpc("settings.extensions.save", {
    settings: {
      ...snapshot.extensions,
      globalToolsRaw: JSON.stringify(originalTool),
      systemPrompt: "retained global prompt",
    },
  });
  const options = await extension.openExtensionPage("options.html");
  const other = await extension.openExtensionPage("options.html");
  try {
    await openOptionsCategory(options, "自定义扩展");
    await openOptionsCategory(other, "自定义扩展");
    const navigation = options.getByRole("navigation", { name: "扩展配置导航" });
    await expect(navigation).toBeVisible();
    expect(await navigation.getByRole("button").allTextContents()).toEqual([
      "Tools",
      "Skills",
      "System Prompt",
      "JS 脚本",
      "记忆",
    ]);
    const guides = [
      {
        type: "guide",
        name: "review_page",
        description: "Review",
        steps: [{ action: "verify", instruction: "Read status" }],
        status: "draft",
      },
    ];
    await other
      .getByRole("textbox", { name: "全局Skills JSON" })
      .fill(JSON.stringify([{ ...guides[0], description: "stale edit" }]));
    await expect(other.getByRole("button", { name: "保存全局Skills" })).toBeEnabled();
    await options.getByRole("textbox", { name: "全局Skills JSON" }).fill(JSON.stringify(guides));
    options.once("dialog", async (dialog) => dialog.accept());
    await options.getByRole("button", { name: "保存全局Skills" }).click();
    await expect(options.getByRole("status").filter({ hasText: "指南已保存" })).toBeVisible();
    const saved = await extension.rpc<{ raw: string; revision: string }>("settings.skills.load", {
      scope: "global",
    });
    expect(JSON.parse(saved.raw)[0]).toMatchObject({ name: "review_page", status: "draft" });
    await other
      .getByRole("textbox", { name: "全局Skills JSON" })
      .fill(JSON.stringify([{ ...guides[0], description: "stale edit" }]));
    other.once("dialog", async (dialog) => dialog.accept());
    await other.getByRole("button", { name: "保存全局Skills" }).click();
    await expect(other.getByRole("status").filter({ hasText: "已被其他页面修改" })).toBeVisible();
    expect(await extension.rpc("settings.skills.load", { scope: "global" })).toEqual(saved);
    expect(await extension.rpc("settings.get", {})).toMatchObject({
      extensions: {
        globalToolsRaw: JSON.stringify(originalTool),
        systemPrompt: "retained global prompt",
      },
    });
    await options.reload();
    await openOptionsCategory(options, "自定义扩展");
    await expect(options.getByRole("textbox", { name: "全局Skills JSON" })).toContainText(
      "review_page",
    );
  } finally {
    await other.close();
    await options.close();
  }
});
