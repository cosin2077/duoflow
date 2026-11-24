import { PRODUCT_NAME } from "@web-assist/brand";
import { Buffer } from "node:buffer";
import { writeFile } from "node:fs/promises";
import { PNG } from "pngjs";
import { expect, test } from "./fixtures/extension";
import { regionAcceptanceBackend, reserveRegionAcceptanceRunner } from "./fixtures/region-runner";

test.beforeEach(async ({ extension }) => {
  const check = await reserveRegionAcceptanceRunner(extension, regionAcceptanceBackend());
  await check();
});

test("verifies sandbox runtime errors, CSP isolation, visual pixels, and cleanup", async ({
  extension,
  providerServer,
}) => {
  await extension.configureProvider(providerServer.primaryUrl);
  await expect(extension.page).toHaveURL(`${providerServer.primaryUrl}/basic`);
  await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();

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

test("reports an actual unhandled Promise rejection from JavaScript verification", async ({
  extension,
  providerServer,
}) => {
  providerServer.agentResponder = ({ prompt, messages }) => {
    if (prompt !== "SANDBOX_PROMISE_REJECTION") return undefined;
    const user = messages.findLastIndex(
      (message) => message.role === "user" && message.content === prompt,
    );
    return messages.slice(user + 1).some(({ role }) => role === "tool")
      ? { content: "Promise rejection result received" }
      : {
          name: "verify_js",
          args: {
            code: 'Promise.reject(new Error("unhandled promise marker"));',
            timeout: 2_000,
          },
        };
  };
  try {
    await extension.configureProvider(providerServer.primaryUrl);
    await expect(extension.page).toHaveURL(`${providerServer.primaryUrl}/basic`);
    await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
    await extension.page
      .getByRole("combobox", { name: "给 Agent 的指令" })
      .fill("SANDBOX_PROMISE_REJECTION");
    await extension.page.getByRole("button", { name: "发送指令" }).click();
    await expect(extension.page.getByRole("heading", { name: "Agent 请求权限" })).toBeVisible();
    await extension.page.getByRole("button", { name: "批准并继续" }).click();
    await expect
      .poll(() => extension.toolCalls("verify_js"))
      .toContainEqual(
        expect.objectContaining({
          status: "committed",
          observation: expect.stringContaining("unhandled promise marker"),
        }),
      );
    const observation = (await extension.toolCalls("verify_js"))[0]?.observation;
    if (!observation) throw new Error("Promise rejection observation missing");
    expect(JSON.parse(observation)).toMatchObject({
      valid: false,
      errors: ["unhandled promise marker"],
    });
    await expect(extension.page.locator('iframe[sandbox="allow-scripts"]')).toHaveCount(0);
  } finally {
    delete providerServer.agentResponder;
  }
});

test("captures the full bounded HTML height beyond a short browser viewport", async ({
  extension,
  providerServer,
}) => {
  providerServer.agentResponder = ({ prompt, messages }) => {
    if (prompt !== "SANDBOX_LONG_HTML_VISUAL") return undefined;
    const user = messages.findLastIndex(
      (message) => message.role === "user" && message.content === prompt,
    );
    return messages.slice(user + 1).some(({ role }) => role === "tool")
      ? { content: "Long visual result received" }
      : {
          name: "verify_html",
          args: {
            html: `<!doctype html><html style="scroll-behavior:smooth!important;scroll-snap-type:y mandatory!important"><body style="margin:0"><main style="width:1000px">${Array.from({ length: 30 }, (_, index) => `<section style="box-sizing:border-box;width:1000px;height:300px;scroll-snap-align:start;background:rgb(${255 - index * 8},0,${index * 8})">Section ${index}</section>`).join("")}</main></body></html>`,
            visual: true,
            width: 1000,
            height: 300,
          },
        };
  };
  try {
    await extension.configureProvider(providerServer.primaryUrl);
    await expect(extension.page).toHaveURL(`${providerServer.primaryUrl}/basic`);
    await extension.page.setViewportSize({ width: 1280, height: 480 });
    await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
    await extension.page
      .getByRole("combobox", { name: "给 Agent 的指令" })
      .fill("SANDBOX_LONG_HTML_VISUAL");
    await extension.page.getByRole("button", { name: "发送指令" }).click();
    await expect(extension.page.getByRole("heading", { name: "Agent 请求权限" })).toBeVisible();
    await extension.page.getByRole("button", { name: "批准并继续" }).click();
    const preview = extension.page.locator('iframe[sandbox="allow-scripts"]');
    await expect(preview).toHaveCount(1);
    await extension.page.evaluate(() => {
      const overlay = document.createElement("div");
      overlay.dataset.qaScreenshotOverlay = "true";
      overlay.style.cssText =
        "position:absolute;left:0;top:0;width:1280px;height:480px;z-index:2147483647;background:rgb(0,255,0);pointer-events:none";
      document.body.append(overlay);
    });
    await expect
      .poll(() => extension.toolCalls("verify_html"))
      .toContainEqual(expect.objectContaining({ status: "committed" }));
    const call = (await extension.toolCalls("verify_html"))[0];
    if (!call?.observation) throw new Error("Long HTML verification report missing");
    const result = JSON.parse(call.observation) as {
      valid: boolean;
      runtime?: {
        preview?: {
          rect: { width: number; height: number };
          contentWidth: number;
          contentHeight: number;
        };
      };
      visualArtifactId?: string;
      visualError?: string;
    };
    expect(result).toMatchObject({
      valid: true,
      runtime: {
        preview: {
          rect: { width: 1000, height: 300 },
          contentWidth: 1000,
          contentHeight: expect.any(Number),
        },
      },
      visualArtifactId: expect.any(String),
    });
    expect(result.runtime?.preview?.contentHeight).toBeGreaterThanOrEqual(9000);
    expect(result).not.toHaveProperty("visualError");
    const [screenshot] = await extension.screenshotPixelStats({ includeImage: true });
    if (!screenshot?.pngBase64) throw new Error("Long HTML screenshot artifact missing");
    expect(screenshot).toMatchObject({
      width: expect.any(Number),
      coloredPixels: expect.any(Number),
    });
    expect(screenshot?.width).toBeGreaterThanOrEqual(900);
    expect(screenshot?.height).toBeGreaterThanOrEqual(8000);
    expect((screenshot?.width ?? 0) * (screenshot?.height ?? 0)).toBeLessThanOrEqual(8_000_000);
    expect(screenshot?.coloredPixels).toBeGreaterThan(100_000);
    expect(screenshot?.topCenter.green).toBeLessThan(100);
    expect(screenshot?.bottomCenter.blue).toBeGreaterThan(screenshot?.bottomCenter.green ?? 0);
    const screenshotPath = test.info().outputPath("long-html-full-visual-screenshot.png");
    await writeFile(screenshotPath, Buffer.from(screenshot.pngBase64, "base64"));
    await test.info().attach("long-html-full-visual-screenshot.png", {
      path: screenshotPath,
      contentType: "image/png",
    });
  } finally {
    await extension.page.evaluate(() =>
      document.querySelector("[data-qa-screenshot-overlay]")?.remove(),
    );
    delete providerServer.agentResponder;
  }
});

test("stitches horizontal and vertical sandbox screenshot tiles at their page coordinates", async ({
  extension,
  providerServer,
}) => {
  providerServer.agentResponder = ({ prompt, messages }) => {
    if (prompt !== "SANDBOX_2D_HTML_VISUAL") return undefined;
    const user = messages.findLastIndex(
      (message) => message.role === "user" && message.content === prompt,
    );
    return messages.slice(user + 1).some(({ role }) => role === "tool")
      ? { content: "2D visual result received" }
      : {
          name: "verify_html",
          args: {
            html: `<!doctype html><html><body style="margin:0"><main style="position:relative;width:700px;height:600px"><div style="position:absolute;left:0;top:0;width:350px;height:300px;background:#f00">TL</div><div style="position:absolute;left:350px;top:0;width:350px;height:300px;background:#0f0">TR</div><div style="position:absolute;left:0;top:300px;width:350px;height:300px;background:#00f">BL</div><div style="position:absolute;left:350px;top:300px;width:350px;height:300px;background:#ff0">BR</div></main></body></html>`,
            visual: true,
            width: 320,
            height: 200,
          },
        };
  };
  try {
    await extension.configureProvider(providerServer.primaryUrl);
    await expect(extension.page).toHaveURL(`${providerServer.primaryUrl}/basic`);
    await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
    await extension.page
      .getByRole("combobox", { name: "给 Agent 的指令" })
      .fill("SANDBOX_2D_HTML_VISUAL");
    await extension.page.getByRole("button", { name: "发送指令" }).click();
    await expect(extension.page.getByRole("heading", { name: "Agent 请求权限" })).toBeVisible();
    await extension.page.getByRole("button", { name: "批准并继续" }).click();
    await expect
      .poll(() => extension.toolCalls("verify_html"))
      .toContainEqual(expect.objectContaining({ status: "committed" }));
    const call = (await extension.toolCalls("verify_html"))[0];
    if (!call?.observation) throw new Error("2D HTML verification report missing");
    const result = JSON.parse(call.observation) as {
      valid: boolean;
      runtime?: { preview?: { contentWidth: number; contentHeight: number } };
      visualArtifactId?: string;
      visualError?: string;
    };
    expect(result).toMatchObject({
      valid: true,
      runtime: { preview: { contentWidth: 700, contentHeight: 600 } },
      visualArtifactId: expect.any(String),
    });
    expect(result).not.toHaveProperty("visualError");
    const screenshot = (await extension.screenshotPixelStats({ includeImage: true })).find(
      ({ artifactId }) => artifactId === result.visualArtifactId,
    );
    if (!screenshot?.pngBase64) throw new Error("2D HTML screenshot artifact missing");
    const png = PNG.sync.read(Buffer.from(screenshot.pngBase64, "base64"));
    expect({ width: png.width, height: png.height }).toEqual({ width: 700, height: 600 });
    const sample = (x: number, y: number) => {
      const offset = (y * png.width + x) * 4;
      return [png.data[offset], png.data[offset + 1], png.data[offset + 2]];
    };
    expect(sample(100, 100)).toEqual([255, 0, 0]);
    expect(sample(600, 100)).toEqual([0, 255, 0]);
    expect(sample(100, 500)).toEqual([0, 0, 255]);
    expect(sample(600, 500)).toEqual([255, 255, 0]);
  } finally {
    delete providerServer.agentResponder;
  }
});

for (const scenario of [
  "blocked-html",
  "blocked-js",
  "resource",
  "syntax",
  "parsererror",
] as const) {
  test(`fails verification for actual ${scenario} without claiming success`, async ({
    extension,
    providerServer,
  }) => {
    const tool = scenario === "blocked-js" || scenario === "syntax" ? "verify_js" : "verify_html";
    const args =
      scenario === "parsererror"
        ? {
            html: "<!doctype html><html><body><parsererror>fixture parse error</parsererror></body></html>",
          }
        : scenario === "syntax"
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
      await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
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
      if (scenario === "parsererror") {
        expect(result.errors).toEqual(["fixture parse error"]);
        expect(result.runtime).toBeUndefined();
      }
      expect(providerServer.sandboxPingRequests).toBe(0);
      await expect(extension.page.locator('iframe[sandbox="allow-scripts"]')).toHaveCount(0);
    } finally {
      delete providerServer.agentResponder;
    }
  });
}
