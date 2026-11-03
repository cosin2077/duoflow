import { expect, test } from "./fixtures/extension";

test("verifies sandbox runtime errors, CSP isolation, visual pixels, and cleanup", async ({
  extension,
  providerServer,
}) => {
  await extension.configureProvider(providerServer.primaryUrl);
  await extension.page.goto(`${providerServer.primaryUrl}/basic`);
  await extension.page.getByRole("button", { name: "打开 Web Assist" }).click();

  const composer = extension.page.getByRole("combobox", { name: "给 Agent 的指令" });
  await composer.fill("SANDBOX_JS_ERROR");
  await extension.page.getByRole("button", { name: "发送指令" }).click();
  await expect(extension.page.getByRole("heading", { name: "Agent 请求权限" })).toBeVisible();
  await expect.poll(() => extension.toolCalls("create_file")).toHaveLength(1);
  await extension.page.getByRole("button", { name: "批准并继续" }).click();
  await expect
    .poll(async () => (await extension.toolCalls("create_file"))[0]?.status)
    .toBe("committed");
  await expect
    .poll(() => extension.toolCalls("verify_js"))
    .toContainEqual(expect.objectContaining({ status: "planned" }));
  await expect(extension.page.getByRole("heading", { name: "Agent 请求权限" })).toBeVisible();
  await extension.page.getByRole("button", { name: "批准并继续" }).click();
  await expect
    .poll(() => extension.toolCalls("verify_js"))
    .toContainEqual(
      expect.objectContaining({
        status: "committed",
        observation: expect.stringContaining("sandbox runtime boom"),
      }),
    );
  await expect
    .poll(() => extension.toolCalls("verify_js"))
    .toContainEqual(
      expect.objectContaining({
        status: "committed",
        observation: expect.stringContaining("sandbox delayed console boom"),
      }),
    );
  await expect(extension.page.getByText("JavaScript sandbox 捕获完成")).toBeVisible();

  await composer.fill("SANDBOX_HTML_VISUAL");
  await extension.page.getByRole("button", { name: "发送指令" }).click();
  await expect(extension.page.getByRole("heading", { name: "Agent 请求权限" })).toBeVisible();
  await expect.poll(() => extension.toolCalls("create_file")).toHaveLength(2);
  await extension.page.getByRole("button", { name: "批准并继续" }).click();
  await expect
    .poll(async () => (await extension.toolCalls("create_file"))[1]?.status)
    .toBe("committed");
  await expect
    .poll(() => extension.toolCalls("verify_html"))
    .toContainEqual(expect.objectContaining({ status: "planned" }));
  await expect(extension.page.getByRole("heading", { name: "Agent 请求权限" })).toBeVisible();
  await extension.page.getByRole("button", { name: "批准并继续" }).click();
  await expect(extension.page.getByText("HTML sandbox 验证完成")).toBeVisible();
  await expect
    .poll(() => extension.toolCalls("verify_html"))
    .toContainEqual(
      expect.objectContaining({
        status: "committed",
        artifactIds: [expect.any(String)],
        observation: expect.stringContaining("sandbox network blocked"),
      }),
    );
  await expect
    .poll(() => extension.toolCalls("verify_html"))
    .toContainEqual(
      expect.objectContaining({
        status: "committed",
        observation: expect.stringContaining("sandbox html delayed runtime boom"),
      }),
    );
  expect(providerServer.sandboxPingRequests).toBe(0);
  await expect
    .poll(() => extension.screenshotPixelStats())
    .toContainEqual(expect.objectContaining({ coloredPixels: expect.any(Number) }));
  const pixels = await extension.screenshotPixelStats();
  expect(pixels.some(({ coloredPixels }) => coloredPixels > 10_000)).toBe(true);
  await expect(extension.page.locator('iframe[sandbox="allow-scripts"]')).toHaveCount(0);
});

for (const scenario of ["blocked-html", "blocked-js", "resource", "syntax"] as const) {
  test(`fails verification for actual ${scenario} without claiming success`, async ({
    extension,
    providerServer,
  }) => {
    const tool = scenario === "blocked-js" || scenario === "syntax" ? "verify_js" : "verify_html";
    const args =
      scenario === "syntax"
        ? { code: "return 1;", timeout: 500 }
        : scenario === "blocked-js"
          ? { code: "window.verifiedFixtureExecuted = true;", timeout: 500 }
          : scenario === "resource"
            ? { html: `<img src="${providerServer.primaryUrl}/sandbox-ping">`, timeout: 2000 }
            : {
                html: "<main>Blocked content</main><script>window.verifiedFixtureExecuted = true;</script>",
                timeout: 2000,
              };
    providerServer.agentResponder = ({ prompt, messages }) => {
      if (prompt !== "SANDBOX_VALIDATE_07813") return undefined;
      const user = messages.findLastIndex(
        (message) => message.role === "user" && message.content === prompt,
      );
      return messages.slice(user + 1).some(({ role }) => role === "tool")
        ? { content: "Sandbox response received" }
        : { name: tool, args };
    };
    try {
      await extension.configureProvider(providerServer.primaryUrl);
      if (scenario.startsWith("blocked"))
        await extension.page.goto(`${providerServer.primaryUrl}/sandbox-blocked`);
      await extension.page.getByRole("button", { name: "打开 Web Assist" }).click();
      await extension.page
        .getByRole("combobox", { name: "给 Agent 的指令" })
        .fill("SANDBOX_VALIDATE_07813");
      await extension.page.getByRole("button", { name: "发送指令" }).click();
      await expect(extension.page.getByRole("heading", { name: "Agent 请求权限" })).toBeVisible();
      await extension.page.getByRole("button", { name: "批准并继续" }).click();
      await expect.poll(async () => (await extension.toolCalls(tool))[0]?.status).toBe("committed");
      const observation = (await extension.toolCalls(tool))[0]?.observation;
      if (!observation) throw new Error("Verification observation missing");
      const result = JSON.parse(observation) as {
        valid: boolean;
        errors: string[];
        runtime?: { errors: Array<{ type: string; severity: string }> };
      };
      expect(result.valid).toBe(false);
      expect(result.errors.length).toBeGreaterThan(0);
      if (scenario.startsWith("blocked"))
        expect(result.runtime?.errors).toContainEqual(
          expect.objectContaining({ type: "verification-unavailable", severity: "error" }),
        );
      if (scenario === "resource")
        expect(result.runtime?.errors).toContainEqual(
          expect.objectContaining({ type: "resource-error", severity: "error" }),
        );
      if (scenario === "syntax") expect(result.runtime).toBeUndefined();
      expect(providerServer.sandboxPingRequests).toBe(0);
      await expect(extension.page.locator('iframe[sandbox="allow-scripts"]')).toHaveCount(0);
    } finally {
      delete providerServer.agentResponder;
    }
  });
}
