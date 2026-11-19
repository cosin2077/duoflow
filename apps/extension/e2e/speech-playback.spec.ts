import { expect, test } from "./fixtures/extension";
import { isolateSidepanelEditorPort } from "./fixtures/sidepanel-editor";

type SpeechFixture = Window & {
  speechFixture?: {
    media: HTMLAudioElement[];
    release: (() => void) | undefined;
  };
};

function silentAudio() {
  const sampleRate = 8000;
  const data = Buffer.alloc(44 + 12 * sampleRate * 2);
  data.write("RIFF", 0);
  data.writeUInt32LE(data.length - 8, 4);
  data.write("WAVEfmt ", 8);
  data.writeUInt32LE(16, 16);
  data.writeUInt16LE(1, 20);
  data.writeUInt16LE(1, 22);
  data.writeUInt32LE(sampleRate, 24);
  data.writeUInt32LE(sampleRate * 2, 28);
  data.writeUInt16LE(2, 32);
  data.writeUInt16LE(16, 34);
  data.write("data", 36);
  data.writeUInt32LE(data.length - 44, 40);
  return `data:audio/wav;base64,${data.toString("base64")}`;
}

test("pauses, resumes and stops reply audio without replaying it in the side panel", async ({
  extension,
  providerServer,
}, testInfo) => {
  await extension.configureProvider(providerServer.primaryUrl);
  providerServer.agentResponder = () => ({ content: "用于验证播放操作的回复。" });
  try {
    const page = extension.page;
    await page.getByRole("button", { name: "打开 Web Assist" }).click();
    await page.getByRole("combobox", { name: "给 Agent 的指令" }).fill("请回复一句测试文本");
    await page.getByRole("button", { name: "发送指令" }).click();
    await expect.poll(() => extension.runStatuses()).toContain("completed");
    await page.getByRole("button", { name: "关闭 Web Assist" }).click();
    await isolateSidepanelEditorPort(page);
    await extension.context.addInitScript((dataUrl) => {
      if (!location.pathname.endsWith("sidepanel.html")) return;
      const fixture: NonNullable<SpeechFixture["speechFixture"]> = {
        media: [],
        release: undefined,
      };
      (window as SpeechFixture).speechFixture = fixture;
      const send = chrome.runtime.sendMessage.bind(chrome.runtime);
      chrome.runtime.sendMessage = ((request: { id: string; version: number; method: string }) => {
        if (request.method !== "server.tts") return send(request);
        return new Promise<unknown>((resolve) => {
          fixture.release = () => {
            fixture.release = undefined;
            resolve({ version: request.version, id: request.id, ok: true, value: { dataUrl } });
          };
        });
      }) as typeof chrome.runtime.sendMessage;
      window.Audio = new Proxy(window.Audio, {
        construct(AudioElement, args: ConstructorParameters<typeof Audio>) {
          const audio = new AudioElement(...args);
          fixture.media.push(audio);
          return audio;
        },
      });
    }, silentAudio());

    const panel = await extension.openExtensionPage("sidepanel.html");
    await panel.setViewportSize({ width: 360, height: 820 });
    const read = panel.getByRole("button", { name: "朗读这条消息", exact: true });
    const release = async () => {
      await expect
        .poll(() => panel.evaluate(() => Boolean((window as SpeechFixture).speechFixture?.release)))
        .toBe(true);
      await panel.evaluate(() => (window as SpeechFixture).speechFixture?.release?.());
    };
    const media = () =>
      panel.evaluate(() => {
        const items = (window as SpeechFixture).speechFixture?.media ?? [];
        const latest = items.at(-1);
        return {
          count: items.length,
          paused: latest?.paused,
          time: latest?.currentTime ?? 0,
          src: latest?.getAttribute("src"),
        };
      });

    await expect(read).toBeVisible();
    await read.click();
    const cancel = panel.getByRole("button", { name: "取消朗读", exact: true });
    await expect(cancel).toBeVisible();
    await cancel.click();
    await release();
    await expect(read).toBeVisible();
    expect((await media()).count).toBe(0);

    await read.click();
    await release();
    const pause = panel.getByRole("button", { name: "暂停朗读", exact: true });
    await expect(pause).toBeVisible();
    await expect.poll(async () => (await media()).time).toBeGreaterThan(0.1);
    await pause.click();
    const paused = await media();
    expect(paused).toMatchObject({ count: 1, paused: true });
    await panel.screenshot({ path: testInfo.outputPath("reply-speech-paused-360.png") });

    await panel.getByRole("button", { name: "继续朗读", exact: true }).click();
    await expect(pause).toBeVisible();
    await expect.poll(async () => (await media()).time).toBeGreaterThan(paused.time);
    expect((await media()).count).toBe(1);
    await panel.getByRole("button", { name: "停止朗读", exact: true }).click();
    await expect(read).toBeFocused();
    expect(await media()).toMatchObject({ count: 1, paused: true, src: null });

    await read.click();
    await release();
    await expect(pause).toBeVisible();
    await panel.getByRole("button", { name: "更多对话操作" }).click();
    await panel.getByRole("menuitem", { name: "设置", exact: true }).click();
    await expect(panel.getByRole("heading", { name: "快捷配置" })).toBeVisible();
    await expect.poll(media).toMatchObject({ count: 2, paused: true, src: null });
  } finally {
    delete providerServer.agentResponder;
  }
});
