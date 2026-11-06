import { z } from "zod";

import type { RpcRouter } from "../../platform/messaging/router";

export interface DriveRouteService {
  status(): Promise<unknown>;
  connect(clientId: string): Promise<unknown>;
  startManual(clientId: string): Promise<unknown>;
  completeManual(code: string): Promise<unknown>;
  test(): Promise<unknown>;
  disconnect(): Promise<{ remoteRevoked: boolean } | undefined>;
  backup(passphrase: string): Promise<unknown>;
  restore(passphrase: string): Promise<unknown>;
  runAutomaticBackup(): Promise<unknown>;
  archiveBackup?(): Promise<unknown>;
  archiveList?(): Promise<unknown>;
  archiveRestore?(id: string, sourceId?: string): Promise<unknown>;
}

const EmptySchema = z.object({}).strict();
const PassphraseSchema = z.string().min(8).max(1_024);

export function registerDriveRoutes<T extends RpcRouter>(router: T, service: DriveRouteService): T {
  const base = router
    .register("drive.status", EmptySchema, () => service.status())
    .register(
      "drive.connect",
      z.object({ clientId: z.string().trim().min(1).max(500) }).strict(),
      ({ clientId }) => service.connect(clientId),
    )
    .register(
      "drive.manual.start",
      z.object({ clientId: z.string().trim().min(1).max(500) }).strict(),
      ({ clientId }) => service.startManual(clientId),
    )
    .register(
      "drive.manual.complete",
      z.object({ code: z.string().trim().min(1).max(8_192) }).strict(),
      ({ code }) => service.completeManual(code),
    )
    .register("drive.test", EmptySchema, () => service.test())
    .register("drive.disconnect", EmptySchema, async () => {
      const result = await service.disconnect();
      return { disconnected: true as const, remoteRevoked: result?.remoteRevoked ?? false };
    })
    .register(
      "drive.backup",
      z.object({ passphrase: PassphraseSchema }).strict(),
      ({ passphrase }) => service.backup(passphrase),
    )
    .register(
      "drive.restore",
      z.object({ passphrase: PassphraseSchema }).strict(),
      ({ passphrase }) => service.restore(passphrase),
    )
    .register("drive.auto-backup.run", EmptySchema, () => service.runAutomaticBackup());
  if (service.archiveBackup && service.archiveList && service.archiveRestore) {
    const archiveBackup = service.archiveBackup.bind(service);
    const archiveList = service.archiveList.bind(service);
    const archiveRestore = service.archiveRestore.bind(service);
    return base
      .register("drive.archive.backup", EmptySchema, () => archiveBackup())
      .register("drive.archive.list", EmptySchema, () => archiveList())
      .register(
        "drive.archive.restore",
        z
          .object({
            id: z.string().regex(/^snapshot_[a-f0-9]{32}$/),
            sourceId: z.string().trim().min(1).max(512).optional(),
          })
          .strict(),
        ({ id, sourceId }) => archiveRestore(id, sourceId),
      );
  }
  return base;
}
