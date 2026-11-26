import { describe, expect, it, vi } from "vitest";

import { DRIVE_AUTO_BACKUP_ALARM, DriveAutoBackupScheduler } from "./auto-backup-scheduler";

function alarmApi() {
  return {
    clear: vi.fn(async () => true),
    create: vi.fn(async () => undefined),
  };
}

describe("DriveAutoBackupScheduler", () => {
  it("throttles rapid changes into one replaceable 30-second Chrome alarm", async () => {
    const alarms = alarmApi();
    let now = 10_000;
    const scheduler = new DriveAutoBackupScheduler(
      alarms,
      vi.fn(async () => undefined),
      DRIVE_AUTO_BACKUP_ALARM,
      () => now,
    );

    await scheduler.schedule();
    await scheduler.schedule();
    expect(alarms.create).toHaveBeenCalledTimes(1);

    now += 5_000;
    await scheduler.schedule();
    expect(alarms.create).toHaveBeenCalledTimes(2);
    expect(alarms.create).toHaveBeenLastCalledWith(DRIVE_AUTO_BACKUP_ALARM, {
      delayInMinutes: 0.5,
    });
  });

  it("coalesces changes during upload into one queued follow-up alarm", async () => {
    const alarms = alarmApi();
    const release = Promise.withResolvers<void>();
    const runBackup = vi
      .fn<() => Promise<void>>()
      .mockImplementationOnce(() => release.promise)
      .mockResolvedValue(undefined);
    const scheduler = new DriveAutoBackupScheduler(alarms, runBackup);

    const first = scheduler.handleAlarm();
    const queued = scheduler.handleAlarm();
    expect(runBackup).toHaveBeenCalledOnce();
    release.resolve();
    await Promise.all([first, queued]);

    expect(alarms.create).toHaveBeenCalledOnce();
    await scheduler.handleAlarm();
    expect(runBackup).toHaveBeenCalledTimes(2);
  });

  it("clears a pending alarm when automatic backup is disabled", async () => {
    const alarms = alarmApi();
    const scheduler = new DriveAutoBackupScheduler(
      alarms,
      vi.fn(async () => undefined),
    );

    await scheduler.reconcile(false);

    expect(alarms.clear).toHaveBeenCalledWith(DRIVE_AUTO_BACKUP_ALARM);
    expect(alarms.create).not.toHaveBeenCalled();
  });

  it("does not schedule new alarms after automatic backup is disabled", async () => {
    const alarms = alarmApi();
    const scheduler = new DriveAutoBackupScheduler(
      alarms,
      vi.fn(async () => undefined),
    );

    await scheduler.reconcile(false);
    await scheduler.schedule();

    expect(alarms.create).not.toHaveBeenCalled();
    expect(alarms.clear).toHaveBeenCalledWith(DRIVE_AUTO_BACKUP_ALARM);
  });

  it("drops a queued follow-up when disabled while an upload is in flight", async () => {
    const alarms = alarmApi();
    const release = Promise.withResolvers<void>();
    const scheduler = new DriveAutoBackupScheduler(
      alarms,
      vi.fn<() => Promise<void>>().mockImplementationOnce(() => release.promise),
    );

    const first = scheduler.handleAlarm();
    await scheduler.schedule();
    await scheduler.reconcile(false);
    release.resolve();
    await first;

    expect(alarms.create).not.toHaveBeenCalled();
  });
});
