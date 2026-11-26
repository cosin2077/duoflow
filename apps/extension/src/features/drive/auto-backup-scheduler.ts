export const DRIVE_AUTO_BACKUP_ALARM = "duoflow-drive-auto-backup";
export const ARCHIVE_AUTO_BACKUP_ALARM = "duoflow-archive-auto-backup";
const AUTO_BACKUP_DELAY_MINUTES = 0.5;
const AUTO_BACKUP_SCHEDULE_THROTTLE_MS = 5_000;

interface AlarmApi {
  clear(name: string): Promise<boolean>;
  create(name: string, alarmInfo: chrome.alarms.AlarmCreateInfo): Promise<void>;
}

export class DriveAutoBackupScheduler {
  private inFlight: Promise<void> | undefined;
  private queued = false;
  private enabled = true;
  private lastScheduledAt = -Infinity;

  constructor(
    private readonly alarms: AlarmApi,
    private readonly runBackup: () => Promise<unknown>,
    private readonly alarmName = DRIVE_AUTO_BACKUP_ALARM,
    private readonly now: () => number = () => Date.now(),
  ) {}

  async schedule(): Promise<void> {
    if (!this.enabled) return;
    if (this.inFlight !== undefined) {
      this.queued = true;
      return;
    }
    const current = this.now();
    if (current - this.lastScheduledAt < AUTO_BACKUP_SCHEDULE_THROTTLE_MS) {
      return;
    }
    this.lastScheduledAt = current;
    await this.alarms.create(this.alarmName, {
      delayInMinutes: AUTO_BACKUP_DELAY_MINUTES,
    });
  }

  async reconcile(enabled: boolean): Promise<void> {
    this.enabled = enabled;
    this.lastScheduledAt = -Infinity;
    if (enabled) {
      await this.schedule();
      return;
    }
    this.queued = false;
    await this.alarms.clear(this.alarmName);
  }

  async handleAlarm(): Promise<void> {
    if (this.inFlight !== undefined) {
      this.queued = true;
      return this.inFlight;
    }
    const running = this.runBackup().then(() => undefined);
    this.inFlight = running;
    try {
      await running;
    } finally {
      this.inFlight = undefined;
      this.lastScheduledAt = -Infinity;
      if (this.queued) {
        this.queued = false;
        await this.schedule();
      }
    }
  }
}
