import { SettingsSnapshotSchema } from "@duoflow/contracts";
import { describe, expect, it } from "vitest";
import { SettingsStore, type TrustedStorageArea } from "../../platform/storage/settings";
import {
  applyPublicSettingsPatch,
  PublicSettingsPatchSchema,
  PublicSettingsSnapshotSchema,
  projectPublicSettings,
} from "./public";

function settings() {
  return SettingsSnapshotSchema.parse({
    providers: {
      profiles: [
        {
          id: "primary",
          name: "Primary",
          kind: "openai-compatible",
          baseUrl: "https://provider.example/v1",
          model: "model",
          apiKey: "provider-secret",
        },
      ],
      activeProfileId: "primary",
    },
    services: {
      server: {
        url: "https://server.example",
        authMode: "token",
        token: "server-secret",
        username: "",
        password: "",
      },
      search: { provider: "anysearch", apiKey: "search-secret", endpoint: "" },
    },
    extensions: { globalMemory: "private" },
  });
}

function storageArea(initial: unknown): TrustedStorageArea {
  let value = initial;
  return {
    async get(key) {
      return { [key]: value };
    },
    async set(items) {
      value = items["settings.v1"];
    },
    async remove() {
      value = undefined;
    },
    async setAccessLevel() {
      return undefined;
    },
  };
}

describe("public settings projection", () => {
  it("contains only display, interaction, shortcut, layout, and summary status", () => {
    const projected = projectPublicSettings(settings());

    expect(PublicSettingsSnapshotSchema.parse(projected)).toEqual(projected);
    expect(projected.agent.skipSettingsCloseConfirmation).toBe(true);
    expect(projected.status.providerConfigured).toBe(true);
    expect(projected.status.serverOrigin).toBe("https://server.example");
    expect(JSON.stringify(projected)).not.toMatch(
      /provider-secret|server-secret|search-secret|private/,
    );
    expect(projected).not.toHaveProperty("providers");
    expect(projected).not.toHaveProperty("permissions");
    expect(projected).not.toHaveProperty("services");

    // Server origin strips path/query/credentials and omits invalid or blank URLs.
    const withPathAndCreds = SettingsSnapshotSchema.parse({
      providers: { profiles: [] },
      services: {
        server: {
          url: "https://user:pass@console.example:8443/duoflow/console?token=secret#frag",
          authMode: "token",
          token: "server-secret",
          username: "",
          password: "",
        },
      },
    });
    expect(projectPublicSettings(withPathAndCreds).status.serverOrigin).toBe(
      "https://console.example:8443",
    );
    const blankServer = SettingsSnapshotSchema.parse({
      providers: { profiles: [] },
      services: { server: { url: "", authMode: "token", token: "", username: "", password: "" } },
    });
    expect(projectPublicSettings(blankServer).status.serverOrigin).toBeUndefined();
  });

  it("persists starter templates and mini state without changing private configuration", async () => {
    const store = new SettingsStore(storageArea(settings()));
    const saved = await store.savePublicSettings({
      agent: {
        starterTemplates: [{ label: "自定义", prompt: "执行测试" }],
        miniAnswerExpanded: false,
      },
      pageLayout: { miniHud: { left: 120, bottom: 80 } },
    });
    expect((await store.getPublicSnapshot()).agent).toMatchObject(saved.agent);
    expect((await store.getPublicSnapshot()).pageLayout.miniHud).toEqual({ left: 120, bottom: 80 });
    expect((await store.getSnapshot()).providers.profiles[0]?.apiKey).toBe("provider-secret");
    // The opacity control is retired, so the public patch surface must reject it too.
    expect(PublicSettingsPatchSchema.safeParse({ agent: { panelOpacity: 60 } }).success).toBe(
      false,
    );
    expect(
      PublicSettingsPatchSchema.safeParse({
        agent: {
          starterTemplates: Array.from({ length: 13 }, () => ({ label: "x", prompt: "y" })),
        },
      }).success,
    ).toBe(false);
    await store.savePublicSettings({
      agent: { starterTemplates: [] },
      pageLayout: { miniHud: null },
    });
    expect((await store.getPublicSnapshot()).agent.starterTemplates).toEqual([]);
    expect((await store.getPublicSnapshot()).pageLayout.miniHud).toBeNull();

    await store.savePublicSettings({
      pageLayout: { selectionToolbarOffset: { anchor: "bottom", dx: 48, dy: 12 } },
    });
    expect((await store.getPublicSnapshot()).pageLayout.selectionToolbarOffset).toEqual({
      anchor: "bottom",
      dx: 48,
      dy: 12,
    });
    await store.savePublicSettings({ pageLayout: { selectionToolbarOffset: null } });
    expect((await store.getPublicSnapshot()).pageLayout.selectionToolbarOffset).toBeNull();
  });

  it("keeps previously saved public fields when separate partial patches are applied", async () => {
    const store = new SettingsStore(storageArea(settings()));
    expect(PublicSettingsPatchSchema.parse({ agent: { uiMode: "mini" } })).toEqual({
      agent: { uiMode: "mini" },
    });
    expect(PublicSettingsPatchSchema.parse({ shortcuts: { panel: "ctrl+a" } })).toEqual({
      shortcuts: { panel: "ctrl+a" },
    });
    await store.savePublicSettings({
      agent: { starterTemplates: [{ label: "检查", prompt: "检查页面" }] },
    });
    await store.savePublicSettings({ agent: { uiMode: "mini" } });
    await store.savePublicSettings({ agent: { miniAnswerExpanded: false } });
    await store.savePublicSettings({ capabilities: { showUsageStats: true } });
    await store.savePublicSettings({ capabilities: { agentOperationPointerPace: "demo" } });
    await store.savePublicSettings({ shortcuts: { panel: "ctrl+a" } });
    await store.savePublicSettings({ shortcuts: { translate: "alt+g" } });
    const result = await store.getSnapshot();
    expect(result.agent).toMatchObject({
      starterTemplates: [{ label: "检查", prompt: "检查页面" }],
      uiMode: "mini",
      miniAnswerExpanded: false,
    });
    expect(result.capabilities).toMatchObject({
      showUsageStats: true,
      agentOperationPointerPace: "demo",
    });
    expect(result.shortcuts).toMatchObject({ panel: "ctrl+a", translate: "alt+g" });
  });

  it("rejects unknown and permission or secret fields in a public patch", () => {
    expect(
      PublicSettingsPatchSchema.safeParse({ permissions: { enhancedControl: { enabled: true } } })
        .success,
    ).toBe(false);
    expect(
      PublicSettingsPatchSchema.safeParse({ services: { server: { token: "leak" } } }).success,
    ).toBe(false);
    expect(
      PublicSettingsPatchSchema.safeParse({ agent: { executionMode: "autonomous" } }).success,
    ).toBe(false);
    expect(PublicSettingsPatchSchema.safeParse({ unknown: true }).success).toBe(false);
  });

  it("merges public changes without clearing secrets or unrelated settings", () => {
    const current = settings();
    const next = applyPublicSettingsPatch(current, {
      agent: { settingsDensity: "compact", skipSettingsCloseConfirmation: true },
      capabilities: { showUsageStats: true },
      shortcuts: { panel: "ctrl+a" },
      pageLayout: { launcher: { x: 12, y: 24 } },
    });

    expect(next.agent.settingsDensity).toBe("compact");
    expect(next.agent.skipSettingsCloseConfirmation).toBe(true);
    expect(next.capabilities.showUsageStats).toBe(true);
    expect(next.shortcuts.panel).toBe("ctrl+a");
    expect(next.providers.profiles[0]?.apiKey).toBe("provider-secret");
    expect(next.services.server.token).toBe("server-secret");
    expect(next.services.search.apiKey).toBe("search-secret");
    expect(next.extensions.globalMemory).toBe("private");
  });

  it("preserves the last conversation permission when a stale agent form saves unrelated settings", async () => {
    const store = new SettingsStore(storageArea(settings()));
    const stale = (await store.getSnapshot()).agent;
    await store.updateSnapshotForAgentConfig((current) => ({
      ...current,
      agent: { ...current.agent, defaultConversationExecutionMode: "read_only" },
    }));
    await store.saveDomain("agent", { ...stale, settingsDensity: "compact" });
    const current = await store.getSnapshot();
    expect(current.agent.defaultConversationExecutionMode).toBe("read_only");
    expect(current.agent.settingsDensity).toBe("compact");
  });

  it("serializes public and trusted writes so neither update overwrites the other", async () => {
    const storage = storageArea(settings());
    const store = new SettingsStore(storage);

    await Promise.all([
      store.savePublicSettings({ agent: { settingsDensity: "compact" } }),
      store.saveDomain("capabilities", {
        domToolsEnabled: true,
        showUsageStats: true,
        agentOperationPointerEnabled: true,
        agentOperationPointerPace: "normal",
      }),
    ]);

    const persisted = await store.getSnapshot();
    expect(persisted.agent.settingsDensity).toBe("compact");
    expect(persisted.capabilities.showUsageStats).toBe(true);
    expect(persisted.providers.profiles[0]?.apiKey).toBe("provider-secret");
  });
});

describe("uiMode in public settings", () => {
  it("projects and patches uiMode", () => {
    const snapshot = SettingsSnapshotSchema.parse({ providers: { profiles: [] } });
    expect(projectPublicSettings(snapshot).agent.uiMode).toBe("full");
    expect(projectPublicSettings(snapshot).agent.extensionEnabled).toBe(true);
    const disabled = applyPublicSettingsPatch(snapshot, { agent: { extensionEnabled: false } });
    expect(disabled.agent.extensionEnabled).toBe(false);
    const patched = applyPublicSettingsPatch(snapshot, { agent: { uiMode: "mini" } });
    expect(patched.agent.uiMode).toBe("mini");
  });
});
