import type { CompanionHealth } from "@web-assist/contracts";

import { CompanionClient } from "./client";

export interface CompanionSource {
  connect(): Promise<CompanionHealth>;
}

const client = new CompanionClient();

export const chromeCompanionSource: CompanionSource = {
  async connect() {
    const permissions: chrome.permissions.Permissions = { permissions: ["nativeMessaging"] };
    const available =
      (await chrome.permissions.contains(permissions)) ||
      (await chrome.permissions.request(permissions));
    if (!available) throw new Error("未授予 Native Messaging 权限");
    return client.health();
  },
};
