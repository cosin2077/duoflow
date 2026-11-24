import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { expect, test } from "./fixtures/extension";
import { openOptionsCategory } from "./fixtures/options-navigation";

test("parses, saves, rotates, and reveals AnySearch keys at responsive widths", async ({
  extension,
}) => {
  const options = await extension.openExtensionPage("options.html");
  await openOptionsCategory(options, "模型");
  await options.getByRole("checkbox", { name: "显示高级选项" }).check();
  const group = options.getByRole("group", { name: "联网搜索" });
  await group.getByRole("radio", { name: "AnySearch" }).check();
  const keyInput = group.getByLabel("搜索 API Key", { exact: true });
  const keyValue = "fixture-key-one; fixture-key-one\nfixture-key-two,,";
  await keyInput.fill(keyValue);
  await expect(group.getByText("已识别 2 个 Key · 忽略 2 个空项 · 去重 1 项")).toBeVisible();
  await keyInput.blur();
  await expect
    .poll(
      async () =>
        (await extension.rpc<{ services: { search: { apiKey: string } } }>("settings.get", {}))
          .services.search.apiKey,
    )
    .toBe(keyValue);

  const authorizations: string[] = [];
  await options.route("https://api.anysearch.com/v1/search", async (route) => {
    const authorization = route.request().headers().authorization ?? "";
    authorizations.push(authorization);
    if (authorization === "Bearer fixture-key-one") {
      await route.fulfill({ status: 401, body: "invalid key" });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ data: { results: [] } }),
    });
  });
  await group.getByRole("button", { name: "测试搜索" }).click();
  await expect(group.getByRole("status")).toContainText("搜索可用");
  expect(authorizations).toEqual(["Bearer fixture-key-one", "Bearer fixture-key-two"]);

  const outputDir = resolve(process.cwd(), "../../docs/reviews/fix-anysearch");
  await mkdir(outputDir, { recursive: true });
  await options.reload();
  await openOptionsCategory(options, "模型");
  await options.getByRole("checkbox", { name: "显示高级选项" }).check();
  const reloadedGroup = options.getByRole("group", { name: "联网搜索" });
  const reloadedKey = reloadedGroup.getByLabel("搜索 API Key", { exact: true });
  await expect(reloadedKey).toHaveValue(keyValue);
  await expect(reloadedKey).toHaveAttribute("spellcheck", "false");
  await reloadedGroup.getByRole("button", { name: "显示 搜索 API Key" }).click();
  await expect(reloadedKey).not.toHaveClass(/wa-secret-textarea-masked/);

  for (const [width, height, name] of [
    [320, 900, "anysearch-keys-320.png"],
    [400, 900, "anysearch-keys-400.png"],
    [1920, 1080, "anysearch-keys-maximized.png"],
  ] as const) {
    await options.setViewportSize({ width, height });
    await reloadedGroup.scrollIntoViewIfNeeded();
    const textInset = await reloadedKey.evaluate((textarea) => {
      const button = textarea.parentElement?.querySelector("button");
      if (!button) throw new Error("Key visibility button is missing");
      const input = textarea.getBoundingClientRect();
      const reveal = button.getBoundingClientRect();
      return {
        rightPadding: Number.parseFloat(getComputedStyle(textarea).paddingRight),
        buttonWidth: reveal.width,
        rightInset: input.right - reveal.right,
      };
    });
    expect(textInset.rightPadding).toBeGreaterThanOrEqual(
      textInset.buttonWidth + textInset.rightInset,
    );
    await expect
      .poll(() => reloadedGroup.evaluate((element) => element.scrollWidth <= element.clientWidth))
      .toBe(true);
    await reloadedGroup.screenshot({ path: resolve(outputDir, name) });
  }

  await reloadedKey.fill("");
  await reloadedKey.blur();
  await expect
    .poll(
      async () =>
        (await extension.rpc<{ services: { search: { apiKey: string } } }>("settings.get", {}))
          .services.search.apiKey,
    )
    .toBe("");
  await expect(reloadedGroup.getByRole("button", { name: "测试搜索" })).toBeDisabled();
  await reloadedGroup.screenshot({ path: resolve(outputDir, "anysearch-keys-cleared.png") });
  await options.close();
});
