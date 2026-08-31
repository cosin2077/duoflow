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
    const upstreamFabBox = await upstreamFab.boundingBox();
    const upstreamFabPng = await upstreamFab.screenshot({
      path: testInfo.outputPath("upstream-fab.png"),
    });
    await upstreamFab.click();
    const upstreamPanel = upstreamPage.locator("#webassist-panel");
    await expect(upstreamPanel).toBeVisible();
    await settleAnimations(upstreamPanel);

    await extension.page.setViewportSize({ width: 1280, height: 900 });
    await extension.page.goto(`${providerServer.primaryUrl}/basic`);
    const extensionFab = extension.page.getByRole("button", { name: "打开 Web Assist" });
    await settleAnimations(extensionFab);
    const extensionFabBox = await extensionFab.boundingBox();
    const extensionFabPng = await extensionFab.screenshot({
      path: testInfo.outputPath("extension-fab.png"),
    });
    await extensionFab.click();
    const extensionPanel = extension.page.locator(".wa-page-panel");
    await expect(extensionPanel).toBeVisible();
    await settleAnimations(extensionPanel);

    const [upstreamBox, extensionBox, upstreamPng, extensionPng] = await Promise.all([
      upstreamPanel.boundingBox(),
      extensionPanel.boundingBox(),
      upstreamPanel.screenshot({ path: testInfo.outputPath("upstream-main-empty.png") }),
      extensionPanel.screenshot({ path: testInfo.outputPath("extension-main-empty.png") }),
    ]);
    const diagnostics = await upstreamPage.evaluate(() => {
      const panel = document.querySelector<HTMLElement>("#webassist-panel");
      const root = document.querySelector<HTMLElement>("#webassist-root");
      return {
        panelStyle: panel
          ? {
              left: panel.style.left,
              top: panel.style.top,
              transform: getComputedStyle(panel).transform,
            }
          : null,
        rootBox: root?.getBoundingClientRect().toJSON(),
        rootStyle: root
          ? { filter: getComputedStyle(root).filter, transform: getComputedStyle(root).transform }
          : null,
      };
    });
    const [upstreamElements, extensionElements] = await Promise.all([
      inspectElements(upstreamPanel, {
        header: ".pc-header",
        empty: ".pc-empty-state",
        composer: ".pc-footer",
        input: ".pc-input",
        attach: ".pc-attach-btn",
        send: ".pc-send",
        logo: ".pc-logo",
        title: ".pc-title",
        menu: "#wa-conv-btn",
        newButton: ".pc-header-btns button:nth-child(2)",
        archiveButton: ".pc-header-btns button:nth-child(3)",
        settingsButton: ".pc-header-btns button:nth-child(4)",
        closeButton: ".pc-header-btns button:nth-child(5)",
        emptyTitle: ".pc-empty-title",
        emptyActions: ".pc-empty-actions",
        attachIcon: ".pc-attach-btn svg",
      }),
      inspectElements(extensionPanel, {
        header: ".wa-chat-header",
        empty: ".wa-conversation-empty-state",
        composer: ".wa-composer",
        input: ".wa-composer textarea",
        attach: ".wa-attach-button",
        send: ".wa-send-button",
        logo: ".wa-chat-mark",
        title: ".wa-chat-header h1",
        menu: ".wa-conversation-menu > button",
        newButton: ".wa-header-actions > button:nth-of-type(1)",
        archiveButton: ".wa-header-actions > button:nth-of-type(2)",
        settingsButton: ".wa-header-actions > button:nth-of-type(3)",
        closeButton: ".wa-header-actions > button:nth-of-type(4)",
        emptyTitle: ".wa-conversation-empty-state strong",
        emptyActions: ".wa-conversation-empty-state > div",
        attachIcon: ".wa-attach-button svg",
      }),
    ]);
    console.log(JSON.stringify({ ...diagnostics, upstreamElements, extensionElements }));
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
    await upstreamPanel.locator('button[title="设置"]').click();
    const upstreamSettings = upstreamPage.locator("#pc-settings");
    const upstreamCard = upstreamSettings.locator(".pc-settings-card");
    await expect(upstreamSettings).toBeVisible();
    await settleAnimations(upstreamSettings);

    await extension.page.bringToFront();
    await options.reload();
    await options.setViewportSize({ width: 1280, height: 900 });
    const extensionSettings = options.locator(".wa-settings-view");
    await expect(extensionSettings).toBeVisible();
    await settleAnimations(extensionSettings);

    const upstreamProviderLabels = await upstreamSettings
      .locator('[aria-labelledby="pc-model-settings-title"] .pc-field-label')
      .allTextContents();
    const extensionProviderLabels = await extensionSettings
      .locator('[data-settings-section="provider"] .wa-field > span:first-child')
      .allTextContents();
    expect(extensionProviderLabels.slice(0, upstreamProviderLabels.length)).toEqual(
      upstreamProviderLabels,
    );

    const upstreamSectionTitles = await upstreamSettings
      .locator(".pc-config-title, .pc-settings-section > .pc-section-head > h2")
      .allTextContents();
    const extensionSectionTitles = await extensionSettings
      .locator(
        '[data-settings-section="status"] > h2, [data-settings-section="provider"] > .wa-section-heading > h2, [data-settings-section="capabilities"] > .wa-section-heading > h2, [data-settings-section="runtime"] > .wa-section-heading > h2, [data-settings-section="shortcuts"] > .wa-section-heading > h2, [data-settings-section="extensions"] > .wa-section-heading > h2, [data-settings-section="services"] > .wa-section-heading > h2',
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
        upstream: upstreamCard.locator(":scope > .pc-settings-body > .pc-autosave-bar"),
        extension: extensionCard.locator(":scope > .wa-settings-body > .wa-save-footer"),
      },
    ];
    for (const surface of surfaces) {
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
                        firstRow: ".pc-capability-row",
                        title: ".pc-capability-title",
                        code: ".pc-inline-code",
                        description: ".pc-capability-desc",
                        switch: ".pc-switch",
                      }),
                      inspectElements(surface.extension, {
                        mode: ".wa-capability-mode",
                        firstRow: ".wa-switch-line",
                        title: ".wa-switch-line strong",
                        code: ".wa-switch-line code",
                        description: ".wa-switch-line small",
                        switch: '.wa-switch-line input[role="switch"]',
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
                        : [undefined, undefined];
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
        surface.name === "capabilities"
          ? await Promise.all([
              surface.upstream.locator(".pc-capability-row").evaluateAll((rows) =>
                rows.map((row) => {
                  const box = row.getBoundingClientRect();
                  const style = getComputedStyle(row);
                  return { height: box.height, padding: style.padding, y: box.y };
                }),
              ),
              surface.extension
                .locator(".wa-capability-list > .wa-switch-line")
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
      const serviceControlDiff =
        surface.name === "services"
          ? await comparePngBuffers({
              expected: await surface.upstream.locator("#pc-drive-code").screenshot(),
              actual: await surface.extension
                .locator('input[aria-label="Google Drive OAuth 授权码"]')
                .screenshot(),
              diffPath: testInfo.outputPath("settings-services-drive-code-diff.png"),
            })
          : undefined;
      const extensionSize = roundedBox(extensionSurfaceBox);
      const upstreamSize = roundedBox(upstreamSurfaceBox);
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
            archiveButton: ".pc-header-btns button:nth-child(3)",
            settingsButton: ".pc-header-btns button:nth-child(4)",
            closeButton: ".pc-header-btns button:nth-child(5)",
            empty: ".pc-empty-state",
            emptyTitle: ".pc-empty-title",
            emptyActions: ".pc-empty-actions",
            firstEmptyAction: ".pc-empty-actions button:first-child",
            composer: ".pc-footer",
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
            archiveButton: ".wa-header-actions > button:nth-of-type(2)",
            settingsButton: ".wa-header-actions > button:nth-of-type(3)",
            closeButton: ".wa-header-actions > button:nth-of-type(4)",
            empty: ".wa-conversation-empty-state",
            emptyTitle: ".wa-conversation-empty-state strong",
            emptyActions: ".wa-conversation-empty-state > div",
            firstEmptyAction: ".wa-conversation-empty-state button:first-child",
            composer: ".wa-composer",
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
          archiveButton: ".pc-header-btns button:nth-child(3)",
          archiveIcon: ".pc-header-btns button:nth-child(3) svg",
          settingsButton: ".pc-header-btns button:nth-child(4)",
          settingsIcon: ".pc-header-btns button:nth-child(4) svg",
          closeButton: ".pc-header-btns button:nth-child(5)",
          closeIcon: ".pc-header-btns button:nth-child(5) svg",
          empty: ".pc-empty-state",
          emptyTitle: ".pc-empty-title",
          emptyActions: ".pc-empty-actions",
          composer: ".pc-footer",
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
          archiveButton: ".wa-header-actions > button:nth-of-type(2)",
          archiveIcon: ".wa-header-actions > button:nth-of-type(2) svg",
          settingsButton: ".wa-header-actions > button:nth-of-type(3)",
          settingsIcon: ".wa-header-actions > button:nth-of-type(3) svg",
          closeButton: ".wa-header-actions > button:nth-of-type(4)",
          closeIcon: ".wa-header-actions > button:nth-of-type(4) svg",
          empty: ".wa-conversation-empty-state",
          emptyTitle: ".wa-conversation-empty-state strong",
          emptyActions: ".wa-conversation-empty-state > div",
          composer: ".wa-composer",
          attach: ".wa-attach-button",
          attachIcon: ".wa-attach-button svg",
          input: ".wa-composer textarea",
          send: ".wa-send-button",
        }),
      ]);
      expect(roundedBox(extensionPanelBox)).toEqual(roundedBox(upstreamPanelBox));
      expect(extensionLayout).toEqual(upstreamLayout);
      expect(panelDiff.differenceRatio).toBeLessThanOrEqual(0.001);

      await upstreamPanel.locator('button[title="设置"]').click();
      const upstreamSettings = upstreamPage.locator("#pc-settings");
      await expect(upstreamSettings).toBeVisible();
      await settleAnimations(upstreamSettings);

      await options.setViewportSize(scenario.viewport);
      await options.emulateMedia({ colorScheme: scenario.colorScheme });
      await options.reload();
      const extensionSettings = options.locator(".wa-settings-view");
      await expect(extensionSettings).toBeVisible();
      await settleAnimations(extensionSettings);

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
          density: ".pc-density-toolbar",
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
          density: ".wa-density-toolbar",
          status: '[data-settings-section="status"]',
          statusTitle: '[data-settings-section="status"] > h2',
          statusModel: ".wa-status-grid > div:nth-child(1)",
          statusServer: ".wa-status-grid > div:nth-child(2)",
          statusDrive: ".wa-status-grid > div:nth-child(3)",
          providerHeading: '[data-settings-section="provider"] .wa-section-heading',
          providerFirstRow:
            '[data-settings-section="provider"] .wa-form-grid > .wa-field:nth-child(1)',
          providerFirstLabel:
            '[data-settings-section="provider"] .wa-form-grid > .wa-field:nth-child(1) > span:first-child',
          providerFirstInput:
            '[data-settings-section="provider"] .wa-form-grid > .wa-field:nth-child(1) > input',
          providerSecondRow:
            '[data-settings-section="provider"] .wa-form-grid > .wa-field:nth-child(2)',
          providerSecondInput:
            '[data-settings-section="provider"] .wa-form-grid > .wa-field:nth-child(2) input',
          providerThirdRow:
            '[data-settings-section="provider"] .wa-form-grid > .wa-field:nth-child(3)',
          providerThirdInput:
            '[data-settings-section="provider"] .wa-form-grid > .wa-field:nth-child(3) > input',
          providerFourthRow:
            '[data-settings-section="provider"] .wa-form-grid > .wa-field:nth-child(4)',
          providerFourthInput:
            '[data-settings-section="provider"] .wa-form-grid > .wa-field:nth-child(4) > input',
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
            density: ".pc-density-toolbar",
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
            density: ".wa-density-toolbar",
            status: '[data-settings-section="status"]',
            providerHeading: '[data-settings-section="provider"] .wa-section-heading',
            providerFirstRow:
              '[data-settings-section="provider"] .wa-form-grid > .wa-field:nth-child(1)',
            providerFirstLabel:
              '[data-settings-section="provider"] .wa-form-grid > .wa-field:nth-child(1) > span:first-child',
            providerFirstInput:
              '[data-settings-section="provider"] .wa-form-grid > .wa-field:nth-child(1) > input',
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
    } finally {
      await options.close();
      await upstreamContext.close();
      await browser.close();
    }
  });
}
