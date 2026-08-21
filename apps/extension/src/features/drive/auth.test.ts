import { describe, expect, it, vi } from "vitest";

import { DriveAuthService, type DriveTokenStore } from "./auth";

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

describe("DriveAuthService", () => {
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
    const auth = new DriveAuthService(store, {
      now: () => 1_000,
      randomBytes: (length) => new Uint8Array(length).fill(7),
      redirectUrl: () => "https://extension-id.chromiumapp.org/google-drive",
      launch: async (url) => {
        authorizationUrl = url;
        const state = new URL(url).searchParams.get("state");
        return `https://extension-id.chromiumapp.org/google-drive?code=code-1&state=${state}`;
      },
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
    const auth = new DriveAuthService(tokenStore(), {
      now: () => 1_000,
      randomBytes: (length) => new Uint8Array(length).fill(9),
      redirectUrl: () => "https://extension-id.chromiumapp.org/google-drive",
      launch: async () =>
        "https://extension-id.chromiumapp.org/google-drive?code=code-1&state=attacker-state",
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
    const auth = new DriveAuthService(store, {
      now: () => 1_000,
      randomBytes: (length) => crypto.getRandomValues(new Uint8Array(length)),
      redirectUrl: () => "https://extension-id.chromiumapp.org/google-drive",
      launch: vi.fn(),
      request,
    });

    await expect(auth.accessToken("client-id.apps.googleusercontent.com")).resolves.toBe("fresh");
    expect(store.save).toHaveBeenCalledWith(
      expect.objectContaining({ accessToken: "fresh", refreshToken: "refresh-1" }),
    );
  });
});
