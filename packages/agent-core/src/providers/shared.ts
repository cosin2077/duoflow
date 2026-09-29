import type { ProviderProfile } from "@web-assist/contracts";

import { normalizeProviderError, ProviderStreamError, providerHttpError } from "./errors";
import type { ProviderFetch } from "./types";

export function endpoint(baseUrl: string, path: string): string {
  return `${baseUrl.replace(/\/+$/, "")}/${path.replace(/^\/+/, "")}`;
}

export function requireApiKey(profile: ProviderProfile): string {
  if (!profile.apiKey) {
    throw new ProviderStreamError("PROVIDER_ERROR", "The provider API key is not configured");
  }
  return profile.apiKey;
}

export async function fetchProviderStream(
  fetchImplementation: ProviderFetch,
  input: string,
  init: RequestInit,
  secret: string | readonly string[],
): Promise<Response> {
  try {
    const response = await fetchImplementation(input, init);
    if (!response.ok) throw await providerHttpError(response, secret);
    return response;
  } catch (error) {
    throw normalizeProviderError(error);
  }
}

export function commonHeaders(profile: ProviderProfile): Record<string, string> {
  return { "content-type": "application/json", ...profile.customHeaders };
}
