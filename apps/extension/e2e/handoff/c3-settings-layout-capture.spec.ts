/**
 * HANDOFF AUXILIARY CAPTURE — not part of the default Playwright gate.
 *
 * Temporary C3/C4 layout capture for Side execution-mode geometry
 * (320–600 light/dark) and narrow Options interaction / Agent evidence.
 * Later used for C4-A 23 shots (including 1024 transport). Kept in the
 * branch so later acceptance agents can rerun it without a VPS-only
 * untracked copy. Playwright `testIgnore` excludes `e2e/handoff/**`.
 *
 * Default output path is `/root/worktrees/t98-shots/t116/C4-A-shots`.
 * Existing shots: box `/workspace/t116/C4-A-shots/` and the same VPS
 * directory. Do not commit generated PNG/tarball output with this helper.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "../fixtures/extension";

const output = "/root/worktrees/t98-shots/t116/C4-A-shots";

test("capture C3 Side execution and narrow Options layout evidence", async ({ extension }) => {
  test.setTimeout(240_000);
  await mkdir(output, { recursive: true });
  const records: Array<Record<string, string | number>> = [];

  const side = await extension.openExtensionPage("sidepanel.html");
  await side.getByRole("button", { name: "更多对话操作" }).click();
  await side.getByRole("menuitem", { name: "设置", exact: true }).click();
  await side
    .getByRole("navigation", { name: "设置分类" })
    .getByRole("button", { name: "Agent 与安全", exact: true })
    .click();

  for (const width of [320, 340, 360, 380, 400, 440, 600]) {
    await side.setViewportSize({ width, height: 900 });
    for (const theme of ["light", "dark"] as const) {
      await side.emulateMedia({ colorScheme: theme });
      const field = side.locator(
        '.wa-set-body:not([hidden]) .wa-set-field[data-settings-label="工具执行模式"]',
      );
      await expect(field).toBeVisible();
      const label = field.locator(".wa-set-field-head > label");
      const labelBox = await label.boundingBox();
      const segments = field.locator(".wa-sidepanel-execution-segments");
      const segmentBox = await segments.boundingBox();
      expect(labelBox).not.toBeNull();
      expect(segmentBox).not.toBeNull();
      expect(labelBox!.height).toBeLessThanOrEqual(24);
      expect(segmentBox!.y).toBeGreaterThanOrEqual(labelBox!.y + labelBox!.height);
      const buttons = segments.getByRole("button");
      await expect(buttons).toHaveCount(3);
      for (let index = 0; index < 3; index += 1) {
        const button = buttons.nth(index);
        await expect(button).toBeVisible();
        await expect(button).toBeEnabled();
        const box = await button.boundingBox();
        expect(box?.width ?? 0).toBeGreaterThanOrEqual(60);
        expect(box?.height ?? 0).toBeGreaterThanOrEqual(28);
        const hitsButton = await button.evaluate((element) => {
          const rect = element.getBoundingClientRect();
          const root = element.getRootNode();
          const hit =
            root instanceof ShadowRoot
              ? root.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)
              : null;
          return hit === element || (hit instanceof Node && element.contains(hit));
        });
        expect(hitsButton).toBe(true);
      }

      const footer = side.getByRole("status");
      const footerText = (await footer.innerText()).replace(/\s+/gu, " ").trim();
      expect(footerText).not.toContain("更改会自动保存");
      expect(footerText.match(/自动保存|正在保存|已保存|保存失败/gu) ?? []).toHaveLength(1);

      const root = await side.locator(".wa-set-layout").boundingBox();
      const clientWidth = await side.evaluate(() => document.documentElement.clientWidth);
      const measured = Math.round(root?.width ?? 0);
      const file = `side-${measured}-${theme}-agent.png`;
      await side.screenshot({ path: join(output, file), animations: "disabled" });
      records.push({
        file,
        requestedWidth: width,
        clientWidth,
        rootWidth: root?.width ?? 0,
        theme,
        executionLabelHeight: labelBox!.height,
        executionControlWidth: segmentBox!.width,
        saveCopy: footerText,
      });
    }
  }
  await side.close();

  const options = await extension.openExtensionPage("options.html");
  const navigation = options.getByRole("navigation", { name: "设置分类" });
  for (const width of [320, 360, 390]) {
    await options.setViewportSize({ width, height: 1000 });
    for (const theme of ["light", "dark"] as const) {
      await options.emulateMedia({ colorScheme: theme });
      await navigation.getByRole("button", { name: "交互", exact: true }).click();
      const root = await options.locator(".wa-settings-view").boundingBox();
      const clientWidth = await options.evaluate(() => document.documentElement.clientWidth);
      const file = `options-${Math.round(root?.width ?? 0)}-${theme}-interaction.png`;
      await options.screenshot({ path: join(output, file), animations: "disabled" });
      records.push({
        file,
        requestedWidth: width,
        clientWidth,
        rootWidth: root?.width ?? 0,
        theme,
      });
    }
  }
  await options.setViewportSize({ width: 320, height: 1000 });
  await options.emulateMedia({ colorScheme: "light" });
  await navigation.getByRole("button", { name: "Agent 与安全", exact: true }).click();
  const agentRoot = await options.locator(".wa-settings-view").boundingBox();
  const agentFile = `options-${Math.round(agentRoot?.width ?? 0)}-light-agent.png`;
  await options.screenshot({ path: join(output, agentFile), animations: "disabled" });
  records.push({
    file: agentFile,
    requestedWidth: 320,
    clientWidth: await options.evaluate(() => document.documentElement.clientWidth),
    rootWidth: agentRoot?.width ?? 0,
    theme: "light",
  });
  await options.setViewportSize({ width: 1024, height: 1000 });
  await options.getByRole("checkbox", { name: "显示高级选项" }).check();
  for (const theme of ["light", "dark"] as const) {
    await options.emulateMedia({ colorScheme: theme });
    const transport = options.locator(
      '.wa-capability-transport-control [aria-label="LLM 请求通道"]',
    );
    const pin = options.locator(".wa-capability-transport-indicator");
    await expect(transport).toBeVisible();
    const [selectBox, pinBox] = await Promise.all([transport.boundingBox(), pin.boundingBox()]);
    expect(selectBox).not.toBeNull();
    expect(pinBox).not.toBeNull();
    const arrowClearance = selectBox!.x + selectBox!.width - pinBox!.x - pinBox!.width;
    expect(arrowClearance).toBeGreaterThanOrEqual(24);
    const root = await options.locator(".wa-settings-view").boundingBox();
    const clientWidth = await options.evaluate(() => document.documentElement.clientWidth);
    const file = `options-${Math.round(root?.width ?? 0)}-${theme}-transport-agent.png`;
    await options.screenshot({ path: join(output, file), animations: "disabled", fullPage: true });
    records.push({
      file,
      requestedWidth: 1024,
      clientWidth,
      rootWidth: root?.width ?? 0,
      theme,
      arrowClearance,
    });
  }
  await writeFile(
    join(output, "index.md"),
    `# C4-A settings layout captures\n\n| File | Requested | clientWidth | settings root | Theme | Measured detail |\n|---|---:|---:|---:|---|---|\n${records.map((item) => `| ${item.file} | ${item.requestedWidth} | ${item.clientWidth} | ${Number(item.rootWidth).toFixed(1)} | ${item.theme} | ${item.executionLabelHeight === undefined ? (item.arrowClearance === undefined ? "Options responsive layout" : `transport arrow clearance ${item.arrowClearance}px`) : `execution label ${item.executionLabelHeight}px; segments ${item.executionControlWidth}px; save ${item.saveCopy}`} |`).join("\n")}\n`,
  );
});
