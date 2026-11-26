import { describe, expect, it, vi } from "vitest";
import {
  isOffscreenNotificationSoundMessage,
  OFFSCREEN_NOTIFICATION_SOUND_MESSAGE,
  OffscreenNotificationSoundService,
} from "./notification-sound";

describe("notification-sound", () => {
  it("validates offscreen sound messages strictly", () => {
    expect(
      isOffscreenNotificationSoundMessage({
        type: OFFSCREEN_NOTIFICATION_SOUND_MESSAGE,
        kind: "completed",
      }),
    ).toBe(true);
    expect(
      isOffscreenNotificationSoundMessage({
        type: OFFSCREEN_NOTIFICATION_SOUND_MESSAGE,
        kind: "approval",
      }),
    ).toBe(true);
    expect(
      isOffscreenNotificationSoundMessage({
        type: OFFSCREEN_NOTIFICATION_SOUND_MESSAGE,
        kind: "unknown",
      }),
    ).toBe(false);
    expect(isOffscreenNotificationSoundMessage(null)).toBe(false);
  });

  it("acquires the offscreen document, sends the chime message, and releases on success or error", async () => {
    const release = vi.fn(async () => undefined);
    const acquire = vi.fn(async () => release);
    const sendMessage = vi
      .fn()
      .mockResolvedValueOnce({ ok: true })
      .mockRejectedValueOnce(new Error("offscreen closed"));

    const service = new OffscreenNotificationSoundService({
      coordinator: { acquire },
      runtime: { sendMessage },
    });

    await expect(service.play("completed")).resolves.toBe(true);
    expect(sendMessage).toHaveBeenCalledWith({
      type: OFFSCREEN_NOTIFICATION_SOUND_MESSAGE,
      kind: "completed",
    });
    expect(release).toHaveBeenCalledTimes(1);

    await expect(service.play("failed")).resolves.toBe(false);
    expect(release).toHaveBeenCalledTimes(2);
  });
});
