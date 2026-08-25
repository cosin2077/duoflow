import { expect, test } from "./fixtures/extension";

async function selectText(page: import("@playwright/test").Page, selector: string): Promise<void> {
  await page.getByRole("button", { name: "打开 Web Assist" }).waitFor();
  const bounds = await page.locator(selector).boundingBox();
  if (!bounds) throw new Error(`Selection target is missing: ${selector}`);
  const y = bounds.y + bounds.height / 2;
  await page.mouse.move(bounds.x + 3, y);
  await page.mouse.down();
  await page.mouse.move(bounds.x + bounds.width - 3, y, { steps: 8 });
  await page.mouse.up();
}

async function openAgent(page: import("@playwright/test").Page): Promise<void> {
  await page.getByRole("button", { name: "打开 Web Assist" }).click();
}

test.beforeEach(async ({ extension, providerServer }) => {
  await extension.configureProvider(providerServer.primaryUrl);
  await extension.page.goto(`${providerServer.primaryUrl}/basic`);
});

test("persists annotations across reload and supports editing and deletion", async ({
  extension,
}) => {
  const pageUrl = extension.page.url();
  await selectText(extension.page, "h1");
  await extension.page.getByRole("button", { name: "添加批注" }).click();
  await extension.page.getByRole("radio", { name: "红色批注" }).click();
  await extension.page.getByRole("textbox", { name: "批注备注" }).fill("首次批注");
  await extension.page.getByRole("button", { name: "保存批注" }).click();
  await expect(extension.page.getByRole("dialog", { name: "编辑批注" })).toBeHidden();
  await expect.poll(() => extension.annotations(pageUrl)).toHaveLength(1);

  await extension.page.reload();
  await expect.poll(() => extension.annotations(pageUrl)).toHaveLength(1);
  await openAgent(extension.page);
  await extension.page.getByRole("button", { name: "会话列表" }).click();
  await extension.page.getByRole("menuitem", { name: "管理页面批注（1）" }).click();
  await expect(extension.page.getByText("首次批注")).toBeVisible();

  await extension.page.locator(".wa-annotation-summary").click();
  await extension.page.getByRole("combobox", { name: "编辑批注颜色" }).selectOption("blue");
  await extension.page.getByRole("textbox", { name: "编辑批注备注" }).fill("刷新后修改");
  await extension.page.getByRole("button", { name: "保存批注修改" }).click();
  await expect(extension.page.getByText("刷新后修改")).toBeVisible();

  await extension.page.getByRole("button", { name: /删除批注 Web Assis/ }).click();
  await expect(extension.page.getByText("当前页面暂无批注")).toBeVisible();
});

test("translates a selection inline, restores its marker, and promotes the result", async ({
  extension,
}, testInfo) => {
  await selectText(extension.page, "h1");
  await extension.page.getByRole("button", { name: "翻译选中文本" }).click();

  const translation = extension.page.getByRole("dialog", { name: "翻译" });
  await expect(translation).toBeVisible();
  await expect(translation.locator(".wa-xlate-src")).toContainText("Web Assist E2E");
  await expect(extension.page.getByText("网页助手端到端")).toBeVisible();
  await expect(extension.page.locator("mark.wa-research-text.is-translation")).toContainText(
    "Web Assist E2E",
  );
  await expect
    .poll(() =>
      extension.page.evaluate(
        () => document.querySelectorAll("mark.wa-research-text.is-translation").length,
      ),
    )
    .toBeGreaterThan(0);
  await extension.page.screenshot({ path: testInfo.outputPath("translation-card.png") });
  const initial = await translation.boundingBox();
  if (!initial) throw new Error("Translation card is missing");
  const header = await translation.locator("header").boundingBox();
  if (!header) throw new Error("Translation card header is missing");
  await extension.page.mouse.move(header.x + 70, header.y + 18);
  await extension.page.mouse.down();
  await extension.page.mouse.move(header.x + 470, header.y + 260, { steps: 6 });
  await extension.page.mouse.up();
  const moved = await translation.boundingBox();
  expect(moved?.x).toBeGreaterThan(initial.x);

  const resize = translation.getByRole("button", { name: "调整翻译卡片大小" });
  const resizeBounds = await resize.boundingBox();
  if (!resizeBounds || !moved) throw new Error("Translation resize handle is missing");
  await extension.page.mouse.move(resizeBounds.x + 4, resizeBounds.y + 4);
  await extension.page.mouse.down();
  await extension.page.mouse.move(resizeBounds.x + 84, resizeBounds.y + 64);
  await extension.page.mouse.up();
  const resized = await translation.boundingBox();
  expect(resized?.width).toBeGreaterThan(moved.width);
  expect(resized?.height).toBeGreaterThan(moved.height);
  await extension.page.getByRole("button", { name: "打开主会话" }).click();

  await expect(extension.page.getByRole("region", { name: "Web Assist 对话" })).toBeVisible();
  await expect(
    extension.page.getByTestId("message-scroll-boundary").getByText("翻译结果：网页助手端到端"),
  ).toBeVisible();

  await extension.page.reload();
  await expect(extension.page.locator("mark.wa-research-text.is-translation")).toContainText(
    "Web Assist E2E",
  );
  await extension.page.locator("mark.wa-research-text.is-translation").click();
  await expect(extension.page.getByRole("dialog", { name: "翻译" })).toContainText(
    "网页助手端到端",
  );
});

test("renders the Inline Agent card with the archived interaction model", async ({
  extension,
}, testInfo) => {
  await selectText(extension.page, "h1");
  await extension.page.getByRole("button", { name: "询问 Inline Agent" }).click();
  const inline = extension.page.getByRole("dialog", { name: "Inline Agent" });
  await expect(inline).toBeVisible();
  await expect(inline.getByRole("heading", { name: "问 Agent" })).toBeVisible();
  await expect(inline.getByRole("button", { name: "发送 Inline 问题" })).toBeDisabled();
  await extension.page.screenshot({ path: testInfo.outputPath("inline-agent-card.png") });
});

test("restores attachment references and provides safe preview and download", async ({
  extension,
}) => {
  await openAgent(extension.page);
  await extension.page.getByLabel("添加附件").setInputFiles({
    name: "evidence.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("e2e attachment body"),
  });
  await extension.page.getByRole("textbox", { name: "给 Agent 的指令" }).fill("ATTACHMENT_E2E");
  await extension.page.getByRole("button", { name: "发送指令" }).click();

  await expect(extension.page.getByRole("button", { name: "预览附件 1" })).toBeVisible();
  await extension.page.getByRole("button", { name: "预览附件 1" }).click();
  await expect(extension.page.getByRole("dialog", { name: "预览 evidence.txt" })).toBeVisible();
  await expect(extension.page.getByText("e2e attachment body")).toBeVisible();
  await extension.page.getByRole("button", { name: "关闭产物预览" }).click();

  await expect.poll(() => extension.runStatuses()).toContain("completed");
  await extension.page.reload();
  await openAgent(extension.page);
  await expect(extension.page.getByRole("button", { name: "预览附件 1" })).toBeVisible();

  const download = extension.page.waitForEvent("download");
  await extension.page.getByRole("button", { name: "下载附件 1" }).click();
  expect((await download).suggestedFilename()).toBe("evidence.txt");
});
