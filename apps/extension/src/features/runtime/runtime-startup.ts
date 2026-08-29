export class RuntimeStartupGate {
  private pending: Promise<void> | undefined;

  constructor(
    private readonly reconcile: () => Promise<unknown>,
    private readonly startScheduler: () => Promise<void>,
    private readonly scheduleRetry: () => Promise<void> | void = () => undefined,
  ) {}

  ensureReady(): Promise<void> {
    if (this.pending !== undefined) return this.pending;
    const attempt = this.reconcile().then(() => this.startScheduler());
    const tracked = attempt.catch(async (error: unknown) => {
      if (this.pending === tracked) this.pending = undefined;
      try {
        await this.scheduleRetry();
      } catch {
        // A later browser event can still call ensureReady directly.
      }
      throw error;
    });
    this.pending = tracked;
    return tracked;
  }
}
