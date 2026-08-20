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
});
