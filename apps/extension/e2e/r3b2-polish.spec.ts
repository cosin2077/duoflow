import { expect, test } from "./fixtures/extension";

test.afterEach(({ providerServer }) => {
  delete providerServer.agentResponder;
});

for (const width of [320, 360, 600]) {
  test(`${width}px settings and attachment geometry`, async ({
    extension,
    providerServer,
  }, testInfo) => {
    await extension.configureProvider(providerServer.primaryUrl);
    const panel = await extension.openExtensionPage("sidepanel.html");
    await panel.setViewportSize({ width, height: 820 });
    const nav = panel.getByRole("navigation", { name: "Web Assist 导航" });
    await nav.getByRole("button", { name: "打开设置", exact: true }).click();
    const discovery = panel.locator(".wa-settings-discovery");
    await expect(discovery).toBeVisible();
    const bounds = await discovery.boundingBox();
    expect(bounds?.height).toBe(88);
    const tools = await panel.locator(".wa-set-search").boundingBox();
    expect(tools?.height).toBeLessThanOrEqual(36);
    expect(bounds && bounds.x + bounds.width).toBeLessThanOrEqual(width);
    const tabs = panel.getByRole("navigation", { name: "设置分类" });
    const tops = await tabs
      .getByRole("button")
      .evaluateAll((items) => items.map((item) => item.getBoundingClientRect().top));
    expect(new Set(tops).size).toBe(1);
    await tabs.getByRole("button", { name: "服务与备份" }).click();
    await expect(tabs.getByRole("button", { name: "服务与备份" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    const visible = await tabs.getByRole("button", { name: "服务与备份" }).evaluate((item) => {
      const rect = item.getBoundingClientRect();
      const parent = item.parentElement?.getBoundingClientRect();
      if (!parent) throw new Error("Missing category container");
      return rect.left >= parent.left && rect.right <= parent.right + 1;
    });
    expect(visible).toBe(true);
    const card = await panel
      .locator(".wa-set-body:not([hidden]) > .wa-set-group")
      .first()
      .boundingBox();
    const sticky = await discovery.boundingBox();
    if (!card || !sticky) throw new Error("Missing settings geometry");
    expect(card.y).toBeGreaterThanOrEqual(sticky.y + sticky.height);
    await panel.getByRole("searchbox", { name: "搜索设置" }).focus();
    await expect(panel.getByRole("button", { name: "取消", exact: true })).toBeVisible();
    await panel.getByRole("button", { name: "取消", exact: true }).click();
    expect((await discovery.boundingBox())?.height).toBe(88);
    await panel.screenshot({ path: testInfo.outputPath(`settings-${width}.png`) });
    await nav.getByRole("button", { name: "对话", exact: true }).click();
    await panel.locator('.wa-composer input[type="file"]').setInputFiles(
      Array.from({ length: 6 }, (_, i) => ({
        name: `很长的附件名称-${i}.txt`,
        mimeType: "text/plain",
        buffer: Buffer.from("synthetic layout fixture"),
      })),
    );
    const tray = panel.locator(".wa-composer-card .wa-attachment-tray");
    await expect(tray.locator("li")).toHaveCount(6);
    await tray.hover();
    await panel.mouse.wheel(1600, 0);
    await expect.poll(() => tray.evaluate((element) => element.scrollLeft)).toBeGreaterThan(0);
    const geometry = await tray.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      const card = element.closest(".wa-composer-card")?.getBoundingClientRect();
      if (!card) throw new Error("Missing composer card");
      const last = element.querySelector("li:last-child button")?.getBoundingClientRect();
      if (!last) throw new Error("Missing attachment remove button");
      return {
        right: rect.right,
        cardRight: card.right,
        lastRight: last.right,
        scroll: element.scrollWidth > element.clientWidth,
      };
    });
    expect(geometry.right).toBeLessThanOrEqual(geometry.cardRight);
    expect(geometry.right).toBeLessThanOrEqual(width);
    expect(geometry.lastRight).toBeLessThanOrEqual(geometry.right + 1);
    expect(geometry.scroll).toBe(true);
    await panel.getByRole("button", { name: "移除附件 很长的附件名称-5.txt" }).click();
    await expect(tray.locator("li")).toHaveCount(5);
    await panel.screenshot({ path: testInfo.outputPath(`attachments-${width}.png`) });
  });
}

test("task filters stay on one line and short stopped output has no expand action", async ({
  extension,
  providerServer,
}, testInfo) => {
  providerServer.agentResponder = () => ({ hold: true, progress: "简短结果摘要。" });
  await extension.configureProvider(providerServer.primaryUrl);
  await extension.page.getByRole("button", { name: "打开 Web Assist" }).click();
  await extension.page
    .getByRole("combobox", { name: "给 Agent 的指令" })
    .fill("## 一个超过九个字的任务标题，请提取页面要点");
  await extension.page.getByRole("button", { name: "发送指令" }).click();
  await expect(extension.page.getByText("简短结果摘要。", { exact: true })).toBeVisible();
  await extension.page.getByRole("button", { name: "停止任务", exact: true }).click();
  await extension.page
    .getByRole("alertdialog", { name: "停止当前任务？" })
    .getByRole("button", { name: "确认停止", exact: true })
    .click();
  await expect.poll(() => extension.runStatuses()).toContain("aborted");
  await expect(extension.page.getByRole("button", { name: "收起长消息" })).toHaveCount(0);
  const panel = await extension.openExtensionPage("sidepanel.html");
  await panel
    .getByRole("navigation", { name: "Web Assist 导航" })
    .getByRole("button", { name: "任务", exact: true })
    .click();
  for (const width of [320, 360, 600]) {
    await panel.setViewportSize({ width, height: 820 });
    const filters = panel.getByRole("toolbar", { name: "按状态筛选" });
    const rows = await filters.locator("button").evaluateAll((items) =>
      items.map((item) => ({
        top: item.getBoundingClientRect().top,
        nowrap: getComputedStyle(item).whiteSpace,
      })),
    );
    expect(new Set(rows.map((row) => row.top)).size).toBe(1);
    expect(rows.every((row) => row.nowrap === "nowrap")).toBe(true);
    if (width < 600) {
      await panel.getByRole("navigation", { name: "运行列表" }).getByRole("button").first().click();
    }
    await expect(panel.locator(".wa-run-summary-text")).toHaveText("简短结果摘要。");
    await expect(panel.getByRole("button", { name: "展开全文" })).toHaveCount(0);
    const summary = await panel.locator(".wa-run-result-summary").boundingBox();
    const facts = await panel.locator(".wa-run-detail dl").boundingBox();
    if (!summary || !facts) throw new Error("Missing task geometry");
    expect(summary.y).toBeGreaterThanOrEqual(facts.y + facts.height);
    expect(summary.x + summary.width).toBeLessThanOrEqual(width);
    await panel.screenshot({ path: testInfo.outputPath(`tasks-${width}.png`) });
    if (width < 600) await panel.getByRole("button", { name: "‹ 全部任务" }).click();
  }
});

test("320px server secret hints fit and menu rings follow input modality", async ({
  extension,
  providerServer,
}) => {
  await extension.configureProvider(providerServer.primaryUrl);
  await extension.configureServer(providerServer.primaryUrl, "synthetic-r3b2");
  const panel = await extension.openExtensionPage("sidepanel.html");
  await panel.setViewportSize({ width: 320, height: 820 });
  const more = panel.getByRole("button", { name: "更多对话操作" });
  await more.click();
  const menu = panel.getByRole("menu", { name: "更多对话操作" });
  await expect(menu).toBeVisible();
  const first = menu.locator('[role="menuitem"]:not(:disabled)').first();
  expect(await first.evaluate((item) => getComputedStyle(item).outlineStyle)).toBe("none");
  await more.click();
  await expect(menu).toHaveCount(0);
  expect(await more.evaluate((item) => getComputedStyle(item).outlineStyle)).toBe("none");
  await more.press("ArrowDown");
  await expect(menu).toBeVisible();
  expect(
    await menu
      .getByRole("menuitem")
      .first()
      .evaluate((item) => getComputedStyle(item).outlineStyle),
  ).not.toBe("none");
  await menu.locator('[role="menuitem"]:not(:disabled)').first().press("Escape");
  const nav = panel.getByRole("navigation", { name: "Web Assist 导航" });
  await nav.getByRole("button", { name: "打开设置", exact: true }).click();
  await panel
    .getByRole("navigation", { name: "设置分类" })
    .getByRole("button", { name: "服务与备份" })
    .click();
  const token = panel.locator("#wa-server-token");
  await expect(token).toHaveAttribute("placeholder", "已配置");
  const measureHint = async (selector: string) => {
    const metrics = await panel.locator(selector).evaluate((input: HTMLInputElement) => {
      const style = getComputedStyle(input);
      const context = document.createElement("canvas").getContext("2d");
      if (!context) throw new Error("Text measurement unavailable");
      context.font = style.font;
      return {
        text: context.measureText(input.placeholder).width,
        available:
          input.clientWidth -
          Number.parseFloat(style.paddingLeft) -
          Number.parseFloat(style.paddingRight),
      };
    });
    expect(metrics.text).toBeLessThanOrEqual(metrics.available);
  };
  await measureHint("#wa-server-token");
  await panel.getByRole("combobox", { name: "鉴权方式" }).click();
  await panel.getByRole("option", { name: "用户名与密码" }).click();
  const password = panel.locator("#wa-server-password");
  await password.fill("synthetic-r3b2-password");
  await password.press("Tab");
  await expect(password).toHaveAttribute("placeholder", "已配置");
  await measureHint("#wa-server-password");
});
