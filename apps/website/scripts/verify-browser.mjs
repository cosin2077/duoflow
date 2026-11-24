// Run with a caller-owned Playwright page after acquiring the browser resource.
// Does not launch a browser, change permissions or call a model provider.
export async function verifyBrowser(page, base = "http://127.0.0.1:4328") {
  if (!["127.0.0.1", "localhost", "[::1]"].includes(new URL(base).hostname)) {
    throw new Error("Browser verification is restricted to a local website instance.");
  }
  const results = [];
  let assertions = 0;
  function check(value, message) {
    assertions++;
    if (!value) throw new Error(message);
  }
  for (const language of ["zh", "en"]) {
    const zh = language === "zh";
    const url = new URL(zh ? "/" : "/en/", base).href;
    for (const width of [320, 390, 681, 768, 960, 1440]) {
      await page.setViewportSize({ width, height: 844 });
      await page.goto(url);
      for (const [key, label] of [
        ["xcollect", zh ? "X 刷推采集 100 条" : "X.com 100-post scrape"],
        ["teach", zh ? "教我做一遍" : "Teach me once"],
        ["overlay", zh ? "改造当前页面" : "Restyle this page"],
        ["compare", zh ? "跨页对比看板" : "Cross-tab board"],
        ["extract", zh ? "翻页导出 CSV" : "Paginate to CSV"],
        ["research", zh ? "深度可溯源调研" : "Cited research"],
      ]) {
        await page
          .locator(".demo-scenarios")
          .getByRole("tab", { name: label, exact: true })
          .click();
        const panel = page.locator(`#demo-panel-${key}`);
        check(await panel.isVisible(), `${language}/${width}/${key}: selected panel visible`);
        if (key !== "xcollect") {
          check(
            await panel.locator("[data-demo-user]").isHidden(),
            "An unsent example must not display a sent message",
          );
          await panel
            .getByRole("button", { name: zh ? "发送示例" : "Send example", exact: true })
            .click();
          check(
            await panel.locator("[data-demo-result]").isVisible(),
            "Sending must reveal the result",
          );
          check(
            await panel.locator("[data-demo-user]").isVisible(),
            "Sending must reveal the user message",
          );
          check(
            await panel
              .getByRole("button", { name: zh ? "重播示例" : "Replay example", exact: true })
              .isVisible(),
            "A completed send must become replay",
          );
        }
        if (key === "teach") {
          await panel
            .getByRole("button", { name: zh ? "重播示例" : "Replay example", exact: true })
            .click();
          await page.keyboard.press("Tab");
          check(
            await panel
              .getByRole("button", { name: zh ? "拒绝" : "Reject", exact: true })
              .evaluate((el) => el === document.activeElement),
            "Approval choices must be reachable immediately after sending",
          );
          await page.keyboard.press("Enter");
          check(
            (await panel.locator("[data-demo-page-status]").innerText()) ===
              (zh ? "尚未提交" : "Not submitted"),
            "Rejection must leave the example unsubmitted",
          );
          await panel
            .getByRole("button", { name: zh ? "重播示例" : "Replay example", exact: true })
            .click();
          check(
            await panel.locator("[data-demo-decision-result]").isHidden(),
            "Replay must clear the old outcome",
          );
          await panel
            .getByRole("button", { name: zh ? "批准并继续" : "Approve and continue", exact: true })
            .click();
          check(
            (await panel.locator("[data-demo-page-status]").innerText()) ===
              (zh ? "示例已提交" : "Example submitted"),
            "Approval must update the example page",
          );
          check(
            !(await panel.locator("[data-demo-action-description]").innerText()).includes(
              zh ? "需要你的确认" : "needs your approval",
            ),
            "A decided action must not claim it still needs approval",
          );
        }
        check(
          await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
          `${language}/${width}/${key}: horizontal overflow`,
        );
      }
      results.push({ language, width, scenarios: 5 });
    }
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(url);
    const preview = page.locator("#demo-panel-xcollect");
    await preview
      .getByRole("button", { name: zh ? "关闭示例对话" : "Close example conversation" })
      .click();
    const reopen = preview.getByRole("button", {
      name: zh ? "重新打开示例对话" : "Reopen example conversation",
    });
    check(
      (await preview.locator(".demo-chat").isHidden()) && (await reopen.isVisible()),
      "Closing the conversation must reveal its page entry",
    );
    check(
      await reopen.evaluate((el) => el === document.activeElement),
      "Closing must move focus to the page entry",
    );
    await page.keyboard.press("Enter");
    check(
      (await preview.locator(".demo-chat").isVisible()) && (await reopen.isHidden()),
      "Opening must hide the floating entry",
    );
    check(
      await preview.locator("[data-demo-result]").isVisible(),
      "Reopening must preserve the conversation",
    );
    const product = page.getByRole("button", { name: zh ? "产品" : "Product", exact: true });
    await product.hover();
    await product.click();
    check(
      (await product.getAttribute("aria-expanded")) === "true",
      "First desktop click must open navigation",
    );
    await page.keyboard.press("Escape");
    check(
      (await product.getAttribute("aria-expanded")) === "false",
      "Escape must close navigation",
    );
    check(
      await product.evaluate((el) => el === document.activeElement),
      "Escape must restore navigation focus",
    );
    const first = page.getByRole("tab", {
      name: zh ? "X 刷推采集 100 条" : "X.com 100-post scrape",
      exact: true,
    });
    await first.focus();
    await page.keyboard.press("ArrowDown");
    check(
      (await first.getAttribute("aria-selected")) === "true",
      "Horizontal tabs must not activate on ArrowDown",
    );
    await page.keyboard.press("ArrowRight");
    check(
      (await page
        .getByRole("tab", { name: zh ? "教我做一遍" : "Teach me once", exact: true })
        .getAttribute("aria-selected")) === "true",
      "Horizontal tabs must activate on ArrowRight",
    );
    await page.locator("#capability-tab-1").click();
    await page.locator('a[href="#demo-panel-compare"]').click();
    await page.waitForFunction(() => document.activeElement?.id === "demo-panel-compare");
    check(
      await page.locator("#demo-panel-compare").isVisible(),
      "Deep links must reveal and focus the target scenario",
    );
    await page.setViewportSize({ width: 768, height: 600 });
    await page.goto(url);
    await page
      .getByRole("button", { name: zh ? "打开导航" : "Open navigation", exact: true })
      .click();
    await product.click();
    check(
      await page.locator("#navigation").evaluate((el) => {
        const box = el.getBoundingClientRect();
        return box.bottom <= innerHeight + 1 && getComputedStyle(el).overflowY === "auto";
      }),
      "Tablet navigation must fit the viewport and scroll",
    );
    await page.locator('.nav-panel-main a[href$="#writing"]').click();
    await page.locator("#writing").waitFor({ state: "visible", timeout: 5000 });
    check(
      (await page.locator(".menu-toggle").getAttribute("aria-expanded")) === "false",
      "Mobile navigation must close after choosing a link",
    );
    check(
      await page.locator("#writing").isVisible(),
      "Navigation must reveal hidden capability panels",
    );
  }
  return { ok: true, assertions, viewports: results, base };
}
