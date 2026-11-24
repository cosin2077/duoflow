import { PRODUCT_NAME } from "@web-assist/brand";
import { expect, test } from "./fixtures/extension";
import { isolateSidepanelEditorPort } from "./fixtures/sidepanel-editor";

type SpeechFixture = Window & {
  speechFixture?: {
    queued: number;
    paused: boolean;
    cancelled: number;
    serverRequests: number;
    remoteVoice: boolean;
    start(): void;
  };
};

test("controls side-panel speech without a Server TTS request", async ({
  extension,
  providerServer,
}, testInfo) => {
  await extension.configureProvider(providerServer.primaryUrl);
  providerServer.agentResponder = () => ({ content: "用于验证朗读操作的回复。" });
  try {
    const page = extension.page;
    await page.getByRole("button", { name: `打开 ${PRODUCT_NAME}` }).click();
    await page.getByRole("combobox", { name: "给 Agent 的指令" }).fill("请回复一句测试文本");
    await page.getByRole("button", { name: "发送指令" }).click();
    await expect.poll(() => extension.runStatuses()).toContain("completed");
    await page.getByRole("button", { name: `关闭 ${PRODUCT_NAME}` }).click();
    await isolateSidepanelEditorPort(page);
    await extension.context.addInitScript(() => {
      if (!location.pathname.endsWith("sidepanel.html")) return;
      let utterance: SpeechSynthesisUtterance | undefined;
      const fixture: NonNullable<SpeechFixture["speechFixture"]> = {
        queued: 0,
        paused: false,
        cancelled: 0,
        serverRequests: 0,
        remoteVoice: false,
        start() {
          utterance?.dispatchEvent(new Event("start"));
        },
      };
      (window as SpeechFixture).speechFixture = fixture;
      const send = chrome.runtime.sendMessage.bind(chrome.runtime);
      chrome.runtime.sendMessage = ((request: { method?: string }) => {
        if (request.method === "server.tts") fixture.serverRequests++;
        return send(request);
      }) as typeof chrome.runtime.sendMessage;
      // Isolate OS speech availability. Keep the real extension UI and utterance events.
      const engine = window.speechSynthesis;
      Object.defineProperty(engine, "paused", { get: () => fixture.paused });
      engine.getVoices = () =>
        fixture.remoteVoice
          ? [
              {
                default: true,
                lang: "en-US",
                localService: false,
                name: "Remote voice",
                voiceURI: "fixture-remote",
              },
            ]
          : [];
      engine.speak = (next) => {
        fixture.queued++;
        utterance = next;
      };
      engine.pause = () => {
        fixture.paused = true;
      };
      engine.resume = () => {
        fixture.paused = false;
      };
      engine.cancel = () => {
        fixture.cancelled++;
        utterance = undefined;
      };
    });

    const panel = await extension.openExtensionPage("sidepanel.html");
    await panel.setViewportSize({ width: 360, height: 820 });
    const read = panel.getByRole("button", { name: "朗读这条消息", exact: true });
    const readEngine = () =>
      panel.evaluate(() => {
        const fixture = (window as SpeechFixture).speechFixture;
        if (!fixture) throw new Error("Missing side-panel speech fixture");
        const { queued, paused, cancelled, serverRequests } = fixture;
        return { queued, paused, cancelled, serverRequests };
      });
    const start = () => panel.evaluate(() => (window as SpeechFixture).speechFixture?.start());

    await read.click();
    const cancel = panel.getByRole("button", { name: "取消朗读", exact: true });
    await expect(cancel).toBeVisible();
    await cancel.click();
    await start();
    await expect(read).toBeVisible();
    expect(await readEngine()).toMatchObject({ queued: 1, cancelled: 1, serverRequests: 0 });

    await read.click();
    await start();
    const pause = panel.getByRole("button", { name: "暂停朗读", exact: true });
    await pause.click();
    expect(await readEngine()).toMatchObject({ queued: 2, paused: true });
    await panel.screenshot({ path: testInfo.outputPath("reply-speech-paused-360.png") });
    await panel.getByRole("button", { name: "继续朗读", exact: true }).click();
    await expect(pause).toBeVisible();
    expect(await readEngine()).toMatchObject({ queued: 2, paused: false });
    await panel.getByRole("button", { name: "停止朗读", exact: true }).click();
    await expect(read).toBeFocused();

    await panel.evaluate(() => {
      const fixture = (window as SpeechFixture).speechFixture;
      if (fixture) fixture.remoteVoice = true;
    });
    await read.click();
    await start();
    await expect(pause).toHaveCount(0);
    await expect(panel.getByRole("button", { name: "继续朗读" })).toHaveCount(0);
    const stop = panel.getByRole("button", { name: "停止朗读", exact: true });
    await expect(stop).toHaveCount(1);
    await stop.click();
    await expect(read).toBeVisible();

    await read.click();
    await start();
    await expect(stop).toBeVisible();
    await panel.getByRole("button", { name: "更多对话操作" }).click();
    await panel.getByRole("menuitem", { name: "设置", exact: true }).click();
    await expect(panel.getByRole("heading", { name: "快捷配置" })).toBeVisible();
    await expect
      .poll(readEngine)
      .toEqual({ queued: 4, paused: false, cancelled: 4, serverRequests: 0 });
  } finally {
    delete providerServer.agentResponder;
  }
});
