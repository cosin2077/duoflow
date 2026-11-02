import { createId } from "@web-assist/contracts";
import { describe, expect, it, vi } from "vitest";

import { encodeFrame, FrameDecoder } from "./framing.js";
import { NativeHostSession } from "./host.js";

describe("NativeHostSession", () => {
  it("dispatches partial framed input and emits a correlated response frame", async () => {
    const id = createId("request");
    const request = encodeFrame({ version: 1, id, method: "health", params: {} });
    const router = {
      dispatch: vi.fn(async () => ({
        version: 1 as const,
        id,
        ok: true as const,
        value: { protocolVersion: 1 },
      })),
    };
    const session = new NativeHostSession(router);

    await expect(session.push(request.subarray(0, 3))).resolves.toEqual([]);
    const output = await session.push(request.subarray(3));

    expect(router.dispatch).toHaveBeenCalledOnce();
    expect(output.flatMap((frame) => new FrameDecoder().push(frame))).toEqual([
      { version: 1, id, ok: true, value: { protocolVersion: 1 } },
    ]);
  });

  it("dispatches multiple framed requests concurrently", async () => {
    let release: () => void = () => undefined;
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    const invoked: string[] = [];
    const router = {
      dispatch: vi.fn(async (message: unknown) => {
        const { id } = message as { id: string };
        invoked.push(id);
        if (id === "slow") await released;
        return { version: 1 as const, id, ok: true as const, value: {} };
      }),
    };
    const session = new NativeHostSession(router);
    const frames = Buffer.concat([
      encodeFrame({ version: 1, id: "slow", method: "health", params: {} }),
      encodeFrame({ version: 1, id: "cancel", method: "health", params: {} }),
    ]);

    const pending = session.push(frames);
    await vi.waitFor(() => expect(invoked).toEqual(["slow", "cancel"]));
    release();
    await expect(pending).resolves.toHaveLength(2);
  });

  it("answers a framing error with a failure frame instead of hanging the request", async () => {
    const router = {
      dispatch: vi.fn(async () => ({ version: 1 as const, id: "x", ok: true as const, value: {} })),
    };
    const session = new NativeHostSession(router);
    const header = Buffer.alloc(4);
    header.writeUInt32LE(0);

    const frames = await session.push(header);
    const decoded = frames.flatMap((frame) => new FrameDecoder().push(frame));

    expect(router.dispatch).not.toHaveBeenCalled();
    expect(decoded).toEqual([
      expect.objectContaining({
        ok: false,
        id: "protocol",
        error: expect.objectContaining({ code: "INVALID_MESSAGE" }),
      }),
    ]);
  });

  it("rejects new inbound work after close", async () => {
    const router = {
      dispatch: vi.fn(async () => ({ version: 1 as const, id: "x", ok: true as const, value: {} })),
    };
    const session = new NativeHostSession(router);
    session.close();

    await expect(
      session.push(encodeFrame({ version: 1, id: "late", method: "health", params: {} })),
    ).resolves.toEqual([]);
    expect(router.dispatch).not.toHaveBeenCalled();
  });
});
