import {
  type PageLayoutSettings,
  PageLayoutSettingsSchema,
  RunModeSchema,
  ShortcutSettingsSchema,
  StarterTemplatesSchema,
} from "@duoflow/contracts";
import { z } from "zod";

import type { OptionsFocus } from "../../platform/messaging/background-handler";
import { createChromeRpcClient } from "../../platform/messaging/client";

const ReadinessSchema = z
  .object({
    providerConfigured: z.boolean(),
    defaultModel: z.string().optional(),
    availableModels: z.array(z.string()).optional(),
    executionMode: RunModeSchema.optional(),
    defaultConversationExecutionMode: z
      .enum(["inherit", "read_only", "guarded", "autonomous"])
      .optional(),
    historyDisplayMode: z.enum(["context", "full"]),
    runningSendMode: z.enum(["queue", "steer"]).optional(),
    uiMode: z.enum(["full", "mini"]),
    miniAnswerExpanded: z.boolean().optional(),
    miniHudOpen: z.boolean().optional(),
    fabEnabled: z.boolean().optional(),
    attachActivePageByDefault: z.boolean().optional(),
    starterTemplates: StarterTemplatesSchema.optional(),
    extensionEnabled: z.boolean().optional(),
    holdToExplainEnabled: z.boolean().optional(),
    llmRequestMode: z.enum(["auto", "fetch", "gm"]).optional(),
    showUsageStats: z.boolean(),
    agentOperationPointerPace: z.enum(["normal", "demo"]).optional(),
    maxTurns: z.number().int().positive(),
    contextWindow: z.number().int().nonnegative(),
    compactTimeoutSec: z.number().int().positive().optional(),
    shortcuts: ShortcutSettingsSchema,
    pageLayout: PageLayoutSettingsSchema.optional(),
  })
  .strict();

export type ExtensionReadiness = z.infer<typeof ReadinessSchema>;

export interface ExtensionSource {
  readiness(): Promise<ExtensionReadiness>;
  openSettings(options?: {
    focus?: OptionsFocus;
    conversationId?: string;
    siteScope?: true;
  }): Promise<void>;
  openCustomTools?(): Promise<void>;
  openUrl?(url: string): Promise<void>;
  savePageLayout?(settings: PageLayoutSettings): Promise<void>;
  reportVisibleConversations?(conversationIds: string[], targetTabId?: number): Promise<void>;
}

export const chromeExtensionSource: ExtensionSource = {
  async readiness() {
    return ReadinessSchema.parse(await createChromeRpcClient().call("system.readiness", {}));
  },
  async openSettings(options) {
    await createChromeRpcClient().call("extension.open", {
      view: "settings",
      ...(options?.focus === undefined ? {} : { focus: options.focus }),
      ...(options?.siteScope ? { siteScope: true } : {}),
      ...(options?.conversationId === undefined ? {} : { conversationId: options.conversationId }),
    });
  },
  async openCustomTools() {
    await createChromeRpcClient().call("extension.open", {
      view: "settings",
      focus: "custom-tools",
    });
  },
  async openUrl(url) {
    await createChromeRpcClient().call("extension.url.open", { url });
  },
  async savePageLayout(settings) {
    await createChromeRpcClient().call("settings.public.patch", {
      patch: { pageLayout: settings },
    });
  },
  async reportVisibleConversations(conversationIds, targetTabId) {
    await createChromeRpcClient().call("agent.ui.visibility", {
      conversationIds,
      ...(targetTabId === undefined ? {} : { targetTabId }),
    });
  },
};
