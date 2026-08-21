import { domainError } from "@web-assist/contracts";
import { z } from "zod";

const DRIVE_SCOPE = "https://www.googleapis.com/auth/drive.file";
const AUTHORIZATION_ENDPOINT = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";

export const DriveAuthRecordSchema = z
  .object({
    clientId: z.string().min(1),
    accessToken: z.string().min(1),
    refreshToken: z.string().min(1).optional(),
    expiresAt: z.number().int().nonnegative(),
    scope: z.string().min(1),
  })
  .strict();

export type DriveAuthRecord = z.infer<typeof DriveAuthRecordSchema>;

export interface DriveTokenStore {
  load(): Promise<DriveAuthRecord | undefined>;
  save(record: DriveAuthRecord): Promise<void>;
  clear(): Promise<void>;
}

export interface DriveAuthAdapters {
  now(): number;
  randomBytes(length: number): Uint8Array;
  redirectUrl(): string;
  launch(url: string): Promise<string>;
  request: typeof fetch;
}

const TokenResponseSchema = z
  .object({
    access_token: z.string().min(1),
    refresh_token: z.string().min(1).optional(),
    expires_in: z.number().int().positive().default(3600),
    scope: z.string().min(1).default(DRIVE_SCOPE),
    token_type: z.string().min(1),
  })
  .passthrough();

function base64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/u, "");
}

async function sha256(value: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));
}

function assertCallback(callback: URL, redirect: URL, state: string): string {
  if (callback.origin !== redirect.origin || callback.pathname !== redirect.pathname) {
    throw domainError("PERMISSION_DENIED", "Google Drive OAuth returned to an unexpected URL");
  }
  if (callback.searchParams.get("state") !== state) {
    throw domainError("PERMISSION_DENIED", "Google Drive OAuth state validation failed");
  }
  const oauthError = callback.searchParams.get("error");
  if (oauthError) throw domainError("PERMISSION_DENIED", "Google Drive authorization was denied");
  const code = callback.searchParams.get("code");
  if (!code) throw domainError("INVALID_MESSAGE", "Google Drive OAuth code is missing");
  return code;
}

export class DriveAuthService {
  constructor(
    private readonly store: DriveTokenStore,
    private readonly adapters: DriveAuthAdapters,
  ) {}

  async connect(clientId: string): Promise<DriveAuthRecord> {
    if (!clientId.trim())
      throw domainError("INVALID_CONFIGURATION", "Google Client ID is required");
    const state = base64Url(this.adapters.randomBytes(24));
    const verifier = base64Url(this.adapters.randomBytes(48));
    const redirectUrl = this.adapters.redirectUrl();
    const authorization = new URL(AUTHORIZATION_ENDPOINT);
    authorization.searchParams.set("client_id", clientId);
    authorization.searchParams.set("redirect_uri", redirectUrl);
    authorization.searchParams.set("response_type", "code");
    authorization.searchParams.set("scope", DRIVE_SCOPE);
    authorization.searchParams.set("access_type", "offline");
    authorization.searchParams.set("prompt", "consent");
    authorization.searchParams.set("state", state);
    authorization.searchParams.set("code_challenge", base64Url(await sha256(verifier)));
    authorization.searchParams.set("code_challenge_method", "S256");
    const callback = new URL(await this.adapters.launch(authorization.href));
    const code = assertCallback(callback, new URL(redirectUrl), state);
    const token = await this.exchange(
      new URLSearchParams({
        client_id: clientId,
        code,
        code_verifier: verifier,
        redirect_uri: redirectUrl,
        grant_type: "authorization_code",
      }),
    );
    const record = DriveAuthRecordSchema.parse({
      clientId,
      accessToken: token.access_token,
      ...(token.refresh_token ? { refreshToken: token.refresh_token } : {}),
      expiresAt: this.adapters.now() + token.expires_in * 1_000,
      scope: token.scope,
    });
    await this.store.save(record);
    return record;
  }

  async accessToken(clientId: string): Promise<string> {
    const current = await this.store.load();
    if (!current || current.clientId !== clientId) {
      throw domainError("INVALID_CONFIGURATION", "Google Drive is not connected");
    }
    if (current.expiresAt > this.adapters.now() + 60_000) return current.accessToken;
    if (!current.refreshToken) {
      throw domainError("INVALID_CONFIGURATION", "Google Drive authorization has expired");
    }
    const token = await this.exchange(
      new URLSearchParams({
        client_id: clientId,
        refresh_token: current.refreshToken,
        grant_type: "refresh_token",
      }),
    );
    const refreshed = DriveAuthRecordSchema.parse({
      ...current,
      accessToken: token.access_token,
      refreshToken: token.refresh_token ?? current.refreshToken,
      expiresAt: this.adapters.now() + token.expires_in * 1_000,
      scope: token.scope,
    });
    await this.store.save(refreshed);
    return refreshed.accessToken;
  }

  async isConnected(clientId: string): Promise<boolean> {
    const current = await this.store.load();
    return Boolean(
      current &&
        current.clientId === clientId &&
        (current.expiresAt > this.adapters.now() || current.refreshToken),
    );
  }

  async disconnect(): Promise<void> {
    await this.store.clear();
  }

  private async exchange(body: URLSearchParams): Promise<z.infer<typeof TokenResponseSchema>> {
    const response = await this.adapters.request(TOKEN_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body,
    });
    if (!response.ok) {
      throw domainError(
        "PROVIDER_ERROR",
        "Google Drive token exchange failed",
        response.status >= 500,
      );
    }
    return TokenResponseSchema.parse(await response.json());
  }
}
