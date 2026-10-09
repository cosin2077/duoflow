// @vitest-environment node
import { describe, expect, it } from "vitest";
import { packTrajectoryPayload, unpackTrajectoryPayload } from "./payload-codec";

describe("recording payload compression", () => {
  it("preserves a leading Unicode BOM through gzip roundtrip", async () => {
    const text = `\uFEFF${"原文完整".repeat(1000)}`;
    const row = {
      id: "bom",
      traceRecordId: "trace",
      hash: "hash",
      text,
      bytes: new TextEncoder().encode(text).byteLength,
    };
    const packed = await packTrajectoryPayload(row);
    expect(packed.codec).toBe("gzip");
    expect((await unpackTrajectoryPayload(packed)).text).toBe(text);
  });
  it("keeps an oversized definition plain so its own output remains readable", async () => {
    const text = JSON.stringify({ data: { content: "x".repeat(32 * 1024 * 1024) } }),
      row = {
        id: "large",
        traceRecordId: "trace",
        hash: "hash",
        text,
        bytes: new TextEncoder().encode(text).byteLength,
      };
    const packed = await packTrajectoryPayload(row);
    expect(packed.codec).toBeUndefined();
    expect((await unpackTrajectoryPayload(packed)).text).toBe(text);
  });
  it("stores physical gzip bytes and transparently restores full Unicode text", async () => {
    const text = "完整输入🙂".repeat(10000),
      row = {
        id: "one",
        traceRecordId: "trace",
        hash: "hash",
        text,
        bytes: new TextEncoder().encode(text).byteLength,
      };
    const packed = await packTrajectoryPayload(row);
    expect(packed.codec).toBe("gzip");
    expect(packed.text).toBe("");
    expect(packed.bytes).toBeLessThan(row.bytes / 10);
    expect((await unpackTrajectoryPayload(packed)).text).toBe(text);
    await expect(unpackTrajectoryPayload({ ...packed, rawBytes: 1 })).rejects.toThrow();
  });
});
