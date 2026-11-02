import { z } from "zod";

import { createChromeRpcClient } from "../../platform/messaging/client";
import type { ArchiveSummary } from "../backup/archive";
import { type DriveConnectionStatus, DriveConnectionStatusSchema } from "./contracts";

export interface DriveSource {
  status(): Promise<DriveConnectionStatus>;
  connect(clientId: string): Promise<DriveConnectionStatus>;
  startManual(clientId: string): Promise<{ started: true }>;
  completeManual(code: string): Promise<DriveConnectionStatus>;
  test(): Promise<DriveConnectionStatus>;
  disconnect(): Promise<{ disconnected: true; remoteRevoked: boolean }>;
  backup(passphrase: string): Promise<{ fileId: string; bytes: number }>;
  restore(passphrase: string): Promise<{ restored: true }>;
  archiveBackup?(): Promise<{ id: string; sites: number; bytes: number }>;
  archiveList?(): Promise<ArchiveSummary[]>;
  archiveRestore?(id: string, sourceId?: string): Promise<{ restored: true; skipped?: string[] }>;
}

const client = () => createChromeRpcClient();

export const chromeDriveSource: DriveSource = {
  async status() {
    return DriveConnectionStatusSchema.parse(await client().call("drive.status", {}));
  },
  async connect(clientId) {
    return DriveConnectionStatusSchema.parse(await client().call("drive.connect", { clientId }));
  },
  async startManual(clientId) {
    return z
      .object({ started: z.literal(true) })
      .strict()
      .parse(await client().call("drive.manual.start", { clientId }));
  },
  async completeManual(code) {
    return DriveConnectionStatusSchema.parse(
      await client().call("drive.manual.complete", { code }),
    );
  },
  async test() {
    return DriveConnectionStatusSchema.parse(await client().call("drive.test", {}));
  },
  async disconnect() {
    return z
      .object({ disconnected: z.literal(true), remoteRevoked: z.boolean() })
      .strict()
      .parse(await client().call("drive.disconnect", {}));
  },
  async backup(passphrase) {
    return z
      .object({ fileId: z.string().min(1), bytes: z.number().int().nonnegative() })
      .strict()
      .parse(await client().call("drive.backup", { passphrase }));
  },
  async restore(passphrase) {
    return z
      .object({ restored: z.literal(true) })
      .strict()
      .parse(await client().call("drive.restore", { passphrase }));
  },
  async archiveBackup() {
    return z
      .object({
        id: z.string().min(1),
        sites: z.number().int().nonnegative(),
        bytes: z.number().int().nonnegative(),
      })
      .strict()
      .parse(await client().call("drive.archive.backup", {}));
  },
  async archiveList() {
    const result = z
      .array(
        z
          .object({
            id: z.string().min(1),
            sourceId: z.string().min(1).optional(),
            version: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]),
            createdAt: z.number().int().nonnegative(),
            sites: z.number().int().nonnegative(),
            counts: z
              .object({
                conversations: z.number().int().nonnegative(),
                annotations: z.number().int().nonnegative(),
                translations: z.number().int().nonnegative().optional(),
                attachments: z.number().int().nonnegative(),
                tasks: z.number().int().nonnegative(),
              })
              .strict(),
            coverage: z
              .object({
                knownOrigins: z.array(z.string()),
                missingOrigins: z.array(z.string()),
                limitations: z.array(z.string()),
              })
              .strict(),
          })
          .strict(),
      )
      .parse(await client().call("drive.archive.list", {}));
    return result.map(({ sourceId, ...archive }) =>
      sourceId === undefined ? archive : { ...archive, sourceId },
    );
  },
  async archiveRestore(id, sourceId) {
    return z
      .object({ restored: z.literal(true), skipped: z.array(z.string()).default([]) })
      .strict()
      .parse(
        await client().call("drive.archive.restore", { id, ...(sourceId ? { sourceId } : {}) }),
      );
  },
};
