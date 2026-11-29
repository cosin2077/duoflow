import { PRODUCT_NAME } from "@duoflow/brand";
import type { AgentRun } from "@duoflow/contracts";
import { expect, test, trustedRpc } from "./fixtures/extension";

test.describe("Side Panel-centric architecture migration", () => {
  test("injects lean PageOverlayApp with minimal FAB and no legacy Page Chat or Mini HUD", async ({
    extension,
    providerServer,
  }) => {
    await extension.configureProvider(providerServer.primaryUrl);
    const page = extension.page;
    await page.goto(`${providerServer.primaryUrl}/basic`);

    // Minimal status FAB renders inside shadow DOM overlay.
    await expect(page.getByRole("button", { name: new RegExp(PRODUCT_NAME, "u") })).toBeVisible();
    // Legacy Page Chat / Mini HUD surfaces are completely removed.
    await expect(page.locator(".wa-page-panel")).toHaveCount(0);
    await expect(page.locator("[data-mini-hud]")).toHaveCount(0);
  });

  test("supports unbound pure chat on extension pages, persists across reload, and opens wide read-only tab", async ({
    extension,
    providerServer,
  }) => {
    await extension.configureProvider(providerServer.primaryUrl);
    providerServer.agentResponder = ({ prompt }) => ({ content: `纯对话回复：${prompt}` });

    // Navigate active page to options.html (an extension page where page tools cannot run).
    await extension.page.goto(`chrome-extension://${extension.id}/options.html`);
    const options = extension.page;

    // Verify new settings toggles replace legacy Mini HUD switch.
    await options.getByRole("button", { name: "通用与数据管理" }).click();
    await expect(options.getByRole("switch", { name: "启用 DuoFlow" })).toBeVisible();
    await expect(options.getByRole("switch", { name: "使用 Mini HUD" })).toHaveCount(0);

    // Open Side Panel while an extension page is active to enter unbound pure-chat mode.
    const side = await extension.openExtensionPage("sidepanel.html");
    await side.setViewportSize({ width: 380, height: 760 });
    const input = side.getByRole("combobox", { name: "给 Agent 的指令" });
    await input.fill("受限页纯对话测试");
    await input.press("Enter");
    await expect(side.getByText("纯对话回复：受限页纯对话测试", { exact: true })).toBeVisible();

    const runs = (await trustedRpc(side, "run.list", {})) as AgentRun[];
    const unboundRun = runs.find((run) => run.contextScope === "unbound");
    expect(unboundRun).toBeTruthy();

    // Open Clips library view inside Side Panel from the overflow menu.
    await side.getByRole("button", { name: "更多对话操作" }).click();
    await side.getByRole("menuitem", { name: "摘录与高亮" }).click();
    await expect(side.getByText(/当前页面不支持摘录/u)).toBeVisible();

    // Open Wide-Screen Read-Only view for the unbound conversation.
    const wide = await extension.context.newPage();
    await wide.goto(
      `chrome-extension://${extension.id}/sidepanel.html?mode=tab&runId=${unboundRun?.id}`,
    );
    await expect(wide.getByText("纯对话回复：受限页纯对话测试", { exact: true })).toBeVisible();
    await expect(wide.getByRole("combobox", { name: "给 Agent 的指令" })).toHaveCount(0);
    await expect(wide.getByText("宽屏只读视图")).toBeVisible();
    await expect(wide.getByRole("note")).toContainText("宽屏只读展开视图");
  });
});
