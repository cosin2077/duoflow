import {
  createId,
  type SettingsSnapshot,
  SettingsSnapshotSchema,
  ToolCallSchema,
  toolDefinitionDigest,
} from "@web-assist/contracts";
import { describe, expect, it, vi } from "vitest";
import { ToolDispatcher } from "../tools/dispatcher";
import { GrantService } from "../tools/grants";
import { ToolRegistry } from "../tools/registry";
import { type AgentConfigSettingsAdapter, registerAgentConfigTool } from "./agent-config-tools";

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
  return { adapter, tool, registry };
}

describe("manage_agent_config", () => {
  it("accepts declared changes through real preflight and exact approval", async () => {
    const { adapter, registry, tool } = setup();
    const values: Record<string, unknown> = {};
    const grants = new GrantService({
      get: async (key) => ({ [key]: values[key] }),
      set: async (items) => {
        Object.assign(values, items);
      },
      remove: async (key) => {
        delete values[key];
      },
    });
    const dispatcher = new ToolDispatcher(registry, grants);
    const call = ToolCallSchema.parse({
      id: createId("tool"),
      runId: createId("run"),
      name: tool.definition.name,
      arguments: {
        action: "set",
        scope: "global",
        changes: {
          settingsDensity: "compact",
          autoSteerMax: 4,
          customSystemPrompt: "第一段\n第二段",
        },
      },
      capability: tool.definition.capability,
      definitionDigest: await toolDefinitionDigest(tool.definition),
      status: "planned",
      idempotencyKey: "config",
      createdAt: 1,
      updatedAt: 1,
    });
    const context = {
      site: "https://example.test",
      mode: "guarded" as const,
      source: "user" as const,
    };
    expect(await dispatcher.preflight(call, context)).toBeUndefined();
    expect(await dispatcher.dispatch(call, context)).toMatchObject({
      ok: false,
      error: { code: "APPROVAL_REQUIRED" },
    });
    const grant = await grants.issue({
      runId: call.runId,
      toolCallId: call.id,
      sitePattern: "https://example.test/*",
      capabilities: [call.name],
      definitionDigest: call.definitionDigest,
      ttlMs: 10000,
      replayAllowed: false,
    });
    expect(
      await dispatcher.dispatch({ ...call, approvalGrantId: grant.id }, context),
    ).toMatchObject({ ok: true });
    expect(adapter.saveAgent).toHaveBeenCalledWith(expect.objectContaining({ autoSteeringMax: 4 }));
    expect(adapter.saveExtensions).toHaveBeenCalledWith(
      expect.objectContaining({ systemPrompt: "第一段\n第二段" }),
    );
    const invalid = {
      ...call,
      arguments: {
        action: "set",
        scope: "global",
        changes: { autoSteerMax: 4, autoSteeringMax: 5 },
      },
    };
    expect(await dispatcher.preflight(invalid, context)).toMatchObject({ ok: false });
  });

  it("keeps site changes isolated in the production snapshot path and reports global model values", async () => {
    let current = snapshot();
    current.providers.siteOverrides["example.test"] = { model: "site-only" };
    const adapter: AgentConfigSettingsAdapter = {
      ...setup().adapter,
      load: async () => current,
      updateSnapshot: async (update, beforeCommit) => {
        const next = await update(current);
        await beforeCommit?.();
        current = next;
        return current;
      },
    };
    const tool = registerAgentConfigTool(new ToolRegistry(), adapter).get("manage_agent_config");
    if (!tool) throw new Error("config tool missing");
    const global = await tool.execute({ arguments: { action: "get", scope: "global" } } as never, {
      site: "https://example.test",
      source: "user",
    });
    expect(JSON.parse(global.observation).values.model).toBe("model-a");
    await tool.execute(
      {
        arguments: {
          action: "set",
          scope: "site",
          changes: { holdToExplainEnabled: false, llmRequestMode: "gm" },
        },
      } as never,
      { site: "https://example.test", source: "user", approvalGranted: true },
    );
    expect(current.agent.holdToExplainEnabled).toBe(true);
    expect(current.agent.llmRequestMode).toBe("auto");
    expect(current.extensions.siteAgentOverrides["example.test"]).toEqual({
      holdToExplainEnabled: false,
      llmRequestMode: "gm",
    });
  });

  it("does not commit settings when stopped during snapshot preparation", async () => {
    let current = snapshot();
    const controller = new AbortController();
    const adapter: AgentConfigSettingsAdapter = {
      ...setup().adapter,
      load: async () => current,
      updateSnapshot: async (update, beforeCommit) => {
        const next = await update(current);
        controller.abort();
        await beforeCommit?.();
        current = next;
        return current;
      },
    };
    const tool = registerAgentConfigTool(new ToolRegistry(), adapter).get("manage_agent_config");
    if (!tool) throw new Error("config tool missing");
    await expect(
      tool.execute(
        {
          arguments: { action: "set", scope: "global", changes: { settingsDensity: "compact" } },
        } as never,
        {
          site: "https://example.test",
          source: "user",
          approvalGranted: true,
          signal: controller.signal,
          verifyWriteLease: async () => true,
        },
      ),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(current.agent.settingsDensity).toBe("medium");
  });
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

  it("supports uiLocale, fabEnabled, attachActivePageByDefault, runningSendMode, returns diff, and rolls back safely", async () => {
    const { adapter, tool } = setup();
    const setResult = await tool.execute(
      {
        name: "manage_agent_config",
        arguments: {
          action: "set",
          scope: "global",
          changes: {
            uiLocale: "en",
            fabEnabled: false,
            attachActivePageByDefault: false,
            runningSendMode: "steer",
          },
        },
      } as never,
      { site: "https://example.test", source: "user", approvalGranted: true },
    );
    const parsedSet = JSON.parse(setResult.observation);
    expect(parsedSet.canRollback).toBe(true);
    expect(parsedSet.diff).toEqual(
      expect.arrayContaining([
        { key: "uiLocale", before: "system", after: "en" },
        { key: "fabEnabled", before: true, after: false },
        { key: "attachActivePageByDefault", before: true, after: false },
        { key: "runningSendMode", before: "queue", after: "steer" },
      ]),
    );

    await expect(
      tool.execute({ name: "manage_agent_config", arguments: { action: "rollback" } } as never, {
        site: "https://example.test",
        source: "user",
        approvalGranted: false,
      }),
    ).rejects.toThrow("明确审批");

    const rollbackResult = await tool.execute(
      { name: "manage_agent_config", arguments: { action: "rollback" } } as never,
      { site: "https://example.test", source: "user", approvalGranted: true },
    );
    const parsedRollback = JSON.parse(rollbackResult.observation);
    expect(parsedRollback.ok).toBe(true);
    expect(parsedRollback.action).toBe("rollback");
    expect(adapter.saveAgent).toHaveBeenLastCalledWith(
      expect.objectContaining({
        uiLocale: "system",
        fabEnabled: true,
        attachActivePageByDefault: true,
        runningSendMode: "queue",
      }),
    );
  });
});
