import type { Locator } from "@playwright/test";

export async function selectOption(control: Locator, value: string) {
  await control.click();
  const options = control.page().getByRole("option");
  for (let index = 0; index < (await options.count()); index += 1) {
    const option = options.nth(index);
    if ((await option.getAttribute("data-value")) === value) {
      await option.click();
      return;
    }
  }
  throw new Error(`Missing select option: ${value}`);
}
