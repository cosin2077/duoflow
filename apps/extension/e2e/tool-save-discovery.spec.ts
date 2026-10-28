import { expect, test } from "./fixtures/extension";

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
    await options.getByRole("button", { name: "自定义扩展", exact: true }).click();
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
  // The harness reads every stored tool call; `getAll()` orders by the string key, so match on
  // the observation instead of assuming the last row belongs to the run under test.
  const searches = async () => extension.toolCalls("search_tools");
  try {
    const page = extension.page;
    await page.getByRole("button", { name: "打开 Web Assist" }).click();
    await page.getByRole("textbox", { name: "给 Agent 的指令" }).fill("TOOL_DISCOVERY_DISABLED");
    await page.getByRole("button", { name: "发送指令" }).click();
    await expect(page.getByText("工具未发现", { exact: true })).toBeVisible();
    const disabledSearches = await searches();
    expect(disabledSearches.length).toBeGreaterThan(0);
    expect(disabledSearches.some((call) => call.observation?.includes('"count":0'))).toBe(true);
    expect(disabledSearches.every((call) => !call.observation?.includes(toolName))).toBe(true);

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
    await expect(page.getByRole("button", { name: "打开 Web Assist" })).toBeVisible();
    await page.getByRole("button", { name: "打开 Web Assist" }).click();
    await page.getByRole("textbox", { name: "给 Agent 的指令" }).fill("TOOL_DISCOVERY_ENABLED");
    await page.getByRole("button", { name: "发送指令" }).click();
    await expect
      .poll(async () => (await searches()).some((call) => call.observation?.includes(toolName)))
      .toBe(true);
    await page.getByRole("button", { name: "批准并继续" }).click();
    await expect(page.getByText("工具执行完成", { exact: true })).toBeVisible();
    await expect
      .poll(async () =>
        (await extension.toolCalls(toolName)).some(
          (call) => call.status === "committed" && call.observation?.includes("TECHB_SYNTHETIC"),
        ),
      )
      .toBe(true);
  } finally {
    delete providerServer.agentResponder;
  }
});
