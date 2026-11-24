import { PRODUCT_NAME } from "@web-assist/brand";
import { expect, test } from "./fixtures/extension";

/**
 * Regression guard for "较早对话摘要 点开了收不回".
 *
 * The card used to be a native <details>. A 41-section summary expanded to roughly 4300px inside a
 * panel whose transcript viewport is about 520px tall, so the <summary> — the only control that
 * collapses the card — scrolled thousands of pixels out of view. Clicking it opened the card and
 * there was no practical way back. The card is now a controlled button with a height-capped body.
 */
const summary = [
  "1. 用户的最终目标与偏好",
  "○ 用户唯一明确指令：把当前页面内容翻译成中文。没有附加格式、范围或输出文件的要求。",
  "○ 助手据此在对话内给出整页中文呈现，偏好是：机器名和标识符保留原文不译。",
  ...Array.from(
    { length: 38 },
    (_, i) =>
      `${i + 2}. 第 ${i + 2} 节标题\n○ 条目甲：说明文字 ${i}\n○ 条目乙：说明文字 ${i}\n○ 条目丙：说明文字 ${i}`,
  ),
].join("\n");

test("keeps the compaction summary collapsible however long it is", async ({
  extension,
  providerServer,
}) => {
  test.setTimeout(180_000);
  providerServer.agentResponder = ({ messages }) => {
    if (String(messages[0]?.content).startsWith("你是对话摘要助手")) return { content: summary };
    return { content: `页面分析完成。${"已核对表单字段及校验流程。".repeat(180)}` };
  };
  await extension.configureProvider(providerServer.primaryUrl);

  const page = extension.page;
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.keyboard.press("x");
  const panel = page.getByRole("dialog", { name: `${PRODUCT_NAME} 面板` });
  await expect(panel).toBeVisible();
  const input = panel.getByRole("combobox", { name: "给 Agent 的指令" });
  for (const prompt of ["第一轮", "第二轮", "第三轮"]) {
    await input.fill(prompt);
    await input.press("Enter");
    await expect(panel.locator(".wa-composer-stop")).toHaveCount(0, { timeout: 40_000 });
  }
  await input.fill("/compact");
  await input.press("Enter");

  const card = panel.locator(".wa-context-summary-card");
  await expect(card).toBeVisible({ timeout: 60_000 });
  const expand = card.getByRole("button", { name: "展开较早对话摘要" });
  const collapse = card.getByRole("button", { name: "收起较早对话摘要" });

  // 1. Collapsed by default, no body rendered.
  await expect(expand).toHaveAttribute("aria-expanded", "false");
  await expect(card.locator(".wa-summary-body")).toHaveCount(0);

  // 2. Expanding renders the body and — the actual defect — keeps the header reachable.
  await expand.click();
  await expect(collapse).toHaveAttribute("aria-expanded", "true");
  await expect(card.locator(".wa-summary-body")).toBeVisible();
  await expect(collapse).toBeInViewport();
  const capped = await card.locator(".wa-summary-body").evaluate((node) => {
    const style = getComputedStyle(node);
    return {
      overflowY: style.overflowY,
      scrolls: node.scrollHeight > node.clientHeight,
      clientHeight: Math.round(node.getBoundingClientRect().height),
    };
  });
  expect(capped.overflowY).toBe("auto");
  // The body is capped rather than growing to the full summary height.
  expect(capped.clientHeight).toBeLessThanOrEqual(430);

  // 3. Collapsing works in one click and drops the body again.
  await collapse.click();
  await expect(expand).toHaveAttribute("aria-expanded", "false");
  await expect(card.locator(".wa-summary-body")).toHaveCount(0);

  // 4. The nested "展开全部" is reversible too (it used to be one-way).
  await expand.click();
  await card.getByRole("button", { name: /展开全部 \d+ 节/u }).click();
  const collapseAll = card.getByRole("button", { name: "收起全部" });
  await expect(collapseAll).toHaveAttribute("aria-expanded", "true");
  await collapseAll.click();
  await expect(card.getByRole("button", { name: /展开全部 \d+ 节/u })).toHaveAttribute(
    "aria-expanded",
    "false",
  );

  await panel.screenshot({ path: "/tmp/wa-summary-card.png" });
});
