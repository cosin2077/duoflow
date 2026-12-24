import { SettingsSnapshotSchema } from "@duoflow/contracts";

function makeEmptySettings() {
  return SettingsSnapshotSchema.parse({
    providers: {
      activeProfileId: "default",
      profiles: [
        {
          id: "default",
          name: "Default",
          kind: "openai-compatible",
          baseUrl: "https://device-b.example/v1",
          apiKey: "sk-device-b-placeholder",
          model: "gpt-4o-mini",
          translationModel: "",
          visionModel: "",
          contextWindow: 128_000,
          maxTurns: 30,
        },
      ],
      siteOverrides: {},
    },
  });
}

import { describe, expect, it, vi } from "vitest";
import type { DuoFlowDatabase } from "../../platform/storage/database";
import type { ConfigSyncStorageArea } from "../server/config-sync";
import { GITHUB_SYNC_GIST_FILENAME } from "./contracts";
import { GitHubConfigSyncService } from "./service";

function createMemoryStorage(): ConfigSyncStorageArea & { dump(): Record<string, unknown> } {
  const store = new Map<string, unknown>();
  return {
    async get(keys) {
      const list = Array.isArray(keys) ? keys : [keys];
      const out: Record<string, unknown> = {};
      for (const k of list) {
        if (store.has(k)) out[k] = structuredClone(store.get(k));
      }
      return out;
    },
    async set(items) {
      for (const [k, v] of Object.entries(items)) {
        store.set(k, structuredClone(v));
      }
    },
    async remove(keys) {
      for (const k of Array.isArray(keys) ? keys : [keys]) {
        store.delete(k);
      }
    },
    dump() {
      return Object.fromEntries(store.entries());
    },
  };
}

function createFakeDatabase() {
  let memories: Array<{ id: string; content: string; [k: string]: unknown }> = [];
  let globalState: Array<{ key: string; value: unknown; updatedAt: number }> = [];
  const database: Pick<DuoFlowDatabase, "memories" | "globalState" | "transaction"> = {
    memories: {
      toArray: async () => structuredClone(memories) as never,
      clear: async () => {
        memories = [];
      },
      bulkPut: async (rows: unknown[]) => {
        const byId = new Map(memories.map((m) => [m.id, m]));
        for (const row of rows as Array<{ id: string; content: string }>) {
          byId.set(row.id, structuredClone(row));
        }
        memories = [...byId.values()];
      },
    } as never,
    globalState: {
      toArray: async () => structuredClone(globalState) as never,
      bulkDelete: async (keys: string[]) => {
        const set = new Set(keys);
        globalState = globalState.filter((row) => !set.has(row.key));
      },
      bulkPut: async (rows: unknown[]) => {
        const byKey = new Map(globalState.map((r) => [r.key, r]));
        for (const row of rows as Array<{ key: string; value: unknown; updatedAt: number }>) {
          byKey.set(row.key, structuredClone(row));
        }
        globalState = [...byKey.values()];
      },
    } as never,
    transaction: (async (...args: unknown[]) => {
      const fn = args[args.length - 1] as () => Promise<unknown>;
      return await fn();
    }) as never,
  };
  return {
    database,
    getMemories: () => memories,
    setMemories: (next: typeof memories) => {
      memories = next;
    },
    getGlobalState: () => globalState,
    setGlobalState: (next: typeof globalState) => {
      globalState = next;
    },
  };
}

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}) {
  return new Response(status === 204 ? null : JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

describe("GitHubConfigSyncService", () => {
  it("completes Device Flow login, pushes encrypted Private Gist, and restores on a second device with the same passphrase", async () => {
    const gists = new Map<
      string,
      {
        id: string;
        public: boolean;
        description: string;
        files: Record<string, string>;
        history: Array<{ version: string; committed_at: string; files: Record<string, string> }>;
      }
    >();
    const serializeGistFiles = (files: Record<string, string>) =>
      Object.fromEntries(
        Object.entries(files).map(([name, content]) => [
          name,
          { filename: name, content, size: content.length },
        ]),
      );
    let pollCount = 0;

    const fakeFetch: typeof fetch = vi.fn(async (input, init) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url === "https://github.com/login/device/code" && method === "POST") {
        return jsonResponse({
          device_code: "dev_code_123",
          user_code: "ABCD-1234",
          verification_uri: "https://github.com/login/device",
          expires_in: 900,
          interval: 5,
        });
      }
      if (url === "https://github.com/login/oauth/access_token" && method === "POST") {
        pollCount += 1;
        if (pollCount === 1) {
          return jsonResponse({ error: "authorization_pending" });
        }
        return jsonResponse({ access_token: "gho_test_token_device", token_type: "bearer" });
      }
      if (url === "https://api.github.com/user" && method === "GET") {
        return jsonResponse({
          login: "alice",
          avatar_url: "https://avatars.githubusercontent.com/u/1",
        });
      }
      if (url.startsWith("https://api.github.com/gists?per_page=") && method === "GET") {
        return jsonResponse(
          [...gists.values()].map((g) => ({
            id: g.id,
            public: g.public,
            description: g.description,
            files: serializeGistFiles(g.files),
          })),
        );
      }
      if (url === "https://api.github.com/gists" && method === "POST") {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          public: boolean;
          description: string;
          files: Record<string, { content: string } | null>;
        };
        const files: Record<string, string> = {};
        for (const [name, entry] of Object.entries(body.files)) {
          if (entry && typeof entry.content === "string") files[name] = entry.content;
        }
        const id = "gist_vault_001";
        const version = "a1b2c3d4e5f60001";
        gists.set(id, {
          id,
          public: body.public,
          description: body.description,
          files,
          history: [{ version, committed_at: "2026-12-16T06:00:00Z", files: { ...files } }],
        });
        return jsonResponse(
          {
            id,
            public: body.public,
            description: body.description,
            files: serializeGistFiles(files),
            history: [{ version, committed_at: "2026-12-16T06:00:00Z" }],
          },
          201,
        );
      }
      const gistMatch = url.match(/^https:\/\/api\.github\.com\/gists\/([^/]+)(?:\/([^/]+))?$/);
      if (gistMatch) {
        const id = decodeURIComponent(gistMatch[1] ?? "");
        const rev = gistMatch[2] ? decodeURIComponent(gistMatch[2]) : undefined;
        const g = gists.get(id);
        if (!g) return jsonResponse({ message: "Not Found" }, 404);
        if (method === "GET") {
          const files = rev
            ? (g.history.find((h) => h.version === rev)?.files ?? g.files)
            : g.files;
          return jsonResponse({
            id: g.id,
            public: g.public,
            description: g.description,
            files: serializeGistFiles(files),
            history: g.history.map(({ version, committed_at }) => ({ version, committed_at })),
          });
        }
        if (method === "PATCH") {
          const body = JSON.parse(String(init?.body ?? "{}")) as {
            files: Record<string, { content: string } | null>;
          };
          for (const [name, entry] of Object.entries(body.files)) {
            if (entry === null) {
              delete g.files[name];
            } else if (typeof entry.content === "string") {
              g.files[name] = entry.content;
            }
          }
          const version = `a1b2c3d4e5f6000${g.history.length + 1}`;
          g.history.unshift({
            version,
            committed_at: "2026-12-16T06:05:00Z",
            files: { ...g.files },
          });
          return jsonResponse({
            id: g.id,
            public: g.public,
            description: g.description,
            files: serializeGistFiles(g.files),
            history: g.history.map(({ version: v, committed_at }) => ({
              version: v,
              committed_at,
            })),
          });
        }
        if (method === "DELETE") {
          gists.delete(id);
          return jsonResponse(null, 204);
        }
      }
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    });

    // --- Device A: login via Device Flow + push encrypted config ---
    let deviceASettings = SettingsSnapshotSchema.parse({
      providers: {
        activeProfileId: "p1",
        profiles: [
          {
            id: "p1",
            name: "Primary",
            kind: "openai-compatible",
            baseUrl: "https://api.example.test/v1",
            apiKey: "sk-super-secret-device-a",
            model: "gpt-5.4",
            translationModel: "",
            visionModel: "",
            contextWindow: 128_000,
            maxTurns: 30,
          },
        ],
        siteOverrides: {},
      },
    });
    const storageA = createMemoryStorage();
    const dbA = createFakeDatabase();
    const serviceA = new GitHubConfigSyncService({
      settings: {
        getSnapshot: async () => deviceASettings,
        replaceSnapshot: async (next) => {
          deviceASettings = SettingsSnapshotSchema.parse(next);
          return deviceASettings;
        },
      },
      database: dbA.database,
      storageArea: storageA,
      fetch: fakeFetch,
      iterations: 100_000,
      extensionVersion: "0.98.9",
    });

    const started = await serviceA.startDeviceFlow();
    expect(started.userCode).toBe("ABCD-1234");
    expect(started.verificationUri).toBe("https://github.com/login/device");

    const poll1 = await serviceA.pollDeviceFlow();
    expect(poll1.status).toBe("pending");

    const poll2 = await serviceA.pollDeviceFlow();
    expect(poll2.status).toBe("connected");
    expect(poll2.auth).toMatchObject({
      state: "connected",
      login: "alice",
      authMethod: "device_flow",
      hasSavedPassphrase: false,
    });

    const pushed = await serviceA.push({ passphrase: "my-strong-sync-passphrase" });
    expect(pushed.ok).toBe(true);
    expect(pushed.gistId).toBe("gist_vault_001");
    expect(pushed.summary.providerCount).toBe(1);

    // Ensure the stored Gist is private and NEVER contains plaintext API key!
    const storedGist = gists.get("gist_vault_001");
    expect(storedGist?.public).toBe(false);
    expect(storedGist?.files[GITHUB_SYNC_GIST_FILENAME]).not.toContain("sk-super-secret-device-a");
    expect(storedGist?.files[GITHUB_SYNC_GIST_FILENAME]).toContain('"cipher":"AES-256-GCM"');

    // Push a second snapshot on Device A with a different API key so we can test per-snapshot management
    const primaryProfile = deviceASettings.providers.profiles[0];
    if (!primaryProfile) throw new Error("Expected primary profile");
    deviceASettings = SettingsSnapshotSchema.parse({
      ...deviceASettings,
      providers: {
        ...deviceASettings.providers,
        profiles: [
          {
            ...primaryProfile,
            apiKey: "sk-second-snapshot-key",
          },
        ],
      },
    });
    const pushed2 = await serviceA.push({ passphrase: "my-strong-sync-passphrase" });
    expect(pushed2.historyCount).toBe(2);
    expect(pushed2.id).toBeTruthy();
    expect(pushed.id).toBeTruthy();
    expect(pushed2.id).not.toBe(pushed.id);

    // --- Device B: connect with PAT + pull with wrong passphrase fails + right passphrase restores ---
    let deviceBSettings = makeEmptySettings();
    const storageB = createMemoryStorage();
    const dbB = createFakeDatabase();
    const serviceB = new GitHubConfigSyncService({
      settings: {
        getSnapshot: async () => deviceBSettings,
        replaceSnapshot: async (next) => {
          deviceBSettings = SettingsSnapshotSchema.parse(next);
          return deviceBSettings;
        },
      },
      database: dbB.database,
      storageArea: storageB,
      fetch: fakeFetch,
      iterations: 100_000,
      extensionVersion: "0.98.9",
    });

    const authB = await serviceB.connectWithToken("ghp_test_token_device_b");
    expect(authB).toMatchObject({
      state: "connected",
      login: "alice",
      authMethod: "pat",
      gistId: "gist_vault_001",
    });

    const statusB = await serviceB.status();
    expect(statusB.sync?.found).toBe(true);
    expect(statusB.sync?.found && statusB.sync.summary.providerCount).toBe(1);

    await expect(serviceB.pull({ passphrase: "wrong-passphrase-123" })).rejects.toThrow(/解密失败/);

    const pulled = await serviceB.pull({
      passphrase: "my-strong-sync-passphrase",
      mode: "replace",
    });
    expect(pulled.found).toBe(true);
    expect(deviceBSettings.providers.profiles[0]?.apiKey).toBe("sk-second-snapshot-key");

    // Pull the OLDER snapshot specifically by its multi-file snapshot ID
    const pulledOlder = await serviceB.pull({
      passphrase: "my-strong-sync-passphrase",
      mode: "replace",
      version: pushed.id,
    });
    expect(pulledOlder.found).toBe(true);
    expect(deviceBSettings.providers.profiles[0]?.apiKey).toBe("sk-super-secret-device-a");

    // Delete ONLY the latest snapshot -> primary file automatically rolls back to the first snapshot!
    const deletedLatest = await serviceB.deleteBackup({ version: pushed2.id });
    expect(deletedLatest).toEqual({ ok: true, deleted: true, deletedCount: 1 });
    const statusAfterSingleDelete = await serviceB.status();
    expect(statusAfterSingleDelete.sync?.found).toBe(true);
    expect(statusAfterSingleDelete.sync?.found && statusAfterSingleDelete.sync.history.length).toBe(
      1,
    );
    expect(statusAfterSingleDelete.sync?.found && statusAfterSingleDelete.sync.history[0]?.id).toBe(
      pushed.id,
    );

    // Subsequent status on Device B reports passphrase remembered
    const statusAfterPull = await serviceB.status();
    expect(
      statusAfterPull.auth.state === "connected" && statusAfterPull.auth.hasSavedPassphrase,
    ).toBe(true);

    // Delete all remaining cloud backups works cleanly
    const deleted = await serviceB.deleteBackup();
    expect(deleted).toEqual({ ok: true, deleted: true });
    expect(gists.size).toBe(0);
  });

  it("rejects PAT without gist scope", async () => {
    const fakeFetch: typeof fetch = vi.fn(async () =>
      jsonResponse({ login: "bob" }, 200, { "x-oauth-scopes": "read:user" }),
    );
    const service = new GitHubConfigSyncService({
      settings: {
        getSnapshot: async () => makeEmptySettings(),
        replaceSnapshot: async (next) => SettingsSnapshotSchema.parse(next),
      },
      database: createFakeDatabase().database,
      storageArea: createMemoryStorage(),
      fetch: fakeFetch,
      iterations: 100_000,
    });

    await expect(service.connectWithToken("ghp_no_gist_scope")).rejects.toThrow(/缺少 gist 权限/);
  });

  it("reports auth_expired on HTTP 401 Bad credentials and auto-refreshes when refresh_token is available", async () => {
    const storage = createMemoryStorage();
    const db = createFakeDatabase();
    let nowMs = 1_765_900_000_000;
    let gistTokenAccepted = "gho_expired_token";

    const fakeFetch: typeof fetch = vi.fn(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const headers = new Headers(init?.headers);
      const authHeader = headers.get("Authorization");

      if (url === "https://github.com/login/device/code") {
        return jsonResponse({
          device_code: "dev_code_refresh",
          user_code: "ABCD-1234",
          verification_uri: "https://github.com/login/device",
          expires_in: 900,
          interval: 5,
        });
      }
      if (url === "https://github.com/login/oauth/access_token") {
        const body = String(init?.body ?? "");
        if (body.includes("grant_type=refresh_token")) {
          if (body.includes("refresh_token=ghr_valid_refresh")) {
            gistTokenAccepted = "gho_refreshed_token";
            return jsonResponse({
              access_token: "gho_refreshed_token",
              refresh_token: "ghr_next_refresh",
              expires_in: 28_800,
              refresh_token_expires_in: 15_897_600,
            });
          }
          return jsonResponse({ error: "bad_refresh_token" }, 200);
        }
        return jsonResponse({
          access_token: "gho_initial_token",
          refresh_token: "ghr_valid_refresh",
          expires_in: 28_800,
          refresh_token_expires_in: 15_897_600,
        });
      }
      if (url === "https://api.github.com/user") {
        if (authHeader !== "Bearer gho_initial_token") {
          return jsonResponse({ message: "Bad credentials", status: "401" }, 401);
        }
        return jsonResponse({ login: "cosin2077" });
      }
      if (url.startsWith("https://api.github.com/gists")) {
        if (authHeader !== `Bearer ${gistTokenAccepted}`) {
          return jsonResponse(
            {
              message: "Bad credentials",
              documentation_url: "https://docs.github.com/rest",
              status: "401",
            },
            401,
          );
        }
        return jsonResponse([]);
      }
      return jsonResponse({ message: "Not Found" }, 404);
    });

    const service = new GitHubConfigSyncService({
      settings: {
        getSnapshot: async () => makeEmptySettings(),
        replaceSnapshot: async (next) => SettingsSnapshotSchema.parse(next),
      },
      database: db.database,
      storageArea: storage,
      fetch: fakeFetch,
      now: () => nowMs,
    });

    await service.startDeviceFlow();
    const polled = await service.pollDeviceFlow();
    expect(polled.status).toBe("connected");

    // Simulate access token being revoked/expired -> 401 triggers refresh_token exchange and succeeds!
    gistTokenAccepted = "gho_must_refresh";
    const refreshedStatus = await service.status();
    expect(refreshedStatus.syncError).toBeUndefined();
    expect(refreshedStatus.sync?.found).toBe(false);

    // Now simulate refresh token also invalidated -> status returns structured auth_expired error
    gistTokenAccepted = "gho_unrecoverable";
    nowMs += 30_000_000;
    const expiredStatus = await service.status();
    expect(expiredStatus.sync).toBeUndefined();
    expect(expiredStatus.syncErrorCode).toBe("auth_expired");
    expect(expiredStatus.syncError).toContain("授权已失效");
  });

  it("syncs DuoFlow Server connection credentials through GitHub E2EE while preserving existing local server in merge mode", async () => {
    let savedFiles: Record<string, string> = {};
    const fakeFetch: typeof fetch = vi.fn(async (input, init) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url === "https://api.github.com/user") {
        return jsonResponse({ login: "alice" });
      }
      if (url.startsWith("https://api.github.com/gists?per_page=") && method === "GET") {
        return jsonResponse(
          Object.keys(savedFiles).length === 0
            ? []
            : [
                {
                  id: "gist_srv_1",
                  public: false,
                  description: "DuoFlow encrypted config sync vault (do not edit manually)",
                  files: Object.fromEntries(
                    Object.entries(savedFiles).map(([name, content]) => [
                      name,
                      { filename: name, content, size: content.length },
                    ]),
                  ),
                },
              ],
        );
      }
      if (url === "https://api.github.com/gists" && method === "POST") {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          files: Record<string, { content: string } | null>;
        };
        savedFiles = {};
        for (const [name, entry] of Object.entries(body.files)) {
          if (entry && typeof entry.content === "string") savedFiles[name] = entry.content;
        }
        return jsonResponse(
          {
            id: "gist_srv_1",
            public: false,
            files: Object.fromEntries(
              Object.entries(savedFiles).map(([name, content]) => [
                name,
                { filename: name, content, size: content.length },
              ]),
            ),
          },
          201,
        );
      }
      if (url === "https://api.github.com/gists/gist_srv_1" && method === "GET") {
        return jsonResponse({
          id: "gist_srv_1",
          public: false,
          files: Object.fromEntries(
            Object.entries(savedFiles).map(([name, content]) => [
              name,
              { filename: name, content, size: content.length },
            ]),
          ),
        });
      }
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    });

    const settingsA = SettingsSnapshotSchema.parse({
      providers: { profiles: [] },
      services: {
        server: {
          url: "https://my-duoflow.example.test",
          authMode: "token",
          username: "",
          password: "",
          token: "srv-e2ee-secret-token-1234",
          defaultStorageProvider: "server",
        },
      },
    });
    const storageA = createMemoryStorage();
    const dbA = createFakeDatabase();
    const serviceA = new GitHubConfigSyncService({
      settings: {
        getSnapshot: async () => settingsA,
        replaceSnapshot: async (next) => SettingsSnapshotSchema.parse(next),
      },
      database: dbA.database,
      storageArea: storageA,
      fetch: fakeFetch,
      iterations: 100_000,
    });
    await serviceA.connectWithToken("ghp_server_sync_pat");
    await serviceA.push({ passphrase: "strong-passphrase-1234" });

    // Ciphertext on GitHub must never expose server token in plaintext
    expect(savedFiles[GITHUB_SYNC_GIST_FILENAME]).not.toContain("srv-e2ee-secret-token-1234");

    // Device B (fresh device, no server configured) pulls in merge mode -> adopts server config
    let settingsB = makeEmptySettings();
    const storageB = createMemoryStorage();
    const dbB = createFakeDatabase();
    const serviceB = new GitHubConfigSyncService({
      settings: {
        getSnapshot: async () => settingsB,
        replaceSnapshot: async (next) => {
          settingsB = SettingsSnapshotSchema.parse(next);
          return settingsB;
        },
      },
      database: dbB.database,
      storageArea: storageB,
      fetch: fakeFetch,
      iterations: 100_000,
    });
    await serviceB.connectWithToken("ghp_server_sync_pat");
    await serviceB.pull({ passphrase: "strong-passphrase-1234", mode: "merge" });
    expect(settingsB.services.server).toEqual({
      url: "https://my-duoflow.example.test",
      authMode: "token",
      username: "",
      password: "",
      token: "srv-e2ee-secret-token-1234",
      defaultStorageProvider: "server",
    });

    // Device C (already has its own local server) pulls in merge mode -> keeps local server; replace -> updates
    let settingsC = SettingsSnapshotSchema.parse({
      providers: { profiles: [] },
      services: {
        server: {
          url: "https://local-c.example.test",
          authMode: "token",
          username: "",
          password: "",
          token: "local-c-token",
        },
      },
    });
    const serviceC = new GitHubConfigSyncService({
      settings: {
        getSnapshot: async () => settingsC,
        replaceSnapshot: async (next) => {
          settingsC = SettingsSnapshotSchema.parse(next);
          return settingsC;
        },
      },
      database: createFakeDatabase().database,
      storageArea: createMemoryStorage(),
      fetch: fakeFetch,
      iterations: 100_000,
    });
    await serviceC.connectWithToken("ghp_server_sync_pat");
    await serviceC.pull({ passphrase: "strong-passphrase-1234", mode: "merge" });
    expect(settingsC.services.server.url).toBe("https://local-c.example.test");
    expect(settingsC.services.server.token).toBe("local-c-token");
    expect(settingsC.services.server.defaultStorageProvider).toBe("server");

    await serviceC.pull({ passphrase: "strong-passphrase-1234", mode: "replace" });
    expect(settingsC.services.server.url).toBe("https://my-duoflow.example.test");
    expect(settingsC.services.server.token).toBe("srv-e2ee-secret-token-1234");
  });
});
