import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { basename, dirname, extname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { formatModeABMarkdown } from "./agent-eval-compare.mjs";
import { aggregateLiveEvalResults, collectPlaywrightTrials } from "./agent-eval-summarize-live.mjs";
import { loadLocalEvalEnv } from "./eval-env.mjs";
import { appendEvalLedgerEntry } from "./eval-ledger.mjs";
import {
  CAPABILITY_CASE_IDS,
  LIVE_STREAM_EVAL_CASE_IDS,
  REGRESSION_CASE_IDS,
} from "./live-stream-eval-fixture.mjs";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function parseBool(value, fallback) {
  if (value === undefined || value === null || value === "") return fallback;
  const normalized = String(value).trim().toLowerCase();
  if (["1", "true", "yes", "on"].includes(normalized)) return true;
  if (["0", "false", "no", "off"].includes(normalized)) return false;
  return fallback;
}

/**
 * Parses CLI flags + env defaults for `pnpm eval:live-stream`.
 * Supports toggling Live mode at launch via `--live`, `--no-live`, `--mode live|normal|both`,
 * and dataset tier filtering via `--tier regression|capability|all`.
 */
export function parseLiveStreamEvalArgs(argv = [], env = process.env) {
  let mode = env.DUOFLOW_EVAL_LIVE_MODE?.trim().toLowerCase() || null;
  let runLive = parseBool(env.DUOFLOW_EVAL_LIVE_STREAM, true);
  let tier = env.DUOFLOW_EVAL_LIVE_TIER?.trim().toLowerCase() || "all";
  let model = env.DUOFLOW_EVAL_LIVE_MODEL?.trim() || null;
  let cases = env.DUOFLOW_EVAL_LIVE_CASES?.trim()
    ? env.DUOFLOW_EVAL_LIVE_CASES.split(",")
        .map((s) => s.trim())
        .filter(Boolean)
    : null;
  let repeat = 1;
  let out = "test-results/live-stream-eval-summary.json";
  let mockLive = false;
  let headed = false;
  let recordLedger = false;
  let ledgerLabel = null;
  let help = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--") continue;
    if (arg === "--help" || arg === "-h") {
      help = true;
    } else if (arg === "--live") {
      runLive = true;
      if (!mode || mode === "normal") mode = "live";
    } else if (arg === "--no-live") {
      runLive = false;
      mode = "normal";
    } else if (arg === "--mode" && argv[i + 1]) {
      const m = argv[++i].trim().toLowerCase();
      if (!["live", "normal", "both"].includes(m)) {
        throw new Error(`Invalid --mode '${m}'. Expected one of: live, normal, both.`);
      }
      mode = m;
      runLive = m !== "normal";
    } else if (arg === "--tier" && argv[i + 1]) {
      const t = argv[++i].trim().toLowerCase();
      if (!["regression", "capability", "all"].includes(t)) {
        throw new Error(`Invalid --tier '${t}'. Expected one of: regression, capability, all.`);
      }
      tier = t;
    } else if (arg === "--model" && argv[i + 1]) {
      model = argv[++i].trim();
    } else if (arg === "--cases" && argv[i + 1]) {
      cases = argv[++i]
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
    } else if (arg === "--repeat" && argv[i + 1]) {
      const n = Number(argv[++i]);
      if (!Number.isInteger(n) || n < 1 || n > 20) {
        throw new Error(`Invalid --repeat '${n}'. Expected integer 1..20.`);
      }
      repeat = n;
    } else if (arg === "--out" && argv[i + 1]) {
      out = argv[++i].trim();
    } else if (arg === "--mock-live") {
      mockLive = true;
    } else if (arg === "--headed") {
      headed = true;
    } else if (arg === "--ledger") {
      recordLedger = true;
    } else if (arg === "--label" && argv[i + 1]) {
      ledgerLabel = argv[++i].trim();
    } else {
      throw new Error(`Unknown option '${arg}'. Run with --help for usage.`);
    }
  }

  if (cases) {
    const unknown = cases.filter((id) => !LIVE_STREAM_EVAL_CASE_IDS.includes(id));
    if (unknown.length > 0) {
      throw new Error(
        `Unknown case(s): ${unknown.join(", ")}. Available: ${LIVE_STREAM_EVAL_CASE_IDS.join(", ")}`,
      );
    }
  }

  const resolvedMode = mode ?? (runLive ? "live" : "normal");
  return {
    resolvedMode,
    runLive: resolvedMode !== "normal",
    tier,
    model,
    cases,
    repeat,
    out,
    mockLive,
    headed,
    recordLedger,
    ledgerLabel,
    help,
  };
}

/**
 * Derives split report paths when `--mode both` is executed so each mode produces
 * a clean single-provenance `schemaVersion: 1` JSON compatible with `eval:compare`,
 * plus a Markdown Normal-vs-Live A/B report.
 */
export function resolveSplitOutputPaths(outPath) {
  const dir = dirname(outPath);
  const ext = extname(outPath) || ".json";
  const stem = basename(outPath, ext);
  return {
    normalPath: resolve(dir, `${stem}.normal${ext}`),
    livePath: resolve(dir, `${stem}.live${ext}`),
    abMarkdownPath: resolve(dir, `${stem}.ab.md`),
  };
}

function resolveChromiumFallback() {
  if (process.env.DUOFLOW_E2E_CHROMIUM_EXECUTABLE) {
    return process.env.DUOFLOW_E2E_CHROMIUM_EXECUTABLE;
  }
  const candidates = [
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
  ];
  for (const path of candidates) {
    if (existsSync(path)) return path;
  }
  return undefined;
}

/**
 * Starts a local zero-token mock server implementing both:
 * 1) OpenAI-compatible `/v1/chat/completions` (for Normal mode offline smoke)
 * 2) Gemini Live Interactions `/v1beta/interactions` + `/auth_tokens` + WS `/v1beta/interactions/live`
 */
async function startOfflineMockEvalServer() {
  const require = createRequire(resolve(REPO_ROOT, "apps/server/package.json"));
  const { WebSocketServer } = require("ws");
  let reqCount = 0;

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const bodyText = Buffer.concat(chunks).toString("utf8");

    if (req.method === "OPTIONS") {
      res.writeHead(204, {
        "access-control-allow-origin": "*",
        "access-control-allow-methods": "GET,POST,OPTIONS",
        "access-control-allow-headers": "*",
      });
      res.end();
      return;
    }

    if (url.pathname.endsWith("/interactions")) {
      reqCount += 1;
      let body = {};
      try {
        body = JSON.parse(bodyText || "{}");
      } catch {
        body = {};
      }
      res.writeHead(200, {
        "content-type": "application/json",
        "access-control-allow-origin": "*",
      });
      res.end(
        JSON.stringify({
          id: `int_mock_eval_${reqCount}`,
          model: body.model ?? "gemini-live-1",
          status: "idle",
        }),
      );
      return;
    }

    if (url.pathname.endsWith("/auth_tokens")) {
      res.writeHead(200, {
        "content-type": "application/json",
        "access-control-allow-origin": "*",
      });
      res.end(JSON.stringify({ auth_token: `auth_tokens/mock_eval_${reqCount}` }));
      return;
    }

    if (url.pathname === "/v1/chat/completions") {
      let body = {};
      try {
        body = JSON.parse(bodyText || "{}");
      } catch {
        body = {};
      }
      const reply = "Mock offline eval response (pipeline smoke only).";
      if (body.stream) {
        res.writeHead(200, {
          "content-type": "text/event-stream; charset=utf-8",
          "access-control-allow-origin": "*",
        });
        const id = `chatcmpl_mock_${Date.now()}`;
        res.write(
          `data: ${JSON.stringify({
            id,
            object: "chat.completion.chunk",
            created: Math.floor(Date.now() / 1000),
            model: body.model ?? "mock-model",
            choices: [
              { index: 0, delta: { role: "assistant", content: reply }, finish_reason: null },
            ],
          })}\n\n`,
        );
        res.write(
          `data: ${JSON.stringify({
            id,
            object: "chat.completion.chunk",
            created: Math.floor(Date.now() / 1000),
            model: body.model ?? "mock-model",
            choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
            usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
          })}\n\n`,
        );
        res.write("data: [DONE]\n\n");
        res.end();
        return;
      }
      res.writeHead(200, {
        "content-type": "application/json",
        "access-control-allow-origin": "*",
      });
      res.end(
        JSON.stringify({
          id: `chatcmpl_mock_${Date.now()}`,
          object: "chat.completion",
          created: Math.floor(Date.now() / 1000),
          model: body.model ?? "mock-model",
          choices: [
            { index: 0, message: { role: "assistant", content: reply }, finish_reason: "stop" },
          ],
          usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
        }),
      );
      return;
    }

    res.writeHead(404);
    res.end();
  });

  const wss = new WebSocketServer({ noServer: true });
  server.on("upgrade", (req, socket, head) => {
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit("connection", ws, req));
  });
  wss.on("connection", (ws) => {
    let turnCount = 0;
    ws.on("message", (raw) => {
      let msg;
      try {
        msg = JSON.parse(typeof raw === "string" ? raw : raw.toString("utf8"));
      } catch {
        return;
      }
      if (msg.event_type === "interaction.connect") {
        ws.send(JSON.stringify({ event_type: "interaction.connected", id: msg.id }));
        return;
      }
      if (msg.event_type === "input" && Array.isArray(msg.content)) {
        turnCount += 1;
        ws.send(
          JSON.stringify({
            event_type: "output.transcript.delta",
            source: "model",
            text: `Mock Live offline reply turn ${turnCount} (pipeline smoke).`,
          }),
        );
        setTimeout(() => {
          if (ws.readyState === ws.OPEN) {
            ws.send(JSON.stringify({ event_type: "interaction.status_update", status: "idle" }));
          }
        }, 50);
      }
    });
  });

  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    async close() {
      for (const client of wss.clients) client.terminate();
      await new Promise((r) => wss.close(r));
      server.closeAllConnections?.();
      await new Promise((r) => server.close(r));
    },
  };
}

function printHelp() {
  console.log(`DuoFlow Live Stream Agent Eval (Real Browser + Real LLM Benchmark — 16 Cases)

Usage:
  pnpm eval:live-stream -- [options]

Startup Mode Options (configure whether to run Live mode):
  --live                 Run Live video-stream mode (default)
  --no-live              Skip Live mode; run Normal mode baseline only (0 Gemini Live spend)
  --mode <mode>          Explicit mode: live | normal | both (auto-splits normal.json + live.json + ab.md)
  --model <id>           Live model ID (default: gemini-live-1; also supports gemini-live-duplex-1)

Dataset Tier & Selection Options:
  --tier <tier>          Dataset tier: regression (${REGRESSION_CASE_IDS.length}) | capability (${CAPABILITY_CASE_IDS.length}) | all (${LIVE_STREAM_EVAL_CASE_IDS.length}, default)
  --cases <id1,id2>      Explicit comma-separated case IDs (overrides --tier)
  --repeat <n>           Repeat each case N times (default: 1; use 3 for pass^3 stability)
  --out <path>           Summary JSON report path (default: test-results/live-stream-eval-summary.json)
  --ledger               Append resulting single-provenance report(s) to docs/evals/ledger.jsonl
  --label <text>         Optional label when recording to ledger
  --mock-live            Use local zero-token mock Live & OpenAI servers (pipeline smoke only)
  --headed               Run Chromium with visible UI
  --help, -h             Show this help

Available Cases:
  Regression (${REGRESSION_CASE_IDS.length}): ${REGRESSION_CASE_IDS.join(", ")}
  Capability (${CAPABILITY_CASE_IDS.length}): ${CAPABILITY_CASE_IDS.join(", ")}
`);
}

async function main() {
  loadLocalEvalEnv(REPO_ROOT);
  const parsed = parseLiveStreamEvalArgs(process.argv.slice(2));
  if (parsed.help) {
    printHelp();
    return;
  }

  let mockServer = null;
  const env = { ...process.env };
  env.DUOFLOW_EVAL_LIVE_MODE = parsed.resolvedMode;
  env.DUOFLOW_EVAL_LIVE_STREAM = parsed.runLive ? "1" : "0";
  env.DUOFLOW_EVAL_LIVE_TIER = parsed.tier;
  if (parsed.model) env.DUOFLOW_EVAL_LIVE_MODEL = parsed.model;
  if (parsed.cases) env.DUOFLOW_EVAL_LIVE_CASES = parsed.cases.join(",");
  if (parsed.headed) env.DUOFLOW_E2E_HEADED = "1";

  const chromiumPath = resolveChromiumFallback();
  if (chromiumPath) env.DUOFLOW_E2E_CHROMIUM_EXECUTABLE = chromiumPath;

  const outPath = resolve(REPO_ROOT, parsed.out);
  const rawJsonPath = resolve(dirname(outPath), "live-stream-eval-raw.playwright.json");
  mkdirSync(dirname(outPath), { recursive: true });
  env.PLAYWRIGHT_JSON_OUTPUT_FILE = rawJsonPath;

  try {
    if (parsed.mockLive) {
      mockServer = await startOfflineMockEvalServer();
      env.DUOFLOW_EVAL_GEMINI_API_KEY = "AIzaSyMockOfflineLiveEvalKey";
      env.DUOFLOW_EVAL_GEMINI_BASE_URL = `${mockServer.baseUrl}/v1beta`;
      env.DUOFLOW_EVAL_BASE_URL = `${mockServer.baseUrl}/v1`;
      env.DUOFLOW_EVAL_MODEL = "mock-normal-model";
      env.DUOFLOW_EVAL_API_KEY = "sk-mock-offline";
    }

    const pwArgs = [
      "--filter",
      "@duoflow/extension",
      "exec",
      "playwright",
      "test",
      "--config",
      "playwright.live-stream-eval.config.ts",
      `--repeat-each=${parsed.repeat}`,
      "--reporter=list,json",
    ];

    console.log(
      `[eval:live-stream] mode=${parsed.resolvedMode} runLive=${parsed.runLive} tier=${parsed.tier} model=${env.DUOFLOW_EVAL_LIVE_MODEL ?? "gemini-live-1"} cases=${parsed.cases?.join(",") ?? `tier:${parsed.tier}`} repeat=${parsed.repeat}${parsed.mockLive ? " (mock-live)" : ""}`,
    );

    const exitCode = await new Promise((resolveExit) => {
      const child = spawn("pnpm", pwArgs, {
        cwd: REPO_ROOT,
        env,
        stdio: "inherit",
      });
      child.on("close", (code) => resolveExit(code ?? 1));
    });

    if (existsSync(rawJsonPath)) {
      const raw = JSON.parse(readFileSync(rawJsonPath, "utf8"));
      const trials = collectPlaywrightTrials(raw);

      if (parsed.resolvedMode === "both") {
        // Normalize caseIds back to baseCaseId within each single-mode report so each
        // split JSON is clean, single-provenance, and directly comparable via `eval:compare`.
        const normalTrials = trials
          .filter((t) => t.mode === "normal")
          .map((t) => ({
            ...t,
            caseId: t.baseCaseId ?? String(t.caseId).replace(/__normal$/u, ""),
          }));
        const liveTrials = trials
          .filter((t) => t.mode === "live")
          .map((t) => ({ ...t, caseId: t.baseCaseId ?? String(t.caseId).replace(/__live$/u, "") }));

        const normalReport = aggregateLiveEvalResults(normalTrials, {
          suite: "agent-eval-live-stream-normal",
        });
        const liveReport = aggregateLiveEvalResults(liveTrials, {
          suite: "agent-eval-live-stream-live",
        });
        const combinedReport = aggregateLiveEvalResults(trials, {
          suite: "agent-eval-live-stream",
        });

        const splitPaths = resolveSplitOutputPaths(outPath);
        writeFileSync(splitPaths.normalPath, `${JSON.stringify(normalReport, null, 2)}\n`, "utf8");
        writeFileSync(splitPaths.livePath, `${JSON.stringify(liveReport, null, 2)}\n`, "utf8");
        writeFileSync(
          splitPaths.abMarkdownPath,
          formatModeABMarkdown(normalReport, liveReport),
          "utf8",
        );
        writeFileSync(
          outPath,
          `${JSON.stringify(
            {
              ...combinedReport,
              splitReports: {
                normal: splitPaths.normalPath,
                live: splitPaths.livePath,
                abMarkdown: splitPaths.abMarkdownPath,
              },
            },
            null,
            2,
          )}\n`,
          "utf8",
        );

        console.log(
          `[eval:live-stream] Split reports written:\n` +
            `  Normal: ${normalReport.summary.passed}/${normalReport.summary.total} (mean=${(normalReport.summary.meanTrialPassRate * 100).toFixed(1)}%) -> ${splitPaths.normalPath}\n` +
            `  Live:   ${liveReport.summary.passed}/${liveReport.summary.total} (mean=${(liveReport.summary.meanTrialPassRate * 100).toFixed(1)}%) -> ${splitPaths.livePath}\n` +
            `  A/B MD: ${splitPaths.abMarkdownPath}`,
        );

        if (parsed.recordLedger) {
          appendEvalLedgerEntry(normalReport, { label: parsed.ledgerLabel ?? "both:normal" });
          appendEvalLedgerEntry(liveReport, { label: parsed.ledgerLabel ?? "both:live" });
        }
      } else {
        const suiteName =
          parsed.resolvedMode === "live"
            ? "agent-eval-live-stream-live"
            : "agent-eval-live-stream-normal";
        const report = aggregateLiveEvalResults(trials, { suite: suiteName });
        writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
        console.log(
          `[eval:live-stream] Summary (${suiteName}): ${report.summary.passed}/${report.summary.total} passed (pass^k=${(report.summary.passRate * 100).toFixed(1)}%, mean=${(report.summary.meanTrialPassRate * 100).toFixed(1)}%, trials=${report.summary.totalTrials}) -> ${outPath}`,
        );
        if (parsed.recordLedger) {
          appendEvalLedgerEntry(report, { label: parsed.ledgerLabel ?? parsed.resolvedMode });
        }
      }
    }

    process.exitCode = exitCode;
  } finally {
    if (mockServer) await mockServer.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
