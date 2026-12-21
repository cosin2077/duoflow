import { buildMinimalPdfBytes } from "../tests/pdf-fixture";
import { expect, test } from "./fixtures/extension";
import { regionAcceptanceBackend, reserveRegionAcceptanceRunner } from "./fixtures/region-runner";

test("PDF upload extracts column order locally and shows draft and sent status", async ({
  extension,
  providerServer,
}, testInfo) => {
  const check = await reserveRegionAcceptanceRunner(extension, regionAcceptanceBackend());
  await check();
  await extension.configureProvider(providerServer.primaryUrl);
  const panel = await extension.openExtensionPage("sidepanel.html");
  await extension.page.bringToFront();
  await panel.setViewportSize({ width: 320, height: 740 });
  const input = panel.locator('.wa-composer input[type="file"]');
  await input.setInputFiles([
    {
      name: "产品工程师个人简历-最新版.pdf",
      mimeType: "application/pdf",
      buffer: Buffer.from(buildMinimalPdfBytes("", true)),
    },
    {
      name: "扫描件.pdf",
      mimeType: "application/pdf",
      buffer: Buffer.from(buildMinimalPdfBytes("")),
    },
    { name: "损坏.pdf", mimeType: "application/pdf", buffer: Buffer.from("broken") },
  ]);
  const tray = panel.locator(".wa-attachment-tray");
  await expect(tray.getByText("已提取 1 页")).toBeVisible();
  await expect(tray.getByText("未提取到文字")).toBeVisible();
  await expect(tray.getByText("PDF 解析失败")).toBeVisible();
  for (const colorScheme of ["light", "dark"] as const) {
    await panel.emulateMedia({ colorScheme });
    await expect
      .poll(() => tray.evaluate((el) => el.scrollWidth - el.clientWidth))
      .toBeLessThanOrEqual(1);
    await panel.screenshot({ path: testInfo.outputPath(`pdf-${colorScheme}.png`) });
  }
  await check();
  for (const name of ["扫描件.pdf", "损坏.pdf"])
    await panel.getByRole("button", { name: "移除附件 " + name }).click();
  await panel.getByRole("combobox", { name: "给 Agent 的指令" }).fill("概括这份简历");
  await panel.getByRole("button", { name: "发送指令", exact: true }).click();
  await expect
    .poll(() => JSON.stringify(providerServer.modelRequestBodies))
    .toContain("Project Orion 2026");
  const body = JSON.stringify(providerServer.modelRequestBodies);
  expect(body).toMatch(/Skills.*TypeScript.*Experience.*Project Orion 2026/u);
  expect(body).toContain("产品经理");
  expect(body).toContain("read_pdf_attachment");
  await expect(
    panel.locator(".wa-message-attachment-preview").getByText("已提取 1 页"),
  ).toBeVisible();
  await expect.poll(() => extension.runStatuses()).toContain("completed");
  await panel.screenshot({ path: testInfo.outputPath("pdf-sent.png") });
  const fileRef = body.match(/fileRef=(artifact_[a-f0-9-]+)/u)?.[1];
  expect(fileRef).toBeTruthy();
  const name = "read_pdf_attachment";
  const observations: string[] = [];
  providerServer.agentResponder = ({ messages }) => {
    const user = messages.findLastIndex(
      (m) => m.role === "user" && String(m.content).includes("再次读取"),
    );
    if (user < 0) return undefined;
    const results = messages.slice(user + 1).filter((m) => m.role === "tool");
    if (!results.length) return { name: "search_tools", args: { query: name } };
    observations.push(String(results.at(-1)?.content));
    if (results.length === 1)
      return { name: "call_tool", args: { name, arguments: { fileRef, query: "orion" } } };
    if (results.length === 2)
      return { name: "call_tool", args: { name, arguments: { fileRef, page: 1 } } };
    return { content: "已完成附件复查" };
  };
  await check();
  await panel
    .getByRole("combobox", { name: "给 Agent 的指令" })
    .fill("再次读取简历，查询 Orion 并核对第一页");
  await panel.getByRole("button", { name: "发送指令", exact: true }).click();
  await expect.poll(() => observations.length).toBeGreaterThanOrEqual(3);
  expect(observations[1]).toContain("snippet");
  expect(observations[1]).toContain("Project Orion 2026");
  expect(observations[2]).toContain("TypeScript");
});
