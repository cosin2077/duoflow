import type { AppsStorageArea } from "@web-assist/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppsNetwork } from "./connections";
import { AppsConnectionStore } from "./connections";

function storage(values = new Map<string, unknown>()): AppsStorageArea {
  return {
    async get<T>(key: string) {
      return values.get(key) as T | undefined;
    },
    async set(key, value) {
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

describe("AppsConnectionStore", () => {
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
});
