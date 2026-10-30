import { mkdir, writeFile } from "node:fs/promises";
import { expect, test } from "./fixtures/extension";

const shots = "/tmp/r3b2-redesign-shots";
for (const width of [360, 320, 600]) {
  test(`approved settings layout ${width}px`, async ({ extension, providerServer }, testInfo) => {
    await mkdir(shots, { recursive: true });
    await extension.configureProvider(providerServer.primaryUrl);
    const panel = await extension.openExtensionPage("sidepanel.html");
    const emulation = await extension.context.newCDPSession(panel);
    // Capture at the design's native DPR=2; Page.screenshot normalizes this CDP override to the fixture's DPR=1.
    const capture = async (name: string) => {
      const image = await emulation.send("Page.captureScreenshot", {
        format: "png",
        fromSurface: true,
        captureBeyondViewport: false,
      });
      await writeFile(`${shots}/${name}-${width}.png`, Buffer.from(image.data, "base64"));
    };
    const resize = async (height: number) => {
      await panel.setViewportSize({ width, height });
      await emulation.send("Emulation.setDeviceMetricsOverride", {
        width,
        height,
        deviceScaleFactor: 2,
        mobile: false,
      });
    };
    await extension.page.bringToFront();
    await resize(width === 600 ? 1170 : 1188);
    const nav = panel.getByRole("navigation", { name: "Web Assist 导航" });
    await nav.getByRole("button", { name: "打开设置", exact: true }).click();
    await expect(panel.locator(".wa-set-top")).toBeVisible();
    await expect(panel.locator('.wa-site-toggle[data-site-key="model"]')).toBeEnabled();
    await panel.bringToFront();
    expect((await panel.locator(".wa-set-top").boundingBox())?.height).toBe(88);
    await panel.getByRole("combobox", { name: "搜索服务" }).click();
    await panel.getByRole("option", { name: "Tavily", exact: true }).click();
    const key = panel.getByRole("textbox", { name: "主模型", exact: true });
    await key.fill("gpt-4.1");
    await key.press("Tab");
    await panel.getByRole("button", { name: "测试连接", exact: true }).click();
    await expect(panel.getByText(/^连接成功 ·/)).toBeVisible();
    const base = panel.getByRole("textbox", { name: "API Base", exact: true });
    await base.fill("https://api.openai.com/v1");
    await base.press("Tab");
    const scope = panel.getByRole("button", { name: "此配置仅本站生效：主模型", exact: true });
    await key.focus();
    await key.press("Tab");
    await expect(scope).toBeFocused();
    await expect(scope.locator(".wa-set-scope-label")).toBeVisible();
    await scope.click();
    const apiKey = panel.locator("#wa-provider-api-key");
    await apiKey.fill("sk-proj-xxxxxxxxxxxx");
    await apiKey.focus();
    await expect(apiKey).toHaveCSS("background-color", "rgb(255, 255, 255)");
    const fieldMetrics = await apiKey.evaluate((node) => {
      const style = getComputedStyle(node);
      const label = node.closest(".wa-set-field")?.querySelector(".wa-set-field-head > label");
      if (!label) throw new Error("Missing field heading");
      return {
        labelWeight: getComputedStyle(label).fontWeight,
        font: style.font,
        letterSpacing: style.letterSpacing,
        height: node.getBoundingClientRect().height,
        radius: style.borderRadius,
        background: style.backgroundColor,
        outline: style.boxShadow,
      };
    });
    expect(fieldMetrics.labelWeight).toBe("500");
    expect(fieldMetrics.letterSpacing).toBe("2px");
    expect(fieldMetrics.height).toBe(40);
    expect(fieldMetrics.radius).toBe("10px");
    expect(fieldMetrics.background).toBe("rgb(255, 255, 255)");
    expect(fieldMetrics.outline).not.toBe("none");
    const metrics = await panel.locator(".wa-set-top").evaluate((top) => {
      const root = top.getRootNode() as ShadowRoot;
      const tabs = root.querySelector(".wa-set-tabs");
      return {
        dpr: devicePixelRatio,
        documentWidth: document.documentElement.scrollWidth,
        viewport: innerWidth,
        top: top.getBoundingClientRect().height,
        rows: new Set(
          [...(tabs?.querySelectorAll("button") ?? [])].map(
            (item) => item.getBoundingClientRect().top,
          ),
        ).size,
      };
    });
    expect(metrics.dpr).toBe(2);
    expect(metrics.documentWidth).toBe(width);
    expect(metrics.rows).toBe(1);
    await testInfo.attach(`metrics-${width}.json`, {
      body: Buffer.from(JSON.stringify({ ...metrics, field: fieldMetrics })),
      contentType: "application/json",
    });
    await expect(panel.locator(".wa-page-toast")).toHaveCount(0, { timeout: 10_000 });
    await capture("model");
    const tabs = panel.getByRole("navigation", { name: "设置分类" });
    await tabs.getByRole("button", { name: "概览", exact: true }).click();
    await resize(866);
    await expect(panel.locator(".wa-page-toast")).toHaveCount(0, { timeout: 10_000 });
    await capture("overview");
    const search = panel.getByRole("searchbox", { name: "搜索设置" });
    await search.fill("模型");
    await expect(panel.getByRole("listbox", { name: "搜索结果" }).getByRole("option")).toHaveCount(
      4,
    );
    await resize(720);
    await expect(panel.locator(".wa-page-toast")).toHaveCount(0, { timeout: 10_000 });
    await capture("search");
    await search.press("ArrowDown");
    await search.press("Enter");
    await expect(panel.getByRole("switch", { name: "显示高级选项" })).toBeChecked();
    await expect(panel.getByRole("textbox", { name: "翻译模型（可选）" })).toBeFocused();
    await search.fill("模型");
    await search.press("Escape");
    await expect(search).toHaveValue("");
    await expect(panel.getByRole("alertdialog")).toHaveCount(0);
    await search.press("Escape");
    await expect(tabs).toBeVisible();
    await expect(panel.getByRole("alertdialog")).toHaveCount(0);
    await search.fill("模型");
    await panel.locator(".wa-set-scroll").click({ position: { x: 2, y: 500 } });
    await expect(search).toHaveValue("");
    await expect(tabs).toBeVisible();
    await expect(panel.getByRole("alertdialog")).toHaveCount(0);
    for (const category of [
      "概览",
      "模型",
      "Agent 与安全",
      "交互",
      "自定义扩展",
      "任务",
      "服务与备份",
    ]) {
      await tabs.getByRole("button", { name: category, exact: true }).click();
      const check = await panel.locator(".wa-set-body:not([hidden])").evaluate((body) => {
        const groups = [...body.querySelectorAll<HTMLElement>(".wa-set-group")]
          .map((group) => group.getBoundingClientRect())
          .filter((rect) => rect.width && rect.height);
        const master = groups[0];
        const next = groups[1];
        const overflowing = [...body.querySelectorAll<HTMLElement>("*")]
          .filter((node) => {
            const r = node.getBoundingClientRect();
            return r.width > 0 && r.right > innerWidth + 1 && !node.closest(".wa-set-tabs");
          })
          .map((node) => node.className);
        return {
          overflow: overflowing,
          gap: master && next && next.height ? next.top - master.bottom : 24,
        };
      });
      expect(check.overflow).toEqual([]);
      // Each category starts immediately after the common master group; no empty card can stretch.
      expect(check.gap).toBe(24);
      await panel.screenshot({ path: testInfo.outputPath(`category-${category}-${width}.png`) });
    }
  });
}
