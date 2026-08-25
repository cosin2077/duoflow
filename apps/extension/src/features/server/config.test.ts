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
    },
    enhancedControl: { enabled: false },
    services: {
      server: {
        url: "http://127.0.0.1:8787/remote/assist",
        authMode: "token",
        username: "",
        password: "",
        token: "server-secret",
      },
      companion: { enabled: false, hostName: "com.web_assist.companion" },
      drive: { clientId: "", autoBackup: false },
    },
    extensions: {
      systemPrompt: "global prompt",
      sitePrompts: { "example.com": "site prompt" },
      globalToolsRaw: "[]",
      siteToolsRaw: { "example.com": "[]" },
      globalMemory: "global memory",
      siteMemory: { "example.com": "site memory" },
    },
  });
}

describe("Server config sync", () => {
  it("builds the latest flat config payload without Server connection secrets", () => {
    const payload = buildServerConfigPayload(snapshot());
    expect(payload.chatSettings.serverUrl).toBeUndefined();
    expect(payload.chatSettings.serverToken).toBeUndefined();
    expect(payload.chatSettings.apiKey).toBe("provider-secret");
    expect(payload.siteData["example.com"]).toEqual({
      tools: "[]",
      memory: "site memory",
      customPrompt: "site prompt",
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

  it("round-trips the complete provider settings object", () => {
    const exported = snapshot();
    const current = SettingsSnapshotSchema.parse({
      providers: { profiles: [] },
      enhancedControl: { enabled: false },
      services: exported.services,
    });

    const restored = applyServerConfigPayload(current, buildServerConfigPayload(exported));

    expect(restored.providers).toEqual(exported.providers);
  });
});
