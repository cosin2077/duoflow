import { CompanionClient } from "../companion/client";
import { chromeServerSource } from "../server/source";
import { browserSpeech, TtsService } from "./tts";

const serverSpeech = {
  async speak(text: string, options: { voice?: string; rate?: number }) {
    const ttsSource = chromeServerSource.tts;
    if (!ttsSource) throw new Error("Server TTS 未配置");
    const dataUrl = await ttsSource({ text, ...options });
    await new Audio(dataUrl).play();
  },
};
export const defaultTts = new TtsService(new CompanionClient(), browserSpeech, serverSpeech);
