import { PRODUCT_NAME } from "@duoflow/brand";
import {
  AgentBehaviorSettingsSchema,
  CapabilitySettingsSchema,
  domainError,
  ExtensionSettingsSchema,
  type ProviderProfile,
  type ProviderSiteConfiguration,
  ServiceSettingsSchema,
  type SettingsSnapshot,
  SettingsSnapshotSchema,
  ShortcutSettingsSchema,
} from "@duoflow/contracts";
import { LOCALE_PREFERENCES } from "@duoflow/i18n";
import { z } from "zod";
import { settingsSiteKey } from "../settings/model";
import type { ToolExecutionContext, ToolRegistry } from "../tools/registry";
import { defineTool, objectParameters } from "./tool-definition";

const AgentConfigActionSchema = z.enum(["get", "set", "rollback"]);
const AgentConfigScopeSchema = z.enum(["site", "global"]);
const AgentConfigInputSchema = z
  .object({
    action: AgentConfigActionSchema,
    scope: AgentConfigScopeSchema.default("site"),
    changes: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();

const SITE_KEYS = new Set([
  "model",
  "xlateModel",
  "visionModel",
  "customSystemPrompt",
  "holdToExplainEnabled",
  "llmRequestMode",
]);
const SAFE_KEYS = new Set([
  "uiLocale",
  "fabEnabled",
  "attachActivePageByDefault",
  "runningSendMode",
  "model",
  "xlateModel",
  "visionModel",
  "contextWindow",
  "maxOutputTokens",
  "compactTimeoutSec",
  "conversationExportFormat",
  "conversationExportIncludeExecution",
  "conversationExportIncludeAttachments",
  "maxTurns",
  "maxConversations",
  "historyDisplayMode",
  "settingsDensity",
  "executionMode",
  "defaultConversationExecutionMode",
  "fullAccessEnabled",
  "customSystemPrompt",
  "domToolsEnabled",
  "showUsageStats",
  "agentOperationPointerEnabled",
  "crossTabAutoRun",
  "autoSteering",
  "autoSteeringModel",
  "autoSteerModel",
  "autoSteeringMax",
  "autoSteerMax",
  "autoSteerOnComplete",
  "autoSteerPrompt",
  "reasoningBankEnabled",
  "desktopNotifications",
  "notificationSound",
  "autoTabGroup",
  "defaultStorageProvider",
  "archiveBackupProvider",
  "archiveAutoBackup",
  "llmRequestMode",
  "holdToExplainEnabled",
  "hlColor",
  "noteColor",
  "hlEngine",
  "shotMode",
]);

const CONFIG_STRING_KEYS = new Set([
  "model",
  "xlateModel",
  "visionModel",
  "autoSteeringModel",
  "autoSteerModel",
  "autoSteerPrompt",
  "customSystemPrompt",
]);
const CONFIG_NUMBER_LIMITS: Record<string, [number, number]> = {
  contextWindow: [16384, 8000000],
  maxOutputTokens: [1, 1000000],
  compactTimeoutSec: [10, 3600],
  maxTurns: [1, 10000],
  maxConversations: [1, 100000],
  autoSteeringMax: [0, 20],
  autoSteerMax: [0, 20],
};
const CONFIG_ENUM_VALUES: Record<string, readonly string[]> = {
  uiLocale: LOCALE_PREFERENCES,
  runningSendMode: ["queue", "steer"],
  historyDisplayMode: ["context", "full"],
  conversationExportFormat: ["json", "markdown", "html"],
  settingsDensity: ["compact", "medium", "spacious"],
  executionMode: ["guarded", "read_only", "autonomous"],
  defaultConversationExecutionMode: ["inherit", "guarded", "read_only", "autonomous"],
  llmRequestMode: ["auto", "fetch", "gm"],
  defaultStorageProvider: ["", "drive", "server"],
  archiveBackupProvider: ["", "drive", "server"],
  hlColor: ["yellow", "green", "blue", "pink"],
  noteColor: ["yellow", "green", "blue", "pink"],
  hlEngine: ["mark", "highlight"],
  shotMode: ["page", "screen"],
};
const configStringLimit = (key: string) =>
  key === "customSystemPrompt" ? 12000 : key === "autoSteerPrompt" ? 4000 : 200;
const CONFIG_CHANGE_PARAMETERS = {
  type: "object",
  properties: Object.fromEntries(
    [...SAFE_KEYS].map((key) => [
      key,
      CONFIG_STRING_KEYS.has(key)
        ? { type: "string", maxLength: configStringLimit(key) }
        : CONFIG_NUMBER_LIMITS[key]
          ? {
              type: "integer",
              minimum: CONFIG_NUMBER_LIMITS[key][0],
              maximum: CONFIG_NUMBER_LIMITS[key][1],
            }
          : CONFIG_ENUM_VALUES[key]
            ? { type: "string", enum: [...CONFIG_ENUM_VALUES[key]] }
            : { type: "boolean" },
    ]),
  ),
  additionalProperties: false,
};

export interface AgentConfigSettingsAdapter {
  load(): Promise<SettingsSnapshot>;
  saveProvider(
    profile: ProviderProfile,
    siteConfiguration?: ProviderSiteConfiguration,
  ): Promise<SettingsSnapshot>;
  saveAgent(settings: SettingsSnapshot["agent"]): Promise<SettingsSnapshot>;
  saveCapabilities(settings: SettingsSnapshot["capabilities"]): Promise<SettingsSnapshot>;
  saveExtensions(settings: SettingsSnapshot["extensions"]): Promise<SettingsSnapshot>;
  saveServices(settings: SettingsSnapshot["services"]): Promise<SettingsSnapshot>;
  saveShortcuts?(settings: SettingsSnapshot["shortcuts"]): Promise<SettingsSnapshot>;
  updateSnapshot?(
    update: (current: SettingsSnapshot) => SettingsSnapshot | Promise<SettingsSnapshot>,
    beforeCommit?: () => Promise<void>,
  ): Promise<SettingsSnapshot>;
}

function siteKeyFor(site: string): string | undefined {
  return settingsSiteKey(site) ?? (site.trim() || undefined);
}

function valueForScope(snapshot: SettingsSnapshot, scope: "site" | "global", site: string) {
  const siteKey = siteKeyFor(site);
  const active = snapshot.providers.profiles.find(
    (profile) => profile.id === snapshot.providers.activeProfileId,
  );
  const override =
    scope === "site" && siteKey ? snapshot.providers.siteOverrides[siteKey] : undefined;
  const provider = active
    ? {
        model: override?.model ?? active.model,
        xlateModel: override?.translationModel ?? active.translationModel,
        visionModel: override?.visionModel ?? active.visionModel,
        contextWindow: active.contextWindow,
        maxOutputTokens: active.maxOutputTokens ?? 60_000,
        maxTurns: active.maxTurns,
      }
    : {};
  const values =
    scope === "site"
      ? {
          ...provider,
          customSystemPrompt: siteKey ? (snapshot.extensions.sitePrompts[siteKey] ?? "") : "",
          ...(siteKey === undefined ? {} : (snapshot.extensions.siteAgentOverrides[siteKey] ?? {})),
        }
      : {
          ...provider,
          ...snapshot.agent,
          autoSteerModel: snapshot.agent.autoSteeringModel,
          autoSteerMax: snapshot.agent.autoSteeringMax,
          domToolsEnabled: snapshot.capabilities.domToolsEnabled,
          showUsageStats: snapshot.capabilities.showUsageStats,
          agentOperationPointerEnabled: snapshot.capabilities.agentOperationPointerEnabled,
          customSystemPrompt: snapshot.extensions.systemPrompt,
          defaultStorageProvider: snapshot.services.server.defaultStorageProvider ?? "",
          archiveBackupProvider: snapshot.services.archive.backupProvider,
          archiveAutoBackup: snapshot.services.archive.autoBackup,
          llmRequestMode: snapshot.agent.llmRequestMode,
          holdToExplainEnabled: snapshot.agent.holdToExplainEnabled,
          hlColor: snapshot.shortcuts.highlightColor,
          noteColor: snapshot.shortcuts.noteColor,
          hlEngine: snapshot.shortcuts.highlightEngine,
          shotMode: snapshot.shortcuts.screenshotMode,
        };
  return { values, providerConfigured: active !== undefined };
}

function validateChanges(scope: "site" | "global", changes: unknown): Record<string, unknown> {
  if (!changes || typeof changes !== "object" || Array.isArray(changes)) {
    throw domainError("INVALID_CONFIGURATION", "set 必须传入 changes 对象");
  }
  const entries = Object.entries(changes);
  if (entries.length === 0) throw domainError("INVALID_CONFIGURATION", "changes 不能为空");
  if (entries.length > 32) throw domainError("INVALID_CONFIGURATION", "单次最多修改 32 个配置项");
  const result: Record<string, unknown> = {};
  const errors: string[] = [];
  for (const [key, value] of entries) {
    if (!SAFE_KEYS.has(key)) {
      errors.push(`${key} 不在 Agent 可修改配置白名单中`);
      continue;
    }
    if (scope === "site" && !SITE_KEYS.has(key)) {
      errors.push(`${key} 只能修改全局配置，不能设置为本站覆盖`);
      continue;
    }
    if (CONFIG_STRING_KEYS.has(key)) {
      if (
        typeof value !== "string" ||
        value.length > configStringLimit(key) ||
        [...value].some((character) => {
          const code = character.codePointAt(0);
          if (
            (key === "customSystemPrompt" || key === "autoSteerPrompt") &&
            [9, 10, 13].includes(code ?? -1)
          )
            return false;
          return code !== undefined && (code <= 0x1f || code === 0x7f);
        })
      ) {
        errors.push(`${key} 必须是有效字符串`);
        continue;
      }
      if (key === "model" && !value.trim()) {
        errors.push("model 不能为空");
        continue;
      }
    } else if (CONFIG_NUMBER_LIMITS[key]) {
      const range = CONFIG_NUMBER_LIMITS[key];
      if (!Number.isSafeInteger(value) || value < range[0] || value > range[1]) {
        errors.push(`${key} 超出允许范围`);
        continue;
      }
    } else if (CONFIG_ENUM_VALUES[key]) {
      if (typeof value !== "string" || !CONFIG_ENUM_VALUES[key].includes(value)) {
        errors.push(`${key} 的值无效`);
        continue;
      }
    } else if (typeof value !== "boolean") {
      errors.push(`${key} 必须是 boolean`);
      continue;
    }
    result[key] = value;
  }
  if (errors.length) throw domainError("INVALID_CONFIGURATION", errors.join("；"));
  if (
    "autoSteerMax" in result &&
    "autoSteeringMax" in result &&
    result.autoSteerMax !== result.autoSteeringMax
  )
    throw domainError("INVALID_CONFIGURATION", "autoSteerMax与autoSteeringMax不能提供冲突值");
  return result;
}

async function applyChanges(
  adapter: AgentConfigSettingsAdapter,
  snapshot: SettingsSnapshot,
  scope: "site" | "global",
  site: string,
  changes: Record<string, unknown>,
  beforeCommit: () => Promise<void>,
): Promise<SettingsSnapshot> {
  const siteKey = siteKeyFor(site);
  if (scope === "site" && siteKey === undefined) {
    throw domainError("INVALID_CONFIGURATION", "当前页面没有可用的 HTTP/HTTPS 站点 key");
  }
  if (adapter.updateSnapshot) {
    return adapter.updateSnapshot((current) => {
      const provider = current.providers.profiles.find(
        (profile) => profile.id === current.providers.activeProfileId,
      );
      if (
        ["model", "xlateModel", "visionModel", "contextWindow", "maxOutputTokens", "maxTurns"].some(
          (key) => key in changes,
        ) &&
        !provider
      ) {
        throw domainError("INVALID_CONFIGURATION", "尚未配置活动 Provider，无法修改模型配置");
      }
      const profiles = current.providers.profiles.map((candidate) => {
        if (!provider || candidate.id !== provider.id || scope !== "global") return candidate;
        return {
          ...candidate,
          ...(changes.model === undefined ? {} : { model: changes.model as string }),
          ...(changes.xlateModel === undefined
            ? {}
            : { translationModel: changes.xlateModel as string }),
          ...(changes.visionModel === undefined
            ? {}
            : { visionModel: changes.visionModel as string }),
          ...(changes.contextWindow === undefined
            ? {}
            : { contextWindow: changes.contextWindow as number }),
          ...(changes.maxOutputTokens === undefined
            ? {}
            : { maxOutputTokens: changes.maxOutputTokens as number }),
          ...(changes.maxTurns === undefined ? {} : { maxTurns: changes.maxTurns as number }),
        };
      });
      const siteOverrides = { ...current.providers.siteOverrides };
      if (scope === "site" && siteKey !== undefined && provider) {
        const override = {
          ...(siteOverrides[siteKey] ?? {}),
          ...(changes.model === undefined ? {} : { model: changes.model as string }),
          ...(changes.xlateModel === undefined
            ? {}
            : { translationModel: changes.xlateModel as string }),
          ...(changes.visionModel === undefined
            ? {}
            : { visionModel: changes.visionModel as string }),
        };
        if (Object.keys(override).length === 0) delete siteOverrides[siteKey];
        else siteOverrides[siteKey] = override;
      }
      const agentPatch: Record<string, unknown> = {};
      for (const key of scope === "global" ? Object.keys(AgentBehaviorSettingsSchema.shape) : []) {
        if (key in changes) agentPatch[key] = changes[key];
      }
      if ("autoSteerModel" in changes) agentPatch.autoSteeringModel = changes.autoSteerModel;
      if ("autoSteerMax" in changes) agentPatch.autoSteeringMax = changes.autoSteerMax;
      const capabilityPatch: Record<string, unknown> = {};
      for (const key of ["domToolsEnabled", "showUsageStats", "agentOperationPointerEnabled"])
        if (key in changes) capabilityPatch[key] = changes[key];
      const shortcutPatch = {
        ...(changes.hlColor === undefined ? {} : { highlightColor: changes.hlColor }),
        ...(changes.noteColor === undefined ? {} : { noteColor: changes.noteColor }),
        ...(changes.hlEngine === undefined ? {} : { highlightEngine: changes.hlEngine }),
        ...(changes.shotMode === undefined ? {} : { screenshotMode: changes.shotMode }),
      };
      return SettingsSnapshotSchema.parse({
        ...current,
        providers: { ...current.providers, profiles, siteOverrides },
        agent: AgentBehaviorSettingsSchema.parse({ ...current.agent, ...agentPatch }),
        capabilities: CapabilitySettingsSchema.parse({
          ...current.capabilities,
          ...capabilityPatch,
        }),
        shortcuts: ShortcutSettingsSchema.parse({ ...current.shortcuts, ...shortcutPatch }),
        extensions: ExtensionSettingsSchema.parse({
          ...current.extensions,
          ...(scope === "site" && siteKey !== undefined && "customSystemPrompt" in changes
            ? {
                sitePrompts: {
                  ...current.extensions.sitePrompts,
                  [siteKey]: changes.customSystemPrompt,
                },
              }
            : {}),
          ...(scope === "site" &&
          siteKey !== undefined &&
          ("holdToExplainEnabled" in changes || "llmRequestMode" in changes)
            ? {
                siteAgentOverrides: {
                  ...current.extensions.siteAgentOverrides,
                  [siteKey]: {
                    ...(current.extensions.siteAgentOverrides[siteKey] ?? {}),
                    ...(changes.holdToExplainEnabled === undefined
                      ? {}
                      : { holdToExplainEnabled: changes.holdToExplainEnabled }),
                    ...(changes.llmRequestMode === undefined
                      ? {}
                      : { llmRequestMode: changes.llmRequestMode }),
                  },
                },
              }
            : {}),
          ...(scope === "global" && "customSystemPrompt" in changes
            ? { systemPrompt: changes.customSystemPrompt }
            : {}),
        }),
        services: ServiceSettingsSchema.parse({
          ...current.services,
          server: {
            ...current.services.server,
            ...(changes.defaultStorageProvider === undefined
              ? {}
              : { defaultStorageProvider: changes.defaultStorageProvider }),
          },
          archive: {
            ...current.services.archive,
            ...(changes.archiveBackupProvider === undefined
              ? {}
              : { backupProvider: changes.archiveBackupProvider }),
            ...(changes.archiveAutoBackup === undefined
              ? {}
              : { autoBackup: changes.archiveAutoBackup }),
          },
        }),
      });
    }, beforeCommit);
  }
  await beforeCommit();
  let next = snapshot;
  const providerKeys = new Set([
    "model",
    "xlateModel",
    "visionModel",
    "contextWindow",
    "maxOutputTokens",
    "maxTurns",
  ]);
  const provider = snapshot.providers.profiles.find(
    (profile) => profile.id === snapshot.providers.activeProfileId,
  );
  if ([...providerKeys].some((key) => key in changes)) {
    if (!provider)
      throw domainError("INVALID_CONFIGURATION", "尚未配置活动 Provider，无法修改模型配置");
    if (scope === "site") {
      const current = snapshot.providers.siteOverrides[siteKey ?? site] ?? {};
      const override = {
        ...current,
        ...(changes.model === undefined ? {} : { model: changes.model as string }),
        ...(changes.xlateModel === undefined
          ? {}
          : { translationModel: changes.xlateModel as string }),
        ...(changes.visionModel === undefined
          ? {}
          : { visionModel: changes.visionModel as string }),
      };
      next = await adapter.saveProvider(provider, { siteKey: siteKey ?? site, override });
    } else {
      next = await adapter.saveProvider({
        ...provider,
        ...(changes.model === undefined ? {} : { model: changes.model as string }),
        ...(changes.xlateModel === undefined
          ? {}
          : { translationModel: changes.xlateModel as string }),
        ...(changes.visionModel === undefined
          ? {}
          : { visionModel: changes.visionModel as string }),
        ...(changes.contextWindow === undefined
          ? {}
          : { contextWindow: changes.contextWindow as number }),
        ...(changes.maxOutputTokens === undefined
          ? {}
          : { maxOutputTokens: changes.maxOutputTokens as number }),
        ...(changes.maxTurns === undefined ? {} : { maxTurns: changes.maxTurns as number }),
      });
    }
  }
  if (scope === "site") {
    if ("customSystemPrompt" in changes) {
      next = await adapter.saveExtensions(
        ExtensionSettingsSchema.parse({
          ...next.extensions,
          sitePrompts: {
            ...next.extensions.sitePrompts,
            [siteKey ?? site]: changes.customSystemPrompt,
          },
        }),
      );
    }
    if ("holdToExplainEnabled" in changes || "llmRequestMode" in changes) {
      next = await adapter.saveExtensions(
        ExtensionSettingsSchema.parse({
          ...next.extensions,
          siteAgentOverrides: {
            ...next.extensions.siteAgentOverrides,
            [siteKey ?? site]: {
              ...(next.extensions.siteAgentOverrides[siteKey ?? site] ?? {}),
              ...(changes.holdToExplainEnabled === undefined
                ? {}
                : { holdToExplainEnabled: changes.holdToExplainEnabled }),
              ...(changes.llmRequestMode === undefined
                ? {}
                : { llmRequestMode: changes.llmRequestMode }),
            },
          },
        }),
      );
    }
    return next;
  }
  const agentKeys = new Set(Object.keys(AgentBehaviorSettingsSchema.shape));
  const agentPatch: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(changes))
    if (agentKeys.has(key)) agentPatch[key] = value;
  if ("autoSteerModel" in changes) agentPatch.autoSteeringModel = changes.autoSteerModel;
  if ("autoSteerMax" in changes) agentPatch.autoSteeringMax = changes.autoSteerMax;
  if (Object.keys(agentPatch).length) {
    next = await adapter.saveAgent(
      AgentBehaviorSettingsSchema.parse({ ...next.agent, ...agentPatch }),
    );
  }
  const capabilityPatch: Record<string, unknown> = {};
  for (const key of ["domToolsEnabled", "showUsageStats", "agentOperationPointerEnabled"])
    if (key in changes) capabilityPatch[key] = changes[key];
  if (Object.keys(capabilityPatch).length) {
    next = await adapter.saveCapabilities(
      CapabilitySettingsSchema.parse({ ...next.capabilities, ...capabilityPatch }),
    );
  }
  if (
    adapter.saveShortcuts &&
    ["hlColor", "noteColor", "hlEngine", "shotMode"].some((key) => key in changes)
  ) {
    next = await adapter.saveShortcuts(
      ShortcutSettingsSchema.parse({
        ...next.shortcuts,
        ...(changes.hlColor === undefined ? {} : { highlightColor: changes.hlColor }),
        ...(changes.noteColor === undefined ? {} : { noteColor: changes.noteColor }),
        ...(changes.hlEngine === undefined ? {} : { highlightEngine: changes.hlEngine }),
        ...(changes.shotMode === undefined ? {} : { screenshotMode: changes.shotMode }),
      }),
    );
  }
  if ("customSystemPrompt" in changes) {
    next = await adapter.saveExtensions(
      ExtensionSettingsSchema.parse({
        ...next.extensions,
        systemPrompt: changes.customSystemPrompt,
      }),
    );
  }
  if ("defaultStorageProvider" in changes) {
    next = await adapter.saveServices(
      ServiceSettingsSchema.parse({
        ...next.services,
        server: { ...next.services.server, defaultStorageProvider: changes.defaultStorageProvider },
      }),
    );
  }
  if ("archiveBackupProvider" in changes || "archiveAutoBackup" in changes) {
    next = await adapter.saveServices(
      ServiceSettingsSchema.parse({
        ...next.services,
        archive: {
          ...next.services.archive,
          ...(changes.archiveBackupProvider === undefined
            ? {}
            : { backupProvider: changes.archiveBackupProvider }),
          ...(changes.archiveAutoBackup === undefined
            ? {}
            : { autoBackup: changes.archiveAutoBackup }),
        },
      }),
    );
  }
  return SettingsSnapshotSchema.parse(next);
}

export function registerAgentConfigTool(
  registry: ToolRegistry,
  adapter: AgentConfigSettingsAdapter | undefined,
): ToolRegistry {
  let lastBackup:
    | {
        scope: "site" | "global";
        site: string;
        previousChanges: Record<string, unknown>;
        savedAt: number;
      }
    | undefined;
  const capability = {
    scope: "local" as const,
    effect: "reversible-write" as const,
    risk: "high" as const,
    executor: "background" as const,
    replay: "reconcile" as const,
    permissions: [] as string[],
  };
  return registry.register(
    defineTool(
      "manage_agent_config",
      `读取、修改或回滚 ${PRODUCT_NAME} 的非敏感运行配置。set 与 rollback 始终需要用户明确审批；子 Agent 只能读取。`,
      objectParameters(
        {
          action: { type: "string", enum: ["get", "set", "rollback"] },
          scope: { type: "string", enum: ["site", "global"], default: "site" },
          changes: CONFIG_CHANGE_PARAMETERS,
        },
        ["action"],
      ),
      {
        ...capability,
        runtime: { outputTrust: "trusted-status", timeoutMs: 30_000, surfaces: ["agent"] },
      },
    ),
    async (call, context: ToolExecutionContext) => {
      if (!adapter) throw new Error("配置管理服务不可用");
      const input = AgentConfigInputSchema.parse(call.arguments);
      const isWriteAction = input.action === "set" || input.action === "rollback";
      if (isWriteAction && context.source === "subagent") {
        throw domainError("PERMISSION_DENIED", `子 Agent 不能修改 ${PRODUCT_NAME} 配置`);
      }
      if (isWriteAction && context.approvalGranted !== true) {
        throw domainError("APPROVAL_REQUIRED", "配置修改必须经过用户明确审批");
      }
      const snapshot = await adapter.load();
      if (input.action === "get") {
        return {
          observation: JSON.stringify({
            ok: true,
            action: "get",
            scope: input.scope,
            canRollback: lastBackup !== undefined,
            ...valueForScope(snapshot, input.scope, context.site),
          }),
        };
      }
      const beforeCommit = async () => {
        context.signal?.throwIfAborted();
        if (context.readOnly) throw domainError("PERMISSION_DENIED", "只读模式不能修改配置");
        const verify = context.verifyWriteLease ?? context.verifyLease;
        if (verify && !(await verify()))
          throw domainError("PERMISSION_DENIED", "当前配置修改租约已失效");
        context.signal?.throwIfAborted();
      };
      if (input.action === "rollback") {
        if (!lastBackup || Object.keys(lastBackup.previousChanges).length === 0) {
          throw domainError("INVALID_CONFIGURATION", "没有可回滚的 Agent 配置修改记录");
        }
        const backup = lastBackup;
        const currentValues = valueForScope(snapshot, backup.scope, backup.site).values as Record<
          string,
          unknown
        >;
        await beforeCommit();
        const restored = await applyChanges(
          adapter,
          snapshot,
          backup.scope,
          backup.site,
          backup.previousChanges,
          beforeCommit,
        );
        lastBackup = undefined;
        const restoredValues = valueForScope(restored, backup.scope, backup.site).values as Record<
          string,
          unknown
        >;
        const diff = Object.keys(backup.previousChanges).map((key) => ({
          key,
          before: currentValues[key],
          after: restoredValues[key],
        }));
        return {
          observation: JSON.stringify({
            ok: true,
            action: "rollback",
            scope: backup.scope,
            restoredKeys: Object.keys(backup.previousChanges),
            diff,
            values: restoredValues,
            message: "已回滚上一次 Agent 配置修改",
          }),
        };
      }
      const changes = validateChanges(input.scope, input.changes);
      const beforeValues = valueForScope(snapshot, input.scope, context.site).values as Record<
        string,
        unknown
      >;
      const previousChanges: Record<string, unknown> = {};
      for (const key of Object.keys(changes)) {
        if (beforeValues[key] !== undefined) {
          previousChanges[key] = beforeValues[key];
        }
      }
      await beforeCommit();
      const next = await applyChanges(
        adapter,
        snapshot,
        input.scope,
        context.site,
        changes,
        beforeCommit,
      );
      if (Object.keys(previousChanges).length > 0) {
        lastBackup = {
          scope: input.scope,
          site: context.site,
          previousChanges,
          savedAt: Date.now(),
        };
      }
      const afterValues = valueForScope(next, input.scope, context.site).values as Record<
        string,
        unknown
      >;
      const diff = Object.keys(changes).map((key) => ({
        key,
        before: beforeValues[key],
        after: afterValues[key],
      }));
      return {
        observation: JSON.stringify({
          ok: true,
          action: "set",
          scope: input.scope,
          changedKeys: Object.keys(changes),
          diff,
          canRollback: lastBackup !== undefined,
          values: afterValues,
          message: "配置已保存，后续 Agent 请求将使用新配置",
        }),
      };
    },
    (call) =>
      call.arguments.action === "get" ? { ...capability, effect: "read", risk: "low" } : capability,
    (call) => {
      const args = call.arguments;
      return (
        typeof args === "object" &&
        args !== null &&
        !Array.isArray(args) &&
        (args.action === "set" || args.action === "rollback")
      );
    },
    (call) => {
      const input = AgentConfigInputSchema.parse(call.arguments);
      if (input.action === "set") validateChanges(input.scope, input.changes);
    },
  );
}
