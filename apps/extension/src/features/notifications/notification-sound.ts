export type NotificationSoundKind = "completed" | "failed" | "approval";

export const OFFSCREEN_NOTIFICATION_SOUND_MESSAGE = "duoflow.offscreen.notification.sound";

export interface OffscreenNotificationSoundMessage {
  type: typeof OFFSCREEN_NOTIFICATION_SOUND_MESSAGE;
  kind: NotificationSoundKind;
}

const VALID_KINDS = new Set<string>(["completed", "failed", "approval"]);

export function isOffscreenNotificationSoundMessage(
  value: unknown,
): value is OffscreenNotificationSoundMessage {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    record.type === OFFSCREEN_NOTIFICATION_SOUND_MESSAGE &&
    typeof record.kind === "string" &&
    VALID_KINDS.has(record.kind)
  );
}

interface ChimeNote {
  frequency: number;
  startSec: number;
  durationSec: number;
  gain: number;
  type: OscillatorType;
}

const CHIME_PATTERNS: Record<NotificationSoundKind, readonly ChimeNote[]> = {
  // Gentle ascending major fifth (C5 -> G5): crisp, positive completion cue.
  completed: [
    { frequency: 523.25, startSec: 0, durationSec: 0.16, gain: 0.13, type: "sine" },
    { frequency: 783.99, startSec: 0.12, durationSec: 0.28, gain: 0.14, type: "sine" },
  ],
  // Warm attention double-tone (A4 -> E5): distinct approval prompt.
  approval: [
    { frequency: 440, startSec: 0, durationSec: 0.15, gain: 0.14, type: "triangle" },
    { frequency: 659.25, startSec: 0.16, durationSec: 0.24, gain: 0.14, type: "triangle" },
  ],
  // Soft descending minor third (E4 -> C4): non-jarring failure/attention cue.
  failed: [
    { frequency: 329.63, startSec: 0, durationSec: 0.17, gain: 0.13, type: "sine" },
    { frequency: 261.63, startSec: 0.14, durationSec: 0.26, gain: 0.13, type: "sine" },
  ],
};

/**
 * Synthesizes a subtle Web Audio chime with zero external audio assets.
 * Works both in the MV3 offscreen document (AUDIO_PLAYBACK reason) and in
 * extension pages (e.g. Settings preview button).
 */
export async function playNotificationChime(kind: NotificationSoundKind): Promise<boolean> {
  const AudioCtx =
    typeof AudioContext !== "undefined"
      ? AudioContext
      : (globalThis as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) return false;

  let ctx: AudioContext | undefined;
  try {
    ctx = new AudioCtx();
    if (ctx.state === "suspended") {
      await ctx.resume().catch(() => undefined);
    }
    const notes = CHIME_PATTERNS[kind];
    const baseTime = ctx.currentTime + 0.01;
    let totalSec = 0;

    for (const note of notes) {
      const osc = ctx.createOscillator();
      const gainNode = ctx.createGain();
      osc.type = note.type;
      osc.frequency.setValueAtTime(note.frequency, baseTime + note.startSec);

      const start = baseTime + note.startSec;
      const attackEnd = start + 0.015;
      const end = start + note.durationSec;
      gainNode.gain.setValueAtTime(0.0001, start);
      gainNode.gain.exponentialRampToValueAtTime(note.gain, attackEnd);
      gainNode.gain.exponentialRampToValueAtTime(0.0001, end);

      osc.connect(gainNode);
      gainNode.connect(ctx.destination);
      osc.start(start);
      osc.stop(end + 0.02);
      totalSec = Math.max(totalSec, note.startSec + note.durationSec);
    }

    await new Promise<void>((resolve) => setTimeout(resolve, Math.ceil(totalSec * 1000) + 80));
    return true;
  } catch {
    return false;
  } finally {
    if (ctx && ctx.state !== "closed") {
      await ctx.close().catch(() => undefined);
    }
  }
}

interface OffscreenNotificationSoundDependencies {
  coordinator: { acquire(): Promise<() => Promise<void>> };
  runtime: {
    sendMessage(message: OffscreenNotificationSoundMessage): Promise<unknown>;
  };
}

/**
 * Plays a synthesized notification chime through the shared MV3 offscreen
 * document. Serializes playback and never throws so sound failures cannot
 * disrupt run state transitions or desktop notifications.
 */
export class OffscreenNotificationSoundService {
  private tail: Promise<boolean> = Promise.resolve(false);

  constructor(private readonly dependencies: OffscreenNotificationSoundDependencies) {}

  play(kind: NotificationSoundKind): Promise<boolean> {
    const task = this.tail.then(() => this.performPlay(kind));
    this.tail = task.catch(() => false);
    return task;
  }

  private async performPlay(kind: NotificationSoundKind): Promise<boolean> {
    let release: (() => Promise<void>) | undefined;
    try {
      release = await this.dependencies.coordinator.acquire();
      const response = await this.dependencies.runtime.sendMessage({
        type: OFFSCREEN_NOTIFICATION_SOUND_MESSAGE,
        kind,
      });
      return (
        typeof response === "object" &&
        response !== null &&
        "ok" in response &&
        (response as { ok?: unknown }).ok === true
      );
    } catch {
      return false;
    } finally {
      if (release) {
        await release().catch(() => undefined);
      }
    }
  }
}
