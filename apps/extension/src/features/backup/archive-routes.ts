import { z } from "zod";

import type { RpcRouter } from "../../platform/messaging/router";
import type { ServerArchiveService } from "./server-archive-service";

export function registerArchiveRoutes<T extends RpcRouter>(
  router: T,
  service: ServerArchiveService,
): T {
  return router
    .register("archive.server.backup", z.object({}).strict(), () => service.backup())
    .register("archive.server.list", z.object({}).strict(), () => service.list())
    .register(
      "archive.server.restore",
      z.object({ id: z.string().regex(/^snapshot_[a-f0-9]{32}$/) }).strict(),
      ({ id }) => service.restore(id),
    );
}
