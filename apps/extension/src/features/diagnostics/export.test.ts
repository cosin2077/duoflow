import { SettingsSnapshotSchema } from "@duoflow/contracts";
import { describe, expect, it } from "vitest";

import { createDiagnosticExport } from "./export";
import { createDiagnosticSource } from "./source";

describe("createDiagnosticExport", () => {
  it("redacts provider secrets, nested authorization fields, and stack traces", () => {
    const settings = SettingsSnapshotSchema.parse({
      providers: {
        profiles: [
          {
            id: "primary",
            name: "Primary",
            kind: "openai-compatible",
            baseUrl: "https://provider.example/v1",
            model: "agent-model",
            apiKey: "secret-value",
          },
        ],
        activeProfileId: "primary",
        siteOverrides: {
          "docs.example.com": { apiKey: "site-diagnostic-secret" },
        },
      },
      services: {
        search: { provider: "anysearch", apiKey: "search-diagnostic-secret", endpoint: "" },
      },
      capabilities: {
        visionStream: {
          mode: "hybrid",
          provider: "opendive",
          duplexModel: {
            source: "standalone",
            apiKey: "duplex-gemini-secret-key",
            baseUrl: "https://private-gemini-proxy.example/v1beta",
            model: "gemini-live-1",
          },
        },
      },
    });

    const report = createDiagnosticExport({
      settings,
      extensionVersion: "0.1.0",
      platform: "mac",
      runtime: {
        lastError: {
          message: "request failed with secret-value and duplex-gemini-secret-key",
          siteMessage: "site request failed with site-diagnostic-secret",
          authorization: "Bearer secret-value",
          stack: "sensitive local stack",
        },
      },
    });
    const serialized = JSON.stringify(report);

    expect(serialized).not.toContain("secret-value");
    expect(serialized).not.toContain("search-diagnostic-secret");
    expect(serialized).not.toContain("site-diagnostic-secret");
    expect(serialized).not.toContain("duplex-gemini-secret-key");
    expect(serialized).not.toContain("private-gemini-proxy.example");
    expect(serialized).not.toContain("sensitive local stack");
    expect(serialized).toContain("[REDACTED]");
    expect(report.settings.providers.profiles[0]).not.toHaveProperty("apiKey");
    expect(report.settings.capabilities.visionStream?.duplexModel?.apiKey).toBe("[REDACTED]");
  });

  it("truncates large diagnostic strings", () => {
    const report = createDiagnosticExport({
      settings: SettingsSnapshotSchema.parse({
        providers: { profiles: [] },
      }),
      extensionVersion: "0.1.0",
      platform: "mac",
      runtime: { pageText: "x".repeat(20_000) },
    });

    expect((report.runtime.pageText as string).length).toBeLessThan(5_000);
    expect(report.runtime.pageText).toMatch(/\[TRUNCATED\]$/);
  });

  it("redacts local filesystem paths from keys and error messages", () => {
    const report = createDiagnosticExport({
      settings: SettingsSnapshotSchema.parse({
        providers: { profiles: [] },
      }),
      extensionVersion: "0.1.0",
      platform: "mac",
      runtime: {
        cwd: "/Users/person/private-project",
        message: "failed at /Users/person/private-project/config.json",
      },
    });

    const serialized = JSON.stringify(report);
    expect(serialized).not.toContain("/Users/person");
    expect(report.runtime.cwd).toBe("[REDACTED]");
  });

  it("redacts local paths under any known root, not only the legacy list", () => {
    const report = createDiagnosticExport({
      settings: SettingsSnapshotSchema.parse({ providers: { profiles: [] } }),
      extensionVersion: "0.1.0",
      platform: "linux",
      runtime: {
        message: "failed at /root/web-assist/apps/extension and /srv/data/config.json",
        mounted: "/mnt/usb/work",
        xdg: "~/private-project/config.json",
        remote: "https://server.example/api/health",
      },
    });

    const serialized = JSON.stringify(report);
    expect(serialized).not.toContain("/root/web-assist");
    expect(serialized).not.toContain("/srv/data");
    expect(serialized).not.toContain("/mnt/usb");
    expect(serialized).not.toContain("~/private-project");
    // 远程 URL 不是本地路径，不应被截断。
    expect(report.runtime.remote).toBe("https://server.example/api/health");
  });

  it("redacts build metadata and the companion host name", () => {
    const report = createDiagnosticExport({
      settings: SettingsSnapshotSchema.parse({
        providers: { profiles: [] },
        services: { companion: { hostName: "com.secret.vendor.companion" } },
      }),
      extensionVersion: "0.1.0",
      platform: "linux",
      runtime: {},
      build: { buildId: "abc123", sourcePath: "/root/web-assist/build", commit: "deadbeef" },
    });

    expect(JSON.stringify(report)).not.toContain("/root/web-assist");
    expect(report.build).toMatchObject({ buildId: "abc123", commit: "deadbeef" });
    expect(report.settings.services.companion.hostName).toBe("[REDACTED]");
  });
});

describe("createDiagnosticSource", () => {
  it("downloads a redacted report assembled from runtime dependencies", async () => {
    let downloaded: Uint8Array | undefined;
    const source = createDiagnosticSource({
      loadSettings: async () =>
        SettingsSnapshotSchema.parse({
          providers: {
            profiles: [
              {
                id: "primary",
                name: "Primary",
                kind: "openai-compatible",
                baseUrl: "https://provider.example/v1",
                model: "agent-model",
                apiKey: "diagnostic-secret",
              },
            ],
            activeProfileId: "primary",
          },
        }),
      loadRuntime: async () => ({ runs: 2 }),
      getExtensionVersion: () => "0.1.0",
      getPlatform: async () => "mac/arm64",
      getBuild: async () => ({ buildId: "0123456789abcdef", sourceDirty: false }),
      download: (data) => {
        downloaded = data;
      },
    });

    const result = await source.exportDiagnostics();
    const serialized = new TextDecoder().decode(downloaded);

    expect(result).toMatchObject({ fileName: "duoflow-diagnostics.json" });
    expect(serialized).toContain('"runs": 2');
    expect(serialized).toContain('"buildId": "0123456789abcdef"');
    expect(serialized).not.toContain("diagnostic-secret");
  });

  it.each([
    {
      authMode: "basic" as const,
      username: "diagnostic-user",
      password: "basic-diagnostic-secret",
      token: "",
      secret: "basic-diagnostic-secret",
    },
    {
      authMode: "token" as const,
      username: "",
      password: "",
      token: "bearer-diagnostic-secret",
      secret: "bearer-diagnostic-secret",
    },
  ])("does not download $authMode Server credentials", async ({ secret, ...server }) => {
    let downloaded: Uint8Array | undefined;
    const source = createDiagnosticSource({
      loadSettings: async () =>
        SettingsSnapshotSchema.parse({
          providers: { profiles: [] },
          services: {
            server: {
              url: "https://server.example.test",
              ...server,
            },
          },
        }),
      loadRuntime: async () => ({ serverStatus: "configured" }),
      getExtensionVersion: () => "0.1.0",
      getPlatform: async () => "mac/arm64",
      download: (data) => {
        downloaded = data;
      },
    });

    await source.exportDiagnostics();
    const serialized = new TextDecoder().decode(downloaded);

    expect(serialized).not.toContain(secret);
  });
});
