import { SettingsSnapshotSchema } from "@web-assist/contracts";
import { describe, expect, it } from "vitest";
import { buildServerConfigPayload } from "./config";

// Userscript 0.81.0 `DEFAULT_CHAT_SETTINGS` (tampermonkey.web-assist.js), the
// authoritative defaults. Keep in sync when re-baselining against upstream.
const USERSCRIPT_DEFAULTS: Record<string, unknown> = {
  apiBase: "",
  apiKey: "",
  model: "",
  xlateModel: "",
  visionModel: "",
  searchApiKey: "",
  llmHeaders: {},
  memoryRaw: "",
  siteMemoryRaw: "",
  contextWindow: 1_000_000,
  contextWindowByModel: {},
  contextWindowModelKey: "",
  compactTimeoutSec: 300,
  shortcutKey: "a",
  runJsEnabled: false,
  domToolsEnabled: true,
  executionMode: "guarded",
  fullAccessEnabled: false,
  llmRequestMode: "auto",
  showUsageStats: false,
  agentOperationPointerEnabled: true,
  agentOperationPointerPace: "normal",
  maxTurns: 2_000,
  maxConversations: 10_000,
  historyDisplayMode: "context",
  settingsDensity: "medium",
  conversationExportFormat: "json",
  conversationExportIncludeExecution: false,
  conversationExportIncludeAttachments: false,
  llmRequestRecordingEnabled: true,
  trajectoryEnabled: false,
  trajectoryScope: "site",
  trajectoryRetentionDays: 7,
  trajectoryMaxMiB: 128,
  globalToolsRaw: "",
  siteToolsRaw: "",
  fabPos: null,
  panelPos: null,
  panelSize: null,
  siteOverrides: [],
  archiveBackupProvider: "",
  archiveAutoBackup: false,
  hlColor: "yellow",
  noteColor: "blue",
  customSystemPrompt: "",
  siteCustomSystemPrompt: "",
  hlEngine: "mark",
  holdToExplainEnabled: true,
  selTranslateKey: "alt+t",
  selHighlightKey: "alt+y",
  selNoteKey: "alt+n",
  serverUrl: "",
  serverAuthMode: "token",
  serverUsername: "",
  serverPassword: "",
  serverToken: "",
  resumePending: false,
  crossTabAutoRun: false,
  autoSteerModel: "",
  autoSteerMax: 3,
  autoSteerPrompt: "",
  autoSteering: false,
  autoSteerOnComplete: false,
  reasoningBankEnabled: false,
  shotKey: "alt+s",
  shotMode: "page",
};

// Documented, intentional divergences (see upgrade.md / docs/alignment.md).
const INTENTIONAL: Record<string, string> = {
  llmRequestRecordingEnabled: "扩展默认手动启用请求记录（upgrade.md 执行轨迹）",
  runJsEnabled: "扩展中 run_js 由 permissions.enhancedControl 显式授权，不随配置迁移",
  serverUrl: "Server 连接在扩展里属于 services.server，凭据/连接不进可移植配置",
  serverAuthMode: "同上",
  serverUsername: "同上",
  siteMemoryRaw: "扩展按站点保存（extensions.siteMemory），经 siteData 迁移",
  siteToolsRaw: "扩展按站点保存（extensions.siteToolsRaw），经 siteData 迁移",
  siteCustomSystemPrompt: "扩展按站点保存（extensions.sitePrompts），经 siteData 迁移",
  shortcutKey: "面板快捷键默认带修饰键 alt+a，避免吞掉普通输入（WP7 WA-012）",
};
// Userscript-only UI/runtime state or secrets that the portable payload never carries.
const NOT_PORTABLE = new Set([
  "apiBase",
  "apiKey",
  "model",
  "xlateModel",
  "visionModel",
  "contextWindow",
  "contextWindowByModel",
  "contextWindowModelKey",
  "maxTurns",
  "llmHeaders",
  "searchApiKey",
  "serverPassword",
  "serverToken",
  "fabPos",
  "panelPos",
  "panelSize",
  "resumePending",
  "siteOverrides",
]);

function defaults() {
  return SettingsSnapshotSchema.parse({
    providers: { profiles: [] },
    permissions: {},
    agent: {},
    capabilities: {},
    extensions: {},
    services: {},
    shortcuts: {},
    pageLayout: {},
  });
}

describe("settings parity with the userscript defaults", () => {
  it("exports the same default value for every portable userscript setting", () => {
    const chat = buildServerConfigPayload(defaults()).chatSettings as Record<string, unknown>;
    const mismatches: string[] = [];
    const missing: string[] = [];
    for (const [key, expected] of Object.entries(USERSCRIPT_DEFAULTS)) {
      if (NOT_PORTABLE.has(key) || key in INTENTIONAL) continue;
      if (!(key in chat)) {
        missing.push(key);
        continue;
      }
      if (JSON.stringify(chat[key]) !== JSON.stringify(expected))
        mismatches.push(
          `${key}: userscript=${JSON.stringify(expected)} extension=${JSON.stringify(chat[key])}`,
        );
    }
    expect({ mismatches, missing }).toEqual({ mismatches: [], missing: [] });
  });

  it("round-trips pointer, export and trajectory scope settings through portable config", async () => {
    const { applyServerConfigPayload } = await import("./config");
    const base = defaults();
    const changed = SettingsSnapshotSchema.parse({
      ...base,
      capabilities: {
        ...base.capabilities,
        agentOperationPointerEnabled: false,
        agentOperationPointerPace: "demo",
      },
      agent: {
        ...base.agent,
        trajectoryScope: "global",
        conversationExportFormat: "markdown",
        conversationExportIncludeExecution: true,
        conversationExportIncludeAttachments: true,
      },
    });
    const restored = applyServerConfigPayload(base, buildServerConfigPayload(changed));
    expect(restored.capabilities).toMatchObject({
      agentOperationPointerEnabled: false,
      agentOperationPointerPace: "demo",
    });
    expect(restored.agent).toMatchObject({
      trajectoryScope: "global",
      conversationExportFormat: "markdown",
      conversationExportIncludeExecution: true,
      conversationExportIncludeAttachments: true,
    });
  });
});
