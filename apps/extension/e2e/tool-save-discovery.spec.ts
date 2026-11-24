import { PRODUCT_NAME } from "@web-assist/brand";
import { expect, test } from "./fixtures/extension";
import { openOptionsCategory } from "./fixtures/options-navigation";
import { regionAcceptanceBackend, reserveRegionAcceptanceRunner } from "./fixtures/region-runner";

test.beforeEach(async ({ extension }) => {
  const check = await reserveRegionAcceptanceRunner(extension, regionAcceptanceBackend());
  await check();
});

test("makes a UI-saved Tool discoverable and executable in a new run after granting script access", async ({
  extension,
  providerServer,
}) => {
  const toolName = "techb_echo";
  const source = JSON.stringify([
    {
      name: toolName,
      description: "返回虚构验收标记，不访问页面或网络。",
      implementation: 'async () => ({ ok: true, marker: "TECHB_SYNTHETIC" })',
    },
  ]);
  await extension.configureProvider(providerServer.primaryUrl);
  const options = await extension.openExtensionPage("options.html");
  try {
    options.on("dialog", (dialog) => void dialog.accept());
    await openOptionsCategory(options, "自定义扩展");
    await expect(options.getByText(/允许用户脚本.*增强页面控制/u)).toBeVisible();
    const editor = options.getByRole("textbox", { name: "全局工具 JSON" });
    await editor.fill(source);
    await editor.blur();
    await expect
      .poll(async () => {
        const settings = await extension.rpc<{
          extensions: { globalToolsRaw: string };
          permissions: { enhancedControl: { enabled: boolean } };
        }>("settings.get", {});
        return {
          value: settings.extensions.globalToolsRaw,
          enabled: settings.permissions.enhancedControl.enabled,
        };
      })
      .toEqual({ value: source, enabled: false });
  } finally {
    await options.close();
  }

  providerServer.agentResponder = ({ prompt, messages }) => {
    if (!prompt.startsWith("TOOL_DISCOVERY_")) return undefined;
    const user = messages.findLastIndex(
      (message) => message.role === "user" && message.content === prompt,
    );
    const results = messages.slice(user + 1).filter((message) => message.role === "tool");
    if (results.length === 0) return { name: "search_tools", args: { query: toolName } };
    if (prompt === "TOOL_DISCOVERY_DISABLED") return { content: "工具未发现" };
    if (results.length === 1) return { name: "call_tool", args: { name: toolName, arguments: {} } };
    return { content: "工具执行完成" };
  };
  const page = extension.page;
  // The harness reads every stored tool call and `getAll()` orders rows by the string key, so
  // scope every assertion to the run that was just started instead of the last row.
  const runIds = async () =>
    new Set((await extension.rpc<Array<{ id: string }>>("run.list", {})).map((run) => run.id));
  const waitForNewRun = async (before: Set<string>) => {
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const created = [...(await runIds())].find((id) => !before.has(id));
      if (created) return created;
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    throw new Error("The submitted prompt did not start a run");
  };
  const searches = async (runId: string) =>
    (await extension.toolCalls("search_tools")).filter((call) => call.runId === runId);
  const send = async (prompt: string) => {
    const before = await runIds();
    await page.getByRole("combobox", { name: "给 Agent 的指令" }).fill(prompt);
    await page.getByRole("button", { name: "发送指令" }).click();
    return waitForNewRun(before);
  };
  try {
    await page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
    const disabledRun = await send("TOOL_DISCOVERY_DISABLED");
    await expect(page.getByText("工具未发现", { exact: true })).toBeVisible();
    await expect.poll(async () => (await searches(disabledRun)).length).toBeGreaterThan(0);
    for (const call of await searches(disabledRun)) {
      expect(call.observation).toContain('"count":0');
      expect(call.observation).not.toContain(toolName);
    }

    await extension.enableUserScripts();
    await extension.enableEnhancedControl();
    // Toggling allow-user-scripts restarts the worker; wait until the stored settings carry the
    // grant before starting the run that has to see the tool.
    await expect
      .poll(async () => {
        const settings = await extension.rpc<{
          permissions: {
            enhancedControl: { enabled: boolean };
            pageExtensions: { enabled: boolean };
          };
        }>("settings.get", {});
        return [
          settings.permissions.enhancedControl.enabled,
          settings.permissions.pageExtensions.enabled,
        ];
      })
      .toEqual([true, true]);
    await page.reload();
    await expect(page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` })).toBeVisible();
    await page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
    const enabledRun = await send("TOOL_DISCOVERY_ENABLED");
    await expect
      .poll(async () =>
        (await searches(enabledRun)).some((call) => call.observation?.includes(toolName)),
      )
      .toBe(true);
    await page.getByRole("button", { name: "批准并继续" }).click();
    await expect(page.getByText("工具执行完成", { exact: true })).toBeVisible();
    await expect
      .poll(async () =>
        (await extension.toolCalls(toolName))
          .filter((call) => call.runId === enabledRun)
          .map((call) => [call.status, call.observation?.includes("TECHB_SYNTHETIC")]),
      )
      .toEqual([["committed", true]]);
  } finally {
    delete providerServer.agentResponder;
  }
});
