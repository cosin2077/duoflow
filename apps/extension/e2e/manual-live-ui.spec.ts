import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { expect, test } from "./fixtures/extension";

test("isolated real-browser UI verification: manual Live button replaces Teach Me, click Live handles invalid-key fallback cleanly, hybrid/sidecar switches removed", async ({
  extension,
  providerServer,
}) => {
  // Configure a non-Gemini primary provider so SidePanel opens into the real Composer
  await extension.configureProvider(providerServer.primaryUrl);

  // 1. Options page: verify conflicting hybrid/sidecar/fast-lane controls are removed and Gemini Live config persists
  const options = await extension.openExtensionPage("options.html");
  await options
    .getByRole("navigation", { name: "设置分类" })
    .getByRole("button", { name: "Agent 安全护栏" })
    .click();
  await options.getByRole("checkbox", { name: "显示高级选项" }).check();

  await expect(options.getByLabel("视觉流感知插件")).toHaveCount(0);
  await expect(options.getByRole("switch", { name: "零模型快车道" })).toHaveCount(0);
  await expect(options.getByRole("switch", { name: /启用实时视频流模型/ })).toBeVisible();
  await expect(options.getByText("实时视频流模型配置（手动 Live）")).toBeVisible();

  // Verify model selector exposes both gemini-live-1 and gemini-live-duplex-1
  await options.getByRole("combobox", { name: "实时视频流模型" }).click();
  await expect(options.getByRole("option", { name: /gemini-live-1/ })).toBeVisible();
  await expect(options.getByRole("option", { name: /gemini-live-duplex-1/ })).toBeVisible();
  await options.getByRole("option", { name: /gemini-live-1/ }).click();

  const apiKeyInput = options.getByLabel("Google Gemini API Key");
  const baseUrlInput = options.getByLabel("API Base URL（可选）");
  await expect(apiKeyInput).toBeVisible();
  // Point baseUrl to local fixture server with a dummy invalid key so clicking Live fails fast & deterministically offline.
  await baseUrlInput.fill(`${providerServer.primaryUrl}/v1beta`);
  await apiKeyInput.fill("AIzaSyDummyInvalidLocalKey");
  await apiKeyInput.blur();

  await expect
    .poll(async () => {
      const snap = await extension.rpc<{
        capabilities: {
          visionStream?: {
            mode?: string;
            instantActionEnabled?: boolean;
            duplexModel?: { apiKey?: string; baseUrl?: string; model?: string };
          };
        };
      }>("settings.get", {});
      return snap.capabilities.visionStream;
    })
    .toMatchObject({
      mode: "off",
      instantActionEnabled: false,
      duplexModel: {
        apiKey: "AIzaSyDummyInvalidLocalKey",
        baseUrl: `${providerServer.primaryUrl}/v1beta`,
        model: "gemini-live-1",
      },
    });
  await options.close();

  // 2. Real background RPC: verify agent.live.state is idle with microphoneEnabled: false
  const liveState = await extension.rpc<{
    status: string;
    microphoneEnabled: boolean;
    framesSent: number;
  }>("agent.live.state", {});
  expect(liveState.status).toBe("idle");
  expect(liveState.microphoneEnabled).toBe(false);
  expect(liveState.framesSent).toBe(0);

  // 3. Side Panel: verify Composer renders manual Live toggle button, hides Teach Me UI & /record
  const sidepanel = await extension.openExtensionPage("sidepanel.html");
  await sidepanel.setViewportSize({ width: 420, height: 840 });

  const liveButton = sidepanel.getByRole("button", { name: /手动开启 Gemini Live/ });
  await expect(liveButton).toBeVisible();
  await expect(liveButton).toHaveText("Live");
  await expect(liveButton).toHaveAttribute("aria-pressed", "false");
  await expect(sidepanel.getByRole("button", { name: /教我做一遍|演示教学/ })).toHaveCount(0);

  // Capture a clean, credential-free screenshot of the Composer with the Live button if requested
  const shotDir = process.env.DUOFLOW_E2E_SHOT_DIR?.trim();
  if (shotDir) {
    await mkdir(shotDir, { recursive: true });
    await sidepanel.screenshot({ path: resolve(shotDir, "sidepanel-composer-live.png") });
  }

  // Verify /record is hidden from slash command autocomplete
  const composer = sidepanel.getByRole("combobox");
  await composer.fill("/rec");
  await expect(sidepanel.getByText("/record")).toHaveCount(0);
  await composer.fill("");

  // 4. Actually click the real Live button in the Composer against the bound web tab:
  //    with the dummy invalid key hitting local fixture server, Live must fail cleanly,
  //    display an error (without leaking the key), and recover back to idle ("Live", aria-pressed=false).
  await liveButton.click();
  await expect(liveButton).toHaveText("Live", { timeout: 10_000 });
  await expect(liveButton).toHaveAttribute("aria-pressed", "false");
  await expect
    .poll(async () => {
      const state = await extension.rpc<{ status: string; microphoneEnabled: boolean }>(
        "agent.live.state",
        {},
      );
      return state;
    })
    .toMatchObject({ status: expect.stringMatching(/^(idle|error)$/u), microphoneEnabled: false });
  // Ensure secret dummy key is never echoed into the page DOM
  await expect(sidepanel.locator("body")).not.toContainText("AIzaSyDummyInvalidLocalKey");
  // Composer remains completely usable for normal Browser Use after failed Live start
  await expect(composer).toBeEnabled();

  // 5. Open Quick Settings via Side Panel menu -> verify explicit Live video stream ON/OFF toggle
  await sidepanel.bringToFront();
  await sidepanel.getByRole("button", { name: "更多对话操作" }).click();
  await sidepanel.getByRole("menuitem", { name: "设置" }).click();
  const quickLiveToggle = sidepanel.getByRole("switch", { name: /实时视频流模型/ });
  await expect(quickLiveToggle).toBeVisible();
  await expect(quickLiveToggle).toBeChecked();
  await expect(
    sidepanel.getByText("已就绪 · gemini-live-1（仅在输入框手动点击 Live 开启）"),
  ).toBeVisible();
  // Toggling OFF disables Live cleanly (hides Composer Live button) while keeping API key
  await quickLiveToggle.click();
  await expect(quickLiveToggle).not.toBeChecked();
  await expect(sidepanel.getByText(/已关闭 · 侧栏隐藏 Live 入口/)).toBeVisible();
  await sidepanel.getByRole("button", { name: "返回工作台" }).click();
  await sidepanel.getByRole("button", { name: "确认关闭" }).click();
  await expect(sidepanel.locator(".wa-composer-live-btn")).toHaveCount(0);
  // Toggling back ON restores the Composer Live button
  await sidepanel.getByRole("button", { name: "更多对话操作" }).click();
  await sidepanel.getByRole("menuitem", { name: "设置" }).click();
  await sidepanel.getByRole("switch", { name: /实时视频流模型/ }).click();
  await sidepanel.getByRole("button", { name: "返回工作台" }).click();
  await sidepanel.getByRole("button", { name: "确认关闭" }).click();
  await expect(sidepanel.locator(".wa-composer-live-btn")).toBeVisible();
  await sidepanel.close();

  // 6. Welcome page: verify Teach Me starter card is hidden
  const welcome = await extension.openExtensionPage("welcome.html");
  await expect(welcome.getByText("教我做一遍")).toHaveCount(0);
  await welcome.close();
});
