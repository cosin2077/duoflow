import { z } from "zod";

import { createChromeRpcClient } from "../../platform/messaging/client";

const ReadinessSchema = z.object({ providerConfigured: z.boolean() }).strict();

export type ExtensionReadiness = z.infer<typeof ReadinessSchema>;

export interface ExtensionSource {
  readiness(): Promise<ExtensionReadiness>;
  openSettings(): Promise<void>;
}

export const chromeExtensionSource: ExtensionSource = {
  async readiness() {
    return ReadinessSchema.parse(await createChromeRpcClient().call("system.readiness", {}));
  },
  async openSettings() {
    await createChromeRpcClient().call("extension.open", { view: "settings" });
  },
};
