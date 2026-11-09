import { expect, type Page } from "@playwright/test";

export type OptionsCategory =
  | "概览"
  | "模型"
  | "Agent 与安全"
  | "交互"
  | "自定义扩展"
  | "任务"
  | "服务与备份";

export async function openOptionsCategory(page: Page, category: OptionsCategory) {
  const button = page
    .getByRole("navigation", { name: "设置分类" })
    .getByRole("button", { name: category, exact: true });
  await button.click();
  await expect(button).toHaveAttribute("aria-current", "true");
}
