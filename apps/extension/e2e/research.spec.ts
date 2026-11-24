import { PRODUCT_NAME } from "@web-assist/brand";
import { createHash } from "node:crypto";

import { expect, test } from "./fixtures/extension";
import { nativeArtifactDownload } from "./fixtures/native-download";
import { regionAcceptanceBackend, reserveRegionAcceptanceRunner } from "./fixtures/region-runner";
import { selectOption } from "./fixtures/select-option";

async function selectText(page: import("@playwright/test").Page, selector: string): Promise<void> {
  await page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).waitFor();
  const bounds = await page.locator(selector).boundingBox();
  if (!bounds) throw new Error(`Selection target is missing: ${selector}`);
  const y = bounds.y + bounds.height / 2;
  await page.mouse.move(bounds.x + 3, y);
  await page.mouse.down();
  await page.mouse.move(bounds.x + bounds.width - 3, y, { steps: 8 });
  await page.mouse.up();
}

async function holdSelectText(
  page: import("@playwright/test").Page,
  selector: string,
): Promise<void> {
  const bounds = await page.locator(selector).boundingBox();
  if (!bounds) throw new Error(`Selection target is missing: ${selector}`);
  await page.keyboard.down("Alt");
  try {
    const y = bounds.y + bounds.height / 2;
    await page.mouse.move(bounds.x + 3, y);
    await page.mouse.down();
    await page.mouse.move(bounds.x + bounds.width - 3, y, { steps: 8 });
    await page.mouse.up();
  } finally {
    await page.keyboard.up("Alt");
  }
}

async function openAgent(page: import("@playwright/test").Page): Promise<void> {
  await page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
}

test("preserves paragraph structure and layout when highlighting and restoring a partial selection", async ({
  extension,
  providerServer,
}, testInfo) => {
  const page = extension.page;
  await page.route("**/highlight-structure", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: '<!doctype html><style>p{font:16px/1.5 sans-serif}mark{padding:0}</style><article><p id="before">Previous paragraph</p><p id="draft">Please send the <a id="link" href="#review">revised draft</a> tomorrow morning.</p><p id="after">Next paragraph</p></article>',
    }),
  );
  await page.goto(`${providerServer.primaryUrl}/highlight-structure`);
  await page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).waitFor();
  const measure = () =>
    page.locator("article").evaluate((article) => ({
      text: article.textContent,
      ids: [...article.querySelectorAll("[id]")].map((element) => element.id),
      height: article.getBoundingClientRect().height,
    }));
  const before = await measure();
  const points = await page.evaluate(() => {
    const text = document.querySelector("#draft")?.firstChild;
    const link = document.querySelector("#link")?.firstChild;
    if (!text || !link) throw new Error("Missing paragraph text");
    const range = document.createRange();
    range.setStart(text, 0);
    range.setEnd(text, 1);
    const first = range.getBoundingClientRect();
    range.setStart(link, 0);
    range.setEnd(link, 1);
    const last = range.getBoundingClientRect();
    return { x1: first.left + 1, x2: last.right - 1, y: first.top + first.height / 2 };
  });
  await page.mouse.move(points.x1, points.y);
  await page.mouse.down();
  await page.mouse.move(points.x2, points.y, { steps: 12 });
  await page.mouse.up();
  await page.getByRole("button", { name: "高亮", exact: true }).click();
  await expect(page.locator("#draft mark").first()).toBeVisible();
  expect(await measure()).toEqual(before);
  await page.reload();
  await expect(page.locator("#draft mark").first()).toBeVisible();
  expect(await measure()).toEqual(before);
  await page.screenshot({ path: testInfo.outputPath("highlight-restored.png") });
});

test.beforeEach(async ({ extension, providerServer }) => {
  const check = await reserveRegionAcceptanceRunner(extension, regionAcceptanceBackend());
  await check();
  await extension.configureProvider(providerServer.primaryUrl);
  await extension.page.waitForLoadState("domcontentloaded");
  const pageUrl = new URL("/basic", providerServer.primaryUrl).href;
  if (extension.page.url() !== pageUrl) {
    await extension.page.goto(pageUrl, { waitUntil: "domcontentloaded" });
  }
  const openButton = extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` });
  if (!(await openButton.isVisible())) {
    await extension.page.reload({ waitUntil: "domcontentloaded" });
  }
  await expect(openButton).toBeVisible();
  await check();
});

test("persists annotations across reload and supports editing and deletion", async ({
  extension,
}) => {
  const pageUrl = extension.page.url();
  await selectText(extension.page, "h1");
  await extension.page.getByRole("button", { name: "注释" }).click();
  await extension.page.getByRole("radio", { name: "黄色批注" }).click();
  await extension.page.getByRole("textbox", { name: "批注备注" }).fill("首次批注");
  await extension.page.getByRole("button", { name: "保存批注" }).click();
  await expect(extension.page.getByRole("dialog", { name: "编辑批注" })).toBeHidden();
  await expect.poll(() => extension.annotations(pageUrl)).toHaveLength(1);

  await extension.page.reload();
  await expect.poll(() => extension.annotations(pageUrl)).toHaveLength(1);
  await openAgent(extension.page);
  await extension.page.getByRole("button", { name: "工作台" }).click();
  await extension.page.getByRole("tab", { name: "摘录" }).click();
  await expect(extension.page.getByText("首次批注")).toBeVisible();

  await extension.page.getByRole("button", { name: "编辑注释：Web Assist E2E" }).click();
  await selectOption(extension.page.getByRole("combobox", { name: "编辑批注颜色" }), "blue");
  await extension.page.getByRole("textbox", { name: "编辑批注备注" }).fill("刷新后修改");
  await extension.page.getByRole("button", { name: "保存批注修改" }).click();
  await extension.page.getByRole("button", { name: "关闭批注管理" }).click();
  await extension.page.getByRole("button", { name: "工作台" }).click();
  await expect(extension.page.getByText("刷新后修改")).toBeVisible();

  await extension.page.getByRole("button", { name: "删除注释：Web Assist E2E" }).click();
  await extension.page.getByRole("button", { name: "确认删除注释：Web Assist E2E" }).click();
  await expect.poll(() => extension.annotations(pageUrl)).toHaveLength(0);
  await expect(extension.page.getByText("当前范围暂无摘录")).toBeVisible();
});

test("stores cross-block selection annotations as a recoverable group", async ({
  extension,
  providerServer,
}) => {
  const page = extension.page;
  await page.route("**/multi-block-selection", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: "<!doctype html><article><p id=first>First selected block</p><p id=second>Second selected block</p></article>",
    }),
  );
  await page.goto(`${providerServer.primaryUrl}/multi-block-selection`);
  await page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).waitFor();
  const points = await page.evaluate(() => {
    const first = document.querySelector("#first")?.firstChild;
    const second = document.querySelector("#second")?.firstChild;
    if (!(first instanceof Text) || !(second instanceof Text)) {
      throw new Error("Cross-block selection fixture is missing text");
    }
    const start = document.createRange();
    start.setStart(first, 0);
    start.setEnd(first, 1);
    const end = document.createRange();
    end.setStart(second, second.length - 1);
    end.setEnd(second, second.length);
    const startRect = start.getBoundingClientRect();
    const endRect = end.getBoundingClientRect();
    return {
      startX: startRect.left + 1,
      startY: startRect.top + startRect.height / 2,
      endX: endRect.right - 1,
      endY: endRect.top + endRect.height / 2,
    };
  });
  await page.mouse.move(points.startX, points.startY);
  await page.mouse.down();
  await page.mouse.move(points.endX, points.endY, { steps: 12 });
  await page.mouse.up();
  await page.getByRole("button", { name: "高亮", exact: true }).click();

  const pageUrl = page.url();
  const list = () =>
    extension.rpc<{
      items: Array<{
        groupId?: string;
        target: { kind: "text"; anchor: { exact: string; startHint?: number } };
        presentation: { color: string };
        revision: number;
      }>;
    }>("research.annotation.v3.manage", {
      pageUrl,
      ownerConvId: "page-ui",
      request: { action: "list", limit: 50 },
    });
  await expect.poll(async () => (await list()).items).toHaveLength(2);
  const created = (await list()).items;
  expect(
    [...created]
      .sort(
        (left, right) => (left.target.anchor.startHint ?? 0) - (right.target.anchor.startHint ?? 0),
      )
      .map(({ target }) => target.anchor.exact),
  ).toEqual(["First selected block", "Second selected block"]);
  const groupId = created[0]?.groupId;
  expect(groupId).toBeTruthy();
  expect(created.every((item) => item.groupId === groupId)).toBe(true);
  await expect(page.locator("mark[data-web-assist-annotation-v3]")).toHaveCount(2);

  await page.reload();
  const marks = page.locator("mark[data-web-assist-annotation-v3]");
  await expect(marks).toHaveCount(2);
  await marks.first().click();
  const detail = page.getByRole("dialog", { name: "网页标注详情" });
  await expect(detail).toContainText("First selected block");
  await expect(detail).toContainText("Second selected block");
  await detail.getByRole("button", { name: "设为柔绿" }).click();
  await expect
    .poll(async () => (await list()).items.map(({ presentation }) => presentation.color))
    .toEqual(["green", "green"]);
  expect((await list()).items.map(({ revision }) => revision)).toEqual([2, 2]);
});

test("retries grouped reading aids in order and continues after one provider failure", async ({
  extension,
  providerServer,
}) => {
  const pageUrl = `${providerServer.primaryUrl}/annotation-retry`;
  await extension.page.goto(pageUrl);
  const passages = ["RETRY_PASSAGE_ONE", "RETRY_FAIL_SECOND", "RETRY_PASSAGE_THREE"];
  const seeded = await extension.rpc<{ items: Array<{ id: string }> }>(
    "research.annotation.v3.manage",
    {
      pageUrl,
      ownerConvId: "page-ui",
      request: {
        action: "apply_batch",
        requestKey: "annotation-retry-e2e-seed",
        changes: passages.map((exact, index) => ({
          itemId: `annotation-retry-e2e-${index}`,
          op: "create",
          target: { kind: "text", anchor: { exact } },
          presentation: { style: "underline", color: "blue" },
          content: {
            title: `阅读辅助 ${index + 1}`,
            sections: [{ title: "译文", markdown: `旧译文 ${index + 1}` }],
          },
          purpose: "translation",
          groupId: "annotation-retry-e2e-group",
        })),
      },
    },
  );
  expect(seeded.items).toHaveLength(3);
  const idsByPassage = new Map(
    passages.map((passage, index) => [passage, seeded.items[index]?.id ?? ""]),
  );
  const retryOrderByUpstreamList = [...passages].sort((left, right) =>
    (idsByPassage.get(left) ?? "").localeCompare(idsByPassage.get(right) ?? ""),
  );

  await extension.page.reload();
  const firstMark = extension.page.locator("mark[data-web-assist-annotation-v3]").first();
  await expect(firstMark).toBeVisible();
  await firstMark.click();

  const detail = extension.page.getByRole("dialog", { name: "网页标注详情" });
  await expect(detail).toContainText("阅读辅助 1");
  await expect(detail).toContainText("阅读辅助 2");
  await expect(detail).toContainText("阅读辅助 3");
  await detail.getByRole("button", { name: "重试同组翻译" }).click();
  await expect
    .poll(
      () =>
        providerServer.taskPrompts.filter((prompt) =>
          passages.some((text) => prompt.includes(text)),
        ).length,
    )
    .toBe(3);

  for (const passage of passages) {
    const status = detail.locator(`[data-annotation-status="${idsByPassage.get(passage)}"]`);
    await expect(status).toContainText(passage === "RETRY_FAIL_SECOND" ? "失败：" : "已更新");
  }
  const retryOrder = providerServer.taskPrompts
    .filter((prompt) => passages.some((text) => prompt.includes(text)))
    .map((prompt) => passages.findIndex((text) => prompt.includes(text)));
  expect(retryOrder).toEqual(retryOrderByUpstreamList.map((passage) => passages.indexOf(passage)));

  const result = (await extension.rpc("research.annotation.v3.manage", {
    pageUrl,
    ownerConvId: "page-ui",
    request: { action: "list", groupId: "annotation-retry-e2e-group" },
  })) as {
    items: Array<{
      target: { kind: "text"; anchor: { exact: string } };
      revision: number;
      content?: { sections?: Array<{ markdown: string }> };
    }>;
  };
  const byPassage = new Map(result.items.map((item) => [item.target.anchor.exact, item]));
  expect(passages.map((passage) => byPassage.get(passage)?.revision)).toEqual([2, 1, 2]);
  expect(
    passages.map((passage) => byPassage.get(passage)?.content?.sections?.[0]?.markdown),
  ).toEqual(["译文：网页助手端到端", "旧译文 2", "译文：网页助手端到端"]);
});

test("projects same-site clips across pages and opens the source through a native tab", async ({
  extension,
  providerServer,
}) => {
  await selectText(extension.page, "h1");
  await extension.page.getByRole("button", { name: "高亮" }).click();
  await expect.poll(() => extension.annotations(extension.page.url())).toHaveLength(1);

  await extension.page.goto(`${providerServer.primaryUrl}/page-source`);
  await openAgent(extension.page);
  await extension.page.getByRole("button", { name: "工作台" }).click();
  await extension.page.getByRole("tab", { name: "摘录" }).click();
  await expect(extension.page.getByText("当前范围暂无摘录")).toBeVisible();
  await extension.page
    .getByRole("tabpanel", { name: "摘录" })
    .getByRole("button", { name: "当前网站" })
    .click();
  await expect(extension.page.getByText("Web Assist E2E")).toBeVisible();

  const opened = extension.context.waitForEvent("page");
  await extension.page.getByRole("button", { name: "打开来源页：Web Assist E2E" }).click();
  const sourcePage = await opened;
  await sourcePage.waitForLoadState("domcontentloaded");
  await expect(sourcePage).toHaveURL(`${providerServer.primaryUrl}/basic`);
  await sourcePage.close();
});

test("matches the upstream clip-library geometry on desktop and narrow viewports", async ({
  extension,
}, testInfo) => {
  await selectText(extension.page, "h1");
  await extension.page.getByRole("button", { name: "高亮" }).click();
  await expect(
    extension.page.getByRole("button", { name: "关闭通知：已高亮选中文本" }),
  ).toHaveCount(0);
  await openAgent(extension.page);
  await extension.page.getByRole("button", { name: "工作台" }).click();
  await extension.page.getByRole("tab", { name: "摘录" }).click();

  const library = extension.page.getByRole("dialog", { name: "工作台" });
  const action = library.getByRole("button", { name: "定位原文：Web Assist E2E" });
  await expect(library).toBeVisible();
  await expect.poll(async () => (await library.boundingBox())?.width).toBeCloseTo(320, 0);
  await expect
    .poll(async () => {
      const bounds = await action.boundingBox();
      return bounds ? [bounds.width, bounds.height] : [];
    })
    .toEqual([26, 26]);
  expect(await library.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
    true,
  );
  await library.screenshot({ path: testInfo.outputPath("clip-library-desktop.png") });

  const expectNarrowLibrary = async () => {
    await expect
      .poll(async () => {
        const bounds = await action.boundingBox();
        return bounds ? [bounds.width, bounds.height] : [];
      })
      .toEqual([44, 44]);
    // Resizing the open panel animates its geometry; measure after it has settled.
    await expect
      .poll(() =>
        extension.page
          .locator(".wa-page-panel")
          .evaluate((element) =>
            element.getAnimations().some((animation) => animation.playState === "running"),
          ),
      )
      .toBe(false);
    expect(await library.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
      true,
    );
    const bounds = await library.boundingBox();
    expect(bounds?.x).toBeGreaterThanOrEqual(8);
    expect(bounds?.y).toBeGreaterThanOrEqual(8);
    expect((bounds?.x ?? 0) + (bounds?.width ?? 0)).toBeLessThanOrEqual(382);
    expect((bounds?.y ?? 0) + (bounds?.height ?? 0)).toBeLessThanOrEqual(836);
  };

  // Cover both a live breakpoint change and opening directly at the narrow width.
  await extension.page.setViewportSize({ width: 390, height: 844 });
  await expectNarrowLibrary();
  await library.screenshot({ path: testInfo.outputPath("clip-library-narrow-resized.png") });

  await extension.page.getByRole("button", { name: "关闭工作台" }).click();
  await extension.page.getByRole("button", { name: `关闭 ${PRODUCT_NAME}` }).click();
  await openAgent(extension.page);
  await extension.page.getByRole("button", { name: "更多对话操作" }).click();
  await extension.page.getByRole("menuitem", { name: "历史会话" }).click();
  await extension.page.getByRole("tab", { name: "摘录" }).click();
  await expect(library).toBeVisible();
  await expectNarrowLibrary();
  await library.screenshot({ path: testInfo.outputPath("clip-library-narrow.png") });
});

test("translates a selection inline, restores its marker, and promotes the result", async ({
  extension,
}, testInfo) => {
  expect(process.env.WEB_ASSIST_E2E_EXTENSION_PATH).toMatch(/chrome-mv3-dev$/u);
  await selectText(extension.page, "h1");
  await extension.page.getByRole("button", { name: "翻译" }).click();

  const translation = extension.page.getByRole("dialog", { name: "翻译" });
  await expect(translation).toBeVisible();
  await expect(translation.locator(".wa-xlate-src")).toContainText("Web Assist E2E");
  await expect(extension.page.getByText("网页助手端到端")).toBeVisible();
  await expect(extension.page.locator("mark.wa-research-text.is-translation")).toHaveCSS(
    "background-color",
    "rgba(0, 0, 0, 0)",
  );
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
  await expect(resize).toHaveCSS("position", "absolute");
  expect(await resize.getAttribute("data-tip")).toBeNull();
  expect(
    await resize.evaluate((button) => getComputedStyle(button, "::after").content),
  ).not.toContain("拖动调整大小");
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

  await expect(extension.page.getByRole("region", { name: `${PRODUCT_NAME} 对话` })).toBeVisible();
  await expect(
    extension.page
      .getByTestId("message-scroll-boundary")
      .getByText(/翻译结果：\s*译文：\s*网页助手端到端/u),
  ).toBeVisible();

  await extension.page.reload();
  await expect(extension.page.locator("mark.wa-research-text.is-translation")).toContainText(
    "Web Assist E2E",
  );
  await extension.page.locator("mark.wa-research-text.is-translation").click();
  await expect(translation).toContainText("网页助手端到端");
  await extension.page.keyboard.press("Escape");
  await expect(translation).toBeHidden();
});

test("cancels a hold-to-explain request and keeps the page marker retryable", async ({
  extension,
  providerServer,
}, testInfo) => {
  expect(process.env.WEB_ASSIST_E2E_EXTENSION_PATH).toMatch(/chrome-mv3-dev$/u);
  await extension.page.goto(`${providerServer.primaryUrl}/reading-aid-cancel`);
  await expect(extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` })).toBeVisible();
  await holdSelectText(extension.page, "h1");

  const card = extension.page.getByRole("dialog", { name: "解释" });
  await expect(card).toBeVisible();
  await expect(extension.page.getByRole("button", { name: "取消解释" })).toBeVisible();
  await expect
    .poll(
      () =>
        providerServer.taskPrompts.filter((prompt) => prompt.includes("CANCEL_READING_AID")).length,
    )
    .toBe(1);

  await extension.page.getByRole("button", { name: "取消解释" }).click();
  await expect(extension.page.getByRole("alert")).toContainText("已取消");
  await expect.poll(() => providerServer.streamCloses.get("CANCEL_READING_AID")).toBe(1);
  await extension.page.screenshot({ path: testInfo.outputPath("hold-explanation-cancelled.png") });

  const marker = extension.page.locator("mark.wa-research-text.is-explanation");
  await expect(marker).toContainText("CANCEL_READING_AID");
  await marker.click();
  await expect(card).toContainText("解释已取消");
  await expect(extension.page.getByRole("button", { name: "重新解释" })).toBeVisible();
});

test("renders the Inline Agent card with the reference interaction model", async ({
  extension,
}, testInfo) => {
  await selectText(extension.page, "h1");
  await extension.page.getByRole("button", { name: "问 Agent" }).click();
  const inline = extension.page.getByRole("dialog", { name: "Inline Agent" });
  await expect(inline).toBeVisible();
  const resize = inline.locator(".wa-inline-resize");
  await expect(resize).toHaveCSS("position", "absolute");
  expect(await resize.getAttribute("data-tip")).toBeNull();
  expect(
    await resize.evaluate((button) => getComputedStyle(button, "::after").content),
  ).not.toContain("拖动调整大小");
  await expect(inline.getByRole("heading", { name: "问 Agent" })).toBeVisible();
  await expect(inline.getByRole("button", { name: "发送 Inline 问题" })).toBeDisabled();
  await inline.getByRole("button", { name: "更多提问选项" }).click();
  await inline.locator('input[type="file"]').setInputFiles({
    name: "inline-notes.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("Inline attachment preview"),
  });
  const preview = inline.getByRole("button", { name: "预览附件 inline-notes.txt" });
  await expect(preview).toBeEnabled();
  await preview.click();
  const dialog = extension.page.getByRole("dialog", { name: "预览 inline-notes.txt" });
  await expect(dialog.locator("pre")).toHaveText("Inline attachment preview");
  await extension.page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(preview).toBeFocused();
  await extension.page.screenshot({ path: testInfo.outputPath("inline-agent-card.png") });
});

test("restores an explicitly saved Inline draft and leaves no anchor for an empty draft", async ({
  extension,
}) => {
  const question = "刷新后继续追问这段内容";
  const pageUrl = extension.page.url();
  await selectText(extension.page, "h1");
  await extension.page.getByRole("button", { name: "问 Agent" }).click();

  const inline = extension.page.getByRole("dialog", { name: "Inline Agent" });
  const composer = inline.getByRole("combobox", { name: "围绕选区提问" });
  await expect(composer).toBeVisible();
  await extension.page.keyboard.press("Escape");
  await expect(inline).toBeHidden();
  expect(await extension.rpc<unknown[]>("research.anchor.list", { pageUrl })).toHaveLength(0);
  await selectText(extension.page, "h1");
  await extension.page.getByRole("button", { name: "问 Agent" }).click();
  await composer.fill(question);
  await expect
    .poll(() => extension.drafts())
    .toContainEqual(expect.objectContaining({ text: question }));
  await inline.getByRole("button", { name: "更多提问选项" }).click();
  await inline.getByRole("button", { name: "保存草稿" }).click();
  await expect
    .poll(() => extension.rpc<unknown[]>("research.anchor.list", { pageUrl }))
    .toHaveLength(1);
  await inline.getByRole("button", { name: "关闭 Inline Agent" }).click();

  await extension.page.reload();
  const openSavedConversation = extension.page.getByRole("button", {
    name: "打开已保存 Inline 对话",
  });
  await expect(openSavedConversation).toBeVisible();
  await openSavedConversation.click();

  await expect(
    extension.page.getByRole("dialog", { name: "Inline Agent" }).getByRole("combobox", {
      name: "围绕选区提问",
    }),
  ).toHaveValue(question);
});

test("keeps a growing Inline reply in view and separates intersecting selections", async ({
  extension,
  providerServer,
}, testInfo) => {
  const { page } = extension;
  const pageUrl = page.url();
  const question = "INLINE_VIEWPORT_REPLY";
  const reply = "选区问答保留上下文。";
  providerServer.agentResponder = ({ prompt }) =>
    prompt.includes(question)
      ? { content: Array.from({ length: 30 }, () => reply).join("\n\n") }
      : undefined;
  await selectText(page, "h1");
  await page.getByRole("button", { name: "问 Agent" }).click();
  const card = page.getByRole("dialog", { name: "Inline Agent" });
  const close = card.getByRole("button", { name: "关闭 Inline Agent" });
  await card.getByRole("combobox", { name: "围绕选区提问" }).fill(question);
  await card.getByRole("button", { name: "发送 Inline 问题" }).click();
  await expect(card.getByText(reply, { exact: true }).first()).toBeVisible();
  const assertCloseVisible = async () => {
    const viewport = page.viewportSize();
    const bounds = await close.boundingBox();
    if (!bounds || !viewport) throw new Error("Missing card close-button geometry");
    expect(bounds.x).toBeGreaterThanOrEqual(0);
    expect(bounds.y).toBeGreaterThanOrEqual(0);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(viewport.width);
    expect(bounds.y + bounds.height).toBeLessThanOrEqual(viewport.height);
  };
  await assertCloseVisible();
  await page.screenshot({ path: testInfo.outputPath("inline-answer.png") });
  await close.click();
  await page.reload();
  await page.getByRole("button", { name: "打开已保存 Inline 对话" }).click();
  await expect(card.getByText(reply, { exact: true }).first()).toBeVisible();
  await assertCloseVisible();
  await close.click();

  const point = await page.locator("h1 mark").evaluate((mark) => {
    const text = mark.firstChild;
    if (!text) throw new Error("Saved selection is missing");
    const range = document.createRange();
    range.setStart(text, 1);
    range.setEnd(text, 2);
    const { x, y, width, height } = range.getBoundingClientRect();
    return { x: x + width / 2, y: y + height / 2 };
  });
  await page.mouse.dblclick(point.x, point.y);
  await page.getByRole("button", { name: "问 Agent" }).click();
  await expect(card.locator(".wa-inline-selection")).toHaveText("Web");
  await expect(card.getByText(reply, { exact: true })).toHaveCount(0);
  await close.click();
  expect(await extension.rpc<unknown[]>("research.anchor.list", { pageUrl })).toHaveLength(1);
});

test("continues and deletes an Inline anchor from its text hover strip", async ({
  extension,
}, testInfo) => {
  const pageUrl = extension.page.url();
  const question = "保留并删除锚点会话";
  await selectText(extension.page, "h1");
  await extension.page.getByRole("button", { name: "问 Agent" }).click();
  const inline = extension.page.getByRole("dialog", { name: "Inline Agent" });
  await inline.getByRole("combobox", { name: "围绕选区提问" }).fill(question);
  await expect
    .poll(() => extension.drafts())
    .toContainEqual(expect.objectContaining({ text: question }));
  await inline.getByRole("button", { name: "更多提问选项" }).click();
  await inline.getByRole("button", { name: "保存草稿" }).click();
  await expect
    .poll(() => extension.rpc<unknown[]>("research.anchor.list", { pageUrl }))
    .toHaveLength(1);
  await inline.getByRole("button", { name: "关闭 Inline Agent" }).click();
  await extension.page.reload();

  const savedIcon = extension.page.getByRole("button", { name: "打开已保存 Inline 对话" });
  await expect(savedIcon).toBeVisible();
  await extension.page.locator("mark[data-web-assist-research]").hover();
  const continueButton = extension.page.getByRole("button", { name: /继续对话：/ });
  await expect(continueButton).toBeVisible();
  await extension.page.screenshot({ path: testInfo.outputPath("anchor-hover-actions.png") });
  await continueButton.click();
  await expect(continueButton).toBeHidden();
  await expect(extension.page.getByRole("dialog", { name: "Inline Agent" })).toBeVisible();
  await extension.page.reload();
  await expect(savedIcon).toBeVisible();
  await savedIcon.focus();
  await expect(extension.page.getByRole("button", { name: /继续对话：/ })).toBeVisible();
  await extension.page.getByRole("button", { name: /删除对话：/ }).click();
  const confirmation = extension.page.getByRole("alertdialog", { name: "删除 Inline 对话" });
  await expect(confirmation).toBeVisible();
  await confirmation.getByRole("button", { name: "确认删除" }).click();

  await expect(savedIcon).toBeHidden();
  await expect
    .poll(() => extension.rpc<unknown[]>("research.anchor.list", { pageUrl }))
    .toHaveLength(0);
  const remainingSessions = await extension.rpc<Array<{ conversation: { id: string } }>>(
    "agent.list",
    {},
  );
  expect(remainingSessions).toEqual([]);
});

test("keeps Inline and translation actions at least 44px on narrow touch layouts", async ({
  extension,
}) => {
  await extension.page.setViewportSize({ width: 390, height: 844 });
  await selectText(extension.page, "h1");
  await extension.page.getByRole("button", { name: "问 Agent" }).click();
  const inline = extension.page.getByRole("dialog", { name: "Inline Agent" });
  await inline.getByRole("button", { name: "更多提问选项" }).click();
  for (const control of [
    inline.getByRole("button", { name: "关闭 Inline Agent" }),
    inline.locator('label[data-tip="添加 Inline 附件"]'),
    inline.getByRole("button", { name: "发送 Inline 问题" }),
  ]) {
    const bounds = await control.boundingBox();
    expect(bounds?.width).toBeGreaterThanOrEqual(44);
    expect(bounds?.height).toBeGreaterThanOrEqual(44);
  }
  await inline.getByRole("button", { name: "关闭 Inline Agent" }).click();

  await selectText(extension.page, "h1");
  await extension.page.getByRole("button", { name: "翻译" }).click();
  const translation = extension.page.getByRole("dialog", { name: "翻译" });
  for (const control of [
    translation.getByRole("button", { name: "重新翻译" }),
    translation.getByRole("button", { name: "关闭翻译" }),
  ]) {
    const bounds = await control.boundingBox();
    expect(bounds?.width).toBeGreaterThanOrEqual(44);
    expect(bounds?.height).toBeGreaterThanOrEqual(44);
  }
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
  await expect(extension.page.getByText("evidence.txt")).toBeVisible();
  await expect
    .poll(() => extension.drafts())
    .toContainEqual(expect.objectContaining({ artifactIds: [expect.any(String)] }));
  await extension.page.getByRole("combobox", { name: "给 Agent 的指令" }).fill("ATTACHMENT_E2E");
  await extension.page.getByRole("button", { name: "发送指令" }).click();

  await expect
    .poll(() => extension.messages())
    .toContainEqual(
      expect.objectContaining({ content: "ATTACHMENT_E2E", artifactIds: [expect.any(String)] }),
    );
  await expect(extension.page.getByRole("button", { name: "预览附件 1" })).toBeVisible();
  await extension.page.getByRole("button", { name: "预览附件 1" }).click();
  const artifactDialog = extension.page.getByRole("dialog", { name: "预览 evidence.txt" });
  await expect(artifactDialog).toBeVisible();
  const artifactGeometry = await artifactDialog.evaluate((dialog) => {
    const rect = dialog.getBoundingClientRect();
    const panel = dialog.ownerDocument.querySelector<HTMLElement>(".wa-page-panel");
    const panelStyle = panel ? getComputedStyle(panel) : null;
    const style = getComputedStyle(dialog);
    const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
    const root = dialog.getRootNode();
    return {
      position: style.position,
      zIndex: Number.parseInt(style.zIndex, 10),
      panelZIndex: Number.parseInt(panelStyle?.zIndex ?? "0", 10),
      insideViewport:
        rect.left >= 0 && rect.top >= 0 && rect.right <= innerWidth && rect.bottom <= innerHeight,
      hitDialog:
        hit === dialog || dialog.contains(hit) || (root instanceof ShadowRoot && hit === root.host),
    };
  });
  expect(artifactGeometry.position).toBe("fixed");
  expect(artifactGeometry.zIndex).toBeGreaterThan(artifactGeometry.panelZIndex);
  expect(artifactGeometry.insideViewport).toBe(true);
  expect(artifactGeometry.hitDialog).toBe(true);
  await expect(extension.page.getByText("e2e attachment body")).toBeVisible();
  await extension.page.getByRole("button", { name: "关闭产物预览" }).click();

  await expect.poll(() => extension.runStatuses()).toContain("completed");
  await extension.page.reload();
  await openAgent(extension.page);
  await expect(extension.page.getByRole("button", { name: "预览附件 1" })).toBeVisible();

  const { bytes } = await nativeArtifactDownload(extension, "evidence.txt", () =>
    extension.page.getByRole("button", { name: "下载附件 1" }).click(),
  );
  expect(bytes.toString("utf8")).toBe("e2e attachment body");
});

test("keeps HTML attachments sandboxed until the user explicitly runs them", async ({
  extension,
  providerServer,
}) => {
  await openAgent(extension.page);
  const sandboxPingUrl = JSON.stringify(`${providerServer.primaryUrl}/sandbox-ping`);
  const html = `<!doctype html><html><body><main>HTML_ATTACHMENT_PREVIEW</main><script>
document.documentElement.dataset.previewRan="yes";
document.addEventListener("securitypolicyviolation", (event) => {
  if (event.effectiveDirective === "connect-src") document.documentElement.dataset.networkBlocked="yes";
});
fetch(${sandboxPingUrl})
  .then(() => { document.documentElement.dataset.fetchResult="allowed"; })
  .catch(() => { document.documentElement.dataset.fetchResult="rejected"; });
</script></body></html>`;
  await extension.page.getByLabel("添加附件").setInputFiles({
    name: "preview.html",
    mimeType: "text/html",
    buffer: Buffer.from(html),
  });
  await expect(extension.page.getByText("preview.html")).toBeVisible();
  await extension.page
    .getByRole("combobox", { name: "给 Agent 的指令" })
    .fill("HTML_ATTACHMENT_PREVIEW_E2E");
  await extension.page.getByRole("button", { name: "发送指令" }).click();
  await expect
    .poll(() => extension.messages())
    .toContainEqual(
      expect.objectContaining({
        content: "HTML_ATTACHMENT_PREVIEW_E2E",
        artifactIds: [expect.any(String)],
      }),
    );
  await expect.poll(() => extension.runStatuses()).toContain("completed");
  const sentMessage = (await extension.messages()).find(
    ({ content }) => content === "HTML_ATTACHMENT_PREVIEW_E2E",
  );
  const artifactId = sentMessage?.artifactIds[0];
  if (!artifactId) throw new Error("The HTML attachment reference was not persisted");
  const stored = await extension.rpc<{ artifact: { size: number }; base64: string }>(
    "artifact.get",
    { id: artifactId },
  );
  expect(stored.artifact.size).toBe(Buffer.byteLength(html));
  expect(Buffer.from(stored.base64, "base64").toString("utf8")).toBe(html);

  await extension.page.getByRole("button", { name: "预览附件 1" }).click();
  await expect(extension.page.getByRole("dialog", { name: "预览 preview.html" })).toBeVisible();
  const safeFrame = extension.page.locator('iframe[title="preview.html 安全预览"]');
  await expect
    .poll(() => safeFrame.evaluate((frame) => (frame as HTMLIFrameElement).srcdoc))
    .toContain("HTML_ATTACHMENT_PREVIEW");
  const safeHtml = extension.page.frameLocator('iframe[title="preview.html 安全预览"]');
  await expect(safeHtml.locator("main")).toHaveText("HTML_ATTACHMENT_PREVIEW");
  await expect(safeHtml.locator("html")).not.toHaveAttribute("data-preview-ran", "yes");

  await extension.page.getByRole("button", { name: "运行 HTML 预览" }).click();
  const runningHtml = extension.page.frameLocator('iframe[title="preview.html 运行预览"]');
  await expect(runningHtml.locator("html")).toHaveAttribute("data-preview-ran", "yes");
  await expect(runningHtml.locator("html")).toHaveAttribute("data-fetch-result", "rejected");
  await expect(runningHtml.locator("html")).toHaveAttribute("data-network-blocked", "yes");
  expect(providerServer.sandboxPingRequests).toBe(0);
  await extension.page.getByRole("button", { name: "关闭产物预览" }).click();
  await expect(extension.page.locator('iframe[sandbox="allow-scripts"]')).toHaveCount(0);
});

test("persists and restores a maximum-size attachment through the browser RPC", async ({
  extension,
}) => {
  test.setTimeout(90_000);
  await openAgent(extension.page);
  const size = 30 * 1024 * 1024;
  const bytes = Buffer.alloc(size, 0x61);
  const expectedHash = createHash("sha256").update(bytes).digest("hex");
  await extension.page.getByLabel("添加附件").setInputFiles({
    name: "large-attachment.bin",
    mimeType: "application/octet-stream",
    buffer: bytes,
  });

  await expect(extension.page.getByText("large-attachment.bin")).toBeVisible();
  await expect
    .poll(() => extension.drafts(), { timeout: 45_000 })
    .toContainEqual(expect.objectContaining({ artifactIds: [expect.any(String)] }));
  await expect
    .poll(() => extension.artifacts(), { timeout: 45_000 })
    .toContainEqual(expect.objectContaining({ name: "large-attachment.bin", size }));

  await extension.page
    .getByRole("combobox", { name: "给 Agent 的指令" })
    .fill("ATTACHMENT_MAX_SIZE_E2E");
  await extension.page.getByRole("button", { name: "发送指令" }).click();
  await expect
    .poll(() => extension.messages(), { timeout: 45_000 })
    .toContainEqual(
      expect.objectContaining({
        content: "ATTACHMENT_MAX_SIZE_E2E",
        artifactIds: [expect.any(String)],
      }),
    );
  await expect.poll(() => extension.runStatuses(), { timeout: 45_000 }).toContain("completed");

  await extension.page.reload();
  await openAgent(extension.page);
  await expect(extension.page.getByRole("button", { name: "下载附件 1" })).toBeVisible();
  const { bytes: downloaded } = await nativeArtifactDownload(
    extension,
    "large-attachment.bin",
    () => extension.page.getByRole("button", { name: "下载附件 1" }).click(),
  );
  expect(downloaded.byteLength).toBe(size);
  expect(createHash("sha256").update(downloaded).digest("hex")).toBe(expectedHash);
});

test("persists twenty canonical attachment references without embedding file bytes", async ({
  extension,
}) => {
  await openAgent(extension.page);
  await extension.page.getByLabel("添加附件").setInputFiles(
    Array.from({ length: 20 }, (_, index) => ({
      name: `evidence-${index + 1}.txt`,
      mimeType: "text/plain",
      buffer: Buffer.from(`attachment-${index + 1}`),
    })),
  );
  await expect(
    extension.page.getByRole("list", { name: "待发送附件" }).getByRole("listitem"),
  ).toHaveCount(20);
  await extension.page.getByRole("combobox", { name: "给 Agent 的指令" }).fill("TWENTY_FILES");
  await extension.page.getByRole("button", { name: "发送指令" }).click();

  await expect
    .poll(() => extension.messages())
    .toContainEqual(
      expect.objectContaining({ content: "TWENTY_FILES", artifactIds: expect.any(Array) }),
    );
  const sent = (await extension.messages()).find(({ content }) => content === "TWENTY_FILES");
  expect(sent?.artifactIds).toHaveLength(20);
  expect(JSON.stringify(sent)).not.toContain("attachment-20");
  await expect(extension.page.getByRole("button", { name: /^预览附件 /u })).toHaveCount(20);

  await extension.page.reload();
  await openAgent(extension.page);
  await expect(extension.page.getByRole("button", { name: /^预览附件 /u })).toHaveCount(20);
});
