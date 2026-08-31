import { z } from "zod";

import type { RpcRouter } from "../../platform/messaging/router";

export interface DriveRouteService {
  status(): Promise<unknown>;
  connect(clientId: string): Promise<unknown>;
  startManual(clientId: string): Promise<unknown>;
  completeManual(code: string): Promise<unknown>;
  test(): Promise<unknown>;
  disconnect(): Promise<void>;
  backup(passphrase: string): Promise<unknown>;
  restore(passphrase: string): Promise<unknown>;
  runAutomaticBackup(): Promise<unknown>;
}

const EmptySchema = z.object({}).strict();
const PassphraseSchema = z.string().min(8).max(1_024);

export function registerDriveRoutes<T extends RpcRouter>(router: T, service: DriveRouteService): T {
  return router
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
      await service.disconnect();
      return { disconnected: true };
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
}
