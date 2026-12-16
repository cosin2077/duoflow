import { z } from "zod";
import type { RpcRouter } from "../../platform/messaging/router";
import { ConfigSyncPullModeSchema } from "../server/config-sync";
import { GitHubSyncRevisionSchema, GitHubSyncSnapshotIdSchema } from "./contracts";
import type { GitHubConfigSyncService } from "./service";

const EmptySchema = z.object({}).strict();
const OptionalPassphraseSchema = z.string().min(8).max(1_024).optional();

export function registerGitHubSyncRoutes<T extends RpcRouter>(
  router: T,
  service: GitHubConfigSyncService,
): T {
  return router
    .register("github-sync.status", EmptySchema, () => service.status())
    .register("github-sync.device.start", EmptySchema, () => service.startDeviceFlow())
    .register("github-sync.device.poll", EmptySchema, () => service.pollDeviceFlow())
    .register("github-sync.device.cancel", EmptySchema, () => service.cancelDeviceFlow())
    .register(
      "github-sync.pat.connect",
      z.object({ token: z.string().trim().min(1).max(1_024) }).strict(),
      ({ token }) => service.connectWithToken(token),
    )
    .register("github-sync.disconnect", EmptySchema, () => service.disconnect())
    .register("github-sync.passphrase.clear", EmptySchema, () => service.clearSavedPassphrase())
    .register(
      "github-sync.push",
      z
        .object({
          passphrase: OptionalPassphraseSchema,
          rememberPassphrase: z.boolean().optional(),
          expectedUpdatedAt: z.number().int().positive().optional(),
        })
        .strict(),
      (options) => service.push(options),
    )
    .register(
      "github-sync.pull",
      z
        .object({
          passphrase: OptionalPassphraseSchema,
          rememberPassphrase: z.boolean().optional(),
          mode: ConfigSyncPullModeSchema.optional(),
          version: GitHubSyncRevisionSchema.optional(),
        })
        .strict(),
      (options) => service.pull(options),
    )
    .register(
      "github-sync.delete",
      z
        .object({
          version: GitHubSyncSnapshotIdSchema.optional(),
          versions: z.array(GitHubSyncSnapshotIdSchema).min(1).max(30).optional(),
        })
        .strict(),
      (options) => service.deleteBackup(options),
    );
}
