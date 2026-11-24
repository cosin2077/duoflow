import { PRODUCT_NAME } from "@web-assist/brand";
import { expect, test } from "./fixtures/extension";
import { regionAcceptanceBackend, reserveRegionAcceptanceRunner } from "./fixtures/region-runner";

test("persists per-task usage, continues after reload and keeps details open", async ({
  extension,
  providerServer,
}) => {
  const check = await reserveRegionAcceptanceRunner(extension, regionAcceptanceBackend());
  await check();
  await extension.configureProvider(providerServer.primaryUrl);
  const snapshot = await extension.rpc<{ capabilities: Record<string, unknown> }>(
    "settings.get",
    {},
  );
  await extension.rpc("settings.capabilities.save", {
    settings: { ...snapshot.capabilities, showUsageStats: true },
  });
  providerServer.agentResponder = ({ prompt }) =>
    ["USAGE_FIXTURE", "继续", "USAGE_NEW"].includes(prompt)
      ? { content: prompt === "继续" ? "本次继续完成" : "用量任务完成" }
      : undefined;
  try {
    await extension.page.goto(`${providerServer.primaryUrl}/basic`);
    await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
    const send = async (text: string) => {
      await extension.page.getByRole("combobox", { name: "给 Agent 的指令" }).fill(text);
      await extension.page.getByRole("button", { name: "发送指令" }).click();
    };
    const usage = extension.page.getByRole("status", { name: "Agent 用量" });
    await send("USAGE_FIXTURE");
    await expect(extension.page.getByText("用量任务完成", { exact: true })).toBeVisible();
    await expect(usage).toContainText("本次轮次 1");
    await expect(usage).toContainText("本次用量 12 tok");
    await expect(usage).toContainText("上下文 ~");
    await extension.page.locator(".wa-stats-details > summary").click();
    await send("继续");
    await expect(extension.page.getByText("本次继续完成", { exact: true })).toBeVisible();
    await expect(usage).toContainText("本次轮次 2");
    await expect(usage).toContainText("本次用量 24 tok");
    await expect(extension.page.locator(".wa-stats-details")).toHaveAttribute("open", "");
    await extension.page.reload();
    await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
    await expect(usage).toContainText("本次轮次 2");
    await expect(usage).toContainText("本次用量 24 tok");
    await send("USAGE_NEW");
    await expect(usage).toContainText("本次轮次 1");
    await expect(usage).toContainText("本次用量 12 tok");
    await expect(usage).toContainText("会话历史累计（已记录）：3 轮 · 36 tok");
  } finally {
    delete providerServer.agentResponder;
  }
});
