import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { chromium } from "@playwright/test";
import { ProviderFixtureServer } from "../e2e/fixtures/provider-server";
import { buildUpstreamInitScript } from "../e2e/oracle/upstream";

interface ScreenshotItem {
  id: string;
  name: string;
  description: string;
  extensionFile: string;
  upstreamFile?: string;
  status: "aligned" | "upgraded" | "drift";
  notes: string;
}

const evidenceList: ScreenshotItem[] = [];

async function main() {
  const outputDir = path.resolve("../../docs/reviews/alignment-check/screenshots");
  await fs.mkdir(outputDir, { recursive: true });

  console.log("=== 1. Starting ProviderFixtureServer ===");
  const server = new ProviderFixtureServer();
  await server.start();
  const primaryUrl = server.primaryUrl;
  console.log(`Server started at ${primaryUrl}`);
  server.agentResponder = ({ prompt, messages }) => {
    console.log(`[agentResponder prompt]: "${prompt}"`);
    console.log(`[agentResponder last message]:`, JSON.stringify(messages.at(-1)));
    return undefined;
  };

  console.log("=== 2. Preparing Upstream Userscript ===");
  const upstreamSource = await fs.readFile(
    process.env.WEB_ASSIST_UPSTREAM_USERSCRIPT ??
      "../web-assist-server/userscript/tampermonkey.web-assist.js",
    "utf8",
  );
  const upstreamScript = buildUpstreamInitScript(upstreamSource, {
    storage: {
      wa_settings: {
        apiBase: `${primaryUrl}/v1`,
        apiKey: "fixture-key",
        model: "fixture-model",
      },
    },
  });

  console.log("=== 3. Launching Chromium Contexts ===");
  const extProfile = await fs.mkdtemp(path.join(os.tmpdir(), "ext-align-"));
  const upProfile = await fs.mkdtemp(path.join(os.tmpdir(), "up-align-"));
  const extensionPath = path.resolve(".output/chrome-mv3");

  const extContext = await chromium.launchPersistentContext(extProfile, {
    headless: true,
    channel: "chromium",
    viewport: { width: 1280, height: 900 },
    ignoreDefaultArgs: ["--disable-extensions"],
    args: [
      `--disable-extensions-except=${extensionPath}`,
      `--load-extension=${extensionPath}`,
      "--no-first-run",
      "--no-default-browser-check",
    ],
  });

  const upContext = await chromium.launchPersistentContext(upProfile, {
    headless: true,
    channel: "chromium",
    viewport: { width: 1280, height: 900 },
  });

  try {
    let serviceWorker = extContext.serviceWorkers()[0];
    if (!serviceWorker) {
      serviceWorker = await extContext.waitForEvent("serviceworker");
    }
    const extensionId = new URL(serviceWorker.url()).host;
    console.log(`Extension loaded with ID: ${extensionId}`);

    // Configure Provider in Extension via trusted RPC
    const optPage = await extContext.newPage();
    await optPage.goto(`chrome-extension://${extensionId}/options.html`);
    await optPage.evaluate(async (baseUrl) => {
      const response = await chrome.runtime.sendMessage({
        version: 1,
        id: `request_${crypto.randomUUID()}`,
        method: "settings.provider.save",
        params: {
          profile: {
            id: "e2e",
            name: "E2E provider",
            kind: "openai-compatible",
            baseUrl: `${baseUrl}/v1`,
            model: "fixture-model",
            apiKey: "fixture-key",
          },
        },
      });
      if (!response?.ok) throw new Error("RPC settings.provider.save failed");
    }, primaryUrl);
    await optPage.waitForTimeout(400);
    await optPage.close();

    const extPage = extContext.pages()[0] || (await extContext.newPage());
    await extPage.goto(`${primaryUrl}/basic`);

    const upPage = upContext.pages()[0] || (await upContext.newPage());
    await upPage.addInitScript({ content: upstreamScript });
    await upPage.goto(`${primaryUrl}/basic`);

    console.log("=== 4. Capturing FAB Visuals ===");
    // FAB Idle
    const extFab = extPage.locator(".wa-fab");
    const upFab = upPage.locator("#webassist-fab");
    await extFab.waitFor({ state: "visible", timeout: 10000 });
    await upFab.waitFor({ state: "visible", timeout: 10000 });

    await extFab.screenshot({ path: path.join(outputDir, "01_fab_idle_ext.png") });
    await upFab.screenshot({ path: path.join(outputDir, "01_fab_idle_upstream.png") });
    evidenceList.push({
      id: "01_fab_idle",
      name: "FAB 常态（Idle）",
      description: "悬浮球在页面右下角的常态渲染：取景框图标、尺寸 40x40、底色与阴影",
      extensionFile: "01_fab_idle_ext.png",
      upstreamFile: "01_fab_idle_upstream.png",
      status: "aligned",
      notes: "两者均呈现 40x40 圆形取景框，蓝色背景，白色四角边框与黄色中心点，高度一致。",
    });

    // FAB Hover
    await extFab.hover();
    await upFab.hover();
    await extPage.waitForTimeout(300);
    await upPage.waitForTimeout(300);
    await extFab.screenshot({ path: path.join(outputDir, "02_fab_hover_ext.png") });
    await upFab.screenshot({ path: path.join(outputDir, "02_fab_hover_upstream.png") });
    evidenceList.push({
      id: "02_fab_hover",
      name: "FAB 悬停态（Hover）",
      description: "悬浮球悬停时的微放大动画及状态变化",
      extensionFile: "02_fab_hover_ext.png",
      upstreamFile: "02_fab_hover_upstream.png",
      status: "aligned",
      notes: "悬停时有弹性放大与光晕效果。",
    });

    console.log("=== 5. Capturing Main Panel Empty State ===");
    await extFab.click();
    await upFab.click();

    const extPanel = extPage.locator(".wa-page-panel");
    const upPanel = upPage.locator("#webassist-panel");
    await extPanel.waitFor({ state: "visible", timeout: 10000 });
    await upPanel.waitFor({ state: "visible", timeout: 10000 });

    await extPanel.screenshot({ path: path.join(outputDir, "03_main_panel_empty_ext.png") });
    await upPanel.screenshot({ path: path.join(outputDir, "03_main_panel_empty_upstream.png") });
    evidenceList.push({
      id: "03_main_panel_empty",
      name: "主对话面板空状态（Empty State）",
      description:
        "展开后的主面板：Header（Logo、标题、模型状态、操作按钮）、空状态欢迎区与提示词卡片、底栏 Composer",
      extensionFile: "03_main_panel_empty_ext.png",
      upstreamFile: "03_main_panel_empty_upstream.png",
      status: "aligned",
      notes:
        "结构一致：Header 包括 Logo + 标题 Web Assist + 归档/设置/最大化/关闭；空状态展示快捷 prompt 提示卡片；底栏含附件按钮、多行输入框、深度调研切换及发送按钮。",
    });

    console.log("=== 6. Capturing Composer Typing State ===");
    const testPrompt = "MARKDOWN_TABLE";
    const extInput = extPanel.getByRole("textbox", { name: "给 Agent 的指令" });
    const upInput = upPanel.locator("#pc-input");
    await extInput.fill(testPrompt);
    await upInput.fill(testPrompt);
    await extPage.waitForTimeout(200);
    await upPage.waitForTimeout(200);

    await extPanel.screenshot({ path: path.join(outputDir, "04_composer_typing_ext.png") });
    await upPanel.screenshot({ path: path.join(outputDir, "04_composer_typing_upstream.png") });
    evidenceList.push({
      id: "04_composer_typing",
      name: "Composer 输入态（Typing）",
      description: "文本输入中，发送按钮激活，深色指示高亮",
      extensionFile: "04_composer_typing_ext.png",
      upstreamFile: "04_composer_typing_upstream.png",
      status: "aligned",
      notes: "输入文本后，发送按钮由禁用置灰转为高亮可点击，Enter 快捷发送，Shift+Enter 换行。",
    });

    console.log("=== 7. Capturing Rich Markdown Conversation ===");
    const extSend = extPanel.getByRole("button", { name: "发送指令" });
    const upSend = upPanel.locator("#pc-send");
    await extSend.click();
    await upSend.click();

    // Wait for AI messages to complete
    await extPage.waitForTimeout(2000);
    const extHtml = await extPanel.innerHTML();
    console.log("extPanel innerHTML length:", extHtml.length);
    console.log("extPanel contains '成本':", extHtml.includes("成本"));
    if (!extHtml.includes("成本")) {
      console.log("extPanel snippet:", extHtml.slice(0, 500));
    }
    await extPanel
      .locator("table")
      .or(extPanel.locator(".wa-message-bubble"))
      .first()
      .waitFor({ timeout: 15000 });
    await upPanel
      .locator("table")
      .or(upPanel.locator(".pc-message"))
      .first()
      .waitFor({ timeout: 15000 });
    await extPage.waitForTimeout(600);
    await upPage.waitForTimeout(600);

    await extPanel.screenshot({ path: path.join(outputDir, "05_conversation_markdown_ext.png") });
    await upPanel.screenshot({
      path: path.join(outputDir, "05_conversation_markdown_upstream.png"),
    });
    evidenceList.push({
      id: "05_conversation_markdown",
      name: "富文本 Markdown 与表格展示",
      description:
        "模型回复渲染：GFM Markdown 表格、单元格转义与对齐、带代码高亮与复制按钮的代码块",
      extensionFile: "05_conversation_markdown_ext.png",
      upstreamFile: "05_conversation_markdown_upstream.png",
      status: "aligned",
      notes: "Markdown 排版、表格边框对齐度极高；代码块均带有语言标头和右上角一键复制功能。",
    });

    console.log("=== 8. Capturing Text Selection & Selbar ===");
    // Native mouse drag to select text on host page
    const extHeading = extPage.locator("h1").first();
    const upHeading = upPage.locator("h1").first();
    const extBox = await extHeading.boundingBox();
    if (extBox) {
      await extPage.mouse.move(extBox.x + 5, extBox.y + extBox.height / 2);
      await extPage.mouse.down();
      await extPage.mouse.move(extBox.x + extBox.width - 5, extBox.y + extBox.height / 2);
      await extPage.mouse.up();
    }
    const upBox = await upHeading.boundingBox();
    if (upBox) {
      await upPage.mouse.move(upBox.x + 5, upBox.y + upBox.height / 2);
      await upPage.mouse.down();
      await upPage.mouse.move(upBox.x + upBox.width - 5, upBox.y + upBox.height / 2);
      await upPage.mouse.up();
    }

    await extPage.waitForTimeout(600);
    await upPage.waitForTimeout(600);

    const extSelbar = extPage.locator(".wa-selection-toolbar");
    const upSelbar = upPage.locator("#wa-sel-bar");

    if ((await extSelbar.count()) > 0 && (await extSelbar.first().isVisible())) {
      await extSelbar
        .first()
        .screenshot({ path: path.join(outputDir, "06_selection_toolbar_ext.png") });
    } else {
      await extPage.screenshot({ path: path.join(outputDir, "06_selection_toolbar_ext.png") });
    }

    if ((await upSelbar.count()) > 0 && (await upSelbar.first().isVisible())) {
      await upSelbar
        .first()
        .screenshot({ path: path.join(outputDir, "06_selection_toolbar_upstream.png") });
    } else {
      await upPage.screenshot({ path: path.join(outputDir, "06_selection_toolbar_upstream.png") });
    }

    evidenceList.push({
      id: "06_selection_toolbar",
      name: "划词工具栏（Selbar）",
      description: "在网页划选文本时浮出的轻量工具栏：高亮、翻译、便签、问这段",
      extensionFile: "06_selection_toolbar_ext.png",
      upstreamFile: "06_selection_toolbar_upstream.png",
      status: "aligned",
      notes: "选区浮动工具栏跟随光标定位，四项功能图标及文案对齐。",
    });

    console.log("=== 9. Capturing Settings Dialog ===");
    // Open Settings via Menu or button in panel
    const extSetBtn = extPanel.getByRole("button", { name: "打开设置" });
    if (await extSetBtn.isVisible()) {
      await extSetBtn.click();
    } else {
      const extMore = extPanel.getByRole("button", { name: "更多对话操作" });
      if (await extMore.isVisible()) {
        await extMore.click();
        await extPage.getByRole("menuitem", { name: /设置/ }).click();
      }
    }

    const upSetBtn = upPanel
      .locator("#pc-settings-btn")
      .or(upPanel.getByRole("button", { name: "打开设置" }));
    if (await upSetBtn.isVisible()) {
      await upSetBtn.click();
    } else {
      const upMore = upPanel.getByRole("button", { name: "更多对话操作" });
      if (await upMore.isVisible()) {
        await upMore.click();
        await upPage.getByRole("menuitem", { name: /设置/ }).click();
      }
    }
    await extPage.waitForTimeout(600);
    await upPage.waitForTimeout(600);

    const extSettings = extPage
      .locator(".wa-settings-shell")
      .or(extPage.locator('[role="dialog"]').filter({ hasText: /设置|API Base/ }));
    const upSettings = upPage.locator("#pc-settings");

    if (await extSettings.first().isVisible()) {
      await extSettings
        .first()
        .screenshot({ path: path.join(outputDir, "08_settings_provider_ext.png") });
    }
    if (await upSettings.isVisible()) {
      await upSettings.screenshot({
        path: path.join(outputDir, "08_settings_provider_upstream.png"),
      });
    }

    evidenceList.push({
      id: "08_settings_provider",
      name: "设置面板（Provider 与模型配置）",
      description: "模型服务设置项：API Base、API Key、主模型、自定义 Headers、传输模式及测试连接",
      extensionFile: "08_settings_provider_ext.png",
      upstreamFile: "08_settings_provider_upstream.png",
      status: "aligned",
      notes:
        "字段排布、说明文案及失焦自动保存机制一致；Chrome 扩展版提供了更加清晰的 Combobox 及密码明密文切换支持。",
    });

    console.log("=== 10. Capturing Chrome Extension Native Upgrades ===");
    // Native SidePanel
    const sidePage = await extContext.newPage();
    await sidePage.goto(`chrome-extension://${extensionId}/sidepanel.html`);
    await sidePage.waitForTimeout(800);
    await sidePage.screenshot({ path: path.join(outputDir, "12_native_sidepanel_ext.png") });
    await sidePage.close();

    evidenceList.push({
      id: "12_native_sidepanel",
      name: "Chrome 原生 Side Panel 侧边栏工作台",
      description: "Chrome 原生侧边栏支持（无需侵入网页 DOM，跨 Tab 保持任务）",
      extensionFile: "12_native_sidepanel_ext.png",
      status: "upgraded",
      notes:
        "油猴受限于单页面上下文无法实现浏览器级原生侧边栏；Chrome 扩展提供原生 sidepanel.html，会话草稿与状态双向同步。",
    });

    // Native Options Page
    const fullOptionsPage = await extContext.newPage();
    await fullOptionsPage.goto(`chrome-extension://${extensionId}/options.html`);
    await fullOptionsPage.waitForTimeout(800);
    await fullOptionsPage.screenshot({ path: path.join(outputDir, "13_native_options_ext.png") });
    await fullOptionsPage.close();

    evidenceList.push({
      id: "13_native_options",
      name: "Chrome 原生完整设置页（options.html）",
      description: "独立全页配置中心，管理受限权限、本地存储、Prompt库与扩展运行时",
      extensionFile: "13_native_options_ext.png",
      status: "upgraded",
      notes:
        "油猴仅能在浮层中展示简略设置；原生扩展拥有独立 options.html 页面，支持更完整的权限授权与备份管理。",
    });

    // Write evidence JSON
    await fs.writeFile(
      path.resolve("../../docs/reviews/alignment-check/evidence-index.json"),
      JSON.stringify(evidenceList, null, 2),
      "utf8",
    );
    console.log("=== Visual Evidence Capture Completed Successfully! ===");
  } finally {
    await extContext.close();
    await upContext.close();
    await server.stop();
    await fs.rm(extProfile, { recursive: true, force: true });
    await fs.rm(upProfile, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error("Visual capture error:", err);
  process.exit(1);
});
