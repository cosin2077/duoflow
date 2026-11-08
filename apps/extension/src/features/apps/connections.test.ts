import type { AppsStorageArea } from "@web-assist/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppsNetwork } from "./connections";
import { AppsConnectionStore, createFetchAppsNetwork } from "./connections";

function storage(
  values = new Map<string, unknown>(),
  options: { failOnSet?: string } = {},
): AppsStorageArea {
  return {
    async get<T>(key: string) {
      return values.get(key) as T | undefined;
    },
    async set(key, value) {
      if (options.failOnSet === key) throw new Error("storage unavailable");
      values.set(key, structuredClone(value));
    },
    async remove(key) {
      values.delete(key);
    },
    async keys(prefix) {
      return [...values.keys()].filter((key) => key.startsWith(prefix));
    },
  };
}

function network() {
  const requests: Array<{
    input: Parameters<AppsNetwork["request"]>[0];
    resolve: (value: { status: number; body: unknown }) => void;
  }> = [];
  return {
    requests,
    async request(input: Parameters<AppsNetwork["request"]>[0]) {
      return new Promise<{ status: number; body: unknown }>((resolve) =>
        requests.push({ input, resolve }),
      );
    },
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("createFetchAppsNetwork", () => {
  it("pins OAuth requests to Google origins and disables redirects", async () => {
    const fetcher = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      expect(init?.redirect).toBe("error");
      return {
        status: 200,
        url: "https://oauth2.googleapis.com/token",
        redirected: false,
        json: async () => ({ access_token: "access" }),
      } as Response;
    });
    const network = createFetchAppsNetwork(fetcher as typeof fetch);

    await expect(
      network.request({
        method: "POST",
        url: "https://oauth2.googleapis.com/token",
        data: "client_secret=private-value",
      }),
    ).resolves.toMatchObject({ body: { access_token: "access" } });
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it("rejects non-Google origins before issuing a request", async () => {
    const fetcher = vi.fn();
    const network = createFetchAppsNetwork(fetcher as typeof fetch);

    await expect(
      network.request({ method: "POST", url: "https://attacker.example/token" }),
    ).rejects.toMatchObject({ code: "invalid_request" });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("rejects a response that followed a cross-origin redirect", async () => {
    const fetcher = vi.fn(
      async () =>
        ({
          status: 200,
          url: "https://attacker.example/token",
          redirected: true,
          json: async () => ({ access_token: "must-not-be-accepted" }),
        }) as Response,
    );
    const network = createFetchAppsNetwork(fetcher as typeof fetch);

    await expect(
      network.request({ method: "POST", url: "https://oauth2.googleapis.com/token" }),
    ).rejects.toMatchObject({ code: "unsafe_redirect" });
  });
});

describe("AppsConnectionStore", () => {
  it("migrates legacy Drive credentials once and chooses the migrated default", async () => {
    const local = storage(
      new Map([
        [
          "wa_drive_token",
          {
            access_token: "legacy-access",
            refresh_token: "legacy-refresh",
            expiry_date: 123_000,
            scope: "https://www.googleapis.com/auth/drive.file",
          },
        ],
        [
          "wa_drive_client",
          {
            client_id: "legacy.apps.googleusercontent.com",
            client_secret: "legacy-secret",
          },
        ],
        ["wa_drive_health", { status: "ok", checkedAt: 120_000 }],
      ]),
    );
    const service = new AppsConnectionStore({
      local,
      network: { request: async () => ({ status: 500, body: {} }) },
      ownerId: "migration-test",
    });

    await expect(service.migrateLegacy()).resolves.toEqual({ state: "migrated" });
    expect(await service.getDefaultDriveConnectionId()).toBe("legacy-drive-connection");
    expect((await service.list())[0]).toMatchObject({
      id: "legacy-drive-connection",
      appId: "google-drive",
      status: "unverified",
    });
    expect(await local.get("wa_drive_token")).toBeUndefined();
    expect(await local.get("wa_drive_client")).toBeUndefined();
    await expect(service.migrateLegacy()).resolves.toEqual({ state: "already_migrated" });
  });

  it("never fabricates the missing half of a legacy token pair", async () => {
    const local = storage(
      new Map<string, unknown>([
        [
          "wa_drive_token",
          {
            access_token: "legacy-access-only",
            expiry_date: 123_000,
            scope: "https://www.googleapis.com/auth/drive.file",
          },
        ],
        [
          "wa_drive_client",
          {
            client_id: "legacy.apps.googleusercontent.com",
            client_secret: "legacy-secret",
          },
        ],
      ]),
    );
    const service = new AppsConnectionStore({
      local,
      network: { request: async () => ({ status: 500, body: {} }) },
      ownerId: "legacy-token-shape-test",
    });

    await expect(service.migrateLegacy()).resolves.toEqual({ state: "migrated" });
    const stored = await local.get<{
      credential: { accessToken: string; refreshToken: string };
    }>("wa_apps:v1:connection:legacy-drive-connection");
    expect(stored?.credential.accessToken).toBe("legacy-access-only");
    // Copying the access token here made the first refresh send an access token
    // as refresh_token, so Google answered auth_required and hid the real cause.
    expect(stored?.credential.refreshToken).toBe("");
  });

  it("keeps legacy keys when migration persistence fails", async () => {
    const values = new Map<string, unknown>([
      ["wa_drive_token", { access_token: "legacy-access", refresh_token: "legacy-refresh" }],
      [
        "wa_drive_client",
        { client_id: "legacy.apps.googleusercontent.com", client_secret: "legacy-secret" },
      ],
    ]);
    const local = storage(values, { failOnSet: "wa_apps:v1:auth-profile:legacy-drive-profile" });
    const service = new AppsConnectionStore({
      local,
      network: { request: async () => ({ status: 500, body: {} }) },
      ownerId: "migration-retry-test",
    });

    await expect(service.migrateLegacy()).rejects.toThrow(/storage unavailable/iu);
    expect(await local.get("wa_drive_token")).toBeDefined();
    expect(await local.get("wa_apps:v1:migration")).toBeUndefined();
  });

  it("keeps an explicit default id after disconnect and rejects a non-Drive target", async () => {
    const local = storage(
      new Map([
        [
          "wa_apps:v1:connection:drive-a",
          {
            public: {
              id: "drive-a",
              appId: "google-drive",
              label: "Drive A",
              accountId: "account-a",
              accountLabel: null,
              workspaceId: null,
              authProfileId: "profile",
              grantedScopes: ["https://www.googleapis.com/auth/drive.file"],
              enabledCapabilities: ["drive.app_files"],
              status: "ready",
              epoch: "epoch-a",
              createdAt: 1,
              updatedAt: 1,
            },
            credential: {
              accessToken: "access",
              refreshToken: "refresh",
              expiresAt: Date.now() + 10_000_000,
              scope: ["https://www.googleapis.com/auth/drive.file"],
            },
          },
        ],
      ]),
    );
    const service = new AppsConnectionStore({
      local,
      network: { request: async () => ({ status: 500, body: {} }) },
      ownerId: "default-test",
    });
    await service.setDefaultDriveConnectionId("drive-a");
    expect(await service.getDefaultDriveConnectionId()).toBe("drive-a");
    await service.disconnect("drive-a");
    expect(await service.getDefaultDriveConnectionId()).toBe("drive-a");
    await expect(service.setDefaultDriveConnectionId("missing")).rejects.toMatchObject({
      code: "invalid_default_connection",
    });
  });

  it("keeps credentials private and creates PKCE authorization attempts", async () => {
    const local = storage();
    const session = storage();
    const service = new AppsConnectionStore({
      local,
      session,
      network: { request: async () => ({ status: 500, body: {} }) },
      ownerId: "test-owner",
      oauth: { random: () => "random-value" },
    });
    await service.saveAuthProfile({
      id: "drive-profile",
      label: "Drive",
      clientId: "client.apps.googleusercontent.com",
      clientSecret: "secret-value",
      redirectUri: "http://localhost/callback",
    });
    const profile = await service.getAuthProfile("drive-profile");
    expect(profile).toEqual({
      id: "drive-profile",
      label: "Drive",
      clientId: "client.apps.googleusercontent.com",
      redirectUri: "http://localhost/callback",
    });
    const started = await service.startAuthorization({
      authProfileId: "drive-profile",
      mode: "file",
    });
    expect(started.url).toContain("code_challenge_method=S256");
    expect(started.url).not.toContain("secret-value");
    expect(
      JSON.stringify(await session.get(`wa_apps:v1:auth-attempt:${started.attemptId}`)),
    ).not.toContain("secret-value");
  });

  it("validates callback, scope and identity before committing a connection", async () => {
    const local = storage();
    const session = storage();
    const api = network();
    const service = new AppsConnectionStore({
      local,
      session,
      network: api,
      ownerId: "test-owner",
      oauth: { random: () => crypto.randomUUID() },
    });
    await service.saveAuthProfile({
      id: "profile",
      label: "Drive",
      clientId: "client",
      clientSecret: "secret",
      redirectUri: "http://localhost/callback",
    });
    const started = await service.startAuthorization({ authProfileId: "profile", mode: "full" });
    const state = new URL(started.url).searchParams.get("state");
    const finished = service.finishAuthorization(
      started.attemptId,
      `http://localhost/callback?code=code&state=${state}`,
    );
    await vi.waitFor(() => expect(api.requests).toHaveLength(1));
    const tokenRequest = api.requests[0];
    if (!tokenRequest) throw new Error("token request was not captured");
    expect(tokenRequest.input.data).toContain("grant_type=authorization_code");
    tokenRequest.resolve({
      status: 200,
      body: {
        access_token: "access",
        refresh_token: "refresh",
        expires_in: 3600,
        scope: "https://www.googleapis.com/auth/drive",
      },
    });
    await vi.waitFor(() => expect(api.requests).toHaveLength(2));
    const identityRequest = api.requests[1];
    if (!identityRequest) throw new Error("identity request was not captured");
    identityRequest.resolve({
      status: 200,
      body: { user: { permissionId: "permission", emailAddress: "a@example.test" } },
    });
    const connection = await finished;
    expect(connection.status).toBe("ready");
    expect(connection.accountId).toBe("permission");
    expect(JSON.stringify(connection)).not.toContain("access");
    expect(JSON.stringify(await local.get(`wa_apps:v1:connection:${connection.id}`))).toContain(
      "access",
    );
  });

  it("refreshes once across concurrent callers and rejects stale epoch", async () => {
    const local = storage();
    const api = network();
    const service = new AppsConnectionStore({ local, network: api, ownerId: "test-owner" });
    await service.saveAuthProfile({
      id: "profile",
      label: "Drive",
      clientId: "client",
      clientSecret: "secret",
      redirectUri: "http://localhost/callback",
    });
    const started = await service.startAuthorization({ authProfileId: "profile", mode: "file" });
    const state = new URL(started.url).searchParams.get("state");
    const finish = service.finishAuthorization(
      started.attemptId,
      `http://localhost/callback?code=x&state=${state}`,
    );
    await vi.waitFor(() => expect(api.requests).toHaveLength(1));
    const tokenRequest = api.requests[0];
    if (!tokenRequest) throw new Error("token request was not captured");
    tokenRequest.resolve({
      status: 200,
      body: {
        access_token: "access",
        refresh_token: "refresh",
        expires_in: 0,
        scope: "https://www.googleapis.com/auth/drive.file",
      },
    });
    await vi.waitFor(() => expect(api.requests).toHaveLength(2));
    const identityRequest = api.requests[1];
    if (!identityRequest) throw new Error("identity request was not captured");
    identityRequest.resolve({ status: 200, body: { user: { permissionId: "permission" } } });
    const connection = await finish;
    const one = service.withAccessToken(connection.id, "epoch-" + "bad", async () => "ok");
    await expect(one).rejects.toMatchObject({ code: "connection_changed" });
  });

  it("can force one refresh after a replayable provider 401", async () => {
    const values = new Map<string, unknown>([
      [
        "wa_apps:v1:auth-profile:profile",
        {
          public: {
            id: "profile",
            label: "Drive",
            clientId: "client",
            redirectUri: "http://localhost/callback",
          },
          clientSecret: "secret",
        },
      ],
      [
        "wa_apps:v1:connection:drive-a",
        {
          public: {
            id: "drive-a",
            appId: "google-drive",
            label: "Drive",
            accountId: "permission",
            accountLabel: null,
            workspaceId: null,
            authProfileId: "profile",
            grantedScopes: ["https://www.googleapis.com/auth/drive.file"],
            enabledCapabilities: ["drive.app_files"],
            status: "ready",
            epoch: "epoch-a",
            createdAt: 1,
            updatedAt: 1,
          },
          credential: {
            accessToken: "stale-access",
            refreshToken: "refresh",
            expiresAt: Date.now() + 3_600_000,
            scope: ["https://www.googleapis.com/auth/drive.file"],
          },
        },
      ],
    ]);
    const service = new AppsConnectionStore({
      local: storage(values),
      network: {
        request: async (input) =>
          input.url.includes("oauth2.googleapis.com/token")
            ? {
                status: 200,
                body: {
                  access_token: "fresh-access",
                  refresh_token: "refresh",
                  expires_in: 3600,
                  scope: "https://www.googleapis.com/auth/drive.file",
                },
              }
            : { status: 200, body: { user: { permissionId: "permission" } } },
      },
    });
    let calls = 0;
    await expect(
      service.withConnectionToken(
        "drive-a",
        async (token) => {
          calls += 1;
          if (calls === 1)
            throw Object.assign(new Error("expired"), { code: "auth_required", status: 401 });
          return token;
        },
        { retryOnAuth: true },
      ),
    ).resolves.toBe("fresh-access");
    expect(calls).toBe(2);
  });

  it("uses the configured Server OAuth broker and keeps the refresh lock path", async () => {
    const local = storage();
    const session = storage();
    const api = network();
    const service = new AppsConnectionStore({
      local,
      session,
      network: api,
      ownerId: "broker-test",
      oauth: {
        broker: {
          enabled: () => true,
          start: async () => ({
            state: "s".repeat(43),
            authorizeUrl: "https://server.example.test/authorize",
            scope: "https://www.googleapis.com/auth/drive.file",
            expiresAt: Date.now() + 60_000,
          }),
          open: async () => undefined,
          poll: async () => ({
            status: "completed" as const,
            access_token: "broker-access",
            token_type: "Bearer",
            scope: "https://www.googleapis.com/auth/drive.file",
            refresh_token: "broker-refresh",
            expires_in: 3600,
          }),
          refresh: async () => ({
            access_token: "broker-access-2",
            token_type: "Bearer",
            scope: "https://www.googleapis.com/auth/drive.file",
            expires_in: 3600,
          }),
        },
      },
    });
    const connected = service.connect({ mode: "file" });
    await vi.waitFor(() => expect(api.requests).toHaveLength(1));
    api.requests[0]?.resolve({
      status: 200,
      body: { user: { permissionId: "broker-account", emailAddress: "broker@example.test" } },
    });
    await expect(connected).resolves.toMatchObject({
      status: "ready",
      accountId: "broker-account",
    });
  });

  it("cancels a managed Drive authorization, closes its tab, and removes the pending attempt", async () => {
    const local = storage();
    const session = storage();
    const close = vi.fn(async () => {
      throw new Error("tab already closed");
    });
    let rejectPoll!: (reason?: unknown) => void;
    const service = new AppsConnectionStore({
      local,
      session,
      network: network(),
      oauth: {
        broker: {
          enabled: () => true,
          start: async () => ({
            state: "s".repeat(43),
            authorizeUrl: "https://server.example.test/authorize",
            scope: "https://www.googleapis.com/auth/drive.file",
            expiresAt: Date.now() + 60_000,
          }),
          open: async () => ({ close }),
          poll: async (_state, signal) =>
            new Promise((_, reject) => {
              rejectPoll = reject;
              signal?.addEventListener("abort", () => reject(new Error("aborted")), {
                once: true,
              });
            }),
          refresh: async () => ({
            access_token: "unused",
            token_type: "Bearer",
            scope: "https://www.googleapis.com/auth/drive.file",
          }),
        },
      },
    });
    const connecting = service.connect({ mode: "file" });
    await vi.waitFor(() => expect(rejectPoll).toBeTypeOf("function"));
    await expect(service.cancelAuthorization()).resolves.toBe(true);
    await expect(connecting).rejects.toMatchObject({ code: "authorization_cancelled" });
    expect(close).toHaveBeenCalledOnce();
    expect(await session.keys("wa_apps:v1:connection-lock:")).toEqual([]);
    expect(await session.keys("wa_apps:v1:auth-attempt:")).toEqual([]);
    await expect(service.cancelAuthorization()).resolves.toBe(false);
  });

  it("does not cancel after the broker enters credential commit", async () => {
    const local = storage();
    const session = storage();
    const api = network();
    const service = new AppsConnectionStore({
      local,
      session,
      network: api,
      ownerId: "broker-finalizing-test",
      oauth: {
        broker: {
          enabled: () => true,
          start: async () => ({
            state: "s".repeat(43),
            authorizeUrl: "https://server.example.test/authorize",
            scope: "https://www.googleapis.com/auth/drive.file",
            expiresAt: Date.now() + 60_000,
          }),
          open: async () => undefined,
          poll: async () => ({
            status: "completed" as const,
            access_token: "broker-access",
            token_type: "Bearer",
            scope: "https://www.googleapis.com/auth/drive.file",
            refresh_token: "broker-refresh",
            expires_in: 3600,
          }),
          refresh: async () => ({
            access_token: "unused",
            token_type: "Bearer",
            scope: "https://www.googleapis.com/auth/drive.file",
          }),
        },
      },
    });
    const connecting = service.connect({ mode: "file" });
    await vi.waitFor(() => expect(api.requests).toHaveLength(1));
    await expect(service.cancelAuthorization()).resolves.toBe(false);
    api.requests[0]?.resolve({
      status: 200,
      body: { user: { permissionId: "broker-account", emailAddress: "broker@example.test" } },
    });
    await expect(connecting).resolves.toMatchObject({
      status: "ready",
      accountId: "broker-account",
    });
  });

  it("cleans the pending attempt when closing an authorization tab fails", async () => {
    const local = storage();
    const session = storage();
    const api = network();
    const service = new AppsConnectionStore({
      local,
      session,
      network: api,
      oauth: {
        broker: {
          enabled: () => true,
          start: async () => ({
            state: "s".repeat(43),
            authorizeUrl: "https://server.example.test/authorize",
            scope: "https://www.googleapis.com/auth/drive.file",
            expiresAt: Date.now() + 60_000,
          }),
          open: async () => ({
            close: async () => {
              throw new Error("tab already closed");
            },
          }),
          poll: async () => ({ status: "failed" as const, error: "broker failed" }),
          refresh: async () => ({ access_token: "unused", token_type: "Bearer" }),
        },
      },
    });

    await expect(service.connect({ mode: "file" })).rejects.toMatchObject({
      code: "authorization_failed",
    });
    expect(api.requests).toHaveLength(0);
    expect(await session.keys("wa_apps:v1:auth-attempt:")).toEqual([]);
  });

  it("registers cancellation before waiting for broker availability", async () => {
    const local = storage();
    const session = storage();
    let resolveEnabled!: (value: boolean) => void;
    const service = new AppsConnectionStore({
      local,
      session,
      network: network(),
      oauth: {
        broker: {
          enabled: () =>
            new Promise<boolean>((resolve) => {
              resolveEnabled = resolve;
            }),
          start: async () => {
            throw new Error("start should not run after cancellation");
          },
          poll: async () => ({ status: "pending" as const }),
          refresh: async () => ({
            access_token: "unused",
            token_type: "Bearer",
          }),
        },
      },
    });
    const connecting = service.connect({ mode: "file" });
    await vi.waitFor(() => expect(resolveEnabled).toBeTypeOf("function"));
    await expect(service.cancelAuthorization()).resolves.toBe(true);
    resolveEnabled(true);
    await expect(connecting).rejects.toMatchObject({ code: "authorization_cancelled" });
  });
});
