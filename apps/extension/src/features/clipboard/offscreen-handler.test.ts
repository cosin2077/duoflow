import { describe, expect, it, vi } from "vitest";
import { handleOffscreenClipboardMessage } from "./offscreen-handler";

describe("offscreen clipboard handler", () => {
  it("writes only valid addressed text messages", async () => {
    const clipboard = { writeText: vi.fn(async () => undefined) };

    await expect(
      handleOffscreenClipboardMessage(
        {
          type: "web-assist.offscreen.clipboard.write",
          requestId: "request-1",
          text: "complete text",
        },
        clipboard,
      ),
    ).resolves.toEqual({ ok: true });
    await expect(
      handleOffscreenClipboardMessage({ type: "other" }, clipboard),
    ).resolves.toBeUndefined();
    expect(clipboard.writeText).toHaveBeenCalledOnce();
    expect(clipboard.writeText).toHaveBeenCalledWith("complete text");
  });

  it("returns a serializable failure without leaking a stack", async () => {
    const clipboard = {
      writeText: vi.fn(async () => {
        throw new Error("Clipboard unavailable");
      }),
    };

    await expect(
      handleOffscreenClipboardMessage(
        {
          type: "web-assist.offscreen.clipboard.write",
          requestId: "request-2",
          text: "content",
        },
        clipboard,
      ),
    ).resolves.toEqual({ ok: false, error: "Clipboard unavailable" });
  });
});
