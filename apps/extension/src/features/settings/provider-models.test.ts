import { ProviderProfileSchema } from "@duoflow/contracts";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  buildModelsEndpoint,
  clearProviderModelsCache,
  fetchProviderModels,
  parseModelsResponse,
} from "./provider-models";

function makeProfile(
  kind: "openai-compatible" | "openai-responses" | "anthropic" | "gemini",
  overrides: Partial<{ baseUrl: string; model: string; apiKey: string }> = {},
) {
  return ProviderProfileSchema.parse({
    id: `p-${kind}`,
    name: `Profile ${kind}`,
    kind,
    baseUrl: overrides.baseUrl ?? "https://api.example.com/v1",
    model: overrides.model ?? "default-model",
    apiKey: overrides.apiKey ?? "secret-key",
  });
}

describe("provider-models", () => {
  beforeEach(() => {
    clearProviderModelsCache();
  });

  it("builds normalized /models endpoints for openai-compatible, openai-responses, anthropic, and gemini", () => {
    const openai = buildModelsEndpoint(
      makeProfile("openai-compatible", { baseUrl: "https://proxy.test/v1/chat/completions/" }),
    );
    expect(openai.url).toBe("https://proxy.test/v1/models");
    expect(openai.headers.Authorization).toBe("Bearer secret-key");

    const openaiResponses = buildModelsEndpoint(
      makeProfile("openai-responses", { baseUrl: "https://api.openai.com/v1/responses/" }),
    );
    expect(openaiResponses.url).toBe("https://api.openai.com/v1/models");
    expect(openaiResponses.headers.Authorization).toBe("Bearer secret-key");

    const anthropic = buildModelsEndpoint(
      makeProfile("anthropic", { baseUrl: "https://api.anthropic.com/v1/messages" }),
    );
    expect(anthropic.url).toBe("https://api.anthropic.com/v1/models");
    expect(anthropic.headers["x-api-key"]).toBe("secret-key");
    expect(anthropic.headers["anthropic-version"]).toBe("2023-06-01");

    const gemini = buildModelsEndpoint(
      makeProfile("gemini", { baseUrl: "https://generativelanguage.googleapis.com/v1beta/" }),
    );
    expect(gemini.url).toBe("https://generativelanguage.googleapis.com/v1beta/models");
    expect(gemini.headers["x-goog-api-key"]).toBe("secret-key");
  });

  it("parses openai, anthropic, and gemini model payloads", () => {
    expect(
      parseModelsResponse("openai-compatible", {
        data: [{ id: "gpt-5" }, { id: "claude-sonnet-4" }, { id: "gpt-5" }],
      }),
    ).toEqual(["gpt-5", "claude-sonnet-4"]);

    expect(
      parseModelsResponse("gemini", {
        models: [{ name: "models/gemini-2.5-pro" }, { name: "models/gemini-2.5-flash" }],
      }),
    ).toEqual(["gemini-2.5-pro", "gemini-2.5-flash"]);
  });

  it("caches remote models and supports forced refresh", async () => {
    const profile = makeProfile("openai-compatible", { model: "gpt-5" });
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ data: [{ id: "gpt-5" }, { id: "o3-mini" }] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ data: [{ id: "gpt-5" }, { id: "claude-opus-4" }] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );

    const first = await fetchProviderModels(profile, [profile], { fetchImpl: fetchMock });
    expect(first.source).toBe("remote");
    expect(first.models).toEqual(["gpt-5", "o3-mini"]);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const cached = await fetchProviderModels(profile, [profile], { fetchImpl: fetchMock });
    expect(cached.models).toEqual(["gpt-5", "o3-mini"]);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const refreshed = await fetchProviderModels(profile, [profile], {
      refresh: true,
      fetchImpl: fetchMock,
    });
    expect(refreshed.models).toEqual(["gpt-5", "claude-opus-4"]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("falls back only to the active profile model when /models fails (never mixes foreign providers)", async () => {
    const p1 = makeProfile("openai-compatible", { model: "gpt-5" });
    const p2 = makeProfile("anthropic", { model: "claude-sonnet-4" });
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response("nope", { status: 404 }));

    const result = await fetchProviderModels(p1, [p1, p2], { fetchImpl: fetchMock });
    expect(result.source).toBe("configured");
    expect(result.models).toEqual(["gpt-5"]);
    expect(result.error).toContain("404");
  });

  it("filters out internal probe model sentinels on both success and failure", async () => {
    const probeProfile = makeProfile("openai-compatible", { model: "__duoflow_probe__" });
    const okFetch = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ data: [{ id: "duoflow-chat" }, { id: "gpt-4o-mini" }] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    const ok = await fetchProviderModels(probeProfile, [probeProfile], {
      refresh: true,
      fetchImpl: okFetch,
    });
    expect(ok.models).toEqual(["duoflow-chat", "gpt-4o-mini"]);
    expect(ok.models).not.toContain("__duoflow_probe__");

    const errFetch = vi.fn<typeof fetch>().mockResolvedValue(new Response("nope", { status: 404 }));
    const err = await fetchProviderModels(probeProfile, [probeProfile], {
      refresh: true,
      fetchImpl: errFetch,
    });
    expect(err.models).toEqual([]);
    expect(err.error).toContain("404");
  });
});
