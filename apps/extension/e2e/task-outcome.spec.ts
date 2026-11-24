import { PRODUCT_NAME } from "@web-assist/brand";
import { expect, test } from "./fixtures/extension";

test("keeps completion criteria out of the page conversation at 390px and 320px", async ({
  extension,
}) => {
  const page = extension.page;
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();

  const conversation = page.getByRole("region", { name: `${PRODUCT_NAME} 对话` });
  await expect(conversation).toBeVisible();
  // The removed editor owned three action buttons (add, save, evaluate); these must stay absent.
  await expect(page.getByText("高级 · 完成标准", { exact: true })).toHaveCount(0);
  await expect(page.locator(".wa-task-verification")).toHaveCount(0);

  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    const layout = await conversation.evaluate((element) => {
      const panel = element.closest<HTMLElement>(".wa-page-panel");
      const header = element.querySelector<HTMLElement>(".wa-chat-header");
      const composer = element.querySelector<HTMLElement>(".wa-chat-composer-slot");
      const overlaps = (container: HTMLElement | null) => {
        const controls = [...(container?.querySelectorAll<HTMLElement>("button") ?? [])]
          .filter((button) => button.getClientRects().length > 0)
          .map((button) => {
            const { left, right, top, bottom } = button.getBoundingClientRect();
            return { left, right, top, bottom };
          });
        return controls.some((left, index) =>
          controls
            .slice(index + 1)
            .some(
              (right) =>
                Math.min(left.right, right.right) - Math.max(left.left, right.left) > 1 &&
                Math.min(left.bottom, right.bottom) - Math.max(left.top, right.top) > 1,
            ),
        );
      };
      return {
        viewportFits: document.documentElement.scrollWidth <= innerWidth,
        panelFits: Boolean(panel && panel.scrollWidth <= panel.clientWidth + 1),
        headerFits: Boolean(header && header.scrollWidth <= header.clientWidth + 1),
        composerFits: Boolean(composer && composer.scrollWidth <= composer.clientWidth + 1),
        headerControlsOverlap: overlaps(header),
        composerControlsOverlap: overlaps(composer),
      };
    });
    expect(layout, `page Agent layout at ${width}px`).toEqual({
      viewportFits: true,
      panelFits: true,
      headerFits: true,
      composerFits: true,
      headerControlsOverlap: false,
      composerControlsOverlap: false,
    });
  }
});

test("does not render completion criteria in the extension side panel", async ({ extension }) => {
  const sidepanel = await extension.openExtensionPage("sidepanel.html");
  try {
    await sidepanel.setViewportSize({ width: 320, height: 820 });
    await expect(sidepanel.getByRole("region", { name: `${PRODUCT_NAME} 对话` })).toBeVisible();
    await expect(sidepanel.getByText("高级 · 完成标准", { exact: true })).toHaveCount(0);
    await expect(sidepanel.locator(".wa-task-verification")).toHaveCount(0);
  } finally {
    await sidepanel.close();
  }
});
