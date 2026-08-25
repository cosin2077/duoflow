import { describe, expect, it } from "vitest";

import { parseEdgeAudioFrame } from "./edge-tts";

describe("Edge TTS framing", () => {
  it("removes the binary protocol header and preserves only MP3 bytes", () => {
    const header = Buffer.from("Path:audio\r\n", "ascii");
    const audio = Buffer.from([0xff, 0xfb, 0x90, 0x64]);
    const frame = Buffer.alloc(2 + header.length + audio.length);
    frame.writeUInt16BE(header.length, 0);
    header.copy(frame, 2);
    audio.copy(frame, 2 + header.length);

    expect(parseEdgeAudioFrame(frame)).toEqual(audio);
    expect(parseEdgeAudioFrame(Buffer.from([0x00]))).toBeUndefined();
  });
});
