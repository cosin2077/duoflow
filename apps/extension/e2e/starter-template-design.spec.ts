import { PRODUCT_NAME } from "@web-assist/brand";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { expect, test } from "./fixtures/extension";

test("matches the approved starter-template dialog at narrow widths and themes", async ({
  extension,
  providerServer,
}, testInfo) => {
  test.setTimeout(180_000);
  await extension.configureProvider(providerServer.primaryUrl);
  await extension.page.goto(`${providerServer.primaryUrl}/basic`);
  await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();

  const capture = async (name: string) => {
    const screenshotDir = process.env.WA_E2E_SCREENSHOT_DIR;
    if (!screenshotDir) {
      await extension.page.screenshot({ path: testInfo.outputPath(name) });
      return;
    }
    await mkdir(screenshotDir, { recursive: true });
    await extension.page.screenshot({ path: resolve(screenshotDir, name) });
  };

  for (const width of [320, 360, 400]) {
    await extension.page.emulateMedia({ colorScheme: "light" });
    await extension.page.setViewportSize({ width, height: 860 });
    await extension.page.getByRole("button", { name: "管理首屏预设模板" }).click();
    const dialog = extension.page.getByRole("dialog", { name: "首屏预设模板" });
    await expect(dialog).toBeVisible();

    const geometry = await dialog.evaluate((element) => {
      const box = element.getBoundingClientRect();
      const title = element.querySelector<HTMLElement>(".wa-starter-title-line h2");
      const name = element.querySelector<HTMLElement>(".wa-starter-name");
      const addIcon = element.querySelector<HTMLElement>(".wa-starter-add-icon");
      return {
        width: box.width,
        expectedWidth: Math.min(340, window.innerWidth - 40),
        centered: Math.abs(box.left + box.width / 2 - window.innerWidth / 2) <= 1,
        noOverflow: element.scrollWidth <= element.clientWidth,
        radius: getComputedStyle(element).borderRadius,
        contentLefts: {
          title: title?.getBoundingClientRect().left,
          name: name?.getBoundingClientRect().left,
          addIcon: addIcon?.getBoundingClientRect().left,
        },
      };
    });
    expect(geometry.width).toBe(geometry.expectedWidth);
    expect(geometry.centered).toBe(true);
    expect(geometry.noOverflow).toBe(true);
    expect(geometry.radius).toBe("14px");
    expect(geometry.contentLefts.title).toBeDefined();
    expect(geometry.contentLefts.name).toBeDefined();
    expect(geometry.contentLefts.addIcon).toBeDefined();
    expect(
      Math.abs((geometry.contentLefts.name ?? NaN) - (geometry.contentLefts.title ?? 0)),
    ).toBeLessThanOrEqual(1);
    expect(
      Math.abs((geometry.contentLefts.addIcon ?? NaN) - (geometry.contentLefts.title ?? 0)),
    ).toBeLessThanOrEqual(1);
    const footer = dialog.locator(".wa-starter-dialog-footer");
    const footerGeometry = await footer.evaluate((element) => {
      const secondary = element.querySelector<HTMLElement>(".wa-starter-secondary-actions");
      const primary = element.querySelector<HTMLElement>(".wa-starter-primary-actions");
      if (!secondary || !primary) return null;
      const left = secondary.getBoundingClientRect();
      const right = primary.getBoundingClientRect();
      const cancel = element.querySelector<HTMLElement>(
        ".wa-starter-primary-actions .wa-starter-secondary",
      );
      const cancelStyle = cancel ? getComputedStyle(cancel) : null;
      return {
        sameRow: Math.abs(left.top - right.top) <= 1,
        ordered: left.right <= right.left,
        inside: element.scrollWidth <= element.clientWidth,
        cancel: cancelStyle
          ? {
              height: cancelStyle.height,
              borderRadius: cancelStyle.borderRadius,
              paddingInline: [cancelStyle.paddingLeft, cancelStyle.paddingRight],
              background: cancelStyle.backgroundColor,
              boxShadow: cancelStyle.boxShadow,
            }
          : null,
      };
    });
    expect(footerGeometry).toMatchObject({ sameRow: true, ordered: true, inside: true });
    expect(footerGeometry?.cancel).toMatchObject({
      height: "32px",
      borderRadius: "8px",
      paddingInline: ["14px", "14px"],
    });
    expect(footerGeometry?.cancel?.boxShadow).toContain("inset");

    const row = dialog.locator(".wa-starter-item").nth(1);
    await expect(row).toHaveCSS("height", "52px");
    await extension.page.mouse.move(0, 0);
    await expect(dialog.locator(".wa-starter-item").first().locator(".wa-starter-grip")).toHaveCSS(
      "opacity",
      "0",
    );
    await capture(`starter-list-light-${width}.png`);

    const nameBeforeHover = await row.locator(".wa-starter-name").boundingBox();
    await row.hover();
    await expect(row.locator(".wa-starter-grip")).toBeVisible();
    await expect(row.locator(".wa-starter-edit")).toBeVisible();
    await expect(row.locator(".wa-starter-grip")).toHaveCSS("opacity", "1");
    await expect(row.locator(".wa-starter-edit")).toHaveCSS("opacity", "1");
    const hoverGripFocusVisible = await row
      .locator(".wa-starter-grip")
      .evaluate((element) => element.matches(":focus-visible"));
    expect(hoverGripFocusVisible).toBe(false);
    const nameAfterHover = await row.locator(".wa-starter-name").boundingBox();
    const gripBox = await row.locator(".wa-starter-grip").boundingBox();
    const gripGlyphBox = await row.locator(".wa-starter-grip svg").boundingBox();
    expect(nameBeforeHover).not.toBeNull();
    expect(nameAfterHover).not.toBeNull();
    expect(nameAfterHover?.x).toBe(nameBeforeHover?.x);
    const rowBox = await row.boundingBox();
    expect(rowBox).not.toBeNull();
    expect(gripBox?.width).toBe(28);
    expect(gripBox?.height).toBe(28);
    expect(gripGlyphBox?.width).toBe(8);
    expect(gripGlyphBox?.height).toBe(14);
    expect(Math.abs((gripGlyphBox?.x ?? NaN) - ((rowBox?.x ?? 0) + 4))).toBeLessThanOrEqual(1);
    const hoverColor = await row
      .locator(".wa-starter-row")
      .evaluate((element) => getComputedStyle(element).backgroundColor);
    expect(hoverColor).not.toBe("rgba(0, 0, 0, 0)");
    await capture(`starter-hover-light-${width}.png`);

    await row.locator(".wa-starter-row").focus();
    await extension.page.keyboard.press("Tab");
    await expect(row.locator(".wa-starter-grip")).toBeFocused();
    const gripFocusVisible = await row
      .locator(".wa-starter-grip")
      .evaluate((element) => element.matches(":focus-visible"));
    expect(gripFocusVisible).toBe(true);
    await expect(row.locator(".wa-starter-edit")).toHaveCSS("opacity", "1");

    await row.getByRole("button", { name: /^编辑模板/u }).click();
    const name = dialog.getByLabel("名称");
    const prompt = dialog.getByLabel("提示词");
    await expect(name).toBeFocused();
    await name.fill(`设计确认 ${width}`);
    await prompt.fill("点击模板时，这段提示词会直接发送给 Agent。");
    await prompt.focus();
    await expect(prompt).toBeFocused();
    await expect(prompt).toHaveAttribute("maxlength", "4000");
    await expect(
      dialog.locator(".wa-starter-field").nth(1).locator(".wa-starter-character-count"),
    ).toContainText("/4000");
    const editor = await dialog.evaluate((element) => {
      const input = element.querySelector<HTMLInputElement>(".wa-starter-field input");
      const textarea = element.querySelector<HTMLTextAreaElement>(".wa-starter-field textarea");
      const footerElement = element.querySelector<HTMLElement>(".wa-starter-dialog-footer");
      const dialogBox = element.getBoundingClientRect();
      const footerBox = footerElement?.getBoundingClientRect();
      const footerButtons = footerElement
        ? [...footerElement.querySelectorAll<HTMLElement>("button")].map((button) => {
            const rect = button.getBoundingClientRect();
            return footerBox ? rect.left >= footerBox.left && rect.right <= footerBox.right : false;
          })
        : [];
      return {
        inputHeight: input?.getBoundingClientRect().height,
        textareaHeight: textarea?.getBoundingClientRect().height,
        textareaFocus: textarea ? getComputedStyle(textarea).boxShadow : "none",
        footerFits: Boolean(
          footerElement && footerElement.scrollWidth <= footerElement.clientWidth,
        ),
        footerButtonsInside: footerButtons.every(Boolean),
        inside: Boolean(
          footerBox && footerBox.left >= dialogBox.left && footerBox.right <= dialogBox.right,
        ),
      };
    });
    expect(editor.inputHeight).toBe(36);
    expect(editor.textareaHeight).toBe(148);
    expect(editor.textareaFocus).not.toBe("none");
    expect(editor.footerFits).toBe(true);
    expect(editor.footerButtonsInside).toBe(true);
    expect(editor.inside).toBe(true);
    await capture(`starter-edit-light-${width}.png`);

    await extension.page.getByRole("button", { name: "关闭模板管理" }).click();
    await expect(dialog).toHaveCount(0);

    await extension.page.emulateMedia({ colorScheme: "dark" });
    await extension.page.getByRole("button", { name: "管理首屏预设模板" }).click();
    const darkDialog = extension.page.getByRole("dialog", { name: "首屏预设模板" });
    await expect(darkDialog).toBeVisible();
    await extension.page.mouse.move(0, 0);
    await capture(`starter-list-dark-${width}.png`);
    const darkRow = darkDialog.locator(".wa-starter-item").nth(1);
    await darkRow.hover();
    await expect(darkRow.locator(".wa-starter-edit")).toBeVisible();
    await expect(darkRow.locator(".wa-starter-edit")).toHaveCSS("opacity", "1");
    const darkGripFocusVisible = await darkRow
      .locator(".wa-starter-grip")
      .evaluate((element) => element.matches(":focus-visible"));
    expect(darkGripFocusVisible).toBe(false);
    await capture(`starter-hover-dark-${width}.png`);
    await darkRow.getByRole("button", { name: /^编辑模板/u }).click();
    const darkPrompt = darkDialog.getByLabel("提示词");
    await darkPrompt.focus();
    const darkColors = await darkDialog.evaluate((element) => ({
      surface: getComputedStyle(element).backgroundColor,
      ink: getComputedStyle(element).color,
      textarea: getComputedStyle(element.querySelector("textarea") as HTMLElement).backgroundColor,
      cancel: getComputedStyle(
        element.querySelector(".wa-starter-primary-actions .wa-starter-secondary") as HTMLElement,
      ).boxShadow,
    }));
    expect(darkColors.surface).not.toBe("rgb(255, 255, 255)");
    expect(darkColors.ink).not.toBe("rgb(32, 36, 57)");
    expect(darkColors.cancel).toContain("inset");
    await capture(`starter-edit-dark-${width}.png`);
    await extension.page.getByRole("button", { name: "关闭模板管理" }).click();
    await expect(darkDialog).toHaveCount(0);
    await extension.page.emulateMedia({ colorScheme: "light" });
  }

  await extension.page.setViewportSize({ width: 400, height: 860 });
  await extension.page.getByRole("button", { name: "管理首屏预设模板" }).click();
  const dialog = extension.page.getByRole("dialog", { name: "首屏预设模板" });
  const initialRows = dialog.locator(".wa-starter-row");
  const firstName = await initialRows.nth(0).getAttribute("aria-label");
  const secondName = await initialRows.nth(1).getAttribute("aria-label");
  await dialog.locator(".wa-starter-item").first().hover();
  const firstGrip = dialog.locator(".wa-starter-grip").nth(0);
  const secondItem = dialog.locator(".wa-starter-item").nth(1);
  const gripHit = await firstGrip.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    const root = element.getRootNode();
    const hit =
      root instanceof ShadowRoot
        ? root.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)
        : document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
    return {
      hit: hit instanceof Element ? hit.tagName.toLowerCase() : "none",
      isTarget: hit === element || Boolean(hit && element.contains(hit)),
      target: element.className,
      zIndex: getComputedStyle(element).zIndex,
      bounds: [rect.left, rect.top, rect.width, rect.height],
    };
  });
  expect(gripHit.isTarget, JSON.stringify(gripHit)).toBe(true);
  const grip = await firstGrip.boundingBox();
  const target = await secondItem.boundingBox();
  if (!grip || !target) throw new Error("Template drag geometry is missing");
  const gripX = grip.x + grip.width / 2;
  const gripY = grip.y + grip.height / 2;
  await extension.page.mouse.move(gripX, gripY);
  await extension.page.mouse.down();
  await extension.page.mouse.move(gripX + 8, gripY, { steps: 2 });
  await extension.page.mouse.move(target.x + target.width / 2, target.y + target.height / 2, {
    steps: 12,
  });
  await extension.page.mouse.up();
  await expect(initialRows.nth(0)).toHaveAttribute("aria-label", secondName ?? "");
  const movedGrip = dialog.locator(".wa-starter-grip").nth(1);
  await movedGrip.focus();
  await extension.page.keyboard.press("ArrowUp");
  await expect(initialRows.nth(0)).toHaveAttribute("aria-label", firstName ?? "");
  await extension.page.getByRole("button", { name: "关闭模板管理" }).click();
});
