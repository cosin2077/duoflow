export const DRIVE_AUTO_BACKUP_ALARM = "web-assist-drive-auto-backup";
const AUTO_BACKUP_DELAY_MINUTES = 0.5;

interface AlarmApi {
  clear(name: string): Promise<boolean>;
  create(name: string, alarmInfo: chrome.alarms.AlarmCreateInfo): Promise<void>;
}

export class DriveAutoBackupScheduler {
  private inFlight: Promise<void> | undefined;
  private queued = false;

  constructor(
    private readonly alarms: AlarmApi,
    private readonly runBackup: () => Promise<unknown>,
  ) {}

  async schedule(): Promise<void> {
    if (this.inFlight !== undefined) {
      this.queued = true;
      return;
    }
    await this.alarms.create(DRIVE_AUTO_BACKUP_ALARM, {
      delayInMinutes: AUTO_BACKUP_DELAY_MINUTES,
    });
  }

  async reconcile(enabled: boolean): Promise<void> {
    if (enabled) {
      await this.schedule();
      return;
    }
    this.queued = false;
    await this.alarms.clear(DRIVE_AUTO_BACKUP_ALARM);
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
      if (this.queued) {
        this.queued = false;
        await this.schedule();
      }
    }
  }
}
