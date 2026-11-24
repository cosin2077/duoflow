import { PRODUCT_NAME } from "@web-assist/brand";
import { expect, test } from "./fixtures/extension";
import { reserveRegionAcceptanceRunner } from "./fixtures/region-runner";

const acceptanceBackend = process.env.WEB_ASSIST_E2E_EXTENSION_PATH?.endsWith("chrome-mv3-dev")
  ? "playwright-live-wxt-dev"
  : "playwright-live-wxt-production";

test.beforeEach(async ({ extension }) => {
  const check = await reserveRegionAcceptanceRunner(extension, acceptanceBackend);
  await check();
});

test("creates an approved structured UI, gates synthetic actions, serializes clicks, and cleans up", async ({
  extension,
  providerServer,
}) => {
  await extension.configureProvider(providerServer.primaryUrl);
  const settings = await extension.rpc<{
    capabilities: Record<string, unknown>;
    agent: Record<string, unknown>;
  }>("settings.get", {});
  await extension.rpc("settings.capabilities.save", {
    settings: { ...settings.capabilities, domToolsEnabled: true },
  });
  await extension.rpc("settings.agent.save", {
    settings: {
      ...settings.agent,
      executionMode: "guarded",
      defaultConversationExecutionMode: "guarded",
      fullAccessEnabled: false,
    },
  });

  const marker = `structured-ui-${crypto.randomUUID()}`;
  providerServer.agentResponder = ({ prompt, messages }) => {
    if (prompt !== "STRUCTURED_UI_ACCEPTANCE") return undefined;
    const userIndex = messages.findLastIndex(
      (message) => message.role === "user" && message.content === "STRUCTURED_UI_ACCEPTANCE",
    );
    const toolResults = messages.slice(userIndex + 1).filter(({ role }) => role === "tool");
    if (toolResults.length === 0) {
      return {
        name: "create_ui",
        args: {
          spec: {
            tag: "section",
            id: `${marker}-root`,
            text: "Approved page controls",
            children: [
              {
                tag: "button",
                id: `${marker}-run`,
                text: "Run bounded page wait",
                on: {
                  click: {
                    type: "run_tool",
                    name: "wait",
                    args: { ms: 1_000 },
                  },
                },
              },
            ],
          },
        },
      };
    }
    return { hold: true, progress: "Structured UI is waiting for its local action" };
  };

  try {
    await extension.page.goto(`${providerServer.primaryUrl}/basic`);
    await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
    await extension.page
      .getByRole("combobox", { name: "给 Agent 的指令" })
      .fill("STRUCTURED_UI_ACCEPTANCE");
    await extension.page.getByRole("button", { name: "发送指令" }).click();

    await expect(extension.page.getByRole("button", { name: "批准并继续" })).toBeVisible();
    await extension.page.getByRole("button", { name: "批准并继续" }).click();

    const section = extension.page.locator(`#${marker}-root`);
    const action = extension.page.locator(`#${marker}-run`);
    await expect(section).toContainText("Approved page controls");
    await expect.poll(() => extension.runStatuses()).toContain("waiting_model");

    await action.evaluate((button) => {
      if (!(button instanceof HTMLElement)) throw new Error("Expected a page UI button");
      button.click();
    });
    await expect.poll(() => extension.toolCalls("wait")).toHaveLength(0);

    const bounds = await action.boundingBox();
    if (!bounds) throw new Error("Structured UI action button is not visible");
    await extension.page.mouse.click(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
    await expect(action).toBeDisabled();
    await expect(action).toHaveAttribute("aria-busy", "true");
    await extension.page.mouse.click(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
    await expect
      .poll(
        async () =>
          (await extension.toolCalls("wait")).filter(({ status }) => status === "committed").length,
      )
      .toBe(1);
    await expect(action).toBeEnabled();
    await expect(action).not.toHaveAttribute("aria-busy", "true");

    await extension.page.getByRole("button", { name: "停止任务", exact: true }).click();
    await extension.page
      .getByRole("alertdialog", { name: "停止当前任务？" })
      .getByRole("button", { name: "确认停止", exact: true })
      .click();
    await expect(section).toHaveCount(0);
  } finally {
    delete providerServer.agentResponder;
  }
});

test("rebinds the active Agent run after a structured UI navigates to a new document", async ({
  extension,
  providerServer,
}) => {
  await extension.configureProvider(providerServer.primaryUrl);
  const settings = await extension.rpc<{
    capabilities: Record<string, unknown>;
    agent: Record<string, unknown>;
  }>("settings.get", {});
  await extension.rpc("settings.capabilities.save", {
    settings: { ...settings.capabilities, domToolsEnabled: true },
  });
  await extension.rpc("settings.agent.save", {
    settings: {
      ...settings.agent,
      executionMode: "guarded",
      defaultConversationExecutionMode: "guarded",
      fullAccessEnabled: false,
    },
  });

  const marker = `structured-ui-nav-${crypto.randomUUID()}`;
  const destination = new URL(`/basic?ui-navigation=${marker}`, providerServer.primaryUrl).href;
  providerServer.agentResponder = ({ prompt, messages }) => {
    if (prompt !== "STRUCTURED_UI_NAVIGATION") return undefined;
    const userIndex = messages.findLastIndex(
      (message) => message.role === "user" && message.content === "STRUCTURED_UI_NAVIGATION",
    );
    const toolResults = messages.slice(userIndex + 1).filter(({ role }) => role === "tool");
    if (toolResults.length === 0) {
      return {
        name: "create_ui",
        args: {
          spec: {
            tag: "button",
            id: `${marker}-navigate`,
            text: "Continue on the next page",
            on: { click: { type: "navigate", url: destination } },
          },
        },
      };
    }
    return { hold: true, progress: "Waiting for the page UI navigation" };
  };

  try {
    await extension.page.goto(`${providerServer.primaryUrl}/basic`);
    await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
    await extension.page
      .getByRole("combobox", { name: "给 Agent 的指令" })
      .fill("STRUCTURED_UI_NAVIGATION");
    await extension.page.getByRole("button", { name: "发送指令" }).click();
    await expect(extension.page.getByRole("button", { name: "批准并继续" })).toBeVisible();
    await extension.page.getByRole("button", { name: "批准并继续" }).click();
    await expect(extension.page.locator(`#${marker}-navigate`)).toBeVisible();

    const [initialRun] = await extension.rpc<Array<{ id: string }>>("run.list", {});
    if (!initialRun) throw new Error("Structured UI run was not created");
    const before = await extension.rpc<{
      run: { id: string; status: string; target?: { documentId?: string; url?: string } };
    }>("agent.get", { runId: initialRun.id });
    expect(before.run.status).toBe("waiting_model");
    const originalDocumentId = before.run.target?.documentId;
    if (!originalDocumentId) throw new Error("Initial document binding is missing");

    await Promise.all([
      extension.page.waitForURL(destination),
      extension.page.getByRole("button", { name: "Continue on the next page" }).click(),
    ]);
    await expect
      .poll(() =>
        extension.rpc<{
          run: { id: string; status: string; target?: { documentId?: string; url?: string } };
        }>("agent.get", { runId: initialRun.id }),
      )
      .toMatchObject({ run: { status: "waiting_model", target: { url: destination } } });
    const rebound = await extension.rpc<{
      run: { id: string; status: string; target?: { documentId?: string; url?: string } };
    }>("agent.get", { runId: initialRun.id });
    expect(rebound.run.target?.documentId).not.toBe(originalDocumentId);

    await extension.rpc("agent.stop", { runId: initialRun.id });
    await expect
      .poll(
        async () =>
          (
            await extension.rpc<{ run: { status: string } }>("agent.get", {
              runId: initialRun.id,
            })
          ).run.status,
      )
      .toBe("aborted");
  } finally {
    delete providerServer.agentResponder;
  }
});

test("queues an ask-agent action onto the active run that owns its page UI", async ({
  extension,
  providerServer,
}) => {
  await extension.configureProvider(providerServer.primaryUrl);
  const settings = await extension.rpc<{
    capabilities: Record<string, unknown>;
    agent: Record<string, unknown>;
  }>("settings.get", {});
  await extension.rpc("settings.capabilities.save", {
    settings: { ...settings.capabilities, domToolsEnabled: true },
  });
  await extension.rpc("settings.agent.save", {
    settings: {
      ...settings.agent,
      executionMode: "guarded",
      defaultConversationExecutionMode: "guarded",
      fullAccessEnabled: false,
    },
  });

  const marker = `structured-ui-ask-${crypto.randomUUID()}`;
  const question = "把这个问题排入创建页面控件的原会话";
  providerServer.agentResponder = ({ prompt, messages }) => {
    if (prompt !== "STRUCTURED_UI_ASK_AGENT") return undefined;
    const userIndex = messages.findLastIndex(
      (message) => message.role === "user" && message.content === "STRUCTURED_UI_ASK_AGENT",
    );
    const toolResults = messages.slice(userIndex + 1).filter(({ role }) => role === "tool");
    if (toolResults.length === 0) {
      return {
        name: "create_ui",
        args: {
          spec: {
            tag: "button",
            id: `${marker}-ask`,
            text: "Ask the owning Agent run",
            on: { click: { type: "ask_agent", question } },
          },
        },
      };
    }
    if (toolResults.length === 1) return { name: "wait", args: { ms: 10_000 } };
    return { content: "原会话首轮已完成" };
  };

  try {
    await extension.page.goto(`${providerServer.primaryUrl}/basic`);
    await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
    await extension.page
      .getByRole("combobox", { name: "给 Agent 的指令" })
      .fill("STRUCTURED_UI_ASK_AGENT");
    await extension.page.getByRole("button", { name: "发送指令" }).click();
    await expect(extension.page.getByRole("button", { name: "批准并继续" })).toBeVisible();
    await extension.page.getByRole("button", { name: "批准并继续" }).click();

    const ask = extension.page.locator(`#${marker}-ask`);
    await expect(ask).toBeVisible();
    await expect.poll(() => extension.runStatuses()).toContain("waiting_tool");
    const [ownerRun] = await extension.rpc<Array<{ id: string; conversationId: string }>>(
      "run.list",
      {},
    );
    if (!ownerRun) throw new Error("Page UI owner run was not found");

    await ask.click();
    await expect
      .poll(() =>
        extension.rpc<Array<{ content: string }>>("agent.queue.list", { runId: ownerRun.id }),
      )
      .toMatchObject([{ content: question }]);

    await expect
      .poll(
        async () =>
          (
            await extension.rpc<{ run: { status: string } }>("agent.get", {
              runId: ownerRun.id,
            })
          ).run.status,
      )
      .toBe("waiting_tool");
    await extension.page.getByRole("button", { name: "停止任务", exact: true }).click();
    await extension.page
      .getByRole("alertdialog", { name: "停止当前任务？" })
      .getByRole("button", { name: "确认停止", exact: true })
      .click();
    await expect
      .poll(
        async () =>
          (
            await extension.rpc<{ run: { status: string } }>("agent.get", {
              runId: ownerRun.id,
            })
          ).run.status,
      )
      .toBe("aborted");
    await expect(ask).toHaveCount(0);
    await expect
      .poll(() =>
        extension.rpc<Array<{ content: string }>>("agent.queue.list", { runId: ownerRun.id }),
      )
      .toMatchObject([{ content: question }]);
  } finally {
    delete providerServer.agentResponder;
  }
});
