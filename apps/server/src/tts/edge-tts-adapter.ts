import crypto from "node:crypto";
import WebSocket, { type ClientOptions } from "ws";
import { errorMessage } from "../shared/errors.js";

const EDGE_TOKEN = "6A5AA1D4EAFF4E9FB37E23D68491D6F4";
const EDGE_GEC_VERSION = "1-143.0.3650.75";
const EDGE_ORIGIN = "chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold";
const EDGE_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0";

function edgeSecMsGec(): string {
  let ticks = Date.now() / 1000 + 11_644_473_600;
  ticks -= ticks % 300;
  return crypto
    .createHash("sha256")
    .update(`${Math.round(ticks * 1e7)}${EDGE_TOKEN}`, "ascii")
    .digest("hex")
    .toUpperCase();
}

function escapeXml(value: string): string {
  const escapes: Readonly<Record<string, string>> = {
    "<": "&lt;",
    ">": "&gt;",
    "&": "&amp;",
    "'": "&apos;",
    '"': "&quot;",
  };
  return value.replace(/[<>&'"]/g, (character) => escapes[character] ?? character);
}

export class EdgeTtsAdapter {
  constructor(
    private readonly connect: (url: string, options: ClientOptions) => WebSocket = (url, options) =>
      new WebSocket(url, options),
  ) {}

  async synthesize(text: string, voice = "zh-CN-XiaoxiaoNeural"): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      const url =
        `wss://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1?TrustedClientToken=${EDGE_TOKEN}` +
        `&Sec-MS-GEC=${edgeSecMsGec()}&Sec-MS-GEC-Version=${EDGE_GEC_VERSION}&ConnectionId=${crypto.randomUUID()}`;
      let socket: WebSocket;
      try {
        socket = this.connect(url, { origin: EDGE_ORIGIN, headers: { "User-Agent": EDGE_UA } });
      } catch (error) {
        reject(new Error(`edge-tts 连接失败: ${errorMessage(error)}`, { cause: error }));
        return;
      }
      const chunks: Buffer[] = [];
      let turnEnded = false;
      const requestId = crypto.randomUUID();
      const configMessage =
        `X-Timestamp:${new Date().toUTCString()}\r\nContent-Type:application/json; charset=utf-8\r\nPath:speech.config\r\n\r\n` +
        JSON.stringify({
          context: {
            synthesis: {
              audio: {
                metadataoptions: { sentenceBoundaryEnabled: "false", wordBoundaryEnabled: "false" },
                outputFormat: "audio-24khz-48kbitrate-mono-mp3",
              },
            },
          },
        });
      const ssmlMessage =
        `X-RequestId:${requestId}\r\nContent-Type:application/ssml+xml\r\nX-Timestamp:${new Date().toISOString()}Z\r\nPath:ssml\r\n\r\n` +
        `<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='zh-CN'><voice name='${escapeXml(voice)}'><prosody pitch='+0Hz' rate='+0%' volume='+0%'>${escapeXml(text)}</prosody></voice></speak>`;
      const timeout = setTimeout(() => {
        socket.terminate();
        reject(new Error("edge-tts 超时（15s）"));
      }, 15_000);
      socket.on("open", () => {
        socket.send(configMessage);
        socket.send(ssmlMessage);
      });
      socket.on("message", (data, isBinary) => {
        if (isBinary) {
          const buffer = Buffer.from(data as ArrayBuffer);
          if (buffer.length >= 2) {
            const start = 2 + buffer.readUInt16BE(0);
            if (start < buffer.length) chunks.push(buffer.subarray(start));
          }
        } else if (/^Path:turn\.end\r?$/m.test(String(data))) {
          turnEnded = true;
          socket.close();
        }
      });
      socket.on("close", () => {
        clearTimeout(timeout);
        if (turnEnded) resolve(Buffer.concat(chunks));
        else reject(new Error("edge-tts 连接中断，音频未完成"));
      });
      socket.on("error", (error) => {
        clearTimeout(timeout);
        socket.terminate();
        reject(new Error(`edge-tts 失败: ${error.message}`, { cause: error }));
      });
    });
  }
}
