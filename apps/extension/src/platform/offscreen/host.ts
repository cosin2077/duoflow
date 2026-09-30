interface OffscreenApi {
  hasDocument(): Promise<boolean>;
  createDocument(input: { url: string; reasons: string[]; justification: string }): Promise<void>;
  closeDocument(): Promise<void>;
}

export type OffscreenPurpose = "clipboard" | "recording";

export interface OffscreenLease {
  release(): Promise<void>;
}

/** Owns the single offscreen document shared by clipboard and recording. */
export class OffscreenHost {
  private tail: Promise<unknown> = Promise.resolve();
  private leases = 0;
  private createdHere = false;

  constructor(
    private readonly offscreen: OffscreenApi,
    private readonly retainDocument: () => Promise<boolean> = async () => false,
  ) {}

  acquire(_purpose: OffscreenPurpose): Promise<OffscreenLease> {
    return this.serialize(async () => {
      if (!(await this.offscreen.hasDocument())) {
        await this.offscreen.createDocument({
          url: "offscreen.html",
          reasons: ["CLIPBOARD", "USER_MEDIA"],
          justification: "Write clipboard text and capture user-started tab recordings",
        });
        this.createdHere = true;
      }
      this.leases += 1;
      let released = false;
      return {
        release: () =>
          this.serialize(async () => {
            if (released) return;
            released = true;
            this.leases -= 1;
            if (this.leases !== 0 || !this.createdHere) return;
            const retained = await this.retainDocument().catch(() => true);
            if (!retained) {
              if (await this.offscreen.hasDocument()) await this.offscreen.closeDocument();
              this.createdHere = false;
            }
          }),
      };
    });
  }

  private serialize<T>(task: () => Promise<T>): Promise<T> {
    const result = this.tail.then(task, task);
    this.tail = result.catch(() => undefined);
    return result;
  }
}
