import { createChromeRpcClient } from "../../platform/messaging/client";
import type { ConfigSyncPullMode } from "../server/config-sync";
import {
  type GitHubDeviceFlowPollResult,
  GitHubDeviceFlowPollResultSchema,
  type GitHubDeviceFlowStartResult,
  GitHubDeviceFlowStartResultSchema,
  type GitHubSyncAuthState,
  GitHubSyncAuthStateSchema,
  type GitHubSyncDeleteResult,
  GitHubSyncDeleteResultSchema,
  type GitHubSyncPullResult,
  GitHubSyncPullResultSchema,
  type GitHubSyncPushResult,
  GitHubSyncPushResultSchema,
  type GitHubSyncStatusResult,
  GitHubSyncStatusResultSchema,
} from "./contracts";

export interface GitHubSyncSource {
  status(): Promise<GitHubSyncStatusResult>;
  startDeviceFlow(): Promise<GitHubDeviceFlowStartResult>;
  pollDeviceFlow(): Promise<GitHubDeviceFlowPollResult>;
  cancelDeviceFlow(): Promise<{ cancelled: true }>;
  connectWithToken(token: string): Promise<GitHubSyncAuthState>;
  disconnect(): Promise<{ disconnected: true }>;
  clearSavedPassphrase(): Promise<GitHubSyncAuthState>;
  push(options?: {
    passphrase?: string;
    rememberPassphrase?: boolean;
    expectedUpdatedAt?: number;
  }): Promise<GitHubSyncPushResult>;
  pull(options?: {
    passphrase?: string;
    rememberPassphrase?: boolean;
    mode?: ConfigSyncPullMode;
    version?: string;
  }): Promise<GitHubSyncPullResult>;
  deleteBackup(options?: {
    version?: string;
    versions?: string[];
  }): Promise<GitHubSyncDeleteResult>;
}

export const chromeGitHubSyncSource: GitHubSyncSource = {
  async status() {
    return GitHubSyncStatusResultSchema.parse(
      await createChromeRpcClient().call("github-sync.status", {}),
    );
  },
  async startDeviceFlow() {
    return GitHubDeviceFlowStartResultSchema.parse(
      await createChromeRpcClient().call("github-sync.device.start", {}),
    );
  },
  async pollDeviceFlow() {
    return GitHubDeviceFlowPollResultSchema.parse(
      await createChromeRpcClient().call("github-sync.device.poll", {}),
    );
  },
  async cancelDeviceFlow() {
    await createChromeRpcClient().call("github-sync.device.cancel", {});
    return { cancelled: true };
  },
  async connectWithToken(token) {
    return GitHubSyncAuthStateSchema.parse(
      await createChromeRpcClient().call("github-sync.pat.connect", { token }),
    );
  },
  async disconnect() {
    await createChromeRpcClient().call("github-sync.disconnect", {});
    return { disconnected: true };
  },
  async clearSavedPassphrase() {
    return GitHubSyncAuthStateSchema.parse(
      await createChromeRpcClient().call("github-sync.passphrase.clear", {}),
    );
  },
  async push(options = {}) {
    return GitHubSyncPushResultSchema.parse(
      await createChromeRpcClient().call("github-sync.push", options),
    );
  },
  async pull(options = {}) {
    return GitHubSyncPullResultSchema.parse(
      await createChromeRpcClient().call("github-sync.pull", options),
    );
  },
  async deleteBackup(options = {}) {
    return GitHubSyncDeleteResultSchema.parse(
      await createChromeRpcClient().call("github-sync.delete", options),
    );
  },
};
