import { z } from "zod";

import type { RpcRouter } from "../../platform/messaging/router";
import type { RestoreRecovery } from "./recovery";
import type { ServerArchiveService } from "./server-archive-service";

export function registerArchiveRoutes<T extends RpcRouter>(
  router: T,
  service: ServerArchiveService,
  recovery?: RestoreRecovery,
): T {
  const base = router
    .register("archive.server.backup", z.object({}).strict(), () => service.backup())
    .register("archive.server.list", z.object({}).strict(), () => service.list())
    .register(
      "archive.server.restore",
      z.object({ id: z.string().regex(/^snapshot_[a-f0-9]{32}$/) }).strict(),
      ({ id }) => service.restore(id),
    );
  if (recovery === undefined) return base;
  // An interrupted restore leaves its claim on disk, and that claim refuses every later
  // import. Without these two routes the only escape is clearing the extension data.
  return base
    .register("archive.restore.status", z.object({}).strict(), () => recovery.status())
    .register("archive.restore.recover", z.object({}).strict(), () => recovery.recover());
}
