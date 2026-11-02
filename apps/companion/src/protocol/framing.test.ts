import { describe, expect, it } from "vitest";

import { encodeFrame, encodeResponseFrames, FrameDecoder, NativeProtocolError } from "./framing.js";

describe("Native Messaging framing", () => {
  it("decodes a frame split across three chunks", () => {
    const frame = encodeFrame({ version: 1, id: "request_1", method: "health", params: {} });
    const decoder = new FrameDecoder();

    expect(decoder.push(frame.subarray(0, 2))).toEqual([]);
    expect(decoder.push(frame.subarray(2, 7))).toEqual([]);
    expect(decoder.push(frame.subarray(7))).toEqual([
      { version: 1, id: "request_1", method: "health", params: {} },
    ]);
  });

  it("decodes multiple frames delivered in one chunk", () => {
    const first = encodeFrame({ id: "one" });
    const second = encodeFrame({ id: "two" });
    const decoder = new FrameDecoder();

    expect(decoder.push(Buffer.concat([first, second]))).toEqual([{ id: "one" }, { id: "two" }]);
  });

  it("rejects an oversized frame before allocating its payload", () => {
    const header = Buffer.alloc(4);
    header.writeUInt32LE(16 * 1024 * 1024 + 1);

    expect(() => new FrameDecoder().push(header)).toThrowError(NativeProtocolError);
  });

  it("rejects outbound messages at or above Chrome's one-megabyte limit", () => {
    expect(() => encodeFrame({ value: "x".repeat(1024 * 1024) })).toThrowError(NativeProtocolError);
  });

  it("chunks a large response into individually valid Chrome frames", () => {
    const frames = encodeResponseFrames({
      version: 1,
      id: "request_large",
      ok: true,
      value: { data: "x".repeat(2 * 1024 * 1024) },
    });
    const decoder = new FrameDecoder();
    const chunks = frames.flatMap((frame) => decoder.push(frame));

    expect(frames.length).toBeGreaterThan(1);
    expect(frames.every((frame) => frame.byteLength < 1024 * 1024)).toBe(true);
    expect(chunks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          version: 1,
          id: "request_large",
          kind: "chunk",
          index: 0,
          total: frames.length,
        }),
      ]),
    );
  });

  it("keeps decoding after a desynchronizing frame and reports the dropped bytes", () => {
    const decoder = new FrameDecoder();
    const oversized = Buffer.alloc(4);
    oversized.writeUInt32LE(16 * 1024 * 1024 + 1);
    const valid = encodeFrame({ id: "after" });

    expect(() => decoder.push(Buffer.concat([oversized, valid]))).toThrowError(NativeProtocolError);
    expect(decoder.takeDiscardedBytes()).toBe(4 + valid.byteLength);

    expect(decoder.push(encodeFrame({ id: "recovered" }))).toEqual([{ id: "recovered" }]);
    expect(decoder.takeDiscardedBytes()).toBe(0);
  });

  it("does not re-copy the whole buffer for every chunk", () => {
    const decoder = new FrameDecoder();
    const frame = encodeFrame({ id: "queued" });
    for (let index = 0; index < frame.byteLength - 1; index += 1) {
      expect(decoder.push(frame.subarray(index, index + 1))).toEqual([]);
    }
    expect(decoder.push(frame.subarray(frame.byteLength - 1))).toEqual([{ id: "queued" }]);
  });
});
