export const OFFSCREEN_CLIPBOARD_REASON = "CLIPBOARD";
export const OFFSCREEN_BLOBS_REASON = "BLOBS";
export const OFFSCREEN_AUDIO_REASON = "AUDIO_PLAYBACK";
export const OFFSCREEN_USER_MEDIA_REASON = "USER_MEDIA";

export const OFFSCREEN_LEASES_KEY = "duoflow.offscreen.persistentLeases.v1";

interface OffscreenApi {
  hasDocument(): Promise<boolean>;
  createDocument(input: { url: string; reasons: string[]; justification: string }): Promise<void>;
  closeDocument(): Promise<void>;
}

interface LeaseStorage {
  get(key: string): Promise<Record<string, unknown>>;
  set(value: Record<string, unknown>): Promise<void>;
}

export class OffscreenDocumentCoordinator {
  private activeLeases = 0;
  private persistentLeases = new Set<string>();
  private readonly initialized: Promise<void>;
  private tail: Promise<void> = Promise.resolve();

  constructor(
    private readonly offscreen: OffscreenApi,
    private readonly storage: LeaseStorage,
  ) {
    this.initialized = this.storage
      .get(OFFSCREEN_LEASES_KEY)
      .then((stored) => {
        const leases = stored[OFFSCREEN_LEASES_KEY];
        if (Array.isArray(leases)) {
          this.persistentLeases = new Set(
            leases.filter((value): value is string => typeof value === "string"),
          );
        }
      })
      .catch(() => undefined);
  }

  acquire(): Promise<() => Promise<void>> {
    return this.exclusive(async () => {
      await this.initialized;
      await this.ensureDocument();
      this.activeLeases += 1;
      return this.releaseOnce();
    });
  }

  acquirePersistent(id: string): Promise<() => Promise<void>> {
    return this.exclusive(async () => {
      await this.initialized;
      await this.ensureDocument();
      this.persistentLeases.add(id);
      await this.persistLeases();
      this.activeLeases += 1;
      return this.releaseOnce();
    });
  }

  finishPersistent(id: string): Promise<void> {
    return this.exclusive(async () => {
      await this.initialized;
      this.persistentLeases.delete(id);
      await this.persistLeases();
      await this.closeWhenIdle();
    });
  }

  reconcilePersistent(activeIds: ReadonlySet<string>): Promise<void> {
    return this.exclusive(async () => {
      await this.initialized;
      this.persistentLeases = new Set([...this.persistentLeases].filter((id) => activeIds.has(id)));
      await this.persistLeases();
      await this.closeWhenIdle();
    });
  }

  private releaseOnce(): () => Promise<void> {
    let released = false;
    return async () => {
      if (released) return;
      released = true;
      await this.exclusive(async () => {
        this.activeLeases = Math.max(0, this.activeLeases - 1);
        await this.closeWhenIdle();
      });
    };
  }

  private async ensureDocument(): Promise<void> {
    if (await this.offscreen.hasDocument()) return;
    await this.offscreen.createDocument({
      url: "offscreen.html",
      reasons: [
        OFFSCREEN_CLIPBOARD_REASON,
        OFFSCREEN_BLOBS_REASON,
        OFFSCREEN_AUDIO_REASON,
        OFFSCREEN_USER_MEDIA_REASON,
      ],
      justification:
        "Write clipboard text, download binary exports, play notification chimes, and record tab video for Teach Agent outside the page context",
    });
  }

  private async persistLeases(): Promise<void> {
    await this.storage.set({ [OFFSCREEN_LEASES_KEY]: [...this.persistentLeases] });
  }

  private async closeWhenIdle(): Promise<void> {
    if (this.activeLeases !== 0 || this.persistentLeases.size !== 0) return;
    if (await this.offscreen.hasDocument()) await this.offscreen.closeDocument();
  }

  private exclusive<T>(operation: () => Promise<T>): Promise<T> {
    const task = this.tail.then(operation);
    this.tail = task.then(
      () => undefined,
      () => undefined,
    );
    return task;
  }
}
