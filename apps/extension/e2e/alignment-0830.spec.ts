import { execFileSync } from "node:child_process";
import { dirname } from "node:path";
import type { Page } from "@playwright/test";
import { WEB_ASSIST_VERSION } from "../src/version";
import { expect, test } from "./fixtures/extension";

// An optional external reservation lets shared hosts bind and check this test's actual tab.
async function bindGuard(page: Page, profile: string): Promise<() => void> {
  const script = process.env.WEB_ASSIST_COMPUTER_GUARD;
  const session = process.env.WEB_ASSIST_COMPUTER_SESSION;
  const resource = process.env.WEB_ASSIST_COMPUTER_RESOURCE;
  if (!script || !session || !resource) return () => undefined;
  const cdp = await page.context().newCDPSession(page);
  const { targetInfo } = await cdp.send("Target.getTargetInfo");
  await cdp.detach();
  execFileSync("python3", [
    script,
    "bind",
    resource,
    "--session",
    session,
    "--backend",
    "playwright",
    "--profile",
    profile,
    "--tab-id",
    targetInfo.targetId,
    "--replace",
  ]);
  return () => {
    execFileSync("python3", [
      script,
      "check",
      resource,
      "--session",
      session,
      "--tab-id",
      targetInfo.targetId,
    ]);
  };
}

test("persists templates, opacity, and Mini HUD layout in an isolated extension", async ({
  extension,
  providerServer,
}, testInfo) => {
  const page = extension.page;
  const profile = dirname(extension.downloadsPath);
  let check = await bindGuard(page, profile);
  check();
  expect(
    await (await extension.worker()).evaluate(() => chrome.runtime.getManifest().version),
  ).toBe(WEB_ASSIST_VERSION);
  await extension.configureProvider(providerServer.primaryUrl);
  const miniHudAnswerPrompt = "MINI_HUD_COLLAPSE_FIXTURE";
  const miniHudAnswer = "迷你助手折叠持久化测试答案";
  providerServer.agentResponder = ({ prompt }) =>
    prompt === miniHudAnswerPrompt ? { content: miniHudAnswer } : undefined;
  check();
  await page.getByRole("button", { name: "打开 Web Assist" }).click();
  await page.evaluate(() => {
    const state = window as unknown as { hostEditingShortcutCount: number };
    state.hostEditingShortcutCount = 0;
    document.addEventListener(
      "keydown",
      (event) => {
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "a")
          state.hostEditingShortcutCount += 1;
      },
      true,
    );
  });
  const composer = page.getByRole("combobox", { name: "给 Agent 的指令" });
  await composer.fill("检查输入隔离");
  await composer.click();
  await page.keyboard.press("Control+A");
  expect(
    await page.evaluate(
      () => (window as unknown as { hostEditingShortcutCount: number }).hostEditingShortcutCount,
    ),
  ).toBe(0);
  await composer.fill("");
  await page.getByRole("button", { name: "管理首屏预设模板" }).click();
  const dialog = page.getByRole("dialog", { name: "首屏预设模板" });
  // The redesigned dialog lists templates first; editing opens in the same dialog.
  const firstTemplate = dialog.locator(".wa-starter-item").first();
  await firstTemplate.hover();
  await firstTemplate.getByRole("button", { name: /^编辑模板/u }).click();
  await dialog.getByLabel("名称").first().fill("检查文档");
  await dialog.getByLabel("提示词").first().fill("列出文档中的要点");
  await dialog.getByRole("button", { name: "完成", exact: true }).click();
  await dialog.getByRole("button", { name: "保存", exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("button", { name: "检查文档" })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("templates.png") });
  check();
  await page.reload();
  await page.getByRole("button", { name: "打开 Web Assist" }).click();
  await expect(page.getByRole("button", { name: "检查文档" })).toBeVisible();
  await page.getByRole("combobox", { name: "给 Agent 的指令" }).fill(miniHudAnswerPrompt);
  await page.getByRole("button", { name: "发送指令" }).click();
  await expect(page.locator(".wa-message-assistant .wa-message-content")).toContainText(
    miniHudAnswer,
  );
  await expect.poll(() => extension.runStatuses()).toContain("completed");
  delete providerServer.agentResponder;
  await page.getByRole("button", { name: "更多对话操作" }).click();
  await page.getByRole("menuitem", { name: "打开设置" }).click();
  const settings = page.getByRole("dialog", { name: "页面设置" });
  const slider = settings.getByRole("slider", { name: "面板不透明度" });
  const sliderBox = await slider.boundingBox();
  if (!sliderBox) throw new Error("opacity slider bounds unavailable");
  check();
  await page.mouse.click(sliderBox.x + sliderBox.width / 2, sliderBox.y + sliderBox.height / 2);
  await expect(slider).toHaveValue("60");
  await expect(page.locator(".wa-page-panel")).toHaveCSS("opacity", "0.6");
  await expect
    .poll(
      async () =>
        (await extension.rpc<{ agent: { panelOpacity: number } }>("settings.get", {})).agent
          .panelOpacity,
    )
    .toBe(60);
  await page.screenshot({ path: testInfo.outputPath("opacity.png") });
  check();
  await settings.getByRole("button", { name: "迷你助手", exact: true }).click();
  await expect
    .poll(
      async () =>
        (await extension.rpc<{ agent: { uiMode: string } }>("settings.get", {})).agent.uiMode,
    )
    .toBe("mini");
  await settings.getByRole("button", { name: "关闭", exact: true }).click();
  const handle = page.getByRole("button", { name: "拖动迷你助手" });
  await expect(handle).toBeVisible();
  await expect(page.locator(".mini-answer")).toBeVisible();
  const before = await handle.boundingBox();
  if (!before) throw new Error("Mini handle bounds unavailable");
  check();
  await page.mouse.move(before.x + before.width / 2, before.y + before.height / 2);
  await page.mouse.down();
  await page.mouse.move(before.x + before.width / 2 - 120, before.y + before.height / 2 - 100, {
    steps: 8,
  });
  await page.mouse.up();
  const after = await handle.boundingBox();
  if (!after) throw new Error("Mini handle lost after drag");
  expect(after.x).toBeLessThan(before.x - 80);
  expect(after.y).toBeLessThan(before.y - 60);
  await expect
    .poll(
      async () =>
        (await extension.rpc<{ pageLayout: { miniHud?: { left: number } } }>("settings.get", {}))
          .pageLayout.miniHud?.left,
    )
    .toBeDefined();
  await page.getByRole("button", { name: "折叠答案区" }).click();
  await expect
    .poll(
      async () =>
        (await extension.rpc<{ agent: { miniAnswerExpanded: boolean } }>("settings.get", {})).agent
          .miniAnswerExpanded,
    )
    .toBe(false);
  await expect(page.locator(".mini-answer")).toBeHidden();
  await page.screenshot({ path: testInfo.outputPath("mini-hud.png") });
  check();
  await page.reload();
  await expect(handle).toBeVisible();
  const restored = await handle.boundingBox();
  if (!restored) throw new Error("Mini handle not restored");
  expect(Math.abs(restored.x - after.x)).toBeLessThan(2);
  expect(Math.abs(restored.y - after.y)).toBeLessThan(2);
  await expect(page.getByRole("button", { name: "展开答案区" })).toBeVisible();
  const other = await extension.context.newPage();
  try {
    check = await bindGuard(other, profile);
    check();
    await other.goto(`${providerServer.primaryUrl}/basic`);
    const otherHandle = other.getByRole("button", { name: "拖动迷你助手" });
    await expect(otherHandle).toBeVisible();
    const otherPosition = await otherHandle.boundingBox();
    if (!otherPosition) throw new Error("Mini handle missing in second tab");
    expect(Math.abs(otherPosition.x - after.x)).toBeLessThan(2);
    await expect(other.getByRole("button", { name: "展开答案区" })).toBeVisible();
    await otherHandle.dblclick();
    await expect
      .poll(
        async () =>
          (await extension.rpc<{ pageLayout: { miniHud?: unknown } }>("settings.get", {}))
            .pageLayout.miniHud,
      )
      .toBeNull();
  } finally {
    await other.close();
    check = await bindGuard(page, profile);
    check();
  }
});

test("keeps a hovered annotation available before its delayed dismissal", async ({
  extension,
}, testInfo) => {
  const page = extension.page;
  const check = await bindGuard(page, dirname(extension.downloadsPath));
  check();
  await page.getByRole("button", { name: "打开 Web Assist" }).waitFor();
  const heading = page.locator("h1");
  const bounds = await heading.boundingBox();
  if (!bounds) throw new Error("Heading bounds unavailable");
  check();
  await page.mouse.move(bounds.x + 3, bounds.y + bounds.height / 2);
  await page.mouse.down();
  await page.mouse.move(bounds.x + bounds.width - 3, bounds.y + bounds.height / 2, { steps: 8 });
  await page.mouse.up();
  await page.locator("#wa-sel-bar").getByRole("button", { name: "高亮", exact: true }).click();
  const mark = page.locator("mark[data-web-assist-annotation-v3]").first();
  await expect(mark).toBeVisible();
  check();
  await mark.hover();
  const detail = page.getByRole("dialog", { name: "网页标注详情" });
  await expect(detail).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("annotation-hover.png") });
  check();
  await page.mouse.move(10, 800);
  // This deliberate delay checks the grace period rather than synchronizing the UI.
  await page.waitForTimeout(1_000);
  await expect(detail).toBeVisible();
  await expect(detail).toBeHidden({ timeout: 2_500 });
});
