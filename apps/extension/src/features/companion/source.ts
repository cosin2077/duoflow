import type { CompanionHealth } from "@web-assist/contracts";
import { createChromeRpcClient } from "../../platform/messaging/client";
import { CompanionClient } from "./client";

export interface CompanionSource {
  connect(hostName?: string): Promise<CompanionHealth>;
  backup(passphrase: string): Promise<{ bytes: number }>;
  restore(passphrase: string): Promise<{ restored: true }>;
}

const client = new CompanionClient();
const background = createChromeRpcClient();

export const chromeCompanionSource: CompanionSource = {
  async connect(hostName) {
    if (hostName !== undefined) client.setHostName(hostName);
    const permissions: chrome.permissions.Permissions = { permissions: ["nativeMessaging"] };
    const available =
      (await chrome.permissions.contains(permissions)) ||
      (await chrome.permissions.request(permissions));
    if (!available) throw new Error("未授予 Native Messaging 权限");
    return client.health();
  },
  backup: (passphrase) => background.call("companion.backup", { passphrase }),
  restore: (passphrase) => background.call("companion.restore", { passphrase }),
};
