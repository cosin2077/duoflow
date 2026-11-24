import { PRODUCT_NAME } from "@web-assist/brand";
import { expect, test } from "./fixtures/extension";

test("registers the toolbar action and opens the Side Panel on the conversation view", async ({
  extension,
  providerServer,
}) => {
  // Onboarding replaces the conversation body while the R9 header keeps navigation reachable.
  await extension.configureProvider(providerServer.primaryUrl);
  await expect
    .poll(() =>
      extension
        .worker()
        .then(async (worker) =>
          worker.evaluate(
            async () => (await chrome.sidePanel.getPanelBehavior()).openPanelOnActionClick === true,
          ),
        ),
    )
    .toBe(true);

  const sidepanel = await extension.openExtensionPage("sidepanel.html");
  try {
    await expect(
      sidepanel.getByRole("button", { name: "会话标题：打开历史与重命名" }),
    ).toBeVisible();
    await expect(sidepanel.getByRole("button", { name: "更多对话操作" })).toBeVisible();
    await expect(sidepanel.getByRole("region", { name: `${PRODUCT_NAME} 对话` })).toBeVisible();
    await expect(sidepanel.getByRole("heading", { name: "浏览器任务" })).toHaveCount(0);
  } finally {
    await sidepanel.close();
  }
});

test("returns from Side Panel settings to the conversation and keeps tasks reachable", async ({
  extension,
}) => {
  const sidepanel = await extension.openExtensionPage("sidepanel.html");
  try {
    await sidepanel.getByRole("button", { name: "更多对话操作" }).click();
    await sidepanel.getByRole("menuitem", { name: "设置" }).click();
    await expect(sidepanel.getByRole("region", { name: "模型与 API" })).toBeVisible();
    await sidepanel.getByRole("button", { name: "返回对话" }).click();
    await sidepanel.getByRole("button", { name: "更多对话操作" }).click();
    await sidepanel.getByRole("menuitem", { name: "任务" }).click();
    await expect(sidepanel.getByRole("heading", { name: "浏览器任务" })).toBeVisible();
    await expect(sidepanel.getByRole("region", { name: "模型与 API" })).toHaveCount(0);
    await sidepanel.getByRole("button", { name: "返回对话" }).click();
    await expect(sidepanel.getByRole("region", { name: `${PRODUCT_NAME} 对话` })).toBeVisible();
  } finally {
    await sidepanel.close();
  }
});

test("injects one persistent page shell and registers the cross-origin frame executor", async ({
  extension,
  providerServer,
}) => {
  await extension.page.goto(`${providerServer.primaryUrl}/basic`);

  await expect(extension.page.locator("[data-web-assist-root]")).toHaveCount(1);
  await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
  await expect(extension.page.getByRole("heading", { name: "新对话" })).toBeVisible();

  await extension.page.reload();
  await expect(extension.page.locator("[data-web-assist-root]")).toHaveCount(1);

  const frameResponse = await (await extension.worker()).evaluate(
    async ({ frameUrl, pageUrl }) => {
      const tab = (await chrome.tabs.query({})).find((candidate) => candidate.url === pageUrl);
      if (tab?.id === undefined) throw new Error("E2E tab is missing");
      const frames = await chrome.webNavigation.getAllFrames({ tabId: tab.id });
      const frame = frames?.find((candidate) => candidate.url === frameUrl);
      if (!frame) throw new Error("Cross-origin frame is missing");
      return chrome.tabs.sendMessage(
        tab.id,
        {
          version: 1,
          id: `request_${crypto.randomUUID()}`,
          method: "page.execute",
          params: { documentId: "intentionally-stale", command: { type: "snapshot" } },
        },
        { frameId: frame.frameId },
      );
    },
    {
      frameUrl: `${providerServer.secondaryUrl}/frame`,
      pageUrl: extension.page.url(),
    },
  );

  expect(frameResponse).toMatchObject({ ok: false, error: { code: "STALE_TARGET" } });
  const cdp = await extension.context.newCDPSession(extension.page);
  try {
    const { targetInfos } = await cdp.send("Target.getTargets");
    expect(targetInfos).toContainEqual(
      expect.objectContaining({ type: "iframe", url: `${providerServer.secondaryUrl}/frame` }),
    );
  } finally {
    await cdp.detach();
  }
});

test("keeps the same page Agent instance when an SPA replaces document.body", async ({
  extension,
  providerServer,
}) => {
  await extension.configureProvider(providerServer.primaryUrl);
  await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
  const composer = extension.page.getByRole("combobox", { name: "给 Agent 的指令" });
  await composer.fill("保留这段未发送的草稿");

  await extension.page.evaluate(() => {
    const replacement = document.createElement("body");
    replacement.innerHTML = "<main>SPA replacement</main>";
    document.body.replaceWith(replacement);
  });

  await expect(extension.page.locator("[data-web-assist-root]")).toHaveCount(1);
  await expect(extension.page.getByRole("region", { name: `${PRODUCT_NAME} 对话` })).toBeVisible();
  await expect(composer).toHaveValue("保留这段未发送的草稿");
});

test("reattaches the live page Agent when the host page removes its shadow host", async ({
  extension,
  providerServer,
}) => {
  await extension.configureProvider(providerServer.primaryUrl);
  await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
  const composer = extension.page.getByRole("combobox", { name: "给 Agent 的指令" });
  await composer.fill("主面板重挂后仍需保留的草稿");

  await extension.page.locator("[data-web-assist-root]").evaluate((host) => host.remove());

  await expect(extension.page.locator("[data-web-assist-root]")).toHaveCount(1);
  await expect(extension.page.getByRole("region", { name: `${PRODUCT_NAME} 对话` })).toBeVisible();
  await expect(composer).toHaveValue("主面板重挂后仍需保留的草稿");
});

test("keeps the injected agent within a narrow viewport", async ({ extension }, testInfo) => {
  await extension.page.setViewportSize({ width: 360, height: 800 });
  await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();

  const panel = extension.page.getByRole("region", { name: `${PRODUCT_NAME} 对话` });
  await expect(panel).toBeVisible();
  await expect
    .poll(async () => {
      const bounds = await panel.boundingBox();
      return (bounds?.y ?? 0) + (bounds?.height ?? 0);
    })
    .toBeCloseTo(800, 0);
  const bounds = await panel.boundingBox();
  expect(bounds).not.toBeNull();
  expect(bounds?.x).toBe(0);
  expect(bounds?.width).toBe(360);
  const sheetHandle = extension.page.locator(".wa-sheet-handle");
  await expect(sheetHandle).toHaveCSS("position", "absolute");
  await expect(sheetHandle).not.toHaveAttribute("data-tip");
  const sheetHitGeometry = await extension.page
    .getByRole("button", { name: "更多对话操作" })
    .evaluate((button) => {
      const root = button.getRootNode();
      const buttonRect = button.getBoundingClientRect();
      if (!(root instanceof ShadowRoot)) return null;
      const handle = root.querySelector<HTMLElement>(".wa-sheet-handle");
      if (!handle) return null;
      const handleRect = handle.getBoundingClientRect();
      const hit = root.elementFromPoint(
        buttonRect.left + buttonRect.width / 2,
        buttonRect.top + buttonRect.height / 2,
      );
      return {
        handleOverlapsButton:
          handleRect.left < buttonRect.right &&
          handleRect.right > buttonRect.left &&
          handleRect.top < buttonRect.bottom &&
          handleRect.bottom > buttonRect.top,
        hitButton: hit === button || button.contains(hit),
      };
    });
  expect(sheetHitGeometry).toEqual({ handleOverlapsButton: false, hitButton: true });
  await extension.page.getByRole("button", { name: "更多对话操作" }).click();
  await expect(extension.page.getByRole("menu", { name: "更多对话操作" })).toBeVisible();
  await extension.page.keyboard.press("Escape");
  await expect
    .poll(() => extension.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    .toBe(true);
  await extension.page.screenshot({ path: testInfo.outputPath("page-agent-360.png") });
});

test("moves and resizes the desktop page Agent without leaving the viewport", async ({
  extension,
}, testInfo) => {
  await extension.page.setViewportSize({ width: 1280, height: 900 });
  const launcher = extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` });
  const launcherBounds = await launcher.boundingBox();
  expect(launcherBounds?.width).toBe(64);
  expect(launcherBounds?.height).toBe(64);
  await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
  const panel = extension.page.locator(".wa-page-panel");
  await expect
    .poll(async () => {
      const bounds = await panel.boundingBox();
      return { width: Math.round(bounds?.width ?? 0), height: Math.round(bounds?.height ?? 0) };
    })
    .toEqual({ width: 576, height: 876 });
  // The new default fills the available height. First make room to exercise moving
  // and enlarging the window independently of the viewport boundary.
  const initialResize = extension.page.getByRole("button", { name: "调整面板大小", exact: true });
  const initialResizeBounds = await initialResize.boundingBox();
  if (!initialResizeBounds) throw new Error("Page Agent resize control is missing");
  await extension.page.mouse.move(initialResizeBounds.x + 7, initialResizeBounds.y + 7);
  await extension.page.mouse.down();
  await extension.page.mouse.move(initialResizeBounds.x + 7, initialResizeBounds.y - 229, {
    steps: 4,
  });
  await extension.page.mouse.up();
  const initial = await panel.boundingBox();
  if (!initial) throw new Error("Page Agent panel is missing");
  expect(Math.round(initial.width)).toBe(576);
  expect(Math.round(initial.height)).toBe(640);

  const header = extension.page.locator(".wa-chat-header");
  const headerBounds = await header.boundingBox();
  if (!headerBounds) throw new Error("Page Agent header is missing");
  await extension.page.mouse.move(headerBounds.x + 100, headerBounds.y + 28);
  await extension.page.mouse.down();
  await extension.page.mouse.move(headerBounds.x + 20, headerBounds.y + 108, { steps: 4 });
  await extension.page.mouse.up();
  const moved = await panel.boundingBox();
  expect(moved?.x).toBeLessThan(initial.x);
  expect(moved?.y).toBeGreaterThan(initial.y);

  const resize = extension.page.getByRole("button", { name: "调整面板大小", exact: true });
  const resizeBounds = await resize.boundingBox();
  if (!resizeBounds || !moved) throw new Error("Page Agent resize control is missing");
  await extension.page.mouse.move(
    resizeBounds.x + resizeBounds.width / 2,
    resizeBounds.y + resizeBounds.height / 2,
  );
  await extension.page.mouse.down();
  await extension.page.mouse.move(resizeBounds.x + 70, resizeBounds.y + 50, { steps: 4 });
  await extension.page.mouse.up();
  const resized = await panel.boundingBox();
  expect(resized?.width).toBeGreaterThan(moved.width);
  expect(resized?.height).toBeGreaterThan(moved.height);
  expect((resized?.x ?? 0) + (resized?.width ?? 0)).toBeLessThanOrEqual(1280);
  expect((resized?.y ?? 0) + (resized?.height ?? 0)).toBeLessThanOrEqual(900);
  await extension.page.screenshot({ path: testInfo.outputPath("page-agent-1280.png") });
});

test("keeps Markdown Lightbox focus and overlay ownership inside the page ShadowRoot", async ({
  extension,
  providerServer,
}) => {
  await extension.configureProvider(providerServer.primaryUrl);
  await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
  await extension.page.getByRole("combobox", { name: "给 Agent 的指令" }).fill("MARKDOWN_IMAGES");
  await extension.page.getByRole("button", { name: "发送指令" }).click();

  const image = extension.page.getByRole("img", { name: "远程图" });
  await expect(image).toBeVisible();
  await image.focus();
  await image.press("Enter");

  const lightbox = extension.page.getByRole("dialog", { name: "截图放大预览" });
  await expect(lightbox).toBeVisible();
  const lightboxCloseGeometry = await lightbox
    .getByRole("button", { name: "关闭截图" })
    .evaluate((button) => {
      const style = getComputedStyle(button);
      const rect = button.getBoundingClientRect();
      return {
        position: style.position,
        right: window.innerWidth - rect.right,
        top: rect.top,
      };
    });
  expect(lightboxCloseGeometry.position).toBe("fixed");
  expect(lightboxCloseGeometry.right).toBeGreaterThanOrEqual(0);
  expect(lightboxCloseGeometry.top).toBeGreaterThanOrEqual(0);
  await expect
    .poll(() =>
      extension.page.evaluate(() => {
        const host = document.querySelector<HTMLElement>("[data-web-assist-root]");
        const root = host?.shadowRoot?.querySelector<HTMLElement>(".wa-root");
        const overlay = root?.querySelector<HTMLElement>("[data-web-assist-overlay-root]");
        const dialog = overlay?.querySelector<HTMLElement>(
          '[role="dialog"][aria-label="截图放大预览"]',
        );
        let active: Element | null = document.activeElement;
        while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
        return {
          ownedByOverlay: dialog?.parentElement === overlay,
          deepActiveLabel: active?.getAttribute("aria-label"),
          overflow: document.body.style.overflow,
        };
      }),
    )
    .toEqual({
      ownedByOverlay: true,
      deepActiveLabel: "关闭截图",
      overflow: "hidden",
    });

  await lightbox.getByRole("button", { name: "关闭截图" }).click();
  await expect(lightbox).toHaveCount(0);
  await expect(image).toBeFocused();
  await expect.poll(() => extension.page.evaluate(() => document.body.style.overflow)).toBe("");
});

test("centers the starter-template dialog over the full page viewport", async ({
  extension,
  providerServer,
}, testInfo) => {
  await extension.configureProvider(providerServer.primaryUrl);
  await extension.page.goto(`${providerServer.primaryUrl}/basic`);
  await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
  await expect(extension.page.getByRole("heading", { name: "新对话" })).toBeVisible();
  await extension.page.getByRole("button", { name: "管理首屏预设模板" }).click();

  const dialog = extension.page.getByRole("dialog", { name: "首屏预设模板" });
  await expect(dialog).toBeVisible();
  const geometry = await dialog.evaluate((element) => {
    const backdrop = element.parentElement;
    if (!backdrop) throw new Error("Starter template backdrop is missing");
    const backdropRect = backdrop.getBoundingClientRect();
    const dialogRect = element.getBoundingClientRect();
    return {
      viewportHeight: window.innerHeight,
      backdropTop: backdropRect.top,
      backdropHeight: backdropRect.height,
      backdropPosition: getComputedStyle(backdrop).position,
      backdropZIndex: Number.parseInt(getComputedStyle(backdrop).zIndex, 10),
      dialogTop: dialogRect.top,
      dialogHeight: dialogRect.height,
    };
  });
  expect(Math.abs(geometry.backdropTop)).toBeLessThanOrEqual(1);
  expect(Math.abs(geometry.backdropHeight - geometry.viewportHeight)).toBeLessThanOrEqual(1);
  expect(geometry.backdropPosition).toBe("fixed");
  expect(geometry.backdropZIndex).toBeGreaterThan(2_147_483_642);
  expect(
    Math.abs(geometry.dialogTop + geometry.dialogHeight / 2 - geometry.viewportHeight / 2),
  ).toBeLessThanOrEqual(1);
  const hitTest = await dialog.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
    const root = element.getRootNode();
    return Boolean(
      hit &&
        (element.contains(hit) ||
          (root instanceof ShadowRoot && hit === root.host && root.host.shadowRoot === root)),
    );
  });
  expect(hitTest).toBe(true);
  await extension.page.screenshot({ path: testInfo.outputPath("starter-dialog-light.png") });
  const footer = dialog.locator(".wa-starter-dialog-footer");
  const wideFooter = await footer.evaluate((element) => {
    const secondary = element.querySelector<HTMLElement>(".wa-starter-secondary-actions");
    const primary = element.querySelector<HTMLElement>(".wa-starter-primary-actions");
    if (!secondary || !primary) return null;
    const secondaryBox = secondary.getBoundingClientRect();
    const primaryBox = primary.getBoundingClientRect();
    return {
      sameRow: Math.abs(secondaryBox.top - primaryBox.top) <= 1,
      ordered: secondaryBox.right <= primaryBox.left,
    };
  });
  expect(wideFooter).toEqual({ sameRow: true, ordered: true });
  await extension.page.emulateMedia({ colorScheme: "dark" });
  await extension.page.screenshot({ path: testInfo.outputPath("starter-dialog-dark.png") });
  await extension.page.emulateMedia({ colorScheme: "light" });
  await extension.page.setViewportSize({ width: 320, height: 860 });
  const narrowFooter = await footer.evaluate((element) => {
    const dialogElement = element.closest<HTMLElement>(".wa-starter-dialog");
    const buttons = [...element.querySelectorAll<HTMLElement>("button")];
    const footerBox = element.getBoundingClientRect();
    const dialogBox = dialogElement?.getBoundingClientRect();
    return {
      fits: element.scrollWidth <= element.clientWidth,
      insideDialog: Boolean(
        dialogBox &&
          footerBox.left >= dialogBox.left &&
          footerBox.right <= dialogBox.right &&
          buttons.every((button) => {
            const rect = button.getBoundingClientRect();
            return rect.left >= footerBox.left && rect.right <= footerBox.right;
          }),
      ),
      secondaryTop: element
        .querySelector<HTMLElement>(".wa-starter-secondary-actions")
        ?.getBoundingClientRect().top,
      primaryTop: element
        .querySelector<HTMLElement>(".wa-starter-primary-actions")
        ?.getBoundingClientRect().top,
    };
  });
  expect(narrowFooter.fits).toBe(true);
  expect(narrowFooter.insideDialog).toBe(true);
  expect(narrowFooter.secondaryTop).toBeDefined();
  expect(narrowFooter.primaryTop).toBeDefined();
  expect(narrowFooter.primaryTop).toBeGreaterThanOrEqual(narrowFooter.secondaryTop ?? 0);
  await extension.page.screenshot({ path: testInfo.outputPath("starter-dialog-light-320.png") });
  await extension.page.emulateMedia({ colorScheme: "dark" });
  await extension.page.screenshot({ path: testInfo.outputPath("starter-dialog-dark-320.png") });
  await extension.page.emulateMedia({ colorScheme: "light" });
  await extension.page.setViewportSize({ width: 1280, height: 720 });
  await dialog.locator(".wa-starter-row").first().click();
  await dialog.getByLabel("名称").fill("中心命中回归");
  await dialog.getByRole("button", { name: "返回模板列表" }).click();
  await expect(dialog.getByRole("button", { name: "保存", exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: "保存", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(extension.page.getByRole("button", { name: "中心命中回归" })).toBeVisible();
  await extension.page.reload();
  const pageChat = extension.page.getByRole("dialog", { name: `${PRODUCT_NAME} 面板` });
  if (!(await pageChat.isVisible()))
    await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
  await expect(extension.page.getByRole("button", { name: "中心命中回归" })).toBeVisible();
  await extension.page.getByRole("button", { name: "管理首屏预设模板" }).click();
  const cancelDialog = extension.page.getByRole("dialog", { name: "首屏预设模板" });
  await cancelDialog.locator('.wa-starter-row[aria-label="中心命中回归"]').click();
  await cancelDialog.getByLabel("名称").fill("取消不应保存");
  await cancelDialog.getByRole("button", { name: "取消", exact: true }).click();
  await expect(cancelDialog).toHaveCount(0);
  await expect(extension.page.getByRole("button", { name: "中心命中回归" })).toBeVisible();
  await extension.page.getByRole("button", { name: "管理首屏预设模板" }).click();
  await extension.page.keyboard.press("Escape");
  await expect(extension.page.getByRole("dialog", { name: "首屏预设模板" })).toHaveCount(0);
  const opened = extension.context.waitForEvent("page");
  const openSettings = extension.page.getByRole("button", { name: "打开设置" });
  if (await openSettings.count()) {
    await openSettings.click();
  } else {
    await extension.page.getByRole("button", { name: "更多对话操作" }).click();
    await extension.page.getByRole("menuitem", { name: "打开设置" }).click();
  }
  const options = await opened;
  await expect(options).toHaveURL(/options\.html$/u);
  await options.close();
});

test("skips CSS-collapsed controls when wrapping a page Dialog", async ({ extension }) => {
  await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
  await extension.page.getByRole("button", { name: "工作台" }).click();
  const dialog = extension.page.getByRole("dialog", { name: "工作台" });
  await expect(dialog).toBeVisible();

  await dialog.evaluate((element) => {
    const visible = document.createElement("button");
    visible.type = "button";
    visible.setAttribute("aria-label", "可见控件");
    const displayNone = document.createElement("div");
    displayNone.style.display = "none";
    const hiddenByDisplay = document.createElement("button");
    hiddenByDisplay.type = "button";
    hiddenByDisplay.setAttribute("aria-label", "不应聚焦的 display none 控件");
    displayNone.append(hiddenByDisplay);
    const visibilityHidden = document.createElement("div");
    visibilityHidden.style.visibility = "hidden";
    const hiddenByVisibility = document.createElement("button");
    hiddenByVisibility.type = "button";
    hiddenByVisibility.setAttribute("aria-label", "不应聚焦的 visibility hidden 控件");
    visibilityHidden.append(hiddenByVisibility);
    element.replaceChildren(visible, displayNone, visibilityHidden);
  });

  const visible = dialog.getByRole("button", { name: "可见控件" });
  await visible.focus();
  await extension.page.keyboard.press("Tab");
  await expect(visible).toBeFocused();
  await extension.page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
});

test("renders real settings and exports a redacted diagnostic download", async ({ extension }) => {
  const options = await extension.openExtensionPage("options.html");
  await expect(options.getByRole("heading", { name: PRODUCT_NAME })).toBeVisible();
  await options
    .getByRole("navigation", { name: "设置分类" })
    .getByRole("button", { name: "服务与备份", exact: true })
    .click();
  await expect(options.getByRole("region", { name: "服务与备份" })).toBeVisible();

  await options.getByRole("checkbox", { name: "显示高级选项" }).check();
  const nativeServices = options.getByRole("region", {
    name: "Chrome 原生服务、数据与诊断",
  });
  await nativeServices.locator("details.wa-capability-advanced > summary").click();
  const download = options.waitForEvent("download");
  await expect(nativeServices.getByRole("heading", { name: "数据与备份" })).toBeVisible();
  await nativeServices.getByRole("button", { name: "导出脱敏诊断" }).click();

  expect((await download).suggestedFilename()).toBe("duoflow-diagnostics.json");
});

for (const viewport of [
  { width: 1280, height: 900 },
  { width: 390, height: 844 },
]) {
  test(`maximizes and restores the panel without overwriting layout at ${viewport.width}px`, async ({
    extension,
  }) => {
    await extension.page.setViewportSize(viewport);
    await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
    const panel = extension.page.locator(".wa-page-panel");
    await panel.evaluate(async (element) => {
      await Promise.all(
        element.getAnimations().map((animation) => animation.finished.catch(() => {})),
      );
    });
    const initial = await panel.boundingBox();
    const maximize = extension.page.getByRole("button", { name: "最大化对话面板" });
    await maximize.click();
    await expect(extension.page.getByRole("button", { name: "恢复原始尺寸" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect
      .poll(async () => {
        const bounds = await panel.boundingBox();
        return (
          bounds && [
            Math.round(bounds.x),
            Math.round(bounds.y),
            Math.round(bounds.width),
            Math.round(bounds.height),
          ]
        );
      })
      .toEqual([8, 8, viewport.width - 16, viewport.height - 16]);
    await expect(
      extension.page.getByRole("button", { name: "调整面板大小", exact: true }),
    ).toBeHidden();
    await extension.page.getByRole("button", { name: "恢复原始尺寸" }).click();
    await expect.poll(() => panel.boundingBox()).toEqual(initial);
    await expect(maximize).toHaveAttribute("aria-pressed", "false");
    await extension.page.getByRole("button", { name: `关闭 ${PRODUCT_NAME}` }).click();
    await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
    await expect.poll(() => panel.boundingBox()).toEqual(initial);
  });
}
