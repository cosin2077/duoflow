import { PRODUCT_NAME } from "@web-assist/brand";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { expect, test } from "./fixtures/extension";
import { openOptionsCategory } from "./fixtures/options-navigation";

async function openNativeServices(options: import("@playwright/test").Page) {
  await openOptionsCategory(options, "服务与备份");
  await options.getByRole("checkbox", { name: "显示高级选项" }).check();
  const nativeServices = options.getByRole("region", {
    name: "Chrome 原生服务、数据与诊断",
  });
  await nativeServices.locator("details.wa-capability-advanced > summary").click();
  return nativeServices;
}

test("keeps browser-only features available without Companion access", async ({ extension }) => {
  await expect(
    (await extension.worker()).evaluate(() =>
      chrome.permissions.contains({ permissions: ["nativeMessaging"] }),
    ),
  ).resolves.toBe(false);

  const options = await extension.openExtensionPage("options.html");
  const nativeServices = await openNativeServices(options);
  await nativeServices.getByText("Native Companion", { exact: true }).click();
  await expect(nativeServices.getByText("未连接", { exact: true })).toBeVisible();
  await expect(nativeServices.getByText("浏览器功能独立可用")).toBeVisible();
  await expect(nativeServices.getByRole("button", { name: "连接 Companion" })).toBeEnabled();
});

test("falls back to browser speech when Companion TTS is unavailable", async ({
  extension,
  providerServer,
}) => {
  await extension.configureProvider(providerServer.primaryUrl);
  await extension.page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
  await extension.page.getByRole("combobox", { name: "给 Agent 的指令" }).fill("TTS_BROWSER");
  await extension.page.getByRole("button", { name: "发送指令" }).click();

  await expect(extension.page.getByText("浏览器语音回退测试", { exact: false })).toBeVisible();
  await expect.poll(() => extension.runStatuses()).toContain("completed");
  const availableVoices = await extension.page.evaluate(() => speechSynthesis.getVoices().length);
  test.skip(availableVoices === 0, "Browser has no speech synthesis voices in this environment");
  await extension.page
    .locator(".wa-message-assistant")
    .filter({ hasText: "浏览器语音回退测试" })
    .hover();
  await extension.page.getByRole("button", { name: "朗读这条消息" }).click();
  await expect
    .poll(() => extension.page.evaluate(() => speechSynthesis.speaking || speechSynthesis.pending))
    .toBe(true);
  await expect(extension.page.locator(".wa-agent-error")).toHaveCount(0);
  await extension.page.evaluate(() => speechSynthesis.cancel());
});

test.describe("isolated Native Companion host", () => {
  test.use({ nativeMessagingRequired: true });

  test("runs the complete protocol and enforces app revocation after restore", async ({
    extension,
  }) => {
    const companion = await extension.installCompanion();
    await extension.enablePermissions(["companion"]);

    const options = await extension.openExtensionPage("options.html");
    try {
      const nativeServices = await openNativeServices(options);
      const disclosure = nativeServices.locator("details.wa-service-disclosure").filter({
        hasText: "Native Companion",
      });
      await expect(disclosure).toHaveAttribute("open", "");
      await nativeServices.getByRole("button", { name: "连接 Companion" }).click();
      await expect(nativeServices.getByText("已连接 · 0.1.0", { exact: true })).toBeVisible();
      const capabilities =
        process.platform === "darwin"
          ? "文件系统 v1 · TTS v1 · 备份 v1 · HTTP 代理 v1"
          : "文件系统 v1 · 备份 v1 · HTTP 代理 v1";
      await expect(nativeServices.getByText(capabilities, { exact: true })).toBeVisible();
    } finally {
      await options.close();
    }

    await expect(
      (await extension.worker()).evaluate(() =>
        chrome.permissions.contains({ permissions: ["nativeMessaging"] }),
      ),
    ).resolves.toBe(true);

    await expect(
      extension.nativeCall("filesystem.write", {
        rootId: "workspace",
        path: "native-e2e.txt",
        data: "native-companion-e2e",
        encoding: "utf8",
        overwrite: false,
      }),
    ).resolves.toEqual({ bytes: 20 });
    await expect(
      extension.nativeCall("filesystem.read", {
        rootId: "workspace",
        path: "native-e2e.txt",
        encoding: "utf8",
      }),
    ).resolves.toEqual({ data: "native-companion-e2e", encoding: "utf8", bytes: 20 });
    await expect(readFile(join(companion.root, "native-e2e.txt"), "utf8")).resolves.toBe(
      "native-companion-e2e",
    );

    if (process.platform === "darwin") {
      await expect(extension.nativeCall("tts.speak", { text: " ", rate: 500 })).resolves.toEqual({
        spoken: true,
      });
    } else {
      await expect(extension.nativeCall("tts.speak", { text: " ", rate: 500 })).rejects.toThrow(
        "Native Companion E2E request failed: NOT_FOUND: TTS is unavailable",
      );
    }

    const marker = "native-e2e-encrypted-marker";
    const initial = await extension.rpc<{
      extensions: Record<string, unknown>;
    }>("settings.get", {});
    await extension.rpc("settings.extensions.save", {
      settings: { ...initial.extensions, systemPrompt: marker },
    });
    await expect(
      extension.rpc<{ bytes: number }>("companion.backup", {
        passphrase: "native-e2e-passphrase",
      }),
    ).resolves.toMatchObject({ bytes: expect.any(Number) });

    const encrypted = await readFile(
      join(companion.backupRoot, "web-assist-state.webassist"),
      "utf8",
    );
    expect(JSON.parse(encrypted)).toMatchObject({
      format: "web-assist-backup",
      version: 1,
      crypto: { cipher: "AES-256-GCM", kdf: "PBKDF2-SHA-256" },
    });
    expect(encrypted).not.toContain(marker);

    await extension.rpc("settings.extensions.save", {
      settings: { ...initial.extensions, systemPrompt: "mutated-after-backup" },
    });
    await expect(
      extension.rpc("companion.restore", { passphrase: "native-e2e-passphrase" }),
    ).resolves.toEqual({ restored: true });
    const restored = await extension.rpc<{
      extensions: { systemPrompt: string };
      permissions: Record<string, unknown>;
    }>("settings.get", {});
    expect(restored.extensions.systemPrompt).toBe(marker);
    await extension.rpc("settings.permissions.save", {
      settings: {
        ...restored.permissions,
        companion: { enabled: false },
      },
    });
    const revoked = await extension.rpc<{ permissions: { companion: { enabled: boolean } } }>(
      "settings.get",
      {},
    );
    expect(revoked.permissions.companion.enabled).toBe(false);
    await expect(
      extension.rpc("companion.backup", { passphrase: "native-e2e-passphrase" }),
    ).rejects.toThrow("The companion permission is disabled");
  });
});
