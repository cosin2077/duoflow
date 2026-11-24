import { PRODUCT_NAME } from "@web-assist/brand";
import { expect, test } from "./fixtures/extension";
import { reserveRegionAcceptanceRunner } from "./fixtures/region-runner";

const acceptanceBackend = process.env.WEB_ASSIST_E2E_EXTENSION_PATH?.endsWith("chrome-mv3-dev")
  ? "playwright-live-wxt-dev"
  : "playwright-live-wxt-production";

test.beforeEach(async ({ extension }) => {
  const check = await reserveRegionAcceptanceRunner(extension, acceptanceBackend);
  await check();
});

test("inserts sanitized HTML only after approval and cleans it up when its run stops", async ({
  extension,
  providerServer,
}) => {
  await extension.configureProvider(providerServer.primaryUrl);
  const snapshot = await extension.rpc<{
    capabilities: Record<string, unknown>;
    agent: Record<string, unknown>;
  }>("settings.get", {});
  await extension.rpc("settings.capabilities.save", {
    settings: { ...snapshot.capabilities, domToolsEnabled: true },
  });
  await extension.rpc("settings.agent.save", {
    settings: {
      ...snapshot.agent,
      executionMode: "guarded",
      defaultConversationExecutionMode: "guarded",
      fullAccessEnabled: false,
    },
  });

  const marker = `dom-edit-${crypto.randomUUID()}`;
  const completed = Promise.withResolvers<void>();
  providerServer.agentResponder = ({ prompt, messages }) => {
    if (prompt !== "DOM_EDIT_SANITIZE") return undefined;
    const user = messages.findLastIndex(
      (message) => message.role === "user" && message.content === prompt,
    );
    const results = messages.slice(user + 1).filter(({ role }) => role === "tool");
    if (results.length === 0) {
      return {
        name: "add_element",
        args: {
          html:
            `<section id="${marker}"><script>document.body.dataset.domEditInjected='${marker}'</script>` +
            `<p>safe-${marker}</p><a id="${marker}-link" href="javascript:alert(1)" onclick="alert(1)">blocked</a>` +
            `<img id="${marker}-raster" src="data:image/png;base64,iVBORw0KGgo=">` +
            `<img id="${marker}-vector" src="data:image/svg+xml,%3Csvg%3E"></section>`,
          position: "append",
        },
      };
    }
    completed.resolve();
    return { hold: true, progress: "Checking the sanitized page modification" };
  };

  try {
    await extension.page.goto(`${providerServer.primaryUrl}/basic`);
    await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
    await extension.page
      .getByRole("combobox", { name: "给 Agent 的指令" })
      .fill("DOM_EDIT_SANITIZE");
    await extension.page.getByRole("button", { name: "发送指令" }).click();

    await expect(extension.page.getByRole("button", { name: "批准并继续" })).toBeVisible();
    await extension.page.getByRole("button", { name: "批准并继续" }).click();
    await expect
      .poll(async () =>
        (await extension.toolCalls("add_element")).some(({ status }) => status === "committed"),
      )
      .toBe(true);
    await completed.promise;

    const inserted = await extension.page.evaluate((marker) => {
      const section = document.getElementById(marker);
      const link = document.getElementById(`${marker}-link`);
      const raster = document.getElementById(`${marker}-raster`);
      const vector = document.getElementById(`${marker}-vector`);
      return {
        text: section?.textContent ?? "",
        scriptCount: section?.querySelectorAll("script").length ?? 0,
        linkHref: link?.getAttribute("href") ?? null,
        linkOnclick: link?.hasAttribute("onclick") ?? false,
        rasterSource: raster?.getAttribute("src") ?? null,
        vectorSource: vector?.getAttribute("src") ?? null,
        executedMarker: document.body.dataset.domEditInjected ?? null,
      };
    }, marker);
    expect(inserted).toEqual({
      text: `safe-${marker}blocked`,
      scriptCount: 0,
      linkHref: null,
      linkOnclick: false,
      rasterSource: "data:image/png;base64,iVBORw0KGgo=",
      vectorSource: null,
      executedMarker: null,
    });

    await extension.page.getByRole("button", { name: "停止任务", exact: true }).click();
    await extension.page
      .getByRole("alertdialog", { name: "停止当前任务？" })
      .getByRole("button", { name: "确认停止", exact: true })
      .click();
    await expect(extension.page.locator(`#${marker}`)).toHaveCount(0);
  } finally {
    delete providerServer.agentResponder;
  }
});
