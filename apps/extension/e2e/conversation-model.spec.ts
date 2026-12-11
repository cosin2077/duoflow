import { PRODUCT_NAME } from "@duoflow/brand";
import { expect, test } from "./fixtures/extension";
import { regionAcceptanceBackend, reserveRegionAcceptanceRunner } from "./fixtures/region-runner";

test("sets and clears the persisted conversation model without sending slash commands to the provider", async ({
  extension,
  providerServer,
}) => {
  const check = await reserveRegionAcceptanceRunner(extension, regionAcceptanceBackend());
  await check();
  await extension.configureProvider(providerServer.primaryUrl);
  await check();
  providerServer.agentResponder = ({ prompt }) =>
    prompt.startsWith("MODEL_") ? { content: `done ${prompt}` } : undefined;
  const page = extension.page;
  const requestFor = (prompt: string) =>
    providerServer.modelRequestBodies
      .map((row) => row.body as { model?: string; messages?: Array<{ content?: unknown }> })
      .find((body) => body.messages?.some((message) => message.content === prompt));
  try {
    await page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
    await check();
    const input = page.getByRole("combobox", { name: "给 Agent 的指令" });
    const submit = async (text: string) => {
      await input.fill(text);
      await page.getByRole("button", { name: "发送指令" }).click();
      await check();
    };
    await submit("MODEL_FIRST");
    await expect(page.getByText("done MODEL_FIRST", { exact: true })).toBeVisible();
    const defaultModel = requestFor("MODEL_FIRST")?.model;
    expect(defaultModel).toBeTruthy();
    await submit("/model next-model");
    await expect(input).toHaveValue("");
    await submit("MODEL_NEXT");
    await expect(page.getByText("done MODEL_NEXT", { exact: true })).toBeVisible();
    expect(requestFor("MODEL_NEXT")?.model).toBe("next-model");
    await page.reload();
    await page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
    await submit("/model");
    await expect(page.getByText(/当前会话模型：next-model/u)).toBeVisible();
    await expect(input).toHaveValue("");
    await submit("/model --clear");
    await expect(input).toHaveValue("");
    await submit("MODEL_DEFAULT");
    await expect(page.getByText("done MODEL_DEFAULT", { exact: true })).toBeVisible();
    expect(requestFor("MODEL_DEFAULT")?.model).toBe(defaultModel);
    expect(
      providerServer.modelRequestBodies.some((row) =>
        JSON.stringify(row.body).includes('"content":"/model'),
      ),
    ).toBe(false);
  } finally {
    delete providerServer.agentResponder;
  }
});

test("sidepanel model & reasoning picker fetches /models, stays anchored in a long conversation, and forwards payloads", async ({
  extension,
  providerServer,
}) => {
  test.setTimeout(120_000);
  await extension.configureProvider(providerServer.primaryUrl);
  providerServer.agentResponder = ({ prompt }) =>
    prompt.startsWith("LONG_") || prompt.startsWith("EFFORT_")
      ? {
          content:
            `Reply for ${prompt}\n\n` +
            Array.from(
              { length: 6 },
              (_, i) => `- Detail item ${i + 1}: verified long conversation layout stability.`,
            ).join("\n"),
        }
      : undefined;

  const requestFor = (prompt: string) =>
    providerServer.modelRequestBodies
      .map(
        (row) =>
          row.body as {
            model?: string;
            reasoning_effort?: string;
            thinking?: { type?: string };
            messages?: Array<{ content?: unknown }>;
          },
      )
      .find((body) => body.messages?.some((message) => message.content === prompt));

  try {
    const panel = await extension.openExtensionPage("sidepanel.html");
    await panel.setViewportSize({ width: 400, height: 760 });
    const input = panel.getByRole("combobox", { name: "给 Agent 的指令" });
    await expect(input).toBeVisible();

    const sendTurn = async (prompt: string) => {
      await input.fill(prompt);
      await panel.getByRole("button", { name: "发送指令" }).click();
      await expect(panel.getByText(`Reply for ${prompt}`, { exact: false })).toBeVisible({
        timeout: 15_000,
      });
    };

    // Build a long conversation so the message list genuinely overflows and scrolls.
    for (let i = 1; i <= 6; i += 1) {
      await sendTurn(`LONG_TURN_${i}`);
    }

    const scrollMetrics = await panel.evaluate(() => {
      const root = document.querySelector("#root")?.shadowRoot;
      const scroller = root?.querySelector<HTMLElement>(".wa-message-scroll");
      return {
        scrollHeight: scroller?.scrollHeight ?? 0,
        clientHeight: scroller?.clientHeight ?? 0,
      };
    });
    expect(scrollMetrics.scrollHeight).toBeGreaterThan(scrollMetrics.clientHeight + 200);

    // Scroll to the middle of the long conversation, then open the model picker.
    await panel.evaluate(() => {
      const root = document.querySelector("#root")?.shadowRoot;
      const scroller = root?.querySelector<HTMLElement>(".wa-message-scroll");
      if (scroller) scroller.scrollTop = Math.floor(scroller.scrollHeight / 2);
    });

    const trigger = panel.locator(".wa-model-trigger");
    await expect(trigger).toBeVisible();
    await trigger.click();

    const popover = panel.locator(".wa-model-popover");
    await expect(popover).toBeVisible();

    // Verify remote models from GET /v1/models loaded.
    await expect(popover.getByRole("option", { name: "claude-sonnet-4" })).toBeVisible();
    await expect(popover.getByRole("option", { name: "gemini-2.5-pro" })).toBeVisible();

    // Verify popover geometry: strictly inside viewport and anchored above the trigger.
    const boxes = await panel.evaluate(() => {
      const root = document.querySelector("#root")?.shadowRoot;
      const trig = root?.querySelector<HTMLElement>(".wa-model-trigger")?.getBoundingClientRect();
      const pop = root?.querySelector<HTMLElement>(".wa-model-popover")?.getBoundingClientRect();
      return {
        viewport: { width: window.innerWidth, height: window.innerHeight },
        trigger: trig
          ? { top: trig.top, bottom: trig.bottom, left: trig.left, right: trig.right }
          : null,
        popover: pop
          ? { top: pop.top, bottom: pop.bottom, left: pop.left, right: pop.right }
          : null,
      };
    });
    expect(boxes.trigger).not.toBeNull();
    expect(boxes.popover).not.toBeNull();
    expect(boxes.popover!.left).toBeGreaterThanOrEqual(4);
    expect(boxes.popover!.right).toBeLessThanOrEqual(boxes.viewport.width - 4);
    expect(boxes.popover!.top).toBeGreaterThanOrEqual(4);
    expect(boxes.popover!.bottom).toBeLessThanOrEqual(boxes.trigger!.top + 2);

    // Search filters the model list.
    const search = popover.getByPlaceholder("搜索模型或输入自定义 ID...");
    await search.fill("claude");
    await expect(popover.getByRole("option", { name: "claude-sonnet-4" })).toBeVisible();
    await expect(popover.getByRole("option", { name: "gemini-2.5-pro" })).toHaveCount(0);

    // Select model and verify it pins under 最近使用.
    await popover.getByRole("option", { name: "claude-sonnet-4" }).click();
    await expect(popover.getByText("最近使用")).toBeVisible();
    await expect(trigger).toContainText("claude-sonnet-4");

    // Select reasoning effort = high, verify pressed state & badge.
    const highRadio = popover.getByRole("button", { name: "高" });
    await highRadio.click();
    await expect(highRadio).toHaveAttribute("aria-pressed", "true");
    await expect(trigger).toContainText("高");

    // Verify trigger internals at both 400px and narrow 360px:
    // model label stays readable and chevron never overflows the trigger border.
    for (const { width, minLabelWidth } of [
      { width: 400, minLabelWidth: 50 },
      { width: 360, minLabelWidth: 24 },
    ]) {
      await panel.setViewportSize({ width, height: 760 });
      const triggerBoxes = await panel.evaluate(() => {
        const root = document.querySelector("#root")?.shadowRoot;
        const trig = root?.querySelector<HTMLElement>(".wa-model-trigger");
        const label = trig?.querySelector<HTMLElement>(".wa-model-trigger-label");
        const chevron = trig?.querySelector<SVGElement>("svg");
        const tr = trig?.getBoundingClientRect();
        const lr = label?.getBoundingClientRect();
        const cr = chevron?.getBoundingClientRect();
        return {
          trigger: tr
            ? { left: tr.left, right: tr.right, width: tr.width, height: tr.height }
            : null,
          labelWidth: lr?.width ?? 0,
          chevronRight: cr?.right ?? 0,
        };
      });
      expect(triggerBoxes.trigger).not.toBeNull();
      expect(triggerBoxes.labelWidth).toBeGreaterThanOrEqual(minLabelWidth);
      expect(triggerBoxes.chevronRight).toBeLessThanOrEqual(triggerBoxes.trigger!.right - 2);
    }
    await panel.setViewportSize({ width: 400, height: 760 });

    // Optional visual capture when MODEL_PICKER_SCREENSHOT_DIR is set.
    const shotDir = process.env.MODEL_PICKER_SCREENSHOT_DIR;
    if (shotDir) {
      await panel.screenshot({ path: `${shotDir}/model-popover-open.png` });
    }

    // Close popover with Escape and verify trigger screenshot (400px + narrow 360px).
    await panel.keyboard.press("Escape");
    await expect(popover).toHaveCount(0);
    if (shotDir) {
      await panel.screenshot({ path: `${shotDir}/model-trigger-closed.png` });
      await panel.setViewportSize({ width: 360, height: 760 });
      await panel.screenshot({ path: `${shotDir}/model-trigger-narrow-360.png` });
      await panel.setViewportSize({ width: 400, height: 760 });
    }

    // Send a prompt and confirm the provider actually receives model + reasoning_effort=high.
    await sendTurn("EFFORT_HIGH");
    const highBody = requestFor("EFFORT_HIGH");
    expect(highBody?.model).toBe("claude-sonnet-4");
    expect(highBody?.reasoning_effort).toBe("high");

    // Re-open, switch reasoning effort to off, and verify thinking.type === "disabled".
    await trigger.click();
    await expect(popover).toBeVisible();
    const offRadio = popover.getByRole("button", { name: "关闭" });
    await offRadio.click();
    await expect(offRadio).toHaveAttribute("aria-pressed", "true");
    await panel.keyboard.press("Escape");

    await sendTurn("EFFORT_OFF");
    const offBody = requestFor("EFFORT_OFF");
    expect(offBody?.model).toBe("claude-sonnet-4");
    expect(offBody?.thinking).toEqual({ type: "disabled" });
  } finally {
    delete providerServer.agentResponder;
  }
});
