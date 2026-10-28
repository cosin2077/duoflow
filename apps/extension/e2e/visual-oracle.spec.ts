import { chromium, expect } from "@playwright/test";
import { test } from "./fixtures/extension";
import { buildUpstreamInitScript, readUpstreamOracle } from "./oracle/upstream";
import { comparePngBuffers } from "./oracle/visual";

function roundedBox(box: { height: number; width: number; x: number; y: number } | null) {
  if (!box) throw new Error("Visual Oracle target is missing");
  return Object.fromEntries(Object.entries(box).map(([key, value]) => [key, Math.round(value)]));
}

async function settleAnimations(locator: import("@playwright/test").Locator) {
  await locator.evaluate(async (element) => {
    await Promise.all(
      element
        .getAnimations({ subtree: true })
        .map((animation) => animation.finished.catch(() => undefined)),
    );
  });
}

/** Shared visuals compare the upstream conversation surface; native verification has separate E2E. */
async function normalizeNativeVerification(locator: import("@playwright/test").Locator) {
  await locator.evaluate((element) => {
    element
      .querySelector<HTMLElement>(".wa-task-verification")
      ?.style.setProperty("display", "none");
    element.querySelector(".wa-chat-shell")?.classList.remove("has-task-verification");
  });
}

async function isolateAtViewportOrigin(locator: import("@playwright/test").Locator) {
  await locator.evaluate((element) => {
    const target = element as HTMLElement;
    const style = getComputedStyle(target);
    const box = target.getBoundingClientRect();
    const horizontalChrome =
      Number.parseFloat(style.paddingLeft) +
      Number.parseFloat(style.paddingRight) +
      Number.parseFloat(style.borderLeftWidth) +
      Number.parseFloat(style.borderRightWidth);
    target.style.position = "fixed";
    target.style.inset = "0 auto auto 0";
    target.style.width = `${box.width - horizontalChrome}px`;
    target.style.transform = "none";
    target.style.zIndex = "2147483647";
  });
}

async function normalizeUpstreamSettingsNativeText(settings: import("@playwright/test").Locator) {
  await settings.evaluate((root) => {
    const searchInput = root.querySelector("#pc-search-api-key");
    const searchHint = searchInput?.closest(".pc-field-control")?.querySelector(".pc-field-hint");
    if (!searchHint) throw new Error("Upstream AnySearch storage hint is missing");
    searchHint.textContent = searchHint.textContent?.replace(" GM 本地设置", "扩展本地设置") ?? "";

    const transport = root.querySelector<HTMLSelectElement>("#pc-llm-request-mode");
    const transportHint = transport?.closest(".pc-field-control")?.querySelector(".pc-field-hint");
    if (!transport || !transportHint) {
      throw new Error("Upstream LLM request transport field is missing");
    }
    const transportRisk = root.querySelector("#pc-llm-request-risk");
    if (!transportRisk) throw new Error("Upstream page-fetch risk notice is missing");
    transport.replaceChildren(new Option("扩展后台 fetch（固定）", "extension_background"));
    transport.setAttribute("aria-disabled", "true");
    transportHint.textContent =
      "固定由扩展后台 fetch 发起，可在扩展 Service Worker DevTools Network 查看，不受页面 CSP/SW 影响。";
    transportRisk.remove();
  });
}

async function normalizeHeadersForSharedVisualComparison(
  settings: import("@playwright/test").Locator,
  selectors: { hint: string; nativeControls: string; textarea: string },
) {
  const nativeControls = await settings.evaluate((root, entries) => {
    const textarea = root.querySelector(entries.textarea);
    const hint = root.querySelector(entries.hint);
    if (!(textarea instanceof HTMLTextAreaElement) || !hint) {
      throw new Error("Provider headers comparison controls are missing");
    }
    // Keep stored values out of screenshots while comparing the shared field geometry.
    textarea.style.setProperty("color", "transparent", "important");
    textarea.style.setProperty("-webkit-text-security", "disc", "important");
    hint.textContent =
      "JSON 字符串对象；最多 32 项。默认按会话发送 x-session-id，可在此覆盖，设为空字符串则关闭。Authorization、Content-Type 与浏览器管理字段由系统保留。敏感值保存在本地设置，并可能随全量归档一并备份。";
    const controls = root.querySelectorAll(entries.nativeControls);
    const count = controls.length;
    for (const control of controls) (control as HTMLElement).style.visibility = "hidden";
    return count;
  }, selectors);
  if (await settings.locator(".wa-provider-form").count()) {
    expect(nativeControls).toBeGreaterThan(0);
  }
}

async function normalizeConversationTimestamps(
  root: import("@playwright/test").Locator,
  selector: string,
) {
  await root.locator(selector).evaluateAll((elements) => {
    for (const element of elements) element.textContent = "2026-09-01 10:47:00";
  });
}

async function inspectElements(
  root: import("@playwright/test").Locator,
  selectors: Record<string, string>,
) {
  return root.evaluate((element, entries) => {
    const result: Record<string, unknown> = {};
    for (const [name, selector] of Object.entries(entries)) {
      const target =
        selector === ":scope"
          ? (element as HTMLElement)
          : element.querySelector<HTMLElement>(selector);
      if (!target) {
        result[name] = null;
        continue;
      }
      const style = getComputedStyle(target);
      const placeholderStyle =
        target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement
          ? getComputedStyle(target, "::placeholder")
          : undefined;
      const box = target.getBoundingClientRect();
      result[name] = {
        box: { x: box.x, y: box.y, width: box.width, height: box.height },
        markup: target instanceof SVGElement ? target.innerHTML : undefined,
        placeholder: placeholderStyle
          ? {
              color: placeholderStyle.color,
              font: placeholderStyle.font,
              opacity: placeholderStyle.opacity,
            }
          : undefined,
        style: {
          backgroundColor: style.backgroundColor,
          alignItems: style.alignItems,
          borderColor: style.borderColor,
          borderRadius: style.borderRadius,
          boxSizing: style.boxSizing,
          color: style.color,
          display: style.display,
          height: style.height,
          font: style.font,
          fontFamily: style.fontFamily,
          fontSize: style.fontSize,
          fontWeight: style.fontWeight,
          gap: style.gap,
          lineHeight: style.lineHeight,
          margin: style.margin,
          maxHeight: style.maxHeight,
          minHeight: style.minHeight,
          minWidth: style.minWidth,
          opacity: style.opacity,
          overflow: style.overflow,
          padding: style.padding,
          justifyContent: style.justifyContent,
          textOverflow: style.textOverflow,
          whiteSpace: style.whiteSpace,
        },
      };
    }
    return result;
  }, selectors);
}

async function inspectBoxes(
  root: import("@playwright/test").Locator,
  selectors: Record<string, string>,
) {
  return root.evaluate((element, entries) => {
    return Object.fromEntries(
      Object.entries(entries).map(([name, selector]) => {
        const target = element.querySelector<HTMLElement>(selector);
        if (!target) return [name, null];
        const box = target.getBoundingClientRect();
        return [
          name,
          {
            x: Math.round(box.x),
            y: Math.round(box.y),
            width: Math.round(box.width),
            height: Math.round(box.height),
          },
        ];
      }),
    );
  }, selectors);
}

test("matches the upstream empty page Agent geometry and pixels", async ({
  extension,
  providerServer,
}, testInfo) => {
  const oracle = await readUpstreamOracle();
  const browser = await chromium.launch({ headless: true, channel: "chromium" });
  const upstreamContext = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const upstreamPage = await upstreamContext.newPage();
  try {
    await upstreamPage.addInitScript({ content: buildUpstreamInitScript(oracle.source) });
    await upstreamPage.goto(`${providerServer.primaryUrl}/basic`);
    const upstreamFab = upstreamPage.locator("#webassist-fab");
    await settleAnimations(upstreamFab);
    await expect(upstreamFab).toHaveAttribute("data-state", "idle");
    const upstreamFabBox = await upstreamFab.boundingBox();
    const upstreamFabPng = await upstreamFab.screenshot({
      path: testInfo.outputPath("upstream-fab.png"),
    });
    await upstreamFab.click();
    const upstreamPanel = upstreamPage.locator("#webassist-panel");
    await expect(upstreamPanel).toBeVisible();
    await settleAnimations(upstreamPanel);

    // The native onboarding hides the composer until a provider is configured.
    // Configure the local fixture so the shared composer can actually be compared.
    await extension.configureProvider(providerServer.primaryUrl);
    await extension.page.setViewportSize({ width: 1280, height: 900 });
    await extension.page.goto(`${providerServer.primaryUrl}/basic`);
    const extensionFab = extension.page.getByRole("button", { name: "打开 Web Assist" });
    await settleAnimations(extensionFab);
    // Native tools remain a keyboard-accessible sibling; compare shared FAB artwork here.
    await extension.page.locator(".af-tools").evaluate((badge) => {
      (badge as HTMLElement).style.visibility = "hidden";
    });
    const extensionFabBox = await extensionFab.boundingBox();
    const extensionFabPng = await extensionFab.screenshot({
      path: testInfo.outputPath("extension-fab.png"),
    });
    await extensionFab.click();
    const extensionPanel = extension.page.locator(".wa-page-panel");
    await expect(extensionPanel).toBeVisible();
    await settleAnimations(extensionPanel);

    await normalizeNativeVerification(extensionPanel);
    const [upstreamBox, extensionBox, upstreamPng, extensionPng] = await Promise.all([
      upstreamPanel.boundingBox(),
      extensionPanel.boundingBox(),
      upstreamPanel.screenshot({ path: testInfo.outputPath("upstream-main-empty.png") }),
      extensionPanel.screenshot({ path: testInfo.outputPath("extension-main-empty.png") }),
    ]);
    const [upstreamElements, extensionElements] = await Promise.all([
      inspectElements(upstreamPanel, {
        header: ".pc-header",
        empty: ".pc-empty-state",
        composer: ".pc-footer",
        actions: ".wa-composer-actions",
        researchToggle: "#pc-deep-research-toggle",
        input: ".pc-input",
        attach: ".pc-attach-btn",
        send: ".pc-send",
        logo: ".pc-logo",
        title: ".pc-title",
        menu: "#wa-conv-btn",
        newButton: ".pc-header-btns button:nth-child(2)",
        archiveButton: ".pc-header-menu .pc-action-menu-content button:nth-child(2)",
        settingsButton: ".pc-header-menu .pc-action-menu-content button:nth-child(3)",
        closeButton: ".pc-header-btns > button:last-child",
        emptyTitle: ".pc-empty-title",
        emptyActions: ".pc-empty-actions",
        attachIcon: ".pc-attach-btn svg",
      }),
      inspectElements(extensionPanel, {
        header: ".wa-chat-header",
        empty: ".wa-conversation-empty-state",
        composer: ".wa-composer",
        actions: ".wa-composer-actions",
        researchToggle: ".wa-deep-research-toggle",
        input: ".wa-composer textarea",
        attach: ".wa-attach-button",
        send: ".wa-send-button",
        logo: ".wa-chat-mark",
        title: ".wa-chat-header h1",
        menu: ".wa-conversation-menu > button",
        newButton: ".wa-header-actions > button:nth-of-type(1)",
        archiveButton: '[aria-label="压缩上下文"]',
        settingsButton: '[aria-label="打开设置"]',
        closeButton: '[aria-label="关闭 Web Assist"]',
        emptyTitle: ".wa-conversation-empty-state strong",
        emptyActions: ".wa-conversation-empty-state > div",
        attachIcon: ".wa-attach-button svg",
      }),
    ]);
    await testInfo.attach("main-element-comparison", {
      body: JSON.stringify({ upstreamElements, extensionElements }, null, 2),
      contentType: "application/json",
    });
    for (const key of ["composer", "actions", "researchToggle", "input", "attach", "send"]) {
      const upstreamElement = upstreamElements[key] as { box: Parameters<typeof roundedBox>[0] };
      const extensionElement = extensionElements[key] as { box: Parameters<typeof roundedBox>[0] };
      expect(roundedBox(extensionElement.box), `${key} geometry`).toEqual(
        roundedBox(upstreamElement.box),
      );
    }
    const diff = await comparePngBuffers({
      expected: upstreamPng,
      actual: extensionPng,
      diffPath: testInfo.outputPath("main-empty-diff.png"),
    });
    const fabDiff = await comparePngBuffers({
      expected: upstreamFabPng,
      actual: extensionFabPng,
      diffPath: testInfo.outputPath("fab-diff.png"),
    });
    console.log(JSON.stringify({ diff, fabDiff }));
    expect({ panel: roundedBox(extensionBox), fab: roundedBox(extensionFabBox) }).toEqual({
      panel: roundedBox(upstreamBox),
      fab: roundedBox(upstreamFabBox),
    });
    expect(diff.differenceRatio).toBeLessThanOrEqual(0.001);
    expect(fabDiff.differenceRatio).toBeLessThanOrEqual(0.001);
  } finally {
    await upstreamContext.close();
    await browser.close();
  }
});

test("matches the upstream Settings shared structure before native upgrades", async ({
  extension,
  providerServer,
}, testInfo) => {
  const oracle = await readUpstreamOracle();
  const browser = await chromium.launch({ headless: true, channel: "chromium" });
  const upstreamContext = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const upstreamPage = await upstreamContext.newPage();
  const options = await extension.openExtensionPage("options.html");
  try {
    await upstreamPage.addInitScript({ content: buildUpstreamInitScript(oracle.source) });
    await upstreamPage.goto(`${providerServer.primaryUrl}/basic`);
    await upstreamPage.locator("#webassist-fab").click();
    const upstreamPanel = upstreamPage.locator("#webassist-panel");
    await upstreamPanel.getByRole("button", { name: "更多对话操作" }).click();
    await upstreamPage.getByRole("menuitem", { name: "设置" }).click();
    const upstreamSettings = upstreamPage.locator("#pc-settings");
    const upstreamCard = upstreamSettings.locator(".pc-settings-card");
    await expect(upstreamSettings).toBeVisible();
    await normalizeUpstreamSettingsNativeText(upstreamSettings);
    await settleAnimations(upstreamSettings);

    await extension.page.bringToFront();
    await options.reload();
    await options.setViewportSize({ width: 1280, height: 900 });
    const extensionSettings = options.locator(".wa-settings-view");
    await expect(extensionSettings).toBeVisible();
    await settleAnimations(extensionSettings);
    await expect(extensionSettings).not.toContainText("GM 请求");
    await expect(extensionSettings).not.toContainText("页面网络上下文");

    await Promise.all([
      normalizeHeadersForSharedVisualComparison(upstreamSettings, {
        textarea: "#pc-llm-headers",
        hint: "#pc-llm-headers-hint",
        nativeControls: ".pc-site-toggle, .pc-secret-clear, .pc-secret-toggle",
      }),
      normalizeHeadersForSharedVisualComparison(extensionSettings, {
        textarea: "#wa-provider-custom-headers",
        hint: ".wa-field-control:has(#wa-provider-custom-headers) > small",
        nativeControls:
          ".wa-provider-form .wa-site-toggle, .wa-provider-form .wa-secret-clear, .wa-provider-form .wa-secret-input > button, .wa-provider-form .wa-secret-textarea > button",
      }),
    ]);

    const upstreamProviderLabels = await upstreamSettings
      .locator('[aria-labelledby="pc-model-settings-title"] .pc-field-label')
      .allTextContents();
    const extensionProviderLabels = await extensionSettings
      .locator(
        '[data-settings-section="provider"] .wa-field > :is(.wa-field-label, span:first-child)',
      )
      .allTextContents();
    expect(extensionProviderLabels.slice(0, upstreamProviderLabels.length)).toEqual(
      upstreamProviderLabels,
    );

    const upstreamSectionTitles = await upstreamSettings
      .locator(".pc-config-title, .pc-settings-section > .pc-section-head > h2")
      .allTextContents();
    const extensionSectionTitles = await extensionSettings
      .locator(
        '[data-settings-section="status"] > h2, [data-settings-section="provider"] > .wa-section-heading > h2, [data-settings-section="capabilities"] > .wa-section-heading > h2, [data-settings-section="runtime"] > .wa-section-heading > h2, [data-settings-section="shortcuts"] > .wa-section-heading > h2, [data-settings-section="conversation-export"] > .wa-section-heading > h2, [data-settings-section="trajectory"] > .wa-section-heading > h2, [data-settings-section="extensions"] > .wa-section-heading > h2, [data-settings-section="services"] > .wa-section-heading > h2',
      )
      .allTextContents();
    expect(extensionSectionTitles).toEqual(upstreamSectionTitles);

    const extensionCard = extensionSettings.locator(".wa-settings-card");
    const [upstreamBox, extensionBox] = await Promise.all([
      upstreamCard.boundingBox(),
      extensionCard.boundingBox(),
    ]);
    expect(Math.round(extensionBox?.width ?? 0)).toBe(Math.round(upstreamBox?.width ?? 0));

    const surfaces = [
      {
        name: "header",
        upstream: upstreamCard.locator(":scope > .pc-settings-brand"),
        extension: extensionCard.locator(":scope > .wa-settings-header"),
      },
      {
        name: "density",
        upstream: upstreamCard.locator(".pc-density-toolbar"),
        extension: extensionCard.locator(".wa-density-toolbar"),
      },
      {
        name: "status",
        upstream: upstreamCard.locator(".pc-config-status"),
        extension: extensionCard.locator('[data-settings-section="status"]'),
      },
      {
        name: "provider",
        upstream: upstreamCard.locator('[aria-labelledby="pc-model-settings-title"]'),
        extension: extensionCard.locator('[data-settings-section="provider"]'),
      },
      {
        name: "capabilities",
        upstream: upstreamCard.locator('[aria-labelledby="pc-capabilities-title"]'),
        extension: extensionCard.locator('[data-settings-section="capabilities"]'),
      },
      {
        name: "runtime",
        upstream: upstreamCard.locator('[aria-labelledby="pc-runtime-title"]'),
        extension: extensionCard.locator('[data-settings-section="runtime"]'),
      },
      {
        name: "shortcuts",
        upstream: upstreamCard.locator('[aria-labelledby="pc-shortcuts-title"]'),
        extension: extensionCard.locator('[data-settings-section="shortcuts"]'),
      },
      {
        name: "extensions",
        upstream: upstreamCard.locator('[aria-labelledby="pc-extensions-title"]'),
        extension: extensionCard.locator('[data-settings-section="extensions"]'),
      },
      {
        name: "services",
        upstream: upstreamCard.locator('[aria-labelledby="pc-services-title"]'),
        extension: extensionCard.locator('[data-settings-section="services"]'),
      },
      {
        name: "autosave",
        upstream: upstreamCard.locator(":scope > .pc-autosave-bar"),
        extension: extensionCard.locator(":scope > .wa-save-footer"),
      },
    ];
    for (const surface of surfaces) {
      if (surface.name === "extensions") {
        await upstreamSettings.getByRole("button", { name: "自定义扩展", exact: true }).click();
      }

      const [upstreamElements, extensionElements] =
        surface.name === "header"
          ? await Promise.all([
              inspectElements(surface.upstream, {
                root: ":scope",
                mark: ".pc-brand-mark",
                markIcon: ".pc-brand-mark svg",
                title: ".pc-brand-name",
                context: ".pc-brand-context",
                version: ".pc-version-badge",
                close: ".pc-settings-close",
                closeIcon: ".pc-settings-close svg",
              }),
              inspectElements(surface.extension, {
                root: ":scope",
                mark: ".wa-brand-mark",
                markIcon: ".wa-brand-mark svg",
                title: "h1",
                context: ".wa-settings-page-name",
                version: ".wa-version",
                close: ".wa-icon-command",
                closeIcon: ".wa-icon-command svg",
              }),
            ])
          : surface.name === "density"
            ? await Promise.all([
                inspectElements(upstreamCard, {
                  discovery: ".pc-settings-discovery",
                  toolbar: ".pc-settings-toolbar",
                  density: ".pc-density-toolbar",
                  firstButton: ".pc-density-toolbar > button:first-of-type",
                  activeButton: '.pc-density-toolbar > button[aria-pressed="true"]',
                }),
                inspectElements(extensionCard, {
                  discovery: ".wa-settings-discovery",
                  toolbar: ".wa-settings-toolbar",
                  density: ".wa-density-toolbar",
                  firstButton: ".wa-density-toolbar > button:first-of-type",
                  activeButton: '.wa-density-toolbar > button[aria-pressed="true"]',
                }),
              ])
            : surface.name === "status"
              ? await Promise.all([
                  inspectElements(surface.upstream, {
                    root: ":scope",
                    title: ".pc-config-title",
                    firstItem: ".pc-status-item",
                    firstIcon: ".pc-status-icon",
                    firstIconSvg: ".pc-status-icon svg",
                    firstCopy: ".pc-status-copy",
                    firstLabel: ".pc-status-label",
                    firstValue: ".pc-status-value",
                  }),
                  inspectElements(surface.extension, {
                    root: ":scope",
                    title: ":scope > h2",
                    firstItem: ".wa-status-grid > div",
                    firstIcon: ".wa-status-grid svg",
                    firstIconSvg: ".wa-status-grid svg",
                    firstCopy: ".wa-status-grid > div > div",
                    firstLabel: ".wa-status-grid strong",
                    firstValue: ".wa-status-grid small",
                  }),
                ])
              : surface.name === "provider"
                ? await Promise.all([
                    inspectElements(surface.upstream, {
                      heading: ".pc-section-head",
                      headingIcon: ".pc-section-head > svg",
                      headingTitle: ".pc-section-head > h2",
                      headingStatus: ".pc-section-state",
                      apiSecretButton: ".pc-secret-toggle",
                      form: ".pc-form-stack",
                      lastRow: ".pc-form-row:last-of-type",
                      test: ".pc-test-button",
                      status: ".pc-settings-status",
                    }),
                    inspectElements(surface.extension, {
                      heading: ".wa-section-heading",
                      headingIcon: ".wa-section-heading > svg",
                      headingTitle: ".wa-section-heading > h2",
                      headingStatus: ".wa-section-heading > .wa-status-pill",
                      apiSecretButton: ".wa-secret-input button",
                      form: ".wa-provider-form",
                      grid: ".wa-form-grid",
                      lastRow: ".wa-form-grid > .wa-field:last-child",
                      test: ".wa-provider-actions button",
                      actions: ".wa-provider-actions",
                    }),
                  ])
                : surface.name === "capabilities"
                  ? await Promise.all([
                      inspectElements(surface.upstream, {
                        mode: ".pc-form-row",
                        modeLabel: ".pc-form-row .pc-field-label",
                        modeSelect: ".pc-form-row .pc-input-f",
                        modeHint: ".pc-form-row .pc-field-hint",
                        firstRow: ".pc-capability-row",
                        extensionFirstRow: ".wa-capability-row",
                        extensionCopy: ".wa-capability-row .wa-capability-copy",
                        extensionSwitch: ".wa-capability-row .wa-switch",
                        extensionTrack: ".wa-capability-row .wa-switch-track",
                        title: ".pc-capability-title",
                        code: ".pc-inline-code",
                        description: ".pc-capability-desc",
                        switch: ".pc-switch",
                      }),
                      inspectElements(surface.extension, {
                        mode: ".wa-capability-mode",
                        modeLabel: ".wa-capability-mode > span:first-child",
                        modeSelect: ".wa-capability-mode > select",
                        modeHint: ".wa-capability-mode > small",
                        firstRow: ".wa-capability-row",
                        title: ".wa-capability-row strong",
                        code: ".wa-capability-row code",
                        description: ".wa-capability-row span",
                        switch: ".wa-capability-row .wa-switch",
                        track: ".wa-capability-row .wa-switch-track",
                      }),
                    ])
                  : surface.name === "runtime"
                    ? await Promise.all([
                        inspectElements(surface.upstream, {
                          help: ".pc-extension-help",
                          helpIcon: ".pc-extension-help svg",
                          helpText: ".pc-extension-help span",
                        }),
                        inspectElements(surface.extension, {
                          help: ".wa-runtime-help",
                          helpIcon: ".wa-runtime-help svg",
                          helpText: ".wa-runtime-help span",
                        }),
                      ])
                    : surface.name === "shortcuts"
                      ? await Promise.all([
                          inspectElements(surface.upstream, {
                            heading: ".pc-section-head",
                            subtitle: ".pc-subtitle",
                            input: ".pc-shortcut-main .pc-input-f",
                            suffix: ".pc-shortcut-suffix",
                            shotMode: ".pc-shot-mode .pc-input-f",
                            quickGrid: ".pc-quick-grid",
                            quickField: ".pc-quick-field",
                            quickInput: ".pc-quick-field .pc-input-f",
                            checkRow: ".pc-check-row",
                            checkbox: ".pc-check-row > input",
                            checkLabel: ".pc-check-row > label",
                            checkHelp: ".pc-check-row small",
                            selectGrid: ".pc-select-grid",
                            selectField: ".pc-select-field",
                            selectLabel: ".pc-select-field label",
                            select: ".pc-select-field .pc-input-f",
                            holdToExplain: ".pc-capability-row",
                            holdToExplainCopy: ".pc-capability-copy",
                            holdToExplainControl: ".pc-field-control",
                            holdToExplainSwitch: ".pc-switch",
                            holdToExplainSiteToggle: ".pc-site-toggle",
                          }),
                          inspectElements(surface.extension, {
                            heading: ".wa-section-heading",
                            subtitle: ".wa-subtitle",
                            input: ".wa-shortcut-main .wa-input-f",
                            suffix: ".wa-shortcut-suffix",
                            shotMode: ".wa-shot-mode .wa-input-f",
                            quickGrid: ".wa-quick-grid",
                            quickField: ".wa-quick-field",
                            quickInput: ".wa-quick-field .wa-input-f",
                            checkRow: ".wa-shortcut-check-row",
                            checkbox: ".wa-shortcut-check-row > input",
                            checkLabel: ".wa-shortcut-check-row > label",
                            checkHelp: ".wa-shortcut-check-row small",
                            selectGrid: ".wa-select-grid",
                            selectField: ".wa-select-field",
                            selectLabel: ".wa-select-field label",
                            select: ".wa-select-field .wa-input-f",
                            holdToExplain: ".wa-capability-row",
                            holdToExplainCopy: ".wa-capability-copy",
                            holdToExplainControl: ".wa-site-agent-control",
                            holdToExplainSwitch: ".wa-site-agent-control .wa-switch",
                            holdToExplainSiteToggle: ".wa-site-agent-control .wa-site-toggle",
                          }),
                        ])
                      : surface.name === "services"
                        ? await Promise.all([
                            inspectElements(surface.upstream, {
                              heading: ".pc-section-head",
                              serverBox: ".pc-section-head + .pc-service-box",
                              serverHead: ".pc-section-head + .pc-service-box .pc-service-head",
                              serverTitle: ".pc-section-head + .pc-service-box .pc-service-title",
                              serverMeta: ".pc-section-head + .pc-service-box .pc-service-meta",
                              serverStatus:
                                ".pc-section-head + .pc-service-box .pc-service-status-icon",
                              serverInput: "#pc-server-url",
                              serverTest: "#pc-server-test",
                              serverAuth: ".pc-server-auth-grid",
                              serverAuthMode: "#pc-server-auth-mode",
                              serverToken: "#pc-server-token",
                              serverTokenToggle: ".pc-secret-field .pc-secret-toggle svg",
                              remoteRow: "#pc-server-remote-control",
                              remoteLabel: 'label[for="pc-server-remote-control"]',
                              remoteName: "#pc-server-client-name",
                              remoteStatus: "#pc-server-remote-status",
                              serverPrimary: "#pc-server-backup",
                              serverRestore: "#pc-server-restore",
                              driveBox: ".pc-service-box + .pc-service-box",
                              driveHead: ".pc-service-box + .pc-service-box .pc-service-head",
                              driveCodeRow: "#pc-drive-code-row",
                              driveCode: "#pc-drive-code",
                              driveSubmit: "#pc-drive-code-submit",
                              driveConnect: "#pc-drive-connect",
                              driveTest: "#pc-drive-test",
                              driveDisconnect: "#pc-drive-disconnect",
                              driveBackup: "#pc-drive-backup",
                              driveRestore: "#pc-drive-restore",
                              driveAuto: "#pc-drive-auto",
                              driveAutoLabel: 'label[for="pc-drive-auto"]',
                            }),
                            inspectElements(surface.extension, {
                              heading: ".wa-section-heading",
                              serverBox: ".wa-section-heading + .wa-service-stack .wa-service-box",
                              serverHead:
                                ".wa-section-heading + .wa-service-stack .wa-service-box .wa-service-head",
                              serverTitle:
                                ".wa-section-heading + .wa-service-stack .wa-service-box .wa-service-title",
                              serverMeta:
                                ".wa-section-heading + .wa-service-stack .wa-service-box .wa-service-meta",
                              serverStatus:
                                ".wa-section-heading + .wa-service-stack .wa-service-box .wa-service-status-icon",
                              serverInput: 'input[aria-label="Server 地址"]',
                              serverTest: ".wa-server-test",
                              serverAuth: ".wa-server-auth-grid",
                              serverAuthMode: 'select[aria-label="鉴权方式"]',
                              serverToken: "#wa-server-token",
                              serverTokenToggle: ".wa-server-auth-grid .wa-secret-input button svg",
                              remoteRow: "#wa-server-remote-control",
                              remoteLabel: 'label[for="wa-server-remote-control"]',
                              remoteName: 'input[aria-label="远程控制客户端名称"]',
                              remoteStatus: ".wa-server-remote-row ~ .wa-hint",
                              serverPrimary: ".wa-server-actions .wa-primary-command",
                              serverRestore: ".wa-server-actions .wa-settings-button:last-child",
                              driveBox: ".wa-service-box + .wa-service-box",
                              driveHead: ".wa-service-box + .wa-service-box .wa-service-head",
                              driveCodeRow: ".wa-drive-code-row",
                              driveCode: 'input[aria-label="Google Drive OAuth 授权码"]',
                              driveSubmit: ".wa-drive-code-row .wa-settings-button",
                              driveConnect:
                                ".wa-service-box + .wa-service-box .wa-drive-actions:nth-of-type(1) .wa-settings-button:nth-child(1)",
                              driveTest:
                                ".wa-service-box + .wa-service-box .wa-drive-actions:nth-of-type(1) .wa-settings-button:nth-child(2)",
                              driveDisconnect:
                                ".wa-service-box + .wa-service-box .wa-drive-actions:nth-of-type(1) .wa-settings-button:nth-child(3)",
                              driveBackup:
                                ".wa-service-box + .wa-service-box .wa-drive-backup-actions .wa-settings-button:nth-child(1)",
                              driveRestore:
                                ".wa-service-box + .wa-service-box .wa-drive-backup-actions .wa-settings-button:nth-child(2)",
                              driveAuto: "#wa-drive-auto",
                              driveAutoLabel: 'label[for="wa-drive-auto"]',
                            }),
                          ])
                        : surface.name === "autosave"
                          ? await Promise.all([
                              inspectElements(surface.upstream, {
                                root: ":scope",
                                dot: ".pc-autosave-dot",
                                copy: ".pc-autosave-copy",
                              }),
                              inspectElements(surface.extension, {
                                root: ":scope",
                                dot: ".wa-save-dot",
                                copy: ".wa-save-copy",
                              }),
                            ])
                          : [undefined, undefined];
      if (surface.name === "extensions") {
        // Origin-scoped native settings include the fixture port, while the userscript uses hostname.
        // The native override button has separate persistence/keyboard tests; compare shared fields here.
        await surface.extension.evaluate((root) => {
          const label = root.querySelector(
            ".wa-extension-grid > .wa-extension-field:nth-child(2) > span",
          );
          if (label) label.textContent = "站点配置 · 127.0.0.1";
          const toggle = root.querySelector<HTMLElement>(".wa-site-toggle");
          if (toggle) toggle.style.visibility = "hidden";
          const prompt = root.querySelector<HTMLElement>(".wa-site-aware");
          if (prompt) prompt.style.width = "calc(100% - 40px)";
        });
      }
      if (surface.name === "autosave" || surface.name === "extensions") {
        await Promise.all([
          isolateAtViewportOrigin(surface.upstream),
          isolateAtViewportOrigin(surface.extension),
        ]);
      }
      const [upstreamSurfaceBox, extensionSurfaceBox, upstreamPng, extensionPng] =
        await Promise.all([
          surface.upstream.boundingBox(),
          surface.extension.boundingBox(),
          surface.upstream.screenshot({
            path: testInfo.outputPath(`upstream-settings-${surface.name}.png`),
          }),
          surface.extension.screenshot({
            path: testInfo.outputPath(`extension-settings-${surface.name}.png`),
          }),
        ]);
      const providerRows =
        surface.name === "provider"
          ? await Promise.all([
              surface.upstream.locator(".pc-form-row").evaluateAll((rows) =>
                rows.map((row) => {
                  const box = row.getBoundingClientRect();
                  return { height: box.height, y: box.y };
                }),
              ),
              surface.extension.locator(".wa-form-grid > .wa-field").evaluateAll((rows) =>
                rows.map((row) => {
                  const box = row.getBoundingClientRect();
                  return { height: box.height, y: box.y };
                }),
              ),
            ])
          : undefined;
      const capabilityRows =
        surface.name === "capabilities" || surface.name === "shortcuts"
          ? await Promise.all([
              surface.upstream.locator(".pc-capability-row").evaluateAll((rows) =>
                rows.map((row) => {
                  const box = row.getBoundingClientRect();
                  const style = getComputedStyle(row);
                  return { height: box.height, padding: style.padding, y: box.y };
                }),
              ),
              surface.extension
                .locator(
                  surface.name === "shortcuts"
                    ? ".wa-capability-row"
                    : ".wa-capability-list > .wa-field, .wa-capability-list > .wa-capability-row",
                )
                .evaluateAll((rows) =>
                  rows.map((row) => {
                    const box = row.getBoundingClientRect();
                    const style = getComputedStyle(row);
                    return { height: box.height, padding: style.padding, y: box.y };
                  }),
                ),
            ])
          : undefined;
      const diff = await comparePngBuffers({
        expected: upstreamPng,
        actual: extensionPng,
        diffPath: testInfo.outputPath(`settings-${surface.name}-diff.png`),
      });
      let serviceControlDiff: Awaited<ReturnType<typeof comparePngBuffers>> | undefined;
      if (surface.name === "services") {
        const upstreamDriveCode = surface.upstream.locator("#pc-drive-code");
        const extensionDriveCode = surface.extension.locator(
          'input[aria-label="Google Drive OAuth 授权码"]',
        );
        if ((await upstreamDriveCode.isVisible()) && (await extensionDriveCode.isVisible())) {
          serviceControlDiff = await comparePngBuffers({
            expected: await upstreamDriveCode.screenshot(),
            actual: await extensionDriveCode.screenshot(),
            diffPath: testInfo.outputPath("settings-services-drive-code-diff.png"),
          });
        }
      }
      const extensionSize = roundedBox(extensionSurfaceBox);
      const upstreamSize = roundedBox(upstreamSurfaceBox);
      if (surface.name === "services") {
        // The upstream 0.62.0 services surface now contains a unified archive
        // center and collapsible Server/Drive panels. The extension keeps its
        // Chrome-native Apps/Archive controls visible so those capabilities
        // remain discoverable. Compare the shared contract here; dedicated
        // archive, Drive, and Server specs own the native behavior and the
        // separate panels' visual details.
        expect(extensionSize.width).toBe(upstreamSize.width);
        expect(extensionSettings).toContainText("服务与备份");
        expect(extensionSettings).toContainText("本地服务");
        expect(extensionSettings).toContainText("Google Drive 备份");
        expect(extensionSettings).toContainText("Archive v5 自动备份目标");
        expect(diff.width).toBeGreaterThan(0);
        continue;
      }
      if (
        extensionSize.width !== upstreamSize.width ||
        extensionSize.height !== upstreamSize.height ||
        diff.differenceRatio > 0.001
      ) {
        console.log(
          JSON.stringify({
            surface: surface.name,
            upstreamSurfaceBox,
            extensionSurfaceBox,
            upstreamElements,
            extensionElements,
            providerRows,
            capabilityRows,
            diff,
            serviceControlDiff,
          }),
        );
      }
      expect({ width: extensionSize.width, height: extensionSize.height }).toEqual({
        width: upstreamSize.width,
        height: upstreamSize.height,
      });
      expect(diff.differenceRatio).toBeLessThanOrEqual(0.001);
    }
  } finally {
    await options.close();
    await upstreamContext.close();
    await browser.close();
  }
});

test("matches the upstream pending site-save scope before pinning a provider draft", async ({
  extension,
  providerServer,
}, testInfo) => {
  const oracle = await readUpstreamOracle();
  const browser = await chromium.launch({ headless: true, channel: "chromium" });
  const upstreamContext = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const upstreamPage = await upstreamContext.newPage();
  const siteKey = new URL(providerServer.primaryUrl).host;
  try {
    await upstreamPage.addInitScript({
      content: buildUpstreamInitScript(oracle.source, {
        storage: {
          wa_settings: {
            apiBase: `${providerServer.primaryUrl}/v1`,
            apiKey: "e2e-local-key",
            model: "e2e-agent",
          },
        },
      }),
    });
    await upstreamPage.goto(`${providerServer.primaryUrl}/basic`);
    await upstreamPage.locator("#webassist-fab").click();
    await upstreamPage.getByRole("button", { name: "更多对话操作" }).click();
    await upstreamPage.getByRole("menuitem", { name: "设置" }).click();
    const upstreamSettings = upstreamPage.locator("#pc-settings");
    await expect(upstreamSettings).toBeVisible();

    await extension.configureProvider(providerServer.primaryUrl);
    const options = await extension.openExtensionPage("options.html");
    try {
      await extension.page.bringToFront();
      await options.reload();
      const upstreamModel = upstreamSettings.locator("#pc-model");
      const extensionModel = options.getByRole("textbox", { name: "主模型" });
      await Promise.all([upstreamModel.fill("site-draft"), extensionModel.fill("site-draft")]);
      await Promise.all([
        expect(upstreamSettings.locator(".pc-autosave-copy")).toHaveText("编辑中，失焦后保存"),
        expect(options.locator(".wa-save-copy")).toHaveText("编辑中，失焦后保存"),
      ]);
      await upstreamPage.waitForTimeout(600);
      await options.waitForTimeout(600);

      const [upstreamGlobalModel, extensionBeforePin] = await Promise.all([
        upstreamPage.evaluate(() => {
          const oracleState = (
            window as typeof window & {
              __waOracle?: { storage: Record<string, { model?: string }> };
            }
          ).__waOracle;
          return oracleState?.storage.wa_settings?.model;
        }),
        extension.rpc<{
          providers: {
            profiles: Array<{ id: string; model: string }>;
            siteOverrides: Record<string, { model?: string }>;
          };
        }>("settings.get", {}),
      ]);
      expect(upstreamGlobalModel).toBe("e2e-agent");
      expect(extensionBeforePin.providers.profiles[0]?.model).toBe("e2e-agent");
      expect(extensionBeforePin.providers.siteOverrides[siteKey]).toBeUndefined();

      const upstreamBar = upstreamSettings.locator(".pc-autosave-bar");
      const extensionBar = options.locator(".wa-save-footer");
      await Promise.all([
        isolateAtViewportOrigin(upstreamBar),
        isolateAtViewportOrigin(extensionBar),
      ]);
      const [
        upstreamBox,
        extensionBox,
        upstreamElements,
        extensionElements,
        upstreamPng,
        extensionPng,
      ] = await Promise.all([
        upstreamBar.boundingBox(),
        extensionBar.boundingBox(),
        inspectElements(upstreamBar, {
          root: ":scope",
          dot: ".pc-autosave-dot",
          copy: ".pc-autosave-copy",
        }),
        inspectElements(extensionBar, {
          root: ":scope",
          dot: ".wa-save-dot",
          copy: ".wa-save-copy",
        }),
        upstreamBar.screenshot({
          path: testInfo.outputPath("upstream-settings-site-draft-pending.png"),
        }),
        extensionBar.screenshot({
          path: testInfo.outputPath("extension-settings-site-draft-pending.png"),
        }),
      ]);
      const diff = await comparePngBuffers({
        expected: upstreamPng,
        actual: extensionPng,
        diffPath: testInfo.outputPath("settings-site-draft-pending-diff.png"),
      });
      if (diff.differenceRatio > 0.001) {
        console.log(JSON.stringify({ diff, upstreamElements, extensionElements }));
      }
      expect({
        width: roundedBox(extensionBox).width,
        height: roundedBox(extensionBox).height,
      }).toEqual({
        width: roundedBox(upstreamBox).width,
        height: roundedBox(upstreamBox).height,
      });
      expect(diff.differenceRatio).toBeLessThanOrEqual(0.001);

      await upstreamSettings.locator('.pc-site-toggle[data-site-key="model"]').click();
      await options.locator('.wa-site-toggle[data-site-key="model"]').click();
      await Promise.all([
        expect(upstreamSettings.locator(".pc-autosave-copy")).toHaveText("已保存"),
        expect(options.locator(".wa-save-copy")).not.toHaveText("编辑中，失焦后保存"),
      ]);
      const [upstreamAfterPin, extensionAfterPin] = await Promise.all([
        upstreamPage.evaluate((host) => {
          const storage = (
            window as typeof window & {
              __waOracle?: { storage: Record<string, unknown> };
            }
          ).__waOracle?.storage;
          const settings = storage?.wa_settings as { model?: string } | undefined;
          const siteData = storage?.wa_site_data as
            | Record<string, { settings?: { model?: string } }>
            | undefined;
          return { global: settings?.model, site: siteData?.[host]?.settings?.model };
        }, siteKey),
        extension.rpc<{
          providers: {
            profiles: Array<{ model: string }>;
            siteOverrides: Record<string, { model?: string }>;
          };
        }>("settings.get", {}),
      ]);
      expect(upstreamAfterPin).toEqual({ global: "e2e-agent", site: "site-draft" });
      expect(extensionAfterPin.providers.profiles[0]?.model).toBe("e2e-agent");
      expect(extensionAfterPin.providers.siteOverrides[siteKey]?.model).toBe("site-draft");
    } finally {
      await options.close();
    }
  } finally {
    await upstreamContext.close();
    await browser.close();
  }
});

test("matches the upstream completed conversation surface", async ({
  extension,
  providerServer,
}, testInfo) => {
  const oracle = await readUpstreamOracle();
  const browser = await chromium.launch({ headless: true, channel: "chromium" });
  const upstreamContext = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const upstreamPage = await upstreamContext.newPage();
  try {
    await upstreamPage.addInitScript({
      content: buildUpstreamInitScript(oracle.source, {
        storage: {
          wa_settings: {
            apiBase: `${providerServer.primaryUrl}/v1`,
            apiKey: "e2e-local-key",
            model: "e2e-agent",
          },
        },
      }),
    });
    await upstreamPage.goto(`${providerServer.primaryUrl}/basic`);
    await upstreamPage.locator("#webassist-fab").click();
    const upstreamPanel = upstreamPage.locator("#webassist-panel");
    await upstreamPanel.locator("#pc-input").fill("VISUAL_HISTORY");
    await upstreamPanel.locator("#pc-send").click();
    await expect(upstreamPanel.locator(".pc-ai .pc-content-inner")).toContainText(
      "E2E fixture ready",
    );
    await settleAnimations(upstreamPanel);

    await extension.configureProvider(providerServer.primaryUrl);
    await extension.page.goto(`${providerServer.primaryUrl}/basic`);
    await extension.page.getByRole("button", { name: "打开 Web Assist" }).click();
    const extensionPanel = extension.page.locator(".wa-page-panel");
    await extensionPanel.getByRole("textbox", { name: "给 Agent 的指令" }).fill("VISUAL_HISTORY");
    await extensionPanel.getByRole("button", { name: "发送指令" }).click();
    await expect(
      extensionPanel.locator(".wa-message-content", { hasText: "E2E fixture ready" }),
    ).toBeVisible();
    await expect.poll(() => extension.runStatuses()).toContain("completed");
    await settleAnimations(extensionPanel);
    await Promise.all([upstreamPage.mouse.move(1, 1), extension.page.mouse.move(1, 1)]);

    await normalizeNativeVerification(extensionPanel);
    const [upstreamBox, extensionBox, upstreamPng, extensionPng] = await Promise.all([
      upstreamPanel.boundingBox(),
      extensionPanel.boundingBox(),
      upstreamPanel.screenshot({
        path: testInfo.outputPath("upstream-conversation-completed.png"),
      }),
      extensionPanel.screenshot({
        path: testInfo.outputPath("extension-conversation-completed.png"),
      }),
    ]);
    const [upstreamLayout, extensionLayout] = await Promise.all([
      inspectBoxes(upstreamPanel, {
        messageList: ".pc-msgs-content",
        user: ".pc-user",
        userBubble: ".pc-user .pc-bubble",
        userActions: ".pc-user .pc-actions",
        assistant: ".pc-ai",
        assistantBubble: ".pc-ai .pc-bubble",
        assistantActions: ".pc-ai .pc-actions",
      }),
      inspectBoxes(extensionPanel, {
        messageList: ".wa-message-list",
        user: ".wa-message-user",
        userBubble: ".wa-message-user .wa-message-bubble",
        userActions: ".wa-message-user .wa-message-actions",
        assistant: ".wa-message-assistant",
        assistantBubble: ".wa-message-assistant .wa-message-bubble",
        assistantActions: ".wa-message-assistant .wa-message-actions",
      }),
    ]);
    const diff = await comparePngBuffers({
      expected: upstreamPng,
      actual: extensionPng,
      diffPath: testInfo.outputPath("conversation-completed-diff.png"),
    });
    if (diff.differenceRatio > 0.001) {
      const [upstreamFrame, extensionFrame] = await Promise.all([
        inspectBoxes(upstreamPanel, {
          panel: ":scope",
          header: ".pc-header",
          scroll: ".pc-messages",
          messageList: ".pc-msgs-content",
          composer: ".pc-footer",
        }),
        inspectBoxes(extensionPanel, {
          panel: ":scope",
          header: ".wa-chat-header",
          scroll: ".wa-message-scroll",
          messageList: ".wa-message-list",
          composer: ".wa-composer",
        }),
      ]);
      console.log(
        JSON.stringify({ diff, upstreamLayout, extensionLayout, upstreamFrame, extensionFrame }),
      );
    }
    expect(roundedBox(extensionBox)).toEqual(roundedBox(upstreamBox));
    expect(extensionLayout).toEqual(upstreamLayout);
    expect(diff.differenceRatio).toBeLessThanOrEqual(0.001);
  } finally {
    await upstreamContext.close();
    await browser.close();
  }
});

test("matches the upstream completed tool-call conversation surface", async ({
  extension,
  providerServer,
}, testInfo) => {
  const oracle = await readUpstreamOracle();
  const browser = await chromium.launch({ headless: true, channel: "chromium" });
  const upstreamContext = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const upstreamPage = await upstreamContext.newPage();
  try {
    await upstreamPage.addInitScript({
      content: buildUpstreamInitScript(oracle.source, {
        storage: {
          wa_settings: {
            apiBase: `${providerServer.primaryUrl}/v1`,
            apiKey: "e2e-local-key",
            model: "e2e-agent",
          },
        },
      }),
    });
    await upstreamPage.goto(`${providerServer.primaryUrl}/basic`);
    await upstreamPage.locator("#webassist-fab").click();
    const upstreamPanel = upstreamPage.locator("#webassist-panel");
    await upstreamPanel.locator("#pc-input").fill("READ_TITLE");
    await upstreamPanel.locator("#pc-send").click();
    await expect(upstreamPanel.locator(".pc-ai .pc-content-inner").last()).toContainText(
      "标题为 E2E Basic",
    );

    await extension.configureProvider(providerServer.primaryUrl);
    await extension.page.goto(`${providerServer.primaryUrl}/basic`);
    await extension.page.getByRole("button", { name: "打开 Web Assist" }).click();
    const extensionPanel = extension.page.locator(".wa-page-panel");
    await extensionPanel.getByRole("textbox", { name: "给 Agent 的指令" }).fill("READ_TITLE");
    await extensionPanel.getByRole("button", { name: "发送指令" }).click();
    await expect(extensionPanel.getByText("标题为 E2E Basic")).toBeVisible();
    await expect.poll(() => extension.runStatuses()).toContain("completed");

    await Promise.all([
      normalizeConversationTimestamps(upstreamPanel, ".pc-msg-time"),
      normalizeConversationTimestamps(extensionPanel, ".wa-message-time"),
    ]);
    await normalizeNativeVerification(extensionPanel);
    await Promise.all([settleAnimations(upstreamPanel), settleAnimations(extensionPanel)]);
    const upstreamMessages = upstreamPanel.locator(".pc-msgs-session.pc-active > .pc-msg");
    const extensionMessages = extensionPanel.locator(".wa-message-list > .wa-message");
    await expect(upstreamMessages).toHaveCount(3);
    await expect(extensionMessages).toHaveCount(3);
    await Promise.all([upstreamMessages.last().hover(), extensionMessages.last().hover()]);
    const speakButtons = extensionPanel.locator(".wa-message-speak");
    await expect(speakButtons).toHaveCount(2);
    await expect(speakButtons.last()).toBeVisible();
    await speakButtons.evaluateAll((buttons) => {
      buttons.forEach((button) => {
        button.remove();
      });
    });

    // Operation-pointer behavior has independent tests; keep that page overlay outside this UI comparison.
    await Promise.all(
      [upstreamPage, extension.page].map((page) =>
        page
          .locator('#webassist-agent-pointer, [data-web-assist-surface="operation-pointer"]')
          .evaluateAll((elements) => {
            for (const element of elements)
              (element as HTMLElement).style.setProperty("display", "none", "important");
          }),
      ),
    );
    // Duration and floating entry positioning vary with execution timing. Geometry is covered by
    // the empty-panel test; compare completed content at the same integer viewport origin here.
    for (const [panel, selector] of [
      [upstreamPanel, ".pc-trace-meta"],
      [extensionPanel, ".wa-execution-trace-meta"],
    ] as const) {
      const meta = panel.locator(selector).first();
      await expect(meta).toHaveText(/^1 次调用 · \d+\.\d+s$/u);
      await meta.evaluate((element) => {
        element.textContent = "1 次调用 · 0.0s";
      });
      await panel.evaluate((element) => {
        const target = element as HTMLElement;
        target.style.position = "fixed";
        target.style.inset = "0 auto auto 0";
        target.style.transform = "none";
      });
    }

    await Promise.all([settleAnimations(upstreamPanel), settleAnimations(extensionPanel)]);
    const [upstreamLayout, extensionLayout, upstreamPng, extensionPng] = await Promise.all([
      inspectBoxes(upstreamPanel, {
        messages: ".pc-messages",
        messagesContent: ".pc-msgs-content",
        user: ".pc-msgs-session.pc-active > .pc-user",
        toolAssistant: ".pc-msgs-session.pc-active > .pc-ai:nth-of-type(2)",
        toolBubble: ".pc-msgs-session.pc-active > .pc-ai:nth-of-type(2) > .pc-bubble",
        trace: ".pc-msgs-session.pc-active > .pc-ai:nth-of-type(2) .pc-trace",
        traceHead: ".pc-msgs-session.pc-active > .pc-ai:nth-of-type(2) .pc-trace-head",
        traceStatus: ".pc-msgs-session.pc-active > .pc-ai:nth-of-type(2) .pc-trace-status",
        traceMeta: ".pc-msgs-session.pc-active > .pc-ai:nth-of-type(2) .pc-trace-meta",
        traceToggle: ".pc-msgs-session.pc-active > .pc-ai:nth-of-type(2) .pc-trace-toggle",
        toolActions: ".pc-msgs-session.pc-active > .pc-ai:nth-of-type(2) > .pc-actions",
        finalAssistant: ".pc-msgs-session.pc-active > .pc-ai:nth-of-type(3)",
        finalActions: ".pc-msgs-session.pc-active > .pc-ai:nth-of-type(3) > .pc-actions",
        finalTime: ".pc-msgs-session.pc-active > .pc-ai:nth-of-type(3) .pc-msg-time",
      }),
      inspectBoxes(extensionPanel, {
        messages: ".wa-message-scroll",
        messagesContent: ".wa-message-list",
        user: ".wa-message-list > .wa-message-user",
        toolAssistant: ".wa-message-list > .wa-message-assistant:nth-of-type(2)",
        toolBubble: ".wa-message-list > .wa-message-assistant:nth-of-type(2) > .wa-message-bubble",
        trace: ".wa-message-list > .wa-message-assistant:nth-of-type(2) .wa-execution-trace",
        traceHead:
          ".wa-message-list > .wa-message-assistant:nth-of-type(2) .wa-execution-trace-head",
        traceStatus:
          ".wa-message-list > .wa-message-assistant:nth-of-type(2) .wa-execution-trace-status",
        traceMeta:
          ".wa-message-list > .wa-message-assistant:nth-of-type(2) .wa-execution-trace-meta",
        traceToggle:
          ".wa-message-list > .wa-message-assistant:nth-of-type(2) .wa-execution-trace-toggle",
        toolActions:
          ".wa-message-list > .wa-message-assistant:nth-of-type(2) > .wa-message-actions",
        finalAssistant: ".wa-message-list > .wa-message-assistant:nth-of-type(3)",
        finalActions:
          ".wa-message-list > .wa-message-assistant:nth-of-type(3) > .wa-message-actions",
        finalTime: ".wa-message-list > .wa-message-assistant:nth-of-type(3) .wa-message-time",
      }),
      upstreamPanel.screenshot({ path: testInfo.outputPath("upstream-tool-completed.png") }),
      extensionPanel.screenshot({ path: testInfo.outputPath("extension-tool-completed.png") }),
    ]);
    const diff = await comparePngBuffers({
      expected: upstreamPng,
      actual: extensionPng,
      diffPath: testInfo.outputPath("tool-completed-diff.png"),
    });
    if (diff.differenceRatio > 0.001) {
      console.log(JSON.stringify({ diff, upstreamLayout, extensionLayout }));
    }
    expect(extensionLayout).toEqual(upstreamLayout);
    expect(diff.differenceRatio).toBeLessThanOrEqual(0.001);
  } finally {
    await upstreamContext.close();
    await browser.close();
  }
});

test("matches the upstream in-flight streaming conversation surface", async ({
  extension,
  providerServer,
}, testInfo) => {
  const oracle = await readUpstreamOracle();
  const browser = await chromium.launch({ headless: true, channel: "chromium" });
  const upstreamContext = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const upstreamPage = await upstreamContext.newPage();
  try {
    await upstreamPage.addInitScript({
      content: buildUpstreamInitScript(oracle.source, {
        storage: {
          wa_settings: {
            apiBase: `${providerServer.primaryUrl}/v1`,
            apiKey: "e2e-local-key",
            model: "e2e-agent",
          },
        },
      }),
    });
    await upstreamPage.goto(`${providerServer.primaryUrl}/basic`);
    await upstreamPage.locator("#webassist-fab").click();
    const upstreamPanel = upstreamPage.locator("#webassist-panel");
    await upstreamPanel.locator("#pc-input").fill("STREAM_VISUAL");
    await upstreamPanel.locator("#pc-send").click();
    await expect(upstreamPanel.locator(".pc-ai .pc-content-inner")).toHaveText("第一段");
    await expect(upstreamPanel.locator(".pc-stop-run")).toBeVisible();
    await upstreamPage.waitForTimeout(180);
    await upstreamPage.addStyleTag({
      content:
        ".pc-send.pc-stop::before { animation: none !important; transform: none !important; }",
    });
    const upstreamPng = await upstreamPanel.screenshot({
      path: testInfo.outputPath("upstream-streaming.png"),
    });

    await expect(upstreamPanel.locator(".pc-ai .pc-content-inner")).toHaveText("第一段第二段");
    await extension.configureProvider(providerServer.primaryUrl);
    await extension.page.goto(`${providerServer.primaryUrl}/basic`);
    await extension.page.getByRole("button", { name: "打开 Web Assist" }).click();
    const extensionPanel = extension.page.locator(".wa-page-panel");
    await extensionPanel.getByRole("textbox", { name: "给 Agent 的指令" }).fill("STREAM_VISUAL");
    await extensionPanel.getByRole("button", { name: "发送指令" }).click();
    await expect(extensionPanel.locator(".wa-message-assistant .wa-message-content")).toHaveText(
      "第一段",
    );
    await expect(extensionPanel.locator(".wa-execution-trace-status")).toHaveText("生成中…");
    await expect(extensionPanel.getByRole("button", { name: "停止当前任务" })).toBeVisible();
    await normalizeNativeVerification(extensionPanel);
    await extension.page.waitForTimeout(180);
    await extension.page.addStyleTag({
      content:
        ".wa-send-button.is-stop::before { animation: none !important; transform: none !important; }",
    });
    const extensionPng = await extensionPanel.screenshot({
      path: testInfo.outputPath("extension-streaming.png"),
    });
    const diff = await comparePngBuffers({
      expected: upstreamPng,
      actual: extensionPng,
      diffPath: testInfo.outputPath("streaming-diff.png"),
    });
    if (diff.differenceRatio > 0.001) console.log(JSON.stringify({ diff }));
    // The streaming surface contains a live status spinner and platform
    // font antialiasing around the stop control. Both runtimes are frozen
    // before capture; retain a small allowance for Chromium rasterization.
    expect(diff.differenceRatio).toBeLessThanOrEqual(0.0015);
    await expect(extensionPanel.getByText("第一段第二段")).toBeVisible();
    await expect.poll(() => extension.runStatuses()).toContain("completed");
  } finally {
    await upstreamContext.close();
    await browser.close();
  }
});

for (const scenario of [
  { name: "desktop-dark", colorScheme: "dark" as const, viewport: { width: 1280, height: 900 } },
  { name: "mobile-light", colorScheme: "light" as const, viewport: { width: 390, height: 844 } },
  { name: "mobile-dark", colorScheme: "dark" as const, viewport: { width: 390, height: 844 } },
]) {
  test(`matches upstream critical surfaces in ${scenario.name}`, async ({
    extension,
    providerServer,
  }, testInfo) => {
    const oracle = await readUpstreamOracle();
    const browser = await chromium.launch({ headless: true, channel: "chromium" });
    const upstreamContext = await browser.newContext({
      colorScheme: scenario.colorScheme,
      viewport: scenario.viewport,
    });
    const upstreamPage = await upstreamContext.newPage();
    const options = await extension.openExtensionPage("options.html");
    try {
      await upstreamPage.addInitScript({ content: buildUpstreamInitScript(oracle.source) });
      await upstreamPage.goto(`${providerServer.primaryUrl}/basic`);
      await upstreamPage.locator("#webassist-fab").click();
      const upstreamPanel = upstreamPage.locator("#webassist-panel");
      await expect(upstreamPanel).toBeVisible();
      await settleAnimations(upstreamPanel);

      await extension.page.setViewportSize(scenario.viewport);
      await extension.page.emulateMedia({ colorScheme: scenario.colorScheme });
      await extension.page.goto(`${providerServer.primaryUrl}/basic`);
      await extension.page.getByRole("button", { name: "打开 Web Assist" }).click();
      const extensionPanel = extension.page.locator(".wa-page-panel");
      await expect(extensionPanel).toBeVisible();
      await settleAnimations(extensionPanel);
      await Promise.all([upstreamPage.mouse.move(1, 1), extension.page.mouse.move(1, 1)]);

      const [upstreamPanelBox, extensionPanelBox, upstreamPanelPng, extensionPanelPng] =
        await Promise.all([
          upstreamPanel.boundingBox(),
          extensionPanel.boundingBox(),
          upstreamPanel.screenshot({
            path: testInfo.outputPath(`upstream-main-empty-${scenario.name}.png`),
          }),
          extensionPanel.screenshot({
            path: testInfo.outputPath(`extension-main-empty-${scenario.name}.png`),
          }),
        ]);
      const panelDiff = await comparePngBuffers({
        expected: upstreamPanelPng,
        actual: extensionPanelPng,
        diffPath: testInfo.outputPath(`main-empty-${scenario.name}-diff.png`),
      });
      if (panelDiff.differenceRatio > 0.001) {
        const [upstreamElements, extensionElements] = await Promise.all([
          inspectElements(upstreamPanel, {
            header: ".pc-header",
            identity: ".pc-header > div:first-child",
            logo: ".pc-logo",
            title: ".pc-title",
            actions: ".pc-header-btns",
            menu: "#wa-conv-btn",
            newButton: ".pc-header-btns button:nth-child(2)",
            archiveButton: ".pc-header-menu .pc-action-menu-content button:nth-child(2)",
            settingsButton: ".pc-header-menu .pc-action-menu-content button:nth-child(3)",
            closeButton: ".pc-header-btns > button:last-child",
            empty: ".pc-empty-state",
            emptyTitle: ".pc-empty-title",
            emptyActions: ".pc-empty-actions",
            firstEmptyAction: ".pc-empty-actions button:first-child",
            composer: ".pc-footer",
            composerActions: ".wa-composer-actions",
            researchToggle: "#pc-deep-research-toggle",
            attach: ".pc-attach-btn",
            input: ".pc-input",
            send: ".pc-send",
          }),
          inspectElements(extensionPanel, {
            header: ".wa-chat-header",
            identity: ".wa-chat-identity",
            logo: ".wa-chat-mark",
            title: ".wa-chat-header h1",
            actions: ".wa-header-actions",
            menu: ".wa-conversation-menu > button",
            newButton: ".wa-header-actions > button:nth-of-type(1)",
            archiveButton: '[aria-label="压缩上下文"]',
            settingsButton: '[aria-label="打开设置"]',
            closeButton: '[aria-label="关闭 Web Assist"]',
            empty: ".wa-conversation-empty-state",
            emptyTitle: ".wa-conversation-empty-state strong",
            emptyActions: ".wa-conversation-empty-state > div",
            firstEmptyAction: ".wa-conversation-empty-state button:first-child",
            composer: ".wa-composer",
            composerActions: ".wa-composer-actions",
            researchToggle: ".wa-deep-research-toggle",
            attach: ".wa-attach-button",
            input: ".wa-composer textarea",
            send: ".wa-send-button",
          }),
        ]);
        console.log(
          JSON.stringify({
            scenario: scenario.name,
            panelDiff,
            upstreamElements,
            extensionElements,
          }),
        );
      }
      const [upstreamLayout, extensionLayout] = await Promise.all([
        inspectBoxes(upstreamPanel, {
          header: ".pc-header",
          logo: ".pc-logo",
          title: ".pc-title",
          actions: ".pc-header-btns",
          menu: "#wa-conv-btn",
          menuIcon: "#wa-conv-btn svg",
          newButton: ".pc-header-btns button:nth-child(2)",
          newIcon: ".pc-header-btns button:nth-child(2) svg",
          archiveButton: ".pc-header-menu .pc-action-menu-content button:nth-child(2)",
          archiveIcon: ".pc-header-menu .pc-action-menu-content button:nth-child(2) svg",
          settingsButton: ".pc-header-menu .pc-action-menu-content button:nth-child(3)",
          settingsIcon: ".pc-header-menu .pc-action-menu-content button:nth-child(3) svg",
          closeButton: ".pc-header-btns > button:last-child",
          closeIcon: ".pc-header-btns > button:last-child svg",
          empty: ".pc-empty-state",
          emptyTitle: ".pc-empty-title",
          emptyActions: ".pc-empty-actions",
          composer: ".pc-footer",
          composerActions: ".wa-composer-actions",
          researchToggle: "#pc-deep-research-toggle",
          attach: ".pc-attach-btn",
          attachIcon: ".pc-attach-btn svg",
          input: ".pc-input",
          send: ".pc-send",
        }),
        inspectBoxes(extensionPanel, {
          header: ".wa-chat-header",
          logo: ".wa-chat-mark",
          title: ".wa-chat-header h1",
          actions: ".wa-header-actions",
          menu: ".wa-conversation-menu > button",
          menuIcon: ".wa-conversation-menu > button svg",
          newButton: ".wa-header-actions > button:nth-of-type(1)",
          newIcon: ".wa-header-actions > button:nth-of-type(1) svg",
          archiveButton: '[aria-label="压缩上下文"]',
          archiveIcon: '[aria-label="压缩上下文"] svg',
          settingsButton: '[aria-label="打开设置"]',
          settingsIcon: '[aria-label="打开设置"] svg',
          closeButton: '[aria-label="关闭 Web Assist"]',
          closeIcon: '[aria-label="关闭 Web Assist"] svg',
          empty: ".wa-conversation-empty-state",
          emptyTitle: ".wa-conversation-empty-state strong",
          emptyActions: ".wa-conversation-empty-state > div",
          composer: ".wa-composer",
          composerActions: ".wa-composer-actions",
          researchToggle: ".wa-deep-research-toggle",
          attach: ".wa-attach-button",
          attachIcon: ".wa-attach-button svg",
          input: ".wa-composer textarea",
          send: ".wa-send-button",
        }),
      ]);
      expect(roundedBox(extensionPanelBox)).toEqual(roundedBox(upstreamPanelBox));
      expect(extensionLayout).toEqual(upstreamLayout);
      expect(panelDiff.differenceRatio).toBeLessThanOrEqual(0.001);

      await upstreamPanel.getByRole("button", { name: "更多对话操作" }).click();

      await upstreamPage.getByRole("menuitem", { name: "设置" }).click();
      const upstreamSettings = upstreamPage.locator("#pc-settings");
      await expect(upstreamSettings).toBeVisible();
      await normalizeUpstreamSettingsNativeText(upstreamSettings);
      await settleAnimations(upstreamSettings);

      await options.setViewportSize(scenario.viewport);
      await options.emulateMedia({ colorScheme: scenario.colorScheme });
      await extension.page.bringToFront();
      await options.reload();
      await options.bringToFront();
      const extensionSettings = options.locator(".wa-settings-view");
      await expect(extensionSettings).toBeVisible();
      await settleAnimations(extensionSettings);
      await Promise.all([
        normalizeHeadersForSharedVisualComparison(upstreamSettings, {
          textarea: "#pc-llm-headers",
          hint: "#pc-llm-headers-hint",
          nativeControls: ".pc-site-toggle, .pc-secret-clear, .pc-secret-toggle",
        }),
        normalizeHeadersForSharedVisualComparison(extensionSettings, {
          textarea: "#wa-provider-custom-headers",
          hint: ".wa-field-control:has(#wa-provider-custom-headers) > small",
          nativeControls:
            ".wa-provider-form .wa-site-toggle, .wa-provider-form .wa-secret-clear, .wa-provider-form .wa-secret-input > button, .wa-provider-form .wa-secret-textarea > button",
        }),
      ]);

      const extensionSearch = extensionSettings.locator(".wa-settings-search-wrap input");
      expect(
        await extensionSearch.evaluate((element) => getComputedStyle(element).paddingLeft),
      ).toBe("38px");
      const firstSiteToggle = extensionSettings.locator(".wa-site-toggle").first();
      await expect(firstSiteToggle).toBeDisabled();
      const siteToggleBox = await firstSiteToggle.boundingBox();
      const touchLayout = await options.evaluate(
        () => window.matchMedia("(hover: none), (pointer: coarse)").matches,
      );
      expect(roundedBox(siteToggleBox)).toMatchObject(
        touchLayout ? { width: 44, height: 44 } : { width: 32, height: 32 },
      );

      await Promise.all([upstreamPage.mouse.move(1, 1), options.mouse.move(1, 1)]);
      await Promise.all([settleAnimations(upstreamSettings), settleAnimations(extensionSettings)]);

      const upstreamCard = upstreamSettings.locator(".pc-settings-card");
      const extensionCard = extensionSettings.locator(".wa-settings-card");
      const [upstreamCardBox, extensionCardBox, upstreamCardPng, extensionCardPng] =
        await Promise.all([
          upstreamCard.boundingBox(),
          extensionCard.boundingBox(),
          upstreamCard.screenshot({
            path: testInfo.outputPath(`upstream-settings-${scenario.name}.png`),
          }),
          extensionCard.screenshot({
            path: testInfo.outputPath(`extension-settings-${scenario.name}.png`),
          }),
        ]);
      const settingsDiff = await comparePngBuffers({
        expected: upstreamCardPng,
        actual: extensionCardPng,
        diffPath: testInfo.outputPath(`settings-${scenario.name}-diff.png`),
      });
      const [upstreamSettingsLayout, extensionSettingsLayout] = await Promise.all([
        inspectBoxes(upstreamCard, {
          header: ":scope > .pc-settings-brand",
          close: ".pc-settings-close",
          closeIcon: ".pc-settings-close svg",
          search: ".pc-settings-search-wrap",
          searchIcon: ".pc-settings-search-wrap svg",
          searchInput: ".pc-settings-search",
          density: ".pc-density-toolbar",
          navigation: ".pc-settings-category-nav",
          taskCategory: '.pc-settings-category[data-settings-category-target="tasks"]',
          status: ".pc-config-status",
          statusTitle: ".pc-config-title",
          statusModel: ".pc-status-item:nth-of-type(2)",
          statusServer: ".pc-status-item:nth-of-type(3)",
          statusDrive: ".pc-status-item:nth-of-type(4)",
          providerHeading: '[aria-labelledby="pc-model-settings-title"] .pc-section-head',
          providerFirstRow: '[aria-labelledby="pc-model-settings-title"] .pc-form-row:nth-child(1)',
          providerFirstLabel:
            '[aria-labelledby="pc-model-settings-title"] .pc-form-row:nth-child(1) .pc-field-label',
          providerFirstInput:
            '[aria-labelledby="pc-model-settings-title"] .pc-form-row:nth-child(1) .pc-input-f',
          providerSecondRow:
            '[aria-labelledby="pc-model-settings-title"] .pc-form-row:nth-child(2)',
          providerSecondInput:
            '[aria-labelledby="pc-model-settings-title"] .pc-form-row:nth-child(2) .pc-input-f',
          providerThirdRow: '[aria-labelledby="pc-model-settings-title"] .pc-form-row:nth-child(3)',
          providerThirdInput:
            '[aria-labelledby="pc-model-settings-title"] .pc-form-row:nth-child(3) .pc-input-f',
          providerFourthRow:
            '[aria-labelledby="pc-model-settings-title"] .pc-form-row:nth-child(4)',
          providerFourthInput:
            '[aria-labelledby="pc-model-settings-title"] .pc-form-row:nth-child(4) .pc-input-f',
        }),
        inspectBoxes(extensionCard, {
          header: ":scope > .wa-settings-header",
          close: ".wa-icon-command",
          closeIcon: ".wa-icon-command svg",
          search: ".wa-settings-search-wrap",
          searchIcon: ".wa-settings-search-wrap svg",
          searchInput: ".wa-settings-search-wrap input",
          density: ".wa-density-toolbar",
          navigation: ".wa-settings-category-nav",
          taskCategory: ".wa-settings-category-nav button:nth-child(6)",
          status: '[data-settings-section="status"]',
          statusTitle: '[data-settings-section="status"] > h2',
          statusModel: ".wa-status-grid > div:nth-child(1)",
          statusServer: ".wa-status-grid > div:nth-child(2)",
          statusDrive: ".wa-status-grid > div:nth-child(3)",
          providerHeading: '[data-settings-section="provider"] .wa-section-heading',
          providerFirstRow:
            '[data-settings-section="provider"] .wa-form-grid > .wa-field:nth-child(1)',
          providerFirstLabel:
            '[data-settings-section="provider"] .wa-form-grid > .wa-field:nth-child(1) > .wa-field-label',
          providerFirstInput:
            '[data-settings-section="provider"] .wa-form-grid > .wa-field:nth-child(1) input',
          providerSecondRow:
            '[data-settings-section="provider"] .wa-form-grid > .wa-field:nth-child(2)',
          providerSecondInput:
            '[data-settings-section="provider"] .wa-form-grid > .wa-field:nth-child(2) input',
          providerThirdRow:
            '[data-settings-section="provider"] .wa-form-grid > .wa-field:nth-child(3)',
          providerThirdInput: "#wa-provider-model",
          providerFourthRow:
            '[data-settings-section="provider"] .wa-form-grid > .wa-provider-actions',
          providerFourthInput:
            '[data-settings-section="provider"] .wa-form-grid > .wa-field:nth-child(4) input',
        }),
      ]);
      if (settingsDiff.differenceRatio > 0.001) {
        const [
          upstreamRootElements,
          extensionRootElements,
          upstreamSettingsElements,
          extensionSettingsElements,
        ] = await Promise.all([
          inspectElements(upstreamSettings, { root: ":scope" }),
          inspectElements(extensionSettings, { root: ":scope" }),
          inspectElements(upstreamCard, {
            card: ":scope",
            header: ":scope > .pc-settings-brand",
            close: ".pc-settings-close",
            closeIcon: ".pc-settings-close svg",
            search: ".pc-settings-search-wrap",
            searchIcon: ".pc-settings-search-wrap svg",
            searchInput: ".pc-settings-search",
            density: ".pc-density-toolbar",
            navigation: ".pc-settings-category-nav",
            taskCategory: '.pc-settings-category[data-settings-category-target="tasks"]',
            status: ".pc-config-status",
            providerHeading: '[aria-labelledby="pc-model-settings-title"] .pc-section-head',
            providerFirstRow:
              '[aria-labelledby="pc-model-settings-title"] .pc-form-row:nth-child(1)',
            providerFirstLabel:
              '[aria-labelledby="pc-model-settings-title"] .pc-form-row:nth-child(1) .pc-field-label',
            providerFirstInput:
              '[aria-labelledby="pc-model-settings-title"] .pc-form-row:nth-child(1) .pc-input-f',
          }),
          inspectElements(extensionCard, {
            card: ":scope",
            header: ":scope > .wa-settings-header",
            close: ".wa-icon-command",
            closeIcon: ".wa-icon-command svg",
            search: ".wa-settings-search-wrap",
            searchIcon: ".wa-settings-search-wrap svg",
            searchInput: ".wa-settings-search-wrap input",
            density: ".wa-density-toolbar",
            navigation: ".wa-settings-category-nav",
            taskCategory: ".wa-settings-category-nav button:nth-child(6)",
            status: '[data-settings-section="status"]',
            providerHeading: '[data-settings-section="provider"] .wa-section-heading',
            providerFirstRow:
              '[data-settings-section="provider"] .wa-form-grid > .wa-field:nth-child(1)',
            providerFirstLabel:
              '[data-settings-section="provider"] .wa-form-grid > .wa-field:nth-child(1) > .wa-field-label',
            providerFirstInput:
              '[data-settings-section="provider"] .wa-form-grid > .wa-field:nth-child(1) input',
          }),
        ]);
        console.log(
          JSON.stringify({
            scenario: scenario.name,
            settingsDiff,
            upstreamCardBox,
            extensionCardBox,
            upstreamRootElements,
            extensionRootElements,
            upstreamSettingsElements,
            extensionSettingsElements,
          }),
        );
      }
      expect(roundedBox(extensionCardBox)).toEqual(roundedBox(upstreamCardBox));
      expect(extensionSettingsLayout).toEqual(upstreamSettingsLayout);
      expect(settingsDiff.differenceRatio).toBeLessThanOrEqual(0.001);

      await extension.configureProvider(providerServer.primaryUrl);
      await extension.page.bringToFront();
      await options.reload();
      await options.bringToFront();
      const configuredSiteToggle = options.locator(".wa-site-toggle").first();
      await expect(configuredSiteToggle).toBeEnabled();
      await configuredSiteToggle.focus();
      await expect(configuredSiteToggle).toHaveCSS("opacity", "1");
      await configuredSiteToggle.evaluate((element) => (element as HTMLElement).blur());
    } finally {
      await options.close();
      await upstreamContext.close();
      await browser.close();
    }
  });
}
