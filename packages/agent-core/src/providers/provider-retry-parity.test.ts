import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { computeModelRetryDelayMs } from "../agent/run-agent";
import { parseRetryAfterMs, providerHttpError } from "./errors";

const upstreamPath = resolve(
  import.meta.dirname,
  "../../../../../web-assist-server/userscript/tampermonkey.web-assist.js",
);
const upstreamSource = await readFile(upstreamPath, "utf8");

function extractFunction(source: string, name: string): string {
  const match = new RegExp(`^  function ${name}\\b`, "mu").exec(source);
  if (match?.index === undefined) throw new Error(`上游函数 ${name} 不存在`);
  const start = match.index;
  const bodyStart = source.indexOf("{", start);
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
  return runInNewContext(`(${extractFunction(upstreamSource, name)})`, { Math }) as (
    ...args: never[]
  ) => unknown;
}

const upstreamParseRetryAfterMs = loadUpstreamFunction("parseRetryAfterMs") as (
  value: string,
  now: number,
) => number | null;
const upstreamCreateHttpStatusError = runInNewContext(
  `(${extractFunction(upstreamSource, "createHttpStatusError")})`,
  { parseRetryAfterMs: upstreamParseRetryAfterMs },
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

afterEach(() => vi.restoreAllMocks());

describe("provider retry behavior against the current userscript", () => {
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
