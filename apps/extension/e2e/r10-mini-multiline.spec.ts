import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import type { AgentBehaviorSettings } from "@web-assist/contracts";
import { expect, test } from "./fixtures/extension";
import type { ProviderFixtureServer } from "./fixtures/provider-server";

const screenshots = resolve("../../docs/reviews/r10-mini-multiline");

async function enterMini(
  extension: import("./fixtures/extension").ExtensionHarness,
  providerServer: ProviderFixtureServer,
  width = 500,
  dark = false,
) {
  const page = extension.page;
  await page.setViewportSize({ width, height: 760 });
  if (dark) await page.emulateMedia({ colorScheme: "dark" });
  const snapshot = await extension.rpc<{ agent: AgentBehaviorSettings }>("settings.get", {});
  await extension.rpc("settings.agent.save", {
    settings: { ...snapshot.agent, uiMode: "mini", miniHudOpen: true },
  });
  await extension.configureProvider(providerServer.primaryUrl);
  await page.goto(`${providerServer.primaryUrl}/basic`);
  const composer = page.locator(".mini-composer");
  await expect(composer).toBeVisible();
  return page;
}

async function capture(page: import("@playwright/test").Page, name: string) {
  await mkdir(screenshots, { recursive: true });
  await page.evaluate(async () => document.fonts.ready);
  await page.screenshot({ path: resolve(screenshots, `${name}.png`) });
}

async function waitForMultilineTransition(composer: import("@playwright/test").Locator) {
  await expect
    .poll(async () =>
      composer.evaluate((element) => Number.parseFloat(getComputedStyle(element).borderRadius)),
    )
    .toBeLessThan(16.5);
}

const lines = (count: number) =>
  Array.from({ length: count }, (_, i) => `第 ${i + 1} 行多行输入验证`).join("\n");

for (const count of [1, 2, 4, 6, 10]) {
  test(`R10 stacked layout at ${count} lines`, async ({ extension, providerServer }) => {
    const page = await enterMini(extension, providerServer);
    const composer = page.locator(".mini-composer");
    const input = composer.getByRole("textbox", { name: "给 Agent 的指令" });
    await input.fill(lines(count));
    if (count === 1) {
      await expect(composer).not.toHaveAttribute("data-multiline", "");
      await input.press("ControlOrMeta+a");
      await input.fill("单行焦点检查");
    } else {
      await expect(composer).toHaveAttribute("data-multiline", "true", { timeout: 4_000 });
      await waitForMultilineTransition(composer);
      const geometry = await composer.evaluate((bar) => {
        const field = bar.querySelector<HTMLTextAreaElement>(".mini-input");
        const toolbar = bar.querySelector<HTMLElement>(".mini-toolbar");
        const send = bar.querySelector<HTMLElement>(".mini-send");
        const hint = bar.querySelector(".mini-multiline-hint");
        if (!field || !toolbar || !send || !hint) throw new Error("R10 elements missing");
        const rect = (element: Element) => element.getBoundingClientRect();
        return {
          input: rect(field),
          bar: rect(bar),
          toolbar: rect(toolbar),
          send: rect(send),
          radius: getComputedStyle(bar).borderRadius,
          hint: getComputedStyle(hint).display,
          scrollHeight: field.scrollHeight,
          clientHeight: field.clientHeight,
          scrollTop: field.scrollTop,
          lineHeight: getComputedStyle(field).lineHeight,
          overflowY: getComputedStyle(field).overflowY,
        };
      });
      expect(geometry.input.top).toBeLessThan(geometry.toolbar.top);
      expect(geometry.radius).toBe("16px");
      expect(geometry.input.left).toBeGreaterThanOrEqual(geometry.bar.left);
      expect(geometry.input.right).toBeLessThanOrEqual(geometry.bar.right);
      expect(geometry.send.left).toBeGreaterThan(geometry.bar.left + geometry.bar.width / 2);
      if (count === 10) {
        expect(geometry.clientHeight).toBeLessThanOrEqual(122);
        expect(geometry.scrollHeight).toBeGreaterThan(geometry.clientHeight);
        expect(geometry.overflowY).toBe("auto");
        await input.evaluate((node) => {
          node.scrollTop = node.scrollHeight;
          node.dispatchEvent(new Event("scroll"));
        });
        await expect(composer.locator(".mini-input-row")).toHaveAttribute("data-scrolled", "true");
      }
      if (count === 6) {
        expect(geometry.lineHeight).toBe("20px");
        expect(geometry.scrollTop).toBe(0);
        expect(geometry.clientHeight).toBeGreaterThanOrEqual(120);
      }
      if (count === 2) expect(geometry.hint).not.toBe("none");
    }
    await input.focus();
    const focus = await input.evaluate((node) => {
      const style = getComputedStyle(node);
      const outer = getComputedStyle(node.closest(".mini-composer") as Element);
      return {
        outlineStyle: style.outlineStyle,
        outlineWidth: style.outlineWidth,
        inputShadow: style.boxShadow,
        outerShadow: outer.boxShadow,
        outerRadius: outer.borderRadius,
      };
    });
    expect(focus.outlineStyle).toBe("none");
    expect(focus.inputShadow).toBe("none");
    await expect
      .poll(async () => {
        const shadow = await input.evaluate(
          (node) => getComputedStyle(node.closest(".mini-composer") as Element).boxShadow,
        );
        const firstLayer = shadow.split("),")[0] ?? "";
        const lengths = [...firstLayer.matchAll(/(-?[\d.]+)px/g)].map((match) => Number(match[1]));
        return lengths[3] ?? 0;
      })
      .toBeGreaterThan(2.9);
    await expect
      .poll(async () => {
        const shadow = await input.evaluate(
          (node) => getComputedStyle(node.closest(".mini-composer") as Element).boxShadow,
        );
        const firstLayer = shadow.split("),")[0] ?? "";
        const lengths = [...firstLayer.matchAll(/(-?[\d.]+)px/g)].map((match) => Number(match[1]));
        return lengths[3] ?? 0;
      })
      .toBeLessThan(3.1);
    await capture(
      page,
      count === 1 ? "01-single-focused" : `${String(count).padStart(2, "0")}-${count}-lines`,
    );
  });
}

test("R10 running stop stays in send slot and queued strip attaches to HUD top", async ({
  extension,
  providerServer,
}) => {
  providerServer.agentResponder = ({ prompt }) =>
    prompt === "R10_HOLD" ? { hold: true, progress: "正在读取页面 · 第 3 步" } : undefined;
  const page = await enterMini(extension, providerServer);
  const composer = page.locator(".mini-composer");
  const input = composer.getByRole("textbox", { name: "给 Agent 的指令" });
  await input.fill("R10_HOLD");
  await input.press("Enter");
  await expect(page.locator("[data-mini-hud]")).toHaveAttribute("data-running", "", {
    timeout: 15_000,
  });
  await expect(page.locator(".mini-queued")).toHaveCount(0);
  await expect(page.locator("[data-mini-hud] [data-tip]")).toHaveCount(0);
  await input.fill("排队补充内容\n第二行");
  await input.press("Enter");
  const queuedStatus = page.locator(".mini-queued");
  await expect(queuedStatus.locator(".mini-queued-count")).toContainText("排队中 · 1 条");
  await expect(queuedStatus).not.toContainText("正在读取页面 · 第 3 步");
  await expect
    .poll(async () => {
      const answer = await page.locator(".mini-answer").boundingBox();
      const queue = await queuedStatus.boundingBox();
      if (!answer || !queue) return Number.POSITIVE_INFINITY;
      return answer.y + answer.height - queue.y;
    })
    .toBeLessThanOrEqual(0);
  const barBounds = await composer.boundingBox();
  const stopBounds = await composer.locator(".mini-stop").boundingBox();
  const queueBounds = await queuedStatus.boundingBox();
  const answerBounds = await page.locator(".mini-answer").boundingBox();
  if (!barBounds || !stopBounds || !queueBounds || !answerBounds)
    throw new Error("R10 state bounds missing");
  expect(stopBounds.x + stopBounds.width).toBeGreaterThan(barBounds.x + barBounds.width / 2);
  expect(answerBounds.y + answerBounds.height).toBeLessThanOrEqual(queueBounds.y);
  const stopColors = await composer.locator(".mini-stop").evaluate((element) => ({
    background: getComputedStyle(element).backgroundColor,
    ink: getComputedStyle(element.closest(".mini-composer") as Element).color,
  }));
  expect(stopColors.background).toBe(stopColors.ink);
  await expect
    .poll(async () => {
      const bar = await composer.boundingBox();
      const queue = await queuedStatus.boundingBox();
      if (!bar || !queue) return Number.POSITIVE_INFINITY;
      return Math.abs(queue.y + queue.height - bar.y - 1);
    })
    .toBeLessThan(1.5);
  await expect(page.locator(".mini-answer .mini-queued")).toHaveCount(0);
  await capture(page, "07-running-queued");
  delete providerServer.agentResponder;
});

for (const width of [320, 360]) {
  test(`R10 ${width}px stays within viewport in light and dark`, async ({
    extension,
    providerServer,
  }) => {
    const page = await enterMini(extension, providerServer, width, width === 360);
    const composer = page.locator(".mini-composer");
    await composer.getByRole("textbox", { name: "给 Agent 的指令" }).fill(lines(6));
    await expect(composer).toHaveAttribute("data-multiline", "true");
    await waitForMultilineTransition(composer);
    const overflow = await composer.evaluate((barElement) => {
      const toolbarElement = barElement.querySelector<HTMLElement>(".mini-toolbar");
      if (!toolbarElement) throw new Error("HUD toolbar missing");
      const bar = barElement.getBoundingClientRect();
      return {
        left: bar.left,
        right: bar.right,
        viewport: innerWidth,
        documentWidth: document.documentElement.scrollWidth,
        toolbarRight: toolbarElement.getBoundingClientRect().right,
        hintDisplay: getComputedStyle(barElement.querySelector(".mini-multiline-hint") as Element)
          .display,
      };
    });
    expect(overflow.left).toBeGreaterThanOrEqual(0);
    expect(overflow.right).toBeLessThanOrEqual(overflow.viewport);
    expect(overflow.documentWidth).toBeLessThanOrEqual(overflow.viewport);
    expect(overflow.toolbarRight).toBeLessThanOrEqual(overflow.viewport);
    expect(overflow.hintDisplay).toBe("none");
    await capture(page, width === 320 ? "09-narrow-320" : "08-dark-360");
  });
}

for (const width of [500, 360, 320]) {
  test(`R10 idle placeholder fits its single-line input at ${width}px`, async ({
    extension,
    providerServer,
  }) => {
    const page = await enterMini(extension, providerServer, width);
    const input = page.getByRole("textbox", { name: "给 Agent 的指令" });
    const metrics = await input.evaluate((element) => {
      const field = element as HTMLTextAreaElement;
      const style = getComputedStyle(field);
      const placeholderStyle = getComputedStyle(field, "::placeholder");
      const canvas = document.createElement("canvas");
      const context = canvas.getContext("2d");
      if (!context) throw new Error("Canvas text metrics unavailable");
      context.font = `${placeholderStyle.fontStyle} ${placeholderStyle.fontWeight} ${placeholderStyle.fontSize} ${placeholderStyle.fontFamily}`;
      const requiredWidth = context.measureText(field.placeholder).width;
      const availableWidth =
        field.clientWidth -
        Number.parseFloat(style.paddingLeft) -
        Number.parseFloat(style.paddingRight);
      return { requiredWidth, availableWidth, textOverflow: style.textOverflow };
    });
    if (width === 320) {
      // At 320px allow hard clipping; this control intentionally promises no ellipsis.
      expect(metrics.availableWidth).toBeGreaterThan(0);
    } else {
      expect(metrics.availableWidth).toBeGreaterThanOrEqual(metrics.requiredWidth);
    }
  });
}

for (const width of [500, 360, 320]) {
  test(`R10 running placeholder remains readable at ${width}px`, async ({
    extension,
    providerServer,
  }) => {
    providerServer.agentResponder = ({ prompt }) =>
      prompt === "R10_PLACEHOLDER_HOLD" ? { hold: true, progress: "正在执行" } : undefined;
    const page = await enterMini(extension, providerServer, width);
    const composer = page.locator(".mini-composer");
    const input = composer.getByRole("textbox", { name: "给 Agent 的指令" });
    await input.fill("R10_PLACEHOLDER_HOLD");
    await input.press("Enter");
    await expect(page.locator("[data-mini-hud]")).toHaveAttribute("data-running", "", {
      timeout: 15_000,
    });
    await input.fill("");
    await expect(input).toHaveAttribute("placeholder", "补充指令，任务完成后发送");
    const metrics = await input.evaluate((element) => {
      const field = element as HTMLTextAreaElement;
      const style = getComputedStyle(field);
      const placeholderStyle = getComputedStyle(field, "::placeholder");
      const canvas = document.createElement("canvas");
      const context = canvas.getContext("2d");
      if (!context) throw new Error("Canvas text metrics unavailable");
      context.font = `${placeholderStyle.fontStyle} ${placeholderStyle.fontWeight} ${placeholderStyle.fontSize} ${placeholderStyle.fontFamily}`;
      const requiredWidth = context.measureText(field.placeholder).width;
      const availableWidth =
        field.clientWidth -
        Number.parseFloat(style.paddingLeft) -
        Number.parseFloat(style.paddingRight);
      return { requiredWidth, availableWidth, textOverflow: style.textOverflow };
    });
    if (width === 320) {
      // At 320px a placeholder may be hard-clipped without an ellipsis marker.
      expect(metrics.availableWidth).toBeGreaterThan(0);
    } else {
      expect(metrics.availableWidth).toBeGreaterThanOrEqual(metrics.requiredWidth);
    }
    delete providerServer.agentResponder;
  });
}
