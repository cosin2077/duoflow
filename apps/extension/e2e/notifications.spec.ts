import { expect, test } from "./fixtures/extension";

test("surfaces active, recovered, and failed runs through the action badge and Chrome notifications", async ({
  extension,
  providerServer,
}, testInfo) => {
  await extension.configureProvider(providerServer.primaryUrl);
  const toolsPagePromise = extension.page.context().waitForEvent("page");
  await extension.page.getByRole("button", { name: "打开自定义工具设置" }).click();
  const toolsPage = await toolsPagePromise;
  await expect(toolsPage).toHaveURL(/options\.html\?focus=custom-tools$/u);
  await expect(
    toolsPage
      .getByRole("navigation", { name: "设置分类" })
      .getByRole("button", { name: "自定义扩展" }),
  ).toHaveAttribute("aria-current", "true");
  await expect(
    toolsPage
      .getByRole("navigation", { name: "扩展配置导航" })
      .getByRole("button", { name: "Tools", exact: true }),
  ).toHaveAttribute("aria-current", "location");
  await toolsPage.close();
  await extension.page.getByRole("button", { name: "打开 Web Assist" }).click();
  const launcher = extension.page.locator(".wa-fab");
  await extension.page
    .getByRole("textbox", { name: "给 Agent 的指令" })
    .fill("NOTIFICATION_ACTIVE");
  await extension.page.getByRole("button", { name: "发送指令" }).click();

  const worker = await extension.worker();
  await expect.poll(() => worker.evaluate(() => chrome.action.getBadgeText({}))).toBe("1");
  await expect.poll(() => launcher.getAttribute("data-phase")).not.toBe("idle");
  await expect
    .poll(() => launcher.locator(".wa-fab-edge").evaluate((edge) => getComputedStyle(edge).display))
    .toBe("block");
  await expect
    .poll(() =>
      launcher.evaluate((button) => {
        const edge = button.querySelector<HTMLElement>(".wa-fab-edge");
        const figure = button.querySelector<HTMLElement>(".wa-fab-figure");
        const logo = button.querySelector<HTMLElement>(".wa-fab-logo");
        if (!edge || !figure || !logo) return null;
        return {
          edgeInset: getComputedStyle(edge).top,
          edgeRadius: edge.querySelector("rect")?.getAttribute("rx"),
          innerRadius: getComputedStyle(figure).borderRadius,
          figureOverflow: getComputedStyle(figure).overflow,
          logoScale: getComputedStyle(logo).transform,
        };
      }),
    )
    .toEqual({
      edgeInset: "-3px",
      edgeRadius: "15",
      innerRadius: "14px",
      figureOverflow: "hidden",
      logoScale: "matrix(1.16, 0, 0, 1.16, 0, 0)",
    });
  await expect
    .poll(() =>
      launcher
        .locator(".wa-fab-edge")
        .locator(".wa-fab-edge__trail")
        .evaluate((trail) => getComputedStyle(trail).animationName),
    )
    .toBe("wa-fab-orbit");
  await extension.page.getByRole("button", { name: "关闭 Web Assist" }).click();
  await expect
    .poll(() => launcher.getAttribute("aria-label"))
    .toMatch(
      /打开 Web Assist，(?:等待授权|停止中|自动重试|等待响应|执行工具|压缩上下文|生成回复|准备任务|正在思考)/u,
    );

  const sidepanel = await extension.openExtensionPage("sidepanel.html");
  try {
    const runId = await sidepanel.evaluate(async () => {
      const request = async (method: string, params: unknown) => {
        const response = await chrome.runtime.sendMessage({
          version: 1,
          id: `request_${crypto.randomUUID()}`,
          method,
          params,
        });
        if (!response?.ok) throw new Error(response?.error?.message ?? "Extension RPC failed");
        return response.value;
      };
      const runs = (await request("run.list", {})) as Array<{ id: string; status: string }>;
      const active = runs.find(({ status }) =>
        ["running", "waiting_model", "waiting_tool", "waiting_document"].includes(status),
      );
      if (!active) throw new Error("Active run is missing");
      await request("run.transition", { id: active.id, type: "paused", payload: {} });
      await request("run.transition", { id: active.id, type: "resumed", payload: {} });
      return active.id;
    });

    await expect
      .poll(async () => {
        const notifications = await worker.evaluate(() => chrome.notifications.getAll());
        return Object.keys(notifications).some((id) =>
          id.startsWith(`web-assist.run:${runId}:running:`),
        );
      })
      .toBe(true);

    await sidepanel.evaluate(async (id) => {
      const response = await chrome.runtime.sendMessage({
        version: 1,
        id: `request_${crypto.randomUUID()}`,
        method: "run.transition",
        params: { id, type: "failed", payload: {} },
      });
      if (!response?.ok) throw new Error(response?.error?.message ?? "Extension RPC failed");
    }, runId);

    await expect.poll(() => worker.evaluate(() => chrome.action.getBadgeText({}))).toBe("!");
    await expect(launcher).toHaveAttribute("data-outcome", "error");
    await expect(launcher.locator(".wa-fab-result-error")).toBeVisible();
    await expect(
      extension.page.getByRole("status").filter({ hasText: "Agent 任务失败" }),
    ).toBeVisible();
    await extension.page.screenshot({ path: testInfo.outputPath("failed-run-toast.png") });
    await expect
      .poll(async () => {
        const notifications = await worker.evaluate(() => chrome.notifications.getAll());
        return Object.keys(notifications).some((id) =>
          id.startsWith(`web-assist.run:${runId}:failed:`),
        );
      })
      .toBe(true);
  } finally {
    await sidepanel.close();
    await worker.evaluate(async () => {
      const notifications = await chrome.notifications.getAll();
      await Promise.all(Object.keys(notifications).map((id) => chrome.notifications.clear(id)));
    });
  }
});
