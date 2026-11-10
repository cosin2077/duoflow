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
    if (width === 800) {
      expect(geometry.control!.y).toBeGreaterThan(geometry.label!.y);
      expect(geometry.control!.x, JSON.stringify(geometry)).toBeCloseTo(geometry.label!.x, 0);
      expect(geometry.testButton!.x, JSON.stringify(geometry)).toBeCloseTo(geometry.control!.x, 0);
    } else {
      expect(geometry.control!.x).toBeGreaterThan(geometry.label!.x + 200);
      expect(geometry.control!.height).toBe(36);
      expect(geometry.testButton!.x, JSON.stringify(geometry)).toBeCloseTo(geometry.control!.x, 0);
    }
    expect(geometry.testButton!.y - geometry.modelControl!.bottom, JSON.stringify(geometry)).toBeCloseTo(12, 0);
    expect(geometry.testButton!.x, JSON.stringify(geometry)).toBeCloseTo(geometry.modelControl!.x, 0);

    const searchNotes = await page.evaluate(() => {
      const root = document.querySelector<HTMLElement>("#root")?.shadowRoot ?? document;
      return [...(root.querySelector(".wa-search-settings")?.querySelectorAll("small, output") ?? [])]
        .map((element) => element.getBoundingClientRect().toJSON())
        .filter((bounds) => bounds.width > 0 && bounds.height > 0);
    });
    for (let first = 0; first < searchNotes.length; first += 1) {
      for (let second = first + 1; second < searchNotes.length; second += 1) {
        const a = searchNotes[first]!;
        const b = searchNotes[second]!;
        const intersects =
          a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
        expect(intersects, "联网搜索说明文字不能重叠：" + JSON.stringify({ a, b })).toBe(false);
      }
    }

    await navigation.getByRole("button", { name: "服务与备份", exact: true }).click();
    const serviceHeadingGaps = await page.evaluate(() => {
      const root = document.querySelector<HTMLElement>("#root")?.shadowRoot ?? document;
      const headings = [
        ...root.querySelectorAll<HTMLElement>(
          '[data-settings-section="services"] .wa-service-stack > [data-settings-section="apps-runtime"] .wa-section-heading, [data-settings-section="services"] .wa-service-stack > .wa-service-box .wa-service-title, [data-settings-section="services"] .wa-service-stack > .wa-shared-store-manager .wa-shared-store-heading',
        ),
      ].map((element) => element.getBoundingClientRect());
      return headings
        .slice(1)
        .map((bounds, index) => bounds.top - (headings[index]?.bottom ?? bounds.top));
    });
    expect(serviceHeadingGaps.length).toBeGreaterThanOrEqual(3);
    for (const gap of serviceHeadingGaps) expect(gap).toBeGreaterThanOrEqual(24);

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
