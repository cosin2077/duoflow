import { z } from "zod";

import type { RpcRouter } from "../../platform/messaging/router";
import type { CompanionBackupService } from "./backup";

const PassphraseInputSchema = z.object({ passphrase: z.string().min(8).max(1_024) }).strict();

export function registerCompanionRoutes(
  router: RpcRouter,
  backup: CompanionBackupService,
): RpcRouter {
  return router
    .register("companion.backup", PassphraseInputSchema, ({ passphrase }) =>
      backup.backup(passphrase),
    )
    .register("companion.restore", PassphraseInputSchema, ({ passphrase }) =>
      backup.restore(passphrase),
    );
}
