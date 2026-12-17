import { z } from "zod";
import {
  ConfigSyncHistoryItemSchema,
  ConfigSyncPullModeSchema,
  ConfigSyncPullResultSchema,
  ConfigSyncPushResultSchema,
  ConfigSyncStatusResultSchema,
} from "../server/config-sync";

/**
 * Public GitHub OAuth App Client ID for DuoFlow Config Sync (Device Flow, no client_secret).
 * Scope is strictly limited to `gist` (private encrypted Gist only; no repo access).
 * Forks and self-hosted builds can override this via `VITE_GITHUB_SYNC_CLIENT_ID`.
 */
export const GITHUB_SYNC_CLIENT_ID =
  (
    import.meta as { env?: Record<string, string | undefined> }
  ).env?.VITE_GITHUB_SYNC_CLIENT_ID?.trim() || "Ov23liM0Mspc6MkTaKyp";
export const GITHUB_SYNC_SCOPE = "gist";
export const GITHUB_SYNC_GIST_FILENAME = "duoflow-config-sync.v1.json";
export const GITHUB_SYNC_INDEX_FILENAME = "duoflow-snapshots-index.v1.json";
export const GITHUB_SYNC_SNAPSHOT_PREFIX = "duoflow-snapshot-";
export const GITHUB_SYNC_SNAPSHOT_SUFFIX = ".v1.json";
export const GITHUB_SYNC_GIST_DESCRIPTION = "DuoFlow Encrypted Config Sync (AES-256-GCM)";

export function githubSnapshotFilename(versionId: string): string {
  return `${GITHUB_SYNC_SNAPSHOT_PREFIX}${versionId}${GITHUB_SYNC_SNAPSHOT_SUFFIX}`;
}

export const GitHubSyncAuthStateSchema = z.discriminatedUnion("state", [
  z
    .object({
      state: z.literal("disconnected"),
    })
    .strict(),
  z
    .object({
      state: z.literal("connected"),
      login: z.string().min(1).max(120),
      avatarUrl: z.string().url().optional(),
      authMethod: z.enum(["device_flow", "pat"]),
      gistId: z.string().min(1).max(128).optional(),
      hasSavedPassphrase: z.boolean(),
    })
    .strict(),
]);

export type GitHubSyncAuthState = z.infer<typeof GitHubSyncAuthStateSchema>;

export const GitHubDeviceFlowStartResultSchema = z
  .object({
    userCode: z.string().min(1).max(64),
    verificationUri: z.string().url(),
    expiresAt: z.number().int().positive(),
    intervalSec: z.number().int().min(1).max(60),
  })
  .strict();

export type GitHubDeviceFlowStartResult = z.infer<typeof GitHubDeviceFlowStartResultSchema>;

export const GitHubDeviceFlowPollResultSchema = z
  .object({
    status: z.enum(["pending", "slow_down", "expired", "denied", "connected"]),
    intervalSec: z.number().int().min(1).max(60).optional(),
    auth: GitHubSyncAuthStateSchema.optional(),
    message: z.string().max(400).optional(),
  })
  .strict();

export type GitHubDeviceFlowPollResult = z.infer<typeof GitHubDeviceFlowPollResultSchema>;

export const GitHubSyncErrorCodeSchema = z.enum([
  "auth_expired",
  "permission",
  "rate_limit",
  "network",
  "unknown",
]);

export type GitHubSyncErrorCode = z.infer<typeof GitHubSyncErrorCodeSchema>;

export const GitHubSyncStatusResultSchema = z
  .object({
    auth: GitHubSyncAuthStateSchema,
    sync: ConfigSyncStatusResultSchema.optional(),
    syncError: z.string().max(400).optional(),
    syncErrorCode: GitHubSyncErrorCodeSchema.optional(),
  })
  .strict();

export type GitHubSyncStatusResult = z.infer<typeof GitHubSyncStatusResultSchema>;

export const GitHubSyncPushResultSchema = ConfigSyncPushResultSchema.extend({
  gistId: z.string().min(1).max(128),
});

export type GitHubSyncPushResult = z.infer<typeof GitHubSyncPushResultSchema>;

export const GitHubSyncPullResultSchema = ConfigSyncPullResultSchema;
export type GitHubSyncPullResult = z.infer<typeof GitHubSyncPullResultSchema>;

export const GitHubSyncDeleteResultSchema = z
  .object({
    ok: z.literal(true),
    deleted: z.boolean(),
    deletedCount: z.number().int().nonnegative().optional(),
  })
  .strict();

export type GitHubSyncDeleteResult = z.infer<typeof GitHubSyncDeleteResultSchema>;

export const GitHubSyncSnapshotIdSchema = z.string().regex(/^\d{1,16}-[a-f0-9]{8}$/i);
export const GitHubSyncLegacyShaSchema = z.string().regex(/^[a-f0-9]{7,64}$/i);
export const GitHubSyncRevisionSchema = z.union([
  GitHubSyncSnapshotIdSchema,
  GitHubSyncLegacyShaSchema,
]);

export const GitHubSyncSnapshotIndexSchema = z
  .object({
    version: z.literal(1),
    snapshots: z.array(ConfigSyncHistoryItemSchema),
  })
  .strict();

export type GitHubSyncSnapshotIndex = z.infer<typeof GitHubSyncSnapshotIndexSchema>;

export { ConfigSyncHistoryItemSchema, ConfigSyncPullModeSchema };
