#!/usr/bin/env node
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";

import { aggregateLiveEvalResults, collectPlaywrightTrials } from "./agent-eval-summarize-live.mjs";
import { loadLocalEvalEnv } from "./eval-env.mjs";
import { LIVE_STREAM_EVAL_CASE_IDS } from "./live-stream-eval-fixture.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "..");

export function parseLiveStreamEvalArgs(argv) {
  const options = {
    live: null,
    mode: null,
    model: null,
    cases: null,
    repeat: 1,
    out: "test-results/live-stream-eval-summary.json",
    mockLive: false,
    headed: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--") continue;
    if (arg === "--help" || arg === "-h") options.help = true;
    else if (arg === "--live") options.live = true;
    else if (arg === "--no-live") options.live = false;
    else if (arg === "--mock-live") options.mockLive = true;
    else if (arg === "--headed") options.headed = true;
    else if (arg === "--mode" && argv[i + 1]) {
      const m = argv[++i].trim().toLowerCase();
      if (!["live", "normal", "both"].includes(m)) {
        throw new Error(`Invalid --mode '${m}'. Expected one of: live, normal, both`);
      }
      options.mode = m;
    } else if (arg === "--model" && argv[i + 1]) {
      options.model = argv[++i].trim();
    } else if (arg === "--cases" && argv[i + 1]) {
      options.cases = argv[++i]
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
    } else if (arg === "--repeat" && argv[i + 1]) {
      const n = Number.parseInt(argv[++i], 10);
      if (!Number.isFinite(n) || n < 1) {
        throw new Error("--repeat must be a positive integer");
      }
      options.repeat = n;
    } else if (arg === "--out" && argv[i + 1]) {
      options.out = argv[++i].trim();
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }

  // Validate case IDs early if provided
  if (options.cases) {
    const valid = new Set(LIVE_STREAM_EVAL_CASE_IDS);
    const unknown = options.cases.filter((id) => !valid.has(id));
    if (unknown.length > 0) {
      throw new Error(
        `Unknown case id(s): ${unknown.join(", ")}. Available: ${LIVE_STREAM_EVAL_CASE_IDS.join(", ")}`,
      );
    }
  }

  // Resolve effective mode from --mode / --live / --no-live / env
  const resolvedMode =
    options.mode ??
    (options.live === true
      ? "live"
      : options.live === false
        ? "normal"
        : process.env.DUOFLOW_EVAL_LIVE_MODE?.trim().toLowerCase() ||
          (process.env.DUOFLOW_EVAL_LIVE_STREAM?.trim().toLowerCase() === "0" ||
          process.env.DUOFLOW_EVAL_LIVE_STREAM?.trim().toLowerCase() === "false"
            ? "normal"
            : "live"));

  return {
    ...options,
    resolvedMode,
    runLive: resolvedMode === "live" || resolvedMode === "both",
    runNormal: resolvedMode === "normal" || resolvedMode === "both",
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
        ws.send(
          JSON.stringify({
            event_type: "output.transcript.delta",
            source: "model",
            text: "Mock Live offline reply (pipeline smoke).",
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
  console.log(`DuoFlow Live Stream Agent Eval (Real Browser + Real LLM Benchmark)

Usage:
  pnpm eval:live-stream -- [options]

Startup Mode Options (configure whether to run Live mode):
  --live                 Run Live video-stream mode (default)
  --no-live              Skip Live mode; run Normal mode baseline only (0 Gemini Live spend)
  --mode <mode>          Explicit mode: live | normal | both (same-dataset A/B)
  --model <id>           Live model ID (default: gemini-live-1; also supports gemini-live-duplex-1)

Dataset & Output Options:
  --cases <id1,id2>      Run a subset of cases (${LIVE_STREAM_EVAL_CASE_IDS.join(", ")})
  --repeat <n>           Repeat each case N times (default: 1)
  --out <path>           Summary JSON report path (default: test-results/live-stream-eval-summary.json)
  --mock-live            Use local zero-token mock Live & OpenAI servers (pipeline smoke only)
  --headed               Run Chromium with visible UI
  --help, -h             Show this help

Environment variables (loaded from shell or repo .env):
  DUOFLOW_EVAL_LIVE_STREAM=1|0
  DUOFLOW_EVAL_LIVE_MODE=live|normal|both
  DUOFLOW_EVAL_LIVE_MODEL=gemini-live-1
  DUOFLOW_EVAL_GEMINI_API_KEY (or GEMINI_API_KEY / GOOGLE_API_KEY)
  DUOFLOW_EVAL_GEMINI_BASE_URL (optional)
  DUOFLOW_EVAL_BASE_URL / DUOFLOW_EVAL_MODEL / DUOFLOW_EVAL_API_KEY (for --no-live / --mode normal|both)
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
      `[eval:live-stream] mode=${parsed.resolvedMode} runLive=${parsed.runLive} model=${env.DUOFLOW_EVAL_LIVE_MODEL ?? "gemini-live-1"} cases=${parsed.cases?.join(",") ?? "all(7)"} repeat=${parsed.repeat}${parsed.mockLive ? " (mock-live)" : ""}`,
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
      const report = aggregateLiveEvalResults(trials, { suite: "agent-eval-live-stream" });
      writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
      console.log(
        `[eval:live-stream] Summary: ${report.summary.passed}/${report.summary.total} passed (passRate=${(report.summary.passRate * 100).toFixed(1)}%, trials=${report.summary.totalTrials}) -> ${outPath}`,
      );
    }

    process.exitCode = exitCode;
  } finally {
    if (mockServer) await mockServer.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
