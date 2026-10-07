import { createId, mergeLlmHeaders, type ProviderProfile } from "@web-assist/contracts";

import { normalizeProviderError, ProviderStreamError, providerHttpError } from "./errors";
import type { ModelHttpObservation, ModelHttpObserver, ProviderFetch } from "./types";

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
  observeHttp?: ModelHttpObserver,
): Promise<Response> {
  if (init.signal?.aborted)
    throw new ProviderStreamError("ABORTED", "The model request was aborted");
  const requestId = createId("request");
  const observe = (event: ModelHttpObservation) => {
    try {
      observeHttp?.(Object.freeze(event));
    } catch {
      /* Recording cannot change transport. */
    }
  };
  if (typeof init.body === "string")
    observe({
      phase: "request",
      requestId,
      timestamp: Date.now(),
      url: input,
      method: init.method ?? "GET",
      body: init.body,
    });
  let status: number | undefined;
  try {
    const response = await fetchImplementation(input, init);
    status = response.status;
    observe({ phase: "response", requestId, timestamp: Date.now(), status });
    if (!response.ok) throw await providerHttpError(response, secret);
    return response;
  } catch (error) {
    const normalized = normalizeProviderError(error);
    observe({
      phase: "error",
      requestId,
      timestamp: Date.now(),
      ...(status === undefined ? {} : { status }),
      code: normalized.code,
    });
    throw normalized;
  }
}

export function commonHeaders(
  profile: ProviderProfile,
  sessionId: string = createId("session"),
): Record<string, string> {
  const customHeaders = mergeLlmHeaders({ "x-session-id": sessionId }, profile.customHeaders);
  const disabledSessionHeader = Object.entries(customHeaders).find(
    ([name, value]) => name.toLowerCase() === "x-session-id" && value === "",
  )?.[0];
  if (disabledSessionHeader) delete customHeaders[disabledSessionHeader];
  return { "content-type": "application/json", ...customHeaders };
}
