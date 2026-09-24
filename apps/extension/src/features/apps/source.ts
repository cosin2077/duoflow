import {
  AppsAuthorizationStartResultSchema,
  type AppsAuthProfile,
  AppsAuthProfileSchema,
  type AppsConnectionSummary,
  AppsConnectionSummarySchema,
  type AppsDiscoverResult,
  AppsDiscoverResultSchema,
} from "@web-assist/contracts";
import { z } from "zod";

import { createChromeRpcClient } from "../../platform/messaging/client";

export interface AppsSource {
  listConnections(): Promise<AppsConnectionSummary[]>;
  listAuthProfiles(): Promise<AppsAuthProfile[]>;
  getDefaultDriveConnectionId(): Promise<string | null>;
  serverBrokerAvailable(): Promise<boolean>;
  setDefaultDriveConnectionId(id: string): Promise<void>;
  migrateLegacy(): Promise<{ state: "migrated" | "already_migrated" | "absent" }>;
  saveAuthProfile(input: AppsAuthProfile & { clientSecret: string }): Promise<AppsAuthProfile>;
  connect(input: {
    authProfileId?: string;
    mode: "file" | "full";
    connectionId?: string;
  }): Promise<AppsConnectionSummary>;
  cancelAuthorization(): Promise<boolean>;
  disconnect(id: string): Promise<void>;
  discover(input: { appId?: string; allowedConnectionIds: string[] }): Promise<AppsDiscoverResult>;
}

const rpc = () => createChromeRpcClient();

export const chromeAppsSource: AppsSource = {
  async listConnections() {
    return z
      .array(AppsConnectionSummarySchema)
      .parse(await rpc().call("apps.connections.list", {}));
  },
  async listAuthProfiles() {
    return z.array(AppsAuthProfileSchema).parse(await rpc().call("apps.auth-profiles.list", {}));
  },
  async getDefaultDriveConnectionId() {
    const result = z
      .object({ driveStorageConnectionId: z.string().nullable() })
      .strict()
      .parse(await rpc().call("apps.defaults.get", {}));
    return result.driveStorageConnectionId;
  },
  async serverBrokerAvailable() {
    return z.boolean().parse(await rpc().call("apps.authorization.status", {}));
  },
  async setDefaultDriveConnectionId(id) {
    await rpc().call("apps.defaults.set", { id });
  },
  async migrateLegacy() {
    return z
      .object({ state: z.enum(["migrated", "already_migrated", "absent"]) })
      .strict()
      .parse(await rpc().call("apps.migrate-legacy", {}));
  },
  async saveAuthProfile(input) {
    return AppsAuthProfileSchema.parse(await rpc().call("apps.auth-profile.save", input));
  },
  async connect(input) {
    return AppsConnectionSummarySchema.parse(await rpc().call("apps.authorization.connect", input));
  },
  async cancelAuthorization() {
    return z
      .object({ cancelled: z.boolean() })
      .strict()
      .parse(await rpc().call("apps.authorization.cancel", {})).cancelled;
  },
  async disconnect(id) {
    await rpc().call("apps.connection.disconnect", { id });
  },
  async discover(input) {
    return AppsDiscoverResultSchema.parse(await rpc().call("apps.discover", input));
  },
};

export const AppsAuthorizationResponseSchema = AppsAuthorizationStartResultSchema;
