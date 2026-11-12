import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { defaultPanelWidth } from "../src/features/chat/panel-geometry";
import { expect, test } from "./fixtures/extension";
import { measureIdleToolbar } from "./helpers/r2-toolbar-baseline";

test.afterEach(({ providerServer }) => {
  delete providerServer.agentResponder;
});

test("aborts an idle partial provider stream after the real timeout and offers manual retry", async ({
  extension,
  providerServer,
}) => {
  test.setTimeout(240_000);
  await extension.configureProvider(providerServer.primaryUrl);
  const prompt = "R2_PROVIDER_HTTP_STREAM_TIMEOUT";
  const initialCloses = providerServer.streamCloses.get(prompt) ?? 0;
  // The fixture sends HTTP 200 + a real partial SSE text event, then leaves the
  // response open. The production 180s stream-idle timer must abort this body.
  providerServer.agentResponder = ({ prompt: current }) =>
    current === prompt ? { hold: true, progress: "R2 partial output before timeout" } : undefined;

  const page = extension.page;
  await page.goto(`${providerServer.primaryUrl}/basic`);
  await page.getByRole("button", { name: "打开 Web Assist" }).click();
  await page.getByRole("combobox", { name: "给 Agent 的指令" }).fill(prompt);
  await page.getByRole("button", { name: "发送指令" }).click();
  await expect(page.getByText("R2 partial output before timeout", { exact: true })).toBeVisible();
  await expect.poll(() => extension.runStatuses(), { timeout: 240_000 }).toContain("failed");
  await expect
    .poll(() => providerServer.streamCloses.get(prompt) ?? 0, { timeout: 10_000 })
    .toBe(initialCloses + 1);
  expect(providerServer.requestCount(prompt)).toBe(1);
  const timeoutNotice = page.getByRole("alert").filter({ hasText: "请求超时" });
  await expect(timeoutNotice).toBeVisible();
  await expect(timeoutNotice).toContainText("可手动重试");
  await expect(timeoutNotice.getByRole("button", { name: "重试", exact: true })).toBeVisible();
});

test("retry resends the failed prompt from history and completes", async ({
  extension,
  providerServer,
}) => {
  await extension.configureProvider(providerServer.primaryUrl);
  const prompt = "R2_PROVIDER_RETRY";
  providerServer.agentResponder = ({ prompt: current }) =>
    current !== prompt
      ? undefined
      : providerServer.requestCount(prompt) === 1
        ? { error: "R2 deterministic provider failure" }
        : { content: "R2 retry succeeded" };

  const page = extension.page;
  await page.goto(`${providerServer.primaryUrl}/basic`);
  await page.getByRole("button", { name: "打开 Web Assist" }).click();
  const composer = page.getByRole("combobox", { name: "给 Agent 的指令" });
  await composer.fill(prompt);
  await page.getByRole("button", { name: "发送指令" }).click();
  await expect.poll(() => extension.runStatuses()).toContain("failed");
  await expect.poll(() => providerServer.requestCount(prompt)).toBe(1);
  await page.getByRole("button", { name: "重试", exact: true }).click();
  // Retry invokes PageAgentApp's onEdit -> browserAgentSource.restart immediately;
  // the composer remains clear because the failed prompt is sent from history.
  await expect(composer).toHaveValue("");
  await expect.poll(() => providerServer.requestCount(prompt)).toBe(2);
  await expect(page.getByText("R2 retry succeeded", { exact: true })).toBeVisible();
  await expect.poll(() => extension.runStatuses()).toContain("completed");
});

test("side-panel task detail shows the unique held in-page run by identity", async ({
  extension,
  providerServer,
}) => {
  await extension.configureProvider(providerServer.primaryUrl);
  const prompt = "R2_SIDE_PANEL_RUNNING_TASK";
  const initialStreamCloses = providerServer.streamCloses.get(prompt) ?? 0;
  providerServer.agentResponder = ({ prompt: current }) =>
    current === prompt ? { hold: true, progress: "R2 side-panel task is running" } : undefined;

  const page = extension.page;
  await page.goto(`${providerServer.primaryUrl}/basic`);
  await page.getByRole("button", { name: "打开 Web Assist" }).click();
  await page.getByRole("combobox", { name: "给 Agent 的指令" }).fill(prompt);
  await page.getByRole("button", { name: "发送指令" }).click();
  await expect(page.getByText("R2 side-panel task is running", { exact: true })).toBeVisible();
  // waiting_model is the normal active phase while awaiting the held provider.
  await expect
    .poll(() => extension.runStatuses())
    .toEqual(expect.arrayContaining(["waiting_model"]));
  expect(providerServer.requestCount(prompt)).toBe(1);

  const messages = await extension.messages();
  const promptMessages = messages.filter(
    (message) => message.role === "user" && message.content.includes(prompt),
  );
  expect(new Set(promptMessages.map((message) => message.conversationId)).size).toBe(1);
  const conversationId = promptMessages[0]?.conversationId;
  expect(conversationId).toBeDefined();
  const runs = await extension.rpc<
    Array<{
      id: string;
      conversationId: string;
      status: string;
      target?: { url?: string };
    }>
  >("run.list", {});
  const promptRuns = runs.filter(
    (run) =>
      run.conversationId === conversationId &&
      ["running", "waiting_model", "waiting_tool", "waiting_document"].includes(run.status),
  );
  expect(promptRuns).toHaveLength(1);
  const [promptRun] = promptRuns;
  if (!promptRun?.target?.url) throw new Error("Held provider run has no page target");
  expect(promptRun.status).toBe("waiting_model");

  const panel = await extension.openExtensionPage("sidepanel.html");
  await panel.evaluate(async (runId) => {
    await chrome.storage.session.set({
      "web-assist.side-panel-intent": { view: "runs", runId },
    });
  }, promptRun.id);
  await expect(panel.getByRole("heading", { name: "浏览器任务" })).toBeVisible();
  const list = panel.getByRole("navigation", { name: "运行列表" });
  const runRows = list.locator(".wa-run-list > li:not(.wa-r11-embedded-persistent)");
  await expect(runRows).toHaveCount(1);
  const selectedRunRow = runRows.locator("button.is-selected");
  await expect(selectedRunRow).toHaveCount(1);
  await expect(selectedRunRow).toContainText("运行中");
  const detail = panel.locator(".wa-run-detail");
  await expect(detail.getByRole("heading")).toContainText("运行中");
  await expect(detail.locator(".wa-run-fact").filter({ hasText: "目标" })).toContainText(
    promptRun.target.url,
  );
  expect(providerServer.requestCount(prompt)).toBe(1);
  expect(providerServer.streamCloses.get(prompt) ?? 0).toBe(initialStreamCloses);
  // SidePanelApp normalizes the first user message and shows its 20-char title.
  await expect(selectedRunRow).toContainText("R2SIDEPANELRUNNIN");
});

test("page shell retains one host across open, reload, and body replacement", async ({
  extension,
  providerServer,
}) => {
  const page = extension.page;
  const host = page.locator("[data-web-assist-root]");
  await page.goto(`${providerServer.primaryUrl}/basic`);
  await expect(host).toHaveCount(1);
  await page.getByRole("button", { name: "打开 Web Assist" }).click();
  await expect(page.locator(".wa-page-panel")).toBeVisible();
  await expect(host).toHaveCount(1);

  await page.reload();
  await expect(host).toHaveCount(1);
  await page.getByRole("button", { name: "打开 Web Assist" }).click();
  await expect(page.locator(".wa-page-panel")).toBeVisible();
  await expect(host).toHaveCount(1);

  await page.evaluate(() => {
    const replacement = document.createElement("body");
    replacement.innerHTML = "<main><h1>Body replacement</h1></main>";
    document.body.replaceWith(replacement);
  });
  await expect.poll(() => host.count()).toBe(1);
});

test("page shell remains in the viewport under transformed body and direct-child styles", async ({
  extension,
  providerServer,
}, testInfo) => {
  await extension.configureProvider(providerServer.primaryUrl);
  const page = extension.page;
  const fixturePath = fileURLToPath(
    new URL("./fixtures/pages/r2-body-style-anchor.html", import.meta.url),
  );
  const fixtureHtml = await readFile(fixturePath, "utf8");
  await page.route("**/r2-body-style-anchor", (route) =>
    route.fulfill({ status: 200, contentType: "text/html", body: fixtureHtml }),
  );
  await page.goto(`${providerServer.primaryUrl}/r2-body-style-anchor`);

  const panel = page.locator(".wa-page-panel");
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    for (const width of [1280, 360] as const) {
      const viewport = { width, height: 900 };
      await page.setViewportSize(viewport);
      // Each case starts at the default desktop geometry. Resizing an existing
      // panel to mobile deliberately clamps its remembered desktop width.
      await page.reload();
      await page.getByRole("button", { name: "打开 Web Assist" }).click();
      await expect(panel).toBeVisible();
      await expect
        .poll(async () => panel.boundingBox().then((box) => box?.width ?? 0))
        .toBe(width === 360 ? 360 : defaultPanelWidth(viewport));
      await measureIdleToolbar(page, page.locator(".wa-composer"));
      const researchButton = page.getByRole("button", { name: "单次深度调研" });
      await expect(researchButton).toBeVisible();
      const researchGeometry = await researchButton.evaluate((button) => {
        const root = button.closest<HTMLElement>(".wa-root");
        const label = button.querySelector<HTMLElement>(".wa-r9-tool-label");
        const icon = button.querySelector<SVGElement>("svg");
        const labelBox = label?.getBoundingClientRect();
        const iconBox = icon?.getBoundingClientRect();
        const buttonStyle = getComputedStyle(button);
        const rootStyle = root ? getComputedStyle(root) : null;
        return {
          labelWidth: labelBox?.width ?? 0,
          labelHeight: labelBox?.height ?? 0,
          iconTop: iconBox?.top ?? 0,
          labelTop: labelBox?.top ?? 0,
          lineHeight: label ? Number.parseFloat(getComputedStyle(label).lineHeight) : 0,
          whiteSpace: buttonStyle.whiteSpace,
          flexShrink: buttonStyle.flexShrink,
          rootFontSize: rootStyle?.fontSize ?? "",
          rootLineHeight: rootStyle?.lineHeight ?? "",
          rootWritingMode: rootStyle?.writingMode ?? "",
        };
      });
      expect(researchGeometry.whiteSpace).toBe("nowrap");
      expect(researchGeometry.flexShrink).toBe("0");
      expect(researchGeometry.rootFontSize).toBe("14px");
      expect(researchGeometry.rootLineHeight).toBe("23.1px");
      expect(researchGeometry.rootWritingMode).toBe("horizontal-tb");
      if (researchGeometry.labelWidth > 0 && researchGeometry.labelHeight > 0) {
        expect(researchGeometry.labelWidth).toBeGreaterThan(researchGeometry.labelHeight);
        expect(researchGeometry.labelHeight).toBeLessThanOrEqual(researchGeometry.lineHeight + 1);
        expect(Math.abs(researchGeometry.iconTop - researchGeometry.labelTop)).toBeLessThanOrEqual(
          4,
        );
      } else {
        // Page controls retain 44px touch targets at mobile widths. The hidden
        // label must not turn this icon button into a taller, wrapped control.
        await expect(researchButton.locator(".wa-r9-tool-label")).toBeHidden();
        const buttonBox = await researchButton.boundingBox();
        expect(buttonBox?.height).toBe(width === 360 ? 44 : 32);
        if (width === 360) expect(buttonBox?.width).toBe(44);
      }

      const toolbarCenterSpread = await page.locator(".wa-composer-toolbar").evaluate((toolbar) => {
        const visibleChildren = [...toolbar.children].filter((child) => {
          const rect = child.getBoundingClientRect();
          return rect.width > 0 && rect.height > 0;
        });
        const centers = visibleChildren.map((child) => {
          const rect = child.getBoundingClientRect();
          return rect.top + rect.height / 2;
        });
        return centers.length > 0 ? Math.max(...centers) - Math.min(...centers) : Infinity;
      });
      expect(toolbarCenterSpread).toBeLessThanOrEqual(1);
      const panelBox = await panel.boundingBox();
      expect(panelBox).not.toBeNull();
      expect(panelBox?.x).toBeGreaterThanOrEqual(0);
      expect((panelBox?.x ?? 0) + (panelBox?.width ?? 0)).toBeLessThanOrEqual(width + 1);
      expect(panelBox?.y).toBeGreaterThanOrEqual(0);
      expect((panelBox?.y ?? 0) + (panelBox?.height ?? 0)).toBeLessThanOrEqual(viewport.height + 1);
      const input = page.getByRole("combobox", { name: "给 Agent 的指令" });
      const send = page.getByRole("button", { name: "发送指令" });
      for (const control of [input, page.locator(".wa-composer-toolbar"), send]) {
        const box = await control.boundingBox();
        expect(box).not.toBeNull();
        expect(box?.y).toBeGreaterThanOrEqual(0);
        expect((box?.y ?? 0) + (box?.height ?? 0)).toBeLessThanOrEqual(viewport.height + 1);
      }
      await input.click();
      await expect(input).toBeFocused();
      await input.fill("R2_VIEWPORT_DRAFT");
      await send.click({ trial: true });
      await input.fill("");
      await page.getByText("从当前页面开始", { exact: true }).click();
      await page.mouse.move(1, 1);
      await page.screenshot({
        path: testInfo.outputPath(`body-style-${colorScheme}-${width}.png`),
      });
    }
  }
  await page.emulateMedia({ colorScheme: "light" });
  await page.setViewportSize({ width: 1280, height: 900 });
  const viewport = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
  const panelBox = await panel.boundingBox();
  expect(panelBox).not.toBeNull();
  expect(panelBox?.x).toBeGreaterThanOrEqual(0);
  expect(panelBox?.y).toBeGreaterThanOrEqual(0);
  expect((panelBox?.x ?? 0) + (panelBox?.width ?? 0)).toBeLessThanOrEqual(viewport.width + 1);
  expect((panelBox?.y ?? 0) + (panelBox?.height ?? 0)).toBeLessThanOrEqual(viewport.height + 1);

  const hostStyle = await page.locator("[data-web-assist-root]").evaluate((host) => {
    const style = getComputedStyle(host);
    const { x, y, right, bottom } = host.getBoundingClientRect();
    return {
      color: style.color,
      fontSize: style.fontSize,
      inlineFontSize: (host as HTMLElement).style.getPropertyValue("font-size"),
      transform: style.transform,
      clipPath: style.clipPath,
      x,
      y,
      right,
      bottom,
    };
  });
  expect(hostStyle.color).not.toBe("rgb(255, 0, 0)");
  expect(hostStyle.fontSize).not.toBe("72px");
  // Chromium can expose `all: initial` as an inline longhand. Reject the old
  // explicit host font override while accepting either CSSOM representation.
  expect(["", "initial"]).toContain(hostStyle.inlineFontSize);
  expect(hostStyle.transform).toBe("none");
  expect(hostStyle.clipPath).toBe("none");
  expect(hostStyle.x).toBeGreaterThanOrEqual(0);
  expect(hostStyle.y).toBeGreaterThanOrEqual(0);
  expect(hostStyle.right).toBeLessThanOrEqual(viewport.width + 1);
  expect(hostStyle.bottom).toBeLessThanOrEqual(viewport.height + 1);
  const directChildStyle = await page.locator("#site-direct-child").evaluate((element) => {
    const style = getComputedStyle(element);
    return { color: style.color, fontSize: style.fontSize, transform: style.transform };
  });
  expect(directChildStyle.color).toBe("rgb(255, 0, 0)");
  expect(directChildStyle.fontSize).toBe("48px");
  expect(directChildStyle.transform).not.toBe("none");
  await expect(page.locator("main")).toHaveCSS("color", "rgb(255, 0, 0)");
  await expect(page.locator("main")).toHaveCSS("font-size", "48px");
  await expect(page.locator("body")).toHaveCSS("transform", /matrix/u);
  await expect(page.locator("body")).toHaveCSS("filter", "opacity(1)");
  await expect(page.locator("body")).toHaveCSS("contain", "layout paint");
});

test.describe("classic scrollbar overlays", () => {
  test.use({ classicScrollbarRequired: true });
  test("keeps tooltip and selection overlays within a viewport with a classic scrollbar", async ({
    extension,
    providerServer,
  }, testInfo) => {
    await extension.configureProvider(providerServer.primaryUrl);
    const page = extension.page;
    await page.route("**/r2-classic-scrollbar", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><style>
        html { overflow-y: scroll; scrollbar-gutter: stable; }
        ::-webkit-scrollbar { width: 17px; }
        body { margin: 0; min-height: 2000px; font: 16px/24px sans-serif; }
        #selection { position: absolute; top: 800px; left: 24px; width: max-content; }
        </style><p id="selection">Classic scrollbar selection</p>`,
      }),
    );
    await page.goto(`${providerServer.primaryUrl}/r2-classic-scrollbar`);
    const viewport = await page.evaluate(() => ({
      width: innerWidth,
      height: innerHeight,
      clientWidth: document.documentElement.clientWidth,
    }));
    expect(viewport.width - viewport.clientWidth).toBe(17);
    await page.getByRole("button", { name: "打开 Web Assist" }).click();
    await measureIdleToolbar(page, page.locator(".wa-composer"));
    expect(
      await page.locator(".wa-page-root").evaluate((root) => root.getBoundingClientRect().width),
    ).toBe(viewport.width);
    const more = page.getByRole("button", { name: "更多对话操作" });
    await more.hover();
    const tip = await more.evaluate((button) => {
      const box = button.getBoundingClientRect();
      const pseudo = getComputedStyle(button, "::after");
      const left = box.left + Number.parseFloat(pseudo.left);
      const top =
        pseudo.top === "auto"
          ? box.bottom - Number.parseFloat(pseudo.bottom) - Number.parseFloat(pseudo.height)
          : box.top + Number.parseFloat(pseudo.top);
      return {
        content: pseudo.content,
        opacity: pseudo.opacity,
        transform: pseudo.transform,
        left,
        top,
        right: left + Number.parseFloat(pseudo.width),
        bottom: top + Number.parseFloat(pseudo.height),
      };
    });
    expect(tip.content).toContain("更多对话操作");
    expect(tip.opacity).toBe("1");
    expect(tip.transform).toBe("none");
    expect(tip.left).toBeGreaterThanOrEqual(0);
    expect(tip.top).toBeGreaterThanOrEqual(0);
    expect(tip.right).toBeLessThanOrEqual(viewport.width);
    expect(tip.bottom).toBeLessThanOrEqual(viewport.height);
    await testInfo.attach("classic-scrollbar-geometry", {
      body: JSON.stringify({ viewport, tip }),
      contentType: "application/json",
    });
    const text = await page.locator("#selection").boundingBox();
    if (!text) throw new Error("Selection fixture has no geometry");
    await page.mouse.move(text.x + 1, text.y + text.height / 2);
    await page.mouse.down();
    await page.mouse.move(text.x + text.width - 1, text.y + text.height / 2, { steps: 8 });
    await page.mouse.up();
    const toolbar = page.locator(".wa-sel-bar");
    await expect(toolbar).toBeVisible();
    const box = await toolbar.boundingBox();
    expect(box?.x).toBeGreaterThanOrEqual(0);
    expect(box?.y).toBeGreaterThanOrEqual(0);
    expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(viewport.width);
    expect((box?.y ?? 0) + (box?.height ?? 0)).toBeLessThanOrEqual(viewport.height);
    await page.screenshot({ path: testInfo.outputPath("classic-scrollbar-overlays.png") });
  });
});

test("Tab from page content enters the visible in-page Agent panel", async ({
  extension,
  providerServer,
}) => {
  await extension.configureProvider(providerServer.primaryUrl);
  const page = extension.page;
  await page.goto(`${providerServer.primaryUrl}/basic`);
  await page.getByRole("button", { name: "打开 Web Assist" }).click();
  const outsideInput = page.getByRole("textbox", { name: "E2E input" });
  await outsideInput.focus();
  await expect(outsideInput).toBeFocused();
  await outsideInput.press("Tab");
  await expect(page.locator("iframe")).toBeFocused();
  await page.keyboard.press("Tab");
  const focus = await page.evaluate(() => {
    const host = document.querySelector<HTMLElement>("[data-web-assist-root]");
    const active = host?.shadowRoot?.activeElement;
    return {
      enteredShadowRoot: active !== null && active !== undefined,
      enteredVisiblePanel:
        active instanceof HTMLElement && active.closest(".wa-page-panel") !== null,
    };
  });
  expect(focus).toEqual({ enteredShadowRoot: true, enteredVisiblePanel: true });
});

test("in-page send is disabled for an empty draft and enabled only for a nonempty draft", async ({
  extension,
  providerServer,
}) => {
  await extension.configureProvider(providerServer.primaryUrl);
  const page = extension.page;
  await page.goto(`${providerServer.primaryUrl}/basic`);
  await page.getByRole("button", { name: "打开 Web Assist" }).click();

  const composer = page.getByRole("combobox", { name: "给 Agent 的指令" });
  const send = page.getByRole("button", { name: "发送指令", exact: true });
  await expect(send).toBeDisabled();
  await composer.fill("R2 disabled-send probe");
  await expect(send).toBeEnabled();
  await composer.fill("");
  await expect(send).toBeDisabled();
});
