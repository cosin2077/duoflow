import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import type { AgentBehaviorSettings } from "@web-assist/contracts";
import { expect, test } from "./fixtures/extension";
import { reviewRoot } from "./helpers/r11-visual";

test("R11 inspect mini HUD host left edge", async ({ extension, providerServer }) => {
  await extension.configureProvider(providerServer.primaryUrl);
  const settings = await extension.rpc<{ agent: AgentBehaviorSettings }>("settings.get", {});
  await extension.rpc("settings.agent.save", {
    settings: { ...settings.agent, uiMode: "mini", miniHudOpen: true },
  });
  const page = extension.page;
  await page.setViewportSize({ width: 800, height: 820 });
  await page.goto(`${providerServer.primaryUrl}/basic`);
  await expect(page.locator(".mini-composer")).toBeVisible();
  const directory = resolve(reviewRoot, "hud-edge");
  await mkdir(directory, { recursive: true });
  await page.screenshot({ path: resolve(directory, "host-light.png") });
  const geometry = await page.evaluate(() => {
    const root = document.documentElement;
    return {
      rootPadding: {
        left: getComputedStyle(root).paddingLeft,
        right: getComputedStyle(root).paddingRight,
      },
      leftEdge: Array.from({ length: 40 }, (_, i) => {
        const y = i * 20 + 1;
        return {
          y,
          elements: document.elementsFromPoint(2, y).map((element) => ({
            tag: element.tagName,
            id: element.id,
            className: String(element.className),
            background: getComputedStyle(element).backgroundColor,
            width: element.getBoundingClientRect().width,
            height: element.getBoundingClientRect().height,
          })),
        };
      }),
    };
  });
  await writeFile(resolve(directory, "geometry.json"), JSON.stringify(geometry, null, 2));
  expect(geometry.rootPadding).toEqual({ left: "0px", right: "0px" });
  await page.emulateMedia({ colorScheme: "dark" });
  await page.screenshot({ path: resolve(directory, "host-dark.png") });
  for (const width of [320, 360, 400]) {
    await page.setViewportSize({ width, height: 820 });
    await page.locator(".mini-input").fill("第1行\n第2行\n第3行\n第4行\n第5行\n第6行");
    await page.screenshot({
      path: resolve(directory, `mini-dark-${width}.png`),
      animations: "disabled",
    });
    expect(await page.evaluate(() => document.documentElement.style.paddingLeft)).toBe("");
    const foreignEdge = await page.locator("[data-mini-hud] *").evaluateAll((elements) =>
      elements
        .filter((element) => {
          const rect = element.getBoundingClientRect();
          return rect.width > 0 && rect.height > 0 && rect.left < 8;
        })
        .map((element) => ({ tag: element.tagName, className: element.className })),
    );
    expect(foreignEdge).toEqual([]);
  }
  await page.setViewportSize({ width: 360, height: 820 });
  providerServer.agentResponder = () => ({ hold: true, progress: "正在检查页面内容。" });
  await page.locator(".mini-input").fill("R11 HUD 左缘检查");
  await page.getByRole("button", { name: "发送指令", exact: true }).click();
  await expect(page.getByRole("button", { name: "停止任务", exact: true })).toBeVisible();
  await expect(page.locator(".mini-answer")).toContainText("正在检查页面内容。");
  await page.screenshot({
    path: resolve(directory, "mini-running-dark-360.png"),
    animations: "disabled",
  });
  await page.getByRole("button", { name: "停止任务", exact: true }).click();
});
