import { describe, expect, it, vi } from "vitest";

import { TtsCapability } from "./tts.js";

describe("TtsCapability", () => {
  it("passes text and voice as separate say arguments without a shell", async () => {
    const run = vi.fn(async () => undefined);
    const tts = new TtsCapability(run);

    await tts.speak({ text: "hello; touch /tmp/not-executed", voice: "Ting-Ting", rate: 180 });

    expect(run).toHaveBeenCalledWith("/usr/bin/say", [
      "-v",
      "Ting-Ting",
      "-r",
      "180",
      "hello; touch /tmp/not-executed",
    ]);
  });

  it("rejects unsafe voice names", async () => {
    const tts = new TtsCapability(vi.fn());

    await expect(tts.speak({ text: "hello", voice: "voice; rm -rf" })).rejects.toMatchObject({
      code: "INVALID_MESSAGE",
    });
  });
});
