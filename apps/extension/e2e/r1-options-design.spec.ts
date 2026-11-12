import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { expect, test } from "./fixtures/extension";

const screenshots = resolve(import.meta.dirname, "../../../../t98-shots/r1-options");
const categories = ["概览", "模型", "Agent 与安全", "交互", "自定义扩展", "任务", "服务与备份"];

test("matches R1 Options rows and captures every category at both widths and themes", async ({
  extension,
}) => {
  const page = await extension.openExtensionPage("options.html");
  const navigation = page.getByRole("navigation", { name: "设置分类" });

  for (const width of [800, 1280]) {
    await page.setViewportSize({ width, height: width === 800 ? 1000 : 960 });
    const advanced = page.getByRole("checkbox", { name: "显示高级选项" });
    if (!(await advanced.isChecked())) await advanced.check();
    await expect(page.locator(".wa-page-toasts")).toHaveCount(0, { timeout: 8_000 });
    await navigation.getByRole("button", { name: "模型", exact: true }).click();
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await navigation.getByRole("button", { name: "概览", exact: true }).click();
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
    await navigation.getByRole("button", { name: "模型", exact: true }).click();
    await expect(page.getByRole("radiogroup", { name: "Provider 协议选项" })).toBeVisible();
    await expect(page.getByPlaceholder(/X-Org-Id/)).toBeVisible();
    const protocols = page
      .getByRole("radiogroup", { name: "Provider 协议选项" })
      .getByRole("radio");
    await protocols.first().focus();
    await page.keyboard.press("ArrowRight");
    await expect(protocols.nth(1)).toBeChecked();
    await page.keyboard.press("ArrowLeft");
    await expect(protocols.first()).toBeChecked();
    await protocols.first().blur();
    await expect(page.locator(".wa-page-toasts")).toHaveCount(0, { timeout: 8_000 });

    const geometry = await page.evaluate(() => {
      const root = document.querySelector<HTMLElement>("#root")?.shadowRoot ?? document;
      const label = root.querySelector<HTMLElement>(
        ".wa-provider-form .wa-field-label[for='wa-provider-base-url']",
      );
      const control = root.querySelector<HTMLElement>("#wa-provider-base-url");
      const modelControl = root.querySelector<HTMLElement>("#wa-provider-model");
      const rows = [...root.querySelectorAll<HTMLElement>(".wa-provider-form .wa-field")];
      const field = rows.find((row) => row.contains(control));
      const testButton = root.querySelector<HTMLElement>(".wa-provider-actions > button");
      const segmented = root.querySelector<HTMLElement>(".wa-provider-protocol-options");
      const options = segmented ? ([...segmented.children] as HTMLElement[]) : [];
      const radios = [
        ...root.querySelectorAll<HTMLInputElement>(
          ".wa-provider-protocol-options input[type='radio'], .wa-search-protocol input[type='radio']",
        ),
      ];
      const rowTopOffsets = rows.flatMap((row) => {
        const label = row.querySelector<HTMLElement>(":scope > .wa-field-label");
        const control = row.querySelector<HTMLElement>(
          ":scope > input, :scope > textarea, :scope > .wa-field-control, :scope > .wa-secret-input",
        );
        if (!label || !control) return [];
        const labelBounds = label.getBoundingClientRect();
        const controlBounds = control.getBoundingClientRect();
        return [
          {
            name: label.textContent?.trim() ?? row.dataset.settingsLabel ?? row.className,
            offset: Math.abs(labelBounds.top - controlBounds.top),
            label: labelBounds.toJSON(),
            control: controlBounds.toJSON(),
            grid: getComputedStyle(row).gridTemplateColumns,
            labelGrid: getComputedStyle(label).gridRow,
            controlGrid: getComputedStyle(control).gridRow,
          },
        ];
      });
      return {
        label: label?.getBoundingClientRect().toJSON(),
        control: control?.getBoundingClientRect().toJSON(),
        modelControl: modelControl?.getBoundingClientRect().toJSON(),
        testButton: testButton?.getBoundingClientRect().toJSON(),
        rowDisplay: rows.find((row) => row.contains(control))
          ? getComputedStyle(rows.find((row) => row.contains(control))!).display
          : "",
        grid: field ? getComputedStyle(field).gridTemplateColumns : "",
        viewport: innerWidth,
        fieldBounds: field?.getBoundingClientRect().toJSON(),
        options: options.map((item) => item.getBoundingClientRect().width),
        radios: radios.map((radio) => ({
          opacity: getComputedStyle(radio).opacity,
          width: radio.getBoundingClientRect().width,
          tabIndex: radio.tabIndex,
        })),
        rowTopOffsets,
        segmentedHeight: segmented?.getBoundingClientRect().height,
        headersPlaceholder: root.querySelector<HTMLTextAreaElement>("#wa-provider-custom-headers")
          ?.placeholder,
      };
    });
    expect(geometry.label).toBeDefined();
    expect(geometry.control).toBeDefined();
    expect(geometry.testButton).toBeDefined();
    expect(geometry.rowDisplay).toBe("grid");
    expect(geometry.segmentedHeight).toBe(36);
    expect(geometry.options).toHaveLength(3);
    expect(Math.max(...geometry.options) - Math.min(...geometry.options)).toBeLessThanOrEqual(1);
    expect(geometry.headersPlaceholder).toContain('"X-Trace-Source": "web-assist"');
    expect(geometry.radios.length).toBeGreaterThanOrEqual(7);
    for (const radio of geometry.radios) {
      expect(radio.opacity).toBe("0");
      expect(radio.width).toBeLessThanOrEqual(1);
      expect(radio.tabIndex).toBeGreaterThanOrEqual(0);
    }
    if (width === 1280) {
      expect(geometry.rowTopOffsets.length).toBeGreaterThan(3);
      for (const row of geometry.rowTopOffsets)
        expect(row.offset, JSON.stringify(row)).toBeLessThanOrEqual(10);
    }
    if (width === 800) {
      expect(geometry.control!.y).toBeGreaterThan(geometry.label!.y);
      expect(geometry.control!.x, JSON.stringify(geometry)).toBeCloseTo(geometry.label!.x, 0);
      expect(geometry.testButton!.x, JSON.stringify(geometry)).toBeCloseTo(geometry.control!.x, 0);
    } else {
      expect(geometry.control!.x).toBeGreaterThan(geometry.label!.x + 200);
      expect(geometry.control!.height).toBe(36);
      expect(geometry.testButton!.x, JSON.stringify(geometry)).toBeCloseTo(geometry.control!.x, 0);
    }
    expect(
      geometry.testButton!.y - geometry.modelControl!.bottom,
      JSON.stringify(geometry),
    ).toBeCloseTo(12, 0);
    expect(geometry.testButton!.x, JSON.stringify(geometry)).toBeCloseTo(
      geometry.modelControl!.x,
      0,
    );

    const searchNotes = await page.evaluate(() => {
      const root = document.querySelector<HTMLElement>("#root")?.shadowRoot ?? document;
      return [
        ...(root.querySelector(".wa-search-settings")?.querySelectorAll("small, output") ?? []),
      ]
        .map((element) => element.getBoundingClientRect().toJSON())
        .filter((bounds) => bounds.width > 0 && bounds.height > 0);
    });
    for (let first = 0; first < searchNotes.length; first += 1) {
      for (let second = first + 1; second < searchNotes.length; second += 1) {
        const a = searchNotes[first]!;
        const b = searchNotes[second]!;
        const intersects =
          a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
        expect(intersects, `联网搜索说明文字不能重叠：${JSON.stringify({ a, b })}`).toBe(false);
      }
    }

    await navigation.getByRole("button", { name: "服务与备份", exact: true }).click();
    const serviceGeometry = await page.evaluate(() => {
      const root = document.querySelector<HTMLElement>("#root")?.shadowRoot ?? document;
      const headings = [
        ...root.querySelectorAll<HTMLElement>(
          '[data-settings-section="services"] .wa-service-stack > [data-settings-section="apps-runtime"] .wa-section-heading, [data-settings-section="services"] .wa-service-stack > .wa-service-box .wa-service-title, [data-settings-section="services"] .wa-service-stack > .wa-shared-store-manager .wa-shared-store-heading',
        ),
      ].map((element) => element.getBoundingClientRect());
      const profileControl = root
        .querySelector<HTMLElement>("#wa-apps-profile-id")
        ?.getBoundingClientRect();
      const nativeSummary = root
        .querySelector<HTMLElement>(
          '[data-settings-section="native-services"] > .wa-capability-advanced > summary',
        )
        ?.getBoundingClientRect();
      const dataHeader = root
        .querySelector<HTMLElement>(
          '[data-settings-section="native-services"] > .wa-data-service > header',
        )
        ?.getBoundingClientRect();
      const rowTopOffsets = [
        ...root.querySelectorAll<HTMLElement>(
          '[data-settings-section="services"] .wa-service-stack .wa-field, [data-settings-section="services"] .wa-data-service .wa-field',
        ),
      ].flatMap((row) => {
        const label = row.querySelector<HTMLElement>(
          ":scope > .wa-field-label, :scope > span:first-child, :scope > label > span:first-child",
        );
        const control = row.querySelector<HTMLElement>(
          ":scope > input, :scope > .wa-secret-input, :scope > .wa-custom-select, :scope > .wa-server-grid, :scope > label > input, :scope > label > .wa-secret-input, :scope > label > .wa-custom-select",
        );
        if (!label || !control) return [];
        const labelBounds = label.getBoundingClientRect();
        const controlBounds = control.getBoundingClientRect();
        return [
          {
            name: label.textContent?.trim() ?? row.dataset.settingsLabel ?? row.className,
            offset: Math.abs(labelBounds.top - controlBounds.top),
            label: labelBounds.toJSON(),
            control: controlBounds.toJSON(),
            grid: getComputedStyle(row).gridTemplateColumns,
            labelGrid: getComputedStyle(label).gridRow,
            controlGrid: getComputedStyle(control).gridRow,
          },
        ];
      });
      const selectors = [
        "#wa-server-remote-control",
        ".wa-service-check input",
        "#wa-drive-auto",
        ".wa-drive-code-row > input",
        ".wa-service-stack > .wa-service-box .wa-drive-actions > button",
        ".wa-data-service .wa-data-actions > button",
      ];
      const serviceControlOffsets = profileControl
        ? selectors.flatMap((selector) => {
            const element = root.querySelector<HTMLElement>(selector);
            if (!element || element.getBoundingClientRect().width === 0) return [];
            return [
              {
                selector,
                viewport: innerWidth,
                targetLeft: element.getBoundingClientRect().left,
                controlLeft: profileControl.left,
                offset: element.getBoundingClientRect().left - profileControl.left,
              },
            ];
          })
        : [];
      return {
        headingGaps: headings
          .slice(1)
          .map((bounds, index) => bounds.top - (headings[index]?.bottom ?? bounds.top)),
        rowTopOffsets,
        serviceControlOffsets,
        nativeServiceGap:
          nativeSummary && dataHeader ? dataHeader.top - nativeSummary.bottom : undefined,
      };
    });
    expect(serviceGeometry.headingGaps.length).toBeGreaterThanOrEqual(3);
    for (const gap of serviceGeometry.headingGaps) expect(gap).toBeGreaterThanOrEqual(32);
    expect(serviceGeometry.nativeServiceGap).toBeGreaterThanOrEqual(32);
    expect(serviceGeometry.rowTopOffsets.length).toBeGreaterThan(4);
    if (width === 1280) {
      for (const row of serviceGeometry.rowTopOffsets)
        expect(row.offset, JSON.stringify(row)).toBeLessThanOrEqual(10);
    } else {
      for (const row of serviceGeometry.rowTopOffsets)
        expect(row.offset, JSON.stringify(row)).toBeGreaterThanOrEqual(10);
    }
    expect(serviceGeometry.serviceControlOffsets).toHaveLength(6);
    for (const geometry of serviceGeometry.serviceControlOffsets)
      expect(Math.abs(geometry.offset), JSON.stringify(geometry)).toBeLessThanOrEqual(1);

    for (const colorScheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme });
      for (const category of categories) {
        const button = navigation.getByRole("button", { name: category, exact: true });
        await button.click();
        await expect(button).toHaveAttribute("aria-current", "true");
        await page
          .locator(".wa-settings-flow [data-settings-category]:not([hidden])")
          .first()
          .waitFor();
        await mkdir(screenshots, { recursive: true });
        const slug = category.replaceAll(/[^\p{L}\p{N}]+/gu, "-");
        await page.screenshot({
          path: resolve(screenshots, `${slug}-${colorScheme}-${width}.png`),
          fullPage: true,
          animations: "disabled",
        });
      }
    }
  }
});
