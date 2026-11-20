import { expect, test } from "./fixtures/extension";

const reply = "已查看该截图。这是页面总览。";

test("side panel preserves its type and control scale across widths", async ({
  extension,
  providerServer,
}) => {
  await extension.configureProvider(providerServer.primaryUrl);
  providerServer.agentResponder = () => ({ content: reply });
  const side = await extension.openExtensionPage("sidepanel.html");
  await side.setViewportSize({ width: 400, height: 950 });

  const input = side.getByRole("combobox", { name: "给 Agent 的指令" });
  await input.fill("总结");
  await input.press("Enter");
  await expect(side.getByText(reply)).toBeVisible();

  for (const width of [320, 400, 600]) {
    await side.setViewportSize({ width, height: 950 });
    await expect(side.locator(".wa-message-assistant .wa-message-content-inner").first()).toHaveCSS(
      "font-size",
      "14px",
    );
    await expect(side.locator(".wa-message-user .wa-message-bubble")).toHaveCSS(
      "font-size",
      "14px",
    );
    await expect(input).toHaveCSS("font-size", "14px");
    await expect(side.locator(".wa-r9-permission-label")).toHaveCSS("font-size", "12px");
    await expect(side.locator(".wa-chat-header h1")).toHaveCSS("font-size", "15px");
    const action = await side.locator(".wa-message-actions button").first().boundingBox();
    const attach = await side.locator(".wa-attach-button").boundingBox();
    expect(action?.width).toBe(36);
    expect(attach?.width).toBe(34);
  }
});
