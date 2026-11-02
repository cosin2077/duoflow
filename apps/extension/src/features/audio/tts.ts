import { domainError } from "@web-assist/contracts";
import { z } from "zod";

const TtsOptionsSchema = z
  .object({
    mode: z.enum(["auto", "browser", "companion", "server"]).default("auto"),
    voice: z.string().min(1).max(80).optional(),
    rate: z.number().int().min(90).max(500).optional(),
  })
  .strict();

export interface CompanionTtsClient {
  health(): Promise<{ capabilities: { tts?: number | undefined } }>;
  call(method: string, params: unknown): Promise<unknown>;
}

export interface BrowserSpeech {
  speak(text: string, options: { voice?: string; rate?: number }): Promise<void>;
}

export interface ServerSpeech {
  speak(text: string, options: { voice?: string; rate?: number }): Promise<void>;
}

export class TtsService {
  constructor(
    private readonly companion: CompanionTtsClient,
    private readonly browser: BrowserSpeech,
    private readonly server?: ServerSpeech,
  ) {}

  async speak(text: string, input: unknown = {}): Promise<void> {
    const options = TtsOptionsSchema.parse(input);
    if (options.mode === "server" || options.mode === "auto") {
      if (!this.server) {
        if (options.mode === "server") {
          throw domainError("PROVIDER_ERROR", "Server TTS 未配置", true);
        }
      } else {
        try {
          await this.server.speak(text, {
            ...(options.voice ? { voice: options.voice } : {}),
            ...(options.rate ? { rate: options.rate } : {}),
          });
          return;
        } catch (error) {
          if (options.mode === "server") {
            throw domainError(
              "PROVIDER_ERROR",
              error instanceof Error ? error.message : "Server TTS 不可用",
              true,
            );
          }
        }
      }
    }
    if (options.mode === "companion" || options.mode === "auto") {
      try {
        const health = await this.companion.health();
        if (!health.capabilities.tts) throw new Error("TTS capability is unavailable");
        await this.companion.call("tts.speak", {
          text,
          ...(options.voice ? { voice: options.voice } : {}),
          ...(options.rate ? { rate: options.rate } : {}),
        });
        return;
      } catch (error) {
        if (options.mode === "companion") {
          throw domainError(
            "COMPANION_UNAVAILABLE",
            error instanceof Error ? error.message : "Native Companion TTS is unavailable",
            true,
          );
        }
      }
    }
    await this.browser.speak(text, {
      ...(options.voice ? { voice: options.voice } : {}),
      ...(options.rate ? { rate: options.rate } : {}),
    });
  }
}

const BROWSER_SPEECH_TIMEOUT_MS = 120_000;

export const browserSpeech: BrowserSpeech = {
  speak(text, options) {
    return new Promise<void>((resolve, reject) => {
      const utterance = new SpeechSynthesisUtterance(text);
      utterance.rate = options.rate ? Math.min(2.5, Math.max(0.5, options.rate / 180)) : 1;
      if (options.voice) {
        utterance.voice =
          speechSynthesis.getVoices().find((voice) => voice.name === options.voice) ?? null;
      }
      // 引擎可能被外部 cancel() 或静默失败，onend/onerror 都不会触发；
      // 没有兜底时这个 Promise 永不到期，调用方会一直挂着。
      // 但看门狗只在"引擎彻底没动静"时才该触发：固定总时长会把正常的长文朗读
      // （超过 2 分钟）误杀，所以每次 boundary/进度事件都重置它。
      let timer: ReturnType<typeof setTimeout> | undefined;
      const finish = (settle: () => void) => {
        if (timer !== undefined) clearTimeout(timer);
        utterance.onend = null;
        utterance.onerror = null;
        utterance.onboundary = null;
        settle();
      };
      const armWatchdog = () => {
        if (timer !== undefined) clearTimeout(timer);
        timer = setTimeout(
          () =>
            finish(() => {
              speechSynthesis.cancel();
              reject(new Error("Browser speech synthesis timed out"));
            }),
          BROWSER_SPEECH_TIMEOUT_MS,
        );
      };
      utterance.onboundary = () => armWatchdog();
      utterance.onend = () => finish(resolve);
      utterance.onerror = () => finish(() => reject(new Error("Browser speech synthesis failed")));
      armWatchdog();
      speechSynthesis.speak(utterance);
    });
  },
};
