import type { CompanionHealth } from "@duoflow/contracts";
import { createChromeRpcClient } from "../../platform/messaging/client";
import { CompanionClient } from "./client";

export interface CompanionSource {
  connect(hostName?: string): Promise<CompanionHealth>;
  backup(passphrase: string): Promise<{ bytes: number }>;
  restore(passphrase: string): Promise<{ restored: true }>;
}

interface CompanionHealthClient {
  setHostName(hostName: string): void;
  health(): Promise<CompanionHealth>;
}

interface CompanionRpcClient {
  call(method: string, params: unknown): Promise<unknown>;
}

interface CompanionPermissionRequester {
  contains(permissions: chrome.permissions.Permissions): Promise<boolean>;
  request(permissions: chrome.permissions.Permissions): Promise<boolean>;
}

export function createChromeCompanionSource(
  client: CompanionHealthClient,
  background: CompanionRpcClient,
  permissionRequester: CompanionPermissionRequester,
): CompanionSource {
  return {
    async connect(hostName) {
      if (hostName !== undefined) client.setHostName(hostName);
      const permissions: chrome.permissions.Permissions = { permissions: ["nativeMessaging"] };
      const available =
        (await permissionRequester.contains(permissions)) ||
        (await permissionRequester.request(permissions));
      if (!available) throw new Error("Native Messaging permission denied");
      return client.health();
    },
    backup: async (passphrase) =>
      (await background.call("companion.backup", { passphrase })) as { bytes: number },
    restore: async (passphrase) =>
      (await background.call("companion.restore", { passphrase })) as { restored: true },
  };
}

let defaultSource: CompanionSource | undefined;

function getDefaultSource(): CompanionSource {
  defaultSource ??= createChromeCompanionSource(
    new CompanionClient(),
    createChromeRpcClient(),
    chrome.permissions,
  );
  return defaultSource;
}

export const chromeCompanionSource: CompanionSource = {
  connect: (hostName) => getDefaultSource().connect(hostName),
  backup: (passphrase) => getDefaultSource().backup(passphrase),
  restore: (passphrase) => getDefaultSource().restore(passphrase),
};
