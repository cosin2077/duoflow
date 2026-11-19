import { expect, test } from "./fixtures/extension";
import { isolateSidepanelEditorPort } from "./fixtures/sidepanel-editor";

const reply = "已查看该截图。这是页面总览。";

const PROBES = [
  ["header title", ".wa-chat-header h1"],
  ["header button", ".wa-chat-header .wa-header-button"],
  ["assistant body", ".wa-message-assistant .wa-message-content-inner"],
  ["user bubble", ".wa-message-user .wa-message-bubble"],
  ["message action", ".wa-message-actions button"],
  ["composer textarea", ".wa-composer-card textarea"],
  ["permission label", ".wa-r9-permission-label"],
  ["send button", ".wa-send-button"],
  ["attach button", ".wa-attach-button"],
] as const satisfies readonly (readonly [string, string])[];

type Row = { name: string; fs?: string; lh?: string; w?: number; h?: number };

/** Reads the probe table out of a document, returning only entries that resolved. */
const readRows = (scope: ParentNode | null, probes: readonly (readonly [string, string])[]): Row[] =>
  probes.flatMap(([name, selector]) => {
    const el = scope?.querySelector<HTMLElement>(selector) ?? null;
    if (!el) return [];
    const cs = getComputedStyle(el);
    const rect = el.getBoundingClientRect();
    return [
      { name, fs: cs.fontSize, lh: cs.lineHeight, w: Math.round(rect.width), h: Math.round(rect.height) },
    ];
  });

/**
 * The two chat surfaces are the same product in the same window, so they must share one type and
 * control scale (docs/design/ui-scale.md). These values are pinned exactly: a regression back to
 * 13px body text or a 32px message-action row fails here rather than shipping.
 */
test("side panel and page chat share one type and control scale", async ({
  extension,
  providerServer,
}) => {
  await extension.configureProvider(providerServer.primaryUrl);
  providerServer.agentResponder = () => ({ content: reply });

  const page = extension.page;
  await page.setViewportSize({ width: 1400, height: 950 });
  await page.goto(`${providerServer.primaryUrl}/basic`);
  await page.getByRole("button", { name: "打开 Web Assist" }).waitFor();
  await page.keyboard.press("x");
  const panel = page.getByRole("dialog", { name: "Web Assist 面板" });
  await expect(panel).toBeVisible();
  await panel.getByRole("combobox", { name: "给 Agent 的指令" }).fill("总结");
  await panel.getByRole("button", { name: "发送指令" }).click();
  await expect(panel.getByText(reply)).toBeVisible();
  const pageRows = await panel.evaluate(readRows, PROBES);

  await page.bringToFront();
  await isolateSidepanelEditorPort(page);
  const side = await extension.openExtensionPage("sidepanel.html");
  await side.setViewportSize({ width: 400, height: 950 });
  await expect(side.locator(".wa-composer-card")).toBeVisible();
  await side.getByRole("combobox", { name: "给 Agent 的指令" }).fill("总结");
  await side.getByRole("button", { name: "发送指令" }).click();
  await expect(side.getByText(reply)).toBeVisible();
  const sideRows = await side.evaluate((probes) => {
    const shadow = document.querySelector<HTMLElement>("#root")?.shadowRoot ?? null;
    const rows: Row[] = [];
    for (const [name, selector] of probes as unknown as [string, string][]) {
      const el = shadow?.querySelector<HTMLElement>(selector) ?? null;
      if (!el) continue;
      const cs = getComputedStyle(el);
      const rect = el.getBoundingClientRect();
      rows.push({
        name,
        fs: cs.fontSize,
        lh: cs.lineHeight,
        w: Math.round(rect.width),
        h: Math.round(rect.height),
      });
    }
    return rows;
  }, PROBES);

  const at = (rows: Row[], name: string) => rows.find((row) => row.name === name);
  // Body and input text: the readable floor on both surfaces.
  for (const rows of [pageRows, sideRows]) {
    expect(at(rows, "assistant body")?.fs).toBe("14px");
    expect(at(rows, "user bubble")?.fs).toBe("14px");
    expect(at(rows, "composer textarea")?.fs).toBe("14px");
    expect(at(rows, "permission label")?.fs).toBe("12px");
    expect(at(rows, "message action")?.w).toBe(36);
    expect(at(rows, "attach button")?.w).toBe(34);
  }
  // The header title is one size across surfaces.
  expect(at(pageRows, "header title")?.fs).toBe(at(sideRows, "header title")?.fs);

  await side.close();
});
