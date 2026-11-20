import { runInNewContext } from "node:vm";
import {
  contextCalibrationModelKey,
  ProviderProfileSchema,
  recordContextOverflowCalibration,
  resolveProviderContextCompactionThreshold,
  resolveProviderContextInputLimit,
  resolveProviderContextWindow,
  resolveProviderMaxOutputTokens,
} from "@web-assist/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { tryReadUpstreamFile } from "../../../../scripts/upstream-snapshot.mjs";
import { computeModelRetryDelayMs } from "../agent/run-agent";
import {
  isContextWindowExceededError,
  ProviderStreamError,
  parseContextWindowUsage,
  parseRetryAfterMs,
  providerHttpError,
} from "./errors";

const upstreamSource = (await tryReadUpstreamFile())?.toString("utf8") ?? "";

function extractFunction(source: string, name: string): string {
  const match = new RegExp(`^  function ${name}\\b`, "mu").exec(source);
  if (match?.index === undefined) throw new Error(`上游函数 ${name} 不存在`);
  const start = match.index;
  let bodyStart = -1;
  let parenDepth = 0;
  for (let index = start; index < source.length; index += 1) {
    if (source[index] === "(") parenDepth += 1;
    else if (source[index] === ")") parenDepth -= 1;
    else if (source[index] === "{" && parenDepth === 0) {
      bodyStart = index;
      break;
    }
  }
  if (bodyStart < 0) throw new Error(`上游函数 ${name} 缺少函数体`);
  let depth = 0;
  let quote = "";
  let escaped = false;
  for (let index = bodyStart; index < source.length; index += 1) {
    const character = source[index];
    if (quote) {
      if (escaped) escaped = false;
      else if (character === "\\") escaped = true;
      else if (character === quote) quote = "";
      continue;
    }
    if (character === "'" || character === '"' || character === "`") {
      quote = character;
      continue;
    }
    if (character === "{") depth += 1;
    else if (character === "}" && --depth === 0) return source.slice(start, index + 1);
  }
  throw new Error(`上游函数 ${name} 括号未闭合`);
}

function loadUpstreamFunction(name: string): (...args: never[]) => unknown {
  if (!upstreamSource) return () => undefined;
  return runInNewContext(`(${extractFunction(upstreamSource, name)})`, { Math }) as (
    ...args: never[]
  ) => unknown;
}

const upstreamParseRetryAfterMs = loadUpstreamFunction("parseRetryAfterMs") as (
  value: string,
  now: number,
) => number | null;
const upstreamCreateHttpStatusError = (
  upstreamSource
    ? runInNewContext(`(${extractFunction(upstreamSource, "createHttpStatusError")})`, {
        parseRetryAfterMs: upstreamParseRetryAfterMs,
      })
    : () => new Error("upstream unavailable")
) as (
  status: number,
  body: string,
  headers: Headers,
) => Error & {
  status?: number;
  retryAfterMs?: number;
  providerCode?: string;
  lastErrorMessage?: string;
  provider?: string;
  requestId?: string;
  providerDetails?: Record<string, unknown>;
};
const upstreamComputeRetryDelay = loadUpstreamFunction("computeRetryDelay") as (
  attempt: number,
  error: Record<string, unknown>,
) => number;

const upstreamContext = (
  upstreamSource
    ? runInNewContext(
        `${["flattenProviderErrorText", "isContextWindowExceededError", "parseContextWindowUsage", "normalizeContextWindowValue", "contextWindowModelKey", "normalizeContextWindowByModel", "resolveContextWindow", "normalizeMaxOutputTokens", "resolveMaxOutputTokens", "resolveContextCompactionThreshold", "resolveContextInputLimit", "contextCalibrationKey", "normalizeContextCalibrationMap", "resolveContextCalibrationFactor", "recordContextOverflowCalibration"].map((name) => extractFunction(upstreamSource, name)).join("\n")}\n({isContextWindowExceededError, parseContextWindowUsage, recordContextOverflowCalibration, resolveContextInputLimit, resolveContextCompactionThreshold})`,
        {
          Error,
          DEFAULT_CONTEXT_WINDOW: 1000000,
          UNKNOWN_MODEL_CONTEXT_WINDOW: 1000000,
          DEFAULT_MAX_OUTPUT_TOKENS: 60000,
          COMPACT_RATIO: 0.8,
          chatSettings: {},
        },
      )
    : {}
) as {
  isContextWindowExceededError(error: unknown): boolean;
  resolveContextInputLimit(window: number, output?: number): number;
  resolveContextCompactionThreshold(window: number, output?: number): number;
  parseContextWindowUsage(
    error: unknown,
  ): { requestedTokens: number; promptTokens: number; completionTokens: number } | null;
  recordContextOverflowCalibration(
    conversation: { stats?: { contextCalibrationByModel?: Record<string, unknown> } },
    estimate: number,
    config: Record<string, unknown>,
  ): number;
};

afterEach(() => vi.restoreAllMocks());

describe.skipIf(!upstreamSource)("provider retry behavior against the current userscript", () => {
  it.each([
    ["90", 1_700_000_000_000],
    ["1.25", 1_700_000_000_000],
    [new Date(1_700_000_090_000).toUTCString(), 1_700_000_000_000],
    ["invalid", 1_700_000_000_000],
  ])("parses Retry-After consistently for %s", (value, now) => {
    expect(parseRetryAfterMs(value, now) ?? null).toBe(upstreamParseRetryAfterMs(value, now));
  });

  it.each([
    [0, { status: 500 }, 1_250],
    [2, { status: 503 }, 32_500],
    [1, { status: 429, retryAfterMs: 120_000 }, 120_250],
    [4, { status: 503, retryAfterMs: 0 }, 250],
    [3, { status: 429 }, 62_500],
  ])("computes the same retry delay for attempt %s", (attempt, error, expected) => {
    vi.spyOn(Math, "random").mockReturnValue(0.25);
    expect(computeModelRetryDelayMs(attempt, error)).toBe(expected);
    expect(upstreamComputeRetryDelay(attempt, error)).toBe(expected);
  });

  it("preserves the same nested gateway error diagnostics as the userscript", async () => {
    const body = JSON.stringify({
      code: "provider_request_rejected",
      error: JSON.stringify({ error: { message: "maximum context length exceeded" } }),
      details: { failovers: 2, requestBudgetMs: 10_000 },
      last_error_message: "Prompt exceeds max length",
    });
    const headers = new Headers({
      "retry-after": "90",
      "x-request-id": "req_http_1",
      "x-aigate-provider-name": "provider-a",
    });
    const upstreamError = upstreamCreateHttpStatusError(400, body, headers);
    const extensionError = await providerHttpError(new Response(body, { status: 400, headers }));

    expect(extensionError.message).toBe(upstreamError.message);
    expect(extensionError).toMatchObject({
      status: upstreamError.status,
      retryAfterMs: upstreamError.retryAfterMs,
      providerCode: upstreamError.providerCode,
      lastErrorMessage: upstreamError.lastErrorMessage,
      provider: upstreamError.provider,
      requestId: upstreamError.requestId,
      providerDetails: JSON.parse(JSON.stringify(upstreamError.providerDetails)),
    });
  });
});

describe.skipIf(!upstreamSource)("context-overflow recovery against pinned userscript", () => {
  it.each([
    new Error("Prompt exceeds max length"),
    new Error("input exceeds the maximum length"),
    { code: "context_length_exceeded", message: "request rejected" },
    { error: JSON.stringify({ message: "prompt length exceeded the maximum limit" }) },
    { details: { cause: { message: "input is too long" } } },
    new Error("HTTP 400 model does not support images"),
    new Error("context length was recorded for diagnostics"),
    new Error("HTTP 401 Unauthorized"),
  ])("classifies context errors like the pinned implementation: %j", (error) => {
    expect(isContextWindowExceededError(error)).toBe(
      upstreamContext.isContextWindowExceededError(error),
    );
  });
  it("recognizes structured provider codes preserved by native error wrappers", () => {
    const error = new ProviderStreamError("PROVIDER_ERROR", "HTTP 400 rejected", false, undefined, {
      providerCode: "context_length_exceeded",
    });
    expect(isContextWindowExceededError(error)).toBe(true);
  });
  it.each([
    new Error(
      "maximum context length exceeded: requested 1,250 tokens (1,200 in the messages, 50 in the completion)",
    ),
    { details: { message: "requested 999 tokens (900 in the messages, 99 in the completion)" } },
    {
      error: JSON.stringify({
        message: "requested 123 tokens (100 in the messages, 23 in the completion)",
      }),
    },
    new Error("generic context overflow"),
  ])("extracts actual prompt usage from nested errors like the pinned implementation", (error) => {
    expect(parseContextWindowUsage(error) ?? null).toEqual(
      upstreamContext.parseContextWindowUsage(error),
    );
  });
  it.each([
    [16384, 60000, 1000, 1],
    [128000, 10000, 20000, 1],
    [1000000, 60000, 100000, 2],
    [1000000, 60000, 1000000, 1],
    [1000000, 10000, 2000000, 30],
  ])(
    "keeps generic calibration equivalent for window=%s reserve=%s estimate=%s factor=%s",
    (contextWindow, maxOutputTokens, estimateTokens, factor) => {
      const profile = ProviderProfileSchema.parse({
        id: "context",
        name: "Context",
        kind: "openai-compatible",
        baseUrl: "https://fixture.invalid/v1",
        model: "fixture",
        contextWindow,
        maxOutputTokens,
      });
      const key = contextCalibrationModelKey(profile);
      const map = { [key]: { factor, estimateTokens: 10, promptTokens: 20, updatedAt: 1 } };
      const conversation = { stats: { contextCalibrationByModel: structuredClone(map) } };
      const expected = upstreamContext.recordContextOverflowCalibration(
        conversation,
        estimateTokens,
        { apiBase: profile.baseUrl, model: profile.model, contextWindow, maxOutputTokens },
      );
      const actual = recordContextOverflowCalibration(
        map,
        profile,
        estimateTokens,
        resolveProviderContextWindow(profile),
        resolveProviderMaxOutputTokens(contextWindow, maxOutputTokens),
        10,
      );
      expect(actual[key]?.factor).toBe(expected);
      expect(map[key]?.factor).toBe(factor);
    },
  );
});

describe.skipIf(!upstreamSource)("active upstream soft and hard context gates", () => {
  it.each([
    [16384, undefined],
    [128000, 60000],
    [1000000, 12345],
    [8000000, 1000000],
  ])("keeps soft trigger and hard send cap distinct for window=%s output=%s", (window, output) => {
    expect(resolveProviderContextInputLimit(window, output)).toBe(
      upstreamContext.resolveContextInputLimit(window, output),
    );
    expect(resolveProviderContextCompactionThreshold(window, output)).toBe(
      upstreamContext.resolveContextCompactionThreshold(window, output),
    );
    expect(resolveProviderContextInputLimit(window, output)).toBeGreaterThan(
      resolveProviderContextCompactionThreshold(window, output),
    );
  });
});
