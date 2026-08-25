import { createHash, randomUUID } from "node:crypto";

import WebSocket, { type RawData } from "ws";

const EDGE_TOKEN = "6A5AA1D4EAFF4E9FB37E23D68491D6F4";
const EDGE_GEC_VERSION = "1-143.0.3650.75";
const EDGE_ORIGIN = "chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold";
const EDGE_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0";

function escapeXml(value: string): string {
  return value.replace(/[<>&'"]/gu, (character) => {
    const entities: Record<string, string> = {
      "<": "&lt;",
      ">": "&gt;",
      "&": "&amp;",
      "'": "&apos;",
      '"': "&quot;",
    };
    return entities[character] ?? character;
  });
}

function edgeSignature(): string {
  let ticks = Date.now() / 1_000 + 11_644_473_600;
  ticks -= ticks % 300;
  ticks *= 10_000_000;
  return createHash("sha256")
    .update(`${Math.round(ticks)}${EDGE_TOKEN}`, "ascii")
    .digest("hex")
    .toUpperCase();
}

export function parseEdgeAudioFrame(frame: Buffer): Buffer | undefined {
  if (frame.length < 2) return undefined;
  const audioStart = 2 + frame.readUInt16BE(0);
  return audioStart < frame.length ? frame.subarray(audioStart) : undefined;
}

function rawDataBuffer(data: RawData): Buffer {
  if (Array.isArray(data)) return Buffer.concat(data);
  if (data instanceof ArrayBuffer) return Buffer.from(new Uint8Array(data));
  return Buffer.from(data);
}

export function synthesizeEdgeSpeech(
  text: string,
  voice = "zh-CN-XiaoxiaoNeural",
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const requestId = randomUUID().replaceAll("-", "");
    const connectionId = randomUUID().replaceAll("-", "");
    const url =
      "wss://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1" +
      `?TrustedClientToken=${EDGE_TOKEN}&Sec-MS-GEC=${edgeSignature()}` +
      `&Sec-MS-GEC-Version=${EDGE_GEC_VERSION}&ConnectionId=${connectionId}`;
    const socket = new WebSocket(url, {
      origin: EDGE_ORIGIN,
      headers: { "user-agent": EDGE_USER_AGENT },
    });
    const chunks: Buffer[] = [];
    let settled = false;
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      if (error) reject(error);
      else if (chunks.length === 0) reject(new Error("Edge TTS 未返回音频"));
      else resolve(Buffer.concat(chunks));
    };
    const timeout = setTimeout(() => {
      socket.terminate();
      finish(new Error("Edge TTS 请求超时"));
    }, 15_000);
    timeout.unref();
    socket.on("open", () => {
      socket.send(
        `X-Timestamp:${new Date().toUTCString()}\r\nContent-Type:application/json; charset=utf-8\r\nPath:speech.config\r\n\r\n${JSON.stringify(
          {
            context: {
              synthesis: {
                audio: {
                  metadataoptions: {
                    sentenceBoundaryEnabled: "false",
                    wordBoundaryEnabled: "false",
                  },
                  outputFormat: "audio-24khz-48kbitrate-mono-mp3",
                },
              },
            },
          },
        )}`,
      );
      socket.send(
        `X-RequestId:${requestId}\r\nContent-Type:application/ssml+xml\r\nX-Timestamp:${new Date().toISOString()}\r\nPath:ssml\r\n\r\n` +
          `<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='zh-CN'>` +
          `<voice name='${escapeXml(voice)}'><prosody pitch='+0Hz' rate='+0%' volume='+0%'>` +
          `${escapeXml(text)}</prosody></voice></speak>`,
      );
    });
    socket.on("message", (data: RawData, isBinary: boolean) => {
      if (isBinary) {
        const audio = parseEdgeAudioFrame(rawDataBuffer(data));
        if (audio) chunks.push(audio);
        return;
      }
      if (String(data).includes("turn.end")) socket.close();
    });
    socket.on("close", () => finish());
    socket.on("error", (error) => finish(new Error(`Edge TTS 失败: ${error.message}`)));
  });
}
