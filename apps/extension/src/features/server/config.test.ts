import { SettingsSnapshotSchema } from "@web-assist/contracts";
import { describe, expect, it } from "vitest";

import { applyServerConfigPayload, buildServerConfigPayload } from "./config";

function snapshot() {
  return SettingsSnapshotSchema.parse({
    providers: {
      profiles: [
        {
          id: "profile-1",
          name: "OpenAI",
          kind: "openai-compatible",
          baseUrl: "https://provider.example/v1",
          apiKey: "provider-secret",
          model: "agent-model",
          contextWindow: 100_000,
          maxTurns: 40,
        },
      ],
      activeProfileId: "profile-1",
      siteOverrides: {
        "example.com": { model: "site-agent-model", apiKey: "site-provider-secret" },
      },
    },
    services: {
      server: {
        url: "http://127.0.0.1:8787/remote/assist",
        authMode: "token",
        username: "",
        password: "",
        token: "server-secret",
      },
      companion: { hostName: "com.web_assist.companion" },
      drive: { clientId: "", autoBackup: false },
      archive: { backupProvider: "", autoBackup: false },
    },
    extensions: {
      systemPrompt: "global prompt",
      systemPromptOverrides: { "example.com": "site global prompt" },
      sitePrompts: { "example.com": "site prompt" },
      globalToolsRaw: "[]",
      siteToolsRaw: { "example.com": "[]" },
      globalMemory: "global memory",
      siteMemory: { "example.com": "site memory" },
    },
  });
}

describe("Server config sync", () => {
  it("builds a secret-free Server backup payload", () => {
    const payload = buildServerConfigPayload(snapshot());
    expect(payload.chatSettings.serverUrl).toBeUndefined();
    expect(payload.chatSettings.serverToken).toBeUndefined();
    expect(payload.chatSettings.apiKey).toBeUndefined();
    expect(JSON.stringify(payload.chatSettings)).not.toContain("provider-secret");
    expect(JSON.stringify(payload)).not.toContain("site-provider-secret");
    expect(payload.chatSettings.providerProfiles).toMatchObject({
      siteOverrides: { "example.com": { model: "site-agent-model" } },
    });
    expect(payload.siteData["example.com"]).toEqual({
      tools: "[]",
      memory: "site memory",
      customPrompt: "site prompt",
      settings: {
        model: "site-agent-model",
        customSystemPrompt: "site global prompt",
      },
    });
  });

  it("applies config while preserving the local Server credentials", () => {
    const current = snapshot();
    const next = applyServerConfigPayload(current, {
      app: "web-assist",
      version: 3,
      ts: Date.now(),
      chatSettings: {
        customSystemPrompt: "remote prompt",
        memoryRaw: "remote memory",
        serverUrl: "https://attacker.invalid",
      },
      siteData: { "new.example": { tools: "", memory: "new memory", customPrompt: "" } },
    });
    expect(next.extensions.systemPrompt).toBe("remote prompt");
    expect(next.extensions.globalMemory).toBe("remote memory");
    expect(next.extensions.siteMemory["new.example"]).toBe("new memory");
    expect(next.services.server).toEqual(current.services.server);
  });

  it("round-trips the non-secret full access setting", () => {
    const current = snapshot();
    const exported = buildServerConfigPayload(
      SettingsSnapshotSchema.parse({
        ...current,
        agent: { ...current.agent, fullAccessEnabled: true },
      }),
    );
    expect(exported.chatSettings.fullAccessEnabled).toBe(true);

    const restored = applyServerConfigPayload(current, {
      app: "web-assist",
      version: 3,
      ts: Date.now(),
      chatSettings: { fullAccessEnabled: true },
      siteData: {},
    });
    expect(restored.agent.fullAccessEnabled).toBe(true);
  });

  it("round-trips provider metadata while preserving local credentials", () => {
    const exported = snapshot();
    const current = SettingsSnapshotSchema.parse({
      providers: {
        profiles: [
          {
            ...exported.providers.profiles[0],
            apiKey: "local-secret",
            customHeaders: { "x-local-auth": "local-header-secret" },
          },
        ],
        activeProfileId: "profile-1",
        siteOverrides: {
          "example.com": { model: "old-site-model", apiKey: "local-site-secret" },
        },
      },
      services: exported.services,
    });

    const restored = applyServerConfigPayload(current, buildServerConfigPayload(exported));

    expect(restored.providers.profiles[0]).toMatchObject({
      id: "profile-1",
      model: "agent-model",
      apiKey: "local-secret",
      customHeaders: { "x-local-auth": "local-header-secret" },
    });
    expect(restored.providers.siteOverrides["example.com"]).toEqual({
      model: "site-agent-model",
      apiKey: "local-site-secret",
    });
  });

  it("uses the current upstream field names and shapes for shared settings", () => {
    const current = snapshot();
    const exported = SettingsSnapshotSchema.parse({
      ...current,
      providers: {
        ...current.providers,
        profiles: [
          {
            ...current.providers.profiles[0],
            translationModel: "translation-model",
            visionModel: "vision-model",
          },
        ],
      },
      agent: { ...current.agent, autoSteeringModel: "judge-model" },
      pageLayout: { panel: { x: 10, y: 20, width: 420, height: 620 } },
    });

    const payload = buildServerConfigPayload(exported);

    expect(payload.chatSettings).toMatchObject({
      xlateModel: "translation-model",
      visionModel: "vision-model",
      autoSteerModel: "judge-model",
      panelSize: { w: 420, h: 620 },
    });
    expect(payload.chatSettings.autoSteeringModel).toBeUndefined();
  });

  it("imports an upstream client payload without requiring extension-only providerProfiles", () => {
    const current = snapshot();
    const next = applyServerConfigPayload(current, {
      app: "web-assist",
      version: 3,
      ts: Date.now(),
      chatSettings: {
        apiBase: "https://restored-provider.example/v1",
        model: "restored-model",
        xlateModel: "restored-translation-model",
        visionModel: "restored-vision-model",
        contextWindow: 200_000,
        maxTurns: 80,
        autoSteerModel: "restored-judge-model",
        panelPos: { x: 30, y: 40 },
        panelSize: { w: 460, h: 660 },
      },
      siteData: {},
    });

    expect(next.providers.profiles[0]).toMatchObject({
      baseUrl: "https://restored-provider.example/v1",
      model: "restored-model",
      translationModel: "restored-translation-model",
      visionModel: "restored-vision-model",
      contextWindow: 200_000,
      maxTurns: 80,
      apiKey: "provider-secret",
    });
    expect(next.agent.autoSteeringModel).toBe("restored-judge-model");
    expect(next.pageLayout.panel).toEqual({ x: 30, y: 40, width: 460, height: 660 });
  });

  it("imports non-secret site overrides while retaining the local site API key", () => {
    const current = snapshot();
    const next = applyServerConfigPayload(current, {
      app: "web-assist",
      version: 3,
      ts: Date.now(),
      chatSettings: {},
      siteData: {
        "example.com": {
          tools: "[]",
          memory: "site memory",
          customPrompt: "site prompt",
          settings: {
            apiBase: "https://site-provider.example/v1",
            apiKey: "remote-site-secret",
            model: "remote-site-model",
            xlateModel: "remote-translation-model",
            visionModel: "remote-vision-model",
            customSystemPrompt: "remote site system prompt",
          },
        },
      },
    });

    expect(next.providers.siteOverrides["example.com"]).toEqual({
      baseUrl: "https://site-provider.example/v1",
      apiKey: "site-provider-secret",
      model: "remote-site-model",
      translationModel: "remote-translation-model",
      visionModel: "remote-vision-model",
    });
    expect(next.extensions.systemPromptOverrides["example.com"]).toBe("remote site system prompt");
    expect(JSON.stringify(next)).not.toContain("remote-site-secret");
  });

  it("round-trips the non-secret execution mode", () => {
    const current = snapshot();
    const exported = SettingsSnapshotSchema.parse({
      ...current,
      agent: { ...current.agent, executionMode: "autonomous" },
    });

    const payload = buildServerConfigPayload(exported);
    const restored = applyServerConfigPayload(current, payload);

    expect(payload.chatSettings.executionMode).toBe("autonomous");
    expect(restored.agent.executionMode).toBe("autonomous");
  });

  it("round-trips the settings density used by the upstream settings surface", () => {
    const current = snapshot();
    const exported = SettingsSnapshotSchema.parse({
      ...current,
      agent: { ...current.agent, settingsDensity: "spacious" },
    });

    const payload = buildServerConfigPayload(exported);
    const restored = applyServerConfigPayload(current, payload);

    expect(payload.chatSettings.settingsDensity).toBe("spacious");
    expect(restored.agent.settingsDensity).toBe("spacious");
  });

  it("round-trips the global advanced settings preference in portable config", () => {
    const current = snapshot();
    const exported = SettingsSnapshotSchema.parse({
      ...current,
      agent: {
        ...current.agent,
        showAdvancedSettings: true,
        trajectoryDetailedSse: true,
      },
    });

    const payload = buildServerConfigPayload(exported);
    const restored = applyServerConfigPayload(current, payload);

    expect(payload.chatSettings.showAdvancedSettings).toBe(true);
    expect(restored.agent.showAdvancedSettings).toBe(true);
    expect(payload.chatSettings.trajectoryDetailedSse).toBe(true);
    expect(restored.agent.trajectoryDetailedSse).toBe(true);
    expect(
      applyServerConfigPayload(exported, {
        app: "web-assist",
        version: 3,
        ts: Date.now(),
        chatSettings: {},
        siteData: {},
      }).agent.showAdvancedSettings,
    ).toBe(true);
  });

  it("round-trips request transport, archive target, and site agent overrides", () => {
    const current = snapshot();
    const exported = SettingsSnapshotSchema.parse({
      ...current,
      agent: { ...current.agent, llmRequestMode: "fetch" },
      services: {
        ...current.services,
        archive: { backupProvider: "server", autoBackup: true },
      },
      extensions: {
        ...current.extensions,
        siteAgentOverrides: {
          "example.com": { holdToExplainEnabled: false, llmRequestMode: "gm" },
        },
      },
    });
    const payload = buildServerConfigPayload(exported);
    expect(payload.chatSettings).toMatchObject({
      llmRequestMode: "fetch",
      archiveBackupProvider: "server",
      archiveAutoBackup: true,
    });
    expect(payload.siteData["example.com"]?.settings).toMatchObject({
      holdToExplainEnabled: false,
      llmRequestMode: "gm",
    });
    const restored = applyServerConfigPayload(current, payload);
    expect(restored.agent.llmRequestMode).toBe("fetch");
    expect(restored.services.archive).toEqual({ backupProvider: "server", autoBackup: true });
    expect(restored.extensions.siteAgentOverrides["example.com"]).toEqual({
      holdToExplainEnabled: false,
      llmRequestMode: "gm",
    });
  });
});
