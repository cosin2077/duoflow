import { z } from "zod";

import { createChromeRpcClient } from "../../platform/messaging/client";
import { type DriveConnectionStatus, DriveConnectionStatusSchema } from "./contracts";

export interface DriveSource {
  status(): Promise<DriveConnectionStatus>;
  connect(clientId: string): Promise<DriveConnectionStatus>;
  startManual(clientId: string): Promise<{ started: true }>;
  completeManual(code: string): Promise<DriveConnectionStatus>;
  test(): Promise<DriveConnectionStatus>;
  disconnect(): Promise<void>;
  backup(passphrase: string): Promise<{ fileId: string; bytes: number }>;
  restore(passphrase: string): Promise<{ restored: true }>;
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
    await client().call("drive.disconnect", {});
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
};
