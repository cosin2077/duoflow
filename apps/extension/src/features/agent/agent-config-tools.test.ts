import { type SettingsSnapshot, SettingsSnapshotSchema } from "@web-assist/contracts";
import { describe, expect, it, vi } from "vitest";

import { ToolRegistry } from "../tools/registry";
import { registerAgentConfigTool } from "./agent-config-tools";

function snapshot(): SettingsSnapshot {
  return SettingsSnapshotSchema.parse({
    providers: {
      profiles: [
        {
          id: "primary",
          name: "Primary",
          kind: "openai-compatible",
          baseUrl: "https://provider.example/v1",
          model: "model-a",
          apiKey: "secret",
        },
      ],
      activeProfileId: "primary",
    },
  });
}

function setup() {
  let current = snapshot();
  const adapter = {
    load: vi.fn(async () => current),
    saveProvider: vi.fn(
      async (
        profile: SettingsSnapshot["providers"]["profiles"][number],
        siteConfiguration?: SettingsSnapshot["providers"]["siteOverrides"][string] extends never
          ? never
          : { siteKey: string; override?: Record<string, unknown> },
      ) => {
        current = SettingsSnapshotSchema.parse({
          ...current,
          providers: {
            ...current.providers,
            profiles: current.providers.profiles.some(({ id }) => id === profile.id)
              ? current.providers.profiles.map((candidate) =>
                  candidate.id === profile.id ? profile : candidate,
                )
              : [...current.providers.profiles, profile],
            ...(siteConfiguration === undefined
              ? {}
              : {
                  siteOverrides: {
                    ...current.providers.siteOverrides,
                    [siteConfiguration.siteKey]: siteConfiguration.override,
                  },
                }),
          },
        });
        return current;
      },
    ),
    saveAgent: vi.fn(async (agent: SettingsSnapshot["agent"]) => {
      current = SettingsSnapshotSchema.parse({ ...current, agent });
      return current;
    }),
    saveCapabilities: vi.fn(async (capabilities: SettingsSnapshot["capabilities"]) => {
      current = SettingsSnapshotSchema.parse({ ...current, capabilities });
      return current;
    }),
    saveShortcuts: vi.fn(async (shortcuts: SettingsSnapshot["shortcuts"]) => {
      current = SettingsSnapshotSchema.parse({ ...current, shortcuts });
      return current;
    }),
    saveExtensions: vi.fn(async (extensions: SettingsSnapshot["extensions"]) => {
      current = SettingsSnapshotSchema.parse({ ...current, extensions });
      return current;
    }),
    saveServices: vi.fn(async (services: SettingsSnapshot["services"]) => {
      current = SettingsSnapshotSchema.parse({ ...current, services });
      return current;
    }),
  };
  const registry = registerAgentConfigTool(new ToolRegistry(), adapter);
  const tool = registry.get("manage_agent_config");
  if (!tool) throw new Error("manage_agent_config tool was not registered");
  return { adapter, tool };
}

describe("manage_agent_config", () => {
  it("reads effective site values without exposing provider credentials", async () => {
    const { tool } = setup();
    const result = await tool.execute(
      { name: "manage_agent_config", arguments: { action: "get", scope: "site" } } as never,
      { site: "https://example.test", source: "user" },
    );
    expect(result.observation).toContain('"model":"model-a"');
    expect(result.observation).not.toContain("secret");
  });

  it("requires approval for writes and applies global settings", async () => {
    const { adapter, tool } = setup();
    await expect(
      tool.execute(
        {
          name: "manage_agent_config",
          arguments: { action: "set", scope: "global", changes: { settingsDensity: "compact" } },
        } as never,
        { site: "https://example.test", source: "user", approvalGranted: false },
      ),
    ).rejects.toThrow("明确审批");
    await tool.execute(
      {
        name: "manage_agent_config",
        arguments: {
          action: "set",
          scope: "global",
          changes: { settingsDensity: "compact", agentOperationPointerEnabled: false },
        },
      } as never,
      { site: "https://example.test", source: "user", approvalGranted: true },
    );
    expect(adapter.saveAgent).toHaveBeenCalledWith(
      expect.objectContaining({ settingsDensity: "compact" }),
    );
    expect(adapter.saveCapabilities).toHaveBeenCalledWith(
      expect.objectContaining({ agentOperationPointerEnabled: false }),
    );
  });

  it("rejects credential-like and permission-escalating fields", async () => {
    const { tool } = setup();
    await expect(
      tool.execute(
        {
          name: "manage_agent_config",
          arguments: { action: "set", changes: { apiKey: "secret" } },
        } as never,
        { site: "https://example.test", source: "user", approvalGranted: true },
      ),
    ).rejects.toThrow("白名单");
    await expect(
      tool.execute(
        {
          name: "manage_agent_config",
          arguments: { action: "set", changes: { domToolsEnabled: true } },
        } as never,
        { site: "https://example.test", source: "subagent", approvalGranted: true },
      ),
    ).rejects.toThrow("子 Agent");
  });

  it("normalizes URL sites and maps upstream setting aliases", async () => {
    const { adapter, tool } = setup();
    await tool.execute(
      {
        name: "manage_agent_config",
        arguments: {
          action: "set",
          scope: "site",
          changes: { model: "site-model", customSystemPrompt: "site prompt" },
        },
      } as never,
      { site: "https://example.test/path", source: "user", approvalGranted: true },
    );
    expect(adapter.saveProvider).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ siteKey: "example.test" }),
    );
    await tool.execute(
      {
        name: "manage_agent_config",
        arguments: {
          action: "set",
          scope: "global",
          changes: {
            autoSteerModel: "judge",
            hlColor: "pink",
            shotMode: "screen",
            holdToExplainEnabled: false,
          },
        },
      } as never,
      { site: "https://example.test/path", source: "user", approvalGranted: true },
    );
    expect(adapter.saveAgent).toHaveBeenLastCalledWith(
      expect.objectContaining({ autoSteeringModel: "judge", holdToExplainEnabled: false }),
    );
    expect(adapter.saveShortcuts).toHaveBeenCalledWith(
      expect.objectContaining({ highlightColor: "pink", screenshotMode: "screen" }),
    );
  });

  it("persists upstream request and archive controls without exposing credentials", async () => {
    const { adapter, tool } = setup();
    await tool.execute(
      {
        name: "manage_agent_config",
        arguments: {
          action: "set",
          scope: "global",
          changes: {
            llmRequestMode: "fetch",
            archiveBackupProvider: "server",
            archiveAutoBackup: true,
          },
        },
      } as never,
      { site: "https://example.test", source: "user", approvalGranted: true },
    );
    expect(adapter.saveAgent).toHaveBeenLastCalledWith(
      expect.objectContaining({ llmRequestMode: "fetch" }),
    );
    expect(adapter.saveServices).toHaveBeenLastCalledWith(
      expect.objectContaining({
        archive: { backupProvider: "server", autoBackup: true },
      }),
    );
  });

  it("persists full access as an explicit global setting", async () => {
    const { adapter, tool } = setup();
    await tool.execute(
      {
        name: "manage_agent_config",
        arguments: {
          action: "set",
          scope: "global",
          changes: { fullAccessEnabled: true },
        },
      } as never,
      { site: "https://example.test", source: "user", approvalGranted: true },
    );
    expect(adapter.saveAgent).toHaveBeenLastCalledWith(
      expect.objectContaining({ fullAccessEnabled: true }),
    );
  });

  it("keeps request and hold-to-explain overrides scoped to the current site", async () => {
    const { adapter, tool } = setup();
    await tool.execute(
      {
        name: "manage_agent_config",
        arguments: {
          action: "set",
          scope: "site",
          changes: { llmRequestMode: "gm", holdToExplainEnabled: false },
        },
      } as never,
      { site: "https://example.test/path", source: "user", approvalGranted: true },
    );
    expect(adapter.saveExtensions).toHaveBeenCalledWith(
      expect.objectContaining({
        siteAgentOverrides: {
          "example.test": { llmRequestMode: "gm", holdToExplainEnabled: false },
        },
      }),
    );
  });
});
