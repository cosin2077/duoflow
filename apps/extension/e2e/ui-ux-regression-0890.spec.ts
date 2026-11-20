import type { Page, TestInfo } from "@playwright/test";
import { PRODUCT_NAME } from "@web-assist/brand";
import type { AgentRun } from "@web-assist/contracts";
import { WEB_ASSIST_VERSION } from "../src/version";
import { expect, test, trustedRpc } from "./fixtures/extension";

async function shot(page: Page, testInfo: TestInfo, name: string) {
  await page.screenshot({ path: testInfo.outputPath(`${name}.png`), animations: "disabled" });
}

async function selectElementText(page: Page, selector: string) {
  const bounds = await page.locator(selector).boundingBox();
  if (!bounds) throw new Error(`Missing selection element: ${selector}`);
  const y = bounds.y + bounds.height / 2;
  await page.mouse.move(bounds.x + 2, y);
  await page.mouse.down();
  await page.mouse.move(bounds.x + bounds.width - 2, y, { steps: 10 });
  await page.mouse.up();
}

test.describe("Side Panel and webpage overlay UI/UX regression", () => {
  test("audits Side Panel (light/dark/narrow), Clips, Quick Settings, Wide Read-Only Tab, Options, and Welcome", async ({
    extension,
    providerServer,
  }, testInfo) => {
    test.setTimeout(90_000);
    await extension.configureProvider(providerServer.primaryUrl);
    const page = extension.page;
    await page.route("**/audit-article", (route) =>
      route.fulfill({
        contentType: "text/html; charset=utf-8",
        body: `<!doctype html>
          <html lang="zh-CN">
          <head><meta charset="utf-8"><title>Web Assist UI Audit Article</title>
          <style>body{margin:40px;font:16px/1.6 system-ui,sans-serif;max-width:760px}p{margin:16px 0}#zh-line{width:max-content}</style>
          </head>
          <body>
            <h1>Architecture Audit</h1>
            <p id="en-line">Chromium Side Panel provides native isolation for browser agents.</p>
            <p id="zh-line">这是一段需要语境解释的中文专业术语示例。</p>
            <p id="overlap-line">Alpha <span id="overlap-inner">shared overlap phrase</span> Omega</p>
            <form><label for="login-pass">密码</label><input id="login-pass" type="password" autocomplete="current-password" /></form>
          </body></html>`,
      }),
    );
    await page.goto(`${providerServer.primaryUrl}/audit-article`);
    await expect(page.getByRole("button", { name: new RegExp(PRODUCT_NAME, "u") })).toBeVisible();

    // Create a real highlight + note and a real translation on the article for Clips & Overlap checks.
    providerServer.agentResponder = ({ messages, prompt }) => {
      const system = String(messages[0]?.content ?? "");
      if (system.includes("翻译") || system.includes("阅读辅助")) {
        return {
          content: JSON.stringify({
            kind: "translation",
            translation: "共享重叠短语",
            explanation: "用于验证 V3 标注与翻译重叠仲裁的测试短语。",
            sources: [],
          }),
        };
      }
      return {
        content: [
          `## 审查回复：${prompt}`,
          "",
          "| 模块 | 状态 | 备注 |",
          "| --- | --- | --- |",
          "| Side Panel | 正常 | 唯一主聊天表面 |",
          "| PageOverlayApp | 正常 | 极简浮标 + 选区能力 |",
          "",
          "```ts",
          'const surface = "sidepanel-centric";',
          "```",
        ].join("\n"),
      };
    };

    // 1. Highlight + annotate #overlap-line first (V3 note)
    await selectElementText(page, "#overlap-line");
    await page.getByRole("button", { name: "注释", exact: true }).click();
    await page.getByRole("textbox", { name: "批注备注" }).fill("这是一条与翻译重叠的批注");
    await page.getByRole("button", { name: "保存批注" }).click();
    await expect(page.getByRole("dialog", { name: "编辑批注" })).toBeHidden();

    // 2. Translate #overlap-inner (overlapping inside #overlap-line!)
    await selectElementText(page, "#overlap-inner");
    await page.getByRole("button", { name: "翻译", exact: true }).click();
    await expect(page.getByRole("dialog", { name: "翻译" })).toBeVisible();
    await expect(page.getByText("共享重叠短语")).toBeVisible();
    await shot(page, testInfo, "01-page-translation-card-light");
    await page.getByRole("button", { name: "关闭翻译" }).click();

    // 3. Click the overlapping text -> verify single card + OverlapCandidateBar switching!
    const overlapBox = await page.locator("#overlap-inner").boundingBox();
    if (!overlapBox) throw new Error("Missing overlap-inner box");
    await page.mouse.click(
      overlapBox.x + overlapBox.width / 2,
      overlapBox.y + overlapBox.height / 2,
    );
    const switcher = page.getByRole("group", { name: "重叠标注目标" });
    await expect(switcher).toBeVisible();
    await shot(page, testInfo, "02-page-overlap-switcher-light");

    // Switch to V3 note candidate via the unified pill bar
    const notePill = switcher.getByRole("button", { name: /注释/u });
    await notePill.click();
    await expect(page.getByText("这是一条与翻译重叠的批注")).toBeVisible();
    await shot(page, testInfo, "03-page-overlap-v3-card-light");
    await page.keyboard.press("Escape");

    // 4. Dark mode webpage check with SelectionToolbar on Chinese text
    await page.emulateMedia({ colorScheme: "dark" });
    await page.evaluate(() => {
      document.body.style.background = "#111318";
      document.body.style.color = "#e5e7eb";
    });
    await selectElementText(page, "#zh-line");
    await expect(page.getByRole("button", { name: "解释", exact: true })).toBeVisible();
    await shot(page, testInfo, "04-page-selection-toolbar-dark");
    await page.keyboard.press("Escape");
    await page.emulateMedia({ colorScheme: "light" });

    // 5. Open Side Panel: Light 360px Welcome -> Chat -> Overflow Menu -> Clips -> Settings -> Dark 320px
    const side = await extension.openExtensionPage("sidepanel.html");
    await side.setViewportSize({ width: 360, height: 760 });
    await expect(side.getByRole("combobox", { name: "给 Agent 的指令" })).toBeVisible();
    await shot(side, testInfo, "05-sidepanel-welcome-360-light");

    // Verify no horizontal overflow on 360px welcome
    const welcomeOverflow = await side.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(welcomeOverflow).toBeLessThanOrEqual(1);

    // Send a prompt with rich markdown reply
    const input = side.getByRole("combobox", { name: "给 Agent 的指令" });
    await input.fill("展示表格与代码回复");
    await input.press("Enter");
    await expect(
      side.getByTestId("message-scroll-boundary").getByText("展示表格与代码回复", { exact: true }),
    ).toBeVisible();
    await expect(side.getByRole("cell", { name: "Side Panel", exact: true })).toBeVisible();
    await expect(side.locator(".wa-composer")).toHaveAttribute("data-task-state", "idle", {
      timeout: 20_000,
    });
    await shot(side, testInfo, "06-sidepanel-chat-360-light");

    // Open overflow menu and capture
    await side.getByRole("button", { name: "更多对话操作" }).click();
    await expect(side.getByRole("menuitem", { name: "摘录与高亮" })).toBeVisible();
    await expect(side.getByRole("menuitem", { name: "框选网页截图" })).toBeVisible();
    await expect(side.getByRole("menuitem", { name: "在新标签页查看完整视图" })).toBeVisible();
    await shot(side, testInfo, "07-sidepanel-overflow-menu-light");

    // Open Clips library and verify the real note & translation we just saved show up!
    await side.getByRole("menuitem", { name: "摘录与高亮" }).click();
    await expect(side.getByRole("searchbox", { name: "搜索摘录" })).toBeVisible();
    await expect(side.getByText("这是一条与翻译重叠的批注")).toBeVisible();
    await shot(side, testInfo, "08-sidepanel-clips-360-light");

    // Dark mode 320px narrow Side Panel check (Clips + Chat + Quick Settings)
    await side.emulateMedia({ colorScheme: "dark" });
    await side.setViewportSize({ width: 320, height: 700 });
    await shot(side, testInfo, "09-sidepanel-clips-320-dark");

    await side.getByRole("button", { name: "返回对话" }).click();
    await shot(side, testInfo, "10-sidepanel-chat-320-dark");

    // Open Side Panel quick settings -> 自动化通用
    await side.getByRole("button", { name: "更多对话操作" }).click();
    await side.getByRole("menuitem", { name: "设置" }).click();
    await side.getByRole("button", { name: "自动化通用" }).click();
    await expect(side.getByRole("switch", { name: "显示页内状态浮标" })).toBeVisible();
    await expect(side.getByRole("switch", { name: "默认附带当前页上下文" })).toBeVisible();
    await shot(side, testInfo, "11-sidepanel-settings-320-dark");

    // 6. Wide-Screen Read-Only Tab (1280px light & dark)
    const runs = (await trustedRpc(side, "run.list", {})) as AgentRun[];
    const chatRun = runs.find((run) => run.target?.url === page.url());
    expect(chatRun).toBeTruthy();
    const wide = await extension.context.newPage();
    await wide.setViewportSize({ width: 1280, height: 800 });
    await wide.goto(
      `chrome-extension://${extension.id}/sidepanel.html?mode=tab&runId=${chatRun?.id}`,
    );
    await expect(wide.getByText("Side Panel", { exact: true })).toBeVisible();
    await expect(wide.getByRole("combobox", { name: "给 Agent 的指令" })).toHaveCount(0);
    await shot(wide, testInfo, "12-wide-readonly-1280-light");
    await wide.emulateMedia({ colorScheme: "dark" });
    await shot(wide, testInfo, "13-wide-readonly-1280-dark");

    // 7. Options page (1280px light & dark, verify v0.89.0 and toggles)
    const options = await extension.openExtensionPage("options.html");
    await options.setViewportSize({ width: 1280, height: 800 });
    await expect(
      options.getByText(`Options v${WEB_ASSIST_VERSION}`, { exact: true }),
    ).toBeVisible();
    await options.getByRole("button", { name: "通用与数据管理" }).click();
    await expect(options.getByRole("switch", { name: "显示页内状态浮标" })).toBeVisible();
    await expect(options.getByRole("switch", { name: "默认附带当前页上下文" })).toBeVisible();
    await shot(options, testInfo, "14-options-general-1280-light");
    await options.emulateMedia({ colorScheme: "dark" });
    await shot(options, testInfo, "15-options-general-1280-dark");

    const welcome = await extension.context.newPage();
    await welcome.setViewportSize({ width: 1280, height: 800 });
    await welcome.goto(`chrome-extension://${extension.id}/welcome.html`);
    await expect(welcome.getByRole("heading", { name: PRODUCT_NAME })).toBeVisible();
    await expect(welcome.getByRole("button", { name: "开始使用" })).toBeVisible();
    await shot(welcome, testInfo, "17-welcome-1280-light");
  });

  test("fills protected password fields directly from Side Panel into the page with zero LLM exposure", async ({
    extension,
    providerServer,
  }, testInfo) => {
    test.setTimeout(60_000);
    await extension.configureProvider(providerServer.primaryUrl);
    const page = extension.page;
    await page.route("**/protected-login", (route) =>
      route.fulfill({
        contentType: "text/html; charset=utf-8",
        body: `<!doctype html>
          <html lang="zh-CN">
          <head><meta charset="utf-8"><title>Protected Login</title>
          <style>body{margin:40px;font:16px/1.6 system-ui,sans-serif}</style></head>
          <body>
            <h1>登录测试页</h1>
            <form><label for="secret-pw">登录密码</label><input id="secret-pw" name="password" type="password" /></form>
          </body></html>`,
      }),
    );
    await page.goto(`${providerServer.primaryUrl}/protected-login`);

    const receivedProviderPayloads: string[] = [];
    let turn = 0;
    providerServer.agentResponder = ({ messages }) => {
      receivedProviderPayloads.push(JSON.stringify(messages));
      turn += 1;
      if (turn === 1) {
        return {
          name: "ask_user",
          args: {
            title: "请输入登录密码",
            description: "密码将直接填入页面密码框，不经过 Agent。",
            fields: [
              {
                id: "pw",
                type: "password",
                label: "登录密码",
                required: true,
                target: { selector: "#secret-pw" },
              },
            ],
          },
        };
      }
      return { content: "已确认密码填入页面，继续后续流程。" };
    };

    const side = await extension.openExtensionPage("sidepanel.html");
    await side.setViewportSize({ width: 380, height: 760 });
    const input = side.getByRole("combobox", { name: "给 Agent 的指令" });
    await input.fill("帮我登录");
    await input.press("Enter");

    const passwordCard = side.getByRole("region", { name: "请输入登录密码" });
    await expect(passwordCard.getByRole("heading", { name: "请输入登录密码" })).toBeVisible({
      timeout: 20_000,
    });
    await shot(side, testInfo, "16-sidepanel-protected-password-card");

    const secretValue = "S3cr3t!Pass-ZeroLeak-0890";
    const pwInput = passwordCard.locator('[data-password-field="pw"]');
    await pwInput.click();
    await side.keyboard.insertText(secretValue);
    await passwordCard.getByRole("button", { name: "提交并继续" }).click();

    await expect(side.getByText("已确认密码填入页面，继续后续流程。")).toBeVisible({
      timeout: 20_000,
    });

    // Verify target page received the password directly AND marked the input protected-filled!
    const pageField = await page.evaluate(() => {
      const el = document.querySelector<HTMLInputElement>("#secret-pw");
      return {
        value: el?.value ?? "",
        marker: el?.getAttribute("data-wa-protected-filled") ?? "",
      };
    });
    expect(pageField).toEqual({ value: secretValue, marker: "true" });

    // Verify ZERO secret plaintext leaked to the LLM provider!
    expect(receivedProviderPayloads.join("\n")).not.toContain(secretValue);
  });
});
