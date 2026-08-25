import {
  type PageLayoutSettings,
  PageLayoutSettingsSchema,
  ShortcutSettingsSchema,
} from "@web-assist/contracts";
import { z } from "zod";

import { createChromeRpcClient } from "../../platform/messaging/client";

const ReadinessSchema = z
  .object({
    providerConfigured: z.boolean(),
    historyDisplayMode: z.enum(["context", "full"]),
    showUsageStats: z.boolean(),
    maxTurns: z.number().int().positive(),
    contextWindow: z.number().int().nonnegative(),
    shortcuts: ShortcutSettingsSchema,
    pageLayout: PageLayoutSettingsSchema.optional(),
  })
  .strict();

export type ExtensionReadiness = z.infer<typeof ReadinessSchema>;

export interface ExtensionSource {
  readiness(): Promise<ExtensionReadiness>;
  openSettings(): Promise<void>;
  savePageLayout?(settings: PageLayoutSettings): Promise<void>;
}

export const chromeExtensionSource: ExtensionSource = {
  async readiness() {
    return ReadinessSchema.parse(await createChromeRpcClient().call("system.readiness", {}));
  },
  async openSettings() {
    await createChromeRpcClient().call("extension.open", { view: "settings" });
  },
  async savePageLayout(settings) {
    await createChromeRpcClient().call("settings.page-layout.save", { settings });
  },
};
