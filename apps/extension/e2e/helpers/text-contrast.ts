import { expect, type Locator } from "@playwright/test";

/** Measure the rendered foreground against all composited ancestor backgrounds. */
export async function textContrast(target: Locator) {
  await expect(target).toBeVisible();
  return target.evaluate((element) => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 1;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) throw new Error("Canvas colors unavailable");
    const ancestors: Element[] = [];
    for (let node: Element | null = element; node; ) {
      ancestors.unshift(node);
      const root = node.getRootNode();
      node = node.parentElement ?? (root instanceof ShadowRoot ? root.host : null);
    }
    context.fillStyle = "white";
    context.fillRect(0, 0, 1, 1);
    for (const node of ancestors) {
      context.fillStyle = getComputedStyle(node).backgroundColor;
      context.fillRect(0, 0, 1, 1);
    }
    const background = [...context.getImageData(0, 0, 1, 1).data];
    const color = getComputedStyle(element).color;
    context.fillStyle = color;
    context.fillRect(0, 0, 1, 1);
    const foreground = [...context.getImageData(0, 0, 1, 1).data];
    const weights = [0.2126, 0.7152, 0.0722];
    const luminance = (rgb: number[]) =>
      rgb.slice(0, 3).reduce((sum, channel, index) => {
        const value = channel / 255;
        const linear = value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
        return sum + linear * (weights[index] ?? 0);
      }, 0);
    const bg = luminance(background);
    const fg = luminance(foreground);
    return {
      text: element.textContent,
      color,
      background,
      ratio: (Math.max(bg, fg) + 0.05) / (Math.min(bg, fg) + 0.05),
    };
  });
}
