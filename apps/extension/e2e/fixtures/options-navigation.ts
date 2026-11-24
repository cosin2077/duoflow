import { expect, type Page } from "@playwright/test";

export type OptionsCategory =
  | "Agent 安全护栏"
  | "模型与 API 引擎"
  | "斜杠指令与技能"
  | "通用与数据管理"
  | "服务与集成"
  | "概览"
  | "模型"
  | "Agent 与安全"
  | "交互"
  | "自定义扩展"
  | "任务"
  | "服务与备份";

const CATEGORY_LABEL_MAP: Record<OptionsCategory, string> = {
  "Agent 安全护栏": "Agent 安全护栏",
  "模型与 API 引擎": "模型与 API 引擎",
  斜杠指令与技能: "斜杠指令与技能",
  通用与数据管理: "通用与数据管理",
  服务与集成: "服务与集成",
  概览: "通用与数据管理",
  模型: "模型与 API 引擎",
  "Agent 与安全": "Agent 安全护栏",
  交互: "通用与数据管理",
  自定义扩展: "斜杠指令与技能",
  任务: "通用与数据管理",
  服务与备份: "服务与集成",
};

export async function openOptionsCategory(page: Page, category: OptionsCategory) {
  const label = CATEGORY_LABEL_MAP[category];
  const button = page
    .getByRole("navigation", { name: "设置分类" })
    .getByRole("button", { name: label, exact: true });
  await button.click();
  await expect(button).toHaveAttribute("aria-current", "true");
}
