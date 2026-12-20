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
    selectionToolbarEnabled: z.boolean().optional(),
    attachActivePageByDefault: z.boolean().optional(),
    starterTemplates: StarterTemplatesSchema.optional(),
    extensionEnabled: z.boolean().optional(),
    holdToExplainEnabled: z.boolean().optional(),
    showUsageStats: z.boolean(),
    liveVideoEnabled: z.boolean().optional(),
    liveConfigured: z.boolean().optional(),
    liveReadinessReason: z.enum(["disabled", "missing_api_key", "unsupported_model"]).optional(),
    agentOperationPointerPace: z.enum(["normal", "demo"]).optional(),
    maxTurns: z.number().int().positive(),
    contextWindow: z.number().int().nonnegative(),
    compactTimeoutSec: z.number().int().positive().optional(),
    shortcuts: ShortcutSettingsSchema,
    pageLayout: PageLayoutSettingsSchema.optional(),
  })
  .strict();

export type ExtensionReadiness = z.infer<typeof ReadinessSchema>;

const ProviderModelsResultSchema = z
  .object({
    defaultModel: z.string().optional(),
    models: z.array(z.string()),
    providerName: z.string().optional(),
    source: z.enum(["remote", "configured"]),
    error: z.string().optional(),
  })
  .strict();

export type ProviderModelsList = z.infer<typeof ProviderModelsResultSchema>;

export interface ExtensionSource {
  readiness(): Promise<ExtensionReadiness>;
  listModels?(options?: { refresh?: boolean; site?: string }): Promise<ProviderModelsList>;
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
  async listModels(options) {
    return ProviderModelsResultSchema.parse(
      await createChromeRpcClient().call("system.models.list", {
        ...(options?.refresh ? { refresh: true } : {}),
        ...(options?.site ? { site: options.site } : {}),
      }),
    );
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
