import { describe, expect, it, vi } from "vitest";

import {
  DriveAuthService,
  type DrivePendingAuthRecord,
  type DrivePendingAuthStore,
  type DriveTokenStore,
} from "./auth";

function tokenStore(initial?: Awaited<ReturnType<DriveTokenStore["load"]>>) {
  let current = initial;
  const store: DriveTokenStore = {
    load: vi.fn(async () => current),
    save: vi.fn(async (value) => {
      current = value;
    }),
    clear: vi.fn(async () => {
      current = undefined;
    }),
  };
  return store;
}

function pendingStore(initial?: DrivePendingAuthRecord) {
  let current = initial;
  const store: DrivePendingAuthStore = {
    load: vi.fn(async () => current),
    save: vi.fn(async (value) => {
      current = value;
    }),
    clear: vi.fn(async () => {
      current = undefined;
    }),
  };
  return store;
}

describe("DriveAuthService", () => {
  it("discards a former manual handoff when a different client connects", async () => {
    const tokens = tokenStore(),
      pending = pendingStore(),
      request = vi.fn<typeof fetch>(
        async (_url, init) =>
          new Response(
            JSON.stringify({
              access_token: `fixture-${new URLSearchParams(String(init?.body)).get("client_id")}`,
              expires_in: 3600,
              scope: "https://www.googleapis.com/auth/drive.file",
              token_type: "Bearer",
            }),
          ),
      );
    const auth = new DriveAuthService(tokens, pending, {
      now: () => 1000,
      randomBytes: (length) => new Uint8Array(length).fill(7),
      redirectUrl: () => "https://extension-id.chromiumapp.org/google-drive",
      launch: async (authorization) => {
        const url = new URL(authorization);
        return `https://extension-id.chromiumapp.org/google-drive?state=${url.searchParams.get("state")}&code=fixture-B`;
      },
      open: async () => {},
      request,
    });
    await auth.startManual("A");
    await auth.connect("B");
    await expect(auth.completeManual("old-A-code")).rejects.toMatchObject({
      code: "INVALID_CONFIGURATION",
    });
    expect((await tokens.load())?.clientId).toBe("B");
    expect(request).toHaveBeenCalledOnce();
  });
  it("does not consume a stale manual handoff while disconnect storage clearing is pending", async () => {
    const store = tokenStore({
        clientId: "client",
        accessToken: "initial-fixture",
        expiresAt: 10000,
        scope: "https://www.googleapis.com/auth/drive.file",
      }),
      pending = pendingStore({
        clientId: "client",
        createdAt: 1000,
        redirectUrl: "https://extension-id.chromiumapp.org/google-drive",
        state: "fixture-state",
        verifier: "fixture-verifier",
      });
    const clearGate = Promise.withResolvers<void>(),
      originalClear = store.clear;
    const originalPendingClear = pending.clear;
    store.clear = vi.fn(async () => {
      await clearGate.promise;
      await originalClear();
    });
    pending.clear = vi.fn(async () => {
      await clearGate.promise;
      await originalPendingClear();
    });
    const request = vi.fn<typeof fetch>();
    const auth = new DriveAuthService(store, pending, {
      now: () => 1000,
      randomBytes: (length) => new Uint8Array(length),
      redirectUrl: () => "https://extension-id.chromiumapp.org/google-drive",
      launch: vi.fn(),
      open: vi.fn(),
      request,
    });
    const disconnecting = auth.disconnect(),
      completion = auth.completeManual("fixture-code"),
      access = auth.accessToken("client");
    clearGate.resolve();
    await disconnecting;
    await expect(completion).rejects.toMatchObject({ code: "INVALID_CONFIGURATION" });
    await expect(access).rejects.toMatchObject({ code: "INVALID_CONFIGURATION" });
    expect(request).not.toHaveBeenCalled();
    expect(await store.load()).toBeUndefined();
  });
  it("does not resurrect a connection when an older refresh resolves after disconnect", async () => {
    const store = tokenStore({
      clientId: "client",
      accessToken: "expired-fixture",
      refreshToken: "refresh-fixture",
      expiresAt: 0,
      scope: "https://www.googleapis.com/auth/drive.file",
    });
    const deferred = Promise.withResolvers<Response>(),
      request = vi.fn<typeof fetch>(() => deferred.promise);
    const auth = new DriveAuthService(store, pendingStore(), {
      now: () => 1000,
      randomBytes: (length) => new Uint8Array(length),
      redirectUrl: () => "https://extension-id.chromiumapp.org/google-drive",
      launch: vi.fn(),
      open: vi.fn(),
      request,
    });
    const refreshing = auth.accessToken("client");
    await vi.waitFor(() => expect(request).toHaveBeenCalledOnce());
    await auth.disconnect();
    deferred.resolve(
      new Response(
        JSON.stringify({
          access_token: "late-fixture",
          expires_in: 3600,
          scope: "https://www.googleapis.com/auth/drive.file",
          token_type: "Bearer",
        }),
      ),
    );
    await expect(refreshing).rejects.toMatchObject({ code: "ABORTED" });
    expect(await store.load()).toBeUndefined();
    expect(store.save).not.toHaveBeenCalled();
  });
  it("uses PKCE, validates OAuth state, and stores the token response", async () => {
    const store = tokenStore();
    let authorizationUrl = "";
    const request = vi.fn<typeof fetch>(
      async () =>
        new Response(
          JSON.stringify({
            access_token: "access-1",
            refresh_token: "refresh-1",
            expires_in: 3600,
            scope: "https://www.googleapis.com/auth/drive.file",
            token_type: "Bearer",
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
    );
    const auth = new DriveAuthService(store, pendingStore(), {
      now: () => 1_000,
      randomBytes: (length) => new Uint8Array(length).fill(7),
      redirectUrl: () => "https://extension-id.chromiumapp.org/google-drive",
      launch: async (url) => {
        authorizationUrl = url;
        const state = new URL(url).searchParams.get("state");
        return `https://extension-id.chromiumapp.org/google-drive?code=code-1&state=${state}`;
      },
      open: vi.fn(),
      request,
    });

    await expect(auth.connect("client-id.apps.googleusercontent.com")).resolves.toMatchObject({
      accessToken: "access-1",
      refreshToken: "refresh-1",
      expiresAt: 3_601_000,
    });

    const parsedAuthorization = new URL(authorizationUrl);
    expect(parsedAuthorization.searchParams.get("code_challenge_method")).toBe("S256");
    expect(parsedAuthorization.searchParams.get("code_challenge")).toBeTruthy();
    expect(parsedAuthorization.searchParams.get("state")).toBeTruthy();
    const tokenBody = String(vi.mocked(request).mock.calls[0]?.[1]?.body);
    expect(tokenBody).toContain("grant_type=authorization_code");
    expect(tokenBody).toContain("code_verifier=");
    expect(store.save).toHaveBeenCalledOnce();
  });

  it("rejects an OAuth callback with a mismatched state before token exchange", async () => {
    const request = vi.fn();
    const auth = new DriveAuthService(tokenStore(), pendingStore(), {
      now: () => 1_000,
      randomBytes: (length) => new Uint8Array(length).fill(9),
      redirectUrl: () => "https://extension-id.chromiumapp.org/google-drive",
      launch: async () =>
        "https://extension-id.chromiumapp.org/google-drive?code=code-1&state=attacker-state",
      open: vi.fn(),
      request,
    });

    await expect(auth.connect("client-id.apps.googleusercontent.com")).rejects.toMatchObject({
      code: "PERMISSION_DENIED",
    });
    expect(request).not.toHaveBeenCalled();
  });

  it("refreshes an expiring access token and preserves the refresh token", async () => {
    const store = tokenStore({
      clientId: "client-id.apps.googleusercontent.com",
      accessToken: "expired",
      refreshToken: "refresh-1",
      expiresAt: 1_500,
      scope: "https://www.googleapis.com/auth/drive.file",
    });
    const request = vi.fn<typeof fetch>(
      async () =>
        new Response(
          JSON.stringify({
            access_token: "fresh",
            expires_in: 3600,
            scope: "https://www.googleapis.com/auth/drive.file",
            token_type: "Bearer",
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
    );
    const auth = new DriveAuthService(store, pendingStore(), {
      now: () => 1_000,
      randomBytes: (length) => crypto.getRandomValues(new Uint8Array(length)),
      redirectUrl: () => "https://extension-id.chromiumapp.org/google-drive",
      launch: vi.fn(),
      open: vi.fn(),
      request,
    });

    await expect(auth.accessToken("client-id.apps.googleusercontent.com")).resolves.toBe("fresh");
    expect(store.save).toHaveBeenCalledWith(
      expect.objectContaining({ accessToken: "fresh", refreshToken: "refresh-1" }),
    );
  });

  it("force-refreshes a rejected access token even when it has not expired", async () => {
    const store = tokenStore({
      clientId: "client",
      accessToken: "stale",
      refreshToken: "refresh-1",
      expiresAt: 10_000,
      scope: "https://www.googleapis.com/auth/drive.file",
    });
    const request = vi.fn<typeof fetch>(
      async () =>
        new Response(
          JSON.stringify({
            access_token: "fresh",
            expires_in: 3600,
            scope: "https://www.googleapis.com/auth/drive.file",
            token_type: "Bearer",
          }),
        ),
    );
    const auth = new DriveAuthService(store, pendingStore(), {
      now: () => 1_000,
      randomBytes: (length) => new Uint8Array(length),
      redirectUrl: () => "https://extension-id.chromiumapp.org/google-drive",
      launch: vi.fn(),
      open: vi.fn(),
      request,
    });

    await expect(auth.refreshAccessToken("client", "stale")).resolves.toBe("fresh");
    expect(new URLSearchParams(String(request.mock.calls[0]?.[1]?.body)).get("grant_type")).toBe(
      "refresh_token",
    );
    expect(await store.load()).toMatchObject({ accessToken: "fresh", refreshToken: "refresh-1" });
  });

  it("uses a token another request already refreshed instead of refreshing it again", async () => {
    const store = tokenStore({
      clientId: "client",
      accessToken: "fresh",
      refreshToken: "refresh-1",
      expiresAt: 10_000,
      scope: "https://www.googleapis.com/auth/drive.file",
    });
    const request = vi.fn<typeof fetch>();
    const auth = new DriveAuthService(store, pendingStore(), {
      now: () => 1_000,
      randomBytes: (length) => new Uint8Array(length),
      redirectUrl: () => "https://extension-id.chromiumapp.org/google-drive",
      launch: vi.fn(),
      open: vi.fn(),
      request,
    });

    await expect(auth.refreshAccessToken("client", "stale")).resolves.toBe("fresh");
    expect(request).not.toHaveBeenCalled();
  });

  it("shares one refresh across concurrent callers instead of racing token exchanges", async () => {
    const store = tokenStore({
      clientId: "client",
      accessToken: "expired",
      refreshToken: "refresh-1",
      expiresAt: 0,
      scope: "https://www.googleapis.com/auth/drive.file",
    });
    const request = vi.fn<typeof fetch>(
      async () =>
        new Response(
          JSON.stringify({
            access_token: "fresh",
            refresh_token: "refresh-2",
            expires_in: 3600,
            scope: "https://www.googleapis.com/auth/drive.file",
            token_type: "Bearer",
          }),
        ),
    );
    const auth = new DriveAuthService(store, pendingStore(), {
      now: () => 1_000,
      randomBytes: (length) => new Uint8Array(length),
      redirectUrl: () => "https://extension-id.chromiumapp.org/google-drive",
      launch: vi.fn(),
      open: vi.fn(),
      request,
    });

    await expect(
      Promise.all([auth.accessToken("client"), auth.accessToken("client")]),
    ).resolves.toEqual(["fresh", "fresh"]);
    expect(request).toHaveBeenCalledOnce();
    expect(await store.load()).toMatchObject({
      accessToken: "fresh",
      refreshToken: "refresh-2",
    });
  });

  it("revokes the grant remotely on disconnect without blocking local cleanup", async () => {
    const store = tokenStore({
      clientId: "client",
      accessToken: "access-1",
      refreshToken: "refresh-1",
      expiresAt: 10_000,
      scope: "https://www.googleapis.com/auth/drive.file",
    });
    const revoke = vi.fn(async (token: string) => token === "refresh-1");
    const auth = new DriveAuthService(store, pendingStore(), {
      now: () => 1_000,
      randomBytes: (length) => new Uint8Array(length),
      redirectUrl: () => "https://extension-id.chromiumapp.org/google-drive",
      launch: vi.fn(),
      open: vi.fn(),
      request: vi.fn<typeof fetch>(),
      revoke,
    });

    await expect(auth.disconnect()).resolves.toEqual({ remoteRevoked: true });
    expect(revoke).toHaveBeenCalledWith("refresh-1");
    expect(await store.load()).toBeUndefined();
  });

  it("reports local-only disconnect when the remote revoke fails", async () => {
    const store = tokenStore({
      clientId: "client",
      accessToken: "access-1",
      refreshToken: "refresh-1",
      expiresAt: 10_000,
      scope: "https://www.googleapis.com/auth/drive.file",
    });
    const auth = new DriveAuthService(store, pendingStore(), {
      now: () => 1_000,
      randomBytes: (length) => new Uint8Array(length),
      redirectUrl: () => "https://extension-id.chromiumapp.org/google-drive",
      launch: vi.fn(),
      open: vi.fn(),
      request: vi.fn<typeof fetch>(),
      revoke: async () => {
        throw new Error("offline");
      },
    });

    await expect(auth.disconnect()).resolves.toEqual({ remoteRevoked: false });
    expect(await store.load()).toBeUndefined();
  });

  it("persists a PKCE manual authorization and completes it from a pasted code", async () => {
    const tokens = tokenStore();
    const pending = pendingStore();
    let authorizationUrl = "";
    const request = vi.fn<typeof fetch>(async () =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            access_token: "manual-access",
            refresh_token: "manual-refresh",
            expires_in: 3600,
            scope: "https://www.googleapis.com/auth/drive.file",
            token_type: "Bearer",
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      ),
    );
    const auth = new DriveAuthService(tokens, pending, {
      now: () => 1_000,
      randomBytes: (length) => new Uint8Array(length).fill(11),
      redirectUrl: () => "https://extension-id.chromiumapp.org/google-drive",
      launch: vi.fn(),
      open: async (url) => {
        authorizationUrl = url;
      },
      request,
    });

    await auth.startManual("client-id.apps.googleusercontent.com");
    const authorization = new URL(authorizationUrl);
    expect(authorization.searchParams.get("code_challenge_method")).toBe("S256");
    expect(authorization.searchParams.get("state")).toBeTruthy();
    expect(pending.save).toHaveBeenCalledOnce();

    await expect(auth.completeManual(" pasted-code ")).resolves.toMatchObject({
      accessToken: "manual-access",
      refreshToken: "manual-refresh",
    });
    const tokenBody = String(vi.mocked(request).mock.calls[0]?.[1]?.body);
    expect(tokenBody).toContain("code=pasted-code");
    expect(tokenBody).toContain("code_verifier=");
    expect(tokens.save).toHaveBeenCalledOnce();
    expect(await pending.load()).toBeUndefined();
  });

  it("expires and clears a stale manual authorization before token exchange", async () => {
    const pending = pendingStore({
      clientId: "client-id.apps.googleusercontent.com",
      createdAt: 1_000,
      redirectUrl: "https://extension-id.chromiumapp.org/google-drive",
      state: "expected-state",
      verifier: "pkce-verifier",
    });
    const request = vi.fn();
    const auth = new DriveAuthService(tokenStore(), pending, {
      now: () => 601_001,
      randomBytes: (length) => new Uint8Array(length),
      redirectUrl: () => "https://extension-id.chromiumapp.org/google-drive",
      launch: vi.fn(),
      open: vi.fn(),
      request,
    });

    await expect(auth.completeManual("oauth-code")).rejects.toMatchObject({
      code: "PERMISSION_DENIED",
    });
    expect(request).not.toHaveBeenCalled();
    expect(await pending.load()).toBeUndefined();
  });

  it("restores a pending manual authorization after service recreation", async () => {
    const tokens = tokenStore();
    const pending = pendingStore();
    let authorizationUrl = "";
    const request = vi.fn<typeof fetch>(async () =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            access_token: "recovered-access",
            expires_in: 3600,
            scope: "https://www.googleapis.com/auth/drive.file",
            token_type: "Bearer",
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      ),
    );
    const adapters = {
      now: () => 1_000,
      randomBytes: (length: number) => new Uint8Array(length).fill(13),
      redirectUrl: () => "https://extension-id.chromiumapp.org/google-drive",
      launch: vi.fn(),
      open: async (url: string) => {
        authorizationUrl = url;
      },
      request,
    };
    await new DriveAuthService(tokens, pending, adapters).startManual(
      "client-id.apps.googleusercontent.com",
    );
    const state = new URL(authorizationUrl).searchParams.get("state");
    const restarted = new DriveAuthService(tokens, pending, adapters);

    await expect(
      restarted.completeManual(
        `https://extension-id.chromiumapp.org/google-drive?code=recovered-code&state=${state}`,
      ),
    ).resolves.toMatchObject({ accessToken: "recovered-access" });
    expect(String(vi.mocked(request).mock.calls[0]?.[1]?.body)).toContain("code=recovered-code");
    expect(await pending.load()).toBeUndefined();
  });

  it("rejects a pasted callback URL with a mismatched state before token exchange", async () => {
    const pending = pendingStore({
      clientId: "client-id.apps.googleusercontent.com",
      createdAt: 1_000,
      redirectUrl: "https://extension-id.chromiumapp.org/google-drive",
      state: "expected-state",
      verifier: "pkce-verifier",
    });
    const request = vi.fn();
    const auth = new DriveAuthService(tokenStore(), pending, {
      now: () => 2_000,
      randomBytes: (length) => new Uint8Array(length),
      redirectUrl: () => "https://extension-id.chromiumapp.org/google-drive",
      launch: vi.fn(),
      open: vi.fn(),
      request,
    });

    await expect(
      auth.completeManual(
        "https://extension-id.chromiumapp.org/google-drive?code=oauth-code&state=attacker-state",
      ),
    ).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
    expect(request).not.toHaveBeenCalled();
  });
});
