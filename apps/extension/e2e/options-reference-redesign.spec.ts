import type { Page } from "@playwright/test";
import { expect, test, trustedRpc } from "./fixtures/extension";
import { isolateSidepanelEditorPort } from "./fixtures/sidepanel-editor";

test.use({ deviceScaleFactor: 2 });

const optionsTabs = [
  "Agent 安全护栏",
  "模型与 API 引擎",
  "斜杠指令与技能",
  "通用与数据管理",
  "服务与集成",
] as const;
const sideTabs = ["模型与接口", "Agent 安全", "快捷指令", "自动化通用"] as const;
const optionsSections = [
  "capabilities",
  "provider",
  "slash-commands",
  "extension-state",
  "services",
] as const;
const sideSections = ["quick-model", "quick-agent", "quick-commands", "quick-chat"] as const;
const nav = (page: Page) => page.getByRole("navigation", { name: "设置分类" });

async function assertWidth(page: Page, selector: string) {
  const { overflow, offenders } = await page.locator(selector).evaluate((element) => {
    const overflow = element.scrollWidth - element.clientWidth;
    const right = element.getBoundingClientRect().right;
    const offenders =
      overflow > 1
        ? [...element.querySelectorAll("*")]
            .map((child) => ({
              selector: `${child.localName}.${[...child.classList].join(".")}`,
              label: child.getAttribute("aria-label") ?? child.id,
              right: Math.round(child.getBoundingClientRect().right),
            }))
            .filter((child) => child.right > right + 1)
            .sort((left, right) => right.right - left.right)
            .slice(0, 8)
        : [];
    return { overflow, offenders };
  });
  expect(overflow, `${selector} overflow: ${JSON.stringify(offenders)}`).toBeLessThanOrEqual(1);
}

async function openSideSettings(page: Page) {
  await page.getByRole("button", { name: "更多对话操作" }).click();
  await page.getByRole("menuitem", { name: "设置", exact: true }).click();
  await expect(page.getByRole("heading", { name: "快捷配置" })).toBeVisible();
}

test("reference settings render at the supplied sizes in both themes", async ({
  extension,
  providerServer,
}, testInfo) => {
  test.setTimeout(90_000);
  await extension.configureProvider(providerServer.primaryUrl);
  const options = await extension.openExtensionPage("options.html");
  await options.setViewportSize({ width: 1440, height: 1000 });
  await expect(nav(options).getByRole("button")).toHaveCount(5);
  await isolateSidepanelEditorPort(extension.page);
  const side = await extension.openExtensionPage("sidepanel.html");
  await side.setViewportSize({ width: 380, height: 820 });
  await openSideSettings(side);
  await expect(nav(side).getByRole("button")).toHaveCount(4);
  const openFullSettings = side.getByRole("button", { name: "在新标签页打开完整设置" });
  const [fullSettings] = await Promise.all([
    side.context().waitForEvent("page"),
    openFullSettings.click(),
  ]);
  await expect(fullSettings).toHaveURL(
    (url) => url.pathname === "/options.html" && url.searchParams.get("focus") === "model",
  );
  await expect(nav(fullSettings).getByRole("button", { name: optionsTabs[1] })).toHaveAttribute(
    "aria-current",
    "true",
  );
  await fullSettings.close();

  for (const theme of ["dark", "light"] as const) {
    await options.emulateMedia({ colorScheme: theme });
    await side.emulateMedia({ colorScheme: theme });
    for (const [index, label] of optionsTabs.entries()) {
      await nav(options).getByRole("button", { name: label, exact: true }).click();
      await expect(
        options.locator(`[data-settings-section="${optionsSections[index]}"]`),
      ).toBeVisible();
      await assertWidth(options, ".wa-settings-options");
      await options.screenshot({
        path: testInfo.outputPath(`options-${theme}-${index + 1}.png`),
        animations: "disabled",
      });
    }
    for (const [index, label] of sideTabs.entries()) {
      await nav(side).getByRole("button", { name: label, exact: true }).click();
      await expect(side.locator(`[data-settings-section="${sideSections[index]}"]`)).toBeVisible();
      await assertWidth(side, ".wa-settings-sidepanel");
      await side.screenshot({
        path: testInfo.outputPath(`side-${theme}-${index + 1}.png`),
        animations: "disabled",
      });
    }
  }
  await options.setViewportSize({ width: 430, height: 820 });
  await options.emulateMedia({ colorScheme: "dark" });
  await nav(options).getByRole("button", { name: optionsTabs[0], exact: true }).click();
  await assertWidth(options, ".wa-settings-options");
  await options.screenshot({
    path: testInfo.outputPath("options-dark-430.png"),
    fullPage: true,
    animations: "disabled",
  });
  await side.setViewportSize({ width: 320, height: 590 });
  await nav(side).getByRole("button", { name: sideTabs[3], exact: true }).click();
  await assertWidth(side, ".wa-settings-sidepanel");
  await expect(side.getByRole("combobox", { name: "运行中发送方式" })).toBeInViewport();
  await side.screenshot({
    path: testInfo.outputPath("side-light-320.png"),
    animations: "disabled",
  });
});

test("reference settings preserve provider edits and advanced links", async ({
  extension,
  providerServer,
}) => {
  await extension.configureProvider(providerServer.primaryUrl);
  const options = await extension.openExtensionPage("options.html");
  await nav(options).getByRole("button", { name: optionsTabs[1], exact: true }).click();
  const model = options.getByRole("textbox", { name: "主模型", exact: true });
  await model.fill("reference-layout-model");
  await model.press("Tab");
  await expect(options.locator(".wa-save-footer")).toHaveClass(/is-saved/);
  await options.reload();
  await nav(options).getByRole("button", { name: optionsTabs[1], exact: true }).click();
  await expect(model).toHaveValue("reference-layout-model");
  await options.goto(new URL("?focus=custom-tools", options.url()).href);
  await options.getByRole("checkbox", { name: "显示高级选项" }).check();
  await expect(options.locator("#wa-extension-tools")).toBeVisible();
});

test("Options content keeps consistent insets across all four categories", async ({
  extension,
  providerServer,
}) => {
  await extension.configureProvider(providerServer.primaryUrl);
  const options = await extension.openExtensionPage("options.html");
  await options.getByRole("checkbox", { name: "显示高级选项" }).check();
  for (const width of [1440, 430, 320]) {
    await options.setViewportSize({ width, height: 900 });
    for (const [index, label] of optionsTabs.entries()) {
      await nav(options).getByRole("button", { name: label, exact: true }).click();
      const section = options.locator(`[data-settings-section="${optionsSections[index]}"]`);
      await expect(section).toBeVisible();
      const inset = width > 639 ? 20 : 14;
      const cards = await options
        .locator(".wa-opt-content .wa-settings-flow > section:visible")
        .evaluateAll((sections) =>
          sections
            .filter((section) =>
              section.matches(
                ".wa-settings-section, .wa-ref-commands, .wa-ref-backup, .wa-ref-general, [data-settings-section='starter-templates']",
              ),
            )
            .map((section) => {
              const style = getComputedStyle(section);
              return [
                section.getAttribute("data-settings-section"),
                style.paddingLeft,
                style.paddingRight,
              ];
            }),
        );
      expect(cards.length).toBeGreaterThan(0);
      for (const [name, left, right] of cards) {
        expect([left, right], `${width}px ${label} / ${name}`).toEqual([
          `${inset}px`,
          `${inset}px`,
        ]);
      }
      await assertWidth(options, ".wa-opt-content");
    }
  }
});

test("Options separates optional fields and keeps connection and output controls usable", async ({
  extension,
  providerServer,
}, testInfo) => {
  await extension.configureProvider(providerServer.primaryUrl);
  const options = await extension.openExtensionPage("options.html");
  await options.setViewportSize({ width: 400, height: 770 });
  const openModels = () => nav(options).getByRole("button", { name: optionsTabs[1] }).click();
  await openModels();

  const output = options.getByRole("region", { name: "推理参数" });
  const optional = options.getByRole("textbox", { name: "翻译模型（可选）" });
  const advanced = options.getByRole("checkbox", { name: "显示高级选项" });
  await expect(advanced).not.toBeChecked();
  await expect(optional).toBeHidden();
  await expect(options.getByRole("textbox", { name: "主模型" })).toHaveValue("e2e-agent");

  const testConnection = options.getByRole("button", { name: "测试连接", exact: true });
  await testConnection.click();
  await expect(options.getByText(/^连接成功/u)).toBeVisible();
  await testConnection.click();
  await expect(options.getByText(/^连接成功/u)).toBeVisible();
  await options.screenshot({ path: testInfo.outputPath("options-model-400.png") });

  await advanced.check();
  await expect(optional).toBeVisible();
  await expect(options.getByRole("group", { name: "联网搜索" })).toBeVisible();

  await options.setViewportSize({ width: 320, height: 770 });
  await assertWidth(options, ".wa-settings-options");
  const parameters = await output.boundingBox();
  if (!parameters) throw new Error("Missing Options model parameters");
  expect(parameters.x).toBeGreaterThanOrEqual(0);
  expect(parameters.x + parameters.width).toBeLessThanOrEqual(320);

  const number = output.getByRole("spinbutton", { name: "单轮输出上限" });
  const slider = output.getByRole("slider", { name: "调整最大输出上限" });
  await number.fill("48000");
  await number.press("Tab");
  // The slider track is logarithmic over 1…1,000,000, so its own value is a 0…1000 ratio;
  // the formatted number is what the user reads and what gets saved.
  await expect(slider).toHaveAttribute("aria-valuetext", "48000 tokens");
  await expect
    .poll(async () => {
      const settings = (await trustedRpc(options, "settings.get", {})) as {
        providers: { profiles: { id: string; maxOutputTokens?: number }[] };
      };
      return settings.providers.profiles.find(({ id }) => id === "e2e")?.maxOutputTokens;
    })
    .toBe(48000);

  await options.reload();
  await openModels();
  await expect(advanced).not.toBeChecked();
  await expect(optional).toBeHidden();
  await advanced.check();
  await expect(optional).toBeVisible();
  await expect(number).toHaveValue("48000");
});

test("Options safety cards inset their labels and controls from both edges", async ({
  extension,
}, testInfo) => {
  const options = await extension.openExtensionPage("options.html");
  const execution = options.getByRole("region", { name: "执行与权限" });
  const guardrails = options.getByRole("region", { name: "工具权限矩阵" });
  await nav(options).getByRole("button", { name: optionsTabs[0], exact: true }).click();
  await options.getByRole("checkbox", { name: "显示高级选项" }).check();

  for (const width of [1440, 430, 360]) {
    await options.setViewportSize({ width, height: 1000 });
    const minimum = width > 600 ? 16 : 12;
    const insets = await execution.locator(".wa-capability-subgroup-card").evaluate((card) => {
      const rect = (selector: string) => {
        const element = card.querySelector(selector);
        if (!element) throw new Error(`Missing safety control: ${selector}`);
        return element.getBoundingClientRect();
      };
      const bounds = card.getBoundingClientRect();
      const grid = rect(".wa-execution-preset-grid");
      const legend = rect("legend");
      const risk = rect(".wa-risk");
      const riskLabel = rect(".wa-risk .wa-capability-copy");
      const riskSwitch = rect(".wa-risk .wa-switch");
      const channelLabel = rect(".wa-capability-mode .wa-field-label");
      const channelControl = rect(".wa-capability-transport-control");
      return {
        legendTop: legend.top - bounds.top,
        legendLeft: legend.left - bounds.left,
        gridLeft: grid.left - bounds.left,
        gridRight: bounds.right - grid.right,
        riskLeft: risk.left - bounds.left,
        riskRight: bounds.right - risk.right,
        riskLabelLeft: riskLabel.left - risk.left,
        riskSwitchRight: risk.right - riskSwitch.right,
        channelLeft: channelLabel.left - bounds.left,
        channelRight: bounds.right - channelControl.right,
      };
    });
    for (const [name, value] of Object.entries(insets)) {
      const expected = name === "riskLabelLeft" || name === "riskSwitchRight" ? 12 : minimum;
      expect(value, `${width}px ${name}`).toBeGreaterThanOrEqual(expected);
    }
    expect(insets.legendLeft).toBeCloseTo(insets.gridLeft, 0);

    const matrixRow = guardrails.locator(".wa-capability-row").filter({
      has: options.getByRole("switch", { name: "启用 DOM 编辑工具组" }),
    });
    await expect(matrixRow).toBeVisible();
    const matrixInsets = await matrixRow.evaluate((row) => {
      const bounds = row.getBoundingClientRect();
      const label = row.querySelector(".wa-capability-copy")?.getBoundingClientRect();
      const control = row.querySelector(".wa-switch")?.getBoundingClientRect();
      if (!label || !control) throw new Error("Missing matrix label or switch");
      return [label.left - bounds.left, bounds.right - control.right];
    });
    for (const inset of matrixInsets) expect(inset).toBeGreaterThanOrEqual(minimum);
    await assertWidth(options, ".wa-settings-options");
    await options.screenshot({
      path: testInfo.outputPath(`options-safety-${width}.png`),
      animations: "disabled",
    });
  }
});
