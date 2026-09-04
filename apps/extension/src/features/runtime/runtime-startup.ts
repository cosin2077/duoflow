export class RuntimeStartupGate {
  private pending: Promise<void> | undefined;

  constructor(
    private readonly reconcile: () => Promise<unknown>,
    private readonly startScheduler: () => Promise<void>,
    private readonly scheduleRetry: () => Promise<void> | void = () => undefined,
    private readonly onError?: (error: unknown, stage: "startup" | "retry-schedule") => void,
  ) {}

  ensureReady(): Promise<void> {
    if (this.pending !== undefined) return this.pending;
    const attempt = this.reconcile().then(() => this.startScheduler());
    const tracked = attempt.catch(async (error: unknown) => {
      if (this.pending === tracked) this.pending = undefined;
      this.report(error, "startup");
      try {
        await this.scheduleRetry();
      } catch (retryError) {
        this.report(retryError, "retry-schedule");
      }
      throw error;
    });
    this.pending = tracked;
    return tracked;
  }

  private report(error: unknown, stage: "startup" | "retry-schedule"): void {
    try {
      this.onError?.(error, stage);
    } catch {
      // Diagnostics must not replace the startup failure or retry behavior.
    }
  }
}
